//! SSH 端口转发子进程的守护与本地转发端口的探活。
use std::io;
use std::net::SocketAddr;
use std::pin::Pin;
use std::process::Stdio;
use std::task::{Context, Poll};
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use std::path::{Path, PathBuf};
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

type TunnelTarget = (String, String, (String, u16));
pub type TunnelLease = std::sync::Arc<()>;

pub struct TunnelManager {
    target: Option<TunnelTarget>,
    lease: TunnelLease,
    current_profile_id: Option<String>,
    child: Option<Child>,
    /// ssh 可执行文件。默认只给名字，交给子进程的 PATH 查找。
    ssh_program: PathBuf,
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
            target: None,
            lease: Default::default(),
            child: None,
            ssh_program: PathBuf::from("ssh"),
        }
    }

    /// 指定 ssh 可执行文件的路径。测试用它换成假 ssh，保证永远不会跑到真实的 ssh。
    #[cfg(test)]
    pub(crate) fn with_ssh_program(ssh_program: impl Into<PathBuf>) -> Self {
        Self {
            ssh_program: ssh_program.into(),
            ..Self::new()
        }
    }

    pub async fn stop(&mut self) {
        if let Some(mut child) = self.child.take() {
            let _ = child.kill().await;
            let _ = child.wait().await;
        }
        self.current_profile_id = None;
    }

    /// 该节点的转发进程是否还活着。只查看，不会拉起。
    pub(crate) fn is_running(&mut self, profile_id: &str) -> bool {
        self.current_profile_id.as_deref() == Some(profile_id)
            && matches!(self.child.as_mut().map(Child::try_wait), Some(Ok(None)))
    }

    // Diagnostics may borrow an existing matching forward, never start or replace one.
    pub(crate) fn existing_lease(&mut self, profile: &crate::config::ProfileConfig) -> Option<TunnelLease> {
        let expected = (profile.id.clone(), profile.ssh_tunnel.as_deref()?.trim().to_owned(), local_endpoint(&profile.base_url));
        (self.target.as_ref() == Some(&expected) && self.is_running(&profile.id)).then(|| self.lease.clone())
    }

    /// 活跃流及其控制请求共享租约，避免另一节点在同一转发端口接收旧轮次的请求。
    pub async fn acquire(
        &mut self,
        profile: &crate::config::ProfileConfig,
    ) -> Result<TunnelLease, String> {
        let cmd = profile.ssh_tunnel.as_deref().unwrap_or_default().trim();
        let target = (
            profile.id.clone(),
            cmd.to_owned(),
            local_endpoint(&profile.base_url),
        );
        if self.target.as_ref() != Some(&target) {
            if std::sync::Arc::strong_count(&self.lease) > 1 {
                // 直连不占用 SSH，且不应清理正在使用的转发进程。
                if cmd.is_empty()
                    && self
                        .target
                        .as_ref()
                        .is_some_and(|(_, old, addr)| old.is_empty() || addr.1 != target.2 .1)
                {
                    return Ok(self.lease.clone());
                }
                return Err("已有请求正在使用当前连接，请在结束后切换 SSH 隧道".into());
            }
            self.stop().await;
            self.target = Some(target);
        }
        self.ensure_tunnel(&profile.id, Some(cmd), &profile.base_url)
            .await?;
        Ok(self.lease.clone())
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
        if self.is_running(profile_id) {
            return Ok(());
        }

        self.stop().await;

        let child = spawn_ssh(&self.ssh_program, ssh_cmd)?;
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

/// 解析 `ssh_cmd`：支持单双引号包裹路径，自动将 `~/` 展开为真实家目录，并将稳定性参数置于目标主机之前。
/// 没有 shell 参与，引号和 `~` 都得在这里自己处理。
fn parse_ssh_args(ssh_cmd: &str) -> Vec<String> {
    let mut raw_tokens = Vec::new();
    let mut current = String::new();
    let mut in_single = false;
    let mut in_double = false;

    for ch in ssh_cmd.chars() {
        match ch {
            '\'' if !in_double => in_single = !in_single,
            '"' if !in_single => in_double = !in_double,
            c if c.is_whitespace() && !in_single && !in_double => {
                if !current.is_empty() {
                    raw_tokens.push(std::mem::take(&mut current));
                }
            }
            c => current.push(c),
        }
    }
    if !current.is_empty() {
        raw_tokens.push(current);
    }

    let home = dirs::home_dir().unwrap_or_else(|| std::path::PathBuf::from("."));
    let expand_tilde = |tok: String| -> String {
        if let Some(rest) = tok.strip_prefix("~/") {
            home.join(rest).to_string_lossy().to_string()
        } else if tok == "~" {
            home.to_string_lossy().to_string()
        } else {
            tok
        }
    };

    let mut iter = raw_tokens.into_iter().map(expand_tilde);
    let mut out: Vec<String> = SSH_STABILITY_ARGS.iter().map(|s| (*s).to_string()).collect();

    match iter.next() {
        Some(first) if first == "ssh" => {
            out.extend(iter);
        }
        Some(first) => {
            // 用户省略了开头的 "ssh"，保留稳定性选项在最前，再接全部用户参数
            out.push(first);
            out.extend(iter);
        }
        None => {}
    }
    out
}

/// 同一 SSH 目标的远端 CLI 和独占 WS 端口转发。不能把 API 的 -N/-L、后台运行、
/// 终端分配或用户命令带入这两次调用。无法可靠拆出唯一目标时拒绝。
#[derive(Clone)]
pub(crate) struct GatewaySsh {
    program: PathBuf,
    options: Vec<String>,
    host: String,
}

impl TunnelManager {
    pub(crate) fn gateway_ssh(&self, command: &str) -> Result<GatewaySsh, &'static str> {
        const INVALID: &str = "无法确认网关 SSH 参数或目标主机";
        let mut args = parse_ssh_args(command);
        let host = args.pop().ok_or(INVALID)?;
        if args.len() < SSH_STABILITY_ARGS.len()
            || host.starts_with('-')
            || host.is_empty()
            || host.contains(char::is_whitespace)
            || host.contains(char::is_control)
        {
            return Err(INVALID);
        }
        let mut options = args.drain(..SSH_STABILITY_ARGS.len()).collect::<Vec<_>>();
        let mut args = args.into_iter();
        while let Some(arg) = args.next() {
            if matches!(
                arg.as_str(),
                "-N" | "-n" | "-T" | "-f" | "-NT" | "-TN" | "-fN" | "-Nf"
            ) {
                continue;
            }
            if matches!(arg.as_str(), "-4" | "-6" | "-C" | "-q" | "-A" | "-a") {
                options.push(arg);
                continue;
            }
            let arg = arg
                .strip_prefix("-NL")
                .map(|rest| format!("-L{rest}"))
                .unwrap_or(arg);
            let flag = arg.get(..2).ok_or(INVALID)?;
            let value = if arg.len() == 2 {
                args.next().ok_or(INVALID)?
            } else {
                arg[2..].to_string()
            };
            if value.starts_with('-') || value.contains(char::is_control) {
                return Err(INVALID);
            }
            match flag {
                "-L" | "-R" | "-D" => continue,
                "-i" | "-J" | "-F" | "-l" | "-p" | "-b" | "-S" => {}
                "-o" => {
                    let key = value
                        .trim_start()
                        .split(['=', ' '])
                        .next()
                        .unwrap_or_default()
                        .to_ascii_lowercase();
                    if matches!(
                        key.as_str(),
                        "remotecommand"
                            | "localcommand"
                            | "sessiontype"
                            | "forkafterauthentication"
                            | "requesttty"
                            | "stdinnull"
                            | "hostname"
                            | "permitlocalcommand"
                    ) {
                        return Err(INVALID);
                    }
                }
                _ => return Err(INVALID),
            }
            options.extend([flag.to_string(), value]);
        }
        Ok(GatewaySsh {
            program: self.ssh_program.clone(),
            options,
            host,
        })
    }
}

impl GatewaySsh {
    fn command(&self) -> Command {
        let mut command = Command::new(&self.program);
        command
            .args([
                "-T",
                "-o",
                "ClearAllForwardings=yes",
                "-o",
                "PermitLocalCommand=no",
            ])
            .args(&self.options)
            .env("PATH", enriched_child_path())
            .kill_on_drop(true)
            .stderr(Stdio::null());
        command
    }

    pub(crate) fn remote(&self, script: &str) -> Command {
        let mut command = self.command();
        command.arg(&self.host).arg(script).stdin(Stdio::null());
        command
    }

    /// OpenSSH -W 直接将 stdio 转发到已核验的远端回环地址。无需抢占本地端口，
    /// 票据不经过 argv，也不会误送给一个恰好正在监听的其他本地进程。
    pub(crate) fn forward(&self, target: SocketAddr) -> io::Result<GatewayPipe> {
        if !target.ip().is_loopback() || target.port() == 0 {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let mut child = self
            .command()
            .arg("-W")
            .arg(target.to_string())
            .arg(&self.host)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()?;
        Ok(GatewayPipe {
            input: child.stdin.take().unwrap(),
            output: child.stdout.take().unwrap(),
            _child: child,
        })
    }
}

pub(crate) struct GatewayPipe {
    input: tokio::process::ChildStdin,
    output: tokio::process::ChildStdout,
    _child: Child,
}

impl AsyncRead for GatewayPipe {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        Pin::new(&mut self.output).poll_read(cx, buf)
    }
}

impl AsyncWrite for GatewayPipe {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        Pin::new(&mut self.input).poll_write(cx, buf)
    }
    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.input).poll_flush(cx)
    }
    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.input).poll_shutdown(cx)
    }
}

/// 从 Finder 启动的 .app 里 PATH 通常没有 /opt/homebrew/bin 和 /usr/local/bin，
/// ssh 会用继承到的 PATH 执行 ssh_config 里的 ProxyCommand 等外部命令，所以先把常用目录补进去。
fn enriched_child_path() -> String {
    let existing_path = std::env::var("PATH").unwrap_or_default();
    format!("/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:{existing_path}")
}

/// 启动隧道子进程。`program` 通常是 `"ssh"`：改过子进程的 PATH 之后，这个相对名字按子进程的 PATH 查找，
/// 所以 Homebrew 装的 ssh 会优先于系统自带的。
fn spawn_ssh(program: &Path, ssh_cmd: &str) -> Result<Child, String> {
    Command::new(program)
        .args(parse_ssh_args(ssh_cmd))
        .env("PATH", enriched_child_path())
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
    use std::sync::atomic::{AtomicU64, Ordering};
    use tokio::net::TcpListener;

    static SEQ: AtomicU64 = AtomicU64::new(0);

    struct TempDir(PathBuf);

    impl TempDir {
        fn new(tag: &str) -> Self {
            let path = std::env::temp_dir().join(format!(
                "dermes-tunnel-{tag}-{}-{}",
                std::process::id(),
                SEQ.fetch_add(1, Ordering::Relaxed)
            ));
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }

        /// 在临时目录里放一个假的 ssh，被调用时只执行 body，返回它的绝对路径。
        /// 测试一律通过 `TunnelManager::with_ssh_program` 用绝对路径启动它，
        /// 不改进程的 PATH：子进程的 PATH 被改写后 `"ssh"` 这个名字按新 PATH 查找，
        /// 靠 PATH 顶替的话反而会跑到系统真实的 ssh 上。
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
            script
        }

        /// 一个空目录里不存在的 ssh 路径
        fn with_missing_ssh(&self) -> PathBuf {
            let dir = self.0.join("empty-bin");
            std::fs::create_dir_all(&dir).unwrap();
            dir.join("ssh")
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// 给一个本次测试运行内互不相同的端口号，不事先绑定探测。
    /// 实测同一个端口刚 drop 监听就立刻再绑定会偶发 EADDRINUSE，所以端口只分配、不复用。
    fn free_port() -> u16 {
        crate::test_support::unique_port()
    }

    fn pid_of(child: &Child) -> u32 {
        child.id().expect("运行中的子进程应有 pid")
    }

    fn process_exists(pid: u32) -> bool {
        Path::new("/bin/kill").exists()
            && std::process::Command::new("/bin/kill")
                .args(["-0", &pid.to_string()])
                .stderr(std::process::Stdio::null())
                .status()
                .map(|s| s.success())
                .unwrap_or(false)
    }

    fn ssh_cmd(port: u16) -> String {
        format!("ssh -N -L {port}:127.0.0.1:8642 user@remote-host")
    }

    fn stability_args() -> [String; 8] {
        SSH_STABILITY_ARGS.iter().map(|s| s.to_string()).collect::<Vec<_>>().try_into().unwrap()
    }

    #[test]
    fn parse_ssh_args_put_stability_options_before_user_args() {
        // 带 ssh 前缀
        let args = parse_ssh_args("ssh -N -L 18642:127.0.0.1:8642 user@remote-host");
        assert_eq!(&args[..8], &stability_args().to_vec());
        assert_eq!(args[8..], ["-N", "-L", "18642:127.0.0.1:8642", "user@remote-host"]);

        // 不带 ssh 前缀时稳定性参数同样在最前，用户参数原样跟在后面，目标主机仍在最后
        let args = parse_ssh_args("  -N   -L 18642:127.0.0.1:8642 user@remote-host ");
        assert_eq!(args.len(), 12);
        assert_eq!(&args[..8], &stability_args().to_vec());
        assert_eq!(args[8..], ["-N", "-L", "18642:127.0.0.1:8642", "user@remote-host"]);

        // 只有 ssh 一个词：只剩稳定性参数，交给 ssh 后因缺少目标主机退出
        assert_eq!(parse_ssh_args("ssh"), stability_args());
        assert_eq!(parse_ssh_args("   "), stability_args());
    }

    #[test]
    fn parse_ssh_args_keeps_quoted_arguments_whole() {
        let args = parse_ssh_args(
            "ssh -i \"/Users/me/keys/my key\" -o 'UserKnownHostsFile=/Users/me/known hosts' user@remote-host",
        );
        assert_eq!(args[8..], [
            "-i",
            "/Users/me/keys/my key",
            "-o",
            "UserKnownHostsFile=/Users/me/known hosts",
            "user@remote-host",
        ]);

        // 双引号里的单引号、单引号里的双引号都按字面保留
        let args = parse_ssh_args("ssh -o \"ProxyCommand='nc %h %p'\" host");
        assert_eq!(args[8..], ["-o", "ProxyCommand='nc %h %p'", "host"]);
        let args = parse_ssh_args("ssh -o 'ProxyCommand=\"nc %h %p\"' host");
        assert_eq!(args[8..], ["-o", "ProxyCommand=\"nc %h %p\"", "host"]);

        // 引号没闭合时不丢字符，一直读到结尾
        let args = parse_ssh_args("ssh -o \"unclosed value host");
        assert_eq!(args[8..], ["-o", "unclosed value host"]);

        // 中间字符（含中文、emoji）不能因为按字节切分而损坏
        let args = parse_ssh_args("ssh -o \"说明=🚀 标识\" host");
        assert_eq!(args[8..], ["-o", "说明=🚀 标识", "host"]);
    }

    #[test]
    fn parse_ssh_args_expands_tilde_to_home_dir() {
        let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
        let home_text = home.to_string_lossy().to_string();

        let args = parse_ssh_args("ssh -i ~/.ssh/id_dev25519 -o UserKnownHostsFile=~ user@remote-host");
        assert_eq!(args[8..], [
            "-i".to_string(),
            format!("{}/.ssh/id_dev25519", home_text),
            "-o".to_string(),
            // 只有整个参数是 ~ 才展开；=~ 这种结尾不动
            "UserKnownHostsFile=~".to_string(),
            "user@remote-host".to_string(),
        ]);

        // 不是开头的 ~ 不展开；用户名和主机名里的 ~ 也不是家目录
        let args = parse_ssh_args("ssh -o Marker=a~b -l ~user 'host~name'");
        assert_eq!(args[8..], ["-o", "Marker=a~b", "-l", "~user", "host~name"]);

        // 单独一个 ~ 展开为家目录
        let args = parse_ssh_args("~");
        assert_eq!(args[8..], [home_text]);
    }

    #[tokio::test]
    async fn ssh_child_gets_expanded_args_and_homebrew_dirs_on_path() {
        let dir = TempDir::new("child-env");
        let out = dir.0.join("child-env.txt");
        // 假 ssh 把自己的 PATH 和收到的参数写进文件
        let fake_ssh = dir.with_fake_ssh(&format!(
            "printf '%s\\n' \"$PATH\" \"$@\" > '{}'",
            out.display()
        ));
        let parent_path = std::env::var("PATH").unwrap();

        let mut child = spawn_ssh(&fake_ssh, "ssh -i \"~/keys/my key\" user@remote-host").unwrap();
        assert!(child.wait().await.unwrap().success());

        let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
        let lines: Vec<String> = std::fs::read_to_string(&out)
            .unwrap()
            .lines()
            .map(str::to_string)
            .collect();
        // 第一行是子进程的 PATH：常用目录补在最前，父进程原有的 PATH 原样跟在后面。
        // Finder 启动的 .app 里 PATH 缺这些目录，ssh_config 里的 ProxyCommand 之类会因此找不到命令
        assert_eq!(lines[0], format!("/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:{parent_path}"));
        // 其余行是参数：稳定性参数在前，引号路径保持完整，~/ 已展开
        assert_eq!(lines[1..9], stability_args());
        assert_eq!(lines[9..], [
            "-i".to_string(),
            home.join("keys/my key").to_string_lossy().to_string(),
            "user@remote-host".to_string(),
        ]);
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
        let fake_ssh = dir.with_fake_ssh("exec sleep 120");
        let port = free_port();
        // 占住端口，模拟转发已经可用
        let _listener = TcpListener::bind(("127.0.0.1", port)).await.unwrap();
        let base_url = format!("http://127.0.0.1:{port}");

        let mut manager = TunnelManager::with_ssh_program(fake_ssh);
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
        let fake_ssh = dir.with_fake_ssh("exec sleep 120");
        let port = free_port();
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

        let started = std::time::Instant::now();
        let mut manager = TunnelManager::with_ssh_program(fake_ssh);
        manager
            .ensure_tunnel("remote", Some(&ssh_cmd(port)), &base_url)
            .await
            .unwrap();
        assert!(
            started.elapsed() >= Duration::from_millis(400),
            "端口 {port} 打开前不应判定就绪（耗时 {:?}）",
            started.elapsed()
        );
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
        let fake_ssh = dir.with_fake_ssh("exit 255");
        let closed_port = free_port();

        let mut manager = TunnelManager::with_ssh_program(fake_ssh);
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
        let fake_ssh = dir.with_fake_ssh("exec sleep 120");
        let closed_port = free_port();

        let mut manager = TunnelManager::with_ssh_program(fake_ssh.clone());
        manager.child = Some(spawn_ssh(&fake_ssh, &ssh_cmd(closed_port)).unwrap());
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

        let mut manager = TunnelManager::with_ssh_program(dir.with_missing_ssh());
        let err = manager
            .ensure_tunnel("remote", Some(&ssh_cmd(18642)), "http://127.0.0.1:18642")
            .await
            .unwrap_err();
        assert!(err.contains("无法启动 SSH 隧道进程"), "{err}");
        assert!(manager.child.is_none());
    }
}
