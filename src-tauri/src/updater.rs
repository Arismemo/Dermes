//! 隐私优先的版本检查。M21 实现，这里先占好命令签名。
use serde::Serialize;
use std::sync::Arc;
use tauri::State;

use crate::AppState;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReleaseCheckResult {
    pub current_version: String,
    pub latest_version: String,
    pub has_update: bool,
    pub release_url: String,
    pub published_at: Option<String>,
    pub brew_upgrade_cmd: &'static str,
}

#[tauri::command]
pub(crate) async fn check_app_update(
    _state: State<'_, Arc<AppState>>,
) -> Result<ReleaseCheckResult, String> {
    Err("暂不支持检查更新".into())
}
