//! 本地生成产物的只读核验与 Quick Look 预览。M18 实现，这里先占好命令签名。
use serde::Serialize;
use std::sync::Arc;
use tauri::State;

use crate::AppState;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VerifiedArtifact {
    pub path: String,
    pub file_name: String,
    pub size_bytes: u64,
}

#[tauri::command]
pub(crate) async fn probe_local_artifacts(
    _state: State<'_, Arc<AppState>>,
    _profile_id: String,
    _working_dir: Option<String>,
    _candidates: Vec<String>,
) -> Result<Vec<VerifiedArtifact>, String> {
    Ok(Vec::new())
}

#[tauri::command]
pub(crate) async fn preview_local_artifact(
    _state: State<'_, Arc<AppState>>,
    _profile_id: String,
    _working_dir: Option<String>,
    _path: String,
    _reveal_in_finder: bool,
) -> Result<(), String> {
    Err("暂不支持预览".into())
}
