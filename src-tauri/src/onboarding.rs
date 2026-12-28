//! First-run diagnostics. Never send CLI output, server text, SSH options or key material to the UI.
use crate::{
    active_profile, bots,
    config::ProfileConfig,
    native_gateway::{ConnectError, GatewayPool},
    transport::TransportMode,
    AppState,
};
use serde::Serialize;
use std::{
    collections::BTreeSet,
    fs,
    io::Read,
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};
use tauri::State;
use tokio::time::{timeout_at, Instant};

const MAX_BYTES: u64 = 64 * 1024;

fn simple_name(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 64
        && !s.starts_with(['-', '.'])
        && !s.contains("..")
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
}

fn parse_ssh_host_aliases_in(dir: &Path) -> Vec<String> {
    if !fs::symlink_metadata(dir).is_ok_and(|m| m.is_dir()) {
        return vec![];
    }
    let mut files = vec![dir.join("config")];
    let mut aliases = BTreeSet::new();
    let mut budget = MAX_BYTES;
    let mut idx = 0;
    while idx < files.len() && budget > 0 {
        let path = files[idx].clone();
        idx += 1;
        let mut options = fs::OpenOptions::new();
        options.read(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
        }
        if !fs::symlink_metadata(&path).is_ok_and(|m| m.is_file()) {
            continue;
        }
        let Ok(file) = options.open(&path) else {
            continue;
        };
        let Ok(meta) = file.metadata() else { continue };
        if !meta.is_file() || meta.len() > budget {
            continue;
        }
        let mut bytes = Vec::new();
        let read = file.take(meta.len()).read_to_end(&mut bytes);
        budget -= bytes.len() as u64;
        if read.is_err() {
            continue;
        }
        let Ok(text) = std::str::from_utf8(&bytes) else {
            continue;
        };
        let mut in_match = false;
        for line in text.lines() {
            let line = line.split('#').next().unwrap_or("").trim();
            let Some((key, rest)) = line.split_once([' ', '\t', '=']) else {
                continue;
            };
            let tokens = rest
                .trim_start()
                .trim_start_matches('=')
                .split_ascii_whitespace();
            if key.eq_ignore_ascii_case("Match") {
                in_match = true;
            } else if key.eq_ignore_ascii_case("Host") {
                in_match = false;
                for alias in tokens {
                    if simple_name(alias)
                        && !alias.eq_ignore_ascii_case("localhost")
                        && !alias.bytes().all(|b| b.is_ascii_digit() || b == b'.')
                        && url::Host::parse(alias).is_ok_and(|h| matches!(h, url::Host::Domain(_)))
                    {
                        aliases.insert(alias.to_owned());
                        if aliases.len() == 80 {
                            return aliases.into_iter().collect();
                        }
                    }
                }
            } else if idx == 1 && !in_match && key.eq_ignore_ascii_case("Include") {
                for token in tokens {
                    if files.len() >= 16 {
                        break;
                    }
                    let name = token.strip_prefix("~/.ssh/").unwrap_or(token);
                    if simple_name(name) && !files.contains(&dir.join(name)) {
                        files.push(dir.join(name));
                    }
                }
            }
        }
    }
    aliases.into_iter().collect()
}

#[tauri::command]
pub(crate) async fn list_ssh_config_hosts() -> Vec<String> {
    tokio::task::spawn_blocking(|| {
        dirs::home_dir()
            .map(|dir| parse_ssh_host_aliases_in(&dir.join(".ssh")))
            .unwrap_or_default()
    })
    .await
    .unwrap_or_default()
}

// Only the backend resolver supplies argv[1]. AppleScript quotes the absolute executable as
// one shell word. No PATH lookup in the user's interactive shell, no interpolated script.
#[cfg(target_os = "macos")]
const TERMINAL: &str = r#"on run argv
    set executablePath to item 1 of argv
    tell application "Terminal"
        activate
        do script (quoted form of executablePath & " gateway")
    end tell
end run"#;

fn launch_target(profile: &ProfileConfig, cli: Option<PathBuf>) -> Result<PathBuf, String> {
    if !bots::is_direct_local_profile(profile) {
        return Err("localOnly".into());
    }
    cli.filter(|p| {
        p.is_absolute()
            && p.file_name().is_some_and(|n| n == "hermes")
            && p.to_str().is_some_and(|s| !s.chars().any(char::is_control))
    })
    .ok_or_else(|| "missingCli".into())
}

#[tauri::command]
pub(crate) async fn launch_local_gateway_in_terminal(
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    let profile = active_profile(&state).await.map_err(|_| "profile")?;
    let _target = launch_target(&profile, bots::resolve_hermes_cli())?;
    #[cfg(target_os = "macos")]
    {
        use std::process::Stdio;
        let status = tokio::time::timeout(
            Duration::from_secs(5),
            tokio::process::Command::new("/usr/bin/osascript")
                .args(["-e", TERMINAL])
                .arg(_target)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .kill_on_drop(true)
                .status(),
        )
        .await
        .map_err(|_| "timeout")?
        .map_err(|_| "terminal")?;
        if status.success() {
            return Ok(());
        }
    }
    Err("terminal".into())
}

#[derive(Serialize, Debug)]
struct Step {
    id: &'static str,
    status: &'static str,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ConnectionDoctorReport {
    kind: &'static str,
    is_local_profile: bool,
    local_cli_found: bool,
    has_placeholder_key: bool,
    multiplex_missing: bool,
    recommended_command: Option<&'static str>,
    engine: Option<&'static str>,
    latency_ms: Option<u64>,
    model_count: Option<usize>,
    steps: [Step; 4],
}

impl ConnectionDoctorReport {
    fn new(profile: &ProfileConfig, found: bool) -> Self {
        Self {
            kind: "unknown",
            is_local_profile: bots::is_direct_local_profile(profile),
            local_cli_found: found,
            has_placeholder_key: profile.api_key.trim() == "change-me-local-dev",
            multiplex_missing: false,
            recommended_command: None,
            engine: None,
            latency_ms: None,
            model_count: None,
            steps: ["reachability", "engine", "auth", "catalog"].map(|id| Step {
                id,
                status: "skipped",
            }),
        }
    }

    fn fail(mut self, index: usize, kind: &'static str) -> Self {
        self.kind = kind;
        for step in &mut self.steps[..index] {
            step.status = "pass";
        }
        self.steps[index].status = "fail";
        self
    }

    fn offline(mut self, ssh: bool) -> Self {
        if !self.is_local_profile {
            return self.fail(0, if ssh { "ssh_tunnel_failed" } else { "unknown" });
        }
        self.recommended_command = Some(if self.local_cli_found {
            "hermes gateway"
        } else {
            "curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash"
        });
        if self.local_cli_found {
            self.steps[0].status = "warn";
            self.steps[1].status = "fail";
            self.kind = "local_gateway_stopped";
            self
        } else {
            self.steps[1].status = "fail";
            self.fail(0, "local_cli_missing")
        }
    }

    fn connected(mut self, models: Option<usize>, multiplex: Option<bool>) -> Self {
        self.kind = "healthy";
        self.model_count = models;
        self.multiplex_missing = multiplex == Some(false);
        for step in &mut self.steps {
            step.status = "pass";
        }
        if self.multiplex_missing
            || models.unwrap_or(0) == 0
            || (self.is_local_profile && multiplex.is_none())
        {
            self.steps[3].status = "warn";
        }
        self
    }
}

async fn bounded<T>(end: Instant, f: impl std::future::Future<Output = T>) -> Option<T> {
    timeout_at(end.min(Instant::now() + Duration::from_secs(4)), f)
        .await
        .ok()
}

async fn probe(state: &AppState, p: &ProfileConfig, end: Instant) -> ConnectionDoctorReport {
    let start = Instant::now();
    let reach = end.min(start + Duration::from_secs(4));
    let local = bots::is_direct_local_profile(p);
    let ssh = p
        .ssh_tunnel
        .as_deref()
        .is_some_and(|s| !s.trim().is_empty());
    let mut report = ConnectionDoctorReport::new(p, local && state.gateway.local_cli().is_some());
    let mode = p.transport_mode();
    // One-shot Gateway pool. Auto may fall through only when attach confirms absence.
    let native =
        if mode == TransportMode::Gateway || (mode == TransportMode::Auto && (local || ssh)) {
            match bounded(reach, GatewayPool::default().get(state, p, "default")).await {
                Some(Ok(g)) => Some(g),
                Some(Err(ConnectError::Absent)) if mode == TransportMode::Auto => None,
                Some(Err(ConnectError::Absent)) => return report.offline(ssh),
                Some(Err(e)) if e.is_denied() => return report.fail(2, "auth_rejected"),
                Some(Err(_)) => return report.fail(1, "unknown"),
                None => return report.fail(0, "timeout"),
            }
        } else {
            None
        };
    let catalog_end;
    let models = if let Some(g) = native {
        report.engine = Some("hermes-gateway-v1");
        if bounded(reach, g.connection.ping()).await != Some(true) {
            return report.fail(0, "timeout");
        }
        report.latency_ms = Some(start.elapsed().as_millis() as u64);
        catalog_end = end.min(Instant::now() + Duration::from_secs(4));
        bounded(catalog_end, g.catalog(false))
            .await
            .and_then(Result::ok)
            .map(|c| c.models.len())
    } else {
        let _lease = if ssh {
            let Some(Some(lease)) =
                bounded(reach, async { state.tunnel.lock().await.existing_lease(p) }).await
            else {
                return report.fail(0, "ssh_tunnel_failed");
            };
            Some(lease)
        } else {
            None
        };
        let health = bounded(
            reach,
            state
                .http_client
                .get(format!("{}/health", p.base_url))
                .send(),
        )
        .await;
        let status = match health {
            None => return report.fail(0, "timeout"),
            Some(Err(err)) if err.is_connect() => return report.offline(ssh),
            Some(Err(_)) => return report.fail(0, "unknown"),
            Some(Ok(response)) => response.status(),
        };
        report.latency_ms = Some(start.elapsed().as_millis() as u64);
        report.engine = Some("HTTP API");
        let denied = if report.has_placeholder_key {
            "placeholder_api_key"
        } else {
            "auth_rejected"
        };
        if matches!(status.as_u16(), 401 | 403) {
            return report.fail(2, denied);
        }
        if !status.is_success() {
            return report.fail(1, "unknown");
        }
        if p.credential_error().is_some() || p.lacks_primary_key() {
            return report.fail(2, "credentials");
        }
        let response = bounded(
            end,
            state
                .http_client
                .get(format!("{}/v1/models", p.base_url))
                .bearer_auth(&p.api_key)
                .send(),
        )
        .await;
        let Some(Ok(response)) = response else {
            return report.fail(2, "timeout");
        };
        if matches!(response.status().as_u16(), 401 | 403) {
            return report.fail(2, denied);
        }
        if !response.status().is_success() {
            return report.fail(2, "unknown");
        }
        catalog_end = end.min(Instant::now() + Duration::from_secs(4));
        bounded(catalog_end, response.json::<serde_json::Value>())
            .await
            .and_then(Result::ok)
            .and_then(|body| body["data"].as_array().map(Vec::len))
    };
    let multiplex = if local {
        #[cfg(test)]
        let home = state.gateway.local_cli().map(|(_, home)| home);
        #[cfg(not(test))]
        let home = Some(bots::hermes_home_dir());
        bounded(
            catalog_end,
            tokio::task::spawn_blocking(move || home.map(|h| bots::check_local_multiplex_in(&h))),
        )
        .await
        .and_then(Result::ok)
        .flatten()
    } else {
        None
    };
    report.connected(models, multiplex)
}

// Use the checked node snapshot. Loading config here would initialize missing files and
// potentially trigger another keychain prompt. Reject stale results after a route change.
#[tauri::command]
pub(crate) async fn run_connection_doctor(
    state: State<'_, Arc<AppState>>,
    profile_id: String,
) -> Result<ConnectionDoctorReport, String> {
    let end = Instant::now() + Duration::from_secs(12);
    let profile = {
        let config = bounded(end, state.config.lock()).await.ok_or("timeout")?;
        config
            .profiles
            .iter()
            .find(|p| p.id == profile_id && p.id == config.active_profile)
            .cloned()
            .ok_or("profile")?
    };
    let result = timeout_at(end, probe(&state, &profile, end))
        .await
        .map_err(|_| profile.redact("timeout"))?;
    let config = bounded(end, state.config.lock())
        .await
        .ok_or_else(|| profile.redact("timeout"))?;
    if profile.id != config.active_profile || !config.profiles.contains(&profile) {
        return Err(profile.redact("profile"));
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{config::AppConfig, tunnel::TunnelManager};
    use serde_json::json;
    use std::os::unix::fs::{symlink, PermissionsExt};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    struct Temp(PathBuf);
    impl Temp {
        fn new(tag: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("doctor-{}-{tag}", std::process::id()));
            fs::create_dir(&dir).unwrap();
            Self(dir.canonicalize().unwrap())
        }
    }
    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    fn profile() -> ProfileConfig {
        serde_json::from_value(json!({"id":"test","name":"node","base_url":format!("http://127.0.0.1:{}",crate::test_support::unique_port()),"api_key":"change-me-local-dev"})).unwrap()
    }

    #[test]
    fn aliases_are_bounded_and_never_expand_match_paths_or_links() {
        let tmp = Temp::new("ssh");
        let dir = &tmp.0;
        fs::write(dir.join("config"),"Include extras ../secret symlink *.conf\nHost dev-box * !blocked ?? -x 10.0.0.8\nHostName 10.0.0.8\nUser root\nIdentityFile ~/.ssh/id_ed25519\nProxyCommand invalid\nMatch host other\nInclude hidden\n").unwrap();
        fs::write(dir.join("extras"), "Host gpu-node dev-box\nInclude hidden").unwrap();
        fs::write(dir.join("hidden"), "Host ignored").unwrap();
        symlink(dir.join("hidden"), dir.join("symlink")).unwrap();
        assert_eq!(parse_ssh_host_aliases_in(dir), ["dev-box", "gpu-node"]);
        fs::write(
            dir.join("extras"),
            format!("Host overbudget\n#{}", "x".repeat(65480)),
        )
        .unwrap();
        assert_eq!(parse_ssh_host_aliases_in(dir), ["dev-box"]);
        fs::write(
            dir.join("config"),
            (0..100)
                .map(|i| format!("Host alias-{i}\n"))
                .collect::<String>(),
        )
        .unwrap();
        assert_eq!(parse_ssh_host_aliases_in(dir).len(), 80);
    }

    #[test]
    fn terminal_rejects_ssh_remote_and_unresolved_executable() {
        let mut p = profile();
        let cli = Some(PathBuf::from("/usr/local/bin/hermes"));
        assert!(launch_target(&p, None).is_err());
        assert!(launch_target(&p, Some("relative/hermes".into())).is_err());
        assert_eq!(
            launch_target(&p, cli.clone()).unwrap(),
            cli.clone().unwrap()
        );
        p.ssh_tunnel = Some("ssh dev-box".into());
        assert!(launch_target(&p, cli.clone()).is_err());
        p.ssh_tunnel = None;
        p.base_url = "https://remote.example".into();
        assert!(launch_target(&p, cli).is_err());
        #[cfg(target_os = "macos")]
        assert!(TERMINAL.contains("quoted form of executablePath & \" gateway\""));
    }

    #[tokio::test]
    async fn probe_never_exceeds_a_single_step_or_total_budget() {
        let started = Instant::now();
        let result = bounded(
            started + Duration::from_secs(12),
            std::future::pending::<()>(),
        )
        .await;
        assert!(result.is_none());
        assert!(
            started.elapsed() >= Duration::from_secs(4)
                && started.elapsed() < Duration::from_millis(4500)
        );
        let start = Instant::now();
        assert!(bounded(
            start + Duration::from_millis(10),
            std::future::pending::<()>()
        )
        .await
        .is_none());
        assert!(start.elapsed() < Duration::from_secs(1));
    }

    #[tokio::test]
    async fn read_only_doctor_reports_missing_stopped_auth_and_catalog() {
        let tmp = Temp::new("probe");
        let mut p = profile();
        let mut state = AppState {
            config: tokio::sync::Mutex::new(AppConfig {
                active_profile: "test".into(),
                profiles: vec![p.clone()],
            }),
            config_loader: Arc::new(|| panic!("must not initialize config")),
            gateway: Default::default(),
            http_client: crate::new_http_client(),
            tunnel: tokio::sync::Mutex::new(TunnelManager::with_ssh_program(tmp.0.join("missing"))),
            active_streams: Default::default(),
            capabilities: Default::default(),
        };
        let end = Instant::now() + Duration::from_secs(12);
        let missing = probe(&state, &p, end).await;
        assert_eq!(missing.kind, "local_cli_missing");
        assert_eq!(
            missing.steps.map(|s| s.status),
            ["fail", "fail", "skipped", "skipped"]
        );
        let cli = tmp.0.join("hermes");
        fs::write(&cli,"#!/bin/sh\n[ \"$*\" = '-p default gateway attach --json' ] || exit 1\necho '{\"state\":\"absent\",\"endpoint\":null,\"reason_code\":null}'\nexit 5\n").unwrap();
        fs::set_permissions(&cli, fs::Permissions::from_mode(0o700)).unwrap();
        state.gateway.mock_cli = Some((cli, tmp.0.clone()));
        let stopped = probe(&state, &p, end).await;
        assert_eq!(stopped.kind, "local_gateway_stopped");
        assert_eq!(stopped.recommended_command, Some("hermes gateway"));
        assert_eq!(
            stopped.steps.map(|s| s.status),
            ["warn", "fail", "skipped", "skipped"]
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        p.base_url = format!("http://{}", listener.local_addr().unwrap());
        let api = tokio::spawn(async move {
            for code in [200, 401, 200, 200] {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut buffer = [0; 2048];
                let _ = socket.read(&mut buffer).await.unwrap();
                assert!(
                    buffer.starts_with(b"GET /health ") || buffer.starts_with(b"GET /v1/models ")
                );
                let body = r#"{"data":[{"id":"secret-model"}]}"#;
                let _=socket.write_all(format!("HTTP/1.1 {code} X\r\ncontent-length: {}\r\nConnection: close\r\n\r\n{body}",body.len()).as_bytes()).await;
            }
        });
        let auth = probe(&state, &p, end).await;
        assert_eq!(auth.kind, "placeholder_api_key");
        assert!(auth.recommended_command.is_none());
        assert_eq!(
            auth.steps.map(|s| s.status),
            ["pass", "pass", "fail", "skipped"]
        );
        p.api_key = "secret-value".into();
        let healthy = probe(&state, &p, end).await;
        assert!(healthy.multiplex_missing);
        assert_eq!(healthy.model_count, Some(1));
        assert!(!serde_json::to_string(&healthy).unwrap().contains("secret"));
        assert_eq!(
            healthy.steps.map(|s| s.status),
            ["pass", "pass", "pass", "warn"]
        );
        assert!(!tmp.0.join("config.yaml").exists());
        assert!(state.capabilities.lock().await.is_empty());
        api.await.unwrap();
        assert!(bounded(
            Instant::now() + Duration::from_millis(5),
            std::future::pending::<()>()
        )
        .await
        .is_none());
    }
}
