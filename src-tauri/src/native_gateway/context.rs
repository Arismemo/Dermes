//! Only project token counts. The shared owner also returns private paths and cache diagnostics.
use super::{NativeGatewayTransport, RpcError};
use crate::hermes::ApiFailure;
use serde::Serialize;
use serde_json::{json, Value};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Breakdown {
    pub counts: [u64; 5],
    used: Option<u64>,
    limit: Option<u64>,
    measured: bool,
    slash: bool,
}

const IDS: [&str; 8] = [
    "system_prompt",
    "tool_definitions",
    "rules",
    "skills",
    "mcp",
    "subagent_definitions",
    "memory",
    "conversation",
];
const GROUPS: [usize; 8] = [0, 4, 0, 2, 4, 4, 1, 3];

fn project(rows: Vec<(usize, u64)>) -> Option<[u64; 5]> {
    let mut seen = [false; 8];
    let mut counts = [0; 5];
    let mut total = 0u64;
    for (i, n) in rows {
        total = total.checked_add(n)?;
        if seen[i] || total > (1 << 53) - 1 {
            return None;
        }
        seen[i] = true;
        counts[GROUPS[i]] += n;
    }
    (seen[7] && total > 0).then_some(counts)
}

fn structured(v: &Value) -> Option<Breakdown> {
    let counts = project(
        v["categories"]
            .as_array()?
            .iter()
            .map(|c| {
                Some((
                    IDS.iter().position(|id| c["id"] == *id)?,
                    c["tokens"].as_u64()?,
                ))
            })
            .collect::<Option<_>>()?,
    )?;
    if v["estimated_total"].as_u64()? != counts.iter().sum::<u64>() {
        return None;
    }
    let meter = |key: &str| v[key].as_u64().filter(|&n| n > 0 && n < 1 << 53);
    Some(Breakdown {
        counts,
        used: meter("context_used"),
        limit: meter("context_max"),
        measured: v["context_estimated"] == false && v["context_source"] == "provider_usage",
        slash: false,
    })
}

fn table(v: &Value) -> Option<Breakdown> {
    if !v["type"].is_null() && v["type"] != "exec" {
        return None;
    }
    // Hermes 1.1.1 localizes labels and units but keeps stable glyphs and comma grouping.
    let mut rows = Vec::new();
    for line in v["output"].as_str()?.lines() {
        let Some(i) = "■▣▩▤▥▦▧▨"
            .chars()
            .position(|c| line.trim_start().starts_with(c))
        else {
            continue;
        };
        let (_, rest) = line.split_once('~')?;
        let raw = rest.split_whitespace().next()?;
        let mut groups = raw.split(',');
        if !(1..=3).contains(&groups.next()?.len())
            || groups.any(|g| g.len() != 3)
            || !raw.bytes().all(|b| b.is_ascii_digit() || b == b',')
            || !rest.ends_with('%')
        {
            return None;
        }
        rows.push((i, raw.replace(',', "").parse().ok()?));
    }
    Some(Breakdown {
        counts: project(rows)?,
        used: None,
        limit: None,
        measured: false,
        slash: true,
    })
}

impl NativeGatewayTransport {
    pub(crate) async fn context(&self, id: &str) -> Result<Option<Breakdown>, String> {
        if id.trim().is_empty() {
            return Err("会话标识为空".into());
        }
        let params = json!({"session_id":id});
        match self
            .connection
            .call("session.context_breakdown", params.clone())
            .await
        {
            Ok(v) => Ok(structured(&v)),
            Err(RpcError::Refused { code: -32601, .. }) => {
                let catalog = self.rpc("commands.catalog", params).await?;
                if catalog["commands"]["/context"]["slash_exec"] != true
                    || catalog["canon"]["/context"] != "/context"
                {
                    return Ok(None);
                }
                let v = self
                    .rpc("slash.exec", json!({"session_id":id,"command":"/context"}))
                    .await?;
                Ok(table(&v))
            }
            Err(e) => Err(ApiFailure::from(e).message),
        }
    }
}

#[test]
fn strict_projection() {
    let mut v = json!({"categories":[{"id":"conversation","tokens":0},{"id":"rules","tokens":3}],"estimated_total":3});
    assert_eq!(structured(&v).unwrap().counts, [3, 0, 0, 0, 0]);
    v["categories"][1]["id"] = json!("conversation");
    assert!(structured(&v).is_none());
    assert!(table(&json!({"type":"send","output":"▨ history ~2 tokens ~2%"})).is_none());
    assert!(table(&json!({"output":"▨ history ~2,3 tokens ~2%"})).is_none());
}

#[test]
fn occupancy_uses_window_fields_only_and_preserves_estimate_provenance() {
    let mut v = json!({
        "categories":[{"id":"conversation","tokens":1000}], "estimated_total":1000,
        "input_tokens":900000, "total_tokens":999999, "model":"openai-codex/gpt-6.3-astra",
        "context_max":1000, "context_used":1000, "context_estimated":true,
        "context_source":"local_estimate"
    });
    assert!(!structured(&v).unwrap().measured);
    v["context_source"] = json!("provider_usage");
    v["context_estimated"] = json!(false);
    v["context_used"] = json!(120);
    let current = structured(&v).unwrap();
    assert!(current.measured);
    assert_eq!(current.used, Some(120));
    assert_eq!(current.limit, Some(1000));
    v["context_max"] = Value::Null;
    v["context_used"] = Value::Null;
    let missing = structured(&v).unwrap();
    assert_eq!(missing.limit, None);
    assert_eq!(missing.used, None);
}
