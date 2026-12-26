# **HermesLite 01：设计方案文档（红蓝对抗与渐进式极简版）**

# **1\. 核心设计哲学：究极简洁与渐进式披露（Progressive Disclosure）**

**项目名称**：`HermesLite`（macOS 原生轻量级 Hermes Agent 桌面客户端）

**第一性原理**：  
一个优秀的桌面客户端，**第 0 秒打开时应当是究极简洁的**——不向用户倾倒系统设计者自以为重要的状态灯、延迟探针、空列表和配置开关；**随着对话轮次增加、历史积累与熟练度提升，复杂能力才按需、分层、自然地浮现**。

# **2\. 红蓝对抗复盘（Red Team vs. Blue Team）**

围绕"初始究极简洁 → 随使用渐进显影"的准则，对初代传统双栏客户端方案进行红蓝对抗裁决：

| 对抗维度 | 红方批判（痛击"系统设计者自嗨"） | 蓝方防守（不可妥协的工程底线） | 最终架构裁决（渐进式显影机制） |
| :---- | :---- | :---- | :---- |
| **首屏布局与侧边栏** | 首次启动一条消息都没发，左边就杵着 240px 空侧栏写"暂无历史对话"，浪费空间且充满后台管理感。 | 多会话切换是高频刚需，彻底砍掉侧边栏会导致多任务找回困难。 | **按会话数解锁 \+ 边缘悬停抽屉**：默认收起侧栏；当历史会话 `< 2` 条时连侧栏按钮都隐藏。满 2 条会话后解锁左上角入口与**左边缘 10px 悬停滑出抽屉**，按 `⌘B` 可固定常驻。 |
| **连接状态与节点切换** | 90% 时间用户只连默认本地节点且连接正常，顶栏却永远挂着绿灯、`SSH` 标签、`12ms` 延迟和下拉框，把运维监控画在用户脸上。 | 远端 SSH 隧道断连或 API Key 填错时绝对不能"静默装死"；多机用户确实需要切节点。 | **异常驱动显影 \+ 多节点自动解锁**：单节点且连接健康时，顶栏**零状态灯、零节点胶囊**（只留红绿灯与纯净拖拽区）。仅当**连接异常**时浮现红色可点击排障胶囊，或当 `config.toml` 配置了 `>= 2` 个节点时才显示切换胶囊；实时延迟收纳进 `⌘K` 面板。 |
| **新建按钮与空状态** | 用户明明正处在空白新会话界面，右上角还挂着 `+ 新建对话` 按钮，中间还堆一大段快捷键说教文案，视觉冗余。 | 进入长对话后需要一键开启新上下文。 | **Stage 0 居中聚焦态**：空会话时输入框垂直居中于视觉黄金轴，隐藏右上角 `+` 按钮与说教段落；发出第 1 条消息后输入框沉降到底部，右上角才浮现 `+` 按钮。 |
| **工具调用与思考流** | Agent 连续执行 6 条终端命令就在界面叠 6 个带边框灰盒子，过程噪音喧宾夺主，割裂正文阅读。 | 开发者排错时必须能看到精确的命令参数与标准输出（stdout）。 | **三级渐进披露（`ExecutionTrace`）**：L1 默认仅显示**单行无边框微字**（运行中动态刷新当前步骤，完成后坍缩为 `已执行 N 项操作 ▸`）；L2 点击展开步骤清单与思考摘要；L3 再点具体某步才展开原始 Input/Output。 |
| **高阶能力入口** | 把编辑配置、重检健康度、搜索历史全摆在明面会污染界面；全删掉又让熟手无处下手。 | 熟手需要纯键盘零鼠标延迟掌控一切。 | **隐形驾驶舱（`⌘K` / `/` 命令面板） \+ 熟练度提示**：所有低频高阶动作全部收敛进 `⌘K`（空输入框敲 `/` 亦可唤出）。前 2 次会话占位符极简无打扰，累计 `>= 3` 个会话后占位符才轻声提示 `/ 或 ⌘K`。 |

# **3\. 界面三阶段演进状态机（UI Lifecycle Stages）**

* **Stage 0（Day-0 纯粹态：0 历史 / 空会话）**  
  * 画面元素：左上角 macOS 红绿灯 \+ 居中柔和问候标题 \+ 居中悬浮圆角输入框（占位符：`发消息给 Hermes...`）。  
  * 隐藏项：无侧边栏、无侧栏图标、无顶栏节点胶囊、无状态绿灯、无延迟数字、无 `+` 号按钮。  
* **Stage 1（生长态：对话进行中 & 会话积累）**  
  * 发出首条消息：输入框下沉驻留底部，右上角浮现 `+`（新建对话）；工具调用以单行呼吸态动态滚动，完成后坍缩为一行极淡摘要。  
  * 开启第 2 个会话：左上角解锁侧边栏图标，同时激活**窗口最左侧 `10px` 热区悬停预览抽屉**（鼠标靠左滑出毛玻璃历史列表，移开自动收起，点图钉或 `⌘B` 锁定双栏）。  
* **Stage 2（专家态：多节点 / `>= 3` 会话熟手）**  
  * 输入框在累计 3 个会话后轻提示 `发消息给 Hermes... (输入 / 或按 ⌘K)`。  
  * 按 `⌘K` 或在空输入框敲 `/` 弹出 **Command Palette**：支持模糊搜索历史会话、切换本地/远端 SSH Profile、查看当前模型与毫秒延迟、重检连接、一键打开 `config.toml`。  
  * 若用户在 `config.toml` 写入了 2 个及以上 Profile，顶栏自动解锁极简节点胶囊。

# **4\. 给 AI 编码模型（GLM-5.4）的 8 条铁律（防错护栏）**

生成代码时必须逐条遵守，严禁自由发挥：

* **严禁使用 Tauri v1 废弃 API**：前端只能从 `@tauri-apps/api/core` 导入 `invoke` 和 `Channel`；Rust 端只能用 `app.get_webview_window("main")`，严禁用 `get_window`。  
* **严禁创建 Tailwind v3 配置文件**：锁定 Tailwind CSS v4 Vite 插件方案（`@tailwindcss/vite` \+ `@import "tailwindcss";`），严禁生成 `tailwind.config.js` 或 `postcss.config.js`。  
* **严禁同时传 `previous_response_id` 和 `conversation_history`**：对接 Hermes `POST /v1/responses` 时，有 `previous_response_id` 则只传 `model`、`input`、`previous_response_id`、`stream: true`、`store: true`，让 Hermes 服务端作为唯一上下文真相源。  
* **严禁在浏览器前端直接 `fetch` Hermes**：所有 HTTP 与 SSE 流统一走 Rust `reqwest` \+ `tauri::ipc::Channel`，彻底规避 WebView CORS 问题。  
* **严禁使用固定行缓冲区读 SSE**：Hermes `response.completed` 事件可能超过 128KB，Rust 必须用 `eventsource-stream` 按字节流解析。  
* **严禁每个 SSE Token 触发全量重绘**：前端必须用 `requestAnimationFrame` 合并 `text_delta` / `reasoning_delta`，且 `MessageItem` 必须用 `React.memo` 包裹。  
* **严禁遗漏透明毛玻璃与拖拽权限三件套**：`tauri.conf.json` 开启 `"macOSPrivateApi": true` 与 `"transparent": true`；`capabilities/default.json` 包含 `"core:window:allow-start-dragging"`；`index.css` 根节点设 `background: transparent`。  
* **严禁破坏中文输入法（IME）与 `/` 快捷键边界**：监听 `Enter` 发送前必须拦截 `e.nativeEvent.isComposing || e.keyCode === 229`；仅当输入框为空且非 IME 组合态按下 `/` 时才唤出命令面板。

# **5\. 系统架构与固定目录树**

t  
hermes-lite/  
├── index.html  
├── package.json  
├── tsconfig.json  
├── vite.config.ts  
├── src/  
│   ├── main.tsx  
│   ├── index.css  
│   ├── types.ts  
│   ├── App.tsx  
│   └── components/  
│       ├── TitleBar.tsx         \# 渐进式无边框顶栏（按条件显影控件）  
│       ├── Sidebar.tsx          \# 支持左边缘悬停抽屉与常驻固定的毛玻璃侧栏  
│       ├── CommandPalette.tsx   \# ⌘K / 斜杠唤出的隐形高阶命令中枢  
│       ├── ExecutionTrace.tsx   \# L1/L2/L3 三级渐进披露的工具与思考轨迹  
│       ├── MarkdownRenderer.tsx \# GFM 表格 \+ 代码高亮 \+ 一键复制  
│       ├── MessageItem.tsx      \# React.memo 隔离的单条消息视图  
│       ├── MessageList.tsx      \# 智能防打架自动滚底列表  
│       └── Composer.tsx         \# 支持 Stage-0 居中与底部停靠的双态输入框  
└── src-tauri/  
├── Cargo.toml  
├── build.rs  
├── tauri.conf.json  
├── capabilities/  
│   └── default.json  
└── src/  
├── main.rs  
├── lib.rs               \# Tauri Commands 注册、毛玻璃挂载与流中断管理  
├── config.rs            \# \~/.config/hermes-lite/config.toml 读写与脱敏  
├── tunnel.rs            \# SSH 端口转发子进程守护与 TCP 端口探活  
└── hermes.rs            \# /health 探活与 /v1/responses SSE 状态机

````

## 6. 配置文件与前后端 IPC 契约

### 6.1 配置文件路径与格式（`~/.config/hermes-lite/config.toml`）

首次运行若不存在，Rust 自动生成单节点默认文件（触发首屏单节点零胶囊极简态）：

```toml
active_profile = "local"

[[profiles]]
id = "local"
name = "Local Hermes"
base_url = "http://127.0.0.1:8642"
api_key = "change-me-local-dev"
model = "hermes-agent"

# 当用户未来需要连远端机器时，追加第二个 [[profiles]] 即自动解锁多节点切换 UI：
# [[profiles]]
# id = "remote-dev"
# name = "Remote Workstation"
# base_url = "http://127.0.0.1:18642"
# api_key = "your-remote-key"
# model = "hermes-agent"
# ssh_tunnel = "ssh -N -L 18642:127.0.0.1:8642 user@remote-host"
````

## **6.2 Tauri Commands 契约表**

| Command | 前端入参 | 返回值 | 职责说明 |
| :---- | :---- | :---- | :---- |
| `get_bootstrap_state` | 无 | `BootstrapState` | 热重载读取 `config.toml`，返回脱敏后的 Profile 列表与当前激活 ID |
| `check_health` | 无 | `ConnectionStatus` | 确保 SSH 隧道就绪，检测 `/health` 与 `/v1/models` 延迟和认证状态 |
| `switch_profile` | `{ profileId: string }` | `ConnectionStatus` | 切换激活 Profile、落盘保存、切换 SSH 隧道并返回新节点健康状态 |
| `send_message` | `{ requestId, prompt, previousResponseId, onEvent }` | `()` | 调用 `/v1/responses` 流式接口并通过 `Channel<StreamEvent>` 推送增量事件 |
| `cancel_stream` | `{ requestId: string }` | `()` | 调用 `AbortHandle::abort()` 立即切断正在生成的 HTTP SSE 连接 |
| `open_config_in_editor` | 无 | `()` | 调用 macOS `open -t` 在默认文本编辑器打开 `config.toml` |

