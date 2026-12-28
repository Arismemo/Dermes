//! `/v1/responses` 传输，以及两条传输共用的请求组装：模型选项、附加指令、图片附件、请求头。
use super::health::concise_error;
use super::sse::{consume_sse, ResponseTracker};
use super::types::{conversation_history_of, ApiFailure, SendMessagePayload, StreamEvent};
use crate::config::ProfileConfig;
use reqwest::Client;
use serde_json::{json, Value};

/// 会话键、幂等键这些请求头的长度上限
pub(super) const HEADER_VALUE_LIMIT: usize = 200;

pub(super) fn apply_model_options(body: &mut Value, payload: &SendMessagePayload) {
    if let Some(provider) = payload.provider_override.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        body["provider"] = json!(provider);
    }
    if let Some(effort) = payload.reasoning_effort.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        body["model_options"] = json!({"reasoning":{"effort":effort}});
    }
}

pub(super) fn effective_model(profile: &ProfileConfig, payload: &SendMessagePayload) -> String {
    payload
        .model_override
        .clone()
        .filter(|model| !model.trim().is_empty())
        .unwrap_or_else(|| profile.model.clone())
}

/// 只保留图片形态的 data URL。Hermes 对文件、`input_file`、非图片的 data URL 一律回 400，
/// 文本类附件由前端读成纯文本拼进 prompt，不从这里走。
pub(super) fn image_data_urls(payload: &SendMessagePayload) -> Vec<&str> {
    payload
        .images
        .iter()
        .map(|image| image.data_url.as_str())
        .filter(|url| url.starts_with("data:image/"))
        .collect()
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
pub(super) fn header_safe(raw: &str) -> String {
    let visible: String = raw
        .chars()
        .filter(|ch| !ch.is_control())
        .take(HEADER_VALUE_LIMIT)
        .collect();
    visible.trim().to_string()
}

pub(super) fn session_key_of(payload: &SendMessagePayload) -> String {
    let key = header_safe(&payload.session_key);
    if key.is_empty() {
        payload.request_id.clone()
    } else {
        key
    }
}

/// 幂等键只用可见 ASCII；请求 id 生成不了合规的键时不带，让服务端按普通请求处理。
pub(super) fn idempotency_key_of(request_id: &str) -> Option<String> {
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

pub(super) async fn stream_via_responses_api(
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
