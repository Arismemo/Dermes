//! SSE 字节流的消费循环，以及把两套事件名归一成 `StreamEvent` 的状态机。
//!
//! `ResponseTracker` 是纯同步的：输入事件名与载荷，输出 `Step`，不做网络请求。
use super::control::remember_approval_generation;
use super::health::{concise_error, error_message_of};
use super::runs::settle_interrupted_run;
use super::types::{
    collect_text, first_str, is_private_mutation_tool, non_empty, ApiFailure, ApprovalJob,
    StreamEvent,
};
use crate::config::ProfileConfig;
use eventsource_stream::{EventStreamError, Eventsource};
use futures_util::StreamExt;
use reqwest::Client;
use serde_json::Value;
use std::collections::{HashMap, HashSet};

/// 读 SSE 字节流直到终态。流在终态之前断开时不能当成跑完了：
/// Runs 模式先查一次任务的真实状态，Responses 模式要求终态事件或明确的 [DONE] 标志。
pub(super) async fn consume_sse(
    client: &Client,
    profile: &ProfileConfig,
    response: reqwest::Response,
    tracker: &mut ResponseTracker,
    emit: &(dyn Fn(StreamEvent) + Sync),
) -> Result<(), ApiFailure> {
    let mut delegates = crate::delegation::ApiDelegates::default();
    let mut stream = response.bytes_stream().eventsource();
    loop {
        let item = match stream.next().await {
            Some(item) => item,
            // 流在终态之前就结束了
            None => break,
        };
        let event = match item {
            Ok(event) => event,
            Err(EventStreamError::Transport(_)) if tracker.run_id.is_some() => break,
            Err(err) => {
                let message = format!("SSE 流中断: {}", concise_stream_error(err));
                let error = ApiFailure::from(message).redacted(profile).report(emit);
                return Err(error);
            }
        };
        if event.data.trim() == "[DONE]" && tracker.run_id.is_none() {
            tracker.saw_done_marker = true;
        }
        let mut step = tracker.handle(&event.event, &event.data);
        if let Step::Continue(events) = &mut step {
            delegates.project(profile, events);
        }
        if let Step::Complete(events) | Step::Fail(events, _) = &mut step {
            if let Ok(value) = serde_json::from_str::<Value>(&event.data) {
                if let Some(text) = non_empty(&value["pending_steer"]) {
                    events.insert(0, StreamEvent::PendingSteer { text: text.into() });
                }
            }
        }
        match step {
            Step::Continue(events) => events.into_iter().for_each(emit),
            Step::Complete(events) => {
                events.into_iter().for_each(emit);
                break;
            }
            Step::Fail(events, error) => {
                let error = error.redacted(profile);
                // 保留 pending_steer 等事件的顺序，两个错误回执必须同样脱敏。
                for event in events {
                    match event {
                        StreamEvent::Error { .. } => emit(error.event()),
                        other => emit(other),
                    }
                }
                return Err(error);
            }
        }
    }
    if tracker.saw_terminal {
        return Ok(());
    }

    // 没等到终态事件流就断了（网关崩溃、隧道闪断）。跑到一半的回答不能标成 done。
    if let Some(run_id) = tracker.run_id.clone() {
        return settle_interrupted_run(client, profile, &run_id, tracker, emit).await;
    }

    // 部分兼容反代只发 [DONE] 不发 response.completed。裸 EOF 不能提交半截响应 id。
    if tracker.has_emitted_text_delta || !tracker.last_response_id.is_empty() {
        if !tracker.saw_done_marker {
            return Err(ApiFailure::from("响应流在终态前断开，执行结果尚未确认".to_owned()).report(emit));
        }
        emit(tracker.completed(tracker.last_response_id.clone(), false, false));
        return Ok(());
    }
    let message = "响应流意外断开，未收到任何内容".to_string();
    let error = ApiFailure::from(message).report(emit);
    Err(error)
}

/// 一条 SSE 事件处理后状态机的走向
#[derive(Debug)]
pub(super) enum Step {
    Continue(Vec<StreamEvent>),
    Complete(Vec<StreamEvent>),
    Fail(Vec<StreamEvent>, ApiFailure),
}

/// 同时认两套事件名：`/v1/responses` 的 `response.*`，以及 `/v1/runs` 的 `tool.*`、`message.*`、`run.*`。
/// 同一个意思在不同小版本里叫法不同，这里把见过的别名都列上。
#[derive(Default)]
pub(super) struct ResponseTracker {
    last_response_id: String,
    current_tool_call_id: String,
    has_emitted_text_delta: bool,
    pub(super) emitted_text_buf: String,
    pub(super) commentary_buf: String,
    pub(super) final_text_buf: String,
    pub(super) replay_truncated: bool,
    has_emitted_reasoning_delta: bool,
    /// output_item 的 id 到 call_id 的对应关系：参数增量事件只带 item_id，不带 call_id
    call_ids_by_item: HashMap<String, String>,
    pub(super) session_id: Option<String>,
    /// Runs 模式下是当前 run 的 id；None 表示走的是 Responses
    run_id: Option<String>,
    /// 工具事件没带 tool_call_id 时，用它生成条目的 id
    run_tool_seq: usize,
    /// 最近一个开始了还没结束的工具
    run_open_tool_id: Option<String>,
    run_tools_seen: HashSet<String>,
    // 此类工具只把类别和状态交给 UI，参数和预览不会进入 IPC 或本地对话。
    private_calls: HashMap<String, String>,
    private_finished: HashSet<String>,
    compacting: bool,
    approvals_seen: HashSet<String>,
    clarifies_seen: HashSet<String>,
    last_interim_text: String,
    /// 是否收到过终态事件。流在它之前断开时，这一轮不能当作答完
    pub(super) saw_terminal: bool,
    saw_done_marker: bool,
}

impl ResponseTracker {
    pub(super) fn for_run(run_id: String) -> Self {
        Self {
            run_id: Some(run_id),
            ..Self::default()
        }
    }

    pub(super) fn completed(&self, response_id: String, incomplete: bool, cancelled: bool) -> StreamEvent {
        StreamEvent::Completed {
            response_id,
            run_id: self.run_id.clone(),
            session_id: self.session_id.clone(),
            incomplete,
            cancelled,
            warning: None,
            unsaved: false,
        }
    }

    fn activity(&mut self, id: String, name: &str, finished: bool, failed: bool) -> Vec<StreamEvent> {
        if self.private_finished.contains(&id) {
            return Vec::new();
        }
        if finished {
            self.private_finished.insert(id.clone());
        } else if self.private_calls.contains_key(&id) {
            return Vec::new();
        }
        self.private_calls.insert(id, name.to_owned());
        let running = self.private_calls.iter()
            .any(|(key, tool)| tool == name && !self.private_finished.contains(key));
        vec![StreamEvent::Activity { name: name.into(), running, failed }]
    }

    pub(super) fn handle(&mut self, event: &str, data: &str) -> Step {
        let trimmed = data.trim();
        if trimmed.is_empty() || trimmed == "[DONE]" {
            return Step::Continue(Vec::new());
        }
        let Ok(parsed) = serde_json::from_str::<Value>(data) else {
            return Step::Continue(Vec::new());
        };
        // 排队中的任务在创建响应里还没有会话 id，后面的事件才带出来：见到就记下，收尾时交给前端
        if self.session_id.is_none() {
            if let Some(session_id) = first_str(&parsed, &["session_id"])
                .or_else(|| non_empty(&parsed["run"]["session_id"]))
            {
                self.session_id = Some(session_id.to_string());
            }
        }
        // SSE 的 event 名缺省为 message 时退回 JSON 里的 type（Responses）或 event（Runs）
        let event_type = if !event.is_empty() && event != "message" {
            event
        } else {
            parsed["type"]
                .as_str()
                .or_else(|| parsed["event"].as_str())
                .unwrap_or("")
        };

        let events = match event_type {
            "replay.truncated" => {
                self.replay_truncated = true;
                Vec::new()
            }
            "hermes.status" if self.run_id.is_none() => {
                match parsed["kind"].as_str() {
                    Some("lifecycle") if non_empty(&parsed["text"]).is_some_and(|t| t.starts_with("🗜️ Compacting context — ")) => {
                        if self.compacting {
                            return Step::Continue(vec![]);
                        }
                        self.compacting = true;
                        vec![StreamEvent::Activity { name: "compact".into(), running: true, failed: false }]
                    }
                    Some("compacted") => {
                        if !self.compacting {
                            return Step::Continue(vec![]);
                        }
                        self.compacting = false;
                        vec![StreamEvent::Activity { name: "compact".into(), running: false, failed: false }]
                    }
                    Some("provider_wait" | "retry" | "fallback" | "waiting") => match non_empty(&parsed["text"]) {
                        Some(text) => vec![StreamEvent::ThinkingStatus { text: text.to_string() }],
                        None => return Step::Continue(vec![]),
                    },
                    _ => return Step::Continue(vec![]),
                }
            }
            "tool.generating" => match first_str(&parsed, &["name", "tool", "tool_name"]) {
                Some(name) => vec![StreamEvent::ToolGenerating { name: name.to_string() }],
                None => Vec::new(),
            },
            "run.queued" | "run.started" => vec![StreamEvent::QueueState { queued: event_type == "run.queued" }],
            "response.created" | "response.in_progress" => {
                let id = response_id_of(&parsed);
                if id.is_empty() || !self.last_response_id.is_empty() {
                    Vec::new()
                } else {
                    self.last_response_id = id.to_string();
                    vec![StreamEvent::Started {
                        response_id: id.to_string(),
                        run_id: None,
                        session_id: self.session_id.clone(),
                        supports_steer: None,
                    }]
                }
            }

            // ---------- 正文 ----------
            "response.output_text.delta"
            | "assistant.delta"
            | "run.output_text.delta"
            | "text.delta"
            | "message.delta" => match first_str(&parsed, &["delta", "text"]) {
                Some(delta) => {
                    self.has_emitted_text_delta = true;
                    self.final_text_buf.push_str(delta);
                    vec![StreamEvent::TextDelta {
                        delta: delta.to_string(),
                    }]
                }
                None => Vec::new(),
            },
            // 工具调用之间的中途评注。already_streamed 说明同一段文字已经走正文增量下发过了
            "message.interim" => {
                let text = first_str(&parsed, &["text", "delta"]).unwrap_or_default();
                if parsed["already_streamed"].as_bool() == Some(true) || text.trim().is_empty()
                    || self.emitted_text_buf.trim_end().ends_with(text.trim_end()) {
                    Vec::new()
                } else {
                    self.last_interim_text = text.to_string();
                    let chunk = format!("{text}\n\n");
                    self.commentary_buf.push_str(&chunk);
                    vec![StreamEvent::TextDelta { delta: chunk }]
                }
            }

            // ---------- 等待提示（非思考正文，严禁拼入 reasoning） ----------
            "thinking.delta" => {
                let text = parsed["delta"]
                    .as_str()
                    .or_else(|| parsed["text"].as_str())
                    .unwrap_or_default()
                    .trim();
                vec![StreamEvent::ThinkingStatus { text: text.to_string() }]
            }

            // ---------- 思考 ----------
            "response.reasoning.delta"
            | "response.reasoning_summary_text.delta"
            | "reasoning.delta"
            | "reasoning.available" => match first_str(&parsed, &["delta", "text"]) {
                Some(delta) => {
                    let summary_only = event_type == "reasoning.available";
                    if summary_only && self.has_emitted_reasoning_delta {
                        Vec::new()
                    } else {
                        self.has_emitted_reasoning_delta = true;
                        vec![StreamEvent::ReasoningDelta {
                            delta: delta.to_string(),
                            summary_only,
                        }]
                    }
                }
                None => Vec::new(),
            },

            // ---------- 工具参数增量 ----------
            "response.function_call_arguments.delta"
            | "response.function_call.arguments.delta"
            | "tool.arguments.delta"
            | "function_call_arguments.delta" => {
                // 认不出属于哪个工具调用的增量直接丢弃，前端同样对不上条目
                let call_id = self.resolve_call_id(&parsed);
                match non_empty(&parsed["delta"]) {
                    Some(delta) if !call_id.is_empty() && !self.private_calls.contains_key(&call_id) => vec![StreamEvent::ToolCallArgsDelta {
                        call_id,
                        delta: delta.to_string(),
                    }],
                    _ => Vec::new(),
                }
            }

            "response.output_item.added"
            | "response.output_item.done"
            | "output_item.added"
            | "output_item.done" => {
                let item = &parsed["item"];
                let is_done = event_type.ends_with(".done");
                match item["type"].as_str().unwrap_or("") {
                    "function_call" => {
                        let call_id = non_empty(&item["call_id"])
                            .or_else(|| non_empty(&item["id"]))
                            .unwrap_or("")
                            .to_string();
                        if let Some(item_id) = non_empty(&item["id"]) {
                            self.call_ids_by_item
                                .insert(item_id.to_string(), call_id.clone());
                        }
                        self.current_tool_call_id = call_id.clone();
                        let name = item["name"].as_str().unwrap_or("");
                        if is_private_mutation_tool(name, &item["arguments"], None) {
                            return Step::Continue(self.activity(call_id, name, is_done, false));
                        }
                        vec![StreamEvent::ToolCallStarted {
                            call_id,
                            name: name.to_string(),
                            arguments: arguments_text(&item["arguments"]),
                        }]
                    }
                    "function_call_output" => {
                        // added 阶段 output 还是 null，工具此刻并没有结束；
                        // 只有 done 事件，或者 output 已经带上内容，才算拿到结果
                        if !is_done && item["output"].is_null() {
                            Vec::new()
                        } else {
                            let call_id = self.call_id_for_output(item, &parsed);
                            let is_error = item["is_error"].as_bool() == Some(true)
                                || item["status"].as_str() == Some("failed");
                            if let Some(name) = self.private_calls.get(&call_id).cloned() {
                                return Step::Continue(self.activity(call_id, &name, true, is_error));
                            }
                            vec![StreamEvent::ToolCallFinished {
                                call_id,
                                output: collect_text(&item["output"]),
                                is_error,
                            }]
                        }
                    }
                    "reasoning" if is_done && !self.has_emitted_reasoning_delta => {
                        let mut summary = collect_text(&item["summary"]);
                        if summary.is_empty() {
                            summary = collect_text(&item["content"]);
                        }
                        if summary.is_empty() {
                            Vec::new()
                        } else {
                            self.has_emitted_reasoning_delta = true;
                            vec![StreamEvent::ReasoningDelta {
                                delta: summary,
                                summary_only: true,
                            }]
                        }
                    }
                    "message" if is_done && item["phase"].as_str() == Some("commentary") => {
                        let text = collect_text(&item["content"]);
                        if text.trim().is_empty()
                            || self.emitted_text_buf.trim_end().ends_with(text.trim_end())
                        {
                            Vec::new()
                        } else {
                            self.last_interim_text = text.clone();
                            let chunk = format!("{text}\n\n");
                            self.commentary_buf.push_str(&chunk);
                            vec![StreamEvent::TextDelta { delta: chunk }]
                        }
                    }
                    "message" if is_done && !self.has_emitted_text_delta => {
                        let text = collect_text(&item["content"]);
                        if text.is_empty() {
                            Vec::new()
                        } else {
                            self.has_emitted_text_delta = true;
                            self.final_text_buf.push_str(&text);
                            vec![StreamEvent::TextDelta { delta: text }]
                        }
                    }
                    _ => Vec::new(),
                }
            }

            // ---------- Runs 事件流的工具进度 ----------
            "tool.started" | "tool_call.started" | "tool.start" => self.run_tool_started(&parsed),
            "tool.completed" | "tool_call.completed" | "tool.done" | "tool.result" => {
                self.run_tool_completed(&parsed)
            }

            // ---------- 高危命令审批与待澄清请求 ----------
            "approval.request" | "run.waiting_for_approval" | "approval.required" => {
                self.approval_requested(&parsed)
            }
            "approval.responded" | "approval.resolved" | "approval.settled" => {
                vec![StreamEvent::ApprovalResolved {
                    approval_id: first_str(&parsed, &["approval_id", "request_id", "prompt_id", "id"])
                        .unwrap_or_default()
                        .to_string(),
                    choice: first_str(&parsed, &["choice", "decision"])
                        .unwrap_or("resolved")
                        .to_string(),
                }]
            }
            "clarify.request" => self.clarify_requested(&parsed),
            "clarify.settled" | "clarify.resolved" | "clarify.responded" => {
                vec![StreamEvent::ClarifyResolved {
                    prompt_id: first_str(&parsed, &["prompt_id", "clarify_id", "request_id", "id"])
                        .unwrap_or_default()
                        .to_string(),
                    status: first_str(&parsed, &["status"]).unwrap_or("resolved").to_string(),
                }]
            }

            // ---------- 终态 ----------
            "response.completed"
            | "response.incomplete"
            | "run.completed"
            | "run.incomplete"
            | "run.cancelled"
            | "run.canceled"
            | "response.cancelled"
            | "response.canceled"
            | "run.failed"
            | "response.failed"
            | "error"
            | "run.error"
            | "run.timeout"
            | "run.interrupted" => {
                self.saw_terminal = true;
                // 在 CLI 或别处被取消的任务：这一轮是 cancelled，不当作答完
                if is_cancelled(event_type, &parsed) {
                    return Step::Complete(vec![self.completed(String::new(), false, true)]);
                }
                // 撞上步数上限不算失败：已有的回答保留，界面给出"继续执行"
                let incomplete = is_incomplete(event_type, &parsed);
                if !incomplete && is_failure(event_type) {
                    let error = ApiFailure::stream(&parsed, error_message_of(&parsed));
                    return Step::Fail(vec![error.event()], error);
                }
                return Step::Complete(self.terminal_events(&parsed, incomplete, true));
            }

            // HTTP 只有委派工具本身，没有当前共享会话的子代理权限。
            _ => Vec::new(),
        };
        // 包含真正显示的评注及分隔符，严禁模糊匹配后拼接相似正文。
        for event in &events {
            match event {
                StreamEvent::TextDelta { delta } => self.emitted_text_buf.push_str(delta),
                StreamEvent::TextReplace { content } => self.emitted_text_buf = content.clone(),
                _ => {}
            }
        }
        Step::Continue(events)
    }

    pub(super) fn reconcile_final_output(&mut self, output: &str, can_extend_partial: bool) -> Vec<StreamEvent> {
        if output.is_empty() {
            return Vec::new();
        }
        if !self.has_emitted_text_delta {
            if output.trim() == self.last_interim_text.trim() {
                return Vec::new();
            }
            self.has_emitted_text_delta = true;
            self.final_text_buf.push_str(output);
            self.emitted_text_buf.push_str(output);
            return vec![StreamEvent::TextDelta {
                delta: output.to_string(),
            }];
        }
        if !can_extend_partial || output == self.final_text_buf || output == self.emitted_text_buf {
            return Vec::new();
        }
        if let Some(tail) = output
            .strip_prefix(self.final_text_buf.as_str())
            .or_else(|| output.strip_prefix(self.emitted_text_buf.as_str()))
        {
            if !tail.is_empty() {
                self.final_text_buf.push_str(tail);
                self.emitted_text_buf.push_str(tail);
                return vec![StreamEvent::TextDelta {
                    delta: tail.to_string(),
                }];
            }
            return Vec::new();
        }
        if self.replay_truncated {
            self.final_text_buf = output.to_string();
            let content = format!("{}{output}", self.commentary_buf);
            self.emitted_text_buf = content.clone();
            return vec![StreamEvent::TextReplace { content }];
        }
        Vec::new()
    }

    fn resolve_call_id(&self, parsed: &Value) -> String {
        if let Some(call_id) = non_empty(&parsed["call_id"]) {
            return call_id.to_string();
        }
        if let Some(item_id) = non_empty(&parsed["item_id"]) {
            if let Some(call_id) = self.call_ids_by_item.get(item_id) {
                return call_id.clone();
            }
        }
        self.current_tool_call_id.clone()
    }

    /// 工具结果对应的 call_id。结果条目不一定带 call_id，按
    /// `item.call_id` → `item.id` 在映射表里的记录 → 事件自身的 call_id / item_id / 当前工具 逐级回退，
    /// 否则前端对不上是哪一次调用的输出。
    fn call_id_for_output(&self, item: &Value, parsed: &Value) -> String {
        non_empty(&item["call_id"])
            .map(str::to_string)
            .or_else(|| {
                non_empty(&item["id"]).and_then(|item_id| self.call_ids_by_item.get(item_id).cloned())
            })
            .unwrap_or_else(|| self.resolve_call_id(parsed))
    }

    /// 终态事件：先补上思考摘要与没有完整以增量下发的正文，再报用量，最后通知前端这一轮结束。
    pub(super) fn terminal_events(&mut self, parsed: &Value, incomplete: bool, include_output: bool) -> Vec<StreamEvent> {
        let mut events = Vec::new();
        if !self.has_emitted_reasoning_delta {
            if let Some(reasoning) = first_str(parsed, &["reasoning", "last_reasoning"])
                .or_else(|| non_empty(&parsed["run"]["reasoning"]))
            {
                self.has_emitted_reasoning_delta = true;
                events.push(StreamEvent::ReasoningDelta {
                    delta: reasoning.to_string(),
                    summary_only: true,
                });
            }
        }
        if include_output {
            if let Some(output) = non_empty(&parsed["output"]) {
                let can_extend = !incomplete
                    && parsed["completed"] != false
                    && parsed["partial"] != true
                    && parsed["interrupted"] != true
                    && parsed["error"].is_null();
                events.extend(self.reconcile_final_output(output, can_extend));
            }
        }
        if let Some(usage) = usage_event(parsed) {
            events.push(usage);
        }
        if self.run_id.is_none() {
            let id = response_id_of(parsed);
            if !id.is_empty() {
                self.last_response_id = id.to_string();
            }
        }
        events.push(self.completed(self.last_response_id.clone(), incomplete, false));
        events
    }

    fn run_tool_started(&mut self, parsed: &Value) -> Vec<StreamEvent> {
        let call_id = match run_tool_call_id(parsed) {
            Some(call_id) => call_id,
            None => {
                self.run_tool_seq += 1;
                format!("run_tool_{}", self.run_tool_seq)
            }
        };
        let name = first_str(parsed, &["tool", "tool_name", "name"])
            .unwrap_or("tool")
            .to_string();
        let raw_args = parsed.get("arguments").or_else(|| parsed.get("args")).unwrap_or(&Value::Null);
        let preview = first_str(parsed, &["preview"]);
        if is_private_mutation_tool(&name, raw_args, preview) {
            return self.activity(call_id, &name, false, false);
        }
        let arguments = match parsed.get("arguments").or_else(|| parsed.get("args")) {
            Some(Value::String(text)) => text.clone(),
            Some(value @ Value::Object(_)) => value.to_string(),
            _ => preview.unwrap_or_default().to_string(),
        };
        self.run_tools_seen.insert(call_id.clone());
        self.run_open_tool_id = Some(call_id.clone());
        vec![StreamEvent::ToolCallStarted {
            call_id,
            name,
            arguments,
        }]
    }

    fn run_tool_completed(&mut self, parsed: &Value) -> Vec<StreamEvent> {
        let explicit = run_tool_call_id(parsed);
        let named = first_str(parsed, &["tool", "tool_name", "name"]);
        let tracked = explicit.as_ref().and_then(|id| self.private_calls.get(id)).cloned();
        let is_error = parsed["error"].as_bool() == Some(true) || parsed["is_error"].as_bool() == Some(true);
        if let Some(name @ ("memory" | "skill_manage")) = tracked.as_deref().or(named) {
            let open_seen = explicit
                .as_ref()
                .is_some_and(|id| self.run_tools_seen.contains(id))
                || (explicit.is_none()
                    && self
                        .run_open_tool_id
                        .as_ref()
                        .is_some_and(|id| !self.private_calls.contains_key(id)));
            if !open_seen {
                // 旧网关未带 id 时仅匹配同名私密调用，不能误结束另一个并发普通工具。
                let id = explicit.or_else(|| {
                    self.private_calls
                        .iter()
                        .find(|(id, tool)| *tool == name && !self.private_finished.contains(*id))
                        .map(|(id, _)| id.clone())
                });
                if let Some(id) = id {
                    return self.activity(id, name, true, is_error);
                }
                if self.run_open_tool_id.is_none()
                    && is_private_mutation_tool(
                        name,
                        parsed.get("arguments").or_else(|| parsed.get("args")).unwrap_or(&Value::Null),
                        first_str(parsed, &["preview"]),
                    )
                {
                    return if is_error {
                        vec![StreamEvent::Activity {
                            name: name.into(),
                            running: false,
                            failed: true,
                        }]
                    } else {
                        vec![]
                    };
                }
            }
        }
        // 没带 id 的结束事件对应当前最近一个还没结束的工具
        let mut call_id = match run_tool_call_id(parsed) {
            Some(call_id) => Some(call_id),
            None => self.run_open_tool_id.clone(),
        }
        .unwrap_or_default();
        let mut events = Vec::new();
        if !self.run_tools_seen.contains(&call_id) {
            // 对不上任何已开始的工具：补一条开始事件，前端才有条目可以挂结果
            if call_id.is_empty() {
                self.run_tool_seq += 1;
                call_id = format!("run_tool_{}", self.run_tool_seq);
            }
            self.run_tools_seen.insert(call_id.clone());
            events.push(StreamEvent::ToolCallStarted {
                call_id: call_id.clone(),
                name: first_str(parsed, &["tool", "tool_name", "name"])
                    .unwrap_or("tool")
                    .to_string(),
                arguments: String::new(),
            });
        }
        if self.run_open_tool_id.as_deref() == Some(call_id.as_str()) {
            self.run_open_tool_id = None;
        }
        events.push(StreamEvent::ToolCallFinished {
            call_id,
            output: run_tool_output(parsed),
            is_error,
        });
        events
    }

    fn approval_requested(&mut self, parsed: &Value) -> Vec<StreamEvent> {
        let run_id = self.run_id.clone().unwrap_or_default();
        // 具体是哪一条审批：不同版本的字段名不一样，都对不上时只有 run 级别的审批
        let approval_id = first_str(parsed, &["approval_id", "request_id", "prompt_id", "id"])
            .unwrap_or(&run_id)
            .to_string();
        // 重连重放时同一条审批会出现多次，卡片只弹一次
        if !self.approvals_seen.insert(approval_id.clone()) {
            return Vec::new();
        }
        if let Some(generation) = parsed["execution_generation"].as_i64() {
            remember_approval_generation(&run_id, &approval_id, generation);
        }
        let jobs = parse_approval_jobs(&parsed["jobs"]);
        let jobs_unsupported = jobs.is_some();
        let choices = if jobs_unsupported {
            Some(vec!["deny".into()])
        } else {
            parse_sse_approval_choices(parsed)
        };
        vec![StreamEvent::ApprovalRequested {
            choices,
            jobs,
            jobs_unsupported,
            run_id,
            approval_id,
            tool_name: first_str(parsed, &["tool_name", "tool", "approval_kind"])
                .filter(|n| *n != "approval")
                .unwrap_or("terminal")
                .to_string(),
            command_preview: first_str(parsed, &["command", "path", "host", "description", "prompt"])
                .unwrap_or_default()
                .to_string(),
            detail: serde_json::to_string_pretty(parsed).unwrap_or_else(|_| parsed.to_string()),
        }]
    }

    fn clarify_requested(&mut self, parsed: &Value) -> Vec<StreamEvent> {
        let run_id = self.run_id.clone().unwrap_or_default();
        let Some(prompt_id) = first_str(parsed, &["prompt_id", "clarify_id", "request_id", "id"]) else {
            return Vec::new();
        };
        if !self.clarifies_seen.insert(prompt_id.to_string()) {
            return Vec::new();
        }
        if let Some(generation) = parsed["execution_generation"].as_i64() {
            remember_approval_generation(&run_id, prompt_id, generation);
        }
        let question = first_str(parsed, &["question", "prompt", "description"])
            .unwrap_or_default()
            .to_string();
        let choices = parsed["choices"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .collect();
        vec![StreamEvent::ClarifyRequested {
            run_id,
            prompt_id: prompt_id.to_string(),
            question,
            choices,
            multi_select: parsed["multi_select"].as_bool() == Some(true),
        }]
    }
}

pub(crate) fn parse_approval_jobs(raw: &Value) -> Option<Vec<ApprovalJob>> {
    let items = raw.as_array().filter(|a| !a.is_empty())?;
    let mut jobs = Vec::with_capacity(items.len());
    for item in items {
        let index = item["index"].as_i64()?;
        let name = item["name"].as_str().unwrap_or_default().trim().to_string();
        let summary = item["summary"].as_str().unwrap_or_default().trim().to_string();
        jobs.push(ApprovalJob { index, name, summary });
    }
    (!jobs.is_empty()).then_some(jobs)
}

fn parse_sse_approval_choices(parsed: &Value) -> Option<Vec<String>> {
    if let Some(arr) = parsed["choices"].as_array().filter(|a| !a.is_empty()) {
        let filtered: Vec<String> = ["once", "session", "always", "deny"]
            .into_iter()
            .filter(|&v| arr.iter().any(|c| c == v))
            .map(str::to_string)
            .collect();
        if !filtered.is_empty() {
            return Some(filtered);
        }
    }
    if !parsed["edit"].is_null() {
        return Some(vec!["once".into(), "deny".into()]);
    }
    let has_flags = parsed.get("allow_session").is_some()
        || parsed.get("allow_permanent").is_some()
        || parsed.get("smart_denied").is_some();
    if !has_flags {
        return None;
    }
    let mut choices = vec!["once".to_string()];
    let smart_denied = parsed["smart_denied"] == true;
    if parsed["allow_session"] != false && !smart_denied {
        choices.push("session".into());
    }
    if parsed["allow_permanent"] != false && !smart_denied {
        choices.push("always".into());
    }
    choices.push("deny".into());
    Some(choices)
}

fn run_tool_call_id(parsed: &Value) -> Option<String> {
    first_str(parsed, &["tool_call_id", "call_id", "tool_call"]).map(str::to_string)
}

fn run_tool_output(parsed: &Value) -> String {
    if let Some(text) = first_str(parsed, &["preview", "output", "result", "text"]) {
        return text.to_string();
    }
    match parsed.get("result").or_else(|| parsed.get("output")) {
        Some(value) if !value.is_null() => collect_text(value),
        _ if parsed["error"].as_bool() == Some(true) || parsed["is_error"].as_bool() == Some(true) => "工具执行出错".to_string(),
        _ => String::new(),
    }
}

/// 终态是不是失败了。事件名（`run.failed`）和 run 状态（`failed`）用的是同一个词。
pub(super) fn is_failure(event_type: &str) -> bool {
    let kind = event_type.rsplit('.').next().unwrap_or(event_type);
    matches!(kind, "failed" | "error" | "timeout" | "interrupted")
}

/// 终态是不是被取消的：事件名或状态字段写着 cancelled / canceled。
/// 两套事件里状态的落点不一样，依次看事件自身、`run` 和 `response`。
pub(super) fn is_cancelled(event_type: &str, parsed: &Value) -> bool {
    let kind = event_type.rsplit('.').next().unwrap_or(event_type);
    matches!(kind, "cancelled" | "canceled")
        || matches!(
            non_empty(&parsed["status"])
                .or_else(|| non_empty(&parsed["run"]["status"]))
                .or_else(|| non_empty(&parsed["response"]["status"])),
            Some("cancelled") | Some("canceled")
        )
}

/// 这一轮是不是没做完就停了：事件名或状态写着 incomplete，
/// 或者 Hermes 把撞上步数上限的那一轮报成了失败。
pub(super) fn is_incomplete(event_type: &str, parsed: &Value) -> bool {
    let status = non_empty(&parsed["status"])
        .or_else(|| non_empty(&parsed["response"]["status"]))
        .or_else(|| non_empty(&parsed["run"]["status"]));
    if event_type.ends_with("incomplete") || status == Some("incomplete") {
        return true;
    }
    if parsed["incomplete"].as_bool() == Some(true) {
        return true;
    }
    let reason = parsed["turn_exit_reason"]
        .as_str()
        .or_else(|| parsed["response"]["turn_exit_reason"].as_str())
        .unwrap_or("");
    reason.starts_with("max_iterations_reached") || reason.starts_with("max_turns")
}

/// 终态事件里的用量。字段名在 Responses 与 Runs 两套里各有一种写法。
pub(super) fn usage_event(parsed: &Value) -> Option<StreamEvent> {
    let usage = parsed
        .get("usage")
        .filter(|usage| usage.is_object())
        .or_else(|| parsed.pointer("/response/usage").filter(|usage| usage.is_object()))?;
    let pick = |keys: &[&str]| keys.iter().find_map(|key| usage[*key].as_u64());
    let input_tokens = pick(&["input_tokens", "prompt_tokens"])?;
    let output_tokens = pick(&["output_tokens", "completion_tokens"])?;
    let total_tokens = pick(&["total_tokens"]).unwrap_or(input_tokens + output_tokens);
    (input_tokens + output_tokens + total_tokens > 0).then_some(StreamEvent::Usage {
        input_tokens,
        output_tokens,
        total_tokens,
    })
}

fn concise_stream_error(err: EventStreamError<reqwest::Error>) -> String {
    match err {
        EventStreamError::Transport(err) => concise_error(err),
        EventStreamError::Utf8(err) => format!("响应不是合法的 UTF-8 ({err})"),
        EventStreamError::Parser(err) => format!("响应不是合法的 SSE ({err})"),
    }
}

fn response_id_of(parsed: &Value) -> &str {
    parsed["response"]["id"]
        .as_str()
        .or_else(|| parsed["id"].as_str())
        .unwrap_or("")
}

/// 工具参数通常是一段 JSON 字符串，但有的版本直接给 JSON 对象；后者转成紧凑的 JSON 字符串。
fn arguments_text(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}
