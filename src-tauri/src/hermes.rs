//! Hermes `/health` 探活与 `/v1/responses` 的 SSE 状态机。
//!
//! SSE 用 `eventsource-stream` 按字节流解析，没有单行长度上限：
//! `response.completed` 事件可能超过 128KB。
use crate::config::ProfileConfig;
use eventsource_stream::{Eventsource, EventStreamError};
use futures_util::StreamExt;
use reqwest::Client;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::time::{Duration, Instant};
use tauri::ipc::Channel;

/// 探活请求的超时
const HEALTH_TIMEOUT: Duration = Duration::from_secs(4);
/// 写进错误消息的响应正文上限（字符数）
const ERROR_DETAIL_LIMIT: usize = 300;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionStatus {
    pub ok: bool,
    pub latency_ms: Option<u64>,
    pub active_model: String,
    pub error: Option<String>,
}

/// 必须与前端 `src/types.ts` 中的 `StreamEvent` 字段 100% 对齐。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum StreamEvent {
    #[serde(rename_all = "camelCase")]
    Started {
        response_id: String,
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
    Completed {
        response_id: String,
    },
    #[serde(rename_all = "camelCase")]
    Error {
        message: String,
    },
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

    ConnectionStatus {
        ok: true,
        latency_ms: Some(start.elapsed().as_millis() as u64),
        active_model,
        error: None,
    }
}

pub async fn stream_hermes_response(
    client: Client,
    profile: ProfileConfig,
    prompt: String,
    previous_response_id: Option<String>,
    channel: Channel<StreamEvent>,
) -> Result<(), String> {
    stream_response_with(
        client,
        profile,
        prompt,
        previous_response_id,
        |event| {
            // 推送失败（例如窗口已关闭）不影响后续解析
            let _ = channel.send(event);
        },
    )
    .await
}

async fn stream_response_with<F>(
    client: Client,
    profile: ProfileConfig,
    prompt: String,
    previous_response_id: Option<String>,
    mut emit: F,
) -> Result<(), String>
where
    F: FnMut(StreamEvent),
{
    let mut body = json!({
        "model": profile.model,
        "input": prompt,
        "stream": true,
        "store": true
    });
    // 有 previous_response_id 时上下文以 Hermes 服务端为准，不同时携带 conversation_history
    if let Some(previous) = previous_response_id.as_deref().filter(|id| !id.is_empty()) {
        body["previous_response_id"] = json!(previous);
    }

    let response = client
        .post(format!("{}/v1/responses", profile.base_url))
        .header("Authorization", format!("Bearer {}", profile.api_key))
        .header("Accept", "text/event-stream")
        .json(&body)
        .send()
        .await;

    let response = match response {
        Ok(response) if response.status().is_success() => response,
        Ok(response) => {
            let status = response.status();
            let detail = response.text().await.unwrap_or_default();
            let message = describe_http_failure(status, &detail);
            emit(StreamEvent::Error {
                message: message.clone(),
            });
            return Err(message);
        }
        Err(err) => {
            let message = format!("请求 /v1/responses 失败: {}", concise_error(err));
            emit(StreamEvent::Error {
                message: message.clone(),
            });
            return Err(message);
        }
    };

    let mut stream = response.bytes_stream().eventsource();
    let mut tracker = ResponseTracker::default();
    while let Some(item) = stream.next().await {
        let event = match item {
            Ok(event) => event,
            Err(err) => {
                let message = format!("SSE 流中断: {}", concise_stream_error(err));
                emit(StreamEvent::Error {
                    message: message.clone(),
                });
                return Err(message);
            }
        };
        match tracker.handle(&event.event, &event.data) {
            Step::Continue(events) => events.into_iter().for_each(&mut emit),
            Step::Complete(events) => {
                events.into_iter().for_each(&mut emit);
                return Ok(());
            }
            Step::Fail(events, message) => {
                events.into_iter().for_each(&mut emit);
                return Err(message);
            }
        }
    }

    // 流没以 response.completed 收尾也要通知前端退出 streaming 态
    let response_id = tracker.last_response_id.clone();
    emit(StreamEvent::Completed { response_id });
    Ok(())
}

/// 一条 SSE 事件处理后状态机的走向
#[derive(Debug)]
enum Step {
    Continue(Vec<StreamEvent>),
    Complete(Vec<StreamEvent>),
    Fail(Vec<StreamEvent>, String),
}

#[derive(Default)]
struct ResponseTracker {
    last_response_id: String,
    current_tool_call_id: String,
    has_emitted_text_delta: bool,
    has_emitted_reasoning_delta: bool,
    /// output_item 的 id 到 call_id 的对应关系：参数增量事件只带 item_id，不带 call_id
    call_ids_by_item: HashMap<String, String>,
}

impl ResponseTracker {
    fn handle(&mut self, event: &str, data: &str) -> Step {
        let trimmed = data.trim();
        if trimmed.is_empty() || trimmed == "[DONE]" {
            return Step::Continue(Vec::new());
        }
        let Ok(parsed) = serde_json::from_str::<Value>(data) else {
            return Step::Continue(Vec::new());
        };
        // SSE 的 event 名缺省为 message 时退回 JSON 里的 type
        let event_type = if !event.is_empty() && event != "message" {
            event
        } else {
            parsed["type"].as_str().unwrap_or("")
        };

        let events = match event_type {
            "response.created" | "response.in_progress" => {
                let id = response_id_of(&parsed);
                if id.is_empty() || !self.last_response_id.is_empty() {
                    Vec::new()
                } else {
                    self.last_response_id = id.to_string();
                    vec![StreamEvent::Started {
                        response_id: id.to_string(),
                    }]
                }
            }
            "response.output_text.delta" => match non_empty(&parsed["delta"]) {
                Some(delta) => {
                    self.has_emitted_text_delta = true;
                    vec![StreamEvent::TextDelta {
                        delta: delta.to_string(),
                    }]
                }
                None => Vec::new(),
            },
            "response.reasoning.delta" | "response.reasoning_summary_text.delta" => {
                match non_empty(&parsed["delta"]) {
                    Some(delta) => {
                        self.has_emitted_reasoning_delta = true;
                        vec![StreamEvent::ReasoningDelta {
                            delta: delta.to_string(),
                        }]
                    }
                    None => Vec::new(),
                }
            }
            "response.function_call_arguments.delta" | "response.function_call.arguments.delta" => {
                // 认不出属于哪个工具调用的增量直接丢弃，前端同样对不上条目
                let call_id = self.resolve_call_id(&parsed);
                match non_empty(&parsed["delta"]) {
                    Some(delta) if !call_id.is_empty() => vec![StreamEvent::ToolCallArgsDelta {
                        call_id,
                        delta: delta.to_string(),
                    }],
                    _ => Vec::new(),
                }
            }
            "response.output_item.added" | "response.output_item.done" => {
                let item = &parsed["item"];
                let is_done = event_type == "response.output_item.done";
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
                            vec![StreamEvent::ToolCallFinished {
                                call_id: self.call_id_for_output(&item, &parsed),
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
            "response.completed" | "response.incomplete" => {
                let id = response_id_of(&parsed);
                if !id.is_empty() {
                    self.last_response_id = id.to_string();
                }
                return Step::Complete(vec![StreamEvent::Completed {
                    response_id: self.last_response_id.clone(),
                }]);
            }
            "response.failed" | "error" => {
                let message = error_message_of(&parsed);
                return Step::Fail(
                    vec![StreamEvent::Error {
                        message: message.clone(),
                    }],
                    message,
                );
            }
            _ => Vec::new(),
        };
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
}

fn node_down(profile: &ProfileConfig, error: String) -> ConnectionStatus {
    ConnectionStatus {
        ok: false,
        latency_ms: None,
        active_model: profile.model.clone(),
        error: Some(error),
    }
}

fn is_auth_failure(status: reqwest::StatusCode) -> bool {
    status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN
}

/// 去掉 URL 等噪音，只留最内层原因
fn concise_error(err: reqwest::Error) -> String {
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

fn describe_http_failure(status: reqwest::StatusCode, body: &str) -> String {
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

/// 把文本拼成一段：本身是字符串则原样返回；`[{"text": "..."}]` 形式的片段数组用换行连接。
/// tool 输出和 reasoning 的 summary 都可能是这两种形态之一，片段里的 `summary_text` 同样算文本。
/// 其余非空的 JSON（对象、数组、数字、布尔）不再丢成空串，而是序列化成带缩进的 JSON。
fn collect_text(value: &Value) -> String {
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

fn error_message_of(parsed: &Value) -> String {
    for candidate in [
        &parsed["error"]["message"],
        &parsed["response"]["error"]["message"],
        &parsed["message"],
        &parsed["detail"],
        &parsed["error"],
    ] {
        if let Some(text) = non_empty(candidate) {
            return text.trim().to_string();
        }
    }
    if let Some(err) = parsed.get("error").filter(|e| e.is_object()) {
        return truncate(&err.to_string(), ERROR_DETAIL_LIMIT);
    }
    "Hermes 返回了错误事件".to_string()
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
    use std::sync::{Arc, Mutex};
    use std::time::Duration;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::{TcpListener, TcpStream};

    // ---------- 夹具 ----------

    fn profile(base_url: &str) -> ProfileConfig {
        ProfileConfig {
            id: "local".to_string(),
            name: "Local Hermes".to_string(),
            base_url: base_url.to_string(),
            api_key: "test-key".to_string(),
            model: "hermes-agent".to_string(),
            ssh_tunnel: None,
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
    type RequestLog = Arc<Mutex<Vec<(String, Vec<u8>)>>>;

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

    fn requests(log: &RequestLog) -> Vec<(String, Vec<u8>)> {
        log.lock().unwrap().clone()
    }

    async fn run_stream(base_url: &str, previous: Option<&str>) -> (Result<(), String>, Vec<StreamEvent>) {
        let emitted: Arc<Mutex<Vec<StreamEvent>>> = Arc::default();
        let sink = emitted.clone();
        let result = stream_response_with(
            Client::new(),
            profile(base_url),
            "你好".to_string(),
            previous.map(str::to_string),
            move |event| sink.lock().unwrap().push(event),
        )
        .await;
        let events = emitted.lock().unwrap().clone();
        (result, events)
    }

    // ---------- 序列化对齐前端类型 ----------

    #[test]
    fn stream_event_json_matches_frontend_types() {
        let cases = [
            (
                StreamEvent::Started { response_id: "resp_1".into() },
                r#"{"type":"started","responseId":"resp_1"}"#,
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
                StreamEvent::Completed { response_id: "resp_2".into() },
                r#"{"type":"completed","responseId":"resp_2"}"#,
            ),
            (
                StreamEvent::Error { message: "出错了".into() },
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
        };
        assert_eq!(
            serde_json::to_string(&healthy).unwrap(),
            r#"{"ok":true,"latencyMs":12,"activeModel":"hermes-agent","error":null}"#
        );

        let down = ConnectionStatus {
            ok: false,
            latency_ms: None,
            active_model: "hermes-agent".into(),
            error: Some("挂了".into()),
        };
        assert_eq!(
            serde_json::to_value(&down).unwrap(),
            json!({"ok": false, "latencyMs": null, "activeModel": "hermes-agent", "error": "挂了"})
        );
    }

    // ---------- 状态机 ----------

    #[test]
    fn tracker_emits_started_once_and_completes_with_response_id() {
        let mut tracker = ResponseTracker::default();

        let events = continuing(&mut tracker, "", &json!({"type":"response.created","response":{"id":"resp_1"}}));
        assert_eq!(events, vec![StreamEvent::Started { response_id: "resp_1".into() }]);
        // 之后的状态事件不重复发 Started
        assert!(continuing(&mut tracker, "response.in_progress", &json!({"type":"response.in_progress","response":{"id":"resp_1"}})).is_empty());

        match handle(&mut tracker, "response.completed", &json!({"type":"response.completed","response":{"id":"resp_1","status":"completed"}})) {
            Step::Complete(events) => assert_eq!(events, vec![StreamEvent::Completed { response_id: "resp_1".into() }]),
            step => panic!("应为 Complete，实际为 {step:?}"),
        }
    }

    #[test]
    fn completed_carries_response_id_even_if_created_was_missed() {
        let mut tracker = ResponseTracker::default();
        match handle(&mut tracker, "", &json!({"id":"resp_late","type":"response.completed"})) {
            Step::Complete(events) => assert_eq!(events, vec![StreamEvent::Completed { response_id: "resp_late".into() }]),
            step => panic!("应为 Complete，实际为 {step:?}"),
        }

        let mut tracker = ResponseTracker::default();
        match handle(&mut tracker, "response.incomplete", &json!({"type":"response.incomplete","response":{"id":"resp_cut","status":"incomplete"}})) {
            Step::Complete(events) => assert_eq!(events, vec![StreamEvent::Completed { response_id: "resp_cut".into() }]),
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
        // 没有事件名、JSON 里也没有 type 时无从识别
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
    }

    #[test]
    fn failed_and_error_events_report_message() {
        let mut tracker = ResponseTracker::default();
        let failed = json!({"type":"response.failed","response":{"error":{"code":"server_error","message":"模型调用超时"}}});
        match handle(&mut tracker, "response.failed", &failed) {
            Step::Fail(events, message) => {
                assert_eq!(events, vec![StreamEvent::Error { message: "模型调用超时".into() }]);
                assert_eq!(message, "模型调用超时");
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
                Step::Fail(_, message) => assert_eq!(message, expected),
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

    // ---------- 端到端：真实 HTTP + SSE ----------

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
                StreamEvent::Started { response_id: "resp_42".into() },
                StreamEvent::ReasoningDelta { delta: "先看看".into() },
                StreamEvent::TextDelta { delta: "你好".into() },
                StreamEvent::ToolCallStarted { call_id: "call_a".into(), name: "terminal".into(), arguments: String::new() },
                StreamEvent::ToolCallArgsDelta { call_id: "call_a".into(), delta: "{\"cmd\":".into() },
                StreamEvent::ToolCallArgsDelta { call_id: "call_a".into(), delta: "\"ls\"}".into() },
                StreamEvent::ToolCallStarted { call_id: "call_a".into(), name: "terminal".into(), arguments: "{\"cmd\":\"ls\"}".into() },
                StreamEvent::ToolCallFinished { call_id: "call_a".into(), output: big_output.clone() },
                StreamEvent::Completed { response_id: "resp_42".into() },
            ]
        );

        // 请求形态：只带 previous_response_id，没有 conversation_history
        let mut seen = requests(&log);
        assert_eq!(seen.len(), 1);
        let (head, body) = seen.remove(0);
        assert!(head.starts_with("POST /v1/responses HTTP/1.1\r\n"), "{head}");
        let head_lower = head.to_ascii_lowercase();
        assert!(head_lower.contains("authorization: bearer test-key\r\n"), "{head}");
        assert!(head_lower.contains("accept: text/event-stream\r\n"), "{head}");
        assert_eq!(
            serde_json::from_slice::<Value>(&body).unwrap(),
            json!({"model":"hermes-agent","input":"你好","stream":true,"store":true,"previous_response_id":"resp_prev"})
        );
    }

    #[tokio::test]
    async fn stream_without_completed_event_still_emits_completed() {
        let chunks = vec![
            b"data: {\"type\":\"response.created\",\"response\":{\"id\":\"resp_7\"}}\n\n".to_vec(),
            format!("data: {}\n\n", json!({"type":"response.output_text.delta","delta":"部分回答"})).into_bytes(),
        ];
        let (base_url, log) = spawn_mock(move |_, _| sse_reply(chunks.clone())).await;

        let (result, emitted) = run_stream(&base_url, None).await;
        assert_eq!(result, Ok(()));
        assert_eq!(
            emitted,
            vec![
                StreamEvent::Started { response_id: "resp_7".into() },
                StreamEvent::TextDelta { delta: "部分回答".into() },
                StreamEvent::Completed { response_id: "resp_7".into() },
            ]
        );
        let body = serde_json::from_slice::<Value>(&requests(&log)[0].1).unwrap();
        assert_eq!(body, json!({"model":"hermes-agent","input":"你好","stream":true,"store":true}));
        assert!(body.get("previous_response_id").is_none());

        // 空字符串的 previous_response_id 同样不传
        let (result, _) = run_stream(&base_url, Some("")).await;
        assert_eq!(result, Ok(()));
        let body = serde_json::from_slice::<Value>(&requests(&log)[1].1).unwrap();
        assert!(body.get("previous_response_id").is_none());
    }

    #[tokio::test]
    async fn http_and_stream_failures_are_reported_as_error_events() {
        // 鉴权失败
        let (base_url, _) = spawn_mock(|_, _| json_reply(401, "{\"error\":{\"message\":\"Invalid API key\",\"type\":\"auth\"}}")).await;
        let (result, emitted) = run_stream(&base_url, None).await;
        assert_eq!(result, Err("API Key 认证失败 (401)".to_string()));
        assert_eq!(emitted, vec![StreamEvent::Error { message: "API Key 认证失败 (401)".into() }]);

        // 非 JSON 的错误正文
        let (base_url, _) = spawn_mock(|_, _| json_reply(500, "internal boom")).await;
        let (result, emitted) = run_stream(&base_url, None).await;
        assert_eq!(result, Err("Hermes 返回 HTTP 500: internal boom".to_string()));
        assert_eq!(emitted, vec![StreamEvent::Error { message: "Hermes 返回 HTTP 500: internal boom".into() }]);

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
                StreamEvent::Started { response_id: "resp_5".into() },
                StreamEvent::Error { message: "模型调用超时".into() },
            ]
        );

        // 没有服务在听
        let closed = closed_port();
        let (result, emitted) = run_stream(&format!("http://127.0.0.1:{closed}"), None).await;
        let message = result.unwrap_err();
        assert!(message.starts_with("请求 /v1/responses 失败: 无法连接"), "{message}");
        assert_eq!(emitted, vec![StreamEvent::Error { message }]);
    }

    #[tokio::test]
    async fn health_check_reports_ok_model_and_latency() {
        let (base_url, log) = spawn_mock(|head, _| route_json(head, &[
            ("/health", 200, "{\"status\":\"ok\"}"),
            ("/v1/models", 200, "{\"object\":\"list\",\"data\":[{\"id\":\"gpt-test\",\"object\":\"model\"}]}"),
        ]))
        .await;

        let status = check_node_health(&Client::new(), &profile(&base_url)).await;
        assert!(status.ok);
        assert_eq!(status.active_model, "gpt-test");
        assert!(status.latency_ms.is_some());
        assert!(status.error.is_none());

        // /health 不带鉴权，/v1/models 带 Bearer
        let seen = requests(&log);
        assert!(seen[0].0.starts_with("GET /health HTTP/1.1\r\n"), "{}", seen[0].0);
        assert!(!seen[0].0.to_ascii_lowercase().contains("authorization"));
        assert!(seen[1].0.starts_with("GET /v1/models HTTP/1.1\r\n"), "{}", seen[1].0);
        assert!(seen[1].0.to_ascii_lowercase().contains("authorization: bearer test-key\r\n"));
    }

    #[tokio::test]
    async fn health_check_reports_auth_and_http_failures() {
        for (code, expected) in [(401, "API Key 认证失败 (401)"), (403, "API Key 认证失败 (403)")] {
            let (base_url, _) = spawn_mock(move |head, _| route_json(head, &[
                ("/health", 200, "{}"),
                ("/v1/models", code, "{\"error\":{}}"),
            ]))
            .await;
            let status = check_node_health(&Client::new(), &profile(&base_url)).await;
            assert!(!status.ok);
            assert_eq!(status.latency_ms, None);
            assert_eq!(status.error.as_deref(), Some(expected));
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
        let (base_url, _) = spawn_mock(|head, _| route_json(head, &[
            ("/health", 200, "{}"),
            ("/v1/models", 200, "{\"data\":[]}"),
        ]))
        .await;
        let status = check_node_health(&Client::new(), &profile(&base_url)).await;
        assert!(status.ok);
        assert_eq!(status.active_model, "hermes-agent");
    }
}
