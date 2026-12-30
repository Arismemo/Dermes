//! Only primary profile files are addressable. Never infer ownership from the absence of a manifest.
use super::*;
use serde_yaml_ng::Value as Yaml;
use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

const UNSAFE: &str = "无法确认目录边界、文件类型或权限，已拒绝访问链接或共享文件";
const CONFIG: &str = "无法安全修改配置，请检查 skills 及其列表，展开行内映射、锚点或引用后重试";
const CONFLICT: &str = "文件已变化，请重新读取后再操作";
pub(super) const MARKER: &str = ".no-bundled-skills";
const CREATED: &str = ".dermes-created";
const LIMIT: u64 = 2 * 1024 * 1024;

pub(super) fn valid_segment(s: &str) -> bool {
    let plain = |b: u8| b.is_ascii_lowercase() || b.is_ascii_digit();
    (1..=64).contains(&s.len())
        && plain(s.as_bytes()[0])
        && s.bytes().all(|b| plain(b) || matches!(b, b'-' | b'_'))
}

fn plain_path(raw: &str) -> bool {
    !raw.is_empty()
        && !raw.contains(['\\', '\0'])
        && !raw.chars().any(char::is_control)
        && raw
            .split('/')
            .all(|s| !s.is_empty() && !s.starts_with('.') && !s.contains(".."))
}

// Canonicalize each existing prefix, including the root itself. exists() alone misses dangling links.
pub(super) fn checked(path: &Path) -> Result<bool> {
    if !path.is_absolute() {
        return Err(UNSAFE.into());
    }
    let mut prefix = PathBuf::new();
    let mut exists = true;
    for part in path.components() {
        if !matches!(part, Component::RootDir | Component::Normal(_)) {
            return Err(UNSAFE.into());
        }
        prefix.push(part);
        if !exists {
            continue;
        }
        match fs::symlink_metadata(&prefix) {
            Ok(m) if m.is_dir() => (),
            Ok(m) if m.is_file() && m.nlink() == 1 && prefix == path => (),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => exists = false,
            _ => return Err(UNSAFE.into()),
        }
    }
    if exists && fs::canonicalize(path).map_err(|_| UNSAFE)? != path {
        return Err(UNSAFE.into());
    }
    Ok(exists)
}

pub(super) fn directory(path: &Path) -> Result<()> {
    if checked(path)? && path.is_dir() {
        Ok(())
    } else {
        Err(UNSAFE.into())
    }
}

pub(crate) fn profile(root: &Path, bot: &str) -> Result<(PathBuf, PathBuf)> {
    let root = match root.parent().filter(|p| p.ends_with("profiles")) {
        Some(p) => p.parent().ok_or(UNSAFE)?,
        None => root,
    };
    directory(root)?;
    let home = bots::bot_dir_in(root, bot)?;
    directory(&home)?;
    if bot != "default"
        && (checked(&root.join("profiles/.deleted").join(bot))?
            || !["config.yaml", "SOUL.md", "profile.yaml"]
                .iter()
                .any(|m| checked(&home.join(m)) == Ok(true) && home.join(m).is_file()))
    {
        return Err(UNSAFE.into());
    }
    Ok((root.into(), home))
}

pub(super) fn resolve_safe_skill_md(home: &Path, relative: &str) -> Result<PathBuf> {
    if !plain_path(relative) || !relative.ends_with("/SKILL.md") {
        return Err(UNSAFE.into());
    }
    let root = home.join("skills");
    let file = root.join(relative);
    Settings::load(home, "tui")?.guard(file.parent().ok_or(UNSAFE)?)?;
    if !checked(&file)?
        || !file.is_file()
        || !file.canonicalize().map_err(|_| UNSAFE)?.starts_with(&root)
    {
        return Err(UNSAFE.into());
    }
    Ok(file)
}

fn hermes_root_of(home: &Path) -> &Path {
    home.parent()
        .filter(|p| p.file_name().is_some_and(|n| n == "profiles"))
        .and_then(Path::parent)
        .unwrap_or(home)
}

fn is_forbidden_external_target(canonical: &Path, hermes_root: &Path, skills_root: &Path) -> bool {
    if !canonical.is_absolute() || canonical.parent().is_none() {
        return true;
    }
    const SYSTEM_FORBIDDEN: &[&str] = &[
        "/etc",
        "/private/etc",
        "/var/db",
        "/private/var/db",
        "/var/root",
        "/private/var/root",
        "/System",
        "/Library/Keychains",
        "/dev",
        "/proc",
        "/sys",
    ];
    if SYSTEM_FORBIDDEN.iter().any(|p| canonical.starts_with(p)) {
        return true;
    }
    for part in canonical.components() {
        if let Component::Normal(seg) = part {
            let low = seg.to_string_lossy().to_ascii_lowercase();
            if matches!(
                low.as_str(),
                ".ssh" | ".aws" | ".gnupg" | ".kube" | ".docker" | "keychains" | ".netrc"
            ) {
                return true;
            }
        }
    }
    if let Some(user_home) = dirs::home_dir() {
        let user_home = user_home.canonicalize().unwrap_or(user_home);
        if canonical == user_home {
            return true;
        }
        for sub in [".config/gcloud", ".config/gh", ".azure"] {
            if canonical.starts_with(user_home.join(sub)) {
                return true;
            }
        }
    }
    let canon_skills = skills_root
        .canonicalize()
        .unwrap_or_else(|_| skills_root.to_path_buf());
    if canonical.starts_with(&canon_skills) {
        return true;
    }
    let canon_hermes = hermes_root
        .canonicalize()
        .unwrap_or_else(|_| hermes_root.to_path_buf());
    if canonical == canon_hermes || canonical.starts_with(canon_hermes.join("profiles")) {
        return true;
    }
    for internal in [
        "credentials",
        "memories",
        "sessions",
        "checkpoints",
        "pairing",
        "vault",
        "desktop-ssh",
        ".dermes-created",
        "state-snapshots",
        "cron",
    ] {
        if canonical.starts_with(canon_hermes.join(internal)) {
            return true;
        }
    }
    false
}

fn resolve_external_dir(link_or_dir: &Path, hermes_root: &Path, skills_root: &Path) -> Result<PathBuf> {
    let canonical = fs::canonicalize(link_or_dir).map_err(|_| UNSAFE)?;
    let meta = fs::symlink_metadata(&canonical).map_err(|_| UNSAFE)?;
    if !meta.is_dir() || is_forbidden_external_target(&canonical, hermes_root, skills_root) {
        return Err(UNSAFE.into());
    }
    Ok(canonical)
}

fn read_regular_external_file(path: &Path) -> Result<String> {
    let sm = fs::symlink_metadata(path).map_err(|_| UNSAFE)?;
    if sm.file_type().is_symlink() || !sm.is_file() || sm.len() > LIMIT {
        return Err(UNSAFE.into());
    }
    let file = options().read(true).open(path).map_err(|_| UNSAFE)?;
    let m = file.metadata().map_err(|_| UNSAFE)?;
    if !m.is_file() || m.len() > LIMIT {
        return Err(UNSAFE.into());
    }
    let mut text = String::new();
    file.take(LIMIT + 1)
        .read_to_string(&mut text)
        .map_err(|_| UNSAFE)?;
    if text.len() as u64 > LIMIT {
        return Err(UNSAFE.into());
    }
    Ok(text)
}

pub(super) fn resolve_readable_skill_md(home: &Path, relative: &str) -> Result<PathBuf> {
    if let Ok(safe) = resolve_safe_skill_md(home, relative) {
        return Ok(safe);
    }
    if !plain_path(relative) || !relative.ends_with("/SKILL.md") {
        return Err(UNSAFE.into());
    }
    let root = home.join("skills");
    directory(&root)?;
    let cfg = Settings::load(home, "tui")?;
    let logical_file = root.join(relative);
    let logical_dir = logical_file.parent().ok_or(UNSAFE)?;
    cfg.guard(logical_dir)?;
    let parts: Vec<&str> = relative.split('/').collect();
    let hermes_root = hermes_root_of(home);
    match parts.as_slice() {
        [slug, "SKILL.md"] => {
            let entry = root.join(slug);
            let meta = fs::symlink_metadata(&entry).map_err(|_| UNSAFE)?;
            if !meta.file_type().is_symlink() {
                return Err(UNSAFE.into());
            }
        }
        [cat, slug, "SKILL.md"] => {
            let cat_path = root.join(cat);
            let cat_meta = fs::symlink_metadata(&cat_path).map_err(|_| UNSAFE)?;
            if cat_meta.file_type().is_symlink() {
                let canon_cat = resolve_external_dir(&cat_path, hermes_root, &root)?;
                cfg.guard(&canon_cat)?;
            } else {
                directory(&cat_path)?;
                let sub = cat_path.join(slug);
                let sub_meta = fs::symlink_metadata(&sub).map_err(|_| UNSAFE)?;
                if !sub_meta.file_type().is_symlink() {
                    return Err(UNSAFE.into());
                }
            }
        }
        _ => return Err(UNSAFE.into()),
    }
    let canonical_dir = resolve_external_dir(logical_dir, hermes_root, &root)?;
    cfg.guard(&canonical_dir)?;
    let real_md = canonical_dir.join("SKILL.md");
    let _ = read_regular_external_file(&real_md)?;
    Ok(real_md)
}

pub(super) fn read_skill_md(home: &Path, relative: &str) -> Result<Option<String>> {
    if let Ok(safe) = resolve_safe_skill_md(home, relative) {
        return read(&safe);
    }
    let real_md = resolve_readable_skill_md(home, relative)?;
    read_regular_external_file(&real_md).map(Some)
}

fn options() -> OpenOptions {
    let mut opts = OpenOptions::new();
    #[cfg(target_os = "macos")]
    opts.custom_flags(libc::O_NOFOLLOW_ANY);
    #[cfg(not(target_os = "macos"))]
    opts.custom_flags(libc::O_NOFOLLOW);
    opts.mode(0o600);
    opts
}

pub(crate) fn read(path: &Path) -> Result<Option<String>> {
    if !checked(path)? {
        return Ok(None);
    }
    let file = options().read(true).open(path).map_err(|_| UNSAFE)?;
    let m = file.metadata().map_err(|_| UNSAFE)?;
    if !m.is_file() || m.nlink() != 1 || m.len() > LIMIT {
        return Err(UNSAFE.into());
    }
    let mut text = String::new();
    file.take(LIMIT + 1)
        .read_to_string(&mut text)
        .map_err(|_| UNSAFE)?;
    if text.len() as u64 > LIMIT {
        return Err(UNSAFE.into());
    }
    Ok(Some(text))
}

static SEQ: AtomicU64 = AtomicU64::new(0);
pub(super) fn temporary(dir: &Path) -> PathBuf {
    dir.join(format!(
        ".dermes-partial-{}-{}",
        std::process::id(),
        SEQ.fetch_add(1, Ordering::Relaxed)
    ))
}

pub(super) fn atomic(path: &Path, old: Option<&str>, text: &str) -> Result<()> {
    publish(path, old, text, false)
}

pub(crate) fn publish(path: &Path, old: Option<&str>, text: &str, private: bool) -> Result<()> {
    if text.len() as u64 > LIMIT {
        return Err("文件超过 2 MiB".into());
    }
    let parent = path.parent().ok_or(UNSAFE)?;
    directory(parent)?;
    let tmp = temporary(parent);
    let mut f = options()
        .write(true)
        .create_new(true)
        .open(&tmp)
        .map_err(|_| UNSAFE)?;
    let result = (|| {
        if old.is_some() {
            if !checked(path)? {
                return Err(CONFLICT.into());
            }
            let meta = fs::metadata(path).map_err(|_| UNSAFE)?;
            if meta.permissions().readonly()
                || meta.uid() != f.metadata().map_err(|_| UNSAFE)?.uid()
            {
                return Err(UNSAFE.into());
            }
            f.set_permissions(fs::Permissions::from_mode(if private { 0o600 } else { meta.mode() & 0o777 }))
                .map_err(|_| UNSAFE)?;
        }
        f.write_all(text.as_bytes())
            .and_then(|_| f.sync_all())
            .map_err(|_| "无法写入临时文件")?;
        if read(path)?.as_deref() != old || !checked(&tmp)? {
            return Err(CONFLICT.into());
        }
        if old.is_some() {
            fs::rename(&tmp, path).map_err(|_| "无法替换文件，原文件已保留")?;
        } else {
            // No-replace publish: a concurrently created skill must survive.
            fs::hard_link(&tmp, path).map_err(|_| CONFLICT)?;
        }
        Ok(())
    })();
    if checked(parent) == Ok(true) {
        let _ = fs::remove_file(tmp);
    }
    result
}

fn yaml_config(text: &str) -> Result<Yaml> {
    let mut doc: Yaml = serde_yaml_ng::from_str(text).map_err(|_| CONFIG)?;
    if doc.is_null()
        && text
            .lines()
            .all(|l| l.trim().is_empty() || l.trim_start().starts_with('#'))
    {
        doc = Yaml::Mapping(Default::default());
    }
    if !doc.is_mapping() || doc.get("skills").is_some_and(|v| !v.is_mapping()) {
        return Err(CONFIG.into());
    }
    Ok(doc)
}

fn values(v: &Yaml) -> Result<Vec<String>> {
    if v.is_null() {
        return Ok(vec![]);
    }
    if let Some(text) = v.as_str() {
        if text.trim().starts_with('[') {
            let items: Yaml = serde_yaml_ng::from_str(text).map_err(|_| CONFIG)?;
            if !items.is_sequence() {
                return Err(CONFIG.into());
            }
            return values(&items);
        }
        return Ok(vec![text.into()]);
    }
    v.as_sequence()
        .ok_or(CONFIG)?
        .iter()
        .map(|v| v.as_str().map(String::from).ok_or(CONFIG.into()))
        .collect()
}

pub(super) struct Settings {
    raw: Option<String>,
    doc: Yaml,
    pub(super) disabled: Vec<String>,
    platform: Vec<String>,
    shared: Vec<PathBuf>,
}
impl Settings {
    pub(super) fn load(home: &Path, platform: &str) -> Result<Self> {
        let raw = read(&home.join("config.yaml"))?;
        let doc = yaml_config(raw.as_deref().unwrap_or_default())?;
        let cfg = &doc["skills"];
        let disabled = values(&cfg["disabled"])?;
        if !cfg["platform_disabled"].is_null() && !cfg["platform_disabled"].is_mapping() {
            return Err(CONFIG.into());
        }
        let platform = values(&cfg["platform_disabled"][platform])?;
        // A configured shared root can itself be a descendant of skills/. Do not
        // infer ownership just because canonicalization kept us inside the tree.
        let mut shared = Vec::new();
        for raw in values(&cfg["external_dirs"])?
            .into_iter()
            .chain(values(&cfg["create_dir"])?)
        {
            let raw = raw.trim();
            if raw.is_empty() {
                continue;
            }
            let path = if raw.contains('$')
                || Path::new(raw)
                    .components()
                    .any(|c| c == Component::ParentDir)
            {
                // Never expand a secret-bearing environment reference.
                shared.push(home.join("skills"));
                continue;
            } else if let Some(rest) = raw.strip_prefix("~/") {
                dirs::home_dir().ok_or(UNSAFE)?.join(rest)
            } else {
                home.join(raw)
            };
            let path = path.canonicalize().unwrap_or(path);
            if path != home.join("skills") {
                shared.push(path);
            }
        }
        Ok(Self {
            shared,
            raw,
            doc,
            disabled,
            platform,
        })
    }
    pub(super) fn has_shared(&self) -> bool {
        !self.shared.is_empty()
    }
    pub(super) fn guard(&self, path: &Path) -> Result<()> {
        for root in &self.shared {
            if path.starts_with(root) || root.starts_with(path) {
                return Err("路径与外部共享技能目录重叠，已拒绝文件操作".into());
            }
        }
        Ok(())
    }
    pub(super) fn apply(&self, item: &mut Item) {
        if item.name == "hermes-agent" {
            item.enabled = true;
            item.toggle_block = Some("Hermes 必需技能".into());
        } else if self.platform.iter().any(|v| v.trim() == item.name) {
            item.enabled = false;
            item.toggle_block = Some("当前平台已单独禁用，请用 hermes skills config 调整".into());
        } else {
            item.enabled = !self.disabled.iter().any(|v| v.trim() == item.name);
        }
    }
    pub(super) fn toggle(&self, home: &Path, name: &str, enabled: bool) -> Result<()> {
        if !valid_segment(name)
            || name == "hermes-agent"
            || self.platform.iter().any(|v| v.trim() == name)
        {
            return Err("必需技能或平台限制无法在全局启停".into());
        }
        let mut list = self.disabled.clone();
        list.retain(|s| s.trim() != name);
        if !enabled {
            list.push(name.into());
        }
        self.update(home, "disabled", list)
    }
    pub(super) fn trusted(&self) -> Result<Vec<String>> {
        values(&self.doc["skills"]["trusted_project_dirs"])
    }
    pub(super) fn trust(&self, home: &Path, root: &str) -> Result<()> {
        let mut list = self.trusted()?;
        list.push(root.into());
        self.update(home, "trusted_project_dirs", list)
    }
    // Replace a single list, preserving all other bytes. Reject ambiguous inputs and
    // compare the parsed result with the exact expected semantic change before publication.
    fn update(&self, home: &Path, key: &str, list: Vec<String>) -> Result<()> {
        let raw = self.raw.as_deref().unwrap_or_default();
        let next = patch_list(raw, key, &list)?;
        let mut expected = self.doc.clone();
        expected["skills"][key] = serde_yaml_ng::to_value(list).map_err(|_| CONFIG)?;
        if yaml_config(&next)? != expected {
            return Err(CONFIG.into());
        }
        atomic(&home.join("config.yaml"), self.raw.as_deref(), &next)
    }
}

fn patch_list(raw: &str, key: &str, list: &[String]) -> Result<String> {
    let nl = if raw.contains("\r\n") { "\r\n" } else { "\n" };
    let mut lines: Vec<String> = raw.split_inclusive('\n').map(String::from).collect();
    let encoded = serde_json::to_string(list).map_err(|_| CONFIG)?;
    let code = |l: &str| !l.trim().is_empty() && !l.trim_start().starts_with('#');
    let indent = |l: &str| l.len() - l.trim_start_matches(' ').len();
    let Some(i) = lines.iter().position(|l| l.starts_with("skills:")) else {
        let sep = if raw.is_empty() || raw.ends_with('\n') {
            ""
        } else {
            nl
        };
        return Ok(format!("{raw}{sep}skills:{nl}  {key}: {encoded}{nl}"));
    };
    let suffix = lines[i]["skills:".len()..]
        .trim()
        .split('#')
        .next()
        .unwrap()
        .trim();
    if suffix == "{}" {
        lines[i] = lines[i].replacen("{}", "", 1);
    } else if !suffix.is_empty() {
        return Err(CONFIG.into());
    }
    let end = (i + 1..lines.len())
        .find(|&j| code(&lines[j]) && indent(&lines[j]) == 0)
        .unwrap_or(lines.len());
    let width = (i + 1..end)
        .find(|&j| code(&lines[j]))
        .map(|j| indent(&lines[j]))
        .unwrap_or(2);
    let prefix = format!("{}{key}:", " ".repeat(width));
    let entry = format!("{prefix} {encoded}");
    if let Some(j) = (i + 1..end).find(|&j| lines[j].starts_with(&prefix)) {
        let tail = lines[j][prefix.len()..].trim();
        let (old, comment) = tail
            .split_once('#')
            .map(|(a, b)| (a.trim(), format!(" #{b}")))
            .unwrap_or((tail, String::new()));
        if old.is_empty() {
            for line in &mut lines[j + 1..end] {
                if !code(line) {
                    continue;
                }
                let text = line.trim_start();
                if !text.starts_with("- ") || indent(line) < width {
                    break;
                }
                *line = match text.split_once('#') {
                    Some((_, c)) => format!("{}#{c}", " ".repeat(width)),
                    None => String::new(),
                };
            }
        } else if !old.starts_with('[') || !old.ends_with(']') {
            return Err(CONFIG.into());
        }
        lines[j] = format!("{entry}{comment}{nl}");
    } else {
        if !lines[i].ends_with('\n') {
            lines[i].push_str(nl);
        }
        lines.insert(i + 1, format!("{entry}{nl}"));
    }
    Ok(lines.concat())
}

fn frontmatter(text: &str) -> Result<Yaml> {
    let text = text.trim_start_matches('\u{feff}').replace("\r\n", "\n");
    let body = text.strip_prefix("---\n").ok_or("缺少 YAML Frontmatter")?;
    let mut len = 0;
    for line in body.split_inclusive('\n') {
        if line.trim_end() == "---" {
            return serde_yaml_ng::from_str(&body[..len])
                .map_err(|_| "无效的 YAML Frontmatter".into());
        }
        len += line.len();
    }
    Err("Frontmatter 缺少闭合 ---".into())
}

fn field<'a>(meta: &'a Yaml, key: &str) -> Option<&'a str> {
    meta["metadata"]["hermes"][key]
        .as_str()
        .or_else(|| meta[key].as_str())
}

struct DiscoveredSkill {
    logical_md: PathBuf,
    real_md: PathBuf,
    via_symlink: bool,
}

fn index(dir: &Path, depth: usize, files: &mut Vec<PathBuf>) -> Result<()> {
    if !checked(dir)? {
        return Ok(());
    }
    directory(dir)?;
    for entry in fs::read_dir(dir).map_err(|_| UNSAFE)? {
        let entry = entry.map_err(|_| UNSAFE)?;
        let kind = entry.file_type().map_err(|_| UNSAFE)?;
        if entry.file_name().to_string_lossy().starts_with('.') || kind.is_symlink() {
            continue;
        }
        if kind.is_dir() && depth < 10 {
            index(&entry.path(), depth + 1, files)?;
        }
        if depth > 0 && kind.is_file() && entry.file_name() == "SKILL.md" {
            files.push(entry.path());
        }
    }
    Ok(())
}

fn index_primary(
    hermes_root: &Path,
    skills_root: &Path,
    dir: &Path,
    depth: usize,
    cfg: &Settings,
    out: &mut Vec<DiscoveredSkill>,
) -> Result<()> {
    if !checked(dir)? {
        return Ok(());
    }
    directory(dir)?;
    for entry in fs::read_dir(dir).map_err(|_| UNSAFE)? {
        let entry = entry.map_err(|_| UNSAFE)?;
        let name = entry.file_name();
        if name.to_string_lossy().starts_with('.') {
            continue;
        }
        let kind = entry.file_type().map_err(|_| UNSAFE)?;
        let path = entry.path();
        if kind.is_symlink() {
            if depth <= 1 {
                let Ok(canonical) = resolve_external_dir(&path, hermes_root, skills_root) else {
                    continue;
                };
                if cfg.guard(&canonical).is_err() {
                    continue;
                }
                let direct_md = canonical.join("SKILL.md");
                if read_regular_external_file(&direct_md).is_ok() {
                    out.push(DiscoveredSkill {
                        logical_md: path.join("SKILL.md"),
                        real_md: direct_md,
                        via_symlink: true,
                    });
                } else if depth == 0 {
                    let Ok(sub_entries) = fs::read_dir(&canonical) else {
                        continue;
                    };
                    for sub in sub_entries.flatten() {
                        let sub_name = sub.file_name();
                        if sub_name.to_string_lossy().starts_with('.') {
                            continue;
                        }
                        let Ok(sub_canon) =
                            resolve_external_dir(&sub.path(), hermes_root, skills_root)
                        else {
                            continue;
                        };
                        if cfg.guard(&sub_canon).is_err() {
                            continue;
                        }
                        let sub_md = sub_canon.join("SKILL.md");
                        if read_regular_external_file(&sub_md).is_ok() {
                            out.push(DiscoveredSkill {
                                logical_md: path.join(&sub_name).join("SKILL.md"),
                                real_md: sub_md,
                                via_symlink: true,
                            });
                        }
                    }
                }
            }
            continue;
        }
        if kind.is_dir() && depth < 10 {
            index_primary(hermes_root, skills_root, &path, depth + 1, cfg, out)?;
        }
        if depth > 0 && kind.is_file() && name == "SKILL.md" {
            out.push(DiscoveredSkill {
                logical_md: path.clone(),
                real_md: path,
                via_symlink: false,
            });
        }
    }
    Ok(())
}

pub(super) fn guard_primary_skills_tree(hermes_root: &Path, skills_root: &Path) -> Result<()> {
    fn walk(hermes_root: &Path, skills_root: &Path, dir: &Path, depth: usize) -> Result<()> {
        if !checked(dir)? {
            return Ok(());
        }
        directory(dir)?;
        for entry in fs::read_dir(dir).map_err(|_| UNSAFE)? {
            let entry = entry.map_err(|_| UNSAFE)?;
            let kind = entry.file_type().map_err(|_| UNSAFE)?;
            let p = entry.path();
            if kind.is_symlink() {
                if depth <= 1 && !entry.file_name().to_string_lossy().starts_with('.') {
                    let _ = resolve_external_dir(&p, hermes_root, skills_root)?;
                    continue;
                }
                return Err(UNSAFE.into());
            }
            if !checked(&p)? {
                return Err(UNSAFE.into());
            }
            if p.is_dir() {
                walk(hermes_root, skills_root, &p, depth + 1)?;
            }
        }
        Ok(())
    }
    walk(hermes_root, skills_root, skills_root, 0)
}

pub(super) fn clean_tree(dir: &Path, nested: bool) -> Result<()> {
    if !checked(dir)? {
        return Ok(());
    }
    directory(dir)?;
    for entry in fs::read_dir(dir).map_err(|_| UNSAFE)? {
        let p = entry.map_err(|_| UNSAFE)?.path();
        if !checked(&p)? {
            return Err(UNSAFE.into());
        }
        if p.is_dir() {
            if nested && checked(&p.join("SKILL.md"))? {
                return Err("目录含有其他技能，已保留".into());
            }
            clean_tree(&p, nested)?;
        }
    }
    Ok(())
}

fn stamp(path: &Path) -> Result<String> {
    let m = fs::symlink_metadata(path).map_err(|_| UNSAFE)?;
    Ok(format!(
        "{}-{}-{}-{}",
        m.dev(),
        m.ino(),
        m.mtime(),
        m.mtime_nsec()
    ))
}

// Ownership lives outside the skill, which may itself come from an untrusted
// archive. A copied tree, a re-created directory or a new profile must not inherit it.
fn identity(dir: &Path, rel: &str) -> Result<String> {
    directory(dir)?;
    let m = fs::symlink_metadata(dir).map_err(|_| UNSAFE)?;
    let created = m
        .created()
        .map_err(|_| UNSAFE)?
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|_| UNSAFE)?;
    Ok(format!(
        "{}:{}:{}:{rel}",
        m.dev(),
        m.ino(),
        created.as_nanos()
    ))
}

pub(super) fn scan(home: &Path, cfg: &Settings) -> Result<Vec<Item>> {
    let root = home.join("skills");
    let hermes_root = hermes_root_of(home);
    let mut discovered = vec![];
    index_primary(hermes_root, &root, &root, 0, cfg, &mut discovered)?;
    let manifest = read(&root.join(".bundled_manifest"))?.unwrap_or_default();
    let bundled: std::collections::HashSet<_> = manifest
        .trim_start_matches('\u{feff}')
        .lines()
        .map(|l| l.split(':').next().unwrap().trim())
        .collect();
    let lock = read(&root.join(".hub/lock.json"))?
        .map(|s| serde_json::from_str::<Value>(&s).map_err(|_| "Hub 来源记录异常"))
        .transpose()?
        .unwrap_or_default();
    let mut items = vec![];
    for entry in discovered {
        let Some(rel) = entry.logical_md.strip_prefix(&root).ok().and_then(Path::to_str) else {
            continue;
        };
        if !plain_path(rel) {
            continue;
        }
        let dir = entry.logical_md.parent().unwrap();
        if cfg.guard(dir).is_err() {
            continue;
        }
        let slug = dir.file_name().unwrap().to_string_lossy();
        let text = if entry.via_symlink {
            let Ok(t) = read_regular_external_file(&entry.real_md) else {
                continue;
            };
            t
        } else {
            let Ok(Some(t)) = read(&entry.real_md) else {
                continue;
            };
            t
        };
        let meta = frontmatter(&text).unwrap_or_default();
        let name = meta["name"].as_str().unwrap_or(&slug);
        let tracked = &lock["installed"][name];
        let origin = if entry.via_symlink {
            "external"
        } else if name == "hermes-agent"
            || bundled.contains(name)
            || bundled.contains(slug.as_ref())
            || checked(&dir.join(".bundled"))?
        {
            "bundled"
        } else if slug == name
            && valid_segment(name)
            && tracked["install_path"] == rel.trim_end_matches("/SKILL.md")
            && tracked["source"].is_string()
            && tracked["identifier"].is_string()
        {
            "hub"
        } else if slug == name
            && valid_segment(name)
            && tracked.is_null()
            && read(&home.join(CREATED).join(name))?.as_deref()
                == Some(identity(dir, rel)?.as_str())
        {
            "custom"
        } else {
            "unknown"
        };
        let tags = values(&meta["metadata"]["hermes"]["tags"]).unwrap_or_default();
        let category = field(&meta, "category").unwrap_or_else(|| {
            if rel.matches('/').count() > 1 {
                rel.split('/').next().unwrap()
            } else {
                "general"
            }
        });
        let real_dir = entry.real_md.parent().unwrap_or(dir);
        let has_support_files = ["references", "templates", "scripts", "assets"]
            .iter()
            .any(|p| {
                if entry.via_symlink {
                    fs::symlink_metadata(real_dir.join(p)).is_ok_and(|m| m.is_dir())
                } else {
                    directory(&dir.join(p)).is_ok()
                }
            });
        let mut item = Item {
            name: name.into(),
            category: category.into(),
            description: meta["description"].as_str().unwrap_or("").into(),
            tags,
            source_kind: origin.into(),
            relative_path: Some(rel.into()),
            revision: Some(format!("{}-{}", origin, stamp(&entry.real_md)?)),
            has_support_files,
            read_only: entry.via_symlink,
            ..Default::default()
        };
        cfg.apply(&mut item);
        if !valid_segment(name) {
            item.toggle_block = Some("该技能名称无法安全写入配置".into());
        }
        items.push(item);
    }
    Ok(items)
}

pub(super) fn save(home: &Path, cfg: &Settings, input: &Save) -> Result<()> {
    let meta = frontmatter(&input.content)?;
    if !valid_segment(&input.name)
        || !valid_segment(&input.category)
        || meta["name"].as_str() != Some(input.name.as_str())
        || meta["description"].as_str().unwrap_or("").trim().is_empty()
        || field(&meta, "category").unwrap_or("general") != input.category
    {
        return Err("请检查 Frontmatter 的 name、description 和分类".into());
    }
    if input.content.len() as u64 > LIMIT {
        return Err("文件超过 2 MiB".into());
    }
    if let Some(rel) = &input.relative_path {
        let path = resolve_safe_skill_md(home, rel)?;
        let old = input.original.as_deref().ok_or(CONFLICT)?;
        if frontmatter(old)
            .ok()
            .and_then(|m| m["name"].as_str().map(String::from))
            .is_some_and(|n| n != input.name)
        {
            return Err("编辑时不能改变技能代号".into());
        }
        return atomic(&path, Some(old), &input.content);
    }
    if input.name == "hermes-agent" || scan(home, cfg)?.iter().any(|s| s.name == input.name) {
        return Err("技能已存在或名称保留".into());
    }
    let root = home.join("skills");
    let cat = root.join(&input.category);
    cfg.guard(&cat.join(&input.name))?;
    for dir in [&root, &cat] {
        if !checked(dir)? {
            fs::create_dir(dir).map_err(|_| UNSAFE)?;
        }
        directory(dir)?;
    }
    if checked(&cat.join("SKILL.md"))? {
        return Err("分类与现有技能冲突".into());
    }
    let dir = cat.join(&input.name);
    if checked(&dir)? {
        return Err("目录已存在，未覆盖".into());
    }
    let ledger = home.join(CREATED);
    if !checked(&ledger)? {
        fs::create_dir(&ledger).map_err(|_| UNSAFE)?;
    }
    directory(&ledger)?;
    let marker = ledger.join(&input.name);
    let previous = read(&marker)?;
    fs::create_dir(&dir).map_err(|_| UNSAFE)?;
    let rel = format!("{}/{}/SKILL.md", input.category, input.name);
    let claim = identity(&dir, &rel)?;
    if let Err(e) = atomic(&marker, previous.as_deref(), &claim) {
        if identity(&dir, &rel).is_ok_and(|value| value == claim) {
            let _ = fs::remove_dir(&dir);
        }
        return Err(e);
    }
    if let Err(e) = atomic(&dir.join("SKILL.md"), None, &input.content) {
        if read(&marker)?.as_deref() == Some(&claim) {
            if let Some(old) = previous {
                atomic(&marker, Some(&claim), &old)?;
            } else {
                let _ = fs::remove_file(marker);
            }
            if identity(&dir, &rel).is_ok_and(|value| value == claim) {
                let _ = fs::remove_dir(&dir);
            }
        }
        return Err(e);
    }
    Ok(())
}

pub(super) fn deletion(
    home: &Path,
    cfg: &Settings,
    rel: &str,
    name: &str,
    revision: &str,
) -> Result<(PathBuf, bool)> {
    let path = resolve_safe_skill_md(home, rel)?;
    let dir = path.parent().ok_or(UNSAFE)?;
    let items = scan(home, cfg)?;
    let mut matches = items.iter().filter(|s| s.name == name);
    let item = matches.next().ok_or(CONFLICT)?;
    if matches.next().is_some()
        || !matches!(item.source_kind.as_str(), "custom" | "hub")
        || item.relative_path.as_deref() != Some(rel)
        || item.revision.as_deref() != Some(revision)
    {
        return Err("只可删除来源和路径均已确认的自建或 Hub 技能".into());
    }
    clean_tree(dir, true)?;
    Ok((dir.into(), item.source_kind == "hub"))
}

pub(super) fn remove_owned(home: &Path, dir: &Path, name: &str, rel: &str) -> Result<()> {
    let marker = home.join(CREATED).join(name);
    let claim = identity(dir, rel)?;
    if read(&marker)?.as_deref() != Some(&claim) {
        return Err(CONFLICT.into());
    }
    fs::remove_dir_all(dir).map_err(|_| "未能完整删除，请重新核对技能目录")?;
    if read(&marker).ok().flatten().as_deref() == Some(&claim) {
        let _ = fs::remove_file(marker);
    }
    Ok(())
}

fn expand(path: &str) -> Result<PathBuf> {
    if path.contains('$')
        || path
            .chars()
            .any(|c| c.is_control() || matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}'))
        || path.contains("..")
    {
        return Err(UNSAFE.into());
    }
    let path = match path.strip_prefix("~/") {
        Some(rest) if !rest.starts_with('/') => dirs::home_dir().ok_or(UNSAFE)?.join(rest),
        _ => PathBuf::from(path),
    };
    directory(&path)?;
    Ok(path)
}

pub(super) fn probe(home: &Path, cfg: &Settings, cwd: &str) -> Result<Probe> {
    let mut result = Probe {
        working_dir: cwd.into(),
        ..Default::default()
    };
    let discovery = &cfg.doc["skills"]["project_discovery"];
    if !discovery.is_null() && discovery.as_bool() != Some(true) {
        return Ok(result);
    }
    let start = expand(cwd)?;
    for root in start.ancestors().take(64) {
        if !checked(&root.join(".git"))? {
            continue;
        }
        if dirs::home_dir().as_deref() == Some(root) || root.parent().is_none() {
            break;
        }
        result.root = root.to_str().ok_or(UNSAFE)?.into();
        for sub in [".hermes/skills", ".agents/skills"] {
            let skills = root.join(sub);
            if skills == home.join("skills") {
                continue;
            }
            clean_tree(&skills, false)?;
            let mut files = vec![];
            index(&skills, 0, &mut files)?;
            result.skill_names.extend(
                files
                    .iter()
                    .filter_map(|p| Some(p.parent()?.file_name()?.to_str()?.into())),
            );
        }
        result.needs_trust = !result.skill_names.is_empty()
            && !cfg
                .trusted()?
                .iter()
                .any(|s| expand(s).ok().as_deref() == Some(root));
        break;
    }
    Ok(result)
}
