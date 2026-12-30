//! 节点连不上时的只读诊断。只探测、只归类：不启动常驻进程，不改配置，也不把密钥、
//! 隧道命令或服务端原文带到前端。
use serde::Serialize;
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;
use tauri::State;

use crate::config::ProfileConfig;
use crate::hermes::{self, NodeFailure};
use crate::native_gateway::{ConnectError, GatewayPool};
use crate::transport::TransportMode;
use crate::{active_profile, bots, AppState};

/// 首次运行写进 config.toml 的占位密钥
const PLACEHOLDER_KEY: &str = "change-me-local-dev";
const START_GATEWAY: &str = "hermes gateway";
const SSH_PROBE_TIMEOUT: Duration = Duration::from_secs(6);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum NodeDiagnosticKind {
    PlaceholderApiKey,
    LocalCliMissing,
    LocalGatewayStopped,
    SshTunnelFailed,
    AuthRejected,
    /// 归不进上面任何一类，或者这次探测已经通了
    Unknown,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NodeDiagnosis {
    kind: NodeDiagnosticKind,
    /// 建议用户自己在终端里运行的命令，只会是固定文本
    #[serde(skip_serializing_if = "Option::is_none")]
    command: Option<&'static str>,
}

impl From<NodeDiagnosticKind> for NodeDiagnosis {
    fn from(kind: NodeDiagnosticKind) -> Self {
        let command = (kind == NodeDiagnosticKind::LocalGatewayStopped).then_some(START_GATEWAY);
        Self { kind, command }
    }
}

#[tauri::command]
pub(crate) async fn diagnose_active_node(
    profile_id: String,
    state: State<'_, Arc<AppState>>,
) -> Result<NodeDiagnosis, String> {
    let profile = active_profile(&state).await?;
    if profile.id != profile_id {
        return Err("节点已切换，请重新检测".into());
    }
    Ok(diagnose(&state, &profile).await.into())
}

/// 按 `TransportRouter` 决议引擎的同一顺序再探一遍：先网关，网关不存在才看 API。
async fn diagnose(state: &AppState, profile: &ProfileConfig) -> NodeDiagnosticKind {
    use NodeDiagnosticKind::*;
    let local = bots::is_direct_local_profile(profile);
    let ssh = profile.ssh_tunnel.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let mode = profile.transport_mode();

    if mode == TransportMode::Gateway || mode == TransportMode::Auto && (local || ssh.is_some()) {
        // 一次性的连接池，探完就断开，不影响正式连接的缓存
        match GatewayPool::default().get(state, profile, "default").await {
            Ok(_) => return Unknown,
            Err(ConnectError::Absent) if mode == TransportMode::Auto => {}
            Err(ConnectError::Absent) if local => return local_gateway_down(state),
            Err(ConnectError::Absent) => return Unknown,
            Err(error) if error.is_denied() => return AuthRejected,
            Err(_) => {
                return match ssh {
                    Some(command) if !ssh_login_works(state, command).await => SshTunnelFailed,
                    _ => Unknown,
                }
            }
        }
    }

    // 探活失败时隧道已被收掉。这里只看它在不在，不重新拉起
    if ssh.is_some() && !state.tunnel.lock().await.is_running(&profile.id) {
        return SshTunnelFailed;
    }
    // 密钥在钥匙串里却拿不到：说"密钥不对"会误导，直接显示连接错误里的原因
    if profile.credential_error().is_some() {
        return Unknown;
    }
    match hermes::probe_node(&state.http_client, profile).await {
        Err((NodeFailure::AuthRejected, _)) if profile.lacks_primary_key() => Unknown,
        Err((NodeFailure::AuthRejected, _)) if profile.api_key.trim() == PLACEHOLDER_KEY => {
            PlaceholderApiKey
        }
        Err((NodeFailure::AuthRejected, _)) => AuthRejected,
        Err((NodeFailure::Unreachable, _)) if local => local_gateway_down(state),
        _ => Unknown,
    }
}

fn local_gateway_down(state: &AppState) -> NodeDiagnosticKind {
    match state.gateway.local_cli() {
        Some(_) => NodeDiagnosticKind::LocalGatewayStopped,
        None => NodeDiagnosticKind::LocalCliMissing,
    }
}

/// 不带端口转发地登录一次就退出，用来区分是 SSH 本身不通，还是远端的网关有问题。
async fn ssh_login_works(state: &AppState, command: &str) -> bool {
    let Ok(ssh) = state.tunnel.lock().await.gateway_ssh(command) else {
        return false;
    };
    let mut login = ssh.remote("exit 0");
    let status = tokio::time::timeout(SSH_PROBE_TIMEOUT, login.stdout(Stdio::null()).status()).await;
    matches!(status, Ok(Ok(status)) if status.success())
}

#[cfg(test)]
mod tests {
    use super::NodeDiagnosticKind::*;
    use super::*;
    use crate::config::AppConfig;
    use crate::tunnel::TunnelManager;
    use serde_json::{json, to_value};
    use std::fs;
    use std::os::unix::fs::PermissionsExt;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicU64, Ordering};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    const TUNNEL: &str = "ssh -N -L 18642:127.0.0.1:8642 secret-user@secret-host";
    const MODES: [Option<&str>; 3] = [None, Some("gateway"), Some("api")];

    struct Fixture {
        dir: PathBuf,
        state: AppState,
        profile: ProfileConfig,
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.dir);
        }
    }

    fn script(path: &Path, body: &str) {
        fs::write(path, format!("#!/bin/sh\n{body}\n")).unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
    }

    impl Fixture {
        /// 没有 hermes CLI、没有 ssh、端口也没人监听的本机节点
        fn new() -> Self {
            static SEQ: AtomicU64 = AtomicU64::new(0);
            let dir = std::env::temp_dir().join(format!(
                "dermes-diagnose-{}-{}",
                std::process::id(),
                SEQ.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir(&dir).unwrap();
            let dir = dir.canonicalize().unwrap();
            let state = AppState {
                config: tokio::sync::Mutex::new(AppConfig { active_profile: "node".into(), profiles: vec![] }),
                config_loader: Arc::new(|| panic!("不能读取用户配置")),
                http_client: crate::new_http_client(),
                gateway: Default::default(),
                tunnel: tokio::sync::Mutex::new(TunnelManager::with_ssh_program(dir.join("ssh"))),
                active_streams: Default::default(),
                capabilities: Default::default(),
            };
            let profile = ProfileConfig {
                id: "node".into(),
                name: "Mock".into(),
                base_url: format!("http://127.0.0.1:{}", crate::test_support::unique_port()),
                api_key: "secret-key".into(),
                provider: None,
                reasoning_effort: None,
                reasoning_models: vec![], custom_models: vec![],
                bot_keys: Default::default(),
                credential_store: None, keychain_bots: vec![], credential_state: Default::default(),
                model: "mock".into(),
                ssh_tunnel: None,
                transport: None,
            };
            Self { dir, state, profile }
        }

        /// 假的 hermes CLI，每次调用把参数记进 `calls`
        fn cli(&mut self, body: &str) {
            let path = self.dir.join("hermes");
            script(&path, &format!("echo \"$*\" >> '{}'\n{body}", self.dir.join("calls").display()));
            self.state.gateway.mock_cli = Some((path, self.dir.clone()));
        }

        fn ssh(&mut self, body: &str) {
            let log = self.dir.join("ssh-calls");
            script(&self.dir.join("ssh"), &format!("echo call >> '{}'\n{body}", log.display()));
            self.profile.ssh_tunnel = Some(TUNNEL.into());
        }

        fn log(&self, name: &str) -> String {
            fs::read_to_string(self.dir.join(name)).unwrap_or_default()
        }

        /// 本机端口上的假 API。`/health` 与其余路径各回一个固定状态码
        async fn api(&mut self, health: u16, other: u16) {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            self.profile.base_url = format!("http://{}", listener.local_addr().unwrap());
            tokio::spawn(async move {
                while let Ok((mut socket, _)) = listener.accept().await {
                    let mut buf = [0u8; 4096];
                    let n = socket.read(&mut buf).await.unwrap_or(0);
                    let status = if buf[..n].starts_with(b"GET /health ") { health } else { other };
                    let body = "secret-body";
                    let _ = socket
                        .write_all(format!("HTTP/1.1 {status} X\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len()).as_bytes())
                        .await;
                }
            });
        }

        async fn kind(&mut self, mode: Option<&str>) -> NodeDiagnosticKind {
            self.profile.transport = mode.map(str::to_owned);
            diagnose(&self.state, &self.profile).await
        }
    }

    const ABSENT: &str = r#"echo '{"state":"absent","endpoint":null,"reason_code":null}'; exit 5"#;

    #[tokio::test]
    async fn rejected_key_is_told_apart_from_the_untouched_placeholder() {
        for (health, models) in [(200, 401), (200, 403), (401, 200)] {
            let mut f = Fixture::new();
            f.api(health, models).await;
            assert_eq!(f.kind(None).await, AuthRejected);
            f.profile.api_key = format!(" {PLACEHOLDER_KEY} ");
            assert_eq!(f.kind(None).await, PlaceholderApiKey);
            f.profile.api_key.clear();
            assert_eq!(f.kind(Some("api")).await, AuthRejected);
        }
    }

    #[tokio::test]
    async fn keychain_problems_are_not_reported_as_a_wrong_key() {
        use crate::config::CredentialIssue;
        for issue in [CredentialIssue::Denied("没有授权".into()), CredentialIssue::Missing { primary: true, bots: vec![] }] {
            let mut f = Fixture::new();
            f.api(200, 401).await;
            f.profile.api_key.clear();
            f.profile.credential_state.issue = issue;
            assert_eq!(f.kind(Some("api")).await, Unknown);
        }
    }

    #[tokio::test]
    async fn missing_cli_wins_over_the_placeholder_key_when_nothing_listens() {
        let mut f = Fixture::new();
        f.profile.api_key = PLACEHOLDER_KEY.into();
        for mode in MODES {
            assert_eq!(f.kind(mode).await, LocalCliMissing, "{mode:?}");
        }
    }

    #[tokio::test]
    async fn installed_cli_without_a_gateway_suggests_the_command_but_never_runs_it() {
        let mut f = Fixture::new();
        f.cli(ABSENT);
        for mode in MODES {
            assert_eq!(f.kind(mode).await, LocalGatewayStopped, "{mode:?}");
        }
        let attach = "-p default gateway attach --json\n";
        assert_eq!(f.log("calls"), attach.repeat(2), "API 模式不该调用 CLI");
    }

    #[tokio::test]
    async fn gateway_that_refuses_a_ticket_is_an_auth_problem() {
        let mut f = Fixture::new();
        f.cli(r#"echo '{"state":"inaccessible","reason_code":"ticket_unavailable"}'; exit 7"#);
        assert_eq!(f.kind(None).await, AuthRejected);
        assert_eq!(f.kind(Some("gateway")).await, AuthRejected);
    }

    #[tokio::test]
    async fn failed_ssh_is_reported_without_starting_a_tunnel() {
        let mut f = Fixture::new();
        f.ssh("exit 255");
        assert_eq!(f.kind(None).await, SshTunnelFailed);
        assert_eq!(f.kind(Some("gateway")).await, SshTunnelFailed);
        let before = f.log("ssh-calls");
        // API 模式的隧道由探活负责拉起，诊断只看它在不在
        assert_eq!(f.kind(Some("api")).await, SshTunnelFailed);
        assert_eq!(f.log("ssh-calls"), before);
        assert!(!f.state.tunnel.lock().await.is_running("node"));
    }

    #[tokio::test]
    async fn working_ssh_login_is_not_blamed_for_a_remote_gateway_problem() {
        let mut f = Fixture::new();
        // 登录探测成功，取票脚本失败
        f.ssh("for last; do :; done\n[ \"$last\" = 'exit 0' ]");
        assert_eq!(f.kind(None).await, Unknown);
        // 远端没装 hermes：对本机用户没有可以照抄的命令
        f.ssh("printf 'no-hermes\\n'; exit 127");
        assert_eq!(f.kind(Some("gateway")).await, Unknown);
    }

    #[tokio::test]
    async fn live_tunnel_lets_the_remote_answer_decide() {
        let mut f = Fixture::new();
        f.ssh("exec sleep 120");
        f.api(200, 401).await;
        let url = f.profile.base_url.clone();
        f.state.tunnel.lock().await.ensure_tunnel("node", Some(TUNNEL), &url).await.unwrap();
        assert_eq!(f.kind(Some("api")).await, AuthRejected);
        f.state.tunnel.lock().await.stop().await;
        assert_eq!(f.kind(Some("api")).await, SshTunnelFailed);
    }

    #[tokio::test]
    async fn everything_else_stays_neutral() {
        let mut f = Fixture::new();
        f.api(500, 500).await;
        assert_eq!(f.kind(None).await, Unknown);
        // 诊断时已经恢复
        f.api(200, 200).await;
        assert_eq!(f.kind(None).await, Unknown);
        // 远端 HTTP 节点连不上，不能当成本机网关没启动
        f.profile.base_url = "http://dermes.invalid:8642".into();
        for mode in MODES {
            assert_eq!(f.kind(mode).await, Unknown, "{mode:?}");
        }
    }

    #[test]
    fn payload_holds_a_kind_and_at_most_a_fixed_command() {
        for (kind, expected) in [
            (PlaceholderApiKey, json!({"kind": "placeholder_api_key"})),
            (LocalCliMissing, json!({"kind": "local_cli_missing"})),
            (LocalGatewayStopped, json!({"kind": "local_gateway_stopped", "command": "hermes gateway"})),
            (SshTunnelFailed, json!({"kind": "ssh_tunnel_failed"})),
            (AuthRejected, json!({"kind": "auth_rejected"})),
            (Unknown, json!({"kind": "unknown"})),
        ] {
            assert_eq!(to_value(NodeDiagnosis::from(kind)).unwrap(), expected);
        }
    }
}
