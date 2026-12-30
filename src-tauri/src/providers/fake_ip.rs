//! Only the documented local proxy sentinel can be added. No URL, CIDR or path comes from IPC.
use super::*;
use std::net::Ipv4Addr;
use std::os::unix::fs::MetadataExt;

const RANGE: &str = "198.18.0.0/16";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Update {
    pub(super) changed: bool,
    pub(super) already_configured: bool,
}

fn covers(entry: &Y) -> bool {
    let Some((addr, bits)) = entry
        .as_str()
        .map(str::trim)
        .and_then(|s| s.split_once('/'))
    else {
        return false;
    };
    let (Ok(ip), Ok(prefix)) = (addr.parse::<Ipv4Addr>(), bits.parse::<u32>()) else {
        return false;
    };
    // Broader than /6 here overlaps RFC 1918 and Hermes ignores those declarations.
    if !(6..=16).contains(&prefix) {
        return false;
    }
    let target = u32::from(Ipv4Addr::new(198, 18, 0, 0));
    (u32::from(ip) ^ target) >> (32 - prefix) == 0
}

fn config_path(root: &Path, bot: &str) -> Result<PathBuf> {
    if bots::validate_bot_id(bot).as_deref() != Ok(bot) {
        return Err(SCOPE);
    }
    let (_, home) = files::profile(root, bot).map_err(|_| SCOPE)?;
    let path = home.join("config.yaml");
    for file in [&home, &path] {
        match std::fs::symlink_metadata(file) {
            Ok(m)
                if !m.file_type().is_symlink()
                    && m.uid() == unsafe { libc::geteuid() }
                    && m.mode() & 0o200 != 0 =>
            {
                ()
            }
            Err(e) if file == &path && e.kind() == std::io::ErrorKind::NotFound => (),
            _ => return Err(CONFIG),
        }
    }
    Ok(path)
}

pub(super) fn allow_in(root: &Path, bot: &str) -> Result<Update> {
    let path = config_path(root, bot)?;
    let old = files::read(&path).map_err(|_| CONFIG)?;
    let raw = old.as_deref().unwrap_or_default();
    let mut doc: Y = serde_yaml_ng::from_str(raw).map_err(|_| CONFIG)?;
    if doc.is_null()
        && raw
            .lines()
            .all(|l| l.trim().is_empty() || l.trim_start().starts_with('#'))
    {
        doc = Y::Mapping(Mapping::new());
    }
    let security = doc
        .as_mapping_mut()
        .ok_or(CONFIG)?
        .entry("security".into())
        .or_insert_with(|| Y::Mapping(Mapping::new()));
    let ranges = security
        .as_mapping_mut()
        .ok_or(CONFIG)?
        .entry("fake_ip_ranges".into())
        .or_insert_with(|| Y::Sequence(vec![]));
    if ranges.is_string() {
        *ranges = Y::Sequence(vec![ranges.clone()]);
    }
    let list = ranges.as_sequence_mut().ok_or(CONFIG)?;
    if list.iter().any(covers) {
        return Ok(Update {
            changed: false,
            already_configured: true,
        });
    }
    list.push(RANGE.into());
    let next = merge_sections(raw, &doc, vec!["security"])?;
    files::publish(&path, old.as_deref(), &next, true).map_err(|_| CONFIG)?;
    Ok(Update {
        changed: true,
        already_configured: false,
    })
}

async fn root_for(state: &AppState, id: &str) -> Result<PathBuf> {
    let profile = active_profile(state).await.map_err(|_| SCOPE)?;
    if profile.id != id
        || !bots::is_direct_local_profile(&profile)
        || !TransportRouter(state).known_gateway(&profile).await
    {
        return Err(SCOPE);
    }
    Ok(bots::hermes_home_dir())
}

#[tauri::command]
pub(crate) async fn can_configure_profile_proxy(
    profile_id: String,
    bot_id: String,
    state: State<'_, Arc<AppState>>,
) -> Result<bool> {
    let root = root_for(&state, &profile_id).await?;
    let path = config_path(&root, &bot_id)?;
    Ok(files::read(&path).is_ok())
}

#[tauri::command]
pub(crate) async fn allow_profile_fake_ip_range(
    profile_id: String,
    bot_id: String,
    state: State<'_, Arc<AppState>>,
) -> Result<Update> {
    let _lock = WRITE.lock().await;
    let root = root_for(&state, &profile_id).await?;
    allow_in(&root, &bot_id)
}
