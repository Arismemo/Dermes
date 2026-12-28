//! The shared authority's list includes *other generations* in the same lineage.
//! Only execution-stamped frames can introduce a delegation into this turn.
use super::{NativeGatewayTransport, ProfileConfig, RpcError};
use crate::delegation::safe_preview;
use crate::{hermes::StreamEvent, AppState};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::Arc;
use tauri::State;

const STALE: &str = "子代理或父轮次状态已变化，未发送";
const UNKNOWN: &str = "操作结果不明，请核实子代理状态，未自动重发";

fn field<'a>(v: &'a Value, name: &str) -> Option<&'a str> {
    v[name].as_str().filter(|s| !s.trim().is_empty())
}

fn identity(v: &Value, name: &str) -> Option<String> {
    field(v, name)
        .filter(|s| {
            s.len() <= 256 && !s.contains(char::is_whitespace) && !s.contains(char::is_control)
        })
        .map(str::to_owned)
}

fn preview(profile: &ProfileConfig, raw: &str, limit: usize) -> String {
    safe_preview(&profile.redact(raw))
        .chars()
        .take(limit)
        .collect()
}

fn missed(p: &Value) -> bool {
    p["missed_steer"] == true
        || field(p, "missed_steer").is_some()
        || ["summary", "error", "text"]
            .iter()
            .any(|k| field(p, k).is_some_and(|s| s.contains("[steer did not land")))
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Child {
    key: String,
    subagent_id: Option<String>,
    title: String,
    model: Option<String>,
    active_tool: Option<String>,
    status: String,
    summary: Option<String>,
    duration_ms: Option<u64>,
    depth: u64,
    verified: bool,
    accepting_steer: bool,
    missed_steer: bool,
    #[serde(skip)]
    delegation: Option<String>,
    #[serde(skip)]
    index: Option<u64>,
    #[serde(skip)]
    child_session: Option<String>,
    #[serde(skip)]
    parent: Option<String>,
    #[serde(skip)]
    tools: u64,
    #[serde(skip)]
    announced: bool,
    #[serde(skip)]
    stopping: bool,
}

fn terminal(s: &str) -> bool {
    matches!(
        s,
        "completed" | "failed" | "error" | "timeout" | "interrupted" | "cancelled" | "ended"
    )
}

impl Child {
    fn compatible(&self, p: &Value) -> bool {
        [
            ("delegation_id", &self.delegation),
            ("child_session_id", &self.child_session),
            ("parent_id", &self.parent),
        ]
        .iter()
        .all(|(k, v)| v.as_deref().zip(field(p, k)).is_none_or(|(a, b)| a == b))
            && self
                .index
                .zip(p["task_index"].as_u64())
                .is_none_or(|(a, b)| a == b)
    }

    fn same_member(&self, p: &Value) -> bool {
        self.compatible(p)
            && self
                .delegation
                .as_ref()
                .is_none_or(|d| p["delegation_id"] == *d)
            && self
                .child_session
                .as_ref()
                .is_none_or(|s| p["child_session_id"] == *s)
            && self.parent.as_ref().is_none_or(|s| p["parent_id"] == *s)
            && self.index.is_none_or(|i| p["task_index"] == i)
    }

    fn update(&mut self, profile: &ProfileConfig, kind: &str, p: &Value) {
        let snapshot = kind == "list";
        let status = field(p, "status").unwrap_or("");
        self.missed_steer |= missed(p);
        if self.title.is_empty() {
            self.title = preview(profile, field(p, "goal").unwrap_or_default(), 200);
        }
        if self.model.is_none() {
            self.model = field(p, "model").map(|s| preview(profile, s, 80));
        }
        self.delegation = self
            .delegation
            .take()
            .or_else(|| identity(p, "delegation_id"));
        self.index = self.index.or_else(|| p["task_index"].as_u64());
        self.child_session = self
            .child_session
            .take()
            .or_else(|| identity(p, "child_session_id"));
        self.parent = self.parent.take().or_else(|| identity(p, "parent_id"));
        if let Some(d) = p["depth"].as_u64() {
            self.depth = d.min(6);
        }
        if !terminal(&self.status) {
            if terminal(status) || kind == "subagent.complete" {
                self.status = if terminal(status) { status } else { "ended" }.into();
                self.active_tool = None;
                self.verified = false;
                self.accepting_steer = false;
            } else {
                if status == "running"
                    || (!snapshot && kind != "subagent.spawn_requested" && status != "queued")
                {
                    self.status = "running".into();
                }
                let count = p["tool_count"].as_u64().unwrap_or(self.tools);
                if count >= self.tools {
                    if kind == "subagent.thinking" {
                        self.active_tool = None;
                    } else if let Some(name) =
                        field(p, if snapshot { "last_tool" } else { "tool_name" })
                    {
                        if !snapshot
                            || count > self.tools
                            || self.active_tool.is_none() && self.tools == 0
                        {
                            self.active_tool = Some(preview(profile, name, 64));
                        }
                    }
                    self.tools = count;
                }
                if snapshot {
                    self.verified = self.announced
                        && !self.stopping
                        && status == "running"
                        && self.same_member(p);
                    self.accepting_steer = self.verified && p["accepting_steer"] == true;
                }
            }
        }
        if kind == "subagent.complete" {
            if let Some(s) = field(p, "summary").or_else(|| field(p, "text")) {
                self.summary = Some(preview(
                    profile,
                    s.split("[steer did not land").next().unwrap_or("").trim(),
                    500,
                ));
            }
            self.duration_ms = p["duration_seconds"]
                .as_f64()
                .filter(|d| *d >= 0.)
                .map(|d| (d * 1000.) as u64)
                .or(self.duration_ms);
        }
    }

    fn event(&self) -> StreamEvent {
        StreamEvent::SubagentUpdated {
            subagent: self.clone(),
        }
    }
}

#[derive(Default)]
pub(super) struct Roster {
    rows: Vec<Child>,
    groups: std::collections::HashSet<String>,
    pub(super) refresh: bool,
    writes: std::collections::HashSet<String>,
}

impl Roster {
    pub(super) fn observe(
        &mut self,
        profile: &ProfileConfig,
        kind: &str,
        p: &Value,
    ) -> Vec<StreamEvent> {
        if p["name"] == "delegate_task" && matches!(kind, "tool.start" | "tool.complete") {
            self.refresh = true;
            if kind == "tool.complete" {
                let result = field(p, "result").and_then(|s| serde_json::from_str(s).ok());
                let result = result.as_ref().unwrap_or(&p["result"]);
                if let Some(group) = field(result, "delegation_id") {
                    self.groups.insert(group.to_owned());
                    return self.outcomes(&result["results"], Some(group));
                }
            }
            return vec![];
        }
        if !matches!(
            kind,
            "list"
                | "subagent.spawn_requested"
                | "subagent.start"
                | "subagent.progress"
                | "subagent.tool"
                | "subagent.thinking"
                | "subagent.text"
                | "subagent.complete"
        ) {
            return vec![];
        }
        let id = identity(p, "subagent_id");
        let delegation = identity(p, "delegation_id");
        let index = p["task_index"].as_u64();
        // An old emitter may not know an ID. Never manufacture an address
        // from a goal, agent_id, parent id, array position or child session.
        let key = match &id {
            Some(s) => format!("id:{s}"),
            None => format!("legacy:{:?}:{index:?}", delegation),
        };
        // A delegation + task pair can fill an initially anonymous row.
        // A list-only child remains observational until its own stamped frame.
        let pos = self.rows.iter().position(|r| {
            (id.is_some() && r.subagent_id == id)
                || (id.is_none() && r.key == key)
                || (delegation.is_some()
                    && index.is_some()
                    && r.delegation == delegation
                    && r.index == index
                    && (r.subagent_id.is_none() || id.is_none()))
        });
        let old = pos.map(|i| &self.rows[i]);
        let mut row = old.cloned().unwrap_or_else(|| Child {
            key,
            subagent_id: id.clone(),
            title: String::new(),
            model: None,
            active_tool: None,
            status: "queued".into(),
            summary: None,
            duration_ms: None,
            depth: 1,
            verified: false,
            accepting_steer: false,
            missed_steer: false,
            delegation,
            index,
            child_session: None,
            parent: None,
            tools: 0,
            announced: false,
            stopping: false,
        });
        if !row.compatible(p) {
            return vec![];
        }
        if kind != "list" {
            if let Some(d) = identity(p, "delegation_id") {
                self.groups.insert(d);
            }
            if id.is_some() {
                row.announced = true;
                row.subagent_id = id;
            }
        }
        row.update(profile, kind, p);
        if old == Some(&row) {
            return vec![];
        }
        if kind != "list"
            && !terminal(&row.status)
            && old.as_ref().is_none_or(|r| {
                r.status != row.status
                    || r.delegation != row.delegation
                    || row.announced != r.announced
            })
        {
            self.refresh = true;
        }
        let ev = row.event();
        match pos {
            Some(i) => self.rows[i] = row,
            None => self.rows.push(row),
        }
        vec![ev]
    }

    // The durable arrays contain unrelated historical fan-outs. Require both
    // identifiers and only settle a child already attached to this answer.
    fn outcomes(&mut self, values: &Value, group: Option<&str>) -> Vec<StreamEvent> {
        let mut events = vec![];
        for p in values.as_array().into_iter().flatten() {
            let (Some(d), Some(i)) = (
                group.or_else(|| field(p, "delegation_id")),
                p["task_index"].as_u64(),
            ) else {
                continue;
            };
            for row in self
                .rows
                .iter_mut()
                .filter(|r| r.delegation.as_deref() == Some(d) && r.index == Some(i))
            {
                let old = row.clone();
                row.missed_steer |= missed(p);
                if let Some(status) =
                    field(p, "status").filter(|s| terminal(s) && !terminal(&row.status))
                {
                    row.status = status.into();
                    row.verified = false;
                    row.accepting_steer = false;
                    row.active_tool = None;
                }
                if *row != old {
                    events.push(row.event());
                }
            }
        }
        events
    }

    pub(super) fn sync(&mut self, profile: &ProfileConfig, list: &Value) -> Vec<StreamEvent> {
        let mut events = vec![];
        for row in &mut self.rows {
            let Some(id) = &row.subagent_id else { continue };
            if terminal(&row.status) {
                continue;
            }
            let old = row.clone();
            if let Some(p) = unique(list, id).filter(|p| row.compatible(p)) {
                row.update(profile, "list", p);
            } else {
                row.verified = false;
                row.accepting_steer = false;
            }
            if old != *row {
                events.push(row.event());
            }
        }
        for p in list["subagents"].as_array().into_iter().flatten() {
            let Some(id) = identity(p, "subagent_id") else {
                continue;
            };
            if field(p, "delegation_id").is_some_and(|d| self.groups.contains(d))
                && !self
                    .rows
                    .iter()
                    .any(|r| r.subagent_id.as_ref() == Some(&id))
                && unique(list, &id).is_some()
                && matches!(field(p, "status"), Some("running" | "queued"))
            {
                events.extend(self.observe(profile, "list", p));
            }
        }
        for k in ["outcomes", "delegations"] {
            events.extend(self.outcomes(&list[k], None));
        }
        events
    }
}

fn unique<'a>(list: &'a Value, id: &str) -> Option<&'a Value> {
    let mut matches = list["subagents"]
        .as_array()?
        .iter()
        .filter(|p| p["subagent_id"] == id);
    let first = matches.next()?;
    matches.next().is_none().then_some(first)
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Target {
    request_id: String,
    run_id: String,
    profile_id: String,
    bot_id: String,
    session_id: String,
    subagent_id: String,
}

impl Target {
    async fn resolve(&self, state: &AppState) -> Result<NativeGatewayTransport, String> {
        let profile = crate::active_profile(state).await.map_err(|_| STALE)?;
        let (route, run) = crate::active_turn(state, &self.request_id).await?;
        let native = route.child_transport()?;
        if run != self.run_id
            || self.profile_id != native.profile.id
            || self.bot_id != native.bot
            || !native.connection.live()
            || profile != *native.profile
            || !native
                .connection
                .dispatch
                .lock()
                .unwrap()
                .sessions
                .contains_key(&self.session_id)
        {
            return Err(STALE.into());
        }
        native
            .with_turn(&run, |t| {
                t.session == self.session_id
                    && t.generation.is_some()
                    && t.children.rows.iter().any(|r| {
                        r.subagent_id.as_ref() == Some(&self.subagent_id)
                            && r.status == "running"
                            && r.verified
                    })
            })?
            .then_some(native)
            .ok_or_else(|| STALE.into())
    }

    async fn recheck(
        &self,
        state: &AppState,
        original: &NativeGatewayTransport,
    ) -> Result<(), String> {
        let current = self.resolve(state).await?;
        if !Arc::ptr_eq(&current.turn, &original.turn) {
            return Err(STALE.into());
        }
        Ok(())
    }

    fn params(&self) -> Value {
        json!({"session_id":self.session_id,"subagent_id":self.subagent_id})
    }

    async fn membership(&self, native: &NativeGatewayTransport, steer: bool) -> Result<(), String> {
        let list = native
            .connection
            .call("subagent.list", json!({"session_id":self.session_id}))
            .await
            .map_err(|_| STALE)?;
        let p = unique(&list, &self.subagent_id).ok_or(STALE)?;
        if p["status"] != "running"
            || (steer && p["accepting_steer"] != true)
            || !native.with_turn(&self.run_id, |t| {
                t.children.rows.iter().any(|r| {
                    r.subagent_id.as_ref() == Some(&self.subagent_id)
                        && r.same_member(p)
                        && (!steer || r.accepting_steer)
                })
            })?
        {
            return Err(STALE.into());
        }
        Ok(())
    }

    pub(crate) async fn tail(&self, state: &AppState) -> Result<Tail, String> {
        let native = self.resolve(state).await?;
        let p = native
            .connection
            .call("subagent.tail", self.params())
            .await
            .map_err(|_| "暂时无法读取子代理日志")?;
        self.recheck(state, &native).await?;
        let (Some(available), Some(raw), Some(truncated)) = (
            p["available"].as_bool(),
            p["text"].as_str(),
            p["truncated"].as_bool(),
        ) else {
            return Err(STALE.into());
        };
        if p["subagent_id"] != self.subagent_id || raw.len() > 16384 {
            return Err(STALE.into());
        }
        if !available {
            self.membership(&native, false).await?;
            self.recheck(state, &native).await?;
        }
        // A truncated first line can start inside a credential or hidden thought.
        let raw = if !available {
            ""
        } else if truncated {
            raw.split_once('\n').map_or("", |(_, s)| s)
        } else {
            raw
        };
        let safe = safe_preview(&native.profile.redact(raw));
        let lines = safe.lines().collect::<Vec<_>>();
        Ok(Tail {
            available,
            truncated: truncated || lines.len() > 30,
            text: lines[lines.len().saturating_sub(30)..].join("\n"),
        })
    }

    pub(crate) async fn control(
        &self,
        state: &AppState,
        text: Option<&str>,
    ) -> Result<&'static str, String> {
        let native = self.resolve(state).await?;
        let mut params = self.params();
        let method = if let Some(s) = text {
            if s.trim().is_empty() || s.len() > 8192 {
                return Err("插话不能为空或超过 8 KiB".into());
            }
            params["text"] = json!(crate::workspace_refs::literal_prompt(s.trim()));
            "subagent.steer"
        } else {
            "subagent.interrupt"
        };
        if !native.with_turn(&self.run_id, |t| {
            t.children.writes.insert(self.subagent_id.clone())
        })? {
            return Err("请等待上一次操作的回执".into());
        }
        let receipt = async {
            self.membership(&native, text.is_some()).await?;
            self.recheck(state, &native).await?;
            let p = native
                .connection
                .call(method, params.clone())
                .await
                .map_err(|e| match e {
                    RpcError::Refused { .. } => "网关拒绝了子代理操作",
                    _ => UNKNOWN,
                })?;
            if p["subagent_id"] != self.subagent_id {
                return Err(UNKNOWN.to_string());
            }
            match text {
                Some(_) if missed(&p) => Ok("missed"),
                Some(_) if p["status"] == "rejected" => Ok("rejected"),
                Some(_) if p["status"] == "queued" && p["text"] == params["text"] => Ok("queued"),
                None if p["found"] == true => Ok("requested"),
                None if p["found"] == false => Ok("not_found"),
                _ => Err(UNKNOWN.to_string()),
            }
        }
        .await;
        let _ = native.with_turn(&self.run_id, |t| {
            t.children.writes.remove(&self.subagent_id);
            if matches!(receipt, Ok("requested" | "not_found")) {
                if let Some(r) = t
                    .children
                    .rows
                    .iter_mut()
                    .find(|r| r.subagent_id.as_ref() == Some(&self.subagent_id))
                {
                    r.stopping = true;
                    r.verified = false;
                }
            }
        });
        receipt
    }
}

#[derive(Serialize)]
pub(crate) struct Tail {
    available: bool,
    text: String,
    truncated: bool,
}

#[tauri::command]
pub(crate) async fn tail_subagent(
    state: State<'_, Arc<AppState>>,
    target: Target,
) -> Result<Tail, String> {
    target.tail(&state).await
}
#[tauri::command]
pub(crate) async fn steer_subagent(
    state: State<'_, Arc<AppState>>,
    target: Target,
    text: String,
) -> Result<&'static str, String> {
    target.control(&state, Some(&text)).await
}
#[tauri::command]
pub(crate) async fn interrupt_subagent(
    state: State<'_, Arc<AppState>>,
    target: Target,
) -> Result<&'static str, String> {
    target.control(&state, None).await
}
