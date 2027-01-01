//! Hermes 1.1.1 tui_gateway/contracts/canonical_{sessions,stored_reads,projections}.py.
//! profile 的访问凭据是本连接，目录里的 name、path、canonical_session 都不是授权。
use super::{turn::Approval, NativeGatewayTransport, RpcError, CLOSED, IDENTITY};
use crate::bots::{self, BotSummary, BotsWorkspaceState};
use crate::hermes::{ApiFailure, SendMessagePayload};
use crate::management::{
    self, RemoteMessageItem, SessionsPageResult, WorkspaceCatalog,
};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PausedUnknown {
    pub session_id: String,
    pub admission_id: String,
    pub execution_generation: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detected_at_ms: Option<i64>,
}

fn summarize_visible_prompt(row: &Value) -> Option<String> {
    if row["display_kind"].as_str() == Some("hidden") {
        return None;
    }
    let raw = row["text"].as_str()?.trim();
    if raw.is_empty() {
        return None;
    }
    let visible = [
        "<context_",
        "<attached_file",
        "<pasted_text",
        "<quoted_excerpt",
        "<inline_plan_annotations",
        "<planning_mode_constraint",
    ]
    .iter()
    .filter_map(|tag| raw.find(tag))
    .min()
    .map(|idx| &raw[..idx])
    .unwrap_or(raw)
    .split_whitespace()
    .collect::<Vec<_>>()
    .join(" ");
    if visible.is_empty() {
        return None;
    }
    let mut chars = visible.chars();
    let head: String = chars.by_ref().take(48).collect();
    Some(if chars.next().is_some() {
        format!("{head}…")
    } else {
        head
    })
}

fn fork_request_id() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};
    static SEQ: AtomicU64 = AtomicU64::new(1);
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or_default();
    format!(
        "dermes_fork_{}_{}_{}",
        std::process::id(),
        ts,
        SEQ.fetch_add(1, Ordering::Relaxed)
    )
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct LoadedSessionDetail {
    pub messages: Vec<RemoteMessageItem>,
    pub session_id: Option<String>,
    pub paused_unknown: Option<PausedUnknown>,
    pub approvals: Vec<Approval>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub clarifies: Vec<super::turn::Clarify>,
    pub read_only: Option<bool>,
    pub no_tools: bool,
    pub model: Option<String>,
    pub provider: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(untagged)]
pub enum SessionFailure {
    Message(String),
    #[serde(rename_all = "camelCase")]
    Refusal {
        operation: &'static str,
        profile_id: String,
        bot_id: String,
        reason: String,
        code: i64,
        message: String,
    },
}

impl From<String> for SessionFailure {
    fn from(value: String) -> Self { Self::Message(value) }
}
impl From<&str> for SessionFailure {
    fn from(value: &str) -> Self { Self::Message(value.into()) }
}
impl std::fmt::Display for SessionFailure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Message(text) | Self::Refusal { message: text, .. } => f.write_str(text),
        }
    }
}
impl From<SessionFailure> for String {
    fn from(value: SessionFailure) -> Self { value.to_string() }
}

impl From<RpcError> for ApiFailure {
    fn from(error: RpcError) -> Self {
        match error {
            RpcError::Disconnected => CLOSED.to_owned().into(),
            RpcError::Timeout => "请求超时，执行结果尚未确认，未自动重发".to_owned().into(),
            RpcError::Refused {
                code,
                message,
                data,
            } => {
                let reason = data
                    .as_ref()
                    .and_then(|d| d["reason"].as_str())
                    .unwrap_or(&message)
                    .to_owned();
                // Never echo free-form diagnostic text (may include credentials or paths).
                let reason = if !reason.is_empty()
                    && reason.len() <= 64
                    && reason.bytes().all(|b| b.is_ascii_lowercase() || b == b'_')
                {
                    reason
                } else {
                    "rpc_refused".into()
                };
                let explanation = match reason.as_str() {
                    "session_read_only" => "此会话只读，不能在原会话提交",
                    "storage_unavailable" => "网关无法访问会话存储，请在原节点核实",
                    "not_found" => "网关未找到可访问的目标，请核实原分身和会话",
                    "permission_denied" => "没有权限执行此操作",
                    "unknown_execution" => "上次执行结果未知，请重新打开会话核实",
                    "provider_reauth_required" => "目标渠道需要重新认证，请先在 Hermes 中登录或选择其他渠道",
                    "model_resolution_failed" => "无法使用所选渠道或模型，请核对渠道和模型名称",
                    "session_busy" => "会话正在运行，请稍后操作",
                    "stale_generation" | "revision_conflict" => "会话已变化，请重新打开后核实",
                    _ if code == -32601 => "服务端不支持此操作",
                    _ => "服务端拒绝了请求",
                };
                Self {
                    message: format!("{explanation}（{reason}，{code}）"),
                    status: None,
                    code: Some(reason),
                }
            }
        }
    }
}

pub(super) fn required<'a>(value: &'a Value, key: &str) -> Result<&'a str, String> {
    value[key]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| format!("服务端未返回有效的 {key}"))
}

fn next_cursor(page: &Value, previous: Option<&str>) -> Result<Option<String>, String> {
    if page["next_cursor"].is_null() {
        return Ok(None);
    }
    let next = required(page, "next_cursor")?;
    if Some(next) == previous {
        return Err("会话分页游标没有前进".into());
    }
    Ok(Some(next.into()))
}

// session_controls._resume_local_info exposes only desktop_protocol on a history
// mount. No session source means no runnable route, even without a read_only flag.
pub(super) fn read_only(snapshot: &Value) -> bool {
    let info = &snapshot["info"];
    info["archived"] == true || info["read_only"] == true || required(info, "source").is_err()
}

impl NativeGatewayTransport {
    pub(crate) fn meta(&self) -> &Value {
        self.connection
            .runtime_meta
            .get()
            .expect("握手完成后才会进入连接池")
    }

    async fn read_rpc(&self, operation: &'static str, params: Value) -> Result<Value, SessionFailure> {
        self.connection.call(operation, params).await.map_err(|error| {
            let code = match &error {
                RpcError::Refused { code, .. } => *code,
                _ => return SessionFailure::Message(ApiFailure::from(error).message),
            };
            let failure = ApiFailure::from(error);
            SessionFailure::Refusal {
                operation, profile_id: self.profile.id.clone(), bot_id: self.bot.clone(), code,
                reason: failure.code.unwrap_or_default(), message: failure.message,
            }
        })
    }

    pub(crate) async fn rpc(&self, method: &str, params: Value) -> Result<Value, String> {
        self.connection
            .call(method, params)
            .await
            .map_err(|e| ApiFailure::from(e).message)
    }

    pub(super) fn check_ref(&self, value: &Value, session: &str) -> Result<(), String> {
        if value["ref"]["profile_id"] != self.meta()["profile_id"]
            || value["ref"]["session_id"] != session
        {
            return Err("回执不属于目标分身和会话".into());
        }
        Ok(())
    }

    pub(super) fn paused(&self, snapshot: &Value) -> Result<Option<PausedUnknown>, String> {
        let sid = required(snapshot, "session_id")?;
        let pending = snapshot["pending"]
            .as_array()
            .ok_or("无法核实会话未决状态")?;
        for row in pending {
            if row["status"] == "unknown" {
                self.check_ref(row, sid)?;
                let detected_at_ms = row["detached_hold"]["first_detected_at"]
                    .as_f64()
                    .filter(|t| t.is_finite() && *t > 0.0)
                    .map(|t| (t * 1000.0) as i64);
                return Ok(Some(PausedUnknown {
                    session_id: sid.into(),
                    admission_id: required(row, "admission_id")?.into(),
                    execution_generation: row["execution_generation"]
                        .as_i64()
                        .ok_or("未决轮次缺少执行代次")?,
                    text: summarize_visible_prompt(row),
                    detected_at_ms,
                }));
            }
        }
        Ok(None)
    }

    pub(super) async fn resume(&self, session: &str) -> Result<Value, String> {
        Ok(self.resume_detail(session).await?)
    }

    async fn resume_detail(&self, session: &str) -> Result<Value, SessionFailure> {
        if session.trim().is_empty() {
            return Err("会话标识为空".into());
        }
        // 物理历史 id 在压缩后可映射到逻辑 owner，后续操作只能使用本次挂载的 session_id。
        let snapshot = self
            .read_rpc(
                "session.resume",
                json!({"session_id":session,"omit_messages":true}),
            )
            .await?;
        Ok(self.validate_snapshot(snapshot)?)
    }

    fn validate_snapshot(&self, snapshot: Value) -> Result<Value, String> {
        required(&snapshot, "session_id")?;
        let info = &snapshot["info"];
        if !info["profile_id"].is_null() && info["profile_id"] != self.meta()["profile_id"] {
            return Err(IDENTITY.into());
        }
        if !snapshot["pending"].is_array()
            || !snapshot["prompts"].is_array()
            || !snapshot["execution_generation"].is_i64()
        {
            return Err("无法核实会话状态，操作已停止".into());
        }
        Ok(snapshot)
    }

    pub(super) async fn create_snapshot(
        &self,
        payload: Option<&SendMessagePayload>,
        main: bool,
    ) -> Result<Value, String> {
        let desc = &self.meta()["session_create"];
        if !desc["sources"]
            .as_array()
            .is_some_and(|a| a.iter().any(|v| v == "tui"))
        {
            return Err("当前服务端不支持新建终端会话".into());
        }
        let supports = |name: &str| {
            desc["parameters"]
                .as_array()
                .is_some_and(|a| a.iter().any(|v| v == name))
        };
        let mut params = json!({"source":"tui"});
        if supports("client") {
            params["client"] = json!({"name":"dermes","version":env!("CARGO_PKG_VERSION")});
        }
        if main {
            if !supports("title") {
                return Err("无法安全绑定永久主对话".into());
            }
            params["title"] = json!("Bot Chat");
            if supports("follow_profile_config") {
                params["follow_profile_config"] = json!(true);
            }
        }
        if let Some(p) = payload {
            // Do not broaden the original session's authority when rewriting a turn.
            if p.no_tools {
                if !supports("toolsets") {
                    return Err("无法为分支禁用工具，已停止发送".into());
                }
                params["toolsets"] = json!([]);
            }
            if supports("request_id") {
                params["request_id"] = json!(p.request_id);
            }
            if let Some(dir) = p.working_dir.as_deref().filter(|s| !s.is_empty()) {
                if !supports("cwd") {
                    return Err("服务端不支持指定工作目录".into());
                }
                params["cwd"] = if self.local_home.is_some() {
                    json!(crate::hermes::expand_tilde(dir))
                } else {
                    json!(dir)
                };
            }
        }
        let snapshot = self.rpc("session.create", params).await?;
        self.validate_snapshot(snapshot)
    }

    pub(crate) async fn create(&self, main: bool) -> Result<String, String> {
        if main {
            // session_controls.list_sessions: title 单独使用，可以找到隐藏的 Bot Chat。
            let result = self
                .rpc("session.list", json!({"title":"Bot Chat"}))
                .await?;
            let rows = result["sessions"]
                .as_array()
                .ok_or("主对话查询未返回会话列表")?;
            if rows.len() > 1 {
                return Err("无法确认唯一主对话".into());
            }
            if let Some(row) = rows.first() {
                return Ok(required(row, "session_id")?.into());
            }
        }
        Ok(required(&self.create_snapshot(None, main).await?, "session_id")?.into())
    }

    pub(crate) async fn sessions(
        &self,
        limit: u32,
        offset: u32,
        cursor: Option<&str>,
    ) -> Result<SessionsPageResult, SessionFailure> {
        if !(1..=200).contains(&limit) || (offset > 0) != cursor.is_some() {
            return Err("缺少有效分页游标，请刷新会话列表".into());
        }
        let mut params = json!({"scope":"stored","limit":limit,"picker":true});
        if let Some(token) = cursor {
            params["cursor"] = json!(token);
        }
        let result = self.read_rpc("session.list", params).await?;
        if result["scope"] != "stored" || !result["sessions"].is_array() {
            return Err("无效的历史列表".into());
        }
        let next_cursor = next_cursor(&result, cursor)?;
        let mut sessions = management::parse_session_rows(&result, true);
        sessions.retain(|s| !management::is_internal_source(&s.source));
        // A roster from the primary connection can omit secondary canonical_session
        // even when the hidden Bot Chat exists. Ask only the target's authorized socket.
        // A title lookup on a legacy row can adopt it, so reserve that for first send.
        let canonical_session_id = if offset == 0 && self.bot != "default" {
            let roster = self
                .read_rpc("profiles.list", json!({"include_sessions":true}))
                .await?;
            roster["profiles"]
                .as_array()
                .ok_or("未返回分身目录")?
                .iter()
                .find(|row| row["name"] == self.bot)
                .and_then(|row| required(&row["canonical_session"], "id").ok())
                .map(str::to_owned)
        } else {
            None
        };
        Ok(SessionsPageResult {
            canonical_session_id,
            status: "ok",
            sessions,
            has_more: next_cursor.is_some(),
            next_cursor,
            next_offset: offset.checked_add(limit).ok_or("分页越界")?,
            error: None,
        })
    }

    pub(crate) async fn bots(&self) -> Result<BotsWorkspaceState, String> {
        let list = self
            .rpc("profiles.list", json!({"include_sessions":true}))
            .await?;
        let mut bots = vec![];
        let mut canonical_sessions = BTreeMap::new();
        let mut seen = HashSet::new();
        for row in list["profiles"].as_array().ok_or("未返回分身目录")? {
            let Some(raw) = row["name"].as_str() else {
                continue;
            };
            let Ok(id) = bots::validate_bot_id(raw) else {
                continue;
            };
            if id != raw || !seen.insert(id.clone()) {
                continue;
            }
            let is_default = id == "default";
            let soul = self
                .local_home
                .as_ref()
                .and_then(|home| {
                    let (root, target) = super::local_target(home, &id).ok()?;
                    if !std::path::Path::new(&target)
                        .join("SOUL.md")
                        .symlink_metadata()
                        .ok()?
                        .is_file()
                    {
                        return None;
                    }
                    bots::read_local_bot_soul_in(&root, &id).ok()
                })
                .unwrap_or_default();
            if let Ok(sid) = required(&row["canonical_session"], "id") {
                canonical_sessions.insert(id.clone(), sid.into());
            }
            let local = self.local_home.as_ref().filter(|_| !is_default).and_then(|home| {
                let (_, dir) = super::local_target(home, &id).ok()?;
                Some(bots::named_bot(std::path::Path::new(&dir), &id))
            });
            let binding = |key: &str| required(row, key).ok().map(str::to_owned);
            bots.push(BotSummary {
                name: if is_default {
                    "Hermes".into()
                } else {
                    required(&row["ui_meta"]["hermes-bots"], "title")
                        .or_else(|_| required(row, "display_name"))
                        .unwrap_or(raw)
                        .into()
                },
                description: required(row, "description")
                    .map(str::to_string)
                    .unwrap_or_else(|_| bots::description_in("", &soul)),
                model: local.as_ref().map_or_else(|| binding("model"), |b| b.model.clone()),
                provider: local.as_ref().map_or_else(|| binding("provider"), |b| b.provider.clone()),
                reasoning_effort: local.as_ref().map_or_else(|| binding("reasoning_effort"), |b| b.reasoning_effort.clone()),
                is_default,
                has_soul: !soul.trim().is_empty(),
                busy: row["busy"] == true
                    || row["canonical_session"]["running"] == true
                    || row["last_session"]["running"] == true,
                id,
            });
        }
        bots.sort_by_key(|bot| !bot.is_default);
        Ok(BotsWorkspaceState {
            bots,
            canonical_sessions,
            is_local_gateway: self.local_home.is_some(),
            multiplex_enabled: true,
            unauthorized_bot: None,
        })
    }

    pub(crate) async fn catalog(&self, include_sessions: bool) -> Result<WorkspaceCatalog, String> {
        let options = self.rpc("model.options", json!({})).await?;
        let mut catalog = management::model_catalog(&options, &self.profile.reasoning_models);
        if include_sessions {
            catalog.remote_sessions = self.sessions(50, 0, None).await?.sessions;
        }
        Ok(catalog)
    }

    pub(crate) async fn transcript(&self, session: &str) -> Result<Vec<RemoteMessageItem>, SessionFailure> {
        // oldest 的末页仍带轮询游标。latest 才以 null 结束，每页内始终按时间正序。
        let mut params = json!({"session_id":session,"limit":200,"order":"latest"});
        let mut pages = Vec::new();
        let mut seen = HashSet::new();
        loop {
            let mut page = self.read_rpc("session.transcript", params.clone()).await?;
            if page["session_id"] != session {
                return Err("历史页不属于所选会话".into());
            }
            if page["reset"] == true {
                pages.clear();
            }
            let mut rows = page["rows"].take();
            for row in rows.as_array_mut().ok_or("无效的历史消息页")? {
                if row["text"].is_string() {
                    row["content"] = row["text"].take();
                }
                if row["truncated"] == true {
                    row["content"] = json!(format!(
                        "{}…（服务端截断）",
                        row["content"].as_str().unwrap_or_default()
                    ));
                }
                if !row["row_id"].is_null() {
                    row["id"] = row["row_id"].take();
                }
            }
            pages.push(rows);
            let Some(token) = next_cursor(&page, params["cursor"].as_str())? else {
                break;
            };
            if !seen.insert(token.clone()) {
                return Err("历史分页游标重复".into());
            }
            params["cursor"] = json!(token);
        }
        let rows = pages
            .into_iter()
            .rev()
            .flat_map(|page| match page {
                Value::Array(rows) => rows,
                _ => unreachable!(),
            })
            .collect();
        Ok(management::parse_messages(&Value::Array(rows)))
    }

    pub(crate) async fn detail(&self, id: &str) -> Result<LoadedSessionDetail, SessionFailure> {
        let snapshot = self.resume_detail(id).await?;
        let sid = required(&snapshot, "session_id")?;
        let paused_unknown = self.paused(&snapshot)?;
        let approvals = self.pending_approvals(&snapshot).await?;
        let clarifies = self.pending_clarifies(&snapshot)?;
        let info = &snapshot["info"];
        Ok(LoadedSessionDetail {
            messages: self.transcript(sid).await?,
            session_id: Some(sid.into()),
            paused_unknown,
            approvals,
            clarifies,
            read_only: Some(read_only(&snapshot)),
            no_tools: info["tool_count"].as_u64() == Some(0),
            model: required(info, "model").ok().map(str::to_owned),
            provider: required(info, "provider").ok().map(str::to_owned),
        })
    }

    pub(crate) async fn resolve(
        &self,
        session: &str,
        admission: &str,
        generation: i64,
    ) -> Result<(), String> {
        let snapshot = self.resume(session).await?;
        if read_only(&snapshot) {
            return Err("只读会话无法解锁".into());
        }
        let paused = self
            .paused(&snapshot)?
            .ok_or("未决状态已变化，请重新打开会话")?;
        if paused.session_id != session
            || paused.admission_id != admission
            || paused.execution_generation != generation
        {
            return Err("未决轮次或代次已变化，未执行解锁".into());
        }
        let params = json!({
            "session_id":session, "admission_id":admission, "execution_generation":generation
        });
        let result = self.rpc("prompt.resolve_unknown", params).await?;
        self.check_ref(&result, session)?;
        if result["admission_id"] != admission || result["status"] != "terminal" {
            return Err("未确认未决轮次已解锁".into());
        }
        Ok(())
    }

    // Hermes resolves the frozen session provider before applying a one-turn
    // model_override. A user pick must move the route itself, even when the
    // old provider can no longer authenticate. Never persist an inferred route.
    pub(super) async fn select_model(
        &self, before: Value, id: &str, request: &str, model: Option<&str>,
        provider: Option<&str>, current: impl FnOnce() -> bool,
    ) -> Result<Value, String> {
        let scoped = |snap: &Value| {
            snap["session_id"] == id && snap["authority_epoch"] == self.meta()["authority_epoch"]
                && snap["info"]["profile_id"] == self.meta()["profile_id"]
                && !read_only(snap)
        };
        if !scoped(&before) || !current() || before["running"] != false
            || before["pending"] != json!([]) || before["prompts"] != json!([])
            || before["queue_held"] == true
            || !(before["open_requests"].is_null() || before["open_requests"] == json!([]))
        {
            return Err("会话已变化、只读或正在运行，无法切换模型".into());
        }
        let revision = before["revision"].as_u64().ok_or("缺少会话修订号")?;
        let generation = before["execution_generation"].as_u64().ok_or("缺少会话代次")?;
        let matches = |snap: &Value| {
            model.is_some_and(|m| snap["info"]["model"] == m)
                && provider.is_none_or(|p| snap["info"]["provider"] == p)
        };
        if matches(&before) {
            return Ok(before);
        }
        if model.is_some_and(|m| m.trim().is_empty() || m.eq_ignore_ascii_case("reset")) {
            return Err("无效的模型名称".into());
        }
        let mut payload = json!({"model":model.unwrap_or("reset")});
        if let (Some(_), Some(p)) = (model, provider) {
            payload["provider"] = json!(p);
        }
        let result = self.rpc("session.mutate", json!({
            "session_id":id, "request_id":request, "operation":"model","payload":payload,
            "expected_revision":revision, "expected_generation":generation
        })).await?;
        if result["status"] == "confirmation_required" {
            return Err("此模型需要额外确认，请先在 Hermes 中确认后重新打开会话".into());
        }
        let noop = result["status"] == "noop";
        if result["status"] == "deferred" {
            return Err("网关已延后切换，请等待会话空闲后重新打开核实".into());
        }
        if !noop && (result["session_id"] != id || result["operation"] != "model"
            || result["revision"].as_u64().is_none_or(|n| n <= revision))
        {
            return Err("未确认模型切换，请重新打开会话核实".into());
        }
        let after = self.resume(id).await?;
        if !scoped(&after) || (!noop && after["revision"] != result["revision"])
            || (model.is_some() && !matches(&after))
            || required(&after["info"], "model").is_err()
            || after["info"]["model"] != result["model"]
        {
            return Err("网关返回的模型与选择不符，请重新打开会话核实".into());
        }
        Ok(after)
    }

    pub(crate) async fn switch_model(
        &self, id: &str, request: &str, model: Option<&str>, provider: Option<&str>,
        current: impl FnOnce() -> bool,
    ) -> Result<Value, String> {
        let snapshot = self.resume(id).await?;
        let after = self.select_model(snapshot, id, request, model, provider, current).await?;
        Ok(json!({"model":after["info"]["model"],"provider":after["info"]["provider"]}))
    }

    pub(crate) async fn compact(&self, id: &str, request: &str, current: impl FnOnce() -> bool) -> Result<String, String> {
        // /compact 是 CLI 的 compress 别名，但共享网关 session_commands.command_verdict
        // 不开放它。使用 session_mutation_compress 的正式入口，绝不作为文字提交。
        let snapshot = self.resume(id).await?;
        let sid = required(&snapshot, "session_id")?;
        if read_only(&snapshot) {
            return Err("只读会话无法压缩".into());
        }
        if self.paused(&snapshot)?.is_some() {
            return Err("存在结果未知的轮次，请先核实".into());
        }
        if !current() || sid != id || snapshot["authority_epoch"] != self.meta()["authority_epoch"]
            || snapshot["info"]["profile_id"] != self.meta()["profile_id"]
            || snapshot["running"] != false || snapshot["pending"] != json!([])
            || snapshot["prompts"] != json!([]) || snapshot["queue_held"] == true
            || !(snapshot["open_requests"].is_null() || snapshot["open_requests"] == json!([]))
        {
            return Err("会话已变化或正在运行，未执行压缩".into());
        }
        let generation = snapshot["execution_generation"].as_u64().ok_or("缺少会话代次")?;
        let revision = snapshot["revision"]
            .as_u64()
            .ok_or("缺少会话修订号，无法压缩")?;
        let params = json!({
            "session_id":sid, "request_id":request, "operation":"compress","payload":{},
            "expected_revision":revision, "expected_generation":snapshot["execution_generation"]
        });
        let result = self.rpc("session.mutate", params).await?;
        if result["session_id"] != sid || result["operation"] != "compress" {
            return Err("压缩回执不匹配".into());
        }
        match result["status"].as_str() {
            Some("noop") => Ok("上下文无需压缩".into()),
            None | Some("compressed")
                if result["revision"].as_u64().is_some_and(|n| n > revision)
                    && result["execution_generation"].as_u64().is_some_and(|n| n > generation)
                    && required(&result, "target_session_id").is_ok() =>
            {
                Ok("已压缩当前会话的上下文".into())
            }
            _ => Err("服务端未确认压缩完成，请检查原会话".into()),
        }
    }

    pub(crate) async fn fork_session(
        &self,
        id: &str,
        title: Option<&str>,
    ) -> Result<Option<String>, String> {
        let snapshot = self.resume(id).await?;
        let sid = required(&snapshot, "session_id")?;
        if read_only(&snapshot) {
            return Err("只读会话无法在服务端派生分支".into());
        }
        if self.paused(&snapshot)?.is_some() {
            return Err("存在结果未知的轮次，请先核实".into());
        }
        let req_id = fork_request_id();
        let clean_title = title.map(str::trim).filter(|s| !s.is_empty());
        let mut branch_params = json!({
            "session_id": sid,
            "idempotency_key": req_id,
        });
        if let Some(name) = clean_title {
            branch_params["name"] = json!(name);
        }
        match self.connection.call("session.branch", branch_params).await {
            Ok(reply) => {
                let child = required(&reply, "stored_session_id")
                    .or_else(|_| required(&reply, "session_id"))?;
                return Ok(Some(child.into()));
            }
            Err(RpcError::Refused { code: -32601, .. }) => {}
            Err(err) => return Err(ApiFailure::from(err).message),
        }

        // 共享网关 authority WS 通过 session.mutate(operation = "branch") 派生会话。
        // 若网关未暴露 revision 或同样返回 -32601，平滑返回 Ok(None) 由前端回退本地补种。
        let (Some(revision), Some(generation)) = (
            snapshot["revision"].as_u64(),
            snapshot["execution_generation"].as_i64(),
        ) else {
            return Ok(None);
        };
        let mut payload = json!({});
        if let Some(name) = clean_title {
            payload["title"] = json!(name);
        }
        let mutate_params = json!({
            "session_id": sid,
            "request_id": req_id,
            "operation": "branch",
            "payload": payload,
            "expected_revision": revision,
            "expected_generation": generation,
        });
        match self.connection.call("session.mutate", mutate_params).await {
            Ok(reply) => {
                let child = required(&reply, "branched_session_id")
                    .or_else(|_| required(&reply, "session_id"))?;
                Ok(Some(child.into()))
            }
            Err(RpcError::Refused { code: -32601, .. }) => Ok(None),
            Err(err) => Err(ApiFailure::from(err).message),
        }
    }
}
