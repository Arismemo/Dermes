//! Private local history. Serialize commits and garbage collection so a newly
//! written blob can't be collected before its shard becomes visible.
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const SCHEME: &str = "dermes-media://";
const MAX_IMAGE: usize = 4 * 1024 * 1024;
const CACHE_LIMIT: u64 = 256 * 1024 * 1024;
static STORE: Mutex<()> = Mutex::new(());

fn store_root_dir() -> PathBuf {
    std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .map(|p| p.join("dermes"))
        .unwrap_or_else(|| {
            crate::config::config_file_path()
                .parent()
                .unwrap()
                .to_owned()
        })
        .join("threads")
}

fn private_dir(dir: &Path) -> io::Result<()> {
    match fs::DirBuilder::new().mode(0o700).create(dir) {
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => (),
        result => result?,
    }
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW)
        .open(dir)?;
    file.set_permissions(fs::Permissions::from_mode(0o700))
}

fn prepare(root: &Path) -> io::Result<()> {
    let app = root.parent().unwrap();
    fs::create_dir_all(app.parent().unwrap())?;
    // The parent may hold unrelated configuration. Don't change its mode.
    if !app.try_exists()? {
        private_dir(app)?;
    }
    OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW)
        .open(app)?;
    private_dir(root)?;
    private_dir(&root.join("shards"))?;
    private_dir(&root.join("media"))
}

fn sha256(bytes: &[u8]) -> String {
    use std::fmt::Write;
    let mut hash = String::with_capacity(64);
    for b in Sha256::digest(bytes) {
        write!(hash, "{b:02x}").unwrap();
    }
    hash
}

fn shard_file_key(id: &str) -> String {
    let prefix: String = id
        .chars()
        .take(24)
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let hash = sha256(id.as_bytes());
    format!("{prefix}_{}.json", &hash[..24])
}

fn regular(path: &Path) -> io::Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(m) if m.is_file() => Ok(true),
        Ok(_) => Err(io::Error::other("expected a regular file")),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e),
    }
}

fn open_private(path: &Path) -> io::Result<File> {
    if !regular(path)? {
        return Err(io::ErrorKind::NotFound.into());
    }
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW)
        .open(path)?;
    if file.metadata()?.permissions().mode() & 0o777 != 0o600 {
        file.set_permissions(fs::Permissions::from_mode(0o600))?;
    }
    Ok(file)
}

fn atomic_write(path: &Path, bytes: &[u8]) -> io::Result<()> {
    regular(path)?;
    let tmp = path.with_extension("tmp");
    // A crash before rename may leave this store-owned staging file behind.
    if regular(&tmp)? {
        fs::remove_file(&tmp)?;
    }
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(&tmp)?;
    let result = file
        .write_all(bytes)
        .and_then(|_| file.sync_all())
        .and_then(|_| fs::rename(&tmp, path));
    if result.is_err() {
        let _ = fs::remove_file(tmp);
    }
    result
}

fn image_lists(thread: &mut Value) -> impl Iterator<Item = &mut Vec<Value>> {
    thread
        .get_mut("messages")
        .and_then(Value::as_array_mut)
        .into_iter()
        .flatten()
        .filter_map(|m| m.get_mut("images")?.as_array_mut())
}

fn media_name(image: &Value) -> Option<String> {
    let hash = image.as_str()?.strip_prefix(SCHEME)?;
    (hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit())).then(|| format!("{hash}.dat"))
}

fn remove_raw_display_metadata(thread: &mut Value) {
    if let Some(rows) = thread.get_mut("messages").and_then(Value::as_array_mut) {
        for row in rows.iter_mut().filter_map(Value::as_object_mut) {
            row.remove("display_metadata");
            row.remove("displayMetadata");
        }
    }
}

fn save_thread_in(root: &Path, shards: &Path, mut thread: Value) -> io::Result<()> {
    let id = thread["id"]
        .as_str()
        .filter(|id| !id.trim().is_empty())
        .ok_or_else(|| io::Error::other("missing thread id"))?;
    let path = shards.join(shard_file_key(id));
    remove_raw_display_metadata(&mut thread);
    for images in image_lists(&mut thread) {
        images.retain(|i| {
            i.as_str()
                .is_some_and(|s| s.starts_with("data:image/") && s.len() <= MAX_IMAGE)
        });
        for image in images {
            let bytes = image.as_str().unwrap().as_bytes();
            let hash = sha256(bytes);
            let blob = root.join("media").join(format!("{hash}.dat"));
            if !regular(&blob)? {
                atomic_write(&blob, bytes)?;
            }
            *image = Value::String(format!("{SCHEME}{hash}"));
        }
    }
    atomic_write(&path, &serde_json::to_vec(&thread)?)
}

fn visit_shards(root: &Path, mut visit: impl FnMut(Value)) -> io::Result<()> {
    for entry in fs::read_dir(root.join("shards"))? {
        let path = entry?.path();
        if path.extension().is_some_and(|e| e == "json") {
            let mut bytes = Vec::new();
            open_private(&path)?.read_to_end(&mut bytes)?;
            match serde_json::from_slice::<Value>(&bytes) {
                Ok(value)
                    if value
                        .get("id")
                        .and_then(Value::as_str)
                        .is_some_and(|s| !s.trim().is_empty()) =>
                {
                    visit(value);
                }
                _ => {
                    let backup = path.with_extension("json.corrupt");
                    if matches!(regular(&backup), Ok(true))
                        || fs::symlink_metadata(&backup)
                            .err()
                            .is_some_and(|e| e.kind() == io::ErrorKind::NotFound)
                    {
                        let _ = fs::rename(&path, &backup);
                    }
                    eprintln!(
                        "dermes: skipped corrupt thread shard {:?} (backed up as .json.corrupt)",
                        path.file_name().unwrap_or_default()
                    );
                }
            }
        }
    }
    Ok(())
}

fn hydrate_threads_in(root: &Path) -> io::Result<(Vec<Value>, usize)> {
    let mut threads = Vec::new();
    let mut media_cache = HashMap::<String, Option<String>>::new();
    let mut disk_reads = 0usize;
    visit_shards(root, |mut thread| {
        remove_raw_display_metadata(&mut thread);
        for images in image_lists(&mut thread) {
            images.retain_mut(|image| {
                let Some(name) = media_name(image) else {
                    return false;
                };
                let cached = media_cache.entry(name).or_insert_with_key(|name| {
                    disk_reads += 1;
                    let file = open_private(&root.join("media").join(name)).ok()?;
                    let mut data = String::new();
                    if file
                        .take(MAX_IMAGE as u64 + 1)
                        .read_to_string(&mut data)
                        .is_err()
                        || data.len() > MAX_IMAGE
                        || !data.starts_with("data:image/")
                    {
                        return None;
                    }
                    Some(data)
                });
                let Some(data) = cached.as_ref() else {
                    return false;
                };
                *image = Value::String(data.clone());
                true
            });
        }
        threads.push(thread);
    })?;
    threads.sort_by_key(|t| std::cmp::Reverse(t["updatedAt"].as_i64().unwrap_or_default()));
    Ok((threads, disk_reads))
}

fn load_all_threads_in(root: &Path) -> io::Result<Vec<Value>> {
    hydrate_threads_in(root).map(|(threads, _)| threads)
}

// Publish every imported shard at once by replacing the empty directory.
// No partial import can suppress migration on the next launch.
fn import_in(root: &Path, threads: Vec<Value>) -> io::Result<()> {
    let dest = root.join("shards");
    if fs::read_dir(&dest)?.next().is_some() {
        return Err(io::Error::other("store already populated"));
    }
    let temp = root.join(".import");
    if fs::symlink_metadata(&temp).is_ok() {
        fs::remove_dir_all(&temp)?;
    }
    private_dir(&temp)?;
    let result = threads
        .into_iter()
        .try_for_each(|t| save_thread_in(root, &temp, t))
        .and_then(|_| fs::rename(&temp, dest));
    if result.is_err() {
        let _ = fs::remove_dir_all(temp);
    }
    result
}

// Use the newest referencing thread, not atime (startup reads every image).
fn collect_media(root: &Path, budget: u64) -> io::Result<()> {
    let mut last_use = HashMap::<String, i64>::new();
    visit_shards(root, |mut thread| {
        let time = thread["updatedAt"].as_i64().unwrap_or_default();
        for name in image_lists(&mut thread)
            .flatten()
            .filter_map(|i| media_name(i))
        {
            let age = last_use.entry(name).or_default();
            *age = (*age).max(time);
        }
    })?;
    let mut retained = Vec::new();
    let mut total = 0;
    for entry in fs::read_dir(root.join("media"))? {
        let entry = entry?;
        let path = entry.path();
        if !path.extension().is_some_and(|e| e == "dat") || !regular(&path)? {
            continue;
        }
        if let Some(time) = last_use.get(&entry.file_name().to_string_lossy().into_owned()) {
            let size = entry.metadata()?.len();
            total += size;
            retained.push((*time, size, path));
        } else {
            fs::remove_file(path)?;
        }
    }
    if total > budget {
        retained.sort_by_key(|v| v.0);
        for (_, size, path) in retained {
            fs::remove_file(path)?;
            total -= size;
            if total <= budget {
                break;
            }
        }
    }
    Ok(())
}

fn delete_threads_in(root: &Path, ids: &[String]) -> io::Result<()> {
    for id in ids {
        let path = root.join("shards").join(shard_file_key(id));
        if regular(&path)? {
            fs::remove_file(path)?;
        }
    }
    collect_media(root, CACHE_LIMIT)
}

async fn run<T: Send + 'static>(
    task: impl FnOnce(&Path) -> io::Result<T> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = STORE.lock().map_err(|_| io::Error::other("store lock"))?;
        let root = store_root_dir();
        prepare(&root)?;
        task(&root)
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn load_thread_store() -> Result<Vec<Value>, String> {
    let threads = run(load_all_threads_in).await?;
    tauri::async_runtime::spawn(run(|root| collect_media(root, CACHE_LIMIT)));
    Ok(threads)
}

#[tauri::command]
pub async fn save_thread_shards(threads: Vec<Value>) -> Result<(), String> {
    run(move |root| {
        threads
            .into_iter()
            .try_for_each(|t| save_thread_in(root, &root.join("shards"), t))
    })
    .await
}

#[tauri::command]
pub async fn import_legacy_threads(threads: Vec<Value>) -> Result<(), String> {
    run(move |root| import_in(root, threads)).await
}

#[tauri::command]
pub async fn delete_thread_shards(ids: Vec<String>) -> Result<(), String> {
    run(move |root| delete_threads_in(root, &ids)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::os::unix::fs::symlink;

    fn sandbox(test: impl FnOnce(&Path)) {
        let dir = std::env::temp_dir().join(format!(
            "dermes-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let root = dir.join("threads");
        prepare(&root).unwrap();
        test(&root);
        fs::remove_dir_all(dir).unwrap();
    }

    fn thread(id: &str, time: i64, images: &[&str]) -> Value {
        json!({"id":id,"updatedAt":time,"messages":[{"content":"keep me","images":images}]})
    }
    fn entries(root: &Path, dir: &str) -> Vec<PathBuf> {
        fs::read_dir(root.join(dir))
            .unwrap()
            .map(|e| e.unwrap().path())
            .collect()
    }
    const A: &str = "data:image/png;base64,YWJj";
    const B: &str = "data:image/png;base64,ZGVm";

    #[test]
    fn private_shards_detach_and_hydrate() {
        sandbox(|root| {
            let t = thread("../id", 1, &[A, B]);
            import_in(root, vec![t.clone()]).unwrap();
            let mode = |p: &Path| fs::metadata(p).unwrap().permissions().mode() & 0o777;
            for dir in ["", "media", "shards"] {
                assert_eq!(mode(&root.join(dir)), 0o700);
            }
            assert_eq!(entries(root, "media").len(), 2);
            let shard = entries(root, "shards").pop().unwrap();
            assert_eq!(mode(&shard), 0o600);
            let raw = fs::read_to_string(shard).unwrap();
            assert!(!raw.contains("data:image/"));
            for image in [A, B] {
                let hash = sha256(image.as_bytes());
                assert!(raw.contains(&format!("{SCHEME}{hash}")));
                assert_eq!(mode(&root.join(format!("media/{hash}.dat"))), 0o600);
            }
            assert_eq!(load_all_threads_in(root).unwrap(), vec![t]);
        });
    }

    #[test]
    fn over_twelve_mib_round_trip() {
        sandbox(|root| {
            let mut expected = Vec::new();
            for i in 0..5 {
                let url = format!("{A}{i}{}", "a".repeat(3 * 1024 * 1024));
                let t = thread(&i.to_string(), i, &[&url]);
                save_thread_in(root, &root.join("shards"), t.clone()).unwrap();
                expected.insert(0, t);
            }
            assert_eq!(entries(root, "media").len(), 5);
            assert!(load_all_threads_in(root).unwrap() == expected);
        });
    }

    #[test]
    fn shared_branch_media_deleted_only_after_last_reference() {
        sandbox(|root| {
            import_in(
                root,
                vec![
                    thread("a", 1, &[A, B]),
                    thread("b", 2, &[A]),
                    thread("c", 3, &[A]),
                ],
            )
            .unwrap();
            assert_eq!(entries(root, "media").len(), 2);
            delete_threads_in(root, &["a".into()]).unwrap();
            assert_eq!(entries(root, "media").len(), 1);
            assert_eq!(entries(root, "shards").len(), 2);
            delete_threads_in(root, &["b".into(), "c".into()]).unwrap();
            assert!(entries(root, "media").is_empty());
            assert!(entries(root, "shards").is_empty());
        });
    }

    #[test]
    fn evict_oldest_reference_and_keep_text() {
        sandbox(|root| {
            let large = format!("{B}{}", "a".repeat(MAX_IMAGE));
            import_in(
                root,
                vec![
                    thread("old", 1, &[A]),
                    thread("middle", 2, &[B, &large]),
                    thread("new", 3, &[A]),
                ],
            )
            .unwrap();
            collect_media(root, A.len() as u64).unwrap();
            assert_eq!(
                load_all_threads_in(root).unwrap(),
                vec![
                    thread("new", 3, &[A]),
                    thread("middle", 2, &[]),
                    thread("old", 1, &[A])
                ]
            );
        });
    }

    #[test]
    fn failed_import_is_retryable_and_never_overwrites_history() {
        sandbox(|root| {
            let t = thread("a", 1, &[A]);
            assert!(import_in(root, vec![t.clone(), json!({})]).is_err());
            assert!(load_all_threads_in(root).unwrap().is_empty());
            import_in(root, vec![t.clone()]).unwrap();
            assert!(import_in(root, vec![thread("b", 2, &[])]).is_err());
            assert_eq!(load_all_threads_in(root).unwrap(), vec![t]);
        });
    }

    #[test]
    fn reject_symlink_directories_shards_and_media() {
        sandbox(|root| {
            let t = thread("a", 1, &[A]);
            import_in(root, vec![t.clone()]).unwrap();
            let target = root.join("outside");
            fs::write(&target, B).unwrap();
            for dir in ["media", "shards"] {
                let path = entries(root, dir).pop().unwrap();
                fs::remove_file(&path).unwrap();
                symlink(&target, &path).unwrap();
                assert!(save_thread_in(root, &root.join("shards"), t.clone()).is_err());
                if dir == "media" {
                    assert_eq!(
                        load_all_threads_in(root).unwrap(),
                        vec![thread("a", 1, &[])]
                    );
                } else {
                    assert!(load_all_threads_in(root).is_err());
                }
                fs::remove_file(path).unwrap();
            }
            assert_eq!(fs::read_to_string(target).unwrap(), B);
            fs::remove_dir_all(root.join("media")).unwrap();
            symlink(root, root.join("media")).unwrap();
            assert!(prepare(root).is_err());
        });
    }

    #[test]
    fn corrupt_shard_is_backed_up_and_shared_media_hydrates_once() {
        sandbox(|root| {
            import_in(
                root,
                vec![
                    thread("b1", 1, &[A]),
                    thread("b2", 2, &[A]),
                    thread("b3", 3, &[A]),
                ],
            )
            .unwrap();
            let bad = root.join("shards/broken_shard.json");
            let mut file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(&bad)
                .unwrap();
            file.write_all(b"{not-valid-json").unwrap();
            drop(file);

            let (loaded, disk_reads) = hydrate_threads_in(root).unwrap();
            assert_eq!(loaded.len(), 3);
            assert_eq!(disk_reads, 1, "同一 SHA-256 媒体在单次水合内只应读盘 1 次");
            assert!(!bad.exists());
            assert!(root.join("shards/broken_shard.json.corrupt").is_file());
        });
    }
}
