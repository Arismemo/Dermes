//! `/v1/runs` 传输：建任务、订阅事件流、查任务真实状态，以及事件流早断后的对账。
use super::control::stop_run;
use super::health::{concise_error, stated_error_of, PROBE_TIMEOUT};
use super::responses::{
    apply_model_options, build_extra_instructions, effective_model, encode_path, idempotency_key_of,
    image_data_urls, session_key_of,
};
use super::sse::{consume_sse, is_cancelled, is_failure, is_incomplete, ResponseTracker};
use super::types::{
    conversation_history_of, first_str, non_empty, ApiFailure, SendMessagePayload, StreamEvent,
};
use crate::config::ProfileConfig;
use reqwest::Client;
use serde_json::{json, Value};
use std::time::Duration;
use tokio::sync::Mutex;

/// 发起一轮对话到拿到 run_id / 响应头的超时。流式正文本身不设整体超时。
const START_TIMEOUT: Duration = Duration::from_secs(30);

/// Runs 的事件流在终态之前断开、而且查不到任务已经结束时报给前端的错误
const RUN_STREAM_ENDED_EARLY: &str = "事件流在任务结束前意外断开";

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

pub(super) async fn stream_via_runs_api(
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
    // 跨 POST 创建边界持有锁：若用户在建任务飞行期间按 Esc，cancel_turn 会等 run_id 落槽后精确调 stop_run
    let mut slot = run_id_slot.lock().await;
    let response = request.send().await;

    let response = match response {
        Ok(response) if response.status().is_success() => response,
        Ok(response) => {
            drop(slot);
            let status = response.status();
            let detail = response.text().await.unwrap_or_default();
            return Err(ApiFailure::http(payload.bot_id.as_deref(), status, &profile.redact(&detail)).report(emit));
        }
        Err(err) => {
            drop(slot);
            let message = format!("请求 /v1/runs 失败: {}", concise_error(err));
            let error = ApiFailure::from(message).report(emit);
            return Err(error);
        }
    };

    let created: Value = response.json().await.unwrap_or(Value::Null);
    let Some(run_id) = first_str(&created, &["run_id", "id"]) else {
        drop(slot);
        let message = "Hermes 没有返回 run_id".to_string();
        let error = ApiFailure::from(message).report(emit);
        return Err(error);
    };
    let run_id = run_id.to_string();
    *slot = Some(run_id.clone());
    drop(slot);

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
        supports_steer: None,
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

/// Runs 的事件流在终态之前断开后的对账。
/// 任务在服务端，查一次真实状态。跑完了就按它收尾，终态里的正文和用量也在状态里；
/// 被取消、失败各归各位；还在跑或者查不到，就是真的断在半路了
pub(super) async fn settle_interrupted_run(
    client: &Client,
    profile: &ProfileConfig,
    run_id: &str,
    tracker: &mut ResponseTracker,
    emit: &(dyn Fn(StreamEvent) + Sync),
) -> Result<(), ApiFailure> {
    let status = fetch_run_status(client, profile, run_id).await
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
            return Err(ApiFailure::stream(status, message).redacted(profile).report(emit));
        }
        // 仅在 GET 证实已完成时对账最终正文（分离评注缓冲并兼容 replay.truncated）。失败、取消和部分结果均不能补发。
        if kind == "completed" && !incomplete && status["completed"] != false
            && status["partial"] != true && status["interrupted"] != true && status["error"].is_null()
        {
            if let Some(output) = non_empty(&status["output"]) {
                for ev in tracker.reconcile_final_output(output, true) {
                    emit(ev);
                }
            }
        }
        tracker.terminal_events(status, incomplete, false).into_iter().for_each(emit);
        return Ok(());
    }
    Err(ApiFailure::from(RUN_STREAM_ENDED_EARLY.to_owned()).report(emit))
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

pub(super) async fn fetch_run_status(client: &Client, profile: &ProfileConfig, run_id: &str) -> Result<Value, ApiFailure> {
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
