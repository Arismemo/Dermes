//! Window and monitor coordinates are logical points, including on mixed-DPI desktops.
use serde::{Deserialize, Serialize};
use std::fs::{self, OpenOptions};
use std::io::{self, Read, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use tauri::{LogicalPosition, LogicalSize, Monitor, WebviewWindow};

const MIN_WIDTH: f64 = 680.;
const MIN_HEIGHT: f64 = 460.;
const MAX_BYTES: u64 = 4096;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
struct SavedWindowBounds {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

type MonitorRect = SavedWindowBounds;

fn state_file_path() -> PathBuf {
    crate::config::config_file_path().with_file_name("window-state.json")
}

fn monitor_rect(m: &Monitor) -> MonitorRect {
    let pos = m.position().to_logical(m.scale_factor());
    let size = m.size().to_logical(m.scale_factor());
    MonitorRect {
        x: pos.x,
        y: pos.y,
        width: size.width,
        height: size.height,
    }
}

fn sanitize_bounds_for_monitors(
    saved: &SavedWindowBounds,
    monitors: &[MonitorRect],
) -> Option<SavedWindowBounds> {
    if ![saved.x, saved.y, saved.width, saved.height]
        .iter()
        .all(|v| v.is_finite())
        || saved.width < MIN_WIDTH
        || saved.height < MIN_HEIGHT
    {
        return None;
    }
    for m in monitors {
        // Check the *restored* width. A huge stale width must not make an
        // offscreen window appear draggable before clamping.
        let width = saved.width.min(m.width).max(MIN_WIDTH);
        let height = saved.height.min(m.height).max(MIN_HEIGHT);
        let visible_x = (saved.x + width).min(m.x + m.width) - saved.x.max(m.x);
        let visible_y = (saved.y + 44.).min(m.y + m.height) - saved.y.max(m.y);
        if visible_x >= 120. && visible_y >= 40. {
            return Some(SavedWindowBounds {
                x: saved.x,
                y: saved.y.max(m.y),
                width,
                height,
            });
        }
    }
    None
}

fn load_bounds_at(path: &Path) -> Option<SavedWindowBounds> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
        .ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || meta.len() > MAX_BYTES {
        return None;
    }
    let mut bytes = Vec::new();
    file.take(MAX_BYTES + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() > MAX_BYTES as usize {
        return None;
    }
    serde_json::from_slice(&bytes).ok()
}

fn save_bounds_at(path: &Path, bounds: &SavedWindowBounds) -> io::Result<()> {
    let parent = path.parent().ok_or(io::ErrorKind::InvalidInput)?;
    fs::create_dir_all(parent)?;
    if path.is_symlink() {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let tmp = parent.join(format!(".window-state.{}.tmp", std::process::id()));
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(&tmp)?;
    let result = (|| {
        file.write_all(&serde_json::to_vec(bounds)?)?;
        file.sync_all()?;
        fs::rename(&tmp, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(tmp);
    }
    result
}

fn current(window: &WebviewWindow) -> tauri::Result<SavedWindowBounds> {
    let scale = window.scale_factor()?;
    let pos = window.outer_position()?.to_logical(scale);
    let size = window.inner_size()?.to_logical(scale);
    Ok(SavedWindowBounds {
        x: pos.x,
        y: pos.y,
        width: size.width,
        height: size.height,
    })
}

pub fn save(window: &WebviewWindow) {
    if let Ok(bounds) = current(window) {
        let _ = save_bounds_at(&state_file_path(), &bounds);
    }
}

fn centered(primary: MonitorRect, size: SavedWindowBounds) -> SavedWindowBounds {
    let width = size.width.min(primary.width).max(MIN_WIDTH);
    let height = size.height.min(primary.height).max(MIN_HEIGHT);
    SavedWindowBounds {
        x: primary.x + (primary.width - width).max(0.) / 2.,
        y: primary.y + (primary.height - height).max(0.) / 2.,
        width,
        height,
    }
}

pub fn restore(window: &WebviewWindow) {
    let Some(saved) = load_bounds_at(&state_file_path()) else {
        return;
    };
    let monitors = window.available_monitors().unwrap_or_default();
    let screens: Vec<_> = monitors.iter().map(monitor_rect).collect();
    let bounds = sanitize_bounds_for_monitors(&saved, &screens).or_else(|| {
        let primary = window.primary_monitor().ok()??;
        Some(centered(monitor_rect(&primary), current(window).ok()?))
    });
    if let Some(rect) = bounds {
        let _ = window.set_size(LogicalSize::new(rect.width, rect.height));
        if window
            .set_position(LogicalPosition::new(rect.x, rect.y))
            .is_ok()
        {
            return;
        }
    }
    let _ = window.center();
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::{symlink, PermissionsExt};

    const MAIN: MonitorRect = MonitorRect {
        x: 0.,
        y: 0.,
        width: 1512.,
        height: 982.,
    };
    const SAVED: SavedWindowBounds = SavedWindowBounds {
        x: 2200.,
        y: 120.,
        width: 1020.,
        height: 720.,
    };

    #[test]
    fn unplugged_display_falls_back_to_primary_center() {
        let other = MonitorRect {
            x: MAIN.width,
            width: 1920.,
            ..MAIN
        };
        assert_eq!(
            sanitize_bounds_for_monitors(&SAVED, &[MAIN, other]),
            Some(SAVED)
        );
        assert_eq!(sanitize_bounds_for_monitors(&SAVED, &[MAIN]), None);
        assert_eq!(
            centered(MAIN, SAVED),
            SavedWindowBounds {
                x: 246.,
                y: 131.,
                ..SAVED
            }
        );
        let left = MonitorRect { x: -1920., ..other };
        let saved = SavedWindowBounds { x: -1850., ..SAVED };
        assert_eq!(
            sanitize_bounds_for_monitors(&saved, &[MAIN, left]),
            Some(saved)
        );
    }

    #[test]
    fn title_bar_must_have_120_by_40_points_on_one_screen() {
        let check =
            |x, y| sanitize_bounds_for_monitors(&SavedWindowBounds { x, y, ..SAVED }, &[MAIN]);
        assert_eq!(check(1392., -4.).unwrap().y, 0.);
        assert!(check(1393., 0.).is_none());
        assert!(check(100., -5.).is_none());
        assert!(check(100., 943.).is_none());
        assert!(check(100., 942.).is_some());
        assert!(check(f64::NAN, 0.).is_none());
        assert!(sanitize_bounds_for_monitors(&MAIN, &[]).is_none());
        assert!(sanitize_bounds_for_monitors(
            &SavedWindowBounds {
                width: 679.,
                ..MAIN
            },
            &[MAIN]
        )
        .is_none());
        let huge = SavedWindowBounds {
            width: 4000.,
            height: 3000.,
            ..MAIN
        };
        assert_eq!(sanitize_bounds_for_monitors(&huge, &[MAIN]), Some(MAIN));
        assert!(
            sanitize_bounds_for_monitors(&SavedWindowBounds { x: -2000., ..huge }, &[MAIN])
                .is_none()
        );
    }

    #[test]
    fn private_atomic_roundtrip_rejects_links_and_bad_files() {
        let dir = std::env::temp_dir().join(format!("dermes-bounds-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let path = dir.join("state.json");
        save_bounds_at(&path, &SAVED).unwrap();
        assert_eq!(load_bounds_at(&path), Some(SAVED));
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
        let original = fs::File::open(&path).unwrap();
        save_bounds_at(&path, &MAIN).unwrap();
        assert_eq!(
            serde_json::from_reader::<_, SavedWindowBounds>(original).unwrap(),
            SAVED
        );
        assert_eq!(load_bounds_at(&path), Some(MAIN));
        let link = dir.join("link");
        symlink(&path, &link).unwrap();
        assert!(load_bounds_at(&link).is_none());
        assert!(save_bounds_at(&link, &SAVED).is_err());
        assert_eq!(load_bounds_at(&path), Some(MAIN));
        fs::write(&path, "{").unwrap();
        assert!(load_bounds_at(&path).is_none());
        fs::write(
            &path,
            format!(
                "{}{}",
                serde_json::to_string(&MAIN).unwrap(),
                " ".repeat(4096)
            ),
        )
        .unwrap();
        assert!(load_bounds_at(&path).is_none());
        fs::remove_dir_all(dir).unwrap();
    }
}
