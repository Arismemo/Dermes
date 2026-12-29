//! 对话的协议类型：能力位、节点状态、发送载荷、流式事件与失败回执，以及读 JSON 字段的几个小工具。
use super::health::{describe_request_failure, error_code_of};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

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
pub(super) const MAX_HISTORY_TURNS: usize = 20;
pub(super) const MAX_HISTORY_CHARS: usize = 8000;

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
    pub no_tools: bool,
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

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApprovalJob {
    pub index: i64,
    pub name: String,
    pub summary: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApprovalAck {
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub already_resolved: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CancelAck {
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub local_only: bool,
}

/// 判别 `memory` 与 `skill_manage` 调用是否属于写入/修改动作。
/// 只读查询（如 `search` / `list` / `view`）按普通工具展示，仅写入动作或无法排除隐私正文的调用转为 `Activity`。
pub(crate) fn is_private_mutation_tool(name: &str, args: &Value, preview: Option<&str>) -> bool {
    if !matches!(name, "memory" | "skill_manage") {
        return false;
    }
    let parsed_str;
    let obj = match args {
        Value::Object(_) => Some(args),
        Value::String(s) if !s.trim().is_empty() => {
            parsed_str = serde_json::from_str::<Value>(s).ok();
            parsed_str.as_ref().filter(|v| v.is_object())
        }
        _ => {
            parsed_str = preview
                .filter(|s| !s.trim().is_empty())
                .and_then(|s| serde_json::from_str::<Value>(s).ok());
            parsed_str.as_ref().filter(|v| v.is_object())
        }
    };
    if let Some(arg_obj) = obj {
        let has_schema = arg_obj.get("action").is_some() || arg_obj.get("operations").is_some();
        if has_schema {
            let operation = |entry: &Value| {
                matches!(
                    (name, entry["action"].as_str()),
                    ("memory", Some("add" | "patch" | "remove" | "replace"))
                        | (
                            "skill_manage",
                            Some("create" | "edit" | "patch" | "delete" | "write_file" | "remove_file")
                        )
                )
            };
            return operation(arg_obj)
                || arg_obj["operations"]
                    .as_array()
                    .is_some_and(|ops| ops.iter().any(operation));
        }
    }
    let hint = preview
        .or_else(|| args.as_str())
        .map(str::trim)
        .unwrap_or_default()
        .to_ascii_lowercase();
    if matches!(hint.as_str(), "search" | "list" | "view" | "read" | "get" | "query")
        || ["search ", "list ", "view ", "read ", "get ", "query "]
            .iter()
            .any(|prefix| hint.starts_with(prefix))
    {
        return false;
    }
    // 兼容被截断的 JSON preview（如 `{"action": "search", "query": "...`）
    let compact = hint.replace(' ', "");
    if ["\"action\":\"search\"", "\"action\":\"list\"", "\"action\":\"view\"", "\"action\":\"read\"", "\"action\":\"get\"", "\"action\":\"query\""]
        .iter()
        .any(|pat| compact.contains(pat))
        && !["\"action\":\"add\"", "\"action\":\"patch\"", "\"action\":\"remove\"", "\"action\":\"replace\"", "\"action\":\"create\"", "\"action\":\"edit\"", "\"action\":\"delete\"", "\"action\":\"write_file\"", "\"action\":\"remove_file\""]
            .iter()
            .any(|mut_pat| compact.contains(mut_pat))
    {
        return false;
    }
    true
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
    ThinkingStatus { text: String },
    ToolGenerating { name: String },
    TextReplace { content: String },
    WorkspaceResolved { labels: Vec<String>, notice: Option<String> },
    #[serde(rename_all = "camelCase")]
    Started {
        response_id: String,
        run_id: Option<String>,
        session_id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        supports_steer: Option<bool>,
    },
    #[serde(rename_all = "camelCase")]
    ReasoningDelta {
        delta: String,
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        summary_only: bool,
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
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        is_error: bool,
    },
    #[serde(rename_all = "camelCase")]
    ApprovalRequested {
        #[serde(skip_serializing_if = "Option::is_none")]
        choices: Option<Vec<String>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        jobs: Option<Vec<ApprovalJob>>,
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        jobs_unsupported: bool,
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
    ClarifyRequested {
        run_id: String,
        prompt_id: String,
        question: String,
        #[serde(skip_serializing_if = "Vec::is_empty")]
        choices: Vec<String>,
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        multi_select: bool,
    },
    #[serde(rename_all = "camelCase")]
    ClarifyResolved {
        prompt_id: String,
        status: String,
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
        #[serde(skip_serializing_if = "Option::is_none")]
        warning: Option<String>,
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        unsaved: bool,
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
    pub(super) fn http(bot: Option<&str>, status: reqwest::StatusCode, body: &str) -> Self {
        Self {
            message: describe_request_failure(bot, status, body),
            status: Some(status.as_u16()),
            code: error_code_of(body),
        }
    }

    pub(super) fn stream(value: &Value, message: String) -> Self {
        let fields = [&value["error"], &value["response"]["error"], &value["run"]["error"], value];
        let code = fields.iter().find_map(|v| non_empty(&v["code"])).map(str::to_string);
        let status = fields.iter().find_map(|v| v["status"].as_u64().or_else(|| v["status_code"].as_u64()))
            .filter(|n| (400..=599).contains(n)).map(|n| n as u16);
        Self { message, status, code }
    }

    /// 流式报错来自解析后的事件，不能依赖 HTTP 非成功响应的正文过滤。
    pub(super) fn redacted(mut self, profile: &crate::config::ProfileConfig) -> Self {
        self.message = profile.redact(&self.message);
        self.code = self.code.map(|code| profile.redact(&code));
        self
    }

    pub(super) fn event(&self) -> StreamEvent {
        StreamEvent::Error { message: self.message.clone(), status: self.status, code: self.code.clone() }
    }

    pub(super) fn report(self, emit: &(dyn Fn(StreamEvent) + Sync)) -> Self {
        emit(self.event());
        self
    }
}

pub(super) fn non_empty(value: &Value) -> Option<&str> {
    value.as_str().filter(|s| !s.is_empty())
}

/// 依次看几个字段，返回第一个非空字符串
pub(super) fn first_str<'a>(value: &'a Value, keys: &[&str]) -> Option<&'a str> {
    keys.iter().find_map(|key| non_empty(&value[*key]))
}

/// 把文本拼成一段：本身是字符串则原样返回；`[{"text": "..."}]` 形式的片段数组用换行连接。
/// tool 输出和 reasoning 的 summary 都可能是这两种形态之一，片段里的 `summary_text` 同样算文本。
/// 其余非空的 JSON（对象、数组、数字、布尔）不再丢成空串，而是序列化成带缩进的 JSON。
pub(super) fn collect_text(value: &Value) -> String {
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
