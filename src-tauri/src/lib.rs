//! HermesLite 桌面客户端的后端入口：注册 Tauri Commands、挂载毛玻璃、管理流与 SSH 隧道的生命周期。
pub mod config;
pub mod hermes;
pub mod management;
pub mod tunnel;

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use tauri::ipc::Channel;
use tauri::{Manager, RunEvent, State};
use tokio::sync::Mutex;

use crate::config::{AppConfig, BootstrapState, ProfileConfig};
use crate::hermes::{ConnectionStatus, NodeCapabilities, SendMessagePayload, StreamEvent};
use crate::management::{CronJobItem, RemoteMessageItem, WorkspaceCatalog};
use crate::tunnel::TunnelManager;

/// 一条正在进行的响应流。run_id 由流任务在服务端受理后填入，
/// 按 Esc 时据此去停掉远端的任务，插话也靠它找到是哪一个 run。
pub struct ActiveStreamEntry {
    pub abort_handle: tokio::task::AbortHandle,
    pub run_id: Arc<Mutex<Option<String>>>,
    pub profile: ProfileConfig,
}

pub struct AppState {
    config: Mutex<AppConfig>,
    tunnel: Mutex<TunnelManager>,
    http_client: reqwest::Client,
    active_streams: Mutex<HashMap<String, ActiveStreamEntry>>,
    /// 各节点最近一次健康检查探测到的能力位。发消息时先看这里，没查过才现探。
    capabilities: Mutex<HashMap<String, NodeCapabilities>>,
}

/// 每次调用都从磁盘读最新的 `config.toml`。用户在外部改了密钥、隧道或新增节点，
/// 切回窗口后的下一次调用就要生效，所以这里不再信任内存里的旧配置。
async fn active_profile(state: &AppState) -> Result<ProfileConfig, String> {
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

/// 隧道就绪后做一次健康检查和能力探测。隧道起不来也算一种连接状态，交给前端展示原因。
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
            capabilities: NodeCapabilities::default(),
        };
    }
    let status = hermes::check_node_health(&state.http_client, profile).await;
    state
        .capabilities
        .lock()
        .await
        .insert(profile.id.clone(), status.capabilities.clone());
    status
}

/// 管理类命令的共同前置：取当前节点，并确保隧道活着。
async fn tunneled_profile(state: &AppState) -> Result<ProfileConfig, String> {
    let profile = active_profile(state).await?;
    state
        .tunnel
        .lock()
        .await
        .ensure_tunnel(&profile.id, profile.ssh_tunnel.as_deref(), &profile.base_url)
        .await?;
    Ok(profile)
}

/// 技能、模型、服务端会话三份目录一次取齐。
/// 这些接口在旧版或受限反代上可能不存在，取不到就给空列表，不往上抛错。
#[tauri::command]
async fn fetch_workspace_catalog(
    state: State<'_, Arc<AppState>>,
) -> Result<WorkspaceCatalog, String> {
    let profile = tunneled_profile(&state).await?;
    Ok(management::fetch_catalog(&state.http_client, &profile).await)
}

#[tauri::command]
async fn load_remote_session(
    session_id: String,
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<RemoteMessageItem>, String> {
    let profile = tunneled_profile(&state).await?;
    management::fetch_session_messages(&state.http_client, &profile, session_id.trim()).await
}

#[tauri::command]
async fn fork_session(
    session_id: String,
    title: Option<String>,
    state: State<'_, Arc<AppState>>,
) -> Result<Option<String>, String> {
    let profile = tunneled_profile(&state).await?;
    management::fork_session(
        &state.http_client,
        &profile,
        session_id.trim(),
        title.as_deref().map(str::trim).filter(|title| !title.is_empty()),
    )
    .await
}

#[tauri::command]
async fn delete_session_remote(
    session_id: String,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    let profile = tunneled_profile(&state).await?;
    management::delete_remote_session(&state.http_client, &profile, session_id.trim()).await
}

#[tauri::command]
async fn fetch_jobs(state: State<'_, Arc<AppState>>) -> Result<Vec<CronJobItem>, String> {
    let profile = tunneled_profile(&state).await?;
    management::list_cron_jobs(&state.http_client, &profile).await
}

#[tauri::command]
async fn create_cron_job(
    name: String,
    schedule: String,
    prompt: String,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    let profile = tunneled_profile(&state).await?;
    management::create_cron_job(&state.http_client, &profile, name, schedule, prompt).await
}

#[tauri::command]
async fn control_cron_job(
    job_id: String,
    action: String,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    let profile = tunneled_profile(&state).await?;
    management::control_cron_job(&state.http_client, &profile, job_id.trim(), action.trim()).await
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
    payload: SendMessagePayload,
    on_event: Channel<StreamEvent>,
) -> Result<(), String> {
    let app = state.inner().clone();
    let profile = active_profile(&app).await?;
    let request_id = payload.request_id.clone();
    let run_id_slot = Arc::new(Mutex::new(None));

    // SSH 握手最长要等 4.5s。这段等待放进任务里做，句柄先登记：
    // 期间按 Esc 才能立刻取消，而不是等隧道起来之后才开始生成、又拦不住。
    let handle = tokio::spawn({
        let client = app.http_client.clone();
        let task_state = app.clone();
        let task_profile = profile.clone();
        let run_id_slot = run_id_slot.clone();
        async move {
            task_state
                .tunnel
                .lock()
                .await
                .ensure_tunnel(
                    &task_profile.id,
                    task_profile.ssh_tunnel.as_deref(),
                    &task_profile.base_url,
                )
                .await?;
            // 能力位以最近一次健康检查为准；还没检查过就现探一次
            let cached = task_state
                .capabilities
                .lock()
                .await
                .get(&task_profile.id)
                .cloned();
            let caps = match cached {
                Some(caps) => caps,
                None => hermes::probe_capabilities(&client, &task_profile).await,
            };
            hermes::execute_agent_turn(
                client,
                task_profile,
                caps,
                payload,
                run_id_slot,
                on_event,
            )
            .await
        }
    });
    state.active_streams.lock().await.insert(
        request_id.clone(),
        ActiveStreamEntry {
            abort_handle: handle.abort_handle(),
            run_id: run_id_slot,
            profile,
        },
    );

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
async fn cancel_stream(request_id: String, state: State<'_, Arc<AppState>>) -> Result<(), String> {
    // 同一个 requestId 可能被全局快捷键和输入框各取消一次，重复调用按空操作处理
    let entry = state.active_streams.lock().await.remove(&request_id);
    let Some(entry) = entry else {
        return Ok(());
    };
    // 流已经拿到 run_id：先通知服务端停掉 Agent，不然任务会在远端接着跑。
    // 本地流同时掐断，不等这个请求回来。
    if let Some(run_id) = entry.run_id.lock().await.clone() {
        let client = state.http_client.clone();
        let profile = entry.profile.clone();
        tokio::spawn(async move {
            let _ = hermes::stop_run(&client, &profile, &run_id).await;
        });
    }
    entry.abort_handle.abort();
    Ok(())
}

#[tauri::command]
async fn steer_stream(
    request_id: String,
    text: String,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    let entry = {
        let streams = state.active_streams.lock().await;
        streams
            .get(&request_id)
            .map(|entry| (entry.run_id.clone(), entry.profile.clone()))
    };
    let (run_id_slot, profile) = entry.ok_or_else(|| "当前没有正在运行的任务".to_string())?;
    let run_id = run_id_slot
        .lock()
        .await
        .clone()
        .ok_or_else(|| "任务还在连接服务端，稍等一下再插话".to_string())?;
    hermes::steer_run(&state.http_client, &profile, &run_id, text.trim()).await
}

#[tauri::command]
async fn respond_approval(
    run_id: String,
    approval_id: Option<String>,
    choice: String,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    if !matches!(choice.as_str(), "once" | "session" | "always" | "deny") {
        return Err(format!("无效的审批决定: {choice}"));
    }
    let profile = active_profile(&state).await?;
    hermes::respond_run_approval(
        &state.http_client,
        &profile,
        run_id.trim(),
        approval_id.as_deref(),
        &choice,
    )
    .await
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

/// 用系统默认浏览器打开回答里的外链。WKWebView 不会自己处理 `<a target="_blank">`，
/// 只放行 http/https，`file:`、`javascript:` 之类的协议一律拒绝。
#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err("仅支持 http/https 链接".into());
    }
    std::process::Command::new("open")
        .arg(&url)
        .spawn()
        .map_err(|err| format!("无法打开链接: {}", err))?;
    Ok(())
}

/// 给测试分配互不相同的本地端口，供 mock 服务和"无人监听的端口"场景使用。
#[cfg(test)]
pub(crate) mod test_support {
    use std::sync::atomic::{AtomicU64, Ordering};

    /// 不做"先绑定探测再释放"：同一个端口刚 drop 监听就立刻再绑定会偶发 EADDRINUSE。
    /// 按 pid 和序号错开，并行跑的测试以及同时启动的多个测试进程之间都不会撞号。
    pub(crate) fn unique_port() -> u16 {
        static SEQ: AtomicU64 = AtomicU64::new(0);
        let seq = (SEQ.fetch_add(1, Ordering::Relaxed) % 200) as u32;
        (20_000 + (std::process::id() % 100) * 200 + seq) as u16
    }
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
            capabilities: Mutex::new(HashMap::new()),
        }))
        .invoke_handler(tauri::generate_handler![
            get_bootstrap_state,
            check_health,
            switch_profile,
            send_message,
            cancel_stream,
            steer_stream,
            respond_approval,
            fetch_workspace_catalog,
            load_remote_session,
            fork_session,
            delete_session_remote,
            fetch_jobs,
            create_cron_job,
            control_cron_job,
            open_config_in_editor,
            open_external_url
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
                // 先掐断所有还在跑的响应流：它们可能正占着隧道，直接等隧道锁会卡住退出
                let state = app.state::<Arc<AppState>>();
                tauri::async_runtime::block_on(async {
                    let entries: Vec<ActiveStreamEntry> =
                        state.active_streams.lock().await.drain().map(|(_, entry)| entry).collect();
                    for entry in entries {
                        entry.abort_handle.abort();
                    }
                    // 再同步收掉 SSH 隧道子进程，不给系统留孤儿进程
                    state.tunnel.lock().await.stop().await;
                });
            }
        });
}
