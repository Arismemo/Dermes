# **HermesLite 03：详细实施文档（渐进式极简 · GLM-5.4 专版）**

**给 GLM-5.4 的最高执行准则**：

1. 第一部分（工程配置文件）与第三部分（UI 前端 12 个源代码文件）已是 **100% 完整可编译生产代码**，请**逐字原样落盘**，禁止自行增删 Props、修改样式类名或引入未声明的第三方库。  
2. 第二部分（Rust 后端 5 个文件）已锁定全部结构体定义、Serde 命名宏与函数步骤，请严格按给定的类型签名与分支逻辑实现。

# **第一部分：工程配置文件（原样写入）**

## **1.1 `package.json`**

```
{
  "name": "hermes-lite",
  "private": true,
  "version": "0.2.0",
  "type": "module",
  "scripts": {
    "dev": "vite",
    "build": "tsc && vite build",
    "preview": "vite preview",
    "tauri": "tauri"
  },
  "dependencies": {
    "@tauri-apps/api": "^2.2.0",
    "lucide-react": "^0.469.0",
    "prism-react-renderer": "^2.4.1",
    "react": "^18.3.1",
    "react-dom": "^18.3.1",
    "react-markdown": "^9.0.1",
    "remark-gfm": "^4.0.0"
  },
  "devDependencies": {
    "@tailwindcss/vite": "^4.1.0",
    "@tauri-apps/cli": "^2.2.0",
    "@types/react": "^18.3.12",
    "@types/react-dom": "^18.3.5",
    "@vitejs/plugin-react": "^4.3.4",
    "tailwindcss": "^4.1.0",
    "typescript": "~5.6.2",
    "vite": "^6.0.5"
  }
}
```

## **1.2 `vite.config.ts`**

```
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const host = process.env.TAURI_DEV_HOST;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,

    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
});
```

## **1.3 `tsconfig.json`**

```
{
  "compilerOptions": {
    "target": "ES2021",
    "useDefineForClassFields": true,
    "lib": ["ES2021", "DOM", "DOM.Iterable"],
    "module": "ESNext",
    "skipLibCheck": true,
    "moduleResolution": "bundler",
    "allowImportingTsExtensions": true,
    "resolveJsonModule": true,
    "isolatedModules": true,
    "noEmit": true,
    "jsx": "react-jsx",
    "strict": true,
    "noUnusedLocals": false,
    "noUnusedParameters": false,
    "noFallthroughCasesInSwitch": true
  },
  "include": ["src"]
}
```

## **1.4 `index.html`**

```
<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>HermesLite</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
```

## **1.5 `src-tauri/Cargo.toml`**

```
[package]
name = "hermes-lite"
version = "0.2.0"
description = "Progressive minimalist macOS client for Hermes Agent"
authors = ["you"]
edition = "2021"

[lib]
name = "hermes_lite_lib"
crate-type = ["staticlib", "cdylib", "rlib"]

[build-dependencies]
tauri-build = { version = "2", features = [] }

[dependencies]
tauri = { version = "2", features = ["macos-private-api"] }
window-vibrancy = "0.5"
serde = { version = "1", features = ["derive"] }
serde_json = "1"
toml = "0.8"
dirs = "5"
tokio = { version = "1", features = ["rt-multi-thread", "macros", "process", "sync", "time", "net"] }
reqwest = { version = "0.12", default-features = false, features = ["json", "stream", "rustls-tls"] }
eventsource-stream = "0.2"
futures-util = "0.3"
url = "2"
```

## **1.6 `src-tauri/build.rs`**

```
fn main() {
    tauri_build::build()
}
```

## **1.7 `src-tauri/tauri.conf.json`**

```
{
  "$schema": "https://schema.tauri.app/config/2",
  "productName": "HermesLite",
  "version": "0.2.0",
  "identifier": "xyz.hermeslite.desktop",
  "build": {
    "beforeDevCommand": "npm run dev",
    "devUrl": "http://localhost:1420",
    "beforeBuildCommand": "npm run build",
    "frontendDist": "../dist"
  },
  "app": {
    "macOSPrivateApi": true,
    "windows": [
      {
        "label": "main",
        "title": "HermesLite",
        "width": 1020,
        "height": 720,
        "minWidth": 680,
        "minHeight": 460,
        "decorations": true,
        "transparent": true,
        "hiddenTitle": true,
        "titleBarStyle": "Overlay",
        "trafficLightPosition": {
          "x": 18,
          "y": 22
        }
      }
    ],
    "security": {
      "csp": null
    }
  },
  "bundle": {
    "active": true,
    "targets": ["app", "dmg"],
    "icon": [
      "icons/32x32.png",
      "icons/128x128.png",
      "icons/128x128@2x.png",
      "icons/icon.icns",
      "icons/icon.ico"
    ]
  }
}
```

## **1.8 `src-tauri/capabilities/default.json`**

```
{
  "$schema": "../gen/schemas/desktop-schema.json",
  "identifier": "default",
  "description": "Default permissions for HermesLite main window",
  "windows": ["main"],
  "permissions": [
    "core:default",
    "core:window:default",
    "core:window:allow-start-dragging",
    "core:window:allow-toggle-maximize",
    "core:window:allow-minimize",
    "core:window:allow-close"
  ]
}
```

# **第二部分：Rust 后端详细实施规范与伪代码**

## **2.1 `src-tauri/src/config.rs`**

```
// [精确结构与算法伪代码 - src-tauri/src/config.rs]
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;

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

// 1. pub fn config_file_path() -> PathBuf
//    步骤:
//    - 取 dirs::home_dir().unwrap_or_else(|| PathBuf::from("."))
//    - join(".config").join("hermes-lite").join("config.toml")

// 2. pub fn load_or_init_config() -> Result<AppConfig, String>
//    步骤:
//    - path = config_file_path()
//    - 若 !path.exists():
//        创建父目录 fs::create_dir_all
//        生成单节点默认 AppConfig（active_profile = "local"，仅含 1 个 Local Hermes 节点，确保首屏处于零节点切换胶囊的极简态）
//        toml::to_string_pretty 写入 path 并返回 Ok(default_cfg)
//    - 读取字符串并用 toml::from_str::<AppConfig> 解析
//    - 若 profiles.is_empty()，返回 Err("config.toml 中至少需要配置一个 [[profiles]]")
//    - 对每个 profile 的 base_url 执行规范化:
//        p.base_url = p.base_url.trim().trim_end_matches('/').trim_end_matches("/v1").to_string();
//    - 若 active_profile 不存在于 profiles 中，自动修正为 profiles[0].id.clone()
//    - 返回 Ok(cfg)

// 3. pub fn save_active_profile(profile_id: &str) -> Result<AppConfig, String>
//    步骤:
//    - mut cfg = load_or_init_config()?
//    - 校验 profile_id 存在于 cfg.profiles，否则返回 Err
//    - cfg.active_profile = profile_id.to_string()
//    - toml::to_string_pretty(&cfg) 覆盖写回 config_file_path()
//    - 返回 Ok(cfg)
```

## **2.2 `src-tauri/src/tunnel.rs`**

```
// [精确结构与算法伪代码 - src-tauri/src/tunnel.rs]
use std::time::Duration;
use tokio::net::TcpStream;
use tokio::process::{Child, Command};
use url::Url;

pub struct TunnelManager {
    current_profile_id: Option<String>,
    child: Option<Child>,
}

impl TunnelManager {
    pub fn new() -> Self {
        Self {
            current_profile_id: None,
            child: None,
        }
    }

    // 1. pub async fn stop(&mut self)
    //    步骤:
    //    - if let Some(mut c) = self.child.take() { let _ = c.kill().await; let _ = c.wait().await; }
    //    - self.current_profile_id = None;

    // 2. pub async fn ensure_tunnel(&mut self, profile_id: &str, ssh_cmd_opt: Option<&str>, base_url: &str) -> Result<(), String>
    //    步骤:
    //    - 若 ssh_cmd_opt 为 None 或空白字符串: 调用 self.stop().await; return Ok(());
    //    - 若 self.current_profile_id.as_deref() == Some(profile_id):
    //        检查 self.child.as_mut() 的 try_wait():
    //          若为 Ok(None) 表示进程仍在运行 -> 直接 return Ok(());
    //    - 调用 self.stop().await 清理旧进程
    //    - split_whitespace 解析 ssh_cmd: 若首词为 "ssh" 则跳过首词，将剩余参数传给 Command::new("ssh")
    //    - 附加稳定性参数:
    //        -o ExitOnForwardFailure=yes
    //        -o ServerAliveInterval=15
    //        -o ServerAliveCountMax=3
    //        -o BatchMode=yes
    //      并调用 .kill_on_drop(true).spawn()
    //    - 解析 base_url 获取 host (默认 "127.0.0.1") 和 port (默认 8642)
    //    - 循环 30 次（每次间隔 150ms）:
    //        a) 检查 child.try_wait()，若提前退出则立即返回 Err("SSH 隧道进程异常退出，请检查密钥或端口占用")
    //        b) 用 tokio::time::timeout(200ms, TcpStream::connect((host, port))) 探测本地转发端口，连通则 return Ok(())
    //        c) sleep(150ms)
    //    - 循环耗尽仍未连通: 调用 self.stop().await 并返回 Err("SSH 隧道端口等待超时 (4.5s)")
}
```

## **2.3 `src-tauri/src/hermes.rs`**

```
// [精确结构与算法伪代码 - src-tauri/src/hermes.rs]
use crate::config::ProfileConfig;
use eventsource_stream::Eventsource;
use futures_util::StreamExt;
use reqwest::Client;
use serde::Serialize;
use serde_json::{json, Value};
use std::time::{Duration, Instant};
use tauri::ipc::Channel;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionStatus {
    pub ok: bool,
    pub latency_ms: Option<u64>,
    pub active_model: String,
    pub error: Option<String>,
}

// 必须与前端 src/types.ts 中的 StreamEvent 100% 字段对齐
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum StreamEvent {
    #[serde(rename_all = "camelCase")]
    Started { response_id: String },
    #[serde(rename_all = "camelCase")]
    ReasoningDelta { delta: String },
    #[serde(rename_all = "camelCase")]
    TextDelta { delta: String },
    #[serde(rename_all = "camelCase")]
    ToolCallStarted {
        call_id: String,
        name: String,
        arguments: String,
    },
    #[serde(rename_all = "camelCase")]
    ToolCallArgsDelta { call_id: String, delta: String },
    #[serde(rename_all = "camelCase")]
    ToolCallFinished { call_id: String, output: String },
    #[serde(rename_all = "camelCase")]
    Completed { response_id: String },
    #[serde(rename_all = "camelCase")]
    Error { message: String },
}

// 1. pub async fn check_node_health(client: &Client, profile: &ProfileConfig) -> ConnectionStatus
//    步骤:
//    - start = Instant::now()
//    - GET "{base_url}/health" (timeout 4s)，失败或非 2xx 返回 ok: false 及精简错误原因
//    - GET "{base_url}/v1/models" 带 Header "Authorization: Bearer {api_key}" (timeout 4s):
//        * 若 status 为 401 或 403 -> 返回 ok: false, error: Some("API Key 认证失败 (401)")
//        * 若 200 -> 尝试读取 body["data"][0]["id"] 作为 active_model，否则回退 profile.model
//    - 返回 ConnectionStatus { ok: true, latency_ms: Some(start.elapsed().as_millis() as u64), active_model, error: None }

// 2. pub async fn stream_hermes_response(
//        client: Client,
//        profile: ProfileConfig,
//        prompt: String,
//        previous_response_id: Option<String>,
//        channel: Channel<StreamEvent>,
//    ) -> Result<(), String>
//    步骤:
//    - 构造请求体（严禁携带 conversation_history）:
//        mut body = json!({
//            "model": profile.model,
//            "input": prompt,
//            "stream": true,
//            "store": true
//        });
//        若 previous_response_id 存在且非空字符串，写入 body["previous_response_id"]
//    - POST "{base_url}/v1/responses" 带 Bearer Token 与 Accept: text/event-stream
//    - 若 !resp.status().is_success()，读取错误文本并通过 channel.send(StreamEvent::Error) 推送后返回 Err
//    - mut stream = resp.bytes_stream().eventsource();
//    - 状态追踪变量:
//        last_response_id = String::new()
//        current_tool_call_id = String::new()
//        has_emitted_text_delta = false
//        has_emitted_reasoning_delta = false
//    - 循环 while let Some(ev_res) = stream.next().await:
//        * 忽略空 data 与 "[DONE]"，将 ev.data 解析为 serde_json::Value（解析失败则 continue）
//        * event_type = 若 !ev.event.is_empty() && ev.event != "message" 则取 ev.event.as_str()，否则取 parsed["type"].as_str()
//        * 按 event_type 分发:
//          - "response.created" | "response.in_progress":
//              提取 parsed["response"]["id"] 或 parsed["id"]，首次非空时记录 last_response_id 并发送 StreamEvent::Started
//          - "response.output_text.delta":
//              取 parsed["delta"] 非空时设 has_emitted_text_delta = true 并发送 StreamEvent::TextDelta
//          - "response.reasoning.delta" | "response.reasoning_summary_text.delta":
//              取 parsed["delta"] 非空时设 has_emitted_reasoning_delta = true 并发送 StreamEvent::ReasoningDelta
//          - "response.function_call_arguments.delta" | "response.function_call.arguments.delta":
//              取 parsed["call_id"] (或 item_id，回退 current_tool_call_id) 与 parsed["delta"]，发送 StreamEvent::ToolCallArgsDelta
//          - "response.output_item.added" | "response.output_item.done":
//              取 item = &parsed["item"]，按 item["type"] 分支:
//              * "function_call": 提取 call_id、name、arguments，更新 current_tool_call_id，发送 StreamEvent::ToolCallStarted
//              * "function_call_output": 提取 call_id、output，发送 StreamEvent::ToolCallFinished
//              * "reasoning": 若是 done 且 !has_emitted_reasoning_delta，拼接 item["summary"] 文本补发 ReasoningDelta
//              * "message": 若是 done 且 !has_emitted_text_delta，拼接 item["content"] 文本补发 TextDelta
//          - "response.completed" | "response.incomplete":
//              更新 last_response_id，发送 StreamEvent::Completed { response_id: last_response_id }，return Ok(())
//          - "response.failed" | "error":
//              提取错误消息，发送 StreamEvent::Error，return Err(msg)
//    - 流自然结束兜底发送 StreamEvent::Completed { response_id: last_response_id }
```

## **2.4 `src-tauri/src/lib.rs` 与 `src-tauri/src/main.rs`**

t  
// \[精确结构与生命周期编排伪代码 \- src-tauri/src/lib.rs\]  
// 模块导出: pub mod config; pub mod hermes; pub mod tunnel;  
// 全局状态 AppState (包裹在 Arc 中交给 tauri .manage()):  
//   \- config: tokio::sync::Mutex  
//   \- tunnel: tokio::sync::Mutex  
//   \- http\_client: reqwest::Client (配置 tcp\_keepalive 30s)  
//   \- active\_streams: tokio::sync::Mutex\<HashMap\<String, tokio::task::AbortHandle\>\>  
//  
// 注册以下 6 个 \#\[tauri::command\]:  
//   1\. get\_bootstrap\_state: 调用 load\_or\_init\_config() 热刷内存配置，返回 BootstrapState  
//   2\. check\_health: 取出当前激活 Profile \-\> tunnel.ensure\_tunnel \-\> check\_node\_health  
//   3\. switch\_profile(profile\_id: String): save\_active\_profile(\&profile\_id) \-\> 更新内存 \-\> ensure\_tunnel \-\> check\_node\_health  
//   4\. send\_message(request\_id, prompt, previous\_response\_id, on\_event, state):  
//        确保隧道存活 \-\> tokio::spawn 执行 stream\_hermes\_response \-\> 记录 abort\_handle 到 active\_streams  
//        await JoinHandle（若 err.is\_cancelled() 则视为用户主动按 Esc 取消，返回 Ok(())）-\> 移除 active\_streams\[request\_id\]  
//   5\. cancel\_stream(request\_id: String): 从 active\_streams remove 并调用 handle.abort()  
//   6\. open\_config\_in\_editor: 确保配置文件存在后执行 std::process::Command::new("open").arg("-t").arg(config\_file\_path()).spawn()  
//  
// setup 钩子 (macOS 原生毛玻璃):  
//   \#\[cfg(target\_os \= "macos")\]  
//   if let Some(window) \= app.get\_webview\_window("main") {  
//       let \_ \= window\_vibrancy::apply\_vibrancy(  
//           \&window,  
//           window\_vibrancy::NSVisualEffectMaterial::Sidebar,  
//           None,  
//           None,  
//       );  
//   }  
//  
// RunEvent::Exit 钩子:  
//   使用 tauri::async\_runtime::block\_on 调用 app\_state.tunnel.lock().await.stop().await 清理 SSH 子进程。

````

`src-tauri/src/main.rs` 完整内容：

```rust
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    hermes_lite_lib::run();
}
````

# **第三部分：UI 前端完整生产源代码（共 12 个文件，请逐字原样落盘）**

## **3.1 `src/index.css`**

```
@import "tailwindcss";

@layer base {
  html,
  body,
  #root {
    height: 100%;
    width: 100%;
    margin: 0;
    padding: 0;
    background: transparent;
    overflow: hidden;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC",
      "Hiragino Sans GB", "Inter", sans-serif;
    -webkit-font-smoothing: antialiased;
    user-select: none;
  }
}

.selectable-text {
  user-select: text;
  -webkit-user-select: text;
}

::-webkit-scrollbar {
  width: 5px;
  height: 5px;
}

::-webkit-scrollbar-track {
  background: transparent;
}

::-webkit-scrollbar-thumb {
  background: rgba(128, 128, 128, 0.2);
  border-radius: 9999px;
}

::-webkit-scrollbar-thumb:hover {
  background: rgba(128, 128, 128, 0.38);
}
```

## **3.2 `src/types.ts`**

```
export interface ProfilePublic {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  hasSshTunnel: boolean;
}

export interface BootstrapState {
  profiles: ProfilePublic[];
  activeProfileId: string;
  configPath: string;
}

export interface ConnectionStatus {
  ok: boolean;
  latencyMs: number | null;
  activeModel: string;
  error: string | null;
}

export type StreamEvent =
  | { type: "started"; responseId: string }
  | { type: "reasoning_delta"; delta: string }
  | { type: "text_delta"; delta: string }
  | {
      type: "tool_call_started";
      callId: string;
      name: string;
      arguments: string;
    }
  | { type: "tool_call_args_delta"; callId: string; delta: string }
  | { type: "tool_call_finished"; callId: string; output: string }
  | { type: "completed"; responseId: string }
  | { type: "error"; message: string };

export interface ToolCallItem {
  callId: string;
  name: string;
  arguments: string;
  output?: string;
  status: "running" | "done";
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  reasoning?: string;
  toolCalls?: ToolCallItem[];
  responseId?: string;
  status: "streaming" | "done" | "error" | "cancelled";
  errorMessage?: string;
  createdAt: number;
}

export interface ChatThread {
  id: string;
  title: string;
  profileId: string;
  lastResponseId: string | null;
  messages: ChatMessage[];
  updatedAt: number;
}
```

## **3.3 `src/components/TitleBar.tsx`（渐进式显影顶栏）**

```
import React from "react";
import { PanelLeft, Plus, AlertCircle, ChevronDown } from "lucide-react";
import { ConnectionStatus, ProfilePublic } from "../types";

interface TitleBarProps {
  canShowSidebarToggle: boolean;
  sidebarPinned: boolean;
  onToggleSidebar: () => void;
  profiles: ProfilePublic[];
  activeProfileId: string;
  connection: ConnectionStatus | null;
  checkingHealth: boolean;
  hasActiveMessages: boolean;
  onNewChat: () => void;
  onOpenCommandPalette: () => void;
}

export const TitleBar: React.FC<TitleBarProps> = ({
  canShowSidebarToggle,
  sidebarPinned,
  onToggleSidebar,
  profiles,
  activeProfileId,
  connection,
  checkingHealth,
  hasActiveMessages,
  onNewChat,
  onOpenCommandPalette,
}) => {
  const activeProfile =
    profiles.find((p) => p.id === activeProfileId) || profiles[0];

  const hasConnectionError =
    !checkingHealth && connection !== null && !connection.ok;
  const hasMultipleProfiles = profiles.length >= 2;

  return (
    <header
      data-tauri-drag-region
      className="h-11 shrink-0 flex items-center justify-between px-3 select-none z-20"
    >
      {/* 左侧区域：仅在会话数 >= 2 时解锁侧栏按钮；仅在多节点或断连异常时显影胶囊 */}
      <div
        data-tauri-drag-region
        className={`flex items-center gap-1.5 ${
          sidebarPinned ? "pl-2" : "pl-[72px]"
        } transition-all duration-200`}
      >
        {canShowSidebarToggle && (
          <button
            type="button"
            onClick={onToggleSidebar}
            title="历史对话侧栏 (⌘B)"
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-800 dark:text-zinc-500 dark:hover:text-zinc-200 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] transition-colors"
          >
            <PanelLeft className="w-4 h-4" />
          </button>
        )}

        {/* 异常驱动显影：连接健康且单节点时彻底隐形；仅断连时报警 */}
        {hasConnectionError ? (
          <button
            type="button"
            onClick={onOpenCommandPalette}
            title={connection?.error || "点击排查连接配置"}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-rose-500/10 text-rose-600 dark:text-rose-400 hover:bg-rose-500/15 transition-colors"
          >
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            <span>未连接 Hermes · 点击排查</span>
          </button>
        ) : hasMultipleProfiles ? (
          <button
            type="button"
            onClick={onOpenCommandPalette}
            title="切换节点 (⌘K)"
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] transition-colors"
          >
            <span className="max-w-[140px] truncate">
              {activeProfile?.name}
            </span>
            <ChevronDown className="w-3 h-3 opacity-60" />
          </button>
        ) : null}
      </div>

      {/* 中部纯净拖拽区 */}
      <div data-tauri-drag-region className="flex-1 h-full" />

      {/* 右侧区域：仅在当前已有对话内容时才浮现"新建对话"按钮 */}
      <div className="flex items-center gap-1">
        {hasActiveMessages && (
          <button
            type="button"
            onClick={onNewChat}
            title="新建对话 (⌘N)"
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-800 dark:text-zinc-500 dark:hover:text-zinc-200 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] transition-colors"
          >
            <Plus className="w-4 h-4" />
          </button>
        )}
      </div>
    </header>
  );
};
```

## **3.4 `src/components/Sidebar.tsx`（支持边缘悬停滑出与常驻固定的毛玻璃侧栏）**

```
import React from "react";
import { Trash2, Pin, PinOff } from "lucide-react";
import { ChatThread } from "../types";

interface SidebarProps {
  mode: "pinned" | "floating";
  threads: ChatThread[];
  activeThreadId: string | null;
  onSelectThread: (id: string) => void;
  onDeleteThread: (id: string) => void;
  onTogglePin: () => void;
  onMouseLeaveFloating?: () => void;
}

export const Sidebar: React.FC<SidebarProps> = ({
  mode,
  threads,
  activeThreadId,
  onSelectThread,
  onDeleteThread,
  onTogglePin,
  onMouseLeaveFloating,
}) => {
  const isFloating = mode === "floating";

  const containerClass = isFloating
    ? "fixed left-2.5 top-12 bottom-3 w-60 rounded-2xl bg-white/90 dark:bg-zinc-900/90 backdrop-blur-2xl shadow-2xl border border-black/[0.08] dark:border-white/[0.1] flex flex-col select-none z-40"
    : "w-56 shrink-0 h-full flex flex-col border-r border-black/[0.06] dark:border-white/[0.07] bg-transparent select-none";

  return (
    <aside
      onMouseLeave={isFloating ? onMouseLeaveFloating : undefined}
      className={containerClass}
    >
      {/* 顶部栏：常驻模式避让红绿灯，悬停抽屉模式紧凑排布 */}
      <div
        data-tauri-drag-region={!isFloating ? true : undefined}
        className={`flex items-center justify-between px-3 ${
          isFloating ? "h-9 pt-1" : "h-11 pl-[76px]"
        } shrink-0`}
      >
        <span className="text-[11px] font-medium text-zinc-400 dark:text-zinc-500">
          历史对话
        </span>
        <button
          type="button"
          onClick={onTogglePin}
          title={isFloating ? "固定侧边栏 (⌘B)" : "收起侧边栏 (⌘B)"}
          className="p-1 rounded-md text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 hover:bg-black/[0.05] dark:hover:bg-white/[0.07] transition-colors"
        >
          {isFloating ? (
            <Pin className="w-3.5 h-3.5" />
          ) : (
            <PinOff className="w-3.5 h-3.5" />
          )}
        </button>
      </div>

      {/* 纯净历史列表 */}
      <div className="flex-1 overflow-y-auto px-2 py-1.5 space-y-0.5">
        {threads.map((thread) => {
          const active = thread.id === activeThreadId;
          return (
            <div
              key={thread.id}
              onClick={() => onSelectThread(thread.id)}
              className={`group flex items-center justify-between px-2.5 py-1.5 rounded-lg text-[13px] cursor-pointer transition-colors ${
                active
                  ? "bg-black/[0.07] dark:bg-white/[0.11] text-zinc-900 dark:text-zinc-100 font-medium"
                  : "text-zinc-600 dark:text-zinc-400 hover:bg-black/[0.04] dark:hover:bg-white/[0.05]"
              }`}
            >
              <span className="truncate pr-1">{thread.title || "新对话"}</span>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onDeleteThread(thread.id);
                }}
                title="删除"
                className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-black/[0.07] dark:hover:bg-white/[0.1] text-zinc-400 hover:text-rose-500 transition-all shrink-0"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            </div>
          );
        })}
      </div>
    </aside>
  );
};
```

## **3.5 `src/components/ExecutionTrace.tsx`（L1 → L2 → L3 三级渐进披露执行轨迹）**

```
import React, { useState } from "react";
import { ChevronRight, Check, Loader2, Terminal } from "lucide-react";
import { ToolCallItem } from "../types";

interface ExecutionTraceProps {
  reasoning?: string;
  toolCalls?: ToolCallItem[];
  isStreaming: boolean;
}

function summarizeArgs(rawArgs: string): string {
  if (!rawArgs) return "";
  try {
    const parsed = JSON.parse(rawArgs);
    const candidate =
      parsed.command ||
      parsed.cmd ||
      parsed.path ||
      parsed.file_path ||
      parsed.query ||
      parsed.url ||
      Object.values(parsed).find((v) => typeof v === "string");
    if (typeof candidate === "string") {
      return candidate.replace(/\s+/g, " ").slice(0, 68);
    }
  } catch {
    return rawArgs.replace(/\s+/g, " ").slice(0, 56);
  }
  return "";
}

export const ExecutionTrace: React.FC<ExecutionTraceProps> = ({
  reasoning,
  toolCalls,
  isStreaming,
}) => {
  // L2 开关：是否展开步骤清单
  const [listOpen, setListOpen] = useState(false);
  // L3 开关：记录具体哪一个 tool callId 被点开查看原始 Input/Output
  const [expandedToolIds, setExpandedToolIds] = useState<
    Record<string, boolean>
  >({});

  const tools = toolCalls || [];
  const hasReasoning = Boolean(reasoning && reasoning.trim().length > 0);
  if (!hasReasoning && tools.length === 0) {
    return null;
  }

  const runningTool = [...tools].reverse().find((t) => t.status === "running");

  const toggleToolDetail = (callId: string) => {
    setExpandedToolIds((prev) => ({ ...prev, [callId]: !prev[callId] }));
  };

  // 构建 L1 单行极简文案
  let summaryLabel = "";
  if (runningTool) {
    const argPreview = summarizeArgs(runningTool.arguments);
    summaryLabel = argPreview
      ? `正在执行 ${runningTool.name} · ${argPreview}`
      : `正在执行 ${runningTool.name}...`;
  } else if (isStreaming && hasReasoning && tools.length === 0) {
    summaryLabel = "正在思考...";
  } else if (tools.length > 0 && hasReasoning) {
    summaryLabel = `已完成思考与 ${tools.length} 项操作`;
  } else if (tools.length > 0) {
    summaryLabel = `已执行 ${tools.length} 项操作`;
  } else {
    summaryLabel = "思考过程";
  }

  const isActivelyWorking =
    Boolean(runningTool) || (isStreaming && hasReasoning && tools.length === 0);

  return (
    <div className="mb-2 select-none">
      {/* L1：无边框极简微字触发器 */}
      <button
        type="button"
        onClick={() => setListOpen((v) => !v)}
        className="inline-flex items-center gap-1.5 py-0.5 text-xs text-zinc-400 hover:text-zinc-600 dark:text-zinc-500 dark:hover:text-zinc-300 transition-colors max-w-full"
      >
        {isActivelyWorking ? (
          <Loader2 className="w-3 h-3 text-amber-500 animate-spin shrink-0" />
        ) : (
          <ChevronRight
            className={`w-3.5 h-3.5 shrink-0 transition-transform ${
              listOpen ? "rotate-90" : ""
            }`}
          />
        )}
        <span className="truncate font-mono text-[11.5px]">{summaryLabel}</span>
      </button>

      {/* L2：一阶展开——轻量时间线清单 */}
      {listOpen && (
        <div className="mt-1.5 ml-1.5 pl-3 border-l border-black/[0.08] dark:border-white/[0.1] space-y-1.5">
          {hasReasoning && (
            <div className="text-xs leading-relaxed text-zinc-500 dark:text-zinc-400 whitespace-pre-wrap selectable-text py-0.5">
              {reasoning}
            </div>
          )}

          {tools.map((tool) => {
            const detailOpen = Boolean(expandedToolIds[tool.callId]);
            const brief = summarizeArgs(tool.arguments);
            return (
              <div key={tool.callId} className="text-xs">
                <button
                  type="button"
                  onClick={() => toggleToolDetail(tool.callId)}
                  className="w-full flex items-center gap-1.5 py-0.5 text-left text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200 transition-colors"
                >
                  {tool.status === "running" ? (
                    <Loader2 className="w-3 h-3 text-amber-500 animate-spin shrink-0" />
                  ) : (
                    <Check className="w-3 h-3 text-emerald-500 shrink-0" />
                  )}
                  <Terminal className="w-3 h-3 opacity-60 shrink-0" />
                  <span className="font-mono font-medium shrink-0">
                    {tool.name}
                  </span>
                  {brief && (
                    <span className="font-mono text-zinc-400 dark:text-zinc-500 truncate">
                      · {brief}
                    </span>
                  )}
                  <ChevronRight
                    className={`w-3 h-3 ml-auto opacity-50 shrink-0 transition-transform ${
                      detailOpen ? "rotate-90" : ""
                    }`}
                  />
                </button>

                {/* L3：二阶展开——原始 JSON 参数与标准输出 */}
                {detailOpen && (
                  <div className="mt-1 mb-1.5 rounded-lg border border-black/[0.06] dark:border-white/[0.08] bg-zinc-50/80 dark:bg-black/25 px-3 py-2 space-y-2 selectable-text">
                    {tool.arguments && (
                      <div>
                        <div className="text-[10px] uppercase tracking-wider text-zinc-400 mb-0.5">
                          Input
                        </div>
                        <pre className="font-mono text-[11px] leading-relaxed text-zinc-700 dark:text-zinc-300 whitespace-pre-wrap break-all max-h-44 overflow-y-auto">
                          {tool.arguments}
                        </pre>
                      </div>
                    )}
                    {tool.output !== undefined && (
                      <div>
                        <div className="text-[10px] uppercase tracking-wider text-zinc-400 mb-0.5">
                          Output
                        </div>
                        <pre className="font-mono text-[11px] leading-relaxed text-zinc-600 dark:text-zinc-400 whitespace-pre-wrap break-all max-h-56 overflow-y-auto">
                          {tool.output || "(empty output)"}
                        </pre>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
```

## **3.6 `src/components/CommandPalette.tsx`（`⌘K` 与 `/` 隐形专家驾驶舱）**

```
import React, { useState, useEffect, useRef, useMemo } from "react";
import {
  Search,
  Plus,
  PanelLeft,
  SlidersHorizontal,
  RefreshCw,
  Server,
  MessageSquare,
} from "lucide-react";
import { ChatThread, ConnectionStatus, ProfilePublic } from "../types";

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  profiles: ProfilePublic[];
  activeProfileId: string;
  connection: ConnectionStatus | null;
  threads: ChatThread[];
  sidebarPinned: boolean;
  onNewChat: () => void;
  onToggleSidebarPin: () => void;
  onSelectProfile: (id: string) => void;
  onSelectThread: (id: string) => void;
  onRefreshHealth: () => void;
  onOpenConfig: () => void;
}

interface PaletteAction {
  id: string;
  label: string;
  hint?: string;
  icon: React.ReactNode;
  run: () => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  onClose,
  profiles,
  activeProfileId,
  connection,
  threads,
  sidebarPinned,
  onNewChat,
  onToggleSidebarPin,
  onSelectProfile,
  onSelectThread,
  onRefreshHealth,
  onOpenConfig,
}) => {
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQuery("");
      setSelectedIndex(0);
      setTimeout(() => inputRef.current?.focus(), 10);
    }
  }, [open]);

  const actions = useMemo<PaletteAction[]>(() => {
    const list: PaletteAction[] = [
      {
        id: "new-chat",
        label: "新建对话",
        hint: "⌘N",
        icon: <Plus className="w-4 h-4" />,
        run: () => {
          onNewChat();
          onClose();
        },
      },
      {
        id: "toggle-sidebar",
        label: sidebarPinned ? "收起历史侧边栏" : "固定显示历史侧边栏",
        hint: "⌘B",
        icon: <PanelLeft className="w-4 h-4" />,
        run: () => {
          onToggleSidebarPin();
          onClose();
        },
      },
      {
        id: "open-config",
        label: "编辑 config.toml 节点与密钥配置",
        hint: "⌘,",
        icon: <SlidersHorizontal className="w-4 h-4" />,
        run: () => {
          onOpenConfig();
          onClose();
        },
      },
      {
        id: "refresh-health",
        label: "重新检测 Hermes 连接与 SSH 隧道状态",
        hint: connection?.ok
          ? `${connection.latencyMs ?? "-"}ms`
          : "未连通",
        icon: <RefreshCw className="w-4 h-4" />,
        run: () => {
          onRefreshHealth();
          onClose();
        },
      },
    ];

    profiles.forEach((p) => {
      const isCurrent = p.id === activeProfileId;
      list.push({
        id: `profile-${p.id}`,
        label: `切换节点：${p.name}${p.hasSshTunnel ? " (SSH)" : ""}`,
        hint: isCurrent ? "当前节点" : p.model,
        icon: <Server className="w-4 h-4" />,
        run: () => {
          if (!isCurrent) onSelectProfile(p.id);
          onClose();
        },
      });
    });

    threads.slice(0, 15).forEach((t) => {
      list.push({
        id: `thread-${t.id}`,
        label: `跳转对话：${t.title || "新对话"}`,
        hint: "历史",
        icon: <MessageSquare className="w-4 h-4" />,
        run: () => {
          onSelectThread(t.id);
          onClose();
        },
      });
    });

    const q = query.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (a) =>
        a.label.toLowerCase().includes(q) ||
        (a.hint && a.hint.toLowerCase().includes(q))
    );
  }, [
    query,
    sidebarPinned,
    connection,
    profiles,
    activeProfileId,
    threads,
    onNewChat,
    onToggleSidebarPin,
    onOpenConfig,
    onRefreshHealth,
    onSelectProfile,
    onSelectThread,
    onClose,
  ]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  if (!open) return null;

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelectedIndex((i) => (actions.length ? (i + 1) % actions.length : 0));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelectedIndex((i) =>
        actions.length ? (i - 1 + actions.length) % actions.length : 0
      );
    } else if (e.key === "Enter" && actions[selectedIndex]) {
      e.preventDefault();
      actions[selectedIndex].run();
    }
  };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 bg-black/20 dark:bg-black/45 backdrop-blur-[2px] flex items-start justify-center pt-[16vh] px-4 select-none"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
        className="w-full max-w-lg rounded-2xl bg-white/95 dark:bg-zinc-900/95 backdrop-blur-2xl shadow-2xl border border-black/[0.08] dark:border-white/[0.1] overflow-hidden"
      >
        <div className="flex items-center gap-2.5 px-4 py-3 border-b border-black/[0.06] dark:border-white/[0.08]">
          <Search className="w-4 h-4 text-zinc-400 shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索命令、切换节点或查找历史对话..."
            className="w-full bg-transparent text-sm text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none"
          />
        </div>

        <div className="max-h-72 overflow-y-auto p-1.5 space-y-0.5">
          {actions.length === 0 ? (
            <div className="py-6 text-center text-xs text-zinc-400">
              无匹配命令
            </div>
          ) : (
            actions.map((item, idx) => {
              const active = idx === selectedIndex;
              return (
                <button
                  key={item.id}
                  type="button"
                  onMouseEnter={() => setSelectedIndex(idx)}
                  onClick={item.run}
                  className={`w-full flex items-center justify-between px-3 py-2 rounded-xl text-left text-[13px] transition-colors ${
                    active
                      ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                      : "text-zinc-700 dark:text-zinc-300"
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0 pr-3">
                    <span className="opacity-75 shrink-0">{item.icon}</span>
                    <span className="truncate">{item.label}</span>
                  </div>
                  {item.hint && (
                    <span
                      className={`text-[11px] font-mono shrink-0 ${
                        active
                          ? "text-zinc-300 dark:text-zinc-600"
                          : "text-zinc-400 dark:text-zinc-500"
                      }`}
                    >
                      {item.hint}
                    </span>
                  )}
                </button>
              );
            })
          )}
        </div>

        {/* 底部内聚诊断栏：平时零打扰，按需一眼看清节点健康度 */}
        <div className="px-4 py-2 border-t border-black/[0.05] dark:border-white/[0.07] bg-black/[0.015] dark:bg-white/[0.02] flex items-center justify-between text-[11px] text-zinc-400">
          <span className="truncate">
            {connection?.ok
              ? `● 已连接 · ${connection.activeModel}${
                  connection.latencyMs !== null
                    ? ` · ${connection.latencyMs}ms`
                    : ""
                }`
              : `● 未连接 · ${connection?.error || "请检查 Hermes API Server"}`}
          </span>
          <span className="font-mono text-[10px] shrink-0">↑↓ 选择 · ↵ 执行</span>
        </div>
      </div>
    </div>
  );
};
```

## **3.7 `src/components/MarkdownRenderer.tsx`**

```
import React, { useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Highlight, themes } from "prism-react-renderer";
import { Check, Copy } from "lucide-react";

interface CodeBlockProps {
  language: string;
  code: string;
}

const CodeBlock: React.FC<CodeBlockProps> = ({ language, code }) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    await navigator.clipboard.writeText(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div className="my-3 rounded-xl overflow-hidden border border-black/[0.08] dark:border-white/[0.09] bg-[#1c1c1e]">
      <div className="flex items-center justify-between px-3.5 py-1.5 bg-white/[0.04] border-b border-white/[0.06] text-[11px] text-zinc-400 select-none">
        <span className="font-mono">{language || "text"}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="flex items-center gap-1 hover:text-zinc-100 transition-colors"
        >
          {copied ? (
            <>
              <Check className="w-3.5 h-3.5 text-emerald-400" />
              <span className="text-emerald-400">已复制</span>
            </>
          ) : (
            <>
              <Copy className="w-3.5 h-3.5" />
              <span>复制</span>
            </>
          )}
        </button>
      </div>
      <Highlight
        theme={themes.vsDark}
        code={code.replace(/\n$/, "")}
        language={language || "tsx"}
      >
        {({ style, tokens, getLineProps, getTokenProps }) => (
          <pre
            style={{ ...style, backgroundColor: "transparent" }}
            className="p-3.5 overflow-x-auto text-[12.5px] leading-relaxed font-mono m-0"
          >
            {tokens.map((line, i) => (
              <div key={i} {...getLineProps({ line })}>
                {line.map((token, key) => (
                  <span key={key} {...getTokenProps({ token })} />
                ))}
              </div>
            ))}
          </pre>
        )}
      </Highlight>
    </div>
  );
};

interface MarkdownRendererProps {
  content: string;
}

export const MarkdownRenderer: React.FC<MarkdownRendererProps> = ({
  content,
}) => {
  return (
    <div className="selectable-text text-[14.5px] leading-7 text-zinc-800 dark:text-zinc-200 space-y-3 break-words">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          p: ({ children }) => <p className="my-2 leading-7">{children}</p>,
          ul: ({ children }) => (
            <ul className="list-disc pl-5 my-2 space-y-1">{children}</ul>
          ),
          ol: ({ children }) => (
            <ol className="list-decimal pl-5 my-2 space-y-1">{children}</ol>
          ),
          li: ({ children }) => <li className="leading-7">{children}</li>,
          h1: ({ children }) => (
            <h1 className="text-lg font-semibold mt-4 mb-2 text-zinc-900 dark:text-zinc-100">
              {children}
            </h1>
          ),
          h2: ({ children }) => (
            <h2 className="text-base font-semibold mt-4 mb-1.5 text-zinc-900 dark:text-zinc-100">
              {children}
            </h2>
          ),
          h3: ({ children }) => (
            <h3 className="text-sm font-semibold mt-3 mb-1 text-zinc-900 dark:text-zinc-100">
              {children}
            </h3>
          ),
          blockquote: ({ children }) => (
            <blockquote className="border-l-2 border-zinc-300 dark:border-zinc-700 pl-3.5 my-2.5 text-zinc-600 dark:text-zinc-400">
              {children}
            </blockquote>
          ),
          a: ({ href, children }) => (
            <a
              href={href}
              target="_blank"
              rel="noreferrer"
              className="text-blue-600 dark:text-blue-400 underline underline-offset-2"
            >
              {children}
            </a>
          ),
          table: ({ children }) => (
            <div className="my-3 overflow-x-auto rounded-lg border border-black/[0.08] dark:border-white/[0.1]">
              <table className="w-full text-left border-collapse text-xs">
                {children}
              </table>
            </div>
          ),
          thead: ({ children }) => (
            <thead className="bg-black/[0.04] dark:bg-white/[0.05] text-zinc-700 dark:text-zinc-300">
              {children}
            </thead>
          ),
          th: ({ children }) => (
            <th className="px-3 py-2 font-medium border-b border-black/[0.07] dark:border-white/[0.08]">
              {children}
            </th>
          ),
          td: ({ children }) => (
            <td className="px-3 py-2 border-b border-black/[0.05] dark:border-white/[0.05]">
              {children}
            </td>
          ),
          code: ({ className, children, ...props }) => {
            const match = /language-(\w+)/.exec(className || "");
            const raw = String(children ?? "");
            const isBlock = Boolean(match) || raw.includes("\n");
            if (isBlock) {
              return <CodeBlock language={match?.[1] || ""} code={raw} />;
            }
            return (
              <code
                className="px-1.5 py-0.5 rounded-md bg-black/[0.05] dark:bg-white/[0.1] font-mono text-[12.5px] text-zinc-800 dark:text-zinc-200"
                {...props}
              >
                {children}
              </code>
            );
          },
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
};
```

## **3.8 `src/components/MessageItem.tsx`**

```
import React, { useState } from "react";
import { Check, Copy, AlertCircle } from "lucide-react";
import { ChatMessage } from "../types";
import { ExecutionTrace } from "./ExecutionTrace";
import { MarkdownRenderer } from "./MarkdownRenderer";

interface MessageItemProps {
  message: ChatMessage;
}

export const MessageItem: React.FC<MessageItemProps> = React.memo(
  ({ message }) => {
    const [copied, setCopied] = useState(false);

    const handleCopy = async () => {
      await navigator.clipboard.writeText(message.content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    };

    if (message.role === "user") {
      return (
        <div className="flex justify-end py-2.5">
          <div className="max-w-[80%] px-4 py-2.5 rounded-2xl bg-zinc-900 text-zinc-50 dark:bg-zinc-100 dark:text-zinc-900 text-[14.5px] leading-relaxed whitespace-pre-wrap break-words selectable-text">
            {message.content}
          </div>
        </div>
      );
    }

    const hasTrace =
      Boolean(message.reasoning) ||
      Boolean(message.toolCalls && message.toolCalls.length > 0);

    return (
      <div className="group py-3">
        <ExecutionTrace
          reasoning={message.reasoning}
          toolCalls={message.toolCalls}
          isStreaming={message.status === "streaming"}
        />

        {message.content ? (
          <MarkdownRenderer content={message.content} />
        ) : message.status === "streaming" && !hasTrace ? (
          <div className="flex items-center gap-1.5 py-1 text-xs text-zinc-400">
            <span className="w-1.5 h-1.5 rounded-full bg-zinc-400 animate-pulse" />
          </div>
        ) : null}

        {message.status === "error" && message.errorMessage && (
          <div className="mt-2 px-3 py-2 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-600 dark:text-rose-400 text-xs flex items-start gap-2 selectable-text">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span className="break-all">{message.errorMessage}</span>
          </div>
        )}

        {message.content && message.status !== "streaming" && (
          <div className="mt-1 h-5 flex items-center opacity-0 group-hover:opacity-100 transition-opacity">
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1 text-[11px] text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 transition-colors"
            >
              {copied ? (
                <>
                  <Check className="w-3 h-3 text-emerald-500" />
                  <span>已复制</span>
                </>
              ) : (
                <>
                  <Copy className="w-3 h-3" />
                  <span>复制</span>
                </>
              )}
            </button>
          </div>
        )}
      </div>
    );
  }
);
```

## **3.9 `src/components/MessageList.tsx`**

```
import React, { useRef, useEffect, useState, useCallback } from "react";
import { ArrowDown } from "lucide-react";
import { ChatMessage } from "../types";
import { MessageItem } from "./MessageItem";

interface MessageListProps {
  messages: ChatMessage[];
}

export const MessageList: React.FC<MessageListProps> = ({ messages }) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [userScrolledUp, setUserScrolledUp] = useState(false);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = "auto") => {
    const el = containerRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior });
    setUserScrolledUp(false);
  }, []);

  const handleScroll = () => {
    const el = containerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setUserScrolledUp(distanceFromBottom > 90);
  };

  const lastMsg = messages[messages.length - 1];
  useEffect(() => {
    if (!userScrolledUp) {
      scrollToBottom("auto");
    }
  }, [
    messages.length,
    lastMsg?.content,
    lastMsg?.toolCalls?.length,
    userScrolledUp,
    scrollToBottom,
  ]);

  return (
    <div className="relative flex-1 min-h-0">
      <div
        ref={containerRef}
        onScroll={handleScroll}
        className="h-full overflow-y-auto px-6 py-3"
      >
        <div className="max-w-2xl mx-auto pb-4">
          {messages.map((msg) => (
            <MessageItem key={msg.id} message={msg} />
          ))}
        </div>
      </div>

      {userScrolledUp && (
        <button
          type="button"
          onClick={() => scrollToBottom("smooth")}
          className="absolute bottom-3 left-1/2 -translate-x-1/2 px-3 py-1 rounded-full bg-white/95 dark:bg-zinc-800/95 border border-black/[0.08] dark:border-white/[0.1] shadow-md text-xs text-zinc-600 dark:text-zinc-200 flex items-center gap-1 hover:scale-105 transition-transform"
        >
          <ArrowDown className="w-3.5 h-3.5" />
          <span>回到底部</span>
        </button>
      )}
    </div>
  );
};
```

## **3.10 `src/components/Composer.tsx`（双态渐进输入框：支持 Stage-0 居中聚焦与 `/` 命令唤起）**

```
import React, { useState, useRef, useEffect } from "react";
import { ArrowUp, Square } from "lucide-react";

interface ComposerProps {
  centered: boolean;
  familiarLevel: number;
  isStreaming: boolean;
  onSend: (text: string) => void;
  onCancel: () => void;
  onOpenCommandPalette: () => void;
}

export const Composer: React.FC<ComposerProps> = ({
  centered,
  familiarLevel,
  isStreaming,
  onSend,
  onCancel,
  onOpenCommandPalette,
}) => {
  const [input, setInput] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [input]);

  useEffect(() => {
    textareaRef.current?.focus();
  }, [centered]);

  const submit = () => {
    const trimmed = input.trim();
    if (!trimmed || isStreaming) return;
    onSend(trimmed);
    setInput("");
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // 铁律：拦截 macOS 中文输入法候选词上屏回车
    if (e.nativeEvent.isComposing || e.keyCode === 229) {
      return;
    }
    // 空输入框按 "/" 直接唤出命令面板
    if (
      input.length === 0 &&
      e.key === "/" &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey
    ) {
      e.preventDefault();
      onOpenCommandPalette();
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submit();
    } else if (e.key === "Escape" && isStreaming) {
      e.preventDefault();
      onCancel();
    }
  };

  // 渐进式占位文案：新手期零噪音，满 3 次对话后轻声提示高阶入口
  const placeholder =
    familiarLevel >= 3
      ? "发消息给 Hermes... (输入 / 或按 ⌘K 唤出命令)"
      : "发消息给 Hermes...";

  return (
    <div className={centered ? "w-full max-w-xl mx-auto px-6" : "shrink-0 px-6 pb-5 pt-1.5"}>
      <div className={centered ? "" : "max-w-2xl mx-auto"}>
        <div className="relative flex items-end gap-2 rounded-2xl border border-black/[0.09] dark:border-white/[0.11] bg-white dark:bg-zinc-900/95 px-3.5 py-2.5 shadow-sm focus-within:border-zinc-400 dark:focus-within:border-zinc-600 transition-all">
          <textarea
            ref={textareaRef}
            rows={1}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={placeholder}
            className="flex-1 max-h-[180px] resize-none bg-transparent text-[14.5px] leading-6 text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus:outline-none selectable-text"
          />

          {isStreaming ? (
            <button
              type="button"
              onClick={onCancel}
              title="停止生成 (Esc)"
              className="w-7 h-7 rounded-xl bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 flex items-center justify-center shrink-0 hover:opacity-90 transition-opacity"
            >
              <Square className="w-3 h-3 fill-current" />
            </button>
          ) : (
            <button
              type="button"
              onClick={submit}
              disabled={!input.trim()}
              title="发送 (Enter)"
              className="w-7 h-7 rounded-xl bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 flex items-center justify-center shrink-0 disabled:opacity-20 transition-opacity"
            >
              <ArrowUp className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
```

## **3.11 `src/App.tsx`（渐进式全局状态机与流式合并中枢）**

```
import React, { useState, useEffect, useRef, useCallback } from "react";
import { invoke, Channel } from "@tauri-apps/api/core";
import {
  BootstrapState,
  ChatMessage,
  ChatThread,
  ConnectionStatus,
  ProfilePublic,
  StreamEvent,
} from "./types";
import { Sidebar } from "./components/Sidebar";
import { TitleBar } from "./components/TitleBar";
import { MessageList } from "./components/MessageList";
import { Composer } from "./components/Composer";
import { CommandPalette } from "./components/CommandPalette";

const STORAGE_KEY = "hermes_lite_threads_v2";

function loadStoredThreads(): ChatThread[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export const App: React.FC = () => {
  // 默认不展开常驻侧边栏，保证首屏极致纯净
  const [sidebarPinned, setSidebarPinned] = useState(false);
  const [sidebarPeekOpen, setSidebarPeekOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);

  const [profiles, setProfiles] = useState<ProfilePublic[]>([]);
  const [activeProfileId, setActiveProfileId] = useState<string>("local");
  const [connection, setConnection] = useState<ConnectionStatus | null>(null);
  const [checkingHealth, setCheckingHealth] = useState(false);

  const [threads, setThreads] = useState<ChatThread[]>(loadStoredThreads);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [activeRequestId, setActiveRequestId] = useState<string | null>(null);

  const pendingTextRef = useRef("");
  const pendingReasoningRef = useRef("");
  const rafIdRef = useRef<number | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(threads));
    } catch {
      // 忽略超限写入错误
    }
  }, [threads]);

  const refreshHealth = useCallback(async () => {
    setCheckingHealth(true);
    try {
      const boot = await invoke<BootstrapState>("get_bootstrap_state");
      setProfiles(boot.profiles);
      setActiveProfileId(boot.activeProfileId);
      const status = await invoke<ConnectionStatus>("check_health");
      setConnection(status);
    } catch (err) {
      setConnection({
        ok: false,
        latencyMs: null,
        activeModel: "hermes-agent",
        error: String(err),
      });
    } finally {
      setCheckingHealth(false);
    }
  }, []);

  useEffect(() => {
    refreshHealth();
  }, [refreshHealth]);

  const handleSelectProfile = async (profileId: string) => {
    setActiveProfileId(profileId);
    setActiveThreadId(null);
    setCheckingHealth(true);
    try {
      const status = await invoke<ConnectionStatus>("switch_profile", {
        profileId,
      });
      setConnection(status);
    } catch (err) {
      setConnection({
        ok: false,
        latencyMs: null,
        activeModel: "hermes-agent",
        error: String(err),
      });
    } finally {
      setCheckingHealth(false);
    }
  };

  const handleNewChat = useCallback(() => {
    setActiveThreadId(null);
  }, []);

  const handleDeleteThread = (id: string) => {
    setThreads((prev) => {
      const next = prev.filter((t) => t.id !== id);
      if (activeThreadId === id) {
        setActiveThreadId(null);
      }
      return next;
    });
  };

  const handleOpenConfig = useCallback(async () => {
    await invoke("open_config_in_editor");
  }, []);

  const handleCancelStream = useCallback(async () => {
    if (!activeRequestId) return;
    const reqId = activeRequestId;
    setActiveRequestId(null);
    await invoke("cancel_stream", { requestId: reqId });
    setThreads((prev) =>
      prev.map((t) => ({
        ...t,
        messages: t.messages.map((m) =>
          m.status === "streaming" ? { ...m, status: "cancelled" } : m
        ),
      }))
    );
  }, [activeRequestId]);

  // 全局键盘快捷键：⌘K 命令面板、⌘B 切换侧边栏、⌘N 新对话、⌘, 编辑配置、Esc 停止生成
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      } else if (e.metaKey && e.key.toLowerCase() === "b") {
        e.preventDefault();
        setSidebarPeekOpen(false);
        setSidebarPinned((v) => !v);
      } else if (e.metaKey && e.key.toLowerCase() === "n") {
        e.preventDefault();
        setPaletteOpen(false);
        handleNewChat();
      } else if (e.metaKey && e.key === ",") {
        e.preventDefault();
        handleOpenConfig();
      } else if (e.key === "Escape" && !paletteOpen && activeRequestId) {
        e.preventDefault();
        handleCancelStream();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeRequestId, paletteOpen, handleCancelStream, handleNewChat, handleOpenConfig]);

  const handleSend = async (prompt: string) => {
    if (activeRequestId) return;

    const now = Date.now();
    let threadId = activeThreadId;
    let previousResponseId: string | null = null;

    const existing = threads.find(
      (t) => t.id === threadId && t.profileId === activeProfileId
    );

    if (existing) {
      previousResponseId = existing.lastResponseId;
    } else {
      threadId = `th_${now}`;
      setActiveThreadId(threadId);
    }

    const userMsg: ChatMessage = {
      id: `u_${now}`,
      role: "user",
      content: prompt,
      status: "done",
      createdAt: now,
    };

    const assistantMsgId = `a_${now + 1}`;
    const assistantMsg: ChatMessage = {
      id: assistantMsgId,
      role: "assistant",
      content: "",
      reasoning: "",
      toolCalls: [],
      status: "streaming",
      createdAt: now + 1,
    };

    const targetThreadId = threadId!;
    setThreads((prev) => {
      const found = prev.some((t) => t.id === targetThreadId);
      if (!found) {
        const newThread: ChatThread = {
          id: targetThreadId,
          title: prompt.slice(0, 32),
          profileId: activeProfileId,
          lastResponseId: null,
          messages: [userMsg, assistantMsg],
          updatedAt: now,
        };
        return [newThread, ...prev];
      }
      return prev.map((t) =>
        t.id === targetThreadId
          ? {
              ...t,
              updatedAt: now,
              messages: [...t.messages, userMsg, assistantMsg],
            }
          : t
      );
    });

    const requestId = `req_${now}`;
    setActiveRequestId(requestId);
    pendingTextRef.current = "";
    pendingReasoningRef.current = "";

    const flushPendingDeltas = () => {
      rafIdRef.current = null;
      const textChunk = pendingTextRef.current;
      const reasoningChunk = pendingReasoningRef.current;
      if (!textChunk && !reasoningChunk) return;
      pendingTextRef.current = "";
      pendingReasoningRef.current = "";

      setThreads((prev) =>
        prev.map((t) => {
          if (t.id !== targetThreadId) return t;
          return {
            ...t,
            messages: t.messages.map((m) =>
              m.id === assistantMsgId
                ? {
                    ...m,
                    content: m.content + textChunk,
                    reasoning: (m.reasoning || "") + reasoningChunk,
                  }
                : m
            ),
          };
        })
      );
    };

    const scheduleFlush = () => {
      if (rafIdRef.current === null) {
        rafIdRef.current = requestAnimationFrame(flushPendingDeltas);
      }
    };

    const onEvent = new Channel<StreamEvent>();
    onEvent.onmessage = (ev) => {
      switch (ev.type) {
        case "started": {
          setThreads((prev) =>
            prev.map((t) =>
              t.id === targetThreadId && ev.responseId
                ? { ...t, lastResponseId: ev.responseId }
                : t
            )
          );
          break;
        }
        case "text_delta": {
          pendingTextRef.current += ev.delta;
          scheduleFlush();
          break;
        }
        case "reasoning_delta": {
          pendingReasoningRef.current += ev.delta;
          scheduleFlush();
          break;
        }
        case "tool_call_started": {
          flushPendingDeltas();
          setThreads((prev) =>
            prev.map((t) => {
              if (t.id !== targetThreadId) return t;
              return {
                ...t,
                messages: t.messages.map((m) => {
                  if (m.id !== assistantMsgId) return m;
                  const list = [...(m.toolCalls || [])];
                  const idx = list.findIndex((c) => c.callId === ev.callId);
                  if (idx >= 0) {
                    list[idx] = {
                      ...list[idx],
                      name: ev.name || list[idx].name,
                      arguments: ev.arguments || list[idx].arguments,
                    };
                  } else {
                    list.push({
                      callId: ev.callId,
                      name: ev.name,
                      arguments: ev.arguments,
                      status: "running",
                    });
                  }
                  return { ...m, toolCalls: list };
                }),
              };
            })
          );
          break;
        }
        case "tool_call_args_delta": {
          setThreads((prev) =>
            prev.map((t) => {
              if (t.id !== targetThreadId) return t;
              return {
                ...t,
                messages: t.messages.map((m) => {
                  if (m.id !== assistantMsgId) return m;
                  const list = (m.toolCalls || []).map((c) =>
                    c.callId === ev.callId
                      ? { ...c, arguments: c.arguments + ev.delta }
                      : c
                  );
                  return { ...m, toolCalls: list };
                }),
              };
            })
          );
          break;
        }
        case "tool_call_finished": {
          setThreads((prev) =>
            prev.map((t) => {
              if (t.id !== targetThreadId) return t;
              return {
                ...t,
                messages: t.messages.map((m) => {
                  if (m.id !== assistantMsgId) return m;
                  const list = (m.toolCalls || []).map((c) =>
                    c.callId === ev.callId
                      ? { ...c, output: ev.output, status: "done" as const }
                      : c
                  );
                  return { ...m, toolCalls: list };
                }),
              };
            })
          );
          break;
        }
        case "completed": {
          flushPendingDeltas();
          setActiveRequestId(null);
          setThreads((prev) =>
            prev.map((t) => {
              if (t.id !== targetThreadId) return t;
              return {
                ...t,
                lastResponseId: ev.responseId || t.lastResponseId,
                messages: t.messages.map((m) =>
                  m.id === assistantMsgId
                    ? {
                        ...m,
                        responseId: ev.responseId,
                        status: "done",
                        toolCalls: (m.toolCalls || []).map((c) => ({
                          ...c,
                          status: "done",
                        })),
                      }
                    : m
                ),
              };
            })
          );
          break;
        }
        case "error": {
          flushPendingDeltas();
          setActiveRequestId(null);
          setThreads((prev) =>
            prev.map((t) => {
              if (t.id !== targetThreadId) return t;
              return {
                ...t,
                messages: t.messages.map((m) =>
                  m.id === assistantMsgId
                    ? { ...m, status: "error", errorMessage: ev.message }
                    : m
                ),
              };
            })
          );
          break;
        }
      }
    };

    try {
      await invoke("send_message", {
        requestId,
        prompt,
        previousResponseId,
        onEvent,
      });
    } catch (err) {
      flushPendingDeltas();
      setActiveRequestId(null);
      setThreads((prev) =>
        prev.map((t) => {
          if (t.id !== targetThreadId) return t;
          return {
            ...t,
            messages: t.messages.map((m) =>
              m.id === assistantMsgId
                ? { ...m, status: "error", errorMessage: String(err) }
                : m
            ),
          };
        })
      );
    }
  };

  const visibleThreads = threads.filter(
    (t) => t.profileId === activeProfileId
  );
  const currentThread =
    visibleThreads.find((t) => t.id === activeThreadId) || null;
  const currentMessages = currentThread?.messages || [];
  const isStageZeroEmpty = currentMessages.length === 0;
  const canUnlockHistoryNav = visibleThreads.length >= 2 || sidebarPinned;

  return (
    <div className="h-screen w-screen flex overflow-hidden bg-transparent text-zinc-900 dark:text-zinc-100">
      {/* 常驻态毛玻璃侧边栏（仅用户主动固定时占宽） */}
      {sidebarPinned && (
        <Sidebar
          mode="pinned"
          threads={visibleThreads}
          activeThreadId={currentThread?.id || null}
          onSelectThread={setActiveThreadId}
          onDeleteThread={handleDeleteThread}
          onTogglePin={() => setSidebarPinned(false)}
        />
      )}

      {/* 左边缘 10px 隐形悬停感应区：满 2 条历史会话后自动激活边缘抽屉 */}
      {!sidebarPinned && visibleThreads.length >= 2 && (
        <div
          onMouseEnter={() => setSidebarPeekOpen(true)}
          className="fixed left-0 top-11 bottom-0 w-2.5 z-30"
        />
      )}

      {/* 悬停态浮动毛玻璃抽屉 */}
      {!sidebarPinned && sidebarPeekOpen && visibleThreads.length >= 2 && (
        <Sidebar
          mode="floating"
          threads={visibleThreads}
          activeThreadId={currentThread?.id || null}
          onSelectThread={(id) => {
            setActiveThreadId(id);
            setSidebarPeekOpen(false);
          }}
          onDeleteThread={handleDeleteThread}
          onTogglePin={() => {
            setSidebarPeekOpen(false);
            setSidebarPinned(true);
          }}
          onMouseLeaveFloating={() => setSidebarPeekOpen(false)}
        />
      )}

      {/* 主舞台 */}
      <main className="flex-1 min-w-0 h-full flex flex-col bg-white/95 dark:bg-[#141416]/95 backdrop-blur-md">
        <TitleBar
          canShowSidebarToggle={canUnlockHistoryNav}
          sidebarPinned={sidebarPinned}
          onToggleSidebar={() => {
            setSidebarPeekOpen(false);
            setSidebarPinned((v) => !v);
          }}
          profiles={profiles}
          activeProfileId={activeProfileId}
          connection={connection}
          checkingHealth={checkingHealth}
          hasActiveMessages={!isStageZeroEmpty}
          onNewChat={handleNewChat}
          onOpenCommandPalette={() => setPaletteOpen(true)}
        />

        {isStageZeroEmpty ? (
          /* Stage 0：究极简洁居中聚焦态 */
          <div className="flex-1 flex flex-col items-center justify-center pb-[12vh] select-none">
            <h1 className="text-xl font-medium tracking-tight text-zinc-800 dark:text-zinc-200 mb-6">
              Hermes
            </h1>
            <Composer
              centered={true}
              familiarLevel={threads.length}
              isStreaming={Boolean(activeRequestId)}
              onSend={handleSend}
              onCancel={handleCancelStream}
              onOpenCommandPalette={() => setPaletteOpen(true)}
            />
          </div>
        ) : (
          /* Stage 1+：沉浸阅读与底部输入流 */
          <>
            <MessageList messages={currentMessages} />
            <Composer
              centered={false}
              familiarLevel={threads.length}
              isStreaming={Boolean(activeRequestId)}
              onSend={handleSend}
              onCancel={handleCancelStream}
              onOpenCommandPalette={() => setPaletteOpen(true)}
            />
          </>
        )}
      </main>

      {/* Stage 2：隐形专家命令面板 (⌘K 或 /) */}
      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        profiles={profiles}
        activeProfileId={activeProfileId}
        connection={connection}
        threads={visibleThreads}
        sidebarPinned={sidebarPinned}
        onNewChat={handleNewChat}
        onToggleSidebarPin={() => setSidebarPinned((v) => !v)}
        onSelectProfile={handleSelectProfile}
        onSelectThread={setActiveThreadId}
        onRefreshHealth={refreshHealth}
        onOpenConfig={handleOpenConfig}
      />
    </div>
  );
};

export default App;
```

## **3.12 `src/main.tsx`**

```
import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./index.css";

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
```

