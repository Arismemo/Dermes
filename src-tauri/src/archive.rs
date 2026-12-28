//! Local archive only. No caller-controlled directory or general-purpose Finder command.
use crate::{keychain::KeychainManager, AppState};
use std::{
    ffi::CString,
    fs::{self, File, OpenOptions},
    io::{ErrorKind, Write},
    os::unix::{
        fs::{MetadataExt, OpenOptionsExt},
        io::{AsRawFd, FromRawFd},
    },
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use tauri::State;

const FAILED: &str = "无法写入下载目录，请检查权限和可用空间";
const STALE: &str = "导出文件已变化，请在下载目录中核对";
const REDACTION_UNAVAILABLE: &str = "archive_redaction_unavailable";
type Receipt = (PathBuf, u64, u64);
static LAST: Mutex<Option<Receipt>> = Mutex::new(None);

fn filename(title: &str) -> String {
    let stem: String = title
        .chars()
        .take(48)
        .map(|c| {
            if c.is_alphanumeric() || "-_ ".contains(c) {
                c
            } else {
                '-'
            }
        })
        .collect();
    let stem = stem.trim_matches([' ', '-', '_']);
    if stem.is_empty() {
        "Dermes".into()
    } else {
        stem.into()
    }
}

fn current(receipt: &Receipt) -> bool {
    fs::symlink_metadata(&receipt.0).is_ok_and(|m| {
        m.is_file() && m.dev() == receipt.1 && m.ino() == receipt.2 && m.nlink() == 1
    })
}

fn save(dir: &Path, title: &str, body: &str, date: &str) -> Result<Receipt, &'static str> {
    let folder = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW)
        .open(dir)
        .map_err(|_| FAILED)?;
    let base = format!("{}-{date}", filename(title));
    for i in 1..=9999 {
        let name = if i == 1 {
            format!("{base}.md")
        } else {
            format!("{base}-({i}).md")
        };
        let leaf = CString::new(name.as_bytes()).map_err(|_| FAILED)?;
        // The pinned directory and a single sanitized component avoid following a swapped path.
        let fd = unsafe {
            libc::openat(
                folder.as_raw_fd(),
                leaf.as_ptr(),
                libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL | libc::O_NOFOLLOW | libc::O_CLOEXEC,
                0o600 as libc::c_int,
            )
        };
        if fd < 0 {
            if std::io::Error::last_os_error().kind() == ErrorKind::AlreadyExists {
                continue;
            }
            return Err(FAILED);
        }
        let mut file = unsafe { File::from_raw_fd(fd) };
        let m = file.metadata().map_err(|_| FAILED)?;
        let receipt = (dir.join(name), m.dev(), m.ino());
        if file
            .write_all(body.as_bytes())
            .and_then(|_| file.sync_all())
            .is_err()
        {
            if current(&receipt) {
                unsafe {
                    libc::unlinkat(folder.as_raw_fd(), leaf.as_ptr(), 0);
                }
            }
            return Err(FAILED);
        }
        if !current(&receipt) {
            return Err(STALE);
        }
        return Ok(receipt);
    }
    Err("同名文件过多，请修改会话标题")
}

// Metadata is Markdown-escaped by the renderer. Check both representations of configured keys.
fn redact_archive(profile: &crate::config::ProfileConfig, content: &str) -> String {
    let mut safe = profile.redact(content);
    for key in profile.redaction_keys() {
        let mut escaped = String::new();
        for c in key.chars() {
            if r"\`*_{}[]()<>!~|#".contains(c) {
                escaped.push('\\');
            }
            escaped.push(c);
        }
        if escaped != key {
            safe = safe.replace(&escaped, "[redacted]");
        }
    }
    safe
}

fn redact_with_profiles(
    mut title: String,
    mut content: String,
    mut profiles: Vec<crate::config::ProfileConfig>,
    loader: &dyn Fn() -> Result<crate::config::AppConfig, String>,
    keychain: &KeychainManager,
) -> Result<(String, String), String> {
    // 旧配置可能没有刚补录的密钥，不能在读取失败后只依赖缓存。
    let fresh = loader().map_err(|_| REDACTION_UNAVAILABLE)?;
    if fresh.profiles.is_empty() {
        return Err(REDACTION_UNAVAILABLE.into());
    }
    profiles.extend(fresh.profiles);
    // 平时只读当前节点的钥匙串条目，对话里却可能出现任何一个节点的密钥
    keychain.fill_for_redaction(&mut profiles)?;
    for profile in &profiles {
        title = redact_archive(profile, &title);
        content = redact_archive(profile, &content);
    }
    Ok((title, content))
}

// 文件名和正文共用同一次检查。检查失败时不创建文件，也不把凭据错误详情交给前端。
fn save_redacted(
    dir: &Path,
    date: &str,
    title: String,
    content: String,
    profiles: Vec<crate::config::ProfileConfig>,
    loader: &dyn Fn() -> Result<crate::config::AppConfig, String>,
    keychain: &KeychainManager,
) -> Result<Receipt, String> {
    let (title, content) = redact_with_profiles(title, content, profiles, loader, keychain)
        .map_err(|_| REDACTION_UNAVAILABLE)?;
    save(dir, &title, &content, date).map_err(str::to_owned)
}

#[tauri::command]
pub(crate) async fn export_thread_markdown(
    state: State<'_, Arc<AppState>>,
    keychain: State<'_, Arc<KeychainManager>>,
    title: String,
    content: String,
) -> Result<PathBuf, String> {
    let profiles = state.config.lock().await.profiles.clone();
    let loader = state.config_loader.clone();
    let keychain = keychain.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let dir = dirs::home_dir().ok_or(FAILED)?.join("Downloads");
        let mut local: libc::tm = unsafe { std::mem::zeroed() };
        let now = unsafe { libc::time(std::ptr::null_mut()) };
        if unsafe { libc::localtime_r(&now, &mut local) }.is_null() {
            return Err(FAILED.to_string());
        }
        let date = format!(
            "{:04}-{:02}-{:02}",
            local.tm_year + 1900,
            local.tm_mon + 1,
            local.tm_mday
        );
        let receipt = save_redacted(&dir, &date, title, content, profiles, &*loader, &keychain)?;
        let path = receipt.0.clone();
        *LAST.lock().map_err(|_| FAILED)? = Some(receipt);
        Ok(path)
    })
    .await
    .map_err(|_| FAILED.to_string())?
}

#[tauri::command]
pub(crate) async fn reveal_thread_markdown(path: PathBuf) -> Result<(), String> {
    let receipt = LAST.lock().map_err(|_| STALE)?.clone().ok_or(STALE)?;
    if receipt.0 != path
        || !current(&receipt)
        || fs::symlink_metadata(path.parent().ok_or(STALE)?).map_or(true, |m| !m.is_dir())
    {
        return Err(STALE.into());
    }
    if tokio::process::Command::new("/usr/bin/open")
        .arg("-R")
        .arg(path)
        .status()
        .await
        .is_ok_and(|s| s.success())
    {
        Ok(())
    } else {
        Err("请在下载目录中查看导出文件".into())
    }
}

#[cfg(test)]
mod redaction_tests;

#[test]
fn export_redacts_fresh_disk_keys_without_warm_config() {
    let profile: crate::config::ProfileConfig = serde_json::from_value(serde_json::json!({
        "id":"fresh","name":"Fresh","base_url":"http://127.0.0.1:8642",
        "api_key":"new*api", "bot_keys":{"coder":"new_bot"}
    })).unwrap();
    let loader = || Ok(crate::config::AppConfig {
        active_profile: "fresh".into(), profiles: vec![profile.clone()]
    });
    let (title, content) = redact_with_profiles(
        "new*api new_bot".into(), "new*api new\\*api new_bot new\\_bot".into(),
        Vec::new(), &loader, &KeychainManager::system(),
    ).unwrap();
    assert_eq!(title, "[redacted] [redacted]");
    assert_eq!(content, "[redacted] [redacted] [redacted] [redacted]");
}

#[test]
fn export_redacts_every_keychain_node_or_refuses() {
    use crate::keychain::testing::{FakeVault, Fault};
    let node = |id: &str| serde_json::from_value::<crate::config::ProfileConfig>(serde_json::json!({
        "id": id, "name": id, "base_url": "http://127.0.0.1:8642", "api_key": "",
        "credential_store": "keychain", "keychain_bots": ["coder"]
    })).unwrap();
    let vault = FakeVault::default();
    for (account, secret) in [("profile:here:api_key", "here*key"), ("profile:here:bot:coder", "here_bot"),
        ("profile:idle:api_key", "idle*key"), ("profile:idle:bot:coder", "idle_bot")] {
        vault.insert(account, secret);
    }
    let text = r"here*key here\*key here_bot here\_bot idle*key idle\*key idle_bot idle\_bot";
    let export = |keychain: &KeychainManager| redact_with_profiles(
        text.into(), text.into(), Vec::new(),
        // 与真实的读取一样，只填当前节点
        &|| Ok(keychain.fill(crate::config::AppConfig {
            active_profile: "here".into(), profiles: vec![node("here"), node("idle")],
        }, None)),
        keychain,
    );
    let (title, content) = export(&vault.manager()).unwrap();
    assert_eq!(title, ["[redacted]"; 8].join(" "));
    assert_eq!(content, title);

    // 当前节点读到了，另一个被拒绝：不能保证脱敏，就不导出
    vault.take_calls();
    vault.fail_at(2, Fault::Forever);
    let error = export(&vault.manager()).unwrap_err();
    assert!(error.contains("idle") && !error.contains("key"), "{error}");
}

#[test]
fn exclusive_markdown_under_contention() {
    use std::os::unix::fs::{symlink, PermissionsExt};
    let root = std::env::temp_dir().join(format!("dermes-export-{}", std::process::id()));
    fs::create_dir(&root).unwrap();
    let date = "2026-12-28";
    let title = "../🦀中文: /";
    assert_eq!(filename(title), "中文");
    let first = save(&root, title, "first", date).unwrap();
    assert!(first.0.ends_with("中文-2026-12-28.md"));
    assert_eq!(
        fs::metadata(&first.0).unwrap().permissions().mode() & 0o777,
        0o600
    );
    assert!(save(&root, title, "second", date)
        .unwrap()
        .0
        .ends_with("中文-2026-12-28-(2).md"));
    symlink(&first.0, root.join("中文-2026-12-28-(3).md")).unwrap();
    symlink(&root, root.join("alias")).unwrap();
    assert!(save(&root.join("alias"), title, "bad", date).is_err());
    std::thread::scope(|s| {
        let root = &root;
        let writes: Vec<_> = (0..32)
            .map(|i| s.spawn(move || save(root, title, &i.to_string(), date).unwrap()))
            .collect();
        for (i, w) in writes.into_iter().enumerate() {
            let receipt = w.join().unwrap();
            assert!(current(&receipt));
            assert_eq!(fs::read_to_string(receipt.0).unwrap(), i.to_string());
        }
    });
    assert_eq!(fs::read_to_string(first.0).unwrap(), "first");
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn configured_secrets_in_body_and_escaped_labels() {
    let profile = serde_json::from_value(serde_json::json!({
        "id":"node","name":"Mock","base_url":"http://localhost","api_key":"mock_key",
        "bot_keys":{"coder":"other_secret"}
    }))
    .unwrap();
    let clean = redact_archive(&profile, r"# mock\_key mock_key other\_secret other_secret");
    assert_eq!(clean, "# [redacted] [redacted] [redacted] [redacted]");
}
