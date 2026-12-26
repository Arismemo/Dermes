//! SSH 端口转发子进程的守护与本地转发端口的探活。
use std::time::Duration;
use tokio::net::TcpStream;
use tokio::process::{Child, Command};
use url::Url;

/// 单次端口探测的超时
const PROBE_TIMEOUT: Duration = Duration::from_millis(200);
/// 最多探测 30 次、每次间隔 150ms，端口就绪的等待上限约 4.5s
const PROBE_ATTEMPTS: usize = 30;
const PROBE_INTERVAL: Duration = Duration::from_millis(150);

/// 附加给 ssh 的稳定性参数。ssh 要求选项排在目标主机之前，所以必须放在用户填的参数前面。
const SSH_STABILITY_ARGS: [&str; 8] = [
    "-o",
    "ExitOnForwardFailure=yes",
    "-o",
    "ServerAliveInterval=15",
    "-o",
    "ServerAliveCountMax=3",
    "-o",
    "BatchMode=yes",
];

pub struct TunnelManager {
    current_profile_id: Option<String>,
    child: Option<Child>,
}

impl Default for TunnelManager {
    fn default() -> Self {
        Self::new()
    }
}

impl TunnelManager {
    pub fn new() -> Self {
        Self {
            current_profile_id: None,
            child: None,
        }
    }

    pub async fn stop(&mut self) {
        if let Some(mut child) = self.child.take() {
            let _ = child.kill().await;
            let _ = child.wait().await;
        }
        self.current_profile_id = None;
    }

    /// 确保 `profile_id` 对应的隧道在跑；没有配置 `ssh_cmd_opt` 的节点直连，顺手收掉旧隧道。
    pub async fn ensure_tunnel(
        &mut self,
        profile_id: &str,
        ssh_cmd_opt: Option<&str>,
        base_url: &str,
    ) -> Result<(), String> {
        let ssh_cmd = match ssh_cmd_opt.map(str::trim) {
            Some(cmd) if !cmd.is_empty() => cmd,
            _ => {
                self.stop().await;
                return Ok(());
            }
        };

        // 同一节点的隧道进程还活着就不重复拉起
        if self.current_profile_id.as_deref() == Some(profile_id) {
            if let Some(Ok(None)) = self.child.as_mut().map(Child::try_wait) {
                return Ok(());
            }
        }

        self.stop().await;

        let child = spawn_ssh(ssh_cmd)?;
        self.child = Some(child);
        self.current_profile_id = Some(profile_id.to_string());

        let (host, port) = local_endpoint(base_url);
        if let Err(msg) = self.wait_port_ready(&host, port, PROBE_ATTEMPTS).await {
            self.stop().await;
            return Err(msg);
        }
        Ok(())
    }

    async fn wait_port_ready(
        &mut self,
        host: &str,
        port: u16,
        attempts: usize,
    ) -> Result<(), String> {
        for _ in 0..attempts {
            if let Some(child) = self.child.as_mut() {
                match child.try_wait() {
                    Ok(None) => {}
                    Ok(Some(_)) => {
                        return Err("SSH 隧道进程异常退出，请检查密钥或端口占用".to_string());
                    }
                    Err(e) => return Err(format!("无法获取 SSH 隧道进程状态: {}", e)),
                }
            }
            if let Ok(Ok(_stream)) =
                tokio::time::timeout(PROBE_TIMEOUT, TcpStream::connect((host, port))).await
            {
                return Ok(());
            }
            tokio::time::sleep(PROBE_INTERVAL).await;
        }
        Err("SSH 隧道端口等待超时 (4.5s)".to_string())
    }
}

/// 解析 `ssh_cmd`：首词是 `ssh` 时跳过，其余参数原样交给 ssh。
fn ssh_args(ssh_cmd: &str) -> Vec<&str> {
    let mut tokens = ssh_cmd.split_whitespace();
    match tokens.next() {
        Some("ssh") => SSH_STABILITY_ARGS.iter().copied().chain(tokens).collect(),
        first => first
            .into_iter()
            .chain(SSH_STABILITY_ARGS.iter().copied())
            .chain(tokens)
            .collect(),
    }
}

fn spawn_ssh(ssh_cmd: &str) -> Result<Child, String> {
    Command::new("ssh")
        .args(ssh_args(ssh_cmd))
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("无法启动 SSH 隧道进程: {}", e))
}

/// 取 `base_url` 的 host 与 port 作为本地转发端口的探测地址；解析不了时按本机 8642 兜底。
fn local_endpoint(base_url: &str) -> (String, u16) {
    match Url::parse(base_url) {
        Ok(url) => {
            // IPv6 字面量去掉方括号才能直接传给 TcpStream::connect
            let host = match url.host() {
                Some(url::Host::Domain(d)) => d.to_string(),
                Some(url::Host::Ipv4(a)) => a.to_string(),
                Some(url::Host::Ipv6(a)) => a.to_string(),
                None => "127.0.0.1".to_string(),
            };
            let port = url.port_or_known_default().unwrap_or(8642);
            (host, port)
        }
        Err(_) => ("127.0.0.1".to_string(), 8642),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ffi::OsString;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::Mutex;
    use tokio::net::TcpListener;

    // 改 PATH 的测试必须串行跑
    static PATH_LOCK: Mutex<()> = Mutex::new(());
    static SEQ: AtomicU64 = AtomicU64::new(0);

    struct TempDir(PathBuf);

    impl TempDir {
        fn new(tag: &str) -> Self {
            let path = std::env::temp_dir().join(format!(
                "hermes-lite-tunnel-{tag}-{}-{}",
                std::process::id(),
                SEQ.fetch_add(1, Ordering::Relaxed)
            ));
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }

        /// 在临时目录里放一个假的 ssh，被调用时只执行 body
        fn with_fake_ssh(&self, body: &str) -> PathBuf {
            let dir = self.0.join("bin");
            std::fs::create_dir_all(&dir).unwrap();
            let script = dir.join("ssh");
            std::fs::write(&script, format!("#!/bin/sh\n{body}\n")).unwrap();
            let mut perms = std::fs::metadata(&script).unwrap().permissions();
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                perms.set_mode(0o755);
            }
            std::fs::set_permissions(&script, perms).unwrap();
            dir
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// 临时改写 PATH，离开作用域时恢复
    struct PathOverride(Option<OsString>);

    impl PathOverride {
        fn apply(new_path: OsString) -> Self {
            let old = std::env::var_os("PATH");
            std::env::set_var("PATH", new_path);
            Self(old)
        }

        /// 把目录插到 PATH 最前面，用来顶替真实的 ssh
        fn prepend(dir: &Path) -> Self {
            let mut parts = vec![dir.to_path_buf().into_os_string()];
            if let Some(old) = std::env::var_os("PATH") {
                parts.extend(std::env::split_paths(&old).map(Into::into));
            }
            Self::apply(std::env::join_paths(parts).unwrap())
        }

        /// PATH 里只留这个目录
        fn only(dir: &Path) -> Self {
            Self::apply(dir.to_path_buf().into_os_string())
        }
    }

    impl Drop for PathOverride {
        fn drop(&mut self) {
            match &self.0 {
                Some(old) => std::env::set_var("PATH", old),
                None => std::env::remove_var("PATH"),
            }
        }
    }

    fn lock_path() -> std::sync::MutexGuard<'static, ()> {
        PATH_LOCK.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// 先占后放，拿到一个当前空闲的端口号
    async fn free_port() -> u16 {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        listener.local_addr().unwrap().port()
    }

    fn pid_of(child: &Child) -> u32 {
        child.id().expect("运行中的子进程应有 pid")
    }

    fn process_exists(pid: u32) -> bool {
        Path::new("/bin/kill").exists()
            && std::process::Command::new("/bin/kill")
                .args(["-0", &pid.to_string()])
                .status()
                .map(|s| s.success())
                .unwrap_or(false)
    }

    fn ssh_cmd(port: u16) -> String {
        format!("ssh -N -L {port}:127.0.0.1:8642 user@remote-host")
    }

    #[test]
    fn ssh_args_put_stability_options_before_user_args() {
        // 带 ssh 前缀
        let args = ssh_args("ssh -N -L 18642:127.0.0.1:8642 user@remote-host");
        assert_eq!(args[0], "-o");
        assert_eq!(args[1], "ExitOnForwardFailure=yes");
        assert_eq!(
            args[2..8],
            [
                "-o",
                "ServerAliveInterval=15",
                "-o",
                "ServerAliveCountMax=3",
                "-o",
                "BatchMode=yes",
            ]
        );
        assert_eq!(args[8..], ["-N", "-L", "18642:127.0.0.1:8642", "user@remote-host"]);

        // 不带 ssh 前缀时稳定性参数插在用户参数前面，目标主机仍在最后
        let args = ssh_args("  -N   -L 18642:127.0.0.1:8642 user@remote-host ");
        assert_eq!(args.len(), 12);
        assert_eq!(args[0], "-N");
        assert_eq!(
            args[1..9],
            [
                "-o",
                "ExitOnForwardFailure=yes",
                "-o",
                "ServerAliveInterval=15",
                "-o",
                "ServerAliveCountMax=3",
                "-o",
                "BatchMode=yes",
            ]
        );
        assert_eq!(args[9..], ["-L", "18642:127.0.0.1:8642", "user@remote-host"]);

        // 只有 ssh 一个词：只剩稳定性参数，交给 ssh 后因缺少目标主机退出
        assert_eq!(ssh_args("ssh"), SSH_STABILITY_ARGS.to_vec());
        assert_eq!(ssh_args("   "), SSH_STABILITY_ARGS.to_vec());
    }

    #[test]
    fn local_endpoint_follows_base_url() {
        assert_eq!(
            local_endpoint("http://127.0.0.1:18642"),
            ("127.0.0.1".to_string(), 18642)
        );
        assert_eq!(
            local_endpoint("http://127.0.0.1:8642/v1"),
            ("127.0.0.1".to_string(), 8642)
        );
        assert_eq!(
            local_endpoint("http://localhost"),
            ("localhost".to_string(), 80)
        );
        assert_eq!(
            local_endpoint("https://hermes.example.com"),
            ("hermes.example.com".to_string(), 443)
        );
        assert_eq!(local_endpoint("http://[::1]:18642"), ("::1".to_string(), 18642));
        assert_eq!(local_endpoint("not a url"), ("127.0.0.1".to_string(), 8642));
    }

    #[tokio::test]
    async fn profile_without_tunnel_stops_existing_process() {
        let dir = TempDir::new("no-tunnel");
        let bin = dir.with_fake_ssh("exec sleep 120");
        let port = free_port().await;
        // 占住端口，模拟转发已经可用
        let _listener = TcpListener::bind(("127.0.0.1", port)).await.unwrap();
        let base_url = format!("http://127.0.0.1:{port}");
        let _guard = lock_path();
        let _path = PathOverride::prepend(&bin);

        let mut manager = TunnelManager::new();
        manager
            .ensure_tunnel("remote", Some(&ssh_cmd(port)), &base_url)
            .await
            .unwrap();
        assert!(manager.child.is_some());

        // 切到没配隧道的节点：不报错，旧隧道被收掉
        manager.ensure_tunnel("local", None, &base_url).await.unwrap();
        assert!(manager.child.is_none());
        assert_eq!(manager.current_profile_id, None);

        manager
            .ensure_tunnel("remote", Some(&ssh_cmd(port)), &base_url)
            .await
            .unwrap();
        assert!(manager.child.is_some());
        // 只剩空白的 ssh_tunnel 等同于没配
        manager.ensure_tunnel("local", Some("   "), &base_url).await.unwrap();
        assert!(manager.child.is_none());
    }

    #[tokio::test]
    async fn tunnel_is_ready_once_port_opens_and_same_profile_is_reused() {
        let dir = TempDir::new("ready");
        let bin = dir.with_fake_ssh("exec sleep 120");
        let port = free_port().await;
        let base_url = format!("http://127.0.0.1:{port}");
        // 转发端口要过一会儿才打开，模拟 ssh 握手耗时；打开后一直占着
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(400)).await;
            loop {
                match TcpListener::bind(("127.0.0.1", port)).await {
                    Ok(listener) => {
                        // 一直占着端口，任务随测试运行时一起结束
                        std::future::pending::<()>().await;
                        drop(listener);
                    }
                    Err(_) => tokio::time::sleep(Duration::from_millis(20)).await,
                }
            }
        });
        let _guard = lock_path();
        let _path = PathOverride::prepend(&bin);

        let started = std::time::Instant::now();
        let mut manager = TunnelManager::new();
        manager
            .ensure_tunnel("remote", Some(&ssh_cmd(port)), &base_url)
            .await
            .unwrap();
        assert!(started.elapsed() >= Duration::from_millis(400), "端口打开前不应判定就绪");
        let pid = pid_of(manager.child.as_ref().unwrap());
        assert_eq!(manager.current_profile_id.as_deref(), Some("remote"));
        assert!(process_exists(pid));

        // 同一节点再次确认不会重新拉起进程
        manager
            .ensure_tunnel("remote", Some(&ssh_cmd(port)), &base_url)
            .await
            .unwrap();
        assert_eq!(pid_of(manager.child.as_ref().unwrap()), pid);

        // 换节点则拉起新进程
        manager
            .ensure_tunnel("other", Some(&ssh_cmd(port)), &base_url)
            .await
            .unwrap();
        assert_eq!(manager.current_profile_id.as_deref(), Some("other"));
        assert_ne!(pid_of(manager.child.as_ref().unwrap()), pid);
        assert!(!process_exists(pid), "旧节点的隧道进程应已被结束");
        let second_pid = pid_of(manager.child.as_ref().unwrap());

        manager.stop().await;
        assert!(manager.child.is_none());
        assert_eq!(manager.current_profile_id, None);
        assert!(!process_exists(second_pid), "stop 之后隧道进程应已被结束");
    }

    #[tokio::test]
    async fn early_exit_of_ssh_reports_failure_and_clears_state() {
        let dir = TempDir::new("early-exit");
        let bin = dir.with_fake_ssh("exit 255");
        let closed_port = free_port().await;
        let _guard = lock_path();
        let _path = PathOverride::prepend(&bin);

        let mut manager = TunnelManager::new();
        let started = std::time::Instant::now();
        let err = manager
            .ensure_tunnel("remote", Some(&ssh_cmd(closed_port)), &format!("http://127.0.0.1:{closed_port}"))
            .await
            .unwrap_err();
        assert_eq!(err, "SSH 隧道进程异常退出，请检查密钥或端口占用");
        assert!(manager.child.is_none());
        assert_eq!(manager.current_profile_id, None);
        assert!(started.elapsed() < Duration::from_secs(2), "进程退出后应立即返回而不是等满探测窗口");
    }

    #[tokio::test]
    async fn port_never_opened_times_out() {
        let dir = TempDir::new("timeout");
        let bin = dir.with_fake_ssh("exec sleep 120");
        let closed_port = free_port().await;
        let _guard = lock_path();
        let _path = PathOverride::prepend(&bin);

        let mut manager = TunnelManager::new();
        manager.child = Some(spawn_ssh(&ssh_cmd(closed_port)).unwrap());
        manager.current_profile_id = Some("remote".to_string());
        let pid = pid_of(manager.child.as_ref().unwrap());

        // 端口始终没人监听；缩短探测次数以免测试等满 4.5s
        let err = manager
            .wait_port_ready("127.0.0.1", closed_port, 3)
            .await
            .unwrap_err();
        assert!(err.contains("超时"), "{err}");

        manager.stop().await;
        assert!(!process_exists(pid));
    }

    #[tokio::test]
    async fn missing_ssh_binary_reports_spawn_error() {
        let dir = TempDir::new("no-ssh");
        let empty = dir.0.join("empty-bin");
        std::fs::create_dir_all(&empty).unwrap();
        let _guard = lock_path();
        let _path = PathOverride::only(&empty);

        let mut manager = TunnelManager::new();
        let err = manager
            .ensure_tunnel("remote", Some(&ssh_cmd(18642)), "http://127.0.0.1:18642")
            .await
            .unwrap_err();
        assert!(err.contains("无法启动 SSH 隧道进程"), "{err}");
        assert!(manager.child.is_none());
    }
}
