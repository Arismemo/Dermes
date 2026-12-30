//! `~/.config/dermes/config.toml` 的读写与脱敏。
//!
//! 明文 `api_key` 只留在 Rust 侧，交给前端的一律是不含密钥的 `ProfilePublic`。
//!
//! `credential_store = "keychain"` 的节点把密钥放在 macOS 钥匙串里（见 `keychain.rs`）。
//! 从文件读出的 `ProfileConfig` 里密钥是空的，由 `KeychainManager::fill` 填好再用；
//! 填好的副本只留在内存，写文件只走 `update_document`，它编辑的是文件原有的内容。
//!
//! 产品改名前配置放在 `~/.config/hermes-lite/` 下。新位置的文件还不存在时，
//! 把旧文件原样搬过来，节点和 API Key 都不丢；旧文件留着当备份。
use crate::keychain::{bot_account, node_account, KeychainManager, StoredKeys};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProfileConfig {
    pub id: String,
    pub name: String,
    pub base_url: String,
    pub api_key: String,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub bot_keys: BTreeMap<String, String>,
    #[serde(default = "default_model")]
    pub model: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reasoning_effort: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub reasoning_models: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub custom_models: Vec<crate::providers::ConfiguredModelEntry>,
    #[serde(default)]
    pub ssh_tunnel: Option<String>,
    /// 引擎策略：auto、gateway、api，或锁定 HTTP 端点的 runs、responses。
    /// 不写就是 auto，所以旧配置文件不用改。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transport: Option<String>,
    /// 密钥放在哪里：不写或 `file` 是本文件，`keychain` 是 macOS 钥匙串。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub credential_store: Option<String>,
    /// 密钥存在钥匙串里的分身。只有名字，钥匙串不提供按节点列出条目的办法。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub keychain_bots: Vec<String>,
    /// 从钥匙串填充密钥的结果，不进文件
    #[serde(skip)]
    pub credential_state: CredentialState,
}

/// 钥匙串节点还缺什么
#[derive(Clone, Default, PartialEq, Eq)]
pub enum CredentialIssue {
    #[default]
    None,
    /// 不是当前节点，本次运行还没读过
    Unread,
    /// 授权被拒绝，或钥匙串出错。文字可以直接给用户看
    Denied(String),
    /// 钥匙串里没有。换了一台 Mac 之后就是这样
    Missing { primary: bool, bots: Vec<String> },
}

#[derive(Clone, Default, PartialEq, Eq)]
pub struct CredentialState {
    pub issue: CredentialIssue,
    /// 钥匙串节点的明文密钥还写在 config.toml 里
    pub plaintext: bool,
    /// 分身覆盖鉴权值后仍用于脱敏。整个 credential_state 跳过序列化。
    node_key_for_redaction: Option<String>,
}

impl std::fmt::Debug for ProfileConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ProfileConfig").field("id", &self.id).finish_non_exhaustive()
    }
}

fn default_model() -> String {
    "hermes-agent".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppConfig {
    pub active_profile: String,
    pub profiles: Vec<ProfileConfig>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfilePublic {
    pub id: String,
    pub name: String,
    pub base_url: String,
    pub model: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reasoning_effort: Option<String>,
    pub has_api_key: bool,
    pub transport_mode: String,
    pub has_ssh_tunnel: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workspace_ssh_target: Option<String>,
    /// 只在密钥存放于钥匙串时出现
    #[serde(skip_serializing_if = "Option::is_none")]
    pub keychain: Option<KeychainPublic>,
}

/// 钥匙串节点的状态，不含密钥
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeychainPublic {
    /// `ready`、`unread`、`denied` 或 `missing`
    pub status: &'static str,
    pub missing_bots: Vec<String>,
    pub plaintext_in_file: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BootstrapState {
    pub profiles: Vec<ProfilePublic>,
    pub active_profile_id: String,
    pub config_path: String,
    pub system_locale: Option<String>,
}

impl ProfileConfig {
    pub fn uses_keychain(&self) -> bool {
        self.credential_store.as_deref() == Some(KEYCHAIN_STORE)
    }

    pub fn has_plaintext_keys(&self) -> bool {
        std::iter::once(&self.api_key).chain(self.bot_keys.values()).any(|key| !key.trim().is_empty())
    }

    /// 节点密钥该有却读不到时的原因。钥匙串里没有条目不算：服务端可能本来就不需要密钥。
    pub fn credential_error(&self) -> Option<String> {
        if !self.api_key.trim().is_empty() {
            return None;
        }
        match &self.credential_state.issue {
            CredentialIssue::Denied(reason) => Some(reason.clone()),
            CredentialIssue::Unread => Some("还没有从钥匙串读取该节点的密钥，请重新选择该节点".into()),
            _ => None,
        }
    }

    pub fn lacks_primary_key(&self) -> bool {
        matches!(self.credential_state.issue, CredentialIssue::Missing { primary: true, .. })
    }

    fn keychain_public(&self) -> Option<KeychainPublic> {
        let (status, missing_bots) = match &self.credential_state.issue {
            _ if !self.uses_keychain() => return None,
            CredentialIssue::None => ("ready", vec![]),
            CredentialIssue::Unread => ("unread", vec![]),
            CredentialIssue::Denied(_) => ("denied", vec![]),
            CredentialIssue::Missing { bots, .. } => ("missing", bots.clone()),
        };
        Some(KeychainPublic { status, missing_bots, plaintext_in_file: self.credential_state.plaintext })
    }

    pub(crate) fn redaction_keys(&self) -> impl Iterator<Item = &str> {
        self.credential_state.node_key_for_redaction.iter()
            .chain(std::iter::once(&self.api_key))
            .chain(self.bot_keys.values())
            .map(|key| key.trim())
            .filter(|key| !key.is_empty())
    }

    // 反向代理偶尔在诊断中回显请求头，在截断或传到 IPC 之前脱敏。
    pub fn redact(&self, raw: &str) -> String {
        let mut text = raw.to_owned();
        if let Some(cmd) = self.ssh_tunnel.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            text = text.replace(cmd, "[redacted]");
        }
        for key in self.redaction_keys() {
            if text.contains(key) {
                text = text.replace(key, "[redacted]");
            }
        }
        text
    }

    // Process-local route equality check. Never disclose the SSH command or its options.
    pub(crate) fn workspace_ssh_target(&self) -> Option<String> {
        use std::{collections::hash_map::RandomState, hash::BuildHasher, sync::OnceLock};
        static ROUTES: OnceLock<RandomState> = OnceLock::new();
        let ssh = self.ssh_tunnel.as_deref()?.trim();
        if ssh.is_empty() {return None;}
        Some(format!("{:016x}", ROUTES.get_or_init(RandomState::new)
            .hash_one((&self.id, &self.base_url, ssh))))
    }

    pub fn to_public(&self) -> ProfilePublic {
        ProfilePublic {
            id: self.id.clone(),
            name: self.name.clone(),
            base_url: self.base_url.clone(),
            model: self.model.clone(),
            provider: self.provider.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_owned),
            reasoning_effort: self.reasoning_effort.as_ref().map(|s| s.trim().to_ascii_lowercase()),
            // 还没读到的钥匙串节点按"有"算，界面才会提供保留和清空
            has_api_key: self.credential_error().is_some()
                || !matches!(self.api_key.trim(), "" | "change-me-local-dev"),
            keychain: self.keychain_public(),
            transport_mode: format!("{:?}", self.transport_mode()).to_ascii_lowercase(),
            workspace_ssh_target: self.workspace_ssh_target(),
            has_ssh_tunnel: self
                .ssh_tunnel
                .as_ref()
                .map(|s| !s.trim().is_empty())
                .unwrap_or(false),
        }
    }
}

/// 配置目录名
const CONFIG_DIR: &str = "dermes";
/// 改名前的配置目录名
const LEGACY_CONFIG_DIR: &str = "hermes-lite";
/// `credential_store` 的两个合法值
const FILE_STORE: &str = "file";
const KEYCHAIN_STORE: &str = "keychain";

fn home_dir() -> PathBuf {
    dirs::home_dir().unwrap_or_else(|| PathBuf::from("."))
}

pub fn config_file_path() -> PathBuf {
    config_file_in(&home_dir())
}

fn config_file_in(home: &Path) -> PathBuf {
    home.join(".config").join(CONFIG_DIR).join("config.toml")
}

fn legacy_config_file_in(home: &Path) -> PathBuf {
    home.join(".config").join(LEGACY_CONFIG_DIR).join("config.toml")
}

fn default_config() -> AppConfig {
    // 首次运行只给一个本地节点，首屏才不会出现节点切换胶囊
    AppConfig {
        active_profile: "local".to_string(),
        profiles: vec![ProfileConfig {
            id: "local".to_string(),
            name: "Local Hermes".to_string(),
            base_url: "http://127.0.0.1:8642".to_string(),
            api_key: "change-me-local-dev".to_string(),
            provider: None, reasoning_effort: None, reasoning_models: vec![], custom_models: vec![],
            bot_keys: Default::default(),
            credential_store: None, keychain_bots: vec![], credential_state: Default::default(),
            model: default_model(),
            ssh_tunnel: None,
            transport: None,
        }],
    }
}

impl ProfileConfig {
    /// 派生指向某个专家分身的连接：路径加上 `/p/<bot_id>`，仅显式配置的分身密钥覆盖节点密钥。
    ///
    /// `bot_id` 为空或是 `default` 时原样返回。代号的合法性在这里再校验一次：拼进 URL 的东西
    /// 不信任前端传来的原样输入。
    pub fn scoped_to_bot(&self, bot_id: Option<&str>) -> Result<ProfileConfig, String> {
        let Some(bot) = crate::bots::secondary_bot_of(bot_id) else {
            return Ok(self.clone());
        };
        let bot = crate::bots::validate_bot_id(bot)?;
        let mut derived = self.clone();
        derived.base_url = with_bot_prefix(&self.base_url, &bot);
        if let Some(key) = self.bot_keys.get(&bot).map(|k| k.trim()).filter(|k| !k.is_empty()) {
            let previous = std::mem::replace(&mut derived.api_key, key.to_owned());
            // 重复派生时保留最初的节点密钥，分身密钥仍在 bot_keys 中。
            derived.credential_state.node_key_for_redaction.get_or_insert(previous);
        } else if self.uses_keychain() && self.keychain_bots.contains(&bot) {
            // 这个分身有自己的密钥，只是现在拿不到。不能悄悄换成节点密钥去请求
            return Err(match &self.credential_state.issue {
                CredentialIssue::Denied(reason) => reason.clone(),
                _ => format!("本机钥匙串里没有分身 @{bot} 的密钥。请把它写进 config.toml 的 [profiles.bot_keys]，再到设置里保存一次该节点"),
            });
        }
        Ok(derived)
    }
}

/// 给 `base_url` 换上 `/p/<bot>` 前缀。节点地址已经固定在某个 `/p/<name>` 下时替换那一段：
/// 原样保留的话，发给 B 分身的消息会沿着旧前缀落进 A 分身的记忆里。
fn with_bot_prefix(base_url: &str, bot: &str) -> String {
    let base = base_url.trim_end_matches('/');
    let prefix = format!("/p/{}", crate::hermes::encode_path(bot));
    match base.rsplit_once('/') {
        Some((head, last)) if !last.is_empty() => match head.strip_suffix("/p") {
            Some(root) => format!("{root}{prefix}"),
            None => format!("{base}{prefix}"),
        },
        _ => format!("{base}{prefix}"),
    }
}

/// 去掉 `base_url` 末尾多余的 `/` 和误填的 `/v1`，否则请求路径会拼成 `/v1/v1/responses`。
/// 两种结尾可能交错出现（`//v1/`），所以要循环剥离到不再变化为止。
/// 只动结尾：`/p/coder` 这类多代理路由前缀和 `/v1beta` 这类真实路径都原样保留。
fn normalize_base_url(raw: &str) -> String {
    let mut s = raw.trim();
    loop {
        if let Some(stripped) = s.strip_suffix('/') {
            s = stripped;
        } else if let Some(stripped) = s.strip_suffix("/v1") {
            // 仅当 /v1 后面已经没有其他字符（不是 /v1beta）时剥离
            s = stripped;
        } else {
            break;
        }
    }
    s.to_string()
}

pub fn load_or_init_config() -> Result<AppConfig, String> {
    load_or_init_config_in(&home_dir())
}

/// 只保证配置文件存在（不存在就生成默认配置），不校验内容。
/// 配置写坏时用户仍需要能打开编辑器去修。
pub fn ensure_config_exists() -> Result<(), String> {
    if config_file_path().exists() {
        return Ok(());
    }
    load_or_init_config_in(&home_dir()).map(|_| ())
}

fn load_or_init_config_in(home: &Path) -> Result<AppConfig, String> {
    let path = config_file_in(home);
    // 新位置的文件还不存在：旧版本留下过配置就原样搬过来，两处都没有才生成默认配置
    if !path.exists() {
        migrate_legacy_config_in(home)?;
    }
    load_config_at(&path)
}

/// 读指定路径的配置。文件不存在就生成默认配置，不看旧位置。
pub(crate) fn load_config_at(path: &Path) -> Result<AppConfig, String> {
    if !path.exists() {
        let default_cfg = default_config();
        write_config(path, &default_cfg)?;
        return Ok(default_cfg);
    }

    let raw =
        fs::read_to_string(path).map_err(|e| format!("无法读取 {}: {}", path.display(), e))?;
    parse_config(&raw)
}

/// 把旧位置的配置文件原样复制到新位置，旧文件不动。返回有没有搬过。
fn migrate_legacy_config_in(home: &Path) -> Result<bool, String> {
    let legacy = legacy_config_file_in(home);
    let bytes = match fs::read(&legacy) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(e) => {
            return Err(format!("无法读取旧配置 {}: {}", legacy.display(), e));
        }
    };
    write_private_file(&config_file_in(home), &bytes)?;
    Ok(true)
}

fn parse_config(raw: &str) -> Result<AppConfig, String> {
    let mut cfg: AppConfig =
        toml::from_str(raw).map_err(|_| "config.toml 格式有误，请检查节点及密钥配置".to_string())?;
    if cfg.profiles.is_empty() {
        return Err("config.toml 中至少需要配置一个 [[profiles]]".to_string());
    }
    let mut ids = std::collections::HashSet::new();
    for profile in cfg.profiles.iter_mut() {
        if !ids.insert(&profile.id) {
            return Err("config.toml 中节点代号重复".into());
        }
        // Public endpoints must never contain embedded credentials or query tokens.
        validate_url(&profile.base_url)?;
        profile.base_url = normalize_base_url(&profile.base_url);
        match profile.credential_store.as_deref() {
            None | Some(FILE_STORE) => {}
            Some(KEYCHAIN_STORE) if valid_id(&profile.id) => {}
            Some(KEYCHAIN_STORE) => {
                return Err("使用钥匙串的节点，代号只允许 1–48 位字母、数字、连字符或下划线".into())
            }
            Some(_) => {
                return Err(format!("节点 \"{}\" 的 credential_store 只能是 \"file\" 或 \"keychain\"", profile.id))
            }
        }
    }
    // active_profile 指向不存在的节点时退回第一个，避免启动即报错
    if !cfg.profiles.iter().any(|p| p.id == cfg.active_profile) {
        cfg.active_profile = cfg.profiles[0].id.clone();
    }
    Ok(cfg)
}

pub fn save_active_profile_at(path: &Path, profile_id: &str) -> Result<AppConfig, String> {
    update_document(path, |doc, cfg| {
        if !cfg.profiles.iter().any(|p| p.id == profile_id) {
            return Err(format!("config.toml 中不存在 ID 为 \"{}\" 的节点", profile_id));
        }
        doc.insert("active_profile".into(), profile_id.into());
        Ok(())
    })
}

// Edit the original TOML values so unknown advanced options survive a save or switch.
// Never report parser/serializer diagnostics that may contain a source line.
pub(crate) fn update_document(
    path: &Path,
    edit: impl FnOnce(&mut toml::Table, &AppConfig) -> Result<(), String>,
) -> Result<AppConfig, String> {
    if !path.exists() {
        load_config_at(path)?;
    }
    let raw = fs::read_to_string(path).map_err(|_| "无法读取 config.toml")?;
    let cfg = parse_config(&raw)?;
    let mut doc = raw.parse::<toml::Table>().map_err(|_| "config.toml 格式有误")?;
    edit(&mut doc, &cfg)?;
    let next = toml::to_string_pretty(&doc).map_err(|_| "无法序列化 config.toml")?;
    let saved = parse_config(&next)?;
    if fs::read_to_string(path).ok().as_ref() != Some(&raw) {
        return Err("config.toml 已变化，请刷新后重试".into());
    }
    write_private_file(path, next.as_bytes())?;
    Ok(saved)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertProfileInput {
    is_new: bool,
    id: String,
    name: String,
    base_url: String,
    transport: Option<String>,
    api_key: Option<String>,
    ssh_tunnel: Option<String>,
    #[serde(default)]
    clear_api_key: bool,
    #[serde(default)]
    clear_ssh_tunnel: bool,
    expected_base_url: Option<String>,
    expected_ssh_target: Option<String>,
    /// `file` 或 `keychain`。不传就保持原来的存放位置
    credential_store: Option<String>,
}

impl UpsertProfileInput {
    pub fn id(&self) -> &str {
        self.id.trim()
    }
}

fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 48 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn non_blank(value: &str) -> Option<String> {
    (!value.trim().is_empty()).then(|| value.to_owned())
}

fn validate_url(raw: &str) -> Result<(), String> {
    let raw = raw.trim();
    let url = url::Url::parse(raw).map_err(|_| "服务地址必须是合法的 HTTP(S) URL")?;
    if !matches!(url.scheme(), "http" | "https") || !url.has_host()
        || !raw.contains("://") || raw.chars().any(char::is_whitespace)
        || !url.username().is_empty() || url.password().is_some()
        || url.query().is_some() || url.fragment().is_some()
    {
        return Err("请使用不含凭据、查询参数或片段的 HTTP(S) 服务地址".into());
    }
    Ok(())
}

/// 新增或修改节点。改变密钥的存放位置也在这里完成：
/// - 移进钥匙串：逐条写入并回读，全部一致后才写出不含密钥的文件；文件没写成就撤掉刚写的条目。
/// - 移回文件：先写出含密钥的 0600 文件，确认落盘后才删钥匙串条目。
///
/// 任何一步失败，至少有一处保有完整的密钥。
pub fn upsert_profile_at(
    path: &Path,
    input: UpsertProfileInput,
    keychain: &KeychainManager,
) -> Result<AppConfig, String> {
    let id = input.id.trim();
    if !valid_id(id) {
        return Err("节点代号只允许 1–48 位字母、数字、连字符或下划线".into());
    }
    let name = input.name.trim();
    if name.is_empty() {
        return Err("节点名称不能为空".into());
    }
    let url = normalize_base_url(&input.base_url);
    validate_url(&url)?;
    let mode = input.transport.as_deref().unwrap_or("auto").trim();
    if !matches!(mode, "auto" | "gateway" | "api" | "runs" | "responses") {
        return Err("无效的传输引擎策略".into());
    }
    let key = input.api_key.as_deref().unwrap_or_default().trim();
    let ssh = input.ssh_tunnel.as_deref().unwrap_or_default().trim();
    if !ssh.is_empty() && (!ssh.starts_with("ssh ") || ssh.lines().count() != 1) {
        return Err("请输入单行 ssh 隧道命令".into());
    }
    let store = match input.credential_store.as_deref() {
        None => None,
        Some(FILE_STORE) => Some(false),
        Some(KEYCHAIN_STORE) => Some(true),
        Some(_) => return Err("无效的凭据存储方式".into()),
    };

    // 保存就是允许再读一次钥匙串，包括之前被拒绝的
    keychain.retry(id);
    let mut change = keychain.begin();
    // 文件写好之后要从钥匙串删掉的条目，和仍在使用的条目
    let mut obsolete = Vec::new();
    let mut in_use = BTreeSet::new();
    let result = update_document(path, |doc, cfg| {
        let rows = doc["profiles"].as_array_mut().ok_or("节点配置无效")?;
        let index = match cfg.profiles.iter().position(|p| p.id == id) {
            Some(_) if input.is_new => return Err("节点代号已存在".into()),
            None if !input.is_new => return Err("节点不存在，请刷新".into()),
            found => found,
        };
        let old = index.map(|index| &cfg.profiles[index]);
        let was_keychain = old.is_some_and(ProfileConfig::uses_keychain);
        let to_keychain = store.unwrap_or(was_keychain);
        let old_ssh = old.and_then(|old| old.ssh_tunnel.as_deref()).unwrap_or_default().trim();
        let ssh_changed = if input.clear_ssh_tunnel { !old_ssh.is_empty() }
            else { !ssh.is_empty() && ssh != old_ssh };
        let route_changed = old.is_some_and(|old| old.base_url != url || ssh_changed);
        if let Some(old) = old {
            if input.expected_base_url.as_ref().is_some_and(|u| u != &old.base_url ||
                input.expected_ssh_target != old.workspace_ssh_target()) {
                return Err("节点地址或隧道已在外部更改，请重新编辑".into());
            }
            if route_changed {
                let keychain_bots = (was_keychain || to_keychain) && !old.keychain_bots.is_empty();
                if keychain_bots || old.bot_keys.values().any(|k| !k.trim().is_empty()) {
                    return Err("该节点有分身密钥，请新建节点或在 config.toml 中同步更新地址和凭据".into());
                }
            }
        }

        // 只有真要动密钥或核对地址时才读钥匙串。改个名字不该弹窗
        let touches_keychain = to_keychain != was_keychain || was_keychain && (route_changed
            || input.clear_api_key || !key.is_empty() || old.is_some_and(ProfileConfig::has_plaintext_keys))
            || to_keychain && old.is_none();
        let known_bots: &[String] = old.map_or(&[], |old| &old.keychain_bots);
        let file_bots: BTreeMap<String, String> = old.into_iter().flat_map(|old| &old.bot_keys)
            .filter(|(_, key)| !key.trim().is_empty()).map(|(bot, key)| (bot.clone(), key.clone())).collect();
        let bots: BTreeSet<String> = known_bots.iter().chain(file_bots.keys()).cloned().collect();
        let stored = if touches_keychain {
            keychain.read_node(id, &bots).map_err(|reason| {
                format!("{reason}。节点没有改动，请重新保存，并在系统询问时允许访问")
            })?
        } else {
            StoredKeys { primary: None, bots: BTreeMap::new() }
        };
        let file_key = old.and_then(|old| non_blank(&old.api_key));
        // 节点现在实际使用的密钥。钥匙串节点的文件里出现明文时以明文为准
        let current = file_key.or_else(|| was_keychain.then(|| stored.primary.clone()).flatten());

        let placeholder = current.as_deref().is_some_and(|key| key.trim() == "change-me-local-dev");
        if route_changed {
            if !input.clear_api_key && !placeholder
                && current.as_deref().is_some_and(|old| key.is_empty() || key == old.trim()) {
                return Err("更改地址或隧道时请清空密钥或提供新密钥".into());
            }
            if !old_ssh.is_empty() && !input.clear_ssh_tunnel && ssh.is_empty() {
                return Err("更改地址时请移除或重新输入 SSH 隧道".into());
            }
        }
        let next = if input.clear_api_key { None }
            else if !key.is_empty() { Some(key.to_owned()) }
            else if route_changed && placeholder { None }
            else { current.clone() };

        let row = match index {
            Some(index) => rows[index].as_table_mut().ok_or("节点配置无效")?,
            None => {
                let mut row = toml::Table::new();
                row.insert("id".into(), id.into());
                row.insert("api_key".into(), "".into());
                row.insert("model".into(), default_model().into());
                rows.push(row.into());
                rows.last_mut().unwrap().as_table_mut().unwrap()
            }
        };
        row.insert("name".into(), name.into());
        row.insert("base_url".into(), url.clone().into());
        if mode == "auto" {
            row.remove("transport");
        } else {
            row.insert("transport".into(), mode.into());
        }
        if input.clear_ssh_tunnel {
            row.remove("ssh_tunnel");
        } else if !ssh.is_empty() {
            row.insert("ssh_tunnel".into(), ssh.into());
        }

        let accounts = || std::iter::once(node_account(id)).chain(bots.iter().map(|bot| bot_account(id, bot)));
        if to_keychain {
            in_use.extend(accounts());
        }
        match (touches_keychain, to_keychain) {
            (false, true) => {}
            (false, false) => {
                if next != current {
                    row.insert("api_key".into(), next.unwrap_or_default().into());
                }
            }
            (true, true) => {
                if next.is_none() && stored.primary.is_some() && !was_keychain && !input.clear_api_key {
                    // 可能是用户手工改过存放位置，也可能是同名旧节点留下的。不猜，也不删
                    return Err("钥匙串里已有这个节点代号的旧密钥，无法确认它属于当前地址。请填写密钥，或换一个节点代号；要沿用旧密钥，请直接在 config.toml 里写 credential_store = \"keychain\"".into());
                }
                match &next {
                    Some(secret) => change.put(node_account(id), secret, stored.primary)?,
                    None => change.remove(node_account(id), stored.primary)?,
                }
                for (bot, secret) in &file_bots {
                    let previous = stored.bots.get(bot).cloned().flatten();
                    change.put(bot_account(id, bot), secret, previous)?;
                }
                row.insert("api_key".into(), "".into());
                row.remove("bot_keys");
                row.insert("credential_store".into(), KEYCHAIN_STORE.into());
                if bots.is_empty() {
                    row.remove("keychain_bots");
                } else {
                    row.insert("keychain_bots".into(), bots.iter().cloned().collect::<Vec<_>>().into());
                }
            }
            (true, false) => {
                let mut table = toml::Table::new();
                for bot in &bots {
                    let secret = file_bots.get(bot).cloned()
                        .or_else(|| stored.bots.get(bot).cloned().flatten())
                        .ok_or_else(|| format!("本机钥匙串里没有分身 @{bot} 的密钥，迁回后会丢失。请先把它写进 config.toml 的 [profiles.bot_keys]，或从 keychain_bots 中去掉它"))?;
                    table.insert(bot.clone(), secret.into());
                }
                row.insert("api_key".into(), next.unwrap_or_default().into());
                row.remove("bot_keys");
                if !table.is_empty() {
                    row.insert("bot_keys".into(), table.into());
                }
                row.remove("credential_store");
                row.remove("keychain_bots");
                obsolete.extend(accounts());
            }
        }
        Ok(())
    });
    let saved = result.map_err(|error| change.rollback(id, error))?;
    if !obsolete.is_empty() {
        // 删钥匙串之前，从磁盘重新读一遍，确认密钥真的在文件里
        let on_disk = load_config_at(path).ok()
            .and_then(|cfg| cfg.profiles.into_iter().find(|p| p.id == id));
        if on_disk.as_ref() != saved.profiles.iter().find(|p| p.id == id) {
            return Err("config.toml 在保存后又被改动，钥匙串里的密钥已保留。请检查该节点后重新保存".into());
        }
    }
    if !obsolete.is_empty() || keychain.has_leftovers(id) {
        keychain.purge(id, obsolete, &in_use).map_err(|reason| {
            format!("节点已保存，但钥匙串里的旧条目没有清理干净：{reason}。再次保存可以重试，也可以在“钥匙串访问”中删除名为 {} 的条目", crate::keychain::KEYCHAIN_SERVICE)
        })?;
    }
    Ok(saved)
}

pub fn delete_profile_at(path: &Path, id: &str, keychain: &KeychainManager) -> Result<AppConfig, String> {
    let mut accounts = Vec::new();
    let result = update_document(path, |doc, cfg| {
        if cfg.profiles.len() <= 1 || cfg.active_profile == id {
            return Err("不能删除当前节点或最后一个节点".into());
        }
        let index = cfg.profiles.iter().position(|p| p.id == id).ok_or("目标节点不存在")?;
        let old = &cfg.profiles[index];
        if old.uses_keychain() {
            accounts.push(node_account(id));
            accounts.extend(old.keychain_bots.iter().map(|bot| bot_account(id, bot)));
        }
        doc["profiles"].as_array_mut().ok_or("节点配置无效")?.remove(index);
        Ok(())
    });
    let retrying = keychain.has_leftovers(id);
    let saved = match result {
        // 上次节点已经删掉，只是条目没清理干净
        Err(_) if retrying => {
            let cfg = load_config_at(path)?;
            if cfg.profiles.iter().any(|p| p.id == id) {
                return result;
            }
            cfg
        }
        other => other?,
    };
    if !accounts.is_empty() || retrying {
        keychain.purge(id, accounts, &BTreeSet::new()).map_err(|reason| {
            format!("节点已删除，但钥匙串里的条目没有清理干净：{reason}。再次删除可以重试，也可以在“钥匙串访问”中删除名为 {} 的条目", crate::keychain::KEYCHAIN_SERVICE)
        })?;
    }
    Ok(saved)
}

fn write_config(path: &Path, cfg: &AppConfig) -> Result<(), String> {
    let content =
        toml::to_string_pretty(cfg).map_err(|e| format!("序列化 config.toml 失败: {}", e))?;
    write_private_file(path, content.as_bytes())
}

/// 把内容写成一个只有本用户可读写的文件。文件里有明文 api_key。
/// 先写同目录下的临时文件再改名，中途失败不会留下半份配置盖掉原来那份。
fn write_private_file(path: &Path, content: &[u8]) -> Result<(), String> {
    // 放在 dotfiles 仓库里的配置通常是一个符号链接。要改的是它指向的文件，不是把链接换掉，
    // 否则移进钥匙串之后，明文密钥还留在仓库那份文件里
    let target = path.is_symlink().then(|| fs::canonicalize(path).ok()).flatten();
    let path = target.as_deref().unwrap_or(path);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("无法创建配置目录 {}: {}", parent.display(), e))?;
    }
    let staging = path.with_extension("toml.partial");
    let write = || -> std::io::Result<()> {
        // 上次中途失败留下的临时文件先清掉，不然它原来的权限会被带进新文件
        let _ = fs::remove_file(&staging);
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&staging)?;
        file.write_all(content)?;
        file.sync_all()?;
        fs::rename(&staging, path)
    };
    write().map_err(|e| {
        let _ = fs::remove_file(&staging);
        format!("无法写入 {}: {}", path.display(), e)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    // 这里的节点都把密钥放在文件里，用不到钥匙串
    fn upsert_profile_at(path: &Path, input: UpsertProfileInput) -> Result<AppConfig, String> {
        super::upsert_profile_at(path, input, &KeychainManager::system())
    }

    fn delete_profile_at(path: &Path, id: &str) -> Result<AppConfig, String> {
        super::delete_profile_at(path, id, &KeychainManager::system())
    }

    static SEQ: AtomicU64 = AtomicU64::new(0);

    /// 一个假的家目录，配置路径都从它下面算
    struct TempDir(PathBuf);

    impl TempDir {
        fn new(tag: &str) -> Self {
            let path = std::env::temp_dir().join(format!(
                "dermes-config-{tag}-{}-{}",
                std::process::id(),
                SEQ.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }

        fn config_path(&self) -> PathBuf {
            config_file_in(&self.0)
        }

        fn legacy_config_path(&self) -> PathBuf {
            legacy_config_file_in(&self.0)
        }

        /// 在家目录里放一份旧版本的配置
        fn write_legacy_config(&self, content: &str) -> PathBuf {
            let path = self.legacy_config_path();
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, content).unwrap();
            path
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn sample_config() -> AppConfig {
        AppConfig {
            active_profile: "local".to_string(),
            profiles: vec![
                ProfileConfig {
                    id: "local".to_string(),
                    name: "Local Hermes".to_string(),
                    base_url: "http://127.0.0.1:8642".to_string(),
                    api_key: "sk-local-secret".to_string(),
                    provider: None, reasoning_effort: None, reasoning_models: vec![], custom_models: vec![],
                    bot_keys: Default::default(),
                    credential_store: None, keychain_bots: vec![], credential_state: Default::default(),
                    model: "hermes-agent".to_string(),
                    ssh_tunnel: None,
                    transport: None,
                },
                ProfileConfig {
                    id: "remote-dev".to_string(),
                    name: "Remote Workstation".to_string(),
                    base_url: "http://127.0.0.1:18642".to_string(),
                    api_key: "sk-remote-secret".to_string(),
                    provider: None, reasoning_effort: None, reasoning_models: vec![], custom_models: vec![],
                    bot_keys: Default::default(),
                    credential_store: None, keychain_bots: vec![], credential_state: Default::default(),
                    model: "hermes-agent".to_string(),
                    ssh_tunnel: Some("ssh -N -L 18642:127.0.0.1:8642 user@remote-host".to_string()),
                    transport: None,
                },
            ],
        }
    }

    #[test]
    fn normalize_base_url_strips_trailing_slash_and_v1() {
        let cases = [
            ("http://127.0.0.1:8642", "http://127.0.0.1:8642"),
            ("http://127.0.0.1:8642/", "http://127.0.0.1:8642"),
            ("http://127.0.0.1:8642///", "http://127.0.0.1:8642"),
            ("http://127.0.0.1:8642/v1", "http://127.0.0.1:8642"),
            ("http://127.0.0.1:8642/v1/", "http://127.0.0.1:8642"),
            ("http://127.0.0.1:8642/v1//", "http://127.0.0.1:8642"),
            ("  http://127.0.0.1:8642/v1 \n", "http://127.0.0.1:8642"),
            ("https://hermes.example.com/api/v1/", "https://hermes.example.com/api"),
            ("http://127.0.0.1:8642/v1beta", "http://127.0.0.1:8642/v1beta"),
        ];
        for (input, expected) in cases {
            assert_eq!(normalize_base_url(input), expected, "input: {input:?}");
        }
    }

    #[test]
    fn normalize_base_url_loops_over_interleaved_suffixes_and_keeps_agent_prefix() {
        let cases = [
            // 斜杠和 /v1 交错：旧实现剥完一轮后残留一个 /
            ("http://127.0.0.1:8642//v1/", "http://127.0.0.1:8642"),
            ("http://127.0.0.1:8642/v1//", "http://127.0.0.1:8642"),
            ("http://127.0.0.1:8642/v1/v1/", "http://127.0.0.1:8642"),
            ("http://127.0.0.1:8642//", "http://127.0.0.1:8642"),
            (" http://127.0.0.1:8642/v1/ \n", "http://127.0.0.1:8642"),
            // 多代理路由前缀 /p/<agent> 属于路径的一部分，不能被当成 /v1 一起剥掉
            ("http://127.0.0.1:8642/p/coder/v1/", "http://127.0.0.1:8642/p/coder"),
            ("http://127.0.0.1:8642/p/coder", "http://127.0.0.1:8642/p/coder"),
            ("https://hermes.example.com/p/coder//v1///", "https://hermes.example.com/p/coder"),
        ];
        for (input, expected) in cases {
            assert_eq!(normalize_base_url(input), expected, "input: {input:?}");
        }

        // 清洗结果直接用于拼接请求路径
        let base = normalize_base_url("http://127.0.0.1:8642/p/coder/v1/");
        assert_eq!(format!("{base}/v1/responses"), "http://127.0.0.1:8642/p/coder/v1/responses");
    }

    #[cfg(unix)]
    use std::os::unix::fs::PermissionsExt;

    #[cfg(unix)]
    fn mode_of(path: &Path) -> u32 {
        fs::metadata(path).unwrap().permissions().mode() & 0o777
    }

    #[test]
    fn config_lives_under_dermes_and_legacy_under_hermes_lite() {
        let home = Path::new("/Users/me");
        assert_eq!(
            config_file_in(home),
            PathBuf::from("/Users/me/.config/dermes/config.toml")
        );
        assert_eq!(
            legacy_config_file_in(home),
            PathBuf::from("/Users/me/.config/hermes-lite/config.toml")
        );
    }

    #[test]
    fn first_run_creates_single_local_profile() {
        let dir = TempDir::new("first-run");
        let path = dir.config_path();
        assert!(!path.exists());

        let cfg = load_or_init_config_in(&dir.0).unwrap();

        assert_eq!(cfg.active_profile, "local");
        assert_eq!(cfg.profiles.len(), 1);
        assert_eq!(cfg.profiles[0].name, "Local Hermes");
        assert_eq!(cfg.profiles[0].base_url, "http://127.0.0.1:8642");
        assert!(path.is_file());
        // 没有旧配置时不会凭空造出一个旧文件
        assert!(!dir.legacy_config_path().exists());

        let on_disk = fs::read_to_string(&path).unwrap();
        assert!(on_disk.contains("active_profile = \"local\""));
        assert_eq!(parse_config(&on_disk).unwrap().active_profile, "local");
    }

    #[cfg(unix)]
    #[test]
    fn config_file_is_only_readable_by_owner() {
        let dir = TempDir::new("perm");
        let path = dir.config_path();
        load_or_init_config_in(&dir.0).unwrap();
        assert_eq!(mode_of(&path), 0o600);
    }

    #[cfg(unix)]
    #[test]
    fn upgrade_carries_over_legacy_config_and_keeps_the_old_file() {
        let dir = TempDir::new("upgrade");
        let legacy = dir.write_legacy_config(&toml::to_string_pretty(&sample_config()).unwrap());
        // 旧文件当初可能是别的权限，搬过来之后一律只给本用户读写
        fs::set_permissions(&legacy, fs::Permissions::from_mode(0o644)).unwrap();

        let cfg = load_or_init_config_in(&dir.0).unwrap();

        assert_eq!(cfg.active_profile, "local");
        assert_eq!(cfg.profiles.len(), 2);
        // API Key 一个字符都不能丢
        assert_eq!(cfg.profiles[0].api_key, "sk-local-secret");
        assert_eq!(cfg.profiles[1].api_key, "sk-remote-secret");
        assert_eq!(cfg.profiles[1].base_url, "http://127.0.0.1:18642");

        let path = dir.config_path();
        assert_eq!(mode_of(&path), 0o600);
        assert_eq!(fs::read(&path).unwrap(), fs::read(&legacy).unwrap(), "应原样复制");
        // 旧文件原样留着当备份
        assert_eq!(mode_of(&legacy), 0o644);
        // 同目录下不留临时文件
        let leftovers: Vec<String> = fs::read_dir(path.parent().unwrap())
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().to_string())
            .filter(|name| name != "config.toml")
            .collect();
        assert_eq!(leftovers, Vec::<String>::new());
    }

    #[test]
    fn existing_config_wins_over_legacy_one() {
        let dir = TempDir::new("both-exist");
        let legacy = dir.write_legacy_config(
            "active_profile = \"old\"\n\n[[profiles]]\nid = \"old\"\nname = \"Old\"\nbase_url = \"http://127.0.0.1:9999\"\napi_key = \"sk-old\"\n",
        );
        let path = dir.config_path();
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        write_config(&path, &sample_config()).unwrap();

        let cfg = load_or_init_config_in(&dir.0).unwrap();

        // 已经在新位置安家之后，旧文件的任何变化都不再影响当前配置
        assert_eq!(cfg.profiles[0].api_key, "sk-local-secret");
        assert_eq!(cfg.profiles.len(), 2);
        assert_eq!(fs::read_to_string(&legacy).unwrap().contains("sk-old"), true);
    }

    #[test]
    fn broken_legacy_config_is_copied_as_is_so_it_can_be_fixed() {
        let dir = TempDir::new("broken-legacy");
        dir.write_legacy_config("active_profile = \"local\"\nthis is not toml = =\n");

        let err = load_or_init_config_in(&dir.0).unwrap_err();

        // 不悄悄换一份默认配置把用户的节点和密钥冲掉，而是把坏文件搬过来让人去修
        assert!(err.contains("格式有误"), "{err}");
        assert!(dir.config_path().is_file());
    }

    #[cfg(unix)]
    #[test]
    fn rewriting_config_keeps_it_private_and_leaves_no_temp_file() {
        let dir = TempDir::new("rewrite");
        let path = dir.config_path();
        load_or_init_config_in(&dir.0).unwrap();
        // 模拟上次写到一半崩掉：留着一个权限过宽的临时文件
        let stale = path.with_extension("toml.partial");
        fs::write(&stale, "half written").unwrap();
        fs::set_permissions(&stale, fs::Permissions::from_mode(0o644)).unwrap();
        save_active_profile_at(&path, "local").unwrap();

        // 临时文件的权限不会被带进新文件
        assert_eq!(mode_of(&path), 0o600);
        let names: Vec<String> = fs::read_dir(path.parent().unwrap())
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().to_string())
            .collect();
        assert_eq!(names, vec!["config.toml".to_string()]);
    }

    #[cfg(unix)]
    #[test]
    fn saving_through_a_link_updates_the_linked_file() {
        let dir = TempDir::new("link");
        let path = dir.config_path();
        let real = dir.0.join("dotfiles.toml");
        write_config(&real, &sample_config()).unwrap();
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::os::unix::fs::symlink("../../dotfiles.toml", &path).unwrap();
        save_active_profile_at(&path, "remote-dev").unwrap();
        assert!(path.is_symlink());
        assert_eq!(load_config_at(&real).unwrap().active_profile, "remote-dev");
        assert_eq!(mode_of(&real), 0o600);
    }

    #[test]
    fn load_normalizes_urls_and_falls_back_to_first_profile() {
        let dir = TempDir::new("normalize");
        let path = dir.config_path();
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(
            &path,
            "active_profile = \"ghost\"\n\n[[profiles]]\nid = \"a\"\nname = \"A\"\nbase_url = \"http://127.0.0.1:8642/v1/\"\napi_key = \"k\"\n\n[[profiles]]\nid = \"b\"\nname = \"B\"\nbase_url = \"http://127.0.0.1:18642/\"\napi_key = \"k2\"\n",
        )
        .unwrap();

        let cfg = load_config_at(&path).unwrap();

        assert_eq!(cfg.active_profile, "a");
        assert_eq!(cfg.profiles[0].base_url, "http://127.0.0.1:8642");
        assert_eq!(cfg.profiles[1].base_url, "http://127.0.0.1:18642");
    }

    #[test]
    fn load_rejects_config_without_profiles() {
        let err = parse_config("active_profile = \"local\"\nprofiles = []\n").unwrap_err();
        assert!(err.contains("至少需要配置一个 [[profiles]]"), "{err}");

        let err = parse_config("not = \"valid toml for this app\"").unwrap_err();
        assert!(err.contains("格式有误"), "{err}");
    }

    #[test]
    fn model_falls_back_to_default_when_missing() {
        let cfg = parse_config(
            "active_profile = \"a\"\n\n[[profiles]]\nid = \"a\"\nname = \"A\"\nbase_url = \"http://127.0.0.1:8642\"\napi_key = \"k\"\n",
        )
        .unwrap();
        assert_eq!(cfg.profiles[0].model, "hermes-agent");
        assert!(cfg.profiles[0].ssh_tunnel.is_none());
    }

    #[test]
    fn save_active_profile_persists_and_rejects_unknown_id() {
        let dir = TempDir::new("save");
        let path = dir.config_path();
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        write_config(&path, &sample_config()).unwrap();

        let saved = save_active_profile_at(&path, "remote-dev").unwrap();
        assert_eq!(saved.active_profile, "remote-dev");
        assert_eq!(load_config_at(&path).unwrap().active_profile, "remote-dev");

        let before = fs::read_to_string(&path).unwrap();
        let err = save_active_profile_at(&path, "nope").unwrap_err();
        assert!(err.contains("nope"), "{err}");
        assert_eq!(fs::read_to_string(&path).unwrap(), before, "失败时不应改动文件");
    }

    #[test]
    fn toml_roundtrip_skips_empty_ssh_tunnel_and_keeps_filled_one() {
        let toml_text = toml::to_string_pretty(&sample_config()).unwrap();
        let lines: Vec<&str> = toml_text.lines().collect();
        assert_eq!(lines.iter().filter(|l| **l == "ssh_tunnel = \"ssh -N -L 18642:127.0.0.1:8642 user@remote-host\"").count(), 1);
        assert_eq!(lines.iter().filter(|l| l.starts_with("ssh_tunnel")).count(), 1, "{toml_text}");

        let parsed: AppConfig = toml::from_str(&toml_text).unwrap();
        assert_eq!(parsed.profiles[0].ssh_tunnel, None);
        assert_eq!(parsed.profiles[1].ssh_tunnel.as_deref(), sample_config().profiles[1].ssh_tunnel.as_deref());
    }

    #[test]
    fn compute_defaults_survive_toml_roundtrip_and_whitelist_stays_local() {
        let mut node = sample_config().profiles.remove(0);
        node.provider = Some("a".into());
        node.reasoning_effort = Some("high".into());
        node.reasoning_models = vec!["custom*".into()];
        let restored: ProfileConfig = toml::from_str(&toml::to_string(&node).unwrap()).unwrap();
        assert_eq!(restored, node);
        let public = serde_json::to_value(restored.to_public()).unwrap();
        assert_eq!(public["provider"], "a");
        assert_eq!(public["reasoningEffort"], "high");
        assert!(public.get("reasoningModels").is_none());
    }

    #[test]
    fn public_profile_and_bootstrap_state_match_frontend_types() {
        let cfg = sample_config();
        let public: Vec<ProfilePublic> = cfg.profiles.iter().map(|p| p.to_public()).collect();

        let local = serde_json::to_value(&public[0]).unwrap();
        assert_eq!(
            local,
            serde_json::json!({
                "id": "local",
                "name": "Local Hermes",
                "baseUrl": "http://127.0.0.1:8642",
                "model": "hermes-agent",
                "hasSshTunnel": false,
                "hasApiKey": true,
                "transportMode": "auto",
            })
        );
        assert_eq!(public[1].has_ssh_tunnel, true);
        let mut changed = cfg.profiles[1].clone();
        let bound = public[1].workspace_ssh_target.as_ref().unwrap();
        assert_eq!(changed.workspace_ssh_target().as_ref(), Some(bound));
        changed.ssh_tunnel = Some("ssh different-target".into());
        assert_ne!(changed.workspace_ssh_target().as_ref(), Some(bound));

        let state = BootstrapState {
            system_locale: Some("ja-JP".into()),
            profiles: public,
            active_profile_id: cfg.active_profile.clone(),
            config_path: "/Users/me/.config/dermes/config.toml".to_string(),
        };
        let state = serde_json::to_value(&state).unwrap();
        assert_eq!(state["systemLocale"], "ja-JP");
        assert_eq!(state["activeProfileId"], "local");
        assert_eq!(state["configPath"], "/Users/me/.config/dermes/config.toml");
        assert_eq!(state["profiles"][1]["hasSshTunnel"], true);

        // 脱敏：任何明文密钥都不能出现在发给前端的内容里
        let leaked = serde_json::to_string(&state).unwrap();
        for secret in ["sk-local-secret", "sk-remote-secret", "api_key", "apiKey"] {
            assert!(!leaked.contains(secret), "前端数据泄露了 {secret}");
        }
    }

    #[test]
    fn transport_is_optional_and_round_trips_only_when_set() {
        // 不写就是 None：旧配置文件不用改
        let cfg = parse_config(
            "active_profile = \"a\"\n\n[[profiles]]\nid = \"a\"\nname = \"A\"\nbase_url = \"http://127.0.0.1:8642\"\napi_key = \"k\"\n",
        )
        .unwrap();
        assert_eq!(cfg.profiles[0].transport, None);

        let forced = parse_config(
            "active_profile = \"a\"\n\n[[profiles]]\nid = \"a\"\nname = \"A\"\nbase_url = \"http://127.0.0.1:8642\"\napi_key = \"k\"\ntransport = \"runs\"\n",
        )
        .unwrap();
        assert_eq!(forced.profiles[0].transport.as_deref(), Some("runs"));

        // 没设置的节点写回配置文件时不会多出一行 transport
        let mut cfg = sample_config();
        cfg.profiles[1].transport = Some("responses".to_string());
        let text = toml::to_string_pretty(&cfg).unwrap();
        assert_eq!(text.lines().filter(|l| *l == "transport = \"responses\"").count(), 1);
        assert_eq!(text.lines().filter(|l| l.starts_with("transport")).count(), 1, "{text}");
        let parsed: AppConfig = toml::from_str(&text).unwrap();
        assert_eq!(parsed.profiles[0].transport, None);
        assert_eq!(parsed.profiles[1].transport.as_deref(), Some("responses"));
    }

    #[test]
    fn blank_ssh_tunnel_is_reported_as_absent() {
        let mut profile = sample_config().profiles[1].clone();
        profile.ssh_tunnel = Some("   ".to_string());
        assert!(!profile.to_public().has_ssh_tunnel);
    }

    fn node(base_url: &str) -> ProfileConfig {
        ProfileConfig {
            id: "local".to_string(),
            name: "Local Hermes".to_string(),
            base_url: base_url.to_string(),
            api_key: "sk-test".to_string(),
            provider: None, reasoning_effort: None, reasoning_models: vec![], custom_models: vec![],
            bot_keys: Default::default(),
            credential_store: None, keychain_bots: vec![], credential_state: Default::default(),
            model: "hermes-agent".to_string(),
            ssh_tunnel: None,
            transport: None,
        }
    }

    #[test]
    fn scoped_to_bot_prefixes_the_path_and_keeps_key_and_tunnel() {
        let mut profile = node("http://127.0.0.1:8642");
        profile.ssh_tunnel = Some("ssh -N -L 8642:127.0.0.1:8642 user@remote-host".to_string());
        let scoped = profile.scoped_to_bot(Some(" coder ")).unwrap();

        // 代号两侧的空白被去掉，密钥与隧道沿用节点自己的那份
        assert_eq!(scoped.base_url, "http://127.0.0.1:8642/p/coder");
        assert_eq!(scoped.api_key, profile.api_key);
        assert_eq!(scoped.ssh_tunnel, profile.ssh_tunnel);
        assert_eq!(scoped.id, profile.id);
        assert_eq!(profile.base_url, "http://127.0.0.1:8642", "原节点不受影响");

        // 末尾带斜杠的地址不会拼出双斜杠
        assert_eq!(node("http://127.0.0.1:8642/").scoped_to_bot(Some("coder")).unwrap().base_url, "http://127.0.0.1:8642/p/coder");
    }

    #[test]
    fn scoped_to_bot_leaves_default_requests_on_the_node_address() {
        let profile = node("http://127.0.0.1:8642/p/coder");
        for bot in [None, Some(""), Some("   "), Some("default")] {
            assert_eq!(profile.scoped_to_bot(bot).unwrap().base_url, "http://127.0.0.1:8642/p/coder", "{bot:?}");
        }
    }

    #[test]
    fn scoped_to_bot_swaps_a_pinned_profile_prefix() {
        let profile = node("https://hermes.example.com/p/coder");
        // 节点已经固定在 coder 下：发给 reviewer 的请求不能沿着 coder 的前缀发出去
        assert_eq!(profile.scoped_to_bot(Some("reviewer")).unwrap().base_url, "https://hermes.example.com/p/reviewer");
        assert_eq!(profile.scoped_to_bot(Some("coder")).unwrap().base_url, "https://hermes.example.com/p/coder");
    }

    #[test]
    fn scoped_to_bot_rejects_ids_that_are_not_plain_handles() {
        let profile = node("http://127.0.0.1:8642");
        for bad in ["../etc", "a/b", "Coder", "hermes gateway", "a.b", "x?y=1"] {
            let err = profile.scoped_to_bot(Some(bad)).unwrap_err();
            assert!(err.starts_with("分身代号"), "{bad}: {err}");
        }
        assert_eq!(profile.base_url, "http://127.0.0.1:8642");
    }

    #[test]
    fn bot_keys_are_private_and_only_override_the_named_scope() {
        let raw = r#"active_profile="local"
[[profiles]]
id="local"
name="test"
base_url="https://example.org"
api_key="node-secret"
[profiles.bot_keys]
coder="  bot-secret  "
other=" "
"#;
        let cfg = parse_config(raw).unwrap();
        let saved = toml::to_string(&cfg).unwrap();
        let profile = &parse_config(&saved).unwrap().profiles[0];
        assert_eq!(profile.scoped_to_bot(Some("coder")).unwrap().api_key, "bot-secret");
        for id in ["default", "other", "missing"] {
            assert_eq!(profile.scoped_to_bot(Some(id)).unwrap().api_key, "node-secret");
        }
        assert_eq!(profile.redact("node-secret bot-secret"), "[redacted] [redacted]");
        assert!(!format!("{cfg:?}").contains("secret"));
        assert!(!serde_json::to_string(&profile.to_public()).unwrap().contains("secret"));
        assert!(!parse_config(&raw.replace("bot-secret", "bot-secret\n")).unwrap_err().contains("secret"));
    }

    fn edit_input() -> UpsertProfileInput {
        serde_json::from_value(serde_json::json!({
            "isNew":false, "id":"remote-dev", "name":"Updated",
            "baseUrl":"http://127.0.0.1:18642/v1/", "transport":"gateway",
            "apiKey":" ", "sshTunnel":""
        })).unwrap()
    }

    #[test]
    fn write_only_edit_preserves_all_advanced_options_and_permissions() {
        let dir = TempDir::new("settings");
        let path = dir.config_path();
        let mut initial = sample_config();
        let profile = &mut initial.profiles[1];
        profile.provider = Some("lab".into());
        profile.model = "model-name".into();
        profile.reasoning_effort = Some("high".into());
        profile.reasoning_models = vec!["model-*".into()];
        profile.bot_keys.insert("alice".into(), "bot-secret".into());
        write_config(&path, &initial).unwrap();
        let raw = fs::read_to_string(&path).unwrap().replace("name = \"Remote Workstation\"",
            "name = \"Remote Workstation\"\nfuture_option = 17");
        fs::write(&path, raw).unwrap();

        let updated = upsert_profile_at(&path, edit_input()).unwrap();
        let mut expected = initial.profiles[1].clone();
        expected.name = "Updated".into();
        expected.transport = Some("gateway".into());
        assert_eq!(updated.profiles[1], expected);
        let public = serde_json::to_value(updated.profiles[1].to_public()).unwrap();
        assert_eq!(public["transportMode"], "gateway");
        assert_eq!(public["hasApiKey"], true);
        assert_eq!(public["hasSshTunnel"], true);
        for value in ["bot-secret", "sk-remote-secret", "user@remote-host", "ssh -N", "botKeys"] {
            assert!(!public.to_string().contains(value));
        }
        #[cfg(unix)]
        assert_eq!(mode_of(&path), 0o600);
        save_active_profile_at(&path, "remote-dev").unwrap();
        assert_eq!(load_config_at(&path).unwrap().profiles[1], expected);
        assert!(fs::read_to_string(&path).unwrap().contains("future_option = 17"));
        #[cfg(unix)]
        assert_eq!(mode_of(&path), 0o600);
    }

    #[test]
    fn route_change_never_reuses_old_secrets_and_rejects_stale_forms() {
        let dir = TempDir::new("route");
        let path = dir.config_path();
        let mut cfg = sample_config();
        write_config(&path, &cfg).unwrap();
        let before = fs::read(&path).unwrap();
        let changed = || UpsertProfileInput {
            base_url: "https://different.invalid".into(),
            clear_ssh_tunnel: true,
            ..edit_input()
        };
        for input in [
            changed(),
            UpsertProfileInput { api_key: Some("sk-remote-secret".into()), ..changed() },
            UpsertProfileInput { clear_ssh_tunnel: true, ..edit_input() },
            UpsertProfileInput { ssh_tunnel: Some("ssh -N changed".into()), ..edit_input() },
            UpsertProfileInput { expected_base_url: Some("https://stale.invalid".into()), ..edit_input() },
            UpsertProfileInput { base_url: "https://u:secret@host.invalid".into(), clear_api_key: true, ..changed() },
        ] {
            assert!(upsert_profile_at(&path, input).is_err());
            assert_eq!(fs::read(&path).unwrap(), before);
        }
        cfg.profiles[1].bot_keys.insert("bot".into(), "extra".into());
        write_config(&path, &cfg).unwrap();
        assert!(upsert_profile_at(&path, UpsertProfileInput { clear_api_key: true, ..changed() }).is_err());
        cfg.profiles[1].bot_keys.clear();
        write_config(&path, &cfg).unwrap();
        let saved = upsert_profile_at(&path, UpsertProfileInput { api_key: Some("new".into()), ..changed() }).unwrap();
        assert_eq!(saved.profiles[1].api_key, "new");
        assert_eq!(saved.profiles[1].ssh_tunnel, None);
    }

    #[test]
    fn isolated_create_clear_delete_and_validation() {
        let dir = TempDir::new("crud");
        let path = dir.config_path();
        assert!(!load_config_at(&path).unwrap().profiles[0].to_public().has_api_key);
        let new_node = || UpsertProfileInput { is_new: true, api_key: Some("test".into()),
            ssh_tunnel: Some("ssh -N example.invalid".into()), ..edit_input() };
        for id in ["", "../invalid", "a b", &"x".repeat(49)] {
            assert!(upsert_profile_at(&path, UpsertProfileInput { id: id.into(), ..new_node() }).is_err());
        }
        assert!(upsert_profile_at(&path, UpsertProfileInput { transport:Some("bad".into()), ..new_node() }).is_err());
        assert!(upsert_profile_at(&path, edit_input()).is_err());
        assert_eq!(upsert_profile_at(&path, new_node()).unwrap().profiles.len(), 2);
        assert!(upsert_profile_at(&path, new_node()).is_err());
        let cleared = upsert_profile_at(&path, UpsertProfileInput {
            transport: None, clear_api_key: true, clear_ssh_tunnel: true, ..edit_input()
        }).unwrap();
        assert_eq!(cleared.profiles[1].api_key, "");
        assert_eq!(cleared.profiles[1].ssh_tunnel, None);
        assert_eq!(cleared.profiles[1].transport, None);
        assert!(delete_profile_at(&path, "local").is_err());
        assert!(delete_profile_at(&path, "missing").is_err());
        assert_eq!(delete_profile_at(&path, "remote-dev").unwrap().profiles.len(), 1);
        assert!(delete_profile_at(&path, "local").is_err());
        #[cfg(unix)]
        assert_eq!(mode_of(&path), 0o600);
    }
}
