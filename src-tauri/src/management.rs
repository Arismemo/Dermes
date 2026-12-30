//! 服务端管理接口：会话、定时任务、技能与模型目录。
//!
//! 这些接口在旧版或受限反代上可能不存在。遇到 404 / 405 / 501 或网络问题时，
//! 列表类接口一律退化成空列表，操作类接口给出一句提示；绝不 panic，
//! 也不参与"节点在不在线"的判定，顶栏不会因为它们报红灯。
use crate::config::ProfileConfig;
use crate::hermes::{concise_error, describe_http_failure, describe_request_failure, encode_path};
use reqwest::Method;
use reqwest::Client;
use serde::Serialize;
use serde_json::{json, Value};
use std::time::Duration;

/// 管理接口的超时
const MANAGEMENT_TIMEOUT: Duration = Duration::from_secs(5);
/// 拉取最近多少条服务端会话
const SESSIONS_LIMIT: u32 = 30;
/// 没有标题的会话用首条消息预览代替，最多取这么多字
const TITLE_PREVIEW_CHARS: usize = 36;
/// 目录在复合键去重后限量，展示上限由前端在过滤后执行
const MAX_MODEL_OPTIONS: usize = 2000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillSummary {
    pub name: String,
    pub description: String,
    pub category: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelOption {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub supports_reasoning: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reasoning_efforts: Option<Vec<String>>,
    pub id: String,
    pub label: String,
    pub provider: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteSessionSummary {
    pub id: String,
    pub title: String,
    /// 如 "cli", "telegram", "slack", "cron", "api_server"
    pub source: String,
    pub model: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub archived: bool,
    pub message_count: u64,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct MessageDisplay {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub presentation: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub display_kind: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notification_category: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub producer: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub remote_row_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteMessageItem {
    #[serde(flatten)]
    pub display: MessageDisplay,
    pub id: String,
    /// "user" | "assistant"
    pub role: String,
    pub content: String,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub steer: bool,
    pub created_at_ms: u64,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceCatalog {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub runtime_model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub runtime_provider: Option<String>,
    pub skills: Vec<SkillSummary>,
    pub models: Vec<ModelOption>,
    pub remote_sessions: Vec<RemoteSessionSummary>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CronJobItem {
    pub state: String,
    pub enabled: bool,
    pub last_status: Option<String>,
    pub last_error: Option<String>,
    pub last_delivery_error: Option<String>,
    pub last_fire_error: Option<String>,
    pub next_run_at: Option<String>,
    pub deliver: Option<String>,
    pub timezone: Option<String>,
    pub id: String,
    pub name: String,
    pub schedule: String,
    pub prompt: String,
    pub paused: bool,
    pub last_run_at: Option<String>,
}

/// Hermes 不同端点可能返回顶层 `[...]`，也可能包在 `{"data": [...]}` / `{"skills": [...]}` 之类的字段里。
fn extract_array<'a>(value: &'a Value, keys: &[&str]) -> Option<&'a Vec<Value>> {
    if let Value::Array(items) = value {
        return Some(items);
    }
    keys.iter()
        .find_map(|key| value[*key].as_array())
}

fn non_empty(value: &Value) -> Option<&str> {
    value.as_str().filter(|text| !text.is_empty())
}

/// 依次看几个字段，返回第一个非空字符串
fn first_str<'a>(value: &'a Value, keys: &[&str]) -> Option<&'a str> {
    keys.iter().find_map(|key| non_empty(&value[*key]))
}

/// 按字符截断，不切断多字节字符
fn clip(text: &str, max_chars: usize) -> String {
    let trimmed = text.trim();
    if trimmed.chars().count() <= max_chars {
        return trimmed.to_string();
    }
    let mut out: String = trimmed.chars().take(max_chars).collect();
    out.push('…');
    out
}

/// 秒级时间戳转成毫秒；已经是毫秒（或更大的数）就原样返回
fn to_epoch_ms(value: &Value) -> u64 {
    let number = value.as_f64().or_else(|| value.as_str().and_then(|text| text.parse().ok()));
    match number {
        Some(seconds) if seconds > 0.0 => {
            if seconds < 10_000_000_000.0 {
                (seconds * 1000.0) as u64
            } else {
                seconds as u64
            }
        }
        _ => 0,
    }
}

/// 这个版本的 Hermes 没有这个接口
fn is_unsupported(status: reqwest::StatusCode) -> bool {
    matches!(status.as_u16(), 404 | 405 | 501)
}

pub(crate) fn parse_skills(value: &Value) -> Vec<SkillSummary> {
    extract_array(value, &["skills", "data", "items"])
        .map(|items| {
            items
                .iter()
                .filter(|item| item["enabled"] != false && item["disabled"] != true)
                .map(|item| SkillSummary {
                    name: first_str(item, &["name", "id"]).unwrap_or_default().to_string(),
                    description: non_empty(&item["description"]).unwrap_or_default().to_string(),
                    category: non_empty(&item["category"]).unwrap_or("general").to_string(),
                })
                .filter(|skill| !skill.name.is_empty())
                .collect()
        })
        .unwrap_or_default()
}

pub(crate) fn matches_reasoning_whitelist(id: &str, patterns: &[String]) -> bool {
    let id = id.to_ascii_lowercase();
    patterns.iter().any(|pattern| {
        let pattern = pattern.trim().to_ascii_lowercase();
        pattern.strip_suffix('*').map_or(id == pattern, |prefix| id.starts_with(prefix))
    })
}

// Hermes 的能力表按提供商分组。OpenAI 兼容目录则把元数据放在条目上。
// 明确否定优先于白名单，显式档位只取两种协议可接受的词表。
fn reasoning(item: &Value, caps: &Value, id: &str, whitelist: &[String]) -> Vec<String> {
    let mut supported = false;
    let mut declared = std::collections::HashSet::new();
    let mut can_disable = None;
    let mut persistent = false;
    for meta in [caps, item, &item["capabilities"]] {
        for flag in [&meta["reasoning"], &meta["supports_reasoning"], &meta["supportsReasoning"],
            &meta["reasoning"]["supported"], &meta["reasoning"]["enabled"]] {
            match flag.as_bool() {
                Some(false) => return vec![],
                Some(true) => supported = true,
                _ => (),
            }
        }
        if let Some(params) = meta["supported_parameters"].as_array() {
            if !params.iter().any(|p| matches!(p.as_str(), Some("reasoning" | "reasoning_effort" | "include_reasoning"))) {
                return vec![];
            }
            supported = true;
        }
        for levels in [&meta["reasoning_efforts"], &meta["reasoningEfforts"], &meta["efforts"],
            &meta["reasoning"]["efforts"], &meta["reasoning"]["levels"]] {
            for value in levels.as_array().into_iter().flatten().filter_map(Value::as_str) {
                declared.insert(value.trim().to_ascii_lowercase());
            }
        }
        can_disable = meta["can_disable_reasoning"].as_bool().or(can_disable);
        persistent |= meta["persistent_reasoning"] == true;
    }
    if declared.is_empty() && (supported || matches_reasoning_whitelist(id, whitelist)) {
        declared.extend(["low", "medium", "high"].map(str::to_string));
    }
    if persistent { declared.insert("persistent".into()); }
    if let Some(can) = can_disable {
        if can && !declared.is_empty() { declared.insert("none".into()); } else { declared.remove("none"); }
    }
    ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra", "persistent"]
        .into_iter().filter(|s| declared.contains(*s)).map(str::to_owned).collect()
}

pub(crate) fn model_catalog(value: &Value, whitelist: &[String]) -> WorkspaceCatalog {
    let mut models = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let mut add = |item: &Value, provider: Option<&str>, caps: &Value| {
        let Some(id) = non_empty(item).or_else(|| first_str(item, &["id", "model"]))
            .map(str::trim).filter(|s| !s.is_empty()) else { return; };
        let provider = provider.or_else(|| non_empty(&item["provider"])).map(str::trim).filter(|s| !s.is_empty());
        if models.len() >= MAX_MODEL_OPTIONS || !seen.insert((provider.unwrap_or("").to_ascii_lowercase(), id.to_owned())) {
            return;
        }
        let levels = reasoning(item, &caps[id], id, whitelist);
        models.push(ModelOption {
            id: id.into(),
            label: first_str(item, &["name", "label"]).unwrap_or(id).into(),
            provider: provider.map(str::to_owned),
            supports_reasoning: Some(!levels.is_empty()),
            reasoning_efforts: (!levels.is_empty()).then_some(levels),
        });
    };
    for row in value["providers"].as_array().into_iter().flatten() {
        let provider = first_str(row, &["slug", "id", "name"]);
        for item in row["models"].as_array().into_iter().flatten() {
            add(item, provider, &row["capabilities"]);
        }
    }
    if let Some(items) = extract_array(value, &["models", "options", "data"]) {
        for item in items { add(item, None, &Value::Null); }
    }
    WorkspaceCatalog {
        models,
        runtime_model: non_empty(&value["model"]).map(str::to_owned),
        runtime_provider: non_empty(&value["provider"]).map(str::to_owned),
        ..Default::default()
    }
}

#[cfg(test)]
fn parse_models(value: &Value) -> Vec<ModelOption> {
    model_catalog(value, &[]).models
}

/// 服务端会话列表里混着不是"人在聊"的会话：工具自动起的、一次性的命令行调用、评测跑出来的。
/// 它们在侧栏里只是噪音。
pub(crate) fn is_internal_source(source: &str) -> bool {
    matches!(source, "oneshot" | "tool" | "subagent" | "eval" | "eval-factory" | "eval_factory")
}

fn is_internal_session(item: &Value) -> bool {
    is_internal_source(first_str(item, &["source", "platform"]).unwrap_or_default())
        || item["is_internal_child"].as_bool() == Some(true)
        || item["hidden"].as_bool() == Some(true)
        || item["archived"].as_bool() == Some(true)
}

fn parse_sessions(value: &Value) -> Vec<RemoteSessionSummary> {
    parse_session_rows(value, false)
}

fn flag(value: &Value) -> bool {
    value == true || value == 1
}

fn session_activity(item: &Value) -> u64 {
    ["updated_at", "updated_at_ms", "last_active", "last_active_at", "ended_at", "started_at"]
        .iter().map(|key| to_epoch_ms(&item[*key])).max().unwrap_or(0)
}

pub(crate) fn parse_session_rows(value: &Value, full: bool) -> Vec<RemoteSessionSummary> {
    extract_array(value, &["sessions", "data", "items"])
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    let id = first_str(item, &["id", "session_id", "session_key"])?;
                    let message_count = item["message_count"].as_u64().unwrap_or(0);
                    // 完整目录保留空会话和自动任务。只有旧版首页摘要按来源精简。
                    if flag(&item["hidden"]) || flag(&item["is_internal_child"])
                        || (!full && (message_count == 0 || is_internal_session(item))) {
                        return None;
                    }
                    // 标题可能是空白占位，那就顺延看预览；都空的叫"新对话"
                    let title = ["title", "preview", "name"]
                        .iter()
                        .filter_map(|key| non_empty(&item[*key]))
                        .map(|text| clip(text.split("<context_ref dermes=").next().unwrap_or_default(), TITLE_PREVIEW_CHARS))
                        .find(|text| !text.is_empty())
                        .unwrap_or_else(|| "新对话".to_string());
                    Some(RemoteSessionSummary {
                        id: id.to_string(),
                        title,
                        source: first_str(item, &["source", "platform"]).unwrap_or("api").to_string(),
                        model: non_empty(&item["model"]).map(str::to_string),
                        archived: flag(&item["archived"]),
                        message_count,
                        updated_at_ms: session_activity(item),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// 会话消息的正文：字符串原样；片段数组只取其中的 text；对象只看它的 text 字段。
/// 没有 text 的结构（空的 output_text 片段之类）算没有正文，不把 JSON 原样摆出来。
fn message_text(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        Value::Array(parts) => parts
            .iter()
            .filter_map(|part| part["text"].as_str())
            .collect::<Vec<_>>()
            .join("\n"),
        Value::Object(_) => non_empty(&value["text"]).unwrap_or_default().to_string(),
        _ => String::new(),
    }
}

// Only project display semantics. Admission identities and prompt mirrors never leave Rust.
fn message_display(item: &Value) -> MessageDisplay {
    let meta = &item["display_metadata"];
    let kind = item["display_kind"].as_str();
    let internal = kind == Some("internal_notification");
    let declared = meta["presentation"].as_str();
    let note = meta["completion_note"].as_array().and_then(|a| a.first());
    let identity = note.and_then(Value::as_str).and_then(|s| serde_json::from_str::<Value>(s).ok());
    let producer = identity.as_ref().and_then(|v| v[0].as_str())
        .or_else(|| meta["producer"].as_str())
        .filter(|name| matches!(*name, "completion" | "watch_match" | "watch_disabled" |
            "heartbeat" | "async_delegation" | "hook_wake" | "kanban-wake" | "cron"));
    let diagnostic = meta["notification_category"] == "diagnostic";
    let notice = item["role"] == "user" && declared != Some("user") && kind != Some("steer")
        && (declared == Some("notice") || internal
            || matches!(kind, Some("process_complete" | "async_delegation_complete")));
    let category = if diagnostic { Some("diagnostic") }
        else if declared == Some("notice") || !internal || producer.is_some() || note.is_some()
            || meta["notification_category"] == "result" { Some("result") }
        else { None }; // Legacy, HTTP or truncated internal row: neutral, unattributed.
    MessageDisplay {
        remote_row_id: match &item["id"] {
            Value::String(id) if !id.trim().is_empty() => Some(id.clone()),
            Value::Number(n) => Some(n.to_string()),
            _ => None,
        },
        display_kind: kind.filter(|k| matches!(*k, "internal_notification" | "steer" |
            "process_complete" | "async_delegation_complete" | "failed_turn")).map(str::to_owned),
        presentation: if notice { Some("notice".into()) }
            else { declared.filter(|s| *s == "user").map(str::to_owned) },
        notification_category: category.filter(|_| notice).map(str::to_owned),
        producer: producer.filter(|_| notice).map(str::to_owned),
    }
}

pub(crate) fn parse_messages(value: &Value) -> Vec<RemoteMessageItem> {
    let Some(items) = extract_array(value, &["messages", "data", "items"]) else {
        return Vec::new();
    };
    items
        .iter()
        .enumerate()
        .filter_map(|(index, item)| {
            let role = item["role"].as_str()?;
            // 只留人能读的两类：system 和 tool 的原始帧不进对话流
            if (role != "user" && role != "assistant") || item["display_kind"] == "hidden" {
                return None;
            }
            let content = message_text(&item["content"]);
            if content.trim().is_empty() {
                return None;
            }
            let display = message_display(item);
            Some(RemoteMessageItem {
                id: display.remote_row_id.clone().unwrap_or_else(|| format!("msg_{index}")),
                display,
                role: role.to_string(),
                content,
                steer: item["display_kind"] == "steer",
                created_at_ms: to_epoch_ms(&item["timestamp"])
                    .max(to_epoch_ms(&item["created_at"]))
                    .max(to_epoch_ms(&item["created_at_ms"])),
            })
        })
        .collect()
}

pub(crate) fn cron_error(value: &Value) -> Option<String> {
    if value.is_null() || value == false || value == "" { return None; }
    let text = value.as_str().unwrap_or_default().to_ascii_lowercase();
    Some(if text.contains("monitor_url blocked: private/internal or unsafe destination") { "monitor_blocked" }
        else if text.contains("blocked") || text.contains("unsafe url") { "blocked" }
        else if text.contains("timeout") || text.contains("timed out") { "timeout" }
        else if text.contains("credential") || text.contains("unauthorized") { "credentials" }
        else if text.contains("not found") { "missing" }
        else if text.contains("script") { "script" }
        else { "failed" }.to_owned())
}

fn job_time(v: &Value) -> Option<String> {
    non_empty(v).map(str::to_owned).or_else(|| v.as_number().map(ToString::to_string))
}

pub(crate) fn checked_jobs(value: &Value) -> Result<Vec<CronJobItem>, String> {
    let rows = value["jobs"].as_array().ok_or("invalid_jobs")?;
    let jobs = parse_jobs(value);
    let mut seen = std::collections::HashSet::new();
    if !value["error"].is_null() || value["success"] == false || jobs.len() != rows.len()
        || jobs.iter().any(|j| j.id.trim().is_empty() || !seen.insert(&j.id))
        || rows.iter().any(|row| !row["enabled"].is_null() && !row["enabled"].is_boolean()) {
        return Err("invalid_jobs".into());
    }
    Ok(jobs)
}

pub(crate) fn parse_jobs(value: &Value) -> Vec<CronJobItem> {
    extract_array(value, &["jobs", "data", "items"])
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    let id = match &item["id"] {
                        Value::String(text) if !text.is_empty() => text.clone(),
                        _ => first_str(item, &["job_id", "job_uuid"])?.to_string(),
                    };
                    let prompt = first_str(item, &["prompt", "prompt_preview"]).unwrap_or_default().to_string();
                    let schedule = non_empty(&item["schedule"])
                        .or_else(|| non_empty(&item["schedule"]["expr"]))
                        .or_else(|| non_empty(&item["schedule"]["display"]))
                        .or_else(|| first_str(item, &["schedule_display", "cron"]))
                        .unwrap_or_default()
                        .to_string();
                    let paused = item["paused"]
                        .as_bool()
                        .or_else(|| item["enabled"].as_bool().map(|enabled| !enabled))
                        .unwrap_or_else(|| {
                            matches!(
                                first_str(item, &["state", "status"]),
                                Some("paused") | Some("disabled")
                            )
                        });
                    let state = first_str(item, &["state", "status"])
                        .unwrap_or(if paused { "paused" } else { "scheduled" });
                    Some(CronJobItem {
                        enabled: item["enabled"].as_bool().unwrap_or(!paused),
                        state: state.into(),
                        last_status: non_empty(&item["last_status"]).map(str::to_owned),
                        last_error: cron_error(&item["last_error"]),
                        last_delivery_error: cron_error(&item["last_delivery_error"]),
                        last_fire_error: cron_error(&item["last_fire_error"]),
                        next_run_at: job_time(&item["next_run_at"]),
                        deliver: non_empty(&item["deliver"]).map(str::to_owned),
                        timezone: non_empty(&item["timezone"]).map(str::to_owned),
                        name: first_str(item, &["name"])
                            .map(str::to_owned)
                            .filter(|name| !name.is_empty())
                            .unwrap_or_else(|| {
                                if prompt.is_empty() {
                                    id.clone()
                                } else {
                                    clip(&prompt, 24)
                                }
                            }),
                        last_run_at: first_str(item, &["last_run_at", "last_run"])
                            .map(str::to_string)
                            .or_else(|| item["last_run_at"].as_f64().map(|seconds| seconds.to_string())),
                        id,
                        schedule,
                        prompt,
                        paused: paused && state != "completed",
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// 发一个 GET 并解析 JSON。接口不存在、鉴权失败、网络问题、返回的不是 JSON，一律得到 None：
/// 管理接口拿不到数据只是少一个功能，不该被当成节点故障。
async fn get_json(client: &Client, profile: &ProfileConfig, path: &str) -> Option<Value> {
    let response = client
        .get(format!("{}{}", profile.base_url, path))
        .bearer_auth(&profile.api_key)
        .timeout(MANAGEMENT_TIMEOUT)
        .send()
        .await
        .ok()?;
    if !response.status().is_success() {
        return None;
    }
    response.json::<Value>().await.ok()
}

/// 用户主动触发的写操作（建任务、改任务、派生会话）。失败原因要原样带回界面。
async fn request(
    client: &Client,
    profile: &ProfileConfig,
    method: Method,
    path: &str,
    body: Option<&Value>,
) -> Result<reqwest::Response, String> {
    let mut request = client
        .request(method, format!("{}{}", profile.base_url, path))
        .bearer_auth(&profile.api_key)
        .timeout(MANAGEMENT_TIMEOUT);
    if let Some(body) = body {
        request = request.json(body);
    }
    request
        .send()
        .await
        .map_err(|err| format!("请求 {} 失败: {}", path, concise_error(err)))
}

async fn fetch_skills(client: &Client, profile: &ProfileConfig) -> Vec<SkillSummary> {
    get_json(client, profile, "/v1/skills")
        .await
        .map(|value| parse_skills(&value))
        .unwrap_or_default()
}

async fn fetch_models(client: &Client, profile: &ProfileConfig) -> WorkspaceCatalog {
    let value = get_json(client, profile, "/api/model/options").await.unwrap_or_default();
    let mut catalog = model_catalog(&value, &profile.reasoning_models);
    if catalog.models.is_empty() {
        if let Some(flat) = get_json(client, profile, "/v1/models").await {
            catalog.models = model_catalog(&flat, &profile.reasoning_models).models;
        }
    }
    catalog
}

async fn fetch_sessions(client: &Client, profile: &ProfileConfig) -> Vec<RemoteSessionSummary> {
    get_json(client, profile, &format!("/api/sessions?limit={SESSIONS_LIMIT}"))
        .await
        .map(|value| parse_sessions(&value))
        .unwrap_or_default()
}

/// 技能、模型、服务端会话三份目录并行拉取，任何一份失败都不影响另外两份。
pub async fn fetch_catalog(client: &Client, profile: &ProfileConfig, include_sessions: bool) -> WorkspaceCatalog {
    let (skills, models, remote_sessions) = tokio::join!(
        fetch_skills(client, profile),
        fetch_models(client, profile),
        async { if include_sessions { fetch_sessions(client, profile).await } else { vec![] } },
    );
    WorkspaceCatalog {
        skills,
        remote_sessions,
        ..models
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionPage {
    pub sessions: Vec<RemoteSessionSummary>,
    pub next_offset: Option<u64>,
}

async fn session_json(profile: &ProfileConfig, response: reqwest::Response) -> Result<Value, String> {
    let status = response.status();
    if !status.is_success() {
        let detail = response.text().await.unwrap_or_default();
        return Err(describe_http_failure(status, &profile.redact(&detail)));
    }
    response.json().await.map_err(|_| "会话接口返回了无效数据".into())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionsPageResult {
    pub status: &'static str,
    pub sessions: Vec<RemoteSessionSummary>,
    pub has_more: bool,
    pub next_offset: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next_cursor: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub canonical_session_id: Option<String>,
    pub error: Option<String>,
}

pub async fn fetch_sessions_page(
    client: &Client, profile: &ProfileConfig, bot_id: Option<&str>, limit: u32, offset: u32,
) -> SessionsPageResult {
    let fail = |status, error: String| SessionsPageResult {
        status, sessions: vec![], has_more: false, next_offset: offset, next_cursor: None, canonical_session_id: None, error: Some(error),
    };
    if !(1..=200).contains(&limit) || offset > 1_000_000 {
        return fail("error", "无效的会话分页参数".into());
    }
    let path = format!("/api/sessions?limit={limit}&offset={offset}");
    let response = match request(client, profile, Method::GET, &path, None).await {
        Ok(r) => r,
        Err(e) => return fail("error", e),
    };
    let code = response.status().as_u16();
    let secondary = crate::bots::secondary_bot_of(bot_id).is_some();
    let status = match code {
        200 => "ok",
        401 | 403 => "unauthorized",
        404 | 405 if secondary => "unrouted",
        404 | 405 | 501 if !secondary => "unsupported",
        _ => "error",
    };
    if status != "ok" {
        return fail(status, format!("获取会话失败 (HTTP {code})"));
    }
    let value = response.json::<Value>().await.unwrap_or(Value::Null);
    let Some(raw) = extract_array(&value, &["sessions", "data", "items"]) else {
        return fail("error", "无法识别会话列表".into());
    };
    if value["offset"].as_u64().is_some_and(|n| n != offset as u64) {
        return fail("error", "服务端会话分页位置不匹配".into());
    }
    // 优先采用服务端返回的布尔 has_more（排除窗口外补入的置顶会话），未提供该字段时按原始页长回退。
    let has_more = value["has_more"]
        .as_bool()
        .unwrap_or(raw.len() >= limit as usize);
    let mut sessions = parse_session_rows(&value, true);
    sessions.retain(|s| !is_internal_source(&s.source));
    SessionsPageResult {
        status, sessions, has_more, next_offset: offset + limit, next_cursor: None, canonical_session_id: None, error: None,
    }
}

pub async fn session_page(client: &Client, profile: &ProfileConfig, offset: u64) -> Result<SessionPage, String> {
    if offset > 1_000_000 {
        return Err("已达到服务端会话分页上限".into());
    }
    let path = format!("/api/sessions?limit=200&offset={offset}");
    let value = session_json(profile, request(client, profile, Method::GET, &path, None).await?).await?;
    let rows = extract_array(&value, &["sessions", "data", "items"])
        .ok_or("无法识别会话列表")?;
    // Hermes 会在窗口外补齐置顶项，所以按服务端的窗口大小推进，不能按数组长度推进。
    let limit = value["limit"].as_u64().unwrap_or(200);
    let more = value["has_more"].as_bool().unwrap_or(rows.len() as u64 >= limit);
    if limit == 0 || limit > 200 || (more && rows.is_empty())
        || value["offset"].as_u64().is_some_and(|n| n != offset) {
        return Err("服务端返回了无效的会话分页".into());
    }
    Ok(SessionPage {
        sessions: parse_session_rows(&value, true),
        next_offset: more.then_some(offset + limit),
    })
}

/// 仅显式新建时调用。由服务端分配独立 id，不传保留标题或复用主对话。
pub async fn create_session(client: &Client, profile: &ProfileConfig) -> Result<String, String> {
    let response = request(client, profile, Method::POST, "/api/sessions", Some(&json!({"source": "api_server"}))).await?;
    let value = session_json(profile, response).await?;
    first_str(&value["session"], &["id", "session_id"])
        .or_else(|| first_str(&value, &["id", "session_id"]))
        .map(str::to_owned).ok_or_else(|| "服务端没有返回新会话 id".into())
}

/// 默认页是最近 500 条，逐页向前读取，最后按时间正序拼接。
pub async fn fetch_session_messages(
    client: &Client,
    profile: &ProfileConfig,
    session_id: &str,
) -> Result<Vec<RemoteMessageItem>, String> {
    if matches!(session_id, "" | "." | "..") {
        return Err("无效的会话 id".into());
    }
    let base = format!("/api/sessions/{}/messages", encode_path(session_id));
    let mut path = base.clone();
    let mut seen = std::collections::HashSet::new();
    let mut pages = Vec::new();
    loop {
        let response = request(client, profile, Method::GET, &path, None).await?;
        if is_unsupported(response.status()) {
            return Err("会话不存在或服务端不支持读取会话历史".into());
        }
        let value = session_json(profile, response).await?;
        extract_array(&value, &["messages", "data", "items"]).ok_or("无法识别会话消息")?;
        pages.push(parse_messages(&value));
        let pagination = &value["pagination"];
        if pagination["has_more"] != true {
            break;
        }
        let cursor = non_empty(&pagination["next_cursor"]).ok_or("缺少会话消息游标")?;
        if !seen.insert(cursor.to_owned()) {
            return Err("服务端重复返回同一页消息".into());
        }
        path = format!("{base}?before_cursor={}", encode_path(cursor));
    }
    Ok(pages.into_iter().rev().flatten().collect())
}

/// 派生一个会话分支。服务端没有这个接口时返回 `None`，由前端在本地复制一份消息兜底。
pub async fn fork_session(
    client: &Client,
    profile: &ProfileConfig,
    session_id: &str,
    title: Option<&str>,
) -> Result<Option<String>, String> {
    let response = request(
        client,
        profile,
        Method::POST,
        &format!("/api/sessions/{}/fork", encode_path(session_id)),
        Some(&json!({ "title": title })),
    )
    .await?;
    let status = response.status();
    if is_unsupported(status) {
        return Ok(None);
    }
    let value = response.json::<Value>().await.unwrap_or(Value::Null);
    if !status.is_success() {
        return Err(describe_http_failure(status, &profile.redact(&value.to_string())));
    }
    // 新会话的 id 有的版本放在 session 对象里，有的直接放在顶层
    Ok(first_str(&value, &["session_id", "id", "fork_id"])
        .or_else(|| {
            value["session"]
                .as_object()
                .and_then(|_| first_str(&value["session"], &["id", "session_id"]))
        })
        .map(str::to_string))
}

/// 删除服务端上的会话。已经不存在也算删掉了。
pub async fn delete_remote_session(
    client: &Client,
    profile: &ProfileConfig,
    session_id: &str,
) -> Result<(), String> {
    let response = request(
        client,
        profile,
        Method::DELETE,
        &format!("/api/sessions/{}", encode_path(session_id)),
        None,
    )
    .await?;
    let status = response.status();
    if is_unsupported(status) || status.is_success() {
        return Ok(());
    }
    let detail = response.text().await.unwrap_or_default();
    Err(describe_http_failure(status, &profile.redact(&detail)))
}

/// 定时任务列表。接口不存在时明确说出来：面板要直说"这个节点没有定时任务"，
/// 而不是摆一句"暂无任务"让人以为真是没有。
pub async fn list_cron_jobs(client: &Client, profile: &ProfileConfig) -> Result<Vec<CronJobItem>, String> {
    // 不带 include_disabled 时服务端只返回启用中的任务，暂停的也要列出来才能恢复
    let response = request(
        client,
        profile,
        Method::GET,
        "/api/jobs?include_disabled=true",
        None,
    )
    .await?;
    let status = response.status();
    if is_unsupported(status) {
        return Err("当前节点没有启用定时任务接口".to_string());
    }
    if !status.is_success() {
        return Err(format!("cron_http_{}", status.as_u16()));
    }
    checked_jobs(&response.json::<Value>().await.map_err(|_| "invalid_jobs")?)
}

pub async fn create_cron_job(
    client: &Client, profile: &ProfileConfig, name: String, schedule: String, prompt: String,
    deliver: Option<&str>,
) -> Result<(), String> {
    let mut body = json!({ "name": name.trim(), "schedule": schedule.trim(), "prompt": prompt.trim() });
    if let Some(target) = deliver { body["deliver"] = json!(target); }
    if name.trim().is_empty() || schedule.trim().is_empty() {
        return Err("任务名称和 Cron 表达式都不能为空".to_string());
    }
    let response = request(
        client,
        profile,
        Method::POST,
        "/api/jobs",
        Some(&body),
    )
    .await?;
    let status = response.status();
    if is_unsupported(status) {
        return Err("当前服务端版本不支持管理定时任务".to_string());
    }
    if !status.is_success() {
        return Err(format!("cron_http_{}", status.as_u16()));
    }
    let reply = response.json::<Value>().await.map_err(|_| "invalid_jobs")?;
    if non_empty(&reply["job"]["id"]).is_none() || !reply["error"].is_null() {
        return Err("invalid_jobs".into());
    }
    Ok(())
}

/// 分身永久主对话在服务端上的会话标题。与 Hermes 的 `BOT_CHAT_TITLE` 逐字一致。
pub const BOT_CHAT_TITLE: &str = "Bot Chat";

/// 找到当前作用域下名为 "Bot Chat" 的服务端会话，没有就建一个，返回它的会话 id。
///
/// Hermes 只对标题恰好是 "Bot Chat" 的会话注入队友花名册和 `message_agent` 工具，
/// 所以分身的永久主对话必须绑到这样一个会话上，光在本地把对话叫这个名字没有用。
/// 官方把这类会话设为隐藏，查找时要带上 include_hidden。
pub async fn ensure_bot_chat(
    client: &Client,
    profile: &ProfileConfig,
    bot_id: Option<&str>,
) -> Result<String, String> {
    let query = format!(
        "/api/sessions?limit=200&title={}&include_hidden=1",
        encode_path(BOT_CHAT_TITLE)
    );
    let response = request(client, profile, Method::GET, &query, None).await?;
    let status = response.status();
    if is_unsupported(status) {
        // 具名分身回 404 多半是网关没开多路复用，按铁律 16 给指引；其余情况就是这个节点没有会话接口
        return Err(if crate::bots::secondary_bot_of(bot_id).is_some() {
            describe_request_failure(bot_id, status, "")
        } else {
            "当前服务端没有会话接口（/api/sessions），无法绑定永久 Bot Chat".to_string()
        });
    }
    let listing = response.json::<Value>().await.unwrap_or(Value::Null);
    if !status.is_success() {
        return Err(describe_request_failure(bot_id, status, &profile.redact(&listing.to_string())));
    }
    let items = extract_array(&listing, &["sessions", "data", "items"])
        .ok_or("无法识别主对话列表，未创建新会话")?;
    let matches = items.iter().filter(|item|
        item["title"].as_str().is_some_and(|title| title.trim() == BOT_CHAT_TITLE));
    if let Some(session) = matches.max_by_key(|item| session_activity(item)) {
        return first_str(session, &["id", "session_id"])
            .map(str::trim).filter(|id| !id.is_empty()).map(str::to_owned)
            .ok_or_else(|| "主对话缺少会话 id，未创建新会话".to_string());
    }

    // 只带标题去建：服务端对 "Bot Chat" 有专门的处理，多带别的字段会被拒
    let body = json!({ "title": BOT_CHAT_TITLE });
    let response = request(client, profile, Method::POST, "/api/sessions", Some(&body)).await?;
    let status = response.status();
    if is_unsupported(status) {
        return Err("当前服务端没有会话接口（/api/sessions），无法绑定永久 Bot Chat".to_string());
    }
    let created = response.json::<Value>().await.unwrap_or(Value::Null);
    if !status.is_success() {
        return Err(describe_http_failure(status, &profile.redact(&created.to_string())));
    }
    // 新会话的 id 在 session 对象里；个别版本直接放在顶层
    first_str(&created["session"], &["id", "session_id"])
        .or_else(|| first_str(&created, &["id", "session_id"]))
        .map(str::to_string)
        .ok_or_else(|| "服务端没有返回会话 id".to_string())
}

/// 对一个定时任务做一件事：`run`（立即触发）、`pause`、`resume`、`delete`。
pub async fn control_cron_job(
    client: &Client,
    profile: &ProfileConfig,
    job_id: &str,
    action: &str,
) -> Result<(), String> {
    let (method, suffix) = match action {
        "run" => (Method::POST, "run"),
        "pause" => (Method::POST, "pause"),
        "resume" => (Method::POST, "resume"),
        "delete" => (Method::DELETE, ""),
        other => return Err(format!("不支持的任务操作: {other}")),
    };
    if matches!(job_id.trim(), "" | "." | "..") { return Err("invalid_jobs".into()); }
    let mut path = format!("/api/jobs/{}", encode_path(job_id));
    if !suffix.is_empty() {
        path.push('/');
        path.push_str(suffix);
    }
    let response = request(client, profile, method, &path, None).await?;
    let status = response.status();
    let value = response.json::<Value>().await.unwrap_or(Value::Null);
    if is_unsupported(status) {
        if action == "delete" && status.as_u16() == 404 && value == json!({"error":"Job not found"}) {
            return Ok(());
        }
        return Err("当前服务端版本不支持管理定时任务".to_string());
    }
    if !status.is_success() {
        return Err(format!("cron_http_{}", status.as_u16()));
    }
    let confirmed = if action == "delete" { value == json!({"ok": true}) }
        else { value["job"]["id"] == job_id };
    if !confirmed || !value["error"].is_null() || value["success"] == false {
        return Err("invalid_jobs".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::Mutex as StdMutex;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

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

    type Reply = (u16, Vec<(&'static str, String)>, Vec<Vec<u8>>);
    /// (方法, 路径, 是否带鉴权头, 请求体)
    type Seen = (String, String, bool, Vec<u8>);
    type RequestLog = std::sync::Arc<StdMutex<Vec<Seen>>>;

    /// 起一个只回固定内容的本地 HTTP 服务，记录收到的每个请求
    async fn spawn_mock<F>(respond: F) -> (String, RequestLog)
    where
        F: Fn(&str, &str, bool, &[u8]) -> Reply + Send + Sync + 'static,
    {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base_url = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
        let log: RequestLog = std::sync::Arc::default();
        let respond = std::sync::Arc::new(respond);
        let server_log = log.clone();
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                let log = server_log.clone();
                let respond = respond.clone();
                tokio::spawn(async move {
                    let mut buf = Vec::new();
                    let mut chunk = [0u8; 8192];
                    let head_end = loop {
                        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                            break pos + 4;
                        }
                        match socket.read(&mut chunk).await {
                            Ok(0) | Err(_) => return,
                            Ok(n) => buf.extend_from_slice(&chunk[..n]),
                        }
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
                        match socket.read(&mut chunk).await {
                            Ok(0) | Err(_) => break,
                            Ok(n) => buf.extend_from_slice(&chunk[..n]),
                        }
                    }
                    let body = buf[head_end..].to_vec();
                    let mut line = head.split_whitespace();
                    let method = line.next().unwrap_or("").to_string();
                    let path = line.next().unwrap_or("").to_string();
                    let authorized = head.to_ascii_lowercase().contains("authorization: bearer test-key\r\n");
                    log.lock().unwrap().push((method.clone(), path.clone(), authorized, body.clone()));
                    let (status, headers, chunks) = respond(&method, &path, authorized, &body);
                    let mut response = format!("HTTP/1.1 {status} X\r\nconnection: close\r\n").into_bytes();
                    for (name, value) in headers {
                        response.extend_from_slice(format!("{name}: {value}\r\n").as_bytes());
                    }
                    response.extend_from_slice(b"\r\n");
                    let _ = socket.write_all(&response).await;
                    for chunk in chunks {
                        let _ = socket.write_all(&chunk).await;
                    }
                    let _ = socket.shutdown().await;
                });
            }
        });
        (base_url, log)
    }

    fn json_reply(status: u16, body: &str) -> Reply {
        (
            status,
            vec![("content-type", "application/json".to_string())],
            vec![body.as_bytes().to_vec()],
        )
    }

    /// 收到的请求依次是什么（方法 + 路径）
    fn targets(log: &RequestLog) -> Vec<String> {
        log.lock().unwrap().iter().map(|(method, path, _, _)| format!("{method} {path}")).collect()
    }

    // ---------- JSON 反序列化兼容 ----------

    #[test]
    fn extract_array_accepts_bare_arrays_and_wrapped_ones() {
        let bare = json!([{"id": 1}]);
        assert_eq!(extract_array(&bare, &["data"]).unwrap().len(), 1);

        let wrapped = json!({ "object": "list", "data": [{"id": 1}], "items": [{"id": 2}] });
        // 按给出的顺序找第一个是数组的字段
        assert_eq!(extract_array(&wrapped, &["skills", "data", "items"]).unwrap()[0]["id"], 1);
        assert_eq!(extract_array(&wrapped, &["items"]).unwrap()[0]["id"], 2);

        assert!(extract_array(&json!({ "data": "not an array" }), &["data"]).is_none());
        assert!(extract_array(&json!({ "data": null }), &["data"]).is_none());
        assert!(extract_array(&Value::Null, &["data"]).is_none());
        assert!(extract_array(&json!("text"), &["data"]).is_none());
    }

    #[test]
    fn skill_list_tolerates_missing_fields_and_wrappers() {
        // Hermes v1.1.1 的形态：{"object": "list", "data": [...]}，category 可能是 null
        let real = json!({
            "object": "list",
            "data": [
                { "name": "pdf-tools", "description": "处理 PDF", "category": "document" },
                { "name": "apikey-image-gen", "description": "Generate images.", "category": null },
                { "id": "only-id", "description": "" },
                { "description": "没有名字的条目要丢掉" },
                "not an object"
            ]
        });
        assert_eq!(
            parse_skills(&real),
            vec![
                SkillSummary { name: "pdf-tools".into(), description: "处理 PDF".into(), category: "document".into() },
                SkillSummary { name: "apikey-image-gen".into(), description: "Generate images.".into(), category: "general".into() },
                SkillSummary { name: "only-id".into(), description: String::new(), category: "general".into() },
            ]
        );

        // 裸数组，以及包在 skills / items 字段里
        assert_eq!(parse_skills(&json!([{ "name": "a" }]))[0].name, "a");
        assert_eq!(parse_skills(&json!({ "skills": [{ "name": "b" }] }))[0].name, "b");
        assert_eq!(parse_skills(&json!({ "items": [{ "name": "c" }] }))[0].name, "c");
        // 空的、结构不对的
        assert!(parse_skills(&json!({ "data": [] })).is_empty());
        assert!(parse_skills(&json!({})).is_empty());
        assert!(parse_skills(&Value::Null).is_empty());
    }

    #[test]
    fn catalog_uses_provider_metadata_and_explicit_whitelist_only() {
        let value = json!({"model":"same","provider":"a","providers":[
            {"slug":"a","models":["same","other","gpt-6.3-astra"],"capabilities":{
                "same":{"reasoning":true,"reasoning_efforts":["high","low","other","none"],"can_disable_reasoning":false},
                "other":{"reasoning":true}}},
            {"slug":"b","models":["same"],"capabilities":{"same":{"reasoning":false}}}]});
        let catalog = model_catalog(&value, &["same".into()]);
        assert_eq!(catalog.models.len(), 4);
        assert_eq!(catalog.models[0].reasoning_efforts.as_ref().unwrap(), &["low", "high"]);
        assert_eq!(catalog.models[1].reasoning_efforts.as_ref().unwrap(), &["low", "medium", "high"]);
        assert_eq!(catalog.models[2].supports_reasoning, Some(false));
        assert_eq!(catalog.models[3].supports_reasoning, Some(false));
        let flat = json!({"data":["gpt-6.3-astra",{"id":"m","supported_parameters":["reasoning"]},
            {"id":"x","reasoning":{"levels":["xhigh"]}},{"id":"M","supports_reasoning":false}]});
        let rows = model_catalog(&flat, &["GPT-6*".into(),"M".into()]).models;
        assert_eq!(rows[0].reasoning_efforts.as_ref().unwrap(), &["low","medium","high"]);
        assert_eq!(rows[1].supports_reasoning, Some(true));
        assert_eq!(rows[2].reasoning_efforts.as_ref().unwrap(), &["xhigh"]);
        assert_eq!(rows[3].supports_reasoning, Some(false));
    }

    #[test]
    fn model_options_read_nested_providers_and_flat_lists() {
        // Hermes v1.1.1 的 /api/model/options：按提供商分组，没配置的提供商 models 为空
        let real = json!({
            "model": "gpt-6.3-astra", "provider": "openai-codex",
            "providers": [
                { "slug": "openai-codex", "name": "ChatGPT or Codex Subscription", "is_current": true,
                  "models": [ { "id": "gpt-6.3-astra", "name": "GPT 6.3 Astra" }, "gpt-6.3-astra-900k" ] },
                { "slug": "openrouter", "name": "OpenRouter", "models": [] },
                { "slug": "zai", "name": "Z.AI", "models": [ { "id": "glm-5.2" }, { "id": "glm-5-turbo", "label": "GLM 5 Turbo" } ] }
            ]
        });
        assert_eq!(
            parse_models(&real),
            vec![
                ModelOption { supports_reasoning: Some(false), reasoning_efforts: None, id: "gpt-6.3-astra".into(), label: "GPT 6.3 Astra".into(), provider: Some("openai-codex".into()) },
                ModelOption { supports_reasoning: Some(false), reasoning_efforts: None, id: "gpt-6.3-astra-900k".into(), label: "gpt-6.3-astra-900k".into(), provider: Some("openai-codex".into()) },
                ModelOption { supports_reasoning: Some(false), reasoning_efforts: None, id: "glm-5.2".into(), label: "glm-5.2".into(), provider: Some("zai".into()) },
                ModelOption { supports_reasoning: Some(false), reasoning_efforts: None, id: "glm-5-turbo".into(), label: "GLM 5 Turbo".into(), provider: Some("zai".into()) },
            ]
        );

        // 回退到 /v1/models 的形态
        let flat = json!({ "object": "list", "data": [
            { "id": "hermes-agent", "object": "model", "root": "hermes-agent" },
            { "id": "alias", "root": "gpt-test", "provider": "custom" }
        ] });
        assert_eq!(
            parse_models(&flat),
            vec![
                ModelOption { supports_reasoning: Some(false), reasoning_efforts: None, id: "hermes-agent".into(), label: "hermes-agent".into(), provider: None },
                ModelOption { supports_reasoning: Some(false), reasoning_efforts: None, id: "alias".into(), label: "alias".into(), provider: Some("custom".into()) },
            ]
        );
        // 裸数组里直接是字符串；没有 id 的条目丢掉
        let bare = json!(["m1", "m2", { "name": "noid" }]);
        assert_eq!(parse_models(&bare).iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["m1", "m2"]);
        let variants = json!({"providers":[
            {"slug":"p","models":["m","m",{"id":"m-high","label":"m"}]},
            {"slug":"q","models":["m"]}]});
        assert_eq!(parse_models(&variants).len(), 3);
        // 数量有上限
        let big = json!({"providers": (["A", "a", "B"].map(|slug| json!({"slug":slug,
            "models":(0..200).map(|i| format!("m{i}")).collect::<Vec<_>>()})))});
        assert_eq!(parse_models(&big).len(), 400);
        let many = json!({ "data": (0..2100).map(|i| json!({ "id": format!("m{i}") })).collect::<Vec<_>>() });
        assert_eq!(parse_models(&many).len(), MAX_MODEL_OPTIONS);
        assert!(parse_models(&json!({ "providers": [] })).is_empty());
        assert!(parse_models(&Value::Null).is_empty());
    }

    #[test]
    fn session_list_uses_last_active_and_skips_empty_or_internal_sessions() {
        // 字段取自 Hermes v1.1.1 的 /api/sessions
        let real = json!({
            "object": "list", "limit": 30, "offset": 0, "has_more": true,
            "data": [
                { "id": "s_cli", "source": "local", "title": "修一下登录", "model": "gpt-6.3-astra", "message_count": 12,
                  "started_at": 1798290091.829145, "last_active": 1798290124.9317849, "ended_at": null },
                { "id": "s_tg", "source": "telegram", "title": null, "preview": "帮我看一下这个报错是怎么回事，日志在附件里", "model": "gpt-test",
                  "message_count": 3, "last_active": 1798280000.0 },
                { "id": "s_empty", "source": "api_server", "title": "空壳", "message_count": 0, "last_active": 1798299999.0 },
                { "id": "s_tool", "source": "tool", "title": "自动任务", "message_count": 5, "last_active": 1798299998.0 },
                { "id": "s_oneshot", "source": "oneshot", "title": "一次性调用", "message_count": 2, "last_active": 1798299997.0 },
                { "id": "s_child", "source": "local", "title": "子会话", "message_count": 4, "is_internal_child": true, "last_active": 1798299996.0 },
                { "id": "s_hidden", "source": "cli", "title": "隐藏", "message_count": 4, "hidden": true, "last_active": 1798299995.0 },
                { "id": "s_ms", "source": "cron", "title": "日报", "message_count": 6, "updated_at_ms": 1798299994000u64 },
                { "id": "s_iso", "source": "desktop", "title": "桌面端", "message_count": 6, "updated_at": 1798299993.5 },
                { "id": "s_none", "title": "没有时间字段", "message_count": 6 }
            ]
        });
        let sessions = parse_sessions(&real);
        let listed: Vec<(&str, &str, u64)> = sessions
            .iter()
            .map(|s| (s.id.as_str(), s.title.as_str(), s.updated_at_ms))
            .collect();
        assert_eq!(listed, vec![
            // 秒级浮点时间戳转成毫秒；没有 title 时用 preview，并截到 36 个字
            ("s_cli", "修一下登录", 1798290124931),
            ("s_tg", "帮我看一下这个报错是怎么回事，日志在附件里", 1798280000000),
            // 已经是毫秒的 updated_at_ms 直接用
            ("s_ms", "日报", 1798299994000),
            ("s_iso", "桌面端", 1798299993500),
            ("s_none", "没有时间字段", 0),
        ]);
        // 预览超过 36 个字时截断
        let long = json!({ "data": [{ "id": "s_long", "message_count": 2, "preview": "很长的开头".repeat(20), "title": "   " }] });
        let preview = parse_sessions(&long);
        assert_eq!(preview[0].title.chars().count(), 37);
        assert!(preview[0].title.ends_with('…'));
        assert_eq!(sessions[0].source, "local");
        assert_eq!(sessions[0].model.as_deref(), Some("gpt-6.3-astra"));
        assert_eq!(sessions[0].message_count, 12);
        // 没有 source 的按 api 处理；包在 sessions 字段里的也能读
        let wrapped = json!({ "sessions": [ { "id": "s1", "message_count": 2, "last_active": 1000 } ] });
        assert_eq!(parse_sessions(&wrapped)[0].source, "api");
        assert_eq!(parse_sessions(&wrapped)[0].updated_at_ms, 1000000);
        assert!(parse_sessions(&json!({ "data": [] })).is_empty());
        assert!(parse_sessions(&Value::Null).is_empty());
    }

    #[test]
    fn session_messages_keep_only_user_and_assistant_text() {
        let real = json!({
            "object": "list", "session_id": "s1", "data": [
                { "id": 1, "role": "user", "content": "看看这个目录", "timestamp": 1798290095.5 },
                { "id": 2, "role": "assistant", "content": [ { "type": "output_text", "text": "一共两个文件。" } ], "timestamp": 1798290100.0 },
                { "id": 3, "role": "tool", "tool_name": "terminal", "content": "total 0", "timestamp": 1798290099.0 },
                { "id": 4, "role": "system", "content": "you are...", "timestamp": 1798290090.0 },
                { "id": 5, "role": "assistant", "content": "", "tool_calls": [{ "name": "terminal" }], "timestamp": 1798290098.0 },
                { "id": 6, "role": "assistant", "content": [ { "type": "output_text" } ], "timestamp": 1798290097.0 },
                { "role": "user", "content": "没有 id 的消息" },
                { "id": 8, "role": "assistant", "content": { "text": "对象形态" }, "created_at_ms": 1700000000000u64 }
            ],
            "pagination": { "limit": 500, "returned": 8 }
        });
        assert_eq!(
            parse_messages(&real),
            vec![
                RemoteMessageItem { display: MessageDisplay { remote_row_id: Some("1".into()), ..Default::default() }, id: "1".into(), role: "user".into(), content: "看看这个目录".into(), steer: false, created_at_ms: 1798290095500 },
                RemoteMessageItem { display: MessageDisplay { remote_row_id: Some("2".into()), ..Default::default() }, id: "2".into(), role: "assistant".into(), content: "一共两个文件。".into(), steer: false, created_at_ms: 1798290100000 },
                RemoteMessageItem { display: Default::default(), id: "msg_6".into(), role: "user".into(), content: "没有 id 的消息".into(), steer: false, created_at_ms: 0 },
                RemoteMessageItem { display: MessageDisplay { remote_row_id: Some("8".into()), ..Default::default() }, id: "8".into(), role: "assistant".into(), content: "对象形态".into(), steer: false, created_at_ms: 1700000000000 },
            ]
        );
        assert!(parse_messages(&json!([{"role":"assistant","content":"secret","display_kind":"hidden"}])).is_empty());
        // 裸数组
        assert_eq!(parse_messages(&json!([{ "id": "m", "role": "user", "content": "hi" }]))[0].id, "m");
        assert!(parse_messages(&json!({})).is_empty());
    }

    #[test]
    fn message_display_projects_only_public_fields_and_preserves_explicit_people() {
        let rows = parse_messages(&json!([
            {"role":"user","content":"private","display_kind":"hidden"},
            {"role":"user","content":"⚠️","id":80,"display_kind":"internal_notification",
             "display_metadata":{"presentation":"notice","completion_note":["[\"cron\",\"private\"]"],
              "notification_category":"diagnostic","completion_admission":"private"}},
            {"role":"user","content":"⚠️","display_kind":"internal_notification","display_metadata":{"presentation":"user"}},
            {"role":"user","content":"⚠️","display_kind":"internal_notification","truncated":true},
            {"role":"user","content":"⚠️","display_kind":"steer","display_metadata":{"presentation":"notice"}},
            {"role":"user","content":"⚠️","display_kind":"process_complete"},
            {"role":"user","content":"⚠️","display_kind":"async_delegation_complete"},
            {"role":"user","content":"⚠️","source":"cron"},
            {"role":"user","content":"⚠️","display_kind":"internal_notification","display_metadata":{"producer":"private"}}
        ]));
        let v = serde_json::to_value(rows).unwrap();
        assert_eq!(v[0]["remoteRowId"], "80");
        assert_eq!(v[0]["producer"], "cron");
        assert_eq!(v[0]["notificationCategory"], "diagnostic");
        assert_eq!(v[1]["presentation"], "user");
        assert_eq!(v[2]["presentation"], "notice");
        assert!(v[2]["producer"].is_null() && v[2]["notificationCategory"].is_null());
        assert!(v[3]["steer"] == true && v[3]["presentation"].is_null());
        assert_eq!(v[4]["presentation"], "notice");
        assert_eq!(v[5]["presentation"], "notice");
        assert!(v[6]["presentation"].is_null());
        assert!(!v.to_string().contains("private"));
    }

    #[test]
    fn job_lifecycle_is_independent_of_execution_and_delivery() {
        assert_eq!(cron_error(&json!("monitor_url blocked: private/internal or unsafe destination https://private")).as_deref(), Some("monitor_blocked"));
        let jobs = checked_jobs(&json!({"jobs":[{"job_id":"job","enabled":false,"state":"completed",
          "last_status":"error","last_error":"blocked https://private","last_delivery_error":"timeout /private",
          "last_fire_error":"private","deliver":"inbox","timezone":"Asia/Shanghai",
          "last_run_at":123,"next_run_at":1230000000000u64}]})).unwrap();
        let j = &jobs[0];
        assert!(!j.paused && !j.enabled);
        assert_eq!(j.state, "completed");
        assert_eq!(j.last_status.as_deref(), Some("error"));
        assert_eq!(j.last_error.as_deref(), Some("blocked"));
        assert_eq!(j.last_delivery_error.as_deref(), Some("timeout"));
        assert_eq!(j.last_fire_error.as_deref(), Some("failed"));
        assert_eq!(j.deliver.as_deref(), Some("inbox"));
        assert_eq!(j.timezone.as_deref(), Some("Asia/Shanghai"));
        assert_eq!(j.last_run_at.as_deref(), Some("123"));
        assert_eq!(j.next_run_at.as_deref(), Some("1230000000000"));
        assert!(!serde_json::to_string(j).unwrap().contains("private"));
    }

    #[tokio::test]
    async fn http_jobs_reject_malformed_lists_and_ambiguous_delete_responses() {
        for body in ["{", "{}", r#"{"jobs":{}}"#, r#"{"jobs":[{}]}"#, r#"{"jobs":[{"id":"x"},{"id":"x"}]}"#] {
            let (url, _) = spawn_mock(move |_,_,_,_| json_reply(200, body)).await;
            assert!(list_cron_jobs(&Client::new(), &profile(&url)).await.is_err());
        }
        for (status, body) in [(404, "{}"), (404, r#"{"error":"Profile not found"}"#),
            (200, "{}"), (200, r#"{"ok":true,"removed_job":{"id":"wrong"}}"#), (200, r#"{"ok":false}"#)] {
            let (url, _) = spawn_mock(move |_,_,_,_| json_reply(status, body)).await;
            assert!(control_cron_job(&Client::new(), &profile(&url), "job", "delete").await.is_err());
        }
    }

    #[test]
    fn cron_jobs_read_object_schedules_and_paused_state() {
        // 字段取自 Hermes v1.1.1 的 /api/jobs：schedule 是对象，暂停与否看 enabled / state
        let real = json!({ "jobs": [
            { "id": "686db22b8c31", "name": "飞书工作跟踪日报", "prompt": "", "script": "worktrack_daily_gate.sh",
              "schedule": { "kind": "cron", "expr": "0 10 * * *", "display": "0 10 * * *" }, "schedule_display": "0 10 * * *",
              "enabled": false, "state": "paused", "last_run_at": "2026-12-15T12:39:40+08:00" },
            { "id": "job_2", "name": "巡检", "prompt": "检查服务是否正常", "schedule": "*/30 * * * *", "paused": false, "last_run": "2026-12-26T09:00:00Z" },
            { "id": "job_3", "prompt": "每天九点汇总一下昨天的进展和今天的计划", "schedule": { "expr": "0 9 * * *", "display": "0 9 * * *" },
              "enabled": true, "state": "scheduled", "last_run_at": null },
            { "job_id": "job_4", "prompt": "只有 id 没有名字", "cron": "0 8 * * *", "status": "paused" }
        ] });
        assert_eq!(parse_jobs(&real), vec![
            CronJobItem {
                id: "686db22b8c31".into(), name: "飞书工作跟踪日报".into(), schedule: "0 10 * * *".into(), prompt: String::new(),
                paused: true, last_run_at: Some("2026-12-15T12:39:40+08:00".into()),
                state: "paused".into(), enabled: false, ..Default::default()
            },
            CronJobItem {
                id: "job_2".into(), name: "巡检".into(), schedule: "*/30 * * * *".into(), prompt: "检查服务是否正常".into(),
                paused: false, last_run_at: Some("2026-12-26T09:00:00Z".into()),
                state: "scheduled".into(), enabled: true, ..Default::default()
            },
            CronJobItem {
                id: "job_3".into(), name: "每天九点汇总一下昨天的进展和今天的计划".into(), schedule: "0 9 * * *".into(),
                prompt: "每天九点汇总一下昨天的进展和今天的计划".into(), paused: false, last_run_at: None,
                state: "scheduled".into(), enabled: true, ..Default::default()
            },
            CronJobItem {
                id: "job_4".into(), name: "只有 id 没有名字".into(), schedule: "0 8 * * *".into(), prompt: "只有 id 没有名字".into(),
                paused: true, last_run_at: None,
                state: "paused".into(), enabled: false, ..Default::default()
            },
        ]);
        // 没有名字、也没有指令的任务
        let unnamed = parse_jobs(&json!({ "data": [ { "id": "x", "schedule": "0 0 * * *" } ] }));
        assert_eq!(unnamed[0].name, "x");
        assert!(parse_jobs(&json!({ "jobs": [] })).is_empty());
        assert!(parse_jobs(&Value::Null).is_empty());
    }

    #[test]
    fn timestamps_and_titles_are_normalised() {
        assert_eq!(to_epoch_ms(&json!(1798290091.829)), 1798290091829);
        assert_eq!(to_epoch_ms(&json!(1798290091)), 1798290091000);
        assert_eq!(to_epoch_ms(&json!(1798290091829u64)), 1798290091829);
        assert_eq!(to_epoch_ms(&json!("1798290091.5")), 1798290091500);
        assert_eq!(to_epoch_ms(&json!(0)), 0);
        assert_eq!(to_epoch_ms(&json!(-5)), 0);
        assert_eq!(to_epoch_ms(&json!(null)), 0);
        assert_eq!(to_epoch_ms(&json!("soon")), 0);

        assert_eq!(clip("  短标题  ", 36), "短标题");
        // 按字符而不是字节截断，不会切坏中文
        let long = "很长的标题".repeat(20);
        let clipped = clip(&long, 36);
        assert_eq!(clipped.chars().count(), 37);
        assert!(clipped.ends_with('…'));
        assert_eq!(clip(&long, 36).chars().rev().skip(1).collect::<String>().chars().count(), 36);
    }

    #[test]
    fn serialised_shapes_match_frontend_types() {
        let catalog = WorkspaceCatalog {
            runtime_model: None, runtime_provider: None,
            skills: vec![SkillSummary { name: "s".into(), description: "d".into(), category: "general".into() }],
            models: vec![ModelOption { supports_reasoning: Some(false), reasoning_efforts: None, id: "m".into(), label: "M".into(), provider: None }],
            remote_sessions: vec![RemoteSessionSummary {
                id: "sess".into(), title: "t".into(), source: "cli".into(), model: Some("gpt".into()),
                archived: false, message_count: 3, updated_at_ms: 1700000000000,
            }],
        };
        assert_eq!(
            serde_json::to_value(&catalog).unwrap(),
            json!({
                "skills": [{ "name": "s", "description": "d", "category": "general" }],
                "models": [{ "id": "m", "label": "M", "provider": null, "supportsReasoning": false }],
                "remoteSessions": [{ "id": "sess", "title": "t", "source": "cli", "model": "gpt", "messageCount": 3, "updatedAtMs": 1700000000000u64 }]
            })
        );
        assert_eq!(
            serde_json::to_value(&CronJobItem {
                id: "j".into(), name: "n".into(), schedule: "0 9 * * *".into(), prompt: "p".into(), paused: true, last_run_at: None, state: "paused".into(), ..Default::default()
            })
            .unwrap(),
            json!({ "id": "j", "name": "n", "schedule": "0 9 * * *", "prompt": "p", "paused": true, "lastRunAt": null, "state":"paused","enabled":false, "lastStatus":null,"lastError":null,"lastDeliveryError":null,"lastFireError":null,"nextRunAt":null,"deliver":null,"timezone":null })
        );
        assert_eq!(
            serde_json::to_value(RemoteMessageItem {
                display: Default::default(),
                id: "1".into(), role: "user".into(), content: "c".into(), steer: false, created_at_ms: 5,
            })
            .unwrap(),
            json!({ "id": "1", "role": "user", "content": "c", "createdAtMs": 5 })
        );
    }

    // ---------- 端到端：真实 HTTP ----------

    #[tokio::test]
    async fn catalog_degrades_per_endpoint_without_failing_the_others() {
        let table: &[(&str, &str, u16, &str)] = &[
            ("GET", "/v1/skills", 404, "{\"error\":\"not found\"}"),
            ("GET", "/api/model/options", 500, "boom"),
            ("GET", "/v1/models", 200, "{\"data\":[{\"id\":\"hermes-agent\"}]}"),
            ("GET", "/api/sessions", 405, ""),
        ];
        let (base_url, _) = spawn_mock(move |method, path, _, _| {
            for (want_method, want_path, status, body) in table {
                if method == *want_method && path.starts_with(want_path) {
                    return json_reply(*status, body);
                }
            }
            json_reply(404, "{\"error\":\"not found\"}")
        })
        .await;
        let catalog = fetch_catalog(&Client::new(), &profile(&base_url), true).await;
        // 技能和会话的接口不存在：空列表；模型目录退回 /v1/models
        assert!(catalog.skills.is_empty());
        assert!(catalog.remote_sessions.is_empty());
        assert_eq!(catalog.models[0].id, "hermes-agent");
    }

    #[tokio::test]
    async fn catalog_is_fetched_in_parallel_with_authorisation() {
        let (base_url, log) = spawn_mock(|method, path, authorized, _| {
            assert!(authorized, "{method} {path} 缺少鉴权头");
            match (method, path) {
                ("GET", "/v1/skills") => json_reply(200, "{\"object\":\"list\",\"data\":[{\"name\":\"pdf\",\"category\":null}]}"),
                ("GET", "/api/model/options") => json_reply(200, "{\"providers\":[{\"slug\":\"zai\",\"models\":[\"glm-5.2\"]}]}"),
                ("GET", "/api/sessions?limit=30") => json_reply(200, "{\"data\":[{\"id\":\"s1\",\"source\":\"cli\",\"title\":\"t\",\"message_count\":2,\"last_active\":1798290000.0}]}"),
                _ => json_reply(404, "{}"),
            }
        })
        .await;
        let catalog = fetch_catalog(&Client::new(), &profile(&base_url), true).await;
        assert_eq!(catalog.skills, vec![SkillSummary { name: "pdf".into(), description: String::new(), category: "general".into() }]);
        assert_eq!(catalog.models, vec![ModelOption { supports_reasoning: Some(false), reasoning_efforts: None, id: "glm-5.2".into(), label: "glm-5.2".into(), provider: Some("zai".into()) }]);
        assert_eq!(catalog.remote_sessions.len(), 1);
        assert_eq!(catalog.remote_sessions[0].updated_at_ms, 1798290000000);
        let mut targets = targets(&log);
        targets.sort();
        assert_eq!(targets, vec![
            "GET /api/model/options".to_string(),
            "GET /api/sessions?limit=30".to_string(),
            "GET /v1/skills".to_string(),
        ]);
        // 三份目录各请求一次
        assert_eq!(log.lock().unwrap().len(), 3);
    }

    #[tokio::test]
    async fn unreachable_node_yields_an_empty_catalog() {
        let closed = crate::test_support::unique_port();
        let catalog = fetch_catalog(&Client::new(), &profile(&format!("http://127.0.0.1:{closed}")), true).await;
        assert_eq!(catalog.skills.len() + catalog.models.len() + catalog.remote_sessions.len(), 0);
    }

    #[tokio::test]
    async fn session_browser_uses_scoped_authorized_pages_and_explicit_creation() {
        let (url, log) = spawn_mock(|method, path, authorized, body| {
            assert!(authorized);
            match (method, path) {
                ("GET", "/p/coder/api/sessions?limit=200&offset=0") => json_reply(200,
                    r#"{"limit":2,"offset":0,"has_more":true,"data":[{"id":"desktop","source":"desktop"},{"id":"job","source":"oneshot","archived":true},{"id":"pin","pinned":true}]}"#),
                ("GET", "/p/coder/api/sessions?limit=200&offset=2") => json_reply(200,
                    r#"{"limit":2,"offset":2,"has_more":false,"data":[{"id":"hidden","hidden":1},{"id":"child","is_internal_child":true},{"id":"cli","source":"cli"}]}"#),
                ("POST", "/p/coder/api/sessions") => {
                    assert_eq!(serde_json::from_slice::<Value>(body).unwrap(), json!({"source":"api_server"}));
                    json_reply(201, r#"{"session":{"id":"new"}}"#)
                }
                ("GET", "/p/coder/api/sessions/cli/messages") => json_reply(200,
                    r#"{"data":[{"role":"assistant","content":"last"}],"pagination":{"has_more":true,"next_cursor":"a/b"}}"#),
                ("GET", "/p/coder/api/sessions/cli/messages?before_cursor=a%2Fb") => json_reply(200,
                    r#"{"data":[{"role":"user","display_kind":"steer","content":"first"}]}"#),
                _ => json_reply(404, "{}"),
            }
        }).await;
        let client = Client::new();
        let scoped = profile(&format!("{url}/p/coder"));
        let first = session_page(&client, &scoped, 0).await.unwrap();
        assert_eq!(first.next_offset, Some(2));
        assert_eq!(first.sessions.len(), 3);
        assert!(first.sessions[1].archived);
        let last = session_page(&client, &scoped, 2).await.unwrap();
        assert_eq!(last.next_offset, None);
        assert_eq!(last.sessions.len(), 1);
        let messages = fetch_session_messages(&client, &scoped, "cli").await.unwrap();
        assert!(messages[0].steer);
        assert_eq!(messages[1].content, "last");
        assert!(log.lock().unwrap().iter().all(|item| item.0 == "GET"));
        assert_eq!(create_session(&client, &scoped).await.unwrap(), "new");
    }

    #[tokio::test]
    async fn http_history_never_guesses_a_producer_from_user_text_or_display_kind() {
        let (url, _) = spawn_mock(|_, path, _, _| {
            assert_eq!(path, "/api/sessions/cli/messages");
            json_reply(200, r#"{"data":[
                {"role":"user","id":80,"display_kind":"internal_notification","content":"⚠️ same"},
                {"role":"user","id":81,"content":"⚠️ same"},
                {"role":"user","id":82,"display_kind":"hidden","content":"hidden"},
                {"role":"user","id":83,"display_kind":"steer","content":"more"}
            ]}"#)
        }).await;
        let rows = fetch_session_messages(&Client::new(), &profile(&url), "cli").await.unwrap();
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0].display.presentation.as_deref(), Some("notice"));
        assert_eq!(rows[0].display.remote_row_id.as_deref(), Some("80"));
        assert_eq!(rows[0].display.producer, None);
        assert_eq!(rows[0].display.notification_category, None);
        assert_eq!(rows[1].display.presentation, None);
        assert!(rows[2].steer);
    }

    #[tokio::test]
    async fn session_errors_do_not_retry_on_the_base_node() {
        for status in [401, 404, 500, 200] {
            let (url, log) = spawn_mock(move |_, _, _, _| json_reply(status, "{}")).await;
            let scoped = profile(&format!("{url}/p/coder"));
            assert!(session_page(&Client::new(), &scoped, 0).await.is_err());
            assert!(create_session(&Client::new(), &scoped).await.is_err());
            assert!(fetch_session_messages(&Client::new(), &scoped, "test").await.is_err());
            let calls = log.lock().unwrap();
            assert_eq!(calls.len(), 3);
            assert!(calls.iter().all(|c| c.1.starts_with("/p/coder/")));
        }
    }

    #[tokio::test]
    async fn session_messages_are_requested_with_an_encoded_path() {
        let (base_url, log) = spawn_mock(|_, path, authorized, _| {
            assert!(authorized);
            if path == "/api/sessions/abc%2Fx/messages" {
                json_reply(200, "{\"data\":[{\"id\":1,\"role\":\"user\",\"content\":\"hi\",\"timestamp\":10.0}]}")
            } else {
                json_reply(404, "{}")
            }
        })
        .await;
        let messages = fetch_session_messages(&Client::new(), &profile(&base_url), "abc/x").await;
        assert_eq!(
            messages.unwrap(),
            vec![RemoteMessageItem { display: MessageDisplay { remote_row_id: Some("1".into()), ..Default::default() }, id: "1".into(), role: "user".into(), content: "hi".into(), steer: false, created_at_ms: 10000 }]
        );
        assert_eq!(log.lock().unwrap()[0].1, "/api/sessions/abc%2Fx/messages");

        // 接口不存在 / 会话不存在 / 其他错误
        for (status, expected) in [
            (404u16, "会话不存在或服务端不支持读取会话历史"),
            (403, "API Key 认证失败 (403)"),
            (500, "Hermes 返回 HTTP 500: boom"),
        ] {
            let (base_url, _) = spawn_mock(move |_, _, _, _| json_reply(status, "boom")).await;
            assert_eq!(
                fetch_session_messages(&Client::new(), &profile(&base_url), "s").await,
                Err(expected.to_string())
            );
        }
    }

    #[tokio::test]
    async fn fork_returns_new_session_id_or_none_when_unsupported() {
        // Hermes v1.1.1：新会话在 session 对象里
        let (base_url, log) = spawn_mock(|method, path, _, body| {
            assert_eq!(method, "POST");
            assert_eq!(path, "/api/sessions/src%201/fork");
            assert_eq!(serde_json::from_slice::<Value>(body).unwrap(), json!({ "title": "修一下登录 分支" }));
            json_reply(201, "{\"object\":\"hermes.session\",\"session\":{\"id\":\"fork_9\",\"parent_session_id\":\"src 1\"}}")
        })
        .await;
        assert_eq!(
            fork_session(&Client::new(), &profile(&base_url), "src 1", Some("修一下登录 分支")).await,
            Ok(Some("fork_9".to_string()))
        );
        drop(log);

        // 顶层直接给 session_id / id 的版本
        let (base_url, _) = spawn_mock(|_, _, _, _| json_reply(200, "{\"session_id\":\"fork_top\"}")).await;
        assert_eq!(fork_session(&Client::new(), &profile(&base_url), "s", None).await, Ok(Some("fork_top".to_string())));

        // 没有这个接口：None，由前端本地兜底
        for status in [404u16, 405, 501] {
            let (base_url, _) = spawn_mock(move |_, _, _, _| json_reply(status, "")).await;
            assert_eq!(fork_session(&Client::new(), &profile(&base_url), "s", None).await, Ok(None), "{status}");
        }

        // 其他失败原样报出
        let (base_url, _) = spawn_mock(|_, _, _, _| json_reply(409, "{\"error\":\"session is busy\"}")).await;
        assert_eq!(
            fork_session(&Client::new(), &profile(&base_url), "s", None).await,
            Err("Hermes 返回 HTTP 409: session is busy".to_string())
        );
    }

    #[tokio::test]
    async fn bot_chat_binds_to_the_hidden_session_titled_bot_chat() {
        // 官方把永久 Bot Chat 设为隐藏：查找要带标题过滤和 include_hidden（实测 v1.1.1 的接口）
        let (base_url, log) = spawn_mock(|method, path, authorized, _| {
            assert!(authorized);
            assert_eq!(method, "GET");
            assert_eq!(path, "/api/sessions?limit=200&title=Bot%20Chat&include_hidden=1");
            json_reply(200, "{\"object\":\"list\",\"data\":[{\"id\":\"other\",\"title\":\"Bot Chat 备份\"},{\"id\":\"botchat_7\",\"title\":\" Bot Chat \"}]}")
        })
        .await;
        assert_eq!(ensure_bot_chat(&Client::new(), &profile(&base_url), None).await, Ok("botchat_7".to_string()));
        // 已经有了就不再发创建请求
        assert_eq!(log.lock().unwrap().len(), 1);

        // 没有：只带标题去建，id 从 session 对象里取
        let (base_url, log) = spawn_mock(|method, path, _, body| {
            match (method, path) {
                ("GET", "/api/sessions?limit=200&title=Bot%20Chat&include_hidden=1") => {
                    json_reply(200, "{\"object\":\"list\",\"data\":[{\"id\":\"n1\",\"title\":\"新对话\"}]}")
                }
                ("POST", "/api/sessions") => {
                    assert_eq!(serde_json::from_slice::<Value>(body).unwrap(), json!({ "title": "Bot Chat" }));
                    json_reply(201, "{\"object\":\"hermes.session\",\"session\":{\"id\":\"api_1\",\"title\":\"Bot Chat\"}}")
                }
                other => panic!("不该有这个请求: {other:?}"),
            }
        })
        .await;
        assert_eq!(ensure_bot_chat(&Client::new(), &profile(&base_url), None).await, Ok("api_1".to_string()));
        assert_eq!(log.lock().unwrap().len(), 2);

        // 个别版本把新会话的 id 直接放在顶层
        let (base_url, _) = spawn_mock(|method, _, _, _| match method {
            "GET" => json_reply(200, "{\"data\":[]}"),
            _ => json_reply(201, "{\"session_id\":\"top_1\"}"),
        })
        .await;
        assert_eq!(ensure_bot_chat(&Client::new(), &profile(&base_url), None).await, Ok("top_1".to_string()));

        // 分身作用域下网关没开多路复用：按铁律 16 给出开启指引，不去创建
        let (base_url, log) = spawn_mock(|_, _, _, _| {
            json_reply(404, "{\"error\":\"Unknown or unconfigured profile\",\"code\":\"profile_unknown\"}")
        })
        .await;
        let mut scoped = profile(&base_url);
        scoped.base_url.push_str("/p/coder");
        let err = ensure_bot_chat(&Client::new(), &scoped, Some("coder")).await.unwrap_err();
        assert!(err.contains("网关未启用多路复用（/p/coder 返回 404）"), "{err}");
        assert_eq!(log.lock().unwrap().len(), 1);

        // 节点自己没有会话接口
        let (base_url, _) = spawn_mock(|_, _, _, _| json_reply(404, "Not Found")).await;
        let err = ensure_bot_chat(&Client::new(), &profile(&base_url), None).await.unwrap_err();
        assert!(err.contains("没有会话接口"), "{err}");

        // 创建被拒、或者没带回 id：原因原样报出
        let (base_url, _) = spawn_mock(|method, _, _, _| match method {
            "GET" => json_reply(200, "{\"data\":[]}"),
            _ => json_reply(409, "{\"error\":\"title already taken\"}"),
        })
        .await;
        assert_eq!(
            ensure_bot_chat(&Client::new(), &profile(&base_url), None).await,
            Err("Hermes 返回 HTTP 409: title already taken".to_string())
        );
        let (base_url, _) = spawn_mock(|method, _, _, _| match method {
            "GET" => json_reply(200, "{\"data\":[]}"),
            _ => json_reply(201, "{}"),
        })
        .await;
        assert_eq!(
            ensure_bot_chat(&Client::new(), &profile(&base_url), None).await,
            Err("服务端没有返回会话 id".to_string())
        );
    }

    #[tokio::test]
    async fn deleting_a_missing_session_counts_as_deleted() {
        for status in [200u16, 204, 404] {
            let (base_url, _) = spawn_mock(move |method, path, _, _| {
                assert_eq!((method, path), ("DELETE", "/api/sessions/gone"));
                json_reply(status, "")
            })
            .await;
            assert_eq!(delete_remote_session(&Client::new(), &profile(&base_url), "gone").await, Ok(()), "{status}");
        }
        let (base_url, _) = spawn_mock(|_, _, _, _| json_reply(409, "{\"error\":\"session_active_turn\"}")).await;
        assert_eq!(
            delete_remote_session(&Client::new(), &profile(&base_url), "busy").await,
            Err("Hermes 返回 HTTP 409: session_active_turn".to_string())
        );
    }

    #[tokio::test]
    async fn job_list_includes_paused_jobs_and_reports_a_missing_endpoint() {
        // 不带 include_disabled 时服务端不返回暂停的任务
        let (base_url, log) = spawn_mock(|_, path, _, _| {
            if path.starts_with("/api/jobs?include_disabled=true") {
                json_reply(200, "{\"jobs\":[{\"id\":\"a\",\"name\":\"日报\",\"schedule\":\"0 9 * * *\",\"prompt\":\"p\",\"enabled\":false}]}")
            } else {
                json_reply(200, "{\"jobs\":[]}")
            }
        })
        .await;
        let jobs = list_cron_jobs(&Client::new(), &profile(&base_url)).await;
        assert_eq!(jobs.unwrap()[0].paused, true);
        assert_eq!(log.lock().unwrap()[0].1, "/api/jobs?include_disabled=true");

        // 接口不存在：明确说节点没有启用，不能当成"暂无任务"
        let (base_url, _) = spawn_mock(|_, _, _, _| json_reply(404, "")).await;
        assert_eq!(
            list_cron_jobs(&Client::new(), &profile(&base_url)).await,
            Err("当前节点没有启用定时任务接口".to_string())
        );
        // 鉴权失败和服务端出错：带上状态码报出来
        for status in [401u16, 500] {
            let (base_url, _) = spawn_mock(move |_, _, _, _| json_reply(status, "")).await;
            let err = list_cron_jobs(&Client::new(), &profile(&base_url)).await.unwrap_err();
            assert!(err.contains(&status.to_string()), "{status}: {err}");
        }
    }

    #[tokio::test]
    async fn creating_and_controlling_jobs_hit_the_right_routes() {
        let (base_url, log) = spawn_mock(|method, path, authorized, _| {
            assert!(authorized, "{method} {path}");
            match (method, path) {
                ("POST", "/api/jobs") => json_reply(200, "{\"job\":{\"id\":\"new_1\"}}"),
                ("POST", "/api/jobs/new_1/run") => json_reply(200, "{\"job\":{\"id\":\"new_1\"}}"),
                ("POST", "/api/jobs/new_1/pause") => json_reply(200, r#"{"job":{"id":"new_1"}}"#),
                ("POST", "/api/jobs/new_1/resume") => json_reply(200, r#"{"job":{"id":"new_1"}}"#),
                ("DELETE", "/api/jobs/new_1") => json_reply(200, "{\"ok\":true}"),
                _ => json_reply(404, "{}"),
            }
        })
        .await;
        let client = Client::new();
        let node = profile(&base_url);

        create_cron_job(&client, &node, " 巡检 ".into(), " */30 * * * * ".into(), " 检查服务 ".into(), None)
            .await
            .unwrap();
        assert_eq!(
            serde_json::from_slice::<Value>(&log.lock().unwrap()[0].3).unwrap(),
            json!({ "name": "巡检", "schedule": "*/30 * * * *", "prompt": "检查服务" })
        );
        for action in ["run", "pause", "resume", "delete"] {
            control_cron_job(&client, &node, "new_1", action).await.unwrap();
        }
        let targets: Vec<String> = log
            .lock()
            .unwrap()
            .iter()
            .map(|(method, path, _, _)| format!("{method} {path}"))
            .collect();
        assert_eq!(targets, vec![
            "POST /api/jobs".to_string(),
            "POST /api/jobs/new_1/run".to_string(),
            "POST /api/jobs/new_1/pause".to_string(),
            "POST /api/jobs/new_1/resume".to_string(),
            "DELETE /api/jobs/new_1".to_string(),
        ]);

        // 不认识的 action 在发请求之前就拒绝
        assert_eq!(
            control_cron_job(&client, &node, "new_1", "explode").await,
            Err("不支持的任务操作: explode".to_string())
        );
        // 名称或表达式为空
        assert_eq!(
            create_cron_job(&client, &node, "  ".into(), "0 9 * * *".into(), "p".into(), None).await,
            Err("任务名称和 Cron 表达式都不能为空".to_string())
        );
        assert_eq!(
            create_cron_job(&client, &node, "n".into(), "  ".into(), "p".into(), None).await,
            Err("任务名称和 Cron 表达式都不能为空".to_string())
        );
    }

    #[tokio::test]
    async fn job_operations_report_unsupported_servers_and_server_errors() {
        let client = Client::new();

        // 服务端没有定时任务模块（v1.1.1 在 cron 不可用时回 501）
        let (base_url, _) = spawn_mock(|_, _, _, _| json_reply(501, "{\"error\":\"Cron module not available\"}")).await;
        let node = profile(&base_url);
        assert_eq!(
            create_cron_job(&client, &node, "n".into(), "0 9 * * *".into(), "p".into(), None).await,
            Err("当前服务端版本不支持管理定时任务".to_string())
        );
        for action in ["run", "pause", "resume"] {
            assert_eq!(
                control_cron_job(&client, &node, "j", action).await,
                Err("当前服务端版本不支持管理定时任务".to_string())
            );
        }
        // 整个接口都没有（501）时删除也报不支持
        assert_eq!(
            control_cron_job(&client, &node, "j", "delete").await,
            Err("当前服务端版本不支持管理定时任务".to_string())
        );
        // 任务已经不在了：删除照样算成功
        let (base_url, _) = spawn_mock(|_, _, _, _| json_reply(404, "{\"error\":\"Job not found\"}")).await;
        let node = profile(&base_url);
        assert_eq!(control_cron_job(&client, &node, "gone", "delete").await, Ok(()));
        // 其他操作遇到 404 仍然是"不支持"
        assert_eq!(
            control_cron_job(&client, &node, "gone", "run").await,
            Err("当前服务端版本不支持管理定时任务".to_string())
        );

        // 服务端拒绝了这个值（表达式不合法等）
        let (base_url, _) = spawn_mock(|_, _, _, _| json_reply(400, "{\"error\":\"Invalid cron expression\"}")).await;
        let node = profile(&base_url);
        assert_eq!(
            create_cron_job(&client, &node, "n".into(), "every day".into(), "p".into(), None).await,
            Err("cron_http_400".to_string())
        );
        assert_eq!(
            control_cron_job(&client, &node, "ghost", "run").await,
            Err("cron_http_400".to_string())
        );

        // 没有服务在听
        let closed = crate::test_support::unique_port();
        let err = create_cron_job(&client, &profile(&format!("http://127.0.0.1:{closed}")), "n".into(), "0 9 * * *".into(), "p".into(), None)
            .await
            .unwrap_err();
        assert!(err.starts_with("请求 /api/jobs 失败: 无法连接"), "{err}");
    }

    #[tokio::test]
    async fn session_page_preserves_failures_and_counts_unfiltered_rows() {
        for (code, bot, expected) in [
            (401, Some("coder"), "unauthorized"), (403, None, "unauthorized"),
            (404, Some("coder"), "unrouted"), (405, Some("coder"), "unrouted"),
            (404, None, "unsupported"), (405, None, "unsupported"), (501, None, "unsupported"),
            (503, None, "error"), (200, None, "error"),
        ] {
            let (base, log) = spawn_mock(move |_, _, _, _| json_reply(code, "secret")).await;
            let scoped = profile(&base).scoped_to_bot(bot).unwrap();
            let page = fetch_sessions_page(&Client::new(), &scoped, bot, 50, 0).await;
            assert_eq!(page.status, expected);
            assert!(!page.error.unwrap().contains("secret"));
            assert_eq!(log.lock().unwrap().len(), 1);
        }
        for key in ["sessions", "items", "data"] {
            let (base, _) = spawn_mock(move |_, path, auth, _| {
                assert!(auth);
                assert_eq!(path, "/p/coder/api/sessions?limit=3&offset=6");
                json_reply(200, &json!({key: [
                    {"id":"internal","source":"subagent"}, {"id":"tmp","source":"oneshot"},
                    {"id":"visible","message_count":1}
                ]}).to_string())
            }).await;
            let mut node = profile(&base);
            node.api_key = "wrong".into();
            node.bot_keys.insert("coder".into(), "test-key".into());
            let scoped = node.scoped_to_bot(Some("coder")).unwrap();
            let page = fetch_sessions_page(&Client::new(), &scoped, Some("coder"), 3, 6).await;
            assert_eq!(page.status, "ok");
            assert_eq!(page.sessions.len(), 1);
            assert!(page.has_more);
            assert_eq!(page.next_offset, 9);
        }
    }

    #[tokio::test]
    async fn bot_chat_selects_latest_without_creating_on_ambiguous_replies() {
        for key in ["sessions", "items", "data"] {
            let (base, log) = spawn_mock(move |_, _, _, _| json_reply(200, &json!({key: [
                {"title":"Bot Chat","id":"old","last_active":1},
                {"title":" Bot Chat ","session_id":"latest","updated_at":9},
                {"title":"Bot Chat","id":"mid","last_active":3}
            ]}).to_string())).await;
            assert_eq!(ensure_bot_chat(&Client::new(), &profile(&base), None).await.unwrap(), "latest");
            assert_eq!(log.lock().unwrap().len(), 1);
        }
        for body in ["{}", "invalid", r#"{"items":[{"title":"Bot Chat"}]}"#] {
            let (base, log) = spawn_mock(move |_, _, _, _| json_reply(200, body)).await;
            assert!(ensure_bot_chat(&Client::new(), &profile(&base), None).await.is_err());
            assert_eq!(log.lock().unwrap().len(), 1);
        }
    }

    #[tokio::test]
    async fn session_page_prefers_server_has_more_boolean_over_pinned_row_count() {
        // 服务端在窗口外额外补入置顶项使总条数达到 limit，但显式声明 has_more: false 时不展示无效翻页
        let (base, _) = spawn_mock(move |_, _, _, _| {
            json_reply(
                200,
                &json!({
                    "sessions": [
                        {"id": "pinned", "message_count": 1},
                        {"id": "s1", "message_count": 1},
                        {"id": "s2", "message_count": 1}
                    ],
                    "has_more": false
                })
                .to_string(),
            )
        })
        .await;
        let page = fetch_sessions_page(&Client::new(), &profile(&base), None, 3, 0).await;
        assert_eq!(page.status, "ok");
        assert_eq!(page.sessions.len(), 3);
        assert!(!page.has_more);
    }
}
