Dermes 23：v0.9.0 智能体编排与结构化阅读精修（三态收件箱 · 方案逐段批注 · 走查凭证 · 规划胶囊与会话授权 · 思考动态小标题 · 划词悬浮引用 · 表格工具条）详细设计与实施文档（GPT-6.3 Astra 专版）
阶段定位与路线图衔接声明：


1. 本文档（Doc 23）提炼自 Google Antigravity (agy) 的异步多智能体统筹与工程信任闭环，以及 Gemini App 的结构化信息局部消费与精准追问体验，在不引入内置受管浏览器、不引入重型代码编辑器分屏、不破坏 Day-0 空首屏的前提下，完整定义 7 项高密度前端交互能力。
2. 前置依赖与里程碑编号：本阶段编号为 Milestone 26 ～ Milestone 28（目标版本 v0.9.0），纯前端零新增第三方 NPM 依赖、零后端协议破坏：
   * 建议执行顺序：Doc 18 (v0.6.2 设置与多语言) -> Doc 19 (v0.7.0 模块拆解与严格 CSP) -> Doc 20 (v0.8.0 macOS 原生体感) -> Doc 22 (v0.8.5 编辑部微交互质感) -> Doc 23 (v0.9.0 智能体编排与结构化阅读) -> Doc 21 (v1.0.0 钥匙串与正式版封板)。
0. v0.9.0 专属八条防越界与防回归铁律（Guardrails G1 ～ G8）
gpt-6.3-astra 在实施本阶段时，必须无条件遵守以下 8 条铁律：


1. 铁律 G1（零常驻按钮与首屏纯净冻结令）：
   * 本阶段全部 7 项特性在 Day-0 首屏、主顶栏 TitleBar 与 <Composer> 空闲默认态下不得增加哪怕 1 个常驻图标！
   * 侧栏徽标仅在会话处于 阻塞 / 运行 / 未读 时显影；[📋 先出方案] 胶囊仅在开启规划模式时出现；[🛡 本会话已授权] 仅在当前会话确实存在 session 级放行记录时出现；走查卡仅在包含真实文件/验证证据的已完成工程轮次出现；批注钮、划词引用钮与表格工具栏全部严格按悬停或有效选区按需显影。
2. 铁律 G2（单一 main textarea 与既有组件单测 100% 零回归令）：
   * 保护 main textarea 唯一性：行内方案批注输入浮层（PlanAnnotationPopover）与宽表全屏预览浮层（ExpandedTableModal）必须通过 createPortal(..., document.body) 挂载在 <main> 元素之外，确保任何时刻 document.querySelectorAll("main textarea").length === 1 恒成立（tests/workspace_browser.py 零回归）。
   * 保护 </table> 与内联插话顺序：MarkdownRenderer.tsx 中的表格悬停工具栏（[复制 TSV] · [复制 Markdown] · [舒展宽表]）必须渲染在 <table> 标签上方（与 CodeBlock 顶栏一致），确保 </table> 闭合标签紧邻后续内联插话 <aside>，使 src/lib/components.test.mjs 中 indexOf("</table>") < indexOf("今天天气如何") 断言 100% 原样通过！
   * 保护 API 模式无 "回滚变更" 断言：收尾走查摘要卡（WalkthroughCard）仅当 Boolean(onRollback) 为真时才渲染 [审查变更差异] 动作按钮，且严禁在 onRollback === undefined 时输出 "回滚变更" 字样（保护 components.test.mjs L559）！
   * 保护侧栏 animate-pulse 计数断言：WorkspaceSidebar.tsx 在未传 attentionBySpace 或注意力状态为 "running" 时，L1 忙碌环必须原样保留 motion-safe:animate-pulse 类名，"blocked" 与 "unread" 状态均采用静态高辨识度圆点而不滥用 animate-pulse（保护 components.test.mjs L278）！
3. 铁律 G3（裸 /plan 客户端胶囊与带参 /plan <task> 服务端透传精准分流令）：
   * src/lib/skills.test.mjs（AC-S01）明确断言 parseSlashCommand("/plan 重构导航") === null（带任务参数的 /plan <task> 必须原样透传给 Hermes 服务端原生命令）。
   * 因此，parseSlashCommand 仅在输入裸 /plan（无任何后续参数）或裸 /fast（无后续参数）时才返回客户端命令 { kind: "plan-toggle" } / { kind: "plan-off" }（同时支持快捷键 ⌘⇧P 与 ⌘K 命令面板切换）；一旦 /plan 后面带有任务文字，立即返回 null 直通服务端！
4. 铁律 G4（批注与划词引用"气泡清爽、载荷组装、防间接路径注入"令）：
   * 用户通过划词引用（quotes）或逐段方案批注（planAnnotations）提交追问时：
      * 用户聊天气泡内仅渲染清爽折叠的引用微标（如 ↳ 引用 2 处片段 / ✎ 提交 3 处方案批注）与用户补充正文，绝不把大段原文塞满聊天气泡；
      * 拼装进模型请求载荷的引用与批注文本不得触发 @file / @diff 工作区本地文件读取（extractWorkspaceRefTokens 只扫描用户手敲的 input 原文），彻底阻断模型输出诱导文本经用户划词引用读取磁盘文件的侧信道风险。
5. 铁律 G5（收尾验证走查卡"只读诚实提炼、零伪造测试通过"令）：
   * WalkthroughCard 完全基于已完成轮次的 toolCalls（status === "done"）做纯前端确定性提炼，零额外 Token 消耗、零后台命令重跑。
   * 只有当验证命令输出明确包含通过特征且不含错误退出码时才标为 通过，若包含 FAILED、panicked、error:、exit code 非零则标为琥珀色 存在异常，输出被截断或无法判定时诚实标为 已执行，绝不谎报"测试通过"。
6. 铁律 G6（思考流动态小标题 O(1) 尾窗提取与零折行抖动令）：
   * 提取 reasoning 最新阶段小标题时，仅扫描末尾 1,200 字符并跳过未闭合代码围栏，提取结果限制在 38 个字符以内并与 ExecutionTrace 原摘要同行 truncate 单行展示，严禁撑高轨迹行引发流式阅读区上下跳动。
7. 铁律 G7（侧栏三态收件箱严格优先级与即看即消令）：
   * 状态优先级严格固定为：blocked（琥珀色实心圆点：存在待决 ApprovalBanner 或 PausedUnknown） > running（分身主题色脉冲环：正在后台自主执行） > unread（青蓝色实心微点：后台已完成但用户尚未切入查看） > idle（无标记）。
   * L1 身份空间徽标取该空间下所有会话的最高优先级状态；用户切入某条 unread 会话（且窗口可见）时立即清除该会话的 unread 标记。
8. 铁律 G8（表格 TSV 无损剪贴板与分层 Esc 兼容令）：
   * [复制 TSV] 必须清洗单元格内部的换行符与 Tab 字符，确保粘贴至 Excel、Google Sheets、Numbers 与 Linear 时行列 100% 严丝合缝；当 PlanAnnotationPopover 或 ExpandedTableModal 打开时，按 Esc 优先关闭当前浮层，绝不穿透误杀后台运行流。
第一部分：七大交互特性详细设计规格
1.1 特性一：侧栏"三态收件箱徽标"（Antigravity Inbox Attention States）
将 WorkspaceSidebar 从单纯的"历史文件夹"升级为可并行统筹多智能体的轻量指挥塔：


╭──────────────────────┬──────────────────────────────╮
│ ● Hermes          ⌘1 │ 📌 主对话 · Bot Chat         │
│ ──────────────────── │   重构网关重连状态机       • │ ◄─ 后台刚跑完 (unread 青蓝点)
│ ◉ 代码实现        ⌘2 │   排查 VLAN 丢包       ⚠ 待批│ ◄─ 卡在命令审批 (blocked 琥珀徽标)
│ ⟳ 架构评审        ⌘3 │   审计 CSP 白名单策略      ⟳ │ ◄─ 正在后台自主执行 (running)
╰──────────────────────┴──────────────────────────────╯
  ▲ L1 自动汇总该空间最高优先级状态：@代码实现 显示琥珀色待决策点，@架构评审 显示主题色脉冲环

* 三种状态语义：
   1. blocked（最高优 · 等你拍板）：会话正停在 ApprovalBanner 等待按 Y / S / N，或处于 PausedUnknown 等待解锁。L1 空间圆点旁叠加醒目的静态琥珀色角标，L2 会话行右侧显示琥珀色 待确认 微标。
   2. running（次高优 · 自主干活）：Agent 或子代理正在流式生成/调用工具，无需人类介入。L1 保持现有的分身色 motion-safe:animate-pulse 呼吸环，L2 会话行右侧显示轻量旋转指示器。
   3. unread（常规 · 后台交卷）：当用户在 @architect 空间阅读时，@coder 的后台流进入 done / error / incomplete 终态；L1 与对应 L2 会话行右侧亮起一枚安静的 6px 青蓝色圆点（bg-sky-500），点开该会话即刻消点。
1.2 特性二：显式"先出方案"模式胶囊（/plan / ⌘⇧P）与本会话授权透视（Session Grants）
在 <Composer> 底部上下文微胶囊栏（原工作目录胶囊与 ComputeCapsule 所在行，平时无状态时整行 0 像素）按需生长两枚高透明度胶囊：t
╭──────────────────────────────────────────────────────────────────────────╮
│  帮我把 sessionDirectory 改成游标分页并补齐断流恢复                      │
│                                                                     [↑]  │
│  [📁 dermes ×]  [⚡ gpt-6.3-astra · 高 ×]  [📋 先出方案 ×]  [🛡 已授权: terminal] │
╰──────────────────────────────────────────────────────────────────────────╯



1. **`[📋 先出方案 ×]`（Planning Mode Capsule）**：
   * **触发**：输入裸 `/plan` 回车、按 **`⌘⇧P`**，或在 `⌘K` 选择 `切换先出方案模式 (Planning Mode)`；输入裸 `/fast` 回车或点胶囊上的 `×` 即退出。
   * **作用**：开启期间发出的任务请求，客户端自动在模型上下文（`api_text` / 附加指令，不污染用户可见气泡文本）注入只读规划契约——要求 Agent **只允许使用只读检索/读取工具勘察代码库，输出带明确模块边界、步骤与验证计划的结构化方案，在用户确认前严禁修改或删除任何磁盘文件**。
2. **`[🛡 已授权: terminal (+1)]`（Session Approval Grants Chip）**：
   * **触发**：仅当用户在当前会话的 `ApprovalBanner` 点击过 **`本会话允许 (S)`**（`resolvedChoice === "session"`）后才显影。
   * **作用**：鼠标悬停或点击即可查看本场会话已自动放行的受保护工具清单（如 `terminal`、`browser`），消除"我刚才是不是给过这个会话免审执行终端的权限？"的安全焦虑。


### 1.3 特性三：思考流"动态步骤小标题透出"（Gemini Live Thinking Headlines）


配合 `Doc 22` 的思考秒表，在 `ExecutionTrace` 折叠态单行摘要中实时透出模型当前推理到的阶段小标题：


```text
▸ 正在思考 (6s) · 核对 session.mutate 乐观锁代次边界…

* 当模型输出 reasoning_delta（如 **核对 session.mutate 乐观锁代次边界**\n首先检查... 或 ### 1. 排查非登录 Shell 环境变量）时，前端从尾部窗口实时提取最新一条小标题附在 正在思考 (Ns) 之后；用户无需点开几千字思考全文，就能实时感知模型推理方向是否跑偏（一旦跑偏可当场打字回车 steer 纠偏！）。
1.4 特性四：弥合信任鸿沟的"收尾验证走查摘要卡"（Antigravity Walkthrough Digest）
当一轮工程回答结束（status === "done"），且工具轨迹中包含实际的文件增删改或测试/构建验证命令时，在 ExecutionTrace 正下方、MarkdownRenderer 正文上方渲染一张紧凑的一行式走查凭证条（可点开查看涉及文件明细）：


╭──────────────────────────────────────────────────────────────────────────╮
│ ✓ 走查摘要 · 变更 3 个文件 (turn.rs, cli.rs +1) · 验证 cargo test (通过)  [审查变更差异] │
╰──────────────────────────────────────────────────────────────────────────╯

* 让开发者在读长篇总结前，1 秒内确认"它到底动了哪几个文件、有没有真跑过测试、测试过没过"，并在 Gateway 模式下直接点击右侧 [审查变更差异] 唤起 RollbackSheet 检视真实 Unified Diff。
1.5 特性五：方案文档"Google Docs 式逐段行内批注汇总"（Inline Plan Annotations）
当已完成回答被识别为结构化方案（包含 >= 2 个小标题或 >= 3 条有序/无序步骤列表，且当前会话可写）时：


  ### 2. 存储与锁策略
  使用临时文件写入后替换目标配置文件，并在外层加全局互斥锁。          [💬 批注]
  ┌─ ✎ 你的批注 ──────────────────────────────────────────────────────┐
  │ 这里不要用全局进程锁，请按与 Hermes 一致的同名 .md.lock 文件加锁   │
  └───────────────────────────────────────────────────────────────────┘


╭─ 待提交方案修订（已添加 2 处逐段批注） ────────────── [清空] [填入/提交] ╮
│  1. 「使用临时文件写入后替换...」 -> 改用同名 .md.lock 文件锁            │
│  2. 「默认开启每小时轮询...」     -> 默认关闭后台自动联网请求            │
├──────────────────────────────────────────────────────────────────────────┤
│  补充总体意见（可选，直接回车一并发送修订）...                      [↑]  │
╰──────────────────────────────────────────────────────────────────────────╯

* 零打断攒批注工作流：
   1. 鼠标悬停在方案的任意标题或列表步骤行右侧，浮现极轻的 [💬] 批注微钮；
   2. 点击后在 <main> 外层通过定位 Portal 弹出单行/紧凑批注卡，输入一句修改意见回车即钉在该段落下方（不会立刻发请求打断阅读）；
   3. <Composer> 输入框上方自动长出 待提交方案修订（已添加 N 处逐段批注） 汇总条；用户全部审完后直接按发送（可附带一句总评，也可空输入直接点发送），客户端一次性将所有原句锚点与修改意见结构化打包发给 Agent 输出修订版方案！
1.6 特性六：划词悬浮"引用追问"微胶囊（Gemini Selection Floating Quote）
               ╭──────────────╮
               │ ↳ 引用追问   │
               ╰──────┬───────╯
    共享处理器只取原始 diff 前 4000 字符，达到边界时不发放恢复许可。

* 在 MessageList 任意回答正文或代码块中用鼠标划选一段文字（>= 4 个有效字符）：
   * 选区正上方自动浮现一枚毛玻璃微胶囊 [↳ 引用追问]；
   * 点击胶囊（或按下快捷键 ⌘⇧> / ⌘'）：选区文字立即化作 <Composer> 顶部的一枚紧凑引用芯片 ❝ 共享处理器只取原始 diff 前 4000 字符… [×]，自动清除选区并将光标聚焦进输入框，支持连续划选多处（最多 4 段）一并追问！
1.7 特性七：Markdown 表格"一等公民"工具栏（复制 TSV / Markdown & 舒展宽表）
t
╭─ 表格 · 5 列 × 8 行 ─────────────── [复制 TSV]  [复制 Markdown]  [⤢ 舒展宽表] ─╮
│ 里程碑   │ 模块范围           │ 推理档位 │ 核心门禁           │ 状态           │
├──────────┼────────────────────┼──────────┼────────────────────┼────────────────┤
│ M26      │ 三态收件箱与规划   │ medium   │ workspace_browser  │ 待实施         │
╰──────────┴────────────────────┴──────────┴────────────────────┴────────────────╯



* **悬停显影顶栏**（置于 `<table>` 标签上方，平时极简低对比，鼠标移入表格卡片时清晰显影）：
  * **`[复制 TSV]`**：一键复制制表符分隔纯文本，直接 `⌘V` 粘贴到 Excel、Google Sheets、Feishu/Notion 表格或 Linear Issue 中完美分列；
  * **`[复制 Markdown]`**：一键复制对齐的标准 GFM 管道表格源码；
  * **`[⤢ 舒展宽表]`**：当表格列数 `>= 4` 或发生横向滚动溢出时显示，点击在 `<main>` 外层弹出 `max-w-6xl` 宽幅高清表格检视层（按 `Esc` 即关），彻底告别在窄聊天栏里左右拖滚动条看架构对比表的局促感。


## 第二部分：核心纯逻辑模块完整可编译源码


### 2.1 新建侧栏三态收件箱注意力状态机：`src/lib/inboxAttention.ts`（完整源码）


```ts
import type { ChatThread } from "../types.ts";
import { pendingApprovalOf } from "./threads.ts";
import { spaceForBot } from "./workspaceNav.ts";
import { isRoundtableThread } from "./bots.ts";


export type AttentionLevel = "idle" | "unread" | "running" | "blocked";
|---|---|
const PRIORITY: Record<AttentionLevel, number> = {
  idle: 0,
  unread: 1,
  running: 2,
  blocked: 3,
};


export function higherAttention(
  a: AttentionLevel,
  b: AttentionLevel
): AttentionLevel {
  return PRIORITY[a] >= PRIORITY[b] ? a : b;
}


export function spaceOfThread(thread: ChatThread): string {
  if (isRoundtableThread(thread)) return "roundtables";
  return spaceForBot(thread.botId ?? "default");
}


/**
 * 计算单条会话的注意力等级（严守铁律 G7：blocked > running > unread > idle）
 */
export function evaluateThreadAttention(params: {
  thread: ChatThread;
  allThreads: ChatThread[];
  streamingThreadId: string | null;
  unreadThreadIds: ReadonlySet<string>;
}): AttentionLevel {
  const { thread, allThreads, streamingThreadId, unreadThreadIds } = params;


  const hasLiveApproval = Boolean(pendingApprovalOf(allThreads, thread.id));
  const hasRecoveredApproval = Boolean(
    thread.recoveredApprovals && thread.recoveredApprovals.length > 0
  );
  const hasPausedUnknown = Boolean(thread.pausedUnknown);


  if (hasLiveApproval || hasRecoveredApproval || hasPausedUnknown) {
    return "blocked";
  }


  const lastMsg = thread.messages[thread.messages.length - 1];
  if (
    streamingThreadId === thread.id ||
    lastMsg?.status === "streaming"
  ) {
    return "running";
  }


  if (unreadThreadIds.has(thread.id)) {
    return "unread";
  }


  return "idle";
}


/**
 * 一次性计算当前节点所有会话行（L2）与所有身份空间（L1）的注意力映射表
 */
export function buildWorkspaceAttentionMap(params: {
  profileId: string;
  threads: ChatThread[];
  botBusyById?: Record<string, boolean>;
  streamingBotId?: string | null;
  streamingThreadId: string | null;
  unreadThreadIds: ReadonlySet<string>;
}): {
  byThread: Record<string, AttentionLevel>;
  bySpace: Record<string, AttentionLevel>;
} {
  const byThread: Record<string, AttentionLevel> = {};
  const bySpace: Record<string, AttentionLevel> = {};


  const scoped = params.threads.filter((t) => t.profileId === params.profileId);
  for (const thread of scoped) {
    const level = evaluateThreadAttention({
      thread,
      allThreads: scoped,
      streamingThreadId: params.streamingThreadId,
      unreadThreadIds: params.unreadThreadIds,
    });
    if (level !== "idle") {
      byThread[thread.id] = level;
      const sp = spaceOfThread(thread);
      bySpace[sp] = higherAttention(bySpace[sp] ?? "idle", level);
    }
  }


  if (params.botBusyById) {
    for (const [botId, busy] of Object.entries(params.botBusyById)) {
      if (busy) {
        const sp = spaceForBot(botId);
        bySpace[sp] = higherAttention(bySpace[sp] ?? "idle", "running");
      }
    }
  }
  if (params.streamingBotId) {
    const sp = spaceForBot(params.streamingBotId);
    bySpace[sp] = higherAttention(bySpace[sp] ?? "idle", "running");
  }


  return { byThread, bySpace };
}
2.2 新建思考流小标题、走查摘要与会话授权提炼库：src/lib/agenticDigest.ts（完整源码）
import type { ChatMessage, ToolCallItem } from "../types.ts";
import { approvalRecordsOf } from "./threads.ts";


const HEADLINE_TAIL_WINDOW = 1200;
const MAX_HEADLINE_CHARS = 38;


const FILE_MUTATION_TOOLS = new Set([
  "write_file",
  "edit_file",
  "patch",
  "apply_patch",
  "create_file",
  "replace_in_file",
  "str_replace_editor",
  "multi_edit",
]);


const TERMINAL_TOOLS = new Set([
  "terminal",
  "bash",
  "sh",
  "execute_command",
  "run_command",
]);


const VERIFY_CMD_RE =
  /\b(cargo\s+(?:test|check|clippy)|npm\s+(?:test|run\s+build)|pnpm\s+(?:test|build)|yarn\s+(?:test|build)|npx\s+tsc|node\s+--test|pytest|python3?\s+-m\s+(?:pytest|unittest)|go\s+test|vitest|jest)\b/i;


const FAILURE_OUTPUT_RE =
  /(?:\bFAILED\b|\bpanicked at\b|\berror\[E\d+\]|\bexit status:?\s*[1-9]\d*|\bexit code:?\s*[1-9]\d*|\bAssertionError\b|\bERR!\b)/i;


const PASS_OUTPUT_RE =
  /(?:\btest result:\s*ok\b|\b0 failed\b|\bpassed\b|\bPASS\b|\bFinished\s+`?(?:dev|test|release))/i;


/**
 * 铁律 G6：从流式思考末尾 1,200 字符窗口内提取最新出现的加粗阶段名或 Markdown 小标题。
 * 自动跳过未闭合代码块，截断至 38 字以内，确保单行零折行抖动。
 */
export function extractLatestThinkingHeadline(
  reasoning: string | undefined
): string | null {
  if (!reasoning) return null;
  const tail =
    reasoning.length > HEADLINE_TAIL_WINDOW
      ? reasoning.slice(-HEADLINE_TAIL_WINDOW)
      : reasoning;


  // 剔除完整代码块；若末尾正处于未闭合代码围栏内则截去围栏后半段
  let cleaned = tail.replace(/```[\s\S]*?```/g, "");
  const openFence = cleaned.indexOf("```");
  if (openFence !== -1) {
    cleaned = cleaned.slice(0, openFence);
  }


  const candidates: string[] = [];
  for (const rawLine of cleaned.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const headingMatch = /^#{1,4}\s+(.+)$/.exec(line);
    if (headingMatch) {
      candidates.push(headingMatch[1]);
      continue;
    }
    const boldMatch = /^(?:[-*\d.)]+\s*)?\*\*([^*]{3,80})\*\*/.exec(line);
    if (boldMatch) {
      candidates.push(boldMatch[1]);
    }
  }


  const latest = candidates.at(-1);
  if (!latest) return null;


  const normalized = latest
    .replace(/[`*_~[\]()]/g, "")
    .replace(/[:：.。…]+$/, "")
    .replace(/\s+/g, " ")
    .trim();


  if (normalized.length < 2) return null;
  return normalized.length > MAX_HEADLINE_CHARS
    ? `${normalized.slice(0, MAX_HEADLINE_CHARS)}…`
    : normalized;
}


export interface VerificationRunSummary {
  commandLabel: string;
  verdict: "passed" | "issue" | "ran";
}


export interface WalkthroughDigest {
  mutatedFiles: string[];
  latestVerification: VerificationRunSummary | null;
}


function tryExtractPathFromArgs(rawArgs: string): string | null {
  if (!rawArgs) return null;
  try {
    const parsed = JSON.parse(rawArgs) as Record<string, unknown>;
    for (const key of ["path", "file_path", "filePath", "target_file", "filename"]) {
      const val = parsed[key];
      if (typeof val === "string" && val.trim()) {
        return val.trim();
      }
    }
  } catch {
    // 忽略非 JSON 参数
  }
  return null;
}


function tryExtractCommandFromArgs(rawArgs: string): string | null {
  if (!rawArgs) return null;
  try {
    const parsed = JSON.parse(rawArgs) as Record<string, unknown>;
    for (const key of ["command", "cmd", "script"]) {
      const val = parsed[key];
      if (typeof val === "string" && val.trim()) {
        return val.trim();
      }
    }
  } catch {
    return rawArgs.trim();
  }
  return null;
}


/**
 * 铁律 G5：从已完成回答的工具轨迹中诚实提炼变更文件清单与最后一次构建/测试验证结论。
 * 若既无具体变更路径、也无验证命令（例如普通问答或合成单测空参数 `{}`），返回 null 不渲染走查卡。
 */
export function extractWalkthroughDigest(
  message: ChatMessage
): WalkthroughDigest | null {
  if (message.role !== "assistant" || message.status !== "done") return null;
  const doneTools = (message.toolCalls || []).filter((t) => t.status === "done");
  if (doneTools.length === 0) return null;


  const mutatedFiles: string[] = [];
  let latestVerification: VerificationRunSummary | null = null;


  for (const tool of doneTools) {
    const lowName = tool.name.toLowerCase();
    if (FILE_MUTATION_TOOLS.has(lowName)) {
      const p = tryExtractPathFromArgs(tool.arguments);
      if (p && !mutatedFiles.includes(p)) {
        mutatedFiles.push(p);
      }
    } else if (TERMINAL_TOOLS.has(lowName)) {
      const cmd = tryExtractCommandFromArgs(tool.arguments);
      if (cmd) {
        const hit = VERIFY_CMD_RE.exec(cmd);
        if (hit) {
          const commandLabel = hit[1].replace(/\s+/g, " ");
          const out = tool.output || "";
          const verdict: VerificationRunSummary["verdict"] = FAILURE_OUTPUT_RE.test(out)
            ? "issue"
            : PASS_OUTPUT_RE.test(out)
              ? "passed"
              : "ran";
          latestVerification = { commandLabel, verdict };
        }
      }
    }
  }


  if (mutatedFiles.length === 0 && !latestVerification) {
    return null;
  }


  return { mutatedFiles, latestVerification };
}


/** 提炼当前会话中用户已点击「本会话允许 (session)」的工具名称集合（供输入框授权透视胶囊展示） */
export function extractSessionGrantedTools(messages: ChatMessage[]): string[] {
  const granted = new Set<string>();
  for (const msg of messages) {
    if (msg.role !== "assistant") continue;
    const records = approvalRecordsOf(msg.approvalHistory, msg.pendingApproval);
    for (const rec of records) {
      if (rec.resolvedChoice === "session" && rec.toolName?.trim()) {
        granted.add(rec.toolName.trim());
      }
    }
  }
  return [...granted];
}
2.3 新建方案逐段批注、划词引用、规划模式与表格 TSV 纯逻辑库：src/lib/structuredFeedback.ts（完整源码）
export interface QuoteSnippet {
  id: string;
  text: string;
  sourceAuthor?: string;
}


export interface PlanAnnotationItem {
  id: string;
  messageId: string;
  blockKey: string;
  excerpt: string;
  comment: string;
}


export const MAX_QUOTES_PER_DRAFT = 4;
export const MAX_QUOTE_CHARS = 3200;
export const MAX_PLAN_ANNOTATIONS = 12;


export const PLAN_MODE_SYSTEM_CONSTRAINT = [
  "<planning_mode_constraint>",
  "当前处于【先出方案 (Planning Mode)】只读规划阶段：",
  "1. 请仅使用只读检索与代码查看工具勘察上下文，严禁创建、修改、覆盖或删除任何磁盘文件，也不要执行具有副作用的终端写命令；",
  "2. 请输出结构清晰、带分步编号、涉及文件路径与验证方式的实施计划（Implementation Plan），停下来等待我批注或确认后再开始动手实施。",
  "</planning_mode_constraint>",
].join("\n");


function cleanControlChars(raw: string): string {
  return Array.from(raw)
    .filter((ch) => {
      const c = ch.charCodeAt(0);
      return (c >= 32 && c !== 127) || c === 9 || c === 10;
    })
    .join("");
}


/** 校验并清洗用户在消息流中划选的引用文本（不足 4 个有效字符时忽略，防止误触单击弹出） */
export function normalizeSelectionQuote(raw: string): string | null {
  const cleaned = cleanControlChars(raw.replace(/\r\n?/g, "\n")).trim();
  if (cleaned.length < 4) return null;
  return cleaned.length > MAX_QUOTE_CHARS
    ? `${cleaned.slice(0, MAX_QUOTE_CHARS)}…`
    : cleaned;
}


/** 判断一条已完成的助手回复是否属于可逐段批注的结构化方案（>=2 个标题 或 >=3 个列表步骤） */
export function isAnnotatablePlanMessage(
  content: string,
  status: string
): boolean {
  if (status !== "done" || content.length < 120) return false;
  const withoutCode = content.replace(/```[\s\S]*?```/g, "");
  let headings = 0;
  let steps = 0;
  for (const raw of withoutCode.split(/\r?\n/)) {
    const line = raw.trim();
    if (/^#{1,4}\s+\S/.test(line)) headings += 1;
    else if (/^(?:\d+[.)]|[-*+])\s+\S/.test(line)) steps += 1;
  }
  return headings >= 2 || steps >= 3;
}


/** 将草稿中的划词引用、方案逐段批注与规划模式约束组装为发往模型的附加块（保持用户气泡原文清爽） */
export function composeStructuredFeedbackBlocks(params: {
  quotes?: QuoteSnippet[];
  annotations?: PlanAnnotationItem[];
  planMode?: boolean;
}): string {
  const sections: string[] = [];


  if (params.planMode) {
    sections.push(PLAN_MODE_SYSTEM_CONSTRAINT);
  }


  if (params.quotes && params.quotes.length > 0) {
    const quoteLines = params.quotes.map(
      (q, i) =>
        `<quoted_excerpt index="${i + 1}">\n${q.text}\n</quoted_excerpt>`
    );
    sections.push(quoteLines.join("\n"));
  }


  if (params.annotations && params.annotations.length > 0) {
    const items = params.annotations.map(
      (a, i) =>
        `${i + 1}. 针对段落「${a.excerpt}」的批注意见：${a.comment}`
    );
    sections.push(
      [
        "<inline_plan_annotations>",
        "请严格对照以下逐段行内批注修订方案：",
        ...items,
        "</inline_plan_annotations>",
      ].join("\n")
    );
  }


  return sections.join("\n\n");
}


/**
 * 铁律 G8：将二维字符串表格矩阵序列化为无损 TSV（供 Excel / Google Sheets / Linear 粘贴）
 */
export function matrixToTsv(rows: string[][]): string {
  return rows
    .map((row) =>
      row
        .map((cell) =>
          cleanControlChars(cell)
            .replace(/[\t\r\n]+/g, " ")
            .trim()
        )
        .join("\t")
    )
    .join("\n");
}


/** 将二维字符串表格矩阵还原为标准 GFM 管道 Markdown 表格 */
export function matrixToMarkdown(rows: string[][]): string {
  if (rows.length === 0) return "";
  const colCount = Math.max(...rows.map((r) => r.length));
  if (colCount === 0) return "";


  const escapeCell = (cell: string) =>
    cleanControlChars(cell)
      .replace(/\r?\n/g, " ")
      .replace(/\|/g, "\\|")
      .trim();


  const normalized = rows.map((r) =>
    Array.from({ length: colCount }, (_, i) => escapeCell(r[i] ?? ""))
  );
  const header = `| ${normalized[0].join(" | ")} |`;
  const divider = `| ${Array.from({ length: colCount }, () => "---").join(" | ")} |`;
  const body = normalized
    .slice(1)
    .map((r) => `| ${r.join(" | ")} |`);


  return [header, divider, ...body].join("\n");
}


/** 从真实渲染的 `<table>` DOM 元素提取纯文本二维矩阵 */
export function extractTableMatrixFromDom(tableEl: HTMLTableElement): string[][] {
  const matrix: string[][] = [];
  for (const tr of Array.from(tableEl.querySelectorAll("tr"))) {
    const cells = Array.from(tr.querySelectorAll("th, td")).map(
      (cell) => (cell.textContent || "").trim()
    );
    if (cells.length > 0) {
      matrix.push(cells);
    }
  }
  return matrix;
}
第三部分：前端核心组件微创接入规范
3.1 MarkdownRenderer.tsx：升级 TableBlock（一等公民表格工具条）与方案段落批注锚点
1. 一等公民 TableBlock 组件（严守铁律 G2：工具栏置于 <table> 标签正上方）：


const TableBlock: React.FC<{
  children: React.ReactNode;
  onExpandTable?: (matrix: string[][]) => void;
}> = ({ children, onExpandTable }) => {
  const tableRef = React.useRef<HTMLTableElement>(null);
  const [copiedKind, setCopiedKind] = React.useState<"tsv" | "md" | null>(null);
  const [meta, setMeta] = React.useState<{ cols: number; rows: number; wide: boolean }>({
    cols: 0,
    rows: 0,
    wide: false,
  });


  React.useLayoutEffect(() => {
    const el = tableRef.current;
    if (!el) return;
    const matrix = extractTableMatrixFromDom(el);
    const cols = matrix[0]?.length ?? 0;
    const rows = Math.max(0, matrix.length - 1);
    const wide = cols >= 4 || el.scrollWidth > (el.parentElement?.clientWidth ?? 9999) + 12;
    setMeta({ cols, rows, wide });
  }, [children]);


  const copyAs = async (kind: "tsv" | "md") => {
    const el = tableRef.current;
    if (!el) return;
    const matrix = extractTableMatrixFromDom(el);
    const text = kind === "tsv" ? matrixToTsv(matrix) : matrixToMarkdown(matrix);
    await navigator.clipboard.writeText(text);
    setCopiedKind(kind);
    setTimeout(() => setCopiedKind(null), 1500);
  };


  return (
    <div
      data-table-block="true"
      className="group/table my-3 rounded-xl overflow-hidden border border-black/[0.08] dark:border-white/[0.1]"
    >
      {/* 顶栏置于 <table> 上方，确保 </table> 闭合标签紧邻后续内联插话 <aside> */}
      <div className="flex items-center justify-between px-3 py-1 bg-black/[0.025] dark:bg-white/[0.03] border-b border-black/[0.06] dark:border-white/[0.07] text-[11px] text-zinc-400 select-none">
        <span className="font-mono">
          {meta.cols > 0 ? `${meta.cols} 列 × ${meta.rows} 行` : "Table"}
        </span>
        <div className="flex items-center gap-2.5 opacity-75 group-hover/table:opacity-100 transition-opacity">
          <button
            type="button"
            onClick={() => void copyAs("tsv")}
            className="hover:text-zinc-800 dark:hover:text-zinc-100 transition-colors"
          >
            {copiedKind === "tsv" ? "已复制 TSV" : "复制 TSV"}
          </button>
          <button
            type="button"
            onClick={() => void copyAs("md")}
            className="hover:text-zinc-800 dark:hover:text-zinc-100 transition-colors"
          >
            {copiedKind === "md" ? "已复制 MD" : "复制 Markdown"}
          </button>
          {meta.wide && onExpandTable && (
            <button
              type="button"
              onClick={() => {
                if (tableRef.current) {
                  onExpandTable(extractTableMatrixFromDom(tableRef.current));
                }
              }}
              className="hover:text-zinc-800 dark:hover:text-zinc-100 transition-colors"
            >
              ⤢ 舒展宽表
            </button>
          )}
        </div>
      </div>
      <div className="overflow-x-auto">
        <table ref={tableRef} className="w-full text-left border-collapse text-xs">
          {children}
        </table>
      </div>
    </div>
  );
};

SSR 测试零回归要点：在 Node renderToStaticMarkup（components.test.mjs）静态渲染时，useLayoutEffect 不执行，meta.cols 为 0，仅输出极简表头而 </table> 依然是该块最末尾的闭合标签，原有 indexOf("</table>") < indexOf("今天天气如何") 100% 稳定成立！


2. 方案逐段批注微钮挂载：
   * MarkdownRendererProps 新增可选 annotatable?: boolean、annotations?: PlanAnnotationItem[]、onRequestAnnotate?: (blockKey: string, excerpt: string, anchorRect: DOMRect) => void。
   * 仅当 annotatable === true（即 isAnnotatablePlanMessage 为真且会话可写、非流式）时，在 h2 / h3 / li 渲染行右侧悬停淡入 [💬] 按钮；点击时调用 onRequestAnnotate 在 <main> 外层 Portal 打开单行批注输入卡（<input type="text">），已添加批注的段落下方内联展示一条琥珀色微批注条。
3.2 SelectionQuoteToolbar.tsx、WalkthroughCard.tsx、WorkspaceSidebar.tsx 与 Composer.tsx 挂载规范
1. 新建 src/components/SelectionQuoteToolbar.tsx（划词悬浮引用微胶囊）：
   * 监听 MessageList 容器内的 mouseup 与 keyup：当 window.getSelection() 非折叠、range.commonAncestorContainer 位于 MessageList 的 .selectable-text 内部（且不在任何 button / input / textarea 内），且 normalizeSelectionQuote(sel.toString()) 非空时，通过 createPortal(..., document.body) 在 range.getBoundingClientRect() 正上方 8px 处渲染 [↳ 引用追问] 毛玻璃按钮。
   * 使用 onMouseDown={(e) => e.preventDefault()} 防止点击按钮瞬间浏览器提前清空选区；点击后写入当前 ComposerDraft.quotes（最多 4 段去重），调用 sel.removeAllRanges() 并递增 focusVersion 聚焦输入框。
2. 新建 src/components/WalkthroughCard.tsx（收尾验证走查卡）：
   * 在 MessageItem.tsx 中，当 const walkthrough = extractWalkthroughDigest(message) 非空时，渲染在 <ExecutionTrace /> 下方：
      * 展示变更文件数量与前 2 个文件名 basename（如 变更 3 个文件 (turn.rs, cli.rs +1)，点击可展开完整路径列表）；
      * 展示最后一次验证命令徽标（passed 翠绿对勾 · issue 琥珀感叹号 · ran 灰字终端标）；
      * 仅当 Boolean(onRollback) 为真时，右侧渲染 [审查变更差异] 按钮直达 RollbackSheet。
3. 升级 src/components/WorkspaceSidebar.tsx（三态收件箱徽标）：
   * Props 新增可选 attentionBySpace?: Record<string, AttentionLevel> 与 attentionByThread?: Record<string, AttentionLevel>。
   * L1 Spaces：当 attentionBySpace?.[spaceId] === "blocked" 时，在身份圆点右上角渲染 size-2 rounded-full bg-amber-500 ring-2 ring-white dark:ring-zinc-900 静态高优待办点；当为 "running"（或回退旧属性 bot.busy || streamingBotId === bot.id）时原样渲染 motion-safe:animate-pulse 呼吸环；当为 "unread" 时在行尾快捷键左侧渲染 size-1.5 rounded-full bg-sky-500。
   * L2 Threads：根据 attentionByThread?.[thread.id] 在会话行右侧渲染 blocked（琥珀色 待确认 微标）、running（Loader2 微转圈）或 unread（size-1.5 rounded-full bg-sky-500 未读蓝点）。
4. 升级 src/lib/drafts.ts & src/components/Composer.tsx：
   * ComposerDraft 新增可选字段：planMode?: boolean、quotes?: QuoteSnippet[]、planAnnotations?: PlanAnnotationItem[]。
   * 输入框顶部芯片区：展示 draft.quotes 引用芯片与 draft.planAnnotations 汇总横幅（当只有 planAnnotations 而输入框未填额外总评时，canSubmit 亦为 true，默认自动补一句 "请按上述逐段批注修订方案。" 连同结构化批注块一并提交）。
   * 输入框底部胶囊行：当 draft.planMode === true 时显示琥珀/靛蓝微胶囊 [📋 先出方案 ×]；当 sessionGrantedTools.length > 0 时显示只读透视胶囊 [🛡 本会话已授权: terminal]。
第四部分：串行里程碑与 12 项验收标准（AC-G01 ～ AC-G12）
4.1 里程碑切分（M26 ～ M28）
* Milestone 26（侧栏三态收件箱 + 裸 /plan 规划胶囊 + 会话授权透视）：
   * 落地 src/lib/inboxAttention.ts 并接入 App.tsx（后台完结自动标记 unread、切入即消点、审批/unknown 置顶 blocked）与 WorkspaceSidebar.tsx；
   * 在 composerInput.ts 支持裸 /plan / 裸 /fast（保持 /plan <task> 返回 null 透传服务端），接入 ⌘⇧P、[📋 先出方案 ×] 胶囊与 extractSessionGrantedTools 会话授权透视微标。
* Milestone 27（思考流动态小标题 + 收尾验证走查摘要卡 + 表格一等公民工具条）：
   * 落地 src/lib/agenticDigest.ts，在折叠态 ExecutionTrace.tsx 实时透出最新思考步骤小标题，并在工程变更轮次底部挂载 WalkthroughCard.tsx；
   * 升级 MarkdownRenderer.tsx 挂载 TableBlock（顶栏 [复制 TSV] · [复制 Markdown] · [⤢ 舒展宽表] 及 <main> 外层宽表检视模态框）。
* Milestone 28（划词悬浮"引用追问" + 方案逐段行内批注汇总 + 全量回归）：
   * 落地 src/lib/structuredFeedback.ts、SelectionQuoteToolbar.tsx（含 ⌘⇧> 快捷引用）与 <main> 外层 Portal PlanAnnotationPopover.tsx 逐段批注汇总流，更新版本号至 0.9.0 并补齐单测与 Playwright 浏览器回归脚本。
4.2 验收标准清单（AC-G01 ～ AC-G12）
1. AC-G01（零常驻像素与单一 main textarea 铁律）：Day-0 首屏 nav,main header button:visible 仍为 0；打开方案批注浮层或宽表舒展模态框期间，document.querySelectorAll("main textarea").length 恒为 1 且引用不变。
2. AC-G02（既有 components.test.mjs 与 skills.test.mjs 100% 零改动通过）：侧栏 L1 animate-pulse 计数断言、表格 </table> 位于内联插话之前的顺序断言、API 模式下不含 "回滚变更" 断言以及 parseSlashCommand("/plan 重构导航") === null 断言全部原样绿灯。
3. AC-G03（侧栏三态优先级与即看即消）：后台 @coder 会话收到 ApprovalRequested 时 L1 @coder 与 L2 会话行立即显示琥珀色 blocked 徽标；后台回答完成时显示 unread 蓝点，切入该会话后蓝点立即消失。
4. AC-G04（裸 /plan 规划模式胶囊与只读约束注入）：输入裸 /plan 回车（或按 ⌘⇧P）挂载 [📋 先出方案 ×] 胶囊且不发空消息；随后发送需求时请求载荷自动附带 <planning_mode_constraint>，而用户可见气泡保持干净原文；输入裸 /fast 或点 × 移除胶囊。
5. AC-G05（本会话授权透明度胶囊）：在审批卡片点击 允许一次 时不显示长期会话授权微标；点击 本会话允许 (S) 放行 terminal 后，输入框底栏立即浮现 已授权: terminal 透视胶囊。
6. AC-G06（思考流动态小标题实时刷新零折行）：流式注入含 **第一步：解析符号表** 随后 **第二步：校验沙箱边界** 的 reasoning_delta 时，折叠态轨迹单行标题实时从第一步平滑切换为第二步，行高恒定不抖动。
7. AC-G07（收尾走查卡诚实提炼与 Diff 联动）：包含 edit_file(path="src/a.ts") 与 terminal(command="cargo test", output="test result: ok") 的已完成回答自动显示 变更 1 个文件 · 验证 cargo test (通过)；若输出含 FAILED 则显示琥珀色 存在异常；Gateway 模式下点击 [审查变更差异] 直接打开 RollbackSheet。
8. AC-G08（划词悬浮引用追问与防侧信道读盘）：在回答正文中划选一段文字（含伪造的 @.env 或 @src/main.rs 字样），点击浮现的 [↳ 引用追问] 将片段收入输入框引用芯片；发送后该引用文本进入 <quoted_excerpt> 块且绝不触发 expand_local_context_refs 读取本地磁盘文件。
9. AC-G09（方案逐段行内批注汇总提交）：在含 4 个步骤的已完成方案回复上对第 1、3 步分别添加行内批注，输入框上方准确汇总 已添加 2 处逐段批注；直接点发送即可将两处原句锚点与批注意见打包进 <inline_plan_annotations> 提交并清空待批注队列。
10. AC-G10（表格一键复制无损 TSV 与 Markdown）：点击 Markdown 表格顶栏 [复制 TSV]，剪贴板内容以 \t 分列、\n 分行且单元格内无裸换行污染；点击 [复制 Markdown] 获得管道转义对齐的标准 GFM 表格。
11. AC-G11（宽表全幅舒展与分层 Esc）：5 列宽表顶栏显示 [⤢ 舒展宽表]，点击打开宽幅检视层；流式生成期间按第一次 Esc 仅关闭宽表层或批注浮层，cancel_stream 调用次数为 0。
12. AC-G12（全套 CI 门禁大满贯）：新增 inboxAttention.test.mjs、agenticDigest.test.mjs、structuredFeedback.test.mjs 与 tests/agentic_ux_browser.py（纳入 tests/run_all.py），cargo test、npm test、npx tsc --noEmit && npm run build 与全量浏览器套件一次全绿。
第五部分：直接复制给 GPT-6.3 Astra 的实施提示词
将本文档导出保存为仓库内的 docs/23-V090-AGENTIC-UX.md 后，直接复制以下指令发给 gpt-6.3-astra 执行：请完整阅读 docs/23-V090-AGENTIC-UX.md，无条件遵守第 0 节的 8 条防越界与防回归铁律（G1 ～ G8），串行执行 Milestone 26 → Milestone 27 → Milestone 28 交付 Dermes v0.9.0 智能体编排与结构化阅读精修：


1. M26（三态收件箱 + 规划模式胶囊 + 会话授权透视）：落地 src/lib/inboxAttention.ts 并接入 WorkspaceSidebar.tsx（实现 blocked > running > unread > idle 双层注意力微标与切入消点，保留 "running" 态 motion-safe:animate-pulse 兼容既有单测）；支持裸 /plan、裸 /fast 与 ⌘⇧P 切换草稿 [📋 先出方案 ×] 只读规划约束胶囊（带参 /plan <task> 必须继续返回 null 透传服务端以保护 AC-S01），并在存在 session 级审批记录时显影 [🛡 本会话已授权] 透视微标；
2. M27（思考流动态小标题 + 收尾走查摘要卡 + 表格工具栏）：落地 src/lib/agenticDigest.ts，在折叠态 ExecutionTrace.tsx 实时透出最新思考步骤小标题，在含真实文件/验证证据的已完成回答中挂载 WalkthroughCard.tsx（仅 onRollback 存在时显示 [审查变更差异]）；升级 MarkdownRenderer.tsx 落地顶栏置于 <table> 上方的 TableBlock（支持无损 [复制 TSV]、[复制 Markdown] 与挂载于 <main> 外层的 [⤢ 舒展宽表] 检视层）；
3. M28（划词悬浮引用追问 + 方案逐段行内批注汇总）：落地 src/lib/structuredFeedback.ts、挂载于 <main> 外层 Portal 的 SelectionQuoteToolbar.tsx（划选正文浮出 [↳ 引用追问] 及 ⌘⇧> 快捷引用，严禁对引用内容触发工作区文件展开）与 PlanAnnotationPopover.tsx（结构化方案悬停逐段批注、输入框上方汇总一并提交），更新版本号至 0.9.0 与 CHANGELOG.md。


补齐 inboxAttention.test.mjs、agenticDigest.test.mjs、structuredFeedback.test.mjs 以及 tests/agentic_ux_browser.py（加入 tests/run_all.py），完整跑通 cargo check --all-targets、cargo test、npm test、npx tsc --noEmit && npm run build 与 python3 tests/run_all.py，逐项核验 AC-G01 ～ AC-G12 全部通过后提交汇报。
