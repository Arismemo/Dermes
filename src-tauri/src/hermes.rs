//! Hermes `/health` 探活、能力探测，以及 `/v1/runs` 与 `/v1/responses` 双模 SSE 状态机。
//!
//! SSE 用 `eventsource-stream` 按字节流解析，没有单行长度上限：
//! `response.completed` 事件可能超过 128KB。
use crate::config::ProfileConfig;
use eventsource_stream::{Eventsource, EventStreamError};
use futures_util::StreamExt;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex as StdMutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::ipc::Channel;
use tokio::sync::Mutex;

/// 探活请求的超时
const HEALTH_TIMEOUT: Duration = Duration::from_secs(4);
/// 能力探测、run 状态查询这类附带请求的超时：扩展端点不该拖慢主流程
const PROBE_TIMEOUT: Duration = Duration::from_secs(3);
/// stop / steer / approval 等控制面请求的超时
const CONTROL_TIMEOUT: Duration = Duration::from_secs(3);
/// 发起一轮对话到拿到 run_id / 响应头的超时。流式正文本身不设整体超时。
const START_TIMEOUT: Duration = Duration::from_secs(30);
/// 写进错误消息的响应正文上限（字符数）
const ERROR_DETAIL_LIMIT: usize = 300;
/// 会话键、幂等键这些请求头的长度上限
const HEADER_VALUE_LIMIT: usize = 200;

/// 节点宣告的能力位。全部为 false 时按旧版服务端处理，对话走 `/v1/responses`。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NodeCapabilities {
    pub supports_runs: bool,
    pub supports_approvals: bool,
    pub supports_steer: bool,
    pub supports_sessions_api: bool,
    pub supports_jobs_api: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionStatus {
    pub ok: bool,
    pub latency_ms: Option<u64>,
    pub active_model: String,
    pub error: Option<String>,
    pub capabilities: NodeCapabilities,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageAttachmentInput {
    pub name: String,
    /// 必须是 data:image/...;base64,...，其余形态在组装请求时会被丢弃
    pub data_url: String,
}

/// 本地分支带上来的历史里的一轮：role 是 user 或 assistant。
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct ConversationTurn {
    pub role: String,
    pub content: String,
}

/// 历史最多带这么多轮、每轮正文最多这么长：只是为了让分支接上上下文，不值得为此撑大请求
const MAX_HISTORY_TURNS: usize = 20;
const MAX_HISTORY_CHARS: usize = 8000;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SendMessagePayload {
    pub request_id: String,
    pub prompt: String,
    pub workspace_context: Option<String>,
    pub ssh_refs: Option<crate::workspace_refs::SshRefs>,
    #[serde(default)]
    pub images: Vec<ImageAttachmentInput>,
    pub previous_response_id: Option<String>,
    pub session_key: String,
    pub working_dir: Option<String>,
    pub model_override: Option<String>,
    #[serde(default)]
    pub provider_override: Option<String>,
    #[serde(default)]
    pub pin_session_model: bool,
    #[serde(default)]
    pub reasoning_effort: Option<String>,
    pub skill_hint: Option<String>,
    /// 接续服务端上已有的会话时给它的 id（例如从 CLI 里点开的历史会话）。
    /// 不给就由服务端新建会话，并用 `session_key` 归到同一个对话名下。
    #[serde(default)]
    pub session_id: Option<String>,
    /// 本地分支的第一轮：把分支点之前的历史交给服务端接上下文。
    /// 只在没有 previous_response_id、也没有 session_id 时使用，三者从不同时出现。
    #[serde(default)]
    pub conversation_history: Vec<ConversationTurn>,
    /// 发给哪个专家分身。为空或 `default` 时走节点自己的地址，否则走 `/p/<bot_id>/` 作用域路由。
    #[serde(default)]
    pub bot_id: Option<String>,
}

/// 取出要随请求发送的历史。已经能靠响应链或会话续接时不带，免得覆盖服务端自己的记录。
pub(crate) fn conversation_history_of(payload: &SendMessagePayload) -> Option<Value> {
    let chained = payload
        .previous_response_id
        .as_deref()
        .is_some_and(|id| !id.is_empty());
    if chained || payload.session_id.is_some() || payload.conversation_history.is_empty() {
        return None;
    }
    // 前端预览以完整问答为一轮。这里也按同一单位限长，避免把 20 轮截成 10 轮。
    let mut pairs = payload.conversation_history.windows(2)
        .filter(|p| p[0].role == "user" && p[1].role == "assistant"
            && !p[0].content.trim().is_empty() && !p[1].content.trim().is_empty())
        .rev().take(MAX_HISTORY_TURNS).collect::<Vec<_>>();
    pairs.reverse();
    let mut turns = Vec::with_capacity(pairs.len() * 2);
    for pair in pairs {
        let q = &pair[0].content;
        let a = &pair[1].content;
        let q_limit = (MAX_HISTORY_CHARS / 2).max(MAX_HISTORY_CHARS.saturating_sub(a.chars().count()));
        let question = q.chars().take(q_limit).collect::<String>();
        let a_limit = MAX_HISTORY_CHARS - question.chars().count();
        turns.push(json!({"role":"user","content":question}));
        turns.push(json!({"role":"assistant","content":a.chars().take(a_limit).collect::<String>()}));
    }
    (!turns.is_empty()).then_some(Value::Array(turns))
}

/// 必须与前端 `src/types.ts` 中的 `StreamEvent` 字段 100% 对齐。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum StreamEvent {
    SubagentUpdated { subagent: crate::native_gateway::subagents::Child },
    PausedUnknown { admission: crate::native_gateway::PausedUnknown },
    Activity { name: String, running: bool, failed: bool },
    QueueState { queued: bool },
    PendingSteer { text: String },
    WorkspaceResolved { labels: Vec<String>, notice: Option<String> },
    #[serde(rename_all = "camelCase")]
    Started {
        response_id: String,
        run_id: Option<String>,
        session_id: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    ReasoningDelta {
        delta: String,
    },
    #[serde(rename_all = "camelCase")]
    TextDelta {
        delta: String,
    },
    #[serde(rename_all = "camelCase")]
    ToolCallStarted {
        call_id: String,
        name: String,
        arguments: String,
    },
    #[serde(rename_all = "camelCase")]
    ToolCallArgsDelta {
        call_id: String,
        delta: String,
    },
    #[serde(rename_all = "camelCase")]
    ToolCallFinished {
        call_id: String,
        output: String,
    },
    #[serde(rename_all = "camelCase")]
    ApprovalRequested {
        #[serde(skip_serializing_if = "Option::is_none")]
        choices: Option<Vec<String>>,
        run_id: String,
        approval_id: String,
        tool_name: String,
        command_preview: String,
        detail: String,
    },
    #[serde(rename_all = "camelCase")]
    ApprovalResolved {
        approval_id: String,
        choice: String,
    },
    #[serde(rename_all = "camelCase")]
    SessionUsage {
        input_tokens: u64,
        output_tokens: u64,
        total_tokens: u64,
    },
    #[serde(rename_all = "camelCase")]
    Usage {
        input_tokens: u64,
        output_tokens: u64,
        total_tokens: u64,
    },
    #[serde(rename_all = "camelCase")]
    Completed {
        response_id: String,
        run_id: Option<String>,
        /// 任务排队时创建响应里还没有会话 id，事件流里晚些才带出来的那个从这里交给前端
        #[serde(skip_serializing_if = "Option::is_none")]
        session_id: Option<String>,
        incomplete: bool,
        /// 在 CLI 或别处被取消的任务。它没有答完，前端不能把这一轮标成 done
        cancelled: bool,
    },
    #[serde(rename_all = "camelCase")]
    Error {
        message: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        status: Option<u16>,
        #[serde(skip_serializing_if = "Option::is_none")]
        code: Option<String>,
    },
}

/// Tauri 命令的拒绝与 Channel 的 error 事件保持同一结构，先到的回执即可用于分类。
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct ApiFailure {
    pub message: String,
    pub status: Option<u16>,
    pub code: Option<String>,
}

impl From<String> for ApiFailure {
    fn from(message: String) -> Self {
        Self { message, status: None, code: None }
    }
}

impl ApiFailure {
    fn http(bot: Option<&str>, status: reqwest::StatusCode, body: &str) -> Self {
        Self {
            message: describe_request_failure(bot, status, body),
            status: Some(status.as_u16()),
            code: error_code_of(body),
        }
    }

    fn stream(value: &Value, message: String) -> Self {
        let fields = [&value["error"], &value["response"]["error"], &value["run"]["error"], value];
        let code = fields.iter().find_map(|v| non_empty(&v["code"])).map(str::to_string);
        let status = fields.iter().find_map(|v| v["status"].as_u64().or_else(|| v["status_code"].as_u64()))
            .filter(|n| (400..=599).contains(n)).map(|n| n as u16);
        Self { message, status, code }
    }

    fn event(&self) -> StreamEvent {
        StreamEvent::Error { message: self.message.clone(), status: self.status, code: self.code.clone() }
    }

    fn report(self, emit: &(dyn Fn(StreamEvent) + Sync)) -> Self {
        emit(self.event());
        self
    }
}

/// 这一轮对话走哪条传输。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Transport {
    Auto,
    Runs,
    Responses,
}

fn transport_of(profile: &ProfileConfig) -> Transport {
    use crate::transport::TransportMode;
    match profile.transport_mode() {
        TransportMode::Runs => Transport::Runs,
        TransportMode::Responses => Transport::Responses,
        _ => Transport::Auto,
    }
}

pub async fn check_node_health(client: &Client, profile: &ProfileConfig) -> ConnectionStatus {
    let start = Instant::now();

    let health = client
        .get(format!("{}/health", profile.base_url))
        .timeout(HEALTH_TIMEOUT)
        .send()
        .await;

    match health {
        Ok(resp) if !resp.status().is_success() => {
            return node_down(
                profile,
                format!("/health 返回 HTTP {}", resp.status().as_u16()),
            );
        }
        Err(err) => return node_down(profile, format!("Hermes 不可达: {}", concise_error(err))),
        Ok(_) => {}
    }

    let models = client
        .get(format!("{}/v1/models", profile.base_url))
        .header("Authorization", format!("Bearer {}", profile.api_key))
        .timeout(HEALTH_TIMEOUT)
        .send()
        .await;

    let active_model = match models {
        Ok(resp) if is_auth_failure(resp.status()) => {
            return ConnectionStatus {
                ok: false,
                latency_ms: None,
                active_model: profile.model.clone(),
                error: Some(format!("API Key 认证失败 ({})", resp.status().as_u16())),
                capabilities: NodeCapabilities::default(),
            };
        }
        Ok(resp) if resp.status().is_success() => resp
            .json::<Value>()
            .await
            .ok()
            .and_then(|body| body["data"][0]["id"].as_str().map(str::to_string))
            .unwrap_or_else(|| profile.model.clone()),
        // /v1/models 不存在或临时出错不影响"节点在线"的判断
        _ => profile.model.clone(),
    };

    let latency_ms = Some(start.elapsed().as_millis() as u64);
    // 节点在线才去问能力位。这个端点在旧版或受限反代上可能不存在，
    // 问不到就按旧版处理，不影响"在线"的判定，延迟数字也不把它算进去。
    let capabilities = probe_capabilities(client, profile).await;

    ConnectionStatus {
        ok: true,
        latency_ms,
        active_model,
        error: None,
        capabilities,
    }
}

/// `GET /v1/capabilities`：非 200 一律按"旧版服务端"处理，自动回退 `/v1/responses`。
pub async fn probe_capabilities(client: &Client, profile: &ProfileConfig) -> NodeCapabilities {
    let response = client
        .get(format!("{}/v1/capabilities", profile.base_url))
        .header("Authorization", format!("Bearer {}", profile.api_key))
        .timeout(PROBE_TIMEOUT)
        .send()
        .await;

    let cap = match response {
        Ok(response) if response.status().is_success() => {
            response.json::<Value>().await.unwrap_or(Value::Null)
        }
        _ => return NodeCapabilities::default(),
    };
    parse_capabilities(&cap)
}

fn flag<'a>(cap: &'a Value, pointer: &str) -> Option<bool> {
    cap.pointer(pointer).and_then(Value::as_bool)
}

/// 从能力宣告里读出我们关心的几位。字段名在不同小版本里有出入，
/// 显式写的 false 要认，没写的才退回到"端点表里有没有这条路径"。
fn parse_capabilities(cap: &Value) -> NodeCapabilities {
    let advertised = cap.to_string();
    let supports_runs = flag(cap, "/features/runs")
        .or(flag(cap, "/features/run_submission"))
        .or(flag(cap, "/features/runs_idempotency/supported"))
        .unwrap_or_else(|| advertised.contains("/v1/runs"));
    let supports_approvals = flag(cap, "/features/approval_events")
        .or(flag(cap, "/features/run_approval_response"))
        .unwrap_or(supports_runs);
    NodeCapabilities {
        supports_runs,
        supports_approvals,
        supports_steer: supports_runs,
        supports_sessions_api: advertised.contains("/api/sessions") || supports_runs,
        supports_jobs_api: advertised.contains("/api/jobs") || supports_runs,
    }
}

/// 请求指定的专家分身是不是 default 以外的。是的话这一轮要走 `/p/<bot_id>/` 作用域路由。
fn secondary_bot_of(bot_id: Option<&str>) -> Option<&str> {
    crate::bots::secondary_bot_of(bot_id)
}

/// 分身路由被网关拒绝时的指引。只有发给具名分身的请求才会用到；别的情况返回 `None`，照常报错。
///
/// 铁律 16：`/p/<bot>` 回 404 说明网关没有多路复用，绝不能改发到 default 去顶替，
/// 那会把发给这个分身的任务写进 default 的记忆里。
fn bot_routing_error(bot: &str, status: reqwest::StatusCode) -> Option<String> {
    match status.as_u16() {
        404 | 405 => Some(format!(
            "网关未启用多路复用（/p/{bot} 返回 404）。请打开专家分身面板一键开启，或在 ~/.hermes/config.yaml 设置 gateway.multiplex_profiles: true 后重启 hermes gateway"
        )),
        401 | 403 => Some(format!(
            "分身 @{bot} 拒绝了这把 API Key（/p/{bot}/ 按分身自己的 API_SERVER_KEY 校验）。请检查 config.toml 的 [profiles.bot_keys]，HTTP {}", status.as_u16()
        )),
        _ => None,
    }
}

/// 请求失败时给用户看的原因。发给具名分身的请求遇到路由被拒，换成该怎么做。
pub(crate) fn describe_request_failure(
    bot_id: Option<&str>,
    status: reqwest::StatusCode,
    detail: &str,
) -> String {
    match secondary_bot_of(bot_id) {
        Some(bot) => bot_routing_error(bot, status),
        None => None,
    }
    .unwrap_or_else(|| describe_http_failure(status, detail))
}

/// 发一轮对话。节点支持 Runs 且这条会话不在 `previous_response_id` 链上时优先走 `/v1/runs`，
/// 这样才有服务端真停止、插话和审批；否则走兼容所有版本的 `/v1/responses`。
pub async fn execute_agent_turn(
    client: Client,
    profile: ProfileConfig,
    caps: NodeCapabilities,
    payload: SendMessagePayload,
    run_id_slot: Arc<Mutex<Option<String>>>,
    channel: Channel<StreamEvent>,
) -> Result<(), ApiFailure> {
    let emit = |event: StreamEvent| {
        // 推送失败（例如窗口已关闭）不影响后续解析
        let _ = channel.send(event);
    };
    execute_agent_turn_with(client, profile, caps, payload, run_id_slot, &emit).await
}

async fn execute_agent_turn_with(
    client: Client,
    profile: ProfileConfig,
    caps: NodeCapabilities,
    payload: SendMessagePayload,
    run_id_slot: Arc<Mutex<Option<String>>>,
    emit: &(dyn Fn(StreamEvent) + Sync),
) -> Result<(), ApiFailure> {
    // 专家分身的作用域路由：整个节点配置派生成 `/p/<bot_id>/` 前缀，密钥与隧道沿用。
    // 代号不合法就什么都不发。
    let profile = match secondary_bot_of(payload.bot_id.as_deref()) {
        Some(bot) => profile.scoped_to_bot(Some(bot))?,
        None => profile,
    };
    let prefer_runs = match transport_of(&profile) {
        Transport::Runs => true,
        Transport::Responses => false,
        Transport::Auto => caps.supports_runs,
    };
    // Runs 模式靠会话键续接上下文；已经带上 previous_response_id 的会话留在 Responses 链上
    let chained = payload
        .previous_response_id
        .as_deref()
        .is_some_and(|id| !id.is_empty());

    // 只能在 POST 前选端点。即使 404/405 也不能用另一条路重发。
    if chained && transport_of(&profile) == Transport::Runs {
        return Err("当前会话仍在 Responses 链上，无法用锁定的 Runs 端点续聊，请新建会话或切回 API 自动选择".to_string().into());
    }
    if prefer_runs && !chained {
        stream_via_runs_api(&client, &profile, &payload, &run_id_slot, emit).await
    } else {
        stream_via_responses_api(client, profile, &payload, emit).await
    }
}

fn apply_model_options(body: &mut Value, payload: &SendMessagePayload) {
    if let Some(provider) = payload.provider_override.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        body["provider"] = json!(provider);
    }
    if let Some(effort) = payload.reasoning_effort.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        body["model_options"] = json!({"reasoning":{"effort":effort}});
    }
}

fn effective_model(profile: &ProfileConfig, payload: &SendMessagePayload) -> String {
    payload
        .model_override
        .clone()
        .filter(|model| !model.trim().is_empty())
        .unwrap_or_else(|| profile.model.clone())
}

/// 只保留图片形态的 data URL。Hermes 对文件、`input_file`、非图片的 data URL 一律回 400，
/// 文本类附件由前端读成纯文本拼进 prompt，不从这里走。
fn image_data_urls(payload: &SendMessagePayload) -> Vec<&str> {
    payload
        .images
        .iter()
        .map(|image| image.data_url.as_str())
        .filter(|url| url.starts_with("data:image/"))
        .collect()
}

/// Runs 模式的 `input`：纯文本就是字符串，带图片时是一段多模态 content 数组。
fn runs_input(payload: &SendMessagePayload) -> Value {
    let images = image_data_urls(payload);
    if images.is_empty() {
        return json!(payload.prompt);
    }
    let mut content = vec![json!({ "type": "text", "text": payload.prompt })];
    for url in images {
        content.push(json!({ "type": "image_url", "image_url": { "url": url } }));
    }
    json!([{ "role": "user", "content": content }])
}

/// Responses 模式的 `input`：同样两种形态，图片部件按 Responses 的 `input_image` 写。
fn responses_input(payload: &SendMessagePayload) -> Value {
    let images = image_data_urls(payload);
    if images.is_empty() {
        return json!(payload.prompt);
    }
    let mut content = vec![json!({ "type": "input_text", "text": payload.prompt })];
    for url in images {
        content.push(json!({ "type": "input_image", "image_url": url }));
    }
    json!([{ "role": "user", "content": content }])
}

/// 附加给这一轮的 instructions。Hermes 会把它叠加到系统提示词之上，不破坏原有工具与记忆。
pub(crate) fn build_extra_instructions(working_dir: Option<&str>, skill_hint: Option<&str>) -> Option<String> {
    let mut parts = Vec::new();
    if let Some(dir) = working_dir.map(str::trim).filter(|dir| !dir.is_empty()) {
        let dir = expand_tilde(dir);
        parts.push(format!(
            "Current workspace working directory: `{dir}`. Execute all terminal commands and relative file operations under `{dir}`."
        ));
    }
    // 一次可以点多个技能，前端用空格隔开
    let skills: Vec<String> = skill_hint
        .map(|hint| {
            hint.split_whitespace()
                .map(|name| format!("`{name}`"))
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    if !skills.is_empty() {
        parts.push(format!(
            "Prefer invoking and following the installed Hermes skill{} {} for this task.",
            if skills.len() > 1 { "s" } else { "" },
            skills.join(", ")
        ));
    }
    (!parts.is_empty()).then(|| parts.join("\n\n"))
}

/// `~/x` 写成家目录下的绝对路径再发给服务端。
pub(crate) fn expand_tilde(path: &str) -> String {
    match path.strip_prefix("~/") {
        Some(rest) => dirs::home_dir()
            .map(|home| home.join(rest).to_string_lossy().to_string())
            .unwrap_or_else(|| path.to_string()),
        None if path == "~" => dirs::home_dir()
            .map(|home| home.to_string_lossy().to_string())
            .unwrap_or_else(|| path.to_string()),
        None => path.to_string(),
    }
}

/// 请求头里只能放可见字符，长度也要留有余量。
fn header_safe(raw: &str) -> String {
    let visible: String = raw
        .chars()
        .filter(|ch| !ch.is_control())
        .take(HEADER_VALUE_LIMIT)
        .collect();
    visible.trim().to_string()
}

fn session_key_of(payload: &SendMessagePayload) -> String {
    let key = header_safe(&payload.session_key);
    if key.is_empty() {
        payload.request_id.clone()
    } else {
        key
    }
}

/// 幂等键只用可见 ASCII；请求 id 生成不了合规的键时不带，让服务端按普通请求处理。
fn idempotency_key_of(request_id: &str) -> Option<String> {
    let key: String = request_id
        .chars()
        .filter(|ch| ('!'..='~').contains(ch))
        .take(255)
        .collect();
    (!key.is_empty()).then_some(key)
}

/// 把一段文本放进 URL 路径：只保留无需转义的字符，其余按字节做百分号编码。
pub(crate) fn encode_path(segment: &str) -> String {
    let mut out = String::with_capacity(segment.len());
    for byte in segment.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(byte as char)
            }
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

async fn stream_via_runs_api(
    client: &Client,
    profile: &ProfileConfig,
    payload: &SendMessagePayload,
    run_id_slot: &Mutex<Option<String>>,
    emit: &(dyn Fn(StreamEvent) + Sync),
) -> Result<(), ApiFailure> {
    let mut body = json!({
        "model": effective_model(profile, payload),
        "input": runs_input(payload),
    });
    apply_model_options(&mut body, payload);
    if let Some(instructions) =
        build_extra_instructions(payload.working_dir.as_deref(), payload.skill_hint.as_deref())
    {
        body["instructions"] = json!(instructions);
    }
    if let Some(session_id) = payload.session_id.as_deref().filter(|id| !id.is_empty()) {
        body["session_id"] = json!(session_id);
    }
    if let Some(history) = conversation_history_of(payload) {
        body["conversation_history"] = history;
    }

    let mut request = client
        .post(format!("{}/v1/runs", profile.base_url))
        .bearer_auth(&profile.api_key)
        .header("X-Hermes-Session-Key", session_key_of(payload))
        .timeout(START_TIMEOUT)
        .json(&body);
    if let Some(key) = idempotency_key_of(&payload.request_id) {
        request = request.header("Idempotency-Key", key);
    }
    let response = request.send().await;

    let response = match response {
        Ok(response) if response.status().is_success() => response,
        Ok(response) => {
            let status = response.status();
            let detail = response.text().await.unwrap_or_default();
            return Err(ApiFailure::http(payload.bot_id.as_deref(), status, &profile.redact(&detail)).report(emit));
        }
        Err(err) => {
            let message = format!("请求 /v1/runs 失败: {}", concise_error(err));
            let error = ApiFailure::from(message).report(emit);
            return Err(error);
        }
    };

    let created: Value = response.json().await.unwrap_or(Value::Null);
    let Some(run_id) = first_str(&created, &["run_id", "id"]) else {
        let message = "Hermes 没有返回 run_id".to_string();
        let error = ApiFailure::from(message).report(emit);
        return Err(error);
    };
    let run_id = run_id.to_string();
    // 先记下 run_id 再订阅事件：用户此刻按 Esc，cancel_stream 才知道该停哪一个远端任务
    *run_id_slot.lock().await = Some(run_id.clone());

    // 创建响应里通常没有会话 id，查一次 run 状态补上：前端靠它把本地对话和服务端会话列表对上
    let session_id = match first_str(&created, &["session_id"]) {
        Some(session_id) => Some(session_id.to_string()),
        None => fetch_run_status(client, profile, &run_id)
            .await.ok()
            .and_then(|status| non_empty(&status["session_id"]).map(str::to_string)),
    };
    emit(StreamEvent::Started {
        response_id: String::new(),
        run_id: Some(run_id.clone()),
        session_id: session_id.clone(),
    });

    if created["status"] == "queued" {
        emit(StreamEvent::QueueState { queued: true });
    }
    let events = client
        .get(format!(
            "{}/v1/runs/{}/events",
            profile.base_url,
            encode_path(&run_id)
        ))
        .bearer_auth(&profile.api_key)
        .header("Accept", "text/event-stream")
        .send()
        .await;

    let response = match events {
        Ok(response) if response.status().is_success() => response,
        Ok(response) => {
            let status = response.status();
            let detail = response.text().await.unwrap_or_default();
            let error = ApiFailure::http(None, status, &profile.redact(&detail)).report(emit);
            // run 已经在服务端跑起来了，订阅不上就没有人看着它：停掉，不让它在后台失控
            if !matches!(error.code.as_deref(), Some("unknown_execution" | "admission_queued")) {
                let _ = stop_run(client, profile, &run_id).await;
            }
            return Err(error);
        }
        Err(err) => {
            let message = format!("订阅 /v1/runs/{run_id}/events 失败: {}", concise_error(err));
            let error = ApiFailure::from(message).report(emit);
            let _ = stop_run(client, profile, &run_id).await;
            return Err(error);
        }
    };

    // 创建时已经查到的会话 id 记进状态机，收尾时随 completed 事件再交给前端一次
    let mut tracker = ResponseTracker::for_run(run_id);
    tracker.session_id = session_id;
    consume_sse(client, profile, response, &mut tracker, emit).await
}

async fn stream_via_responses_api(
    client: Client,
    profile: ProfileConfig,
    payload: &SendMessagePayload,
    emit: &(dyn Fn(StreamEvent) + Sync),
) -> Result<(), ApiFailure> {
    let chained = payload
        .previous_response_id
        .as_deref()
        .filter(|id| !id.is_empty());
    let mut body = json!({
        "model": effective_model(&profile, payload),
        "input": responses_input(payload),
        "stream": true,
        "store": true
    });
    // 有 previous_response_id 时上下文以 Hermes 服务端为准，不同时携带 conversation_history
    if let Some(previous) = chained {
        body["previous_response_id"] = json!(previous);
    }
    apply_model_options(&mut body, payload);
    if let Some(instructions) =
        build_extra_instructions(payload.working_dir.as_deref(), payload.skill_hint.as_deref())
    {
        body["instructions"] = json!(instructions);
    }
    if let Some(history) = conversation_history_of(payload) {
        body["conversation_history"] = history;
    }

    let mut request = client
        .post(format!("{}/v1/responses", profile.base_url))
        .header("Authorization", format!("Bearer {}", profile.api_key))
        .header("Accept", "text/event-stream")
        // 同一对话的各轮落在服务端同一个会话名下
        .header("X-Hermes-Session-Key", session_key_of(payload))
        .json(&body);
    if let Some(key) = idempotency_key_of(&payload.request_id) {
        request = request.header("Idempotency-Key", key);
    }
    // 接续服务端上已有的会话：续的是会话本身，而不是链上的某一条响应
    if chained.is_none() {
        if let Some(session_id) = payload.session_id.as_deref().filter(|id| !id.is_empty()) {
            request = request.header("X-Hermes-Session-Id", header_safe(session_id));
        }
    }
    let response = request.send().await;

    let response = match response {
        Ok(response) if response.status().is_success() => response,
        Ok(response) => {
            let status = response.status();
            let detail = response.text().await.unwrap_or_default();
            return Err(ApiFailure::http(payload.bot_id.as_deref(), status, &profile.redact(&detail)).report(emit));
        }
        Err(err) => {
            let message = format!("请求 /v1/responses 失败: {}", concise_error(err));
            let error = ApiFailure::from(message).report(emit);
            return Err(error);
        }
    };

    let mut tracker = ResponseTracker::default();
    // 续接已有会话时把会话 id 报给前端，侧栏才能把这条对话和服务端会话对上
    if let Some(session_id) = response
        .headers()
        .get("x-hermes-session-id")
        .and_then(|value| value.to_str().ok())
        .filter(|value| !value.is_empty())
    {
        tracker.session_id = Some(session_id.to_string());
    }
    consume_sse(&client, &profile, response, &mut tracker, emit).await
}

/// 读 SSE 字节流直到终态。流在终态之前断开时不能当成跑完了：
/// Runs 模式先查一次任务的真实状态，Responses 模式要求终态事件或明确的 [DONE] 标志。
async fn consume_sse(
    client: &Client,
    profile: &ProfileConfig,
    response: reqwest::Response,
    tracker: &mut ResponseTracker,
    emit: &(dyn Fn(StreamEvent) + Sync),
) -> Result<(), ApiFailure> {
    let mut delegates = crate::delegation::ApiDelegates::default();
    let mut stream = response.bytes_stream().eventsource();
    loop {
        let item = match stream.next().await {
            Some(item) => item,
            // 流在终态之前就结束了
            None => break,
        };
        let event = match item {
            Ok(event) => event,
            Err(EventStreamError::Transport(_)) if tracker.run_id.is_some() => break,
            Err(err) => {
                let message = format!("SSE 流中断: {}", concise_stream_error(err));
                let error = ApiFailure::from(message).report(emit);
                return Err(error);
            }
        };
        if event.data.trim() == "[DONE]" && tracker.run_id.is_none() {
            tracker.saw_done_marker = true;
        }
        let mut step = tracker.handle(&event.event, &event.data);
        if let Step::Continue(events) = &mut step {
            delegates.project(profile, events);
        }
        if let Step::Complete(events) | Step::Fail(events, _) = &mut step {
            if let Ok(value) = serde_json::from_str::<Value>(&event.data) {
                if let Some(text) = non_empty(&value["pending_steer"]) {
                    events.insert(0, StreamEvent::PendingSteer { text: text.into() });
                }
            }
        }
        match step {
            Step::Continue(events) => events.into_iter().for_each(emit),
            Step::Complete(events) => {
                events.into_iter().for_each(emit);
                break;
            }
            Step::Fail(events, error) => {
                events.into_iter().for_each(emit);
                return Err(error);
            }
        }
    }
    if tracker.saw_terminal {
        return Ok(());
    }

    // 没等到终态事件流就断了（网关崩溃、隧道闪断）。跑到一半的回答不能标成 done。
    if let Some(run_id) = tracker.run_id.clone() {
        // Runs 模式：任务在服务端，查一次真实状态。跑完了就按它收尾，终态里的正文和用量也在状态里；
        // 被取消、失败各归各位；还在跑或者查不到，就是真的断在半路了
        let status = fetch_run_status(client, profile, &run_id).await
            .map_err(|failure| failure.report(emit))?;
        let status = &status;
        // Hermes 的 run_projection 还会以 200 返回未决或仍在排队的任务，不能伪造 HTTP 状态。
        let pending = match status["status"].as_str() {
            Some("unknown") => Some(("unknown_execution", "该轮执行结果未知")),
            Some("queued") => Some(("admission_queued", "服务端已受理并排队")),
            _ => None,
        };
        if let Some((code, message)) = pending {
            return Err(ApiFailure { message: message.into(), status: None, code: Some(code.into()) }.report(emit));
        }
        if tracker.session_id.is_none() {
            tracker.session_id = non_empty(&status["session_id"]).map(str::to_string);
        }
        if let Some(kind) = non_empty(&status["status"]).filter(|kind| is_terminal_status(kind)) {
            if let Some(text) = non_empty(&status["pending_steer"]) {
                emit(StreamEvent::PendingSteer { text: text.into() });
            }
            if is_cancelled(kind, status) {
                emit(tracker.completed(String::new(), false, true));
                return Ok(());
            }
            let incomplete = is_incomplete(kind, status);
            if !incomplete && is_failure(kind) {
                // 服务端记了原因就照它报，没记才按断流报
                let message = stated_error_of(status)
                    .unwrap_or_else(|| RUN_STREAM_ENDED_EARLY.to_string());
                return Err(ApiFailure::stream(status, message).report(emit));
            }
            // 仅在 GET 证实已完成时按原始 UTF-8 前缀补尾。失败、取消和部分结果均不能补发。
            if kind == "completed" && !incomplete && status["completed"] != false
                && status["partial"] != true && status["interrupted"] != true && status["error"].is_null()
            {
                if let Some(tail) = non_empty(&status["output"])
                    .and_then(|output| output.strip_prefix(tracker.emitted_text_buf.as_str()))
                    .filter(|tail| !tail.is_empty())
                {
                    emit(StreamEvent::TextDelta { delta: tail.to_owned() });
                }
            }
            tracker.terminal_events(status, incomplete, false).into_iter().for_each(emit);
            return Ok(());
        }
        return Err(ApiFailure::from(RUN_STREAM_ENDED_EARLY.to_owned()).report(emit));
    }

    // 部分兼容反代只发 [DONE] 不发 response.completed。裸 EOF 不能提交半截响应 id。
    if tracker.has_emitted_text_delta || !tracker.last_response_id.is_empty() {
        if !tracker.saw_done_marker {
            return Err(ApiFailure::from("响应流在终态前断开，执行结果尚未确认".to_owned()).report(emit));
        }
        emit(tracker.completed(tracker.last_response_id.clone(), false, false));
        return Ok(());
    }
    let message = "响应流意外断开，未收到任何内容".to_string();
    let error = ApiFailure::from(message).report(emit);
    Err(error)
}

/// Runs 的事件流在终态之前断开、而且查不到任务已经结束时报给前端的错误
const RUN_STREAM_ENDED_EARLY: &str = "事件流在任务结束前意外断开";

/// 一条 SSE 事件处理后状态机的走向
#[derive(Debug)]
enum Step {
    Continue(Vec<StreamEvent>),
    Complete(Vec<StreamEvent>),
    Fail(Vec<StreamEvent>, ApiFailure),
}

/// 同时认两套事件名：`/v1/responses` 的 `response.*`，以及 `/v1/runs` 的 `tool.*`、`message.*`、`run.*`。
/// 同一个意思在不同小版本里叫法不同，这里把见过的别名都列上。
#[derive(Default)]
struct ResponseTracker {
    last_response_id: String,
    current_tool_call_id: String,
    has_emitted_text_delta: bool,
    emitted_text_buf: String,
    has_emitted_reasoning_delta: bool,
    /// output_item 的 id 到 call_id 的对应关系：参数增量事件只带 item_id，不带 call_id
    call_ids_by_item: HashMap<String, String>,
    session_id: Option<String>,
    /// Runs 模式下是当前 run 的 id；None 表示走的是 Responses
    run_id: Option<String>,
    /// 工具事件没带 tool_call_id 时，用它生成条目的 id
    run_tool_seq: usize,
    /// 最近一个开始了还没结束的工具
    run_open_tool_id: Option<String>,
    run_tools_seen: HashSet<String>,
    // 此类工具只把类别和状态交给 UI，参数和预览不会进入 IPC 或本地对话。
    private_calls: HashMap<String, String>,
    private_finished: HashSet<String>,
    compacting: bool,
    approvals_seen: HashSet<String>,
    last_interim_text: String,
    /// 是否收到过终态事件。流在它之前断开时，这一轮不能当作答完
    saw_terminal: bool,
    saw_done_marker: bool,
}

impl ResponseTracker {
    fn for_run(run_id: String) -> Self {
        Self {
            run_id: Some(run_id),
            ..Self::default()
        }
    }

    fn completed(&self, response_id: String, incomplete: bool, cancelled: bool) -> StreamEvent {
        StreamEvent::Completed {
            response_id,
            run_id: self.run_id.clone(),
            session_id: self.session_id.clone(),
            incomplete,
            cancelled,
        }
    }

    fn activity(&mut self, id: String, name: &str, finished: bool, failed: bool) -> Vec<StreamEvent> {
        if self.private_finished.contains(&id) {
            return Vec::new();
        }
        if finished {
            self.private_finished.insert(id.clone());
        } else if self.private_calls.contains_key(&id) {
            return Vec::new();
        }
        self.private_calls.insert(id, name.to_owned());
        let running = self.private_calls.iter()
            .any(|(key, tool)| tool == name && !self.private_finished.contains(key));
        vec![StreamEvent::Activity { name: name.into(), running, failed }]
    }

    fn handle(&mut self, event: &str, data: &str) -> Step {
        let trimmed = data.trim();
        if trimmed.is_empty() || trimmed == "[DONE]" {
            return Step::Continue(Vec::new());
        }
        let Ok(parsed) = serde_json::from_str::<Value>(data) else {
            return Step::Continue(Vec::new());
        };
        // 排队中的任务在创建响应里还没有会话 id，后面的事件才带出来：见到就记下，收尾时交给前端
        if self.session_id.is_none() {
            if let Some(session_id) = first_str(&parsed, &["session_id"])
                .or_else(|| non_empty(&parsed["run"]["session_id"]))
            {
                self.session_id = Some(session_id.to_string());
            }
        }
        // SSE 的 event 名缺省为 message 时退回 JSON 里的 type（Responses）或 event（Runs）
        let event_type = if !event.is_empty() && event != "message" {
            event
        } else {
            parsed["type"]
                .as_str()
                .or_else(|| parsed["event"].as_str())
                .unwrap_or("")
        };

        let events = match event_type {
            "hermes.status" if self.run_id.is_none() => {
                let running = match parsed["kind"].as_str() {
                    Some("lifecycle") if non_empty(&parsed["text"]).is_some_and(|t| t.starts_with("🗜️ Compacting context — ")) => true,
                    Some("compacted") => false,
                    _ => return Step::Continue(vec![]),
                };
                if self.compacting == running {
                    return Step::Continue(vec![]);
                }
                self.compacting = running;
                vec![StreamEvent::Activity { name: "compact".into(), running, failed: false }]
            }
            "run.queued" | "run.started" => vec![StreamEvent::QueueState { queued: event_type == "run.queued" }],
            "response.created" | "response.in_progress" => {
                let id = response_id_of(&parsed);
                if id.is_empty() || !self.last_response_id.is_empty() {
                    Vec::new()
                } else {
                    self.last_response_id = id.to_string();
                    vec![StreamEvent::Started {
                        response_id: id.to_string(),
                        run_id: None,
                        session_id: self.session_id.clone(),
                    }]
                }
            }

            // ---------- 正文 ----------
            "response.output_text.delta"
            | "assistant.delta"
            | "run.output_text.delta"
            | "text.delta"
            | "message.delta" => match first_str(&parsed, &["delta", "text"]) {
                Some(delta) => {
                    self.has_emitted_text_delta = true;
                    vec![StreamEvent::TextDelta {
                        delta: delta.to_string(),
                    }]
                }
                None => Vec::new(),
            },
            // 工具调用之间的中途评注。already_streamed 说明同一段文字已经走正文增量下发过了
            "message.interim" => {
                let text = first_str(&parsed, &["text", "delta"]).unwrap_or_default();
                if parsed["already_streamed"].as_bool() == Some(true) || text.trim().is_empty()
                    || self.emitted_text_buf.trim_end().ends_with(text.trim_end()) {
                    Vec::new()
                } else {
                    self.last_interim_text = text.to_string();
                    vec![StreamEvent::TextDelta {
                        delta: format!("{text}\n\n"),
                    }]
                }
            }

            // ---------- 思考 ----------
            "response.reasoning.delta"
            | "response.reasoning_summary_text.delta"
            | "reasoning.delta"
            | "thinking.delta"
            | "reasoning.available" => match first_str(&parsed, &["delta", "text"]) {
                Some(delta) => {
                    self.has_emitted_reasoning_delta = true;
                    vec![StreamEvent::ReasoningDelta {
                        delta: delta.to_string(),
                    }]
                }
                None => Vec::new(),
            },

            // ---------- 工具参数增量 ----------
            "response.function_call_arguments.delta"
            | "response.function_call.arguments.delta"
            | "tool.arguments.delta"
            | "function_call_arguments.delta" => {
                // 认不出属于哪个工具调用的增量直接丢弃，前端同样对不上条目
                let call_id = self.resolve_call_id(&parsed);
                match non_empty(&parsed["delta"]) {
                    Some(delta) if !call_id.is_empty() && !self.private_calls.contains_key(&call_id) => vec![StreamEvent::ToolCallArgsDelta {
                        call_id,
                        delta: delta.to_string(),
                    }],
                    _ => Vec::new(),
                }
            }

            "response.output_item.added"
            | "response.output_item.done"
            | "output_item.added"
            | "output_item.done" => {
                let item = &parsed["item"];
                let is_done = event_type.ends_with(".done");
                match item["type"].as_str().unwrap_or("") {
                    "function_call" => {
                        let call_id = non_empty(&item["call_id"])
                            .or_else(|| non_empty(&item["id"]))
                            .unwrap_or("")
                            .to_string();
                        if let Some(item_id) = non_empty(&item["id"]) {
                            self.call_ids_by_item
                                .insert(item_id.to_string(), call_id.clone());
                        }
                        self.current_tool_call_id = call_id.clone();
                        let name = item["name"].as_str().unwrap_or("");
                        if matches!(name, "memory" | "skill_manage") {
                            return Step::Continue(self.activity(call_id, name, is_done, false));
                        }
                        vec![StreamEvent::ToolCallStarted {
                            call_id,
                            name: item["name"].as_str().unwrap_or("").to_string(),
                            arguments: arguments_text(&item["arguments"]),
                        }]
                    }
                    "function_call_output" => {
                        // added 阶段 output 还是 null，工具此刻并没有结束；
                        // 只有 done 事件，或者 output 已经带上内容，才算拿到结果
                        if !is_done && item["output"].is_null() {
                            Vec::new()
                        } else {
                            let call_id = self.call_id_for_output(item, &parsed);
                            if let Some(name) = self.private_calls.get(&call_id).cloned() {
                                return Step::Continue(self.activity(call_id, &name, true, false));
                            }
                            vec![StreamEvent::ToolCallFinished {
                                call_id,
                                output: collect_text(&item["output"]),
                            }]
                        }
                    }
                    "reasoning" if is_done && !self.has_emitted_reasoning_delta => {
                        let mut summary = collect_text(&item["summary"]);
                        if summary.is_empty() {
                            summary = collect_text(&item["content"]);
                        }
                        if summary.is_empty() {
                            Vec::new()
                        } else {
                            vec![StreamEvent::ReasoningDelta { delta: summary }]
                        }
                    }
                    "message" if is_done && !self.has_emitted_text_delta => {
                        let text = collect_text(&item["content"]);
                        if text.is_empty() {
                            Vec::new()
                        } else {
                            vec![StreamEvent::TextDelta { delta: text }]
                        }
                    }
                    _ => Vec::new(),
                }
            }

            // ---------- Runs 事件流的工具进度 ----------
            "tool.started" | "tool_call.started" | "tool.start" => self.run_tool_started(&parsed),
            "tool.completed" | "tool_call.completed" | "tool.done" | "tool.result" => {
                self.run_tool_completed(&parsed)
            }

            // ---------- 高危命令审批 ----------
            "approval.request" | "run.waiting_for_approval" | "approval.required" => {
                self.approval_requested(&parsed)
            }
            "approval.responded" | "approval.resolved" | "approval.settled" => {
                vec![StreamEvent::ApprovalResolved {
                    approval_id: first_str(&parsed, &["approval_id", "request_id", "prompt_id", "id"])
                        .unwrap_or_default()
                        .to_string(),
                    choice: first_str(&parsed, &["choice", "decision"])
                        .unwrap_or("resolved")
                        .to_string(),
                }]
            }

            // ---------- 终态 ----------
            "response.completed"
            | "response.incomplete"
            | "run.completed"
            | "run.incomplete"
            | "run.cancelled"
            | "run.canceled"
            | "response.cancelled"
            | "response.canceled"
            | "run.failed"
            | "response.failed"
            | "error"
            | "run.error"
            | "run.timeout"
            | "run.interrupted" => {
                self.saw_terminal = true;
                // 在 CLI 或别处被取消的任务：这一轮是 cancelled，不当作答完
                if is_cancelled(event_type, &parsed) {
                    return Step::Complete(vec![self.completed(String::new(), false, true)]);
                }
                // 撞上步数上限不算失败：已有的回答保留，界面给出"继续执行"
                let incomplete = is_incomplete(event_type, &parsed);
                if !incomplete && is_failure(event_type) {
                    let error = ApiFailure::stream(&parsed, error_message_of(&parsed));
                    return Step::Fail(vec![error.event()], error);
                }
                return Step::Complete(self.terminal_events(&parsed, incomplete, true));
            }

            // HTTP 只有委派工具本身，没有当前共享会话的子代理权限。
            _ => Vec::new(),
        };
        // 包含真正显示的评注及分隔符，严禁模糊匹配后拼接相似正文。
        for event in &events {
            if let StreamEvent::TextDelta { delta } = event {
                self.emitted_text_buf.push_str(delta);
            }
        }
        Step::Continue(events)
    }

    fn resolve_call_id(&self, parsed: &Value) -> String {
        if let Some(call_id) = non_empty(&parsed["call_id"]) {
            return call_id.to_string();
        }
        if let Some(item_id) = non_empty(&parsed["item_id"]) {
            if let Some(call_id) = self.call_ids_by_item.get(item_id) {
                return call_id.clone();
            }
        }
        self.current_tool_call_id.clone()
    }

    /// 工具结果对应的 call_id。结果条目不一定带 call_id，按
    /// `item.call_id` → `item.id` 在映射表里的记录 → 事件自身的 call_id / item_id / 当前工具 逐级回退，
    /// 否则前端对不上是哪一次调用的输出。
    fn call_id_for_output(&self, item: &Value, parsed: &Value) -> String {
        non_empty(&item["call_id"])
            .map(str::to_string)
            .or_else(|| {
                non_empty(&item["id"]).and_then(|item_id| self.call_ids_by_item.get(item_id).cloned())
            })
            .unwrap_or_else(|| self.resolve_call_id(parsed))
    }

    /// 终态事件：先补上没有以增量下发的那部分正文，再报用量，最后通知前端这一轮结束。
    fn terminal_events(&mut self, parsed: &Value, incomplete: bool, include_output: bool) -> Vec<StreamEvent> {
        let mut events = Vec::new();
        // Runs 的终态自带完整回答。正文没有以增量下发时（或只剩步数用尽后的总结）在这里补上，
        // 已经作为中途评注出现过的同一段文字不再重复。
        if include_output && !self.has_emitted_text_delta {
            if let Some(output) = non_empty(&parsed["output"]) {
                if output.trim() != self.last_interim_text.trim() {
                    events.push(StreamEvent::TextDelta {
                        delta: output.to_string(),
                    });
                }
            }
        }
        if let Some(usage) = usage_event(parsed) {
            events.push(usage);
        }
        if self.run_id.is_none() {
            let id = response_id_of(parsed);
            if !id.is_empty() {
                self.last_response_id = id.to_string();
            }
        }
        events.push(self.completed(self.last_response_id.clone(), incomplete, false));
        events
    }

    fn run_tool_started(&mut self, parsed: &Value) -> Vec<StreamEvent> {
        let call_id = match run_tool_call_id(parsed) {
            Some(call_id) => call_id,
            None => {
                self.run_tool_seq += 1;
                format!("run_tool_{}", self.run_tool_seq)
            }
        };
        let name = first_str(parsed, &["tool", "tool_name", "name"])
            .unwrap_or("tool")
            .to_string();
        if matches!(name.as_str(), "memory" | "skill_manage") {
            return self.activity(call_id, &name, false, false);
        }
        let arguments = match parsed.get("arguments").or_else(|| parsed.get("args")) {
            Some(Value::String(text)) => text.clone(),
            Some(value @ Value::Object(_)) => value.to_string(),
            _ => first_str(parsed, &["preview"]).unwrap_or_default().to_string(),
        };
        self.run_tools_seen.insert(call_id.clone());
        self.run_open_tool_id = Some(call_id.clone());
        vec![StreamEvent::ToolCallStarted {
            call_id,
            name,
            arguments,
        }]
    }

    fn run_tool_completed(&mut self, parsed: &Value) -> Vec<StreamEvent> {
        let explicit = run_tool_call_id(parsed);
        let named = first_str(parsed, &["tool", "tool_name", "name"]);
        let tracked = explicit.as_ref().and_then(|id| self.private_calls.get(id)).cloned();
        if let Some(name @ ("memory" | "skill_manage")) = tracked.as_deref().or(named) {
            // 旧网关未带 id 时仅匹配同名调用，不能误结束另一个并发工具。
            let id = explicit.or_else(|| self.private_calls.iter()
                .find(|(id, tool)| *tool == name && !self.private_finished.contains(*id))
                .map(|(id, _)| id.clone()));
            return match id {
                Some(id) => self.activity(id, name, true, parsed["error"] == true),
                None if parsed["error"] == true => vec![StreamEvent::Activity { name: name.into(), running: false, failed: true }],
                None => vec![],
            };
        }
        // 没带 id 的结束事件对应当前最近一个还没结束的工具
        let mut call_id = match run_tool_call_id(parsed) {
            Some(call_id) => Some(call_id),
            None => self.run_open_tool_id.clone(),
        }
        .unwrap_or_default();
        let mut events = Vec::new();
        if !self.run_tools_seen.contains(&call_id) {
            // 对不上任何已开始的工具：补一条开始事件，前端才有条目可以挂结果
            if call_id.is_empty() {
                self.run_tool_seq += 1;
                call_id = format!("run_tool_{}", self.run_tool_seq);
            }
            self.run_tools_seen.insert(call_id.clone());
            events.push(StreamEvent::ToolCallStarted {
                call_id: call_id.clone(),
                name: first_str(parsed, &["tool", "tool_name", "name"])
                    .unwrap_or("tool")
                    .to_string(),
                arguments: String::new(),
            });
        }
        if self.run_open_tool_id.as_deref() == Some(call_id.as_str()) {
            self.run_open_tool_id = None;
        }
        events.push(StreamEvent::ToolCallFinished {
            call_id,
            output: run_tool_output(parsed),
        });
        events
    }

    fn approval_requested(&mut self, parsed: &Value) -> Vec<StreamEvent> {
        let run_id = self.run_id.clone().unwrap_or_default();
        // 具体是哪一条审批：不同版本的字段名不一样，都对不上时只有 run 级别的审批
        let approval_id = first_str(parsed, &["approval_id", "request_id", "prompt_id", "id"])
            .unwrap_or(&run_id)
            .to_string();
        // 重连重放时同一条审批会出现多次，卡片只弹一次
        if !self.approvals_seen.insert(approval_id.clone()) {
            return Vec::new();
        }
        if let Some(generation) = parsed["execution_generation"].as_i64() {
            remember_approval_generation(&run_id, &approval_id, generation);
        }
        vec![StreamEvent::ApprovalRequested {
            choices: None,
            run_id,
            approval_id,
            tool_name: first_str(parsed, &["tool_name", "tool"])
                .unwrap_or("terminal")
                .to_string(),
            command_preview: first_str(parsed, &["command", "description", "prompt"])
                .unwrap_or_default()
                .to_string(),
            detail: serde_json::to_string_pretty(parsed).unwrap_or_else(|_| parsed.to_string()),
        }]
    }
}

fn run_tool_call_id(parsed: &Value) -> Option<String> {
    first_str(parsed, &["tool_call_id", "call_id", "tool_call"]).map(str::to_string)
}

fn run_tool_output(parsed: &Value) -> String {
    if let Some(text) = first_str(parsed, &["preview", "output", "result", "text"]) {
        return text.to_string();
    }
    match parsed.get("result").or_else(|| parsed.get("output")) {
        Some(value) if !value.is_null() => collect_text(value),
        _ if parsed["error"].as_bool() == Some(true) => "工具执行出错".to_string(),
        _ => String::new(),
    }
}

/// 终态是不是失败了。事件名（`run.failed`）和 run 状态（`failed`）用的是同一个词。
fn is_failure(event_type: &str) -> bool {
    let kind = event_type.rsplit('.').next().unwrap_or(event_type);
    matches!(kind, "failed" | "error" | "timeout" | "interrupted")
}

/// 终态是不是被取消的：事件名或状态字段写着 cancelled / canceled。
/// 两套事件里状态的落点不一样，依次看事件自身、`run` 和 `response`。
fn is_cancelled(event_type: &str, parsed: &Value) -> bool {
    let kind = event_type.rsplit('.').next().unwrap_or(event_type);
    matches!(kind, "cancelled" | "canceled")
        || matches!(
            non_empty(&parsed["status"])
                .or_else(|| non_empty(&parsed["run"]["status"]))
                .or_else(|| non_empty(&parsed["response"]["status"])),
            Some("cancelled") | Some("canceled")
        )
}

/// `GET /v1/runs/{id}` 报的这个状态是不是终态。还在排队、运行、等审批的都不算。
fn is_terminal_status(status: &str) -> bool {
    matches!(
        status,
        "completed"
            | "incomplete"
            | "cancelled"
            | "canceled"
            | "failed"
            | "error"
            | "timeout"
            | "interrupted"
    )
}

/// 这一轮是不是没做完就停了：事件名或状态写着 incomplete，
/// 或者 Hermes 把撞上步数上限的那一轮报成了失败。
fn is_incomplete(event_type: &str, parsed: &Value) -> bool {
    let status = non_empty(&parsed["status"])
        .or_else(|| non_empty(&parsed["response"]["status"]))
        .or_else(|| non_empty(&parsed["run"]["status"]));
    if event_type.ends_with("incomplete") || status == Some("incomplete") {
        return true;
    }
    if parsed["incomplete"].as_bool() == Some(true) {
        return true;
    }
    let reason = parsed["turn_exit_reason"]
        .as_str()
        .or_else(|| parsed["response"]["turn_exit_reason"].as_str())
        .unwrap_or("");
    reason.starts_with("max_iterations_reached") || reason.starts_with("max_turns")
}

/// 终态事件里的用量。字段名在 Responses 与 Runs 两套里各有一种写法。
pub(crate) fn usage_event(parsed: &Value) -> Option<StreamEvent> {
    let usage = parsed
        .get("usage")
        .filter(|usage| usage.is_object())
        .or_else(|| parsed.pointer("/response/usage").filter(|usage| usage.is_object()))?;
    let pick = |keys: &[&str]| keys.iter().find_map(|key| usage[*key].as_u64());
    let input_tokens = pick(&["input_tokens", "prompt_tokens"])?;
    let output_tokens = pick(&["output_tokens", "completion_tokens"])?;
    let total_tokens = pick(&["total_tokens"]).unwrap_or(input_tokens + output_tokens);
    (input_tokens + output_tokens + total_tokens > 0).then_some(StreamEvent::Usage {
        input_tokens,
        output_tokens,
        total_tokens,
    })
}

/// 审批请求所属的执行代次。开着会话权限管理的网关要求审批请求体带上它，
/// 而它只出现在 approval.request 事件里，所以按 run 和审批 id 记下来备用。
fn approval_generations() -> &'static StdMutex<HashMap<String, i64>> {
    static CACHE: OnceLock<StdMutex<HashMap<String, i64>>> = OnceLock::new();
    CACHE.get_or_init(|| StdMutex::new(HashMap::new()))
}

fn approval_cache_key(run_id: &str, approval_id: &str) -> String {
    format!("{run_id}/{approval_id}")
}

fn remember_approval_generation(run_id: &str, approval_id: &str, generation: i64) {
    let mut cache = approval_generations().lock().unwrap_or_else(|e| e.into_inner());
    // 用完就删的缓存，留个上限兜底
    if cache.len() >= 64 {
        cache.clear();
    }
    cache.insert(approval_cache_key(run_id, approval_id), generation);
}

/// 这条审批记下的执行代次。只读不删：请求没送到的话，重试时还要拿它拼请求体。
fn peek_approval_generation(run_id: &str, approval_id: &str) -> Option<i64> {
    approval_generations()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&approval_cache_key(run_id, approval_id))
        .copied()
}

/// 服务端收下了审批结果，记下的执行代次才用完
fn clear_approval_generation(run_id: &str, approval_id: &str) {
    approval_generations()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&approval_cache_key(run_id, approval_id));
}

async fn fetch_run_status(client: &Client, profile: &ProfileConfig, run_id: &str) -> Result<Value, ApiFailure> {
    let unavailable = || ApiFailure::from(RUN_STREAM_ENDED_EARLY.to_owned());
    let response = client
        .get(format!(
            "{}/v1/runs/{}",
            profile.base_url,
            encode_path(run_id)
        ))
        .bearer_auth(&profile.api_key)
        .timeout(PROBE_TIMEOUT)
        .send()
        .await
        .map_err(|_| unavailable())?;
    if !response.status().is_success() {
        let status = response.status();
        let body = response.text().await.unwrap_or_default();
        return Err(ApiFailure::http(None, status, &profile.redact(&body)));
    }
    let status = response.json::<Value>().await.map_err(|_| unavailable())?;
    if !status.is_object() || non_empty(&status["run_id"]).is_some_and(|id| id != run_id) {
        return Err(unavailable());
    }
    Ok(status)
}

async fn post_json(
    client: &Client,
    url: &str,
    api_key: &str,
    body: &Value,
) -> Result<reqwest::Response, reqwest::Error> {
    client
        .post(url)
        .bearer_auth(api_key)
        .timeout(CONTROL_TIMEOUT)
        .json(body)
        .send()
        .await
}

/// `POST /v1/runs/{run_id}/stop`。404、已结束之类的情况都算达到目的，不为难调用方。
pub async fn stop_run(client: &Client, profile: &ProfileConfig, run_id: &str) -> Result<(), String> {
    let response = post_json(
        client,
        &format!("{}/v1/runs/{}/stop", profile.base_url, encode_path(run_id)),
        &profile.api_key,
        &json!({}),
    )
    .await;
    match response {
        Ok(_) => Ok(()),
        Err(err) => Err(format!("停止远端任务失败: {}", concise_error(err))),
    }
}

/// `POST /v1/runs/{run_id}/steer`，在下一个工具边界把补充指令注入正在运行的任务。
pub async fn steer_run(
    client: &Client,
    profile: &ProfileConfig,
    run_id: &str,
    text: &str,
) -> Result<(), ApiFailure> {
    let url = format!("{}/v1/runs/{}/steer", profile.base_url, encode_path(run_id));
    let response = post_json(client, &url, &profile.api_key, &json!({ "text": text })).await
        .map_err(|err| format!("插话失败: {}", concise_error(err)))?;
    let status = response.status();
    let body = profile.redact(&response.text().await.unwrap_or_default());
    if !status.is_success() {
        return Err(ApiFailure::http(None, status, &body));
    }
    let ack = serde_json::from_str::<Value>(&body).unwrap_or_default();
    if ack["accepted"] != true {
        return Err(ApiFailure::stream(&ack, "服务端未确认接收插话".into()));
    }
    Ok(())
}

/// `POST /v1/runs/{run_id}/approval`，回答一条挂起的审批。
///
/// 两种服务端形态都要对得上：
/// - 普通模式：`choice` 与 `decision` 同值并传，另带 `approval_id` / `request_id`；
/// - 会话权限管理模式：服务端要求请求体的字段**恰好**是 `request_id`、`execution_generation`、`choice`，
///   多一个都会被拒（invalid_params）。这种模式下审批事件里带着执行代次，按它拼请求。
pub async fn respond_run_approval(
    client: &Client,
    profile: &ProfileConfig,
    run_id: &str,
    approval_id: Option<&str>,
    choice: &str,
) -> Result<(), String> {
    let url = format!(
        "{}/v1/runs/{}/approval",
        profile.base_url,
        encode_path(run_id)
    );
    // 对不上具体审批时 approval_id 只是拿 run_id 兜底的展示值，不能拿它去指认某一条请求
    let explicit_id = approval_id
        .map(str::trim)
        .filter(|id| !id.is_empty() && *id != run_id);
    let scoped = |id: &str, generation: i64| {
        json!({ "request_id": id, "execution_generation": generation, "choice": choice })
    };

    // 发之前只读执行代次，不在这里删：网络超时发失败的话，第二次点还要用它
    let response = match explicit_id {
        Some(id) => match peek_approval_generation(run_id, id) {
            Some(generation) => post_json(client, &url, &profile.api_key, &scoped(id, generation)).await,
            None => {
                let mut body = json!({ "choice": choice, "decision": choice, "approval_id": explicit_id });
                body["request_id"] = json!(id);
                post_json(client, &url, &profile.api_key, &body).await
            }
        },
        None => {
            let body = json!({ "choice": choice, "decision": choice, "approval_id": explicit_id });
            post_json(client, &url, &profile.api_key, &body).await
        }
    };
    // 服务端收下了，记下的执行代次才算用完
    let accepted = || {
        if let Some(id) = explicit_id {
            clear_approval_generation(run_id, id);
        }
    };

    match response {
        Ok(response) if response.status().is_success() => {
            accepted();
            Ok(())
        }
        Ok(response) => {
            let status = response.status();
            let detail = response.text().await.unwrap_or_default();
            let Some(id) = explicit_id else {
                return Err(describe_http_failure(status, &profile.redact(&detail)));
            };
            // 网关要的是会话权限管理那套字段，但事件里没带执行代次：查一次 run 状态再重发
            if error_code_of(&detail).as_deref() != Some("invalid_params") {
                return Err(describe_http_failure(status, &profile.redact(&detail)));
            }
            let Some(generation) = fetch_run_status(client, profile, run_id)
                .await.ok()
                .and_then(|status| status["execution_generation"].as_i64())
            else {
                return Err(describe_http_failure(status, &profile.redact(&detail)));
            };
            match post_json(client, &url, &profile.api_key, &scoped(id, generation)).await {
                Ok(response) if response.status().is_success() => {
                    accepted();
                    Ok(())
                }
                Ok(response) => {
                    let status = response.status();
                    let detail = response.text().await.unwrap_or_default();
                    Err(describe_http_failure(status, &profile.redact(&detail)))
                }
                Err(err) => Err(format!("提交审批结果失败: {}", concise_error(err))),
            }
        }
        Err(err) => Err(format!("提交审批结果失败: {}", concise_error(err))),
    }
}

fn node_down(profile: &ProfileConfig, error: String) -> ConnectionStatus {
    ConnectionStatus {
        ok: false,
        latency_ms: None,
        active_model: profile.model.clone(),
        error: Some(error),
        capabilities: NodeCapabilities::default(),
    }
}

fn is_auth_failure(status: reqwest::StatusCode) -> bool {
    status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN
}

/// 去掉 URL 等噪音，只留最内层原因
pub(crate) fn concise_error(err: reqwest::Error) -> String {
    if err.is_timeout() {
        return "请求超时".to_string();
    }
    let is_connect = err.is_connect();
    let text = err.without_url().to_string();
    let root = text.rsplit(": ").next().unwrap_or(text.as_str()).trim();
    if is_connect {
        format!("无法连接 ({root})")
    } else {
        format!("请求失败 ({root})")
    }
}

fn concise_stream_error(err: EventStreamError<reqwest::Error>) -> String {
    match err {
        EventStreamError::Transport(err) => concise_error(err),
        EventStreamError::Utf8(err) => format!("响应不是合法的 UTF-8 ({err})"),
        EventStreamError::Parser(err) => format!("响应不是合法的 SSE ({err})"),
    }
}

pub(crate) fn describe_http_failure(status: reqwest::StatusCode, body: &str) -> String {
    let code = status.as_u16();
    if is_auth_failure(status) {
        return format!("API Key 认证失败 ({code})");
    }
    // 服务端通常回 JSON，尽量只取 message 字段
    let detail = serde_json::from_str::<Value>(body)
        .map(|parsed| error_message_of(&parsed))
        .unwrap_or_else(|_| body.trim().to_string());
    let detail = truncate(&detail, ERROR_DETAIL_LIMIT);
    if detail.is_empty() {
        format!("Hermes 返回 HTTP {code}")
    } else {
        format!("Hermes 返回 HTTP {code}: {detail}")
    }
}

fn response_id_of(parsed: &Value) -> &str {
    parsed["response"]["id"]
        .as_str()
        .or_else(|| parsed["id"].as_str())
        .unwrap_or("")
}

fn non_empty(value: &Value) -> Option<&str> {
    value.as_str().filter(|s| !s.is_empty())
}

/// 依次看几个字段，返回第一个非空字符串
fn first_str<'a>(value: &'a Value, keys: &[&str]) -> Option<&'a str> {
    keys.iter().find_map(|key| non_empty(&value[*key]))
}

/// 错误正文里的机器可读错误码
fn error_code_of(detail: &str) -> Option<String> {
    let parsed = serde_json::from_str::<Value>(detail).ok()?;
    non_empty(&parsed["error"]["code"])
        .or_else(|| non_empty(&parsed["code"]))
        .or_else(|| non_empty(&parsed["response"]["error"]["code"]))
        .map(str::to_string)
}

/// 把文本拼成一段：本身是字符串则原样返回；`[{"text": "..."}]` 形式的片段数组用换行连接。
/// tool 输出和 reasoning 的 summary 都可能是这两种形态之一，片段里的 `summary_text` 同样算文本。
/// 其余非空的 JSON（对象、数组、数字、布尔）不再丢成空串，而是序列化成带缩进的 JSON。
pub(crate) fn collect_text(value: &Value) -> String {
    match value {
        Value::Null => String::new(),
        Value::String(text) => text.clone(),
        Value::Array(parts) if parts.is_empty() => String::new(),
        Value::Array(parts) => {
            let texts: Vec<&str> = parts
                .iter()
                .filter_map(|part| part["text"].as_str().or_else(|| part["summary_text"].as_str()))
                .collect();
            if texts.is_empty() {
                serde_json::to_string_pretty(value).unwrap_or_else(|_| value.to_string())
            } else {
                texts.join("\n")
            }
        }
        other => serde_json::to_string_pretty(other).unwrap_or_else(|_| other.to_string()),
    }
}

/// 工具参数通常是一段 JSON 字符串，但有的版本直接给 JSON 对象；后者转成紧凑的 JSON 字符串。
fn arguments_text(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

/// 服务端自己给出的失败原因；没给就是 None
fn stated_error_of(parsed: &Value) -> Option<String> {
    for candidate in [
        &parsed["error"]["message"],
        &parsed["response"]["error"]["message"],
        &parsed["message"],
        &parsed["detail"],
        &parsed["error"],
    ] {
        if let Some(text) = non_empty(candidate) {
            return Some(text.trim().to_string());
        }
    }
    parsed
        .get("error")
        .filter(|err| err.is_object())
        .map(|err| truncate(&err.to_string(), ERROR_DETAIL_LIMIT))
}

fn error_message_of(parsed: &Value) -> String {
    stated_error_of(parsed).unwrap_or_else(|| "Hermes 返回了错误事件".to_string())
}

fn truncate(text: &str, max_chars: usize) -> String {
    let text = text.trim();
    let mut out: String = text.chars().take(max_chars).collect();
    if text.chars().count() > max_chars {
        out.push('…');
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Duration;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::{TcpListener, TcpStream};

    // ---------- 夹具 ----------

    const PNG: &str = "data:image/png;base64,iVBORw0KGgo=";
    const SESSION_KEY: &str = "sk_test";

    fn profile(base_url: &str) -> ProfileConfig {
        ProfileConfig {
            id: "local".to_string(),
            name: "Local Hermes".to_string(),
            base_url: base_url.to_string(),
            api_key: "test-key".to_string(),
            provider: None, reasoning_effort: None, reasoning_models: vec![],
            bot_keys: Default::default(),
            model: "hermes-agent".to_string(),
            ssh_tunnel: None,
            transport: None,
        }
    }

    fn payload(prompt: &str, previous: Option<&str>) -> SendMessagePayload {
        SendMessagePayload {
            request_id: "req_1".to_string(),
            prompt: prompt.to_string(),
            images: Vec::new(),
            previous_response_id: previous.map(str::to_string),
            session_key: SESSION_KEY.to_string(),
            working_dir: None,
            workspace_context: None,
            ssh_refs: None,
            model_override: None,
            provider_override: None,
            pin_session_model: false,
            reasoning_effort: None,
            skill_hint: None,
            session_id: None,
            conversation_history: Vec::new(),
            bot_id: None,
        }
    }

    fn handle(tracker: &mut ResponseTracker, event: &str, data: &Value) -> Step {
        tracker.handle(event, &data.to_string())
    }

    fn continuing(tracker: &mut ResponseTracker, event: &str, data: &Value) -> Vec<StreamEvent> {
        match handle(tracker, event, data) {
            Step::Continue(events) => events,
            step => panic!("应为 Continue，实际为 {step:?}"),
        }
    }

    /// 没人在监听的本地端口，用来验证连不上时的报错
    fn closed_port() -> u16 {
        crate::test_support::unique_port()
    }

    type Reply = (u16, Vec<(&'static str, String)>, Vec<Vec<u8>>);
    type RequestLog = Arc<StdMutex<Vec<(String, Vec<u8>)>>>;

    /// 起一个只回固定内容的本地 HTTP 服务，记录收到的请求头与请求体
    async fn spawn_mock<F>(respond: F) -> (String, RequestLog)
    where
        F: Fn(&str, &[u8]) -> Reply + Send + Sync + 'static,
    {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base_url = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
        let log: RequestLog = Arc::default();
        let respond = Arc::new(respond);
        let server_log = log.clone();
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                let log = server_log.clone();
                let respond = respond.clone();
                tokio::spawn(async move {
                    if let Some((head, body)) = read_request(&mut socket).await {
                        log.lock().unwrap().push((head.clone(), body.clone()));
                        let (status, headers, chunks) = respond(&head, &body);
                        write_response(&mut socket, status, headers, chunks).await;
                    }
                });
            }
        });
        (base_url, log)
    }

    async fn read_request(socket: &mut TcpStream) -> Option<(String, Vec<u8>)> {
        let mut buf = Vec::new();
        let mut chunk = [0u8; 8192];
        let head_end = loop {
            if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                break pos + 4;
            }
            let n = socket.read(&mut chunk).await.ok()?;
            if n == 0 {
                return None;
            }
            buf.extend_from_slice(&chunk[..n]);
        };
        let head = String::from_utf8_lossy(&buf[..head_end]).to_string();
        let content_length = head
            .to_ascii_lowercase()
            .split("content-length:")
            .nth(1)
            .and_then(|rest| rest.split(['\r', '\n']).next())
            .and_then(|value| value.trim().parse::<usize>().ok())
            .unwrap_or(0);
        while buf.len() < head_end + content_length {
            let n = socket.read(&mut chunk).await.ok()?;
            if n == 0 {
                break;
            }
            buf.extend_from_slice(&chunk[..n]);
        }
        Some((head, buf[head_end..].to_vec()))
    }

    async fn write_response(
        socket: &mut TcpStream,
        status: u16,
        headers: Vec<(&'static str, String)>,
        chunks: Vec<Vec<u8>>,
    ) {
        let mut response = format!("HTTP/1.1 {status} X\r\nconnection: close\r\n").into_bytes();
        for (name, value) in headers {
            response.extend_from_slice(format!("{name}: {value}\r\n").as_bytes());
        }
        response.extend_from_slice(b"\r\n");
        let _ = socket.write_all(&response).await;
        for chunk in chunks {
            // 分块之间留一点间隔，让多字节字符和事件边界真的跨 TCP 段
            tokio::time::sleep(Duration::from_millis(5)).await;
            if socket.write_all(&chunk).await.is_err() {
                break;
            }
        }
        let _ = socket.shutdown().await;
    }

    fn sse(event: &str, data: &Value) -> Vec<u8> {
        format!("event: {event}\ndata: {data}\n\n").into_bytes()
    }

    /// Runs 事件流的帧格式：id、event、data 三行
    fn run_frame(seq: usize, event: &str, data: &Value) -> Vec<u8> {
        format!("id: {seq}\nevent: {event}\ndata: {data}\n\n").into_bytes()
    }

    /// Runs 事件流的载荷：信封字段 + 各事件自己的字段
    fn run_event(event: &str, fields: Value) -> Value {
        let mut data = json!({ "event": event, "run_id": "run_abc", "timestamp": 1.0 });
        if let Value::Object(extra) = fields {
            for (key, value) in extra {
                data[key] = value;
            }
        }
        data
    }

    fn json_reply(status: u16, body: &str) -> Reply {
        (
            status,
            vec![
                ("content-type", "application/json".to_string()),
                ("content-length", body.len().to_string()),
            ],
            vec![body.as_bytes().to_vec()],
        )
    }

    fn sse_reply(chunks: Vec<Vec<u8>>) -> Reply {
        (
            200,
            vec![("content-type", "text/event-stream".to_string())],
            chunks,
        )
    }

    /// 按 path 前缀回固定 JSON，都不匹配时回 404
    fn route_json(head: &str, routes: &[(&str, u16, &str)]) -> Reply {
        let path = head.split_whitespace().nth(1).unwrap_or("");
        for (prefix, status, body) in routes {
            if path.starts_with(prefix) {
                return json_reply(*status, body);
            }
        }
        json_reply(404, "{\"error\":{\"message\":\"not found\"}}")
    }

    /// 请求行里的方法与路径
    fn request_target(head: &str) -> (String, String) {
        let mut parts = head.split_whitespace();
        (
            parts.next().unwrap_or("").to_string(),
            parts.next().unwrap_or("").to_string(),
        )
    }

    fn requests(log: &RequestLog) -> Vec<(String, Vec<u8>)> {
        log.lock().unwrap().clone()
    }

    /// 请求头是否包含某一行（大小写不敏感）
    fn has_header(head: &str, line: &str) -> bool {
        head.to_ascii_lowercase().contains(&format!("{}\r\n", line.to_ascii_lowercase()))
    }

    fn body_json(head_body: &(String, Vec<u8>)) -> Value {
        serde_json::from_slice(&head_body.1).unwrap_or(Value::Null)
    }

    async fn run_stream(base_url: &str, previous: Option<&str>) -> (Result<(), String>, Vec<StreamEvent>) {
        run_responses(base_url, payload("你好", previous)).await
    }

    async fn run_responses(
        base_url: &str,
        payload: SendMessagePayload,
    ) -> (Result<(), String>, Vec<StreamEvent>) {
        let emitted: StdMutex<Vec<StreamEvent>> = StdMutex::new(Vec::new());
        let result = stream_via_responses_api(
            Client::new(),
            profile(base_url),
            &payload,
            &|event| emitted.lock().unwrap().push(event),
        )
        .await;
        (result.map_err(|e| e.message), emitted.into_inner().unwrap())
    }

    /// 用给定的节点配置走完整入口（能力位按全支持算）
    async fn run_turn_on(
        node: &ProfileConfig,
        payload: SendMessagePayload,
    ) -> (Result<(), String>, Vec<StreamEvent>) {
        let emitted: StdMutex<Vec<StreamEvent>> = StdMutex::new(Vec::new());
        let result = execute_agent_turn_with(
            Client::new(),
            node.clone(),
            all_runs(),
            payload,
            Arc::new(Mutex::new(None)),
            &|event| emitted.lock().unwrap().push(event),
        )
        .await;
        (result.map_err(|e| e.message), emitted.into_inner().unwrap())
    }

    /// 走完整的入口：按能力位自动选传输，run_id 写进 slot
    async fn run_turn(
        base_url: &str,
        caps: NodeCapabilities,
        payload: SendMessagePayload,
    ) -> (Result<(), String>, Vec<StreamEvent>, Option<String>) {
        let emitted: StdMutex<Vec<StreamEvent>> = StdMutex::new(Vec::new());
        let slot = Arc::new(Mutex::new(None));
        let result = execute_agent_turn_with(
            Client::new(),
            profile(base_url),
            caps,
            payload,
            slot.clone(),
            &|event| emitted.lock().unwrap().push(event),
        )
        .await;
        let run_id = slot.lock().await.clone();
        (result.map_err(|e| e.message), emitted.into_inner().unwrap(), run_id)
    }

    fn all_runs() -> NodeCapabilities {
        NodeCapabilities {
            supports_runs: true,
            supports_approvals: true,
            supports_steer: true,
            supports_sessions_api: true,
            supports_jobs_api: true,
        }
    }

    const REAL_CAPABILITIES: &str = r#"{
        "object": "hermes.api_server.capabilities", "platform": "hermes-agent", "model": "hermes-agent",
        "auth": {"type": "bearer", "required": true},
        "runtime": {"mode": "server_agent", "tool_execution": "server", "split_runtime": false},
        "features": {
            "chat_completions": true, "responses_api": true, "run_submission": true,
            "runs_idempotency": {"supported": true, "durable": true, "retention_seconds": 86400},
            "run_status": true, "run_events_sse": true, "run_stop": true, "run_steer": true,
            "run_approval_response": true, "tool_progress_events": true, "approval_events": true,
            "session_resources": true, "model_options": true, "session_fork": true,
            "reasoning_streaming": true, "admin_config_rw": false, "jobs_admin": false,
            "skills_api": true, "session_key_header": "X-Hermes-Session-Key",
            "run_unknown_resolution": true, "run_cancel": true, "run_if_busy": true
        },
        "endpoints": {
            "runs": {"method": "POST", "path": "/v1/runs"},
            "run_events": {"method": "GET", "path": "/v1/runs/{run_id}/events"},
            "run_approval": {"method": "POST", "path": "/v1/runs/{run_id}/approval"},
            "run_steer": {"method": "POST", "path": "/v1/runs/{run_id}/steer"},
            "run_stop": {"method": "POST", "path": "/v1/runs/{run_id}/stop"},
            "sessions": {"method": "GET", "path": "/api/sessions"}
        }
    }"#;

    /// 一个按真实 v1.1.1 形态应答的 Runs 节点：创建、状态、事件流
    fn runs_node(events: Vec<Vec<u8>>) -> impl Fn(&str, &[u8]) -> Reply {
        move |head, _| match request_target(head) {
            (method, path) if method == "POST" && path == "/v1/runs" => {
                json_reply(202, r#"{"run_id":"run_abc","status":"started","replayed":false}"#)
            }
            (method, path) if method == "GET" && path == "/v1/runs/run_abc" => json_reply(
                200,
                r#"{"run_id":"run_abc","status":"running","session_id":"sess_9","execution_generation":3}"#,
            ),
            (method, path) if method == "GET" && path == "/v1/runs/run_abc/events" => {
                sse_reply(events.clone())
            }
            _ => json_reply(404, "{\"error\":{\"message\":\"not found\"}}"),
        }
    }

    fn pretty(value: &Value) -> String {
        serde_json::to_string_pretty(value).unwrap()
    }

    // ---------- 序列化对齐前端类型 ----------

    #[test]
    fn stream_event_json_matches_frontend_types() {
        let cases = [
            (
                StreamEvent::Started {
                    response_id: "resp_1".into(),
                    run_id: None,
                    session_id: None,
                },
                r#"{"type":"started","responseId":"resp_1","runId":null,"sessionId":null}"#,
            ),
            (
                StreamEvent::Started {
                    response_id: String::new(),
                    run_id: Some("run_abc".into()),
                    session_id: Some("sess_9".into()),
                },
                r#"{"type":"started","responseId":"","runId":"run_abc","sessionId":"sess_9"}"#,
            ),
            (
                StreamEvent::ReasoningDelta { delta: "想一想".into() },
                r#"{"type":"reasoning_delta","delta":"想一想"}"#,
            ),
            (
                StreamEvent::TextDelta { delta: "hi".into() },
                r#"{"type":"text_delta","delta":"hi"}"#,
            ),
            (
                StreamEvent::ToolCallStarted {
                    call_id: "call_1".into(),
                    name: "terminal".into(),
                    arguments: "{}".into(),
                },
                r#"{"type":"tool_call_started","callId":"call_1","name":"terminal","arguments":"{}"}"#,
            ),
            (
                StreamEvent::ToolCallArgsDelta { call_id: "call_1".into(), delta: "{".into() },
                r#"{"type":"tool_call_args_delta","callId":"call_1","delta":"{"}"#,
            ),
            (
                StreamEvent::ToolCallFinished { call_id: "call_1".into(), output: "ok".into() },
                r#"{"type":"tool_call_finished","callId":"call_1","output":"ok"}"#,
            ),
            (
                StreamEvent::ApprovalRequested {
                    choices: None,
                    run_id: "run_abc".into(),
                    approval_id: "ap_1".into(),
                    tool_name: "terminal".into(),
                    command_preview: "rm -rf build".into(),
                    detail: "{}".into(),
                },
                r#"{"type":"approval_requested","runId":"run_abc","approvalId":"ap_1","toolName":"terminal","commandPreview":"rm -rf build","detail":"{}"}"#,
            ),
            (
                StreamEvent::ApprovalResolved { approval_id: "ap_1".into(), choice: "once".into() },
                r#"{"type":"approval_resolved","approvalId":"ap_1","choice":"once"}"#,
            ),
            (
                StreamEvent::Usage { input_tokens: 12, output_tokens: 3, total_tokens: 15 },
                r#"{"type":"usage","inputTokens":12,"outputTokens":3,"totalTokens":15}"#,
            ),
            (
                StreamEvent::Completed { response_id: "resp_2".into(), run_id: None, session_id: None, incomplete: false, cancelled: false },
                r#"{"type":"completed","responseId":"resp_2","runId":null,"incomplete":false,"cancelled":false}"#,
            ),
            (
                StreamEvent::Completed {
                    response_id: String::new(),
                    run_id: Some("run_abc".into()),
                    session_id: None,
                    incomplete: true,
                    cancelled: false,
                },
                r#"{"type":"completed","responseId":"","runId":"run_abc","incomplete":true,"cancelled":false}"#,
            ),
            // 没有会话 id 时不出 sessionId 字段；排队任务晚些才拿到的会话 id 和取消标记都要带到前端
            (
                StreamEvent::Completed {
                    response_id: String::new(),
                    run_id: Some("run_abc".into()),
                    session_id: Some("sess_9".into()),
                    incomplete: false,
                    cancelled: true,
                },
                r#"{"type":"completed","responseId":"","runId":"run_abc","sessionId":"sess_9","incomplete":false,"cancelled":true}"#,
            ),
            (
                StreamEvent::Error { message: "出错了".into(), status: None, code: None },
                r#"{"type":"error","message":"出错了"}"#,
            ),
        ];
        for (event, expected) in cases {
            assert_eq!(serde_json::to_string(&event).unwrap(), expected);
        }
    }

    #[test]
    fn connection_status_json_matches_frontend_type() {
        let healthy = ConnectionStatus {
            ok: true,
            latency_ms: Some(12),
            active_model: "hermes-agent".into(),
            error: None,
            capabilities: all_runs(),
        };
        assert_eq!(
            serde_json::to_string(&healthy).unwrap(),
            r#"{"ok":true,"latencyMs":12,"activeModel":"hermes-agent","error":null,"capabilities":{"supportsRuns":true,"supportsApprovals":true,"supportsSteer":true,"supportsSessionsApi":true,"supportsJobsApi":true}}"#
        );

        let down = node_down(
            &profile("http://127.0.0.1:8642"),
            "挂了".to_string(),
        );
        assert_eq!(
            serde_json::to_value(&down).unwrap(),
            json!({
                "ok": false, "latencyMs": null, "activeModel": "hermes-agent", "error": "挂了",
                "capabilities": {
                    "supportsRuns": false, "supportsApprovals": false, "supportsSteer": false,
                    "supportsSessionsApi": false, "supportsJobsApi": false
                }
            })
        );
    }

    #[test]
    fn send_message_payload_accepts_images_and_optional_fields() {
        // 前端 invoke 传的是 camelCase
        let parsed: SendMessagePayload = serde_json::from_value(json!({
            "requestId": "req_1",
            "prompt": "你好",
            "images": [{ "name": "shot.png", "dataUrl": PNG }],
            "previousResponseId": null,
            "sessionKey": "sk_test",
            "workingDir": "~/repo",
            "modelOverride": "gpt-test",
            "providerOverride": "lab",
            "reasoningEffort": "high",
            "skillHint": "pdf-tools",
            "sessionId": "sess_1"
        }))
        .unwrap();
        assert_eq!(parsed.images[0].data_url, PNG);
        assert_eq!(parsed.session_id.as_deref(), Some("sess_1"));
        assert_eq!(parsed.model_override.as_deref(), Some("gpt-test"));
        assert_eq!(parsed.provider_override.as_deref(), Some("lab"));
        assert_eq!(parsed.reasoning_effort.as_deref(), Some("high"));

        // 这些可选字段缺省也能解析
        let minimal: SendMessagePayload =
            serde_json::from_value(json!({ "requestId": "req_2", "prompt": "你好", "sessionKey": "sk_test" }))
                .unwrap();
        assert!(minimal.images.is_empty());
        assert_eq!(minimal.session_id, None);
        assert_eq!(minimal.previous_response_id, None);
    }

    // ---------- 能力探测 ----------

    #[test]
    fn parse_capabilities_reads_real_v1_1_1_shape() {
        let caps = parse_capabilities(&serde_json::from_str(REAL_CAPABILITIES).unwrap());
        assert_eq!(caps, all_runs());
    }

    #[test]
    fn parse_capabilities_honours_explicit_false_and_falls_back_to_endpoints() {
        // 只有端点表，没有 features：从路径里认
        let endpoints_only = parse_capabilities(&json!({
            "endpoints": { "runs": {"path": "/v1/runs"}, "sessions": {"path": "/api/sessions"} }
        }));
        assert!(endpoints_only.supports_runs);
        assert!(endpoints_only.supports_approvals);
        assert!(endpoints_only.supports_sessions_api);
        // 端点表里没列 jobs，但支持 runs 的节点按同样方式推定支持
        assert!(endpoints_only.supports_jobs_api);

        // 不支持 runs、但端点表里写了管理接口的，各自独立成立
        let management_only = parse_capabilities(&json!({
            "endpoints": { "sessions": {"path": "/api/sessions"}, "jobs": {"path": "/api/jobs"} }
        }));
        assert_eq!(management_only, NodeCapabilities {
            supports_runs: false,
            supports_approvals: false,
            supports_steer: false,
            supports_sessions_api: true,
            supports_jobs_api: true,
        });

        // 显式写 false 的审批位要认，不能被 supports_runs 顶掉
        let no_approval = parse_capabilities(&json!({
            "features": { "approval_events": false, "run_approval_response": false, "run_submission": true }
        }));
        assert!(no_approval.supports_runs);
        assert!(!no_approval.supports_approvals);
        assert!(no_approval.supports_steer);

        // runs_idempotency.supported 也能说明支持 runs
        let by_idempotency = parse_capabilities(&json!({ "features": { "runs_idempotency": { "supported": true } } }));
        assert!(by_idempotency.supports_runs);
        assert!(by_idempotency.supports_jobs_api);

        // 什么都没有：按旧版处理
        assert_eq!(
            parse_capabilities(&json!({ "features": { "responses_api": true } })),
            NodeCapabilities::default()
        );
        assert_eq!(parse_capabilities(&Value::Null), NodeCapabilities::default());
    }

    #[tokio::test]
    async fn health_check_fills_capabilities_without_affecting_online_verdict() {
        let (base_url, log) = spawn_mock(|head, _| {
            route_json(head, &[
                ("/health", 200, "{\"status\":\"ok\"}"),
                ("/v1/models", 200, "{\"data\":[{\"id\":\"gpt-test\"}]}"),
                ("/v1/capabilities", 200, REAL_CAPABILITIES),
            ])
        })
        .await;

        let status = check_node_health(&Client::new(), &profile(&base_url)).await;
        assert!(status.ok);
        assert_eq!(status.active_model, "gpt-test");
        assert_eq!(status.capabilities, all_runs());
        assert!(status.error.is_none());

        // /v1/capabilities 带 Bearer；节点不可达时根本不会去问能力位（见下面的用例）
        let seen = requests(&log);
        assert!(seen[2].0.starts_with("GET /v1/capabilities HTTP/1.1\r\n"), "{}", seen[2].0);
        assert!(has_header(&seen[2].0, "Authorization: Bearer test-key"));

        // 旧版或受限反代：404 / 405 / 500 / 非法 JSON，一律按"不支持 runs"处理，节点仍算在线
        for reply in [
            json_reply(404, "{\"error\":\"not found\"}"),
            json_reply(405, ""),
            json_reply(500, "boom"),
            json_reply(200, "not json"),
            json_reply(200, "{\"features\": \"garbage\"}"),
        ] {
            let label = format!("{reply:?}");
            let (base_url, _) = spawn_mock(move |head, _| match request_target(head).1.as_str() {
                "/health" => json_reply(200, "{}"),
                "/v1/models" => json_reply(200, "{\"data\":[]}"),
                "/v1/capabilities" => reply.clone(),
                _ => json_reply(404, "{}"),
            })
            .await;
            let status = check_node_health(&Client::new(), &profile(&base_url)).await;
            assert!(status.ok, "{label}");
            assert!(status.latency_ms.is_some());
            assert_eq!(status.capabilities, NodeCapabilities::default(), "{label}");
            assert_eq!(status.active_model, "hermes-agent");
        }
    }

    #[tokio::test]
    async fn health_check_reports_auth_and_http_failures() {
        for (code, expected) in [(401, "API Key 认证失败 (401)"), (403, "API Key 认证失败 (403)")] {
            let (base_url, _) = spawn_mock(move |head, _| {
                route_json(head, &[
                    ("/health", 200, "{}"),
                    ("/v1/models", code, "{\"error\":{}}"),
                ])
            })
            .await;
            let status = check_node_health(&Client::new(), &profile(&base_url)).await;
            assert!(!status.ok);
            assert_eq!(status.latency_ms, None);
            assert_eq!(status.error.as_deref(), Some(expected));
            assert_eq!(status.capabilities, NodeCapabilities::default());
        }

        // /health 本身挂了
        let (base_url, _) = spawn_mock(|head, _| route_json(head, &[("/health", 503, "{\"detail\":\"starting\"}")])).await;
        let status = check_node_health(&Client::new(), &profile(&base_url)).await;
        assert!(!status.ok);
        assert_eq!(status.error.as_deref(), Some("/health 返回 HTTP 503"));

        // 没有服务在听
        let closed = closed_port();
        let status = check_node_health(&Client::new(), &profile(&format!("http://127.0.0.1:{closed}"))).await;
        assert!(!status.ok);
        let error = status.error.unwrap();
        assert!(error.starts_with("Hermes 不可达: 无法连接"), "{error}");
    }

    #[tokio::test]
    async fn health_check_tolerates_missing_models_endpoint() {
        let (base_url, _) = spawn_mock(|head, _| route_json(head, &[("/health", 200, "{}")])).await;
        let status = check_node_health(&Client::new(), &profile(&base_url)).await;
        assert!(status.ok);
        assert_eq!(status.active_model, "hermes-agent");

        // 列表为空时同样回退到配置里的模型
        let (base_url, _) = spawn_mock(|head, _| {
            route_json(head, &[
                ("/health", 200, "{}"),
                ("/v1/models", 200, "{\"data\":[]}"),
            ])
        })
        .await;
        let status = check_node_health(&Client::new(), &profile(&base_url)).await;
        assert!(status.ok);
        assert_eq!(status.active_model, "hermes-agent");
    }

    // ---------- 状态机：Responses ----------

    #[test]
    fn tracker_emits_started_once_and_completes_with_response_id() {
        let mut tracker = ResponseTracker::default();

        let events = continuing(&mut tracker, "", &json!({"type":"response.created","response":{"id":"resp_1"}}));
        assert_eq!(
            events,
            vec![StreamEvent::Started { response_id: "resp_1".into(), run_id: None, session_id: None }]
        );
        // 之后的状态事件不重复发 Started
        assert!(continuing(&mut tracker, "response.in_progress", &json!({"type":"response.in_progress","response":{"id":"resp_1"}})).is_empty());

        match handle(&mut tracker, "response.completed", &json!({"type":"response.completed","response":{"id":"resp_1","status":"completed"}})) {
            Step::Complete(events) => assert_eq!(
                events,
                vec![StreamEvent::Completed { response_id: "resp_1".into(), run_id: None, session_id: None, incomplete: false, cancelled: false }]
            ),
            step => panic!("应为 Complete，实际为 {step:?}"),
        }
    }

    #[test]
    fn completed_carries_response_id_even_if_created_was_missed() {
        let mut tracker = ResponseTracker::default();
        match handle(&mut tracker, "", &json!({"id":"resp_late","type":"response.completed"})) {
            Step::Complete(events) => assert_eq!(
                events,
                vec![StreamEvent::Completed { response_id: "resp_late".into(), run_id: None, session_id: None, incomplete: false, cancelled: false }]
            ),
            step => panic!("应为 Complete，实际为 {step:?}"),
        }

        // 步数或输出上限用尽：incomplete = true，但仍是 completed，响应 id 照常交给前端续跑
        let mut tracker = ResponseTracker::default();
        match handle(&mut tracker, "response.incomplete", &json!({"type":"response.incomplete","response":{"id":"resp_cut","status":"incomplete"}})) {
            Step::Complete(events) => assert_eq!(
                events,
                vec![StreamEvent::Completed { response_id: "resp_cut".into(), run_id: None, session_id: None, incomplete: true, cancelled: false }]
            ),
            step => panic!("应为 Complete，实际为 {step:?}"),
        }

        // 事件名叫 completed 但状态是 incomplete 的，同样按没做完处理
        let mut tracker = ResponseTracker::default();
        match handle(&mut tracker, "response.completed", &json!({"type":"response.completed","response":{"id":"resp_cut2","status":"incomplete"}})) {
            Step::Complete(events) => assert_eq!(
                events,
                vec![StreamEvent::Completed { response_id: "resp_cut2".into(), run_id: None, session_id: None, incomplete: true, cancelled: false }]
            ),
            step => panic!("应为 Complete，实际为 {step:?}"),
        }
    }

    #[test]
    fn tool_call_flow_maps_item_id_back_to_call_id() {
        let mut tracker = ResponseTracker::default();

        let added = json!({"type":"response.output_item.added","item":{"id":"item_0","type":"function_call","call_id":"call_a","name":"terminal","arguments":""}});
        assert_eq!(
            continuing(&mut tracker, "response.output_item.added", &added),
            vec![StreamEvent::ToolCallStarted { call_id: "call_a".into(), name: "terminal".into(), arguments: String::new() }]
        );
        // 参数增量只带 item_id，要换算成 call_id，前端才能对上工具条目
        let delta = json!({"type":"response.function_call_arguments.delta","item_id":"item_0","delta":"{\"cmd\":"});
        assert_eq!(
            continuing(&mut tracker, "", &delta),
            vec![StreamEvent::ToolCallArgsDelta { call_id: "call_a".into(), delta: "{\"cmd\":".into() }]
        );

        // 并行第二个工具：各自的增量互不串
        let added_b = json!({"type":"response.output_item.added","item":{"id":"item_1","type":"function_call","call_id":"call_b","name":"read_file","arguments":""}});
        continuing(&mut tracker, "response.output_item.added", &added_b);
        let delta_a = json!({"type":"response.function_call_arguments.delta","item_id":"item_0","delta":"\"ls\"}"});
        assert_eq!(
            continuing(&mut tracker, "", &delta_a),
            vec![StreamEvent::ToolCallArgsDelta { call_id: "call_a".into(), delta: "\"ls\"}".into() }]
        );
        // 既没有 call_id 也不认识 item_id 时退回当前工具
        let orphan = json!({"type":"response.function_call_arguments.delta","delta":"x"});
        assert_eq!(
            continuing(&mut tracker, "", &orphan),
            vec![StreamEvent::ToolCallArgsDelta { call_id: "call_b".into(), delta: "x".into() }]
        );
        // 事件名与 JSON type 不一致时以事件名为准（兼容另一种命名）
        let aliased = json!({"type":"response.function_call_arguments.delta","call_id":"call_z","delta":"y"});
        assert_eq!(
            continuing(&mut tracker, "response.function_call.arguments.delta", &aliased),
            vec![StreamEvent::ToolCallArgsDelta { call_id: "call_z".into(), delta: "y".into() }]
        );

        let done = json!({"type":"response.output_item.done","item":{"id":"item_0","type":"function_call","call_id":"call_a","name":"terminal","arguments":"{\"cmd\":\"ls\"}"}});
        assert_eq!(
            continuing(&mut tracker, "response.output_item.done", &done),
            vec![StreamEvent::ToolCallStarted { call_id: "call_a".into(), name: "terminal".into(), arguments: "{\"cmd\":\"ls\"}".into() }]
        );
        let output = json!({"type":"response.output_item.done","item":{"id":"item_9","type":"function_call_output","call_id":"call_a","output":[{"type":"output_text","text":"a.txt"}]}});
        assert_eq!(
            continuing(&mut tracker, "response.output_item.done", &output),
            vec![StreamEvent::ToolCallFinished { call_id: "call_a".into(), output: "a.txt".into() }]
        );
    }

    #[test]
    fn done_items_fill_in_text_when_no_deltas_were_sent() {
        let mut tracker = ResponseTracker::default();

        let reasoning = json!({"type":"response.output_item.done","item":{"id":"item_0","type":"reasoning","summary":[{"type":"summary_text","text":"想一想"}]}});
        assert_eq!(
            continuing(&mut tracker, "response.output_item.done", &reasoning),
            vec![StreamEvent::ReasoningDelta { delta: "想一想".into() }]
        );

        let message = json!({"type":"response.output_item.done","item":{"id":"item_1","type":"message","role":"assistant","content":[{"type":"output_text","text":"第一段"},{"type":"output_text","text":"第二段"}]}});
        assert_eq!(
            continuing(&mut tracker, "response.output_item.done", &message),
            vec![StreamEvent::TextDelta { delta: "第一段\n第二段".into() }]
        );

        // output_item.added 阶段的 message / reasoning 不补发
        let early = json!({"type":"response.output_item.added","item":{"id":"item_2","type":"message","content":[]}});
        assert!(continuing(&mut tracker, "response.output_item.added", &early).is_empty());
    }

    #[test]
    fn done_items_do_not_duplicate_streamed_deltas() {
        let mut tracker = ResponseTracker::default();
        assert_eq!(
            continuing(&mut tracker, "response.output_text.delta", &json!({"type":"response.output_text.delta","delta":"你"})),
            vec![StreamEvent::TextDelta { delta: "你".into() }]
        );
        assert_eq!(
            continuing(&mut tracker, "response.reasoning_summary_text.delta", &json!({"type":"response.reasoning_summary_text.delta","delta":"嗯"})),
            vec![StreamEvent::ReasoningDelta { delta: "嗯".into() }]
        );
        assert_eq!(
            continuing(&mut tracker, "response.reasoning.delta", &json!({"type":"response.reasoning.delta","delta":"哈"})),
            vec![StreamEvent::ReasoningDelta { delta: "哈".into() }]
        );

        let message = json!({"type":"response.output_item.done","item":{"id":"item_1","type":"message","content":[{"type":"output_text","text":"你好"}]}});
        let reasoning = json!({"type":"response.output_item.done","item":{"id":"item_0","type":"reasoning","summary":[{"type":"summary_text","text":"嗯嗯"}]}});
        assert!(continuing(&mut tracker, "response.output_item.done", &message).is_empty());
        assert!(continuing(&mut tracker, "response.output_item.done", &reasoning).is_empty());
    }

    #[test]
    fn collect_text_accepts_summary_text_and_any_json_shape() {
        assert_eq!(collect_text(&Value::Null), "");
        assert_eq!(collect_text(&json!([])), "");
        assert_eq!(collect_text(&json!("纯文本")), "纯文本");
        assert_eq!(collect_text(&json!([{"type":"summary_text","text":"想一想"}])), "想一想");
        assert_eq!(collect_text(&json!([{"type":"output_text","text":"a"},{"text":"b"}])), "a\nb");
        // 两种字段混排时都取得到
        assert_eq!(collect_text(&json!([{"type":"summary_text","text":"甲"},{"type":"text","text":"乙"}])), "甲\n乙");

        // 非字符串形态不再丢成空串
        assert_eq!(collect_text(&json!({"exit_code":0,"stdout":"ok"})), "{\n  \"exit_code\": 0,\n  \"stdout\": \"ok\"\n}");
        assert_eq!(collect_text(&json!(42)), "42");
        assert_eq!(collect_text(&json!(true)), "true");
        assert_eq!(collect_text(&json!([{"type":"output_text"}])), "[\n  {\n    \"type\": \"output_text\"\n  }\n]");
    }

    #[test]
    fn function_call_output_only_completes_when_done_or_output_present() {
        let mut tracker = ResponseTracker::default();

        // added 阶段 output 还是 null：工具并没有结束，不能提前标成完成
        let pending = json!({"type":"response.output_item.added","item":{"id":"item_1","type":"function_call_output","call_id":"call_a","output":null,"status":"in_progress"}});
        assert!(continuing(&mut tracker, "response.output_item.added", &pending).is_empty());

        // added 阶段但 output 已经有内容：视为完成
        let early = json!({"type":"response.output_item.added","item":{"id":"item_2","type":"function_call_output","call_id":"call_b","output":[{"type":"output_text","text":"done early"}],"status":"completed"}});
        assert_eq!(
            continuing(&mut tracker, "response.output_item.added", &early),
            vec![StreamEvent::ToolCallFinished { call_id: "call_b".into(), output: "done early".into() }]
        );

        // done 事件即使 output 为 null 也算完成，输出是空串
        let done = json!({"type":"response.output_item.done","item":{"id":"item_3","type":"function_call_output","call_id":"call_c","output":null,"status":"completed"}});
        assert_eq!(
            continuing(&mut tracker, "response.output_item.done", &done),
            vec![StreamEvent::ToolCallFinished { call_id: "call_c".into(), output: String::new() }]
        );

        // output 是 JSON 对象时原样保留内容
        let object = json!({"type":"response.output_item.done","item":{"id":"item_4","type":"function_call_output","call_id":"call_d","output":{"rows":3}}});
        assert_eq!(
            continuing(&mut tracker, "response.output_item.done", &object),
            vec![StreamEvent::ToolCallFinished { call_id: "call_d".into(), output: "{\n  \"rows\": 3\n}".to_string() }]
        );
    }

    #[test]
    fn function_call_output_call_id_falls_back_item_map_then_event() {
        let mut tracker = ResponseTracker::default();
        // 先登记一次工具调用：item_0 对应 call_a
        continuing(&mut tracker, "response.output_item.added", &json!({"item":{"id":"item_0","type":"function_call","call_id":"call_a","name":"terminal","arguments":""}}));

        // 结果条目没有 call_id，但它的 id 在映射表里
        let by_item = json!({"type":"response.output_item.done","item":{"id":"item_0","type":"function_call_output","output":"from map"}});
        assert_eq!(
            continuing(&mut tracker, "response.output_item.done", &by_item),
            vec![StreamEvent::ToolCallFinished { call_id: "call_a".into(), output: "from map".into() }]
        );

        // 条目既没有 call_id、id 也不认识：退回事件自带的 call_id
        let by_event = json!({"type":"response.output_item.done","call_id":"call_evt","item":{"id":"item_x","type":"function_call_output","output":"from event"}});
        assert_eq!(
            continuing(&mut tracker, "response.output_item.done", &by_event),
            vec![StreamEvent::ToolCallFinished { call_id: "call_evt".into(), output: "from event".into() }]
        );

        // 事件的 call_id 换成 item_id：再查一次映射表
        let by_event_item = json!({"type":"response.output_item.done","item_id":"item_0","item":{"id":"item_y","type":"function_call_output","output":"from event item"}});
        assert_eq!(
            continuing(&mut tracker, "response.output_item.done", &by_event_item),
            vec![StreamEvent::ToolCallFinished { call_id: "call_a".into(), output: "from event item".into() }]
        );

        // 什么都对不上：退回当前工具
        let by_current = json!({"type":"response.output_item.done","item":{"id":"item_z","type":"function_call_output","output":"from current"}});
        assert_eq!(
            continuing(&mut tracker, "response.output_item.done", &by_current),
            vec![StreamEvent::ToolCallFinished { call_id: "call_a".into(), output: "from current".into() }]
        );
    }

    #[test]
    fn function_call_arguments_accept_json_objects() {
        let mut tracker = ResponseTracker::default();
        // 参数直接是 JSON 对象：转成紧凑字符串，前端照常追加参数增量或整体替换
        let object = json!({"type":"response.output_item.added","item":{"id":"item_0","type":"function_call","call_id":"call_a","name":"terminal","arguments":{"command":"ls -la","timeout":30}}});
        assert_eq!(
            continuing(&mut tracker, "response.output_item.added", &object),
            vec![StreamEvent::ToolCallStarted {
                call_id: "call_a".into(),
                name: "terminal".into(),
                arguments: r#"{"command":"ls -la","timeout":30}"#.to_string(),
            }]
        );

        // arguments 缺失或为 null 时是空串，不是字符串 "null"
        let missing = json!({"type":"response.output_item.added","item":{"id":"item_1","type":"function_call","call_id":"call_b","name":"read_file"}});
        assert_eq!(
            continuing(&mut tracker, "response.output_item.added", &missing),
            vec![StreamEvent::ToolCallStarted { call_id: "call_b".into(), name: "read_file".into(), arguments: String::new() }]
        );
    }

    #[test]
    fn tracker_ignores_noise_and_unknown_events() {
        let mut tracker = ResponseTracker::default();
        for data in ["", "   \n", "[DONE]", "not json", "{\"type\":\"response.output_text.delta\",\"delta\":\"\"}"] {
            match tracker.handle("", data) {
                Step::Continue(events) => assert!(events.is_empty(), "{data:?}"),
                step => panic!("{data:?} 应为 Continue，实际为 {step:?}"),
            }
        }
        assert!(continuing(&mut tracker, "response.content_part.added", &json!({"type":"response.content_part.added","part":{"type":"output_text"}})).is_empty());
        // 没有事件名、JSON 里也没有 type / event 时无从识别
        assert!(continuing(&mut tracker, "", &json!({"delta":"x"})).is_empty());
    }

    #[test]
    fn event_type_comes_from_sse_event_name_or_json_type() {
        let mut tracker = ResponseTracker::default();
        // event 名是缺省的 message 时看 JSON 的 type
        let events = continuing(&mut tracker, "message", &json!({"type":"response.output_text.delta","delta":"好"}));
        assert_eq!(events, vec![StreamEvent::TextDelta { delta: "好".into() }]);
        // event 名存在但 JSON 没写 type
        let events = continuing(&mut tracker, "response.output_text.delta", &json!({"delta":"的"}));
        assert_eq!(events, vec![StreamEvent::TextDelta { delta: "的".into() }]);
        // Runs 事件只有 data 行时看 JSON 里的 event
        let mut tracker = ResponseTracker::for_run("run_x".into());
        let events = continuing(&mut tracker, "", &json!({"event":"message.delta","delta":"咦"}));
        assert_eq!(events, vec![StreamEvent::TextDelta { delta: "咦".into() }]);
    }

    #[test]
    fn failed_and_error_events_report_message() {
        let mut tracker = ResponseTracker::default();
        let failed = json!({"type":"response.failed","response":{"error":{"code":"server_error","message":"模型调用超时"}}});
        match handle(&mut tracker, "response.failed", &failed) {
            Step::Fail(events, message) => {
                assert_eq!(events, vec![StreamEvent::Error { message: "模型调用超时".into(), status: None, code: Some("server_error".into()) }]);
                assert_eq!(message.message, "模型调用超时");
            }
            step => panic!("应为 Fail，实际为 {step:?}"),
        }

        for (data, expected) in [
            (json!({"type":"error","error":{"message":"bad key"}}), "bad key"),
            (json!({"type":"error","message":"直接给的消息"}), "直接给的消息"),
            (json!({"type":"error","error":"纯文本错误"}), "纯文本错误"),
            (json!({"type":"error"}), "Hermes 返回了错误事件"),
        ] {
            match handle(&mut tracker, "error", &data) {
                Step::Fail(_, message) => assert_eq!(message.message, expected),
                step => panic!("{data} 应为 Fail，实际为 {step:?}"),
            }
        }
    }

    #[test]
    fn long_error_details_are_truncated() {
        let long = "x".repeat(1000);
        assert_eq!(truncate(&long, 300).chars().count(), 301);
        assert_eq!(truncate("  短消息  ", 300), "短消息");
        assert_eq!(describe_http_failure(reqwest::StatusCode::INTERNAL_SERVER_ERROR, "internal boom"), "Hermes 返回 HTTP 500: internal boom");
        assert_eq!(describe_http_failure(reqwest::StatusCode::BAD_GATEWAY, ""), "Hermes 返回 HTTP 502");
    }

    // ---------- 状态机：Runs ----------

    #[test]
    fn runs_tracker_understands_documented_event_aliases() {
        let mut tracker = ResponseTracker::for_run("run_1".into());

        assert_eq!(
            continuing(&mut tracker, "assistant.delta", &json!({"delta":"甲"})),
            vec![StreamEvent::TextDelta { delta: "甲".into() }]
        );
        assert_eq!(
            continuing(&mut tracker, "run.output_text.delta", &json!({"text":"乙"})),
            vec![StreamEvent::TextDelta { delta: "乙".into() }]
        );
        assert_eq!(
            continuing(&mut tracker, "thinking.delta", &json!({"delta":"想"})),
            vec![StreamEvent::ReasoningDelta { delta: "想".into() }]
        );
        assert_eq!(
            continuing(&mut tracker, "tool_call.started", &json!({"tool":"terminal","arguments":{"command":"ls"}})),
            vec![StreamEvent::ToolCallStarted {
                call_id: "run_tool_1".into(),
                name: "terminal".into(),
                arguments: r#"{"command":"ls"}"#.to_string(),
            }]
        );
        // 没带 id 的结束事件对应当前还没结束的那个工具
        assert_eq!(
            continuing(&mut tracker, "tool_call.completed", &json!({"tool":"terminal","result":"a.txt"})),
            vec![StreamEvent::ToolCallFinished { call_id: "run_tool_1".into(), output: "a.txt".into() }]
        );

        let detail = pretty(&json!({"tool":"terminal","command":"rm -rf build","approval_id":"ap_1"}));
        assert_eq!(
            continuing(&mut tracker, "run.waiting_for_approval", &json!({"tool":"terminal","command":"rm -rf build","approval_id":"ap_1"})),
            vec![StreamEvent::ApprovalRequested {
                choices: None,
                run_id: "run_1".into(),
                approval_id: "ap_1".into(),
                tool_name: "terminal".into(),
                command_preview: "rm -rf build".into(),
                detail,
            }]
        );
        assert_eq!(
            continuing(&mut tracker, "approval.resolved", &json!({"approval_id":"ap_1","decision":"deny"})),
            vec![StreamEvent::ApprovalResolved { approval_id: "ap_1".into(), choice: "deny".into() }]
        );
        assert_eq!(
            continuing(&mut tracker, "run.steered", &json!({"accepted":true})),
            Vec::<StreamEvent>::new()
        );
        assert_eq!(
            continuing(&mut tracker, "subagent.start", &json!({})),
            Vec::<StreamEvent>::new()
        );
    }

    #[test]
    fn api_delegates_only_project_observed_tools_and_filter_private_output() {
        let profile = profile("http://127.0.0.1:0");
        let mut tracker = ResponseTracker::for_run("mock".into());
        let mut delegates = crate::delegation::ApiDelegates::default();
        let mut project = |name: &str, data: Value| {
            let mut events = continuing(&mut tracker, name, &data);
            delegates.project(&profile, &mut events);
            events
        };
        let start = project("tool.started", json!({"tool":"delegate_task","tool_call_id":"d","preview":"检查构建"}));
        assert!(matches!(&start[..], [StreamEvent::ToolCallStarted{name,arguments,..}] if name=="delegate_task" && arguments=="检查构建"));
        for kind in ["subagent.start", "subagent.tool", "subagent.complete"] {
            assert!(project(kind,json!({"subagent_id":"#2","goal":"hidden"})).is_empty());
        }
        let summary = json!({"summary":"已核实","tool_trace":["hidden"],"missed_steer":"hidden","output_tail":"hidden"});
        let end = project("tool.completed", json!({"tool":"delegate_task","tool_call_id":"d","preview":summary.to_string()}));
        assert!(matches!(&end[..], [StreamEvent::ToolCallFinished{output,..}] if output.contains("已核实") && !output.contains("hidden")));
        project("response.output_item.added",json!({"item":{"type":"function_call","name":"delegate_task","call_id":"d2"}}));
        for delta in ["test-", "key"] {
            assert!(project("response.function_call_arguments.delta", json!({"call_id":"d2","delta":delta})).is_empty());
        }
        let end = project("response.output_item.done",json!({"item":{"type":"function_call_output","call_id":"d2","output":"ok"}}));
        assert!(matches!(&end[..], [StreamEvent::ToolCallStarted{arguments,..}, StreamEvent::ToolCallFinished{output,..}] if arguments=="[redacted]" && output=="ok"));
    }

    #[test]
    fn runs_tracker_reads_real_v1_1_1_event_shape() {
        let mut tracker = ResponseTracker::for_run("run_abc".into());

        // 工具事件：tool + preview + tool_call_id
        assert_eq!(
            continuing(&mut tracker, "tool.started", &run_event("tool.started", json!({
                "tool": "terminal", "preview": "ls -la", "tool_call_id": "call_1"
            }))),
            vec![StreamEvent::ToolCallStarted {
                call_id: "call_1".into(),
                name: "terminal".into(),
                arguments: "ls -la".into(),
            }]
        );
        // 结束事件带的是结果摘要 preview；error 为 true 且没有摘要时给出提示
        assert_eq!(
            continuing(&mut tracker, "tool.completed", &run_event("tool.completed", json!({
                "tool": "terminal", "duration": 0.12, "error": false, "tool_call_id": "call_1", "preview": "a.txt"
            }))),
            vec![StreamEvent::ToolCallFinished { call_id: "call_1".into(), output: "a.txt".into() }]
        );
        assert_eq!(
            continuing(&mut tracker, "tool.completed", &run_event("tool.completed", json!({
                "tool": "terminal", "duration": 0.5, "error": true, "tool_call_id": "call_2", "preview": ""
            }))),
            vec![
                StreamEvent::ToolCallStarted { call_id: "call_2".into(), name: "terminal".into(), arguments: String::new() },
                StreamEvent::ToolCallFinished { call_id: "call_2".into(), output: "工具执行出错".into() },
            ]
        );

        // 思考摘要用的是 text 字段
        assert_eq!(
            continuing(&mut tracker, "reasoning.available", &run_event("reasoning.available", json!({ "text": "先想一下" }))),
            vec![StreamEvent::ReasoningDelta { delta: "先想一下".into() }]
        );

        // 中途评注只在没走过正文增量时补发，和后文之间空一行
        assert_eq!(
            continuing(&mut tracker, "message.interim", &run_event("message.interim", json!({
                "text": "我先清理构建产物。", "already_streamed": false
            }))),
            vec![StreamEvent::TextDelta { delta: "我先清理构建产物。\n\n".into() }]
        );
        assert!(continuing(&mut tracker, "message.interim", &run_event("message.interim", json!({
            "text": "同一段", "already_streamed": true
        }))).is_empty());
        assert!(continuing(&mut tracker, "message.interim", &run_event("message.interim", json!({
            "text": "   ", "already_streamed": false
        }))).is_empty());
    }

    #[test]
    fn runs_approval_is_emitted_once_and_remembers_its_generation() {
        let mut tracker = ResponseTracker::for_run("run_abc".into());
        let request = run_event("approval.request", json!({
            "kind": "approval", "prompt_id": "ap_1", "execution_generation": 3,
            "command": "rm -rf build", "description": "清理构建产物", "choices": ["once", "session", "always", "deny"]
        }));

        let events = continuing(&mut tracker, "approval.request", &request);
        assert_eq!(
            events,
            vec![StreamEvent::ApprovalRequested {
                choices: None,
                run_id: "run_abc".into(),
                approval_id: "ap_1".into(),
                tool_name: "terminal".into(),
                command_preview: "rm -rf build".into(),
                detail: pretty(&request),
            }]
        );
        // 只读不删：发之前不会清掉，网络超时后重试还能拿到它
        assert_eq!(peek_approval_generation("run_abc", "ap_1"), Some(3));
        assert_eq!(peek_approval_generation("run_abc", "ap_1"), Some(3));
        // 服务端收下了才清。换一条记录验证，免得和并行的用例抢同一条
        remember_approval_generation("run_solo", "ap_solo", 5);
        clear_approval_generation("run_solo", "ap_solo");
        assert_eq!(peek_approval_generation("run_solo", "ap_solo"), None);

        // 重放同一条审批不再弹卡
        assert!(continuing(&mut tracker, "approval.request", &request).is_empty());

        // 普通模式的事件用 request_id 指认，没有执行代次
        let legacy = run_event("approval.request", json!({
            "command": "git push --force", "pattern_key": "git push", "request_id": "req_77", "allow_session": true
        }));
        let events = continuing(&mut tracker, "approval.request", &legacy);
        assert_eq!(events[0].approval_id(), "req_77");
        assert_eq!(
            events[0],
            StreamEvent::ApprovalRequested {
                choices: None,
                run_id: "run_abc".into(),
                approval_id: "req_77".into(),
                tool_name: "terminal".into(),
                command_preview: "git push --force".into(),
                detail: pretty(&legacy),
            }
        );
        assert_eq!(peek_approval_generation("run_abc", "req_77"), None);

        // 事件里没有审批 id 时只能落到 run 级别
        let bare = run_event("approval.request", json!({ "description": "执行受保护操作" }));
        let events = continuing(&mut tracker, "approval.request", &bare);
        assert_eq!(events[0].approval_id(), "run_abc");
        // 没有命令时拿 description 当预览
        assert_eq!(events[0].command_preview(), "执行受保护操作");

        // 会话权限管理模式的收尾事件叫 approval.settled
        assert_eq!(
            continuing(&mut tracker, "approval.settled", &run_event("approval.settled", json!({
                "prompt_id": "ap_1", "execution_generation": 3
            }))),
            vec![StreamEvent::ApprovalResolved { approval_id: "ap_1".into(), choice: "resolved".into() }]
        );
    }

    #[test]
    fn runs_terminal_events_carry_usage_output_and_status() {
        // 正常完成：正文已经以增量下发过，终态里的 output 不再重复
        let mut tracker = ResponseTracker::for_run("run_abc".into());
        continuing(&mut tracker, "message.delta", &run_event("message.delta", json!({ "delta": "清理完了。" })));
        let completed = run_event("run.completed", json!({
            "completed": true, "partial": false, "interrupted": false, "output": "清理完了。",
            "usage": { "input_tokens": 120, "output_tokens": 34, "total_tokens": 154 }
        }));
        match handle(&mut tracker, "run.completed", &completed) {
            Step::Complete(events) => assert_eq!(
                events,
                vec![
                    StreamEvent::Usage { input_tokens: 120, output_tokens: 34, total_tokens: 154 },
                    StreamEvent::Completed { response_id: String::new(), run_id: Some("run_abc".into()), session_id: None, incomplete: false, cancelled: false },
                ]
            ),
            step => panic!("应为 Complete，实际为 {step:?}"),
        }

        // 正文没有走增量时（比如只剩步数用尽后的总结），终态里的 output 要补上
        let mut tracker = ResponseTracker::for_run("run_abc".into());
        let exhausted = run_event("run.failed", json!({
            "completed": false, "partial": true, "interrupted": false,
            "turn_exit_reason": "max_iterations_reached(25/25)", "output": "已完成前三步，剩余待续。",
            "usage": { "input_tokens": 900, "output_tokens": 400 }
        }));
        match handle(&mut tracker, "run.failed", &exhausted) {
            Step::Complete(events) => assert_eq!(
                events,
                vec![
                    StreamEvent::TextDelta { delta: "已完成前三步，剩余待续。".into() },
                    StreamEvent::Usage { input_tokens: 900, output_tokens: 400, total_tokens: 1300 },
                    StreamEvent::Completed { response_id: String::new(), run_id: Some("run_abc".into()), session_id: None, incomplete: true, cancelled: false },
                ]
            ),
            step => panic!("应为 Complete，实际为 {step:?}"),
        }

        // 终态 output 和最后一条中途评注是同一段文字：不重复
        let mut tracker = ResponseTracker::for_run("run_abc".into());
        continuing(&mut tracker, "message.interim", &run_event("message.interim", json!({ "text": "答案如下。", "already_streamed": false })));
        match handle(&mut tracker, "run.completed", &run_event("run.completed", json!({ "completed": true, "output": "答案如下。" }))) {
            Step::Complete(events) => assert_eq!(
                events,
                vec![StreamEvent::Completed { response_id: String::new(), run_id: Some("run_abc".into()), session_id: None, incomplete: false, cancelled: false }]
            ),
            step => panic!("应为 Complete，实际为 {step:?}"),
        }

        // 用量字段是另一种写法（prompt/completion）时也能读出来；total 缺省时相加
        assert_eq!(
            usage_event(&json!({ "usage": { "prompt_tokens": 7, "completion_tokens": 2 } })),
            Some(StreamEvent::Usage { input_tokens: 7, output_tokens: 2, total_tokens: 9 })
        );
        assert_eq!(
            usage_event(&json!({ "response": { "usage": { "input_tokens": 7, "output_tokens": 2, "total_tokens": 9 } } })),
            Some(StreamEvent::Usage { input_tokens: 7, output_tokens: 2, total_tokens: 9 })
        );
        assert_eq!(usage_event(&json!({ "usage": { "input_tokens": 0, "output_tokens": 0 } })), None);
        assert_eq!(usage_event(&json!({ "usage": "n/a" })), None);
        assert_eq!(usage_event(&json!({})), None);
    }

    #[test]
    fn runs_failures_report_the_server_message() {
        for (event, fields, expected) in [
            ("run.failed", json!({ "completed": false, "error": "model provider timeout" }), "model provider timeout"),
            ("run.failed", json!({ "error": { "message": "provider auth failed" } }), "provider auth failed"),
            ("run.error", json!({ "message": "工具执行异常" }), "工具执行异常"),
            ("run.interrupted", json!({ "error": "Gateway shutdown interrupted the run." }), "Gateway shutdown interrupted the run."),
            ("error", json!({ "error": "boom" }), "boom"),
        ] {
            let mut tracker = ResponseTracker::for_run("run_abc".into());
            match handle(&mut tracker, event, &run_event(event, fields)) {
                Step::Fail(events, message) => {
                    assert_eq!(events, vec![StreamEvent::Error { message: expected.into(), status: None, code: None }], "{event}");
                    assert_eq!(message.message, expected);
                }
                step => panic!("{event} 应为 Fail，实际为 {step:?}"),
            }
        }
    }

    #[test]
    fn runs_cancelled_ends_the_turn_as_cancelled() {
        // 在 CLI 或别处被取消：这一轮没答完，completed 事件要带上 cancelled，前端才不会标成 done
        let mut tracker = ResponseTracker::for_run("run_abc".into());
        match handle(&mut tracker, "run.cancelled", &run_event("run.cancelled", json!({ "completed": false, "interrupted": true }))) {
            Step::Complete(events) => assert_eq!(
                events,
                vec![StreamEvent::Completed { response_id: String::new(), run_id: Some("run_abc".into()), session_id: None, incomplete: false, cancelled: true }]
            ),
            step => panic!("应为 Complete，实际为 {step:?}"),
        }
    }

    #[test]
    fn cancelled_runs_are_recognised_by_event_name_or_status() {
        // 两种拼写、两套事件名都认；响应 id 留空，前端不会拿它去续聊
        for (event, fields) in [
            ("run.canceled", json!({ "completed": false, "interrupted": true })),
            ("response.cancelled", json!({ "response": { "id": "resp_cut", "status": "cancelled" } })),
            ("response.canceled", json!({ "response": { "id": "resp_cut" } })),
            // 事件名叫 completed、状态却是 cancelled 的，同样按取消处理
            ("run.completed", json!({ "completed": false, "status": "cancelled" })),
            ("run.completed", json!({ "run": { "status": "canceled" } })),
            ("response.completed", json!({ "response": { "id": "resp_cut", "status": "cancelled" } })),
        ] {
            let mut tracker = ResponseTracker::for_run("run_abc".into());
            match handle(&mut tracker, event, &fields) {
                Step::Complete(events) => assert_eq!(
                    events,
                    vec![StreamEvent::Completed { response_id: String::new(), run_id: Some("run_abc".into()), session_id: None, incomplete: false, cancelled: true }],
                    "{event} {fields}"
                ),
                step => panic!("{event} {fields} 应为 Complete，实际为 {step:?}"),
            }
        }

        // 正常完成和没做完的仍然各归各位，不会被误判成取消
        let mut tracker = ResponseTracker::for_run("run_abc".into());
        assert_eq!(
            handle(&mut tracker, "run.completed", &run_event("run.completed", json!({ "completed": true, "status": "completed" }))).completed_of(),
            Some((false, false))
        );
        assert_eq!(
            handle(&mut tracker, "run.completed", &run_event("run.incomplete", json!({ "status": "incomplete" }))).completed_of(),
            Some((true, false))
        );
        // 失败终态还是报错
        match handle(&mut tracker, "run.failed", &run_event("run.failed", json!({ "error": "model provider timeout" }))) {
            Step::Fail(_, message) => assert_eq!(message.message, "model provider timeout"),
            step => panic!("应为 Fail，实际为 {step:?}"),
        }
    }

    /// Complete 这一步里那一枚 completed 事件的 (incomplete, cancelled)
    trait CompletedOf {
        fn completed_of(self) -> Option<(bool, bool)>;
    }

    impl CompletedOf for Step {
        fn completed_of(self) -> Option<(bool, bool)> {
            match self {
                Step::Complete(events) => events.into_iter().find_map(|event| match event {
                    StreamEvent::Completed { incomplete, cancelled, .. } => Some((incomplete, cancelled)),
                    _ => None,
                }),
                step => panic!("应为 Complete，实际为 {step:?}"),
            }
        }
    }

    #[test]
    fn private_activity_is_scoped_redacted_and_deduplicated() {
        let mut tracker = ResponseTracker::for_run("run".into());
        let activity = |name: &str, running, failed| vec![StreamEvent::Activity { name: name.into(), running, failed }];
        for id in ["a", "b"] {
            let started = json!({"tool":"memory","tool_call_id":id,"preview":"private"});
            assert_eq!(continuing(&mut tracker, "tool.started", &started), activity("memory", true, false));
            assert!(continuing(&mut tracker, "tool.started", &started).is_empty());
        }
        for (id, running) in [("a", true), ("b", false)] {
            let done = json!({"tool":"memory","tool_call_id":id,"error":running,"preview":"private"});
            assert_eq!(continuing(&mut tracker, "tool.completed", &done), activity("memory", running, running));
        }
        let mut tracker = ResponseTracker::default();
        let call = json!({"item":{"type":"function_call","name":"skill_manage","call_id":"c","id":"i","arguments":"private"}});
        assert_eq!(continuing(&mut tracker, "response.output_item.added", &call), activity("skill_manage", true, false));
        assert!(continuing(&mut tracker, "response.function_call_arguments.delta", &json!({"item_id":"i","delta":"secret"})).is_empty());
        assert_eq!(continuing(&mut tracker, "response.output_item.done", &call), activity("skill_manage", false, false));
        let output = json!({"item":{"type":"function_call_output","call_id":"c","output":"private"}});
        assert!(continuing(&mut tracker, "response.output_item.done", &output).is_empty());
        let start = json!({"kind":"lifecycle","text":"🗜️ Compacting context — summarizing"});
        assert!(continuing(&mut tracker, "hermes.status", &json!({"kind":"lifecycle","text":"waiting"})).is_empty());
        assert_eq!(continuing(&mut tracker, "hermes.status", &start), activity("compact", true, false));
        assert!(continuing(&mut tracker, "hermes.status", &start).is_empty());
        assert_eq!(continuing(&mut tracker, "hermes.status", &json!({"kind":"compacted"})), activity("compact", false, false));
    }

    #[test]
    fn tracker_remembers_whether_a_terminal_event_arrived() {
        // saw_terminal 只在终态事件上置位：流在它之前断开时靠它判断这一轮算不算跑完
        let mut tracker = ResponseTracker::for_run("run_abc".into());
        for (event, fields) in [
            ("run.queued", json!({ "status": "queued" })),
            ("run.started", json!({ "session_id": "sess_9" })),
            ("message.delta", json!({ "delta": "写到一半" })),
        ] {
            continuing(&mut tracker, event, &run_event(event, fields));
            assert!(!tracker.saw_terminal, "{event}");
        }
        handle(&mut tracker, "run.completed", &run_event("run.completed", json!({ "completed": true })));
        assert!(tracker.saw_terminal);

        let mut tracker = ResponseTracker::default();
        continuing(&mut tracker, "", &json!({"type":"response.output_text.delta","delta":"答到一半"}));
        assert!(!tracker.saw_terminal);
        // 失败的终态也算收到了终态
        match handle(&mut tracker, "response.failed", &json!({"type":"response.failed","response":{"error":{"message":"boom"}}})) {
            Step::Fail(_, _) => {}
            step => panic!("应为 Fail，实际为 {step:?}"),
        }
        assert!(tracker.saw_terminal);
    }

    #[test]
    fn tracker_picks_up_the_session_id_from_later_events() {
        // 创建响应里没有会话 id（任务刚入队），后面的事件才带出来：见到就记下，收尾时交给前端
        let mut tracker = ResponseTracker::for_run("run_abc".into());
        assert_eq!(tracker.session_id, None);
        continuing(&mut tracker, "run.started", &run_event("run.started", json!({ "session_id": "sess_9" })));
        assert_eq!(tracker.session_id.as_deref(), Some("sess_9"));

        // 嵌在 run 里的也认；空串不算；先到的为准，后面的不覆盖
        let mut tracker = ResponseTracker::for_run("run_abc".into());
        continuing(&mut tracker, "message.delta", &run_event("message.delta", json!({ "delta": "甲", "session_id": "" })));
        assert_eq!(tracker.session_id, None);
        continuing(&mut tracker, "message.delta", &run_event("message.delta", json!({ "delta": "乙", "run": { "session_id": "sess_first" } })));
        assert_eq!(tracker.session_id.as_deref(), Some("sess_first"));
        continuing(&mut tracker, "message.delta", &run_event("message.delta", json!({ "delta": "丙", "session_id": "sess_late" })));
        assert_eq!(tracker.session_id.as_deref(), Some("sess_first"));
    }

    #[test]
    fn path_segments_are_percent_encoded() {
        assert_eq!(encode_path("run_abc-1.2~x"), "run_abc-1.2~x");
        assert_eq!(encode_path("sess/..?a=b c#d"), "sess%2F..%3Fa%3Db%20c%23d");
        assert_eq!(encode_path("会话"), "%E4%BC%9A%E8%AF%9D");
    }

    #[test]
    fn header_values_are_sanitised() {
        // 控制字符会破坏请求头，长度也要有上限
        assert_eq!(header_safe(" sk_1\r\nX-Injected: 1 "), "sk_1X-Injected: 1");
        assert_eq!(header_safe(&"k".repeat(500)).chars().count(), HEADER_VALUE_LIMIT);
        // 会话键为空时退回请求 id，请求头里不会出现空值
        let mut p = payload("你好", None);
        p.session_key = "  ".to_string();
        assert_eq!(session_key_of(&p), "req_1");
        // 幂等键只留可见 ASCII
        assert_eq!(idempotency_key_of("req_1"), Some("req_1".to_string()));
        assert_eq!(idempotency_key_of("req\t1\n"), Some("req1".to_string()));
        assert_eq!(idempotency_key_of("  "), None);
        assert_eq!(idempotency_key_of(&"k".repeat(400)).map(|k| k.len()), Some(255));
    }

    fn history(turns: &[(&str, &str)]) -> Vec<ConversationTurn> {
        turns
            .iter()
            .map(|(role, content)| ConversationTurn {
                role: role.to_string(),
                content: content.to_string(),
            })
            .collect()
    }

    #[test]
    fn local_branch_history_is_sent_only_when_nothing_else_carries_context() {
        let mut p = payload("继续", None);
        p.conversation_history = history(&[("user", "看看目录"), ("assistant", "两个文件")]);
        assert_eq!(
            conversation_history_of(&p),
            Some(json!([{ "role": "user", "content": "看看目录" }, { "role": "assistant", "content": "两个文件" }]))
        );

        // 有响应链、或有会话 id 可以续接时不带：服务端自己的记录才是准的
        let mut chained = payload("继续", Some("resp_prev"));
        chained.conversation_history = p.conversation_history.clone();
        assert_eq!(conversation_history_of(&chained), None);
        let mut empty_chain = payload("继续", Some(""));
        empty_chain.conversation_history = p.conversation_history.clone();
        assert_eq!(conversation_history_of(&empty_chain).is_some(), true);
        let mut resumed = payload("继续", None);
        resumed.session_id = Some("sess_1".into());
        resumed.conversation_history = p.conversation_history.clone();
        assert_eq!(conversation_history_of(&resumed), None);
        assert_eq!(conversation_history_of(&payload("继续", None)), None);

        // 只带最近 20 轮，每轮正文截到 8000 字
        let mut long = payload("继续", None);
        long.conversation_history = (1..=25).flat_map(|n|
            history(&[("user", &format!("q{n}")), ("assistant", "ok")])).collect();
        let turns = conversation_history_of(&long).unwrap();
        assert_eq!(turns.as_array().unwrap().len(), MAX_HISTORY_TURNS * 2);
        assert_eq!(turns[0]["content"], "q6");
        let mut huge = payload("继续", None);
        huge.conversation_history = history(&[("user", "😀"), ("assistant", &"长".repeat(9000))]);
        assert_eq!(conversation_history_of(&huge).unwrap()[1]["content"].as_str().unwrap().chars().count(),
            MAX_HISTORY_CHARS - 1);
        huge.conversation_history = history(&[("user", "孤立问题")]);
        assert_eq!(conversation_history_of(&huge), None);
    }

    #[tokio::test]
    async fn local_branch_history_reaches_both_transports() {
        let runs = vec![run_frame(0, "run.completed", &run_event("run.completed", json!({ "completed": true, "output": "好" })))];
        let responses = vec![
            b"data: {\"type\":\"response.created\",\"response\":{\"id\":\"resp_h\"}}\n\n".to_vec(),
            format!("data: {}\n\n", json!({"type":"response.completed","response":{"id":"resp_h","status":"completed"}})).into_bytes(),
        ];
        let (base_url, log) = spawn_mock(move |head, _| match request_target(head) {
            (_, path) if path == "/v1/runs" => runs_node(runs.clone())(head, &[]),
            _ => sse_reply(responses.clone()),
        })
        .await;

        let mut p = payload("换个思路", None);
        p.conversation_history = history(&[("user", "原问题"), ("assistant", "原回答")]);
        let mut first = p.clone();
        first.request_id = "req_runs".into();

        let (result, _, _) = run_turn(&base_url, all_runs(), first).await;
        assert_eq!(result, Ok(()));
        let (result, emitted, _) = run_turn(&base_url, NodeCapabilities::default(), p).await;
        assert_eq!(result, Ok(()), "{emitted:?}");

        let posts = requests(&log)
            .into_iter()
            .filter(|(head, _)| request_target(head).0 == "POST")
            .collect::<Vec<_>>();
        assert_eq!(posts.len(), 2);
        let expected = json!([{ "role": "user", "content": "原问题" }, { "role": "assistant", "content": "原回答" }]);
        for request in &posts {
            let body = body_json(request);
            assert_eq!(body["conversation_history"], expected);
            // 铁律：带历史时不同时带 previous_response_id，也不带会话 id
            assert!(body.get("previous_response_id").is_none() && body.get("session_id").is_none());
        }
    }

    #[test]
    fn extra_instructions_follow_working_dir_and_skill() {
        assert_eq!(build_extra_instructions(None, None), None);
        assert_eq!(build_extra_instructions(Some("  "), Some("  ")), None);

        let home = dirs::home_dir().unwrap_or_else(|| std::path::PathBuf::from("."));
        let dir = home.join("code/repo").to_string_lossy().to_string();
        assert_eq!(
            build_extra_instructions(Some("~/code/repo"), None),
            Some(format!(
                "Current workspace working directory: `{dir}`. Execute all terminal commands and relative file operations under `{dir}`."
            ))
        );
        assert_eq!(
            build_extra_instructions(None, Some("pdf-tools")),
            Some("Prefer invoking and following the installed Hermes skill `pdf-tools` for this task.".to_string())
        );
        assert_eq!(
            build_extra_instructions(None, Some("pdf-tools  docx")),
            Some("Prefer invoking and following the installed Hermes skills `pdf-tools`, `docx` for this task.".to_string())
        );
        let both = build_extra_instructions(Some("/srv/app"), Some("pdf-tools")).unwrap();
        assert_eq!(both.split("\n\n").count(), 2);
        // 远端机器上的路径原样保留，不展开
        assert_eq!(expand_tilde("~root/x"), "~root/x");
        assert_eq!(expand_tilde("/abs/~/x"), "/abs/~/x");
    }

    // ---------- 端到端：真实 HTTP + SSE，Responses ----------

    #[tokio::test]
    async fn streams_full_tool_flow_and_events_larger_than_128kb() {
        let big_output = "输出行\n".repeat(40_000);
        let text_event = format!(
            "event: response.output_text.delta\ndata: {}\n\n",
            json!({"type":"response.output_text.delta","delta":"你好"})
        )
        .into_bytes();
        // "你" 的三个字节被拆到两块里，检验跨块的 UTF-8 解码
        let split_at = text_event.windows(3).position(|w| w == "你".as_bytes()).unwrap() + 2;

        let chunks: Vec<Vec<u8>> = vec![
            sse("response.created", &json!({"type":"response.created","response":{"id":"resp_42"}})),
            b": keep-alive\n\n".to_vec(),
            format!("event: response.reasoning_summary_text.delta\ndata: {}\n\n", json!({"type":"response.reasoning_summary_text.delta","delta":"先看看"})).into_bytes(),
            text_event[..split_at].to_vec(),
            text_event[split_at..].to_vec(),
            sse("response.output_item.added", &json!({"type":"response.output_item.added","item":{"id":"item_0","type":"function_call","call_id":"call_a","name":"terminal","arguments":""}})),
            sse("response.function_call_arguments.delta", &json!({"type":"response.function_call_arguments.delta","item_id":"item_0","delta":"{\"cmd\":"})),
            // 只有 data: 行，事件名靠 JSON 里的 type
            format!("data: {}\n\n", json!({"type":"response.function_call_arguments.delta","item_id":"item_0","delta":"\"ls\"}"})).into_bytes(),
            sse("response.output_item.done", &json!({"type":"response.output_item.done","item":{"id":"item_0","type":"function_call","call_id":"call_a","name":"terminal","arguments":"{\"cmd\":\"ls\"}"}})),
            // 超过 128KB 的工具输出占满一个 SSE 行
            sse("response.output_item.done", &json!({"type":"response.output_item.done","item":{"id":"item_1","type":"function_call_output","call_id":"call_a","output":big_output}})),
            // 超过 128KB 的 response.completed
            sse("response.completed", &json!({"type":"response.completed","response":{"id":"resp_42","status":"completed","output":[{"type":"function_call_output","call_id":"call_a","output":big_output}]}})),
            b"data: [DONE]\n\n".to_vec(),
        ];
        // 工具输出事件与 response.completed 都必须真的超过 128KB，否则这条测试没有覆盖到大事件
        assert!(
            chunks[9].len() > 128 * 1024 && chunks[10].len() > 128 * 1024,
            "大事件尺寸不对: {} / {}",
            chunks[9].len(),
            chunks[10].len()
        );

        let (base_url, log) = spawn_mock(move |_, _| sse_reply(chunks.clone())).await;
        let (result, emitted) = run_stream(&base_url, Some("resp_prev")).await;
        assert_eq!(result, Ok(()));
        assert_eq!(
            emitted,
            vec![
                StreamEvent::Started { response_id: "resp_42".into(), run_id: None, session_id: None },
                StreamEvent::ReasoningDelta { delta: "先看看".into() },
                StreamEvent::TextDelta { delta: "你好".into() },
                StreamEvent::ToolCallStarted { call_id: "call_a".into(), name: "terminal".into(), arguments: String::new() },
                StreamEvent::ToolCallArgsDelta { call_id: "call_a".into(), delta: "{\"cmd\":".into() },
                StreamEvent::ToolCallArgsDelta { call_id: "call_a".into(), delta: "\"ls\"}".into() },
                StreamEvent::ToolCallStarted { call_id: "call_a".into(), name: "terminal".into(), arguments: "{\"cmd\":\"ls\"}".into() },
                StreamEvent::ToolCallFinished { call_id: "call_a".into(), output: big_output.clone() },
                StreamEvent::Completed { response_id: "resp_42".into(), run_id: None, session_id: None, incomplete: false, cancelled: false },
            ]
        );

        // 请求形态：只带 previous_response_id，没有 conversation_history
        let mut seen = requests(&log);
        assert_eq!(seen.len(), 1);
        let (head, body) = seen.remove(0);
        assert!(head.starts_with("POST /v1/responses HTTP/1.1\r\n"), "{head}");
        assert!(has_header(&head, "Authorization: Bearer test-key"));
        assert!(has_header(&head, "Accept: text/event-stream"));
        assert!(has_header(&head, "X-Hermes-Session-Key: sk_test"));
        assert!(!has_header(&head, "X-Hermes-Session-Id"));
        assert_eq!(
            serde_json::from_slice::<Value>(&body).unwrap(),
            json!({"model":"hermes-agent","input":"你好","stream":true,"store":true,"previous_response_id":"resp_prev"})
        );
    }

    #[tokio::test]
    async fn responses_done_marker_commits_but_bare_eof_does_not() {
        let chunks = vec![
            b"data: {\"type\":\"response.created\",\"response\":{\"id\":\"resp_7\"}}\n\n".to_vec(),
            format!("data: {}\n\n", json!({"type":"response.output_text.delta","delta":"部分回答"})).into_bytes(),
        ];
        let partial = chunks.clone();
        let (url, _) = spawn_mock(move |_, _| sse_reply(partial.clone())).await;
        let (result, events) = run_stream(&url, None).await;
        assert!(result.is_err());
        assert!(matches!(events.last(), Some(StreamEvent::Error { .. })));
        assert!(!events.iter().any(|e| matches!(e, StreamEvent::Completed { .. })));
        let mut chunks = chunks;
        chunks.push(b"data: [DONE]\n\n".to_vec());
        let (base_url, log) = spawn_mock(move |_, _| sse_reply(chunks.clone())).await;

        let (result, emitted) = run_stream(&base_url, None).await;
        assert_eq!(result, Ok(()));
        assert_eq!(
            emitted,
            vec![
                StreamEvent::Started { response_id: "resp_7".into(), run_id: None, session_id: None },
                StreamEvent::TextDelta { delta: "部分回答".into() },
                StreamEvent::Completed { response_id: "resp_7".into(), run_id: None, session_id: None, incomplete: false, cancelled: false },
            ]
        );
        let body = body_json(&requests(&log)[0]);
        assert_eq!(body, json!({"model":"hermes-agent","input":"你好","stream":true,"store":true}));
        assert!(body.get("previous_response_id").is_none());

        // 空字符串的 previous_response_id 同样不传
        let (result, _) = run_stream(&base_url, Some("")).await;
        assert_eq!(result, Ok(()));
        let body = body_json(&requests(&log)[1]);
        assert!(body.get("previous_response_id").is_none());
    }

    #[tokio::test]
    async fn responses_request_carries_images_instructions_model_and_session() {
        let chunks = vec![
            b"data: {\"type\":\"response.created\",\"response\":{\"id\":\"resp_img\"}}\n\n".to_vec(),
            // 终态带用量
            format!("data: {}\n\n", json!({"type":"response.completed","response":{"id":"resp_img","status":"completed","usage":{"input_tokens":11,"output_tokens":4,"total_tokens":15}}})).into_bytes(),
        ];
        let (base_url, log) = spawn_mock(move |_, _| {
            (
                200,
                vec![
                    ("content-type", "text/event-stream".to_string()),
                    ("x-hermes-session-id", "sess_img".to_string()),
                ],
                chunks.clone(),
            )
        })
        .await;

        let mut p = payload("这张图里是什么？", None);
        p.images = vec![
            ImageAttachmentInput { name: "shot.png".into(), data_url: PNG.to_string() },
            // 非图片的 data URL、文件引用一律不能发给 Hermes（它会对这些回 400）
            ImageAttachmentInput { name: "note.txt".into(), data_url: "data:text/plain;base64,aGVsbG8=".to_string() },
            ImageAttachmentInput { name: "a.pdf".into(), data_url: "file:///tmp/a.pdf".to_string() },
        ];
        p.working_dir = Some("~/code/repo".to_string());
        p.skill_hint = Some("pdf-tools".to_string());
        p.model_override = Some("gpt-test".to_string());
        p.session_id = Some("sess_img".to_string());

        let (result, emitted) = run_responses(&base_url, p).await;
        assert_eq!(result, Ok(()));
        assert_eq!(
            emitted,
            vec![
                StreamEvent::Started { response_id: "resp_img".into(), run_id: None, session_id: Some("sess_img".into()) },
                StreamEvent::Usage { input_tokens: 11, output_tokens: 4, total_tokens: 15 },
                StreamEvent::Completed { response_id: "resp_img".into(), run_id: None, session_id: Some("sess_img".into()), incomplete: false, cancelled: false },
            ]
        );

        let home = dirs::home_dir().unwrap_or_else(|| std::path::PathBuf::from("."));
        let dir = home.join("code/repo").to_string_lossy().to_string();
        let seen = requests(&log);
        let (head, body) = &seen[0];
        assert!(has_header(head, "X-Hermes-Session-Key: sk_test"));
        assert!(has_header(head, "X-Hermes-Session-Id: sess_img"));
        let body = serde_json::from_slice::<Value>(body).unwrap();
        assert_eq!(body["model"], "gpt-test");
        assert_eq!(
            body["input"],
            json!([{ "role": "user", "content": [
                { "type": "input_text", "text": "这张图里是什么？" },
                { "type": "input_image", "image_url": PNG }
            ] }])
        );
        assert_eq!(
            body["instructions"],
            json!(format!(
                "Current workspace working directory: `{dir}`. Execute all terminal commands and relative file operations under `{dir}`.\n\nPrefer invoking and following the installed Hermes skill `pdf-tools` for this task."
            ))
        );
        // 铁律：不传 conversation_history、不传 input_file / file_id
        assert!(body.get("conversation_history").is_none());
        assert!(!body.to_string().contains("input_file") && !body.to_string().contains("file_id"));
        assert!(!body.to_string().contains("data:text/plain") && !body.to_string().contains("file://"));
    }

    #[tokio::test]
    async fn http_and_stream_failures_are_reported_as_error_events() {
        // 鉴权失败
        let (base_url, _) = spawn_mock(|_, _| json_reply(401, "{\"error\":{\"message\":\"Invalid API key\",\"type\":\"auth\"}}")).await;
        let (result, emitted) = run_stream(&base_url, None).await;
        assert_eq!(result, Err("API Key 认证失败 (401)".to_string()));
        assert_eq!(emitted, vec![StreamEvent::Error { message: "API Key 认证失败 (401)".into(), status: Some(401), code: None }]);

        // 非 JSON 的错误正文
        let (base_url, _) = spawn_mock(|_, _| json_reply(500, "internal boom")).await;
        let (result, emitted) = run_stream(&base_url, None).await;
        assert_eq!(result, Err("Hermes 返回 HTTP 500: internal boom".to_string()));
        assert_eq!(emitted, vec![StreamEvent::Error { message: "Hermes 返回 HTTP 500: internal boom".into(), status: Some(500), code: None }]);

        // 流中途服务端报错
        let chunks = vec![
            b"data: {\"type\":\"response.created\",\"response\":{\"id\":\"resp_5\"}}\n\n".to_vec(),
            format!("data: {}\n\n", json!({"type":"response.failed","response":{"error":{"code":"server_error","message":"模型调用超时"}}})).into_bytes(),
        ];
        let (base_url, _) = spawn_mock(move |_, _| sse_reply(chunks.clone())).await;
        let (result, emitted) = run_stream(&base_url, None).await;
        assert_eq!(result, Err("模型调用超时".to_string()));
        assert_eq!(
            emitted,
            vec![
                StreamEvent::Started { response_id: "resp_5".into(), run_id: None, session_id: None },
                StreamEvent::Error { message: "模型调用超时".into(), status: None, code: Some("server_error".into()) },
            ]
        );

        // 没有服务在听
        let closed = closed_port();
        let (result, emitted) = run_stream(&format!("http://127.0.0.1:{closed}"), None).await;
        let message = result.unwrap_err();
        assert!(message.starts_with("请求 /v1/responses 失败: 无法连接"), "{message}");
        assert_eq!(emitted, vec![StreamEvent::Error { message, status: None, code: None }]);
    }

    // ---------- 端到端：真实 HTTP + SSE，Runs ----------

    /// 一轮完整的 Runs 事件流：工具、审批、思考、评注、正文、终态
    fn full_runs_stream() -> Vec<Vec<u8>> {
        vec![
            b": open\n\n".to_vec(),
            run_frame(0, "tool.started", &run_event("tool.started", json!({
                "tool": "terminal", "preview": "ls -la", "tool_call_id": "call_1"
            }))),
            b": keepalive\n\n".to_vec(),
            run_frame(1, "tool.completed", &run_event("tool.completed", json!({
                "tool": "terminal", "duration": 0.12, "error": false, "tool_call_id": "call_1", "preview": "a.txt"
            }))),
            run_frame(2, "approval.request", &run_event("approval.request", json!({
                "kind": "approval", "prompt_id": "ap_1", "execution_generation": 3,
                "command": "rm -rf build", "description": "清理构建产物", "choices": ["once", "session", "always", "deny"]
            }))),
            run_frame(3, "approval.responded", &run_event("approval.responded", json!({
                "choice": "once", "request_id": "ap_1", "resolved": 1
            }))),
            run_frame(4, "run.steered", &run_event("run.steered", json!({ "accepted": true }))),
            run_frame(5, "reasoning.available", &run_event("reasoning.available", json!({ "text": "先想一下" }))),
            run_frame(6, "message.interim", &run_event("message.interim", json!({
                "text": "我先清理构建产物。", "already_streamed": false
            }))),
            run_frame(7, "message.delta", &run_event("message.delta", json!({ "delta": "清理完" }))),
            run_frame(8, "message.delta", &run_event("message.delta", json!({ "delta": "了。" }))),
            run_frame(9, "run.completed", &run_event("run.completed", json!({
                "completed": true, "partial": false, "interrupted": false, "output": "清理完了。",
                "usage": { "input_tokens": 120, "output_tokens": 34, "total_tokens": 154 }
            }))),
            b": stream closed\n\n".to_vec(),
        ]
    }

    #[tokio::test]
    async fn runs_turn_streams_tools_approval_text_and_usage() {
        let (base_url, log) = spawn_mock(runs_node(full_runs_stream())).await;

        let mut p = payload("清理构建产物", None);
        p.working_dir = Some("~/code/repo".to_string());
        p.session_id = Some("sess_1".to_string());
        let (result, emitted, run_id) = run_turn(&base_url, all_runs(), p).await;

        assert_eq!(result, Ok(()));
        // run_id 在订阅事件之前就写进了 slot，Esc 才停得掉远端任务
        assert_eq!(run_id.as_deref(), Some("run_abc"));
        let home = dirs::home_dir().unwrap_or_else(|| std::path::PathBuf::from("."));
        let dir = home.join("code/repo").to_string_lossy().to_string();
        assert_eq!(
            emitted,
            vec![
                StreamEvent::Started { response_id: String::new(), run_id: Some("run_abc".into()), session_id: Some("sess_9".into()) },
                StreamEvent::ToolCallStarted { call_id: "call_1".into(), name: "terminal".into(), arguments: "ls -la".into() },
                StreamEvent::ToolCallFinished { call_id: "call_1".into(), output: "a.txt".into() },
                StreamEvent::ApprovalRequested {
                    choices: None,
                    run_id: "run_abc".into(),
                    approval_id: "ap_1".into(),
                    tool_name: "terminal".into(),
                    command_preview: "rm -rf build".into(),
                    detail: pretty(&run_event("approval.request", json!({
                        "kind": "approval", "prompt_id": "ap_1", "execution_generation": 3,
                        "command": "rm -rf build", "description": "清理构建产物", "choices": ["once", "session", "always", "deny"]
                    }))),
                },
                StreamEvent::ApprovalResolved { approval_id: "ap_1".into(), choice: "once".into() },
                StreamEvent::ReasoningDelta { delta: "先想一下".into() },
                StreamEvent::TextDelta { delta: "我先清理构建产物。\n\n".into() },
                StreamEvent::TextDelta { delta: "清理完".into() },
                StreamEvent::TextDelta { delta: "了。".into() },
                StreamEvent::Usage { input_tokens: 120, output_tokens: 34, total_tokens: 154 },
                StreamEvent::Completed { response_id: String::new(), run_id: Some("run_abc".into()), session_id: Some("sess_9".into()), incomplete: false, cancelled: false },
            ]
        );

        // 请求形态
        let seen = requests(&log);
        let mut targets: Vec<(String, String)> = seen.iter().map(|(head, _)| request_target(head)).collect();
        assert_eq!(&targets[..3], &[
            ("POST".to_string(), "/v1/runs".to_string()),
            ("GET".to_string(), "/v1/runs/run_abc".to_string()),
            ("GET".to_string(), "/v1/runs/run_abc/events".to_string()),
        ]);
        targets.clear();
        let (create, _) = &seen[0];
        assert!(has_header(create, "Authorization: Bearer test-key"));
        assert!(has_header(create, "X-Hermes-Session-Key: sk_test"));
        assert!(has_header(create, "Idempotency-Key: req_1"));
        let body = body_json(&seen[0]);
        assert_eq!(
            body,
            json!({
                "model": "hermes-agent",
                "input": "清理构建产物",
                "instructions": format!(
                    "Current workspace working directory: `{dir}`. Execute all terminal commands and relative file operations under `{dir}`."
                ),
                "session_id": "sess_1"
            })
        );
        let (status, _) = &seen[1];
        assert!(has_header(status, "Authorization: Bearer test-key"));
        let (events, _) = &seen[2];
        assert!(has_header(events, "Accept: text/event-stream"));
        assert!(has_header(events, "Authorization: Bearer test-key"));
    }

    #[tokio::test]
    async fn runs_turn_sends_images_as_multimodal_content() {
        let (base_url, log) = spawn_mock(runs_node(vec![run_frame(0, "run.completed", &run_event("run.completed", json!({
            "completed": true, "output": "图里是一只猫。"
        })))]))
        .await;

        let mut p = payload("这是什么？", None);
        p.images = vec![
            ImageAttachmentInput { name: "a.png".into(), data_url: PNG.to_string() },
            ImageAttachmentInput { name: "b.jpg".into(), data_url: "data:image/jpeg;base64,/9j/".to_string() },
            // 非图片的不发
            ImageAttachmentInput { name: "c.txt".into(), data_url: "data:text/plain;base64,aGk=".to_string() },
        ];
        let (result, emitted, _) = run_turn(&base_url, all_runs(), p).await;

        assert_eq!(result, Ok(()));
        assert_eq!(
            emitted,
            vec![
                StreamEvent::Started { response_id: String::new(), run_id: Some("run_abc".into()), session_id: Some("sess_9".into()) },
                StreamEvent::TextDelta { delta: "图里是一只猫。".into() },
                StreamEvent::Completed { response_id: String::new(), run_id: Some("run_abc".into()), session_id: Some("sess_9".into()), incomplete: false, cancelled: false },
            ]
        );
        let body = body_json(&requests(&log)[0]);
        assert_eq!(
            body["input"],
            json!([{ "role": "user", "content": [
                { "type": "text", "text": "这是什么？" },
                { "type": "image_url", "image_url": { "url": PNG } },
                { "type": "image_url", "image_url": { "url": "data:image/jpeg;base64,/9j/" } }
            ] }])
        );
        let text = body.to_string();
        assert!(!text.contains("data:text/plain") && !text.contains("input_file") && !text.contains("file_id"));
    }

    #[tokio::test]
    async fn runs_without_session_id_in_create_response_reports_it_from_run_status() {
        let (base_url, _) = spawn_mock(runs_node(vec![run_frame(0, "run.cancelled", &run_event("run.cancelled", json!({
            "completed": false, "interrupted": true
        })))]))
        .await;
        let (result, emitted, run_id) = run_turn(&base_url, all_runs(), payload("你好", None)).await;
        assert_eq!(result, Ok(()));
        assert_eq!(run_id.as_deref(), Some("run_abc"));
        assert_eq!(
            emitted,
            vec![
                StreamEvent::Started { response_id: String::new(), run_id: Some("run_abc".into()), session_id: Some("sess_9".into()) },
                StreamEvent::Completed { response_id: String::new(), run_id: Some("run_abc".into()), session_id: Some("sess_9".into()), incomplete: false, cancelled: true },
            ]
        );
    }

    #[tokio::test]
    async fn runs_transport_is_chosen_by_capabilities_config_and_chain() {
        let responses = vec![
            b"data: {\"type\":\"response.created\",\"response\":{\"id\":\"resp_r\"}}\n\n".to_vec(),
            format!("data: {}\n\n", json!({"type":"response.completed","response":{"id":"resp_r","status":"completed"}})).into_bytes(),
        ];
        // 两种端点都在：看谁被调用
        let (base_url, log) = spawn_mock(move |head, _| match request_target(head) {
            (method, path) if method == "POST" && path == "/v1/runs" => {
                json_reply(202, r#"{"run_id":"run_abc"}"#)
            }
            (method, path) if method == "POST" && path == "/v1/responses" => sse_reply(responses.clone()),
            _ => runs_node(vec![b": stream closed\n\n".to_vec()])(head, &[]),
        })
        .await;

        let posted = |log: &RequestLog| {
            requests(log)
                .iter()
                .filter(|(head, _)| head.starts_with("POST /v1/runs "))
                .count()
        };

        // 能力位说不支持 runs：直接走 Responses
        let (_, emitted, run_id) = run_turn(&base_url, NodeCapabilities::default(), payload("你好", None)).await;
        assert_eq!(run_id, None);
        assert_eq!(emitted[0], StreamEvent::Started { response_id: "resp_r".into(), run_id: None, session_id: None });
        assert_eq!(posted(&log), 0);

        // 支持 runs：走 Runs
        let (result, _, run_id) = run_turn(&base_url, all_runs(), payload("你好", None)).await;
        assert_eq!(run_id.as_deref(), Some("run_abc"));
        assert_eq!(posted(&log), 1, "{result:?}");

        // 支持 runs，但这条会话带着 previous_response_id：留在 Responses 链上
        let (_, emitted, run_id) = run_turn(&base_url, all_runs(), payload("你好", Some("resp_prev"))).await;
        assert_eq!(run_id, None);
        assert_eq!(emitted[0], StreamEvent::Started { response_id: "resp_r".into(), run_id: None, session_id: None });
        assert_eq!(posted(&log), 1);
    }

    #[test]
    fn transport_setting_overrides_capabilities() {
        let mut p = profile("http://127.0.0.1:8642");
        assert_eq!(transport_of(&p), Transport::Auto);
        p.transport = Some("runs".to_string());
        assert_eq!(transport_of(&p), Transport::Runs);
        p.transport = Some(" responses ".to_string());
        assert_eq!(transport_of(&p), Transport::Responses);
        p.transport = Some("nonsense".to_string());
        assert_eq!(transport_of(&p), Transport::Auto);
    }

    #[tokio::test]
    async fn production_client_does_not_forward_submissions_to_redirect_targets() {
        let (base, log) = spawn_mock(|_, _| (307, vec![("location", "/other".into())], vec![])).await;
        let error = execute_agent_turn_with(crate::new_http_client(), profile(&base), all_runs(),
            bot_payload("coder"), Arc::new(Mutex::new(None)), &|_| {}).await.unwrap_err();
        assert_eq!(error.status, Some(307));
        assert_eq!(paths_of(&log), ["/p/coder/v1/runs"]);
    }

    #[tokio::test]
    async fn submitted_turn_never_switches_endpoint_and_preserves_failure_metadata() {
        for (status, code) in [
            (404, "profile_unknown"), (405, "not_allowed"), (401, "unauthorized"),
            (403, "forbidden"), (409, "permission_denied"), (409, "unknown_execution"),
            (409, "admission_conflict"), (409, "idempotency_key_conflict"), (409, "session_busy"),
            (503, "admission_queued"),
        ] {
            for runs in [true, false] {
                let body = if runs { json!({"error":{"message":"opaque","code":code}}) }
                    else { json!({"message":"opaque","code":code}) };
                let (base, log) = spawn_mock(move |_, _| json_reply(status, &body.to_string())).await;
                let events = StdMutex::new(Vec::new());
                let caps = if runs { all_runs() } else { NodeCapabilities::default() };
                let error = execute_agent_turn_with(Client::new(), profile(&base), caps, bot_payload("coder"),
                    Arc::new(Mutex::new(None)), &|event| events.lock().unwrap().push(event)).await.unwrap_err();
                assert_eq!(error.status, Some(status));
                assert_eq!(error.code.as_deref(), Some(code));
                assert_eq!(events.into_inner().unwrap(), [error.event()]);
                let ipc = serde_json::to_value(error.event()).unwrap();
                assert_eq!(ipc["status"], status);
                assert_eq!(ipc["code"], code);
                assert_eq!(paths_of(&log), [if runs { "/p/coder/v1/runs" } else { "/p/coder/v1/responses" }]);
            }
        }
    }

    #[tokio::test]
    async fn runs_http_failures_are_reported_without_touching_responses() {
        for (code, body, expected) in [
            (401u16, "{\"error\":{\"message\":\"Invalid API key\"}}", "API Key 认证失败 (401)"),
            (400u16, "{\"error\":{\"message\":\"Unknown session\"}}", "Hermes 返回 HTTP 400: Unknown session"),
            (429u16, "{\"error\":{\"message\":\"Too many concurrent requests\"}}", "Hermes 返回 HTTP 429: Too many concurrent requests"),
            (500u16, "boom", "Hermes 返回 HTTP 500: boom"),
        ] {
            let (base_url, log) = spawn_mock(move |_, _| json_reply(code, body)).await;
            let (result, emitted, run_id) = run_turn(&base_url, all_runs(), payload("你好", None)).await;
            assert_eq!(result, Err(expected.to_string()), "{code}");
            assert_eq!(emitted, vec![StreamEvent::Error { message: expected.to_string(), status: Some(code), code: None }], "{code}");
            assert_eq!(run_id, None, "{code}");
            // 只试了 /v1/runs 一次，没有换 Responses 再发一遍
            assert_eq!(requests(&log).len(), 1, "{code}");
        }

        // 没有服务在听
        let closed = closed_port();
        let (result, emitted, _) = run_turn(&format!("http://127.0.0.1:{closed}"), all_runs(), payload("你好", None)).await;
        let message = result.unwrap_err();
        assert!(message.starts_with("请求 /v1/runs 失败: 无法连接"), "{message}");
        assert_eq!(emitted, vec![StreamEvent::Error { message, status: None, code: None }]);
    }

    #[tokio::test]
    async fn runs_create_response_without_run_id_is_an_error() {
        let (base_url, log) = spawn_mock(|_, _| json_reply(200, "{\"status\":\"started\"}")).await;
        let (result, emitted, run_id) = run_turn(&base_url, all_runs(), payload("你好", None)).await;
        assert_eq!(result, Err("Hermes 没有返回 run_id".to_string()));
        assert_eq!(emitted, vec![StreamEvent::Error { message: "Hermes 没有返回 run_id".to_string(), status: None, code: None }]);
        assert_eq!(run_id, None);
        assert_eq!(requests(&log).len(), 1);
    }

    #[tokio::test]
    async fn runs_event_stream_failure_stops_the_orphaned_run() {
        for code in [404u16, 409, 500] {
            let stopped = Arc::new(AtomicUsize::new(0));
            let counter = stopped.clone();
            let (base_url, _) = spawn_mock(move |head, _| match request_target(head) {
                (method, path) if method == "POST" && path == "/v1/runs" => {
                    json_reply(202, r#"{"run_id":"run_abc"}"#)
                }
                (method, path) if method == "POST" && path.ends_with("/stop") => {
                    counter.fetch_add(1, Ordering::Relaxed);
                    json_reply(200, "{\"run_id\":\"run_abc\",\"status\":\"stopping\"}")
                }
                (method, path) if method == "GET" && path.ends_with("/events") => {
                    json_reply(code, "{\"error\":{\"message\":\"no such stream\"}}")
                }
                _ => json_reply(200, "{\"run_id\":\"run_abc\"}"),
            })
            .await;
            let (result, emitted, run_id) = run_turn(&base_url, all_runs(), payload("你好", None)).await;
            assert!(result.is_err(), "{code} {emitted:?}");
            assert_eq!(run_id.as_deref(), Some("run_abc"));
            assert_eq!(emitted[0].type_name(), "started");
            assert_eq!(emitted.last().unwrap().type_name(), "error");
            // run 已经在服务端起来了，订阅不上就得停掉
            assert_eq!(stopped.load(Ordering::Relaxed), 1, "{code}");
        }
    }

    #[tokio::test]
    async fn runs_stream_breaking_midway_reports_error_and_leaves_the_run_alive() {
        let stopped = Arc::new(AtomicUsize::new(0));
        let counter = stopped.clone();
        // 先正常下发一帧，随后是非法的 UTF-8 字节，流在半路断掉
        let stream = vec![
            run_frame(0, "message.delta", &run_event("message.delta", json!({ "delta": "写到一半" }))),
            b"data: \xff\xfe\xfd\n\n".to_vec(),
        ];
        let (base_url, _) = spawn_mock(move |head, _| match request_target(head) {
            (method, path) if method == "POST" && path.ends_with("/stop") => {
                counter.fetch_add(1, Ordering::Relaxed);
                json_reply(200, "{}")
            }
            _ => runs_node(stream.clone())(head, &[]),
        })
        .await;
        let (result, emitted, _) = run_turn(&base_url, all_runs(), payload("你好", None)).await;
        let message = result.unwrap_err();
        assert!(message.starts_with("SSE 流中断: 响应不是合法的 UTF-8"), "{message}");
        assert_eq!(emitted[1], StreamEvent::TextDelta { delta: "写到一半".into() });
        assert_eq!(emitted.last().unwrap().type_name(), "error");
        // 任务可能还在服务端正常推进：不因为传输抖动把它掐掉
        assert_eq!(stopped.load(Ordering::Relaxed), 0);
    }

    #[tokio::test]
    async fn runs_budget_exhaustion_completes_as_incomplete() {
        let stream = vec![
            run_frame(0, "message.delta", &run_event("message.delta", json!({ "delta": "做了三步。" }))),
            run_frame(1, "run.failed", &run_event("run.failed", json!({
                "completed": false, "partial": true, "interrupted": false,
                "turn_exit_reason": "max_iterations_reached(25/25)", "output": "做了三步。",
                "usage": { "input_tokens": 900, "output_tokens": 400, "total_tokens": 1300 }
            }))),
        ];
        let (base_url, _) = spawn_mock(runs_node(stream)).await;
        let (result, emitted, _) = run_turn(&base_url, all_runs(), payload("继续做", None)).await;
        assert_eq!(result, Ok(()));
        assert_eq!(
            emitted,
            vec![
                StreamEvent::Started { response_id: String::new(), run_id: Some("run_abc".into()), session_id: Some("sess_9".into()) },
                StreamEvent::TextDelta { delta: "做了三步。".into() },
                StreamEvent::Usage { input_tokens: 900, output_tokens: 400, total_tokens: 1300 },
                StreamEvent::Completed { response_id: String::new(), run_id: Some("run_abc".into()), session_id: Some("sess_9".into()), incomplete: true, cancelled: false },
            ]
        );
    }

    #[tokio::test]
    async fn runs_failure_mid_stream_reports_error() {
        let stream = vec![
            run_frame(0, "message.delta", &run_event("message.delta", json!({ "delta": "写到一半" }))),
            run_frame(1, "run.failed", &run_event("run.failed", json!({
                "completed": false, "partial": false, "interrupted": false, "error": "model provider timeout"
            }))),
        ];
        let (base_url, _) = spawn_mock(runs_node(stream)).await;
        let (result, emitted, _) = run_turn(&base_url, all_runs(), payload("你好", None)).await;
        assert_eq!(result, Err("model provider timeout".to_string()));
        assert_eq!(emitted.last().unwrap(), &StreamEvent::Error { message: "model provider timeout".into(), status: None, code: None });
        assert_eq!(emitted.len(), 3);
    }

    /// 和 runs_node 相同，只是 run 状态由调用方给
    fn runs_node_with_status(events: Vec<Vec<u8>>, status: Reply) -> impl Fn(&str, &[u8]) -> Reply {
        move |head, _| match request_target(head) {
            (method, path) if method == "POST" && path == "/v1/runs" => {
                json_reply(202, r#"{"run_id":"run_abc","status":"started","replayed":false}"#)
            }
            (method, path) if method == "GET" && path == "/v1/runs/run_abc" => status.clone(),
            (method, path) if method == "GET" && path == "/v1/runs/run_abc/events" => {
                sse_reply(events.clone())
            }
            _ => json_reply(404, "{\"error\":{\"message\":\"not found\"}}"),
        }
    }

    #[tokio::test]
    async fn runs_stream_ending_before_the_terminal_event_completes_only_if_the_run_did() {
        // 事件流在终态之前断了，但任务其实在服务端跑完了：按状态收尾，正文和用量从状态里补齐
        let events = vec![b": stream closed\n\n".to_vec()];
        let status = r#"{"run_id":"run_abc","status":"completed","session_id":"sess_9","completed":true,"output":"完整回答。","usage":{"input_tokens":12,"output_tokens":5}}"#;
        let (base_url, log) = spawn_mock(runs_node_with_status(events, json_reply(200, status))).await;

        let (result, emitted, _) = run_turn(&base_url, all_runs(), payload("你好", None)).await;
        assert_eq!(result, Ok(()));
        assert_eq!(
            emitted,
            vec![
                StreamEvent::Started { response_id: String::new(), run_id: Some("run_abc".into()), session_id: Some("sess_9".into()) },
                StreamEvent::TextDelta { delta: "完整回答。".into() },
                StreamEvent::Usage { input_tokens: 12, output_tokens: 5, total_tokens: 17 },
                StreamEvent::Completed { response_id: String::new(), run_id: Some("run_abc".into()), session_id: Some("sess_9".into()), incomplete: false, cancelled: false },
            ]
        );
        // 断流之后回头查了一次任务状态
        let targets = requests(&log).iter().map(|(head, _)| request_target(head)).collect::<Vec<_>>();
        assert_eq!(
            targets,
            vec![
                ("POST".to_string(), "/v1/runs".to_string()),
                ("GET".to_string(), "/v1/runs/run_abc".to_string()),
                ("GET".to_string(), "/v1/runs/run_abc/events".to_string()),
                ("GET".to_string(), "/v1/runs/run_abc".to_string()),
            ]
        );

        // 正文已经下发了一部分：状态里的完整回答不再重复下发
        let events = vec![run_frame(0, "message.delta", &run_event("message.delta", json!({ "delta": "前半句" })))];
        let status = r#"{"run_id":"run_abc","status":"completed","output":"前半句，后半句。"}"#;
        let (base_url, _) = spawn_mock(runs_node_with_status(events, json_reply(200, status))).await;
        let (result, emitted, _) = run_turn(&base_url, all_runs(), payload("你好", None)).await;
        assert_eq!(result, Ok(()));
        assert_eq!(
            emitted,
            vec![
                StreamEvent::Started { response_id: String::new(), run_id: Some("run_abc".into()), session_id: None },
                StreamEvent::TextDelta { delta: "前半句".into() },
                StreamEvent::TextDelta { delta: "，后半句。".into() },
                StreamEvent::Completed { response_id: String::new(), run_id: Some("run_abc".into()), session_id: None, incomplete: false, cancelled: false },
            ]
        );
    }

    #[tokio::test]
    async fn early_eof_requires_exact_unicode_prefix_and_success_without_replaying_interim() {
        for (kind, output, expected) in [
            ("completed", "早\n\n中😀。", "早\n\n中😀。"),
            ("completed", "早\n\n中😀", "早\n\n中😀"),
            ("completed", "早\n\n中", "早\n\n中😀"),
            ("completed", "中😀。", "早\n\n中😀"),
            ("completed", "早\n\n中😃。", "早\n\n中😀"),
            ("cancelled", "早\n\n中😀。", "早\n\n中😀"),
            ("failed", "早\n\n中😀。", "早\n\n中😀"),
            ("incomplete", "早\n\n中😀。", "早\n\n中😀"),
        ] {
            let frames = vec![
                run_frame(0, "message.interim", &json!({"text":"早"})),
                run_frame(1, "message.interim", &json!({"text":"早"})),
                run_frame(2, "message.delta", &json!({"delta":"中"})),
                run_frame(3, "message.delta", &json!({"delta":"😀"})),
                run_frame(4, "message.interim", &json!({"text":"中😀","already_streamed":true})),
            ];
            let status = json!({"run_id":"run_abc","status":kind,"output":output});
            let (url, log) = spawn_mock(runs_node_with_status(frames, json_reply(200, &status.to_string()))).await;
            let (result, emitted, _) = run_turn(&url, all_runs(), payload("x", None)).await;
            let joined = emitted.iter().filter_map(|e| match e {
                StreamEvent::TextDelta { delta } => Some(delta.as_str()), _ => None,
            }).collect::<String>();
            assert_eq!(joined, expected);
            assert_eq!(result.is_err(), kind == "failed");
            assert_eq!(requests(&log).iter().filter(|(h,_)| h.starts_with("POST ")).count(), 1);
        }
    }

    #[tokio::test]
    async fn early_eof_preserves_lookup_denials_and_nonterminal_admissions() {
        for (http, body, status, code) in [
            (200, r#"{"status":"unknown"}"#, None, Some("unknown_execution")),
            (200, r#"{"status":"queued"}"#, None, Some("admission_queued")),
            (409, r#"{"error":{"code":"unknown_execution"}}"#, Some(409), Some("unknown_execution")),
            (503, r#"{"code":"admission_queued"}"#, Some(503), Some("admission_queued")),
            (401, "denied", Some(401), None),
            (404, "missing", Some(404), None),
            (500, "boom", Some(500), None),
        ] {
            let (url, log) = spawn_mock(runs_node_with_status(vec![], json_reply(http, body))).await;
            let (result, events, _) = run_turn(&url, all_runs(), payload("x", None)).await;
            let error = StreamEvent::Error {
                message: result.unwrap_err(), status, code: code.map(str::to_string),
            };
            assert_eq!(events.last(), Some(&error));
            assert_eq!(requests(&log).iter().filter(|(h, _)| h.starts_with("POST ")).count(), 1);
        }
    }

    #[tokio::test]
    async fn runs_stream_ending_while_the_run_is_still_going_reports_an_error() {
        // 以前这里会发一枚 completed：跑到一半断网的残缺回答被标成 done，续聊时还拿它当上下文
        for status in [
            json_reply(200, r#"{"run_id":"run_abc","status":"running"}"#),
            json_reply(200, r#"{"run_id":"run_abc","status":"waiting_for_approval"}"#),
            json_reply(200, r#"{"run_id":"run_abc","status":"stopping"}"#),
            // 没见过的状态也按没跑完处理，宁可不认
            json_reply(200, r#"{"run_id":"run_abc","status":"paused"}"#),
            // 状态查不到：接口没有、出错、回了不是 JSON 的东西
            json_reply(200, r#"{"run_id":"another","status":"completed","output":"写到一半。"}"#),
            json_reply(200, "not json"),
        ] {
            let label = format!("{status:?}");
            let events = vec![run_frame(0, "message.delta", &run_event("message.delta", json!({ "delta": "写到一半" })))];
            let (base_url, _) = spawn_mock(runs_node_with_status(events, status)).await;
            let (result, emitted, _) = run_turn(&base_url, all_runs(), payload("你好", None)).await;
            let message = "事件流在任务结束前意外断开".to_string();
            assert_eq!(result, Err(message.clone()), "{label}");
            assert_eq!(emitted.last(), Some(&StreamEvent::Error { message, status: None, code: None }), "{label}");
            assert!(!emitted.iter().any(|event| matches!(event, StreamEvent::Completed { .. })), "{label} {emitted:?}");
        }
    }

    #[tokio::test]
    async fn runs_stream_ending_after_the_run_stopped_reports_its_real_outcome() {
        let events = vec![b": stream closed\n\n".to_vec()];
        let turn = |status: &'static str| {
            let events = events.clone();
            async move {
                let (base_url, _) = spawn_mock(runs_node_with_status(events, json_reply(200, status))).await;
                run_turn(&base_url, all_runs(), payload("你好", None)).await
            }
        };

        // 在 CLI 或别处被取消：和收到 run.cancelled 事件一样，带上 cancelled 标记
        let (result, emitted, _) = turn(r#"{"run_id":"run_abc","status":"cancelled","session_id":"sess_9"}"#).await;
        assert_eq!(result, Ok(()));
        assert_eq!(
            emitted.last(),
            Some(&StreamEvent::Completed { response_id: String::new(), run_id: Some("run_abc".into()), session_id: Some("sess_9".into()), incomplete: false, cancelled: true })
        );

        // 任务失败了：报服务端记下的原因，不套断流的文案
        let (result, emitted, _) = turn(r#"{"run_id":"run_abc","status":"failed","error":"model provider timeout"}"#).await;
        assert_eq!(result, Err("model provider timeout".to_string()));
        assert_eq!(emitted.last(), Some(&StreamEvent::Error { message: "model provider timeout".into(), status: None, code: None }));

        // 失败了但没记原因：退回断流的文案
        let (result, _, _) = turn(r#"{"run_id":"run_abc","status":"failed"}"#).await;
        assert_eq!(result, Err("事件流在任务结束前意外断开".to_string()));

        // 撞上步数上限：保留已发正文，不能从失败状态补发 output
        let status = r#"{"run_id":"run_abc","status":"failed","partial":true,"turn_exit_reason":"max_iterations_reached(25/25)","output":"已完成前三步。","usage":{"input_tokens":900,"output_tokens":400}}"#;
        let (result, emitted, _) = turn(status).await;
        assert_eq!(result, Ok(()));
        assert_eq!(
            emitted,
            vec![
                StreamEvent::Started { response_id: String::new(), run_id: Some("run_abc".into()), session_id: None },
                StreamEvent::Usage { input_tokens: 900, output_tokens: 400, total_tokens: 1300 },
                StreamEvent::Completed { response_id: String::new(), run_id: Some("run_abc".into()), session_id: None, incomplete: true, cancelled: false },
            ]
        );
    }

    #[tokio::test]
    async fn runs_turn_reports_a_late_session_id_on_completed() {
        // 任务刚入队时，创建响应和状态里都还没有会话 id，started 之后才分配：
        // 这一会儿前端拿不到，收尾时从 completed 事件上补回来
        let events = vec![
            run_frame(0, "run.started", &run_event("run.started", json!({ "session_id": "sess_late" }))),
            run_frame(1, "message.delta", &run_event("message.delta", json!({ "delta": "答完了" }))),
            run_frame(2, "run.completed", &run_event("run.completed", json!({ "session_id": "sess_late", "completed": true }))),
        ];
        let (base_url, _) = spawn_mock(move |head, _| match request_target(head) {
            (method, path) if method == "POST" && path == "/v1/runs" => {
                json_reply(202, r#"{"run_id":"run_abc","status":"queued"}"#)
            }
            (method, path) if method == "GET" && path == "/v1/runs/run_abc" => {
                json_reply(200, r#"{"run_id":"run_abc","status":"queued"}"#)
            }
            (method, path) if method == "GET" && path == "/v1/runs/run_abc/events" => {
                sse_reply(events.clone())
            }
            _ => json_reply(404, "{}"),
        })
        .await;

        let (result, emitted, _) = run_turn(&base_url, all_runs(), payload("你好", None)).await;
        assert_eq!(result, Ok(()));
        assert_eq!(
            emitted,
            vec![
                StreamEvent::Started { response_id: String::new(), run_id: Some("run_abc".into()), session_id: None },
                StreamEvent::QueueState { queued: true },
                StreamEvent::QueueState { queued: false },
                StreamEvent::TextDelta { delta: "答完了".into() },
                StreamEvent::Completed { response_id: String::new(), run_id: Some("run_abc".into()), session_id: Some("sess_late".into()), incomplete: false, cancelled: false },
            ]
        );
    }

    #[tokio::test]
    async fn reasoning_effort_is_turn_local_on_both_transports() {
        for (runs, provider, enabled) in [
            (true, "a", true), (true, "b", true), (false, "a", true), (false, "b", true),
            (true, "a", false), (false, "b", false),
        ] {
            let (url, log) = spawn_mock(|_, _| json_reply(400, "{}")).await;
            let mut request = payload("test", None);
            request.model_override = Some("same".into());
            request.provider_override = Some(provider.into());
            request.reasoning_effort = enabled.then(|| "high".into());
            let caps = if runs { all_runs() } else { NodeCapabilities::default() };
            let _ = run_turn(&url, caps, request).await;
            let calls = log.lock().unwrap();
            assert_eq!(calls.len(), 1);
            assert!(has_header(&calls[0].0, "Idempotency-Key: req_1"));
            assert_eq!(request_target(&calls[0].0).1, if runs { "/v1/runs" } else { "/v1/responses" });
            assert_eq!(body_json(&calls[0])["model"], "same");
            assert_eq!(body_json(&calls[0])["provider"], provider);
            if enabled {
                assert_eq!(body_json(&calls[0])["model_options"], json!({"reasoning":{"effort":"high"}}));
            } else {
                assert!(body_json(&calls[0]).get("model_options").is_none());
            }
        }
        let mut body = json!({});
        apply_model_options(&mut body, &payload("test", None));
        assert!(body.get("model_options").is_none());
    }

    #[test]
    fn permissions_alone_do_not_suggest_migration() {
        let code = reqwest::StatusCode::CONFLICT;
        assert!(!describe_http_failure(code, r#"{"error":{"code":"permission_denied"}}"#).contains("新建会话"));
        assert_eq!(describe_http_failure(code, r#"{"error":{"message":"busy"}}"#), "Hermes 返回 HTTP 409: busy");
    }

    #[tokio::test]
    async fn a_terminal_pending_steer_is_reported_before_completion() {
        let events = vec![run_frame(0, "run.completed", &run_event("run.completed",
            json!({"pending_steer":"later", "completed":true})))];
        let (url, _) = spawn_mock(runs_node(events)).await;
        let (_, emitted, _) = run_turn(&url, all_runs(), payload("test", None)).await;
        assert!(matches!(emitted.last(), Some(StreamEvent::Completed { .. })));
        assert!(emitted.contains(&StreamEvent::PendingSteer { text: "later".into() }));
    }

    #[tokio::test]
    async fn responses_stream_ending_with_nothing_received_is_an_error() {
        // 只有 [DONE] 或心跳，正文和响应 id 都没有：按断线报，不发 completed
        for chunks in [
            vec![b"data: [DONE]\n\n".to_vec()],
            vec![b": keep-alive\n\n".to_vec()],
            // 只想过、没答：同样不算有内容
            vec![format!("data: {}\n\n", json!({"type":"response.reasoning.delta","delta":"只想了想"})).into_bytes()],
            Vec::new(),
        ] {
            let label = format!("{chunks:?}");
            let (base_url, _) = spawn_mock(move |_, _| sse_reply(chunks.clone())).await;
            let (result, emitted) = run_stream(&base_url, None).await;
            let message = "响应流意外断开，未收到任何内容".to_string();
            assert_eq!(result, Err(message.clone()), "{label}");
            assert_eq!(emitted.last(), Some(&StreamEvent::Error { message, status: None, code: None }), "{label}");
            assert!(!emitted.iter().any(|event| matches!(event, StreamEvent::Completed { .. })), "{label}");
        }

        // 响应 id 与明确的 [DONE] 结束标记可以提交
        let chunks = vec![b"data: {\"type\":\"response.created\",\"response\":{\"id\":\"resp_only\"}}\n\ndata: [DONE]\n\n".to_vec()];
        let (base_url, _) = spawn_mock(move |_, _| sse_reply(chunks.clone())).await;
        let (result, emitted) = run_stream(&base_url, None).await;
        assert_eq!(result, Ok(()));
        assert_eq!(
            emitted.last(),
            Some(&StreamEvent::Completed { response_id: "resp_only".into(), run_id: None, session_id: None, incomplete: false, cancelled: false })
        );
    }

    // ---------- 控制面 ----------

    #[tokio::test]
    async fn stop_run_posts_to_the_stop_endpoint_and_tolerates_missing_runs() {
        for code in [200u16, 202, 404, 409] {
            let (base_url, log) = spawn_mock(move |head, _| {
                assert!(has_header(head, "Authorization: Bearer test-key"), "{head}");
                json_reply(code, "{\"run_id\":\"run_abc\",\"status\":\"stopping\"}")
            })
            .await;
            let result = stop_run(&Client::new(), &profile(&base_url), "run_abc").await;
            assert_eq!(result, Ok(()), "{code}");
            let seen = requests(&log);
            assert!(seen[0].0.starts_with("POST /v1/runs/run_abc/stop HTTP/1.1\r\n"), "{code}");
        }

        let closed = closed_port();
        let err = stop_run(&Client::new(), &profile(&format!("http://127.0.0.1:{closed}")), "run_abc")
            .await
            .unwrap_err();
        assert!(err.starts_with("停止远端任务失败: 无法连接"), "{err}");
    }

    #[tokio::test]
    async fn steer_requires_acceptance_and_never_reposts() {
        for (status, body, code) in [
            (200, r#"{"accepted":true}"#, None),
            (200, r#"{"accepted":false}"#, None),
            (404, "{}", None), (405, "{}", None),
            (409, r#"{"error":{"code":"run_not_accepting_steer"}}"#, Some("run_not_accepting_steer")),
            (409, r#"{"code":"steer_not_accepted"}"#, Some("steer_not_accepted")),
        ] {
            let (url, log) = spawn_mock(move |_, _| json_reply(status, body)).await;
            let result = steer_run(&Client::new(), &profile(&url), "run_abc", "插话").await;
            assert_eq!(paths_of(&log), ["/v1/runs/run_abc/steer"]);
            assert_eq!(body_json(&requests(&log)[0]), json!({"text":"插话"}));
            if body.contains("true") {
                assert!(result.is_ok());
            } else {
                let error = result.unwrap_err();
                assert_eq!(error.code.as_deref(), code);
                if status != 200 { assert_eq!(error.status, Some(status)); }
            }
        }
    }

    #[tokio::test]
    async fn approval_response_sends_choice_and_decision_together() {
        let (base_url, log) = spawn_mock(|_, _| {
            json_reply(200, "{\"object\":\"hermes.run.approval_response\",\"resolved\":1}")
        })
        .await;
        // 普通模式：没记过执行代次
        let result = respond_run_approval(&Client::new(), &profile(&base_url), "run_abc", Some("ap_2"), "deny").await;
        assert_eq!(result, Ok(()));
        let seen = requests(&log);
        assert!(seen[0].0.starts_with("POST /v1/runs/run_abc/approval HTTP/1.1\r\n"));
        assert!(has_header(&seen[0].0, "Authorization: Bearer test-key"));
        assert_eq!(
            body_json(&seen[0]),
            json!({ "choice": "deny", "decision": "deny", "approval_id": "ap_2", "request_id": "ap_2" })
        );

        // 事件里没有审批 id（只有 run 级别的兜底值）：不能拿 run_id 去指认某一条审批
        let client = Client::new();
        let node = profile(&base_url);
        assert_eq!(respond_run_approval(&client, &node, "run_abc", Some("run_abc"), "once").await, Ok(()));
        assert_eq!(respond_run_approval(&client, &node, "run_abc", Some("  "), "once").await, Ok(()));
        assert_eq!(respond_run_approval(&client, &node, "run_abc", None, "session").await, Ok(()));
        let seen = requests(&log);
        assert_eq!(body_json(&seen[1]), json!({ "choice": "once", "decision": "once", "approval_id": null }));
        assert_eq!(body_json(&seen[2]), json!({ "choice": "once", "decision": "once", "approval_id": null }));
        assert_eq!(body_json(&seen[3]), json!({ "choice": "session", "decision": "session", "approval_id": null }));
    }

    #[tokio::test]
    async fn approval_response_uses_exact_field_set_when_generation_is_known() {
        let (base_url, log) = spawn_mock(|_, _| json_reply(200, "{\"run_id\":\"run_abc\",\"resolved\":true}")).await;
        remember_approval_generation("run_abc", "ap_exact", 3);
        let result = respond_run_approval(&Client::new(), &profile(&base_url), "run_abc", Some("ap_exact"), "once").await;
        assert_eq!(result, Ok(()));
        // 会话权限管理模式：字段集必须恰好是这三个，多一个都会被拒
        assert_eq!(
            body_json(&requests(&log)[0]),
            json!({ "request_id": "ap_exact", "execution_generation": 3, "choice": "once" })
        );
        // 服务端收下了才清：再答一次会退回普通形态
        assert_eq!(peek_approval_generation("run_abc", "ap_exact"), None);
    }

    #[tokio::test]
    async fn approval_generation_survives_a_failed_attempt() {
        // 第一次没送到（网络抖动、隧道刚断）：以前发之前就把执行代次删了，第二次点只能退化成普通形态，
        // 网关要的恰好是会话权限管理那套字段，怎么点都过不去
        let attempts = Arc::new(AtomicUsize::new(0));
        let counter = attempts.clone();
        let (base_url, log) = spawn_mock(move |_, _| {
            if counter.fetch_add(1, Ordering::Relaxed) == 0 {
                // 第一次连响应都没回就把连接断了
                (0, Vec::new(), Vec::new())
            } else {
                json_reply(200, "{\"resolved\":true}")
            }
        })
        .await;

        remember_approval_generation("run_retry", "ap_retry", 4);
        let client = Client::new();
        let node = profile(&base_url);
        let first = respond_run_approval(&client, &node, "run_retry", Some("ap_retry"), "once").await;
        assert!(first.is_err(), "{first:?}");
        // 发失败了，执行代次还在
        assert_eq!(peek_approval_generation("run_retry", "ap_retry"), Some(4));

        assert_eq!(respond_run_approval(&client, &node, "run_retry", Some("ap_retry"), "once").await, Ok(()));
        let scoped = json!({ "request_id": "ap_retry", "execution_generation": 4, "choice": "once" });
        let seen = requests(&log);
        assert_eq!(seen.len(), 2);
        // 两次带的都是同一套字段和同一个执行代次
        assert_eq!(body_json(&seen[0]), scoped);
        assert_eq!(body_json(&seen[1]), scoped);
        // 服务端收下之后才清
        assert_eq!(peek_approval_generation("run_retry", "ap_retry"), None);
    }

    #[tokio::test]
    async fn approval_generation_is_kept_when_the_server_rejects_the_answer() {
        // 不是字段集的问题（比如这条审批已经被别处答复过）：执行代次留着，不影响之后重试
        let (base_url, _) = spawn_mock(|_, _| {
            json_reply(409, "{\"error\":{\"message\":\"Run has no pending approval\",\"code\":\"approval_not_pending\"}}")
        })
        .await;
        remember_approval_generation("run_reject", "ap_reject", 6);
        let result =
            respond_run_approval(&Client::new(), &profile(&base_url), "run_reject", Some("ap_reject"), "once").await;
        assert_eq!(result, Err("Hermes 返回 HTTP 409: Run has no pending approval".to_string()));
        assert_eq!(peek_approval_generation("run_reject", "ap_reject"), Some(6));
        clear_approval_generation("run_reject", "ap_reject");
    }

    #[tokio::test]
    async fn approval_response_retries_in_managed_form_when_gateway_demands_it() {
        let attempts = Arc::new(AtomicUsize::new(0));
        let counter = attempts.clone();
        let (base_url, log) = spawn_mock(move |head, _| match request_target(head) {
            (method, path) if method == "POST" && path.ends_with("/approval") => {
                // 第一次按普通形态被拒；第二次带着执行代次才接受
                if counter.fetch_add(1, Ordering::Relaxed) == 0 {
                    json_reply(409, "{\"error\":{\"message\":\"invalid_params\",\"type\":\"invalid_request_error\",\"code\":\"invalid_params\"}}")
                } else {
                    json_reply(200, "{\"run_id\":\"run_abc\",\"resolved\":1}")
                }
            }
            (method, path) if method == "GET" && path == "/v1/runs/run_abc" => {
                json_reply(200, "{\"run_id\":\"run_abc\",\"status\":\"waiting_for_approval\",\"execution_generation\":7}")
            }
            _ => json_reply(404, "{}"),
        })
        .await;

        let result = respond_run_approval(&Client::new(), &profile(&base_url), "run_abc", Some("ap_5"), "session").await;
        assert_eq!(result, Ok(()));
        let seen = requests(&log);
        assert_eq!(seen.len(), 3);
        assert_eq!(
            body_json(&seen[0]),
            json!({ "choice": "session", "decision": "session", "approval_id": "ap_5", "request_id": "ap_5" })
        );
        assert!(seen[1].0.starts_with("GET /v1/runs/run_abc HTTP/1.1\r\n"));
        assert_eq!(
            body_json(&seen[2]),
            json!({ "request_id": "ap_5", "execution_generation": 7, "choice": "session" })
        );
    }

    #[tokio::test]
    async fn approval_response_reports_rejections() {
        // 不是字段集的问题（比如这条审批已经被别处答复过）：不重试，原样报给前端
        let (base_url, log) = spawn_mock(|_, _| {
            json_reply(409, "{\"error\":{\"message\":\"Run has no pending approval: run_abc\",\"code\":\"approval_not_pending\"}}")
        })
        .await;
        let result = respond_run_approval(&Client::new(), &profile(&base_url), "run_abc", Some("ap_6"), "once").await;
        assert_eq!(
            result,
            Err("Hermes 返回 HTTP 409: Run has no pending approval: run_abc".to_string())
        );
        assert_eq!(requests(&log).len(), 1);

        // 要的是会话权限管理那套字段，但查不到执行代次
        let (base_url, _) = spawn_mock(|head, _| match request_target(head) {
            (method, path) if method == "GET" && path == "/v1/runs/run_abc" => json_reply(404, "{}"),
            _ => json_reply(409, "{\"error\":{\"message\":\"invalid_params\",\"code\":\"invalid_params\"}}"),
        })
        .await;
        assert_eq!(
            respond_run_approval(&Client::new(), &profile(&base_url), "run_abc", Some("ap_7"), "once").await,
            Err("Hermes 返回 HTTP 409: invalid_params".to_string())
        );

        // 鉴权失败
        let (base_url, _) = spawn_mock(|_, _| json_reply(401, "{}")).await;
        assert_eq!(
            respond_run_approval(&Client::new(), &profile(&base_url), "run_abc", Some("ap_8"), "once").await,
            Err("API Key 认证失败 (401)".to_string())
        );

        // 没有服务在听
        let closed = closed_port();
        let err = respond_run_approval(&Client::new(), &profile(&format!("http://127.0.0.1:{closed}")), "run_abc", Some("ap_9"), "once")
            .await
            .unwrap_err();
        assert!(err.starts_with("提交审批结果失败: 无法连接"), "{err}");
    }

    /// 测试里读事件字段的小工具
    trait EventFields {
        fn approval_id(&self) -> String;
        fn command_preview(&self) -> String;
        fn type_name(&self) -> &'static str;
    }

    impl EventFields for StreamEvent {
        fn approval_id(&self) -> String {
            match self {
                StreamEvent::ApprovalRequested { approval_id, .. } => approval_id.clone(),
                StreamEvent::ApprovalResolved { approval_id, .. } => approval_id.clone(),
                other => panic!("不是审批事件: {other:?}"),
            }
        }

        fn command_preview(&self) -> String {
            match self {
                StreamEvent::ApprovalRequested { command_preview, .. } => command_preview.clone(),
                other => panic!("不是审批请求事件: {other:?}"),
            }
        }

        fn type_name(&self) -> &'static str {
            match self {
                StreamEvent::Started { .. } => "started",
                StreamEvent::Error { .. } => "error",
                other => panic!("测试只关心 started / error: {other:?}"),
            }
        }
    }

    // ---------- 专家分身的作用域路由 ----------

    /// 一个按真实 v1.1.1 形态应答的 Runs 节点，但只认 `/p/coder/` 前缀下的路径
    fn coder_runs_node(events: Vec<Vec<u8>>) -> impl Fn(&str, &[u8]) -> Reply {
        move |head, _| match request_target(head) {
            (method, path) if method == "POST" && path == "/p/coder/v1/runs" => {
                json_reply(202, r#"{"run_id":"run_abc","status":"started","replayed":false}"#)
            }
            (method, path) if method == "GET" && path == "/p/coder/v1/runs/run_abc" => json_reply(
                200,
                r#"{"run_id":"run_abc","status":"running","session_id":"sess_9","execution_generation":3}"#,
            ),
            (method, path) if method == "GET" && path == "/p/coder/v1/runs/run_abc/events" => {
                sse_reply(events.clone())
            }
            _ => json_reply(404, "{\"error\":\"Unknown or unconfigured profile\",\"code\":\"profile_unknown\"}"),
        }
    }

    fn bot_payload(bot: &str) -> SendMessagePayload {
        let mut payload = payload("帮 coder 看一下这段并发代码", None);
        payload.bot_id = Some(bot.to_string());
        payload
    }

    fn paths_of(log: &RequestLog) -> Vec<String> {
        requests(log).iter().map(|(head, _)| request_target(head).1).collect()
    }

    #[tokio::test]
    async fn bot_scoped_turns_stay_under_the_profile_prefix() {
        let (base_url, log) = spawn_mock(coder_runs_node(vec![
            run_frame(0, "message.delta", &run_event("message.delta", json!({ "delta": "看完了。" }))),
            run_frame(1, "run.completed", &run_event("run.completed", json!({ "status": "completed" }))),
        ]))
        .await;

        let (result, emitted, run_id) = run_turn(&base_url, all_runs(), bot_payload(" coder ")).await;

        assert_eq!(result, Ok(()));
        assert_eq!(run_id.as_deref(), Some("run_abc"));
        assert!(emitted.iter().any(|event| matches!(event, StreamEvent::TextDelta { delta } if delta == "看完了。")), "{emitted:?}");
        // 创建、查状态、订阅事件三步都落在 /p/coder/ 下，没有任何一次请求发到节点的裸地址上
        assert_eq!(paths_of(&log), ["/p/coder/v1/runs", "/p/coder/v1/runs/run_abc", "/p/coder/v1/runs/run_abc/events"]);
    }

    #[tokio::test]
    async fn unrouted_bot_reports_multiplex_guidance_and_never_falls_back_to_default() {
        // 网关没有多路复用：/p/coder/ 下的请求都回 404 profile_unknown（实测 v1.1.1 的应答）
        let (base_url, log) = spawn_mock(|_, _| {
            json_reply(404, "{\"error\":\"Unknown or unconfigured profile\",\"code\":\"profile_unknown\"}")
        })
        .await;

        let (result, emitted, run_id) = run_turn(&base_url, all_runs(), bot_payload("coder")).await;

        let message = result.unwrap_err();
        assert!(message.contains("网关未启用多路复用（/p/coder 返回 404）"), "{message}");
        assert!(message.contains("gateway.multiplex_profiles: true"), "{message}");
        assert_eq!(paths_of(&log), ["/p/coder/v1/runs"]);
        assert!(run_id.is_none());
        assert!(emitted.iter().any(|event| matches!(event, StreamEvent::Error { message, .. } if message.contains("网关未启用多路复用"))), "{emitted:?}");
    }

    #[tokio::test]
    async fn bot_rejecting_the_key_explains_the_per_profile_gateway_key() {
        // 多路复用的网关按分身自己的 API_SERVER_KEY 校验 /p/<bot>/，密钥对不上回 401（实测 v1.1.1 的应答）
        let (base_url, _) = spawn_mock(|_, _| {
            json_reply(401, "{\"error\":{\"message\":\"Invalid gateway API key (API_SERVER_KEY)\",\"type\":\"gateway_auth_error\",\"code\":\"gateway_auth_failed\"}}")
        })
        .await;

        let (result, _, _) = run_turn(&base_url, all_runs(), bot_payload("coder")).await;

        let message = result.unwrap_err();
        assert!(message.contains("分身 @coder 拒绝了这把 API Key"), "{message}");
        assert!(message.contains("[profiles.bot_keys]"), "{message}");
    }

    #[tokio::test]
    async fn responses_transport_keeps_the_profile_prefix() {
        let chunks = vec![
            sse("response.created", &json!({"type":"response.created","response":{"id":"resp_42"}})),
            sse("response.output_text.delta", &json!({"type":"response.output_text.delta","delta":"看完了"})),
            sse("response.completed", &json!({"type":"response.completed","response":{"id":"resp_42","status":"completed"}})),
        ];
        let (base_url, log) = spawn_mock(move |head, _| match request_target(head) {
            (method, path) if method == "POST" && path == "/p/coder/v1/responses" => sse_reply(chunks.clone()),
            _ => json_reply(404, "{}"),
        })
        .await;
        let mut node = profile(&base_url);
        node.transport = Some("responses".to_string());

        let (result, emitted) = run_turn_on(&node, bot_payload("coder")).await;

        assert_eq!(result, Ok(()));
        assert!(emitted.iter().any(|event| matches!(event, StreamEvent::TextDelta { delta } if delta == "看完了")), "{emitted:?}");
        assert_eq!(paths_of(&log), ["/p/coder/v1/responses"]);
    }

    #[tokio::test]
    async fn invalid_bot_id_sends_nothing() {
        let (base_url, log) = spawn_mock(coder_runs_node(vec![])).await;

        for bad in ["../coder", "Coder", "a b"] {
            let (result, emitted, run_id) = run_turn(&base_url, all_runs(), bot_payload(bad)).await;
            let err = result.unwrap_err();
            assert!(err.starts_with("分身代号"), "{bad}: {err}");
            assert!(emitted.is_empty(), "{bad}: {emitted:?}");
            assert!(run_id.is_none());
        }
        assert!(requests(&log).is_empty(), "代号不合法时不该发出任何请求");
    }

    #[test]
    fn secondary_bot_of_ignores_default_and_blank_ids() {
        assert_eq!(secondary_bot_of(None), None);
        assert_eq!(secondary_bot_of(Some("")), None);
        assert_eq!(secondary_bot_of(Some("  ")), None);
        assert_eq!(secondary_bot_of(Some(" default ")), None);
        assert_eq!(secondary_bot_of(Some(" coder ")), Some("coder"));
        // default 以外的请求失败时不换成指引，照常用原原因
        let status = reqwest::StatusCode::NOT_FOUND;
        assert_eq!(describe_request_failure(Some("default"), status, "{\"error\":\"gone\"}"), "Hermes 返回 HTTP 404: gone");
        assert_eq!(describe_request_failure(None, reqwest::StatusCode::UNAUTHORIZED, "{}"), "API Key 认证失败 (401)");
        // 具名分身的其他失败原因也照常报，不硬套路由指引
        assert_eq!(describe_request_failure(Some("coder"), reqwest::StatusCode::BAD_REQUEST, "{\"error\":\"bad\"}"), "Hermes 返回 HTTP 400: bad");
    }
}
