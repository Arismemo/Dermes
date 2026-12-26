# **HermesLite 04：v0.2 代码审查报告与 v0.3 全能力渐进式设计方案**

# **第一部分：v0.2 现存仓库（Arismemo/Dermes）全面代码审查报告**

## **1.1 审查总评与已达标亮点**

对当前仓库全量源码（前端 12 个 TypeScript/React 文件 \+ 后端 5 个 Rust 模块 \+ Tauri v2 构建配置）逐行审查后，**v0.2 基座整体完成度优秀**：

* **架构护栏全部守住**：100% 采用 Tauri v2 `@tauri-apps/api/core` 的 `invoke` 与 `Channel` 流式通道；锁定 Tailwind CSS v4 Vite 插件，未产生冗余 v3 配置文件；macOS 原生 `NSVisualEffectMaterial::Sidebar` 毛玻璃与 `Overlay` 无边框融合顶栏配置准确。  
* **后端工程实现有加分项**：  
  1. `config.rs` 在 Unix 下主动使用 `0o600` 权限创建 `config.toml`，防止同机其他用户读取明文 `api_key`。  
  2. `hermes.rs` 主动维护了 `call_ids_by_item: HashMap<String, String>`，解决了参数增量事件只带 `item_id` 不带 `call_id` 的映射问题。  
  3. `config.rs`、`tunnel.rs`、`hermes.rs` 均附带了高覆盖率的单元测试与本地异步 TCP/HTTP Mock 测试。

但在真实高频使用场景下，当前代码存在 **2 个 P0 级数据/上下文损坏缺陷**、**4 个 P1 级热更新与交互缺陷** 以及 **3 个 P2 级边界体验缺陷**，必须在进入新功能开发前先行清零。

## **1.2 九项现存缺陷精确定位与纠错清单**

| 级别 | 编号 | 所在文件与行号 | 缺陷现象与根因分析 | 强制修复方案 |
| :---- | :---- | :---- | :---- | :---- |
| **P0** | **BUG-01** | `src/App.tsx` (L118-131, L262-270) | **按 `Esc` 中断或报错会污染 `lastResponseId` 导致后续多轮对话报废**：收到 `started` 事件时立即将未完成的 `responseId` 写入了 `thread.lastResponseId`。一旦用户中途按 `Esc` 或断网，服务端未完成落库，下一轮携带该半截 `previousResponseId` 请求会直接报 400/404；同时 `handleCancelStream` 未执行 `cancelAnimationFrame`，残余帧会篡改已取消状态。 | ① `started` 事件仅记录消息级临时 ID，**只在 `completed` 事件且 `responseId` 非空时提交更新 `thread.lastResponseId`**；② 引入 `cancelledReqIdRef` 拦截已取消请求的残余事件，并在取消时立即 `cancelAnimationFrame` 清空 `pendingTextRef` / `pendingReasoningRef`。 |
| **P0** | **BUG-02** | `src-tauri/src/hermes.rs` (L303-337, L451-461) | **非字符串 JSON 工具输出/参数被静默丢弃，且工具状态早产**：① `collect_text` 遇到 JSON Object/Number/Bool 直接返回空串，且漏判推理摘要常用的 `summary_text` 字段；② `item["arguments"].as_str()` 在参数为 JSON 对象时变空串；③ `function_call_output` 未限制 `is_done`，在 `added` 阶段就提前把工具标为完成，且缺少 `call_id` 回退查找。 | ① 扩展 `collect_text` 支持 `summary_text` 并对非字符串 JSON 使用 `serde_json::to_string_pretty` 兜底；② `arguments` 对非字符串调用 `.to_string()`；③ `function_call_output` 仅在 `is_done`（或 `output` 非 Null）时触发，并回退查找 `call_ids_by_item` 与 `resolve_call_id`。 |
| **P1** | **BUG-03** | `src/App.tsx` (L18-25, L47-53) | **流式 60fps 同步 `JSON.stringify` 写 `localStorage` 引发长会话卡顿，且异常退出残留永久转圈**：每次 RAF 刷增量文本都触发全量 `threads` 同步序列化落盘；生成中途关窗会把 `status: "streaming"` 存入磁盘，下次启动永久转圈。 | ① 启动加载 `loadStoredThreads` 时将所有残留 `streaming` 消息清洗为 `cancelled`、残留 `running` 工具清洗为 `done`；② 流进行期间跳过 `localStorage.setItem`，改为流结束立即写入 \+ 空闲 400ms 防抖写入。 |
| **P1** | **BUG-04** | `src-tauri/src/lib.rs` (L26-47), `src/App.tsx` | **外部修改 `config.toml` 保存后切回窗口不生效**：`active_profile()` 优先命中内存旧缓存，只要激活节点 ID 未变就永远不重读磁盘，改了 `api_key`、`ssh_tunnel` 或新增节点均不生效。 | ① `lib.rs` 中 `active_profile()` 每次直接调用 `config::load_or_init_config()` 热读磁盘并同步内存；② `App.tsx` 监听窗口 `focus` 事件，非流式状态下切回窗口自动静默刷新配置与连接状态。 |
| **P1** | **BUG-05** | `src-tauri/src/lib.rs` (L109-129), `tunnel.rs` (L116-134) | **4.5s SSH 握手窗口期内按 `Esc` 失效 \+ macOS `.app` 环境 `ssh` 找不到 `~` 与 Homebrew 依赖**：① `ensure_tunnel` 在 `tokio::spawn` 之前阻塞执行，期间 `active_streams` 无记录，按 `Esc` 无法取消；② 无 Shell 直调 `ssh` 时 `~/` 不展开、引号参数被按空格切碎，且 Finder 启动 `.app` 时 `PATH` 无 `/opt/homebrew/bin`。 | ① 将 `ensure_tunnel` 移入 `tokio::spawn` 内部，先注册 `AbortHandle` 再建连；② `tunnel.rs` 实现单双引号参数分词与 `~/` 家目录展开，并为 `ssh` 子进程注入 `/opt/homebrew/bin:/usr/local/bin` 到 `PATH`。 |
| **P1** | **BUG-06** | `src/components/MarkdownRenderer.tsx` (L107-115) | **点击回答中的外部网页链接无任何反应**：Tauri `WKWebView` 默认拦截 `<a target="_blank">` 外跳。 | Rust 端新增 `open_external_url` Command（严格校验 `http://` 或 `https://` 前缀后调用 `open`），前端 `<a>` 标签 `onClick` 拦截并调用该 Command。 |
| **P2** | **BUG-07** | `src/components/CommandPalette.tsx` (L124-143) | **`⌘K` 无法搜到第 16 条之前的历史对话**：先执行了 `threads.slice(0, 15)` 再按搜索词过滤。 | 搜索词为空时展示最近 15 条；搜索词非空时先对全量 `threads` 匹配过滤后再 `.slice(0, 20)`。 |
| **P2** | **BUG-08** | `src-tauri/src/config.rs` (L89-94) | **`normalize_base_url` 对 `"http://host:8642//v1/"` 残留末尾斜杠**：`trim_end_matches("/v1")` 后未再次清理前导多余 `/`。 | 改为循环剥离末尾 `/` 与末尾 `/v1`（或末尾追加 `.trim_end_matches('/')`），同时保留多代理前缀如 `/p/coder`。 |
| **P2** | **BUG-09** | `src-tauri/src/lib.rs` (L209-216) | **应用退出时可能因等待隧道锁卡顿 \+ 仓库杂项文件**：`RunEvent::Exit` 直接 `block_on` 等待 `tunnel` 锁；此外仓库含无用的 `icons/android`、`icons/ios` 与根目录 `app-icon.png`，缺少 `README.md`。 | 退出钩子先遍历 `active_streams` 全部 `abort()` 释放锁，再 `tunnel.stop().await`；清理移动端图标与根目录源图，补齐极简 `README.md`。 |

# **第二部分：Hermes 核心缺失功能盘点与 v0.3 红蓝对抗设计**

## **2.1 当前客户端缺失的 Hermes 核心能力清单**

v0.2 只是一个"能发纯文本的 `/v1/responses` 聊天窗口"，对照 Hermes Agent API Server（端口 8642）完整能力矩阵，目前缺失了 **6 项决定日常主力可用性的核心功能**：

1. **高危命令交互式审批（Human-in-the-Loop Approval）**：Hermes 执行受保护终端命令或 `execute_code` 时支持挂起等待人工审批（`once` / `session` / `always` / `deny`）。走 `/v1/responses` 无回复通道会被直接拦截或卡死，必须接入 `/v1/runs` 控制面。  
2. **服务端真中断（Server-side Stop）与运行中插话纠偏（Mid-Run Steer）**：v0.2 按 `Esc` 只断开本地流，远端 Agent 仍在后台继续跑耗时甚至危险的脚本；且 Agent 跑多步任务偏离方向时，无法像 CLI `/steer` 那样中途递话纠偏。  
3. **多模态视觉输入（截图粘贴 `⌘V` / 拖拽文件）与工作目录绑定（Working Directory `cwd`）**：日常粘贴报错截图、架构图或限定 Agent 操作本地某个代码仓目录，目前完全不支持。  
4. **服务端跨平台会话同步与对话分支（`/api/sessions` & `/branch` Fork）**：在 CLI、Telegram、Slack 或定时任务里产生的会话无法在桌面端查看与接续；也无法在某轮回答处一键派生新分支（Fork）。  
5. **Skills 技能库感知直呼（`@skill`）与单会话模型按需切换（`/v1/skills` & `/api/model/options`）**：客户端不知道服务端装了哪些 `~/.hermes/skills/`，也无法在复杂推理任务时临时切换底层模型。  
6. **定时任务管理（Cron Jobs `/api/jobs`）与步数耗尽续跑（`incomplete` / Token 统计）**：无法查看、暂停、新建或手动立即触发（Trigger Now）Hermes 后台定时任务；当复杂任务撞上 `agent.max_turns` 步数上限返回 `incomplete` 时缺少一键续跑引导。

## **2.2 红蓝对抗：如何把 6 大重型能力塞进"究极简洁"的界面？**

继续贯彻第一性原理：**Day-0 首屏绝不增加哪怕一个新按钮！所有复杂功能严格遵循"事件触发显影"或"键盘意图召唤"。**

| 新增核心能力 | 红方批判（拒绝臃肿后台化） | 蓝方防守（硬核工程刚需） | v0.3 渐进式披露裁决（零首屏污染方案） |
| :---- | :---- | :---- | :---- |
| **1\. 双模引擎与高危命令审批** | 绝不能在界面搞个"待审批中心"角标或弹窗吓唬新用户。 | 不接 `/v1/runs/{id}/approval`，遇到受保护命令直接 `BLOCKED` 根本没法干活。 | **自动协议协商 \+ 内联审批条（`ApprovalBanner`）**：后台通过 `GET /v1/capabilities` 自动探测，支持 Runs 时优先走 `POST /v1/runs` \+ `GET /v1/runs/{id}/events`（旧版自动回退 `/v1/responses`）。平时 0 UI；**仅当流中收到 `approval.request` 时**，在当前消息轨迹下原位滑出琥珀色内联审批卡片，支持快捷键 `Y`（允许一次）、`A`（本会话允许）、`N`（拒绝），点击后卡片即刻收拢归档进轨迹。 |
| **2\. 运行中插话（Steer）与服务端真停止** | 不要在输入框旁边并排放"发送"、"插话"、"强制停止"三个按钮！ | 跑 20 步编译排错时发现方向错了，必须能中途插话；按 `Esc` 必须真停掉服务端进程。 | **输入框动态变身**：Agent 运行期间**不再禁用输入框**！输入框为空时右侧仍显示黑色停止方块（点击或按 `Esc` 调用服务端 `POST /v1/runs/{id}/stop` 真杀进程）；一旦用户在运行中敲入文字，右侧按钮自动变为琥珀色"插话纠偏"箭头，按 `Enter` 调用 `POST /v1/runs/{id}/steer` 无缝注入指令并闪现 `已向运行中的 Agent 追加指令` 微提示。 |
| **3\. 截图粘贴、文件拖拽与工作目录 (`cwd`)** | 严禁在输入框底下摆一排"上传图片、上传文件、选择文件夹、选择技能"图标栏！ | 贴报错截图和指定代码仓路径是每天用 50 次的高频动作。 | **动作触发显影**：输入框默认依然只有纯文本框 \+ 发送箭头。① 当用户直接按 **`⌘V` 粘贴剪贴板图片** 或 **把图片/代码文件拖进窗口** 时，输入框顶部才自动长出缩略图/文件胶囊；② 当用户在 `⌘K` 选择"设置工作目录"或输入 `/cwd 路径` 时，输入框底部才浮现一枚极简 `📁 repo-name ×` 胶囊（通过请求 `instructions` 注入路径约束），点 `×` 即消失。 |
| **4\. 服务端会话同步与 `/branch` 分支** | 不要搞"本地会话 Tab / 云端会话 Tab"双列表切换，太割裂！ | 我在终端或 Telegram 跑了一半的会话，回到 Mac 桌面端必须能接着聊，还能开分支。 | **单列表无感融合 \+ 悬停微动作**：连接成功后后台静默拉取 `GET /api/sessions?limit=30`，与本地会话按时间合并去重；来自 CLI/Telegram/Cron 的服务端会话仅在标题右侧带一枚极淡的 `CLI` / `TG` / `CRON` 微标，点开时懒加载 `GET /api/sessions/{id}/messages` 并通过 `X-Hermes-Session-Key` 续接。每条已完成回答的悬停工具栏（平时隐形）在"复制"旁新增 `分支` 按钮，一键调用 `POST /api/sessions/{id}/fork`。 |
| **5\. Skills 技能直呼与按会话切模型** | 不要做左侧"技能商城"二级页面，也不要在顶栏放模型下拉框！ | 装了十几个自定义 Skill 记不住精确名字，复杂任务需要临时切推理模型。 | **`@` 原位补全浮层 \+ `⌘K` 模型覆盖**：后台静默缓存 `GET /v1/skills` 与 `GET /api/model/options`。用户在输入框敲 **`@`** 时光标上方浮出极简技能补全列表（过滤技能名与简介），选中后插入 `@skill_name` ；切模型收纳在 `⌘K`（或敲 `/model`），仅当当前会话覆盖了默认模型时，输入框右下角才显示微字模型标签。 |
| **6\. Cron 定时任务与步数上限续跑** | 定时任务一周才改两次，绝不能占主界面常驻导航栏。 | 需要随时看一眼定时巡检有没有报错、手动点一下"立即执行"或暂停。 | **`⌘K` 召唤式 `JobsSheet` \+ 步数耗尽续跑胶囊**：通过 `⌘K` → `定时任务 (Cron Jobs)`（或敲 `/jobs`）呼出轻量模态面板，支持查看状态、立即触发（`run`）、暂停/恢复与一句话新建。当单轮达到 `max_turns` 返回 `status: "incomplete"` 时，在回答末尾浮现 `已达单轮步数上限 · 点击继续执行` 胶囊，点击自动发送续跑指令。 |

# **第三部分：Hermes API Server v0.3 对接协议规范**

## **3.1 能力自动发现与双模传输路由（Transport Negotiation）**

连接节点或切换 Profile 时，Rust 后端按以下顺序探测并缓存 `NodeCapabilities`：

1. `GET /health`：确认存活并记录基础延迟 `latency_ms`。  
2. `GET /v1/capabilities`（带 `Authorization: Bearer {api_key}`）：  
   * 若返回 `200 OK`，解析服务端宣告的能力位（是否支持 `/v1/runs`、`approval_events`、`run_approval_response`、`reasoning_streaming`、`session_key_header` 等）。  
   * 若返回 `404`（旧版 Hermes），自动标记 `supports_runs = false`，无缝回退至 v0.2 已有的 `POST /v1/responses` 引擎。  
3. 并行静默预热（失败不阻塞主流程，返回空列表兜底）：  
   * `GET /v1/skills` 与 `GET /v1/toolsets`：获取技能目录与工具集状态。  
   * `GET /api/model/options`（失败则回退 `GET /v1/models`）：获取可选模型清单。  
   * `GET /api/sessions?limit=30`：获取服务端近期会话摘要列表。

## **3.2 `/v1/runs` 控制面核心端点契约**

当 `supports_runs == true` 时，对话轮次优先使用 Runs 控制面（也可配置强制指定 `transport = "auto" | "runs" | "responses"`）：

| 动作 | 方法与路径 | 请求头 / 请求体契约 | 关键响应与流事件处理 |
| :---- | :---- | :---- | :---- |
| **发起执行** | `POST /v1/runs` | Header: `Authorization: Bearer {key}`, `X-Hermes-Session-Key: {session_key}`, `Idempotency-Key: {request_id}`Body: `{"input": prompt_or_parts, "model": model, "instructions": optional_cwd_and_skill_hint}` | 返回 `200/202` JSON 含 `"run_id": "run_..."`（及可选 `"session_id"`），前端立即绑定 `activeRunId`。 |
| **订阅事件流** | `GET /v1/runs/{run_id}/events` | Header: `Authorization: Bearer {key}`, `Accept: text/event-stream` | 消费 SSE：兼容文本增量、思考增量、工具开始/输出、`approval.request`（进入待审批态）、`approval.responded`、以及终态 `completed` / `incomplete` / `cancelled` / `failed`。自动忽略 `: keepalive` 注释行。 |
| **服务端真停止** | `POST /v1/runs/{run_id}/stop` | Header: `Authorization: Bearer {key}` | 用户按 `Esc` 时**先异步发该请求通知服务端终止 Agent 进程**，再 abort 本地 SSE 读取任务。 |
| **运行中插话** | `POST /v1/runs/{run_id}/steer` | Body: `{"text": "用户补充的纠偏指令"}` | 在下一个工具边界注入文本（若目标版本返回 `404`，尝试兼容路由 `POST /v1/runs/{run_id}/messages`，仍不支持则提示当前服务端版本不支持实时插话）。 |
| **高危命令审批** | `POST /v1/runs/{run_id}/approval` | Body: `{"choice": "once" | "session" | "always" | "deny", "decision": 同 choice, "approval_id": optional_id}` | 同时携带 `choice` 与 `decision` 同值字段以兼容 Hermes 不同小版本的字段解析。 |

**多模态图片与文件载荷兼容规则**：

* 在 `/v1/responses` 模式下，带图片时 `input` 发送结构：`[{"role": "user", "content": [{"type": "input_text", "text": "..."}, {"type": "input_image", "image_url": "data:image/png;base64,..."}]}]`。  
* 在 `/v1/runs` 模式下，若仅纯文本则 `input` 传字符串；若含图片则按结构化多模态 content 数组传递（单张图片大小在前端限制 `<= 8MB`，超出提示压缩，避免 IPC 管道阻塞）。  
* 拖入的本地代码/文本文件（`.rs`, `.ts`, `.py`, `.md`, `.json`, `.toml`, `.log` 等，限制 `<= 200KB`）直接由前端 FileReader 读取文本，组装为 `<attached_file name="...">...</attached_file>` 拼入本轮输入，无需调用服务端不支持的 `input_file`（Hermes API 对 `input_file` 会返回 `400 unsupported_content_type`）。

# **第四部分：给 GLM-5.4 的补充防错铁律（第 9～14 条）**

在严格保留《01-DESIGN》前 8 条铁律的基础上，v0.3 新增以下 **6 条强制铁律**：

9. **严禁向 Hermes 发送 `input_file` 或非图片 `data:` URL**：Hermes API Server 明确对 `file` / `input_file` / `file_id` 返回 `400 unsupported_content_type`。图片只能用 `data:image/(png|jpeg|webp|gif);base64,...`；文本/代码附件必须在客户端读取为纯文本代码块拼入 prompt。  
10. **严禁因 `/v1/capabilities`、`/api/sessions`、`/api/jobs` 或 `/v1/skills` 返回 `404` 而判定节点断连**：节点是否在线**唯一以 `GET /health` \+ `GET /v1/models` 为准**！扩展管理端点在旧版或受限反代下可能不可用，Rust 端必须优雅降级（返回空数组或回退 `/v1/responses`），绝不能让顶栏报红灯。  
11. **严禁在点击"停止（Esc）"时只掐本地 Socket 不调服务端 Stop**：只要当前流拥有 `run_id`，`cancel_stream` 必须先向 `{base_url}/v1/runs/{run_id}/stop` 发起带 3 秒超时的 POST 请求，同时 abort 本地 SSE 流。  
12. **严禁在首屏（Stage-0）渲染任何附件按钮、模型选择器、Cron 按钮或技能面板**：多模态靠 `onPaste` / `onDrop` 触发；技能靠输入 `@` 触发；模型切换、工作目录设置、Cron 定时任务一律收纳在 `⌘K` / `/` 命令面板中。  
13. **严禁在审批请求中只传单一字段名**：调用 `POST /v1/runs/{run_id}/approval` 时，JSON Body 必须同时包含 `"choice": decision` 和 `"decision": decision`（取值为 `"once" | "session" | "always" | "deny"`），若有 `approval_id` 一并附上，确保跨版本 100% 兼容。  
14. **严禁多代理路径（`/p/<agent>`）被 `normalize_base_url` 误删**：清洗 `base_url` 时只能循环剥离末尾 `/` 和末尾 `/v1`，必须完整保留类似 `http://127.0.0.1:8642/p/coder` 的多 Profile 路由前缀。

# **第五部分：v0.3 升级后的完整工程目录结构**

```
hermes-lite/
├── README.md                        # [新增] 极简配置指南与快捷键速查
├── index.html
├── package.json
├── tsconfig.json
├── vite.config.ts
├── src/
│   ├── main.tsx
│   ├── index.css
│   ├── types.ts                     # [升级] 新增审批、Steer、附件、Skills、Jobs、Sessions 类型
│   ├── App.tsx                      # [升级] 修复 BUG-01/03/04 + 双模状态机 + 审批/Steer/服务端会话融合
│   └── components/
│       ├── TitleBar.tsx             # 保持零噪音渐进式顶栏
│       ├── Sidebar.tsx              # [升级] 融合本地与服务端会话 + 极淡来源标签 (CLI/TG/CRON)
│       ├── CommandPalette.tsx       # [升级] 修复全量搜索 + 新增模型切换、工作目录绑定、打开 Cron 面板
│       ├── JobsSheet.tsx            # [新增] ⌘K 唤出的轻量 Cron 定时任务管理模态抽屉
│       ├── ApprovalBanner.tsx       # [新增] 收到 approval.request 时内联滑出的高危命令审批卡片
│       ├── SkillPopover.tsx         # [新增] 输入框敲 @ 时浮出的极简 Skills 自动补全列表
│       ├── ExecutionTrace.tsx       # [升级] L1/L2/L3 轨迹 + 审批记录与 Token 用量微字展示
│       ├── MarkdownRenderer.tsx     # [升级] 修复 BUG-06 外链通过 Rust 安全唤起系统浏览器
│       ├── MessageItem.tsx          # [升级] 接入 ApprovalBanner + 悬停"分支 (Fork)" + incomplete 一键续跑
│       ├── MessageList.tsx          # 智能防打架滚底列表
│       └── Composer.tsx             # [升级] 运行中实时插话 (Steer) + ⌘V 贴图/拖拽文件胶囊 + @skill + 📁cwd 胶囊
└── src-tauri/
    ├── Cargo.toml
    ├── build.rs
    ├── tauri.conf.json
    ├── capabilities/
    │   └── default.json
    └── src/
        ├── main.rs
        ├── lib.rs                   # [升级] 修复热加载/取消锁 + 注册全部 v0.3 Commands
        ├── config.rs                # [升级] 修复 normalize_base_url 连续斜杠与多代理路径兼容
        ├── tunnel.rs                # [升级] 支持引号分词、~/ 展开与 macOS Homebrew PATH 注入
        ├── hermes.rs                # [升级] 修复 JSON 工具输出 + 能力探测 + /v1/runs 与 /v1/responses 双模引擎
        └── management.rs            # [新增] 封装 /api/sessions、/api/jobs、/v1/skills、/v1/toolsets、/api/model/options
```

