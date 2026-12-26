//! `~/.config/hermes-lite/config.toml` 的读写与脱敏。
//!
//! 明文 `api_key` 只留在 Rust 侧，交给前端的一律是不含密钥的 `ProfilePublic`。
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProfileConfig {
    pub id: String,
    pub name: String,
    pub base_url: String,
    pub api_key: String,
    #[serde(default = "default_model")]
    pub model: String,
    #[serde(default)]
    pub ssh_tunnel: Option<String>,
    /// 对话走哪条传输：`auto`（按节点能力自动选）、`runs` 或 `responses`。
    /// 不写就是 auto，所以旧配置文件不用改。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transport: Option<String>,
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
    pub has_ssh_tunnel: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BootstrapState {
    pub profiles: Vec<ProfilePublic>,
    pub active_profile_id: String,
    pub config_path: String,
}

impl ProfileConfig {
    pub fn to_public(&self) -> ProfilePublic {
        ProfilePublic {
            id: self.id.clone(),
            name: self.name.clone(),
            base_url: self.base_url.clone(),
            model: self.model.clone(),
            has_ssh_tunnel: self
                .ssh_tunnel
                .as_ref()
                .map(|s| !s.trim().is_empty())
                .unwrap_or(false),
        }
    }
}

pub fn config_file_path() -> PathBuf {
    dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".config")
        .join("hermes-lite")
        .join("config.toml")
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
            model: default_model(),
            ssh_tunnel: None,
            transport: None,
        }],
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
    load_or_init_config_at(&config_file_path())
}

/// 只保证配置文件存在（不存在就生成默认配置），不校验内容。
/// 配置写坏时用户仍需要能打开编辑器去修。
pub fn ensure_config_exists() -> Result<(), String> {
    let path = config_file_path();
    if path.exists() {
        Ok(())
    } else {
        load_or_init_config_at(&path).map(|_| ())
    }
}

pub fn save_active_profile(profile_id: &str) -> Result<AppConfig, String> {
    save_active_profile_at(&config_file_path(), profile_id)
}

fn load_or_init_config_at(path: &Path) -> Result<AppConfig, String> {
    if !path.exists() {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("无法创建配置目录 {}: {}", parent.display(), e))?;
        }
        let default_cfg = default_config();
        write_config(path, &default_cfg)?;
        return Ok(default_cfg);
    }

    let raw =
        fs::read_to_string(path).map_err(|e| format!("无法读取 {}: {}", path.display(), e))?;
    parse_config(&raw)
}

fn parse_config(raw: &str) -> Result<AppConfig, String> {
    let mut cfg: AppConfig =
        toml::from_str(raw).map_err(|e| format!("config.toml 格式有误: {}", e))?;
    if cfg.profiles.is_empty() {
        return Err("config.toml 中至少需要配置一个 [[profiles]]".to_string());
    }
    for profile in cfg.profiles.iter_mut() {
        profile.base_url = normalize_base_url(&profile.base_url);
    }
    // active_profile 指向不存在的节点时退回第一个，避免启动即报错
    if !cfg.profiles.iter().any(|p| p.id == cfg.active_profile) {
        cfg.active_profile = cfg.profiles[0].id.clone();
    }
    Ok(cfg)
}

fn save_active_profile_at(path: &Path, profile_id: &str) -> Result<AppConfig, String> {
    let mut cfg = load_or_init_config_at(path)?;
    if !cfg.profiles.iter().any(|p| p.id == profile_id) {
        return Err(format!(
            "config.toml 中不存在 ID 为 \"{}\" 的节点",
            profile_id
        ));
    }
    cfg.active_profile = profile_id.to_string();
    write_config(path, &cfg)?;
    Ok(cfg)
}

fn write_config(path: &Path, cfg: &AppConfig) -> Result<(), String> {
    let content =
        toml::to_string_pretty(cfg).map_err(|e| format!("序列化 config.toml 失败: {}", e))?;
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    // 文件里有明文 api_key，新建时只给本用户读写
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options
        .open(path)
        .map_err(|e| format!("无法写入 {}: {}", path.display(), e))?;
    file.write_all(content.as_bytes())
        .map_err(|e| format!("无法写入 {}: {}", path.display(), e))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static SEQ: AtomicU64 = AtomicU64::new(0);

    struct TempDir(PathBuf);

    impl TempDir {
        fn new(tag: &str) -> Self {
            let path = std::env::temp_dir().join(format!(
                "hermes-lite-config-{tag}-{}-{}",
                std::process::id(),
                SEQ.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }

        fn config_path(&self) -> PathBuf {
            self.0.join("hermes-lite").join("config.toml")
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
                    model: "hermes-agent".to_string(),
                    ssh_tunnel: None,
                    transport: None,
                },
                ProfileConfig {
                    id: "remote-dev".to_string(),
                    name: "Remote Workstation".to_string(),
                    base_url: "http://127.0.0.1:18642".to_string(),
                    api_key: "sk-remote-secret".to_string(),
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

    #[test]
    fn first_run_creates_single_local_profile() {
        let dir = TempDir::new("first-run");
        let path = dir.config_path();
        assert!(!path.exists());

        let cfg = load_or_init_config_at(&path).unwrap();

        assert_eq!(cfg.active_profile, "local");
        assert_eq!(cfg.profiles.len(), 1);
        assert_eq!(cfg.profiles[0].name, "Local Hermes");
        assert_eq!(cfg.profiles[0].base_url, "http://127.0.0.1:8642");
        assert!(path.is_file());

        let on_disk = fs::read_to_string(&path).unwrap();
        assert!(on_disk.contains("active_profile = \"local\""));
        assert_eq!(parse_config(&on_disk).unwrap().active_profile, "local");
    }

    #[cfg(unix)]
    #[test]
    fn config_file_is_only_readable_by_owner() {
        use std::os::unix::fs::PermissionsExt;
        let dir = TempDir::new("perm");
        let path = dir.config_path();
        load_or_init_config_at(&path).unwrap();
        let mode = fs::metadata(&path).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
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

        let cfg = load_or_init_config_at(&path).unwrap();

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
        assert_eq!(load_or_init_config_at(&path).unwrap().active_profile, "remote-dev");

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
            })
        );
        assert_eq!(public[1].has_ssh_tunnel, true);

        let state = BootstrapState {
            profiles: public,
            active_profile_id: cfg.active_profile.clone(),
            config_path: "/Users/me/.config/hermes-lite/config.toml".to_string(),
        };
        let state = serde_json::to_value(&state).unwrap();
        assert_eq!(state["activeProfileId"], "local");
        assert_eq!(state["configPath"], "/Users/me/.config/hermes-lite/config.toml");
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
}
