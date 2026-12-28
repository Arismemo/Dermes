//! 节点探活、能力探测，以及请求失败时给用户看的错误描述。
use super::types::{non_empty, ConnectionStatus, NodeCapabilities};
use crate::config::ProfileConfig;
use reqwest::Client;
use serde_json::Value;
use std::time::{Duration, Instant};

/// 探活请求的超时
const HEALTH_TIMEOUT: Duration = Duration::from_secs(4);

/// 能力探测、run 状态查询这类附带请求的超时：扩展端点不该拖慢主流程
pub(super) const PROBE_TIMEOUT: Duration = Duration::from_secs(3);

/// 写进错误消息的响应正文上限（字符数）
const ERROR_DETAIL_LIMIT: usize = 300;

/// 探活失败属于哪一类。诊断按它分支，不去解析给用户看的文案。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum NodeFailure {
    /// 地址上没有服务在监听
    Unreachable,
    AuthRejected,
    Other,
}

/// 依次探 `/health` 和 `/v1/models`。成功时返回节点当前的模型，失败时返回类别和原因。
pub(crate) async fn probe_node(
    client: &Client,
    profile: &ProfileConfig,
) -> Result<String, (NodeFailure, String)> {
    let health = client
        .get(format!("{}/health", profile.base_url))
        .timeout(HEALTH_TIMEOUT)
        .send()
        .await;

    match health {
        Ok(resp) if !resp.status().is_success() => {
            let kind = match is_auth_failure(resp.status()) {
                true => NodeFailure::AuthRejected,
                false => NodeFailure::Other,
            };
            return Err((kind, format!("/health 返回 HTTP {}", resp.status().as_u16())));
        }
        Err(err) => {
            let kind = match err.is_connect() && !err.is_timeout() {
                true => NodeFailure::Unreachable,
                false => NodeFailure::Other,
            };
            return Err((kind, format!("Hermes 不可达: {}", concise_error(err))));
        }
        Ok(_) => {}
    }

    let models = client
        .get(format!("{}/v1/models", profile.base_url))
        .header("Authorization", format!("Bearer {}", profile.api_key))
        .timeout(HEALTH_TIMEOUT)
        .send()
        .await;

    Ok(match models {
        Ok(resp) if is_auth_failure(resp.status()) => {
            return Err((
                NodeFailure::AuthRejected,
                format!("API Key 认证失败 ({})", resp.status().as_u16()),
            ));
        }
        Ok(resp) if resp.status().is_success() => resp
            .json::<Value>()
            .await
            .ok()
            .and_then(|body| body["data"][0]["id"].as_str().map(str::to_string))
            .unwrap_or_else(|| profile.model.clone()),
        // /v1/models 不存在或临时出错不影响"节点在线"的判断
        _ => profile.model.clone(),
    })
}

pub async fn check_node_health(client: &Client, profile: &ProfileConfig) -> ConnectionStatus {
    let start = Instant::now();
    let active_model = match probe_node(client, profile).await {
        Ok(model) => model,
        Err((_, error)) => return node_down(profile, error),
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
pub(super) fn parse_capabilities(cap: &Value) -> NodeCapabilities {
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
pub(super) fn secondary_bot_of(bot_id: Option<&str>) -> Option<&str> {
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

pub(super) fn node_down(profile: &ProfileConfig, error: String) -> ConnectionStatus {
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

/// 错误正文里的机器可读错误码
pub(super) fn error_code_of(detail: &str) -> Option<String> {
    let parsed = serde_json::from_str::<Value>(detail).ok()?;
    non_empty(&parsed["error"]["code"])
        .or_else(|| non_empty(&parsed["code"]))
        .or_else(|| non_empty(&parsed["response"]["error"]["code"]))
        .map(str::to_string)
}

/// 服务端自己给出的失败原因；没给就是 None
pub(super) fn stated_error_of(parsed: &Value) -> Option<String> {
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

pub(super) fn error_message_of(parsed: &Value) -> String {
    stated_error_of(parsed).unwrap_or_else(|| "Hermes 返回了错误事件".to_string())
}

pub(super) fn truncate(text: &str, max_chars: usize) -> String {
    let text = text.trim();
    let mut out: String = text.chars().take(max_chars).collect();
    if text.chars().count() > max_chars {
        out.push('…');
    }
    out
}
