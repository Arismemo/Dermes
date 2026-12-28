//! 本地生成产物的只读核验，以及 Quick Look 预览与 Finder 定位。
//! 候选路径来自模型输出，不可信：只认本机直连节点上真实存在的普通文件，打开前再核验一遍。
use serde::Serialize;
use std::fs;
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::path::{Component, Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use tauri::State;
use tokio::process::Command;
use tokio::task::JoinHandle;

use crate::config::ProfileConfig;
use crate::{active_profile, bots, workspace_refs, AppState};

const MAX_CANDIDATES: usize = 4;
const MAX_PATH_BYTES: usize = 1024;

/// 双击就会运行、安装、挂载或跳转的类型。
const BLOCKED_EXTENSIONS: &[&str] = &[
    "action", "app", "appex", "applescript", "bash", "bat", "bin", "bundle", "cmd", "command",
    "csh", "dmg", "dylib", "env", "exe", "fileloc", "fish", "framework", "inetloc", "iso", "jar",
    "kext", "ksh", "mobileconfig", "mpkg", "msi", "osax", "pkg", "plugin", "prefpane", "ps1",
    "qlgenerator", "run", "saver", "scpt", "scptd", "sh", "so", "sparsebundle", "sparseimage",
    "terminal", "tool", "url", "webloc", "workflow", "xip", "xpc", "zsh",
];

const SENSITIVE_DIRS: &[&str] = &[
    ".aws", ".azure", ".config", ".docker", ".git", ".gnupg", ".kube", ".ssh", "keychains",
];

/// macOS 根目录下指向 `/private` 的系统链接。只有 root 能改，用户和智能体都动不了。
#[cfg(target_os = "macos")]
const SYSTEM_LINKS: &[&str] = &["tmp", "var"];
#[cfg(not(target_os = "macos"))]
const SYSTEM_LINKS: &[&str] = &[];

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VerifiedArtifact {
    pub path: String,
    pub file_name: String,
    pub size_bytes: u64,
}

/// 核验要参照的位置。测试换成临时目录，不碰真实的家目录。
struct Places {
    home: Option<PathBuf>,
    hermes_home: PathBuf,
}

impl Places {
    fn current() -> Self {
        Self { home: dirs::home_dir(), hermes_home: bots::hermes_home_dir() }
    }

    fn expand(&self, raw: &str) -> Option<PathBuf> {
        match raw.strip_prefix("~/") {
            Some(rest) => Some(self.home.as_ref()?.join(rest.trim_start_matches('/'))),
            None => Some(PathBuf::from(raw)),
        }
    }
}

/// 拼成绝对路径。结果总以 `/` 开头，所以传给命令时不会被当成选项。
fn absolute(raw: &str, working_dir: Option<&str>, places: &Places) -> Option<PathBuf> {
    let raw = raw.trim();
    if raw.is_empty() || raw.len() > MAX_PATH_BYTES || raw.chars().any(char::is_control) {
        return None;
    }
    let path = if raw.starts_with('/') || raw.starts_with("~/") {
        places.expand(raw)?
    } else {
        places.expand(working_dir?.trim())?.join(raw)
    };
    if !path.is_absolute() || path.components().any(|part| part == Component::ParentDir) {
        return None;
    }
    let mut parts = path.components().skip(1).peekable();
    let through_system_link =
        parts.peek().is_some_and(|top| SYSTEM_LINKS.iter().any(|link| top.as_os_str() == *link));
    let root = Path::new(if through_system_link { "/private" } else { "/" });
    Some(root.join(parts.collect::<PathBuf>()))
}

fn names(path: &Path) -> Option<Vec<String>> {
    path.components()
        .skip(1)
        .map(|part| part.as_os_str().to_str().map(|name| name.trim().to_lowercase()))
        .collect()
}

/// Hermes 目录里只有导出缓存和计划可以预览，配置、记忆和会话库都不行。
fn hermes_allows(rest: &[String]) -> bool {
    let rest = match rest {
        [profiles, _, rest @ ..] if profiles == "profiles" => rest,
        rest => rest,
    };
    matches!(rest, [top, _, ..] if top == "cache" || top == "plans")
}

fn names_allowed(names: &[String]) -> bool {
    let Some((file, dirs)) = names.split_last() else {
        return false;
    };
    let extension = Path::new(file).extension().and_then(|ext| ext.to_str());
    extension.is_some_and(|ext| !BLOCKED_EXTENSIONS.contains(&ext))
        && file != "config.toml"
        && !names.iter().any(|name| workspace_refs::is_secret_name(name))
        && !dirs.iter().any(|name| SENSITIVE_DIRS.contains(&name.as_str()))
        && names
            .iter()
            .enumerate()
            .all(|(i, name)| name != ".hermes" || hermes_allows(&names[i + 1..]))
}

fn identity(meta: &fs::Metadata) -> (u64, u64) {
    (meta.dev(), meta.ino())
}

/// 从根往下逐级看，任何一级是链接就不认。依次返回每一级的元数据，最后一个是文件本身。
fn walk(path: &Path) -> Option<Vec<fs::Metadata>> {
    let mut current = PathBuf::from("/");
    let mut levels = Vec::new();
    for part in path.components().skip(1) {
        current.push(part);
        levels.push(fs::symlink_metadata(&current).ok()?);
    }
    let (file, dirs) = levels.split_last()?;
    (dirs.iter().all(|meta| meta.is_dir())
        && file.is_file()
        && file.nlink() == 1
        && file.permissions().mode() & 0o111 == 0)
        .then_some(levels)
}

fn verify(raw: &str, working_dir: Option<&str>, places: &Places) -> Option<VerifiedArtifact> {
    let wanted = absolute(raw, working_dir, places)?;
    if !names_allowed(&names(&wanted)?) {
        return None;
    }
    let first = walk(&wanted)?;
    // 文件系统不分大小写，还会折叠 `ſ` 这类字符，所以按磁盘上的真名再查一遍
    let real = wanted.canonicalize().ok()?;
    let real_names = names(&real)?;
    if !names_allowed(&real_names) {
        return None;
    }
    let levels = walk(&real)?;
    let meta = levels.last()?;
    if identity(first.last()?) != identity(meta) {
        return None;
    }
    // 这些目录可能是指向别处的链接，光比路径文字会漏，要比目录本身
    let id_of = |path: PathBuf| fs::metadata(path).ok().map(|meta| identity(&meta));
    let hermes = id_of(places.hermes_home.clone());
    let private = places
        .home
        .iter()
        .flat_map(|home| [home.join(".ssh"), home.join(".config/dermes")])
        .filter_map(id_of)
        .collect::<Vec<_>>();
    for (i, level) in levels.iter().enumerate() {
        let id = identity(level);
        if private.contains(&id) || (hermes == Some(id) && !hermes_allows(&real_names[i + 1..])) {
            return None;
        }
    }
    Some(VerifiedArtifact {
        path: real.to_str()?.to_owned(),
        file_name: real.file_name()?.to_str()?.to_owned(),
        size_bytes: meta.len(),
    })
}

fn is_local(profile: &ProfileConfig, profile_id: &str) -> bool {
    profile.id == profile_id && bots::is_direct_local_profile(profile)
}

fn probe(
    profile: &ProfileConfig,
    profile_id: &str,
    working_dir: Option<&str>,
    candidates: &[String],
    places: &Places,
) -> Vec<VerifiedArtifact> {
    let mut found: Vec<VerifiedArtifact> = Vec::new();
    if !is_local(profile, profile_id) {
        return found;
    }
    for raw in candidates.iter().take(MAX_CANDIDATES) {
        if let Some(artifact) = verify(raw, working_dir, places) {
            if found.iter().all(|other| other.path != artifact.path) {
                found.push(artifact);
            }
        }
    }
    found
}

/// 重新核验，再给出要运行的命令。只用 `qlmanage -p` 和 `open -R`：不带 `-R` 的 `open` 会运行文件。
fn viewer_command(
    profile: &ProfileConfig,
    profile_id: &str,
    working_dir: Option<&str>,
    path: &str,
    reveal_in_finder: bool,
    places: &Places,
) -> Result<Command, String> {
    if !is_local(profile, profile_id) {
        return Err("仅本机直连节点支持预览本地文件".into());
    }
    let artifact = verify(path, working_dir, places).ok_or("文件不存在、已变更或受保护")?;
    let (program, option) = if reveal_in_finder {
        ("/usr/bin/open", "-R")
    } else {
        ("/usr/bin/qlmanage", "-p")
    };
    let mut command = Command::new(program);
    command
        .arg(option)
        .arg(&artifact.path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    Ok(command)
}

/// 预览窗口关掉之前 `qlmanage` 一直在跑，所以在后台等它退出并回收，不留僵尸进程。
fn launch(mut command: Command) -> Result<JoinHandle<()>, String> {
    let mut child = command.spawn().map_err(|_| "无法启动 macOS 预览或 Finder")?;
    Ok(tokio::spawn(async move {
        let _ = child.wait().await;
    }))
}

#[tauri::command]
pub(crate) async fn probe_local_artifacts(
    state: State<'_, Arc<AppState>>,
    profile_id: String,
    working_dir: Option<String>,
    candidates: Vec<String>,
) -> Result<Vec<VerifiedArtifact>, String> {
    let profile = active_profile(&state).await?;
    tokio::task::spawn_blocking(move || {
        probe(&profile, &profile_id, working_dir.as_deref(), &candidates, &Places::current())
    })
    .await
    .map_err(|_| "核验本地文件失败".to_string())
}

#[tauri::command]
pub(crate) async fn preview_local_artifact(
    state: State<'_, Arc<AppState>>,
    profile_id: String,
    working_dir: Option<String>,
    path: String,
    reveal_in_finder: bool,
) -> Result<(), String> {
    let profile = active_profile(&state).await?;
    let command = tokio::task::spawn_blocking(move || {
        viewer_command(
            &profile,
            &profile_id,
            working_dir.as_deref(),
            &path,
            reveal_in_finder,
            &Places::current(),
        )
    })
    .await
    .map_err(|_| "核验本地文件失败".to_string())??;
    launch(command).map(drop)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    struct Fixture {
        root: PathBuf,
        places: Places,
    }

    impl Fixture {
        fn new(tag: &str) -> Self {
            Self::at(&std::env::temp_dir(), tag)
        }

        // 不取规范路径：macOS 的临时目录在 `/var` 下，正好经过系统链接
        fn at(parent: &Path, tag: &str) -> Self {
            let root = parent.join(format!("dermes-artifacts-{}-{tag}", std::process::id()));
            fs::create_dir(&root).unwrap();
            let home = root.join("home");
            fs::create_dir(&home).unwrap();
            let places = Places { hermes_home: home.join(".hermes"), home: Some(home) };
            Self { root, places }
        }

        fn write(&self, path: &str) -> String {
            let path = self.root.join(path);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, "data").unwrap();
            path.to_str().unwrap().to_owned()
        }

        fn path(&self, path: &str) -> String {
            self.root.join(path).to_str().unwrap().to_owned()
        }

        fn real(&self, path: &str) -> String {
            self.root.canonicalize().unwrap().join(path).to_str().unwrap().to_owned()
        }

        fn names(&self, working_dir: Option<&str>, candidates: &[&str]) -> Vec<String> {
            let candidates = candidates.iter().map(|c| c.to_string()).collect::<Vec<_>>();
            probe(&local(), "node", working_dir, &candidates, &self.places)
                .into_iter()
                .map(|artifact| artifact.file_name)
                .collect()
        }

        fn accepts(&self, path: &str) -> bool {
            !self.names(None, &[path]).is_empty()
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    fn node(base_url: &str, ssh_tunnel: Option<&str>) -> ProfileConfig {
        serde_json::from_value(serde_json::json!({
            "id": "node", "name": "Node", "base_url": base_url, "api_key": "",
            "ssh_tunnel": ssh_tunnel,
        }))
        .unwrap()
    }

    fn local() -> ProfileConfig {
        node("http://127.0.0.1:8642", None)
    }

    #[test]
    fn ordinary_files_are_verified() {
        let f = Fixture::new("ordinary");
        let chart = f.write("out/chart.png");
        let found = probe(&local(), "node", None, &[chart.clone(), chart], &f.places);
        assert_eq!(
            found,
            [VerifiedArtifact {
                path: f.real("out/chart.png"),
                file_name: "chart.png".into(),
                size_bytes: 4,
            }]
        );
        for name in ["网络 拓扑图.png", "build/报告.pdf", "dist/a.html", "REPORT.PDF", "-p.png"] {
            assert!(f.accepts(&f.write(name)), "{name}");
        }
        f.write("home/图表.csv");
        assert!(f.accepts("~/图表.csv"));
    }

    #[test]
    fn relative_plans_need_a_working_directory() {
        let f = Fixture::new("plans");
        f.write("project/.hermes/plans/p1.md");
        f.write("project/.hermes/config.yaml");
        let dir = f.path("project");
        let plan = ".hermes/plans/p1.md";
        assert_eq!(f.names(Some(&dir), &[plan]), ["p1.md"]);
        assert!(f.names(None, &[plan]).is_empty());
        assert!(f.names(Some(""), &[plan]).is_empty());
        assert!(f.names(Some("project"), &[plan]).is_empty());
        assert!(f.names(Some(&dir), &[".hermes/config.yaml", "../project/.hermes/plans/p1.md"]).is_empty());
    }

    #[test]
    fn sensitive_and_executable_files_are_rejected() {
        let f = Fixture::new("sensitive");
        for name in [
            "home/.config/dermes/config.toml", "home/.config/dermes/notes.md", "home/.ssh/notes.md",
            "home/.aws/a.json", "home/Library/Keychains/a.db", "config.toml", ".env", ".env.local",
            "prod.env", "id_rsa", "server.pem", "SERVER.PEM", "tls.Key", ".ENV", ".SSH/a.md",
            "credentials.json", "script.sh", "SCRIPT.SH", "run.command", "setup.pkg", "disk.dmg",
            "link.webloc", "noextension",
        ] {
            assert!(!f.accepts(&f.write(name)), "{name}");
        }
        let tool = f.write("tool.txt");
        assert!(f.accepts(&tool));
        fs::set_permissions(&tool, fs::Permissions::from_mode(0o755)).unwrap();
        assert!(!f.accepts(&tool));
    }

    #[test]
    fn missing_paths_directories_and_malformed_input_are_rejected() {
        let f = Fixture::new("shape");
        let good = f.write("a.png");
        fs::create_dir_all(f.root.join("App.app/Contents")).unwrap();
        fs::create_dir(f.root.join("folder.png")).unwrap();
        for bad in [
            f.path("App.app"), f.path("folder.png"), f.path("missing.png"), f.path("a.png/b.png"),
            f.path("folder.png/../a.png"), good.replace("a.png", "\u{7}a.png"),
            "/.".repeat(MAX_PATH_BYTES / 2) + &good, "/".into(), "".into(), "  ".into(),
            "/dev/null".into(), "-p".into(),
        ] {
            assert!(!f.accepts(&bad), "{bad:?}");
        }
        assert!(f.accepts(&good) && f.accepts(&format!("/./{good}")));
    }

    #[test]
    fn links_are_rejected_at_every_level() {
        let f = Fixture::new("links");
        let good = f.write("real/a.png");
        symlink(&good, f.root.join("file-link.png")).unwrap();
        symlink(f.root.join("real"), f.root.join("dir-link")).unwrap();
        symlink(f.root.join("gone.png"), f.root.join("dangling.png")).unwrap();
        assert!(f.accepts(&good));
        for bad in ["file-link.png", "dir-link/a.png", "dangling.png"] {
            assert!(!f.accepts(&f.path(bad)), "{bad}");
        }
        f.write("real/.hermes/plans/p1.md");
        assert!(f.names(Some(&f.path("dir-link")), &[".hermes/plans/p1.md"]).is_empty());
        fs::hard_link(&good, f.root.join("second.png")).unwrap();
        assert!(!f.accepts(&good) && !f.accepts(&f.path("second.png")));
    }

    #[test]
    fn hermes_home_exposes_only_cache_and_plans() {
        let mut f = Fixture::new("hermes");
        let home = |f: &Fixture, dir: &str| {
            for (name, allowed) in [
                ("cache/images/a.png", true), ("plans/p.md", true),
                ("profiles/coder/cache/b.png", true), ("profiles/coder/plans/p.md", true),
                ("config.yaml", false), ("memories/MEMORY.md", false), ("cache.md", false),
                ("skills/cache/a.md", false), ("profiles/coder/SOUL.md", false),
                ("profiles/cache/notes.md", false), ("cache/.env.local", false),
            ] {
                assert_eq!(f.accepts(&f.write(&format!("{dir}/{name}"))), allowed, "{dir}/{name}");
            }
        };
        home(&f, "home/.hermes");
        // 家目录改了名字，或者配置里写的是指向它的链接，规则照样生效
        fs::create_dir(f.root.join("custom")).unwrap();
        symlink(f.root.join("custom"), f.root.join("hermes-link")).unwrap();
        f.places.hermes_home = f.root.join("hermes-link");
        home(&f, "custom");
    }

    #[test]
    fn private_folders_kept_elsewhere_are_rejected() {
        let f = Fixture::new("dotfiles");
        let notes = f.write("dotfiles/ssh/notes.md");
        assert!(f.accepts(&notes));
        symlink(f.root.join("dotfiles/ssh"), f.root.join("home/.ssh")).unwrap();
        assert!(!f.accepts(&notes));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn system_links_and_name_folding_on_macos() {
        let f = Fixture::at(Path::new("/tmp"), "system");
        let chart = f.write("chart.png");
        assert!(chart.starts_with("/tmp/") && f.accepts(&chart));
        assert!(f.accepts(&format!("/private{chart}")));
        f.write(".ssh/a.md");
        f.write("script.sh");
        // 卷不分大小写时这些名字会打开上面的文件，分大小写时它们不存在，两种都不能通过
        for alias in [".SSH/a.md", ".ſſh/a.md", "script.SH", "script.ſh"] {
            assert!(!f.accepts(&f.path(alias)), "{alias}");
        }
        if f.root.join("CHART.PNG").exists() {
            let found = verify(&f.path("CHART.PNG"), None, &f.places).unwrap();
            assert_eq!(found.file_name, "chart.png");
        }
    }

    #[test]
    fn at_most_four_candidates_are_checked() {
        let f = Fixture::new("cap");
        let paths = (0..6).map(|i| f.write(&format!("{i}.png"))).collect::<Vec<_>>();
        let paths = paths.iter().map(String::as_str).collect::<Vec<_>>();
        assert_eq!(f.names(None, &paths), ["0.png", "1.png", "2.png", "3.png"]);
    }

    #[test]
    fn remote_nodes_never_touch_local_files() {
        let f = Fixture::new("remote");
        let chart = f.write("chart.png");
        for (profile, id) in [
            (node("https://hermes.example.com", None), "node"),
            (node("http://127.0.0.1:18642", Some("ssh -N -L 18642:127.0.0.1:8642 u@h")), "node"),
            (local(), "other"),
        ] {
            assert!(probe(&profile, id, None, &[chart.clone()], &f.places).is_empty());
            assert!(viewer_command(&profile, id, None, &chart, false, &f.places).is_err());
        }
    }

    #[test]
    fn the_viewer_checks_the_file_again() {
        let f = Fixture::new("viewer");
        let chart = f.write("-chart.png");
        let real = f.real("-chart.png");
        let command = |reveal| viewer_command(&local(), "node", None, &chart, reveal, &f.places);
        for (reveal, program, option) in [(false, "/usr/bin/qlmanage", "-p"), (true, "/usr/bin/open", "-R")] {
            let command = command(reveal).unwrap();
            assert_eq!(command.as_std().get_program(), program);
            assert_eq!(command.as_std().get_args().collect::<Vec<_>>(), [option, real.as_str()]);
        }
        let outside = f.write("outside.png");
        fs::remove_file(&chart).unwrap();
        assert!(command(false).is_err());
        symlink(outside, &chart).unwrap();
        assert!(command(false).is_err() && command(true).is_err());
    }

    #[tokio::test]
    async fn finished_viewers_are_reaped() {
        let mut command = Command::new("/bin/sh");
        command.args(["-c", "exit 0"]);
        launch(command).unwrap().await.unwrap();
        assert!(launch(Command::new("/nonexistent/viewer")).is_err());
    }
}
