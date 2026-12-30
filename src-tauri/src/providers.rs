//! Provider credentials stay in the selected Hermes home. IPC exposes an allowlist
//! of configuration metadata. Only the client registry and reasoning list use TOML.
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BuiltinProviderSpec {
    pub id: &'static str,
    pub name: &'static str,
    pub key_env: &'static str,
    pub default_base_url: Option<&'static str>,
    pub optional_key: bool,
}
pub const BUILTIN_PROVIDERS: &[BuiltinProviderSpec] = &[
    BuiltinProviderSpec {
        id: "openrouter",
        name: "OpenRouter",
        key_env: "OPENROUTER_API_KEY",
        default_base_url: Some("https://openrouter.ai/api/v1"),
        optional_key: false,
    },
    BuiltinProviderSpec {
        id: "anthropic",
        name: "Anthropic",
        key_env: "ANTHROPIC_API_KEY",
        default_base_url: Some("https://api.anthropic.com"),
        optional_key: false,
    },
    BuiltinProviderSpec {
        id: "openai",
        name: "OpenAI",
        key_env: "OPENAI_API_KEY",
        default_base_url: Some("https://api.openai.com/v1"),
        optional_key: false,
    },
    BuiltinProviderSpec {
        id: "deepseek",
        name: "DeepSeek",
        key_env: "DEEPSEEK_API_KEY",
        default_base_url: Some("https://api.deepseek.com/v1"),
        optional_key: false,
    },
    BuiltinProviderSpec {
        id: "gemini",
        name: "Google Gemini",
        key_env: "GEMINI_API_KEY",
        default_base_url: None,
        optional_key: false,
    },
    BuiltinProviderSpec {
        id: "xai",
        name: "xAI (Grok)",
        key_env: "XAI_API_KEY",
        default_base_url: Some("https://api.x.ai/v1"),
        optional_key: false,
    },
    BuiltinProviderSpec {
        id: "zai",
        name: "Z.ai / GLM",
        key_env: "GLM_API_KEY",
        default_base_url: None,
        optional_key: false,
    },
    BuiltinProviderSpec {
        id: "kimi-coding",
        name: "Kimi / Moonshot",
        key_env: "MOONSHOT_API_KEY",
        default_base_url: None,
        optional_key: false,
    },
    BuiltinProviderSpec {
        id: "fireworks",
        name: "Fireworks AI",
        key_env: "FIREWORKS_API_KEY",
        default_base_url: Some("https://api.fireworks.ai/inference/v1"),
        optional_key: false,
    },
    BuiltinProviderSpec {
        id: "minimax",
        name: "MiniMax",
        key_env: "MINIMAX_API_KEY",
        default_base_url: None,
        optional_key: false,
    },
    BuiltinProviderSpec {
        id: "lmstudio",
        name: "LM Studio (Local)",
        key_env: "LMSTUDIO_API_KEY",
        default_base_url: Some("http://127.0.0.1:1234/v1"),
        optional_key: true,
    },
];
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ConfiguredModelEntry {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[serde(alias = "context_length")]
    pub context_length: Option<u64>,
    #[serde(default)]
    #[serde(alias = "supports_reasoning")]
    pub supports_reasoning: bool,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProbeModelsResult {
    pub latency_ms: u64,
    pub models: Vec<ConfiguredModelEntry>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BuiltinProviderStatus {
    pub id: String,
    pub name: String,
    pub key_env: String,
    pub has_key: bool,
    pub optional_key: bool,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomProviderPublic {
    pub id: String,
    pub name: String,
    pub base_url: String,
    pub api_mode: String, // "chat_completions" | "codex_responses" | "anthropic_messages"
    pub key_env: String,
    pub has_key: bool,
    pub default_model: Option<String>,
    pub discover_models: bool,
    pub models: Vec<ConfiguredModelEntry>,
    pub legacy_source: bool,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProvidersWorkspaceState {
    /// "local" (本机读写) | "ssh" (SSH 远端网关读写) | "http_client_only" (纯 HTTP 仅登记客户端模型目录)
    pub capability: String,
    #[serde(default)]
    pub route: String,
    pub bot_id: String,
    pub active_provider: Option<String>,
    pub active_model: Option<String>,
    pub builtins: Vec<BuiltinProviderStatus>,
    pub custom_providers: Vec<CustomProviderPublic>,
    /// 纯 HTTP 节点或补充登记在 ~/.config/dermes/config.toml 里的客户端模型目录与思考白名单
    pub client_custom_models: Vec<ConfiguredModelEntry>,
}

use crate::{
    active_profile, bots,
    config::{self, ProfileConfig},
    management::{ModelOption, WorkspaceCatalog},
    skills::files,
    AppState, BackendTransport, TransportRouter,
};
use serde_yaml_ng::{Mapping, Value as Y};
use std::{
    path::{Path, PathBuf},
    sync::Arc,
};
use tauri::State;
pub(crate) mod fake_ip;
mod probe;
#[cfg(test)]
mod tests;

type Result<T> = std::result::Result<T, &'static str>;
const CONFIG: &str = "config";
const INVALID: &str = "invalid";
const SCOPE: &str = "scope";
static WRITE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct Edit {
    action: String,
    id: String,
    name: String,
    base_url: String,
    api_mode: String,
    api_key: String,
    models: Vec<ConfiguredModelEntry>,
    default_model: Option<String>,
    discover_models: bool,
    set_default: bool,
    editing: bool,
}
fn reserved(id: &str) -> bool {
    matches!(id, "auto" | "default" | "nous" | "portal")
        || BUILTIN_PROVIDERS.iter().any(|x| x.id == id)
}
fn valid_slug(id: &str) -> bool {
    (2..=48).contains(&id.len())
        && id.as_bytes()[0].is_ascii_alphanumeric()
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"_-".contains(&b))
        && !reserved(id)
}
fn valid_model(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 512
        && !id.chars().any(|c| c.is_control() || c.is_whitespace())
        && !id.contains('*')
}
fn validate_models(models: &[ConfiguredModelEntry]) -> Result<()> {
    let mut ids = std::collections::HashSet::new();
    if models
        .iter()
        .any(|m| !valid_model(&m.id) || !ids.insert(&m.id) || m.context_length == Some(0))
    {
        return Err(INVALID);
    }
    Ok(())
}
fn valid_env(k: &str) -> bool {
    (3..=65).contains(&k.len())
        && k.as_bytes()[0].is_ascii_uppercase()
        && k.bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_')
}
fn assignment(line: &str) -> Option<(&str, &str)> {
    let line = line.trim_start();
    let (k, v) = line
        .strip_prefix("export ")
        .unwrap_or(line)
        .split_once('=')?;
    Some((k.trim(), v.trim()))
}
fn decode(raw: &str) -> String {
    if let Some(q @ ('\'' | '"')) = raw.chars().next() {
        let mut out = String::new();
        let mut chars = raw[1..].chars();
        while let Some(c) = chars.next() {
            if c == q {
                return out;
            }
            if c == '\\' {
                if let Some(n) = chars.next() {
                    if n != q && n != '\\' {
                        out.push(c)
                    }
                    out.push(n)
                }
            } else {
                out.push(c)
            }
        }
        return String::new();
    }
    raw.split_once(" #")
        .map_or(raw, |(v, _)| v.trim_end())
        .into()
}
type Env = BTreeMap<String, String>;
fn dotenv(raw: &str) -> Env {
    raw.lines()
        .filter_map(assignment)
        .filter(|(k, _)| valid_env(k))
        .map(|(k, v)| (k.into(), decode(v)))
        .collect()
}
fn patch_env(raw: &str, key: &str, value: &str) -> Result<String> {
    if !valid_env(key) || value.contains(['\r', '\n', '\0']) {
        return Err(INVALID);
    }
    let quoted = if value
        .chars()
        .any(|c| c.is_whitespace() || "#'\"\\$".contains(c))
    {
        format!("'{}'", value.replace('\\', "\\\\").replace('\'', "\\'"))
    } else {
        value.into()
    };
    let mut replacement = (!value.is_empty()).then(|| format!("{key}={quoted}"));
    let mut out = String::new();
    for line in raw.split_inclusive('\n') {
        if assignment(line).is_some_and(|(k, _)| k == key) {
            if let Some(new) = replacement.take() {
                out.push_str(&new);
                out.push_str(if line.ends_with("\r\n") { "\r\n" } else { "\n" })
            }
        } else {
            out.push_str(line)
        }
    }
    if let Some(new) = replacement {
        if !out.is_empty() && !out.ends_with('\n') {
            out.push('\n')
        }
        out.push_str(&new);
        out.push('\n')
    }
    Ok(out)
}

fn legacy_id(row: &Y) -> String {
    row["id"]
        .as_str()
        .or(row["slug"].as_str())
        .or(row["name"].as_str())
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase()
        .replace(' ', "-")
}
fn entries(doc: &Y) -> BTreeMap<String, (Y, bool)> {
    let mut out = BTreeMap::new();
    for v in doc["custom_providers"].as_sequence().into_iter().flatten() {
        out.insert(legacy_id(v), (v.clone(), true));
    }
    for (key, v) in doc["providers"].as_mapping().into_iter().flatten() {
        if let Some(id) = key.as_str() {
            let mut row = out.remove(id).map(|(v, _)| v).unwrap_or(Y::Null);
            if let (Some(dst), Some(src)) = (row.as_mapping_mut(), v.as_mapping()) {
                dst.extend(src.clone())
            } else {
                row = v.clone()
            }
            out.insert(id.into(), (row, false));
        }
    }
    out
}
fn credential(id: &str, v: &Y, env: &Env) -> (String, String) {
    let raw = v["api_key"].as_str().unwrap_or("");
    let reference = raw.strip_prefix("${").and_then(|s| s.strip_suffix('}'));
    let slug = id.to_ascii_uppercase().replace('-', "_");
    let legacy = format!("HERMES_CUSTOM_{slug}_API_KEY");
    let key = v["key_env"]
        .as_str()
        .or(reference)
        .map(str::to_owned)
        .unwrap_or_else(|| {
            if env.contains_key(&legacy) {
                legacy
            } else {
                format!("PROVIDER_{slug}_API_KEY")
            }
        });
    let secret = if reference.is_none() && !raw.is_empty() {
        raw.into()
    } else {
        env.get(&key).cloned().unwrap_or_default()
    };
    (key, secret)
}
fn custom(doc: &Y, env: &Env) -> Vec<CustomProviderPublic> {
    entries(doc)
        .into_iter()
        .filter_map(|(id, (v, legacy_source))| {
            if !valid_slug(&id) || !v.is_mapping() {
                return None;
            }
            let (key_env, secret) = credential(&id, &v, env);
            let base_url = v["base_url"]
                .as_str()
                .filter(|s| probe::base(s).is_ok())
                .unwrap_or("")
                .to_owned();
            let default_model = v["model"].as_str().map(str::to_owned);
            let mut models = Vec::new();
            for (k, m) in v["models"].as_mapping().into_iter().flatten() {
                if let Some(id) = k.as_str() {
                    models.push(ConfiguredModelEntry {
                        id: id.into(),
                        context_length: m["context_length"].as_u64(),
                        supports_reasoning: false,
                    })
                }
            }
            for m in v["models"].as_sequence().into_iter().flatten() {
                if let Some(id) = m.as_str().or(m["id"].as_str()) {
                    models.push(ConfiguredModelEntry {
                        id: id.into(),
                        context_length: m["context_length"].as_u64(),
                        supports_reasoning: false,
                    })
                }
            }
            if let Some(m) = &default_model {
                if !models.iter().any(|x| x.id == *m) {
                    models.push(ConfiguredModelEntry {
                        id: m.clone(),
                        context_length: None,
                        supports_reasoning: false,
                    })
                }
            }
            Some(CustomProviderPublic {
                name: v["name"].as_str().unwrap_or(&id).into(),
                id,
                base_url,
                api_mode: v["api_mode"].as_str().unwrap_or("chat_completions").into(),
                has_key: !secret.is_empty(),
                key_env: if valid_env(&key_env) {
                    key_env
                } else {
                    String::new()
                },
                default_model,
                discover_models: v["discover_models"].as_bool().unwrap_or(models.is_empty()),
                models,
                legacy_source,
            })
        })
        .collect()
}
// Keep unrelated block YAML byte-for-byte, including comments. Check the result
// against the complete parsed document before publishing. Flow maps and aliases
// that cross sections need a full serialization to preserve their values.
fn merge_yaml(raw: &str, doc: &Y, default: bool) -> Result<String> {
    let mut keys = vec!["providers", "custom_providers"];
    if default {
        keys.push("model")
    }
    merge_sections(raw, doc, keys)
}

fn merge_sections(raw: &str, doc: &Y, keys: Vec<&str>) -> Result<String> {
    let mut output = String::new();
    let mut skip = false;
    for line in raw.split_inclusive('\n') {
        if !line.starts_with(char::is_whitespace) && !line.starts_with(['#', '-']) {
            let key = line
                .split_once(':')
                .map(|(k, _)| k.trim().trim_matches(['\'', '"']));
            skip = key.is_some_and(|k| keys.contains(&k));
        }
        if !skip || line.starts_with('#') {
            output.push_str(line)
        }
    }
    if !output.is_empty() && !output.ends_with('\n') {
        output.push('\n')
    }
    for key in keys {
        if let Some(v) = doc.get(key) {
            let mut part = Mapping::new();
            part.insert(key.into(), v.clone());
            output.push_str(&serde_yaml_ng::to_string(&part).map_err(|_| CONFIG)?);
        }
    }
    if serde_yaml_ng::from_str::<Y>(&output).ok().as_ref() != Some(doc) {
        output = serde_yaml_ng::to_string(doc).map_err(|_| CONFIG)?;
        if serde_yaml_ng::from_str::<Y>(&output).ok().as_ref() != Some(doc) {
            return Err(CONFIG);
        }
    }
    Ok(output)
}

struct Store {
    home: PathBuf,
    yaml: Option<String>,
    raw: Option<String>,
    doc: Y,
    env: Env,
}
impl Store {
    fn load(home: &Path) -> Result<Self> {
        let yaml = files::read(&home.join("config.yaml")).map_err(|_| CONFIG)?;
        let raw = files::read(&home.join(".env")).map_err(|_| CONFIG)?;
        let mut doc: Y =
            serde_yaml_ng::from_str(yaml.as_deref().unwrap_or("")).map_err(|_| CONFIG)?;
        if doc.is_null() {
            doc = Y::Mapping(Mapping::new())
        }
        if !doc.is_mapping()
            || !(doc["providers"].is_mapping() || doc["providers"].is_null())
            || !(doc["custom_providers"].is_sequence() || doc["custom_providers"].is_null())
        {
            return Err(CONFIG);
        }
        let env = dotenv(raw.as_deref().unwrap_or(""));
        Ok(Self {
            home: home.into(),
            yaml,
            raw,
            doc,
            env,
        })
    }
    fn list(&self, bot: &str) -> ProvidersWorkspaceState {
        ProvidersWorkspaceState {
            capability: "local".into(),
            route: String::new(),
            bot_id: bot.into(),
            active_provider: self.doc["model"]["provider"].as_str().map(str::to_owned),
            active_model: self.doc["model"]["default"].as_str().map(str::to_owned),
            builtins: BUILTIN_PROVIDERS
                .iter()
                .map(|b| BuiltinProviderStatus {
                    id: b.id.into(),
                    name: b.name.into(),
                    key_env: b.key_env.into(),
                    has_key: self.env.get(b.key_env).is_some_and(|s| !s.is_empty()),
                    optional_key: b.optional_key,
                })
                .collect(),
            custom_providers: custom(&self.doc, &self.env),
            client_custom_models: vec![],
        }
    }
    fn write_env(&self, k: &str, s: &str) -> Result<()> {
        let next = patch_env(self.raw.as_deref().unwrap_or(""), k, s)?;
        files::publish(&self.home.join(".env"), self.raw.as_deref(), &next, true)
            .map_err(|_| CONFIG)
    }
    fn change(&mut self, e: &Edit) -> Result<()> {
        if e.action == "set_builtin_key" {
            let spec = BUILTIN_PROVIDERS
                .iter()
                .find(|b| b.id == e.id)
                .ok_or(INVALID)?;
            return self.write_env(spec.key_env, &e.api_key);
        }
        if !valid_slug(&e.id) {
            return Err(INVALID);
        }
        let mut entries = entries(&self.doc);
        let existing = entries.remove(&e.id);
        if existing.is_some() != e.editing {
            return Err("conflict");
        }
        let mut row = existing
            .map(|(v, _)| v)
            .unwrap_or_else(|| Y::Mapping(Mapping::new()));
        if !row.is_mapping() {
            return Err(CONFIG);
        }
        let mut secret = None;
        if e.action == "upsert_custom" {
            e.validate()?;
            let (key, old) = if e.editing {
                credential(&e.id, &row, &self.env)
            } else {
                let key = credential(&e.id, &row, &Env::new()).0;
                if self.env.contains_key(&key) && e.api_key.is_empty() {
                    return Err("conflict");
                }
                (key, String::new())
            };
            if !valid_env(&key)
                || entries
                    .iter()
                    .any(|(id, (v, _))| credential(id, v, &self.env).0 == key && !e.editing)
            {
                return Err("conflict");
            }
            if !old.is_empty() && e.api_key.is_empty() {
                probe::same_origin(&row, &e.base_url)?
            }
            if !e.api_key.is_empty() {
                secret = Some((key.clone(), e.api_key.clone()))
            } else if row["api_key"].is_string() && !old.is_empty() {
                secret = Some((key.clone(), old))
            }
            row.as_mapping_mut().unwrap().remove("api_key");
            row["name"] = e.name.clone().into();
            row["key_env"] = key.into();
            row["base_url"] = probe::base(&e.base_url)?.into();
            row["api_mode"] = e.api_mode.clone().into();
            row["discover_models"] = e.discover_models.into();
            let mut models = Mapping::new();
            for m in &e.models {
                let mut meta = match row["models"].as_sequence() {
                    Some(list) => list
                        .iter()
                        .find(|v| v["id"] == m.id)
                        .cloned()
                        .unwrap_or(Y::Null),
                    None => row["models"][&m.id].clone(),
                };
                if meta.is_null() {
                    meta = Y::Mapping(Mapping::new())
                }
                let map = meta.as_mapping_mut().ok_or(CONFIG)?;
                if let Some(n) = m.context_length {
                    map.insert("context_length".into(), n.into());
                } else {
                    map.remove("context_length");
                }
                models.insert(m.id.clone().into(), meta);
            }
            row["models"] = Y::Mapping(models);
            if let Some(m) = &e.default_model {
                row["model"] = m.clone().into()
            } else {
                row.as_mapping_mut().unwrap().remove("model");
            }
            self.doc["providers"][&e.id] = row;
            if e.set_default {
                let model = &mut self.doc["model"];
                if model.is_string() {
                    *model = Y::Null
                }
                if !model.is_null() && !model.is_mapping() {
                    return Err(CONFIG);
                }
                model["default"] = e.default_model.clone().ok_or(INVALID)?.into();
                model["provider"] = e.id.clone().into();
                model["api_mode"] = e.api_mode.clone().into();
                model["base_url"] = probe::base(&e.base_url)?.into();
            }
        } else if e.action == "delete_custom" && e.editing {
            let dedicated_key = format!(
                "PROVIDER_{}_API_KEY",
                e.id.to_ascii_uppercase().replace('-', "_")
            );
            let current_key = credential(&e.id, &row, &self.env).0;
            if current_key == dedicated_key
                && self.env.contains_key(&dedicated_key)
                && !BUILTIN_PROVIDERS.iter().any(|b| b.key_env == dedicated_key)
                && !entries.iter().any(|(other_id, (other_v, _))| {
                    credential(other_id, other_v, &self.env).0 == dedicated_key
                })
            {
                secret = Some((dedicated_key, String::new()));
            }
            if let Some(p) = self.doc["providers"].as_mapping_mut() {
                p.remove(e.id.as_str());
            }
        } else {
            return Err(INVALID);
        }
        if let Some(list) = self.doc["custom_providers"].as_sequence_mut() {
            list.retain(|v| legacy_id(v) != e.id);
            if list.is_empty() {
                self.doc
                    .as_mapping_mut()
                    .unwrap()
                    .remove("custom_providers");
            }
        }
        let next = merge_yaml(
            self.yaml.as_deref().unwrap_or_default(),
            &self.doc,
            e.set_default,
        )?;
        let wrote_key = secret.is_some();
        if let Some((k, s)) = secret {
            self.write_env(&k, &s)?
        }
        files::publish(
            &self.home.join("config.yaml"),
            self.yaml.as_deref(),
            &next,
            true,
        )
        .map_err(|_| if wrote_key { "partial" } else { CONFIG })
    }
}
impl Edit {
    fn validate(&self) -> Result<()> {
        if !valid_slug(&self.id)
            || !matches!(
                self.api_mode.as_str(),
                "chat_completions" | "codex_responses" | "anthropic_messages"
            )
            || self.api_key.contains(['\r', '\n', '\0'])
        {
            return Err(INVALID);
        }
        probe::base(&self.base_url)?;
        if self.action == "upsert_custom" {
            validate_models(&self.models)?;
            if self.name.trim().is_empty()
                || (!self.discover_models && self.models.is_empty())
                || self
                    .default_model
                    .as_ref()
                    .is_some_and(|d| !self.models.iter().any(|m| m.id == *d))
            {
                return Err(INVALID);
            }
        }
        Ok(())
    }
}

fn sync_models(
    path: &Path,
    p: &ProfileConfig,
    previous: &[ConfiguredModelEntry],
    models: &[ConfiguredModelEntry],
    client: bool,
) -> Result<()> {
    validate_models(models)?;
    let mut reasoning = p.reasoning_models.clone();
    reasoning.retain(|id| !previous.iter().any(|m| m.id == *id));
    for m in models.iter().filter(|m| m.supports_reasoning) {
        if !reasoning.contains(&m.id) {
            reasoning.push(m.id.clone())
        }
    }
    if !client && reasoning == p.reasoning_models {
        return Ok(());
    }
    config::update_document(path, |doc, cfg| {
        let i = cfg
            .profiles
            .iter()
            .position(|x| x.id == p.id)
            .ok_or(SCOPE)?;
        let disk = &cfg.profiles[i];
        if cfg.active_profile != p.id
            || disk.base_url != p.base_url
            || disk.ssh_tunnel != p.ssh_tunnel
            || disk.reasoning_models != p.reasoning_models
            || disk.custom_models != p.custom_models
        {
            return Err(SCOPE.into());
        }
        let row = doc["profiles"][i].as_table_mut().ok_or(CONFIG)?;
        if client {
            row.insert(
                "custom_models".into(),
                toml::Value::try_from(models).map_err(|_| CONFIG)?,
            );
        }
        row.insert(
            "reasoning_models".into(),
            toml::Value::try_from(reasoning).map_err(|_| CONFIG)?,
        );
        Ok(())
    })
    .map_err(|_| CONFIG)?;
    Ok(())
}
pub(super) fn merge_catalog(cat: &mut WorkspaceCatalog, p: &ProfileConfig, bot: &str) {
    let providers = if !cfg!(test) && bots::is_direct_local_profile(p) {
        files::profile(&bots::hermes_home_dir(), bot)
            .ok()
            .and_then(|(_, home)| files::read(&home.join("config.yaml")).ok().flatten())
            .and_then(|text| serde_yaml_ng::from_str::<Y>(&text).ok())
            .map(|doc| custom(&doc, &Env::new()))
            .unwrap_or_default()
    } else {
        vec![]
    };
    merge_models(cat, p, providers);
}

fn merge_models(
    cat: &mut WorkspaceCatalog,
    p: &ProfileConfig,
    providers: Vec<CustomProviderPublic>,
) {
    // A running Gateway may still advertise a previously unfiltered model snapshot.
    for row in providers.iter().filter(|r| !r.discover_models) {
        let ids: std::collections::HashSet<_> = row.models.iter().map(|m| m.id.as_str()).collect();
        cat.models
            .retain(|m| m.provider.as_ref() != Some(&row.id) || ids.contains(m.id.as_str()));
    }
    let mut add = |m: &ConfiguredModelEntry, provider: Option<String>| {
        let supports = m.supports_reasoning
            || crate::management::matches_reasoning_whitelist(&m.id, &p.reasoning_models);
        let mut opt = ModelOption {
            id: m.id.clone(),
            label: m.id.clone(),
            provider,
            supports_reasoning: Some(supports),
            reasoning_efforts: supports
                .then(|| ["low", "medium", "high"].map(String::from).to_vec()),
        };
        if let Some(x) = cat
            .models
            .iter_mut()
            .find(|x| x.id == m.id && x.provider == opt.provider)
        {
            if supports && x.reasoning_efforts.is_none() {
                x.supports_reasoning = Some(true);
                x.reasoning_efforts = opt.reasoning_efforts.take()
            }
        } else {
            cat.models.push(opt)
        }
    };
    for m in &p.custom_models {
        add(m, None)
    }
    for row in providers {
        for m in row.models {
            add(&m, Some(row.id.clone()))
        }
    }
}

// Pin writes and probes to the same node address and tunnel as the original read.
fn route_id(p: &ProfileConfig) -> String {
    use std::{collections::hash_map::RandomState, hash::BuildHasher, sync::OnceLock};
    static ROUTES: OnceLock<RandomState> = OnceLock::new();
    format!(
        "{:016x}",
        ROUTES.get_or_init(RandomState::new).hash_one((
            &p.id,
            &p.base_url,
            &p.ssh_tunnel,
            &p.transport
        ))
    )
}

enum Target {
    Local(PathBuf),
    Ssh(crate::tunnel::GatewaySsh),
    Http,
}
async fn bind(app: &AppState, id: &str, bot: &str) -> Result<(ProfileConfig, Target)> {
    if bots::validate_bot_id(bot).as_deref() != Ok(bot) {
        return Err(SCOPE);
    }
    let p = active_profile(app).await.map_err(|_| SCOPE)?;
    if id != p.id {
        return Err(SCOPE);
    }
    let target = if bots::is_direct_local_profile(&p) {
        Target::Local(
            files::profile(&bots::hermes_home_dir(), bot)
                .map_err(|_| SCOPE)?
                .1,
        )
    } else if let Some(command) = p.ssh_tunnel.as_deref().filter(|s| !s.trim().is_empty()) {
        match TransportRouter(app)
            .backend(&p, None)
            .await
            .map_err(|_| SCOPE)?
        {
            BackendTransport::Gateway(_) => Target::Ssh(
                app.tunnel
                    .lock()
                    .await
                    .gateway_ssh(command)
                    .map_err(|_| SCOPE)?,
            ),
            BackendTransport::Api(_) => Target::Http,
        }
    } else {
        Target::Http
    };
    Ok((p, target))
}
#[tauri::command]
pub(crate) async fn fetch_providers_workspace(
    profile_id: String,
    bot_id: String,
    state: State<'_, Arc<AppState>>,
) -> Result<ProvidersWorkspaceState> {
    let (p, target) = bind(&state, &profile_id, &bot_id).await?;
    let mut result = match target {
        Target::Local(home) => Store::load(&home)?.list(&bot_id),
        Target::Ssh(ssh) => remote(&ssh, &bot_id, "list", None).await?,
        Target::Http => ProvidersWorkspaceState {
            capability: "http_client_only".into(),
            route: String::new(),
            bot_id,
            active_provider: None,
            active_model: None,
            builtins: vec![],
            custom_providers: vec![],
            client_custom_models: vec![],
        },
    };
    for row in &mut result.custom_providers {
        for m in &mut row.models {
            m.supports_reasoning =
                crate::management::matches_reasoning_whitelist(&m.id, &p.reasoning_models)
        }
    }
    result.route = route_id(&p);
    result.client_custom_models = p.custom_models;
    Ok(result)
}
#[tauri::command]
pub(crate) async fn update_provider(
    profile_id: String,
    bot_id: String,
    route: String,
    edit: Edit,
    state: State<'_, Arc<AppState>>,
) -> Result<()> {
    let _lock = WRITE.lock().await;
    let (p, target) = bind(&state, &profile_id, &bot_id).await?;
    if route_id(&p) != route {
        return Err(SCOPE);
    }
    let previous = match target {
        Target::Local(home) => {
            let mut store = Store::load(&home)?;
            let previous = custom(&store.doc, &store.env);
            store.change(&edit)?;
            previous
        }
        Target::Ssh(ssh) => {
            if !matches!(
                edit.action.as_str(),
                "set_builtin_key" | "upsert_custom" | "delete_custom"
            ) {
                return Err(INVALID);
            }
            if edit.action == "upsert_custom" {
                edit.validate()?
            }
            remote(&ssh, &bot_id, &edit.action, Some(&edit)).await?
        }
        Target::Http => return Err(SCOPE),
    };
    if edit.action != "set_builtin_key" {
        let old = previous
            .iter()
            .find(|x| x.id == edit.id)
            .map(|x| x.models.as_slice())
            .unwrap_or_default();
        let next = if edit.action == "delete_custom" {
            &[][..]
        } else {
            edit.models.as_slice()
        };
        sync_models(&config::config_file_path(), &p, old, next, false).map_err(|_| "partial")?;
    }
    Ok(())
}
#[tauri::command]
pub(crate) async fn probe_provider_endpoint(
    profile_id: String,
    bot_id: String,
    route: String,
    edit: Edit,
    state: State<'_, Arc<AppState>>,
) -> Result<ProbeModelsResult> {
    let (p, target) = bind(&state, &profile_id, &bot_id).await?;
    if route_id(&p) != route {
        return Err(SCOPE);
    }
    match target {
        Target::Local(home) => probe::run(&Store::load(&home)?, &edit).await,
        Target::Ssh(ssh) => {
            edit.validate()?;
            remote(&ssh, &bot_id, "probe", Some(&edit)).await
        }
        Target::Http => Err(SCOPE),
    }
}
#[tauri::command]
pub(crate) async fn upsert_client_custom_models(
    profile_id: String,
    bot_id: String,
    route: String,
    models: Vec<ConfiguredModelEntry>,
    state: State<'_, Arc<AppState>>,
) -> Result<()> {
    let _lock = WRITE.lock().await;
    let (p, target) = bind(&state, &profile_id, &bot_id).await?;
    if route_id(&p) != route {
        return Err(SCOPE);
    }
    if !matches!(target, Target::Http) {
        return Err(SCOPE);
    }
    sync_models(
        &config::config_file_path(),
        &p,
        &p.custom_models,
        &models,
        true,
    )
}

async fn remote<T: serde::de::DeserializeOwned>(
    ssh: &crate::tunnel::GatewaySsh,
    bot: &str,
    action: &str,
    edit: Option<&Edit>,
) -> Result<T> {
    let request =
        serde_json::json!({"bot":bot,"action":action,"edit":edit,"builtins":BUILTIN_PROVIDERS});
    let bytes = crate::skills::remote_python(ssh, include_str!("providers/ssh.py"), request, false)
        .await
        .map_err(|_| "ssh")?;
    let response: serde_json::Value = serde_json::from_slice(&bytes).map_err(|_| "ssh")?;
    if let Some(error) = response["error"].as_str() {
        return Err([
            CONFIG,
            INVALID,
            SCOPE,
            "conflict",
            "origin",
            "url",
            "network",
            "response",
            "redirect",
            "tooLarge",
            "missing",
            "savedRejected",
            "newRejected",
            "partial",
        ]
        .into_iter()
        .find(|code| *code == error)
        .unwrap_or("ssh"));
    }
    serde_json::from_value(response["result"].clone()).map_err(|_| "ssh")
}
