//! hermes 模块的测试：这里放共用夹具，用例按状态机、传输、控制面分文件。
use super::control::*;
use super::health::*;
use super::responses::*;
use super::sse::*;
use super::types::*;
use super::*;
use serde_json::{json, Value};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex as StdMutex;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

mod control;
mod streams;
mod tracker;

// ---------- 夹具 ----------

const PNG: &str = "data:image/png;base64,iVBORw0KGgo=";
const SESSION_KEY: &str = "sk_test";

fn profile(base_url: &str) -> ProfileConfig {
    ProfileConfig {
        id: "local".to_string(),
        name: "Local Hermes".to_string(),
        base_url: base_url.to_string(),
        api_key: "test-key".to_string(),
        provider: None, reasoning_effort: None, reasoning_models: vec![], custom_models: vec![],
        bot_keys: Default::default(),
        credential_store: None, keychain_bots: vec![], credential_state: Default::default(),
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
        no_tools: false,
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

/// 审批代次表是全进程共用的。写满它的用例会淘汰别的用例刚记下的条目，凡是写完还要读回来的都先拿这把锁。
static APPROVAL_TABLE: Mutex<()> = Mutex::const_new(());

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

fn bot_payload(bot: &str) -> SendMessagePayload {
    let mut payload = payload("帮 coder 看一下这段并发代码", None);
    payload.bot_id = Some(bot.to_string());
    payload
}

fn paths_of(log: &RequestLog) -> Vec<String> {
    requests(log).iter().map(|(head, _)| request_target(head).1).collect()
}
