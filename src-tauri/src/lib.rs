//! HermesLite 桌面客户端的后端入口：注册 Tauri Commands、挂载毛玻璃、管理流与 SSH 隧道的生命周期。
pub mod config;
pub mod hermes;
pub mod tunnel;

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use tauri::ipc::Channel;
use tauri::{Manager, RunEvent, State};
use tokio::sync::Mutex;

use crate::config::{AppConfig, BootstrapState, ProfileConfig};
use crate::hermes::{ConnectionStatus, StreamEvent};
use crate::tunnel::TunnelManager;

pub struct AppState {
    config: Mutex<AppConfig>,
    tunnel: Mutex<TunnelManager>,
    http_client: reqwest::Client,
    active_streams: Mutex<HashMap<String, tokio::task::AbortHandle>>,
}

/// 取当前激活的节点。内存里对不上时（刚启动、或用户改过配置）从磁盘热加载一次。
async fn active_profile(state: &AppState) -> Result<ProfileConfig, String> {
    {
        let config = state.config.lock().await;
        if let Some(profile) = config
            .profiles
            .iter()
            .find(|profile| profile.id == config.active_profile)
        {
            return Ok(profile.clone());
        }
    }

    let fresh = config::load_or_init_config()?;
    let profile = fresh
        .profiles
        .iter()
        .find(|profile| profile.id == fresh.active_profile)
        .cloned()
        .ok_or_else(|| "config.toml 中至少需要配置一个 [[profiles]]".to_string())?;
    *state.config.lock().await = fresh;
    Ok(profile)
}

/// 隧道就绪后做一次健康检查。隧道起不来也算一种连接状态，交给前端展示原因。
async fn health_through_tunnel(state: &AppState, profile: &ProfileConfig) -> ConnectionStatus {
    let tunnel = state
        .tunnel
        .lock()
        .await
        .ensure_tunnel(&profile.id, profile.ssh_tunnel.as_deref(), &profile.base_url)
        .await;
    if let Err(message) = tunnel {
        return ConnectionStatus {
            ok: false,
            latency_ms: None,
            active_model: profile.model.clone(),
            error: Some(message),
        };
    }
    hermes::check_node_health(&state.http_client, profile).await
}

#[tauri::command]
async fn get_bootstrap_state(state: State<'_, Arc<AppState>>) -> Result<BootstrapState, String> {
    let config = config::load_or_init_config()?;
    *state.config.lock().await = config.clone();
    Ok(BootstrapState {
        profiles: config.profiles.iter().map(ProfileConfig::to_public).collect(),
        active_profile_id: config.active_profile,
        config_path: config::config_file_path().display().to_string(),
    })
}

#[tauri::command]
async fn check_health(state: State<'_, Arc<AppState>>) -> Result<ConnectionStatus, String> {
    let profile = active_profile(&state).await?;
    Ok(health_through_tunnel(&state, &profile).await)
}

#[tauri::command]
async fn switch_profile(
    profile_id: String,
    state: State<'_, Arc<AppState>>,
) -> Result<ConnectionStatus, String> {
    let config = config::save_active_profile(&profile_id)?;
    let profile = config
        .profiles
        .iter()
        .find(|profile| profile.id == config.active_profile)
        .cloned()
        .ok_or_else(|| "config.toml 中至少需要配置一个 [[profiles]]".to_string())?;
    *state.config.lock().await = config;
    Ok(health_through_tunnel(&state, &profile).await)
}

#[tauri::command]
async fn send_message(
    state: State<'_, Arc<AppState>>,
    request_id: String,
    prompt: String,
    previous_response_id: Option<String>,
    on_event: Channel<StreamEvent>,
) -> Result<(), String> {
    let profile = active_profile(&state).await?;
    state
        .tunnel
        .lock()
        .await
        .ensure_tunnel(&profile.id, profile.ssh_tunnel.as_deref(), &profile.base_url)
        .await?;

    let handle = tokio::spawn(hermes::stream_hermes_response(
        state.http_client.clone(),
        profile,
        prompt,
        previous_response_id,
        on_event,
    ));
    state
        .active_streams
        .lock()
        .await
        .insert(request_id.clone(), handle.abort_handle());

    let result = handle.await;
    state.active_streams.lock().await.remove(&request_id);

    match result {
        Ok(inner) => inner,
        // 用户按 Esc 取消：abort 之后的 JoinError 不算失败
        Err(err) if err.is_cancelled() => Ok(()),
        Err(err) => Err(format!("响应流任务异常结束: {}", err)),
    }
}

#[tauri::command]
async fn cancel_stream(
    request_id: String,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    // 同一个 requestId 可能被全局快捷键和输入框各取消一次，重复调用按空操作处理
    if let Some(handle) = state.active_streams.lock().await.remove(&request_id) {
        handle.abort();
    }
    Ok(())
}

#[tauri::command]
fn open_config_in_editor() -> Result<(), String> {
    config::ensure_config_exists()?;
    std::process::Command::new("open")
        .arg("-t")
        .arg(config::config_file_path())
        .spawn()
        .map_err(|err| format!("无法打开 config.toml: {}", err))?;
    Ok(())
}

fn new_http_client() -> reqwest::Client {
    reqwest::Client::builder()
        .tcp_keepalive(Duration::from_secs(30))
        // 流式响应不设整体超时，只限制建连阶段，避免对不可达主机长时间无反馈
        .connect_timeout(Duration::from_secs(10))
        .build()
        .expect("failed to build http client")
}

pub fn run() {
    tauri::Builder::default()
        .manage(Arc::new(AppState {
            // 启动时留空，首次用到配置时再从磁盘读
            config: Mutex::new(AppConfig {
                active_profile: String::new(),
                profiles: Vec::new(),
            }),
            tunnel: Mutex::new(TunnelManager::new()),
            http_client: new_http_client(),
            active_streams: Mutex::new(HashMap::new()),
        }))
        .invoke_handler(tauri::generate_handler![
            get_bootstrap_state,
            check_health,
            switch_profile,
            send_message,
            cancel_stream,
            open_config_in_editor
        ])
        .setup(|app| {
            // macOS 原生毛玻璃材质，配合窗口的 transparent 配置生效
            #[cfg(target_os = "macos")]
            if let Some(window) = app.get_webview_window("main") {
                let _ = window_vibrancy::apply_vibrancy(
                    &window,
                    window_vibrancy::NSVisualEffectMaterial::Sidebar,
                    None,
                    None,
                );
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                // 同步收掉 SSH 隧道子进程，不给系统留孤儿进程
                let state = app.state::<Arc<AppState>>();
                tauri::async_runtime::block_on(async {
                    state.tunnel.lock().await.stop().await;
                });
            }
        });
}
