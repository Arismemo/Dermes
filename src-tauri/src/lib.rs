//! Dermes 桌面客户端的后端入口：注册 Tauri Commands、挂载毛玻璃、管理流与 SSH 隧道的生命周期。
pub mod bots;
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
use crate::hermes::{ApiFailure, ConnectionStatus, NodeCapabilities, SendMessagePayload, StreamEvent};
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
    /// 从磁盘读最新的 `config.toml`。测试换成不碰真实配置的实现。
    config_loader: Arc<dyn Fn() -> Result<AppConfig, String> + Send + Sync>,
}

/// 每次调用都从磁盘读最新的 `config.toml`。用户在外部改了密钥、隧道或新增节点，
/// 切回窗口后的下一次调用就要生效，所以这里不再信任内存里的旧配置。
async fn active_profile(state: &AppState) -> Result<ProfileConfig, String> {
    let fresh = (state.config_loader)()?;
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

/// 新建分身后等网关接管它的最长时间
const SERVE_WAIT: Duration = Duration::from_secs(6);

/// 取节点连接并派生到某个专家分身：先确保隧道活着，再换上 `/p/<bot_id>/` 前缀和分身自己的网关密钥。
/// 代号不合法时在碰隧道之前就报错。
async fn bot_profile(state: &AppState, bot_id: Option<&str>) -> Result<ProfileConfig, String> {
    if let Some(bot) = bots::secondary_bot_of(bot_id) {
        bots::validate_bot_id(bot)?;
    }
    let profile = tunneled_profile(state).await?;
    bots::scoped_profile_for_bot(&profile, bot_id)
}

/// 只有本机直连的网关才能直接读写分身目录：远端节点读不到那边的文件。
fn ensure_local_gateway(profile: &ProfileConfig) -> Result<(), String> {
    if bots::is_direct_local_profile(profile) {
        return Ok(());
    }
    Err("只有本机直连的网关支持管理本机的专家分身，远端节点请在服务器上用 hermes profile 管理".to_string())
}

async fn local_gateway(state: &AppState) -> Result<ProfileConfig, String> {
    let profile = tunneled_profile(state).await?;
    ensure_local_gateway(&profile)?;
    Ok(profile)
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
    include_sessions: Option<bool>,
    state: State<'_, Arc<AppState>>,
) -> Result<WorkspaceCatalog, String> {
    let profile = tunneled_profile(&state).await?;
    Ok(management::fetch_catalog(&state.http_client, &profile, include_sessions.unwrap_or(true)).await)
}

// 前端选择和磁盘节点可能在请求途中切换。只使用校验过的这一份连接。
async fn session_profile(state: &AppState, profile_id: &str, bot_id: &str) -> Result<ProfileConfig, String> {
    bots::validate_bot_id(bot_id)?;
    let profile = bot_profile(state, Some(bot_id)).await?;
    if profile.id != profile_id {
        return Err("节点已切换，请重新打开会话".into());
    }
    Ok(profile)
}

#[tauri::command]
async fn reasoning_options(
    profile_id: String, bot_id: String, model: Option<String>, provider: Option<String>, state: State<'_, Arc<AppState>>,
) -> Result<management::EffortOptions, String> {
    let profile = session_profile(&state, &profile_id, &bot_id).await?;
    management::fetch_efforts(&state.http_client, &profile, model.as_deref(), provider.as_deref()).await
}

#[tauri::command]
async fn fetch_sessions_page(
    profile_id: String, bot_id: Option<String>, limit: u32, offset: u32,
    state: State<'_, Arc<AppState>>,
) -> Result<management::SessionsPageResult, String> {
    let bot = bot_id.as_deref().unwrap_or("default");
    let profile = session_profile(&state, &profile_id, bot).await?;
    Ok(management::fetch_sessions_page(&state.http_client, &profile, Some(bot), limit, offset).await)
}

#[tauri::command]
async fn list_bot_sessions(
    profile_id: String, bot_id: String, offset: u64, state: State<'_, Arc<AppState>>,
) -> Result<management::SessionPage, String> {
    let profile = session_profile(&state, &profile_id, &bot_id).await?;
    management::session_page(&state.http_client, &profile, offset).await
}

#[tauri::command]
async fn create_bot_session(
    profile_id: String, bot_id: String, state: State<'_, Arc<AppState>>,
) -> Result<String, String> {
    let profile = session_profile(&state, &profile_id, &bot_id).await?;
    management::create_session(&state.http_client, &profile).await
}

#[tauri::command]
async fn load_remote_session(
    session_id: String, profile_id: String, bot_id: String, state: State<'_, Arc<AppState>>,
) -> Result<Vec<RemoteMessageItem>, String> {
    let profile = session_profile(&state, &profile_id, &bot_id).await?;
    management::fetch_session_messages(&state.http_client, &profile, session_id.trim()).await
}

#[tauri::command]
async fn fork_session(
    session_id: String,
    title: Option<String>,
    bot_id: Option<String>,
    state: State<'_, Arc<AppState>>,
) -> Result<Option<String>, String> {
    fork_session_for(
        &state,
        &session_id,
        title.as_deref().map(str::trim).filter(|title| !title.is_empty()),
        bot_id.as_deref(),
    )
    .await
}

async fn fork_session_for(
    state: &AppState,
    session_id: &str,
    title: Option<&str>,
    bot_id: Option<&str>,
) -> Result<Option<String>, String> {
    let profile = bot_profile(state, bot_id).await?;
    management::fork_session(&state.http_client, &profile, session_id.trim(), title).await
}

#[tauri::command]
async fn delete_session_remote(
    session_id: String,
    bot_id: Option<String>,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    delete_session_for(&state, &session_id, bot_id.as_deref()).await
}

async fn delete_session_for(
    state: &AppState,
    session_id: &str,
    bot_id: Option<&str>,
) -> Result<(), String> {
    let profile = bot_profile(state, bot_id).await?;
    management::delete_remote_session(&state.http_client, &profile, session_id.trim()).await
}

// 定时任务按分身各存各的：带上 `bot_id` 就落在那个分身自己的任务表里，不带就是 default 的。
#[tauri::command]
async fn fetch_jobs(
    bot_id: Option<String>,
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<CronJobItem>, String> {
    let profile = bot_profile(&state, bot_id.as_deref()).await?;
    management::list_cron_jobs(&state.http_client, &profile).await
}

#[tauri::command]
async fn create_cron_job(
    name: String,
    schedule: String,
    prompt: String,
    bot_id: Option<String>,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    let profile = bot_profile(&state, bot_id.as_deref()).await?;
    management::create_cron_job(&state.http_client, &profile, name, schedule, prompt).await
}

#[tauri::command]
async fn control_cron_job(
    job_id: String,
    action: String,
    bot_id: Option<String>,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    let profile = bot_profile(&state, bot_id.as_deref()).await?;
    management::control_cron_job(&state.http_client, &profile, job_id.trim(), action.trim()).await
}

/// 当前节点的专家分身目录与多路复用状态。
#[tauri::command]
async fn fetch_bots_workspace(
    excluded: Option<Vec<String>>,
    state: State<'_, Arc<AppState>>,
) -> Result<bots::BotsWorkspaceState, String> {
    let profile = tunneled_profile(&state).await?;
    Ok(bots::list_bots_workspace(&excluded.unwrap_or_default(), &state.http_client, &profile).await)
}

/// 把分身的永久主对话绑到服务端上标题为 "Bot Chat" 的会话，返回会话 id。
#[tauri::command]
async fn ensure_bot_chat(
    profile_id: String,
    bot_id: String,
    state: State<'_, Arc<AppState>>,
) -> Result<String, String> {
    let profile = session_profile(&state, &profile_id, &bot_id).await?;
    management::ensure_bot_chat(&state.http_client, &profile, Some(&bot_id)).await
}

#[tauri::command]
async fn get_bot_soul(bot_id: String, state: State<'_, Arc<AppState>>) -> Result<String, String> {
    local_gateway(&state).await?;
    bots::read_local_bot_soul_in(&bots::hermes_home_dir(), &bot_id)
}

#[tauri::command]
async fn create_bot(
    input: bots::CreateBotInput,
    state: State<'_, Arc<AppState>>,
) -> Result<bots::BotSummary, String> {
    let profile = local_gateway(&state).await?;
    let created = bots::create_local_bot(&bots::hermes_home_dir(), input).await?;
    // 分身建好后，运行中的网关要花一点时间接管它；等一小会儿，界面刷新时多半已经能路由
    bots::wait_until_served(&state.http_client, &profile, &created.id, SERVE_WAIT).await;
    Ok(created)
}

#[tauri::command]
async fn update_bot(
    input: bots::UpdateBotInput,
    state: State<'_, Arc<AppState>>,
) -> Result<bots::BotSummary, String> {
    local_gateway(&state).await?;
    bots::write_bot_files_in(&bots::hermes_home_dir(), &input)
}

#[tauri::command]
async fn delete_bot(bot_id: String, state: State<'_, Arc<AppState>>) -> Result<(), String> {
    local_gateway(&state).await?;
    bots::delete_local_bot(&bots::hermes_home_dir(), &bot_id).await
}

/// 在本机 `~/.hermes/config.yaml` 里写入 `gateway.multiplex_profiles: true`。返回这次有没有改动。
#[tauri::command]
async fn enable_multiplex_config(state: State<'_, Arc<AppState>>) -> Result<bool, String> {
    local_gateway(&state).await?;
    bots::enable_local_multiplex_in(&bots::hermes_home_dir())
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
    profile_id: String,
    payload: SendMessagePayload,
    on_event: Channel<StreamEvent>,
) -> Result<(), ApiFailure> {
    let app = state.inner().clone();
    let profile = active_profile(&app).await?;
    if profile.id != profile_id { return Err("节点已切换，消息没有发出".to_string().into()); }
    let request_id = payload.request_id.clone();
    // 专家分身的作用域路由。代号不合法就什么都不发，也不登记这条流。
    // 登记的是派生后的连接：按 Esc 停止、插话时才会打到 /p/<bot_id>/ 下。
    let profile =
        bots::scoped_profile_for_bot(&profile, payload.bot_id.as_deref())?;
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
        Err(err) => Err(format!("响应流任务异常结束: {}", err).into()),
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
) -> Result<(), ApiFailure> {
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
        .ok_or_else(|| "任务尚未建立插话通道".to_string())?;
    hermes::steer_run(&state.http_client, &profile, &run_id, text.trim()).await
}

#[tauri::command]
async fn respond_approval(
    run_id: String,
    approval_id: Option<String>,
    choice: String,
    // 这条审批属于哪个专家分身；不带就是 default
    bot_id: Option<String>,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    submit_approval(&state, &run_id, approval_id.as_deref(), &choice, bot_id.as_deref()).await
}

/// 回答一条挂起的审批。用户看着卡片想多久都可能，这期间 SSH 隧道也许已经断了：
/// 取节点配置时顺手确认隧道还活着，断了就重连，再把审批结果发出去。
async fn submit_approval(
    state: &AppState,
    run_id: &str,
    approval_id: Option<&str>,
    choice: &str,
    bot_id: Option<&str>,
) -> Result<(), String> {
    if !matches!(choice, "once" | "session" | "always" | "deny") {
        return Err(format!("无效的审批决定: {choice}"));
    }
    let profile = bot_profile(state, bot_id).await?;
    hermes::respond_run_approval(
        &state.http_client,
        &profile,
        run_id.trim(),
        approval_id,
        choice,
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{AppConfig, ProfileConfig};
    use std::path::{Path, PathBuf};
    use std::sync::Mutex as StdMutex;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    /// 临时目录，测试结束整个删掉
    struct TempDir(PathBuf);

    impl TempDir {
        fn new(tag: &str) -> Self {
            let path = std::env::temp_dir().join(format!("dermes-approval-{tag}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&path);
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// 假的 ssh：被拉起时往 `marker` 里记一行，然后一直睡着，占着隧道进程的位置。
    /// 用绝对路径启动它，不会跑到系统真实的 ssh 上。
    fn fake_ssh(dir: &TempDir, marker: &Path) -> PathBuf {
        let script = dir.0.join("ssh");
        std::fs::write(
            &script,
            format!("#!/bin/sh\necho started >> '{}'\nexec sleep 120\n", marker.display()),
        )
        .unwrap();
        let mut perms = std::fs::metadata(&script).unwrap().permissions();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            perms.set_mode(0o755);
        }
        std::fs::set_permissions(&script, perms).unwrap();
        script
    }

    fn starts(marker: &Path) -> usize {
        std::fs::read_to_string(marker).unwrap_or_default().lines().count()
    }

    /// 假 ssh 是异步起来的。端口本来就有人监听，`ensure_tunnel` 返回时脚本可能还没来得及记这一笔
    async fn wait_for_starts(marker: &Path, expected: usize) {
        for _ in 0..200 {
            if starts(marker) >= expected {
                break;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        assert_eq!(starts(marker), expected);
    }

    /// 假的 Hermes：端口上一直有人监听（隧道通了就是这个样子），收到请求回 200 并记下请求行
    async fn spawn_hermes() -> (u16, Arc<StdMutex<Vec<String>>>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let seen: Arc<StdMutex<Vec<String>>> = Arc::default();
        let log = seen.clone();
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                let log = log.clone();
                tokio::spawn(async move {
                    let mut buf = [0u8; 8192];
                    let n = socket.read(&mut buf).await.unwrap_or(0);
                    let head = String::from_utf8_lossy(&buf[..n]).to_string();
                    // 隧道就绪探测只连不发，这样的连接没有请求行
                    if head.starts_with("POST") || head.starts_with("GET") || head.starts_with("DELETE") {
                        log.lock().unwrap().push(head);
                    }
                    let body = r#"{"data":[]}"#;
                    let response = format!(
                        "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = socket.write_all(response.as_bytes()).await;
                });
            }
        });
        (port, seen)
    }

    fn app_state(ssh_tunnel: Option<String>, base_url: &str, ssh_program: PathBuf) -> AppState {
        let config = AppConfig {
            active_profile: "remote".to_string(),
            profiles: vec![ProfileConfig {
                id: "remote".to_string(),
                name: "Remote Workstation".to_string(),
                base_url: base_url.to_string(),
                api_key: "test-key".to_string(),
                bot_keys: Default::default(),
                model: "hermes-agent".to_string(),
                ssh_tunnel,
                transport: None,
            }],
        };
        AppState {
            config: Mutex::new(config.clone()),
            tunnel: Mutex::new(TunnelManager::with_ssh_program(ssh_program)),
            http_client: new_http_client(),
            active_streams: Mutex::new(HashMap::new()),
            capabilities: Mutex::new(HashMap::new()),
            config_loader: Arc::new(move || Ok(config.clone())),
        }
    }

    #[tokio::test]
    async fn approval_response_brings_a_dead_tunnel_back_before_sending() {
        let (port, seen) = spawn_hermes().await;
        let dir = TempDir::new("tunnel");
        let marker = dir.0.join("started.log");
        let base_url = format!("http://127.0.0.1:{port}");
        let ssh_tunnel = format!("ssh -N -L {port}:127.0.0.1:8642 user@remote-host");
        let state = app_state(Some(ssh_tunnel.clone()), &base_url, fake_ssh(&dir, &marker));

        // 隧道本来是通的；用户盯着审批卡片想的那一会儿，它断了
        state.tunnel.lock().await.ensure_tunnel("remote", Some(&ssh_tunnel), &base_url).await.unwrap();
        wait_for_starts(&marker, 1).await;
        state.tunnel.lock().await.stop().await;

        submit_approval(&state, "run_abc", Some("ap_1"), "once", None).await.unwrap();

        // 先把隧道重新拉起来，再把审批结果送出去
        wait_for_starts(&marker, 2).await;
        let heads = seen.lock().unwrap().clone();
        assert!(heads.iter().any(|head| head.starts_with("POST /v1/runs/run_abc/approval ")), "{heads:?}");

        state.tunnel.lock().await.stop().await;
    }

    #[tokio::test]
    async fn approval_response_rejects_unknown_choices_without_touching_the_node() {
        // 节点端口上没有人监听：真去确认隧道的话要等满探测窗口才报错，
        // 而无效的决定不该走到那一步
        let closed = crate::test_support::unique_port();
        let base_url = format!("http://127.0.0.1:{closed}");
        let dir = TempDir::new("choice");
        let marker = dir.0.join("started.log");
        let ssh_tunnel = format!("ssh -N -L {closed}:127.0.0.1:8642 user@remote-host");
        let state = app_state(Some(ssh_tunnel), &base_url, fake_ssh(&dir, &marker));

        let started = std::time::Instant::now();
        for choice in ["forever", "", "ONCE"] {
            let err = submit_approval(&state, "run_abc", Some("ap_1"), choice, None).await.unwrap_err();
            assert_eq!(err, format!("无效的审批决定: {choice}"));
        }
        // 校验在前：没有去等隧道端口，也没有拉起隧道进程
        assert!(started.elapsed() < Duration::from_secs(2), "{:?}", started.elapsed());
        assert!(!marker.exists());
    }

    #[tokio::test]
    async fn approval_for_a_bot_is_answered_under_its_profile_prefix() {
        let (port, seen) = spawn_hermes().await;
        let dir = TempDir::new("bot-approval");
        let marker = dir.0.join("started.log");
        let base_url = format!("http://127.0.0.1:{port}");
        let ssh_tunnel = format!("ssh -N -L {port}:127.0.0.1:8642 user@remote-host");
        let state = app_state(Some(ssh_tunnel.clone()), &base_url, fake_ssh(&dir, &marker));
        state.tunnel.lock().await.ensure_tunnel("remote", Some(&ssh_tunnel), &base_url).await.unwrap();

        // 分身 coder 的审批：请求发到 /p/coder/ 下，不是节点的裸地址
        submit_approval(&state, "run_abc", Some("ap_1"), "once", Some("coder")).await.unwrap();
        let heads = seen.lock().unwrap().clone();
        assert!(heads.iter().any(|head| head.starts_with("POST /p/coder/v1/runs/run_abc/approval ")), "{heads:?}");
        assert!(!heads.iter().any(|head| head.starts_with("POST /v1/runs/")), "{heads:?}");

        // default 的审批照常走裸地址
        submit_approval(&state, "run_abc", Some("ap_1"), "once", Some("default")).await.unwrap();
        let heads = seen.lock().unwrap().clone();
        assert!(heads.iter().any(|head| head.starts_with("POST /v1/runs/run_abc/approval ")), "{heads:?}");

        state.tunnel.lock().await.stop().await;
    }

    #[tokio::test]
    async fn session_actions_for_a_bot_stay_under_its_profile_prefix() {
        let (port, seen) = spawn_hermes().await;
        let dir = TempDir::new("bot-session");
        let marker = dir.0.join("started.log");
        let base_url = format!("http://127.0.0.1:{port}");
        let ssh_tunnel = format!("ssh -N -L {port}:127.0.0.1:8642 user@remote-host");
        let state = app_state(Some(ssh_tunnel.clone()), &base_url, fake_ssh(&dir, &marker));
        state.tunnel.lock().await.ensure_tunnel("remote", Some(&ssh_tunnel), &base_url).await.unwrap();

        // 读、派生、删除分身 coder 名下的会话：三个请求都发到 /p/coder/ 下
        let profile = session_profile(&state, "remote", "coder").await.unwrap();
        management::fetch_session_messages(&state.http_client, &profile, "s_1").await.unwrap();
        fork_session_for(&state, "s_1", None, Some("coder")).await.unwrap();
        delete_session_for(&state, "s_1", Some("coder")).await.unwrap();

        // 不带分身就是 default 的会话，走节点的裸地址
        let profile = session_profile(&state, "remote", "default").await.unwrap();
        management::fetch_session_messages(&state.http_client, &profile, "s_2").await.unwrap();
        fork_session_for(&state, "s_2", None, None).await.unwrap();
        delete_session_for(&state, "s_2", None).await.unwrap();

        let heads = seen.lock().unwrap().clone();
        let line = |head: &String| head.lines().next().unwrap_or_default().to_string();
        let lines: Vec<String> = heads.iter().map(line).collect();
        assert!(lines.contains(&"GET /p/coder/api/sessions/s_1/messages HTTP/1.1".to_string()), "{lines:?}");
        assert!(lines.contains(&"POST /p/coder/api/sessions/s_1/fork HTTP/1.1".to_string()), "{lines:?}");
        assert!(lines.contains(&"DELETE /p/coder/api/sessions/s_1 HTTP/1.1".to_string()), "{lines:?}");
        assert!(lines.contains(&"GET /api/sessions/s_2/messages HTTP/1.1".to_string()), "{lines:?}");
        assert!(lines.contains(&"POST /api/sessions/s_2/fork HTTP/1.1".to_string()), "{lines:?}");
        assert!(lines.contains(&"DELETE /api/sessions/s_2 HTTP/1.1".to_string()), "{lines:?}");
        assert!(!lines.iter().any(|line| line.contains("/s_1 ") && !line.contains("/p/coder/")), "{lines:?}");

        state.tunnel.lock().await.stop().await;
    }

    #[test]
    fn bot_files_can_only_be_managed_on_a_direct_local_gateway() {
        let direct = ProfileConfig {
            id: "local".to_string(),
            name: "Local Hermes".to_string(),
            base_url: "http://127.0.0.1:8642".to_string(),
            api_key: "test-key".to_string(),
            bot_keys: Default::default(),
            model: "hermes-agent".to_string(),
            ssh_tunnel: None,
            transport: None,
        };
        assert_eq!(ensure_local_gateway(&direct), Ok(()));
        // 经 SSH 隧道的远端节点、非回环地址：分身目录不在本机，不许当成本机的去读写
        let tunneled = ProfileConfig {
            ssh_tunnel: Some("ssh -N -L 18642:127.0.0.1:8642 user@remote-host".to_string()),
            ..direct.clone()
        };
        let err = ensure_local_gateway(&tunneled).unwrap_err();
        assert!(err.contains("只有本机直连的网关"), "{err}");
        let remote = ProfileConfig {
            base_url: "https://hermes.example.com".to_string(),
            ..direct.clone()
        };
        assert!(ensure_local_gateway(&remote).is_err());
    }

    #[tokio::test]
    async fn invalid_bot_id_is_rejected_before_touching_the_node() {
        // 节点端口上没有人监听：真去确认隧道的话要等满探测窗口才报错，
        // 而不合法的代号不该走到那一步
        let closed = crate::test_support::unique_port();
        let base_url = format!("http://127.0.0.1:{closed}");
        let dir = TempDir::new("bot-id");
        let marker = dir.0.join("started.log");
        let ssh_tunnel = format!("ssh -N -L {closed}:127.0.0.1:8642 user@remote-host");
        let state = app_state(Some(ssh_tunnel), &base_url, fake_ssh(&dir, &marker));

        let started = std::time::Instant::now();
        let err = submit_approval(&state, "run_abc", Some("ap_1"), "once", Some("../coder")).await.unwrap_err();
        assert!(err.starts_with("分身代号"), "{err}");
        assert!(started.elapsed() < Duration::from_secs(2), "{:?}", started.elapsed());
        assert!(!marker.exists());
    }
}

fn new_http_client() -> reqwest::Client {
    reqwest::Client::builder()
        // 307/308 也可能重放 POST 或把请求转给别的节点。
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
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
            config_loader: Arc::new(config::load_or_init_config),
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
            reasoning_options,
            list_bot_sessions,
            fetch_sessions_page,
            create_bot_session,
            load_remote_session,
            fork_session,
            delete_session_remote,
            fetch_jobs,
            create_cron_job,
            control_cron_job,
            fetch_bots_workspace,
            ensure_bot_chat,
            get_bot_soul,
            create_bot,
            update_bot,
            delete_bot,
            enable_multiplex_config,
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
                    Some(window_vibrancy::NSVisualEffectState::Inactive),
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
