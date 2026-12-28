//! Hermes 专家分身（Bot Mode）的发现、创建、`SOUL.md` 读写与网关多路复用状态。
//!
//! 两层概念不混用：节点连接（`ProfileConfig`）是一台机器上的网关，专家分身（`BotSummary`）是同一个网关
//! 用 `/p/<bot_id>/` 路由出来的独立 Hermes Home。本机直连时它们就在 `~/.hermes/profiles/<bot_id>/`
//! 下面，可以直接读写；远端节点只能读到网关接口给出的那份目录。
//!
//! 不引 YAML 库：`profile.yaml` 和 `config.yaml` 只按行读写用得到的几个键，其余内容（头像、分组、
//! 几千行的默认配置）原样保留。
mod cli;
#[cfg(test)]
mod tests;
mod workspace;
mod yaml_edit;

pub use cli::{
    create_local_bot, create_local_bot_in, delete_local_bot, delete_local_bot_in,
    resolve_hermes_cli, write_bot_files_in,
};
pub(crate) use workspace::{
    apply_default_identity, description_in, named_bot, write_default_identity,
};
pub use workspace::{
    check_local_multiplex_in, enable_local_multiplex_in, fetch_gateway_bots, list_bots_workspace,
    list_bots_workspace_in, read_local_bot_soul_in, scan_local_bots_in, scoped_profile_for_bot,
    wait_until_served,
};

use crate::config::ProfileConfig;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use url::Url;

/// 分身代号的长度上限，与 Hermes 自己的规则一致
pub const MAX_BOT_ID_LEN: usize = 64;

/// Hermes 不许拿来当分身名的几个名字。`hermes` 是 default 在 `/p/hermes/` 下的别名，
/// 占了它，发给 @hermes 的消息会改道；其余几个官方 CLI 直接拒绝。
const RESERVED_BOT_IDS: [&str; 6] = ["default", "hermes", "test", "tmp", "root", "sudo"];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotSummary {
    pub id: String,
    pub name: String,
    pub description: String,
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reasoning_effort: Option<String>,
    pub is_default: bool,
    pub has_soul: bool,
    pub busy: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateBotInput {
    pub id: String,
    pub name: String,
    pub description: String,
    pub model: Option<String>,
    #[serde(default, deserialize_with = "binding_patch")]
    pub provider: Option<Option<String>>,
    pub reasoning_effort: Option<String>,
    pub soul: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateBotInput {
    pub id: String,
    pub name: String,
    pub description: String,
    #[serde(default, deserialize_with = "binding_patch")]
    pub model: Option<Option<String>>,
    #[serde(default, deserialize_with = "binding_patch")]
    pub provider: Option<Option<String>>,
    #[serde(default, deserialize_with = "binding_patch")]
    pub reasoning_effort: Option<Option<String>>,
    pub soul: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BotsWorkspaceState {
    #[serde(skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub canonical_sessions: std::collections::BTreeMap<String, String>,
    pub bots: Vec<BotSummary>,
    pub is_local_gateway: bool,
    pub multiplex_enabled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unauthorized_bot: Option<String>,
}

/// 请求里的 `bot_id` 指向 default 以外的分身时，返回去掉首尾空白的代号。
pub fn secondary_bot_of(bot_id: Option<&str>) -> Option<&str> {
    bot_id
        .map(str::trim)
        .filter(|id| !id.is_empty() && *id != "default")
}

/// 校验分身代号，杜绝路径穿越和 Shell/SSH 注入。规则与 Hermes 自己的一致：
/// 1 到 64 个字符，首位是小写字母或数字，其余只能是小写字母、数字、`-`、`_`。
///
/// 上限取官方的 64：官方把中文名编码成 `u4e0a-u6d77-…`，用户的分身轻易就超过 30 个字符，
/// 卡得更紧会让这些分身在花名册里直接消失。
pub fn validate_bot_id(raw: &str) -> Result<String, String> {
    let id = raw.trim();
    let count = id.chars().count();
    if count == 0 || count > MAX_BOT_ID_LEN {
        return Err(format!("分身代号长度需在 1 到 {MAX_BOT_ID_LEN} 个字符之间"));
    }
    let plain = |byte: u8| byte.is_ascii_lowercase() || byte.is_ascii_digit();
    let bytes = id.as_bytes();
    if !plain(bytes[0]) {
        return Err("分身代号必须以小写字母或数字开头".to_string());
    }
    if !bytes[1..]
        .iter()
        .all(|byte| plain(*byte) || *byte == b'-' || *byte == b'_')
    {
        return Err("分身代号只能包含小写字母、数字、连字符(-)或下划线(_)".to_string());
    }
    Ok(id.to_string())
}

/// 新建分身时的代号校验：格式合法之外，还不能是保留名。
fn validate_new_bot_id(raw: &str) -> Result<String, String> {
    let id = validate_bot_id(raw)?;
    if id == "default" {
        return Err("default 是内置主分身，请换一个代号".to_string());
    }
    if RESERVED_BOT_IDS.contains(&id.as_str()) {
        return Err(format!("{id} 是 Hermes 的保留名，请换一个代号"));
    }
    Ok(id)
}

/// 判断该连接是否直连本机：没有 SSH 隧道，而且主机是回环地址。
pub fn is_direct_local_profile(profile: &ProfileConfig) -> bool {
    if profile
        .ssh_tunnel
        .as_ref()
        .is_some_and(|s| !s.trim().is_empty())
    {
        return false;
    }
    match Url::parse(&profile.base_url).ok().and_then(|url| url.host().map(|host| match host {
        url::Host::Domain(domain) => domain == "localhost",
        url::Host::Ipv4(address) => address.is_loopback(),
        url::Host::Ipv6(address) => address.is_loopback(),
    })) {
        Some(is_loopback) => is_loopback,
        None => false,
    }
}

/// Hermes 的家目录：认 `HERMES_HOME`，没设就是 `~/.hermes`。
pub fn hermes_home_dir() -> PathBuf {
    hermes_home_from(std::env::var("HERMES_HOME").ok().as_deref(), dirs::home_dir())
}

fn hermes_home_from(custom_home: Option<&str>, fallback_home: Option<PathBuf>) -> PathBuf {
    match custom_home.map(str::trim).filter(|home| !home.is_empty()) {
        Some(custom) => PathBuf::from(custom),
        None => fallback_home
            .unwrap_or_else(|| PathBuf::from("."))
            .join(".hermes"),
    }
}

/// 某个分身的 Hermes Home。default 就是家目录本身，其余在 `profiles/<bot_id>/` 下。
/// 代号先过校验再拼路径。
pub fn bot_dir_in(hermes_home: &Path, bot_id: &str) -> Result<PathBuf, String> {
    let id = validate_bot_id(bot_id)?;
    Ok(if id == "default" {
        hermes_home.to_path_buf()
    } else {
        hermes_home.join("profiles").join(id)
    })
}

// 缺字段表示不编辑，显式 null 才表示删除。
fn binding_patch<'de, D: serde::Deserializer<'de>>(de: D) -> Result<Option<Option<String>>, D::Error> {
    Option::<String>::deserialize(de).map(Some)
}
