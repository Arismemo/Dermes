# **Dermes 09：v0.4.1 状态收敛与 v0.5 双擎 Gateway 架构设计方案文档（GPT-6.3 Astra 专版）**

# **1\. 演进定位与核心架构决策**

## **1.1 项目阶段定位**

Dermes 是面向 Hermes Agent（基准目标版本 `Hermes Agent 1.1.1+`）构建的 macOS 原生渐进式极简桌面客户端（Tauri v2 \+ Rust \+ React \+ TypeScript \+ Tailwind CSS v4）。

在经历了 v0.3.0（Runs/Responses 双模 HTTP 流）、`v0.4.0`（`fc352ff` Bot Mode 与圆桌）以及本地分支 `7da11c5`（双栏会话导航、思考强度、只读会话续聊与进度提示）的迭代后，项目进入决定长期架构上限的关键分水岭：

* **短期必解的交互一致性问题（`v0.4.1` 收敛层）**：从专家分身切回普通新建或普通历史时，二级栏状态、输入框草稿归属与下一条消息的真实发送目标存在耦合漂移隐患；API 通道下的分身 `401`、会话 `409`、插话过晚丢稿以及半程断流丢尾字需要彻底闭环。  
* **长期发展的协议演进问题（`v0.5.0` 引擎层）**：Hermes 上游已将能力重心全面收敛至共享会话网关（`Native Gateway`，WebSocket `/api/ws`，子协议 `hermes-gateway-v1`），而 `API Server (:8642)` 仅作为面向通用第三方网页壳的兼容层保留。若长期只依赖 `API Server`，客户端将始终受困于"每个分身必须单独配 `API_SERVER_KEY` 否则 `401`"、"无法原地续聊 `DESK` / `TUI` 原生会话（触发 `409` 来源写保护）"以及"无法执行原生 `/compact` 压缩与子代理精细控制"三大天花板。

## **1.2 核心战略拍板：Native Gateway 主力优先 \+ API Server 远程兜底的双擎架构**

结合执行模型升级为 **GPT-6.3 Astra（`gpt-6.3-astra`）** 后的长上下文与复杂异步状态机驾驭能力，本方案正式确立 **"前端状态彻底正交化 \+ 后端 `BackendTransport` 双擎并存"** 的总体路线：

1. **引擎一（主力默认）：`NativeGatewayTransport`（`hermes-gateway-v1` over WebSocket `/api/ws`）**  
   * 适用于**本机直连节点**与**具备 CLI 权限的 SSH 远端节点**。  
   * 通过 Hermes 1.1.1 官方公开支持的第三方接入契约 `hermes [-p <bot>] gateway attach --json`（本机）或 `hermes [-p <bot>] gateway tickets --json`（SSH 远端）按系统用户身份动态签发 30 秒一次性交互票据。  
   * **核心收益**：免除给所有专家分身手工补配 `API_SERVER_KEY` 的繁琐配置（零配置开箱即用）；支持原地无缝续聊 `DESK` / `TUI` 历史会话；支持服务端原生 `slash.exec`（如真 `/compact`）、`profiles.list` 实时忙碌态、双向审批与未决轮次（`unknown` admission）恢复。  
2. **引擎二（兼容保底）：`ApiServerTransport`（HTTP \+ SSE `:8642`，即现有 `hermes.rs` \+ `management.rs` 加固版）**  
   * 适用于**纯 HTTP 反向代理节点**、**仅暴露 8642 端口的受限容器**、或**未运行共享网关守护进程的旧版服务端**。  
   * **核心收益**：完整保留现有 150+ 项 Rust 测试验证过的 HTTP/SSE 链路；作为任何环境下随时可一键切换回退的稳定基石。  
3. **前端零耦合统一契约**：  
   * React 视图层不感知底层是 WebSocket JSON-RPC 还是 HTTP SSE，统一消费相同的 Tauri Commands、`StreamEvent`、`SessionsPageResult` 与 `BotsWorkspaceState` 数据结构。

# **2\. 面向 GPT-6.3 Astra 的十条架构与防越界铁律（Guardrails）**

`gpt-6.3-astra` 具备极强的跨文件重构能力，但存在"顺手过度改造 UI（Overreach）"与"对未核实的私有协议边缘字段自信猜测"的典型倾向。在执行本系列文档时，**必须无条件遵守以下 10 条硬性禁令**：

1. **UI 极简冻结令（严禁视觉加戏）**：  
   * 一级侧栏**严禁**添加「历史对话」标题，**严禁**恢复 `Pin / PinOff` 图钉按钮；侧栏开合统一由主顶栏左侧 `PanelLeft` 按钮与 `⌘B` 控制。  
   * 全局**必须只保留唯一一个 `<Composer>` 实例**（切换空状态、加载态、分身态时不得卸载重建），默认占位符固定为 `发消息给 Hermes...`。  
   * **严禁**在主界面顶栏或首屏增加"Gateway / API 协议指示灯"、"连接引擎切换开关"等系统设计者视角的运维控件；协议诊断信息仅允许收纳在 `⌘K` 命令面板底部的单行状态栏中。  
2. **先探后写令（Verify-Before-Coding）**：  
   * 在编写 `native_gateway.rs` 的具体 JSON-RPC 请求与事件反序列化代码前，**必须先在只读模式下检查开发机已安装的 Hermes 1.1.1 源码或 CLI 输出**（如 `hermes gateway attach --help`、`hermes gateway attach --json`、`tui_gateway/` 下的协议定义），以实机契约校准字段名，严禁仅凭预训练记忆臆造未核实字段。  
3. **合规授权与凭据隔离令**：  
   * **严禁**借用原版 Hermes Desktop 的私有登录态或读取其私有插件存储；**严禁**直接打开或读写 `~/.hermes/**/state.db` SQLite 数据库。  
   * **移除** `src-tauri/src/bots.rs` 中未经用户在 Dermes 配置而私自刮取 `~/.hermes/profiles/<bot>/.env` 内 `API_SERVER_KEY` 的逻辑（`bot_gateway_key_in`）。API 模式下仅使用用户在 `~/.config/dermes/config.toml` 显式填写的 `api_key` 及可选 `[profiles.bot_keys]`；Gateway 模式下仅通过官方 `hermes gateway attach / tickets` 命令获取正规票据。  
4. **故障隔离与严禁静默串台令**：  
   * 遇到任何认证失败（`401/403` 或票据拒绝）、分身未路由（`404`）或权限拒绝（`409`），**必须原位如实报错并保留草稿**。  
   * **严禁**在某分身失败时自动改发给 `default` 分身；**严禁**自动切换到其他节点；当用户在 `config.toml` 显式锁定 `transport = "gateway"` 或 `transport = "api"` 时，**严禁**跨引擎静默回退；即便是默认的 `transport = "auto"`，也只允许在连接握手探测阶段决定引擎，**绝不允许在某轮 `prompt.submit` 或 `POST /v1/runs` 已发出后因中途报错而跨引擎自动重发消息**。  
5. **不擅自拉起后台守护进程令**：  
   * 日常健康检查与自动连接调用 `hermes gateway attach --json` 时，**严禁附带 `--start` 或 `--recover` 参数**（防止用户故意关闭网关后被客户端悄悄拉起）。仅当用户在排障卡片或 `⌘K` 中显式点击「启动本机 Hermes 网关」时，才允许执行一次带 `--start` 的命令。  
6. **草稿神圣不可丢弃令**：  
   * 无论是切换节点、切换分身、点主顶栏 `+` 新建、远程历史异步加载完成、运行中插话因回答刚结束被拒（`409 run_not_accepting_steer`），还是只读会话触发 `409` 迁移，用户已输入的文字与已挂载的附件都**绝不能静默丢失**。  
7. **反向 RPC 秒拒防挂起令**：  
   * `hermes-gateway-v1` 是双向 JSON-RPC 通道。除 Dermes 明确实现了 UI 交互的反向请求（如 `approval`）外，凡收到服务端发来的其他带 `id` 与 `method` 的请求帧（如 `display.*`、`preview.*`、`pet.*`、`clarify.*` 等），必须立即同步回复标准 JSON-RPC `-32601 Method not found` 错误帧，**严禁静默忽略导致服务端任务协程死等超时**。  
8. **未决中断轮次（`unknown` Admission）防重放令**：  
   * 当网关在任务执行中途崩溃重启后，无论是在 API 模式收到 `409 unknown_execution`，还是在 Gateway 模式 `session.resume` / `session.info` 发现 `status == "unknown"` 的挂起项，**严禁自动换新幂等键重发用户消息**。必须在界面展示「上次网关重启导致该轮执行结果未知」提示条，由用户显式点击「丢弃未决状态并恢复会话」（调用 `prompt.resolve_unknown`）后再由用户决定是否重发。  
9. **彩色进度语义诚实令**：  
   * 工具进度仅对写入型 `memory`、`skill_manage` 生命周期显示"正在处理…"，不回显 `preview` 原文，且工具无错返回后**不得**宣称"已更新记忆"（后端可能未变化或暂存）。  
   * 上下文压缩进度仅绑定明确的压缩生命周期事件并在完成/异常时立即清除；在未真实订阅并验证服务端 `review.summary` 推送前，**严禁**根据延时或工具名伪造"后台回顾已完成"提示。  
10. **同批集中验证与原子提交令**：  
    * 实施前先执行 `git rev-parse --short HEAD` 核对本地分支基线（确认处于 `7da11c5` 或记录与 `fc352ff` 的差异）。每个 Milestone 内的代码与测试同步完成，一次性跑通 `cargo test`、`npm test`、`npx tsc --noEmit`、`npm run build` 后再提交。

# **3\. 核心设计一：前端正交导航、多槽位草稿与发送目标状态机**

## **3.1 缺陷根因拆解**

在现有代码中，`activeBotId`（及 `activeBotIdRef`）同时承担了三种截然不同的职责：

1. 侧栏哪个分身处于高亮浏览态；  
2. 二级分身会话栏是否应该展开；  
3. 当 `activeThreadId === null` 时，下一条新建消息应该发往哪个分身。

一旦用户先点开分身 `@A`（`activeBotId = "A"`，二级栏展开），随后点击主顶栏 `+`（`⌘N`）或点开一条普通历史会话，旧逻辑若只清空了 `activeThreadId` 而未清理分身浏览上下文，就会同时引发\*\*"普通对话旁多出二级栏"**与**"新建默认对话的第一句话被误发给 `@A`"\*\*两大顽疾；而在窗口宽度 `< 860px` 时，一级栏（约 `224px`）+ 二级栏（约 `240px`）并排会直接把聊天主区挤压到不足 `400px` 甚至把一级栏挤出视口。

## **3.2 四元正交状态模型（`NavState`）**

废除散落在组件各处的布尔开关与隐式 `activeBotIdRef` 推导，统一收敛至 `src/lib/navigation.ts` 纯函数 Reducer：

* **`activeProfileId: string`**：当前激活的机器连接节点 ID（对应 `config.toml` 中的 `[[profiles]]`）。  
* **`activeThreadId: string | null`**：当前打开的已有会话 ID；为 `null` 时表示正处于"尚未发出第一条消息的新建空白草稿态"。  
* **`inspectedBotId: string | null`**：二级分身会话栏当前聚焦的**非默认分身 ID**。  
  * **铁律不变量**：该字段的值域严格限制为 `null` 或 `botId !== "default"`，**在任何入口下都绝不允许存入 `"default"`**！  
* **`botPaneExpanded: boolean`**：用户对二级栏的显式展开意愿。手动收起后置 `false`，任何后台目录刷新或晚到的异步分页响应均无权将其改回 `true`。  
* **`draftTargetBotId: string`**：仅当 `activeThreadId === null` 时生效，明确声明当前空白新会话准备发给哪位分身（默认 `"default"`；仅在分身二级栏内点击「新建分身独立会话」时置为该分身 `botId`）。  
* **`narrowView: "primary" | "secondary" | "chat"`**：当窗口宽度 `< 860px` 时的单栏互斥视图栈层级。  
  \|---\|  
  **两条绝对纯函数推导公式（消除一切状态不同步）**：  
1. **二级栏渲染条件**：  
   `showSecondaryPane = bots.length >= 2 && nav.inspectedBotId !== null && nav.botPaneExpanded`  
2. **下一条消息真实发送目标**：  
   * 若 `currentThread` 存在且为圆桌（`participantBotIds.length >= 2`） \-\> 走圆桌串行调度器，按席位依次发往各与会分身；  
   * 若 `currentThread` 存在且为单聊 \-\> 严格取 `currentThread.botId ?? "default"`（与当前二级栏开合或浏览谁完全无关）；  
   * 若 `currentThread === null`（新建首发） \-\> 严格取 `nav.draftTargetBotId`；首发落盘建出 `ChatThread` 的同一原子事务中，将该 `botId` 永久写入 `newThread.botId`。

## **3.3 全导航入口状态转移决策表（12 大场景全覆盖）**

| 序号 | 用户操作 / 异步事件入口 | inspectedBotId | botPaneExpanded | activeThreadId | 激活草稿槽位 slotKey | 下一条消息真实接收方 | \< 860px 窄窗落点与返回路径 |
| :---- | :---- | :---- | :---- | :---- | :---- | :---- | :---- |
| **1** | **主顶栏 `+` / `⌘N` / `⌘K 新建对话` / 普通会话敲 `/new`** | `null` | 不变（因 inspectedBotId=null，二级栏必隐藏） | `null` | `new:<p>:default` | **当前节点 `default`** | 落入 chat，顶栏 PanelLeft 打开 primary |
| **2** | **点击一级栏 `Hermes (@default)` 花名册行** | `null` | 二级栏必隐藏 | `botchat:<p>:default` | `thread:<p>:botchat:<p>:default` | 当前节点 `default`（永久主对话） | 落入 chat，顶栏可回 primary |
| **3** | **点击一级栏任意普通历史会话 `T` (`default`)** | `null` | 二级栏必隐藏 | `T.id` | `thread:<p>:<T.id>` | 当前节点 `default`（续接 `T`） | 落入 chat |
| **4** | **点击一级栏非默认分身 `@A`** | `"A"` | `true（显式点分身展开二级栏）` | `botchat:<p>:A` | `thread:<p>:botchat:<p>:A` | 当前节点 `@A` | 窄窗先落入 secondary（顶部含 ← 全部 返回一级栏），点具体会话进 chat |
| **5** | **在 `@A` 二级栏内点击「新建分身会话」** | `"A"` | 宽窗保持 true | `null` | `new:<p>:A`（与默认草稿完全隔离） | **当前节点 `@A`（新独立会话，不覆盖主对话）** | 落入 chat，顶栏返回钮退回 @A 的 secondary |
| **6** | **在 `@A` 二级栏内点击 `@A` 的历史会话 `T_A`** | `"A"` | 宽窗保持 true | `T_A.id` | `thread:<p>:<T_A.id>` | 当前节点 `@A`（续接 `T_A`） | 落入 chat，可退回 secondary |
| **7** | **从 `@A` 点击一级栏切换到非默认分身 `@B`** | `"B"（立即替换，序号锁丢弃 @A 在途列表响应）` | `true` | `botchat:<p>:B` | `thread:<p>:botchat:<p>:B`（`@A` 草稿留原槽） | 当前节点 `@B` | 窄窗落入 @B 的 secondary |
| **8** | **点击二级栏顶部的收起按钮** | 保持 "A" | `false（用户显式收起）` | 保持不变 | 保持不变 | 保持当前会话目标不变 | 退回 chat（或 primary） |
| **9** | **`⌘K` 搜索跳转到任意会话 `T_X`（含跨分身/圆桌）** | 圆桌或 default 置 null；属 @B 置 "B" | **保持原 botPaneExpanded 不变（收起时不强弹）** | `T_X.id` | `thread:<p>:<T_X.id>` | 严格跟随 `T_X` 自身的 `botId` 或圆桌成员 | 直接落入 chat |
| **10** | **发起或点击多专家圆桌会话 `R`** | `null` | 二级栏必隐藏 | `R.id` | `thread:<p>:<R.id>` | 圆桌各与会分身按序接力 | 落入 chat |
| **11** | **只读历史确认「在新会话继续」** | 属 @A 保持 "A"，属 default 置 null | 保持不变 | `th_<new_uuid>` | `thread:<p>:th_<new_uuid>`（自动迁入原草稿与附件） | 同节点、同 `botId` 的新会话（用户手动发送） | 停留在 chat 且输入框聚焦 |
| **12** | **后台异步刷新 / 慢请求晚到 / 删除当前会话** | 异步刷新零修改；删除会话若是普通会话置 null，若是 @A 子会话保持 "A" | 异步刷新零修改 | 异步刷新不变；删除当前会话置 null | 异步刷新零清空；删除后切至对应 `new:` 槽 | 异步刷新零漂移；删除 `@A` 子会话后新草稿仍归 `@A`，删除普通会话归 `default` | 保持稳定 |

## **3.4 单一 `<Composer>` 实例下的多槽位草稿隔离（`draftsBySlot`）**

为了同时满足"全局唯一 `<Composer>` 实例不卸载"与"切换会话/新建不丢草稿、不串草稿"：

* 在 `App.tsx` 维护 `draftsBySlot: Record<string, ComposerDraft>`（内存实时同步 \+ 空闲 400ms 防抖持久化至 `localStorage` 的 `dermes_drafts_v1`，重启应用草稿亦不丢失；注意附件中的大体积图片仅保留内存态，文字、`workingDir`、`modelOverride`、`reasoningEffort` 可安全落盘）。  
* `slotKey` 命名空间：  
  * 已有会话：`thread:${profileId}:${threadId}`  
  * 空白新建：`new:${profileId}:${draftTargetBotId}`  
* 当新建空白草稿发出第一条消息、正式生成 `th_<id>` 时，仅在**服务端或流任务正式受理**后清空该 `new:` 槽位；若发送前置校验（如分身未授权或离线）被拦截，草稿与附件原封不动留在当前输入框中。

# **4\. 核心设计二：Rust `BackendTransport` 双擎架构与协议选型矩阵**

## **4.1 后端分层模块架构**

t  
\+-----------------------------------------------------------------------------------+  
\|                        React Frontend (Single Unified UI)                         \|  
\|   NavState Reducer  \|  Slot-Isolated Composer  \|  ExecutionTrace & ApprovalBanner \|  
\+-----------------------------------------+-----------------------------------------+  
\| Tauri v2 IPC (invoke \+ Channel)  
\+-----------------------------------------v-----------------------------------------+  
\|                     Tauri Command Orchestrator (src-tauri/src/lib.rs)             \|  
\|     ActiveStreamRegistry   \|   TunnelManager (SSH)   \|   TransportRouter          \|  
\+-----------------------------------------+-----------------------------------------+  
\| Trait / Enum Dispatch (per Profile \+ Bot)  
\+---------------------+---------------------+  
\|                                           \|  
\+-------------------v-------------------+   \+-------------------v-------------------+  
\|   Engine 1: NativeGatewayTransport    \|   \|     Engine 2: ApiServerTransport      \|  
\|     (src-tauri/src/native\_gateway.rs) \|   \|   (src-tauri/src/hermes.rs \+ mgmt.rs) \|  
\| \- CLI Ticket: gateway attach/tickets  \|   \| \- HTTP Bearer Key (config.toml only)  \|  
\| \- WS /api/ws (`hermes-gateway-v1`)    \|   \| \- POST /v1/runs & /v1/responses (SSE) \|  
\| \- Pool per (profile\_id, bot\_id)       \|   \| \- Structured 401/409 Classification   \|  
\| \- Bidirectional RPC (approval/-32601) \|   \| \- Tail-Diff Recovery on Early EOF     \|  
\+---------------------------------------+   \+---------------------------------------+

````

### 4.2 双引擎全能力对比与降级边界表

| 能力维度 | `NativeGatewayTransport`（主力：`attach` + `/api/ws`） | `ApiServerTransport`（兜底：HTTP/SSE `:8642`） |
| :--- | :--- | :--- |
| **适用节点类型** | 本机直连节点、具备 `hermes` CLI 执行权限的 SSH 远端节点 | 纯 HTTP/HTTPS 反代节点、无 Shell 容器、未起共享网关的纯 API 节点 |
| **分身鉴权前提** | **零额外密钥配置**：基于 OS/SSH 同用户权限按 `-p <bot>` 签发 30s 单次票据 | 需网关启用多路复用且每个分身具备独立 `API_SERVER_KEY`（否则回 `401`） |
| **分身发现与忙碌态** | `profiles.list` 实时获取所有已服务分身、忙碌态与 `canonical_session`（本机合并 `SOUL.md`） | 本机目录扫描 `~/.hermes/profiles/*`；远端仅在开放 `/api/profiles` 时可读 |
| **跨分身历史分页** | 持目标分身票据调用 `session.list({ limit, offset })`，支持完整分页 | `GET /p/<bot>/api/sessions?limit=&offset=`，未配密钥分身熔断并展示"未获 API 授权" |
| **`DESK / TUI` 历史续聊** | **支持原地续聊**：`session.resume` 挂载原会话后 `prompt.submit` 原地追加 | **只读保护（409）**：引导用户确认「在新会话继续」（复制最近 20 轮已完成问答） |
| **高危操作审批** | 监听服务端反向 RPC 请求（`method: "approval"`）并原路回写 JSON-RPC `result` | 监听 SSE `approval.request` 并调用 `POST /v1/runs/{id}/approval`（带代次校验） |
| **运行中插话（Steer）** | `session.steer`（执行中）或 `prompt.steer_queued`（排队中），失败退回草稿槽 | `POST /v1/runs/{id}/steer`，收到 `409 run_not_accepting_steer` 自动无损退回草稿槽 |
| **任务真取消（`Esc`）** | 调用 `prompt.cancel({ session_id, admission_id })` / `session.interrupt` | 调用 `POST /v1/runs/{id}/stop` 并断开本地 SSE 流 |
| **永久主对话 `/compact`** | 调用原生 `slash.exec({ session_id, command: "/compact" })` 真压缩上下文 | 发送 `/compact` 文本并诚实提示压缩效果取决于网关传输模式 |
| **网关崩溃 `unknown` 恢复** | `session.resume` 识别 `unknown` 挂起项，支持 `prompt.resolve_unknown` 一键解锁队列 | 识别 `409 unknown_execution`，严禁自动重发，提示用户在 CLI `/discard` 或另开会话 |
| **多提供商模型与推理档位** | `model.options` 获取模型与推理能力位，`prompt.submit` 透传模型、提供商与推理强度 | `/api/model/options` 获取目录，请求体顶层透传 `"provider"` 与 `"model_options.reasoning.effort"` |
| **远程网络与维护复杂度** | 中（需管理单次票据获取、WS 心跳保活与断线重连） | 低（无状态短连接 + SSE，穿透标准 HTTP 网关极稳） |

## 5. 核心设计三：`NativeGatewayTransport`（`hermes-gateway-v1`）深度协议规范

### 5.1 单次票据签发与双场景接入（Local & SSH）

Hermes 1.1.1 共享网关的 `/api/ws` **不使用静态 Bearer Key**，每次建立 WebSocket 连接必须携带一张未过期的单次票据（TTL 通常为 30 秒，握手即销毁）：

1. **本机直连场景（`is_direct_local_profile == true`）**：
   * Rust 通过 `resolve_hermes_cli()` 找到本机 `hermes` 可执行文件，按目标分身执行：
     * 默认主分身：`hermes gateway attach --json`
     * 具名专家分身：`hermes -p <bot_id> gateway attach --json`
   * 解析标准输出 JSON：`{ "url": "ws://127.0.0.1:<port>/api/ws", "protocols": ["hermes-gateway-v1", "<ticket_token>"], "endpoint": { "profile_id": "...", "instance_id": "..." } }`。
   * **防串台强校验**：必须核对返回的 `endpoint.profile_id` 与请求的 `bot_id`（或 `"default"`）完全一致；若不一致立即中止并报错，绝不混用连接！
2. **SSH 远端节点场景（配置了 `ssh_tunnel`）**：
   * 许多用户远端服务器只跑了 `hermes gateway` 而未给每个分身配 HTTP `API_SERVER_KEY`。
   * 若节点 `transport` 设为 `"gateway"`（或 `"auto"` 且 SSH 主机可达），Rust 复用 `tunnel.rs` 的安全分词参数向远端发起受控命令获取票据：`ssh < stability_args > <user@host> hermes [-p <bot_id>] gateway tickets --json`（或远端 `gateway attach --json`），若远端 WS 监听在远端回环端口 `<remote_ws_port>`，由 `TunnelManager` 按需建立对应的本地转发端口后握手连接；若远端无 `hermes` CLI 或命令失败，在 `"auto"` 模式下无感回退至原有的 `ssh_tunnel + ApiServerTransport`！

### 5.2 WebSocket 握手、心跳与反向 RPC 协议状态机

* **握手头铁律**：
  * 请求头 `Sec-WebSocket-Protocol` 按 `protocols` 数组原样拼接；
  * **严禁携带 `Origin` 头**（防止被本地网关的浏览器跨站 WebSocket 防护拦截）；
  * 握手返回 `101 Switching Protocols` 后，校验响应的 `Sec-WebSocket-Protocol` 必须为 `"hermes-gateway-v1"`。
* **建连初始化三步握手**：
  1. 读取首帧就绪通知或立即调用 `runtime.describe`（超时 4 秒），读取该 authority 支持的 `session_create.sources`、`session_create.parameters` 与能力集；
  2. 调用 `client.hello` / `client.capabilities`（若服务端在 `runtime.describe` 或调度表中提供），声明轻量客户端身份 `client: { name: "dermes", version: "0.5.0" }`；
  3. 启动后台读写分离循环（Reader Task + Writer Channel + 20 秒间隔 `gateway.ping` 心跳）。
* **连接池管理（`GatewayPool`）**：
  * 在 `AppState` 中按 `(profile_id, bot_id)` 键维护惰性连接池；
  * 空闲超过 5 分钟且无活跃流与挂起审批的次级分身连接自动优雅关闭释放资源；下次点击秒级重连取新票。
* **双向帧路由规则**：
  1. **响应帧（含 `id`，无 `method`）**：匹配本地挂起的 `oneshot::Sender<RpcResponse>` 完成异步调用。
  2. **服务端事件通知帧（含 `method` 或 `event`，无 `id`）**：分发给对应 `session_id` / `admission_id` 绑定的活跃流转换器，实时映射为前端现有的 `StreamEvent`（文本增量、思考增量、工具开始/参数/完成、压缩进度、终态与 Token 用量）。
  3. **服务端反向请求帧（同时含 `id` 与 `method`）**：
     * 若 `method == "approval"`（或审批请求族）：记录 `(approval_id -> rpc_request_id)` 映射，向前端发射 `StreamEvent::ApprovalRequested`；待用户在 `ApprovalBanner` 点击后，向该 WS 写回 `{"jsonrpc": "2.0", "id": rpc_request_id, "result": {"choice": choice}}`（同时兼容调用 `approval.respond`）。
     * **其余一切未知 `method`**：Reader 循环立即写回 `{"jsonrpc": "2.0", "id": rpc_request_id, "error": {"code": -32601, "message": "Method not supported by Dermes"}}`。

### 5.3 会话生命周期与 `unknown` 崩溃恢复映射

* **读取与原地续聊 `DESK` / `TUI` 会话**：
  1. 先对目标 `session_id` 调用 `session.resume({ session_id })`；
  2. 检查 `session.resume` 返回的 `pending_submissions` 队列：若头节点处于 `status == "unknown"`（代表上次网关进程在该轮执行中途意外死亡），向前端返回结构化 `pausedUnknown: { sessionId, admissionId, executionGeneration, text }`，前端在输入框上方展示琥珀色恢复条：「上次网关重启时有一轮未决任务暂停了此会话 · [丢弃未决状态并继续]」，点击调用 `prompt.resolve_unknown({ session_id, admission_id, execution_generation })` 解锁 FIFO 队列；
  3. 随后调用 `prompt.submit({ session_id, text, ... })`，记录返回的 **`admission_id`**（注意：取消任务 `prompt.cancel` 必须传 `admission_id` 而非客户端生成的 `input_id`！）。

## 6. 核心设计四：`ApiServerTransport` 加固设计（v0.4.1 同步收敛项）

即便在引入 `NativeGatewayTransport` 后，`ApiServerTransport` 依然承担所有纯 HTTP 节点的通信职责，必须同步完成以下 5 项加固：

1. **分身鉴权三态精确呈现与自动止损**：
   * `fetch_sessions_page` 返回明确的 `status: "ok" | "unauthorized" | "unrouted" | "unsupported" | "error"`。
   * 当某分身返回 `401/403`（`"unauthorized"`）时，前端标记该分身处于 `api_unauthorized` 态：
     * 二级栏显示静态引导卡（说明当前走的是 API 通道而该分身未配置独立 `API_SERVER_KEY`，可切换至 Native Gateway 模式或在 `config.toml` 的 `[profiles.bot_keys]` 中显式授权），**绝不**伪装成"暂无历史对话"；
     * 若本地 `localStorage` 有该分身的旧缓存会话，置灰标注"仅本地历史缓存"；
     * 立即熔断对该分身的后台自动列表重刷与 `ensure_bot_chat` 请求，消除网关刷屏报错日志。
2. **HTTP `409` 五分类精准处置**：
   * `readonly_session_409`（`permission_denied` / 原生 `DESK` 会话拒绝 API 写入）：保留草稿与附件，弹出透明的「在新会话继续」确认卡（明确列出目标节点、目标分身、将带入最近 20 轮 / 每轮最多 8,000 字的已完成可见问答、不迁移服务端工具状态，可取消，确认后由用户手动按回车发送）。
   * `unknown_execution_409`：明确告警前次执行状态未知，**严禁**弹出诱导重发的按钮。
   * `admission_conflict_409`：提示请求幂等键冲突（前端同步将 `requestId` 升级为 `req_${Date.now()}_${uuid8}` 根治毫秒碰撞）。
   * `session_busy_409`：提示该会话在另一端正忙或队列暂停。
   * `steer_too_late_409`（`run_not_accepting_steer`）：回答刚结束导致插话未送达，按唯一 `steerId` 撤回乐观插话气泡，并将文字无损退回当前会话草稿槽。
3. **半程断流（Early EOF）尾部正文差集补齐**：
   * `ResponseTracker` 维护已下发正文缓冲区 `emitted_text_buf`；当 SSE 流未见终态提前断开、由 `fetch_run_status` 查得服务端已完成且完整 `output` 以 `emitted_text_buf` 为真前缀时，自动切片补发缺失的尾部 `TextDelta`，彻底消除断流恢复后丢下半截回答的问题。
4. **多提供商同名模型与思考强度精确路由**：
   * `ChatThread.modelOverride` 升级为结构化 `{ id, provider, label }`（兼容读取旧版纯字符串），请求体顶层显式携带 `"provider"`；
   * 仅当模型元数据明确声明支持推理档位时才展示并发送 `model_options.reasoning.effort`，切换不支持的模型时自动清除档位参数。
5. **通用分页与隐藏黑名单防复活**：
   * 一级栏普通会话与二级栏分身会话共用 `fetch_sessions_page(bot_id, limit=50, offset)`；`has_more` 严格基于过滤内部会话**之前**的服务端原始返回条数 `raw_len >= limit` 计算，防止页内混入 `subagent`/`cron` 记录导致提前断页；
   * 移除用第 1 页返回结果反向删除 `hiddenRemoteIds` 的缺陷逻辑，防止被用户移除的旧会话在翻页时"复活"。

## 7. 配置兼容、模式选择与一键回滚设计

在 `~/.config/dermes/config.toml`（权限保持 `0600` 原子写盘）中，保持 100% 向后兼容：

```toml
active_profile = "local"

[[profiles]]
id = "local"
name = "Local Hermes"
base_url = "http://127.0.0.1:8642"
api_key = "your-default-api-key"
model = "hermes-agent"
# 传输引擎策略（缺省为 "auto"）：
# - "auto"   ：本机直连优先探测 Native Gateway (attach --json)，不可用时在握手阶段平滑落回 API Server；远端默认走 API Server
# - "gateway"：强制仅使用 Native Gateway (/api/ws)，失败直接报错，不回退 API Server
# - "api"    ：强制仅使用 HTTP API Server (:8642)，完全不调用 gateway attach/tickets
# - "runs" / "responses"：同 "api"，并进一步锁定子端点（兼容 v0.3/v0.4 旧配置）
transport = "auto"

# 可选：仅在纯 API Server 模式下，若希望授权特定分身访问 /p/<bot>/，可在此显式配置分身密钥（Dermes 绝不私自扫描 ~/.hermes 下的 .env）
[profiles.bot_keys]
# researcher = "explicit-bot-api-key"
````

**无损回滚边界**：

* 若用户在升级 `v0.5.0` 后在特定环境遇到任何原生网关兼容性问题，只需在 `config.toml` 将 `transport` 改为 `"api"` 保存并切回窗口，无需重启应用、无需迁移任何本地会话或草稿数据，1 秒内即可完整切回经过千锤百炼的 HTTP `ApiServerTransport`。

