//! 仅在首次连接或探活时决议引擎。每轮持有自己的连接快照，控制操作不重新路由。
use crate::bots::{self, BotsWorkspaceState};
use crate::config::ProfileConfig;
use crate::hermes::{self, ApiFailure, NodeCapabilities, SendMessagePayload, StreamEvent};
use crate::management::{
    self, CronJobItem, SessionPage, SessionsPageResult, WorkspaceCatalog,
};
use crate::native_gateway::{
    ConnectError, GatewayPool, LoadedSessionDetail, NativeGatewayTransport,
};
use crate::AppState;
use serde::Serialize;
use std::sync::Arc;
use std::time::Duration;
use tauri::ipc::Channel;
use tokio::sync::Mutex;

const UNAVAILABLE: &str = "当前版本已接入网关，但尚不支持此业务操作，未向 API 转发请求";

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum TransportMode {
    Auto,
    Gateway,
    Api,
    Runs,
    Responses,
}

impl ProfileConfig {
    pub fn transport_mode(&self) -> TransportMode {
        match self
            .transport
            .as_deref()
            .unwrap_or_default()
            .trim()
            .to_ascii_lowercase()
            .as_str()
        {
            "gateway" | "native_ws" | "ws" => TransportMode::Gateway,
            "api" => TransportMode::Api,
            "runs" => TransportMode::Runs,
            "responses" => TransportMode::Responses,
            _ => TransportMode::Auto,
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ResolvedEngine {
    Gateway,
    Api,
}

/// IPC 在原 HTTP 状态上增加诊断字段，未能建立连接时不宣称有活跃引擎。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionStatus {
    #[serde(flatten)]
    status: hermes::ConnectionStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    active_transport: Option<ResolvedEngine>,
}

#[derive(Clone)]
struct Resolution {
    engine: ResolvedEngine,
    capabilities: Arc<std::sync::OnceLock<NodeCapabilities>>,
}

pub struct NodeRoute {
    profile: ProfileConfig,
    resolution: Mutex<Option<Result<Resolution, String>>>,
    gateway: GatewayPool,
}

// 只在引擎决议阶段允许缺失回退。已决议后的分身取票失败必须原位报错。
async fn probe_gateway(app: &AppState, node: &NodeRoute) -> Result<bool, String> {
    match node.gateway.get(app, &node.profile, "default").await {
        Ok(_) => Ok(true),
        Err(ConnectError::Absent) => Ok(false),
        Err(error) => Err(error.message()),
    }
}

impl NodeRoute {
    pub fn matches(&self, p: &ProfileConfig) -> bool {
        &self.profile == p
    }

    async fn resolve<F: std::future::Future<Output = Result<bool, String>>>(
        &self,
        refresh: bool,
        probe: F,
    ) -> Result<Resolution, String> {
        // 只串行同一节点的握手，配置变更后旧探针只能写回旧槽。
        let mut cached = self.resolution.lock().await;
        if !refresh {
            if let Some(route) = cached.as_ref() {
                return route.clone();
            }
        }
        *cached = None;
        let p = &self.profile;
        let engine = match p.transport_mode() {
            TransportMode::Gateway => ResolvedEngine::Gateway,
            TransportMode::Auto
                if bots::is_direct_local_profile(p)
                    || p.ssh_tunnel
                        .as_deref()
                        .is_some_and(|s| !s.trim().is_empty()) =>
            {
                match probe.await {
                    Ok(true) => ResolvedEngine::Gateway,
                    Ok(false) => ResolvedEngine::Api,
                    Err(reason) => {
                        *cached = Some(Err(reason.clone()));
                        return Err(reason);
                    }
                }
            }
            _ => ResolvedEngine::Api,
        };
        let route = Resolution {
            engine,
            capabilities: Default::default(),
        };
        *cached = Some(Ok(route.clone()));
        Ok(route)
    }
}

pub struct TransportRouter<'a>(pub &'a AppState);

impl TransportRouter<'_> {
    // Memory capability messaging must never acquire a gateway ticket or start a session.
    pub async fn known_gateway(&self, profile: &ProfileConfig) -> bool {
        let node = self.node(profile).await;
        let cached = node.resolution.lock().await;
        matches!(profile.transport_mode(), TransportMode::Gateway)
            || matches!(&*cached, Some(Ok(route)) if matches!(route.engine, ResolvedEngine::Gateway))
    }

    async fn node(&self, profile: &ProfileConfig) -> Arc<NodeRoute> {
        let mut nodes = self.0.capabilities.lock().await;
        if let Some(node) = nodes.get(&profile.id).filter(|node| node.matches(profile)) {
            return node.clone();
        }
        let node = Arc::new(NodeRoute {
            profile: profile.clone(),
            resolution: Mutex::new(None),
            gateway: Default::default(),
        });
        nodes.insert(profile.id.clone(), node.clone());
        node
    }

    async fn connect(
        &self,
        node: &NodeRoute,
        bot: &str,
        refresh: bool,
    ) -> Result<BackendTransport, String> {
        let p = &node.profile;
        let route = node.resolve(refresh, probe_gateway(self.0, node)).await?;
        match route.engine {
            ResolvedEngine::Gateway => node
                .gateway
                .get(self.0, p, bot)
                .await
                .map(BackendTransport::Gateway)
                .map_err(ConnectError::message),
            ResolvedEngine::Api => {
                let profile = bots::scoped_profile_for_bot(p, Some(bot))?;
                // 网关连接不用密钥，只有走 HTTP 才需要。明知拿不到就不发一个注定被拒的请求
                if let Some(error) = profile.credential_error() {
                    return Err(error);
                }
                let lease = self.0.tunnel.lock().await.acquire(p).await?;
                Ok(BackendTransport::Api(ApiServerTransport {
                    client: self.0.http_client.clone(),
                    profile,
                    bot: bot.into(),
                    capabilities: route.capabilities,
                    _lease: lease,
                }))
            }
        }
    }

    pub async fn backend(
        &self,
        profile: &ProfileConfig,
        bot_id: Option<&str>,
    ) -> Result<BackendTransport, String> {
        let bot = bots::validate_bot_id(bot_id.unwrap_or("default"))?;
        let node = self.node(profile).await;
        self.connect(&node, &bot, false).await
    }

    pub(crate) async fn dismiss_review(
        &self,
        profile: &str,
        bot: &str,
        scope: &crate::native_gateway::rollback::Scope,
    ) {
        let node = self.0.capabilities.lock().await.get(profile).cloned();
        if let Some(node) = node {
            node.gateway.dismiss(bot, scope).await;
        }
    }

    pub(crate) async fn bound_gateway(
        &self,
        profile: &ProfileConfig,
        bot: &str,
    ) -> Result<NativeGatewayTransport, String> {
        let bot = bots::validate_bot_id(bot)?;
        if !self.known_gateway(profile).await {
            return Err("此操作需要启用 Native Gateway 连接".into());
        }
        let node = self.node(profile).await;
        node.gateway
            .get(self.0, profile, &bot)
            .await
            .map_err(ConnectError::message)
    }

    pub async fn health(&self, profile: &ProfileConfig) -> ConnectionStatus {
        let node = self.node(profile).await;
        let start = std::time::Instant::now();
        let mut engine = ResolvedEngine::Api;
        let status = match self.connect(&node, "default", true).await {
            Ok(BackendTransport::Gateway(native)) => {
                engine = ResolvedEngine::Gateway;
                let ok = native.connection.ping().await;
                hermes::ConnectionStatus {
                    ok,
                    latency_ms: Some(start.elapsed().as_millis() as u64),
                    active_model: profile.model.clone(),
                    error: (!ok).then(|| "网关未响应心跳".to_string()),
                    capabilities: NodeCapabilities {
                        supports_sessions_api: true,
                        supports_approvals: true,
                        supports_steer: true,
                        ..Default::default()
                    },
                }
            }
            Ok(BackendTransport::Api(api)) => {
                let mut status = hermes::check_node_health(&api.client, &api.profile).await;
                if profile.lacks_primary_key() {
                    if let Some(error) = &mut status.error {
                        error.push_str("。本机钥匙串里没有该节点的密钥，请编辑节点并填写");
                    }
                }
                // 旧探活晚到也只能写回它自己的握手快照。
                if status.ok {
                    let _ = api.capabilities.set(status.capabilities.clone());
                }
                status
            }
            Err(error) => hermes::ConnectionStatus {
                ok: false,
                latency_ms: None,
                active_model: profile.model.clone(),
                error: Some(error),
                capabilities: NodeCapabilities::default(),
            },
        };
        ConnectionStatus {
            active_transport: status.ok.then_some(engine),
            status,
        }
    }
}

#[derive(Clone)]
pub struct ApiServerTransport {
    client: reqwest::Client,
    profile: ProfileConfig,
    bot: String,
    capabilities: Arc<std::sync::OnceLock<NodeCapabilities>>,
    _lease: crate::tunnel::TunnelLease,
}

impl ApiServerTransport {
    pub(crate) async fn published_skills(&self) -> Result<Vec<management::SkillSummary>, String> {
        let response = self.client.get(format!("{}/v1/skills", self.profile.base_url))
            .bearer_auth(&self.profile.api_key).timeout(std::time::Duration::from_secs(5))
            .send().await.map_err(|_| "无法连接技能目录")?;
        if !response.status().is_success() {
            return Err(format!("技能目录不可用 · HTTP {}", response.status().as_u16()));
        }
        let body = response.json().await.map_err(|_| "技能目录格式错误")?;
        Ok(management::parse_skills(&body))
    }
}

/// 活动轮次始终持有原来的传输句柄。
#[derive(Clone)]
pub enum BackendTransport {
    Api(ApiServerTransport),
    Gateway(NativeGatewayTransport),
}

impl BackendTransport {
    pub(crate) fn child_transport(self) -> Result<NativeGatewayTransport, String> {
        match self {
            Self::Gateway(native) => Ok(native),
            Self::Api(_) => Err("单独操作子代理需要本轮的 Native Gateway 连接".into()),
        }
    }

    #[cfg(test)]
    pub fn profile(&self) -> &ProfileConfig {
        match self {
            Self::Api(api) => &api.profile,
            Self::Gateway(_) => panic!("API 专用测试"),
        }
    }

    pub fn require_engine(&self, expected: Option<&str>) -> Result<(), String> {
        match (self, expected) {
            (_, None) | (Self::Gateway(_), Some("gateway")) | (Self::Api(_), Some("api")) => Ok(()),
            _ => Err("连接方式已变化，请刷新后再操作".into()),
        }
    }

    pub async fn complete_workspace(
        &self,
        session: Option<&str>,
        dir: &str,
        query: String,
    ) -> Result<Vec<crate::workspace_refs::WorkspacePathCandidate>, String> {
        use crate::workspace_refs as refs;
        match self {
            Self::Gateway(native) if native.ssh.is_some() =>
                return native.remote_paths(session, dir, &query).await,
            Self::Api(api) if !bots::is_direct_local_profile(&api.profile) =>
                return Err("远端 HTTP 不支持工作区引用".into()),
            _ => (),
        }
        let root = refs::canonical_root(dir)?;
        refs::query_dir(&root, &query)?;
        if let (Self::Gateway(native), Some(id)) = (self, session) {
            if let Some(items) = native.workspace_paths(id, &root, &query).await? {
                return Ok(items);
            }
        }
        tokio::task::spawn_blocking(move || refs::complete_local_workspace_paths(&root, &query))
            .await
            .map_err(|_| "工作区检索失败".into())
    }

    pub async fn execute(
        &self,
        mut payload: SendMessagePayload,
        run: Arc<Mutex<Option<String>>>,
        channel: Channel<StreamEvent>,
    ) -> Result<(), ApiFailure> {
        match self {
            Self::Gateway(native) => {
                if payload.bot_id.as_deref().unwrap_or("default").trim() != native.bot {
                    return Err("消息与连接的分身不匹配".to_string().into());
                }
                native.execute(payload, run, channel).await
            }
            Self::Api(api) => {
                if payload.bot_id.as_deref().unwrap_or("default").trim() != api.bot {
                    return Err("消息与连接的分身不匹配".to_string().into());
                }
                if payload.ssh_refs.is_some() {
                    return Err("远端 HTTP 不支持工作区引用".to_owned().into());
                }
                if let Some(context) = payload.workspace_context.take() {
                    payload.prompt.push_str("\n\n");
                    payload.prompt.push_str(&context);
                }
                let caps = match api.capabilities.get() {
                    Some(caps) => caps.clone(),
                    None => hermes::probe_capabilities(&api.client, &api.profile).await,
                };
                hermes::execute_agent_turn(
                    api.client.clone(),
                    api.profile.clone(),
                    caps,
                    payload,
                    run,
                    channel,
                )
                .await
            }
        }
    }

    pub async fn stop(&self, run: &str) -> Result<(), String> {
        match self {
            Self::Gateway(g) => g.stop(run).await,
            Self::Api(a) => hermes::stop_run(&a.client, &a.profile, run).await,
        }
    }

    pub async fn steer(&self, run: &str, text: &str) -> Result<(), ApiFailure> {
        match self {
            Self::Gateway(g) => g.steer(run, text).await,
            Self::Api(a) => hermes::steer_run(&a.client, &a.profile, run, text).await,
        }
    }

    pub async fn approve(
        &self,
        state: &AppState,
        run: &str,
        id: Option<&str>,
        choice: &str,
        include: Option<&[i64]>,
    ) -> Result<hermes::ApprovalAck, String> {
        match self {
            Self::Gateway(g) => {
                g.approve(run, id.ok_or("缺少审批标识")?, choice, include)
                    .await
            }
            Self::Api(a) => {
                if include.is_some_and(|s| !s.is_empty()) && choice != "deny" {
                    return Err("当前 HTTP 连接不支持勾选批准批量定时任务".into());
                }
                let _lease = state.tunnel.lock().await.acquire(&a.profile).await?;
                hermes::respond_run_approval_with_ack(&a.client, &a.profile, run, id, choice).await
            }
        }
    }

    pub async fn clarify(
        &self,
        state: &AppState,
        run: &str,
        prompt_id: &str,
        answer: &str,
    ) -> Result<hermes::ApprovalAck, String> {
        match self {
            Self::Gateway(g) => g.clarify(run, prompt_id, answer).await,
            Self::Api(a) => {
                let _lease = state.tunnel.lock().await.acquire(&a.profile).await?;
                hermes::respond_run_clarify(&a.client, &a.profile, run, prompt_id, answer).await
            }
        }
    }

    pub async fn catalog(&self, sessions: bool) -> Result<WorkspaceCatalog, String> {
        match self {
            Self::Gateway(g) => g.catalog(sessions).await,
            Self::Api(a) => Ok(management::fetch_catalog(&a.client, &a.profile, sessions).await),
        }
    }

    pub async fn sessions(
        &self,
        limit: u32,
        offset: u32,
        cursor: Option<&str>,
    ) -> Result<SessionsPageResult, crate::native_gateway::SessionFailure> {
        match self {
            Self::Gateway(g) => g.sessions(limit, offset, cursor).await,
            Self::Api(a) => Ok(management::fetch_sessions_page(
                &a.client,
                &a.profile,
                Some(&a.bot),
                limit,
                offset,
            )
            .await),
        }
    }

    pub async fn page(&self, offset: u64) -> Result<SessionPage, String> {
        match self {
            Self::Gateway(g) => {
                // 旧版仅有 offset 的调用者没有游标，按窗口从首段前进。
                if offset > 1_000_000 || offset % 50 != 0 {
                    return Err("无效分页位置".into());
                }
                let mut cursor = None;
                for pos in (0..=offset).step_by(50) {
                    let page = g.sessions(50, pos as u32, cursor.as_deref()).await?;
                    if pos == offset || !page.has_more {
                        return Ok(SessionPage {
                            sessions: if pos == offset { page.sessions } else { vec![] },
                            next_offset: page.has_more.then_some(pos + 50),
                        });
                    }
                    cursor = page.next_cursor;
                }
                unreachable!()
            }
            Self::Api(a) => management::session_page(&a.client, &a.profile, offset).await,
        }
    }

    pub async fn create(&self) -> Result<String, String> {
        match self {
            Self::Gateway(g) => g.create(false).await,
            Self::Api(a) => management::create_session(&a.client, &a.profile).await,
        }
    }

    // Hover must never resume a gateway session or fetch pending controls.
    pub async fn preview_messages(&self, id: &str) -> Result<LoadedSessionDetail, crate::native_gateway::SessionFailure> {
        match self {
            Self::Gateway(g) => Ok(LoadedSessionDetail {
                messages: g.transcript(id).await?,
                ..Default::default()
            }),
            Self::Api(_) => self.messages(id).await,
        }
    }

    pub async fn messages(&self, id: &str) -> Result<LoadedSessionDetail, crate::native_gateway::SessionFailure> {
        match self {
            Self::Gateway(g) => g.detail(id).await,
            Self::Api(a) => Ok(LoadedSessionDetail {
                messages: management::fetch_session_messages(&a.client, &a.profile, id).await?,
                ..Default::default()
            }),
        }
    }

    pub async fn resolve_unknown(
        &self,
        session: &str,
        admission: &str,
        generation: i64,
    ) -> Result<(), String> {
        match self {
            Self::Gateway(g) => g.resolve(session, admission, generation).await,
            Self::Api(_) => Err("当前连接不支持解锁，请在原入口核实".into()),
        }
    }

    pub async fn context(&self, session: &str) -> Result<Option<crate::native_gateway::context::Breakdown>, String> {
        match self {
            Self::Gateway(g) => g.context(session).await,
            Self::Api(_) => Err("当前连接仅支持本地估算".into()),
        }
    }

    pub async fn compact(&self, session: &str, request: &str, current: impl FnOnce() -> bool) -> Result<String, String> {
        match self {
            Self::Gateway(g) => g.compact(session, request, current).await,
            Self::Api(_) => Err("当前连接不支持原生压缩，未发送消息".into()),
        }
    }

    pub async fn recover_approval(
        &self,
        session: &str,
        id: &str,
        generation: i64,
        choice: &str,
        include: Option<&[i64]>,
    ) -> Result<hermes::ApprovalAck, String> {
        match self {
            Self::Gateway(g) => g.recover_approval(session, id, generation, choice, include).await,
            Self::Api(_) => Err("当前连接不支持恢复审批".into()),
        }
    }

    pub async fn recover_clarify(
        &self,
        session: &str,
        id: &str,
        generation: i64,
        answer: &str,
    ) -> Result<hermes::ApprovalAck, String> {
        match self {
            Self::Gateway(g) => g.recover_clarify(session, id, generation, answer).await,
            Self::Api(_) => Err("当前连接不支持恢复澄清请求".into()),
        }
    }

    pub async fn fork(&self, id: &str, title: Option<&str>) -> Result<Option<String>, String> {
        match self {
            Self::Gateway(g) => g.fork_session(id, title).await,
            Self::Api(a) => management::fork_session(&a.client, &a.profile, id, title).await,
        }
    }

    pub async fn delete(&self, id: &str) -> Result<(), String> {
        match self {
            Self::Gateway(_) => Err(UNAVAILABLE.into()),
            Self::Api(a) => management::delete_remote_session(&a.client, &a.profile, id).await,
        }
    }

    fn verify_job_scope(&self) -> Result<(), String> {
        if let Self::Api(a) = self {
            if a.bot == "default" && a.profile.base_url.trim_end_matches('/').rsplit_once('/')
                .is_some_and(|(prefix, bot)| prefix.ends_with("/p") && bot != "default") {
                return Err("invalid_jobs".into());
            }
        }
        Ok(())
    }

    pub async fn jobs(&self) -> Result<Vec<CronJobItem>, String> {
        self.verify_job_scope()?;
        match self {
            Self::Gateway(g) => g.jobs().await,
            Self::Api(a) => management::list_cron_jobs(&a.client, &a.profile).await,
        }
    }

    pub async fn create_job(
        &self,
        name: String,
        schedule: String,
        prompt: String,
        deliver: Option<&str>,
    ) -> Result<(), String> {
        self.verify_job_scope()?;
        match self {
            Self::Gateway(g) => g.create_job(name, schedule, prompt, deliver).await,
            Self::Api(a) => {
                management::create_cron_job(&a.client, &a.profile, name, schedule, prompt, deliver).await
            }
        }
    }

    pub async fn control_job(&self, id: &str, action: &str) -> Result<&'static str, String> {
        self.verify_job_scope()?;
        match self {
            Self::Gateway(g) => g.control_job(id, action).await,
            Self::Api(a) => management::control_cron_job(&a.client, &a.profile, id, action).await
                .map(|_| if action == "run" { "scheduled" } else { "accepted" }),
        }
    }

    pub async fn bots(&self, excluded: &[String]) -> Result<BotsWorkspaceState, String> {
        match self {
            Self::Gateway(g) => g.bots().await,
            Self::Api(a) => Ok(bots::list_bots_workspace(excluded, &a.client, &a.profile).await),
        }
    }

    pub async fn ensure_chat(&self) -> Result<String, String> {
        match self {
            Self::Gateway(g) => g.create(true).await,
            Self::Api(a) => management::ensure_bot_chat(&a.client, &a.profile, Some(&a.bot)).await,
        }
    }

    pub async fn wait_until_served(&self, bot: &str) {
        match self {
            Self::Gateway(_) => (),
            Self::Api(a) => {
                bots::wait_until_served(&a.client, &a.profile, bot, Duration::from_secs(6)).await
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{config::AppConfig, tunnel::TunnelManager};
    use serde_json::json;
    use std::collections::HashMap;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    fn profile(mode: &str) -> ProfileConfig {
        ProfileConfig {
            id: "one".into(),
            name: "One".into(),
            base_url: "http://127.0.0.1:8642".into(),
            api_key: "node-test".into(),
            provider: None, reasoning_effort: None, reasoning_models: vec![], custom_models: vec![],
            bot_keys: [("coder".into(), "bot-test".into())].into(),
            credential_store: None, keychain_bots: vec![], credential_state: Default::default(),
            model: "test".into(),
            ssh_tunnel: None,
            transport: Some(mode.into()),
        }
    }

    fn state() -> AppState {
        AppState {
            config: Mutex::new(AppConfig {
                active_profile: String::new(),
                profiles: vec![],
            }),
            config_loader: Arc::new(|| Err("不允许重读配置".into())),
            active_streams: Mutex::new(HashMap::new()),
            capabilities: Mutex::new(HashMap::new()),
            http_client: crate::new_http_client(),
            gateway: Default::default(),
            tunnel: Mutex::new(TunnelManager::with_ssh_program("/nonexistent/mock-ssh")),
        }
    }

    async fn forbidden() -> Result<bool, String> {
        panic!("不应探测网关")
    }

    #[tokio::test]
    async fn explicit_modes_and_http_only_nodes_skip_probe() {
        let state = state();
        let router = TransportRouter(&state);
        for mode in ["api", " RUNS ", "Responses", "gateway", "ws", "native_ws"] {
            let node = router.node(&profile(mode)).await;
            let expected = if matches!(mode, "gateway" | "ws" | "native_ws") {
                ResolvedEngine::Gateway
            } else {
                ResolvedEngine::Api
            };
            assert_eq!(
                node.resolve(true, forbidden()).await.unwrap().engine,
                expected
            );
        }
        let mut p = profile("auto");
        p.base_url = "https://remote.invalid".into();
        assert_eq!(
            router
                .node(&p)
                .await
                .resolve(false, forbidden())
                .await
                .unwrap()
                .engine,
            ResolvedEngine::Api
        );
        p.ssh_tunnel = Some("ssh mock".into());
        assert_eq!(
            router
                .node(&p)
                .await
                .resolve(false, async { Ok(true) })
                .await
                .unwrap()
                .engine,
            ResolvedEngine::Gateway
        );
    }

    #[tokio::test]
    async fn cold_auto_is_single_flight_and_only_health_reconsiders() {
        let state = state();
        let router = TransportRouter(&state);
        let mut p = profile("auto");
        p.transport = None;
        let node = router.node(&p).await;
        let calls = std::sync::atomic::AtomicUsize::new(0);
        let probe = || async {
            calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            tokio::task::yield_now().await;
            Ok(true)
        };
        let (a, b) = tokio::join!(node.resolve(false, probe()), node.resolve(false, probe()));
        assert_eq!(a.unwrap().engine, ResolvedEngine::Gateway);
        assert_eq!(b.unwrap().engine, ResolvedEngine::Gateway);
        assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 1);
        assert!(
            matches!(router.backend(&p,None).await,Err(e) if e == ConnectError::Absent.message())
        );
        assert_eq!(
            node.resolve(true, async { Ok(false) })
                .await
                .unwrap()
                .engine,
            ResolvedEngine::Api
        );
        assert_eq!(
            node.resolve(false, forbidden()).await.unwrap().engine,
            ResolvedEngine::Api
        );
        assert!(node
            .resolve(true, async { Err("拒绝票据".into()) })
            .await
            .is_err());
        assert!(node.resolve(false, forbidden()).await.is_err());
    }

    #[tokio::test]
    async fn config_replacement_isolates_late_results_and_credentials() {
        let state = state();
        let router = TransportRouter(&state);
        let mut p = profile("auto");
        let old = router.node(&p).await;
        let mut other = p.clone();
        other.id = "other".into();
        assert!(!Arc::ptr_eq(&old, &router.node(&other).await));
        assert!(Arc::ptr_eq(&old, &router.node(&p).await));
        p.api_key = "rotated".into();
        let fresh = router.node(&p).await;
        assert!(!Arc::ptr_eq(&old, &fresh));
        old.resolve(false, async { Ok(true) }).await.unwrap();
        assert_eq!(
            fresh
                .resolve(false, async { Ok(false) })
                .await
                .unwrap()
                .engine,
            ResolvedEngine::Api
        );
        p.base_url.push_str("/proxy");
        assert!(!Arc::ptr_eq(&fresh, &router.node(&p).await));
        p.transport = Some("gateway".into());
        assert!(router.backend(&p, None).await.is_err());
    }

    async fn mock(mode: &str) -> (ProfileConfig, Arc<Mutex<Vec<String>>>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut p = profile(mode);
        p.base_url = format!("http://{}", listener.local_addr().unwrap());
        let seen = Arc::new(Mutex::new(Vec::new()));
        let log = seen.clone();
        tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                let mut bytes = [0u8; 8192];
                let n = stream.read(&mut bytes).await.unwrap();
                let head = String::from_utf8_lossy(&bytes[..n]).to_string();
                let status = if head.starts_with("POST ")
                    && (head.contains("/v1/runs HTTP") || head.contains("/v1/responses HTTP"))
                {
                    "409 Conflict"
                } else {
                    "200 OK"
                };
                log.lock().await.push(head);
                let body = r#"{"accepted":true,"features":{"runs":true},"error":{"code":"unknown_execution"}}"#;
                let _ = stream.write_all(format!("HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()).as_bytes()).await;
            }
        });
        (p, seen)
    }

    #[tokio::test]
    async fn workspace_block_sent_once_to_local_api_and_never_to_ssh() {
        let mut app = state();
        let (mut p, log) = mock("api").await;
        let route = TransportRouter(&app)
            .backend(&p, Some("coder"))
            .await
            .unwrap();
        let payload: SendMessagePayload = serde_json::from_value(json!({
            "requestId":"req_mock","sessionKey":"s","botId":"coder","prompt":"review @diff",
            "workingDir":"/tmp/mock","workspaceContext":"<context_ref>fixture</context_ref>"
        }))
        .unwrap();
        let _ = route
            .execute(payload, Default::default(), Channel::new(|_| Ok(())))
            .await;
        let requests = log.lock().await;
        assert_eq!(
            requests
                .iter()
                .filter(|r| r.contains("fixture") && r.starts_with("POST /p/coder/"))
                .count(),
            1
        );
        drop(requests);
        p.ssh_tunnel = Some("ssh mock".into());
        app.config_loader = Arc::new(move || {
            Ok(AppConfig {
                active_profile: p.id.clone(),
                profiles: vec![p.clone()],
            })
        });
        assert!(
            matches!(crate::workspace_backend(&app,"one",Some("coder"),"api",None).await, Err(e) if e.contains("远端"))
        );
    }

    #[tokio::test]
    async fn unreadable_keychain_key_is_explained_and_missing_key_is_hinted() {
        use crate::config::CredentialIssue;
        let state = state();
        let router = TransportRouter(&state);
        let (mut p, log) = mock("api").await;
        p.api_key.clear();
        p.credential_store = Some("keychain".into());
        p.credential_state.issue = CredentialIssue::Denied("没有授权".into());
        let status = serde_json::to_value(router.health(&p).await).unwrap();
        assert_eq!((&status["ok"], &status["error"]), (&json!(false), &json!("没有授权")));
        assert!(router.backend(&p, None).await.is_err());
        assert!(log.lock().await.is_empty(), "没有密钥就不该发请求");
        // 分身自己的密钥读到了，不受节点密钥影响
        assert!(router.backend(&p, Some("coder")).await.is_ok());

        // 服务端可能不要密钥，所以没有条目时照常请求，失败了才提示
        p.credential_state.issue = CredentialIssue::Missing { primary: true, bots: vec![] };
        assert_eq!(serde_json::to_value(router.health(&p).await).unwrap()["ok"], true);
        p.base_url = format!("http://127.0.0.1:{}", crate::test_support::unique_port());
        let status = serde_json::to_value(router.health(&p).await).unwrap();
        assert!(status["error"].as_str().unwrap().contains("钥匙串里没有该节点的密钥"), "{status}");
    }

    #[tokio::test]
    async fn missing_cli_in_locked_gateway_never_claims_health_or_contacts_api() {
        let state = state();
        let router = TransportRouter(&state);
        let (mut p, log) = mock("gateway").await;
        let status = serde_json::to_value(router.health(&p).await).unwrap();
        assert_eq!(status["ok"], false);
        assert_eq!(status["error"], ConnectError::Absent.message());
        assert!(status.get("activeTransport").is_none());
        assert!(router.backend(&p, Some("coder")).await.is_err());
        assert!(log.lock().await.is_empty());
        p.transport = Some("auto".into());
        let status = serde_json::to_value(router.health(&p).await).unwrap();
        assert_eq!(status["activeTransport"], "api");
        assert_eq!(status["capabilities"]["supportsRuns"], true);
    }

    #[tokio::test]
    async fn submitted_turn_never_replays_and_runs_cannot_switch_to_responses() {
        let state = state();
        let router = TransportRouter(&state);
        for (mode, path) in [
            ("auto", "runs"),
            ("api", "runs"),
            ("RUNS", "runs"),
            ("Responses", "responses"),
        ] {
            let (p, log) = mock(mode).await;
            let backend = router.backend(&p, Some("coder")).await.unwrap();
            let payload: SendMessagePayload = serde_json::from_value(json!({
                "requestId":"req_mock","sessionKey":"s","botId":"coder","prompt":"test"
            }))
            .unwrap();
            let run = Arc::new(Mutex::new(None));
            let err = backend
                .execute(payload.clone(), run.clone(), Channel::new(|_| Ok(())))
                .await
                .unwrap_err();
            assert_eq!(err.status, Some(409));
            if mode == "RUNS" {
                let mut chained = payload;
                chained.previous_response_id = Some("resp_1".into());
                assert!(backend
                    .execute(chained, run, Channel::new(|_| Ok(())))
                    .await
                    .is_err());
            }
            let log = log.lock().await;
            let posts: Vec<_> = log.iter().filter(|h| h.starts_with("POST ")).collect();
            assert_eq!(posts.len(), 1);
            assert!(posts[0].starts_with(&format!("POST /p/coder/v1/{path} ")));
        }
    }

    #[tokio::test]
    async fn active_controls_keep_original_bot_key_and_endpoint_across_switch() {
        let state = state();
        let router = TransportRouter(&state);
        let (p, log) = mock("api").await;
        let route = router.backend(&p, Some("coder")).await.unwrap();
        let task = tokio::spawn(std::future::pending::<()>());
        state.active_streams.lock().await.insert(
            "req_1".into(),
            crate::ActiveStreamEntry {
                abort_handle: task.abort_handle(),
                run_id: Arc::new(Mutex::new(Some("run_1".into()))),
                backend: Arc::new(tokio::sync::OnceCell::new_with(Some(route))),
            },
        );
        let (next, other) = mock("gateway").await;
        assert!(router.backend(&next, None).await.is_err());
        assert!(crate::active_turn(&state, "old").await.is_err());
        let (route, run) = crate::active_turn(&state, "req_1").await.unwrap();
        assert_eq!(run, "run_1");
        task.abort();
        route.steer(&run, "test").await.unwrap();
        route
            .approve(&state, "run_1", Some("ap_1"), "once", None)
            .await
            .unwrap();
        route.stop("run_1").await.unwrap();
        let log = log.lock().await;
        assert_eq!(log.len(), 3);
        for (request, action) in log.iter().zip(["steer", "approval", "stop"]) {
            assert!(request.starts_with(&format!("POST /p/coder/v1/runs/run_1/{action} ")));
            assert!(request
                .to_lowercase()
                .contains("authorization: bearer bot-test"));
        }
        assert!(other.lock().await.is_empty());
    }

    #[tokio::test]
    async fn stale_health_cannot_overwrite_the_next_handshake() {
        let state = state();
        let router = TransportRouter(&state);
        let p = profile("auto");
        let node = router.node(&p).await;
        let old = node.resolve(true, async { Ok(false) }).await.unwrap();
        let new = node.resolve(true, async { Ok(false) }).await.unwrap();
        new.capabilities.set(NodeCapabilities::default()).unwrap();
        old.capabilities
            .set(NodeCapabilities {
                supports_runs: true,
                ..Default::default()
            })
            .unwrap();
        let current = node.resolve(false, forbidden()).await.unwrap();
        assert!(!current.capabilities.get().unwrap().supports_runs);
    }

    #[tokio::test]
    async fn live_turn_blocks_rebinding_the_same_port_to_ssh() {
        let state = state();
        let router = TransportRouter(&state);
        let mut p = profile("api");
        let route = router.backend(&p, None).await.unwrap();
        p.ssh_tunnel = Some("ssh mock".into());
        assert!(matches!(router.backend(&p,None).await, Err(e) if e.contains("已有请求")));
        drop(route);
        assert!(matches!(router.backend(&p,None).await, Err(e) if e.contains("无法启动 SSH")));
    }
}
