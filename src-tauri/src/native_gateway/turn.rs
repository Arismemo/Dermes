//! A connection is shared by sessions. Each turn owns one subscription and one admission.
//! No call in this module re-enters the router, even after a transport failure.
use super::business::{read_only, required};
use super::{NativeGatewayTransport, CLOSED};
use crate::hermes::{self, ApiFailure, SendMessagePayload, StreamEvent};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use tauri::ipc::Channel;
use tokio::sync::Mutex;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Approval {
    approval_id: String,
    execution_generation: i64,
    tool_name: String,
    command_preview: String,
    detail: String,
    choices: Vec<String>,
    #[serde(skip)]
    reverse: Option<Value>,
}

impl Approval {
    fn from_prompt(p: &Value, reverse: Option<Value>, generation: i64) -> Result<Self, String> {
        let key = if reverse.is_some() {
            "request_id"
        } else {
            "prompt_id"
        };
        let approval_id = required(p, key)?.to_owned();
        let choices = ["once", "session", "always", "deny"]
            .into_iter()
            .filter(|&v| {
                let listed = p["choices"].as_array().filter(|a| !a.is_empty());
                if !listed.map_or(matches!(v, "once" | "deny"), |a| a.iter().any(|c| c == v)) {
                    return false;
                }
                if v == "deny" {
                    return true;
                }
                // Multiple scheduled jobs require an explicit index selection that this card cannot collect.
                if p["jobs"].as_array().is_some_and(|a| !a.is_empty()) {
                    return false;
                }
                match v {
                    "session" => p["allow_session"] != false && p["smart_denied"] != true,
                    "always" => p["allow_permanent"] != false && p["smart_denied"] != true,
                    _ => true,
                }
            })
            .map(str::to_owned)
            .collect();
        let tool_name = ["tool_name", "approval_kind", "kind"]
            .iter()
            .find_map(|k| required(p, k).ok())
            .filter(|n| *n != "approval")
            .unwrap_or("terminal")
            .into();
        let command_preview = ["command", "path", "host", "description"]
            .iter()
            .find_map(|k| required(p, k).ok())
            .unwrap_or_default()
            .into();
        let detail = ["description", "why", "risk", "runs_on", "access"]
            .iter()
            .filter_map(|k| required(p, k).ok())
            .collect::<Vec<_>>()
            .join("\n");
        Ok(Self {
            approval_id,
            execution_generation: generation,
            tool_name,
            command_preview,
            detail,
            choices,
            reverse,
        })
    }

    fn event(&self, run: &str) -> StreamEvent {
        StreamEvent::ApprovalRequested {
            run_id: run.into(),
            approval_id: self.approval_id.clone(),
            tool_name: self.tool_name.clone(),
            command_preview: self.command_preview.clone(),
            detail: self.detail.clone(),
            choices: Some(self.choices.clone()),
        }
    }
}

pub(super) struct ActiveTurn {
    pub(super) session: String,
    pub(super) children: super::subagents::Roster,
    admission: String,
    pub(super) generation: Option<i64>,
    pending: HashMap<String, Approval>,
    seen: HashSet<String>,
}

impl NativeGatewayTransport {
    pub(super) fn with_turn<T>(&self, run: &str, f: impl FnOnce(&mut ActiveTurn) -> T) -> Result<T, String> {
        let mut slot = self.turn.lock().unwrap();
        slot.as_mut()
            .filter(|turn| turn.admission == run)
            .map(f)
            .ok_or_else(|| "轮次标识不匹配".into())
    }

    pub(crate) async fn stop(&self, run: &str) -> Result<(), String> {
        let sid = self.with_turn(run, |t| t.session.clone())?;
        let result = self
            .rpc(
                "prompt.cancel",
                json!({"session_id":sid,"admission_id":run}),
            )
            .await?;
        self.check_ref(&result, &sid)?;
        if result["admission_id"] != run {
            return Err("停止回执与当前轮次不匹配".into());
        }
        Ok(())
    }

    pub(crate) async fn steer(&self, run: &str, text: &str) -> Result<(), ApiFailure> {
        let (sid, generation) = self.with_turn(run, |t| (t.session.clone(), t.generation))?;
        // prompt.steer_queued only transfers an existing queued admission into ANOTHER
        // running turn. It accepts no text. Never target the turn ahead of our own.
        let generation = generation.ok_or_else(|| "本轮尚在排队，插话已退回草稿".to_owned())?;
        let result = self
            .connection
            .call(
                "session.steer",
                json!({"session_id":sid,"execution_generation":generation,"text":crate::workspace_refs::literal_prompt(text)}),
            )
            .await?;
        if result["execution_generation"] != generation
            || !matches!(result["status"].as_str(), Some("queued" | "redirected"))
        {
            return Err("本轮未确认插话，文字已退回草稿".to_owned().into());
        }
        Ok(())
    }

    pub(super) async fn pending_approvals(
        &self,
        snapshot: &Value,
    ) -> Result<Vec<Approval>, String> {
        let mut approvals = vec![];
        for prompt in snapshot["prompts"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|p| p["kind"] == "approval")
        {
            let generation = prompt["execution_generation"]
                .as_i64()
                .ok_or("审批缺少执行代次")?;
            if snapshot["execution_generation"] == generation {
                approvals.push(Approval::from_prompt(prompt, None, generation)?);
            }
        }
        if !approvals.is_empty() {
            let pending = self
                .rpc(
                    "approval.pending",
                    json!({"session_id":snapshot["session_id"]}),
                )
                .await?;
            let rows = pending["approvals"].as_array().ok_or("无法核实待审批项")?;
            approvals.retain(|a| rows.iter().any(|p| p["request_id"] == a.approval_id));
        }
        Ok(approvals)
    }

    pub(crate) async fn recover_approval(
        &self,
        sid: &str,
        id: &str,
        generation: i64,
        choice: &str,
    ) -> Result<(), String> {
        let snapshot = self.resume(sid).await?;
        if snapshot["session_id"] != sid || read_only(&snapshot) {
            return Err("审批会话已变化".into());
        }
        if self
            .connection
            .dispatch
            .lock()
            .unwrap()
            .sessions
            .contains_key(sid)
        {
            return Err("请通过当前轮次处理审批".into());
        }
        let prompt = self
            .pending_approvals(&snapshot)
            .await?
            .into_iter()
            .find(|a| a.approval_id == id && a.execution_generation == generation)
            .ok_or("审批已失效")?;
        self.decide(sid, &prompt, choice).await
    }

    async fn decide(&self, sid: &str, a: &Approval, choice: &str) -> Result<(), String> {
        if !a.choices.iter().any(|c| c == choice) {
            return Err("此审批不允许该选项".into());
        }
        if a.reverse.is_some() {
            // A lost/expired reverse RPC is never retried as approval.respond.
            return self
                .connection
                .answer(sid, &a.approval_id, choice)
                .map_err(String::from);
        }
        let result = self
            .rpc(
                "approval.respond",
                json!({"session_id":sid,"prompt_id":a.approval_id,
            "execution_generation":a.execution_generation,"choice":choice}),
            )
            .await?;
        if result["prompt_id"] != a.approval_id || result["status"] != "resolved" {
            return Err("审批已失效或已在其他端处理".into());
        }
        Ok(())
    }

    pub(crate) async fn approve(&self, run: &str, id: &str, choice: &str) -> Result<(), String> {
        let (sid, prompt) = self.with_turn(run, |t| (t.session.clone(), t.pending.remove(id)))?;
        let prompt = prompt.ok_or("审批已处理或已失效")?;
        let result = self.decide(&sid, &prompt, choice).await;
        if result.is_err() {
            self.with_turn(run, |t| {
                t.pending.insert(id.into(), prompt);
            })?;
        }
        result
    }

    async fn submit_params(
        &self,
        p: &SendMessagePayload,
        snapshot: &Value,
    ) -> Result<Value, ApiFailure> {
        let sid = &snapshot["session_id"];
        if p.images.len() > 10 {
            return Err("本次最多可上传 10 张图片".to_owned().into());
        }
        let mut attachments = vec![];
        for image in &p.images {
            let data = image
                .data_url
                .strip_prefix("data:image/")
                .and_then(|url| url.split_once(";base64,"))
                .map(|(_, b)| b)
                .filter(|b| !b.is_empty())
                .ok_or_else(|| "图片数据无效".to_owned())?;
            let result = self
                .connection
                .call(
                    "image.attach_bytes",
                    json!({"session_id":sid,"filename":image.name,"content_base64":data}),
                )
                .await?;
            let path = required(&result, "path")?;
            let mime = required(&result, "mime")?;
            if result["attached"] != true
                || !matches!(
                    mime,
                    "image/png" | "image/jpeg" | "image/webp" | "image/gif"
                )
            {
                return Err("服务端未确认图片上传".to_owned().into());
            }
            attachments.push(json!({"path":path,"mime":mime}));
        }
        let mut params = json!({"session_id":sid,"text":crate::workspace_refs::literal_prompt(&p.prompt),"submission_id":p.request_id});
        // session_ingress_media.admit_attachments rejects [] even though the wire
        // schema accepts it. runtime.describe made this an explicit-attachment client.
        if !attachments.is_empty() {
            params["attachments"] = Value::Array(attachments);
        }
        // An explicit pick is already bound. Only effort and non-persistent
        // routes (for example a roundtable speaker) need a one-turn override.
        if (!p.pin_session_model && p.model_override.is_some()) || p.reasoning_effort.is_some() {
            let info = &snapshot["info"];
            let snapshot_model = required(info, "model").ok().filter(|m| *m != "hermes-agent");
            let profile_model = self.profile.model.trim();
            let profile_model = (!profile_model.is_empty() && profile_model != "hermes-agent")
                .then_some(profile_model);
            let runtime = if p.model_override.is_none() && snapshot_model.is_none() && profile_model.is_none() {
                self.connection.call("model.options", json!({})).await.ok()
            } else {
                None
            };
            let runtime_model = runtime.as_ref()
                .and_then(|options| required(options, "model").ok())
                .filter(|m| *m != "hermes-agent");
            let model = p.model_override.as_deref()
                .or(snapshot_model)
                .or(profile_model)
                .or(runtime_model)
                .ok_or_else(|| "当前会话尚未确定具体模型，请先在算力透镜 (⌘M) 选择模型后再调节思考强度".to_owned())?;
            let mut entry = json!({"model":model});
            let provider = p.provider_override.as_deref().or_else(|| {
                if p.model_override.is_some() {
                    None
                } else if snapshot_model.is_some() {
                    info["provider"].as_str().filter(|s| !s.trim().is_empty())
                } else if profile_model.is_some() {
                    self.profile.provider.as_deref().filter(|s| !s.trim().is_empty())
                } else {
                    runtime.as_ref().and_then(|options| options["provider"].as_str())
                        .filter(|s| !s.trim().is_empty())
                }
            });
            if let Some(name) = provider {
                entry["provider"] = json!(name);
            }
            if let Some(effort) = &p.reasoning_effort {
                entry["reasoning"] = json!(effort);
            }
            params["model_override"] = entry;
        }
        let mut extra = vec![];
        if let Some(history) = hermes::conversation_history_of(p) {
            extra.push(format!(
                "以下是此前的可见对话记录，仅作上下文参考。\n{history}"
            ));
        }
        if let Some(dir) = p.working_dir.as_deref().filter(|_| p.session_id.is_some()) {
            extra.push(format!("本次工作目录为 {dir}"));
        }
        if let Some(hint) = hermes::build_extra_instructions(None, p.skill_hint.as_deref()) {
            extra.push(hint);
        }
        if !extra.is_empty() || p.workspace_context.is_some() {
            extra.push(p.prompt.clone());
            if let Some(block) = &p.workspace_context {
                extra.push(block.clone());
            }
            params["api_text"] = json!(crate::workspace_refs::literal_prompt(&extra.join("\n\n")));
        }
        Ok(params)
    }

    async fn child_list(&self, sid: &str, run: &str) -> super::Reply {
        tokio::time::sleep(std::time::Duration::from_millis(40)).await;
        let _ = self.with_turn(run, |t| t.children.refresh = false);
        self.connection.call("subagent.list", json!({"session_id":sid})).await
    }

    pub(crate) async fn execute(
        &self,
        mut p: SendMessagePayload,
        run: Arc<Mutex<Option<String>>>,
        channel: Channel<StreamEvent>,
    ) -> Result<(), ApiFailure> {
        let emit = |ev| channel.send(ev).map_err(|_| "响应通道已关闭".to_owned());
        let snapshot = match p.session_id.as_deref() {
            Some(id) => self.resume(id).await?,
            None => self.create_snapshot(Some(&p), false).await?,
        };
        let sid = required(&snapshot, "session_id")?;
        if let Some(admission) = self.paused(&snapshot)? {
            emit(StreamEvent::PausedUnknown { admission })?;
            return Err(ApiFailure {
                message: "上次执行结果未知，未发送新消息".into(),
                status: None,
                code: Some("unknown_execution".into()),
            });
        }
        if read_only(&snapshot) {
            return Err(ApiFailure {
                message: "只读会话无法续聊".into(),
                status: None,
                code: Some("session_read_only".into()),
            });
        }
        // Creation and resume are authoritative even after successful preflight.
        // Reject before reading SSH content, uploading images or admitting a turn.
        if p.workspace_context.is_some() || p.ssh_refs.is_some() {
            Self::check_workspace_input(&snapshot["info"])?;
        }
        if p.workspace_context.is_some() && (self.local_home.is_none() || snapshot["info"]["terminal_backend"] != "local") {
            return Err("会话未确认使用本机终端，未发送工作区引用".to_owned().into());
        }
        // A saved pre-upgrade draft, an unbound Bot Chat or a new session
        // may not have gone through the picker on this session yet.
        let snapshot = if p.pin_session_model {
            let target = p.session_id.clone().unwrap_or_else(|| sid.to_owned());
            let model = p.model_override.as_deref().ok_or_else(|| "缺少目标模型".to_string())?;
            self.select_model(snapshot, &target, &format!("model-{}", p.request_id),
                Some(model), p.provider_override.as_deref(), || true).await?
        } else {
            snapshot
        };
        if p.no_tools && snapshot["info"]["tool_count"].as_u64() != Some(0) {
            return Err("未能确认会话已禁用工具，已停止发送".to_string().into());
        }
        let sid = required(&snapshot, "session_id")?;
        let mut resolved = None;
        if let Some(refs) = p.ssh_refs.take() {
            let root = self.check_host(&snapshot["info"])?;
            if p.working_dir.as_ref() != Some(&root) || p.session_id.as_deref().is_some_and(|requested| requested != sid) {
                return Err("远端会话或目录已变化，请重新打开后再发送".to_owned().into());
            }
            let block = self.expand_remote(&root, &refs).await?;
            p.workspace_context = Some(block.appended_markdown);
            resolved = Some(StreamEvent::WorkspaceResolved {
                labels: block.resolved_labels, notice: block.skipped_notices.into_iter().next(),
            });
        }
        let mut subscription = self.connection.subscribe(sid).map_err(str::to_owned)?;
        let params = self.submit_params(&p, &snapshot).await?;
        // Esc waits on this lock only across the admission boundary. Never abort an
        // in-flight submit before obtaining the id that cancels exactly this turn.
        let mut slot = run.lock().await;
        let receipt = self.connection.call("prompt.submit", params).await?;
        self.check_ref(&receipt, sid)?;
        let id = required(&receipt, "admission_id")?;
        if receipt["status"] == "unknown" {
            let admission = super::PausedUnknown {
                session_id: sid.into(),
                admission_id: id.into(),
                execution_generation: receipt["execution_generation"]
                    .as_i64()
                    .ok_or_else(|| "缺少未决代次".to_owned())?,
            };
            emit(StreamEvent::PausedUnknown { admission })?;
            return Err(ApiFailure {
                message: "轮次结果未知，未自动重发".into(),
                status: None,
                code: Some("unknown_execution".into()),
            });
        }
        if !matches!(receipt["status"].as_str(), Some("queued" | "started")) {
            return Err("此轮没有开始执行，请核实原会话".to_owned().into());
        }
        *self.turn.lock().unwrap() = Some(ActiveTurn {
            session: sid.into(),
            admission: id.into(),
            children: Default::default(),
            generation: receipt["execution_generation"].as_i64(),
            pending: HashMap::new(),
            seen: HashSet::new(),
        });
        *slot = Some(id.into());
        drop(slot);
        emit(StreamEvent::Started {
            response_id: String::new(),
            run_id: Some(id.into()),
            session_id: Some(sid.into()),
        })?;
        if let Some(event) = resolved {
            emit(event)?;
        }
        if receipt["status"] == "queued" {
            emit(StreamEvent::QueueState { queued: true })?;
        }
        let mut stream = Projection::default();
        // Coalesce a fan-out's start frames. No timer or RPC before delegation,
        // no detached task and no list latency on the parent event path.
        let mut refresh: Option<futures_util::future::BoxFuture<'_, super::Reply>> = None;
        loop {
            let frame = if let Some(read) = &mut refresh {
                tokio::select! {
                    frame = subscription.events.recv() => frame,
                    result = read => {
                        refresh = None;
                        let list = result.unwrap_or(Value::Null);
                        let (events, again) = self.with_turn(id, |t| (
                            t.children.sync(&self.profile, &list),
                            std::mem::take(&mut t.children.refresh)
                        ))?;
                        for event in events { emit(event)?; }
                        if again {
                            refresh = Some(Box::pin(self.child_list(sid, id)));
                        }
                        continue;
                    }
                }
            } else {
                subscription.events.recv().await
            };
            let Some(frame) = frame else { break };
            let params = &frame["params"];
            if params["session_id"] != sid {
                continue;
            }
            if params["type"] == "session.replay_gap" {
                return Err("会话事件已中断，请重新打开会话核实结果，未重发"
                    .to_owned()
                    .into());
            }
            let reverse = frame.get("id").filter(|v| !v.is_null());
            let kind = if reverse.is_some() {
                "approval.request"
            } else {
                params["type"].as_str().unwrap_or("")
            };
            let body = if reverse.is_some() {
                params
            } else {
                &params["payload"]
            };
            let admission = params["admission_id"]
                .as_str()
                .or(body["admission_id"].as_str());
            let generation = params["execution_generation"]
                .as_i64()
                .or(body["execution_generation"].as_i64());
            let current = self.with_turn(id, |t| t.generation)?;
            if admission.is_some_and(|other| other != id)
                || body["admission_id"]
                    .as_str()
                    .is_some_and(|other| other != id)
                || (generation.is_some() && current.is_some() && generation != current)
                || (admission.is_none()
                    && reverse.is_none()
                    && kind != "request.cancel"
                    && (generation.is_none() || generation != current))
                || (reverse.is_some() && current.is_none() && admission.is_none())
            {
                if let Some(raw) = reverse {
                    self.connection.reject_approval(sid, raw);
                }
                continue;
            }
            if let Some(g) = generation {
                self.with_turn(id, |t| t.generation = Some(g))?;
            }
            if kind.starts_with("subagent.")
                || (matches!(kind, "tool.start" | "tool.complete") && body["name"] == "delegate_task")
            {
                let (events, schedule) = self.with_turn(id, |t| (
                    t.children.observe(&self.profile, kind, body),
                    refresh.is_none() && std::mem::take(&mut t.children.refresh)
                ))?;
                for event in events { emit(event)?; }
                if schedule { refresh = Some(Box::pin(self.child_list(sid, id))); }
                if kind.starts_with("subagent.") { continue; }
            }
            match kind {
                "message.start" => emit(StreamEvent::QueueState { queued: false })?,
                "approval.request" => {
                    let prompt = Approval::from_prompt(
                        body,
                        reverse.cloned(),
                        generation
                            .or(current)
                            .ok_or_else(|| "无法确认审批代次".to_owned())?,
                    )?;
                    let event = self.with_turn(id, |t| {
                        let key = prompt.approval_id.clone();
                        if t.seen.insert(key.clone()) {
                            let event = prompt.event(id);
                            t.pending.insert(key, prompt);
                            return Some(event);
                        }
                        if prompt.reverse.is_some() && t.pending.contains_key(&key) {
                            t.pending.insert(key, prompt);
                        }
                        None
                    })?;
                    if let Some(event) = event {
                        emit(event)?;
                    }
                }
                "approval.settled" | "request.cancel" => {
                    let key = self.with_turn(id, |t| {
                        let key = if kind == "request.cancel" {
                            t.pending
                                .iter()
                                .find(|(_, a)| a.reverse.as_ref() == Some(&body["id"]))
                                .map(|(k, _)| k.clone())
                        } else {
                            body["prompt_id"].as_str().map(str::to_owned)
                        }?;
                        t.pending.remove(&key).map(|_| key)
                    })?;
                    if let Some(approval_id) = key {
                        emit(StreamEvent::ApprovalResolved {
                            approval_id,
                            choice: "ended".into(),
                        })?;
                    }
                }
                "message.complete" => {
                    for ev in stream.finish(body).map_err(|reason| self.profile.redact(&reason))? {
                        emit(ev)?;
                    }
                    emit(StreamEvent::Completed {
                        run_id: Some(id.into()),
                        session_id: Some(sid.into()),
                        response_id: String::new(),
                        incomplete: body["partial"] == true,
                        cancelled: body["status"] == "interrupted"
                            || body["outcome"] == "cancelled",
                    })?;
                    return Ok(());
                }
                _ => {
                    for mut ev in stream.project(kind, body).map_err(|reason| self.profile.redact(&reason))? {
                        if body["name"] == "delegate_task" {
                            let content = match &mut ev {
                                StreamEvent::ToolCallStarted { arguments, .. } => Some(arguments),
                                StreamEvent::ToolCallFinished { output, .. } => Some(output),
                                _ => None,
                            };
                            if let Some(s) = content {
                                *s = crate::delegation::tool_preview(&self.profile, s);
                            }
                        }
                        emit(ev)?;
                    }
                }
            }
        }
        Err(CLOSED.to_owned().into())
    }
}

#[derive(Default)]
struct Projection {
    session_usage: Option<StreamEvent>,
    segment: String,
    reasoning: String,
    closed_segment: Option<u64>,
    private: HashMap<String, String>,
    compacting: bool,
}

fn writing(name: &str, args: &Value) -> bool {
    let operation = |arg: &Value| {
        matches!(
            (name, arg["action"].as_str()),
            ("memory", Some("add" | "patch" | "remove" | "replace"))
                | (
                    "skill_manage",
                    Some("create" | "edit" | "patch" | "delete" | "write_file" | "remove_file")
                )
        )
    };
    operation(args)
        || args["operations"]
            .as_array()
            .is_some_and(|ops| ops.iter().any(operation))
}

impl Projection {
    fn project(&mut self, kind: &str, p: &Value) -> Result<Vec<StreamEvent>, String> {
        let mut events = vec![];
        let text = p["text"].as_str().unwrap_or_default();
        match kind {
            "message.delta" | "message.interim" => {
                if p["segment"]
                    .as_u64()
                    .zip(self.closed_segment)
                    .is_some_and(|(n, closed)| n <= closed)
                {
                    return Ok(events);
                }
                if kind == "message.interim" {
                    if p["already_streamed"] != true {
                        self.tail(text, &mut events);
                    }
                    events.push(StreamEvent::TextDelta {
                        delta: "\n\n".into(),
                    });
                    self.segment.clear();
                    self.closed_segment = p["segment"].as_u64();
                } else if !text.is_empty() {
                    if let Some(offset) = p["offset"].as_u64() {
                        let length = self.segment.encode_utf16().count() as u64;
                        if offset < length {
                            return Ok(events);
                        }
                        if offset > length {
                            return Err("正文流出现缺口，请重新打开会话核实".into());
                        }
                    }
                    self.segment.push_str(text);
                    events.push(StreamEvent::TextDelta { delta: text.into() });
                }
            }
            "reasoning.delta" | "thinking.delta" | "reasoning.available" => {
                if !text.is_empty()
                    && (kind != "reasoning.available" || !self.reasoning.ends_with(text))
                {
                    self.reasoning.push_str(text);
                    events.push(StreamEvent::ReasoningDelta { delta: text.into() });
                }
            }
            "tool.start" | "tool.complete" => {
                let id = required(p, "tool_id")?.to_owned();
                let name = required(p, "name")?.to_owned();
                if matches!(name.as_str(), "memory" | "skill_manage") {
                    if kind == "tool.start" && writing(&name, &p["args"]) {
                        self.private.insert(id, name.clone());
                        events.push(StreamEvent::Activity {
                            name,
                            running: true,
                            failed: false,
                        });
                    } else if kind == "tool.complete" && self.private.remove(&id).is_some() {
                        let failed = p["result"]["success"] == false
                            || p["result"]["error"].as_bool() == Some(true)
                            || p["result"]["error"].is_string();
                        events.push(StreamEvent::Activity {
                            running: self.private.values().any(|n| n == &name),
                            name,
                            failed,
                        });
                    }
                } else if kind == "tool.start" {
                    let arguments = p["args_text"]
                        .as_str()
                        .map(str::to_owned)
                        .unwrap_or_else(|| p["args"].to_string());
                    events.push(StreamEvent::ToolCallStarted {
                        call_id: id,
                        name,
                        arguments,
                    });
                } else {
                    let output = p["result_text"]
                        .as_str()
                        .or(p["result"].as_str())
                        .or(p["summary"].as_str())
                        .map(str::to_owned)
                        .unwrap_or_else(|| p["result"].to_string());
                    events.push(StreamEvent::ToolCallFinished {
                        call_id: id,
                        output,
                    });
                }
            }
            "session.usage" => {
                if let Some(usage) = session_usage(p.get("usage").unwrap_or(p)) {
                    self.session_usage = Some(usage);
                }
            }
            "status.update" => {
                let running = p["kind"] == "compacting";
                if running
                    || self.compacting
                        && matches!(
                            p["kind"].as_str(),
                            Some("compacted" | "error" | "warning" | "idle")
                        )
                {
                    self.compacting = running;
                    events.push(StreamEvent::Activity {
                        name: "compact".into(),
                        running,
                        failed: false,
                    });
                }
            }
            "error" => return Err(p["message"].as_str().unwrap_or("会话执行失败").into()),
            _ => {}
        }
        Ok(events)
    }

    fn tail(&self, full: &str, events: &mut Vec<StreamEvent>) {
        let delta = full.strip_prefix(&self.segment).unwrap_or_else(|| {
            if self.segment.ends_with(full) {
                ""
            } else {
                full
            }
        });
        if !delta.is_empty() {
            events.push(StreamEvent::TextDelta {
                delta: delta.into(),
            });
        }
    }

    fn finish(&self, p: &Value) -> Result<Vec<StreamEvent>, String> {
        let mut events = vec![];
        if p["status"] == "error"
            || matches!(p["outcome"].as_str(), Some("failed" | "unknown" | "error"))
        {
            return Err(["error", "failure_reason", "text"]
                .iter()
                .find_map(|s| required(p, s).ok())
                .unwrap_or("此轮执行失败")
                .into());
        }
        if p["response_reused"] != true {
            self.tail(p["text"].as_str().unwrap_or_default(), &mut events);
        }
        if self.reasoning.is_empty() {
            if let Ok(text) = required(p, "reasoning") {
                events.push(StreamEvent::ReasoningDelta { delta: text.into() });
            }
        }
        if let Some(usage) = session_usage(&p["usage"])
            .or_else(|| session_usage(&p["response"]["usage"]))
            .or_else(|| self.session_usage.clone())
        {
            events.push(usage);
        }
        Ok(events)
    }
}

// Hermes 1.1.1 returns cumulative counters in message.complete.usage.
// A session.usage frame may precede it, but isn't guaranteed in safe mode.
fn session_usage(p: &Value) -> Option<StreamEvent> {
    let pick = |keys: &[&str]| keys.iter().find_map(|key| p.get(*key))?.as_u64();
    let input_tokens = pick(&["input", "prompt", "input_tokens", "prompt_tokens"])?;
    let output_tokens = pick(&["output", "completion", "output_tokens", "completion_tokens"])?;
    let sum = input_tokens.checked_add(output_tokens)?;
    let total_tokens = match p.get("total").or_else(|| p.get("total_tokens")) {
        Some(total) => total.as_u64()?,
        None => sum,
    };
    (sum > 0 && sum.max(total_tokens) <= (1 << 53) - 1).then_some(StreamEvent::SessionUsage {
        input_tokens,
        output_tokens,
        total_tokens,
    })
}

#[test]
fn shared_usage_is_cumulative_and_projected_once() {
    let mut projection = Projection::default();
    let flat = json!({"input_tokens": 3, "output_tokens": 2});
    assert!(projection
        .project("session.usage", &flat)
        .unwrap()
        .is_empty());
    assert_eq!(
        projection.finish(&json!({})).unwrap(),
        vec![session_usage(&flat).unwrap()]
    );
    let complete = json!({"usage": {"input": 544, "output": 13, "total": 557}});
    assert_eq!(
        projection.finish(&complete).unwrap(),
        vec![StreamEvent::SessionUsage {
            input_tokens: 544,
            output_tokens: 13,
            total_tokens: 557,
        }]
    );
    assert_eq!(
        session_usage(&json!({"prompt":3,"completion":2})),
        session_usage(&flat)
    );
    for input in [json!(null), json!(-1), json!(u64::MAX), json!(1_u64 << 53)] {
        assert!(session_usage(&json!({"input":input,"output":1})).is_none());
    }
}
