//! Mutations stay on the reviewed profile and bot. Never resolve an HTTP fallback on failure.
use crate::native_gateway::{
    rollback::{Listing, Outcome, Preview, Scope},
    NativeGatewayTransport,
};
use crate::{active_profile, AppState, ProfileConfig, TransportRouter};
use std::sync::Arc;
use tauri::{ipc::JavaScriptChannelId, State, Webview};

async fn route(
    app: &AppState,
    profile_id: &str,
    bot_id: &str,
) -> Result<(ProfileConfig, NativeGatewayTransport), String> {
    let profile = active_profile(app).await?;
    if profile.id != profile_id || bot_id.trim() != bot_id {
        return Err("节点或分身已变化".into());
    }
    let gateway = TransportRouter(app)
        .checkpoint_gateway(&profile, bot_id)
        .await?;
    Ok((profile, gateway))
}

#[tauri::command]
pub(crate) async fn list_session_checkpoints(
    state: State<'_, Arc<AppState>>,
    profile_id: String,
    bot_id: String,
    session_id: String,
    on_disconnect: Option<JavaScriptChannelId>,
    webview: Webview,
) -> Result<Listing, String> {
    let (_, gateway) = route(&state, &profile_id, &bot_id).await?;
    gateway
        .checkpoints(&session_id, on_disconnect.map(|id| id.channel_on(webview)))
        .await
}

#[tauri::command]
pub(crate) async fn fetch_checkpoint_diff(
    state: State<'_, Arc<AppState>>,
    profile_id: String,
    bot_id: String,
    scope: Scope,
    hash: String,
) -> Result<Preview, String> {
    let (_, gateway) = route(&state, &profile_id, &bot_id).await?;
    gateway.checkpoint_diff(scope, Some(hash)).await
}

#[tauri::command]
pub(crate) async fn fetch_session_total_diff(
    state: State<'_, Arc<AppState>>,
    profile_id: String,
    bot_id: String,
    scope: Scope,
) -> Result<Preview, String> {
    let (_, gateway) = route(&state, &profile_id, &bot_id).await?;
    gateway.checkpoint_diff(scope, None).await
}

#[tauri::command]
pub(crate) async fn dismiss_checkpoint_review(
    state: State<'_, Arc<AppState>>,
    profile_id: String,
    bot_id: String,
    scope: Scope,
) -> Result<(), String> {
    TransportRouter(&state)
        .dismiss_review(&profile_id, &bot_id, &scope)
        .await;
    Ok(())
}

#[tauri::command]
pub(crate) async fn restore_session_checkpoint(
    state: State<'_, Arc<AppState>>,
    profile_id: String,
    bot_id: String,
    scope: Scope,
    hash: String,
    permit: u64,
) -> Result<Outcome, String> {
    restore(&state, &profile_id, &bot_id, scope, hash, permit).await
}

pub(crate) async fn restore(
    app: &AppState,
    profile_id: &str,
    bot_id: &str,
    scope: Scope,
    hash: String,
    permit: u64,
) -> Result<Outcome, String> {
    // Dermes has one composer and one active turn. Cover its whole lifetime,
    // including admission and the gap between removing a stream and stopping it.
    let _exclusive = app
        .gateway
        .turns
        .try_write()
        .map_err(|_| "正在生成、压缩或恢复，请稍后重试")?;
    if !app.active_streams.lock().await.is_empty() {
        return Err("正在生成，不能恢复".into());
    }
    let (profile, gateway) = route(app, profile_id, bot_id).await?;
    gateway
        .restore_checkpoint(scope, hash, permit, || {
            (app.config_loader)().is_ok_and(|config| {
                config.active_profile == profile_id
                    && config.profiles.iter().find(|p| p.id == profile_id) == Some(&profile)
            })
        })
        .await
}
