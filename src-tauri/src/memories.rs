//! Hermes 1.1.1 builtin memory files. Never log markdown or derive a filename from an IPC value.
use crate::bots;
#[cfg(test)]
use crate::config::ProfileConfig;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::path::Path;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentMemoryState {
    bot_id: String,
    can_edit: bool,
    file: Option<MemoryFile>,
    unavailable: Option<String>,
}

pub fn local(bot: &str, file: MemoryFile) -> AgentMemoryState {
    AgentMemoryState {
        bot_id: bot.into(),
        can_edit: true,
        file: Some(file),
        unavailable: None,
    }
}

pub(crate) fn remote(bot: &str, can_edit: bool, file: MemoryFile) -> AgentMemoryState {
    AgentMemoryState {
        bot_id: bot.into(),
        can_edit,
        file: Some(file),
        unavailable: None,
    }
}

pub fn unavailable(bot: &str, gateway: bool) -> Result<AgentMemoryState, String> {
    // slash.exec needs a business session. /memory only reviews approvals, learning.detail
    // addresses a single chunk. Neither is an authoritative, profile-bound snapshot.
    let message = if gateway {
        "此版本的远端 Gateway 不提供完整记忆快照。/memory 仅用于审批记忆写入。"
    } else {
        "远端 API 模式暂不支持直读磁盘记忆文件，可在对话中直接要求 Hermes 更新或忘掉某条记忆。"
    };
    Ok(AgentMemoryState {
        bot_id: bots::validate_bot_id(bot)?,
        can_edit: false,
        file: None,
        unavailable: Some(message.into()),
    })
}

#[cfg(test)]
pub fn require_local(
    profile: &ProfileConfig,
    expected: &str,
    base_url: &str,
) -> Result<(), String> {
    if profile.id != expected
        || profile.base_url != base_url
        || !bots::is_direct_local_profile(profile)
    {
        return Err("仅允许当前本机直连节点管理记忆，请重新打开档案台".into());
    }
    Ok(())
}

pub(crate) fn filename(kind: &str) -> Result<&'static str, String> {
    match kind {
        "agent" => Ok("MEMORY.md"),
        "user" => Ok("USER.md"),
        _ => Err("未知的记忆文件类型".into()),
    }
}

#[derive(Serialize)]
pub struct MemoryFile {
    content: String,
    exists: bool,
    revision: String,
}

fn snapshot(bot: &str, name: &str, body: Option<String>) -> MemoryFile {
    let exists = body.is_some();
    let content = body.unwrap_or_default();
    let mut hash = Sha256::new();
    hash.update(bot);
    hash.update([0]);
    hash.update(name);
    hash.update([exists as u8]);
    hash.update(content.as_bytes());
    let revision = hash.finalize().iter().map(|b| format!("{b:02x}")).collect();
    MemoryFile {
        content,
        exists,
        revision,
    }
}

#[cfg(unix)]
mod disk {
    use super::*;
    use std::ffi::{CStr, CString};
    use std::fs::{File, OpenOptions, Permissions};
    use std::io::{self, Read, Write};
    use std::os::fd::{AsRawFd, FromRawFd};
    use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt};
    use std::sync::atomic::{AtomicU64, Ordering};

    const DIR: i32 = libc::O_RDONLY | libc::O_DIRECTORY;
    const INVALID: &str = "记忆路径不可用，请检查分身、权限和文件链接";
    const LIMIT: u64 = 4 * 1024 * 1024;

    // Each component is opened relative to its already pinned parent. No canonicalize/open gap.
    fn open_at(dir: &File, name: &CStr, flags: i32) -> io::Result<File> {
        // SAFETY: dir outlives this call, name is NUL terminated and mode is supplied for O_CREAT.
        let fd = unsafe {
            libc::openat(
                dir.as_raw_fd(),
                name.as_ptr(),
                flags | libc::O_NOFOLLOW | libc::O_CLOEXEC | libc::O_NONBLOCK,
                0o600 as libc::c_int,
            )
        };
        if fd < 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: openat returned a new owned descriptor.
        let file = unsafe { File::from_raw_fd(fd) };
        let meta = file.metadata()?;
        if flags & libc::O_DIRECTORY == 0 && (!meta.is_file() || meta.nlink() != 1) {
            return Err(io::Error::other(INVALID));
        }
        Ok(file)
    }

    fn directory(home: &Path, bot: &str, create: bool) -> Result<Option<File>, String> {
        if bots::validate_bot_id(bot)? != bot || !home.is_absolute() {
            return Err(INVALID.into());
        }
        let mut dir = OpenOptions::new()
            .read(true)
            .custom_flags(DIR | libc::O_NOFOLLOW)
            .open(home)
            .map_err(|_| INVALID)?;
        if bot != "default" {
            let profiles = open_at(&dir, c"profiles", DIR).map_err(|_| INVALID)?;
            dir = open_at(&profiles, &CString::new(bot).map_err(|_| INVALID)?, DIR)
                .map_err(|_| INVALID)?;
        }
        match open_at(&dir, c"memories", DIR) {
            Ok(memories) => return Ok(Some(memories)),
            Err(e) if e.kind() == io::ErrorKind::NotFound => (),
            Err(_) => return Err(INVALID.into()),
        }
        if !create {
            return Ok(None);
        }
        // SAFETY: the descriptor is live and the component is a fixed C literal.
        if unsafe { libc::mkdirat(dir.as_raw_fd(), c"memories".as_ptr(), 0o700) } != 0
            && io::Error::last_os_error().kind() != io::ErrorKind::AlreadyExists
        {
            return Err(INVALID.into());
        }
        open_at(&dir, c"memories", DIR)
            .map(Some)
            .map_err(|_| INVALID.into())
    }

    fn read(dir: &File, bot: &str, name: &str) -> Result<MemoryFile, String> {
        let path = CString::new(name).map_err(|_| INVALID)?;
        let file = match open_at(dir, &path, libc::O_RDONLY) {
            Ok(file) => file,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(snapshot(bot, name, None)),
            Err(_) => return Err(format!("{name} 无法读取，请检查权限和文件链接")),
        };
        let mut text = String::new();
        file.take(LIMIT + 1)
            .read_to_string(&mut text)
            .map_err(|_| format!("{name} 无法读取为 UTF-8 文本"))?;
        if text.len() as u64 > LIMIT {
            return Err(format!("{name} 超出 4 MiB 编辑上限"));
        }
        Ok(snapshot(bot, name, Some(text)))
    }

    pub fn read_local_memory_in(home: &Path, bot: &str, kind: &str) -> Result<MemoryFile, String> {
        let name = filename(kind)?;
        match directory(home, bot, false)? {
            Some(dir) => read(&dir, bot, name),
            None => Ok(snapshot(bot, name, None)),
        }
    }

    pub fn save_local_memory_file_in(
        home: &Path,
        bot: &str,
        kind: &str,
        content: &str,
        expected_revision: &str,
    ) -> Result<MemoryFile, String> {
        let name = filename(kind)?;
        if content.len() as u64 > LIMIT {
            return Err("记忆文件超出 4 MiB 编辑上限".into());
        }
        let dir = directory(home, bot, true)?.ok_or(INVALID)?;
        // Match tools/memory_tool_store.py: per-file sibling .md.lock and flock(LOCK_EX).
        let lock_name = CString::new(format!("{name}.lock")).map_err(|_| INVALID)?;
        let lock = open_at(&dir, &lock_name, libc::O_RDWR | libc::O_CREAT).map_err(|_| INVALID)?;
        lock.try_lock()
            .map_err(|_| "记忆文件正在使用或无法加锁，请稍后重试")?;
        if read(&dir, bot, name)?.revision != expected_revision {
            return Err(format!(
                "{name} 已被更新。请保留你的修改，重新读取后再合并。"
            ));
        }

        static SEQ: AtomicU64 = AtomicU64::new(0);
        let tmp = CString::new(format!(
            ".{name}.{}.{}.dermes-partial",
            std::process::id(),
            SEQ.fetch_add(1, Ordering::Relaxed)
        ))
        .map_err(|_| INVALID)?;
        let target = CString::new(name).map_err(|_| INVALID)?;
        let mut out = open_at(&dir, &tmp, libc::O_CREAT | libc::O_EXCL | libc::O_WRONLY)
            .map_err(|_| INVALID)?;
        let result = (|| -> io::Result<()> {
            out.set_permissions(Permissions::from_mode(0o600))?;
            out.write_all(content.as_bytes())?;
            out.sync_all()?;
            // SAFETY: both names are NUL terminated and anchored in the same live directory.
            if unsafe {
                libc::renameat(
                    dir.as_raw_fd(),
                    tmp.as_ptr(),
                    dir.as_raw_fd(),
                    target.as_ptr(),
                )
            } != 0
            {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        })();
        if result.is_err() {
            // SAFETY: this invocation exclusively created tmp in dir.
            unsafe {
                libc::unlinkat(dir.as_raw_fd(), tmp.as_ptr(), 0);
            }
            return Err(format!("无法原子保存 {name}，原文件未更改"));
        }
        Ok(snapshot(bot, name, Some(content.to_owned())))
    }
}

#[cfg(unix)]
pub use disk::{read_local_memory_in, save_local_memory_file_in};

pub(crate) async fn read_ssh_memory(
    ssh: &crate::tunnel::GatewaySsh,
    bot: &str,
    kind: &str,
) -> Result<AgentMemoryState, String> {
    let bot = bots::validate_bot_id(bot)?;
    let name = filename(kind)?;
    let data = run_ssh_memory(
        ssh,
        serde_json::json!({ "bot": bot, "kind": kind, "action": "read" }),
        name,
    )
    .await?;
    let exists = data["exists"].as_bool().ok_or("无法核实远端记忆状态")?;
    let content = data["content"]
        .as_str()
        .ok_or("无法解析远端记忆内容")?
        .to_owned();
    let can_edit = data["can_edit"].as_bool().unwrap_or(false);
    let file = snapshot(&bot, name, exists.then_some(content));
    if data["revision"].as_str().is_some_and(|rev| rev != file.revision) {
        return Err("远端记忆校验摘要不一致".into());
    }
    Ok(remote(&bot, can_edit, file))
}

pub(crate) async fn save_ssh_memory(
    ssh: &crate::tunnel::GatewaySsh,
    bot: &str,
    kind: &str,
    content: &str,
    expected_revision: &str,
) -> Result<MemoryFile, String> {
    let bot = bots::validate_bot_id(bot)?;
    let name = filename(kind)?;
    if content.len() > 4 * 1024 * 1024 {
        return Err("记忆文件超出 4 MiB 编辑上限".into());
    }
    let data = run_ssh_memory(
        ssh,
        serde_json::json!({
            "bot": bot,
            "kind": kind,
            "action": "write",
            "content": content,
            "expected_revision": expected_revision,
        }),
        name,
    )
    .await?;
    let saved = data["content"]
        .as_str()
        .ok_or("无法核实远端记忆保存结果")?
        .to_owned();
    let file = snapshot(&bot, name, Some(saved));
    if data["revision"].as_str() != Some(file.revision.as_str()) {
        return Err("远端记忆保存回执校验不一致".into());
    }
    Ok(file)
}

async fn run_ssh_memory(
    ssh: &crate::tunnel::GatewaySsh,
    request: serde_json::Value,
    name: &str,
) -> Result<serde_json::Value, String> {
    use std::process::Stdio;
    use std::time::Duration;
    use tokio::io::AsyncWriteExt;

    let py_source = include_str!("memories_ssh.py").replace('\'', "'\"'\"'");
    let script = format!(
        r#"root=${{HERMES_HOME:-"$HOME/.hermes"}}
case "$root" in */profiles/*) root=${{root%/profiles/*}} ;; esac
case "$root" in /*) ;; *) exit 1 ;; esac
[ "$(CDPATH= cd -P "$root" && pwd -P)" = "$root" ] || exit 1
export PATH="$PATH:$HOME/.local/bin:$root/hermes-agent/venv/bin:$root/hermes-agent/.venv/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
py=""
hbin=$(command -v hermes 2>/dev/null || true)
if [ -n "$hbin" ] && [ -f "$hbin" ]; then
  IFS= read -r first_line < "$hbin" || true
  case "$first_line" in
    '#!'*)
      interp=${{first_line#\#!}}
      interp=${{interp%% *}}
      case "$interp" in
        /usr/bin/python*|/usr/local/bin/python*|/opt/homebrew/bin/python*) ;;
        /*python*) [ -x "$interp" ] && py="$interp" ;;
      esac
      ;;
  esac
fi
if [ -z "$py" ]; then
  for p in "$root/hermes-agent/venv/bin/python" "$root/hermes-agent/.venv/bin/python" \
    "$HOME/.hermes/hermes-agent/venv/bin/python" "$HOME/.local/share/uv/tools/hermes-agent/bin/python" \
    "$HOME/.local/pipx/venvs/hermes-agent/bin/python"; do
    if [ -x "$p" ]; then py="$p"; break; fi
  done
fi
if [ -n "$py" ]; then
  exec "$py" -I -B -c '{py_source}'
else
  exec python3 -E -B -c '{py_source}'
fi"#
    );
    let mut cmd = ssh.remote(&script);
    cmd.kill_on_drop(true)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let output = tokio::time::timeout(Duration::from_secs(20), async {
        let mut child = cmd.spawn()?;
        if let Some(mut stdin) = child.stdin.take() {
            stdin.write_all(request.to_string().as_bytes()).await?;
        }
        child.wait_with_output().await
    })
    .await
    .map_err(|_| "读取或保存远端记忆超时，结果尚未确认")?
    .map_err(|_| "无法建立远端记忆 SSH 通道")?;

    let envelope: serde_json::Value =
        serde_json::from_slice(&output.stdout).map_err(|_| {
            if !output.status.success() {
                "远端节点未能安全访问记忆目录，请检查 SSH 连接与分身路径"
            } else {
                "无法解析远端记忆响应"
            }
        })?;
    if envelope["ok"] == true {
        return Ok(envelope["data"].clone());
    }
    let message = match envelope["code"].as_str().unwrap_or("failed") {
        "too_large" => format!("{name} 超出 4 MiB 编辑上限"),
        "locked" => "记忆文件正在使用或无法加锁，请稍后重试".into(),
        "revision_conflict" => format!("{name} 已被更新。请保留你的修改，重新读取后再合并。"),
        "read_only" => format!("远端 {name} 为只读权限，无法写入修改"),
        "invalid_path" | "invalid_bot" => "记忆路径不可用，请检查分身、权限和文件链接".into(),
        _ => format!("远端无法完成 {name} 操作，请检查权限与磁盘状态"),
    };
    Err(message)
}

#[cfg(not(unix))]
pub fn read_local_memory_in(_: &Path, _: &str, _: &str) -> Result<MemoryFile, String> {
    Err("此平台暂不支持安全读取记忆文件".into())
}
#[cfg(not(unix))]
pub fn save_local_memory_file_in(
    _: &Path,
    _: &str,
    _: &str,
    _: &str,
    _: &str,
) -> Result<MemoryFile, String> {
    Err("此平台暂不支持安全保存记忆文件".into())
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::fs::{self, File};
    use std::os::unix::fs::{symlink, MetadataExt};
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicUsize, Ordering};

    struct Home(PathBuf);
    impl Home {
        fn new() -> Self {
            static NEXT: AtomicUsize = AtomicUsize::new(0);
            let path = std::env::temp_dir().join(format!(
                "dermes-memory-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir(&path).unwrap();
            Self(path)
        }
        fn read(&self, bot: &str, kind: &str) -> MemoryFile {
            read_local_memory_in(&self.0, bot, kind).unwrap()
        }
    }
    impl Drop for Home {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn local_source_requires_original_node_endpoint_and_no_tunnel() {
        let mut profile: ProfileConfig = serde_json::from_str(
            r#"{"id":"p","name":"p","base_url":"http://localhost:8642","api_key":""}"#,
        )
        .unwrap();
        let url = profile.base_url.clone();
        assert!(require_local(&profile, "p", &url).is_ok());
        assert!(require_local(&profile, "q", &url).is_err());
        assert!(require_local(&profile, "p", "https://remote.invalid").is_err());
        profile.ssh_tunnel = Some("remote".into());
        assert!(require_local(&profile, "p", &url).is_err());
        profile.ssh_tunnel = None;
        profile.base_url = "https://remote.invalid".into();
        assert!(require_local(&profile, "p", &profile.base_url).is_err());
        for gateway in [true, false] {
            let state = unavailable("coder", gateway).unwrap();
            assert!(!state.can_edit && state.file.is_none() && state.unavailable.is_some());
        }
    }

    #[test]
    fn per_home_and_kind_missing_is_distinct_from_empty_and_replace_is_private() {
        let h = Home::new();
        fs::create_dir_all(h.0.join("profiles/coder")).unwrap();
        let empty = h.read("coder", "agent");
        assert!(!empty.exists && !h.0.join("profiles/coder/memories").exists());
        for (kind, name) in [("agent", "MEMORY.md"), ("user", "USER.md")] {
            let path = h.0.join("profiles/coder/memories").join(name);
            let rev = h.read("coder", kind).revision;
            let saved = save_local_memory_file_in(&h.0, "coder", kind, "", &rev).unwrap();
            assert!(saved.exists && saved.revision != rev);
            assert!(save_local_memory_file_in(&h.0, "coder", kind, "stale", &rev).is_err());
            let old = File::open(&path).unwrap();
            save_local_memory_file_in(&h.0, "coder", kind, name, &saved.revision).unwrap();
            let meta = fs::metadata(path).unwrap();
            assert_ne!(old.metadata().unwrap().ino(), meta.ino());
            assert_eq!(meta.mode() & 0o777, 0o600);
            assert_eq!(h.read("coder", kind).content, name);
            assert!(!h.read("default", kind).exists);
        }
        assert_eq!(h.read("coder", "agent").content, "MEMORY.md");
        assert!(!h.0.join("memories").exists());
        assert_eq!(
            fs::read_dir(h.0.join("profiles/coder/memories"))
                .unwrap()
                .count(),
            4
        );
    }

    #[test]
    fn rejects_invalid_scope_kind_unreadable_and_concurrent_updates() {
        let h = Home::new();
        let rev = h.read("default", "agent").revision;
        for (bot, kind) in [
            ("../bad", "agent"),
            ("unknown", "user"),
            ("", "agent"),
            ("default", "../config.yaml"),
            ("default", "MEMORY.md"),
        ] {
            assert!(read_local_memory_in(&h.0, bot, kind).is_err());
            assert!(save_local_memory_file_in(&h.0, bot, kind, "x", &rev).is_err());
        }
        assert!(!h.0.join("memories").exists());
        let write = || save_local_memory_file_in(&h.0, "default", "agent", "new", &rev);
        let dir = h.0.join("memories");
        fs::create_dir(&dir).unwrap();
        let lock = File::create(dir.join("MEMORY.md.lock")).unwrap();
        lock.lock().unwrap();
        assert!(write().is_err());
        drop(lock);
        let path = dir.join("MEMORY.md");
        fs::write(&path, "changed").unwrap();
        assert!(write().is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "changed");
        fs::write(&path, [255]).unwrap();
        assert!(read_local_memory_in(&h.0, "default", "agent").is_err());
        assert!(write().is_err());
        assert_eq!(fs::read(&path).unwrap(), [255]);
    }

    #[test]
    fn rejects_symlinks_at_each_level_and_hard_linked_files_or_locks() {
        let outside = Home::new();
        let victim = outside.0.join("secret");
        fs::write(&victim, "unchanged").unwrap();
        for component in [
            "profiles",
            "profiles/a",
            "profiles/a/memories",
            "profiles/a/memories/USER.md",
            "profiles/a/memories/USER.md.lock",
        ] {
            let h = Home::new();
            fs::create_dir_all(h.0.join("profiles/a")).unwrap();
            let rev = h.read("a", "user").revision;
            let path = h.0.join(component);
            if path.exists() {
                fs::remove_dir_all(&path).unwrap();
            }
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            symlink(
                if component.contains("USER") {
                    &victim
                } else {
                    &outside.0
                },
                &path,
            )
            .unwrap();
            let write = || save_local_memory_file_in(&h.0, "a", "user", "new", &rev);
            if !component.ends_with(".lock") {
                assert!(read_local_memory_in(&h.0, "a", "user").is_err());
            }
            assert!(write().is_err());
            if component.contains("USER") {
                fs::remove_file(&path).unwrap();
                fs::hard_link(&victim, &path).unwrap();
                assert!(write().is_err());
                if component.ends_with(".md") {
                    assert!(read_local_memory_in(&h.0, "a", "user").is_err());
                }
            }
        }
        assert_eq!(fs::read_to_string(victim).unwrap(), "unchanged");
    }

    #[tokio::test]
    async fn ssh_memory_channel_reads_saves_guards_revision_and_falls_back_read_only() {
        use std::os::unix::fs::PermissionsExt;
        let h = Home::new();
        let canonical_home = h.0.canonicalize().unwrap();
        let bot_dir = canonical_home.join("profiles/coder");
        fs::create_dir_all(&bot_dir).unwrap();
        fs::write(bot_dir.join("profile.yaml"), "name: Coder\n").unwrap();

        let mock_ssh = canonical_home.join("mock-ssh");
        fs::write(
            &mock_ssh,
            format!(
                "#!/bin/sh\nset -eu\nexport HERMES_HOME='{}'\nexport HOME=\"$HERMES_HOME\"\nwhile [ \"$1\" != user@mock ]; do shift; done\nexec /bin/sh -c \"$2\"\n",
                canonical_home.display()
            ),
        )
        .unwrap();
        fs::set_permissions(&mock_ssh, fs::Permissions::from_mode(0o700)).unwrap();

        let ssh = crate::tunnel::TunnelManager::with_ssh_program(&mock_ssh)
            .gateway_ssh("ssh user@mock")
            .unwrap();

        // 1. 初始文件不存在，返回 exists=false 且 can_edit=true，修订号与本地算法一致
        let initial = read_ssh_memory(&ssh, "coder", "agent").await.unwrap();
        assert!(initial.can_edit);
        let init_file = initial.file.unwrap();
        assert!(!init_file.exists);
        assert_eq!(
            init_file.revision,
            read_local_memory_in(&canonical_home, "coder", "agent").unwrap().revision
        );

        // 2. 原子保存并核验修订号冲突拦截
        let saved = save_ssh_memory(&ssh, "coder", "agent", "Remember SSH rules", &init_file.revision)
            .await
            .unwrap();
        assert!(saved.exists);
        assert_eq!(saved.content, "Remember SSH rules");
        assert!(
            save_ssh_memory(&ssh, "coder", "agent", "stale overwrite", &init_file.revision)
                .await
                .err()
                .unwrap()
                .contains("已被更新")
        );

        // 3. 远端文件变只读时自动回退只读浏览 can_edit=false
        let mem_file = bot_dir.join("memories/MEMORY.md");
        fs::set_permissions(&mem_file, fs::Permissions::from_mode(0o400)).unwrap();
        let ro = read_ssh_memory(&ssh, "coder", "agent").await.unwrap();
        assert!(!ro.can_edit);
        assert_eq!(ro.file.unwrap().content, "Remember SSH rules");
        fs::set_permissions(&mem_file, fs::Permissions::from_mode(0o600)).unwrap();
    }
}
