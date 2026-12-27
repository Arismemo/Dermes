//! Hermes 专家分身（Bot Mode）的发现、创建、`SOUL.md` 读写与网关多路复用状态。
//!
//! 两层概念不混用：节点连接（`ProfileConfig`）是一台机器上的网关，专家分身（`BotSummary`）是同一个网关
//! 用 `/p/<bot_id>/` 路由出来的独立 Hermes Home。本机直连时它们就在 `~/.hermes/profiles/<bot_id>/`
//! 下面，可以直接读写；远端节点只能读到网关接口给出的那份目录。
//!
//! 不引 YAML 库：`profile.yaml` 和 `config.yaml` 只按行读写用得到的几个键，其余内容（头像、分组、
//! 几千行的默认配置）原样保留。
use crate::config::ProfileConfig;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::process::Command;
use url::Url;

const BOT_API_TIMEOUT: Duration = Duration::from_secs(4);
/// 问网关某个分身有没有被路由的超时
const ROUTE_PROBE_TIMEOUT: Duration = Duration::from_secs(2);
/// `hermes profile create` 要拷技能，慢的时候得等一会儿
const CLI_TIMEOUT: Duration = Duration::from_secs(120);
/// 分身代号的长度上限，与 Hermes 自己的规则一致
pub const MAX_BOT_ID_LEN: usize = 64;
/// 简介最多读这么多字符，够列表显示一行
const MAX_DESCRIPTION_CHARS: usize = 200;

/// Hermes 不许拿来当分身名的几个名字。`hermes` 是 default 在 `/p/hermes/` 下的别名，
/// 占了它，发给 @hermes 的消息会改道；其余几个官方 CLI 直接拒绝。
const RESERVED_BOT_IDS: [&str; 6] = ["default", "hermes", "test", "tmp", "root", "sudo"];
/// 目录里至少要有其中一个文件才算分身：定时任务、日志轮转也会在 `profiles/` 下建目录。
const PROFILE_IDENTITY_FILES: [&str; 6] =
    ["config.yaml", ".env", "SOUL.md", "profile.yaml", "auth.json", "state.db"];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotSummary {
    pub id: String,
    pub name: String,
    pub description: String,
    pub model: Option<String>,
    pub is_default: bool,
    pub has_soul: bool,
    pub busy: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateBotInput {
    pub id: String,
    pub name: String,
    pub description: String,
    pub model: Option<String>,
    pub soul: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateBotInput {
    pub id: String,
    pub name: String,
    pub description: String,
    pub model: Option<String>,
    pub soul: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BotsWorkspaceState {
    pub bots: Vec<BotSummary>,
    pub is_local_gateway: bool,
    pub multiplex_enabled: bool,
}

/// 请求里的 `bot_id` 指向 default 以外的分身时，返回去掉首尾空白的代号。
pub fn secondary_bot_of(bot_id: Option<&str>) -> Option<&str> {
    bot_id
        .map(str::trim)
        .filter(|id| !id.is_empty() && *id != "default")
}

/// 校验分身代号，杜绝路径穿越和 Shell/SSH 注入。规则与 Hermes 自己的一致：
/// 1 到 64 个字符，首位是小写字母或数字，其余只能是小写字母、数字、`-`、`_`。
///
/// 上限取官方的 64：官方把中文名编码成 `u4e0a-u6d77-…`，用户的分身轻易就超过 30 个字符，
/// 卡得更紧会让这些分身在花名册里直接消失。
pub fn validate_bot_id(raw: &str) -> Result<String, String> {
    let id = raw.trim();
    let count = id.chars().count();
    if count == 0 || count > MAX_BOT_ID_LEN {
        return Err(format!("分身代号长度需在 1 到 {MAX_BOT_ID_LEN} 个字符之间"));
    }
    let plain = |byte: u8| byte.is_ascii_lowercase() || byte.is_ascii_digit();
    let bytes = id.as_bytes();
    if !plain(bytes[0]) {
        return Err("分身代号必须以小写字母或数字开头".to_string());
    }
    if !bytes[1..]
        .iter()
        .all(|byte| plain(*byte) || *byte == b'-' || *byte == b'_')
    {
        return Err("分身代号只能包含小写字母、数字、连字符(-)或下划线(_)".to_string());
    }
    Ok(id.to_string())
}

/// 新建分身时的代号校验：格式合法之外，还不能是保留名。
fn validate_new_bot_id(raw: &str) -> Result<String, String> {
    let id = validate_bot_id(raw)?;
    if id == "default" {
        return Err("default 是内置主分身，请换一个代号".to_string());
    }
    if RESERVED_BOT_IDS.contains(&id.as_str()) {
        return Err(format!("{id} 是 Hermes 的保留名，请换一个代号"));
    }
    Ok(id)
}

/// 判断该连接是否直连本机：没有 SSH 隧道，而且主机是回环地址。
pub fn is_direct_local_profile(profile: &ProfileConfig) -> bool {
    if profile
        .ssh_tunnel
        .as_ref()
        .is_some_and(|s| !s.trim().is_empty())
    {
        return false;
    }
    match Url::parse(&profile.base_url).ok().and_then(|url| url.host().map(|host| match host {
        url::Host::Domain(domain) => domain == "localhost",
        url::Host::Ipv4(address) => address.is_loopback(),
        url::Host::Ipv6(address) => address.is_loopback(),
    })) {
        Some(is_loopback) => is_loopback,
        None => false,
    }
}

/// Hermes 的家目录：认 `HERMES_HOME`，没设就是 `~/.hermes`。
pub fn hermes_home_dir() -> PathBuf {
    hermes_home_from(std::env::var("HERMES_HOME").ok().as_deref(), dirs::home_dir())
}

fn hermes_home_from(custom_home: Option<&str>, fallback_home: Option<PathBuf>) -> PathBuf {
    match custom_home.map(str::trim).filter(|home| !home.is_empty()) {
        Some(custom) => PathBuf::from(custom),
        None => fallback_home
            .unwrap_or_else(|| PathBuf::from("."))
            .join(".hermes"),
    }
}

/// 某个分身的 Hermes Home。default 就是家目录本身，其余在 `profiles/<bot_id>/` 下。
/// 代号先过校验再拼路径。
pub fn bot_dir_in(hermes_home: &Path, bot_id: &str) -> Result<PathBuf, String> {
    let id = validate_bot_id(bot_id)?;
    Ok(if id == "default" {
        hermes_home.to_path_buf()
    } else {
        hermes_home.join("profiles").join(id)
    })
}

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
            !line.trim().is_empty() && indent_of(line) <= parent_indent
        })
        .unwrap_or(lines.len())
}

/// 某个键下面第一个子键的缩进；它下面还没有子键时按多缩进两格算。
fn child_indent_of(lines: &[String], parent_index: usize, parent_indent: usize) -> usize {
    (parent_index + 1..lines.len())
        .find_map(|index| {
            let line = &lines[index];
            match line.trim().is_empty() {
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
    if !block && (quoted || line.value.is_empty()) {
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
    if raw.is_empty() || raw == "null" || raw == "~" || is_block_indicator(raw) {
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
fn yaml_scalar(raw: &str, path: &[&str]) -> Option<String> {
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
fn upsert_yaml_scalar(raw: &str, path: &[&str], value: &str) -> String {
    upsert_yaml_line(raw, path, &quote_yaml(value))
}

/// 把 `path` 指向的键写成 `scalar`：已有就原地替换，没有就在它该在的那一段末尾补上（缺的中间层一起补）。
/// 其余每一行原样保留。`scalar` 是写进文件的原样文本，布尔、数字由调用方自己写成 YAML 认得的写法。
///
/// 遇到插不进去的写法（中间层写着 `title: 已经是个值` 这种行内标量）时原样返回，调用方对比前后发现
/// 没变化再作处理，绝不硬改。
fn upsert_yaml_line(raw: &str, path: &[&str], scalar: &str) -> String {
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
                lines.splice(
                    index..end,
                    [format!("{}{key}: {scalar}", " ".repeat(indent))],
                );
                break 'walk;
            }
            Some(index) => {
                // 这一层已经有了。只有它下面还是空的时候才能继续往里插键；
                // 空的行内对象 `{}` 展开成块写法，不丢任何内容
                let line = yaml_line(&lines[index]);
                let open = match line {
                    Some(line) if line.value == "{}" => {
                        lines[index] = format!("{}{key}:", " ".repeat(line.indent));
                        true
                    }
                    Some(line) => line.value.is_empty(),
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
                        while end > index + 1 && lines[end - 1].trim().is_empty() {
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
fn write_file_atomically(path: &Path, content: &str) -> Result<(), String> {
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

fn read_text(path: &Path) -> Option<String> {
    fs::read_to_string(path).ok()
}

/// 配置里 `gateway.multiplex_profiles: true`（或顶层的同名别名）就算显式开启过。
pub fn check_local_multiplex_in(hermes_home: &Path) -> bool {
    let Some(raw) = read_text(&hermes_home.join("config.yaml")) else {
        return false;
    };
    [
        &["gateway", "multiplex_profiles"][..],
        &["multiplex_profiles"][..],
    ]
    .iter()
    .any(|path| is_truthy(yaml_scalar(&raw, path).as_deref()))
}

fn is_truthy(value: Option<&str>) -> bool {
    matches!(
        value.map(|value| value.trim().to_ascii_lowercase()).as_deref(),
        Some("true") | Some("yes") | Some("on") | Some("1")
    )
}

/// 在本机 `~/.hermes/config.yaml` 里写入 `gateway.multiplex_profiles: true`。
/// 返回有没有改动：已经是 `true` 就什么都不写。
///
/// `agent.bot_mode_protocol` 新版本默认就是开的，不主动写；只有用户明确关过才改回来。
/// 改法是按行定位到 `gateway:` 段里去插，不做全文替换：配置里出现 "gateway:" 字样的地方不止一处，
/// 注释里、更深一层的键名里都有，按第一次出现去替换会把配置改坏。
pub fn enable_local_multiplex_in(hermes_home: &Path) -> Result<bool, String> {
    let cfg_path = hermes_home.join("config.yaml");
    let raw = match fs::read_to_string(&cfg_path) {
        Ok(raw) => raw,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(e) => return Err(format!("无法读取 {}: {e}", cfg_path.display())),
    };
    if check_local_multiplex_in(hermes_home) {
        return Ok(false);
    }

    // 写布尔的 true。带引号的 "true" 在 YAML 里是字符串，Hermes 每次启动都会当成没写对再改一遍
    let updated = upsert_yaml_line(&raw, &["gateway", "multiplex_profiles"], "true");
    if updated == raw {
        return Err(
            "没能改写 config.yaml：gateway 段不是普通的键值写法，请手动在 gateway: 下加上 multiplex_profiles: true"
                .to_string(),
        );
    }
    let updated = match yaml_scalar(&updated, &["agent", "bot_mode_protocol"]) {
        Some(value) if !is_truthy(Some(&value)) => {
            upsert_yaml_line(&updated, &["agent", "bot_mode_protocol"], "true")
        }
        _ => updated,
    };
    write_file_atomically(&cfg_path, &updated)?;
    Ok(true)
}

/// 目录里带没带分身的身份文件。
fn has_profile_identity(dir: &Path) -> bool {
    PROFILE_IDENTITY_FILES
        .iter()
        .any(|marker| dir.join(marker).is_file())
}

/// 删到一半、或者已经删掉但目录还在的分身：Hermes 在 `profiles/.deleted/<id>` 留墓碑。
fn is_tombstoned(profiles_dir: &Path, bot_id: &str) -> bool {
    profiles_dir.join(".deleted").join(bot_id).exists()
}

/// 官方 Bot Mode 的名字记在 `ui_meta.hermes-bots.title`，`display_name` 是各处通用的显示名。
fn bot_name_in(profile_yaml: &str, id: &str) -> String {
    [
        &["ui_meta", "hermes-bots", "title"][..],
        &["display_name"][..],
        &["title"][..],
    ]
    .iter()
    .filter_map(|path| yaml_scalar(profile_yaml, path))
    .find(|name| !name.trim().is_empty())
    .unwrap_or_else(|| id.to_string())
}

/// 模型在 `config.yaml` 的 `model` 段下面（`model:` 换行后缩进两格的 `default:`），不是顶层的 `model:`。
fn bot_model_in(config_yaml: &str, profile_yaml: &str) -> Option<String> {
    yaml_scalar(config_yaml, &["model", "default"])
        .or_else(|| yaml_scalar(profile_yaml, &["model"]))
        .filter(|model| !model.trim().is_empty())
}

/// 简介没有写的时候，拿 SOUL.md 里第一行正文顶上。
fn prose_line_in(soul: &str) -> String {
    let mut in_fence = false;
    soul.lines()
        .map(str::trim)
        .filter(|line| {
            // 代码块里的内容不算简介
            if line.starts_with("```") {
                in_fence = !in_fence;
                return false;
            }
            !in_fence
        })
        .find(|line| !line.is_empty() && !line.starts_with('#'))
        .map(|line| line.chars().take(48).collect())
        .unwrap_or_default()
}

fn description_in(profile_yaml: &str, soul: &str) -> String {
    yaml_scalar(profile_yaml, &["description"])
        .map(|description| {
            description
                .trim()
                .chars()
                .take(MAX_DESCRIPTION_CHARS)
                .collect::<String>()
        })
        .filter(|description: &String| !description.is_empty())
        .unwrap_or_else(|| prose_line_in(soul))
}

fn named_bot(dir: &Path, id: &str) -> BotSummary {
    let profile_yaml = read_text(&dir.join("profile.yaml")).unwrap_or_default();
    let config_yaml = read_text(&dir.join("config.yaml")).unwrap_or_default();
    let soul = read_text(&dir.join("SOUL.md")).unwrap_or_default();
    BotSummary {
        id: id.to_string(),
        name: bot_name_in(&profile_yaml, id),
        description: description_in(&profile_yaml, &soul),
        model: bot_model_in(&config_yaml, &profile_yaml),
        is_default: false,
        has_soul: !soul.trim().is_empty(),
        busy: false,
    }
}

fn default_model_in(hermes_home: &Path, fallback_model: &str) -> Option<String> {
    let config_yaml = read_text(&hermes_home.join("config.yaml")).unwrap_or_default();
    bot_model_in(&config_yaml, "")
        .or_else(|| (!fallback_model.trim().is_empty()).then(|| fallback_model.to_string()))
}

/// 主分身的名字和简介是固定的：整个界面都叫它 Hermes，跟着节点配置改名反而对不上。
fn default_bot(hermes_home: &Path, fallback_model: &str) -> BotSummary {
    BotSummary {
        id: "default".to_string(),
        name: "Hermes".to_string(),
        description: "默认主控 Agent".to_string(),
        model: default_model_in(hermes_home, fallback_model),
        is_default: true,
        has_soul: read_text(&hermes_home.join("SOUL.md"))
            .is_some_and(|soul| !soul.trim().is_empty()),
        busy: false,
    }
}

/// 扫描本机 `~/.hermes` 与 `~/.hermes/profiles/*`，得到分身表。default 排第一，其余按代号排序。
pub fn scan_local_bots_in(hermes_home: &Path, fallback_model: &str) -> Vec<BotSummary> {
    let mut map = BTreeMap::new();
    map.insert("default".to_string(), default_bot(hermes_home, fallback_model));

    let profiles_dir = hermes_home.join("profiles");
    for entry in fs::read_dir(&profiles_dir).into_iter().flatten().flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let Some(folder) = path.file_name().and_then(|name| name.to_str()) else {
            continue;
        };
        // 代号不合法、没带身份文件、留了墓碑的目录都不是在用的分身
        let Ok(id) = validate_bot_id(folder) else {
            continue;
        };
        if id == "default" || is_tombstoned(&profiles_dir, &id) || !has_profile_identity(&path) {
            continue;
        }
        map.insert(id.clone(), named_bot(&path, &id));
    }

    let mut out = Vec::with_capacity(map.len());
    if let Some(default) = map.remove("default") {
        out.push(default);
    }
    out.extend(map.into_values());
    out
}

/// 从 `.env` 文本里取一个键的值。只看 `KEY=value` 这一行，认成对的引号和 `export ` 前缀，别的不碰。
fn env_value<'a>(raw: &'a str, key: &str) -> Option<&'a str> {
    raw.lines().find_map(|line| {
        let line = line.trim();
        let line = line.strip_prefix("export ").unwrap_or(line).trim();
        let (name, value) = line.split_once('=')?;
        if name.trim() != key {
            return None;
        }
        let value = value.trim();
        let unquoted = if value.len() >= 2
            && ((value.starts_with('"') && value.ends_with('"'))
                || (value.starts_with('\'') && value.ends_with('\'')))
        {
            &value[1..value.len() - 1]
        } else {
            value
        };
        (!unquoted.is_empty()).then_some(unquoted)
    })
}

/// 某个分身自己 `.env` 里的 `API_SERVER_KEY`。只解析这一项，文件里别的密钥不读也不用。
fn bot_gateway_key_in(hermes_home: &Path, bot_id: &str) -> Option<String> {
    let env_path = bot_dir_in(hermes_home, bot_id).ok()?.join(".env");
    let raw = read_text(&env_path)?;
    env_value(&raw, "API_SERVER_KEY").map(str::to_string)
}

/// 把节点连接派生到某个专家分身，发消息、定时任务、审批这些请求共用。
///
/// 多路复用的网关按每个分身自己的 `API_SERVER_KEY` 校验 `/p/<bot>/` 下的请求，节点里配的那把是 default 的。
/// 本机直连时分身的 `.env` 就在磁盘上，带着它自己的那把去请求；没有就沿用节点的。
/// 走 SSH 隧道的远端读不到那边的文件，只能用节点的。
pub fn scoped_profile_for_bot(
    profile: &ProfileConfig,
    bot_id: Option<&str>,
    hermes_home: &Path,
) -> Result<ProfileConfig, String> {
    let Some(bot) = secondary_bot_of(bot_id) else {
        return Ok(profile.clone());
    };
    let mut scoped = profile.scoped_to_bot(Some(bot))?;
    if is_direct_local_profile(&scoped) {
        if let Some(key) = bot_gateway_key_in(hermes_home, bot) {
            scoped.api_key = key;
        }
    }
    Ok(scoped)
}

async fn get_status(client: &Client, profile: &ProfileConfig, path: &str) -> Option<u16> {
    client
        .get(format!("{}{path}", profile.base_url))
        .bearer_auth(&profile.api_key)
        .timeout(ROUTE_PROBE_TIMEOUT)
        .send()
        .await
        .ok()
        .map(|response| response.status().as_u16())
}

/// 问网关：`/p/<bot>/` 通不通。
///
/// 返回 `None` 表示问不出结论（网关没响应）。回 401/403 时要再看一眼 default：
/// default 通、分身不通，说明网关认得这个分身、只是要它自己的密钥，路由本身是在的。
async fn route_probe(client: &Client, profile: &ProfileConfig, bot: &str) -> Option<bool> {
    let path = format!("/p/{}/v1/models", crate::hermes::encode_path(bot));
    match get_status(client, profile, &path).await? {
        200..=299 => Some(true),
        401 | 403 => match get_status(client, profile, "/v1/models").await {
            Some(200..=299) => Some(true),
            _ => None,
        },
        404 | 405 => Some(false),
        _ => None,
    }
}

/// 新建的分身要等运行中的网关把它接管过去才能路由。等一小会儿，超时不报错：界面会如实显示还没通。
pub async fn wait_until_served(client: &Client, profile: &ProfileConfig, bot: &str, max_wait: Duration) {
    let deadline = tokio::time::Instant::now() + max_wait;
    loop {
        if route_probe(client, profile, bot).await == Some(true) {
            return;
        }
        if tokio::time::Instant::now() >= deadline {
            return;
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
}

/// 在 JSON 对象里按路径取一个非空字符串。
fn json_str_at<'a>(item: &'a Value, path: &[&str]) -> Option<&'a str> {
    let mut node = item;
    for key in path {
        node = &node[*key];
    }
    node.as_str().filter(|value| !value.trim().is_empty())
}

/// 尝试从网关 HTTP `GET /api/profiles` 读运行态分身目录。Hermes 网关自己不提供这个接口
/// （仪表盘才有），取不到时返回 `None`。
pub async fn fetch_gateway_bots(
    client: &Client,
    profile: &ProfileConfig,
) -> Option<Vec<BotSummary>> {
    let response = client
        .get(format!("{}/api/profiles", profile.base_url))
        .bearer_auth(&profile.api_key)
        .timeout(BOT_API_TIMEOUT)
        .send()
        .await
        .ok()?;
    if !response.status().is_success() {
        return None;
    }
    let val = response.json::<Value>().await.ok()?;
    let arr = val
        .as_array()
        .or_else(|| val["profiles"].as_array())
        .or_else(|| val["data"].as_array())?;

    let mut list = Vec::new();
    for item in arr {
        let raw_id = item["id"]
            .as_str()
            .or_else(|| item["name"].as_str())
            .or_else(|| item["profile"].as_str())
            .unwrap_or("");
        let Ok(id) = validate_bot_id(raw_id) else {
            continue;
        };
        let is_default = id == "default" || item["is_default"].as_bool() == Some(true);
        let name = [
            &["bot_title"][..],
            &["title"][..],
            &["display_name"][..],
            &["name"][..],
        ]
        .iter()
        .filter_map(|path| json_str_at(item, path))
        .find(|name| !name.is_empty())
        .unwrap_or(if is_default { "Hermes" } else { &id })
        .to_string();
        let model = item["model"]
            .as_str()
            .or_else(|| item["model"]["default"].as_str())
            .filter(|model| !model.is_empty())
            .map(str::to_string);
        let busy = item["busy"].as_bool() == Some(true) || item["active"].as_bool() == Some(true);
        list.push(BotSummary {
            id,
            name,
            description: item["description"].as_str().unwrap_or("").to_string(),
            model,
            is_default,
            has_soul: true,
            busy,
        });
    }
    (!list.is_empty()).then_some(list)
}

/// 聚合得到当前节点的专家分身工作区状态：本机按目录扫描（网关给了在线状态就并进来），
/// 远端只能靠网关接口，拿不到就只有 default。
///
/// 多路复用的真实状态以问网关为准。配置里写没写 `multiplex_profiles` 只是意愿：
/// 新版本默认就开、不用写；写了 `true` 但没重启也不算数。
pub async fn list_bots_workspace_in(
    client: &Client,
    profile: &ProfileConfig,
    hermes_home: &Path,
) -> BotsWorkspaceState {
    let is_local = is_direct_local_profile(profile);
    let gateway_bots = fetch_gateway_bots(client, profile).await;

    let bots = if is_local {
        let mut local_list = scan_local_bots_in(hermes_home, &profile.model);
        if let Some(gw_list) = &gateway_bots {
            for gw in gw_list {
                match local_list.iter_mut().find(|bot| bot.id == gw.id) {
                    Some(existing) => {
                        existing.busy = gw.busy;
                        if existing.model.is_none() {
                            existing.model = gw.model.clone();
                        }
                    }
                    None => local_list.push(gw.clone()),
                }
            }
        }
        local_list
    } else {
        gateway_bots.clone().unwrap_or_else(|| {
            vec![BotSummary {
                id: "default".to_string(),
                name: profile.name.clone(),
                description: "默认主控 Agent".to_string(),
                model: Some(profile.model.clone()),
                is_default: true,
                has_soul: true,
                busy: false,
            }]
        })
    };

    let mut multiplex_enabled = if is_local {
        check_local_multiplex_in(hermes_home) || gateway_bots.is_some()
    } else {
        gateway_bots.is_some() || bots.len() >= 2
    };
    // 有具名分身就以网关的回答为准，问不出结论（网关没开）才退回配置
    if let Some(bot) = bots.iter().find(|bot| !bot.is_default) {
        if let Some(served) = route_probe(client, profile, &bot.id).await {
            multiplex_enabled = served;
        }
    }

    BotsWorkspaceState {
        bots,
        is_local_gateway: is_local,
        multiplex_enabled,
    }
}

pub async fn list_bots_workspace(client: &Client, profile: &ProfileConfig) -> BotsWorkspaceState {
    list_bots_workspace_in(client, profile, &hermes_home_dir()).await
}

/// 读取某个分身的 `SOUL.md`。文件不存在按空串处理。
pub fn read_local_bot_soul_in(hermes_home: &Path, bot_id: &str) -> Result<String, String> {
    let soul_path = bot_dir_in(hermes_home, bot_id)?.join("SOUL.md");
    match fs::read_to_string(&soul_path) {
        Ok(soul) => Ok(soul),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(e) => Err(format!("读取 {} 失败: {e}", soul_path.display())),
    }
}

/// 从 Finder、Dock 启动的应用 PATH 很短，用户装在 `~/.local/bin`、Homebrew 目录下的 hermes 找不到。
fn cli_search_path() -> Vec<PathBuf> {
    let mut entries = vec![
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
        dirs::home_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join(".local/bin"),
    ];
    if let Some(current) = std::env::var_os("PATH") {
        entries.extend(std::env::split_paths(&current));
    }
    entries
}

/// 在给定目录里找可执行的 `name`。
fn find_executable_in(dirs: impl IntoIterator<Item = PathBuf>, name: &str) -> Option<PathBuf> {
    dirs.into_iter().find_map(|dir| {
        let candidate = dir.join(name);
        let metadata = fs::metadata(&candidate).ok()?;
        let mut executable = metadata.is_file();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            executable &= metadata.permissions().mode() & 0o111 != 0;
        }
        executable.then_some(candidate)
    })
}

/// 用户机器上的 `hermes` 命令。找不到返回 `None`，调用方退回手工方式。
pub fn resolve_hermes_cli() -> Option<PathBuf> {
    find_executable_in(cli_search_path(), "hermes")
}

/// 跑一次 hermes CLI。返回 `None` 表示机器上没有这个命令；其余情况带着它的退出结果。
async fn run_hermes_cli(
    program: Option<&Path>,
    hermes_home: &Path,
    args: &[&str],
) -> Option<Result<(), String>> {
    let program = program?;
    let output = tokio::time::timeout(
        CLI_TIMEOUT,
        Command::new(program)
            .args(args)
            .env("HERMES_HOME", hermes_home)
            .kill_on_drop(true)
            .output(),
    )
    .await;
    Some(match output {
        Ok(Ok(output)) if output.status.success() => Ok(()),
        Ok(Ok(output)) => Err(format!(
            "hermes {} 失败: {}",
            args[..args.len().min(2)].join(" "),
            cli_failure(&output)
        )),
        Ok(Err(err)) if err.kind() == std::io::ErrorKind::NotFound => return None,
        Ok(Err(err)) => Err(format!("无法运行 hermes CLI: {err}")),
        Err(_) => Err("hermes CLI 超时未返回".to_string()),
    })
}

/// CLI 失败时最有信息量的一行：优先取标准错误里的最后一行。
fn cli_failure(output: &std::process::Output) -> String {
    let stderr = String::from_utf8_lossy(&output.stderr);
    let text = match stderr.trim().is_empty() {
        true => String::from_utf8_lossy(&output.stdout),
        false => stderr,
    };
    text.trim()
        .lines()
        .rev()
        .find(|line| !line.trim().is_empty())
        .unwrap_or("")
        .chars()
        .take(300)
        .collect()
}

/// 分身的 `.env` 里没有 `API_SERVER_KEY` 时补上节点的这把。新建的分身全靠它才能经 `/p/<bot>/` 访问：
/// 网关对具名分身不从 default 那里继承密钥，没有就一律拒绝。
fn ensure_gateway_key(env_path: &Path, gateway_key: &str) -> Result<(), String> {
    if gateway_key.trim().is_empty() {
        return Ok(());
    }
    let raw = read_text(env_path).unwrap_or_default();
    if env_value(&raw, "API_SERVER_KEY").is_some() {
        return Ok(());
    }
    let mut updated = raw;
    if !updated.is_empty() && !updated.ends_with('\n') {
        updated.push('\n');
    }
    updated.push_str("API_SERVER_KEY=");
    updated.push_str(gateway_key.trim());
    updated.push('\n');
    write_file_atomically(env_path, &updated)
        .map_err(|e| format!("分身已建好，但暂时还不能经 /p/ 路由访问：{e}"))
}

fn default_soul_template(id: &str, name: &str, description: &str) -> String {
    format!(
        "# {name} (@{id})\n\n你是团队中的专家分身 **{name}**。\n职责定位：{description}\n\n回答保持克制、准确、直击本质；当收到来自其他分身（`Message from 🤖 ...`）的协作请求时，直接给出你的专业结论。\n"
    )
}

fn update_input(id: &str, name: &str, description: &str, model: Option<&str>, soul: &str) -> UpdateBotInput {
    UpdateBotInput {
        id: id.to_string(),
        name: name.to_string(),
        description: description.to_string(),
        model: model.map(str::to_string),
        soul: soul.to_string(),
    }
}

/// 更新分身的 `profile.yaml`（显示名、简介、官方 Bot Mode 的标题标记）、绑定模型与 `SOUL.md`。
///
/// 几个文件都是按行改用得着的键，其余内容不动：官方桌面端写在 `profile.yaml` 里的头像、分组，
/// 以及 `config.yaml` 里成千行的配置都得留着。
/// default 只改 `SOUL.md`，它的显示名、简介、模型来自自己的配置。
pub fn write_bot_files_in(hermes_home: &Path, input: &UpdateBotInput) -> Result<BotSummary, String> {
    let id = validate_bot_id(&input.id)?;
    let target_dir = bot_dir_in(hermes_home, &id)?;
    if !target_dir.is_dir() {
        return Err(format!("分身 @{id} 不存在"));
    }

    let soul = input.soul.trim().to_string();
    if id == "default" {
        // 清空主分身的人格多半是误操作（比如内容没加载出来），不替用户删这个文件
        if soul.is_empty() {
            return Err("default 的 SOUL.md 不能清空；想停用它请直接编辑 ~/.hermes/SOUL.md".to_string());
        }
        fs::write(target_dir.join("SOUL.md"), &input.soul)
            .map_err(|e| format!("写入 SOUL.md 失败: {e}"))?;
        let mut summary = default_bot(hermes_home, "");
        summary.has_soul = true;
        return Ok(summary);
    }

    let clean_name = match input.name.trim() {
        "" => id.clone(),
        name => name.to_string(),
    };
    let clean_desc = input.description.trim().to_string();
    let clean_model = input
        .model
        .as_deref()
        .map(str::trim)
        .filter(|model| !model.is_empty())
        .map(str::to_string);

    let profile_path = target_dir.join("profile.yaml");
    let existing = read_text(&profile_path).unwrap_or_default();
    let mut updated = upsert_yaml_scalar(&existing, &["display_name"], &clean_name);
    // 官方 Bot Mode 读的是 ui_meta.hermes-bots.title，两处写成一样，两边的花名册才显示同一个名字
    updated = upsert_yaml_scalar(&updated, &["ui_meta", "hermes-bots", "title"], &clean_name);
    updated = upsert_yaml_scalar(&updated, &["description"], &clean_desc);
    // 简介由用户改过，就不再是自动生成的了
    if yaml_scalar(&updated, &["description_auto"]).is_some() {
        updated = upsert_yaml_scalar(&updated, &["description_auto"], "false");
    }
    if updated != existing {
        write_file_atomically(&profile_path, &updated)?;
    }

    if let Some(model) = &clean_model {
        let cfg_path = target_dir.join("config.yaml");
        let existing = read_text(&cfg_path).unwrap_or_default();
        let updated = upsert_yaml_scalar(&existing, &["model", "default"], model);
        if updated != existing {
            write_file_atomically(&cfg_path, &updated)?;
        }
    }

    let soul_body = match soul.is_empty() {
        true => default_soul_template(&id, &clean_name, &clean_desc),
        false => input.soul.clone(),
    };
    fs::write(target_dir.join("SOUL.md"), &soul_body)
        .map_err(|e| format!("写入 SOUL.md 失败: {e}"))?;

    Ok(BotSummary {
        id,
        name: clean_name,
        description: clean_desc,
        model: clean_model.or_else(|| bot_model_in(&read_text(&target_dir.join("config.yaml")).unwrap_or_default(), "")),
        is_default: false,
        has_soul: true,
        busy: false,
    })
}

/// 新建专家分身。
///
/// 优先交给本机的 `hermes profile create`：目录布局、技能、身份文件、通知运行中的网关接管，
/// 都由它按官方规矩办。机器上没有这个命令时，退回手工建一份最小可用的目录。
///
/// `gateway_key` 是节点连接的 API Key：分身的 `.env` 里没有 `API_SERVER_KEY` 时补上这一把。
pub async fn create_local_bot_in(
    hermes_home: &Path,
    cli: Option<&Path>,
    gateway_key: &str,
    input: CreateBotInput,
) -> Result<BotSummary, String> {
    let id = validate_new_bot_id(&input.id)?;
    let target_dir = bot_dir_in(hermes_home, &id)?;
    if target_dir.exists() {
        return Err(format!("分身 @{id} 已存在"));
    }

    // --no-alias：不在 ~/.local/bin 下生成同名命令，用户没要这个东西。
    // 老版本 CLI 不认这个参数，去掉它再试一次。
    if let Some(Err(_)) = run_hermes_cli(
        cli,
        hermes_home,
        &["profile", "create", &id, "--clone-from", "default", "--no-alias"],
    )
    .await
    {
        if !target_dir.exists() {
            let _ = run_hermes_cli(cli, hermes_home, &["profile", "create", &id, "--clone-from", "default"]).await;
        }
    }
    // CLI 没跑成也接着往下：它建到一半的目录在这里补齐，一点没建的在这里手工建
    fs::create_dir_all(&target_dir).map_err(|e| format!("创建分身目录失败: {e}"))?;

    // 沿用 default 的模型密钥，新分身才调得动模型
    let root_env = hermes_home.join(".env");
    let bot_env = target_dir.join(".env");
    if root_env.is_file() && !bot_env.exists() {
        fs::copy(&root_env, &bot_env).map_err(|e| format!("复制 .env 失败: {e}"))?;
    }
    ensure_gateway_key(&bot_env, gateway_key)?;

    write_bot_files_in(hermes_home, &update_input(&id, &input.name, &input.description, input.model.as_deref(), &input.soul))
}

pub async fn create_local_bot(
    hermes_home: &Path,
    gateway_key: &str,
    input: CreateBotInput,
) -> Result<BotSummary, String> {
    create_local_bot_in(hermes_home, resolve_hermes_cli().as_deref(), gateway_key, input).await
}

/// 删除本机的非 default 分身。
///
/// 有 hermes CLI 就听它的：分身正被网关占用、身份还没清算完，这些只有它知道，不能绕过去直接删目录。
/// CLI 执行失败时把原因带回去，目录原样留着。
pub async fn delete_local_bot_in(
    hermes_home: &Path,
    cli: Option<&Path>,
    bot_id: &str,
) -> Result<(), String> {
    let id = validate_bot_id(bot_id)?;
    if id == "default" {
        return Err("默认主分身不能删除".to_string());
    }
    if let Some(result) =
        run_hermes_cli(cli, hermes_home, &["profile", "delete", &id, "--yes"]).await
    {
        return result;
    }
    let target_dir = hermes_home.join("profiles").join(&id);
    if target_dir.exists() {
        fs::remove_dir_all(&target_dir).map_err(|e| format!("删除分身 @{id} 失败: {e}"))?;
    }
    Ok(())
}

pub async fn delete_local_bot(hermes_home: &Path, bot_id: &str) -> Result<(), String> {
    delete_local_bot_in(hermes_home, resolve_hermes_cli().as_deref(), bot_id).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex as StdMutex};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    /// 临时目录，测试结束整个删掉。分身相关的测试全都在这里造 `~/.hermes`，不碰真实的家目录。
    struct TempDir(PathBuf);

    impl TempDir {
        fn new(tag: &str) -> Self {
            static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
            let path = std::env::temp_dir().join(format!(
                "dermes-bots-{tag}-{}-{}",
                std::process::id(),
                SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
            ));
            let _ = fs::remove_dir_all(&path);
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }

        fn home(&self) -> PathBuf {
            self.0.join("hermes-home")
        }

        fn join(&self, relative: &str) -> PathBuf {
            self.0.join(relative)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn write(path: &Path, content: &str) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, content).unwrap();
    }

    fn node(base_url: &str, ssh_tunnel: Option<&str>) -> ProfileConfig {
        ProfileConfig {
            id: "node".to_string(),
            name: "Local Hermes".to_string(),
            base_url: base_url.to_string(),
            api_key: "node-gateway-key".to_string(),
            model: "hermes-agent".to_string(),
            ssh_tunnel: ssh_tunnel.map(str::to_string),
            transport: None,
        }
    }

    fn new_bot(id: &str, name: &str, description: &str, model: Option<&str>, soul: &str) -> CreateBotInput {
        CreateBotInput {
            id: id.to_string(),
            name: name.to_string(),
            description: description.to_string(),
            model: model.map(str::to_string),
            soul: soul.to_string(),
        }
    }

    /// 照真实安装里的 profile.yaml 造的样例：官方桌面端写的头像、分组，以及折成三行的简介
    const REAL_PROFILE_YAML: &str = "description: Inceptio 工程：车端只读运行态诊断、Voyager \n  远端既有容器中的源码分析与构建验证；车端写入/部署/启停需另行授权，\n  协调 inceptio-general。\ndescription_auto: false\nui_meta:\n  hermes-bots:\n    shape: orb:25\n    color: hsl(106 68% 58%)\n    imageKind: shape\n    title: 上海居住专员\n    created: 1797750852722\n  hermes-bots-groups:\n    version: 3\n    updatedAt: 1787471290992\n_ui_meta_revisions:\n  hermes-bots: 1\n";

    /// 照真实安装里的 config.yaml 造的样例："gateway" 字样在注释和别的键里都出现过
    const REAL_CONFIG_YAML: &str = "# gateway: 注释里也出现这个字样\nagent:\n  max_turns: 40\n  # bot_mode_protocol: true 注释掉的不算\nmodel:\n  provider: custom:zhipu-id\n  default: glm-5.3-flash\n  base_url: https://open.bigmodel.cn/api/coding/paas/v4\nplatforms:\n  feishu:\n    enabled: true\n  api_server:\n    # gateway: 下面这行别把它带偏\n    hermes_gateway_note: x\n    host: 127.0.0.1\n";

    #[test]
    fn validate_bot_id_follows_the_hermes_rule() {
        for good in ["a", "coder", "r2d2_bot", "inceptio-engineering", "u5bb6-u5ead-u751f-u6d3b-u5065-u5eb7-u4e13-u5458"] {
            assert_eq!(validate_bot_id(good).as_deref(), Ok(good), "{good}");
        }
        // 官方允许的 64 个字符刚好通过，首尾空白被去掉
        let longest = "a".repeat(MAX_BOT_ID_LEN);
        assert_eq!(validate_bot_id(&format!("  {longest}\n")).as_deref(), Ok(longest.as_str()));

        let rejected = [
            ("", "长度"),
            ("   ", "长度"),
            ("Coder", "小写字母或数字开头"),
            ("2B", "只能包含"),
            ("-lead", "小写字母或数字开头"),
            ("_lead", "小写字母或数字开头"),
            ("a.b", "只能包含"),
            ("a/b", "只能包含"),
            ("a/../x", "只能包含"),
            ("a b", "只能包含"),
            ("a;b", "只能包含"),
            ("a$(id)", "只能包含"),
            ("a`id`", "只能包含"),
            ("分身", "小写字母或数字开头"),
        ];
        for (bad, fragment) in rejected {
            let err = validate_bot_id(bad).unwrap_err();
            assert!(err.contains(fragment), "{bad:?}: {err}");
        }
        // 65 个字符超出官方上限
        let err = validate_bot_id(&"a".repeat(MAX_BOT_ID_LEN + 1)).unwrap_err();
        assert!(err.contains("长度"), "{err}");
    }

    #[test]
    fn new_bot_ids_reject_reserved_names() {
        let err = validate_new_bot_id(" default ").unwrap_err();
        assert!(err.contains("内置主分身"), "{err}");
        // hermes 是 default 在 /p/hermes/ 下的别名，占了它 @hermes 会改道
        for reserved in RESERVED_BOT_IDS.iter().filter(|id| **id != "default") {
            let err = validate_new_bot_id(reserved).unwrap_err();
            assert!(err.contains("保留名"), "{reserved}: {err}");
        }
        assert_eq!(validate_new_bot_id(" coder ").as_deref(), Ok("coder"));
    }

    #[test]
    fn hermes_home_follows_hermes_home_env() {
        let fallback = Some(PathBuf::from("/Users/me"));
        assert_eq!(hermes_home_from(Some("/tmp/hh"), fallback.clone()), PathBuf::from("/tmp/hh"));
        // 设了但全是空白，等于没设
        assert_eq!(hermes_home_from(Some("  "), fallback), PathBuf::from("/Users/me/.hermes"));
        assert_eq!(hermes_home_from(None, None), PathBuf::from("./.hermes"));
    }

    #[test]
    fn direct_local_profile_is_loopback_without_a_tunnel() {
        assert!(is_direct_local_profile(&node("http://127.0.0.1:8642", None)));
        assert!(is_direct_local_profile(&node("http://localhost:8642", None)));
        assert!(is_direct_local_profile(&node("http://[::1]:8642", None)));
        assert!(is_direct_local_profile(&node("http://127.0.0.1:8642/p/coder", Some("   "))));
        // 空白隧道等于没有隧道；配了隧道、或者主机不是回环地址，都算远端
        assert!(!is_direct_local_profile(&node("http://127.0.0.1:18642", Some("ssh -N -L 18642:127.0.0.1:8642 u@h"))));
        assert!(!is_direct_local_profile(&node("https://hermes.example.com", None)));
        assert!(!is_direct_local_profile(&node("不是地址", None)));
    }

    #[test]
    fn bot_dir_refuses_ids_that_could_escape_the_profiles_dir() {
        let home = Path::new("/Users/me/.hermes");
        assert_eq!(bot_dir_in(home, "default").unwrap(), PathBuf::from("/Users/me/.hermes"));
        assert_eq!(bot_dir_in(home, " coder ").unwrap(), PathBuf::from("/Users/me/.hermes/profiles/coder"));
        for bad in ["../.ssh", "..", "/etc", "a/../../b"] {
            assert!(bot_dir_in(home, bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn yaml_scalar_reads_nested_wrapped_and_quoted_values() {
        // 嵌套的官方标题、折成三行的简介
        assert_eq!(yaml_scalar(REAL_PROFILE_YAML, &["ui_meta", "hermes-bots", "title"]).as_deref(), Some("上海居住专员"));
        assert_eq!(
            yaml_scalar(REAL_PROFILE_YAML, &["description"]).as_deref(),
            Some("Inceptio 工程：车端只读运行态诊断、Voyager 远端既有容器中的源码分析与构建验证；车端写入/部署/启停需另行授权， 协调 inceptio-general。")
        );
        // 同名但更深一层的 hermes-bots 不是 ui_meta 的下一级
        assert_eq!(yaml_scalar(REAL_PROFILE_YAML, &["hermes-bots"]), None);
        assert_eq!(yaml_scalar(REAL_PROFILE_YAML, &["ui_meta", "hermes-bots", "groups"]), None);
        // title 在更深一层（hermes-bots 下面），不是 ui_meta 的直接子键
        assert_eq!(yaml_scalar(REAL_PROFILE_YAML, &["ui_meta", "title"]), None);
        assert_eq!(yaml_scalar(REAL_PROFILE_YAML, &["description_auto"]).as_deref(), Some("false"));

        // 模型在 model 段下面；顶层的 model: 本身没有值
        assert_eq!(yaml_scalar(REAL_CONFIG_YAML, &["model"]).as_deref(), None);
        assert_eq!(yaml_scalar(REAL_CONFIG_YAML, &["model", "default"]).as_deref(), Some("glm-5.3-flash"));
        assert_eq!(yaml_scalar(REAL_CONFIG_YAML, &["model", "base_url"]).as_deref(), Some("https://open.bigmodel.cn/api/coding/paas/v4"));
        assert_eq!(yaml_scalar(REAL_CONFIG_YAML, &["agent", "max_turns"]).as_deref(), Some("40"));
        // 注释里的、以及更深一层的同名键都不算顶层键
        assert_eq!(yaml_scalar(REAL_CONFIG_YAML, &["gateway"]), None);
        assert_eq!(yaml_scalar(REAL_CONFIG_YAML, &["agent", "bot_mode_protocol"]), None);
        assert_eq!(yaml_scalar(REAL_CONFIG_YAML, &["api_server"]), None);

        let quoted = "a: \"x # 不是注释\"\nb: 'it''s'\nc: null\nd: ~\ne:\nf: bare value # 行内注释\ng: \"\"\nh: |\n  第一行\n  第二行\ni: after\n";
        assert_eq!(yaml_scalar(quoted, &["a"]).as_deref(), Some("x # 不是注释"));
        assert_eq!(yaml_scalar(quoted, &["b"]).as_deref(), Some("it's"));
        for empty in ["c", "d", "e", "g", "h"] {
            assert_eq!(yaml_scalar(quoted, &[empty]), None, "{empty}");
        }
        assert_eq!(yaml_scalar(quoted, &["f"]).as_deref(), Some("bare value"));
        assert_eq!(yaml_scalar(quoted, &["i"]).as_deref(), Some("after"));
        assert_eq!(yaml_scalar("", &["x"]), None);
    }

    #[test]
    fn upsert_replaces_a_value_in_place_and_leaves_every_other_line_alone() {
        let updated = upsert_yaml_scalar(REAL_PROFILE_YAML, &["description"], "新的 \"简介\"");
        let expected = REAL_PROFILE_YAML.replacen(
            "description: Inceptio 工程：车端只读运行态诊断、Voyager \n  远端既有容器中的源码分析与构建验证；车端写入/部署/启停需另行授权，\n  协调 inceptio-general。\n",
            "description: \"新的 \\\"简介\\\"\"\n",
            1,
        );
        // 折行的旧简介整段换成一行，头像、分组、修订号一个字符都没动
        assert_eq!(updated, expected);
        assert_eq!(yaml_scalar(&updated, &["ui_meta", "hermes-bots", "shape"]).as_deref(), Some("orb:25"));

        let updated = upsert_yaml_scalar(&updated, &["ui_meta", "hermes-bots", "title"], "家庭生活健康专员");
        assert_eq!(yaml_scalar(&updated, &["ui_meta", "hermes-bots", "title"]).as_deref(), Some("家庭生活健康专员"));
        assert!(updated.contains("    imageKind: shape\n    title: \"家庭生活健康专员\"\n    created: 1797750852722\n"));

        // 模型：只换 model 段里的 default 一行
        let updated = upsert_yaml_scalar(REAL_CONFIG_YAML, &["model", "default"], "gpt-6.3-astra");
        assert_eq!(updated, REAL_CONFIG_YAML.replacen("  default: glm-5.3-flash\n", "  default: \"gpt-6.3-astra\"\n", 1));

        // 反复写同一个值结果不再变化
        assert_eq!(upsert_yaml_scalar(&updated, &["model", "default"], "gpt-6.3-astra"), updated);

        // 块标量整体被替换，原来缩进的正文不会留下来变成孤儿行
        let block = "note: |\n  第一行\n\n  第三行\nnext: 1\n";
        assert_eq!(upsert_yaml_scalar(block, &["note"], "x"), "note: \"x\"\nnext: 1\n");
    }

    #[test]
    fn upsert_adds_missing_keys_where_they_belong() {
        // 顶层缺 gateway 段：接在文件末尾，原有内容逐字不变
        let updated = upsert_yaml_scalar(REAL_CONFIG_YAML, &["gateway", "multiplex_profiles"], "true");
        assert_eq!(updated, format!("{REAL_CONFIG_YAML}gateway:\n  multiplex_profiles: \"true\"\n"));

        // 已有 gateway 段：插进这一段里，缩进跟着它原来的子键走，下一段顶上的注释留在原位
        let config = "model:\n    default: a\n\n# platforms 的说明\nplatforms:\n    enabled: true\ngateway:\n    host: 127.0.0.1\n    # port: 8642\n\n# agent 的说明\nagent:\n    max_turns: 3\n";
        let updated = upsert_yaml_scalar(config, &["gateway", "multiplex_profiles"], "true");
        assert_eq!(
            updated,
            "model:\n    default: a\n\n# platforms 的说明\nplatforms:\n    enabled: true\ngateway:\n    host: 127.0.0.1\n    # port: 8642\n    multiplex_profiles: \"true\"\n\n# agent 的说明\nagent:\n    max_turns: 3\n"
        );
        // 空的段、没有结尾换行的文件
        assert_eq!(upsert_yaml_scalar("gateway:\nagent:\n  a: 1", &["gateway", "multiplex_profiles"], "true"), "gateway:\n  multiplex_profiles: \"true\"\nagent:\n  a: 1\n");

        // 中间层也缺：逐层补出来，挂在 profile.yaml 末尾
        let updated = upsert_yaml_scalar("description: \"x\"\n", &["ui_meta", "hermes-bots", "title"], "Coder");
        assert_eq!(updated, "description: \"x\"\nui_meta:\n  hermes-bots:\n    title: \"Coder\"\n");

        // hermes-bots 已有但还没有 title：补在它这一段的末尾，不串到旁边的 hermes-bots-groups 里
        let profile = "ui_meta:\n  hermes-bots:\n    groups: []\n    group: null\n  hermes-bots-groups:\n    version: 3\n";
        let updated = upsert_yaml_scalar(profile, &["ui_meta", "hermes-bots", "title"], "General");
        assert_eq!(updated, "ui_meta:\n  hermes-bots:\n    groups: []\n    group: null\n    title: \"General\"\n  hermes-bots-groups:\n    version: 3\n");

        // 空的行内对象展开成块写法
        let updated = upsert_yaml_scalar("ui_meta: {}\n", &["ui_meta", "hermes-bots", "title"], "Coder");
        assert_eq!(updated, "ui_meta:\n  hermes-bots:\n    title: \"Coder\"\n");

        // 空文件、带换行的空文件
        assert_eq!(upsert_yaml_scalar("", &["a"], "1"), "a: \"1\"\n");
        assert_eq!(upsert_yaml_scalar("\n", &["a"], "1"), "\na: \"1\"\n");
    }

    #[test]
    fn upsert_declines_layouts_it_cannot_edit_safely() {
        // 中间层已经是一个值，往里塞键会改坏文件：原样返回
        let flow = "ui_meta: {hermes-bots: {title: old}}\nother: 1\n";
        assert_eq!(upsert_yaml_scalar(flow, &["ui_meta", "hermes-bots", "title"], "new"), flow);
        let scalar = "ui_meta: 不是映射\nother: 1\n";
        assert_eq!(upsert_yaml_scalar(scalar, &["ui_meta", "hermes-bots"], "new"), scalar);
    }

    #[test]
    fn enable_multiplex_edits_only_the_gateway_section() {
        let dir = TempDir::new("multiplex");
        let home = dir.home();

        // 配置里写的是旧版的 false（新版已把它当成没设）：一样要补上明确的 true
        write(
            &home.join("config.yaml"),
            &format!("{REAL_CONFIG_YAML}gateway:\n  host: 127.0.0.1\n  multiplex_profiles: false\nagent_bot: 1\n"),
        );
        assert!(!check_local_multiplex_in(&home));
        assert_eq!(enable_local_multiplex_in(&home).unwrap(), true);
        let after = fs::read_to_string(home.join("config.yaml")).unwrap();
        assert!(after.contains("gateway:\n  host: 127.0.0.1\n  multiplex_profiles: true\nagent_bot: 1\n"), "{after}");
        // 写进去的是布尔的 true，不是字符串 "true"
        assert!(after.lines().any(|line| line == "  multiplex_profiles: true"), "{after}");
        assert!(!after.contains("\"true\""), "{after}");
        // 前面那些带 "gateway" 字样的注释和别的键都没被动过
        assert!(after.starts_with(REAL_CONFIG_YAML));
        // bot_mode_protocol 没明确关过，就不往 agent 段里写
        assert_eq!(yaml_scalar(&after, &["agent", "bot_mode_protocol"]), None);
        assert!(check_local_multiplex_in(&home));
        // 已经是 true：不改文件
        assert_eq!(enable_local_multiplex_in(&home).unwrap(), false);
        assert_eq!(fs::read_to_string(home.join("config.yaml")).unwrap(), after);

        // 明确关过 bot_mode_protocol：改回 true，agent 段其余的键不动
        write(
            &home.join("config.yaml"),
            "agent:\n  max_turns: 40\n  bot_mode_protocol: false\n",
        );
        assert_eq!(enable_local_multiplex_in(&home).unwrap(), true);
        let after = fs::read_to_string(home.join("config.yaml")).unwrap();
        assert_eq!(after, "agent:\n  max_turns: 40\n  bot_mode_protocol: true\ngateway:\n  multiplex_profiles: true\n");
        // 以前写成带引号字符串的也按开着算，不会再动文件
        write(&home.join("config.yaml"), "gateway:\n  multiplex_profiles: \"true\"\n");
        assert!(check_local_multiplex_in(&home));
        assert_eq!(enable_local_multiplex_in(&home).unwrap(), false);

        // 顶层的同名别名也算开启过
        write(&home.join("config.yaml"), "multiplex_profiles: yes\n");
        assert!(check_local_multiplex_in(&home));
        // 写着 false 不算
        write(&home.join("config.yaml"), "multiplex_profiles: false\n");
        assert!(!check_local_multiplex_in(&home));
        // 没有 config.yaml
        assert!(!check_local_multiplex_in(&dir.join("nowhere")));
    }

    #[cfg(unix)]
    #[test]
    fn rewriting_config_keeps_it_private() {
        use std::os::unix::fs::PermissionsExt;
        let dir = TempDir::new("multiplex-mode");
        let home = dir.home();
        write(&home.join("config.yaml"), "agent:\n  a: 1\n");
        fs::set_permissions(home.join("config.yaml"), fs::Permissions::from_mode(0o644)).unwrap();
        enable_local_multiplex_in(&home).unwrap();
        let mode = |path: PathBuf| fs::metadata(path).unwrap().permissions().mode() & 0o777;
        // 原来是 0644 的还是 0644
        assert_eq!(mode(home.join("config.yaml")), 0o644);
        // 同目录下不留临时文件
        let names: Vec<String> = fs::read_dir(&home).unwrap().map(|entry| entry.unwrap().file_name().to_string_lossy().to_string()).collect();
        assert_eq!(names, vec!["config.yaml".to_string()]);
    }

    #[test]
    fn scan_lists_default_first_then_named_profiles() {
        let dir = TempDir::new("scan");
        let home = dir.home();
        write(&home.join("config.yaml"), REAL_CONFIG_YAML);
        write(&home.join("SOUL.md"), "# Hermes\n你是统筹。\n");
        write(&home.join(".env"), "API_SERVER_KEY=root-key\nOPENROUTER_API_KEY=or-key\n");

        let profiles = home.join("profiles");
        write(&profiles.join("coder/profile.yaml"), REAL_PROFILE_YAML);
        write(&profiles.join("coder/config.yaml"), REAL_CONFIG_YAML);
        write(&profiles.join("coder/SOUL.md"), "# coder\n\n负责并发安全审计。\n");
        // 没写简介：拿 SOUL.md 的第一行正文顶上；没有 profile.yaml 就用代号当名字
        write(&profiles.join("reviewer/SOUL.md"), "# Reviewer\n\n```\n不是正文\n```\n负责挑刺与反例。\n");
        // 既有通用显示名、又有官方 Bot Mode 标题：花名册里显示后者
        write(&profiles.join("writer/profile.yaml"), "display_name: 写手\nui_meta:\n  hermes-bots:\n    title: 首席写手\n");
        // 官方把中文名编码成 uXXXX，长度超过 30：照样要认
        write(&profiles.join("u4e0a-u6d77/profile.yaml"), "ui_meta:\n  hermes-bots:\n    title: \"上海居住\"\n");
        // 这些都不是在用的分身：留了墓碑的、没带身份文件的、代号不合法的
        write(&profiles.join("ghost/config.yaml"), "model:\n  default: x\n");
        write(&profiles.join(".deleted/ghost"), "deleted\n");
        write(&profiles.join("logs-cache/keep"), "");
        write(&profiles.join("Bad-Name/config.yaml"), "");

        let bots = scan_local_bots_in(&home, "fallback-model");

        let ids: Vec<&str> = bots.iter().map(|bot| bot.id.as_str()).collect();
        assert_eq!(ids, ["default", "coder", "reviewer", "u4e0a-u6d77", "writer"]);
        let by_id = |id: &str| bots.iter().find(|bot| bot.id == id).unwrap();

        let default = by_id("default");
        assert!(default.is_default);
        assert_eq!((default.name.as_str(), default.description.as_str()), ("Hermes", "默认主控 Agent"));
        assert_eq!(default.model.as_deref(), Some("glm-5.3-flash"));
        assert!(default.has_soul);

        let coder = by_id("coder");
        assert_eq!(coder.name, "上海居住专员");
        assert!(coder.description.starts_with("Inceptio 工程：") && coder.description.ends_with("协调 inceptio-general。"), "{}", coder.description);
        assert_eq!(coder.model.as_deref(), Some("glm-5.3-flash"));
        assert!(coder.has_soul && !coder.is_default);

        let reviewer = by_id("reviewer");
        assert_eq!((reviewer.name.as_str(), reviewer.description.as_str()), ("reviewer", "负责挑刺与反例。"));
        assert_eq!(reviewer.model, None);

        assert_eq!(by_id("u4e0a-u6d77").name, "上海居住");
        assert_eq!(by_id("writer").name, "首席写手");
        assert!(!by_id("u4e0a-u6d77").has_soul);

        // 没有 default 的模型配置时退回节点自己的模型；连 SOUL.md 都没有就没有人格
        let bare = TempDir::new("scan-bare");
        write(&bare.home().join("profiles/notes/.env"), "X=1\n");
        let bots = scan_local_bots_in(&bare.home(), "fallback-model");
        assert_eq!(bots.len(), 2);
        assert_eq!(bots[0].model.as_deref(), Some("fallback-model"));
        assert!(!bots[0].has_soul);
        assert_eq!(bots[1].id, "notes");
    }

    #[test]
    fn env_value_reads_only_the_requested_key() {
        let raw = "# 注释\nAPI_SERVER_KEY=plain-key\nexport OPENROUTER_API_KEY=\"quoted key\"\nOTHER='single'\nEMPTY=\nAPI_SERVER_KEY_EXTRA=nope\n";
        assert_eq!(env_value(raw, "API_SERVER_KEY"), Some("plain-key"));
        assert_eq!(env_value(raw, "OPENROUTER_API_KEY"), Some("quoted key"));
        assert_eq!(env_value(raw, "OTHER"), Some("single"));
        assert_eq!(env_value(raw, "EMPTY"), None);
        // 前缀相同的别的键不能被当成它
        assert_eq!(env_value(raw, "API_SERVER_KEY_EXTRA"), Some("nope"));
        assert_eq!(env_value(raw, "MISSING"), None);
    }

    #[test]
    fn scoped_profile_uses_the_bots_own_gateway_key_on_a_local_node() {
        let dir = TempDir::new("scoped");
        let home = dir.home();
        write(&home.join("profiles/biz/.env"), "OPENROUTER_API_KEY=x\nAPI_SERVER_KEY=\"biz-own-key\"\n");
        write(&home.join("profiles/noclue/.env"), "OPENROUTER_API_KEY=x\n");

        // 分身自己有密钥：带它自己的那把
        let scoped = scoped_profile_for_bot(&node("http://127.0.0.1:8642", None), Some("biz"), &home).unwrap();
        assert_eq!((scoped.base_url.as_str(), scoped.api_key.as_str()), ("http://127.0.0.1:8642/p/biz", "biz-own-key"));
        // 分身没有密钥（Dermes 新建的分身与 default 共用一把）：沿用节点的
        let scoped = scoped_profile_for_bot(&node("http://127.0.0.1:8642", None), Some("noclue"), &home).unwrap();
        assert_eq!(scoped.api_key, "node-gateway-key");
        // 读不到分身目录也一样
        let scoped = scoped_profile_for_bot(&node("http://127.0.0.1:8642", None), Some("ghost"), &home).unwrap();
        assert_eq!(scoped.api_key, "node-gateway-key");

        // 远端节点读不到那边的 .env，只用节点的密钥
        let remote = node("http://127.0.0.1:18642", Some("ssh -N -L 18642:127.0.0.1:8642 u@h"));
        let scoped = scoped_profile_for_bot(&remote, Some("biz"), &home).unwrap();
        assert_eq!((scoped.base_url.as_str(), scoped.api_key.as_str()), ("http://127.0.0.1:18642/p/biz", "node-gateway-key"));

        // default 或者没指定分身：原样返回
        for bot in [None, Some(""), Some("default")] {
            let scoped = scoped_profile_for_bot(&node("http://127.0.0.1:8642", None), bot, &home).unwrap();
            assert_eq!((scoped.base_url.as_str(), scoped.api_key.as_str()), ("http://127.0.0.1:8642", "node-gateway-key"));
        }
        // 代号不合法：报错，不派生
        let err = scoped_profile_for_bot(&node("http://127.0.0.1:8642", None), Some("../biz"), &home).unwrap_err();
        assert!(err.starts_with("分身代号"), "{err}");
    }

    #[test]
    fn writing_a_bot_preserves_official_metadata_and_sets_model() {
        let dir = TempDir::new("write");
        let home = dir.home();
        let bot = home.join("profiles/coder");
        write(&bot.join("profile.yaml"), REAL_PROFILE_YAML);
        write(&bot.join("config.yaml"), REAL_CONFIG_YAML);

        let summary = write_bot_files_in(
            &home,
            &update_input("coder", " Rust 架构师 ", " 负责并发安全审计 ", Some(" gpt-6.3-astra "), ""),
        )
        .unwrap();

        let profile_yaml = fs::read_to_string(bot.join("profile.yaml")).unwrap();
        assert_eq!(
            profile_yaml,
            REAL_PROFILE_YAML
                .replacen("description: Inceptio 工程：车端只读运行态诊断、Voyager \n  远端既有容器中的源码分析与构建验证；车端写入/部署/启停需另行授权，\n  协调 inceptio-general。\n", "description: \"负责并发安全审计\"\n", 1)
                .replacen("    title: 上海居住专员\n", "    title: \"Rust 架构师\"\n", 1)
                .replacen("description_auto: false\n", "description_auto: \"false\"\n", 1)
                + "display_name: \"Rust 架构师\"\n"
        );
        // 头像形状、颜色、创建时间、分组版本号都还在
        for kept in ["shape: orb:25", "color: hsl(106 68% 58%)", "created: 1797750852722", "version: 3"] {
            assert!(profile_yaml.contains(kept), "{kept}");
        }
        // config.yaml 只多了 model.default 这一处改动
        let config_yaml = fs::read_to_string(bot.join("config.yaml")).unwrap();
        assert_eq!(config_yaml, REAL_CONFIG_YAML.replacen("  default: glm-5.3-flash\n", "  default: \"gpt-6.3-astra\"\n", 1));
        // 没给人格：按代号、名字、简介生成模板
        let soul = fs::read_to_string(bot.join("SOUL.md")).unwrap();
        assert!(soul.starts_with("# Rust 架构师 (@coder)\n\n你是团队中的专家分身 **Rust 架构师**。\n职责定位：负责并发安全审计\n"), "{soul}");

        assert_eq!(
            serde_json::to_value(&summary).unwrap(),
            serde_json::json!({
                "id": "coder", "name": "Rust 架构师", "description": "负责并发安全审计",
                "model": "gpt-6.3-astra", "isDefault": false, "hasSoul": true, "busy": false,
            })
        );
        // 扫描读回来的就是刚写进去的
        let scanned = scan_local_bots_in(&home, "fallback").remove(1);
        assert_eq!(scanned, summary);

        // 再改一次：不带模型时不动 config.yaml；给了人格就原样写入
        fs::remove_file(bot.join("profile.yaml")).unwrap();
        write(&bot.join("profile.yaml"), "description: \"旧简介\"\ndescription_auto: true\n");
        let summary = write_bot_files_in(&home, &update_input("coder", "", "新简介", None, "# 我的人格\n")).unwrap();
        assert_eq!(fs::read_to_string(bot.join("config.yaml")).unwrap(), config_yaml);
        assert_eq!(summary.model.as_deref(), Some("gpt-6.3-astra"));
        // 没给名字就用代号
        assert_eq!(summary.name, "coder");
        let profile_yaml = fs::read_to_string(bot.join("profile.yaml")).unwrap();
        assert_eq!(profile_yaml, "description: \"新简介\"\ndescription_auto: \"false\"\ndisplay_name: \"coder\"\nui_meta:\n  hermes-bots:\n    title: \"coder\"\n");
        assert_eq!(fs::read_to_string(bot.join("SOUL.md")).unwrap(), "# 我的人格\n");

        // default 只改 SOUL.md：名字、简介、模型都不写进它的配置
        write(&home.join("config.yaml"), REAL_CONFIG_YAML);
        write(&home.join("profile.yaml"), "display_name: General\n");
        let summary = write_bot_files_in(&home, &update_input("default", "改名", "简介", Some("别的模型"), "# 主分身人格\n")).unwrap();
        assert_eq!(fs::read_to_string(home.join("SOUL.md")).unwrap(), "# 主分身人格\n");
        assert_eq!(fs::read_to_string(home.join("profile.yaml")).unwrap(), "display_name: General\n");
        assert_eq!(fs::read_to_string(home.join("config.yaml")).unwrap(), REAL_CONFIG_YAML);
        assert_eq!((summary.name.as_str(), summary.model.as_deref()), ("Hermes", Some("glm-5.3-flash")));
        assert!(summary.is_default && summary.has_soul);
        // 不许把主分身的人格清空
        let err = write_bot_files_in(&home, &update_input("default", "Hermes", "", None, "  ")).unwrap_err();
        assert!(err.contains("不能清空"), "{err}");

        // 不存在的分身、不合法的代号
        let err = write_bot_files_in(&home, &update_input("ghost", "", "", None, "x")).unwrap_err();
        assert!(err.contains("@ghost 不存在"), "{err}");
        assert!(write_bot_files_in(&home, &update_input("../x", "", "", None, "x")).is_err());
    }

    #[tokio::test]
    async fn create_without_the_cli_builds_a_working_profile_by_hand() {
        let dir = TempDir::new("create-manual");
        let home = dir.home();
        write(&home.join(".env"), "OPENROUTER_API_KEY=or-key\n");
        write(&home.join("config.yaml"), REAL_CONFIG_YAML);

        let created = create_local_bot_in(&home, None, "node-gateway-key", new_bot(" coder ", "Rust 架构师", "负责并发安全审计", Some("gpt-6.3-astra"), ""))
            .await
            .unwrap();
        assert_eq!(created.id, "coder");
        assert_eq!(created.model.as_deref(), Some("gpt-6.3-astra"));

        let bot = home.join("profiles/coder");
        // 沿用了 default 的模型密钥，并补上网关密钥：两样都有才能经 /p/coder/ 用起来
        let env = fs::read_to_string(bot.join(".env")).unwrap();
        assert!(env.contains("OPENROUTER_API_KEY=or-key\n") && env.contains("API_SERVER_KEY=node-gateway-key\n"), "{env}");
        assert_eq!(env_value(&env, "API_SERVER_KEY"), Some("node-gateway-key"));
        assert_eq!(fs::read_to_string(bot.join("config.yaml")).unwrap(), "model:\n  default: \"gpt-6.3-astra\"\n");
        assert_eq!(yaml_scalar(&fs::read_to_string(bot.join("profile.yaml")).unwrap(), &["ui_meta", "hermes-bots", "title"]).as_deref(), Some("Rust 架构师"));
        assert!(bot.join("SOUL.md").is_file());

        // 同目录下不留临时文件
        let mut names: Vec<String> = fs::read_dir(&bot).unwrap().map(|entry| entry.unwrap().file_name().to_string_lossy().to_string()).collect();
        names.sort();
        assert_eq!(names, [".env", "SOUL.md", "config.yaml", "profile.yaml"]);

        // 已存在、保留名都不许再建，家目录里不多出任何东西
        let err = create_local_bot_in(&home, None, "k", new_bot("coder", "", "", None, "")).await.unwrap_err();
        assert!(err.contains("@coder 已存在"), "{err}");
        let err = create_local_bot_in(&home, None, "k", new_bot("hermes", "", "", None, "")).await.unwrap_err();
        assert!(err.contains("保留名"), "{err}");
        let err = create_local_bot_in(&home, None, "k", new_bot("../evil", "", "", None, "")).await.unwrap_err();
        assert!(err.starts_with("分身代号"), "{err}");
        let mut names: Vec<String> = fs::read_dir(home.join("profiles")).unwrap().map(|entry| entry.unwrap().file_name().to_string_lossy().to_string()).collect();
        names.sort();
        assert_eq!(names, ["coder"]);

        // default 的 .env 里本来就有网关密钥：拷过来就够了，不会再补一行
        write(&home.join(".env"), "API_SERVER_KEY=root-key\n");
        create_local_bot_in(&home, None, "node-gateway-key", new_bot("writer", "写手", "", None, "")).await.unwrap();
        let env = fs::read_to_string(home.join("profiles/writer/.env")).unwrap();
        assert_eq!(env, "API_SERVER_KEY=root-key\n");
    }

    /// 一个假的 hermes 命令：记下收到的参数和 HERMES_HOME，按官方 CLI 的大致样子建出目录。
    /// 同目录下放了 `refuse` 文件就模拟 CLI 拒绝执行。
    fn fake_cli(dir: &TempDir) -> PathBuf {
        let script = dir.join("bin/hermes");
        write(
            &script,
            "#!/bin/sh\nhere=$(cd \"$(dirname \"$0\")\" && pwd)\necho \"$HERMES_HOME|$*\" >> \"$here/../cli.log\"\nid=\"$3\"\nif [ -f \"$here/../refuse\" ]; then echo \"Error: profile '$id' is busy\" >&2; exit 1; fi\nif [ \"$2\" = create ]; then\n  mkdir -p \"$HERMES_HOME/profiles/$id\"\n  printf 'OPENROUTER_API_KEY=cli-key\\nAPI_SERVER_KEY=made-by-cli\\n' > \"$HERMES_HOME/profiles/$id/.env\"\n  printf 'model:\\n  provider: custom\\n  default: glm-5.3-flash\\n' > \"$HERMES_HOME/profiles/$id/config.yaml\"\n  printf 'description: CLI 写的简介\\n' > \"$HERMES_HOME/profiles/$id/profile.yaml\"\nfi\nexit 0\n",
        );
        let mut perms = fs::metadata(&script).unwrap().permissions();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            perms.set_mode(0o755);
        }
        fs::set_permissions(&script, perms).unwrap();
        script
    }

    #[tokio::test]
    async fn create_uses_the_hermes_cli_when_available() {
        let dir = TempDir::new("create-cli");
        let home = dir.home();
        write(&home.join(".env"), "API_SERVER_KEY=root-key\n");

        let created = create_local_bot_in(&home, Some(&fake_cli(&dir)), "node-gateway-key", new_bot("coder", "Rust 架构师", "负责并发安全审计", Some("gpt-6.3-astra"), "# 我的人格\n"))
            .await
            .unwrap();

        // 走的是官方的克隆创建，HERMES_HOME 指到当前这个家目录，不生成同名命令
        let log = fs::read_to_string(dir.join("cli.log")).unwrap();
        assert_eq!(log, format!("{}|profile create coder --clone-from default --no-alias\n", home.display()));
        let bot = home.join("profiles/coder");
        // CLI 拷过来的密钥原样保留，不被节点的密钥盖掉
        assert_eq!(fs::read_to_string(bot.join(".env")).unwrap(), "OPENROUTER_API_KEY=cli-key\nAPI_SERVER_KEY=made-by-cli\n");
        // config.yaml 里 CLI 写的其他键不动，只有 default 被换成绑定的模型
        assert_eq!(fs::read_to_string(bot.join("config.yaml")).unwrap(), "model:\n  provider: custom\n  default: \"gpt-6.3-astra\"\n");
        assert_eq!(fs::read_to_string(bot.join("SOUL.md")).unwrap(), "# 我的人格\n");
        assert_eq!(created.model.as_deref(), Some("gpt-6.3-astra"));

        // 老版本 CLI 不认 --no-alias：去掉它再试一次
        fs::remove_file(dir.join("cli.log")).unwrap();
        let script = dir.join("bin/old-hermes");
        write(&script, "#!/bin/sh\necho \"$*\" >> \"$(dirname \"$0\")/../cli.log\"\ncase \"$*\" in *--no-alias*) echo \"unrecognized arguments: --no-alias\" >&2; exit 2;; esac\nmkdir -p \"$HERMES_HOME/profiles/$3\"\nexit 0\n");
        let mut perms = fs::metadata(&script).unwrap().permissions();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            perms.set_mode(0o755);
        }
        fs::set_permissions(&script, perms).unwrap();
        create_local_bot_in(&home, Some(&script), "k", new_bot("writer", "写手", "", None, "")).await.unwrap();
        assert_eq!(fs::read_to_string(dir.join("cli.log")).unwrap(), "profile create writer --clone-from default --no-alias\nprofile create writer --clone-from default\n");
        assert!(home.join("profiles/writer/SOUL.md").is_file());

        // 机器上根本没有这个命令：等于要走手工方式
        assert!(run_hermes_cli(Some(Path::new("/nonexistent/hermes")), &home, &["profile", "list"]).await.is_none());
    }

    #[tokio::test]
    async fn create_falls_back_to_a_hand_built_profile_when_the_cli_fails() {
        let dir = TempDir::new("create-cli-fail");
        let home = dir.home();
        write(&home.join(".env"), "API_SERVER_KEY=root-key\n");
        // 假 CLI 什么都不建，只报错退出
        let script = dir.join("bin/hermes");
        write(&script, "#!/bin/sh\necho \"$*\" >> \"$(dirname \"$0\")/../cli.log\"\necho \"Error: skill seeding crashed\" >&2\nexit 1\n");
        let mut perms = fs::metadata(&script).unwrap().permissions();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            perms.set_mode(0o755);
        }
        fs::set_permissions(&script, perms).unwrap();

        let created = create_local_bot_in(&home, Some(&script), "k", new_bot("coder", "Rust 架构师", "", None, "")).await.unwrap();
        // 试了两次（带 --no-alias、不带）都没成，再手工把分身建出来
        assert_eq!(fs::read_to_string(dir.join("cli.log")).unwrap(), "profile create coder --clone-from default --no-alias\nprofile create coder --clone-from default\n");
        assert!(home.join("profiles/coder/SOUL.md").is_file());
        assert_eq!(created.name, "Rust 架构师");
    }

    #[tokio::test]
    async fn delete_goes_through_the_cli_and_keeps_the_dir_when_it_refuses() {
        let dir = TempDir::new("delete");
        let home = dir.home();
        let bot = home.join("profiles/coder");
        write(&bot.join(".env"), "X=1\n");
        let cli = fake_cli(&dir);

        // default 不能删；不合法的代号在碰任何东西之前就被拦下
        let err = delete_local_bot_in(&home, Some(&cli), "default").await.unwrap_err();
        assert!(err.contains("默认主分身不能删除"), "{err}");
        assert!(delete_local_bot_in(&home, Some(&cli), "../coder").await.is_err());
        assert!(!dir.join("cli.log").exists());

        // CLI 拒绝的时候把原因带回去，目录原样留着
        write(&dir.join("refuse"), "");
        let err = delete_local_bot_in(&home, Some(&cli), "coder").await.unwrap_err();
        assert!(err.contains("profile 'coder' is busy"), "{err}");
        assert!(bot.is_dir());

        // 没有 CLI（手工建的分身）：直接删目录。留了墓碑不碍事，目录删掉就不算分身了
        delete_local_bot_in(&home, None, " coder ").await.unwrap();
        assert!(!bot.exists());
        // 本来就不存在也算删掉了
        delete_local_bot_in(&home, None, "ghost").await.unwrap();
    }

    /// 起一个按路径回固定状态码与正文的本地服务，记录收到的请求行。
    async fn spawn_mock<F>(respond: F) -> (String, Arc<StdMutex<Vec<String>>>)
    where
        F: Fn(&str) -> (u16, String) + Send + Sync + 'static,
    {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base_url = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
        let seen: Arc<StdMutex<Vec<String>>> = Arc::default();
        let server_seen = seen.clone();
        let respond = Arc::new(respond);
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                let (seen, respond) = (server_seen.clone(), respond.clone());
                tokio::spawn(async move {
                    let mut buf = Vec::new();
                    let mut chunk = [0u8; 2048];
                    while !buf.windows(4).any(|window| window == b"\r\n\r\n") {
                        match socket.read(&mut chunk).await {
                            Ok(0) | Err(_) => break,
                            Ok(n) => buf.extend_from_slice(&chunk[..n]),
                        }
                    }
                    let head = String::from_utf8_lossy(&buf).to_string();
                    let mut words = head.split_whitespace();
                    let line = match (words.next(), words.next()) {
                        (Some(method), Some(path)) => format!("{method} {path}"),
                        _ => String::new(),
                    };
                    seen.lock().unwrap().push(line.clone());
                    let (status, body) = respond(&line);
                    let response = format!("HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
                    let _ = socket.write_all(response.as_bytes()).await;
                });
            }
        });
        (base_url, seen)
    }

    fn requests(seen: &Arc<StdMutex<Vec<String>>>) -> Vec<String> {
        seen.lock().unwrap().clone()
    }

    #[tokio::test]
    async fn gateway_listing_is_used_when_the_node_offers_it() {
        let (base_url, seen) = spawn_mock(|line| match line {
            line if line.starts_with("GET /api/profiles") => (200, "{\"profiles\":[{\"name\":\"default\",\"display_name\":\"General\"},{\"name\":\"coder\",\"bot_title\":\"写手\",\"description\":\"负责写\",\"model\":{\"default\":\"glm-5.3-flash\"},\"active\":true},{\"name\":\"Bad Name\"}]}".to_string()),
            _ => (404, "{}".to_string()),
        })
        .await;
        let profile = node(&base_url, None);

        let bots = fetch_gateway_bots(&Client::new(), &profile).await.unwrap();
        assert_eq!(
            serde_json::to_value(&bots).unwrap(),
            serde_json::json!([
                {"id":"default","name":"General","description":"","model":null,"isDefault":true,"hasSoul":true,"busy":false},
                {"id":"coder","name":"写手","description":"负责写","model":"glm-5.3-flash","isDefault":false,"hasSoul":true,"busy":true},
            ])
        );
        assert_eq!(requests(&seen), ["GET /api/profiles".to_string()]);

        // Hermes 网关自己没有这个接口（实测回 404）
        let (base_url, _) = spawn_mock(|_| (404, "Not Found".to_string())).await;
        assert_eq!(fetch_gateway_bots(&Client::new(), &node(&base_url, None)).await, None);
    }

    #[tokio::test]
    async fn multiplex_state_comes_from_the_gateway_not_only_from_config() {
        let dir = TempDir::new("multiplex-state");
        let home = dir.home();
        write(&home.join("profiles/coder/.env"), "X=1\n");

        // 配置里没写（新版默认开启），问网关：通
        let (base_url, seen) = spawn_mock(|line| match line {
            line if line.starts_with("GET /p/coder/v1/models") => (200, "{\"data\":[]}".to_string()),
            _ => (404, "{}".to_string()),
        })
        .await;
        let state = list_bots_workspace_in(&Client::new(), &node(&base_url, None), &home).await;
        assert!(state.is_local_gateway && state.multiplex_enabled);
        assert_eq!(state.bots.iter().map(|bot| bot.id.as_str()).collect::<Vec<_>>(), ["default", "coder"]);
        // 先问一次网关有没有分身目录接口（没有），再问 coder 路由通不通
        assert_eq!(requests(&seen), ["GET /api/profiles", "GET /p/coder/v1/models"]);

        // 配置里写了 true，但网关其实没在路由：以网关为准
        write(&home.join("config.yaml"), "gateway:\n  multiplex_profiles: true\n");
        let (base_url, _) = spawn_mock(|line| match line {
            line if line.starts_with("GET /p/coder/v1/models") => (404, "{\"error\":\"Unknown or unconfigured profile\",\"code\":\"profile_unknown\"}".to_string()),
            _ => (404, "{}".to_string()),
        })
        .await;
        let state = list_bots_workspace_in(&Client::new(), &node(&base_url, None), &home).await;
        assert!(!state.multiplex_enabled);

        // 网关回 401：它认得这个分身、只是要分身自己的密钥，路由是在的。
        // 配置里没有 multiplex_profiles，结论只能来自这一次问答
        fs::remove_file(home.join("config.yaml")).unwrap();
        let (base_url, _) = spawn_mock(|line| match line {
            line if line.starts_with("GET /p/coder/v1/models") => (401, "{}".to_string()),
            _ => (200, "{}".to_string()),
        })
        .await;
        assert!(list_bots_workspace_in(&Client::new(), &node(&base_url, None), &home).await.multiplex_enabled);

        // 网关没开：问不出结论，退回配置
        write(&home.join("config.yaml"), "gateway:\n  multiplex_profiles: true\n");
        let closed = format!("http://127.0.0.1:{}", crate::test_support::unique_port());
        assert!(list_bots_workspace_in(&Client::new(), &node(&closed, None), &home).await.multiplex_enabled);
        fs::remove_file(home.join("config.yaml")).unwrap();
        assert!(!list_bots_workspace_in(&Client::new(), &node(&closed, None), &home).await.multiplex_enabled);

        // 远端节点：读不到那边的目录，网关接口说了算；没有接口就只有 default
        let mut remote = node(&base_url, Some("ssh -N -L 18642:127.0.0.1:8642 u@h"));
        let (base_url, seen) = spawn_mock(|line| match line {
            line if line.starts_with("GET /api/profiles") => (200, "{\"profiles\":[{\"name\":\"default\"},{\"name\":\"coder\"}]}".to_string()),
            line if line.starts_with("GET /p/coder/v1/models") => (200, "{}".to_string()),
            _ => (404, "{}".to_string()),
        })
        .await;
        remote.base_url = base_url.clone();
        let state = list_bots_workspace_in(&Client::new(), &remote, &home).await;
        assert!(!state.is_local_gateway && state.multiplex_enabled);
        assert_eq!(state.bots.iter().map(|bot| bot.id.as_str()).collect::<Vec<_>>(), ["default", "coder"]);
        assert_eq!(requests(&seen), ["GET /api/profiles", "GET /p/coder/v1/models"]);
        let (base_url, _) = spawn_mock(|_| (404, "Not Found".to_string())).await;
        remote.base_url = base_url;
        let state = list_bots_workspace_in(&Client::new(), &remote, &home).await;
        assert_eq!(state.bots.len(), 1);
        assert_eq!((state.bots[0].id.as_str(), state.bots[0].name.as_str()), ("default", "Local Hermes"));
        assert!(!state.multiplex_enabled);
    }

    #[tokio::test]
    async fn wait_until_served_stops_as_soon_as_the_gateway_routes_the_bot() {
        let (base_url, seen) = spawn_mock(|_| (200, "{}".to_string())).await;
        wait_until_served(&Client::new(), &node(&base_url, None), "coder", Duration::from_secs(5)).await;
        // 一问就通，没有多余的重试
        assert_eq!(requests(&seen).len(), 1);

        // 一直不通：等到时限就返回，不报错
        let (base_url, _) = spawn_mock(|_| (404, "{}".to_string())).await;
        let started = std::time::Instant::now();
        wait_until_served(&Client::new(), &node(&base_url, None), "coder", Duration::from_millis(1200)).await;
        assert!(started.elapsed() >= Duration::from_millis(1200));
    }

    #[test]
    fn soul_is_read_from_the_bots_own_directory() {
        let dir = TempDir::new("soul");
        let home = dir.home();
        write(&home.join("SOUL.md"), "# 主分身\n");
        write(&home.join("profiles/coder/SOUL.md"), "# coder\n");
        assert_eq!(read_local_bot_soul_in(&home, "default").unwrap(), "# 主分身\n");
        assert_eq!(read_local_bot_soul_in(&home, "coder").unwrap(), "# coder\n");
        assert_eq!(read_local_bot_soul_in(&home, "ghost").unwrap(), "");
        assert!(read_local_bot_soul_in(&home, "../SOUL.md").is_err());
    }

    #[cfg(unix)]
    #[test]
    fn find_executable_skips_plain_files_and_missing_dirs() {
        let dir = TempDir::new("cli");
        let script = dir.join("bin/hermes");
        write(&script, "#!/bin/sh\n");
        assert_eq!(find_executable_in([dir.join("missing"), dir.join("bin")], "hermes"), None);
        let mut perms = fs::metadata(&script).unwrap().permissions();
        use std::os::unix::fs::PermissionsExt;
        perms.set_mode(0o755);
        fs::set_permissions(&script, perms).unwrap();
        assert_eq!(find_executable_in([dir.join("missing"), dir.join("bin")], "hermes"), Some(script));
    }
}
