//! Hermes `/health` 探活、能力探测，以及 `/v1/runs` 与 `/v1/responses` 双模 SSE 状态机。
//!
//! SSE 用 `eventsource-stream` 按字节流解析，没有单行长度上限：
//! `response.completed` 事件可能超过 128KB。
mod control;
mod health;
mod responses;
mod runs;
mod sse;
#[cfg(test)]
mod tests;
mod types;

pub use control::{
    respond_run_approval, respond_run_approval_with_ack, respond_run_clarify, steer_run, stop_run,
};
pub use health::{check_node_health, probe_capabilities};
pub(crate) use health::{
    concise_error, describe_http_failure, describe_request_failure, probe_node, NodeFailure,
};
pub(crate) use responses::{build_extra_instructions, encode_path, expand_tilde};
pub(crate) use sse::parse_approval_jobs;
pub(crate) use types::{conversation_history_of, is_private_mutation_tool};
pub use types::{
    ApiFailure, ApprovalAck, ApprovalJob, CancelAck, ConnectionStatus, ConversationTurn,
    ImageAttachmentInput, NodeCapabilities, SendMessagePayload, StreamEvent,
};

use crate::config::ProfileConfig;
use health::secondary_bot_of;
use reqwest::Client;
use responses::stream_via_responses_api;
use runs::stream_via_runs_api;
use std::sync::Arc;
use tauri::ipc::Channel;
use tokio::sync::Mutex;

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
