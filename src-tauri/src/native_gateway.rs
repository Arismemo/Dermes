//! Hermes 1.1.1 原生网关。连接只能由该分身的一次性 attach 签发。
//! 票据和 CLI 输出只在拨号期间存在，不参与日志、错误、池键或重连。
mod business;
pub(crate) mod context;
pub(crate) mod rollback;
mod routines;
mod turn;
pub(crate) mod subagents;

use crate::bots;
use crate::config::ProfileConfig;
use crate::tunnel::GatewaySsh;
use crate::AppState;
pub(crate) use business::{LoadedSessionDetail, PausedUnknown, SessionFailure};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex, OnceLock, Weak};
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpStream;
use tokio::process::Command;
use tokio::sync::{mpsc, oneshot, watch, Mutex as AsyncMutex};
use tokio::time::{sleep, timeout, Instant};
use tokio_tungstenite::tungstenite::{client::IntoClientRequest, http::HeaderValue, Message};
use tokio_tungstenite::{client_async_tls, MaybeTlsStream, WebSocketStream};

const PROTOCOL: &str = "hermes-gateway-v1";
const IDENTITY: &str = "无法确认网关分身或实例身份，已拒绝连接";
const INVALID: &str = "网关 attach 返回了无效票据或端点";
const DENIED: &str = "网关拒绝授权或未能签发分身票据";
const CLOSED: &str = "网关连接已断开，执行结果可能未知，未自动重发";
const RPC_TIMEOUT: Duration = Duration::from_secs(10);
const PING_INTERVAL: Duration = Duration::from_secs(20);
const IDLE: Duration = Duration::from_secs(300);

#[derive(Debug, PartialEq)]
pub(crate) enum ConnectError {
    Absent,
    Refused(&'static str),
}

impl ConnectError {
    /// 网关在，但不给授权或票据
    pub(crate) fn is_denied(&self) -> bool {
        matches!(self, Refused(DENIED))
    }

    pub(crate) fn message(self) -> String {
        match self {
            Self::Absent => "未找到 Hermes CLI 或共享网关未运行",
            Self::Refused(message) => message,
        }
        .into()
    }
}

use ConnectError::{Absent, Refused};

/// 所有节点共享退出信号，包含已被配置替换、但仍有活动轮次持有的旧连接。
type ChangeSink = Arc<dyn Fn(Value) + Send + Sync>;
pub(crate) struct GatewayRuntime {
    pub(crate) changes: OnceLock<ChangeSink>,
    exit: watch::Sender<bool>,
    pub(crate) turns: tokio::sync::RwLock<()>,
    #[cfg(test)]
    pub(crate) mock_cli: Option<(PathBuf, PathBuf)>,
}

impl Default for GatewayRuntime {
    fn default() -> Self {
        Self {
            changes: OnceLock::new(),
            exit: watch::channel(false).0,
            turns: Default::default(),
            #[cfg(test)]
            mock_cli: None,
        }
    }
}

impl GatewayRuntime {
    pub(crate) async fn shutdown(&self) {
        self.exit.send_replace(true);
        self.exit.closed().await;
    }

    pub(crate) fn local_cli(&self) -> Option<(PathBuf, PathBuf)> {
        #[cfg(test)]
        {
            self.mock_cli.clone()
        }
        #[cfg(not(test))]
        {
            Some((bots::resolve_hermes_cli()?, bots::hermes_home_dir()))
        }
    }
}

#[derive(Deserialize)]
struct Endpoint {
    profile_id: String,
    instance_id: String,
    api_origin: String,
    runtime_protocol: u64,
}

#[derive(Deserialize)]
struct Ticket {
    endpoint: Endpoint,
    protocol: String,
    protocols: [String; 2],
    ticket: String,
    url: String,
}

impl Ticket {
    fn validate(&self, expected: &str) -> Result<SocketAddr, ConnectError> {
        let endpoint = &self.endpoint;
        if endpoint.profile_id != expected || endpoint.instance_id.trim().is_empty() {
            return Err(Refused(IDENTITY));
        }
        if self.protocol != PROTOCOL
            || endpoint.runtime_protocol != 1
            || self.protocols[0] != PROTOCOL
            || self.ticket.is_empty()
            || !self
                .ticket
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
            || self.protocols[1] != format!("hermes-gateway-ticket.{}", self.ticket)
        {
            return Err(Refused(INVALID));
        }
        let origin = &endpoint.api_origin;
        let target: SocketAddr = origin
            .strip_prefix("http://")
            .or_else(|| origin.strip_prefix("https://"))
            .and_then(|s| s.parse().ok())
            .ok_or(Refused(INVALID))?;
        if !target.ip().is_loopback()
            || target.port() == 0
            || self.url != format!("ws{}/api/ws", &origin[4..])
        {
            return Err(Refused(INVALID));
        }
        Ok(target)
    }
}

// 与 hermes_cli.profiles.resolve_profile_env 的布局一致。目录别名不能把一个
// 分身变成另一个分身，无法独立确定映射时拒绝，不从票据反推根目录。
fn local_target(home: &Path, bot: &str) -> Result<(PathBuf, String), ConnectError> {
    let mut root = home;
    if root
        .parent()
        .and_then(Path::file_name)
        .is_some_and(|p| p == "profiles")
    {
        root = root
            .parent()
            .and_then(Path::parent)
            .ok_or(Refused(IDENTITY))?;
    }
    if !root.is_absolute()
        || root
            .components()
            .any(|c| c == std::path::Component::ParentDir)
    {
        return Err(Refused(IDENTITY));
    }
    let root = root.canonicalize().map_err(|_| Refused(IDENTITY))?;
    let target = bots::bot_dir_in(&root, bot).map_err(|_| Refused(IDENTITY))?;
    if !target.is_dir() || target.canonicalize().ok().as_ref() != Some(&target) {
        return Err(Refused(IDENTITY));
    }
    Ok((root, target.to_str().ok_or(Refused(IDENTITY))?.into()))
}

// 远端只读确定帐号的物理根目录。唯一插值 bot 已通过 ASCII 白名单。
// 显式 -p default 避免跟随 active_profile。tickets --serve 的 interactive
// 是整机授权，故 SSH 同样使用按分身签发的 attach。
fn remote_attach(bot: &str) -> String {
    format!(
        r#"root=${{HERMES_HOME:-"$HOME/.hermes"}}
case "$root" in /*) ;; *) exit 1 ;; esac
case "$root" in */profiles/*) if [ "${{root%/*}}" = "${{root%/profiles/*}}/profiles" ]; then root=${{root%/profiles/*}}; fi ;; esac
export PATH="$PATH:$HOME/.local/bin:$root/hermes-agent/venv/bin:$root/hermes-agent/.venv/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
command -v hermes >/dev/null 2>&1 || {{ printf 'no-hermes\n'; exit 127; }}
root=$(CDPATH= cd -P "$root" && pwd -P) || exit 1
target="$root"
if [ '{bot}' != default ]; then target="$root/profiles/{bot}"; fi
[ "$(CDPATH= cd -P "$target" && pwd -P)" = "$target" ] || exit 1
printf '%s\n' "$root"
export HERMES_HOME="$root"
exec hermes -p {bot} gateway attach --json"#
    )
}

async fn mint_ticket(
    runtime: &GatewayRuntime,
    ssh: Option<&GatewaySsh>,
    bot: &str,
) -> Result<(Ticket, SocketAddr), ConnectError> {
    if bots::validate_bot_id(bot).as_deref().ok() != Some(bot) {
        return Err(Refused(IDENTITY));
    }
    let (mut cmd, expected) = if let Some(ssh) = ssh {
        (ssh.remote(&remote_attach(bot)), None)
    } else {
        let (cli, home) = runtime.local_cli().ok_or(Absent)?;
        let (root, expected) = local_target(&home, bot)?;
        let mut cmd = Command::new(cli);
        cmd.env("HERMES_HOME", root)
            .args(["-p", bot, "gateway", "attach", "--json"]);
        (cmd, Some(expected))
    };
    let output = timeout(
        Duration::from_secs(6),
        cmd.kill_on_drop(true)
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output(),
    )
    .await
    .map_err(|_| Refused("获取网关票据超时"))?
    .map_err(|_| Refused("无法执行网关 attach"))?;
    let (expected, bytes) = match expected {
        Some(path) => (path, output.stdout.as_slice()),
        None => {
            if output.status.code() == Some(127) && output.stdout == b"no-hermes\n" {
                return Err(Absent);
            }
            let mut lines = output.stdout.splitn(2, |b| *b == b'\n');
            let root = std::str::from_utf8(lines.next().unwrap_or_default())
                .map_err(|_| Refused(IDENTITY))?;
            if !root.starts_with('/')
                || root.contains(char::is_control)
                || root[1..].split('/').any(|c| matches!(c, "" | "." | ".."))
            {
                return Err(Refused(IDENTITY));
            }
            let path = bots::bot_dir_in(Path::new(root), bot).map_err(|_| Refused(IDENTITY))?;
            (
                path.to_str().ok_or(Refused(IDENTITY))?.into(),
                lines.next().ok_or(Refused(DENIED))?,
            )
        }
    };
    let receipt: Value = serde_json::from_slice(bytes).map_err(|_| Refused(INVALID))?;
    if !output.status.success() {
        // 唯一允许 auto 转 API 的发现结果。授权失败、未知错误、隧道异常都不能降级。
        if output.status.code() == Some(5)
            && receipt["state"] == "absent"
            && receipt.get("reason_code") == Some(&Value::Null)
            && receipt.get("endpoint") == Some(&Value::Null)
            && receipt.get("error").is_none()
            && receipt.get("ticket").is_none()
            && receipt.get("protocols").is_none()
        {
            return Err(Absent);
        }
        return Err(Refused(DENIED));
    }
    if !(receipt["state"] == "ready" && receipt["reason_code"].is_null()
        || receipt["state"] == "draining" && receipt["reason_code"] == "restart_wait")
    {
        return Err(Refused(DENIED));
    }
    let ticket: Ticket = serde_json::from_value(receipt).map_err(|_| Refused(INVALID))?;
    let target = ticket.validate(&expected)?;
    Ok((ticket, target))
}

trait Wire: AsyncRead + AsyncWrite + Send + Unpin {}
impl<T: AsyncRead + AsyncWrite + Send + Unpin> Wire for T {}
type Socket = WebSocketStream<MaybeTlsStream<Box<dyn Wire>>>;

async fn dial(
    ticket: Ticket,
    target: SocketAddr,
    ssh: Option<GatewaySsh>,
) -> Result<(Socket, Endpoint), ConnectError> {
    let mut request = ticket
        .url
        .into_client_request()
        .map_err(|_| Refused(INVALID))?;
    request.headers_mut().remove("Origin");
    let mut protocols =
        HeaderValue::from_str(&ticket.protocols.join(", ")).map_err(|_| Refused(INVALID))?;
    protocols.set_sensitive(true);
    request
        .headers_mut()
        .insert("Sec-WebSocket-Protocol", protocols);
    let stream: Box<dyn Wire> = match ssh {
        Some(ssh) => Box::new(
            ssh.forward(target)
                .map_err(|_| Refused("无法建立网关 SSH 转发"))?,
        ),
        None => {
            let stream = TcpStream::connect(target)
                .await
                .map_err(|_| Refused("无法连接本机网关"))?;
            let _ = stream.set_nodelay(true);
            Box::new(stream)
        }
    };
    let (mut socket, response) = client_async_tls(request, stream).await.map_err(|e| {
        use tokio_tungstenite::tungstenite::Error;
        match e {
            Error::Http(r) if matches!(r.status().as_u16(), 401 | 403) => Refused(DENIED),
            _ => Refused("网关 WebSocket 握手失败"),
        }
    })?;
    let mut selected = response.headers().get_all("Sec-WebSocket-Protocol").iter();
    if response.status() != 101
        || selected.next().is_none_or(|h| h != PROTOCOL)
        || selected.next().is_some()
    {
        return Err(Refused("网关未协商 hermes-gateway-v1"));
    }
    let invalid = Refused("网关未发送有效的 gateway.ready");
    let Some(Ok(Message::Text(text))) = socket.next().await else {
        return Err(invalid);
    };
    let ready: Value = serde_json::from_str(&text).map_err(|_| Refused(INVALID))?;
    let payload = &ready["params"]["payload"];
    if ready["jsonrpc"] != "2.0"
        || ready.get("id").is_some()
        || ready["method"] != "event"
        || ready["params"]["type"] != "gateway.ready"
        || payload["session_authority"] != true
        || payload["heartbeat"] != true
        || payload.get("profile_skins").is_some()
    {
        return Err(invalid);
    }
    Ok((socket, ticket.endpoint))
}

#[derive(Debug)]
pub(crate) enum RpcError {
    Disconnected,
    Timeout,
    Refused {
        code: i64,
        message: String,
        data: Option<Value>,
    },
}

type Reply = Result<Value, RpcError>;

#[derive(Default)]
struct Dispatch {
    recent_changes: std::collections::VecDeque<String>,
    next: u64,
    closed: bool,
    calls: HashMap<u64, oneshot::Sender<Reply>>,
    sessions: HashMap<String, mpsc::Sender<Value>>,
    // 业务 request_id 只在当前会话内使用。回复必须保留原 RPC id 的 JSON 类型。
    approvals: HashMap<(String, String), Value>,
}

struct Pending<'a>(&'a GatewayConnection, u64);

impl Drop for Pending<'_> {
    fn drop(&mut self) {
        self.0.dispatch.lock().unwrap().calls.remove(&self.1);
    }
}

pub(crate) struct Subscription {
    connection: Arc<GatewayConnection>,
    session: String,
    pub(crate) events: mpsc::Receiver<Value>,
}

impl Drop for Subscription {
    fn drop(&mut self) {
        *self.connection.last_used.lock().unwrap() = Instant::now();
        let mut state = self.connection.dispatch.lock().unwrap();
        state.sessions.remove(&self.session);
        state.approvals.retain(|(sid, _), id| {
            if sid != &self.session {
                return true;
            }
            self.connection.reject(id);
            false
        });
    }
}

pub(crate) struct GatewayConnection {
    outbound: mpsc::Sender<(u64, Message)>,
    urgent: mpsc::Sender<Message>,
    dispatch: Mutex<Dispatch>,
    review: Mutex<rollback::Review>,
    stop: watch::Sender<bool>,
    pub(crate) runtime_meta: OnceLock<Value>,
    pub(crate) capabilities: OnceLock<Value>,
    changes: OnceLock<(String, watch::Sender<u64>)>,
    last_used: Mutex<Instant>,
}

impl GatewayConnection {
    fn live(&self) -> bool {
        let stopped = *self.stop.borrow();
        !stopped && !self.dispatch.lock().unwrap().closed
    }

    pub(crate) async fn ping(&self) -> bool {
        let ok = matches!(self.call("gateway.ping", json!({})).await, Ok(r) if r["ok"] == true);
        if !ok {
            self.stop.send_replace(true);
        }
        ok
    }

    fn disconnect(&self) {
        let mut state = self.dispatch.lock().unwrap();
        state.closed = true;
        *self.review.lock().unwrap() = Default::default();
        state.calls.clear();
        state.sessions.clear();
        state.approvals.clear();
    }

    pub(crate) async fn call(&self, method: &str, params: Value) -> Reply {
        let (tx, rx) = oneshot::channel();
        let id = {
            let mut state = self.dispatch.lock().unwrap();
            if state.closed {
                return Err(RpcError::Disconnected);
            }
            state.next += 1;
            let id = state.next;
            state.calls.insert(id, tx);
            id
        };
        // 取消等待或超时也要注销。每次只进当前连接的发送队列一次。
        let _pending = Pending(self, id);
        let request = json!({"jsonrpc":"2.0","id":id,"method":method,"params":params});
        // 压缩包含一次服务端模型推理，普通控制 RPC 的十秒期限不适用。
        let deadline = if method == "session.mutate" && params["operation"] == "compress" {
            Duration::from_secs(300)
        } else {
            RPC_TIMEOUT
        };
        timeout(deadline, async {
            self.outbound
                .send((id, Message::text(request.to_string())))
                .await
                .map_err(|_| RpcError::Disconnected)?;
            rx.await.unwrap_or(Err(RpcError::Disconnected))
        })
        .await
        .unwrap_or(Err(RpcError::Timeout))
    }

    pub(crate) fn subscribe(self: &Arc<Self>, session: &str) -> Result<Subscription, &'static str> {
        let mut state = self.dispatch.lock().unwrap();
        if state.closed {
            return Err(CLOSED);
        }
        if session.trim().is_empty() || state.sessions.contains_key(session) {
            return Err("会话为空或已有订阅");
        }
        let (tx, events) = mpsc::channel(4096);
        state.sessions.insert(session.into(), tx);
        Ok(Subscription {
            connection: self.clone(),
            session: session.into(),
            events,
        })
    }

    fn respond(&self, response: Value) -> Result<(), &'static str> {
        self.urgent
            .try_send(Message::text(response.to_string()))
            .map_err(|_| {
                self.stop.send_replace(true);
                CLOSED
            })
    }

    fn reject(&self, id: &Value) {
        let _ = self.respond(json!({"jsonrpc":"2.0","id":id,
            "error":{"code":-32601,"message":"Method not found"}}));
    }

    fn reject_approval(&self, session: &str, id: &Value) {
        self.dispatch
            .lock()
            .unwrap()
            .approvals
            .retain(|(sid, _), raw| sid != session || raw != id);
        self.reject(id);
    }

    pub(crate) fn answer(
        &self,
        session: &str,
        request: &str,
        choice: &str,
    ) -> Result<(), &'static str> {
        if !matches!(choice, "once" | "session" | "always" | "deny") {
            return Err("无效的审批决定");
        }
        let mut state = self.dispatch.lock().unwrap();
        let id = state
            .approvals
            .remove(&(session.into(), request.into()))
            .ok_or("审批已失效")?;
        self.respond(json!({"jsonrpc":"2.0","id":id,"result":{"choice":choice}}))
    }

    // A bounded watch channel coalesces bursts, including a final change during the delay.
    // The slot belongs to the configuration snapshot. Never emit from a replaced connection.
    fn watch_changes(self: &Arc<Self>, slot: Weak<Slot>, profile: String, bot: String, emit: ChangeSink) {
        use std::sync::atomic::{AtomicU64, Ordering};
        static NEXT: AtomicU64 = AtomicU64::new(1);
        let generation = NEXT.fetch_add(1, Ordering::Relaxed);
        let (tx, mut rx) = watch::channel(0u64);
        if self.changes.set((bot.clone(), tx)).is_err() { return; }
        let connection = Arc::downgrade(self);
        tokio::spawn(async move {
            let mut before = 0;
            while rx.changed().await.is_ok() {
                sleep(Duration::from_millis(300)).await;
                let bits = *rx.borrow_and_update();
                let Some(owner) = slot.upgrade() else { break };
                let current = owner.lock().await;
                let Some(conn) = current.as_ref() else { break };
                if !Weak::ptr_eq(&connection, &Arc::downgrade(conn)) || !conn.live() { break; }
                emit(json!({"profileId":profile,"botId":bot,"generation":generation,
                    "cron": bits >> 32 != before >> 32, "sessions": bits as u32 != before as u32}));
                before = bits;
            }
        });
    }

    fn receive(&self, frame: Value) {
        let mut state = self.dispatch.lock().unwrap();
        let params = frame.get("params").unwrap_or(&frame);
        let session = params["session_id"].as_str().unwrap_or_default();
        let id = frame.get("id").filter(|id| !id.is_null());
        if session.is_empty() && id.is_none() {
            let kind = params["type"].as_str().or_else(|| frame["method"].as_str());
            if matches!(kind, Some("cron.changed" | "sessions.changed")) {
                if let Some((bot, changes)) = self.changes.get() {
                    let payload = params.get("payload").unwrap_or(params);
                    if let Some(profiles) = payload["profiles"].as_array() {
                        if !profiles.is_empty() && !profiles.iter().any(|v| v.as_str() == Some(bot)) {
                            return;
                        }
                    }
                    if let Some(id) = payload["broadcast_id"].as_str().filter(|id| !id.is_empty() && id.len() <= 128) {
                        let key = format!("{}:{id}", kind.unwrap_or_default());
                        if state.recent_changes.contains(&key) { return; }
                        if state.recent_changes.len() >= 64 { state.recent_changes.pop_front(); }
                        state.recent_changes.push_back(key);
                    }
                    let delta = if kind == Some("cron.changed") { 1 << 32 } else { 1 };
                    changes.send_modify(|v| *v = v.wrapping_add(delta));
                }
                return;
            }
        }
        match (id, frame["method"].as_str()) {
            (Some(id), None) => {
                if let Some(tx) = id.as_u64().and_then(|id| state.calls.remove(&id)) {
                    let error = &frame["error"];
                    let reply = if !error.is_null() {
                        Err(RpcError::Refused {
                            code: error["code"].as_i64().unwrap_or(-32000),
                            message: error["message"].as_str().unwrap_or("RPC 错误").into(),
                            data: error.get("data").cloned(),
                        })
                    } else if let Some(result) = frame.get("result") {
                        Ok(result.clone())
                    } else {
                        Err(RpcError::Disconnected)
                    };
                    let _ = tx.send(reply);
                }
            }
            (Some(id), Some(method)) => {
                if matches!(method, "approval" | "approval.request") {
                    if let Some(request) = params["request_id"]
                        .as_str()
                        .or_else(|| params["approval_id"].as_str())
                        .filter(|s| !s.is_empty())
                    {
                        let key = (session.to_owned(), request.to_owned());
                        if !state.approvals.contains_key(&key)
                            && state
                                .sessions
                                .get(session)
                                .is_some_and(|tx| tx.try_send(frame.clone()).is_ok())
                        {
                            state.approvals.insert(key, id.clone());
                            return;
                        }
                    }
                }
                // 无监听器的审批也必须当场结束，不能悬挂、更不能自动批准。
                self.reject(id);
            }
            (None, _) => {
                if params["type"] == "request.cancel" {
                    state
                        .approvals
                        .retain(|(sid, _), id| sid != session || *id != params["payload"]["id"]);
                }
                if let Some(tx) = state.sessions.get(session) {
                    if tx.try_send(frame.clone()).is_err() {
                        // 不能因一个消费者堵住所有 RPC，也不能静默截断该流。
                        self.stop.send_replace(true);
                    }
                }
            }
        }
    }

    fn start(
        socket: Socket,
        mut exit: watch::Receiver<bool>,
        ping_interval: Duration,
    ) -> Arc<Self> {
        let (outbound, mut normal) = mpsc::channel(128);
        let (urgent, mut replies) = mpsc::channel(128);
        let (stop, mut stopped) = watch::channel(false);
        let connection = Arc::new(Self {
            outbound,
            urgent,
            stop,
            dispatch: Mutex::new(Dispatch::default()),
            review: Default::default(),
            runtime_meta: OnceLock::new(),
            capabilities: OnceLock::new(),
            changes: OnceLock::new(),
            last_used: Mutex::new(Instant::now()),
        });
        // 只保留弱引用。配置切换后最后一个使用者离开时，即使没有新帧也能退出。
        let weak = Arc::downgrade(&connection);
        tokio::spawn(async move {
            let (mut writer, mut reader) = socket.split();
            let read = async {
                while let Some(Ok(frame)) = reader.next().await {
                    match frame {
                        Message::Text(text) => {
                            let Some(conn) = weak.upgrade() else { break };
                            let Ok(value) = serde_json::from_str(&text) else {
                                break;
                            };
                            conn.receive(value);
                        }
                        Message::Ping(_) | Message::Pong(_) => continue,
                        _ => break,
                    }
                }
            };
            let write = async {
                loop {
                    let frame = tokio::select! {
                        biased;
                        reply = replies.recv() => reply,
                        request = normal.recv() => {
                            let Some((id, frame)) = request else { break };
                            let Some(conn) = weak.upgrade() else { break };
                            if !conn.dispatch.lock().unwrap().calls.contains_key(&id) { continue; }
                            Some(frame)
                        }
                    };
                    let Some(frame) = frame else { break };
                    if writer.send(frame).await.is_err() {
                        break;
                    }
                }
            };
            let heartbeat = async {
                loop {
                    sleep(ping_interval).await;
                    let Some(conn) = weak.upgrade() else { break };
                    if !conn.ping().await {
                        break;
                    }
                }
            };
            tokio::select! {
                _ = read => {},
                _ = write => {},
                _ = heartbeat => {},
                _ = stopped.changed() => {},
                _ = exit.changed() => {},
            }
            if let Some(conn) = weak.upgrade() {
                conn.disconnect();
            }
            let _ = timeout(Duration::from_millis(500), writer.close()).await;
        });
        connection
    }

    async fn handshake(&self, endpoint: Endpoint) -> Result<(), ConnectError> {
        let runtime = self
            .call("runtime.describe", json!({}))
            .await
            .map_err(|_| Refused("网关未能描述运行环境"))?;
        // 多路复用时 attach 的 epoch 是启动分身的，describe 的是目标分身的。
        if runtime["profile_id"] != endpoint.profile_id
            || runtime["instance_id"] != endpoint.instance_id
        {
            return Err(Refused(IDENTITY));
        }
        if !runtime["authority_epoch"]
            .as_u64()
            .is_some_and(|epoch| epoch > 0)
            || !runtime["session_create"]["sources"].is_array()
            || !runtime["session_create"]["parameters"].is_array()
            || !runtime["capabilities"].is_array()
        {
            return Err(Refused("网关未声明会话能力"));
        }
        let caps = self
            .call(
                "client.capabilities",
                json!({
                    "server_requests":true, "client":{"name":"dermes","version":env!("CARGO_PKG_VERSION")}
                }),
            )
            .await
            .map_err(|_| Refused("网关拒绝客户端能力声明"))?;
        if !caps["server_requests"].is_array() {
            return Err(Refused("网关未声明反向请求能力"));
        }
        let _ = self.runtime_meta.set(runtime);
        let _ = self.capabilities.set(caps);
        Ok(())
    }
}

/// 每个配置快照各有一个池。路由只返回固定代次的连接，永远不在 call 内重新取票。
type Slot = AsyncMutex<Option<Arc<GatewayConnection>>>;

#[derive(Default)]
pub(crate) struct GatewayPool {
    slots: Mutex<HashMap<String, Arc<Slot>>>,
}

#[derive(Clone)]
pub(crate) struct NativeGatewayTransport {
    pub(crate) connection: Arc<GatewayConnection>,
    pub(crate) bot: String,
    profile: Arc<ProfileConfig>,
    local_home: Option<PathBuf>,
    pub(crate) local_cli: Option<(PathBuf, PathBuf)>,
    pub(crate) ssh: Option<GatewaySsh>,
    // 只在同一轮及它的控制句柄之间共享。池只缓存连接，不缓存轮次。
    turn: Arc<Mutex<Option<turn::ActiveTurn>>>,
}

impl NativeGatewayTransport {
    // Hermes 1.1.1 managed_turn_text consumes visible text, not api_text.
    // Only frozen, affirmative flags identify this path. Custom provider,
    // missing metadata and zero tools alone do not imply a managed worker.
    pub(crate) fn is_managed_session(info: &Value) -> bool {
        let launch = &info["launch_request"];
        launch["safe_mode"] == true
            || launch["ignore_user_config"] == true
            || launch["source"] == "kanban"
            || info["source"] == "kanban"
    }

    pub(crate) fn check_workspace_input(info: &Value) -> Result<(), String> {
        if Self::is_managed_session(info) {
            return Err("当前托管会话不支持工作区引用，消息未发送。请移除引用或在普通会话中发送，草稿和附件已保留。".into());
        }
        Ok(())
    }

    pub(crate) fn check_implicit_turn_input(
        info: &Value,
        p: &crate::hermes::SendMessagePayload,
    ) -> Result<(), crate::hermes::ApiFailure> {
        if !Self::is_managed_session(info) {
            return Ok(());
        }
        let has_seed = crate::hermes::conversation_history_of(p).is_some();
        let has_skill = p
            .skill_hint
            .as_deref()
            .is_some_and(|s| !s.trim().is_empty());
        let has_cwd_override = p
            .working_dir
            .as_deref()
            .is_some_and(|d| !d.trim().is_empty() && p.session_id.is_some());
        if has_seed || has_skill || has_cwd_override {
            return Err(crate::hermes::ApiFailure {
                message: "当前托管会话不支持附带分支补种历史或临时技能/工作目录上下文，消息未发送以避免静默丢失上下文，原草稿已保留。".into(),
                status: None,
                code: Some("managed_context_unsupported".into()),
            });
        }
        Ok(())
    }

    pub(crate) async fn workspace_cwd(&self, id: &str) -> Result<Option<PathBuf>, String> {
        if self.local_home.is_none() {
            return Err("远端连接不支持安全读取本机工作区".into());
        }
        match self
            .connection
            .call("session.info", json!({"session_id":id}))
            .await
        {
            Ok(info) if info["terminal_backend"] == "local" => {
                Self::check_workspace_input(&info)?;
                Ok(info["cwd"].as_str().map(PathBuf::from))
            }
            Ok(_) => Err("当前会话未确认使用本机终端，无法引用本机文件".into()),
            Err(RpcError::Refused { code: -32601, .. }) => Ok(None),
            Err(_) => Err("无法确认会话工作目录，请重新打开会话".into()),
        }
    }

    pub(crate) async fn workspace_paths(
        &self,
        id: &str,
        root: &Path,
        query: &str,
    ) -> Result<Option<Vec<crate::workspace_refs::WorkspacePathCandidate>>, String> {
        // The authority ignores client cwd. A temporary /cwd override needs
        // the local scanner, never a lookup in the original session directory.
        let cwd = self.workspace_cwd(id).await?;
        if cwd.and_then(|d| d.canonicalize().ok()).as_deref() != Some(root) {
            return Ok(None);
        }
        let word = if query.is_empty() {
            "@./".into()
        } else {
            format!("@{query}")
        };
        let params = json!({"session_id":id,"word":word,"cwd":root});
        match self.connection.call("complete.path", params).await {
            Ok(value) => Ok(Some(crate::workspace_refs::gateway_items(root, &value))),
            Err(RpcError::Refused { code: -32601, .. }) => Ok(None),
            Err(_) => Err("网关路径补全不可用".into()),
        }
    }
}

impl Drop for NativeGatewayTransport {
    fn drop(&mut self) {
        *self.connection.last_used.lock().unwrap() = Instant::now();
    }
}

impl GatewayPool {
    pub(crate) async fn get(
        &self,
        app: &AppState,
        profile: &ProfileConfig,
        bot: &str,
    ) -> Result<NativeGatewayTransport, ConnectError> {
        let mut exit = app.gateway.exit.subscribe();
        if *exit.borrow() {
            return Err(Refused(CLOSED));
        }
        let slot = self
            .slots
            .lock()
            .unwrap()
            .entry(bot.into())
            .or_default()
            .clone();
        let ssh = match profile
            .ssh_tunnel
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            Some(command) => Some(
                app.tunnel
                    .lock()
                    .await
                    .gateway_ssh(command)
                    .map_err(Refused)?,
            ),
            None if bots::is_direct_local_profile(profile) => None,
            None => return Err(Refused("远端网关需要 SSH 连接")),
        };
        let local_cli = if bots::is_direct_local_profile(profile) {
            app.gateway.local_cli()
        } else {
            None
        };
        let bind = |connection| NativeGatewayTransport {
            ssh: ssh.clone(),
            connection,
            bot: bot.into(),
            profile: Arc::new(profile.clone()),
            turn: Default::default(),
            local_home: local_cli.as_ref().map(|(_, home)| home.clone()),
            local_cli: local_cli.clone(),
        };
        let mut current = slot.lock().await;
        if *exit.borrow() {
            return Err(Refused(CLOSED));
        }
        if let Some(conn) = current.as_ref().filter(|c| c.live()) {
            return Ok(bind(conn.clone()));
        }
        *current = None;
        // 同一 bot 的并发调用共享这次握手，其他 bot 的取票和 RPC 不占这把锁。
        let socket_exit = exit.clone();
        let establish = async {
            let (ticket, target) = mint_ticket(&app.gateway, ssh.as_ref(), bot).await?;
            let (socket, endpoint) = timeout(Duration::from_secs(5), dial(ticket, target, ssh.clone()))
                .await
                .map_err(|_| Refused("网关握手超时"))??;
            let connection = GatewayConnection::start(socket, socket_exit, PING_INTERVAL);
            timeout(Duration::from_secs(4), connection.handshake(endpoint))
                .await
                .map_err(|_| Refused("网关能力协商超时"))??;
            Ok(connection)
        };
        let connection = tokio::select! {
            biased;
            _ = exit.changed() => return Err(Refused(CLOSED)),
            result = establish => result?,
        };
        if *exit.borrow() || !connection.live() {
            return Err(Refused(CLOSED));
        }
        *current = Some(connection.clone());
        if let Some(emit) = app.gateway.changes.get() {
            connection.watch_changes(Arc::downgrade(&slot), profile.id.clone(), bot.into(), emit.clone());
        }
        if bot != "default" {
            tokio::spawn(Self::evict(
                Arc::downgrade(&slot),
                Arc::downgrade(&connection),
                IDLE,
            ));
        }
        Ok(bind(connection))
    }

    async fn evict(slot: Weak<Slot>, connection: Weak<GatewayConnection>, idle: Duration) {
        let mut wait = idle;
        loop {
            sleep(wait).await;
            let Some(slot) = slot.upgrade() else { return };
            let mut current = slot.lock().await;
            let Some(conn) = current.as_ref() else { return };
            if !Weak::ptr_eq(&Arc::downgrade(conn), &connection) {
                return;
            }
            let elapsed = conn.last_used.lock().unwrap().elapsed();
            let active = {
                let state = conn.dispatch.lock().unwrap();
                Arc::strong_count(conn) > 1
                    || !state.calls.is_empty()
                    || !state.sessions.is_empty()
                    || !state.approvals.is_empty()
            };
            if !active && elapsed >= idle {
                *current = None;
                return;
            }
            wait = if elapsed < idle {
                idle - elapsed
            } else {
                idle.min(Duration::from_secs(1))
            };
        }
    }
}

#[cfg(test)]
mod tests {
    mod checkpoints;
    mod flow;
    mod routines;
    use super::*;
    use crate::config::AppConfig;
    use crate::transport::{BackendTransport, TransportRouter};
    use crate::tunnel::TunnelManager;
    use std::fs;
    use std::os::unix::fs::PermissionsExt;
    use std::sync::atomic::{AtomicU64, Ordering};
    use tokio::net::TcpListener;
    use tokio_tungstenite::accept_hdr_async;
    use tokio_tungstenite::tungstenite::handshake::server::{ErrorResponse, Request, Response};

    type MockSocket = WebSocketStream<TcpStream>;

    struct Fixture {
        home: PathBuf,
        app: Arc<AppState>,
        profile: ProfileConfig,
        listener: TcpListener,
        used: Mutex<std::collections::HashSet<String>>,
    }

    fn script(path: &Path, body: &str) {
        fs::write(path, format!("#!/bin/sh\nset -eu\n{body}\n")).unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
    }

    impl Fixture {
        async fn new() -> Self {
            static SEQ: AtomicU64 = AtomicU64::new(0);
            let home = std::env::temp_dir().join(format!(
                "dermes-gw-{}-{}",
                std::process::id(),
                SEQ.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir(&home).unwrap();
            let home = home.canonicalize().unwrap();
            fs::create_dir_all(home.join("profiles/coder")).unwrap();
            let cli = home.join("hermes");
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let origin = listener.local_addr().unwrap();
            // 票据每次由独立的模拟 CLI 进程生成，日志只记调用参数。
            script(
                &cli,
                &format!(
                    r#"
[ "$#" = 5 ] && [ "$1" = -p ] && [ "$3 $4 $5" = "gateway attach --json" ] || exit 1
echo "$*" >> "$HERMES_HOME/calls"
profile="$HERMES_HOME"
if [ "$2" != default ]; then profile="$profile/profiles/$2"; fi
if [ -e "$HERMES_HOME/mismatch" ]; then profile="/other/home/profiles/$2"; fi
cat <<JSON
{{"state":"ready","protocol":"hermes-gateway-v1","ticket":"mock-$$",
"endpoint":{{"profile_id":"$profile","runtime_protocol":1,"instance_id":"inst","api_origin":"http://{origin}"}},
"url":"ws://{origin}/api/ws","protocols":["hermes-gateway-v1","hermes-gateway-ticket.mock-$$"]}}
JSON"#
                ),
            );
            let app = AppState {
                config: AsyncMutex::new(AppConfig {
                    active_profile: "local".into(),
                    profiles: vec![],
                }),
                config_loader: Arc::new(|| panic!("不能读取用户配置")),
                http_client: crate::new_http_client(),
                gateway: GatewayRuntime {
                    mock_cli: Some((cli, home.clone())),
                    ..Default::default()
                },
                tunnel: AsyncMutex::new(TunnelManager::with_ssh_program(home.join("mock-ssh"))),
                active_streams: Default::default(),
                capabilities: Default::default(),
            };
            let profile = ProfileConfig {
                id: "local".into(),
                name: "Mock".into(),
                base_url: "http://127.0.0.1:0".into(),
                api_key: String::new(),
                provider: None, reasoning_effort: None, reasoning_models: vec![], custom_models: vec![],
                bot_keys: Default::default(),
                credential_store: None, keychain_bots: vec![], credential_state: Default::default(),
                model: "mock".into(),
                ssh_tunnel: None,
                transport: Some("gateway".into()),
            };
            Self {
                app: Arc::new(app),
                profile,
                home,
                listener,
                used: Default::default(),
            }
        }

        fn calls(&self) -> String {
            fs::read_to_string(self.home.join("calls")).unwrap_or_default()
        }

        async fn open(&self, bot: &str) -> Result<NativeGatewayTransport, String> {
            match TransportRouter(&self.app)
                .backend(&self.profile, Some(bot))
                .await?
            {
                BackendTransport::Gateway(native) => Ok(native),
                BackendTransport::Api(_) => Err("意外降级为 API".into()),
            }
        }

        fn redeem(&self, req: &Request) -> Result<(), ErrorResponse> {
            verify_request(req)?;
            let ticket = req.headers()["sec-websocket-protocol"].to_str().unwrap();
            if !self.used.lock().unwrap().insert(ticket.into()) {
                let mut error = ErrorResponse::new(None);
                *error.status_mut() =
                    tokio_tungstenite::tungstenite::http::StatusCode::UNAUTHORIZED;
                return Err(error);
            }
            Ok(())
        }

        async fn upgrade(&self, protocol: &'static str) -> (MockSocket, String) {
            let (stream, _) = timeout(Duration::from_secs(3), self.listener.accept())
                .await
                .unwrap()
                .unwrap();
            stream.set_nodelay(true).unwrap();
            let mut ticket = String::new();
            let server = accept_hdr_async(stream, |req: &Request, mut response: Response| {
                self.redeem(req)?;
                ticket = req.headers()["sec-websocket-protocol"]
                    .to_str()
                    .unwrap()
                    .into();
                response
                    .headers_mut()
                    .insert("sec-websocket-protocol", HeaderValue::from_static(protocol));
                Ok(response)
            })
            .await
            .unwrap();
            (server, ticket)
        }

        async fn accept(&self, bot: &str) -> (MockSocket, String) {
            let (mut ws, ticket) = self.upgrade(PROTOCOL).await;
            ready(&mut ws).await;
            let rpc = read(&mut ws).await;
            assert_eq!(rpc["method"], "runtime.describe");
            let path = bots::bot_dir_in(&self.home, bot).unwrap();
            result(&mut ws, &rpc, description(path)).await;
            let caps = read(&mut ws).await;
            assert_eq!(caps["method"], "client.capabilities");
            assert_eq!(
                caps["params"],
                json!({"server_requests":true,"client":{"name":"dermes","version":env!("CARGO_PKG_VERSION")}})
            );
            result(
                &mut ws,
                &caps,
                json!({"server_requests":["approval","display.open"]}),
            )
            .await;
            (ws, ticket)
        }

        async fn pair(&self, bot: &str) -> (NativeGatewayTransport, MockSocket, String) {
            let (client, (server, ticket)) = tokio::join!(self.open(bot), self.accept(bot));
            (client.unwrap(), server, ticket)
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.home);
        }
    }

    fn verify_request(req: &Request) -> Result<(), ErrorResponse> {
        if req.headers().contains_key("origin")
            || req.uri().path_and_query().unwrap() != "/api/ws"
            || !req
                .headers()
                .get("sec-websocket-protocol")
                .and_then(|h| h.to_str().ok())
                .is_some_and(|v| v.starts_with("hermes-gateway-v1, hermes-gateway-ticket.mock-"))
        {
            let mut error = ErrorResponse::new(None);
            *error.status_mut() = tokio_tungstenite::tungstenite::http::StatusCode::FORBIDDEN;
            return Err(error);
        }
        Ok(())
    }

    async fn send(ws: &mut MockSocket, value: Value) {
        ws.send(Message::text(value.to_string())).await.unwrap();
    }

    async fn read(ws: &mut MockSocket) -> Value {
        let frame = timeout(Duration::from_secs(10), ws.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        serde_json::from_str(frame.to_text().unwrap()).unwrap()
    }

    async fn result(ws: &mut MockSocket, request: &Value, value: Value) {
        send(
            ws,
            json!({"jsonrpc":"2.0","id":request["id"],"result":value}),
        )
        .await;
    }

    async fn ready(ws: &mut MockSocket) {
        send(
            ws,
            json!({"jsonrpc":"2.0","method":"event","params":{"type":"gateway.ready",
            "payload":{"session_authority":true,"heartbeat":true,"resumed_handshake":true}}}),
        )
        .await;
    }

    fn description(profile: PathBuf) -> Value {
        json!({"instance_id":"inst","profile_id":profile,"authority_epoch":4,"capabilities":["client-identity-v1"],
            "session_create":{"parameters":["client","source","request_id","title","cwd","follow_profile_config","toolsets"],"sources":["tui"]}})
    }

    #[tokio::test]
    async fn ssh_ticket_finds_cli_in_user_bin_with_low_path() {
        let f = Fixture::new().await;
        let bin = f.home.join(".local/bin");
        fs::create_dir_all(&bin).unwrap();
        fs::rename(f.home.join("hermes"), bin.join("hermes")).unwrap();
        script(&f.home.join("mock-ssh"), &format!(r#"
export HERMES_HOME='{}'
export HOME="$HERMES_HOME"
export PATH=/usr/bin:/bin
while [ "$1" != user@mock ]; do shift; done
[ "$#" = 2 ] && exec /bin/sh -c "$2"
"#, f.home.display()));
        let ssh = TunnelManager::with_ssh_program(f.home.join("mock-ssh"))
            .gateway_ssh("ssh user@mock").unwrap();
        let (ticket, _) = mint_ticket(&f.app.gateway, Some(&ssh), "coder").await.unwrap();
        assert_eq!(ticket.endpoint.profile_id, f.home.join("profiles/coder").display().to_string());
        assert_eq!(f.calls(), "-p coder gateway attach --json\n");
    }

    #[tokio::test]
    async fn ssh_missing_home_and_cli_reports_absent_for_api_fallback() {
        let f = Fixture::new().await;
        script(&f.home.join("mock-ssh"), &format!(r#"
export HERMES_HOME='{}/missing-home'
export HOME="$HERMES_HOME"
export PATH=/usr/bin:/bin
while [ "$1" != user@mock ]; do shift; done
[ "$#" = 2 ] && exec /bin/sh -c "$2"
"#, f.home.display()));
        let ssh = TunnelManager::with_ssh_program(f.home.join("mock-ssh"))
            .gateway_ssh("ssh user@mock").unwrap();
        assert!(matches!(mint_ticket(&f.app.gateway, Some(&ssh), "default").await, Err(Absent)));
    }

    #[tokio::test]
    async fn full_home_is_required_before_dial_and_ambiguous_aliases_fail_closed() {
        let f = Fixture::new().await;
        fs::write(f.home.join("mismatch"), "").unwrap();
        assert_eq!(f.open("coder").await.err().unwrap(), IDENTITY);
        assert!(f.open("missing").await.is_err());
        assert!(f.open("bad;cmd").await.is_err());
        std::os::unix::fs::symlink(&f.home, f.home.join("profiles/alias")).unwrap();
        assert!(f.open("alias").await.is_err());
        assert_eq!(f.calls(), "-p coder gateway attach --json\n");
        assert!(timeout(Duration::from_millis(30), f.listener.accept())
            .await
            .is_err());
        assert_eq!(
            local_target(&f.home.join("profiles/coder"), "default")
                .unwrap()
                .0,
            f.home
        );
    }

    #[tokio::test]
    async fn rejects_mismatched_protocol_ticket_and_non_loopback_targets() {
        let f = Fixture::new().await;
        let (mut ticket, _) = mint_ticket(&f.app.gateway, None, "default").await.unwrap();
        let home = f.home.to_str().unwrap();
        assert!(ticket.validate("default").is_err());
        ticket.protocols[1].push_str("-extra");
        assert!(ticket.validate(home).is_err());
        ticket.protocols[1] = format!("hermes-gateway-ticket.{}", ticket.ticket);
        ticket.url.push_str("?profile=other");
        assert!(ticket.validate(home).is_err());
        ticket.endpoint.api_origin = "http://192.0.2.1:8000".into();
        ticket.url = "ws://192.0.2.1:8000/api/ws".into();
        assert!(ticket.validate(home).is_err());
    }

    #[tokio::test]
    async fn origin_is_rejected_and_wrong_negotiated_protocol_never_enters_pool() {
        let f = Fixture::new().await;
        let mut request = format!("ws://{}/api/ws", f.listener.local_addr().unwrap())
            .into_client_request()
            .unwrap();
        request.headers_mut().insert(
            "Origin",
            HeaderValue::from_static("https://example.invalid"),
        );
        request.headers_mut().insert(
            "Sec-WebSocket-Protocol",
            HeaderValue::from_static("hermes-gateway-v1, hermes-gateway-ticket.mock-origin"),
        );
        let (client, server) = tokio::join!(tokio_tungstenite::connect_async(request), async {
            let (stream, _) = f.listener.accept().await.unwrap();
            accept_hdr_async(stream, |req: &Request, response: Response| {
                verify_request(req)?;
                Ok(response)
            })
            .await
        });
        assert!(client.is_err() && server.is_err());
        let (client, _) = tokio::join!(f.open("default"), f.upgrade("other"));
        assert!(client.is_err());
        let _ = f.pair("default").await;
        assert_eq!(f.calls().lines().count(), 2);
    }

    #[tokio::test]
    async fn invalid_ready_or_describe_refuses_auto_without_capabilities_or_api() {
        let mut f = Fixture::new().await;
        f.profile.transport = None;
        for scenario in ["ready", "profile_id", "instance_id"] {
            let router = TransportRouter(&f.app);
            let (status, _) = tokio::join!(router.health(&f.profile), async {
                let (mut ws, _) = f.upgrade(PROTOCOL).await;
                if scenario == "ready" {
                    send(
                        &mut ws,
                        json!({"method":"event","params":{"type":"unexpected"}}),
                    )
                    .await;
                } else {
                    ready(&mut ws).await;
                    let describe = read(&mut ws).await;
                    let mut data = description(f.home.clone());
                    data[scenario] = json!("different");
                    result(&mut ws, &describe, data).await;
                }
                assert!(!matches!(
                    timeout(Duration::from_secs(1), ws.next()).await.unwrap(),
                    Some(Ok(Message::Text(_)))
                ));
            });
            let value = serde_json::to_value(status).unwrap();
            assert_eq!(value["ok"], false);
            assert!(value.get("activeTransport").is_none());
            assert!(router.backend(&f.profile, None).await.is_err());
        }
    }

    #[tokio::test]
    async fn cli_denial_never_downgrades_or_echoes_output_but_absent_allows_auto() {
        let mut f = Fixture::new().await;
        f.profile.transport = None;
        let cli = f.home.join("hermes");
        script(
            &cli,
            r#"echo '{"state":"inaccessible","reason_code":"ticket_unavailable","detail":"private"}'
echo 'private' >&2
exit 7"#,
        );
        let router = TransportRouter(&f.app);
        assert_eq!(
            router.backend(&f.profile, None).await.err().unwrap(),
            DENIED
        );
        script(
            &cli,
            r#"echo '{"state":"absent","endpoint":null,"reason_code":null}'; exit 5"#,
        );
        assert_eq!(
            router.backend(&f.profile, None).await.err().unwrap(),
            DENIED
        );
        f.profile.id = "absent".into();
        assert!(matches!(
            router.backend(&f.profile, None).await,
            Ok(BackendTransport::Api(_))
        ));
        f.profile.transport = Some("gateway".into());
        assert!(router.backend(&f.profile, None).await.is_err());
    }

    #[tokio::test]
    async fn auto_reuses_handshake_per_node_and_bot_without_touching_api() {
        let mut f = Fixture::new().await;
        f.profile.transport = Some("auto".into());
        let router = TransportRouter(&f.app);
        let (status, default_ws) = tokio::join!(router.health(&f.profile), async {
            let (mut ws, _) = f.accept("default").await;
            let ping = read(&mut ws).await;
            assert_eq!(ping["method"], "gateway.ping");
            result(&mut ws, &ping, json!({"ok":true})).await;
            ws
        });
        let status = serde_json::to_value(status).unwrap();
        assert_eq!(status["activeTransport"], "gateway");
        assert_eq!(status["ok"], true);
        let default = f.open("default").await.unwrap();
        let (a, b, (_ws, _)) = tokio::join!(f.open("coder"), f.open("coder"), f.accept("coder"));
        let (a, b) = (a.unwrap(), b.unwrap());
        assert!(Arc::ptr_eq(&a.connection, &b.connection));
        assert!(!Arc::ptr_eq(&default.connection, &a.connection));
        assert_eq!(
            a.connection.runtime_meta.get().unwrap()["session_create"]["sources"][0],
            "tui"
        );
        assert_eq!(
            f.calls(),
            "-p default gateway attach --json\n-p coder gateway attach --json\n"
        );
        for mode in ["api", "runs", "responses"] {
            let mut locked = f.profile.clone();
            locked.transport = Some(mode.into());
            assert!(matches!(
                router.backend(&locked, None).await,
                Ok(BackendTransport::Api(_))
            ));
        }
        assert_eq!(f.calls().lines().count(), 2);
        f.profile.transport = Some("gateway".into());
        let (new, _ws2, _) = f.pair("coder").await;
        assert!(!Arc::ptr_eq(&new.connection, &a.connection));
        f.profile.id = "other".into();
        let (other, _ws3, _) = f.pair("coder").await;
        assert!(!Arc::ptr_eq(&new.connection, &other.connection));
        assert_eq!(f.calls().lines().count(), 4);
        // 持有旧轮次句柄仍可在原连接接收事件。
        assert!(default.connection.live());
        drop(default_ws);
    }

    #[tokio::test]
    async fn pinned_auto_never_sends_a_failed_bot_to_default_or_api() {
        let mut f = Fixture::new().await;
        f.profile.transport = None;
        let (default, _ws, _) = f.pair("default").await;
        fs::write(f.home.join("mismatch"), "").unwrap();
        assert_eq!(f.open("coder").await.err().unwrap(), IDENTITY);
        assert!(Arc::ptr_eq(
            &default.connection,
            &f.open("default").await.unwrap().connection
        ));
        assert_eq!(f.calls().lines().count(), 2);
    }

    #[tokio::test]
    async fn reverse_rpc_replies_in_100ms_and_approval_is_scoped_to_session() {
        let f = Fixture::new().await;
        let (native, mut ws, _) = f.pair("coder").await;
        let c = &native.connection;
        let mut a = c.subscribe("s1").unwrap();
        let mut b = c.subscribe("s2").unwrap();
        assert!(c.subscribe("s1").is_err());
        let event = |sid: &str| {
            json!({"jsonrpc":"2.0","method":"event","params":{
            "session_id":sid,"type":"message.delta","admission_id":"turn","payload":{"text":sid}}})
        };
        send(&mut ws, event("s1")).await;
        let approval = |id: Value, sid: &str| {
            json!({"jsonrpc":"2.0","id":id,"method":"approval",
            "params":{"session_id":sid,"request_id":"same","choices":["once","deny"]}})
        };
        send(&mut ws, approval(json!("a1"), "s1")).await;
        send(&mut ws, approval(json!(8), "s2")).await;
        assert_eq!(a.events.recv().await.unwrap(), event("s1"));
        assert_eq!(a.events.recv().await.unwrap()["id"], "a1");
        assert_eq!(b.events.recv().await.unwrap()["id"], 8);
        for method in ["display.open", "clarify", "pet.action", "preview.open"] {
            timeout(Duration::from_millis(100), async {
                send(
                    &mut ws,
                    json!({"jsonrpc":"2.0","method":method,"id":"srv-9","params":{}}),
                )
                .await;
                let reply = read(&mut ws).await;
                assert_eq!(reply["id"], "srv-9");
                assert_eq!(reply["error"]["code"], -32601);
            })
            .await
            .unwrap();
        }
        assert!(c.answer("s3", "same", "once").is_err());
        c.answer("s2", "same", "deny").unwrap();
        c.answer("s1", "same", "once").unwrap();
        assert_eq!(
            read(&mut ws).await,
            json!({"jsonrpc":"2.0","id":8,"result":{"choice":"deny"}})
        );
        assert_eq!(
            read(&mut ws).await,
            json!({"jsonrpc":"2.0","id":"a1","result":{"choice":"once"}})
        );
        assert!(c.answer("s1", "same", "once").is_err());
        send(&mut ws, approval(json!("a2"), "s1")).await;
        send(&mut ws,json!({"method":"event","params":{"type":"request.cancel","session_id":"s1","payload":{"id":"a2"}}})).await;
        assert_eq!(a.events.recv().await.unwrap()["id"], "a2");
        assert_eq!(
            a.events.recv().await.unwrap()["params"]["type"],
            "request.cancel"
        );
        assert!(c.answer("s1", "same", "once").is_err());
        send(&mut ws, event("s2")).await;
        assert_eq!(b.events.recv().await.unwrap(), event("s2"));
        send(&mut ws, approval(json!(9), "s1")).await;
        a.events.recv().await.unwrap();
        drop(a);
        assert_eq!(read(&mut ws).await["error"]["code"], -32601);
        send(&mut ws, approval(json!(10), "unbound")).await;
        assert_eq!(read(&mut ws).await["error"]["code"], -32601);
    }

    #[tokio::test]
    async fn concurrent_calls_match_reordered_ids_and_cancellation_removes_waiter() {
        let f = Fixture::new().await;
        let (native, mut ws, _) = f.pair("default").await;
        let c = &native.connection;
        let (a, b, _) = tokio::join!(
            c.call("mock.a", json!({})),
            c.call("mock.b", json!({})),
            async {
                let requests = [read(&mut ws).await, read(&mut ws).await];
                assert_ne!(requests[0]["id"], requests[1]["id"]);
                for req in requests.iter().rev() {
                    if req["method"] == "mock.a" {
                        result(&mut ws, req, json!("a")).await;
                    } else {
                        send(
                            &mut ws,
                            json!({"jsonrpc":"2.0","id":req["id"],
                        "error":{"code":409,"message":"busy","data":{"reason":"blocked"}}}),
                        )
                        .await;
                    }
                }
            }
        );
        assert_eq!(a.unwrap(), "a");
        assert!(
            matches!(b,Err(RpcError::Refused{code:409,message,data:Some(data)}) if message=="busy" && data["reason"]=="blocked")
        );
        assert!(
            timeout(Duration::from_millis(20), c.call("mock.slow", json!({})))
                .await
                .is_err()
        );
        assert!(c.dispatch.lock().unwrap().calls.is_empty());
    }

    #[tokio::test]
    async fn disconnect_fails_waiters_and_subscriptions_then_remints_without_replay() {
        let f = Fixture::new().await;
        let (old, mut ws, first) = f.pair("coder").await;
        let mut events = old.connection.subscribe("s").unwrap();
        let (a, b, _) = tokio::join!(
            old.connection
                .call("mock.submit", json!({"text":"do once"})),
            old.connection.call("mock.other", json!({})),
            async {
                let methods = [read(&mut ws).await, read(&mut ws).await];
                assert_eq!(
                    methods
                        .iter()
                        .filter(|r| r["method"] == "mock.submit")
                        .count(),
                    1
                );
                drop(ws);
            }
        );
        assert!(matches!(a, Err(RpcError::Disconnected)));
        assert!(matches!(b, Err(RpcError::Disconnected)));
        assert!(events.events.recv().await.is_none());
        let (new, mut ws, second) = f.pair("coder").await;
        assert!(first != second, "重连必须换新票");
        assert_eq!(f.calls().lines().count(), 2);
        assert!(old.connection.call("mock.old", json!({})).await.is_err());
        let (ping, _) = tokio::join!(new.connection.ping(), async {
            let request = read(&mut ws).await;
            assert_eq!(request["method"], "gateway.ping");
            result(&mut ws, &request, json!({"ok":true})).await;
        });
        assert!(ping);
        assert!(timeout(Duration::from_millis(50), ws.next()).await.is_err());
    }

    #[tokio::test]
    async fn idle_evicts_only_when_subscription_and_lease_are_gone_exit_closes_all() {
        let f = Fixture::new().await;
        let pool = GatewayPool::default();
        let (native, (mut ws, _)) =
            tokio::join!(pool.get(&f.app, &f.profile, "coder"), f.accept("coder"));
        let native = native.unwrap();
        let subscription = native.connection.subscribe("s").unwrap();
        let slot = pool.slots.lock().unwrap()["coder"].clone();
        let eviction = tokio::spawn(GatewayPool::evict(
            Arc::downgrade(&slot),
            Arc::downgrade(&native.connection),
            Duration::from_millis(15),
        ));
        sleep(Duration::from_millis(40)).await;
        assert!(slot.lock().await.is_some());
        drop(native);
        sleep(Duration::from_millis(40)).await;
        assert!(slot.lock().await.is_some());
        drop(subscription);
        timeout(Duration::from_secs(1), eviction)
            .await
            .unwrap()
            .unwrap();
        assert!(slot.lock().await.is_none());
        assert!(matches!(ws.next().await, Some(Ok(Message::Close(_)))));
        let (default, mut ws1, _) = f.pair("default").await;
        let (bot, mut ws2, _) = f.pair("coder").await;
        f.app.gateway.shutdown().await;
        assert!(!bot.connection.live() && !default.connection.live());
        for ws in [&mut ws1, &mut ws2] {
            assert!(matches!(ws.next().await, Some(Ok(Message::Close(_)))));
        }
        assert!(f.open("default").await.is_err());
    }

    #[tokio::test]
    async fn heartbeat_starts_after_interval_and_failure_retires_socket() {
        let f = Fixture::new().await;
        let (ticket, target) = mint_ticket(&f.app.gateway, None, "default").await.unwrap();
        let (client, mut ws) = tokio::join!(dial(ticket, target, None), async {
            let (mut ws, _) = f.upgrade(PROTOCOL).await;
            ready(&mut ws).await;
            ws
        });
        let conn = GatewayConnection::start(
            client.unwrap().0,
            f.app.gateway.exit.subscribe(),
            Duration::from_millis(25),
        );
        let request = read(&mut ws).await;
        assert_eq!(request["method"], "gateway.ping");
        result(&mut ws, &request, json!({"ok":false})).await;
        assert!(matches!(ws.next().await, Some(Ok(Message::Close(_)))));
        assert!(!conn.live());
    }

    #[tokio::test]
    async fn ws_authentication_failure_is_terminal_for_auto() {
        let mut f = Fixture::new().await;
        f.profile.transport = None;
        let (client, _) = tokio::join!(f.open("default"), async {
            let (stream, _) = f.listener.accept().await.unwrap();
            let server = accept_hdr_async(stream, |req: &Request, _: Response| {
                verify_request(req)?;
                let mut denied = ErrorResponse::new(Some("private".into()));
                *denied.status_mut() =
                    tokio_tungstenite::tungstenite::http::StatusCode::UNAUTHORIZED;
                Err(denied)
            })
            .await;
            assert!(server.is_err());
        });
        assert_eq!(client.err().unwrap(), DENIED);
        assert_eq!(f.open("default").await.err().unwrap(), DENIED);
        assert_eq!(f.calls().lines().count(), 1);
    }

    #[tokio::test]
    async fn ssh_attaches_only_the_requested_profile_then_forwards_its_loopback_port() {
        let mut f = Fixture::new().await;
        f.profile.ssh_tunnel =
            Some("ssh -i 'a key' -p 2222 -N -L 18642:127.0.0.1:8642 user@mock".into());
        Arc::get_mut(&mut f.app).unwrap().gateway.mock_cli = None;
        let addr = f.listener.local_addr().unwrap();
        // mock-ssh 只执行测试目录的模拟 hermes。nc 仅桥接测试监听器。
        script(
            &f.home.join("mock-ssh"),
            &format!(
                r#"
export HERMES_HOME='{}'
export PATH="$HERMES_HOME:/usr/bin:/bin"
case "$*" in *'BatchMode=yes'*'-i a key -p 2222'*) ;; *) exit 1 ;; esac
case "$*" in *' -N '*|*' -L '*|*'ticket.'*) exit 1 ;; esac
while [ "$#" -gt 0 ]; do
  if [ "$1" = -W ]; then
    [ "$2" = "{addr}" ] && [ "$3" = user@mock ] || exit 1
    exec /usr/bin/nc 127.0.0.1 {}
  fi
  if [ "$1" = user@mock ]; then
    [ "$#" = 2 ] || exit 1
    exec /bin/sh -c "$2"
  fi
  shift
done
exit 1"#,
                f.home.display(),
                addr.port()
            ),
        );
        let (client, _ws, _) = f.pair("coder").await;
        assert!(client.connection.live());
        assert_eq!(f.calls(), "-p coder gateway attach --json\n");
        fs::write(f.home.join("mismatch"), "").unwrap();
        assert_eq!(f.open("default").await.err().unwrap(), IDENTITY);
        f.profile.ssh_tunnel = Some("ssh host arbitrary command".into());
        assert!(f.open("default").await.is_err());
        assert_eq!(f.calls().lines().count(), 2);
        f.app.gateway.shutdown().await;
    }

    #[tokio::test]
    async fn mock_authority_consumes_each_ticket_once() {
        let f = Fixture::new().await;
        let (_native, _ws, used) = f.pair("default").await;
        let mut request = format!("ws://{}/api/ws", f.listener.local_addr().unwrap())
            .into_client_request()
            .unwrap();
        request.headers_mut().insert(
            "Sec-WebSocket-Protocol",
            HeaderValue::from_str(&used).unwrap(),
        );
        let (client, server) = tokio::join!(tokio_tungstenite::connect_async(request), async {
            let (stream, _) = f.listener.accept().await.unwrap();
            accept_hdr_async(stream, |req: &Request, response: Response| {
                f.redeem(req)?;
                Ok(response)
            })
            .await
        });
        assert!(
            matches!(client, Err(tokio_tungstenite::tungstenite::Error::Http(r)) if r.status()==401)
        );
        assert!(server.is_err());
    }

    #[tokio::test]
    async fn exit_cancels_a_handshake_waiting_for_ready_and_queued_callers() {
        let f = Fixture::new().await;
        let (a, b, _) = tokio::join!(f.open("coder"), f.open("coder"), async {
            let (mut ws, _) = f.upgrade(PROTOCOL).await;
            timeout(Duration::from_secs(1), f.app.gateway.shutdown())
                .await
                .unwrap();
            assert!(!matches!(ws.next().await, Some(Ok(Message::Text(_)))));
        });
        assert!(a.is_err() && b.is_err());
        assert_eq!(f.calls().lines().count(), 1);
    }
}
