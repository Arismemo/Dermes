use super::*;
use std::time::{Duration, Instant};
use url::Url;

pub(super) fn base(raw: &str) -> Result<String> {
    let mut s = raw.trim().trim_end_matches('/');
    if s.contains(['\\', '\r', '\n', '\t'])
        || !s.starts_with("http://") && !s.starts_with("https://")
    {
        return Err("url");
    }
    let url = Url::parse(s).map_err(|_| "url")?;
    if !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || url.host_str().is_none()
    {
        return Err("url");
    }
    for suffix in ["/chat/completions", "/responses", "/messages", "/models"] {
        if s.to_ascii_lowercase().ends_with(suffix)
            && url.path().to_ascii_lowercase().ends_with(suffix)
        {
            s = s[..s.len() - suffix.len()].trim_end_matches('/');
            break;
        }
    }
    Ok(s.into())
}
pub(super) fn same_origin(row: &Y, url: &str) -> Result<()> {
    let origin = |s: &str| Url::parse(s).map(|u| u.origin()).map_err(|_| "origin");
    if origin(row["base_url"].as_str().ok_or("origin")?)? != origin(url)? {
        return Err("origin");
    }
    Ok(())
}
pub(super) async fn run(store: &Store, e: &Edit) -> Result<ProbeModelsResult> {
    e.validate()?;
    let mut base = base(&e.base_url)?;
    if !regex::Regex::new(r"(?i)/v\d+(beta\d*)?$")
        .unwrap()
        .is_match(&base)
    {
        base.push_str("/v1")
    }
    let mut key = e.api_key.clone();
    if key.is_empty() && e.editing {
        let rows = entries(&store.doc);
        let row = &rows.get(&e.id).ok_or("conflict")?.0;
        key = credential(&e.id, row, &store.env).1;
        if !key.is_empty() {
            same_origin(row, &base)?
        }
    }
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(8))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "network")?;
    let mut req = client.get(format!("{base}/models"));
    if e.api_mode == "anthropic_messages" {
        req = req.header("anthropic-version", "2023-06-01");
        if !key.is_empty() {
            req = req.header("x-api-key", &key)
        }
    } else if !key.is_empty() {
        req = req.bearer_auth(&key)
    }
    let started = Instant::now();
    let mut response = req.send().await.map_err(|_| "network")?;
    match response.status().as_u16() {
        200..=299 => (),
        300..=399 => return Err("redirect"),
        401 | 403 => {
            return Err(if key.is_empty() {
                "missing"
            } else if e.api_key.is_empty() {
                "savedRejected"
            } else {
                "newRejected"
            })
        }
        _ => return Err("network"),
    }
    let mut body = vec![];
    while let Some(bytes) = response.chunk().await.map_err(|_| "network")? {
        if body.len() + bytes.len() > 2 * 1024 * 1024 {
            return Err("tooLarge");
        }
        body.extend_from_slice(&bytes)
    }
    let latency_ms = started.elapsed().as_millis() as u64;
    let value: serde_json::Value = serde_json::from_slice(&body).map_err(|_| "response")?;
    let mut found = BTreeMap::new();
    for m in value["data"].as_array().ok_or("response")? {
        let Some(id) = m["id"].as_str().filter(|s| valid_model(s)) else {
            continue;
        };
        if !key.is_empty() && (id.contains(&key) || (id.len() >= 6 && key.starts_with(id))) {
            continue;
        }
        found
            .entry(id.to_owned())
            .or_insert_with(|| ConfiguredModelEntry {
                id: id.into(),
                context_length: m["context_length"]
                    .as_u64()
                    .or(m["max_model_len"].as_u64())
                    .filter(|n| *n > 0),
                supports_reasoning: m["reasoning"] == true
                    || m["reasoning"].is_object()
                    || m["supports_reasoning"] == true
                    || m["supported_reasoning_levels"]
                        .as_array()
                        .is_some_and(|a| !a.is_empty()),
            });
    }
    Ok(ProbeModelsResult {
        latency_ms,
        models: found.into_values().collect(),
    })
}
