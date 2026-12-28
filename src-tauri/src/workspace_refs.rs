//! The workspace is an explicit, per-turn binding. Never infer it from a node,
//! a session's launch folder, or the process cwd.
mod remote;
pub use remote::SshRefs;
use serde::Serialize;
use std::collections::{HashSet, VecDeque};
use std::fs;
use std::io::Read;
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

const MAX_SCAN_ENTRIES: usize = 5000;
const MAX_SCAN_DURATION: Duration = Duration::from_millis(150);
const SINGLE: usize = 120 * 1024;
const TOTAL: usize = 240 * 1024;
const IGNORED_DIRS: &[&str] = &[
    ".git",
    ".svn",
    ".hg",
    "node_modules",
    "target",
    "dist",
    "build",
    ".next",
    ".venv",
    "venv",
    "__pycache__",
    ".idea",
    ".vscode",
    ".ssh",
    ".gnupg",
    ".aws",
    ".kube",
    ".hermes",
];

#[derive(serde::Deserialize, Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspacePathCandidate {
    relative_path: String,
    is_dir: bool,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ExpandedRefsBlock {
    pub(crate) appended_markdown: String,
    pub(crate) resolved_labels: Vec<String>,
    pub(crate) skipped_notices: Vec<String>,
}

const SECRET_NAMES: &[&str] = &[
    ".env",
    "id_rsa",
    "id_ed25519",
    "id_dsa",
    "id_ecdsa",
    "authorized_keys",
    "known_hosts",
    ".netrc",
    ".npmrc",
    ".pypirc",
    ".git-credentials",
    "credentials.json",
];

fn protected(component: &str) -> bool {
    IGNORED_DIRS.contains(&component.trim().to_lowercase().as_str()) || is_secret_name(component)
}

/// 单看名字就知道是凭据。不含 `build`、`.hermes` 这类只是不参与引用的目录。
pub(crate) fn is_secret_name(component: &str) -> bool {
    let name = component.trim().to_lowercase();
    let name = name.as_str();
    SECRET_NAMES.contains(&name)
        || (name.starts_with(".env.")
            && !matches!(name, ".env.example" | ".env.sample" | ".env.template"))
        || matches!(
            name.rsplit_once('.'),
            Some((_, "pem" | "key" | "p12" | "pfx" | "keystore"))
        )
}

fn valid(relative: &str) -> bool {
    relative.len() <= 1024
        && !relative.contains("..")
        && relative.split('/').all(|s| {
            !s.is_empty()
                && s != "."
                && !protected(s)
                && s.chars().all(|c| c.is_alphanumeric() || "_.-".contains(c))
        })
}

pub fn canonical_root(dir: &str) -> Result<PathBuf, String> {
    let path = PathBuf::from(crate::hermes::expand_tilde(dir.trim()));
    if !path.is_absolute()
        || path
            .components()
            .any(|c| protected(&c.as_os_str().to_string_lossy()))
    {
        return Err("请用 /cwd 显式绑定允许访问的绝对工作目录".into());
    }
    let root = path.canonicalize().map_err(|_| "工作目录不可访问")?;
    if !root.is_dir()
        || root.parent().is_none()
        || root
            .components()
            .any(|c| protected(&c.as_os_str().to_string_lossy()))
    {
        return Err("工作目录不可访问或受保护".into());
    }
    Ok(root)
}

// Check each component before descending. A link into the same workspace may
// alias a protected name, so containment of the final target alone is insufficient.
fn checked(root: &Path, relative: &str) -> Option<fs::Metadata> {
    if !valid(relative) {
        return None;
    }
    let mut path = root.to_path_buf();
    for part in relative.split('/') {
        path.push(part);
        if path.symlink_metadata().ok()?.is_symlink() {
            return None;
        }
    }
    let real = path.canonicalize().ok()?;
    if !valid(real.strip_prefix(root).ok()?.to_str()?) {
        return None;
    }
    let meta = real.metadata().ok()?;
    (meta.is_dir() || (meta.is_file() && meta.nlink() == 1)).then_some(meta)
}

pub fn query_dir(root: &Path, query: &str) -> Result<(), String> {
    let prefix = query.strip_suffix('/').unwrap_or(query);
    if !query.is_empty() && !valid(prefix) {
        return Err("路径受保护或格式无效".into());
    }
    if let Some((dir, _)) = query.rsplit_once('/') {
        if !checked(root, dir).is_some_and(|m| m.is_dir()) {
            return Err("目录不可访问".into());
        }
    }
    Ok(())
}

pub fn gateway_items(root: &Path, result: &serde_json::Value) -> Vec<WorkspacePathCandidate> {
    let mut seen = HashSet::new();
    result["items"]
        .as_array()
        .into_iter()
        .flatten()
        .take(30)
        .filter_map(|item| {
            let token = item["text"].as_str()?;
            let path = token
                .strip_prefix("@folder:")
                .or_else(|| token.strip_prefix("@file:"))
                .unwrap_or(token);
            let rel = path.strip_suffix('/').unwrap_or(path);
            let meta = checked(root, rel)?;
            if !seen.insert(rel) {
                return None;
            }
            Some(candidate(rel, meta.is_dir()))
        })
        .take(8)
        .collect()
}

fn candidate(rel: &str, is_dir: bool) -> WorkspacePathCandidate {
    WorkspacePathCandidate {
        relative_path: if is_dir {
            format!("{rel}/")
        } else {
            rel.into()
        },
        is_dir,
    }
}

pub fn complete_local_workspace_paths(root: &Path, query: &str) -> Vec<WorkspacePathCandidate> {
    scan(root, query).0
}

fn scan(root: &Path, query: &str) -> (Vec<WorkspacePathCandidate>, usize) {
    let deadline = Instant::now() + MAX_SCAN_DURATION;
    let mut hits = vec![];
    let mut scanned = 0;
    let needle = query.to_lowercase();
    let mut queue = VecDeque::from([query.rsplit_once('/').map_or("", |(d, _)| d).to_owned()]);
    'walk: while let Some(dir) = queue.pop_front() {
        if scanned >= MAX_SCAN_ENTRIES || Instant::now() >= deadline {
            break;
        }
        if !dir.is_empty() && !checked(root, &dir).is_some_and(|m| m.is_dir()) {
            continue;
        }
        let Ok(entries) = fs::read_dir(root.join(&dir)) else {
            continue;
        };
        for entry in entries {
            if scanned >= MAX_SCAN_ENTRIES || Instant::now() >= deadline {
                break 'walk;
            }
            scanned += 1;
            let Ok(entry) = entry else { continue };
            let Ok(name) = entry.file_name().into_string() else {
                continue;
            };
            let rel = if dir.is_empty() {
                name
            } else {
                format!("{dir}/{name}")
            };
            if !valid(&rel) {
                continue;
            }
            let Ok(ft) = entry.file_type() else { continue };
            if ft.is_dir() {
                queue.push_back(rel.clone());
            } else if !ft.is_file() {
                continue;
            }
            let low = rel.to_lowercase();
            if !low.contains(&needle) {
                continue;
            }
            let key = (!low.starts_with(&needle), rel.len(), rel);
            if hits.len() == 8 && hits[7] <= key {
                continue;
            }
            if checked(root, &key.2).is_none() {
                continue;
            }
            let pos = hits.partition_point(|v| v < &key);
            hits.insert(pos, key);
            hits.truncate(8);
        }
    }
    (
        hits.into_iter()
            .filter_map(|(_, _, rel)| Some(candidate(&rel, checked(root, &rel)?.is_dir())))
            .collect(),
        scanned,
    )
}

fn read_ref(root: &Path, rel: &str) -> Result<String, &'static str> {
    let meta = checked(root, rel).ok_or("受保护或不存在的路径")?;
    if meta.is_dir() {
        let children = complete_local_workspace_paths(root, &format!("{rel}/"));
        let lines = children
            .iter()
            .map(|v| v.relative_path.as_str())
            .collect::<Vec<_>>()
            .join("\n");
        return Ok(format!(
            "<context_folder path=\"{rel}/\">\n{lines}\n</context_folder>"
        ));
    }
    if meta.len() > SINGLE as u64 {
        return Err("文件超过 120KB");
    }
    #[cfg(target_os = "macos")]
    let flags = libc::O_NOFOLLOW_ANY;
    #[cfg(not(target_os = "macos"))]
    let flags = libc::O_NOFOLLOW;
    let file = fs::OpenOptions::new()
        .read(true)
        .custom_flags(flags | libc::O_NONBLOCK)
        .open(root.join(rel))
        .map_err(|_| "无法读取文件")?;
    let opened = file.metadata().map_err(|_| "无法确认文件")?;
    if (meta.dev(), meta.ino(), 1) != (opened.dev(), opened.ino(), opened.nlink()) {
        return Err("文件已变化");
    }
    let mut text = String::new();
    file.take(SINGLE as u64 + 1)
        .read_to_string(&mut text)
        .map_err(|_| "仅支持 UTF-8 文本")?;
    if text.len() > SINGLE || text.contains('\0') {
        return Err("文件超过 120KB 或非文本");
    }
    Ok(format!(
        "<context_file path=\"{rel}\">\n{text}\n</context_file>"
    ))
}

impl ExpandedRefsBlock {
    fn finish(mut self) -> Self {
        if !self.resolved_labels.is_empty() {
            self.appended_markdown = format!(
                "<context_ref dermes=\"{}\">\n{}\n</context_ref>",
                self.resolved_labels.join(" "),
                self.appended_markdown
            );
        }
        self
    }
    fn push(&mut self, label: String, block: String) {
        let sep = if self.appended_markdown.is_empty() {
            ""
        } else {
            "\n\n"
        };
        let labels_len: usize = self.resolved_labels.iter().map(|s| s.len() + 1).sum();
        if self.appended_markdown.len() + sep.len() + block.len() + labels_len + label.len() + 64
            > TOTAL
        {
            self.skipped_notices
                .push("引用总量超过 240KB，已跳过部分内容".into());
            return;
        }
        self.appended_markdown.push_str(sep);
        self.appended_markdown.push_str(&block);
        self.resolved_labels.push(label);
    }
}

pub async fn expand_workspace_references(
    root: PathBuf,
    files: Vec<String>,
    diff: bool,
) -> Result<ExpandedRefsBlock, String> {
    let mut result = ExpandedRefsBlock::default();
    if diff {
        match tokio::time::timeout(Duration::from_secs(3), git_patch(&root)).await {
            Ok(Ok(patch)) if !patch.is_empty() => result.push(
                "diff".into(),
                format!("<context_git_diff>\n{patch}\n</context_git_diff>"),
            ),
            Ok(Ok(_)) => result.skipped_notices.push("没有可引用的 Git 变更".into()),
            _ => result
                .skipped_notices
                .push("无法安全读取 Git 变更，请检查仓库、大小和 HEAD".into()),
        }
    }
    tokio::task::spawn_blocking(move || {
        let mut seen = HashSet::new();
        if files.len() > 32 {
            result.skipped_notices.push("每轮最多检查 32 个路径".into());
        }
        for label in files.into_iter().take(32) {
            let rel = label.strip_suffix('/').unwrap_or(&label);
            if !seen.insert(rel.to_owned()) {
                continue;
            }
            match read_ref(&root, rel) {
                Ok(block) => result.push(label, block),
                Err(reason) => result.skipped_notices.push(reason.into()),
            }
        }
        result.finish()
    })
    .await
    .map_err(|_| "工作区读取失败".into())
}

// Limit stdout while the process runs. Dropping a timed-out/oversized command
// kills it. Neither diagnostics nor repository-provided external diffs are used.
async fn git(root: &Path, args: &[&str], paths: &[String], limit: usize) -> Result<String, ()> {
    use std::process::Stdio;
    use tokio::io::AsyncReadExt;
    let mut cmd = tokio::process::Command::new("git");
    let mut child = cmd
        .env_clear()
        .env("PATH", "/usr/bin:/bin")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_NO_LAZY_FETCH", "1")
        .arg("-C")
        .arg(root)
        .args([
            "--literal-pathspecs",
            "-c",
            "core.fsmonitor=false",
            "-c",
            "core.hooksPath=/dev/null",
        ])
        .args(args)
        .args(paths)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| ())?;
    let mut buf = String::new();
    child
        .stdout
        .take()
        .ok_or(())?
        .take(limit as u64 + 1)
        .read_to_string(&mut buf)
        .await
        .map_err(|_| ())?;
    if buf.len() > limit || !child.wait().await.map_err(|_| ())?.success() {
        return Err(());
    }
    Ok(buf)
}

fn patchable(root: &Path, rel: &str) -> bool {
    if !valid(rel) {
        return false;
    }
    let mut path = root.to_owned();
    for part in rel.split('/') {
        path.push(part);
        match path.symlink_metadata() {
            Ok(m) if m.is_symlink() => return false,
            Ok(_) => (),
            Err(e) => return e.kind() == std::io::ErrorKind::NotFound, // tracked deletion
        }
    }
    checked(root, rel).is_some_and(|m| m.is_file() && m.len() <= SINGLE as u64)
}

async fn git_patch(root: &Path) -> Result<String, ()> {
    const INDEX_LIMIT: usize = 4 * 1024 * 1024;
    // A repository-local clean/process filter can execute even when Git's
    // external diff and textconv are disabled. Read key names only.
    let config = git(
        root,
        &["config", "--name-only", "--list", "-z"],
        &[],
        INDEX_LIMIT,
    )
    .await?;
    if config.split_terminator('\0').any(|key| {
        key.starts_with("filter.") && (key.ends_with(".clean") || key.ends_with(".process"))
    }) {
        return Err(());
    }
    // Inspect names, never generate a repository-wide patch and redact it
    // afterwards. The index reports repository-relative names even below /cwd.
    let prefix = git(root, &["rev-parse", "--show-prefix"], &[], 4096).await?;
    let prefix = prefix.strip_suffix('\n').ok_or(())?;
    let staged = git(
        root,
        &[
            "diff-index",
            "--cached",
            "--no-renames",
            "--raw",
            "--no-abbrev",
            "--no-relative",
            "-z",
            "HEAD",
            "--",
        ],
        &[],
        INDEX_LIMIT,
    )
    .await?;
    // Inspect both names of staged moves without asking Git to open
    // protected content for similarity matching. Also cover overwriting
    // an existing tracked destination and moves into a protected path.
    let mut unsafe_delete = false;
    let mut protected_objects = HashSet::new();
    let mut changes = vec![];
    let mut records = staged.split_terminator('\0');
    while let Some(header) = records.next() {
        let path = records.next().ok_or(())?;
        let fields: Vec<_> = header.split_whitespace().collect();
        let [_, _, old, new, status] = fields[..] else {
            return Err(());
        };
        let rel = path.strip_prefix(prefix);
        if let Some(name) = rel.filter(|p| valid(p)) {
            changes.push((name, old, new, status));
        } else {
            unsafe_delete |= status == "D";
            for id in [old, new] {
                if !id.bytes().all(|v| v == b'0') {
                    protected_objects.insert(id);
                }
            }
        }
    }
    let blocked: HashSet<_> = changes
        .into_iter()
        .filter_map(|(path, old, new, status)| {
            ((unsafe_delete && status == "A")
                || protected_objects.contains(old)
                || protected_objects.contains(new))
            .then_some(path)
        })
        .collect();
    let tracked = git(
        root,
        &["ls-files", "--cached", "--with-tree=HEAD", "-z", "--", "."],
        &[],
        INDEX_LIMIT,
    )
    .await?;
    let mut paths = vec![];
    let mut patch = String::new();
    for (i, rel) in tracked.split_terminator('\0').enumerate() {
        // Yield to cancellation and the enclosing wall-clock timeout during
        // long metadata walks, before starting any patch process.
        if i % 64 == 0 {
            tokio::task::yield_now().await;
        }
        if blocked.contains(rel) || !patchable(root, rel) {
            continue;
        }
        paths.push(rel.to_owned());
    }
    for batch in paths.chunks(128) {
        let out = git(
            root,
            &[
                "diff",
                "HEAD",
                "--relative",
                "--no-color",
                "--no-ext-diff",
                "--no-textconv",
                "--no-renames",
                "--ignore-submodules=all",
                "--",
            ],
            batch,
            SINGLE - patch.len(),
        )
        .await?;
        patch.push_str(&out);
    }
    Ok(patch)
}

// The shared gateway expands these directives even inside pasted code and
// quoted history. A word joiner keeps them literal, including in managed turns.
pub fn literal_prompt(text: &str) -> String {
    static RE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    RE.get_or_init(|| regex::Regex::new(r"@((?:diff|staged)\b|[a-zA-Z][a-zA-Z0-9_-]*:)").unwrap())
        .replace_all(text, "@\u{2060}$1")
        .into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;
    struct Fixture(PathBuf);
    impl Fixture {
        fn new(tag: &str) -> Self {
            let path =
                std::env::temp_dir().join(format!("dermes-refs-{}-{tag}", std::process::id()));
            fs::create_dir(&path).unwrap();
            Self(path.canonicalize().unwrap())
        }
        fn write(&self, p: &str, data: &str) {
            let path = self.0.join(p);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, data).unwrap();
        }
        fn git(&self, args: &[&str]) {
            let status = std::process::Command::new("git")
                .env_clear()
                .env("PATH", "/usr/bin:/bin")
                .env("GIT_CONFIG_NOSYSTEM", "1")
                .env("GIT_CONFIG_GLOBAL", "/dev/null")
                .current_dir(&self.0)
                .args([
                    "-c",
                    "user.name=Test",
                    "-c",
                    "user.email=test@example.invalid",
                ])
                .args(args)
                .status()
                .unwrap();
            assert!(status.success());
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.0).unwrap();
        }
    }

    #[tokio::test]
    async fn sandbox_filters_components_aliases_and_bytes() {
        let f = Fixture::new("sandbox");
        f.write("outside", "private");
        f.write("src/main.rs", "ok");
        f.write("src/.env.example", "example");
        let root = f.0.join("src");
        let mut files = vec![
            "main.rs",
            ".env.example",
            "../outside",
            "../../etc/passwd",
            "/outside",
            "link",
            "alias",
            "linked/main.rs",
            "binary",
            "big",
            "hard",
        ];
        for path in [
            ".env",
            ".env.production",
            "cert.PEM",
            "a.key",
            "x.p12",
            "x.pfx",
            "a.keystore",
            "id_rsa",
            "id_ed25519",
            "known_hosts",
            ".git/config",
            "node_modules/readme",
            "sub/.env.dev/token",
        ] {
            f.write(&format!("src/{path}"), "private");
            files.push(path);
        }
        symlink("../outside", root.join("link")).unwrap();
        symlink(".env", root.join("alias")).unwrap();
        symlink(".", root.join("linked")).unwrap();
        fs::hard_link(root.join(".env"), root.join("hard")).unwrap();
        f.write("src/binary", "private\0");
        f.write("src/big", &"界".repeat(SINGLE / 3 + 1));
        assert!(canonical_root("").is_err() && canonical_root(".").is_err());
        for q in ["linked/", "../", "sub/.env.dev/", "/", "node_modules/"] {
            assert!(query_dir(&root, q).is_err());
        }
        let paths = complete_local_workspace_paths(&root, "");
        assert!(paths.iter().all(|p| matches!(
            p.relative_path.as_str(),
            "main.rs" | ".env.example" | "sub/" | "big" | "binary"
        )));
        let out = expand_workspace_references(
            root.clone(),
            files.into_iter().map(String::from).collect(),
            false,
        )
        .await
        .unwrap();
        assert_eq!(out.resolved_labels, ["main.rs", ".env.example"]);
        assert!(!out.appended_markdown.contains("private"));
        for name in ["one", "two", "three"] {
            f.write(&format!("src/{name}"), &"界".repeat(SINGLE / 3));
        }
        let out = expand_workspace_references(
            root,
            vec!["one".into(), "two".into(), "three".into()],
            false,
        )
        .await
        .unwrap();
        assert_eq!(out.resolved_labels, ["one"]);
        assert!(out.appended_markdown.len() <= TOTAL);
    }

    #[tokio::test]
    async fn git_head_includes_staged_unstaged_and_safe_deletion_only() {
        let f = Fixture::new("git");
        f.git(&["init", "-q"]);
        for path in [
            "app/.env",
            "app/cert.pem",
            "app/install.key",
            "sibling/out",
            "app/build/data",
            "app/linked",
        ] {
            f.write(path, "private");
        }
        for path in ["app/src/a.rs", "app/b", "app/removed"] {
            f.write(path, "original");
        }
        f.write("app/old.txt", "moved-to-private");
        f.write("app/existing", "was-harmless");
        f.write("app/another.key", "protected-existing");
        f.git(&["add", "."]);
        f.git(&["commit", "-qm", "fixture"]);
        f.write("app/src/a.rs", "staged");
        f.git(&["add", "app/src/a.rs"]);
        f.write("app/b", "unstaged");
        f.write("app/.env", "new-private");
        f.write("app/build/data", "heavy");
        f.write("sibling/out", "outside-change");
        f.git(&["rm", "-q", "app/removed", "app/cert.pem"]);
        f.git(&["mv", "app/install.key", "app/innocent.txt"]);
        f.git(&["mv", "app/old.txt", "app/new.key"]);
        f.git(&["mv", "-f", "app/another.key", "app/existing"]);
        fs::remove_file(f.0.join("app/linked")).unwrap();
        symlink("../sibling/out", f.0.join("app/linked")).unwrap();
        let result = expand_workspace_references(f.0.join("app"), vec![], true)
            .await
            .unwrap();
        let patch = result.appended_markdown;
        for good in [
            "+staged",
            "+unstaged",
            "a/src/a.rs",
            "a/removed",
            "deleted file mode",
        ] {
            assert!(patch.contains(good), "{patch}");
        }
        for bad in [
            "private",
            "outside-change",
            "innocent",
            "existing",
            "old.txt",
            "cert.pem",
            "linked",
            "heavy",
            ".env",
            "install.key",
            "sibling/",
        ] {
            assert!(!patch.contains(bad), "{patch}");
        }
    }

    #[tokio::test]
    async fn git_clean_filter_is_never_run_and_staged_additions_are_supported() {
        let f = Fixture::new("filter");
        f.git(&["init", "-q"]);
        f.write("one", "first");
        f.git(&["add", "."]);
        f.git(&["commit", "-qm", "fixture"]);
        f.write("two", "second");
        f.git(&["add", "two"]);
        assert!(git_patch(&f.0).await.unwrap().contains("+second"));
        f.write(".gitattributes", "* filter=fixture");
        f.git(&["config", "filter.fixture.clean", "touch unexpected"]);
        f.write("one", "changed");
        assert!(git_patch(&f.0).await.is_err());
        assert!(!f.0.join("unexpected").exists());
    }

    #[test]
    fn scan_budget_and_ignored_tree() {
        let f = Fixture::new("budget");
        f.write("src/App.tsx", "ok");
        fs::create_dir(f.0.join("node_modules")).unwrap();
        for i in 0..10000 {
            fs::write(f.0.join(format!("node_modules/{i}")), "").unwrap();
        }
        let start = Instant::now();
        let (items, count) = scan(&f.0, "App");
        let elapsed = start.elapsed();
        eprintln!("ignored 10000, inspected {count}, {elapsed:?}");
        assert!(elapsed < MAX_SCAN_DURATION && count == 3);
        assert_eq!(items[0].relative_path, "src/App.tsx");
        fs::rename(f.0.join("node_modules"), f.0.join("large")).unwrap();
        let start = Instant::now();
        let (items, count) = scan(&f.0, "large/");
        eprintln!("large inspected {count}, {:?}", start.elapsed());
        assert!(count <= MAX_SCAN_ENTRIES && items.len() <= 8);
        assert!(count == MAX_SCAN_ENTRIES || start.elapsed() >= MAX_SCAN_DURATION);
    }
}
