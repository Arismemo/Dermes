# **Dermes 10：v0.4.1 收敛与 v0.5 双擎 Gateway 任务规划与统一验收门禁文档（GPT-6.3 Astra 专版）**

**给执行模型（GPT-6.3 Astra / `gpt-6.3-astra`）的最高调度纪律**：

1. 本规划与《Dermes 09：架构设计方案文档》及《Dermes 11：详细实施文档》配套使用，严格遵循《09》第 2 节确立的 **10 条防越界与先探后写铁律**。  
2. 严格按 **Phase 0 → Phase 1（`v0.4.1` 止血封板）→ Phase 2（`v0.5.0` 双擎 Gateway 跃迁）→ Phase 3（双擎联调与回滚终验）** 共 **8 个 Milestone（M0～M7）** 串行推进，**严禁跳步或跨阶段混改提交**。  
3. 每个 Milestone 内部必须将**业务代码与新增单测同批完成**，一次性跑通该阶段的 **四道硬门禁（Gate Check）** 并确认 **0 Error、0 Failed Test** 后，再创建一次原子 Git Commit，绝不允许留下半成品中间态。

# **1\. GPT-6.3 Astra 推理档位（Reasoning Effort）与执行模式调度矩阵**

为兼顾复杂并发协议栈的推理严密性与常规 UI/胶水代码的执行效率，同时抑制高推理档位在视图层"过度发挥（Overreach）"改坏极简界面的风险，建议按以下矩阵切换 `gpt-6.3-astra` 的推理强度：

| 阶段与里程碑 | 推荐推理强度 | 执行模式建议 | 重点防坑关注点 |
| :---- | :---- | :---- | :---- |
| **M0：基线对齐与 Hermes 1.1.1 协议只读探针** | `medium` | 只读终端核验 | 严禁带 `--start` / `--recover`，严禁改任何 `.hermes` 文件或数据库 |
| **M1：前端四元正交导航状态机与多槽位草稿** | `high` | 持续模式 | 穷举 12 条导航转移边与 `< 860px` 窄窗互斥栈；严守一级栏无标题、无图钉、单一 `<Composer>` 实例 |
| **M2：API 凭据合规化、分身 401 熔断与通用分页** | `medium` | 常规批次提交 | 彻底移除私读 `.hermes` 下 `.env` 的逻辑；`has_more` 必须基于过滤前原始条数计算 |
| **M3：HTTP 409 五分类、插话防丢稿与断流补尾** | `high` | 持续模式 | 严防 `409 unknown_execution` 误导重发；半程断流补尾需防 `message.interim` 重复拼接 |
| **M4：Rust `BackendTransport` 统一路由抽象** | `medium` | 常规批次提交 | 纯结构解耦，确保现有 150+ 项 Rust 单测 100% 零回归通过 |
| **M5：`NativeGatewayTransport` 票据与 WS 连接池** | `high` | 持续模式 | 严禁带 `Origin` 头；30s 一次性票据重取；`profile_id` 强校验；未知反向 RPC 秒回 `-32601` |
| **M6：`NativeGatewayTransport` 全业务与崩溃恢复** | `high` | 持续模式 | `prompt.cancel` 必传 `admission_id`；`session.resume` 识别 `unknown` 挂起项；双向审批闭环 |
| **M7：双擎故障注入压测、回滚演练与打包终验** | `medium` | 终验打包 | 验证 `config.toml` 一行改 `transport = "api"` 1 秒无损热回滚 |

**每个 Milestone 通用的四道编译与测试硬门禁命令**：

```
# 门禁 1：Rust 全目标静态类型与测试编译检查
(cd src-tauri && cargo check --all-targets)
# 门禁 2：Rust 全量单元与本地异步 Mock 集成测试
(cd src-tauri && cargo test)
# 门禁 3：前端纯逻辑与组件契约测试
npm test
# 门禁 4：前端 TypeScript 严格模式与生产打包校验
npx tsc --noEmit && npm run build
```

# **2\. Phase 0：基线核验与上游协议只读校准（编码前必做）**

## **Milestone 0：Git 基线核对与 Hermes 1.1.1 原生网关只读契约对表**

* **任务 0.1（核对本地分支基线）**：  
  * 在项目根目录执行 `git rev-parse --short HEAD`、`git status` 与 `git log -n 5 --oneline`。  
  * 核实当前工作树是否处于本地分支 `local/bot-session-sidebar` 的提交 `7da11c5`（包含双栏导航、分身会话新建、⌘K 思考强度、只读会话续聊与彩色进度）；若当前工作树位于公开基线 `fc352ff`，先向开发者明确汇报基线差异，按实际工作树文件结构增量合入，严禁盲目覆盖本地已有改进。  
* **任务 0.2（Hermes 1.1.1 原生网关只读契约核查 —— 落实铁律 2"先探后写"）**：  
  * 在不修改任何文件、不附加 `--start` 或 `--recover` 的前提下，通过只读命令定位本机已安装的 Hermes 1.1.1 CLI 与协议定义：  
    1. 执行 `which hermes` 与 `hermes --version` 确认可执行路径与版本；  
    2. 只读查看 `hermes gateway --help`（及 `attach --help` / `tickets --help`）核实命令行参数名；  
    3. 若本机网关正处于运行态，执行一次只读探测 `hermes gateway attach --json`（绝不向返回的 WS 发送任何写会话指令），核实返回 JSON 的顶层键名（`url`、`protocols`、`endpoint.profile_id`、`endpoint.instance_id`）；  
    4. 若本机可定位到 Hermes Python 安装目录下的 `tui_gateway/`（例如 `contracts/canonical*.py`、`methods_session.py`、`methods_prompt.py`），只读核对 `runtime.describe`、`profiles.list`、`session.list`、`session.resume`、`session.create`、`prompt.submit`、`prompt.cancel`、`prompt.resolve_unknown`、`session.steer`、`slash.exec` 及反向 `approval` 请求帧的精确字段名，记录与《Dermes 11》参考实现是否存在版本微调。  
* **验收门禁（Gate 0）**：  
  * `git status` 保持干净（0 文件修改）；输出简短的《基线与本机 Hermes 1.1.1 协议核对摘要》后立即进入 Phase 1。

# **3\. Phase 1：`v0.4.1` 状态收敛与 API 保底加固（零新依赖 · 独立可发版止血线）**

**阶段目标**：在不引入任何新 Cargo/npm 依赖的前提下，彻底消灭"新建普通对话误发给上一 Bot"、"普通会话多出二级栏"、"窄窗挤丢一级栏"、"分身 401 假装无会话/刷屏重试"、"409 误导重发"、"插话过晚丢草稿"与"断流恢复丢下半截正文"全部现存问题，形成随时可独立交付的 `v0.4.1` 稳定版。

## **Milestone 1：前端四元正交导航状态机、多槽位草稿隔离与窄窗互斥栈**

* **任务 1.1（新建正交导航状态机 `src/lib/navigation.ts`）**：  
  * 实现 `NavState`（`activeProfileId`、`activeThreadId`、`inspectedBotId`、`botPaneExpanded`、`draftTargetBotId`、`narrowView`）与纯函数 `reduceNav`、`shouldShowSecondaryBotPane`、`resolveActualTargetBotId`、`draftSlotKeyOf`。  
  * 强制执行核心不变量：`inspectedBotId` 永远只能为 `null` 或非 `"default"` 分身代号；主顶栏 `+`、`⌘N`、`⌘K 新建对话`、普通对话 `/new` 统一派发 `NEW_DEFAULT_CHAT`（重置 `inspectedBotId = null`、`draftTargetBotId = "default"`）；二级栏内的「新建分身会话」独立派发 `NEW_BOT_CHAT`（保持 `inspectedBotId = botId`、`draftTargetBotId = botId`）。  
  * 新建 `src/lib/navigation.test.mjs`，逐条断言《09》第 3.3 节决策表全部 12 类事件及异步慢响应晚到零干扰。  
* **任务 1.2（全局单一 `<Composer>` 实例下的多槽位草稿隔离）**：  
  * 在 `App.tsx` 建立按 `draftSlotKeyOf(nav)` 索引的 `draftsBySlot` 状态字典（空闲 400ms 防抖同步至 `localStorage` 键 `dermes_drafts_v1`；持久化文字、`workingDir`、`modelOverride`、`reasoningEffort`，内存态保留未发图片/文本附件）。  
  * 保持全局唯一 `<Composer>` 实例挂载不卸载：切换会话、切分身或点新建时，受控切换当前槽位内容，原会话草稿与附件原地保留；新建首发仅在流请求正式发出后才清理对应 `new:<profile>:<bot>` 槽位。  
* **任务 1.3（双栏开合纪律、请求序号锁与 `< 860px` 窄窗保护）**：  
  * `App.tsx` 与 `Sidebar.tsx` 接入 `reduceNav`：仅当 `shouldShowSecondaryBotPane(nav, bots)` 为真时渲染二级分身会话栏；保持一级栏无标题、无 `Pin/PinOff` 图标。  
  * 为分身会话列表异步拉取增加按 `(profileId, botId)` 隔离的递增序号 `botSessionsReqSeqRef`，切换分身或节点后晚到的旧响应仅更新对应分身缓存，绝不触碰当前 `nav` 或列表视图。  
  * 接入 `< 860px` 窄窗响应式互斥栈（`matchMedia("(max-width: 859px)")`）：窄窗下按 `nav.narrowView` 单栏互斥展示 `primary`、`secondary`（顶部带 `← 返回全部`）或 `chat`（顶栏带返回钮），保证任何窗口尺寸下均不挤压聊天区、不丢失返回路径。  
* **验收门禁（Gate 1）**：  
  * 通过全部四道通用门禁；`navigation.test.mjs` 100% 覆盖 12 场景状态转移与草稿槽位隔离断言。

## **Milestone 2：API 凭据合规化、分身 `401` 熔断降级、通用分页与 `Bot Chat` 增量同步**

* **任务 2.1（凭据边界合规化与 CLI 创建保护）**：  
  * `src-tauri/src/config.rs`：`ProfileConfig` 新增可选 `bot_keys: BTreeMap<String, String>`（`#[serde(default, skip_serializing_if = "BTreeMap::is_empty")]`），`scoped_to_bot` 仅在用户于 `config.toml` 显式配置了对应 `bot_keys` 时替换 `api_key`。  
  * `src-tauri/src/bots.rs`：**彻底删除**私自读取 `~/.hermes/profiles/<bot>/.env` 的 `bot_gateway_key_in` 逻辑；同时修复 `create_local_bot_in`——当本机存在 `hermes` CLI 但执行报错时，清理未完成的空目录并原样返回 CLI 错误原因，不再静默手搓残缺目录。  
* **任务 2.2（后端结构化分页 `fetch_sessions_page` 与 `ensure_bot_chat` 修复）**：  
  * `src-tauri/src/management.rs` & `lib.rs`：新增 `SessionsPageResult { status, sessions, has_more, next_offset, error }` 与命令 `fetch_sessions_page(bot_id: Option<String>, limit: u32, offset: u32)`。  
  * 精确映射 HTTP 状态：`401/403 -> "unauthorized"`、`404/405`（非默认分身）`-> "unrouted"`、`404/405/501`（默认节点）`-> "unsupported"`；`200` 时**必须先对过滤前的原始数组计算 `has_more = raw_items.len() as u32 >= limit`**，再过滤 `subagent`/`oneshot` 等内部会话。  
  * 修复 `management.rs` 中 `ensure_bot_chat` 硬编码 `listing["data"]` 的缺陷，统一改用 `extract_array(&listing, &["sessions", "data", "items"])` 并选取最新活跃的 `"Bot Chat"`，防止重复创建同名会话。  
* **任务 2.3（前端双栏分页、隐藏防复活与分身 `401` 诚实呈现）**：  
  * 一级栏普通历史与二级栏分身历史统一接入 `fetch_sessions_page`（页长 `50`，支持底部「加载更多」与错误重试），打通一级栏访问第 30 条以外普通历史的路径。  
  * 删除 `App.tsx` 中用单页返回结果反向清理 `hiddenRemoteIds` 的错误逻辑（改为最多保留 500 条 ID 的容量上限），根治已移除会话翻页后"复活"。  
  * 二级栏根据 `status` 严格区分展示：`unauthorized`（静态说明"当前 API 通道未配置该分身密钥"，并立即熔断对该分身的自动轮询与 `ensure_bot_chat`；本地旧缓存会话单独置灰标明"仅本地缓存"）、`ok` 且 `0` 条（"暂无历史对话"）、`error/unrouted`（连接或路由排障提示）。  
  * 已绑定 `remoteSessionId` 且鉴权正常的永久 `"Bot Chat"` 在每次被点击进入（且非流式生成中）时，静默拉取最新消息做尾部增量合并。  
* **验收门禁（Gate 2）**：  
  * 通过全部四道通用门禁；新增 Rust 单测验证：`401` 不退化为空列表、混入内部会话时不提前断页、非 `data` 包裹格式下 `ensure_bot_chat` 不重复建会话。

## **Milestone 3：HTTP `409` 五分类、只读续聊确认流、插话防丢稿、多提供商路由与断流补尾**

* **任务 3.1（新建错误分类与只读迁移计划模块 `src/lib/apiErrors.ts`）**：  
  * 实现 `classifyApiFailure`（精确区分 `bot_unauthorized`、`bot_unrouted`、`readonly_session_409`、`unknown_execution_409`、`admission_conflict_409`、`session_busy_409`、`steer_too_late_409`）与 `prepareReadonlyContinuation`（计算最近 20 轮 / 单轮 8,000 字截断摘要并构造同节点、同 `botId`、`seedHistoryOnce: true` 的新会话对象），配套 `src/lib/apiErrors.test.mjs`。  
* **任务 3.2（后端错误码透传、多提供商/推理档位参数与半程断流尾部补齐）**：  
  * `src-tauri/src/hermes.rs`：`StreamEvent::Error` 新增 `status: Option<u16>` 与 `code: Option<String>`；`SendMessagePayload` 新增 `provider_override: Option<String>` 与 `reasoning_effort: Option<String>`，在 `/v1/runs` 与 `/v1/responses` 请求体准确写入 `"provider"` 与 `"model_options": { "reasoning": { "effort": ... } }`。  
  * `ResponseTracker` 新增 `emitted_text_buf: String`：当 SSE 未见终态提前 EOF、经 `fetch_run_status` 拿到已完成 `output` 且 `output` 以 `emitted_text_buf` 为真前缀时，精确补发缺失的尾部切片 `output[emitted_text_buf.len()..]`。  
* **任务 3.3（前端唯一幂等键、只读续聊确认卡、插话回退草稿与进度护栏）**：  
  * `requestId` 全面升级为 `req_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`。  
  * 仅当命中 `readonly_session_409`（或已知只读原生会话）时展示内联「在新会话继续」确认条（清晰披露目标节点、分身、带入条数与截断提示、可取消；确认后建出新会话并将刚才未发出的草稿/附件原样放入新会话输入框等待用户手动按回车，防连点重复创建）；命中 `unknown_execution_409` 时严禁引导重发。  
  * `handleSteer` 为每条插话生成唯一 `steerId`：失败时仅按 `steerId` 撤回乐观记录，并将未送达文本无损写回当前槽位草稿；拉取服务端历史合并 `display_kind == "steer"` 消息时做幂等去重。  
  * 升级 `modelOverride` 为结构化 `{ id, provider, label }`（兼容旧本地存储字符串），切换不支持推理的模型时自动清空 `reasoningEffort`；核查彩色进度提示严格符合铁律 9。  
* **验收门禁（Gate 3 · `v0.4.1` 稳定基线封板）**：  
  * 全部四道通用门禁 0 Error；在此处打下干净的阶段性 Git 提交（完成全部纯 API 模式修复，作为后续随时可回退的黄金锚点）。

# **4\. Phase 2：`v0.5.0` 双擎架构与 `NativeGatewayTransport` 主引擎落地**

**阶段目标**：将后端抽象为 `BackendTransport` 双擎路由器，落地基于 `hermes [-p <bot>] gateway attach / tickets` \+ WebSocket `/api/ws`（`hermes-gateway-v1`）的原生网关主引擎，彻底打通"免配分身 `API_SERVER_KEY` 访问全部分身历史"、"`DESK / TUI` 会话原地无缝续聊"、"原生 `/compact` 压缩"与"网关重启 `unknown` 挂起轮次解锁"。

## **Milestone 4：Rust `BackendTransport` 统一路由器抽象（零回归解耦）**

* **任务 4.1（新建 `src-tauri/src/transport.rs`）**：  
  * 解析 `ProfileConfig.transport` 配置（`"auto"` \| `"gateway"` \| `"api"` \| `"runs"` \| `"responses"`）。  
  * 定义按节点缓存的引擎决议器 `ResolvedEngine`：  
    * `"gateway"`：强制走 `NativeGatewayTransport`（失败直报，绝不回退 API）；  
    * `"api"` / `"runs"` / `"responses"`：强制走 `ApiServerTransport`（绝不调 CLI 取票）；  
    * `"auto"`（默认）：在 `check_health` / 首次建连握手阶段，若节点为本机直连（或配置了支持 CLI 的 SSH）且无损 `attach` 探针成功，则决议为 `NativeGateway`；若本机未运行共享网关或远端仅暴露 HTTP 端口，则在握手期平滑决议为 `ApiServer`（**铁律 4：一旦某轮消息进入发送流程，绝不在中途跨引擎重试重发**）。  
  * 在 `ConnectionStatus` 中新增轻量只读字段 `activeTransport: "gateway" | "api"`，仅供 `⌘K` 面板底部诊断栏显示（主界面顶栏零改动）。  
* **任务 4.2（封装 `ApiServerTransport` 并重接 `lib.rs`）**：  
  * 将现有 `hermes.rs` \+ `management.rs` 的全部会话、流、审批、插话、取消、目录与定时任务调用统一收口到 `transport.rs` 分发层，`NativeGateway` 分支暂置 `todo!/Err` 桩并由路由开关保护。  
* **验收门禁（Gate 4）**：  
  * 全部四道通用门禁 0 Error，现有 160+ 项 Rust 测试与 80+ 项前端测试一字不改 100% 全绿。

## **Milestone 5：`NativeGatewayTransport` 票据签发、WebSocket 连接池与双向 RPC 核心栈**

* **任务 5.1（最小化引入 WebSocket 依赖）**：  
  * 在 `src-tauri/Cargo.toml` 新增 `tokio-tungstenite = { version = "0.24", default-features = false, features = ["connect", "rustls-tls-webpki-roots"] }`（复用纯 Rust `rustls` 生态，严禁引入系统 `openssl` 动态库依赖以免破坏 macOS 双架构交叉打包）。  
* **任务 5.2（新建 `src-tauri/src/native_gateway.rs` 连接与协议核心）**：  
  * **单次票据获取器 `mint_ticket`**：  
    * 本机直连：执行 `hermes [-p <bot_id>] gateway attach --json`（**严守铁律 5：日常调用严禁传 `--start` 或 `--recover`**）；  
    * SSH 远端：复用 `tunnel.rs` 的安全参数分词，通过 `ssh <host> hermes [-p <bot_id>] gateway tickets --json` 获取单次票据并由 `TunnelManager` 映射对应的远端回环 WS 端口；  
    * **强一致性门禁**：校验票据返回的 `endpoint.profile_id` 与请求的目标 `bot_id`（或 `"default"`）严格相等，不符立即拒绝连接！  
  * **WebSocket 握手与读写循环**：  
    * 构造自定义 HTTP Upgrade 请求：设置 `Sec-WebSocket-Protocol` 为票据给出的 `protocols` 列表，**显式确保不包含 `Origin` 请求头**，校验 `101` 响应选中的子协议必为 `"hermes-gateway-v1"`；  
    * 握手后立即执行 `runtime.describe` 与 `client.hello`（署名 `{ name: "dermes", version: "0.5.0" }`）；  
    * 启动 20 秒周期 `gateway.ping` 心跳；  
    * 实现双向帧路由：匹配 `id` 的响应帧唤醒 `oneshot` 调用方；无 `id` 的事件帧推入会话订阅流；带 `id` \+ `method` 的服务端反向请求帧除 `"approval"` 外**一律立即自动回写 `-32601 Method not found`**（严守铁律 7）。  
  * **按 `(profile_id, bot_id)` 隔离的惰性连接池 `GatewayPool`**：  
    * 支持断线后自动重新调用 `mint_ticket` 换新票重连（绝不复用已消耗的旧票据）；空闲满 5 分钟且无活跃任务的次级分身连接自动回收，应用退出（`RunEvent::Exit`）时统一优雅关闭全部 WS 连接。  
* **任务 5.3（本地 Mock `hermes-gateway-v1` WebSocket 集成测试基座）**：  
  * 在 `native_gateway.rs` 的 `#[cfg(test)]` 中编写基于 `tokio::net::TcpListener` \+ `tokio_tungstenite::accept_hdr_async` 的完整本地 Mock 网关服务器，覆盖：单次票据核验、携带 `Origin` 拒绝测试、`profile_id` 错配拦截测试、断线换新票重连测试、未知反向 RPC（如 `display.open`）秒回 `-32601` 不挂起测试。  
* **验收门禁（Gate 5）**：  
  * 通过全部四道通用门禁；`native_gateway::tests` 连接池与协议栈测试 100% 通过。

## **Milestone 6：`NativeGatewayTransport` 全业务对接、`DESK` 原地续聊与崩溃未决恢复**

* **任务 6.1（分身目录、模型与全分身会话历史免密钥读取）**：  
  * 在 `NativeGatewayTransport` 中对接：  
    * `profiles.list({ include_sessions: true })`（本机合并 `SOUL.md` 与简介）-\> 输出 `BotsWorkspaceState`（此时未配 `API_SERVER_KEY` 的本机分身在 Gateway 模式下 `accessState` 直接变为 `"ok"`）；  
    * `model.options` \-\> 输出带提供商与推理能力元数据的 `ModelOption` 列表；  
    * 按目标分身连接调用 `session.list({ limit, offset })` \-\> 输出 `SessionsPageResult`；  
    * 调用 `session.resume({ session_id })` \+ `session.transcript` / `session.history` \-\> 输出会话完整消息记录（含 `DESK` / `TUI` / `CLI` 来源会话），并提取 `pending_submissions` 中的 `unknown` 挂起状态。  
* **任务 6.2（流式对话、原地续聊、双向审批、插话、取消与真 `/compact`）**：  
  * **新建与原地续聊**：已有 `session_id` 时直接 `session.resume` 原地接续（不再触发 API 模式的 409 只读限制！）；新对话时调用 `session.create`（按 `runtime.describe` 允许的 `source: "tui"` 与 `client: { name: "dermes", version: "0.5.0" }` 创建）；  
  * **多模态图片**：有图片附件时经 `image.attach_bytes`（或 `runtime.describe` 宣告的附件 RPC）安全上传字节引用，严禁直接往 `.hermes/cache` 写裸文件；  
  * **提交与流映射**：调用 `prompt.submit` 获取 **`admission_id`** 并登记入 `ActiveStreamEntry`；将该会话流上的文本增量、思考增量、工具启停/输出、压缩生命周期与终态用量无损映射为现有 `StreamEvent` 推给前端；  
  * **反向审批闭环**：收到反向 `approval` 请求帧时向前端推 `StreamEvent::ApprovalRequested`，用户点击 `ApprovalBanner` 后将决定原路回写至对应 JSON-RPC `id`（若为挂起恢复态则调 `approval.pending` / `approval.respond`）；  
  * **插话、真取消与原生 `/compact`**：运行中插话调 `session.steer` / `prompt.steer_queued`；按 `Esc` 取消必传 `admission_id` 调用 `prompt.cancel` / `session.interrupt`；在永久 `"Bot Chat"` 输入 `/new`、`/reset` 或 `/compact` 时，Gateway 模式下直接调用原生 `slash.exec({ session_id, command: "/compact" })` 执行服务端真上下文压缩！  
* **任务 6.3（网关崩溃 `unknown` 轮次显式解锁 UI 与 `⌘K` 诊断微标）**：  
  * 新增 Tauri Command `resolve_unknown_session_turn(session_id: String, admission_id: String, execution_generation: i64, bot_id: Option<String>)`，调用 `prompt.resolve_unknown`。  
  * 前端当检测到当前打开的会话存在 `pausedUnknown` 挂起项时，在输入框上方展示克制的琥珀色解锁条（说明上次网关重启导致一轮执行结果未知，提供「丢弃未决状态并解锁队列」按钮，绝不自动重发）；`⌘K` 面板底部连接状态栏补充当前生效通道微标（`Gateway` 或 `API`）。  
* **验收门禁（Gate 6）**：  
  * 通过全部四道通用门禁；在 Mock Gateway Server 上完整跑通"免密钥分身历史拉取 → `DESK` 会话原地 `resume` \+ `submit` → 反向 `approval` 往返 → 中途 `steer` → `Esc` 携带 `admission_id` 取消 → `unknown` 轮次 `resolve_unknown` 解锁"端到端集成测试。

# **5\. Phase 3：双擎联合终验、故障注入与发布交付**

## **Milestone 7：全量 16 项验收清单核验、1 秒热回滚演练与 macOS 打包**

* **任务 7.1（自动化与模拟环境全矩阵回归）**：逐项跑通下方第 6 节的 **AC-01 ～ AC-16** 统一验收清单。  
* **任务 7.2（双擎热切换与回滚演练）**：  
  * 在 `~/.config/dermes/config.toml` 中分别设置 `transport = "gateway"`、`transport = "api"`、`transport = "auto"`，验证保存配置切回窗口后，无需重启应用即可在 1 秒内完成引擎热切换，已有本地会话、分身归属与输入框草稿 0 丢失、0 报错。  
* **任务 7.3（文档同步与 Release 构建）**：  
  * 更新 `README.md`、`README.zh-CN.md` 与 `CHANGELOG.md`（写明 `v0.5.0` 双擎机制、`config.toml` 的 `transport` / `bot_keys` 可选配置及无损回滚方法）；  
  * 执行 `npm run tauri build` 验证 macOS `.app` 与 `.dmg` 产物构建正常、体积与内存保持极简水准。  
* **验收门禁（Gate 7 · 最终交付门禁）**：  
  * `cargo test`、`npm test`、`npx tsc --noEmit`、`npm run build`、`npm run tauri build` 全链路零警告/零错误通过。

# **6\. 统一终验核对表（16 项交付级验收标准 AC-01 ～ AC-16）**

| 编号 | 验收维度 | 具体操作与通过判定标准 | 验证方式 |
| :---- | :---- | :---- | :---- |
| **AC-01** | **普通新建首发零漂移** | 选中分身 `@A` 展开二级栏后，通过主顶栏 `+`、`⌘N` 或 `⌘K 新建对话` 进入新对话：二级栏立即收起、标题回到 `Hermes`、原 `@A` 草稿留在原槽；发送首条消息时实际接收方 100% 为当前节点 `default`。 | `[Mock 自动必测]` |
| **AC-02** | **分身二级栏独立新建** | 在 `@A` 二级栏点「新建分身会话」：输入框切至 `new:<p>:A` 独立草稿槽，首次发送 100% 路由至 `@A` 的新会话，绝不覆盖 `@A` 永久 `"Bot Chat"`。 | `[Mock 自动必测]` |
| **AC-03** | **`@A → @B → 默认` 与慢响应防篡改** | 模拟 `@A` 会话列表请求延迟 2s 返回，期间切到 `@B` 或手动收起二级栏：晚到响应不改变当前分身、不重开已手动收起的二级栏。 | `[Mock 自动必测]` |
| **AC-04** | **`< 860px` 窄窗与极简 UI 纪律** | 缩窄窗口至 `720px` 操作全流程：一级栏、二级栏、聊天区单栏互斥且每层均有返回路径；一级栏无标题、无 `Pin/PinOff`；全局仅 1 个 `<Composer>` DOM 实例。 | `[组件/UI 必测]` |
| **AC-05** | **无密钥分身在 Gateway 模式零配置直通** | 本机存在未配 `API_SERVER_KEY` 的分身，在 `transport = "auto" / "gateway"` 下点击该分身：经 `hermes -p <bot> gateway attach` 成功拉取历史、绑定 `"Bot Chat"` 并正常收发消息，不再报 `401`。 | `[Mock 必测 + 实机验证]` |
| **AC-06** | **无密钥分身在纯 API 模式诚实降级与止损** | 锁定 `transport = "api"` 访问无密钥分身：二级栏明确提示「未获 API 授权」（不显示"暂无会话"，本地旧缓存置灰标注），停止对该分身自动重试，且顶栏主节点不报红灯；绝对不偷读 `.hermes` 下 `.env`。 | `[Mock 自动必测]` |
| **AC-07** | **`DESK / TUI` 历史会话双擎续聊行为** | ① **Gateway 模式**：打开 `DESK` 历史直接 `session.resume` \+ `prompt.submit` 原地无缝续聊；② **API 模式**：触发 `409 permission_denied` 时弹出含 20 轮/8000 字截断说明的「在新会话继续」确认卡，点取消无变动，点确认迁入同分身新会话并保留草稿等待手动发送。 | `[Mock 必测 + 实机验证]` |
| **AC-08** | **崩溃未决轮次（`unknown`）防重放保护** | ① **Gateway 模式**：`session.resume` 发现 `status == "unknown"` 挂起项时展示解锁条，点击调用 `prompt.resolve_unknown` 恢复队列，绝不自动重发；② **API 模式**：收到 `409 unknown_execution` 时明确告警，不弹诱导重发入口。 | `[Mock 自动必测]` |
| **AC-09** | **长历史多页加载与隐藏防复活** | 混杂内部 `subagent` 记录的 \> 100 条会话：一级栏与二级栏均能连续翻页看第 30 条以外的记录，不因过滤内部会话提前断页；已移除隐藏的旧会话挤到第 2 页后绝不复活。 | `[Mock 自动必测]` |
| **AC-10** | **中途插话（Steer）与结束瞬间防丢稿** | 运行中插话进入可见对话流且重开刷新不重复；在回答刚结束瞬间按回车收到拒绝（如 `409 run_not_accepting_steer`）时，文字无损退回当前输入框草稿槽。 | `[Mock 自动必测]` |
| **AC-11** | **双向审批与未知反向 RPC 秒拒** | 单轮连续触发多次高危命令审批均正常流转归档、失败回退按钮不死锁；Gateway WS 收到未实现的反向请求（如 `display.*`）立即回 `-32601`，服务端协程不挂起。 | `[Mock 自动必测]` |
| **AC-12** | **任务真取消（`Esc`）与防半截污染** | 生成中途按 `Esc`：Gateway 模式携带 `admission_id` 调 `prompt.cancel`，API 模式调 `/stop`；取消后下一轮继续发言绝不因半截 `responseId` 报 400/404。 | `[Mock 自动必测]` |
| **AC-13** | **永久 `"Bot Chat"` 的 `/compact` 行为** | 在永久 `"Bot Chat"` 输入 `/new` 或 `/reset`：Gateway 模式调用 `slash.exec("/compact")` 真压缩上下文且保留同一会话；API 模式诚实提示压缩取决于网关模式。 | `[Mock 必测 + 实机验证]` |
| **AC-14** | **同名模型跨提供商路由与思考强度** | 选择 `providerA/modelX` 与 `providerB/modelX` 时请求准确携带对应 `provider`；支持推理的模型按会话携带 `reasoning.effort`，切到不支持的模型自动清除。 | `[Mock 自动必测]` |
| **AC-15** | **半程断流尾部正文补齐与进度护栏** | 流式输出前半段后模拟断流，后端终态 `output` 含完整全文时精确补齐缺失后半段且不重复前半段；彩色进度不回显敏感原文、不虚报"已更新记忆"或未核实的后台回顾。 | `[Mock 自动必测]` |
| **AC-16** | **双擎 1 秒热回滚与后台进程零侵扰** | 日常自动探活绝不拉起用户已关闭的网关（无 `--start`）；修改 `config.toml` 的 `transport = "api"` 切回窗口 1 秒内无损切回纯 HTTP 模式，草稿与历史完好无损。 | `[Mock 必测 + 实机验证]` |

