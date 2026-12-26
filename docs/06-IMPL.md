# **HermesLite 06：v0.2.1 纠错与 v0.3 详细实施文档（GLM-5.4 专版）**

**给 GLM-5.4 的最高执行准则**：

1. 本实施文档直接对应《04-审查与设计文档》和《05-任务规划文档》，在现有 v0.2 代码库上升级至 `v0.3.0`。  
2. **零新增 npm / Cargo 第三方重依赖**：前端仅使用已安装的 React 18、Tailwind v4、`@tauri-apps/api`、`lucide-react`、`react-markdown`；Rust 仅使用 `Cargo.toml` 已有的 `tauri`、`reqwest`、`eventsource-stream`、`tokio`、`serde`、`serde_json`、`toml`、`dirs`、`url`。  
3. 第三部分给出的 **前端 TypeScript/React 文件均为 100% 完整生产源码**，请逐字原样落盘覆盖或新建，严禁自行删减字段或改动组件接口！

# **第一部分：Rust 后端修复与 v0.3 扩展实施规范（精确到结构体与算法）**

## **1.1 `src-tauri/src/config.rs` 修正点（修复 BUG-08 & 铁律 14）**

保持现有结构体与 `0o600` 权限写入逻辑不变，仅替换 `normalize_base_url` 以彻底处理连续斜杠并保留 `/p/<agent>` 多代理前缀：

```
/// 循环剥离末尾 `/` 与末尾 `/v1`，保留 `/p/coder` 等多代理路由前缀。
fn normalize_base_url(raw: &str) -> String {
    let mut s = raw.trim();
    loop {
        if let Some(stripped) = s.strip_suffix('/') {
            s = stripped;
        } else if let Some(stripped) = s.strip_suffix("/v1") {
            // 仅当 /v1 后面已经没有其他字符（不是 /v1beta）时剥离
            s = stripped;
        } else {
            break;
        }
    }
    s.to_string()
}
```

## **1.2 `src-tauri/src/tunnel.rs` 修正点（修复 BUG-05b：引号分词、`~/` 展开与 Homebrew PATH）**

将原有的 `ssh_args` 与 `spawn_ssh` 替换为以下支持引号、家目录展开和 GUI `PATH` 补齐的实现：

```
/// 解析 ssh_cmd：支持单双引号包裹路径，自动将 `~/` 展开为真实家目录，并将稳定性参数置于目标主机之前。
fn parse_ssh_args(ssh_cmd: &str) -> Vec<String> {
    let mut raw_tokens = Vec::new();
    let mut current = String::new();
    let mut in_single = false;
    let mut in_double = false;

    for ch in ssh_cmd.chars() {
        match ch {
            '\'' if !in_double => in_single = !in_single,
            '"' if !in_single => in_double = !in_double,
            c if c.is_whitespace() && !in_single && !in_double => {
                if !current.is_empty() {
                    raw_tokens.push(std::mem::take(&mut current));
                }
            }
            c => current.push(c),
        }
    }
    if !current.is_empty() {
        raw_tokens.push(current);
    }

    let home = dirs::home_dir().unwrap_or_else(|| std::path::PathBuf::from("."));
    let expand_tilde = |tok: String| -> String {
        if let Some(rest) = tok.strip_prefix("~/") {
            home.join(rest).to_string_lossy().to_string()
        } else if tok == "~" {
            home.to_string_lossy().to_string()
        } else {
            tok
        }
    };

    let mut iter = raw_tokens.into_iter().map(expand_tilde);
    let mut out: Vec<String> = SSH_STABILITY_ARGS.iter().map(|s| (*s).to_string()).collect();

    match iter.next() {
        Some(first) if first == "ssh" => {
            out.extend(iter);
        }
        Some(first) => {
            // 用户省略了开头的 "ssh"，保留稳定性选项在最前，再接全部用户参数
            out.push(first);
            out.extend(iter);
        }
        None => {}
    }
    out
}

fn spawn_ssh(ssh_cmd: &str) -> Result<Child, String> {
    let existing_path = std::env::var("PATH").unwrap_or_default();
    let enriched_path = format!("/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:{}", existing_path);

    Command::new("ssh")
        .args(parse_ssh_args(ssh_cmd))
        .env("PATH", enriched_path)
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("无法启动 SSH 隧道进程: {}", e))
}
```

## **1.3 `src-tauri/src/hermes.rs` 全面升级规范（修复 BUG-02 \+ 双模引擎 `/v1/runs` & `/v1/responses`）**

### **1.3.1 核心数据结构（必须与前端 `src/types.ts` 100% 对齐）**

```
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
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
    pub data_url: String, // 必须是 data:image/...;base64,...
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SendMessagePayload {
    pub request_id: String,
    pub prompt: String,
    pub images: Vec<ImageAttachmentInput>,
    pub previous_response_id: Option<String>,
    pub session_key: String,
    pub working_dir: Option<String>,
    pub model_override: Option<String>,
    pub skill_hint: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum StreamEvent {
    #[serde(rename_all = "camelCase")]
    Started {
        response_id: String,
        run_id: Option<String>,
        session_id: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    ReasoningDelta { delta: String },
    #[serde(rename_all = "camelCase")]
    TextDelta { delta: String },
    #[serde(rename_all = "camelCase")]
    ToolCallStarted {
        call_id: String,
        name: String,
        arguments: String,
    },
    #[serde(rename_all = "camelCase")]
    ToolCallArgsDelta { call_id: String, delta: String },
    #[serde(rename_all = "camelCase")]
    ToolCallFinished { call_id: String, output: String },
    #[serde(rename_all = "camelCase")]
    ApprovalRequested {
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
    Usage {
        input_tokens: u64,
        output_tokens: u64,
        total_tokens: u64,
    },
    #[serde(rename_all = "camelCase")]
    Completed {
        response_id: String,
        run_id: Option<String>,
        incomplete: bool,
    },
    #[serde(rename_all = "camelCase")]
    Error { message: String },
}
```

### **1.3.2 能力探测与双模执行伪代码逻辑**

```
// 1. pub async fn probe_capabilities(client: &Client, profile: &ProfileConfig) -> NodeCapabilities
// 逻辑:
//   请求 GET "{base_url}/v1/capabilities" (Bearer auth, timeout 3s)
//   - 若状态码非 200 (例如 404 旧版 Hermes)，直接返回 NodeCapabilities::default() (全部 false，自动回退 /v1/responses)
//   - 若返回 200 JSON `cap`:
//       检查 cap["endpoints"] 或 cap["features"] 或文本包含关系:
//       supports_runs = cap.pointer("/features/runs").and_then(Value::as_bool)
//           .or_else(|| cap.pointer("/ features/runs_idempotency/supported").and_then(Value::as_bool))
//           .unwrap_or_else(|| cap.to_string().contains("/v1/runs"));
//       supports_approvals = cap.pointer("/features/approval_events").and_then(Value::as_bool)
//           .or_else(|| cap.pointer("/features/run_approval_response").and_then(Value::as_bool))
//           .unwrap_or(supports_runs);
//       supports_steer = supports_runs;
//       supports_sessions_api = cap.to_string().contains("/api/sessions") || supports_runs;
//       supports_jobs_api = cap.to_string().contains("/api/jobs") || supports_runs;

// 2. 辅助函数 build_extra_instructions(working_dir: Option<&str>, skill_hint: Option<&str>) -> Option<String>
// 逻辑:
//   组装附加 instructions（Hermes 会在服务端叠加到系统提示词之上，不破坏原有工具与记忆）:
//   - 若 working_dir 非空: 追加 format!("Current workspace working directory: `{dir}`. Execute all terminal commands and relative file operations under `{dir}`.")
//   - 若 skill_hint 非空: 追加 format!("Prefer invoking and following the installed Hermes skill `{skill}` for this task.")
//   - 若均为空则返回 None

// 3. 修复后的 collect_text(value: &Value) -> String (修复 BUG-02):
//   match value {
//       Value::Null => String::new(),
//       Value::String(text) => text.clone(),
//       Value::Array(parts) => {
//           let texts: Vec<&str> = parts.iter().filter_map(|p| {
//               p["text"].as_str().or_else(|| p["summary_text"].as_str())
//           }).collect();
//           if !texts.is_empty() {
//               texts.join("\n")
//           } else {
//               serde_json::to_string_pretty(value).unwrap_or_else(|_| value.to_string())
//           }
//       }
//       other => serde_json::to_string_pretty(other).unwrap_or_else(|_| other.to_string()),
//   }

// 4. 双模主入口 pub async fn execute_agent_turn(
//        client: Client,
//        profile: ProfileConfig,
//        caps: NodeCapabilities,
//        payload: SendMessagePayload,
//        run_id_slot: Arc<tokio::sync::Mutex<Option<String>>>,
//        channel: Channel<StreamEvent>,
//    ) -> Result<(), String>
// 逻辑:
//   - 分支 A：当 caps.supports_runs && payload.previous_response_id.is_none() (或该会话一直走 session_key 模式):
//       尝试调用 stream_via_runs_api(...)：
//       a) 构造 POST "{base_url}/v1/runs":
//          Header: Authorization: Bearer {api_key}
//          Header: X-Hermes-Session-Key: {payload.session_key}
//          Header: Idempotency-Key: {payload.request_id}
//          Body:
//            "model": payload.model_override.unwrap_or(profile.model)
//            "input": 若 payload.images 为空则传 Value::String(payload.prompt)；
//                     若非空则传数组 [{"role": "user", "content": [{"type":"text","text": prompt}, {"type":"image_url","image_url":{"url": data_url}}, ...]}]
//            若 build_extra_instructions 非空则写入 "instructions"
//       b) 若 POST /v1/runs 返回 404 或 405（说明探测误判或网关禁用 runs），平滑 fallback 到分支 B (stream_via_responses_api)!
//       c) 解析返回的 JSON，提取 run_id = json["run_id"].as_str()（或 json["id"]），session_id = json["session_id"].as_str()
//          将 Some(run_id.clone()) 写入 *run_id_slot.lock().await（供用户按 Esc 时调用服务端 stop!）
//          发送 StreamEvent::Started { response_id: String::new(), run_id: Some(run_id.clone()), session_id }
//       d) 连接 GET "{base_url}/v1/runs/{run_id}/events" (Accept: text/event-stream)
//          用统一的 ResponseTracker 消费 SSE 事件（除原有 OpenAI Responses 事件名外，额外兼容 Runs / Session stream 事件名）:
//          - "assistant.delta" | "run.output_text.delta" | "text.delta" -> StreamEvent::TextDelta
//          - "reasoning.delta" | "thinking.delta" -> StreamEvent::ReasoningDelta
//          - "tool.started" | "tool_call.started" -> StreamEvent::ToolCallStarted
//          - "tool.completed" | "tool_call.completed" -> StreamEvent::ToolCallFinished
//          - "approval.request" | "run.waiting_for_approval" ->
//              提取 approval_id (parsed["approval_id"] 或 parsed["id"] 或 run_id),
//              tool_name (parsed["tool_name"] 或 parsed["tool"] 或 "terminal"),
//              command_preview (parsed["command"] 或 parsed["description"] 或 parsed["prompt"] 或缩短后的 arguments),
//              detail (美化后的完整 JSON)
//              发送 StreamEvent::ApprovalRequested { run_id, approval_id, tool_name, command_preview, detail }
//          - "approval.responded" | "approval.resolved" ->
//              发送 StreamEvent::ApprovalResolved { approval_id, choice }
//          - 任何终态事件 ("response.completed", "response.incomplete", "run.completed", "run.incomplete"):
//              若携带 usage (input_tokens/prompt_tokens, output_tokens/completion_tokens, total_tokens) 则先发 StreamEvent::Usage
//              incomplete = event_type.ends_with("incomplete") || parsed["status"] == "incomplete"
//              发送 StreamEvent::Completed { response_id, run_id: Some(run_id), incomplete } 并结束流
//          - "run.cancelled" | "response.cancelled" -> 正常退出 Ok(())
//          - "run.failed" | "response.failed" | "error" -> 发送 StreamEvent::Error 并返回 Err
//
//   - 分支 B：stream_via_responses_api (兼容所有版本 Hermes 的保底路径):
//       POST "{base_url}/v1/responses"
//       Header: Authorization: Bearer {api_key}, X-Hermes-Session-Key: {payload.session_key}
//       Body:
//         "model": payload.model_override.unwrap_or(profile.model)
//         "stream": true, "store": true
//         "input": 若 payload.images 为空传字符串；否则传 [{"role": "user", "content": [{"type": "input_text", "text": prompt}, {"type": "input_image", "image_url": data_url}]}]
//         若 previous_response_id 非空且未损坏则传 "previous_response_id"
//         若 build_extra_instructions 非空则传 "instructions"
//       注意修复 BUG-02：在 ResponseTracker 处理 "response.output_item.added" / "done" 时，
//       "function_call_output" 必须满足 `is_done || !item["output"].is_null()` 才发出 ToolCallFinished，
//       且 call_id 按 `item["call_id"] -> call_ids_by_item.get(item["id"]) -> resolve_call_id(&parsed)` 三级回退！
//       当收到 "response.incomplete" 时，发送 StreamEvent::Completed { response_id, run_id: None, incomplete: true }。

// 5. 控制面三个动作函数:
//   - pub async fn stop_run(client: &Client, profile: &ProfileConfig, run_id: &str) -> Result<(), String>
//       POST "{base_url}/v1/runs/{run_id}/stop" (Bearer auth, timeout 3s)，忽略 404/已完成状态
//   - pub async fn steer_run(client: &Client, profile: &ProfileConfig, run_id: &str, text: &str) -> Result<(), String>
//       POST "{base_url}/v1/runs/{run_id}/steer" Body: {"text": text}
//       若返回 404，自动回退尝试 POST "{base_url}/v1/runs/{run_id}/messages" Body: {"text": text, "content": text}
//   - pub async fn respond_run_approval(client: &Client, profile: &ProfileConfig, run_id: &str, approval_id: Option<&str>, choice: &str) -> Result<(), String>
//       POST "{base_url}/v1/runs/{run_id}/approval"
//       Body: json!({ "choice": choice, "decision": choice, "approval_id": approval_id }) (严格执行铁律 13)
```

## **1.4 新增 `src-tauri/src/management.rs`（Sessions、Jobs、Skills、Models 管理接口）**

新建 `src-tauri/src/management.rs`，所有 HTTP 请求超时设为 `5s`，遇到 `404` / `405` / `501` 一律优雅返回空列表 `Ok(Vec::new())`（严格遵守铁律 10）：

```
// [精确类型定义与接口契约 - src-tauri/src/management.rs]
use crate::config::ProfileConfig;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::Duration;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillSummary {
    pub name: String,
    pub description: String,
    pub category: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelOption {
    pub id: String,
    pub label: String,
    pub provider: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteSessionSummary {
    pub id: String,
    pub title: String,
    pub source: String,       // 如 "cli", "telegram", "slack", "cron", "api"
    pub model: Option<String>,
    pub message_count: u64,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteMessageItem {
    pub id: String,
    pub role: String,         // "user" | "assistant"
    pub content: String,
    pub created_at_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceCatalog {
    pub skills: Vec<SkillSummary>,
    pub models: Vec<ModelOption>,
    pub remote_sessions: Vec<RemoteSessionSummary>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CronJobItem {
    pub id: String,
    pub name: String,
    pub schedule: String,
    pub prompt: String,
    pub paused: bool,
    pub last_run_at: Option<String>,
}

// 辅助提取数组: Hermes 不同端点可能返回顶层 `[...]` 或 `{"data": [...]}` / `{"skills": [...]}` / `{"sessions": [...]}` / `{"jobs": [...]}`
// 编写 fn extract_array<'a>(v: &'a Value, keys: &[&str]) -> Option<&'a Vec<Value>>:
//   若 v.is_array() 直接返回 v.as_array()；否则按 keys 顺序查找第一个 is_array 字段。

// 1. pub async fn fetch_catalog(client: &Client, profile: &ProfileConfig) -> WorkspaceCatalog
//    使用 tokio::join! 并行请求三个只读接口（任一失败回退空 Vec）:
//    a) GET "{base_url}/v1/skills":
//       extract_array(&val, &["skills", "data", "items"])
//       映射每项: name (item["name"] 或 item["id"]), description (item["description"] 默认 ""), category (item["category"] 默认 "general")
//    b) GET "{base_url}/api/model/options" (若非 200 则回退 GET "{base_url}/v1/models"):
//       extract_array(&val, &["models", "options", "data"])
//       映射每项: id (item["id"] 或 item["model"] 或 item.as_str()), label (item["name"] 或 item["label"] 或 id), provider (item["provider"].as_str())
//    c) GET "{base_url}/api/sessions?limit=30":
//       extract_array(&val, &["sessions", "data", "items"])
//       映射每项（过滤掉 message_count == 0 的空壳会话）:
//         id, title (item["title"] 或 item["preview"] 截取前 36 字),
//         source (item["source"] 或 item["platform"] 默认 "api"),
//         model, message_count, updated_at_ms (若服务端给秒级时间戳 < 10_000_000_000 则乘 1000 转为毫秒)

// 2. pub async fn fetch_session_messages(client: &Client, profile: &ProfileConfig, session_id: &str) -> Result<Vec<RemoteMessageItem>, String>
//    GET "{base_url}/api/sessions/{session_id}/messages"
//    提取数组，过滤只保留 role 为 "user" 或 "assistant" 且含非空文本的消息（跳过内部 system/tool 原始帧，文本用 collect_text 兼容字符串与数组片段）。

// 3. pub async fn fork_session(client: &Client, profile: &ProfileConfig, session_id: &str, title: Option<&str>) -> Result<Option<String>, String>
//    POST "{base_url}/api/sessions/{session_id}/fork" Body: json!({ "title": title })
//    若返回 404 则返回 Ok(None)（前端自动执行本地消息深拷贝分支兜底！）；若成功则返回新 session_id。

// 4. pub async fn delete_remote_session(client: &Client, profile: &ProfileConfig, session_id: &str) -> Result<(), String>
//    DELETE "{base_url}/api/sessions/{session_id}"（404 视为已删除返回 Ok(())）

// 5. Cron Jobs 四件套:
//    - pub async fn list_cron_jobs(...) -> Result<Vec<CronJobItem>, String>:
//        GET "{base_url}/api/jobs" -> extract_array(&val, &["jobs", "data", "items"])
//        映射 id (item["id"] 或 item["job_id"]), name (item["name"] 或 prompt 前 24 字),
//        schedule (item["schedule"] 或 item["cron"]), prompt,
//        paused (item["paused"].as_bool() 或 item["enabled"].as_bool().map(|e| !e) 或 item["status"] == "paused"),
//        last_run_at (item["last_run_at"] 或 item["last_run"]).
//    - pub async fn create_cron_job(..., name: String, schedule: String, prompt: String) -> Result<(), String>:
//        POST "{base_url}/api/jobs" Body: json!({ "name": name, "schedule": schedule, "prompt": prompt })
//    - pub async fn control_cron_job(..., job_id: &str, action: &str) -> Result<(), String>:
//        match action:
//          "run"    => POST "{base_url}/api/jobs/{job_id}/run"
//          "pause"  => POST "{base_url}/api/jobs/{job_id}/pause"
//          "resume" => POST "{base_url}/api/jobs/{job_id}/resume"
//          "delete" => DELETE "{base_url}/api/jobs/{job_id}"
```

## **1.5 `src-tauri/src/lib.rs` 完整命令注册清单（修复 BUG-04 / 05a / 06 / 09a）**

在 `lib.rs` 中声明 `pub mod management;`，将 `AppState` 与全部 14 个 Tauri Commands 严格按以下签名连接：

```
pub struct ActiveStreamEntry {
    pub abort_handle: tokio::task::AbortHandle,
    pub run_id: Arc<Mutex<Option<String>>>,
    pub profile: ProfileConfig,
}

pub struct AppState {
    config: Mutex<AppConfig>,
    tunnel: Mutex<TunnelManager>,
    http_client: reqwest::Client,
    active_streams: Mutex<HashMap<String, ActiveStreamEntry>>,
}

// 修复 BUG-04: 每次调用直接从磁盘热加载最新 config.toml，确保用户改密钥/隧道/新增节点切回即生效
async fn active_profile(state: &AppState) -> Result<ProfileConfig, String> {
    let fresh = config::load_or_init_config()?;
    let profile = fresh
        .profiles
        .iter()
        .find(|p| p.id == fresh.active_profile)
        .cloned()
        .ok_or_else(|| "config.toml 中至少需要配置一个 [[profiles]]".to_string())?;
    *state.config.lock().await = fresh;
    Ok(profile)
}

// 注册到 tauri::generate_handler![...] 的完整 14 个 Commands:
// 1. get_bootstrap_state(state) -> Result<BootstrapState, String>
// 2. check_health(state) -> Result<ConnectionStatus, String>  (内部同时调用 probe_capabilities 填入 status.capabilities)
// 3. switch_profile(profile_id, state) -> Result<ConnectionStatus, String>
// 4. send_message(payload: SendMessagePayload, on_event: Channel<StreamEvent>, state) -> Result<(), String>
//      注意修复 BUG-05a：先创建 run_id_slot = Arc::new(Mutex::new(None))，
//      把 tunnel.ensure_tunnel(...) 和 hermes::execute_agent_turn(...) 一起放进 tokio::spawn 异步块中，
//      spawn 后立刻把 ActiveStreamEntry 插入 state.active_streams，然后再 await handle！
// 5. cancel_stream(request_id: String, state) -> Result<(), String>
//      从 active_streams 移除 entry：若 entry.run_id 锁内有 Some(rid)，先异步发起 hermes::stop_run(&client, &entry.profile, &rid)，同时调用 entry.abort_handle.abort()！
// 6. steer_stream(request_id: String, text: String, state) -> Result<(), String>
//      读取 active_streams[&request_id] 的 run_id 与 profile，调用 hermes::steer_run
// 7. respond_approval(run_id: String, approval_id: Option<String>, choice: String, state) -> Result<(), String>
//      获取当前 profile，调用 hermes::respond_run_approval
// 8. fetch_workspace_catalog(state) -> Result<WorkspaceCatalog, String>
//      获取当前 profile 并确保隧道存活后调用 management::fetch_catalog
// 9. load_remote_session(session_id: String, state) -> Result<Vec<RemoteMessageItem>, String>
// 10. fork_session(session_id: String, title: Option<String>, state) -> Result<Option<String>, String>
// 11. delete_session_remote(session_id: String, state) -> Result<(), String>
// 12. fetch_jobs(state) -> Result<Vec<CronJobItem>, String>
// 13. create_cron_job(name: String, schedule: String, prompt: String, state) -> Result<(), String>
// 14. control_cron_job(job_id: String, action: String, state) -> Result<(), String>
// 15. open_config_in_editor() -> Result<(), String>
// 16. open_external_url(url: String) -> Result<(), String>
//      校验 if !(url.starts_with("https://") || url.starts_with("http://")) { return Err("仅支持 http/https 链接".into()); }
//      调用 std::process::Command::new("open").arg(&url).spawn()

// 修复 BUG-09a：在 RunEvent::Exit 钩子中：
//   tauri::async_runtime::block_on(async {
//       let entries: Vec<ActiveStreamEntry> = state.active_streams.lock().await.drain().map(|(_, v)| v).collect();
//       for entry in entries {
//           entry.abort_handle.abort();
//       }
//       state.tunnel.lock().await.stop().await;
//   });
```

# **第二部分：UI 前端完整可编译源代码（共 12 个新增/升级文件，请逐字原样落盘）**

说明：`src/main.tsx`、`src/index.css`、`src/components/TitleBar.tsx`、`src/components/MessageList.tsx` 保持现有 v0.2 代码无需改动；以下 **11 个核心文件**请按下方完整源码逐字新建或覆盖。

## **2.1 `src/types.ts`（覆盖）**

```
export interface ProfilePublic {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  hasSshTunnel: boolean;
}

export interface BootstrapState {
  profiles: ProfilePublic[];
  activeProfileId: string;
  configPath: string;
}

export interface NodeCapabilities {
  supportsRuns: boolean;
  supportsApprovals: boolean;
  supportsSteer: boolean;
  supportsSessionsApi: boolean;
  supportsJobsApi: boolean;
}

export interface ConnectionStatus {
  ok: boolean;
  latencyMs: number | null;
  activeModel: string;
  error: string | null;
  capabilities?: NodeCapabilities;
}

export interface SkillSummary {
  name: string;
  description: string;
  category: string;
}

export interface ModelOption {
  id: string;
  label: string;
  provider?: string | null;
}

export interface RemoteSessionSummary {
  id: string;
  title: string;
  source: string;
  model?: string | null;
  messageCount: number;
  updatedAtMs: number;
}

export interface RemoteMessageItem {
  id: string;
  role: string;
  content: string;
  createdAtMs: number;
}

export interface WorkspaceCatalog {
  skills: SkillSummary[];
  models: ModelOption[];
  remoteSessions: RemoteSessionSummary[];
}

export interface CronJobItem {
  id: string;
  name: string;
  schedule: string;
  prompt: string;
  paused: boolean;
  lastRunAt?: string | null;
}

export interface ComposerAttachment {
  id: string;
  kind: "image" | "text";
  name: string;
  dataUrl?: string;
  textContent?: string;
}

export interface PendingApproval {
  runId: string;
  approvalId: string;
  toolName: string;
  commandPreview: string;
  detail: string;
  resolvedChoice?: string;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export type StreamEvent =
  | {
      type: "started";
      responseId: string;
      runId?: string | null;
      sessionId?: string | null;
    }
  | { type: "reasoning_delta"; delta: string }
  | { type: "text_delta"; delta: string }
  | {
      type: "tool_call_started";
      callId: string;
      name: string;
      arguments: string;
    }
  | { type: "tool_call_args_delta"; callId: string; delta: string }
  | { type: "tool_call_finished"; callId: string; output: string }
  | {
      type: "approval_requested";
      runId: string;
      approvalId: string;
      toolName: string;
      commandPreview: string;
      detail: string;
    }
  | { type: "approval_resolved"; approvalId: string; choice: string }
  | {
      type: "usage";
      inputTokens: number;
      outputTokens: number;
      totalTokens: number;
    }
  | {
      type: "completed";
      responseId: string;
      runId?: string | null;
      incomplete: boolean;
    }
  | { type: "error"; message: string };

export interface ToolCallItem {
  callId: string;
  name: string;
  arguments: string;
  output?: string;
  status: "running" | "done";
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  images?: string[];
  attachedFiles?: string[];
  steeredNotes?: string[];
  reasoning?: string;
  toolCalls?: ToolCallItem[];
  pendingApproval?: PendingApproval;
  usage?: TokenUsage;
  responseId?: string;
  runId?: string;
  status: "streaming" | "done" | "incomplete" | "error" | "cancelled";
  errorMessage?: string;
  createdAt: number;
}

export interface ChatThread {
  id: string;
  title: string;
  profileId: string;
  sessionKey: string;
  remoteSessionId?: string | null;
  source?: string;
  workingDir?: string | null;
  modelOverride?: string | null;
  lastResponseId: string | null;
  messages: ChatMessage[];
  updatedAt: number;
}
```

## **2.2 `src/components/ApprovalBanner.tsx`（新建：高危命令内联审批卡片）**

```
import React, { useState } from "react";
import { ShieldAlert, Check, X, ChevronRight } from "lucide-react";
import { PendingApproval } from "../types";

interface ApprovalBannerProps {
  approval: PendingApproval;
  onDecide: (
    approval: PendingApproval,
    choice: "once" | "session" | "always" | "deny"
  ) => void;
}

export const ApprovalBanner: React.FC<ApprovalBannerProps> = ({
  approval,
  onDecide,
}) => {
  const [showDetail, setShowDetail] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  if (approval.resolvedChoice) {
    return null;
  }

  const choose = (choice: "once" | "session" | "always" | "deny") => {
    if (submitting) return;
    setSubmitting(true);
    onDecide(approval, choice);
  };

  return (
    <div className="my-2.5 rounded-xl border border-amber-500/30 bg-amber-500/[0.07] dark:bg-amber-500/[0.1] px-3.5 py-2.5 text-xs select-none">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2 min-w-0">
          <ShieldAlert className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
          <div className="min-w-0">
            <div className="font-medium text-zinc-900 dark:text-zinc-100">
              Hermes 请求执行受保护操作（{approval.toolName}）
            </div>
            {approval.commandPreview && (
              <div className="mt-0.5 font-mono text-[11.5px] text-zinc-600 dark:text-zinc-300 break-all selectable-text">
                {approval.commandPreview}
              </div>
            )}
          </div>
        </div>

        {approval.detail && (
          <button
            type="button"
            onClick={() => setShowDetail((v) => !v)}
            className="text-[11px] text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200 flex items-center gap-0.5 shrink-0"
          >
            <span>详情</span>
            <ChevronRight
              className={`w-3 h-3 transition-transform ${
                showDetail ? "rotate-90" : ""
              }`}
            />
          </button>
        )}
      </div>

      {showDetail && approval.detail && (
        <pre className="mt-2 p-2 rounded-lg bg-black/[0.04] dark:bg-black/30 font-mono text-[11px] text-zinc-600 dark:text-zinc-300 whitespace-pre-wrap break-all max-h-40 overflow-y-auto selectable-text">
          {approval.detail}
        </pre>
      )}

      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          disabled={submitting}
          onClick={() => choose("once")}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900 font-medium hover:opacity-90 disabled:opacity-40 transition-opacity"
        >
          <Check className="w-3 h-3" />
          <span>允许一次</span>
        </button>
        <button
          type="button"
          disabled={submitting}
          onClick={() => choose("session")}
          className="px-2.5 py-1 rounded-lg bg-black/[0.06] dark:bg-white/[0.1] text-zinc-700 dark:text-zinc-200 hover:bg-black/[0.1] dark:hover:bg-white/[0.16] disabled:opacity-40 transition-colors"
        >
          本会话允许
        </button>
        <button
          type="button"
          disabled={submitting}
          onClick={() => choose("deny")}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 disabled:opacity-40 transition-colors"
        >
          <X className="w-3 h-3" />
          <span>拒绝</span>
        </button>
      </div>
    </div>
  );
};
```

## **2.3 `src/components/SkillPopover.tsx`（新建：输入 `@` 原位弹出的极简技能补全）**

```
import React from "react";
import { Sparkles } from "lucide-react";
import { SkillSummary } from "../types";

interface SkillPopoverProps {
  skills: SkillSummary[];
  selectedIndex: number;
  onSelect: (skill: SkillSummary) => void;
}

export const SkillPopover: React.FC<SkillPopoverProps> = ({
  skills,
  selectedIndex,
  onSelect,
}) => {
  if (skills.length === 0) return null;

  return (
    <div className="absolute bottom-full left-0 mb-2 w-80 max-h-56 overflow-y-auto rounded-xl bg-white/95 dark:bg-zinc-900/95 backdrop-blur-xl shadow-xl border border-black/[0.08] dark:border-white/[0.1] p-1 z-30 select-none">
      <div className="px-2.5 py-1 text-[10px] uppercase tracking-wider text-zinc-400">
        Hermes Skills
      </div>
      {skills.map((sk, idx) => {
        const active = idx === selectedIndex;
        return (
          <button
            key={sk.name}
            type="button"
            onMouseDown={(e) => {
              e.preventDefault();
              onSelect(sk);
            }}
            className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs flex items-start gap-2 transition-colors ${
              active
                ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                : "text-zinc-700 dark:text-zinc-300 hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
            }`}
          >
            <Sparkles className="w-3.5 h-3.5 mt-0.5 shrink-0 opacity-75" />
            <div className="min-w-0">
              <div className="font-mono font-medium truncate">@{sk.name}</div>
              {sk.description && (
                <div
                  className={`text-[11px] truncate ${
                    active
                      ? "text-zinc-300 dark:text-zinc-600"
                      : "text-zinc-400 dark:text-zinc-500"
                  }`}
                >
                  {sk.description}
                </div>
              )}
            </div>
          </button>
        );
      })}
    </div>
  );
};
```

## **2.4 `src/components/JobsSheet.tsx`（新建：`⌘K` 唤出的 Cron 定时任务轻量抽屉）**

```
import React, { useState, useEffect, useCallback } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Clock,
  Play,
  Pause,
  Trash2,
  Plus,
  RefreshCw,
  X,
} from "lucide-react";
import { CronJobItem } from "../types";

interface JobsSheetProps {
  open: boolean;
  onClose: () => void;
}

export const JobsSheet: React.FC<JobsSheetProps> = ({ open, onClose }) => {
  const [jobs, setJobs] = useState<CronJobItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const [schedule, setSchedule] = useState("0 9 * * *");
  const [prompt, setPrompt] = useState("");

  const loadJobs = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await invoke<CronJobItem[]>("fetch_jobs");
      setJobs(list);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) {
      loadJobs();
    }
  }, [open, loadJobs]);

  if (!open) return null;

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!schedule.trim() || !prompt.trim()) return;
    setLoading(true);
    try {
      await invoke("create_cron_job", {
        name: prompt.trim().slice(0, 28),
        schedule: schedule.trim(),
        prompt: prompt.trim(),
      });
      setPrompt("");
      setCreating(false);
      await loadJobs();
    } catch (err) {
      setError(String(err));
      setLoading(false);
    }
  };

  const handleAction = async (
    jobId: string,
    action: "run" | "pause" | "resume" | "delete"
  ) => {
    try {
      await invoke("control_cron_job", { jobId, action });
      await loadJobs();
    } catch (err) {
      setError(String(err));
    }
  };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 bg-black/25 dark:bg-black/50 backdrop-blur-[2px] flex items-start justify-center pt-[14vh] px-4 select-none"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg rounded-2xl bg-white/95 dark:bg-zinc-900/95 backdrop-blur-2xl shadow-2xl border border-black/[0.08] dark:border-white/[0.1] overflow-hidden"
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-black/[0.06] dark:border-white/[0.08]">
          <div className="flex items-center gap-2 text-sm font-medium text-zinc-800 dark:text-zinc-100">
            <Clock className="w-4 h-4 text-zinc-400" />
            <span>Hermes 定时自动化任务 (Cron)</span>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setCreating((v) => !v)}
              title="新建定时任务"
              className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-black/[0.05] dark:hover:bg-white/[0.07]"
            >
              <Plus className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={loadJobs}
              title="刷新"
              className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-black/[0.05] dark:hover:bg-white/[0.07]"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`}
              />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {creating && (
          <form
            onSubmit={handleCreate}
            className="p-3.5 border-b border-black/[0.06] dark:border-white/[0.08] bg-black/[0.015] dark:bg-white/[0.02] space-y-2"
          >
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={schedule}
                onChange={(e) => setSchedule(e.target.value)}
                placeholder="Cron 表达式 (如 0 9 * * *)"
                className="w-36 px-2.5 py-1.5 rounded-lg border border-black/[0.1] dark:border-white/[0.12] bg-white dark:bg-zinc-900 font-mono text-xs focus:outline-none"
              />
              <input
                type="text"
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="要让 Hermes 定时执行的指令..."
                className="flex-1 px-2.5 py-1.5 rounded-lg border border-black/[0.1] dark:border-white/[0.12] bg-white dark:bg-zinc-900 text-xs focus:outline-none"
              />
              <button
                type="submit"
                className="px-3 py-1.5 rounded-lg bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900 text-xs font-medium shrink-0"
              >
                保存
              </button>
            </div>
          </form>
        )}

        {error && (
          <div className="px-4 py-2 text-xs text-rose-500 bg-rose-500/10">
            {error}
          </div>
        )}

        <div className="max-h-80 overflow-y-auto p-2 space-y-1">
          {jobs.length === 0 ? (
            <div className="py-8 text-center text-xs text-zinc-400">
              {loading
                ? "正在读取定时任务..."
                : "暂无后台定时任务（点击右上角 + 可快速创建）"}
            </div>
          ) : (
            jobs.map((job) => (
              <div
                key={job.id}
                className="flex items-center justify-between gap-3 px-3 py-2 rounded-xl hover:bg-black/[0.03] dark:hover:bg-white/[0.04] text-xs"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span
                      className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                        job.paused ? "bg-zinc-400" : "bg-emerald-500"
                      }`}
                    />
                    <span className="font-medium text-zinc-800 dark:text-zinc-100 truncate">
                      {job.name}
                    </span>
                    <span className="font-mono text-[11px] text-zinc-400 shrink-0">
                      {job.schedule}
                    </span>
                  </div>
                  <div className="text-[11px] text-zinc-400 truncate mt-0.5 pl-3.5">
                    {job.prompt}
                  </div>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleAction(job.id, "run")}
                    title="立即触发一次"
                    className="p-1.5 rounded-md text-zinc-500 hover:text-emerald-600 hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
                  >
                    <Play className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      handleAction(job.id, job.paused ? "resume" : "pause")
                    }
                    title={job.paused ? "恢复任务" : "暂停任务"}
                    className="p-1.5 rounded-md text-zinc-500 hover:text-amber-600 hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
                  >
                    <Pause className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleAction(job.id, "delete")}
                    title="删除任务"
                    className="p-1.5 rounded-md text-zinc-400 hover:text-rose-500 hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
```

## **2.5 `src/components/MarkdownRenderer.tsx`（覆盖：修复 BUG-06 外链安全打开）**

```
import React, { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Highlight, themes } from "prism-react-renderer";
import { Check, Copy } from "lucide-react";

interface CodeBlockProps {
  language: string;
  code: string;
}

const CodeBlock: React.FC<CodeBlockProps> = ({ language, code }) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    await navigator.clipboard.writeText(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div className="my-3 rounded-xl overflow-hidden border border-black/[0.08] dark:border-white/[0.09] bg-[#1c1c1e]">
      <div className="flex items-center justify-between px-3.5 py-1.5 bg-white/[0.04] border-b border-white/[0.06] text-[11px] text-zinc-400 select-none">
        <span className="font-mono">{language || "text"}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="flex items-center gap-1 hover:text-zinc-100 transition-colors"
        >
          {copied ? (
            <>
              <Check className="w-3.5 h-3.5 text-emerald-400" />
              <span className="text-emerald-400">已复制</span>
            </>
          ) : (
            <>
              <Copy className="w-3.5 h-3.5" />
              <span>复制</span>
            </>
          )}
        </button>
      </div>
      <Highlight
        theme={themes.vsDark}
        code={code.replace(/\n$/, "")}
        language={language || "tsx"}
      >
        {({ style, tokens, getLineProps, getTokenProps }) => (
          <pre
            style={{ ...style, backgroundColor: "transparent" }}
            className="p-3.5 overflow-x-auto text-[12.5px] leading-relaxed font-mono m-0"
          >
            {tokens.map((line, i) => (
              <div key={i} {...getLineProps({ line })}>
                {line.map((token, key) => (
                  <span key={key} {...getTokenProps({ token })} />
                ))}
              </div>
            ))}
          </pre>
        )}
      </Highlight>
    </div>
  );
};

interface MarkdownRendererProps {
  content: string;
}

export const MarkdownRenderer: React.FC<MarkdownRendererProps> = ({
  content,
}) => {
  return (
    <div className="selectable-text text-[14.5px] leading-7 text-zinc-800 dark:text-zinc-200 space-y-3 break-words">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          p: ({ children }) => <p className="my-2 leading-7">{children}</p>,
          ul: ({ children }) => (
            <ul className="list-disc pl-5 my-2 space-y-1">{children}</ul>
          ),
          ol: ({ children }) => (
            <ol className="list-decimal pl-5 my-2 space-y-1">{children}</ol>
          ),
          li: ({ children }) => <li className="leading-7">{children}</li>,
          h1: ({ children }) => (
            <h1 className="text-lg font-semibold mt-4 mb-2 text-zinc-900 dark:text-zinc-100">
              {children}
            </h1>
          ),
          h2: ({ children }) => (
            <h2 className="text-base font-semibold mt-4 mb-1.5 text-zinc-900 dark:text-zinc-100">
              {children}
            </h2>
          ),
          h3: ({ children }) => (
            <h3 className="text-sm font-semibold mt-3 mb-1 text-zinc-900 dark:text-zinc-100">
              {children}
            </h3>
          ),
          blockquote: ({ children }) => (
            <blockquote className="border-l-2 border-zinc-300 dark:border-zinc-700 pl-3.5 my-2.5 text-zinc-600 dark:text-zinc-400">
              {children}
            </blockquote>
          ),
          a: ({ href, children }) => (
            <a
              href={href}
              onClick={(e) => {
                if (
                  href &&
                  (href.startsWith("https://") || href.startsWith("http://"))
                ) {
                  e.preventDefault();
                  invoke("open_external_url", { url: href }).catch(() => {});
                }
              }}
              className="text-blue-600 dark:text-blue-400 underline underline-offset-2 cursor-pointer"
            >
              {children}
            </a>
          ),
          table: ({ children }) => (
            <div className="my-3 overflow-x-auto rounded-lg border border-black/[0.08] dark:border-white/[0.1]">
              <table className="w-full text-left border-collapse text-xs">
                {children}
              </table>
            </div>
          ),
          thead: ({ children }) => (
            <thead className="bg-black/[0.04] dark:bg-white/[0.05] text-zinc-700 dark:text-zinc-300">
              {children}
            </thead>
          ),
          th: ({ children }) => (
            <th className="px-3 py-2 font-medium border-b border-black/[0.07] dark:border-white/[0.08]">
              {children}
            </th>
          ),
          td: ({ children }) => (
            <td className="px-3 py-2 border-b border-black/[0.05] dark:border-white/[0.05]">
              {children}
            </td>
          ),
          code: ({ className, children, ...props }) => {
            const match = /language-(\w+)/.exec(className || "");
            const raw = String(children ?? "");
            const isBlock = Boolean(match) || raw.includes("\n");
            if (isBlock) {
              return <CodeBlock language={match?.[1] || ""} code={raw} />;
            }
            return (
              <code
                className="px-1.5 py-0.5 rounded-md bg-black/[0.05] dark:bg-white/[0.1] font-mono text-[12.5px] text-zinc-800 dark:text-zinc-200"
                {...props}
              >
                {children}
              </code>
            );
          },
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
};
```

## **2.6 `src/components/ExecutionTrace.tsx`（覆盖：支持 Token 微字与插话轨迹）**

```
import React, { useState } from "react";
import { ChevronRight, Check, Loader2, Terminal } from "lucide-react";
import { TokenUsage, ToolCallItem } from "../types";

interface ExecutionTraceProps {
  reasoning?: string;
  toolCalls?: ToolCallItem[];
  steeredNotes?: string[];
  usage?: TokenUsage;
  isStreaming: boolean;
}

function summarizeArgs(rawArgs: string): string {
  if (!rawArgs) return "";
  try {
    const parsed = JSON.parse(rawArgs);
    const candidate =
      parsed.command ||
      parsed.cmd ||
      parsed.path ||
      parsed.file_path ||
      parsed.query ||
      parsed.url ||
      Object.values(parsed).find((v) => typeof v === "string");
    if (typeof candidate === "string") {
      return candidate.replace(/\s+/g, " ").slice(0, 68);
    }
  } catch {
    return rawArgs.replace(/\s+/g, " ").slice(0, 56);
  }
  return "";
}

export const ExecutionTrace: React.FC<ExecutionTraceProps> = ({
  reasoning,
  toolCalls,
  steeredNotes,
  usage,
  isStreaming,
}) => {
  const [listOpen, setListOpen] = useState(false);
  const [expandedToolIds, setExpandedToolIds] = useState<
    Record<string, boolean>
  >({});

  const tools = toolCalls || [];
  const steers = steeredNotes || [];
  const hasReasoning = Boolean(reasoning && reasoning.trim().length > 0);
  if (!hasReasoning && tools.length === 0 && steers.length === 0) {
    return null;
  }

  const runningTool = [...tools].reverse().find((t) => t.status === "running");

  const toggleToolDetail = (callId: string) => {
    setExpandedToolIds((prev) => ({ ...prev, [callId]: !prev[callId] }));
  };

  let summaryLabel = "";
  if (runningTool) {
    const argPreview = summarizeArgs(runningTool.arguments);
    summaryLabel = argPreview
      ? `正在执行 ${runningTool.name} · ${argPreview}`
      : `正在执行 ${runningTool.name}...`;
  } else if (isStreaming && hasReasoning && tools.length === 0) {
    summaryLabel = "正在思考...";
  } else if (tools.length > 0 && hasReasoning) {
    summaryLabel = `已完成思考与 ${tools.length} 项操作`;
  } else if (tools.length > 0) {
    summaryLabel = `已执行 ${tools.length} 项操作`;
  } else {
    summaryLabel = "思考过程";
  }

  const isActivelyWorking =
    Boolean(runningTool) || (isStreaming && hasReasoning && tools.length === 0);

  return (
    <div className="mb-2 select-none">
      <button
        type="button"
        onClick={() => setListOpen((v) => !v)}
        className="inline-flex items-center gap-1.5 py-0.5 text-xs text-zinc-400 hover:text-zinc-600 dark:text-zinc-500 dark:hover:text-zinc-300 transition-colors max-w-full"
      >
        {isActivelyWorking ? (
          <Loader2 className="w-3 h-3 text-amber-500 animate-spin shrink-0" />
        ) : (
          <ChevronRight
            className={`w-3.5 h-3.5 shrink-0 transition-transform ${
              listOpen ? "rotate-90" : ""
            }`}
          />
        )}
        <span className="truncate font-mono text-[11.5px]">{summaryLabel}</span>
      </button>

      {listOpen && (
        <div className="mt-1.5 ml-1.5 pl-3 border-l border-black/[0.08] dark:border-white/[0.1] space-y-1.5">
          {hasReasoning && (
            <div className="text-xs leading-relaxed text-zinc-500 dark:text-zinc-400 whitespace-pre-wrap selectable-text py-0.5">
              {reasoning}
            </div>
          )}

          {steers.map((note, idx) => (
            <div
              key={idx}
              className="text-[11px] font-mono text-amber-600 dark:text-amber-400"
            >
              ↳ 插话纠偏：{note}
            </div>
          ))}

          {tools.map((tool) => {
            const detailOpen = Boolean(expandedToolIds[tool.callId]);
            const brief = summarizeArgs(tool.arguments);
            return (
              <div key={tool.callId} className="text-xs">
                <button
                  type="button"
                  onClick={() => toggleToolDetail(tool.callId)}
                  className="w-full flex items-center gap-1.5 py-0.5 text-left text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200 transition-colors"
                >
                  {tool.status === "running" ? (
                    <Loader2 className="w-3 h-3 text-amber-500 animate-spin shrink-0" />
                  ) : (
                    <Check className="w-3 h-3 text-emerald-500 shrink-0" />
                  )}
                  <Terminal className="w-3 h-3 opacity-60 shrink-0" />
                  <span className="font-mono font-medium shrink-0">
                    {tool.name}
                  </span>
                  {brief && (
                    <span className="font-mono text-zinc-400 dark:text-zinc-500 truncate">
                      · {brief}
                    </span>
                  )}
                  <ChevronRight
                    className={`w-3 h-3 ml-auto opacity-50 shrink-0 transition-transform ${
                      detailOpen ? "rotate-90" : ""
                    }`}
                  />
                </button>

                {detailOpen && (
                  <div className="mt-1 mb-1.5 rounded-lg border border-black/[0.06] dark:border-white/[0.08] bg-zinc-50/80 dark:bg-black/25 px-3 py-2 space-y-2 selectable-text">
                    {tool.arguments && (
                      <div>
                        <div className="text-[10px] uppercase tracking-wider text-zinc-400 mb-0.5">
                          Input
                        </div>
                        <pre className="font-mono text-[11px] leading-relaxed text-zinc-700 dark:text-zinc-300 whitespace-pre-wrap break-all max-h-44 overflow-y-auto">
                          {tool.arguments}
                        </pre>
                      </div>
                    )}
                    {tool.output !== undefined && (
                      <div>
                        <div className="text-[10px] uppercase tracking-wider text-zinc-400 mb-0.5">
                          Output
                        </div>
                        <pre className="font-mono text-[11px] leading-relaxed text-zinc-600 dark:text-zinc-400 whitespace-pre-wrap break-all max-h-56 overflow-y-auto">
                          {tool.output || "(empty output)"}
                        </pre>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}

          {usage && (
            <div className="pt-0.5 font-mono text-[10.5px] text-zinc-400">
              Tokens: {usage.inputTokens} in · {usage.outputTokens} out
            </div>
          )}
        </div>
      )}
    </div>
  );
};
```

## **2.7 `src/components/MessageItem.tsx`（覆盖：内联审批、图片渲染、悬停分支 Fork 与步数上限一键续跑）**

```
import React, { useState } from "react";
import {
  Check,
  Copy,
  AlertCircle,
  GitBranch,
  FastForward,
  FileText,
} from "lucide-react";
import { ChatMessage, PendingApproval } from "../types";
import { ExecutionTrace } from "./ExecutionTrace";
import { MarkdownRenderer } from "./MarkdownRenderer";
import { ApprovalBanner } from "./ApprovalBanner";

interface MessageItemProps {
  message: ChatMessage;
  onDecideApproval?: (
    approval: PendingApproval,
    choice: "once" | "session" | "always" | "deny"
  ) => void;
  onForkFromHere?: (messageId: string) => void;
  onContinueIncomplete?: () => void;
}

export const MessageItem: React.FC<MessageItemProps> = React.memo(
  ({ message, onDecideApproval, onForkFromHere, onContinueIncomplete }) => {
    const [copied, setCopied] = useState(false);

    const handleCopy = async () => {
      await navigator.clipboard.writeText(message.content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    };

    if (message.role === "user") {
      return (
        <div className="flex flex-col items-end py-2.5 gap-1.5">
          {message.images && message.images.length > 0 && (
            <div className="flex flex-wrap justify-end gap-1.5 max-w-[80%]">
              {message.images.map((src, idx) => (
                <img
                  key={idx}
                  src={src}
                  alt="attachment"
                  className="max-h-36 rounded-xl border border-black/[0.08] dark:border-white/[0.1] object-cover"
                />
              ))}
            </div>
          )}
          {message.attachedFiles && message.attachedFiles.length > 0 && (
            <div className="flex flex-wrap justify-end gap-1 max-w-[80%]">
              {message.attachedFiles.map((fname, idx) => (
                <span
                  key={idx}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-black/[0.05] dark:bg-white/[0.08] text-[11px] font-mono text-zinc-500 dark:text-zinc-400"
                >
                  <FileText className="w-3 h-3" />
                  {fname}
                </span>
              ))}
            </div>
          )}
          {message.content && (
            <div className="max-w-[80%] px-4 py-2.5 rounded-2xl bg-zinc-900 text-zinc-50 dark:bg-zinc-100 dark:text-zinc-900 text-[14.5px] leading-relaxed whitespace-pre-wrap break-words selectable-text">
              {message.content}
            </div>
          )}
        </div>
      );
    }

    const hasTrace =
      Boolean(message.reasoning) ||
      Boolean(message.toolCalls && message.toolCalls.length > 0);

    return (
      <div className="group py-3">
        <ExecutionTrace
          reasoning={message.reasoning}
          toolCalls={message.toolCalls}
          steeredNotes={message.steeredNotes}
          usage={message.usage}
          isStreaming={message.status === "streaming"}
        />

        {message.pendingApproval && onDecideApproval && (
          <ApprovalBanner
            approval={message.pendingApproval}
            onDecide={onDecideApproval}
          />
        )}

        {message.content ? (
          <MarkdownRenderer content={message.content} />
        ) : message.status === "streaming" &&
          !hasTrace &&
          !message.pendingApproval ? (
          <div className="flex items-center gap-1.5 py-1 text-xs text-zinc-400">
            <span className="w-1.5 h-1.5 rounded-full bg-zinc-400 animate-pulse" />
          </div>
        ) : null}

        {message.status === "incomplete" && onContinueIncomplete && (
          <div className="mt-2.5">
            <button
              type="button"
              onClick={onContinueIncomplete}
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs bg-amber-500/10 text-amber-700 dark:text-amber-300 hover:bg-amber-500/15 transition-colors"
            >
              <FastForward className="w-3.5 h-3.5" />
              <span>已达单轮最大步数上限 · 点击继续执行</span>
            </button>
          </div>
        )}

        {message.status === "error" && message.errorMessage && (
          <div className="mt-2 px-3 py-2 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-600 dark:text-rose-400 text-xs flex items-start gap-2 selectable-text">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span className="break-all">{message.errorMessage}</span>
          </div>
        )}

        {message.content && message.status !== "streaming" && (
          <div className="mt-1 h-5 flex items-center gap-3 opacity-0 group-hover:opacity-100 transition-opacity select-none">
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1 text-[11px] text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 transition-colors"
            >
              {copied ? (
                <>
                  <Check className="w-3 h-3 text-emerald-500" />
                  <span>已复制</span>
                </>
              ) : (
                <>
                  <Copy className="w-3 h-3" />
                  <span>复制</span>
                </>
              )}
            </button>

            {onForkFromHere && (
              <button
                type="button"
                onClick={() => onForkFromHere(message.id)}
                title="从此处派生新对话分支 (/branch)"
                className="inline-flex items-center gap-1 text-[11px] text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 transition-colors"
              >
                <GitBranch className="w-3 h-3" />
                <span>分支</span>
              </button>
            )}
          </div>
        )}
      </div>
    );
  }
);
```

## **2.8 `src/components/MessageList.tsx`（覆盖：透传审批、分支与续跑回调）**

```
import React, { useRef, useEffect, useState, useCallback } from "react";
import { ArrowDown } from "lucide-react";
import { ChatMessage, PendingApproval } from "../types";
import { MessageItem } from "./MessageItem";

interface MessageListProps {
  messages: ChatMessage[];
  onDecideApproval: (
    approval: PendingApproval,
    choice: "once" | "session" | "always" | "deny"
  ) => void;
  onForkFromHere: (messageId: string) => void;
  onContinueIncomplete: () => void;
}

export const MessageList: React.FC<MessageListProps> = ({
  messages,
  onDecideApproval,
  onForkFromHere,
  onContinueIncomplete,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [userScrolledUp, setUserScrolledUp] = useState(false);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = "auto") => {
    const el = containerRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior });
    setUserScrolledUp(false);
  }, []);

  const handleScroll = () => {
    const el = containerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setUserScrolledUp(distanceFromBottom > 90);
  };

  const lastMsg = messages[messages.length - 1];
  useEffect(() => {
    if (!userScrolledUp) {
      scrollToBottom("auto");
    }
  }, [
    messages.length,
    lastMsg?.content,
    lastMsg?.toolCalls?.length,
    lastMsg?.pendingApproval?.approvalId,
    userScrolledUp,
    scrollToBottom,
  ]);

  return (
    <div className="relative flex-1 min-h-0">
      <div
        ref={containerRef}
        onScroll={handleScroll}
        className="h-full overflow-y-auto px-6 py-3"
      >
        <div className="max-w-2xl mx-auto pb-4">
          {messages.map((msg) => (
            <MessageItem
              key={msg.id}
              message={msg}
              onDecideApproval={onDecideApproval}
              onForkFromHere={onForkFromHere}
              onContinueIncomplete={onContinueIncomplete}
            />
          ))}
        </div>
      </div>

      {userScrolledUp && (
        <button
          type="button"
          onClick={() => scrollToBottom("smooth")}
          className="absolute bottom-3 left-1/2 -translate-x-1/2 px-3 py-1 rounded-full bg-white/95 dark:bg-zinc-800/95 border border-black/[0.08] dark:border-white/[0.1] shadow-md text-xs text-zinc-600 dark:text-zinc-200 flex items-center gap-1 hover:scale-105 transition-transform"
        >
          <ArrowDown className="w-3.5 h-3.5" />
          <span>回到底部</span>
        </button>
      )}
    </div>
  );
};
```

## **2.9 `src/components/Sidebar.tsx`（覆盖：融合本地与跨平台服务端会话标签）**

```
import React from "react";
import { Trash2, Pin, PinOff } from "lucide-react";
import { ChatThread } from "../types";

interface SidebarProps {
  mode: "pinned" | "floating";
  threads: ChatThread[];
  activeThreadId: string | null;
  onSelectThread: (id: string) => void;
  onDeleteThread: (id: string) => void;
  onTogglePin: () => void;
  onMouseLeaveFloating?: () => void;
}

export const Sidebar: React.FC<SidebarProps> = ({
  mode,
  threads,
  activeThreadId,
  onSelectThread,
  onDeleteThread,
  onTogglePin,
  onMouseLeaveFloating,
}) => {
  const isFloating = mode === "floating";

  const containerClass = isFloating
    ? "fixed left-2.5 top-12 bottom-3 w-60 rounded-2xl bg-white/90 dark:bg-zinc-900/90 backdrop-blur-2xl shadow-2xl border border-black/[0.08] dark:border-white/[0.1] flex flex-col select-none z-40"
    : "w-56 shrink-0 h-full flex flex-col border-r border-black/[0.06] dark:border-white/[0.07] bg-transparent select-none";

  return (
    <aside
      onMouseLeave={isFloating ? onMouseLeaveFloating : undefined}
      className={containerClass}
    >
      <div
        data-tauri-drag-region={!isFloating ? true : undefined}
        className={`flex items-center justify-between px-3 ${
          isFloating ? "h-9 pt-1" : "h-11 pl-[76px]"
        } shrink-0`}
      >
        <span className="text-[11px] font-medium text-zinc-400 dark:text-zinc-500">
          历史对话
        </span>
        <button
          type="button"
          onClick={onTogglePin}
          title={isFloating ? "固定侧边栏 (⌘B)" : "收起侧边栏 (⌘B)"}
          className="p-1 rounded-md text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 hover:bg-black/[0.05] dark:hover:bg-white/[0.07] transition-colors"
        >
          {isFloating ? (
            <Pin className="w-3.5 h-3.5" />
          ) : (
            <PinOff className="w-3.5 h-3.5" />
          )}
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-2 py-1.5 space-y-0.5">
        {threads.map((thread) => {
          const active = thread.id === activeThreadId;
          const badge =
            thread.source && thread.source !== "local" && thread.source !== "api"
              ? thread.source.toUpperCase().slice(0, 4)
              : null;

          return (
            <div
              key={thread.id}
              onClick={() => onSelectThread(thread.id)}
              className={`group flex items-center justify-between px-2.5 py-1.5 rounded-lg text-[13px] cursor-pointer transition-colors ${
                active
                  ? "bg-black/[0.07] dark:bg-white/[0.11] text-zinc-900 dark:text-zinc-100 font-medium"
                  : "text-zinc-600 dark:text-zinc-400 hover:bg-black/[0.04] dark:hover:bg-white/[0.05]"
              }`}
            >
              <div className="flex items-center gap-1.5 min-w-0 pr-1">
                <span className="truncate">{thread.title || "新对话"}</span>
                {badge && (
                  <span className="text-[9px] px-1 py-0.2 rounded bg-black/[0.05] dark:bg-white/[0.08] text-zinc-400 font-mono shrink-0">
                    {badge}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onDeleteThread(thread.id);
                }}
                title="删除"
                className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-black/[0.07] dark:hover:bg-white/[0.1] text-zinc-400 hover:text-rose-500 transition-all shrink-0"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            </div>
          );
        })}
      </div>
    </aside>
  );
};
```

## **2.10 `src/components/CommandPalette.tsx`（覆盖：修复全量检索 \+ 模型切换、工作目录与 Cron 入口）**

x  
import React, { useState, useEffect, useRef, useMemo } from "react";  
import {  
Search,  
Plus,  
PanelLeft,  
SlidersHorizontal,  
RefreshCw,  
Server,  
MessageSquare,  
Clock,  
Cpu,  
FolderOpen,  
} from "lucide-react";  
import {  
ChatThread,  
ConnectionStatus,  
ModelOption,  
ProfilePublic,  
} from "../types";

interface CommandPaletteProps {  
open: boolean;  
onClose: () \=\> void;  
profiles: ProfilePublic\[\];  
activeProfileId: string;  
connection: ConnectionStatus \| null;  
models: ModelOption\[\];  
currentModelOverride: string \| null;  
threads: ChatThread\[\];  
sidebarPinned: boolean;  
onNewChat: () \=\> void;  
onToggleSidebarPin: () \=\> void;  
onSelectProfile: (id: string) \=\> void;  
onSelectThread: (id: string) \=\> void;  
onSelectModelOverride: (modelId: string \| null) \=\> void;  
onSetWorkingDir: (dir: string \| null) \=\> void;  
onOpenJobsSheet: () \=\> void;  
onRefreshHealth: () \=\> void;  
onOpenConfig: () \=\> void;  
}

interface PaletteAction {  
id: string;  
label: string;  
hint?: string;  
icon: React.ReactNode;  
run: () \=\> void;  
}

export const CommandPalette: React.FC \= ({  
open,  
onClose,  
profiles,  
activeProfileId,  
connection,  
models,  
currentModelOverride,  
threads,  
sidebarPinned,  
onNewChat,  
onToggleSidebarPin,  
onSelectProfile,  
onSelectThread,  
onSelectModelOverride,  
onSetWorkingDir,  
onOpenJobsSheet,  
onRefreshHealth,  
onOpenConfig,  
}) \=\> {  
const \[query, setQuery\] \= useState("");  
const \[selectedIndex, setSelectedIndex\] \= useState(0);  
const \[cwdInputMode, setCwdInputMode\] \= useState(false);  
const inputRef \= useRef(null);

useEffect(() \=\> {  
if (open) {  
setQuery("");  
setSelectedIndex(0);  
setCwdInputMode(false);  
setTimeout(() \=\> inputRef.current?.focus(), 10);  
}  
}, \[open\]);

const actions \= useMemo\<PaletteAction\[\]\>(() \=\> {  
const q \= query.trim().toLowerCase();

```
const baseList: PaletteAction[] = [
  {
    id: "new-chat",
    label: "新建对话",
    hint: "⌘N",
    icon: <Plus className="w-4 h-4" />,
    run: () => {
      onNewChat();
      onClose();
    },
  },
  {
    id: "open-jobs",
    label: "定时自动化任务 (Cron Jobs)",
    hint: "/jobs",
    icon: <Clock className="w-4 h-4" />,
    run: () => {
      onClose();
      onOpenJobsSheet();
    },
  },
  {
    id: "set-cwd",
    label: "设置当前会话工作目录 (Working Directory)...",
    hint: "/cwd",
    icon: <FolderOpen className="w-4 h-4" />,
    run: () => {
      setCwdInputMode(true);
      setQuery("");
    },
  },
  {
    id: "toggle-sidebar",
    label: sidebarPinned ? "收起历史侧边栏" : "固定显示历史侧边栏",
    hint: "⌘B",
    icon: <PanelLeft className="w-4 h-4" />,
    run: () => {
      onToggleSidebarPin();
      onClose();
    },
  },
  {
    id: "open-config",
    label: "编辑 config.toml 节点与密钥配置",
    hint: "⌘,",
    icon: <SlidersHorizontal className="w-4 h-4" />,
    run: () => {
      onOpenConfig();
      onClose();
    },
  },
  {
    id: "refresh-health",
    label: "重新检测 Hermes 连接与能力状态",
    hint: connection?.ok
      ? `${connection.latencyMs ?? "-"}ms`
      : "未连通",
    icon: <RefreshCw className="w-4 h-4" />,
    run: () => {
      onRefreshHealth();
      onClose();
    },
  },
];

profiles.forEach((p) => {
  const isCurrent = p.id === activeProfileId;
  baseList.push({
    id: `profile-${p.id}`,
    label: `切换节点：${p.name}${p.hasSshTunnel ? " (SSH)" : ""}`,
    hint: isCurrent ? "当前节点" : p.model,
    icon: <Server className="w-4 h-4" />,
    run: () => {
      if (!isCurrent) onSelectProfile(p.id);
      onClose();
    },
  });
});

if (currentModelOverride) {
  baseList.push({
    id: "model-reset",
    label: "恢复节点默认模型",
    hint: currentModelOverride,
    icon: <Cpu className="w-4 h-4" />,
    run: () => {
      onSelectModelOverride(null);
      onClose();
    },
  });
}

models.slice(0, 25).forEach((m) => {
  baseList.push({
    id: `model-${m.id}`,
    label: `切换当前会话模型：${m.label}`,
    hint: m.provider || "model",
    icon: <Cpu className="w-4 h-4" />,
    run: () => {
      onSelectModelOverride(m.id);
      onClose();
    },
  });
});

// 修复 BUG-07：有查询词时在全量会话上过滤后再切片
const matchedThreads = q
  ? threads
      .filter((t) => (t.title || "新对话").toLowerCase().includes(q))
      .slice(0, 20)
  : threads.slice(0, 12);

const threadActions: PaletteAction[] = matchedThreads.map((t) => ({
  id: `thread-${t.id}`,
  label: `跳转对话：${t.title || "新对话"}`,
  hint: t.source && t.source !== "local" ? t.source : "历史",
  icon: <MessageSquare className="w-4 h-4" />,
  run: () => {
    onSelectThread(t.id);
    onClose();
  },
}));

if (!q) {
  return [...baseList, ...threadActions];
}

const filteredBase = baseList.filter(
  (a) =>
    a.label.toLowerCase().includes(q) ||
    (a.hint && a.hint.toLowerCase().includes(q))
);
retur
```

n \[...filteredBase, ...threadActions\];  
}, \[  
query,  
sidebarPinned,  
connection,  
profiles,  
activeProfileId,  
models,  
currentModelOverride,  
threads,  
onNewChat,  
onOpenJobsSheet,  
onToggleSidebarPin,  
onOpenConfig,  
onRefreshHealth,  
onSelectProfile,  
onSelectModelOverride,  
onSelectThread,  
onClose,  
\]);

useEffect(() \=\> {  
setSelectedIndex(0);  
}, \[query\]);

if (\!open) return null;

const handleKeyDown \= (e: React.KeyboardEvent) \=\> {  
if (e.key \=== "Escape") {  
e.preventDefault();  
if (cwdInputMode) {  
setCwdInputMode(false);  
setQuery("");  
} else {  
onClose();  
}  
return;  
}  
if (cwdInputMode) {  
if (e.key \=== "Enter") {  
e.preventDefault();  
onSetWorkingDir(query.trim() \|\| null);  
onClose();  
}  
return;  
}  
if (e.key \=== "ArrowDown") {  
e.preventDefault();  
setSelectedIndex((i) \=\> (actions.length ? (i \+ 1\) % actions.length : 0));  
} else if (e.key \=== "ArrowUp") {  
e.preventDefault();  
setSelectedIndex((i) \=\>  
actions.length ? (i \- 1 \+ actions.length) % actions.length : 0  
);  
} else if (e.key \=== "Enter" && actions\[selectedIndex\]) {  
e.preventDefault();  
actions\[selectedIndex\].run();  
}  
};

return (

\<div  
onClick={(e) \=\> e.stopPropagation()}  
onKeyDown={handleKeyDown}  
className="w-full max-w-lg rounded-2xl bg-white/95 dark:bg-zinc-900/95 backdrop-blur-2xl shadow-2xl border border-black/\[0.08\] dark:border-white/\[0.1\] overflow-hidden"  
\>

{cwdInputMode ? (

) : (

)}  
\<input  
ref={inputRef}  
type="text"  
value={query}  
onChange={(e) \=\> setQuery(e.target.value)}  
placeholder={  
cwdInputMode  
? "输入工作目录绝对路径（例如 \~/workspace/my-repo，回车确认，留空清除）..."  
: "搜索命令、切换模型/节点或查找全量历史对话..."  
}  
className="w-full bg-transparent text-sm text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none"  
/\>

```
    {!cwdInputMod
```

