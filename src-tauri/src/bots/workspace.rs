//! 分身的发现与运行态：扫描本机目录、问网关、聚合成工作区状态，以及 default 身份的读写。
use super::yaml_edit::{
    read_text, remove_yaml_leaf, upsert_yaml_line, upsert_yaml_scalar, write_file_atomically,
    yaml_for_edit, yaml_scalar,
};
use super::{
    bot_dir_in, hermes_home_dir, is_direct_local_profile, validate_bot_id, BotSummary,
    BotsWorkspaceState, UpdateBotInput,
};
use crate::config::ProfileConfig;
use reqwest::Client;
use serde_json::Value;
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::time::Duration;

const BOT_API_TIMEOUT: Duration = Duration::from_secs(4);

/// 问网关某个分身有没有被路由的超时
const ROUTE_PROBE_TIMEOUT: Duration = Duration::from_secs(2);

/// 简介最多读这么多字符，够列表显示一行
const MAX_DESCRIPTION_CHARS: usize = 200;

/// 目录里至少要有其中一个文件才算分身：定时任务、日志轮转也会在 `profiles/` 下建目录。
const PROFILE_IDENTITY_FILES: [&str; 6] =
    ["config.yaml", ".env", "SOUL.md", "profile.yaml", "auth.json", "state.db"];

fn bot_field(config: &str, profile: &str, key: &str) -> Option<String> {
    yaml_scalar(config, &["model", key])
        .or_else(|| yaml_scalar(profile, &["model", key]))
        .or_else(|| yaml_scalar(profile, &[key]))
}

/// 配置里 `gateway.multiplex_profiles: true`（或顶层的同名别名）就算显式开启过。
pub fn check_local_multiplex_in(hermes_home: &Path) -> bool {
    let Some(raw) = read_text(&hermes_home.join("config.yaml")) else {
        return false;
    };
    [
        &["gateway", "multiplex_profiles"][..],
        &["multiplex_profiles"][..],
    ]
    .iter()
    .any(|path| is_truthy(yaml_scalar(&raw, path).as_deref()))
}

fn is_truthy(value: Option<&str>) -> bool {
    matches!(
        value.map(|value| value.trim().to_ascii_lowercase()).as_deref(),
        Some("true") | Some("yes") | Some("on") | Some("1")
    )
}

/// 在本机 `~/.hermes/config.yaml` 里写入 `gateway.multiplex_profiles: true`。
/// 返回有没有改动：已经是 `true` 就什么都不写。
///
/// `agent.bot_mode_protocol` 新版本默认就是开的，不主动写；只有用户明确关过才改回来。
/// 改法是按行定位到 `gateway:` 段里去插，不做全文替换：配置里出现 "gateway:" 字样的地方不止一处，
/// 注释里、更深一层的键名里都有，按第一次出现去替换会把配置改坏。
pub fn enable_local_multiplex_in(hermes_home: &Path) -> Result<bool, String> {
    let cfg_path = hermes_home.join("config.yaml");
    let raw = match fs::read_to_string(&cfg_path) {
        Ok(raw) => raw,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(e) => return Err(format!("无法读取 {}: {e}", cfg_path.display())),
    };
    if check_local_multiplex_in(hermes_home) {
        return Ok(false);
    }

    // 写布尔的 true。带引号的 "true" 在 YAML 里是字符串，Hermes 每次启动都会当成没写对再改一遍
    let updated = upsert_yaml_line(&raw, &["gateway", "multiplex_profiles"], "true");
    if updated == raw {
        return Err(
            "没能改写 config.yaml：gateway 段不是普通的键值写法，请手动在 gateway: 下加上 multiplex_profiles: true"
                .to_string(),
        );
    }
    let updated = match yaml_scalar(&updated, &["agent", "bot_mode_protocol"]) {
        Some(value) if !is_truthy(Some(&value)) => {
            upsert_yaml_line(&updated, &["agent", "bot_mode_protocol"], "true")
        }
        _ => updated,
    };
    write_file_atomically(&cfg_path, &updated)?;
    Ok(true)
}

/// 目录里带没带分身的身份文件。
fn has_profile_identity(dir: &Path) -> bool {
    PROFILE_IDENTITY_FILES
        .iter()
        .any(|marker| dir.join(marker).is_file())
}

/// 删到一半、或者已经删掉但目录还在的分身：Hermes 在 `profiles/.deleted/<id>` 留墓碑。
fn is_tombstoned(profiles_dir: &Path, bot_id: &str) -> bool {
    profiles_dir.join(".deleted").join(bot_id).exists()
}

/// 官方 Bot Mode 的名字记在 `ui_meta.hermes-bots.title`，`display_name` 是各处通用的显示名。
fn bot_name_in(profile_yaml: &str, id: &str) -> String {
    [
        &["ui_meta", "hermes-bots", "title"][..],
        &["display_name"][..],
        &["title"][..],
    ]
    .iter()
    .filter_map(|path| yaml_scalar(profile_yaml, path))
    .find(|name| !name.trim().is_empty())
    .unwrap_or_else(|| id.to_string())
}

/// 模型在 `config.yaml` 的 `model` 段下面（`model:` 换行后缩进两格的 `default:`），不是顶层的 `model:`。
fn bot_model_in(config_yaml: &str, profile_yaml: &str) -> Option<String> {
    yaml_scalar(config_yaml, &["model", "default"])
        .or_else(|| yaml_scalar(profile_yaml, &["model", "default"]))
        .or_else(|| yaml_scalar(profile_yaml, &["model"]).filter(|s| !s.starts_with(['{', '[', '#', '&', '*', '!'])))
        .filter(|model| !model.trim().is_empty())
}

/// 简介没有写的时候，拿 SOUL.md 里第一行正文顶上。
fn prose_line_in(soul: &str) -> String {
    let mut in_fence = false;
    soul.lines()
        .map(str::trim)
        .filter(|line| {
            // 代码块里的内容不算简介
            if line.starts_with("```") {
                in_fence = !in_fence;
                return false;
            }
            !in_fence
        })
        .find(|line| !line.is_empty() && !line.starts_with('#'))
        .map(|line| line.chars().take(48).collect())
        .unwrap_or_default()
}

pub(crate) fn description_in(profile_yaml: &str, soul: &str) -> String {
    yaml_scalar(profile_yaml, &["description"])
        .map(|description| {
            description
                .trim()
                .chars()
                .take(MAX_DESCRIPTION_CHARS)
                .collect::<String>()
        })
        .filter(|description: &String| !description.is_empty())
        .unwrap_or_else(|| prose_line_in(soul))
}

pub(crate) fn named_bot(dir: &Path, id: &str) -> BotSummary {
    let profile_yaml = read_text(&dir.join("profile.yaml")).unwrap_or_default();
    let config_yaml = read_text(&dir.join("config.yaml")).unwrap_or_default();
    let soul = read_text(&dir.join("SOUL.md")).unwrap_or_default();
    BotSummary {
        id: id.to_string(),
        name: bot_name_in(&profile_yaml, id),
        description: description_in(&profile_yaml, &soul),
        model: bot_model_in(&config_yaml, &profile_yaml),
        provider: bot_field(&config_yaml, &profile_yaml, "provider"),
        reasoning_effort: bot_field(&config_yaml, &profile_yaml, "reasoning_effort"),
        is_default: false,
        has_soul: !soul.trim().is_empty(),
        busy: false,
    }
}

fn default_model_in(hermes_home: &Path, fallback_model: &str) -> Option<String> {
    let config_yaml = read_text(&hermes_home.join("config.yaml")).unwrap_or_default();
    bot_model_in(&config_yaml, "")
        .or_else(|| (!fallback_model.trim().is_empty()).then(|| fallback_model.to_string()))
}

/// 主分身的名字和简介是固定的：整个界面都叫它 Hermes，跟着节点配置改名反而对不上。
pub(super) fn default_bot(hermes_home: &Path, fallback_model: &str) -> BotSummary {
    BotSummary {
        id: "default".to_string(),
        name: "Hermes".to_string(),
        description: "默认主控 Agent".to_string(),
        model: default_model_in(hermes_home, fallback_model),
        provider: None, reasoning_effort: None,
        is_default: true,
        has_soul: read_text(&hermes_home.join("SOUL.md"))
            .is_some_and(|soul| !soul.trim().is_empty()),
        busy: false,
    }
}

// default 的 config.yaml 同时是节点配置。显式绑定只属于 Dermes，不能改变其他分身继承的节点值。
pub(crate) fn apply_default_identity(home: &Path, bot: &mut BotSummary) {
    let profile = read_text(&home.join("profile.yaml")).unwrap_or_default();
    let get = |key: &str| yaml_scalar(&profile, &["ui_meta", "dermes", key]);
    bot.name = get("title").unwrap_or_else(|| "Hermes".into());
    bot.description = get("description").unwrap_or_else(|| "默认主控 Agent".into());
    bot.model = get("model");
    bot.provider = get("provider");
    bot.reasoning_effort = get("reasoning_effort");
}

pub(crate) fn write_default_identity(home: &Path, input: &UpdateBotInput) -> Result<BotSummary, String> {
    if input.id != "default" || !home.is_dir() {
        return Err("请重新选择默认身份".into());
    }
    let path = home.join("profile.yaml");
    let original = yaml_for_edit(&path)?;
    let mut updated = original.clone();
    let name = input.name.trim();
    let title = Some(Some(if name.is_empty() { "Hermes".into() } else { name.into() }));
    let description = Some(Some(input.description.trim().to_string()));
    for (key, field) in [("title", &title), ("description", &description), ("model", &input.model),
        ("provider", &input.provider), ("reasoning_effort", &input.reasoning_effort)] {
        let Some(value) = field else { continue };
        let field_path = ["ui_meta", "dermes", key];
        let value = value.as_deref().filter(|v| !v.is_empty());
        updated = match value {
            Some(v) => upsert_yaml_scalar(&updated, &field_path, v),
            None => remove_yaml_leaf(&updated, &field_path),
        };
        if yaml_scalar(&updated, &field_path).as_deref() != value {
            return Err("未识别默认身份的 profile.yaml 格式，未修改文件".into());
        }
    }
    let soul_path = home.join("SOUL.md");
    if yaml_for_edit(&soul_path)? != input.soul {
        if input.soul.trim().is_empty() {
            return Err("default 的 SOUL.md 不能清空".into());
        }
        write_file_atomically(&soul_path, &input.soul)?;
    }
    if updated != original { write_file_atomically(&path, &updated)?; }
    let mut summary = default_bot(home, "");
    apply_default_identity(home, &mut summary);
    Ok(summary)
}

/// 扫描本机 `~/.hermes` 与 `~/.hermes/profiles/*`，得到分身表。default 排第一，其余按代号排序。
pub fn scan_local_bots_in(hermes_home: &Path, fallback_model: &str) -> Vec<BotSummary> {
    let mut map = BTreeMap::new();
    map.insert("default".to_string(), default_bot(hermes_home, fallback_model));

    let profiles_dir = hermes_home.join("profiles");
    for entry in fs::read_dir(&profiles_dir).into_iter().flatten().flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let Some(folder) = path.file_name().and_then(|name| name.to_str()) else {
            continue;
        };
        // 代号不合法、没带身份文件、留了墓碑的目录都不是在用的分身
        let Ok(id) = validate_bot_id(folder) else {
            continue;
        };
        if id == "default" || is_tombstoned(&profiles_dir, &id) || !has_profile_identity(&path) {
            continue;
        }
        map.insert(id.clone(), named_bot(&path, &id));
    }

    let mut out = Vec::with_capacity(map.len());
    if let Some(default) = map.remove("default") {
        out.push(default);
    }
    out.extend(map.into_values());
    out
}

pub fn scoped_profile_for_bot(
    profile: &ProfileConfig,
    bot_id: Option<&str>,
) -> Result<ProfileConfig, String> {
    profile.scoped_to_bot(bot_id)
}

async fn get_status(client: &Client, profile: &ProfileConfig, path: &str) -> Option<u16> {
    client
        .get(format!("{}{path}", profile.base_url))
        .bearer_auth(&profile.api_key)
        .timeout(ROUTE_PROBE_TIMEOUT)
        .send()
        .await
        .ok()
        .map(|response| response.status().as_u16())
}

// 路由存在不代表有访问权限。探测发现拒绝后也必须停止后台请求。
enum RouteProbe {
    Served,
    Unauthorized,
    Unrouted,
}

async fn route_probe(client: &Client, profile: &ProfileConfig, bot: &str) -> Option<RouteProbe> {
    let scoped = profile.scoped_to_bot(Some(bot)).ok()?;
    match get_status(client, &scoped, "/v1/models").await? {
        200..=299 => Some(RouteProbe::Served),
        401 | 403 => Some(RouteProbe::Unauthorized),
        404 | 405 => Some(RouteProbe::Unrouted),
        _ => None,
    }
}

/// 新建的分身要等运行中的网关把它接管过去才能路由。等一小会儿，超时不报错：界面会如实显示还没通。
pub async fn wait_until_served(client: &Client, profile: &ProfileConfig, bot: &str, max_wait: Duration) {
    let deadline = tokio::time::Instant::now() + max_wait;
    loop {
        if matches!(route_probe(client, profile, bot).await, Some(RouteProbe::Served | RouteProbe::Unauthorized)) {
            return;
        }
        if tokio::time::Instant::now() >= deadline {
            return;
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
}

/// 在 JSON 对象里按路径取一个非空字符串。
fn json_str_at<'a>(item: &'a Value, path: &[&str]) -> Option<&'a str> {
    let mut node = item;
    for key in path {
        node = &node[*key];
    }
    node.as_str().filter(|value| !value.trim().is_empty())
}

/// 尝试从网关 HTTP `GET /api/profiles` 读运行态分身目录。Hermes 网关自己不提供这个接口
/// （仪表盘才有），取不到时返回 `None`。
pub async fn fetch_gateway_bots(
    client: &Client,
    profile: &ProfileConfig,
) -> Option<Vec<BotSummary>> {
    let response = client
        .get(format!("{}/api/profiles", profile.base_url))
        .bearer_auth(&profile.api_key)
        .timeout(BOT_API_TIMEOUT)
        .send()
        .await
        .ok()?;
    if !response.status().is_success() {
        return None;
    }
    let val = response.json::<Value>().await.ok()?;
    let arr = val
        .as_array()
        .or_else(|| val["profiles"].as_array())
        .or_else(|| val["data"].as_array())?;

    let mut list = Vec::new();
    for item in arr {
        let raw_id = item["id"]
            .as_str()
            .or_else(|| item["name"].as_str())
            .or_else(|| item["profile"].as_str())
            .unwrap_or("");
        let Ok(id) = validate_bot_id(raw_id) else {
            continue;
        };
        let is_default = id == "default" || item["is_default"].as_bool() == Some(true);
        let name = [
            &["bot_title"][..],
            &["title"][..],
            &["display_name"][..],
            &["name"][..],
        ]
        .iter()
        .filter_map(|path| json_str_at(item, path))
        .find(|name| !name.is_empty())
        .unwrap_or(if is_default { "Hermes" } else { &id })
        .to_string();
        let model = item["model"]
            .as_str()
            .or_else(|| item["model"]["default"].as_str())
            .filter(|model| !model.is_empty())
            .map(str::to_string);
        let busy = item["busy"].as_bool() == Some(true) || item["active"].as_bool() == Some(true);
        list.push(BotSummary {
            id,
            name,
            description: item["description"].as_str().unwrap_or("").to_string(),
            model,
            provider: json_str_at(item, &["model", "provider"]).or_else(|| json_str_at(item, &["provider"])).map(str::to_owned),
            reasoning_effort: json_str_at(item, &["model", "reasoning_effort"]).or_else(|| json_str_at(item, &["reasoning_effort"])).map(str::to_owned),
            is_default,
            has_soul: true,
            busy,
        });
    }
    (!list.is_empty()).then_some(list)
}

/// 聚合得到当前节点的专家分身工作区状态：本机按目录扫描（网关给了在线状态就并进来），
/// 远端只能靠网关接口，拿不到就只有 default。
///
/// 多路复用的真实状态以问网关为准。配置里写没写 `multiplex_profiles` 只是意愿：
/// 新版本默认就开、不用写；写了 `true` 但没重启也不算数。
pub async fn list_bots_workspace_in(
    excluded: &[String],
    client: &Client,
    profile: &ProfileConfig,
    hermes_home: &Path,
) -> BotsWorkspaceState {
    let is_local = is_direct_local_profile(profile);
    let gateway_bots = fetch_gateway_bots(client, profile).await;

    let bots = if is_local {
        let mut local_list = scan_local_bots_in(hermes_home, &profile.model);
        if let Some(gw_list) = &gateway_bots {
            for gw in gw_list {
                match local_list.iter_mut().find(|bot| bot.id == gw.id) {
                    Some(existing) => {
                        existing.busy = gw.busy;
                        // 本地文件是分身绑定的来源。清空后不能把运行时默认重新当作绑定。
                    }
                    None => local_list.push(gw.clone()),
                }
            }
        }
        local_list
    } else {
        gateway_bots.clone().unwrap_or_else(|| {
            vec![BotSummary {
                id: "default".to_string(),
                name: profile.name.clone(),
                description: "默认主控 Agent".to_string(),
                model: Some(profile.model.clone()),
                provider: profile.provider.clone(), reasoning_effort: profile.reasoning_effort.clone(),
                is_default: true,
                has_soul: true,
                busy: false,
            }]
        })
    };

    let mut unauthorized_bot = None;
    let mut multiplex_enabled = if is_local {
        check_local_multiplex_in(hermes_home) || gateway_bots.is_some()
    } else {
        gateway_bots.is_some() || bots.len() >= 2
    };
    // 有具名分身就以网关的回答为准，问不出结论（网关没开）才退回配置
    if let Some(bot) = bots.iter().find(|bot| !bot.is_default && !excluded.contains(&bot.id)) {
        match route_probe(client, profile, &bot.id).await {
            Some(RouteProbe::Served) => multiplex_enabled = true,
            Some(RouteProbe::Unrouted) => multiplex_enabled = false,
            Some(RouteProbe::Unauthorized) => {
                unauthorized_bot = Some(bot.id.clone());
                multiplex_enabled = true;
            }
            None => {}
        }
    }

    BotsWorkspaceState {
        canonical_sessions: Default::default(),
        bots,
        is_local_gateway: is_local,
        multiplex_enabled,
        unauthorized_bot,
    }
}

pub async fn list_bots_workspace(excluded: &[String], client: &Client, profile: &ProfileConfig) -> BotsWorkspaceState {
    list_bots_workspace_in(excluded, client, profile, &hermes_home_dir()).await
}

/// 读取某个分身的 `SOUL.md`。文件不存在按空串处理。
pub fn read_local_bot_soul_in(hermes_home: &Path, bot_id: &str) -> Result<String, String> {
    let soul_path = bot_dir_in(hermes_home, bot_id)?.join("SOUL.md");
    match fs::read_to_string(&soul_path) {
        Ok(soul) => Ok(soul),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(e) => Err(format!("读取 {} 失败: {e}", soul_path.display())),
    }
}
