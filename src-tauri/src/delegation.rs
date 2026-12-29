//! Display-only filtering shared by the two delegation transports.
use crate::{config::ProfileConfig, hermes::StreamEvent};
use regex::Regex;
use serde_json::Value;
use std::{collections::HashMap, sync::OnceLock};

// The shared live transcript contains 'think' and 'user' lines independently
// of the parent's reasoning setting. Omit them, even on a verbose gateway.
pub(crate) fn safe_preview(raw: &str) -> String {
    static PRIVATE: OnceLock<Regex> = OnceLock::new();
    let private = PRIVATE.get_or_init(|| Regex::new(
        r#"(?ix) (?:authorization|cookie|password|passwd|api[_-]?key|secret|access[_-]?key|token|private[_-]?key|missed_steer|output_tail|tool_trace|live_transcript)["'\s]*[:=]|bearer\s+|sk-[a-z0-9_-]{6,}|gh[pousr]_|github_pat_|AKIA[A-Z0-9]{16}|://[^/\s]+:[^/\s]+@|steer\s+did\s+not\s+land|(?:^|\s)(?:think|user)\s*\||<context_(?:file|git_diff)|(?:^|[/\s])\.env\b"#).unwrap());
    if raw.contains("PRIVATE KEY") || raw.contains("<context_") || raw.contains("</context_") {
        return "[已隐藏敏感内容]".into();
    }
    raw.lines()
        .map(|line| {
            if private.is_match(line) || line.contains('\x1b') {
                "[已隐藏敏感内容]".to_owned()
            } else {
                line.chars()
                    .filter(|c| !c.is_control() || *c == '\t')
                    .collect()
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn remove_private(value: &mut Value) {
    match value {
        Value::Array(rows) => rows.iter_mut().for_each(remove_private),
        Value::Object(object) => {
            // A result can carry missed_steer without enough identity to
            // attribute it to one child. Preserve the warning, never the text.
            if object
                .get("missed_steer")
                .is_some_and(|v| v == true || v.as_str().is_some_and(|s| !s.is_empty()))
            {
                object.insert("有插话未送达".into(), Value::Bool(true));
            }
            for key in [
                "output_tail",
                "tool_trace",
                "missed_steer",
                "live_transcript",
                "context",
                "reasoning",
            ] {
                object.remove(key);
            }
            object.values_mut().for_each(remove_private);
        }
        Value::String(s) => {
            if let Some(i) = s.find("[steer did not land") {
                s.truncate(i);
            }
        }
        _ => {}
    }
}

pub(crate) fn tool_preview(profile: &ProfileConfig, raw: &str) -> String {
    let mut safe = profile.redact(raw);
    if let Ok(mut value @ (Value::Object(_) | Value::Array(_))) = serde_json::from_str(&safe) {
        remove_private(&mut value);
        safe = profile.redact(&value.to_string());
    }
    safe_preview(&safe).chars().take(16384).collect()
}

// Responses can split one sensitive argument across several deltas. Hold
// those until a full argument snapshot arrives, or the output closes it.
#[derive(Default)]
pub(crate) struct ApiDelegates(HashMap<String, String>);

impl ApiDelegates {
    pub(crate) fn project(&mut self, profile: &ProfileConfig, events: &mut Vec<StreamEvent>) {
        let mut flush = Vec::new();
        events.retain_mut(|ev| {
            match ev {
                StreamEvent::ToolCallStarted {
                    call_id,
                    name,
                    arguments,
                } if name == "delegate_task" => {
                    let buffered = self.0.insert(call_id.clone(), String::new());
                    if arguments.is_empty() {
                        *arguments = buffered.unwrap_or_default();
                    }
                    *arguments = tool_preview(profile, arguments);
                }
                StreamEvent::ToolCallArgsDelta { call_id, delta } => {
                    if let Some(buffer) = self.0.get_mut(call_id) {
                        if buffer.len() < 65536 {
                            buffer.push_str(delta)
                        }
                        return false;
                    }
                }
                StreamEvent::ToolCallFinished { call_id, output, .. } => {
                    if let Some(buffer) = self.0.get(call_id) {
                        if !buffer.is_empty() {
                            flush.push(StreamEvent::ToolCallStarted {
                                call_id: call_id.clone(),
                                name: "delegate_task".into(),
                                arguments: tool_preview(profile, buffer),
                            });
                        }
                        *output = tool_preview(profile, output);
                    }
                }
                _ => {}
            }
            true
        });
        if !flush.is_empty() {
            events.splice(0..0, flush);
        }
    }
}
