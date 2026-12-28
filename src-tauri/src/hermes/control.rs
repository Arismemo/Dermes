//! 运行中任务的控制面：停止、插话、审批，以及审批执行代次的缓存。
use super::health::{concise_error, describe_http_failure, error_code_of};
use super::responses::encode_path;
use super::runs::fetch_run_status;
use super::types::ApiFailure;
use crate::config::ProfileConfig;
use reqwest::Client;
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::sync::{Mutex as StdMutex, OnceLock};
use std::time::Duration;

/// stop / steer / approval 等控制面请求的超时
const CONTROL_TIMEOUT: Duration = Duration::from_secs(3);

/// 执行代次最多记这么多条，超出时先淘汰最早记下的
pub(super) const MAX_APPROVAL_GENERATIONS: usize = 512;

/// 审批请求所属的执行代次。开着会话权限管理的网关要求审批请求体带上它，
/// 而它只出现在 approval.request 事件里，所以按 run 和审批 id 记下来备用。
#[derive(Default)]
pub(super) struct ApprovalGenerations {
    by_key: HashMap<String, i64>,
    /// 键的先后顺序，与 `by_key` 一一对应
    order: VecDeque<String>,
}

impl ApprovalGenerations {
    /// 已有的键只更新值，不重复排队。
    pub(super) fn insert(&mut self, key: String, generation: i64) {
        if let Some(known) = self.by_key.get_mut(&key) {
            *known = generation;
            return;
        }
        while self.by_key.len() >= MAX_APPROVAL_GENERATIONS {
            let Some(oldest) = self.order.pop_front() else { break };
            self.by_key.remove(&oldest);
        }
        self.order.push_back(key.clone());
        self.by_key.insert(key, generation);
    }

    pub(super) fn get(&self, key: &str) -> Option<i64> {
        self.by_key.get(key).copied()
    }

    pub(super) fn remove(&mut self, key: &str) {
        if self.by_key.remove(key).is_some() {
            self.order.retain(|known| known != key);
        }
    }

    /// 映射表与队列的长度，测试用来核对两者一致
    #[cfg(test)]
    pub(super) fn sizes(&self) -> (usize, usize) {
        (self.by_key.len(), self.order.len())
    }
}

pub(super) fn approval_generations() -> &'static StdMutex<ApprovalGenerations> {
    static CACHE: OnceLock<StdMutex<ApprovalGenerations>> = OnceLock::new();
    CACHE.get_or_init(StdMutex::default)
}

fn approval_cache_key(run_id: &str, approval_id: &str) -> String {
    format!("{run_id}/{approval_id}")
}

pub(super) fn remember_approval_generation(run_id: &str, approval_id: &str, generation: i64) {
    approval_generations()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(approval_cache_key(run_id, approval_id), generation);
}

/// 这条审批记下的执行代次。只读不删：请求没送到的话，重试时还要拿它拼请求体。
pub(super) fn peek_approval_generation(run_id: &str, approval_id: &str) -> Option<i64> {
    approval_generations()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&approval_cache_key(run_id, approval_id))
}

/// 服务端收下了审批结果，记下的执行代次才用完
pub(super) fn clear_approval_generation(run_id: &str, approval_id: &str) {
    approval_generations()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&approval_cache_key(run_id, approval_id));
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
