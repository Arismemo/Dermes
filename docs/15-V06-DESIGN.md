Dermes 15：v0.6 进阶生产力闭环（检查点回滚 · 工作区引用 · 并行子代理 · 上下文透视）设计方案文档（GPT-6.3 Astra 专版）
阶段定位与前置基线声明：


1. 本文档（Doc 15）与配套的《Dermes 16：v0.6 详细实施规范》（Doc 16）定义了 Dermes 在完成 v0.4.1（状态收敛与统一空间） 和 v0.5.0（Native Gateway + API Server 双擎、四合一智能体档案台、算力透镜、技能管理 —— 即 Docs 09 ～ 14） 之后的下一阶段产品架构。
2. 前置门禁硬要求：执行模型（gpt-6.3-astra）必须先完整交付并通过 Docs 09 ～ 14 的全部编译与验收门禁（M0 ～ M7），在 v0.5.0 双擎底座完全稳定后，方可进入本文档规划的 v0.6.0（M8 ～ M11） 施工阶段。
0. 产品演进哲学：如何拥有 IDE 级深度掌控力而绝不变成臃肿 IDE？
在 v0.5.0 接入 Hermes 1.1.1 共享网关（hermes-gateway-v1 over /api/ws）并统一了 L1 身份空间 | L2 会话列 与 ⌘I 四合一档案台后，Hermes 底层引擎最具差异化的三项高阶工程能力已在协议层就绪，但在客户端交互层尚处于隐身状态：


1. 文件系统影子检查点（Shadow Checkpoints & /rollback）：Agent 改写代码前自动通过影子 Git 仓库创建快照，网关原生提供 rollback.list、rollback.diff、rollback.session_diff、rollback.restore。
2. 工作区上下文内联引用（Context References: @file / @folder / @diff）：无需复制粘贴大段代码，直接用 @ 引用当前项目文件或未提交 Git 变更，网关原生提供 complete.path 与内联展开能力。
3. 并行子代理编排控制（Parallel Subagents: subagent.list / tail / steer / interrupt）：主 Agent 调用 delegate_task 并发派生多达 10 个独立子代理时，网关支持实时观测每个子代理进度并单独对其插话纠偏或中止。


官方 Hermes Desktop 为了承载这些能力，在界面中塞入了常驻文件资源管理器、右侧并排网页预览轨、内置 xterm.js 终端与 Git 暂存面板，导致包体积与常驻内存暴涨。


Dermes v0.6 的核心破局法则——「零新常驻面板 · 原位按需生长」：


* 坚决不做（永久排除清单）：内置文件树侧栏、内置 PTY 终端模拟器、右侧并排网页/Office 预览浏览器、Git Commit/Push 图形客户端、消息平台（Telegram/Discord）运维配对表单、桌面插件与像素电子宠物（PetDex）、每轮额外消耗 Token 的追问预测器。
* 克制做精（v0.6 四大增量闭环）：
   1. 改过文件才浮现的「检查点 Diff 预览与两步安全回滚」（RollbackSheet）；
   2. 复用现有单一 @ 补全框的「工作区文件与 @diff 引用」；
   3. 折叠在现有 ExecutionTrace 内部的「并行子代理实时树与单子代理插话/中止」；
   4. 按需唤出的「会话上下文 Token 构成透视（/ctx）与纯净 Markdown 归档导出（/export）」。
1. 面向 GPT-6.3 Astra 的八条 v0.6 专属防越界铁律（Guardrails V6-1 ～ V6-8）
在继承 Doc 09（10 条总铁律）、Doc 12（算力 6 铁律）、Doc 13（技能 6 铁律）与 Doc 14（统一空间裁决）的基础上，v0.6 新增以下 8 条硬性约束：


1. 铁律 V6-1（零新增常驻像素令）：
   * v0.6 上线后，首屏 Stage-0、主顶栏 TitleBar、WorkspaceSidebar（L1/L2）、AgentInspectorModal（4 个 Tab）以及 <Composer> 默认外观不得增加哪怕 1 个常驻图标或状态栏！所有 v0.6 控件必须在特定上下文条件满足时才原位按需显影。
2. 铁律 V6-2（回滚操作先看 Diff 后二次确认令）：
   * rollback.restore 会直接改写用户工作区磁盘上的真实源码文件，属于高风险破坏性写操作。严禁提供"单击即直接覆盖磁盘"的快捷回滚按钮！必须强制遵循 「打开 RollbackSheet → 预览受影响文件清单与 Unified Diff → 点击二次确认恢复」 流程，且在当前会话仍处于 streaming 生成态时严禁执行回滚。
3. 铁律 V6-3（@file 路径沙箱与敏感凭据零泄露令）：
   * 本地工作区文件补全与内容/Diff 读取必须严格限制在当前会话显式绑定的 workingDir（经 fs::canonicalize 校验）范围之内。
   * 严禁列出或读取 .env、.env.*（不含 .example/.sample/.template）、*.pem、*.key、*.p12、id_rsa、.git/config 等敏感密钥文件（必须与 attachments.ts 的 isSecretFile 同标准拦截）；当未绑定 workingDir 且非 Gateway complete.path 会话时，绝不默认扫描用户系统主目录 ~/！
4. 铁律 V6-4（大目录检索限时限流防卡顿令）：
   * 本地文件模糊补全必须自动跳过 .git、node_modules、target、dist、build、__pycache__、.venv、.next 等重型构建/依赖目录，遍历最多扫描 5,000 个条目或 150ms 超时即止，前端输入做 80ms 防抖，确保大型 Monorepo 下打字 60fps 零掉帧。
5. 铁律 V6-5（子代理按需轮询与失焦停表令）：
   * 当一轮回答没有触发 delegate_task 或子代理事件时，子代理观测器开销必须为 0。
   * 仅当用户在 ExecutionTrace 中主动展开某个正在运行的子代理详情行时，才允许对该 subagent_id 启动 subagent.tail 增量拉取（或消费流事件），一旦该子代理进入终态、用户收起折叠面板或整轮对话结束，必须立即销毁轮询定时器，杜绝后台僵尸请求。
6. 铁律 V6-6（单子代理控制精准隔离令）：
   * 对某个子代理执行 subagent.steer 或 subagent.interrupt 时，必须精确绑定该子代理自身的 subagent_id，严禁误触顶层 handleCancelStream 把主 Agent 的整轮回答掐断！
7. 铁律 V6-7（先探后写校准 RPC 载荷令）：
   * 在编写 v0.6 的 Gateway RPC 调用前，必须先在只读模式下查阅本机 Hermes 1.1.1 的 tui_gateway/ 源码，核对 rollback.list / diff / session_diff / restore、subagent.list / tail / steer / interrupt、complete.path、session.context_breakdown、session.export 的真实入参与返回字段结构。
8. 铁律 V6-8（双擎诚实裁剪令）：
   * 凡依赖共享网关 Authority 的能力（如 rollback.*、远端 subagent.tail/steer、session.context_breakdown），在纯 HTTP ApiServerTransport 节点上必须根据能力位自动隐藏入口或在斜杠唤起时给出清晰诚实的单行说明，绝不伪造假数据或触发未捕获异常。
2. 核心设计一：影子检查点与文件安全回滚（Checkpoints & /rollback）
2.1 触发与渐进显影机制
* 自动标记变更轮次：
   * 在流式执行过程中，当某轮回答完成了文件变更类工具调用（如 write_file、edit_file、patch、terminal / bash、execute_code），或在流结束后于 Gateway 模式下轻量查询 rollback.list({ session_id }) 发现新增了检查点快照时，将该轮 ChatMessage 关联上对应的 checkpointId（或标记会话 hasCheckpoints = true）。
* 两处低噪入口：
   1. 消息底部悬停栏微动作：仅在涉及文件变更/拥有检查点的已完成回答底部悬停栏（原 复制 · 分支 · 沉淀为技能 右侧），按需浮现 ↺ 回滚变更 按钮（纯闲聊问答不显示）。
   2. 斜杠与命令面板：输入框敲 /rollback 回车，或在 ⌘K（仅 hasCheckpoints === true 时列出）选择 查看与回滚本会话文件检查点...。
2.2 RollbackSheet 轻量检查点审查抽屉规格
t
╭──────────────────────────────────────────────────────────────────────────────╮
│ ↺ 文件检查点与安全回滚 (Checkpoints)                    [本会话总变更]  [✕]  │
├──────────────────────────┬───────────────────────────────────────────────────┤
│ 检查点时间线             │ 变更预览 · 3 个文件 (+42 / -18)                   │
│                          │ ───────────────────────────────────────────────── │
│ ● #3 14:32 (修改配置解析)│ M src-tauri/src/config.rs                         │
│   └ 改动 2 个文件        │ M src/App.tsx                                     │
│ ○ #2 14:25 (重构侧栏组件)│ + src/lib/workspaceNav.ts                         │
│   └ 改动 3 个文件        │ ───────────────────────────────────────────────── │
│ ○ #1 14:18 (对话初始快照)│ @@ -112,7 +112,9 @@ impl ProfileConfig {          │
│                          │ -   pub transport: Option,                │
│                          │ +   pub transport: Option,                │
│                          │ +   pub provider: Option,                 │
├──────────────────────────┴───────────────────────────────────────────────────┤
│ ⚠ 恢复将把工作区磁盘文件覆盖回所选检查点状态     [取消]  [恢复到此检查点...] │
╰──────────────────────────────────────────────────────────────────────────────╯



* **交互闭环**：
  * 左侧列出会话检查点时间线（`rollback.list`），点击任意检查点在右侧加载 `rollback.diff`（点击右上角 `[本会话总变更]` 则调用 `rollback.session_diff` 查看整场会话累计改动的文件 Diff）；
  * Diff 渲染采用极简纯 CSS 着色（`+` 行淡绿底、`-` 行淡红底、`@@` 行灰紫字，零第三方重型语法高亮库依赖，单次展示上限 `200KB` 超出折叠提示）；
  * 点击右下角 `[恢复到此检查点...]` 时按钮变为琥珀色 `[确认覆盖磁盘并恢复]`，第二次点击调用 `rollback.restore`，成功后刷新列表并弹出轻提示 `"已将工作区文件恢复至检查点 #<n>"`，同时向当前对话流本地追加一条灰字系统留痕（不发给模型，仅作人类审计记录）。


## 3. 核心设计二：`@file` / `@diff` 工作区上下文内联引用


### 3.1 与现有 `SkillPopover` 无缝三合一合流


不增加任何新按钮，直接复用输入框敲 `@` 时的同一个 `SkillPopover` 浮层，按优先级分层展示最多 10 项候选：


```text
╭──────────────────────────────────────────────────────────╮
│ 专家分身 (Bots)                                          │
│ ● @coder · 代码实现                                      │
├──────────────────────────────────────────────────────────┤
│ 技能 (Skills)                                            │
│ ✨ @test-driven-development                              │
├──────────────────────────────────────────────────────────┤
│ 工作区上下文 (~/code/dermes)                             │ ◄─ 仅绑定了 cwd 或本地可补全时出现
│ ⎇ @diff · 当前 Git 未提交变更摘要与补丁                  │
│ 📄 @src/App.tsx                                          │
│ 📁 @src-tauri/src/                                       │
├──────────────────────────────────────────────────────────┤
│ ⚙ 管理与安装技能 (/skills)                               │
╰──────────────────────────────────────────────────────────╯
3.2 跨引擎检索与安全展开策略
环节
	NativeGatewayTransport（主力网关模式）
	ApiServerTransport（本机或远端 HTTP 保底模式）
	路径候选检索
	优先调用网关 complete.path({ session_id, prefix, cwd })（天然支持本机与 SSH 远端机器上的工作区路径！）；若网关返回 -32601 且为本机节点，回退至 Rust 本地沙箱目录扫描
	若为本机节点且已设 workingDir，走 Rust list_workspace_paths 沙箱扫描；若为纯远端 HTTP 节点且无本地目录，不显示工作区文件分组
	@file / @diff 提交展开
	若 M0 核实 prompt.submit 原生自动展开 @path 与 @diff（基于会话 cwd），优先走服务端原生展开（或 file.attach）；若会话为临时覆盖 workingDir，由客户端安全校验后注入标准 <context_ref> 块
	在本机绑有 workingDir 时，发送前由 Rust expand_workspace_references 在沙箱内读取命中的相对路径文件（单文件上限 120KB，总引用上限 240KB）及 git -C <cwd> diff HEAD，先经 isSecretFile 过滤，再封装附于 prompt 尾部（聊天气泡仅保留清爽的 @src/App.tsx 原文与引用微标，不把几千行代码刷屏塞满用户气泡！）
	4. 核心设计三：并行子代理（delegate_task）可观测与独立控制
4.1 寄生于 ExecutionTrace 的三级渐进视图
当主 Agent 调用 delegate_task（或流事件中出现 subagent.* 生命周期帧）时，不在聊天区外另开窗口，而是直接在当前消息的 ExecutionTrace 组件内升级渲染：


▼ 正在并行协作 · 2 个子代理运行中，1 个已完成
  │
  ├─ ✓ [子代理 #1] 检索 Hermes 1.1.1 网关协议文档          (已完成 · 12.4s)  ▸
  ├─ ⟳ [子代理 #2] 审计 src-tauri/src/native_gateway.rs    (执行中 · bash)   ▾
  │     ┌──────────────────────────────────────────────────────────────────┐
  │     │ $ cargo check --all-targets                                      │
  │     │ Checking dermes v0.5.0 (/Users/.../src-tauri)                    │
  │     ├──────────────────────────────────────────────────────────────────┤
  │     │ [ 给此子代理补充一句要求...                        ] [插话] [中止]│
  │     └──────────────────────────────────────────────────────────────────┘
  └─ ⟳ [子代理 #3] 编写前端 workspaceNav 状态机单测        (思考中...)       ▸

* 设计细节：
   1. 数据源双轨融合：既消费主连接实时推送的 subagent.* 事件流，也支持在 Gateway 模式下调用 subagent.list({ session_id }) 同步子代理花名册与状态。
   2. 按需 subagent.tail：默认所有子代理处于单行折叠态（仅显示目标摘要、当前活跃工具与状态图标）；只有点击某个子代理展开 ▾ 时，才拉取其最近 30 行执行输出（运行中每 1.5s 轻量增量 tail 一次，收起或完成即停）。
   3. 独立微控：在展开的运行中子代理卡片底部，可直接输入一句纠偏指令点击 [插话]（调用 subagent.steer({ session_id, subagent_id, text })），或点击 [中止]（调用 subagent.interrupt({ session_id, subagent_id }) 单独停掉跑偏的子代理，主 Agent 收到子代理中止回执后继续汇总其余子代理结果）。
5. 核心设计四：上下文构成透视（/ctx）与纯净会话导出（/export）
5.1 按需上下文透视浮层（/ctx / /context）
长对话进行到几十轮后，用户常遇到"Token 消耗突然飙升"或"模型注意力下降，不知道是历史太长还是工具输出占满了窗口"。


* 零常驻入口：
   1. 输入框敲 /ctx 或 /context 回车；
   2. 点击 ExecutionTrace 展开后底部的 Tokens: 18,420 in · 1,205 out 数字行；
   3. ⌘K 搜索 上下文 / context。
* 轻量透视卡片（ContextBreakdownModal）：
   * Gateway 模式下优先调用 session.context_breakdown({ session_id })（若不支持则回退 slash.exec({ session_id, command: "/context" }) 解析分类表）；API 模式下展示基于最近一轮 usage.inputTokens 与本地可见历史/工具输出的估算拆解（显式标注"本地估算"）。
   * 以一条极简的五色水平比例尺展示 系统与人设 · 持久记忆 · 技能索引 · 对话消息 · 工具调用上下文 各自占比；
   * 底部直接提供一枚 [立即压缩会话上下文 (/compact)] 按钮，看完占用超标顺手一点即可完成压缩瘦身！
5.2 纯净 Markdown 会话归档导出（/export / ⌘Shift+E）
* 输入框敲 /export（或按 ⌘Shift+E / ⌘K -> 导出当前对话为 Markdown...）：
   * Gateway 模式下可结合 session.export 或本地富轨迹序列化器，生成排版整洁的 .md 文档（包含会话标题、导出时间、空间/分身署名、完整问答正文，并将工具调用与思考过程优雅折叠进标准 HTML <details><summary>执行轨迹</summary>...</details> 块中，在 GitHub / Obsidian / Typora 中打开阅读体验极佳）；
   * Rust 后端通过 macOS 原生保存面板（或安全写入用户选定路径 / ~/Downloads/<sanitized-title>-<date>.md）落盘并弹出轻提示（附 [在 Finder 中显示]）。
6. v0.6 四大特性双擎兼容与诚实降级总表
v0.6 特性模块
	NativeGatewayTransport（主力 /api/ws）
	ApiServerTransport（本机 HTTP :8642）
	ApiServerTransport（纯远端无磁盘 HTTP）
	1. 检查点 Diff 与回滚 (/rollback)
	全功能原生支持（rollback.list / diff / session_diff / restore）
	隐藏悬停回滚钮；敲 /rollback 提示需开启本机 Gateway 模式使用检查点回滚
	隐藏悬停回滚钮；敲 /rollback 诚实提示远端 API 通道不支持文件系统回滚
	2. @file / @diff 上下文引用
	全功能支持（complete.path 支持本机及 SSH 远端路径补全 + 安全展开）
	绑定 /cwd 后完整支持（Rust 本地沙箱扫描补全 + 发送前安全展开 + 密钥拦截）
	仅补全 @bot 与 @skill，不展示本地工作区文件分组
	3. 并行子代理观测与单控
	全功能支持（子代理树、subagent.tail 实时日志、单子代理 steer 与 interrupt）
	展示 delegate_task 工具调用参数与最终汇总结果（无单子代理中途 steer/interrupt）
	展示 delegate_task 工具调用参数与最终汇总结果
	4. /ctx 透视与 /export 导出
	精确服务端 context_breakdown + 一键真 /compact + 本地 .md 导出
	本地 usage 比例估算（标明估算）+ 本地完整 .md 导出
	本地 usage 比例估算 + 本地完整 .md 导出