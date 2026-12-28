//! 后台通知与 `dermes://` 深度链接。M19 实现，这里先占好命令签名和挂接点。
use std::sync::Arc;
use tauri::{AppHandle, State};

use crate::AppState;

/// 系统用 `dermes://` 或 `hermes://` 链接唤起应用时调用。
#[cfg(target_os = "macos")]
pub(crate) fn opened(_app: &AppHandle, _urls: Vec<url::Url>) {}

#[tauri::command]
pub(crate) async fn notify_background_event(
    _app: AppHandle,
    _state: State<'_, Arc<AppState>>,
    _title: String,
    _body: String,
    _urgent: bool,
) -> Result<bool, String> {
    Ok(false)
}

#[tauri::command]
pub(crate) fn take_pending_deep_links() -> Vec<String> {
    Vec::new()
}
