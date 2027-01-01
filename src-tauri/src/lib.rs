//! Dermes 桌面客户端的后端入口：注册 Tauri Commands、挂载毛玻璃、管理流与 SSH 隧道的生命周期。
pub mod bots;
pub mod config;
mod delegation;
mod diagnostics;
mod onboarding;
mod archive;
mod artifacts;
pub mod hermes;
mod keychain;
pub mod management;
mod native_events;
mod native_gateway;
mod rollback;
mod skills;
mod providers;
mod memories;
mod transport;
mod updater;
mod window_state;
mod thread_store;
mod workspace_refs;
pub mod tunnel;
use transport::{BackendTransport, ConnectionStatus, NodeRoute, TransportRouter};

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use tauri::ipc::Channel;
use tauri::{Manager, RunEvent, State};
use tokio::sync::Mutex;

use crate::config::{AppConfig, BootstrapState, ProfileConfig};
use crate::keychain::KeychainManager;
use crate::hermes::{ApiFailure, SendMessagePayload, StreamEvent};
use crate::management::{CronJobItem, WorkspaceCatalog};
use crate::tunnel::TunnelManager;

/// 一条正在进行的响应流。run_id 由流任务在服务端受理后填入，
/// 按 Esc 时据此去停掉远端的任务，插话也靠它找到是哪一个 run。
pub struct ActiveStreamEntry {
    pub abort_handle: tokio::task::AbortHandle,
    pub run_id: Arc<Mutex<Option<String>>>,
    backend: Arc<tokio::sync::OnceCell<BackendTransport>>,
}

pub struct AppState {
    config: Mutex<AppConfig>,
    tunnel: Mutex<TunnelManager>,
    gateway: native_gateway::GatewayRuntime,
    http_client: reqwest::Client,
    active_streams: Mutex<HashMap<String, ActiveStreamEntry>>,
    /// 按节点缓存握手决议与能力。
    capabilities: Mutex<HashMap<String, Arc<NodeRoute>>>,
    /// 从磁盘读最新的 `config.toml`，并填好存在钥匙串里的密钥。所有读取都走这里，
    /// 同一份配置每次读出来都一样，连接缓存才不会被反复清掉。测试换成不碰真实配置的实现。
    config_loader: Arc<dyn Fn() -> Result<AppConfig, String> + Send + Sync>,
}

/// 每次调用都从磁盘读最新的 `config.toml`。用户在外部改了密钥、隧道或新增节点，
/// 切回窗口后的下一次调用就要生效，所以这里不再信任内存里的旧配置。
async fn active_profile(state: &AppState) -> Result<ProfileConfig, String> {
    let fresh = replace_config(state, || (state.config_loader)()).await?;
    let profile = fresh
        .profiles
        .iter()
        .find(|profile| profile.id == fresh.active_profile)
        .cloned()
        .ok_or_else(|| "config.toml 中至少需要配置一个 [[profiles]]".to_string())?;
    Ok(profile)
}

async fn backend(
    state: &AppState,
    expected: Option<&str>,
    bot: Option<&str>,
) -> Result<BackendTransport, String> {
    let profile = active_profile(state).await?;
    if expected.is_some_and(|id| profile.id != id) {
        return Err("节点已切换，请重新打开会话".into());
    }
    TransportRouter(state).backend(&profile, bot).await
}

/// 只有本机直连的网关才能直接读写分身目录：远端节点读不到那边的文件。
fn ensure_local_gateway(profile: &ProfileConfig) -> Result<(), String> {
    if bots::is_direct_local_profile(profile) {
        return Ok(());
    }
    Err(
        "只有本机直连的网关支持管理本机的专家分身，远端节点请在服务器上用 hermes profile 管理"
            .to_string(),
    )
}

async fn local_gateway(state: &AppState, expected: &str) -> Result<BackendTransport, String> {
    let profile = active_profile(state).await?;
    if profile.id != expected {
        return Err("节点已切换，请重新打开分身目录".into());
    }
    ensure_local_gateway(&profile)?;
    TransportRouter(state).backend(&profile, None).await
}

/// 技能、模型、服务端会话三份目录一次取齐。
/// 这些接口在旧版或受限反代上可能不存在，取不到就给空列表，不往上抛错。
#[tauri::command]
async fn fetch_workspace_catalog(
    profile_id: String,
    include_sessions: Option<bool>,
    bot_id: Option<String>,
    state: State<'_, Arc<AppState>>,
) -> Result<WorkspaceCatalog, String> {
    let profile = active_profile(&state).await?;
    if profile.id != profile_id { return Err("节点已切换，请刷新".into()); }
    let route = TransportRouter(&state).backend(&profile, bot_id.as_deref()).await?;
    let mut catalog = route.catalog(include_sessions.unwrap_or(true)).await?;
    providers::merge_catalog(&mut catalog, &profile, bot_id.as_deref().unwrap_or("default"));
    Ok(catalog)
}

#[tauri::command]
async fn fetch_sessions_page(
    profile_id: String,
    bot_id: Option<String>,
    limit: u32,
    offset: u32,
    cursor: Option<String>,
    state: State<'_, Arc<AppState>>,
) -> Result<management::SessionsPageResult, native_gateway::SessionFailure> {
    let bot = bot_id.as_deref().unwrap_or("default");
    let route = backend(&state, Some(&profile_id), Some(bot)).await?;
    route.sessions(limit, offset, cursor.as_deref()).await
}

#[tauri::command]
async fn list_bot_sessions(
    profile_id: String,
    bot_id: String,
    offset: u64,
    state: State<'_, Arc<AppState>>,
) -> Result<management::SessionPage, String> {
    let route = backend(&state, Some(&profile_id), Some(&bot_id)).await?;
    route.page(offset).await
}

#[tauri::command]
async fn create_bot_session(
    profile_id: String,
    bot_id: String,
    state: State<'_, Arc<AppState>>,
) -> Result<String, String> {
    let route = backend(&state, Some(&profile_id), Some(&bot_id)).await?;
    route.create().await
}

#[tauri::command]
async fn load_remote_session(
    prefetch: Option<bool>,
    session_id: String,
    profile_id: String,
    bot_id: String,
    state: State<'_, Arc<AppState>>,
) -> Result<native_gateway::LoadedSessionDetail, native_gateway::SessionFailure> {
    let route = backend(&state, Some(&profile_id), Some(&bot_id)).await?;
    if prefetch == Some(true) {
        return route.preview_messages(session_id.trim()).await;
    }
    route.messages(session_id.trim()).await
}

#[tauri::command]
async fn resolve_unknown_session_turn(
    profile_id: String,
    bot_id: Option<String>,
    session_id: String,
    admission_id: String,
    execution_generation: i64,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    backend(&state, Some(&profile_id), bot_id.as_deref())
        .await?
        .resolve_unknown(&session_id, &admission_id, execution_generation)
        .await
}

async fn bound_session(state: &AppState, profile_id: &str, bot: &str) -> Result<(ProfileConfig, BackendTransport), String> {
    let profile = active_profile(state).await?;
    if profile.id != profile_id || bot.trim() != bot || bot.is_empty() {
        return Err("节点或分身已变化".into());
    }
    let gateway = TransportRouter(state).bound_gateway(&profile, bot).await?;
    Ok((profile, BackendTransport::Gateway(gateway)))
}

#[tauri::command]
async fn fetch_context_breakdown(
    profile_id: String, bot_id: String, session_id: String, state: State<'_, Arc<AppState>>,
) -> Result<Option<native_gateway::context::Breakdown>, String> {
    let (_, route) = bound_session(&state, &profile_id, &bot_id).await?;
    route.context(&session_id).await
}

#[tauri::command]
async fn switch_session_model(
    profile_id: String, bot_id: String, session_id: String, request_id: String,
    model: Option<String>, provider: Option<String>, state: State<'_, Arc<AppState>>,
) -> Result<serde_json::Value, String> {
    let _turn = state.gateway.turns.try_write().map_err(|_| "请等待当前操作结束")?;
    if !state.active_streams.lock().await.is_empty() {
        return Err("请等待当前回答结束".into());
    }
    let (profile, route) = bound_session(&state, &profile_id, &bot_id).await?;
    let BackendTransport::Gateway(gateway) = route else {
        return Err("当前连接不支持会话模型切换".into());
    };
    gateway.switch_model(&session_id, &request_id, model.as_deref(), provider.as_deref(), || {
        (state.config_loader)().is_ok_and(|config| {
            config.active_profile == profile_id
                && config.profiles.iter().find(|p| p.id == profile_id) == Some(&profile)
        })
    }).await
}

#[tauri::command]
async fn compact_bot_session(
    profile_id: String,
    bot_id: Option<String>,
    session_id: String,
    request_id: String,
    state: State<'_, Arc<AppState>>,
) -> Result<String, String> {
    let _turn = state.gateway.turns.try_write().map_err(|_| "正在处理其他操作，不能压缩")?;
    if !state.active_streams.lock().await.is_empty() {
        return Err("请等待当前回答结束".into());
    }
    let (profile, route) = bound_session(&state, &profile_id, bot_id.as_deref().ok_or("缺少分身")?).await?;
    route.compact(&session_id, &request_id, || {
        (state.config_loader)().is_ok_and(|config| {
            config.active_profile == profile_id
                && config.profiles.iter().find(|p| p.id == profile_id) == Some(&profile)
        })
    }).await
}

#[tauri::command]
async fn respond_pending_approval(
    profile_id: String,
    bot_id: String,
    session_id: String,
    approval_id: String,
    execution_generation: i64,
    choice: String,
    include: Option<Vec<i64>>,
    state: State<'_, Arc<AppState>>,
) -> Result<hermes::ApprovalAck, String> {
    validate_choice(&choice)?;
    backend(&state, Some(&profile_id), Some(&bot_id))
        .await?
        .recover_approval(&session_id, &approval_id, execution_generation, &choice, include.as_deref())
        .await
}

#[tauri::command]
async fn respond_pending_clarify(
    profile_id: String,
    bot_id: String,
    session_id: String,
    prompt_id: String,
    execution_generation: i64,
    answer: String,
    state: State<'_, Arc<AppState>>,
) -> Result<hermes::ApprovalAck, String> {
    backend(&state, Some(&profile_id), Some(&bot_id))
        .await?
        .recover_clarify(&session_id, &prompt_id, execution_generation, &answer)
        .await
}

#[tauri::command]
async fn fork_session(
    profile_id: String,
    session_id: String,
    title: Option<String>,
    bot_id: Option<String>,
    state: State<'_, Arc<AppState>>,
) -> Result<Option<String>, String> {
    let route = backend(&state, Some(&profile_id), bot_id.as_deref()).await?;
    route
        .fork(
            session_id.trim(),
            title
                .as_deref()
                .map(str::trim)
                .filter(|title| !title.is_empty()),
        )
        .await
}

#[tauri::command]
async fn delete_session_remote(
    profile_id: String,
    session_id: String,
    bot_id: Option<String>,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    backend(&state, Some(&profile_id), bot_id.as_deref())
        .await?
        .delete(session_id.trim())
        .await
}

#[tauri::command]
async fn fetch_inbox(
    profile_id: String, bot_id: String, state: State<'_, Arc<AppState>>,
) -> Result<Option<Vec<serde_json::Value>>, String> {
    let route = backend(&state, Some(&profile_id), Some(&bot_id)).await?;
    match route {
        BackendTransport::Gateway(g) => g.inbox().await,
        BackendTransport::Api(_) => Ok(None),
    }
}

#[tauri::command]
async fn read_inbox(
    profile_id: String, bot_id: String, session_id: String, state: State<'_, Arc<AppState>>,
) -> Result<bool, String> {
    let route = backend(&state, Some(&profile_id), Some(&bot_id)).await?;
    match route {
        BackendTransport::Gateway(g) => g.read_inbox(&session_id).await,
        BackendTransport::Api(_) => Ok(false),
    }
}

// 定时任务按分身各存各的：带上 `bot_id` 就落在那个分身自己的任务表里，不带就是 default 的。
#[tauri::command]
async fn fetch_jobs(
    profile_id: String,
    bot_id: Option<String>,
    expected_transport: Option<String>,
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<CronJobItem>, String> {
    let route = backend(&state, Some(&profile_id), bot_id.as_deref()).await?;
    route.require_engine(expected_transport.as_deref())?;
    route.jobs().await
}

#[tauri::command]
async fn create_cron_job(
    profile_id: String,
    name: String,
    schedule: String,
    prompt: String,
    deliver: Option<String>,
    bot_id: Option<String>,
    expected_transport: Option<String>,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    let route = backend(&state, Some(&profile_id), bot_id.as_deref()).await?;
    route.require_engine(expected_transport.as_deref())?;
    if !matches!(deliver.as_deref(), None | Some("local" | "inbox" | "bot-chat")) {
        return Err("invalid_jobs".into());
    }
    route.create_job(name, schedule, prompt, deliver.as_deref()).await
}

#[tauri::command]
async fn control_cron_job(
    profile_id: String,
    job_id: String,
    action: String,
    bot_id: Option<String>,
    expected_transport: Option<String>,
    state: State<'_, Arc<AppState>>,
) -> Result<&'static str, String> {
    let route = backend(&state, Some(&profile_id), bot_id.as_deref()).await?;
    route.require_engine(expected_transport.as_deref())?;
    route.control_job(job_id.trim(), action.trim()).await
}

#[tauri::command]
async fn fetch_agent_memory(
    profile_id: String,
    base_url: String,
    is_local: bool,
    ssh_target: Option<String>,
    bot_id: String,
    kind: String,
    state: State<'_, Arc<AppState>>,
) -> Result<memories::AgentMemoryState, String> {
    memories::filename(&kind)?;
    let profile = active_profile(&state).await?;
    if profile.id != profile_id || profile.base_url != base_url
        || is_local != bots::is_direct_local_profile(&profile)
    {
        return Err("节点已变化，请重新打开档案台".into());
    }
    if is_local {
        let file = memories::read_local_memory_in(&bots::hermes_home_dir(), &bot_id, &kind)?;
        return Ok(memories::local(&bot_id, file));
    }
    if let Some(ssh_cmd) = profile.ssh_tunnel.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if ssh_target
            .as_deref()
            .filter(|t| !t.is_empty())
            .is_some_and(|expected| profile.workspace_ssh_target().as_deref() != Some(expected))
        {
            return Err("节点 SSH 配置已变化，请重新打开档案台".into());
        }
        let ssh = state.tunnel.lock().await.gateway_ssh(ssh_cmd)?;
        return memories::read_ssh_memory(&ssh, &bot_id, &kind).await;
    }
    let gateway = TransportRouter(&state).known_gateway(&profile).await;
    memories::unavailable(&bot_id, gateway)
}

#[tauri::command]
async fn save_agent_memory(
    profile_id: String,
    base_url: String,
    ssh_target: Option<String>,
    bot_id: String,
    kind: String,
    content: String,
    expected_revision: String,
    state: State<'_, Arc<AppState>>,
) -> Result<memories::MemoryFile, String> {
    let profile = active_profile(&state).await?;
    if profile.id != profile_id || profile.base_url != base_url {
        return Err("节点已变化，请重新打开档案台".into());
    }
    if bots::is_direct_local_profile(&profile) {
        return memories::save_local_memory_file_in(
            &bots::hermes_home_dir(), &bot_id, &kind, &content, &expected_revision,
        );
    }
    if let Some(ssh_cmd) = profile.ssh_tunnel.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if ssh_target
            .as_deref()
            .filter(|t| !t.is_empty())
            .is_some_and(|expected| profile.workspace_ssh_target().as_deref() != Some(expected))
        {
            return Err("节点 SSH 配置已变化，请重新打开档案台".into());
        }
        let ssh = state.tunnel.lock().await.gateway_ssh(ssh_cmd)?;
        return memories::save_ssh_memory(&ssh, &bot_id, &kind, &content, &expected_revision).await;
    }
    Err("仅允许本机直连或已配置 SSH 的节点管理记忆，请重新打开档案台".into())
}

/// 当前节点的专家分身目录与多路复用状态。
#[tauri::command]
async fn fetch_bots_workspace(
    profile_id: String,
    excluded: Option<Vec<String>>,
    state: State<'_, Arc<AppState>>,
) -> Result<bots::BotsWorkspaceState, String> {
    let mut workspace = backend(&state, Some(&profile_id), None)
        .await?
        .bots(&excluded.unwrap_or_default())
        .await?;
    if workspace.is_local_gateway {
        if let Some(default) = workspace.bots.iter_mut().find(|bot| bot.is_default) {
            bots::apply_default_identity(&bots::hermes_home_dir(), default);
        }
    }
    Ok(workspace)
}

/// 把分身的永久主对话绑到服务端上标题为 "Bot Chat" 的会话，返回会话 id。
#[tauri::command]
async fn ensure_bot_chat(
    profile_id: String,
    bot_id: String,
    state: State<'_, Arc<AppState>>,
) -> Result<String, String> {
    let route = backend(&state, Some(&profile_id), Some(&bot_id)).await?;
    route.ensure_chat().await
}

#[tauri::command]
async fn get_bot_soul(
    profile_id: String,
    bot_id: String,
    state: State<'_, Arc<AppState>>,
) -> Result<String, String> {
    local_gateway(&state, &profile_id).await?;
    bots::read_local_bot_soul_in(&bots::hermes_home_dir(), &bot_id)
}

#[tauri::command]
async fn create_bot(
    profile_id: String,
    input: bots::CreateBotInput,
    state: State<'_, Arc<AppState>>,
) -> Result<bots::BotSummary, String> {
    let profile = local_gateway(&state, &profile_id).await?;
    let created = bots::create_local_bot(&bots::hermes_home_dir(), input).await?;
    // 分身建好后，运行中的网关要花一点时间接管它；等一小会儿，界面刷新时多半已经能路由
    profile.wait_until_served(&created.id).await;
    Ok(created)
}

#[tauri::command]
async fn update_bot(
    profile_id: String,
    input: bots::UpdateBotInput,
    edit_default: Option<bool>,
    state: State<'_, Arc<AppState>>,
) -> Result<bots::BotSummary, String> {
    local_gateway(&state, &profile_id).await?;
    if edit_default == Some(true) && input.id == "default" {
        return bots::write_default_identity(&bots::hermes_home_dir(), &input);
    }
    bots::write_bot_files_in(&bots::hermes_home_dir(), &input)
}

#[tauri::command]
async fn delete_bot(
    profile_id: String,
    bot_id: String,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    local_gateway(&state, &profile_id).await?;
    bots::delete_local_bot(&bots::hermes_home_dir(), &bot_id).await
}

/// 在本机 `~/.hermes/config.yaml` 里写入 `gateway.multiplex_profiles: true`。返回这次有没有改动。
#[tauri::command]
async fn enable_multiplex_config(
    profile_id: String,
    state: State<'_, Arc<AppState>>,
) -> Result<bool, String> {
    local_gateway(&state, &profile_id).await?;
    bots::enable_local_multiplex_in(&bots::hermes_home_dir())
}

async fn workspace_backend(
    state: &AppState,
    profile_id: &str,
    bot_id: Option<&str>,
    expected_transport: &str,
    ssh_target: Option<&str>,
) -> Result<BackendTransport, String> {
    let profile = active_profile(state).await?;
    let permitted = match ssh_target {
        Some(target) => {
            expected_transport == "gateway"
                && profile.workspace_ssh_target().as_deref() == Some(target)
        }
        None => bots::is_direct_local_profile(&profile),
    };
    if profile.id != profile_id || !permitted {
        return Err("工作区节点已切换或远端连接方式不受支持，请重新连接".into());
    }
    let route = TransportRouter(state).backend(&profile, bot_id).await?;
    route.require_engine(Some(expected_transport))?;
    Ok(route)
}

#[tauri::command]
async fn complete_workspace_path(
    state: State<'_, Arc<AppState>>,
    profile_id: String,
    bot_id: Option<String>,
    expected_transport: String,
    session_id: Option<String>,
    working_dir: String,
    query: String,
    ssh_target: Option<String>,
) -> Result<Vec<workspace_refs::WorkspacePathCandidate>, String> {
    workspace_backend(
        &state,
        &profile_id,
        bot_id.as_deref(),
        &expected_transport,
        ssh_target.as_deref(),
    )
    .await?
    .complete_workspace(session_id.as_deref(), &working_dir, query)
    .await
}

// Resolve on the SSH host. Before admission only a verified directory is
// returned to the UI, never the referenced bytes.
#[tauri::command]
async fn prepare_ssh_workspace(
    state: State<'_, Arc<AppState>>,
    profile_id: String,
    bot_id: Option<String>,
    session_id: Option<String>,
    working_dir: String,
    ssh_target: String,
) -> Result<String, String> {
    let route = workspace_backend(
        &state,
        &profile_id,
        bot_id.as_deref(),
        "gateway",
        Some(&ssh_target),
    )
    .await?;
    let BackendTransport::Gateway(native) = route else {
        return Err("远端工作区需要 SSH 网关".into());
    };
    native
        .verify_remote_dir(session_id.as_deref(), &working_dir, "")
        .await
}

#[tauri::command]
async fn expand_local_context_refs(
    state: State<'_, Arc<AppState>>,
    profile_id: String,
    bot_id: Option<String>,
    expected_transport: String,
    session_id: Option<String>,
    working_dir: String,
    file_paths: Vec<String>,
    include_git_diff: bool,
) -> Result<workspace_refs::ExpandedRefsBlock, String> {
    let route = workspace_backend(
        &state,
        &profile_id,
        bot_id.as_deref(),
        &expected_transport,
        None,
    )
    .await?;
    if let (BackendTransport::Gateway(native), Some(id)) = (&route, session_id) {
        native.workspace_cwd(&id).await?;
    }
    workspace_refs::expand_workspace_references(
        workspace_refs::canonical_root(&working_dir)?,
        file_paths,
        include_git_diff,
    )
    .await
}

#[cfg(any(target_os = "macos", test))]
fn parse_apple_languages(output: &str) -> Option<String> {
    output
        .split(['(', ')', ',', '"'])
        .map(str::trim)
        .find(|s| !s.is_empty())
        .map(str::to_owned)
}

fn resolve_locale_from_env(mut get: impl FnMut(&str) -> Option<String>) -> Option<String> {
    ["LC_ALL", "LC_MESSAGES", "LANG"].iter().find_map(|key| {
        get(key).filter(|s| !s.is_empty() && s != "C" && s != "POSIX")
    })
}

fn system_locale() -> Option<String> {
    static CACHED: std::sync::OnceLock<Option<String>> = std::sync::OnceLock::new();
    CACHED
        .get_or_init(|| {
            #[cfg(target_os = "macos")]
            if let Ok(output) = std::process::Command::new("/usr/bin/defaults")
                .args(["read", "-g", "AppleLanguages"])
                .stdin(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .output()
            {
                if output.status.success() {
                    if let Some(lang) = parse_apple_languages(&String::from_utf8_lossy(&output.stdout)) {
                        return Some(lang);
                    }
                }
            }
            resolve_locale_from_env(|key| std::env::var(key).ok())
        })
        .clone()
}

fn bootstrap(config: &AppConfig) -> BootstrapState {
    BootstrapState {
        profiles: config.profiles.iter().map(ProfileConfig::to_public).collect(),
        active_profile_id: config.active_profile.clone(),
        config_path: config::config_file_path().display().to_string(),
        system_locale: system_locale(),
    }
}

async fn replace_config(state: &AppState, load: impl FnOnce() -> Result<AppConfig, String>) -> Result<AppConfig, String> {
    let mut current = state.config.lock().await;
    let next = load()?;
    state.capabilities.lock().await.retain(|_, node| next.profiles.iter().any(|p| node.matches(p)));
    *current = next.clone();
    Ok(next)
}

async fn change_config(state: &AppState, edit: impl FnOnce() -> Result<AppConfig, String>) -> Result<AppConfig, String> {
    // send_turn holds this read lock from before loading the profile to cleanup.
    let _turn = state.gateway.turns.try_write().map_err(|_| "请等待当前对话结束后再修改节点")?;
    if !state.active_streams.lock().await.is_empty() {
        return Err("请等待当前对话流结束后再修改节点配置".into());
    }
    replace_config(state, edit).await
}

#[tauri::command]
async fn get_bootstrap_state(state: State<'_, Arc<AppState>>) -> Result<BootstrapState, String> {
    Ok(bootstrap(&replace_config(&state, || (state.config_loader)()).await?))
}

#[tauri::command]
async fn upsert_profile_config(
    input: config::UpsertProfileInput,
    state: State<'_, Arc<AppState>>,
    keychain: State<'_, Arc<KeychainManager>>,
) -> Result<BootstrapState, String> {
    let next = save_node(&state, &keychain, &config::config_file_path(), input).await?;
    Ok(bootstrap(&next))
}

async fn save_node(
    state: &AppState,
    keychain: &KeychainManager,
    path: &std::path::Path,
    input: config::UpsertProfileInput,
) -> Result<AppConfig, String> {
    change_config(state, || {
        let id = input.id().to_owned();
        let saved = config::upsert_profile_at(path, input, keychain)?;
        Ok(keychain.fill(saved, Some(&id)))
    })
    .await
}

async fn activate_node(
    state: &AppState,
    keychain: &KeychainManager,
    path: &std::path::Path,
    id: &str,
) -> Result<AppConfig, String> {
    change_config(state, || {
        let saved = config::save_active_profile_at(path, id)?;
        // 用户点选了这个节点，之前被拒绝过的也可以再问一次
        keychain.retry(id);
        Ok(keychain.fill(saved, None))
    })
    .await
}

#[tauri::command]
async fn delete_profile_config(
    profile_id: String,
    state: State<'_, Arc<AppState>>,
    keychain: State<'_, Arc<KeychainManager>>,
) -> Result<BootstrapState, String> {
    let next = change_config(&state, || {
        config::delete_profile_at(&config::config_file_path(), &profile_id, &keychain)
            .map(|saved| keychain.fill(saved, None))
    })
    .await?;
    Ok(bootstrap(&next))
}

// Call from async commands so Tokio can register and reap the child.
fn spawn_macos_open(args: impl IntoIterator<Item = std::ffi::OsString>) -> Result<(), String> {
    use std::process::Stdio;
    let mut child = tokio::process::Command::new("/usr/bin/open")
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn(async move {
        let _ = child.wait().await;
    });
    Ok(())
}

#[tauri::command]
async fn reveal_hermes_home_in_finder(state: State<'_, Arc<AppState>>) -> Result<(), String> {
    ensure_local_gateway(&active_profile(&state).await?)?;
    spawn_macos_open([bots::hermes_home_dir().into_os_string()])
        .map_err(|_| "无法打开 Hermes 目录".to_owned())
}

#[cfg(target_os = "macos")]
pub(crate) fn localized_menu_label(id: &str, locale: &str) -> Option<String> {
    let index = match locale {
        "ja" => 2,
        "en" => 1,
        _ => 0,
    };
    let labels = match id {
        "dermes-settings" => ["偏好设置…", "Settings…", "環境設定…"],
        "dermes-config" => ["编辑 config.toml…", "Edit config.toml…", "config.toml を編集…"],
        "dermes-compute" => ["算力透镜", "Model & Reasoning", "モデルと推論"],
        "dermes-shortcuts" => ["快捷键速查", "Keyboard Shortcuts", "ショートカット一覧"],
        "dermes-nav-back" => ["后退", "Back", "戻る"],
        "dermes-nav-forward" => ["前进", "Forward", "進む"],
        "dermes-minimize" => ["最小化", "Minimize", "最小化"],
        "dermes-key-B" => ["切换侧栏", "Toggle Sidebar", "サイドバー切替"],
        "dermes-key-I" => ["智能体档案台", "Agent Inspector", "エージェント管理台"],
        "dermes-key-F" => ["查找…", "Find…", "検索…"],
        "dermes-key-N" => ["新建对话", "New Chat", "新規チャット"],
        "dermes-key-Shift+N" => ["新建默认 Hermes 对话", "New Hermes Chat", "新規 Hermes チャット"],
        "dermes-key-Shift+E" => ["导出当前对话为 Markdown", "Export Markdown", "Markdown で書き出す"],
        _ => {
            let n = id.strip_prefix("dermes-key-")?;
            return matches!(n.as_bytes(), [b'1'..=b'9'])
                .then(|| format!("{} {n}", ["身份空间", "Space", "スペース"][index]));
        }
    };
    Some(labels[index].to_owned())
}

#[tauri::command]
fn sync_native_preferences(app: tauri::AppHandle, theme: Option<String>, locale: String) -> tauri::Result<()> {
    if let Some(window) = app.get_webview_window("main") {
        window.set_theme(match theme.as_deref() {
            Some("light") => Some(tauri::Theme::Light),
            Some("dark") => Some(tauri::Theme::Dark),
            _ => None,
        })?;
    }
    #[cfg(target_os = "macos")]
    if let Some(menu) = app.menu() {
        for parent in menu.items()? {
            let Some(sub) = parent.as_submenu() else { continue };
            for child in sub.items()? {
                let Some(item) = child.as_menuitem() else { continue };
                if let Some(label) = localized_menu_label(item.id().as_ref(), &locale) {
                    item.set_text(label)?;
                }
            }
        }
    }
    Ok(())
}

#[tauri::command]
async fn check_health(state: State<'_, Arc<AppState>>) -> Result<ConnectionStatus, String> {
    let profile = active_profile(&state).await?;
    Ok(TransportRouter(&state).health(&profile).await)
}

#[tauri::command]
async fn switch_profile(
    profile_id: String,
    state: State<'_, Arc<AppState>>,
    keychain: State<'_, Arc<KeychainManager>>,
) -> Result<ConnectionStatus, String> {
    let config = activate_node(&state, &keychain, &config::config_file_path(), &profile_id).await?;
    let profile = config
        .profiles
        .iter()
        .find(|profile| profile.id == config.active_profile)
        .cloned()
        .ok_or_else(|| "config.toml 中至少需要配置一个 [[profiles]]".to_string())?;
    Ok(TransportRouter(&state).health(&profile).await)
}

#[tauri::command]
async fn send_message(
    state: State<'_, Arc<AppState>>,
    profile_id: String,
    payload: SendMessagePayload,
    on_event: Channel<StreamEvent>,
    expected_transport: Option<String>,
) -> Result<(), ApiFailure> {
    send_turn(
        state.inner().clone(),
        profile_id,
        payload,
        on_event,
        expected_transport,
    )
    .await
}

async fn send_turn(
    app: Arc<AppState>,
    profile_id: String,
    payload: SendMessagePayload,
    on_event: Channel<StreamEvent>,
    expected_transport: Option<String>,
) -> Result<(), ApiFailure> {
    let _turn = app.gateway.turns.try_read().map_err(|_| "正在恢复，未发送消息".to_string())?;
    let profile = active_profile(&app).await?;
    if profile.id != profile_id {
        return Err("节点已切换，消息没有发出".to_string().into());
    }
    if let Some(refs) = &payload.ssh_refs {
        if expected_transport.as_deref() != Some("gateway")
            || profile.workspace_ssh_target().as_ref() != Some(&refs.target)
            || !payload.working_dir.as_deref().is_some_and(|s| s.starts_with('/') && s.len() > 1)
            || payload.workspace_context.is_some()
        {
            return Err("SSH 工作区或节点已变化，消息没有发出".to_owned().into());
        }
    }
    if payload.workspace_context.is_some() && (!bots::is_direct_local_profile(&profile) || payload.working_dir.is_none()) {
        return Err("当前节点不能安全接收本机工作区引用".to_owned().into());
    }
    let request_id = payload.request_id.clone();
    bots::validate_bot_id(payload.bot_id.as_deref().unwrap_or("default"))?;
    let run_id = Arc::new(Mutex::new(None));
    let route = Arc::new(tokio::sync::OnceCell::new());

    // 加锁后再启动，既能在握手期取消，也不会让同名请求覆盖活动轮次。
    let mut streams = app.active_streams.lock().await;
    if streams.contains_key(&request_id) {
        return Err("该请求正在执行".to_string().into());
    }
    let handle = tokio::spawn({
        let app = app.clone();
        let route = route.clone();
        let run_id = run_id.clone();
        async move {
            let transport = route
                .get_or_try_init(|| async {
                    TransportRouter(&app)
                        .backend(&profile, payload.bot_id.as_deref())
                        .await
                })
                .await?;
            transport.require_engine(expected_transport.as_deref())?;
            transport.execute(payload, run_id, on_event).await
        }
    });
    streams.insert(
        request_id.clone(),
        ActiveStreamEntry {
            abort_handle: handle.abort_handle(),
            run_id,
            backend: route.clone(),
        },
    );
    drop(streams);
    let result = handle.await;
    app.active_streams
        .lock()
        .await
        .retain(|_, e| !Arc::ptr_eq(&e.backend, &route));

    match result {
        Ok(inner) => inner,
        // 用户按 Esc 取消：abort 之后的 JoinError 不算失败
        Err(err) if err.is_cancelled() => Ok(()),
        Err(err) => Err(format!("响应流任务异常结束: {}", err).into()),
    }
}

#[tauri::command]
async fn cancel_stream(request_id: String, state: State<'_, Arc<AppState>>) -> Result<hermes::CancelAck, String> {
    cancel_turn(&state, &request_id).await
}

async fn cancel_turn(state: &AppState, request_id: &str) -> Result<hermes::CancelAck, String> {
    let _turn = state.gateway.turns.try_read().map_err(|_| "正在恢复，不能中止")?;
    // 从表内只领取一次停止权。提交中的轮次（WS prompt.submit 或 HTTP POST /v1/runs）先等回执写入控制柄，再精确停止。
    let Some(entry) = state.active_streams.lock().await.remove(request_id) else {
        return Ok(hermes::CancelAck::default());
    };
    let run = entry.run_id.lock().await;
    entry.abort_handle.abort();
    let backend = entry.backend.get().cloned();
    let Some(id) = run.clone() else {
        let local_only = matches!(backend, Some(BackendTransport::Api(_)));
        return Ok(hermes::CancelAck { local_only });
    };
    drop(run);
    let Some(route) = backend else {
        return Ok(hermes::CancelAck::default());
    };
    route.stop(&id).await?;
    Ok(hermes::CancelAck::default())
}

async fn active_turn(
    state: &AppState,
    request_id: &str,
) -> Result<(BackendTransport, String), String> {
    let (backend, run) = state
        .active_streams
        .lock()
        .await
        .get(request_id)
        .map(|e| (e.backend.get().cloned(), e.run_id.clone()))
        .ok_or_else(|| "当前没有正在运行的任务".to_string())?;
    let id = run
        .lock()
        .await
        .clone()
        .ok_or_else(|| "任务尚未建立插话通道".to_string())?;
    Ok((backend.ok_or_else(|| "任务尚未建连".to_string())?, id))
}

#[tauri::command]
async fn steer_stream(
    request_id: String,
    text: String,
    state: State<'_, Arc<AppState>>,
) -> Result<(), ApiFailure> {
    let (route, run) = active_turn(&state, &request_id).await?;
    route.steer(&run, text.trim()).await
}

#[tauri::command]
async fn respond_approval(
    request_id: String,
    run_id: String,
    approval_id: Option<String>,
    choice: String,
    include: Option<Vec<i64>>,
    state: State<'_, Arc<AppState>>,
) -> Result<hermes::ApprovalAck, String> {
    validate_choice(&choice)?;
    let (route, run) = active_turn(&state, &request_id).await?;
    if run != run_id {
        return Err("审批与当前任务不匹配".into());
    }
    route
        .approve(&state, &run, approval_id.as_deref(), &choice, include.as_deref())
        .await
}

#[tauri::command]
async fn respond_clarify(
    request_id: String,
    run_id: String,
    prompt_id: String,
    answer: String,
    state: State<'_, Arc<AppState>>,
) -> Result<hermes::ApprovalAck, String> {
    let (route, run) = active_turn(&state, &request_id).await?;
    if run != run_id {
        return Err("澄清请求与当前任务不匹配".into());
    }
    route.clarify(&state, &run, &prompt_id, &answer).await
}

fn validate_choice(choice: &str) -> Result<(), String> {
    if !matches!(choice, "once" | "session" | "always" | "deny") {
        return Err(format!("无效的审批决定: {choice}"));
    }
    Ok(())
}

#[tauri::command]
async fn open_config_in_editor() -> Result<(), String> {
    config::ensure_config_exists()?;
    spawn_macos_open(["-t".into(), config::config_file_path().into_os_string()])
        .map_err(|err| format!("无法打开 config.toml: {err}"))
}

/// 用系统默认浏览器打开回答里的外链。WKWebView 不会自己处理 `<a target="_blank">`，
/// 只放行 http/https，`file:`、`javascript:` 之类的协议一律拒绝。
#[tauri::command]
async fn open_external_url(url: String) -> Result<(), String> {
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err("仅支持 http/https 链接".into());
    }
    spawn_macos_open([url.into()]).map_err(|err| format!("无法打开链接: {err}"))
}

// 旧集成测试直接提供节点和分身，没有 Tauri 请求句柄。通过同一分发层建立它们的连接。
#[cfg(test)]
async fn session_profile(
    state: &AppState,
    profile_id: &str,
    bot: &str,
) -> Result<ProfileConfig, String> {
    Ok(backend(state, Some(profile_id), Some(bot))
        .await?
        .profile()
        .clone())
}

#[cfg(test)]
async fn fork_session_for(
    state: &AppState,
    id: &str,
    title: Option<&str>,
    bot: Option<&str>,
) -> Result<Option<String>, String> {
    backend(state, None, bot).await?.fork(id, title).await
}

#[cfg(test)]
async fn delete_session_for(state: &AppState, id: &str, bot: Option<&str>) -> Result<(), String> {
    backend(state, None, bot).await?.delete(id).await
}

#[cfg(test)]
async fn submit_approval(
    state: &AppState,
    run: &str,
    id: Option<&str>,
    choice: &str,
    bot: Option<&str>,
) -> Result<(), String> {
    validate_choice(choice)?;
    backend(state, None, bot)
        .await?
        .approve(state, run, id, choice, None)
        .await
        .map(|_| ())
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

    #[test]
    fn locale_prefers_first_apple_language_and_falls_back_in_env_order() {
        assert_eq!(parse_apple_languages(r#"("zh-Hans-CN", "ja-JP")"#).as_deref(), Some("zh-Hans-CN"));
        assert_eq!(parse_apple_languages("( en, ja )").as_deref(), Some("en"));
        assert_eq!(parse_apple_languages(" (  ) "), None);
        let resolve = |all: &str, messages: &str, lang: &str| {
            resolve_locale_from_env(|key| match key {
                "LC_ALL" => Some(all.into()),
                "LC_MESSAGES" => Some(messages.into()),
                "LANG" => Some(lang.into()),
                _ => None,
            })
        };
        assert_eq!(resolve("ja", "zh", "en").as_deref(), Some("ja"));
        assert_eq!(resolve("C", "zh", "en").as_deref(), Some("zh"));
        assert_eq!(resolve("", "POSIX", "en").as_deref(), Some("en"));
        assert_eq!(resolve("", "POSIX", "C"), None);
        assert_eq!(resolve_locale_from_env(|_| None), None);
    }

    #[tokio::test]
    async fn external_url_rejects_non_web_targets_before_launch() {
        for url in ["file:///tmp/example", "javascript:void(0)", "-a", ""] {
            assert_eq!(open_external_url(url.into()).await.unwrap_err(), "仅支持 http/https 链接");
        }
    }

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
                provider: None, reasoning_effort: None, reasoning_models: vec![], custom_models: vec![],
                bot_keys: Default::default(),
                credential_store: None, keychain_bots: vec![], credential_state: Default::default(),
                model: "hermes-agent".to_string(),
                ssh_tunnel,
                transport: Some("api".into()),
            }],
        };
        AppState {
            config: Mutex::new(config.clone()),
            gateway: Default::default(),
            tunnel: Mutex::new(TunnelManager::with_ssh_program(ssh_program)),
            http_client: new_http_client(),
            active_streams: Mutex::new(HashMap::new()),
            capabilities: Mutex::new(HashMap::new()),
            config_loader: Arc::new(move || Ok(config.clone())),
        }
    }

    #[tokio::test]
    async fn profile_changes_exclude_live_turns_and_evict_changed_routes() {
        let state = app_state(None, "http://127.0.0.1:8642", PathBuf::new());
        let profile = active_profile(&state).await.unwrap();
        TransportRouter(&state).known_gateway(&profile).await;
        assert_eq!(state.capabilities.lock().await.len(), 1);
        let turn = state.gateway.turns.read().await;
        assert!(change_config(&state, || panic!("write during admission")).await.is_err());
        drop(turn);
        let task = tokio::spawn(async {});
        state.active_streams.lock().await.insert("live".into(), ActiveStreamEntry {
            abort_handle: task.abort_handle(), run_id: Default::default(), backend: Default::default(),
        });
        assert!(change_config(&state, || panic!("write during stream")).await.is_err());
        state.active_streams.lock().await.clear();
        let mut next = (state.config_loader)().unwrap();
        next.profiles[0].api_key = "rotated".into();
        change_config(&state, || Ok(next)).await.unwrap();
        assert!(state.capabilities.lock().await.is_empty());
    }

    /// 用临时的 config.toml 和假钥匙串，按 `run()` 里的方式接好读取
    fn keychain_app(dir: &TempDir, nodes: &str) -> (AppState, crate::keychain::testing::FakeVault, Arc<KeychainManager>, PathBuf) {
        let path = dir.0.join("config.toml");
        std::fs::write(&path, format!("active_profile = \"one\"\n{nodes}")).unwrap();
        let vault = crate::keychain::testing::FakeVault::default();
        let keychain = Arc::new(vault.manager());
        let mut state = app_state(None, "http://127.0.0.1:9", PathBuf::new());
        let (loader, file) = (keychain.clone(), path.clone());
        state.config_loader = Arc::new(move || Ok(loader.fill(config::load_config_at(&file)?, None)));
        (state, vault, keychain, path)
    }

    fn node_toml(id: &str, port: u16, rest: &str) -> String {
        format!("[[profiles]]\nid = \"{id}\"\nname = \"{id}\"\nbase_url = \"http://127.0.0.1:{port}\"\ntransport = \"api\"\n{rest}\n")
    }

    fn turn(bot: &str) -> SendMessagePayload {
        serde_json::from_value(serde_json::json!({
            "requestId": format!("req-{bot}"), "sessionKey": "s", "botId": bot, "prompt": "hi"
        })).unwrap()
    }

    #[tokio::test]
    async fn file_nodes_never_touch_the_keychain() {
        let (port, seen) = spawn_hermes().await;
        let dir = TempDir::new("no-keychain");
        let keys = "api_key = \"one-key\"\n[profiles.bot_keys]\ncoder = \"coder-key\"";
        let nodes = node_toml("one", port, keys) + &node_toml("two", port, "api_key = \"two-key\"");
        let (state, vault, keychain, path) = keychain_app(&dir, &nodes);
        let state = Arc::new(state);
        let input = |value| serde_json::from_value::<config::UpsertProfileInput>(value).unwrap();
        let address = format!("http://127.0.0.1:{port}");

        // 启动、探活、切换分身、发消息、切换节点、增改删节点、导出前填充
        bootstrap(&replace_config(&state, || (state.config_loader)()).await.unwrap());
        for bot in ["default", "coder"] {
            let profile = active_profile(&state).await.unwrap();
            assert!(serde_json::to_value(TransportRouter(&state).health(&profile).await).unwrap()["ok"] == true);
            let _ = send_turn(state.clone(), "one".into(), turn(bot), Channel::new(|_| Ok(())), None).await;
        }
        activate_node(&state, &keychain, &path, "two").await.unwrap();
        save_node(&state, &keychain, &path, input(serde_json::json!({
            "isNew": false, "id": "two", "name": "Two", "baseUrl": address, "apiKey": "rotated"}))).await.unwrap();
        save_node(&state, &keychain, &path, input(serde_json::json!({
            "isNew": true, "id": "three", "name": "Three", "baseUrl": address, "credentialStore": "file"}))).await.unwrap();
        config::delete_profile_at(&path, "three", &keychain).unwrap();
        keychain.fill_for_redaction(&mut (state.config_loader)().unwrap().profiles).unwrap();

        assert!(seen.lock().unwrap().iter().any(|head| head.starts_with("POST /p/coder/")), "没有真的发消息");
        assert_eq!(vault.take_calls(), Vec::<String>::new());
    }

    #[tokio::test]
    async fn keychain_keys_authorize_requests_without_restarting_the_connection() {
        let (port, seen) = spawn_hermes().await;
        let dir = TempDir::new("keychain-requests");
        let nodes = node_toml("one", port, "api_key = \"\"\ncredential_store = \"keychain\"\nkeychain_bots = [\"coder\"]")
            + &node_toml("two", port, "api_key = \"two-key\"");
        let (state, vault, keychain, path) = keychain_app(&dir, &nodes);
        vault.insert("profile:one:api_key", "vault-node");
        vault.insert("profile:one:bot:coder", "vault-coder");
        let state = Arc::new(state);
        let before = std::fs::read_to_string(&path).unwrap();

        let profile = active_profile(&state).await.unwrap();
        TransportRouter(&state).health(&profile).await;
        let route = state.capabilities.lock().await["one"].clone();
        for bot in ["default", "coder"] {
            let _ = send_turn(state.clone(), "one".into(), turn(bot), Channel::new(|_| Ok(())), None).await;
        }
        let boot = bootstrap(&replace_config(&state, || (state.config_loader)()).await.unwrap());
        assert!(!serde_json::to_string(&boot).unwrap().contains("vault-"));
        assert!(Arc::ptr_eq(&route, &state.capabilities.lock().await["one"]), "连接缓存被丢弃了");
        assert_eq!(vault.take_calls().len(), 2);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), before);

        let heads = seen.lock().unwrap().join("\n").to_ascii_lowercase();
        assert!(heads.contains("bearer vault-node") && heads.contains("bearer vault-coder"), "{heads}");

        // 切走再切回来，仍是同一条连接，文件里也没有密钥
        activate_node(&state, &keychain, &path, "two").await.unwrap();
        activate_node(&state, &keychain, &path, "one").await.unwrap();
        assert!(Arc::ptr_eq(&route, &state.capabilities.lock().await["one"]));
        assert!(!std::fs::read_to_string(&path).unwrap().contains("vault-"));
        assert!(vault.take_calls().is_empty());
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
            provider: None, reasoning_effort: None, reasoning_models: vec![], custom_models: vec![],
            bot_keys: Default::default(),
            credential_store: None, keychain_bots: vec![], credential_state: Default::default(),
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

/// 原生菜单发给前端的动作，经 `dermes://menu-action` 事件送达。
/// 走类型化事件而不是往页面注入脚本，页面因此可以启用不含 `unsafe-eval` 的 CSP。
#[cfg(target_os = "macos")]
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct MenuAction {
    /// `shortcut`、`compute`、`settings` 或 `config`
    kind: &'static str,
    /// 只有 `shortcut` 带键名
    key: Option<String>,
    shift: bool,
}

/// 把菜单项 id 翻译成前端动作。不认识的 id 和名单外的按键返回 `None`。
#[cfg(target_os = "macos")]
fn menu_action(id: &str) -> Option<MenuAction> {
    let plain = |kind| Some(MenuAction { kind, key: None, shift: false });
    match id {
        "dermes-shortcuts" => Some(MenuAction { kind: "shortcut", key: Some("/".into()), shift: false }),
        "dermes-nav-back" => Some(MenuAction { kind: "shortcut", key: Some("[".into()), shift: false }),
        "dermes-nav-forward" => Some(MenuAction { kind: "shortcut", key: Some("]".into()), shift: false }),
        "dermes-compute" => plain("compute"),
        "dermes-settings" => plain("settings"),
        "dermes-config" => plain("config"),
        _ => {
            let raw = id.strip_prefix("dermes-key-")?;
            let (key, shift) = match raw.strip_prefix("Shift+") {
                Some(rest) => (rest, true),
                None => (raw, false),
            };
            matches!(
                key,
                "B" | "I" | "N" | "E" | "F" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9"
            )
            .then(|| MenuAction { kind: "shortcut", key: Some(key.to_owned()), shift })
        }
    }
}

#[cfg(all(test, target_os = "macos"))]
mod menu_action_tests {
    use super::{localized_menu_label, menu_action};
    use serde_json::{json, to_value};

    #[test]
    fn all_custom_menu_items_have_localized_labels() {
        let ids = [
            "dermes-settings", "dermes-config", "dermes-compute", "dermes-shortcuts",
            "dermes-nav-back", "dermes-nav-forward",
            "dermes-minimize", "dermes-key-B", "dermes-key-I", "dermes-key-F",
            "dermes-key-N", "dermes-key-Shift+N", "dermes-key-Shift+E",
            "dermes-key-1", "dermes-key-2", "dermes-key-3", "dermes-key-4", "dermes-key-5",
            "dermes-key-6", "dermes-key-7", "dermes-key-8", "dermes-key-9",
        ];
        assert_eq!(ids.len(), 22);
        for (locale, shortcuts, space, back, forward) in [
            ("zh-CN", "快捷键速查", "身份空间", "后退", "前进"),
            ("en", "Keyboard Shortcuts", "Space", "Back", "Forward"),
            ("ja", "ショートカット一覧", "スペース", "戻る", "進む"),
        ] {
            for id in ids {
                let label = localized_menu_label(id, locale)
                    .unwrap_or_else(|| panic!("missing {locale} label for {id}"));
                assert!(!label.trim().is_empty(), "{locale} {id}");
                if locale == "en" {
                    assert!(!label.chars().any(|c| matches!(c, '\u{3400}'..='\u{9fff}' | '\u{f900}'..='\u{faff}' | '\u{20000}'..='\u{323af}')),
                        "{id}: {label}");
                }
            }
            assert_eq!(localized_menu_label("dermes-nav-back", locale).as_deref(), Some(back));
            assert_eq!(localized_menu_label("dermes-nav-forward", locale).as_deref(), Some(forward));
            assert_eq!(localized_menu_label("dermes-shortcuts", locale).as_deref(), Some(shortcuts));
            for n in 1..=9 {
                assert_eq!(localized_menu_label(&format!("dermes-key-{n}"), locale), Some(format!("{space} {n}")));
            }
        }
        for id in ["dermes-key-0", "dermes-key-10", "dermes-key-X", "dermes-key-", "other"] {
            assert_eq!(localized_menu_label(id, "en"), None, "{id}");
        }
    }

    #[test]
    fn menu_items_map_to_typed_payloads() {
        for (id, expected) in [
            ("dermes-compute", json!({"kind": "compute", "key": null, "shift": false})),
            ("dermes-settings", json!({"kind": "settings", "key": null, "shift": false})),
            ("dermes-config", json!({"kind": "config", "key": null, "shift": false})),
            ("dermes-shortcuts", json!({"kind": "shortcut", "key": "/", "shift": false})),
            ("dermes-nav-back", json!({"kind": "shortcut", "key": "[", "shift": false})),
            ("dermes-nav-forward", json!({"kind": "shortcut", "key": "]", "shift": false})),
            ("dermes-key-B", json!({"kind": "shortcut", "key": "B", "shift": false})),
            ("dermes-key-F", json!({"kind": "shortcut", "key": "F", "shift": false})),
            ("dermes-key-9", json!({"kind": "shortcut", "key": "9", "shift": false})),
            ("dermes-key-Shift+N", json!({"kind": "shortcut", "key": "N", "shift": true})),
        ] {
            assert_eq!(to_value(menu_action(id).unwrap()).unwrap(), expected, "{id}");
        }
    }

    #[test]
    fn unknown_items_and_keys_are_ignored() {
        for id in ["dermes-minimize", "dermes-key-Q", "dermes-key-0", "dermes-key-", "dermes-key-Shift+", "other"] {
            assert_eq!(menu_action(id), None, "{id}");
        }
    }
}

pub fn run() {
    let keychain = Arc::new(KeychainManager::system());
    let builder = tauri::Builder::default();
    // Tauri 的 Window 菜单首项是 muda 的 Cmd+M Minimize，会在 WebView 之前消费事件。
    // 只替换本应用的该菜单项，保留鼠标最小化以及系统其它菜单和快捷键。
    #[cfg(target_os = "macos")]
    let builder = builder.menu(|app| {
        use tauri::menu::{Menu, MenuItem, WINDOW_SUBMENU_ID};
        let menu = Menu::default(app)?;
        if let Some(application) = menu.items()?.first().and_then(|i| i.as_submenu().cloned()) {
            application.insert(&MenuItem::with_id(app, "dermes-settings", "偏好设置…", true, Some("Cmd+Comma"))?, 2)?;
            application.insert(&MenuItem::with_id(app, "dermes-config", "编辑 config.toml…", true, Some("Cmd+Shift+Comma"))?, 3)?;
            application.insert(&tauri::menu::PredefinedMenuItem::separator(app)?, 4)?;
        }
        // 默认的 Edit 菜单没有固定 id，只能按标题找。找不到也不要紧，⌘F 会直接到达 WebView
        for item in menu.items()? {
            let Some(edit) = item.as_submenu() else { continue };
            if edit.text()? == "Edit" {
                edit.append(&tauri::menu::PredefinedMenuItem::separator(app)?)?;
                edit.append(&MenuItem::with_id(app, "dermes-key-F", "查找…", true, Some("Cmd+F"))?)?;
            }
        }
        if let Some(item) = menu.get(WINDOW_SUBMENU_ID) {
            if let Some(window) = item.as_submenu() {
                window.remove_at(0)?;
                window.append(&MenuItem::with_id(app, "dermes-nav-back", "后退", true, Some("Cmd+BracketLeft"))?)?;
                window.append(&MenuItem::with_id(app, "dermes-nav-forward", "前进", true, Some("Cmd+BracketRight"))?)?;
                window.append(&MenuItem::with_id(app, "dermes-shortcuts", "快捷键速查", true, Some("Cmd+Slash"))?)?;
                for (key, title) in [("B", "切换侧栏"), ("I", "智能体档案台"),
                    ("N", "新建对话"), ("Shift+N", "新建默认 Hermes 对话"),
                    ("Shift+E", "导出当前对话为 Markdown")] {
                    window.append(&MenuItem::with_id(app, format!("dermes-key-{key}"), title,
                        true, Some(format!("Cmd+{key}")) )?)?;
                }
                for n in 1..=9 {
                    window.append(&MenuItem::with_id(app, format!("dermes-key-{n}"),
                        format!("身份空间 {n}"), true, Some(format!("Cmd+{n}")))?)?;
                }
                window.insert(&MenuItem::with_id(app, "dermes-compute", "算力透镜", true, Some("Cmd+M"))?, 0)?;
                window.insert(&MenuItem::with_id(app, "dermes-minimize", "Minimize", true, None::<&str>)?, 1)?;
            }
        }
        Ok(menu)
    }).on_menu_event(|app, event| {
        use tauri::Emitter;
        if let Some(window) = app.get_webview_window("main") {
            let id = event.id().as_ref();
            if id == "dermes-minimize" {
                let _ = window.minimize();
            } else if let Some(action) = menu_action(id) {
                let _ = window.emit("dermes://menu-action", action);
            }
        }
    });
    builder
        .plugin(tauri_plugin_notification::init())
        .manage(Arc::new(AppState {
            // 启动时留空，首次用到配置时再从磁盘读
            config: Mutex::new(AppConfig {
                active_profile: String::new(),
                profiles: Vec::new(),
            }),
            gateway: Default::default(),
            tunnel: Mutex::new(TunnelManager::new()),
            http_client: new_http_client(),
            active_streams: Mutex::new(HashMap::new()),
            capabilities: Mutex::new(HashMap::new()),
            config_loader: {
                let keychain = keychain.clone();
                Arc::new(move || Ok(keychain.fill(config::load_or_init_config()?, None)))
            },
        }))
        .manage(keychain)
        .invoke_handler(tauri::generate_handler![
            thread_store::load_thread_store,
            thread_store::save_thread_shards,
            thread_store::import_legacy_threads,
            thread_store::delete_thread_shards,
            rollback::list_session_checkpoints,
            rollback::fetch_checkpoint_diff,
            rollback::fetch_session_total_diff,
            rollback::restore_session_checkpoint,
            rollback::dismiss_checkpoint_review,
            complete_workspace_path,
            expand_local_context_refs,
            prepare_ssh_workspace,
            get_bootstrap_state,
            check_health,
            onboarding::run_connection_doctor,
            onboarding::list_ssh_config_hosts,
            onboarding::launch_local_gateway_in_terminal,
            diagnostics::diagnose_active_node,
            native_events::notify_background_event,
            native_events::take_pending_deep_links,
            updater::check_app_update,
            switch_profile,
            upsert_profile_config,
            delete_profile_config,
            reveal_hermes_home_in_finder,
            sync_native_preferences,
            send_message,
            cancel_stream,
            steer_stream,
            native_gateway::subagents::tail_subagent,
            native_gateway::subagents::steer_subagent,
            native_gateway::subagents::interrupt_subagent,
            respond_approval,
            respond_clarify,
            fetch_workspace_catalog,
            providers::fetch_providers_workspace,
            providers::update_provider,
            providers::fake_ip::allow_profile_fake_ip_range,
            providers::fake_ip::can_configure_profile_proxy,
            providers::probe_provider_endpoint,
            providers::upsert_client_custom_models,
            skills::fetch_skills_workspace,
            skills::read_skill_markdown,
            skills::save_skill_markdown,
            skills::toggle_skill_enabled,
            skills::install_external_skill,
            skills::delete_custom_skill,
            skills::set_bot_bundled_opt_out,
            skills::reveal_skill_in_finder,
            skills::probe_cwd_skills,
            skills::trust_cwd_skills,
            list_bot_sessions,
            fetch_sessions_page,
            create_bot_session,
            load_remote_session,
            resolve_unknown_session_turn,
            respond_pending_approval,
            respond_pending_clarify,
            compact_bot_session,
            switch_session_model,
            fetch_context_breakdown,
            archive::export_thread_markdown,
            archive::reveal_thread_markdown,
            artifacts::probe_local_artifacts,
            artifacts::preview_local_artifact,
            fork_session,
            delete_session_remote,
            fetch_jobs,
            fetch_inbox,
            read_inbox,
            create_cron_job,
            control_cron_job,
            fetch_agent_memory,
            save_agent_memory,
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
            use tauri::Emitter;
            let handle = app.handle().clone();
            let _ = app.state::<Arc<AppState>>().gateway.changes.set(Arc::new(move |event| {
                let _ = handle.emit("gateway-changed", event);
            }));
            // macOS 原生毛玻璃材质，配合窗口的 transparent 配置生效
            #[cfg(target_os = "macos")]
            if let Some(window) = app.get_webview_window("main") {
                window_state::restore(&window);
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
            #[cfg(target_os = "macos")]
            if let RunEvent::Opened { urls } = &event {
                native_events::opened(app, urls.clone());
            }
            if matches!(&event, RunEvent::WindowEvent {
                label, event: tauri::WindowEvent::CloseRequested { .. }, ..
            } if label == "main") || matches!(event, RunEvent::ExitRequested { .. } | RunEvent::Exit) {
                if let Some(window) = app.get_webview_window("main") {
                    window_state::save(&window);
                }
            }
            if let RunEvent::Exit = event {
                // 先掐断所有还在跑的响应流：它们可能正占着隧道，直接等隧道锁会卡住退出
                let state = app.state::<Arc<AppState>>();
                tauri::async_runtime::block_on(async {
                    let entries: Vec<ActiveStreamEntry> =
                        state.active_streams.lock().await.drain().map(|(_, entry)| entry).collect();
                    for entry in entries {
                        entry.abort_handle.abort();
                    }
                    state.gateway.shutdown().await;
                    // 再同步收掉 SSH 隧道子进程，不给系统留孤儿进程
                    state.tunnel.lock().await.stop().await;
                });
            }
        });
}
