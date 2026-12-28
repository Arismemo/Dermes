//! 按行读写 YAML，以及配置文件的原子落盘。
use std::fs;
use std::io::Write;
use std::path::Path;

// ---------- 按行读写 YAML ----------
//
// 只认「顶层键 + 逐层嵌套的键 + 冒号后的标量」这一种最普通的写法，够读 profile.yaml 里的显示名、简介，
// 以及 config.yaml 里的 model.default、gateway.multiplex_profiles。

/// 一行 YAML 里够用的信息：缩进宽度、键、冒号后面的原文。空行、注释、列表项返回 `None`。
struct YamlLine<'a> {
    indent: usize,
    key: &'a str,
    value: &'a str,
}

fn indent_of(line: &str) -> usize {
    line.len() - line.trim_start().len()
}

fn yaml_line(line: &str) -> Option<YamlLine<'_>> {
    let trimmed = line.trim_start();
    if trimmed.is_empty() || trimmed.starts_with('#') || trimmed.starts_with('-') {
        return None;
    }
    let (key, value) = trimmed.split_once(':')?;
    let key = key.trim();
    let key = key.strip_prefix('"').and_then(|s| s.strip_suffix('"'))
        .or_else(|| key.strip_prefix('\'').and_then(|s| s.strip_suffix('\''))).unwrap_or(key);
    if key.is_empty() || key.contains(char::is_whitespace) {
        return None;
    }
    Some(YamlLine {
        indent: line.len() - trimmed.len(),
        key,
        value: value.trim(),
    })
}

fn is_block_indicator(value: &str) -> bool {
    value.starts_with('|') || value.starts_with('>')
}

/// 从 `start` 起，第一个缩进回到 `parent_indent` 以内的非空行。
fn section_end(lines: &[String], start: usize, parent_indent: usize) -> usize {
    (start..lines.len())
        .find(|&index| {
            let line = &lines[index];
            !line.trim().is_empty() && !line.trim_start().starts_with('#') && indent_of(line) <= parent_indent
        })
        .unwrap_or(lines.len())
}

/// 某个键下面第一个子键的缩进；它下面还没有子键时按多缩进两格算。
fn child_indent_of(lines: &[String], parent_index: usize, parent_indent: usize) -> usize {
    (parent_index + 1..lines.len())
        .find_map(|index| {
            let line = &lines[index];
            match line.trim().is_empty() || line.trim_start().starts_with('#') {
                true => None,
                false if indent_of(line) <= parent_indent => Some(parent_indent + 2),
                false => Some(indent_of(line)),
            }
        })
        .unwrap_or(parent_indent + 2)
}

/// 一个标量值占用到哪一行（不含）。带引号的值、空值都只有一行；裸标量会折行，
/// 后面缩进更深的行还是它的内容；`|`、`>` 开头的块标量一直吃到缩进回退为止。
fn scalar_end(lines: &[String], start: usize) -> usize {
    let Some(line) = yaml_line(&lines[start]) else {
        return start + 1;
    };
    let block = is_block_indicator(line.value);
    let quoted = line.value.starts_with('"') || line.value.starts_with('\'');
    if !block && (quoted || line.value.is_empty() || line.value.starts_with('#')) {
        return start + 1;
    }
    let mut end = start + 1;
    while end < lines.len() {
        let next = &lines[end];
        let trimmed = next.trim();
        if trimmed.is_empty() {
            if !block {
                break;
            }
        } else if indent_of(next) <= line.indent || (!block && trimmed.starts_with('#')) {
            break;
        }
        end += 1;
    }
    end
}

/// 把冒号后的原文读成一个字符串。空值、`null`、`~` 都算没有。
fn parse_scalar(raw: &str) -> Option<String> {
    let raw = raw.trim();
    if raw.is_empty() || raw.starts_with('#') || raw == "null" || raw == "~" || is_block_indicator(raw) {
        return None;
    }
    if let Some(inner) = raw.strip_prefix('"') {
        let end = inner.find('"')?;
        let text = inner[..end]
            .replace("\\\"", "\"")
            .replace("\\\\", "\\")
            .replace("\\n", "\n");
        return (!text.is_empty()).then_some(text);
    }
    if let Some(inner) = raw.strip_prefix('\'') {
        let mut text = String::new();
        let mut rest = inner;
        loop {
            match rest.find('\'') {
                // 两个连续的单引号是转义，不是结束
                Some(end) if rest[end + 1..].starts_with('\'') => {
                    text.push_str(&rest[..end]);
                    text.push('\'');
                    rest = &rest[end + 2..];
                }
                Some(end) => {
                    text.push_str(&rest[..end]);
                    return (!text.is_empty()).then_some(text);
                }
                None => return None,
            }
        }
    }
    // 裸标量到行内注释为止
    let body = raw.split(" #").next().unwrap_or(raw).trim();
    (!body.is_empty()).then(|| body.to_string())
}

/// 读出 `lines[index]` 这个键的值；裸标量折了行的话把后面几行并进来。
fn read_scalar(lines: &[String], index: usize) -> Option<String> {
    let value = yaml_line(&lines[index])?.value;
    let end = scalar_end(lines, index);
    let folded = std::iter::once(value.to_string())
        .chain(lines[index + 1..end].iter().map(|line| line.trim().to_string()))
        .collect::<Vec<_>>()
        .join(" ");
    parse_scalar(&folded)
}

/// 在 `lines[start..]` 里找 `parent_indent` 这一级的直接子键 `key`，返回它所在的行。
/// `parent_indent` 为 `None` 表示找顶层键。
fn find_child(
    lines: &[String],
    start: usize,
    parent_indent: Option<usize>,
    key: &str,
) -> Option<usize> {
    let end = parent_indent
        .map(|indent| section_end(lines, start, indent))
        .unwrap_or(lines.len());
    let mut child_indent = None;
    (start..end).find(|&index| {
        let Some(line) = yaml_line(&lines[index]) else {
            return false;
        };
        let qualifies = match parent_indent {
            None => line.indent == 0,
            Some(indent) => line.indent > indent,
        };
        if !qualifies {
            return false;
        }
        // 以这一层的第一个子键为准，缩进更深的是它的下一级
        let depth = *child_indent.get_or_insert(line.indent);
        depth == line.indent && line.key == key
    })
}

/// 按 `a.b.c` 的路径读一个标量键。
pub(super) fn yaml_scalar(raw: &str, path: &[&str]) -> Option<String> {
    let lines: Vec<String> = raw.lines().map(str::to_string).collect();
    let mut start = 0;
    let mut parent_indent = None;
    let mut index = None;
    for key in path {
        let found = find_child(&lines, start, parent_indent, key)?;
        parent_indent = Some(indent_of(&lines[found]));
        start = found + 1;
        index = Some(found);
    }
    read_scalar(&lines, index?)
}

// 引号内的 # 是值的一部分。删除带注释的键时保留注释行。
fn inline_comment(line: &str) -> &str {
    let Some(value) = yaml_line(line).map(|l| l.value) else { return ""; };
    let mut quote = None;
    let mut escaped = false;
    let mut space = true;
    for (i, ch) in value.char_indices() {
        if escaped { escaped = false; continue; }
        if quote == Some('"') && ch == '\\' { escaped = true; continue; }
        if quote == Some(ch) { quote = None; }
        else if quote.is_none() && i == 0 && matches!(ch, '"' | '\'') { quote = Some(ch); }
        else if quote.is_none() && ch == '#' && space { return &value[i..]; }
        space = ch.is_whitespace();
    }
    ""
}

// 行编辑器只修改普通映射中的标量。行内非空对象、引用和锚点不能安全地展开。
pub(super) fn check_model_section(raw: &str, legacy_scalar: bool) -> Result<(), String> {
    for line in raw.lines().filter_map(yaml_line).filter(|l| l.indent == 0 && l.key == "model") {
        let value = line.value;
        if value.is_empty() || value.starts_with('#') || value == "{}" || value.starts_with("{} #") {
            continue;
        }
        if !legacy_scalar || value.starts_with(['{', '[', '&', '*', '!', '|', '>']) {
            return Err("分身 model 配置不是普通键值写法，未修改文件".into());
        }
    }
    Ok(())
}

pub(super) fn remove_yaml_leaf(raw: &str, path: &[&str]) -> String {
    let mut lines: Vec<String> = raw.lines().map(str::to_owned).collect();
    let mut parent = None;
    for (depth, key) in path.iter().enumerate() {
        let start = parent.map_or(0, |i| i + 1);
        let Some(i) = find_child(&lines, start, parent.map(|i: usize| indent_of(&lines[i])), key) else {
            return raw.into();
        };
        if depth + 1 == path.len() {
            let value = yaml_line(&lines[i]).unwrap().value;
            if value.is_empty() || value.starts_with(['#', '{', '[', '&', '*', '!']) { return raw.into(); }
            let comment = inline_comment(&lines[i]);
            let keep = (!comment.is_empty()).then(|| format!("{}{comment}", " ".repeat(indent_of(&lines[i]))));
            let end = scalar_end(&lines, i);
            lines.splice(i..end, keep);
            if let Some(p) = parent {
                let end = section_end(&lines, p + 1, indent_of(&lines[p]));
                if lines[p+1..end].iter().all(|s| s.trim().is_empty() || s.trim_start().starts_with('#')) {
                    lines[p] = lines[p].replacen(':', ": {}", 1);
                }
            }
            break;
        }
        parent = Some(i);
    }
    let mut out = lines.join("\n");
    if raw.ends_with('\n') && !lines.is_empty() { out.push('\n'); }
    out
}

pub(super) fn yaml_for_edit(path: &Path) -> Result<String, String> {
    match fs::read_to_string(path) {
        Ok(s) => Ok(s),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(e) => Err(format!("无法读取分身配置: {e}")),
    }
}

/// 写进 YAML 的字符串：一律双引号，转义反斜杠、双引号和换行。
fn quote_yaml(value: &str) -> String {
    let escaped = value
        .replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace('\r', "")
        .replace('\n', "\\n")
        .replace('\t', "\\t");
    format!("\"{escaped}\"")
}

/// 把 `path` 指向的键写成字符串 `value`（一律加双引号）。
pub(super) fn upsert_yaml_scalar(raw: &str, path: &[&str], value: &str) -> String {
    upsert_yaml_line(raw, path, &quote_yaml(value))
}

/// 把 `path` 指向的键写成 `scalar`：已有就原地替换，没有就在它该在的那一段末尾补上（缺的中间层一起补）。
/// 其余每一行原样保留。`scalar` 是写进文件的原样文本，布尔、数字由调用方自己写成 YAML 认得的写法。
///
/// 遇到插不进去的写法（中间层写着 `title: 已经是个值` 这种行内标量）时原样返回，调用方对比前后发现
/// 没变化再作处理，绝不硬改。
pub(super) fn upsert_yaml_line(raw: &str, path: &[&str], scalar: &str) -> String {
    let original: Vec<&str> = raw.lines().collect();
    let mut lines: Vec<String> = original.iter().map(|line| line.to_string()).collect();
    let mut start = 0;
    let mut parent: Option<usize> = None;

    'walk: for (depth, key) in path.iter().enumerate() {
        let parent_indent = parent.map(|index| indent_of(&lines[index]));
        let leaf = depth + 1 == path.len();
        match find_child(&lines, start, parent_indent, key) {
            Some(index) if leaf => {
                let indent = indent_of(&lines[index]);
                let end = scalar_end(&lines, index);
                let comment = inline_comment(&lines[index]);
                let suffix = if comment.is_empty() { String::new() } else { format!(" {comment}") };
                lines.splice(index..end, [format!("{}{key}: {scalar}{suffix}", " ".repeat(indent))]);
                break 'walk;
            }
            Some(index) => {
                // 这一层已经有了。只有它下面还是空的时候才能继续往里插键；
                // 空的行内对象 `{}` 展开成块写法，不丢任何内容
                let line = yaml_line(&lines[index]);
                let open = match line {
                    Some(line) if line.value == "{}" || line.value.starts_with("{} #") => {
                        lines[index] = lines[index].replacen(" {}", "", 1);
                        true
                    }
                    Some(line) => line.value.is_empty() || line.value.starts_with('#'),
                    None => false,
                };
                if !open {
                    return raw.to_string();
                }
                start = index + 1;
                parent = Some(index);
            }
            None => {
                let (at, indent) = match parent {
                    None => (lines.len(), 0),
                    Some(index) => {
                        let parent_indent = indent_of(&lines[index]);
                        // 段尾的空行是它和下一段之间的间隔，新键加在空行前面
                        let mut end = section_end(&lines, index + 1, parent_indent);
                        while end > index + 1 && (lines[end - 1].trim().is_empty()
                            || (lines[end - 1].trim_start().starts_with('#') && indent_of(&lines[end - 1]) <= parent_indent)) {
                            end -= 1;
                        }
                        (end, child_indent_of(&lines, index, parent_indent))
                    }
                };
                let written = match leaf {
                    true => format!("{key}: {scalar}"),
                    false => format!("{key}:"),
                };
                lines.insert(at, format!("{}{written}", " ".repeat(indent)));
                if leaf {
                    break 'walk;
                }
                start = at + 1;
                parent = Some(at);
            }
        }
    }

    let mut out = lines.join("\n");
    if raw.ends_with('\n') || lines.len() > original.len() {
        out.push('\n');
    }
    out
}

/// 原子写：先写同目录下的临时文件再改名，中途失败不会留下半份文件盖掉原来那份。
/// 新文件只给本用户读写（`.env`、`config.yaml` 里有密钥）；文件已存在时沿用它原来的权限。
pub(super) fn write_file_atomically(path: &Path, content: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("无法创建目录 {}: {e}", parent.display()))?;
    }
    let staging = path.with_extension("dermes-partial");
    let write = || -> std::io::Result<()> {
        let _ = fs::remove_file(&staging);
        let mut options = fs::OpenOptions::new();
        options.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
            // 原来是 0644 的还是 0644：不悄悄改用户文件的权限；新文件只给本用户读写
            let mode = fs::metadata(path)
                .map(|metadata| metadata.permissions().mode() & 0o777)
                .unwrap_or(0o600);
            options.mode(mode);
        }
        let mut file = options.open(&staging)?;
        file.write_all(content.as_bytes())?;
        drop(file);
        fs::rename(&staging, path)
    };
    write().map_err(|e| {
        let _ = fs::remove_file(&staging);
        format!("写入 {} 失败: {e}", path.display())
    })
}

pub(super) fn read_text(path: &Path) -> Option<String> {
    fs::read_to_string(path).ok()
}
