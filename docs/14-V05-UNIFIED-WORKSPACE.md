Dermes 14：统一空间双层导航与智能体档案台（Agent Inspector）架构整合文档（GPT-6.3 Astra 专版）
最高架构优先级声明（Master UI & State Override）：


1. 本文档是 Dermes v0.4.1 → v0.5.0 升级套件（Docs 09 ～ 14）的前端空间布局与管理交互总装收口规范。
2. 凡前序文档（09 / 10 / 11 / 12 / 13）中关于"非对称二级侧栏"或"分散式 BotsSheet / JobsSheet / SkillsSheet 独立弹窗"的界面组织描述与本文档存在差异时，一律以本文档（Doc 14）为准；底层双擎通信协议、错误分类、算力决议与安全沙箱逻辑则 100% 沿用前序文档规范。
0. 六篇文档（09～14）职责拼图与覆盖裁决矩阵
gpt-6.3-astra 在开工前必须按以下裁决表对齐全套 6 份规范的生效边界，杜绝新旧设计混写：


模块域
	前序文档定义（09 ～ 13）
	本文档（Doc 14）整合裁决
	最终落地形态
	侧栏与空间导航状态机
	09 / 11 定义了非对称 NavState（普通会话混在一级栏下半截，点非默认 Bot 才弹二级栏）
	由本文档全面升级替代
	采用对称式 src/lib/workspaceNav.ts（L1 身份空间轨 + L2 统一会话列；单 Agent 时 L1 自动隐藏为 0px）
	侧栏视图组件
	旧版 Sidebar.tsx + 局部二级分身列表
	由本文档全面升级替代
	采用 src/components/WorkspaceSidebar.tsx，切换任何身份时主舞台宽度恒定零跳动
	后台配置与资产管理
	分散在 BotsSheet（人设）、JobsSheet（定时任务）、SkillsSheet（技能库）三个独立弹窗
	外壳合并，内核复用
	收敛为单一 src/components/AgentInspectorModal.tsx（⌘I / [⚙]），内设 人设与算力 · 技能库 · 长期记忆 · 例行任务 四个轻量 Tab
	长期记忆管理（Memory）
	前序文档未提供可视化查看与修剪入口
	本文档新增补齐
	在档案台第 3 个 Tab 落地 MEMORY.md / USER.md 透明读写（Rust src-tauri/src/memories.rs）
	渠道·模型·思考强度
	12 定义了四层算力继承、⌘M 算力透镜与 ComputeCapsule
	100% 原样保留并嵌入
	会话临时覆盖走 ⌘M + 输入框底栏 ComputeCapsule；分身长期默认算力绑定嵌入档案台 Tab 1
	技能底层沙箱与安全安装
	13 定义了 skills.rs、skills.ts、官方 CLI 安全扫描安装、悬停 /learn 与项目 trust
	100% 复用内核逻辑
	SkillsSheet 列表与 SKILL.md 编辑器作为无框子面板直接嵌入档案台 Tab 2；悬停 /learn 与 /cwd 信任条原样保留
	双擎传输与容错底座
	09 / 10 / 11 定义了 NativeGatewayTransport (/api/ws) + ApiServerTransport (:8642)、401 熔断、409 五分类与断流补尾
	100% 权威保留
	后端 transport.rs、native_gateway.rs、hermes.rs、apiErrors.ts 按 09 / 11 严格实施
	第一部分：对称式双层空间导航设计（L1 身份空间 | L2 统一会话列）
1.1 第一性原理：消除"普通对话"与"Bot 对话"的人为割裂
此前导航之所以容易诱发"多出重复侧栏"和"新建对话误发给上一分身"，是因为将默认 Hermes 与具名分身（@coder、@architect）做成了两套不对称的 UI 层级。


重构后的统一空间模型（Unified Space Model）：


* 每一个 Agent Home 都是一个平权的身份空间（Space）：默认的 Hermes（spaceId = "default"）就是一号主空间，与 @architect、@coder 完全同构。
* 跨分身协作的圆桌会话归入按需显影的虚拟空间 👥 圆桌讨论（spaceId = "roundtables"）（仅当存在至少 1 条圆桌历史会话时才在 L1 出现）。
* 职责绝对正交：
   * L1（第一层 · 身份空间轨）：只回答 "当前在谁的空间里"——绝不混放任何具体聊天记录；
   * L2（第二层 · 统一会话列）：只回答 "正在聊哪一件事"——无论是 Hermes 的普通对话、某分身的主对话与独立对话，还是圆桌讨论记录，统一且仅在 L2 展示！
1.2 渐进式四态响应式布局（零首屏退化 + 零宽度跳动 + 避让红绿灯）
状态 0：Day-0 纯净首屏（单默认智能体 + 0 历史会话）
* L1 = 0px，L2 = 0px。整个窗口只有左上角 macOS 红绿灯、居中 Hermes 标题与唯一一个 <Composer> 输入框（占位符保持 发消息给 Hermes...）。
状态 1：单智能体经典单栏态（bots.length <= 1 且无圆桌会话）
* L1 身份空间轨彻底不挂载（0px）！
* 按 ⌘B 展开侧栏（或鼠标滑过左边缘 10px 唤出浮动抽屉）时，仅渲染单列 L2 会话列（宽 224px）。只把 Dermes 当极简单一对话客户端使用的用户，看到的依然是一尘不染的单侧栏。
状态 2：多智能体对称双层常驻态（bots.length >= 2 或存在圆桌，且 sidebarPinned === true）
* 宽屏标准态（窗口宽度 >= 960px）：L1 (152px) + L2 (220px) + 主舞台 (flex-1)。在 L1 点击切换 Hermes、@architect、@coder 时，左侧总宽恒定为 372px，右侧聊天阅读区与输入框纹丝不动，零布局跳动：


╭────────────────────┬─────────────────────────────┬───────────────────────────────────╮
│  🔴 🟡 🟢     [◧]  │  代码实现 @coder    [⚙] [+] │                                   │
├────────────────────┼─────────────────────────────┤                                   │
│ ● Hermes       ⌘1  │ 📌 主对话 (Bot Chat)        │             聊天主舞台            │
│ 👥 圆桌讨论 (2)    │ ─────────────────────────── │                                   │
│ ────────────────── │   修复 Tauri 拖拽事件       │    (切换左侧任意空间或会话时，    │
│ ● 架构评审     ⌘2  │   排查 VLAN 报文丢包    CLI │     主舞台宽度恒定、单输入框不卸) │
│ ● 代码实现  ●  ⌘3  │   每日构建巡检报告     CRON │                                   │
│ ○ 论文追踪     ⌘4  │   异步通道死锁复盘          │                                   │
│                    │                             │   ┌───────────────────────────┐   │
│                    │   加载更多历史...           │   │ 发消息给 Hermes...        │   │
│ + 新建分身         │                             │   └───────────────────────────┘   │
╰────────────────────┴─────────────────────────────┴───────────────────────────────────╯
  L1: 身份空间 (152px)   L2: 当前空间会话 (220px)          主舞台: 阅读与单一 Composer

* 中屏紧凑态（窗口宽度 760px .. 959px）：
   * L1 自动折叠为 52px 几何色点窄轨（顶部预留 44px 纯拖拽空白避让红绿灯，PanelLeft 按钮顺移至 L2 顶栏左侧，彻底杜绝按钮与 macOS 红绿灯重叠！），每个身份展示带首字母与忙碌呼吸环的圆形徽标，悬停显示完整名称；L2 保持 208px。
* 窄屏单栏互斥栈（窗口宽度 < 760px）：
   * 不再并排挤压聊天区，按 narrowPane: "spaces" | "threads" | "chat" 同一时刻只显示一层，顶栏左侧提供清晰的返回路径（chat -> threads -> spaces）。
状态 3：沉浸收起与边缘悬停窥视态（sidebarPinned === false）
* 常态下 L1 与 L2 同时收起为 0px，主舞台顶栏左侧在多智能体模式下仅显影一枚极简当前空间胶囊 ● 代码实现（点击直接唤出该智能体的档案台，时刻明确当前对话对象）。
* 鼠标滑入窗口左边缘 10px 隐形感应带时，[L1 | L2] 作为同一张一体化圆角毛玻璃浮层卡片滑出，点选任意空间与会话后移开鼠标即刻收起。
1.3 全导航入口状态转移与归属不变量表（根治误发隐患）
新模型中引入 lastThreadBySpace: Record<string, string | null>（按空间记住上次停留的会话 ID，null 代表上次停留在该空间的空白新建草稿），使跨空间切换像切换 Arc Space / Slack 频道一样符合直觉：


序号
	用户操作入口
	activeSpaceId 变化
	activeThreadId 落点
	激活草稿槽位 slotKey
	下一条消息 100% 真实接收方
	1
	点击 L1 Hermes（或按 ⌘1）
	"default"
	恢复 lastThreadBySpace["default"]（首次为空白新对话 null）
	thread:<p>:<id> 或 new:<p>:default
	当前节点 default
	2
	点击 L1 专家分身 @A（或按 ⌘2..9）
	"A"
	恢复 lastThreadBySpace["A"]；若从未访问过则默认落入置顶 botchat:<p>:A
	thread:<p>:<id> 或 new:<p>:A
	当前节点分身 @A
	3
	在任意单人空间点击 L2 [+]（或按 ⌘N / 普通会话敲 /new）
	保持当前 S（若在 "roundtables" 则弹圆桌发起框）
	null（同时更新 lastThreadBySpace[S] = null）
	new:<p>:<S>（默认空间与各分身新建草稿物理隔离）
	严格归属当前空间 S（在 Hermes 就是 default，在 @A 就是 @A）
	4
	任意位置按 ⌘Shift+N（或 ⌘K -> 新建默认 Hermes 对话）
	切回 "default"
	null
	new:<p>:default（原 @A 草稿原封不动留在 @A）
	当前节点 default（一键跨空间回主控开新话题）
	5
	点击 L2 置顶行 📌 主对话 (Bot Chat)
	保持当前 S
	botchat:<p>:<S>
	thread:<p>:botchat:<p>:<S>
	当前空间 S 的永久 "Bot Chat"（输入 /new 自动转 /compact）
	6
	点击 L2 某条普通/历史会话 T
	保持当前 S
	T.id（记录 lastThreadBySpace[S] = T.id）
	thread:<p>:<T.id>
	严格归属 T.botId ?? "default"
	7
	点击 L1 👥 圆桌讨论 或新建一场圆桌 R
	"roundtables"
	R.id（或最近一场圆桌）
	thread:<p>:<R.id>
	圆桌调度器按 R.participantBotIds 串行接力
	8
	⌘K 全局搜索跨空间跳转到任意会话 T_X
	自动同步切至 T_X 所属空间（圆桌->"roundtables"，分身->T_X.botId，其余->"default"）
	T_X.id
	thread:<p>:<T_X.id>
	严格跟随 T_X 自身归属（L1、L2、顶栏与发送目标瞬间四位一体同步）
	9
	只读历史确认「在新会话继续」
	保持原会话所属空间 S
	新建 th_<uuid>（botId = S）
	thread:<p>:th_<uuid>（迁入原草稿与附件）
	同节点、同空间 S 的新会话（用户手动回车发送）
	10
	删除当前打开的会话 / 删除某分身
	删会话保持当前空间 S；删分身退回 "default"
	删会话置 null（进入该空间新草稿）；删分身恢复 default 落点
	对应空间的 new: 槽位
	严格对齐当前可见空间标题，零幽灵残留
	第二部分：Hermes 全能力三层归口与「智能体档案台（Agent Inspector）」
为了彻底解决 Cron 定时任务、Skills 技能、SOUL 人设、长期记忆散落各处的杂乱感，将客户端除聊天外的所有能力严格收敛进 「单一智能体档案台（AgentInspectorModal）」。
2.1 唤出方式与斜杠命令统一映射
* 鼠标直达：点击 L2 会话列顶栏标题旁的 [⚙] 按钮（侧栏收起时点击主顶栏的身份胶囊 ● @coder）。
* 键盘直达：全局快捷键 ⌘I（Inspector，与 macOS Finder "显示简介" ⌘I 肌肉记忆一致）。
* 斜杠直达（四个命令指向同一个抽屉的四个 Tab）：
   * /soul 或 /bots ──► 打开档案台 Tab 1：人设与算力
   * /skills（或 /skills install <id>） ──► 打开档案台 Tab 2：技能库
   * /memory ──► 打开档案台 Tab 3：长期记忆
   * /jobs 或 /cron ──► 打开档案台 Tab 4：例行任务
2.2 四合一档案台（AgentInspectorModal）内部结构规格
t
╭──────────────────────────────────────────────────────────────────────────────╮
│  [● Hermes]  [● 架构评审]  [● 代码实现]  [+ 新建分身]                  [✕]   │ ◄─ 顶部身份切换条
├──────────────────────────────────────────────────────────────────────────────┤
│  人设与算力        技能库 (31)        长期记忆        例行任务 (2)           │ ◄─ 4 个极简下划线 Tab
├──────────────────────────────────────────────────────────────────────────────┤
│                                                                              │
│  [当前 Tab 内容区 —— 高度固定 max-h-[62vh]，切换 Tab 时面板尺寸平稳不跳动]   │
│                                                                              │
╰──────────────────────────────────────────────────────────────────────────────╯



1. **Tab 1：`人设与算力`（Identity & Default Compute）**
   * 管理该智能体的显示名称、一句话职责描述、**默认绑定「渠道 / 模型 / 思考强度」**（复用《Doc 12》的可逆 YAML 写入逻辑，支持一键"恢复跟随节点默认"），以及 `SOUL.md` 全文编辑器。
   * 非 `default` 分身底部附带两步确认删除按钮；当本机存在多个分身但网关未开启 `multiplex_profiles` 时，在此 Tab 顶部展示一键写入配置引导条。
2. **Tab 2：`技能库`（Skills —— 直接嵌入《Doc 13》内核）**
   * 默认自动锁定在当前档案台选中的智能体作用域（无需再重复渲染第二排分身条！）。
   * 完整提供：技能搜索与过滤（`全部 | 自建/Hub | 已停用`）、左侧圆点秒级启停、右上角「拒收新内置技能（`.no-bundled-skills`）」开关、折叠式 `Hub / GitHub / hermes:// 安全扫描安装` + `AI 学习提炼 (/learn)` + `新建/编辑 SKILL.md` 与 `在 Finder 中打开`。
3. **Tab 3：`长期记忆`（Persistent Memory —— 新增透明管控能力）**
   * Hermes Agent 会在日常对话后台自动提炼事实写入 `<agent_home>/memories/MEMORY.md`（Agent 经验与项目事实）和 `<agent_home>/memories/USER.md`（用户偏好画像），并在每轮对话自动注入系统提示词。一旦记入过时或错误的假设，Agent 就会反复犯错。
   * 本 Tab 提供 `[ Agent 记忆 (MEMORY.md) | 用户画像 (USER.md) ]` 二级分段切换：
     * **本机直连节点**：直接展示并允许编辑对应的 Markdown 原文，实时显示字符数与大致 Token 占用，保存时采用 `.dermes-partial` 原子写盘（支持随手删掉某条错误记忆）；
     * **远端 Gateway 节点**：通过 `slash.exec({ command: "/memory" })` 只读拉取当前生效记忆快照供查阅；纯 HTTP API 远端节点诚实提示"远端 API 模式暂不支持直读磁盘记忆文件，可在对话中直接要求 Hermes 更新或忘掉某条记忆"。
4. **Tab 4：`例行任务`（Routines / Cron —— 融合单身份与全局视图）**
   * 默认展示**当前智能体名下**的 Cron 定时任务，新建任务自动落入该智能体的任务表并冠以 `[bot:<id>]` 标准前缀；
   * Tab 右上角提供一个轻量切换钮 **`仅看当前身份 | 查看全局全部`**：需要全局巡检所有分身的后台任务时点一下即可总览全局，平时则聚焦当前身份，干净利落。


## 第三部分：前端核心生产代码（`workspaceNav.ts` 与组件骨架）


### 3.1 新建对称空间状态机：`src/lib/workspaceNav.ts`（替代 Doc 11 的 `navigation.ts`，完整可编译源码）


```ts
import type {
  BotSummary,
  ChatThread,
  ComposerAttachment,
  StructuredModelOverride,
} from "../types.ts";
import { canonicalThreadId, isRoundtableThread, showBotRoster } from "./bots.ts";


/**
 * 空间 ID 定义：
 * - "default"     ：默认 Hermes 主空间（容纳所有普通对话与 default 的主对话）
 * - "roundtables" ：多专家圆桌讨论虚拟空间（仅当存在圆桌会话时显影）
 * - 其余字符串    ：具名专家分身 ID（如 "coder"、"architect"）
 */
export type SpaceId = "default" | "roundtables" | string;


export interface ComposerDraft {
  text: string;
  attachments: ComposerAttachment[];
  workingDir: string | null;
  modelOverride: StructuredModelOverride | null;
  reasoningEffort: string | null;
}


export const EMPTY_DRAFT: ComposerDraft = {
  text: "",
  attachments: [],
  workingDir: null,
  modelOverride: null,
  reasoningEffort: null,
};


export interface WorkspaceNavState {
  activeProfileId: string;
  /** L1 当前选中的身份空间 */
  activeSpaceId: SpaceId;
  /** L2 当前打开的会话 ID；null 表示正处于 activeSpaceId 空间下的空白新建草稿态 */
  activeThreadId: string | null;
  /** 记住每个空间上次停留的会话 ID（null 表示上次停留在该空间的新建草稿态） */
  lastThreadBySpace: Record<string, string | null>;
  /** < 760px 窄窗下的单栏互斥活动层 */
  narrowPane: "spaces" | "threads" | "chat";
}


export type WorkspaceNavAction =
  | { type: "SWITCH_PROFILE"; profileId: string }
  | {
      type: "SELECT_SPACE";
      spaceId: SpaceId;
      /** 当该空间尚无任何访问记录时的默认落点会话（如具名分身的 canonicalThreadId，或第一场圆桌 ID） */
      fallbackThreadId?: string | null;
    }
  | { type: "NEW_CHAT_IN_ACTIVE_SPACE" }
  | { type: "NEW_DEFAULT_HERMES_CHAT" }
  | {
      type: "SELECT_THREAD";
      thread: Pick<ChatThread, "id" | "botId" | "participantBotIds">;
    }
  | { type: "BIND_CREATED_THREAD"; threadId: string; spaceId: SpaceId }
  | { type: "START_ROUNDTABLE"; threadId: string }
  | { type: "ACTIVE_THREAD_DELETED" }
  | { type: "BOT_DELETED"; deletedBotId: string }
  | { type: "NARROW_GO"; pane: "spaces" | "threads" | "chat" }
  | { type: "NARROW_BACK"; hasL1Rail: boolean };


export function spaceOfThread(
  thread: Pick<ChatThread, "botId" | "participantBotIds">
): SpaceId {
  if (isRoundtableThread(thread)) return "roundtables";
  const bot = (thread.botId || "").trim();
  return !bot || bot === "default" ? "default" : bot;
}


export function initialWorkspaceNav(
  activeProfileId = "local"
): WorkspaceNavState {
  return {
    activeProfileId,
    activeSpaceId: "default",
    activeThreadId: null,
    lastThreadBySpace: { default: null },
    narrowPane: "chat",
  };
}


/** 是否应当渲染 L1 身份空间轨：单智能体且无圆桌会话时完全隐藏 L1（0px），退化为经典极简单栏 */
export function shouldShowL1SpaceRail(
  bots: BotSummary[],
  hasRoundtableThreads: boolean
): boolean {
  return showBotRoster(bots) || hasRoundtableThreads;
}


/** L2 会话列只过滤并展示属于当前选定空间的会话 */
export function filterThreadsForSpace(
  allProfileThreads: ChatThread[],
  spaceId: SpaceId
): ChatThread[] {
  return allProfileThreads.filter((t) => spaceOfThread(t) === spaceId);
}


/**
 * 纯函数唯一推导下一条单聊消息的真实目标分身 ID（彻底消灭误发）：
 * - 已打开现有单聊会话：严格取该会话自身的 botId ?? "default"；
 * - 处于空白新建态 (activeThreadId === null)：严格取当前所在的 activeSpaceId！
 */
export function resolveActualTargetBotId(
  nav: WorkspaceNavState,
  currentThread: Pick<ChatThread, "botId" | "participantBotIds"> | null
): string {
  if (currentThread) {
    if (isRoundtableThread(currentThread)) return "default";
    const b = (currentThread.botId || "").trim();
    return !b || b === "default" ? "default" : b;
  }
  if (nav.activeSpaceId === "default" || nav.activeSpaceId === "roundtables") {
    return "default";
  }
  return nav.activeSpaceId;
}


/** 纯函数计算当前输入框绑定的草稿存储槽位 Key */
export function draftSlotKeyOf(nav: WorkspaceNavState): string {
  if (nav.activeThreadId) {
    return `thread:${nav.activeProfileId}:${nav.activeThreadId}`;
  }
  const target =
    nav.activeSpaceId === "roundtables" ? "default" : nav.activeSpaceId;
  return `new:${nav.activeProfileId}:${target}`;
}


export function reduceWorkspaceNav(
  state: WorkspaceNavState,
  action: WorkspaceNavAction
): WorkspaceNavState {
  switch (action.type) {
    case "SWITCH_PROFILE":
      return initialWorkspaceNav(action.profileId);


    case "SELECT_SPACE": {
      const nextSpace = action.spaceId.trim() || "default";
      const hasRemembered = Object.prototype.hasOwnProperty.call(
        state.lastThreadBySpace,
        nextSpace
      );
      const nextThread = hasRemembered
        ? state.lastThreadBySpace[nextSpace]
        : nextSpace === "default"
          ? null
          : (action.fallbackThreadId ??
            canonicalThreadId(state.activeProfileId, nextSpace));


      return {
        ...state,
        activeSpaceId: nextSpace,
        activeThreadId: nextThread,
        lastThreadBySpace: {
          ...state.lastThreadBySpace,
          [state.activeSpaceId]: state.activeThreadId,
          [nextSpace]: nextThread,
        },
        narrowPane: "threads",
      };
    }


    case "NEW_CHAT_IN_ACTIVE_SPACE": {
      const targetSpace =
        state.activeSpaceId === "roundtables" ? "default" : state.activeSpaceId;
      return {
        ...state,
        activeSpaceId: targetSpace,
        activeThreadId: null,
        lastThreadBySpace: {
          ...state.lastThreadBySpace,
          [targetSpace]: null,
        },
        narrowPane: "chat",
      };
    }


    case "NEW_DEFAULT_HERMES_CHAT":
      return {
        ...state,
        activeSpaceId: "default",
        activeThreadId: null,
        lastThreadBySpace: {
          ...state.lastThreadBySpace,
          [state.activeSpaceId]: state.activeThreadId,
          default: null,
        },
        narrowPane: "chat",
      };


    case "SELECT_THREAD": {
      const ownerSpace = spaceOfThread(action.thread);
      return {
        ...state,
        activeSpaceId: ownerSpace,
        activeThreadId: action.thread.id,
        lastThreadBySpace: {
          ...state.lastThreadBySpace,
          [ownerSpace]: action.thread.id,
        },
        narrowPane: "chat",
      };
    }


    case "BIND_CREATED_THREAD":
      return {
        ...state,
        activeSpaceId: action.spaceId,
        activeThreadId: action.threadId,
        lastThreadBySpace: {
          ...state.lastThreadBySpace,
          [action.spaceId]: action.threadId,
        },
        narrowPane: "chat",
      };


    case "START_ROUNDTABLE":
      return {
        ...state,
        activeSpaceId: "roundtables",
        activeThreadId: action.threadId,
        lastThreadBySpace: {
          ...state.lastThreadBySpace,
          roundtables: action.threadId,
        },
        narrowPane: "chat",
      };


    case "ACTIVE_THREAD_DELETED":
      return {
        ...state,
        activeThreadId: null,
        lastThreadBySpace: {
          ...state.lastThreadBySpace,
          [state.activeSpaceId]: null,
        },
        narrowPane: "threads",
      };


    case "BOT_DELETED": {
      const nextMemory = { ...state.lastThreadBySpace };
      delete nextMemory[action.deletedBotId];
      if (state.activeSpaceId !== action.deletedBotId) {
        return { ...state, lastThreadBySpace: nextMemory };
      }
      const fallbackDefault = nextMemory.default ?? null;
      return {
        ...state,
        activeSpaceId: "default",
        activeThreadId: fallbackDefault,
        lastThreadBySpace: nextMemory,
        narrowPane: "chat",
      };
    }


    case "NARROW_GO":
      return { ...state, narrowPane: action.pane };


    case "NARROW_BACK":
      if (state.narrowPane === "chat") {
        return { ...state, narrowPane: "threads" };
      }
      if (state.narrowPane === "threads" && action.hasL1Rail) {
        return { ...state, narrowPane: "spaces" };
      }
      return { ...state, narrowPane: "chat" };
  }
}
3.2 对称双层侧栏组件规范：src/components/WorkspaceSidebar.tsx
实现要点（替代原 Sidebar.tsx）：


1. 红绿灯几何避让准则：
   * 常驻模式（mode === "pinned"）下，侧栏容器顶部统一保留一条 h-11（44px）的 data-tauri-drag-region 顶栏：
      * 当显示双层（showL1 === true）时，L1 顶栏的 44px 纯留白给窗口左上的 macOS 红绿灯（x:18, y:22，占宽约 72px），收起侧栏的 PanelLeft 按钮放在 L1 右上或主舞台 TitleBar 最左侧（pl-2），彻底避免任何文字或图标与红绿灯碰撞！
      * 当单智能体隐藏 L1（showL1 === false）时，L2 顶栏左侧保留 pl-[76px] 避让红绿灯，右侧仅放 [⚙]（打开默认 Hermes 档案台）与 [+]（新建对话），不加"历史对话"文字标题、不放 Pin/PinOff 别针图标。
2. L2 会话列结构：
   * 置顶槽（仅具名分身空间或用户已激活 default 主对话时展示）：第一行固定渲染 📌 主对话 (Bot Chat)，与下方普通独立对话用一条 border-b border-black/[0.05] 细线隔开；
   * 当前空间会话流：展示 filterThreadsForSpace(visibleThreads, activeSpaceId) 中除 isCanonicalBotChat 外的全部独立对话（带 CLI / TG / CRON / DESK 来源微标，悬停显示删除钮）；
   * 状态与分页底栏：
      * 若当前分身处于 API 未授权态（botAccess === "unauthorized"），在 L2 中部渲染诚实的静态说明卡（说明该分身缺少独立 API_SERVER_KEY，可切换至 Native Gateway 模式或在配置中授权；若有本地旧缓存则在其下方置灰标明"仅本地缓存"）；
      * 若 pageState.hasMore === true，列表底部渲染轻量 加载更多历史... 按钮（支持默认空间与各分身空间独立维护分页 offset！）。
3. 全局空间快捷键（App.tsx）：
   * ⌘1：派发 SELECT_SPACE("default")；
   * ⌘2 ～ ⌘9：当 bots.length >= 2 时，依次对应第 1 ～ 第 8 位非默认专家分身；
   * ⌘I：打开当前 activeSpaceId 对应的 AgentInspectorModal；
   * ⌘N：派发 NEW_CHAT_IN_ACTIVE_SPACE；⌘Shift+N：派发 NEW_DEFAULT_HERMES_CHAT。
3.3 四合一智能体档案台组件规范：src/components/AgentInspectorModal.tsx
将人设算力、技能库、长期记忆、例行任务整合于单一模态容器（宽度 max-w-2xl）：


export type InspectorTab = "identity" | "skills" | "memory" | "routines";


export interface AgentInspectorModalProps {
  open: boolean;
  initialBotId: string;
  initialTab: InspectorTab;
  /** 若由 `/skills install <id>` 唤起，传入预填安装目标 */
  initialSkillInstallTarget?: string;
  onClose: () => void;
  escapeGuardRef: React.MutableRefObject<() => boolean>;
  bots: BotSummary[];
  isLocalGateway: boolean;
  multiplexEnabled: boolean;
  models: ModelOption[];
  jobsAvailable: boolean;
  onSelectSpace: (botId: string) => void;
  onBotDeleted: (botId: string) => void;
  onRefreshBots: () => Promise<void>;
  onCatalogChanged: () => void;
  onInsertToComposer: (text: string) => void;
  onNotify: (text: string) => void;
}

组件内聚实现准则：


* 顶部身份切换栏：左侧横向排列智能体胶囊（● Hermes + 各具名分身 @bot），本机直连时末尾紧跟一枚虚线框 [+ 新建分身] 胶囊（点击切入新建分身表单态，创建成功后直接留在该新分身的档案台内配置技能或人设）。
* 四枚无框下划线 Tab：人设与算力 | 技能库 | 长期记忆 | 例行任务（仅在节点不支持 /api/jobs 且非 Gateway 模式时置灰说明）。
* 分层 Esc 协调：当 Tab 2 正在编辑 SKILL.md、或任意 Tab 处于"再次点击确认删除"/"新建子表单"时，第一次按 Esc 仅退回该 Tab 列表态，第二次按 Esc 才关闭档案台。
* 代码整洁拆分：为保持单文件高可读性，将四个 Tab 的面板拆分为 src/components/inspector/{IdentityTab,SkillsTab,MemoryTab,RoutinesTab}.tsx 四个子组件，由 AgentInspectorModal.tsx 统一调度，废弃并删除原有的独立弹窗外壳 BotsSheet.tsx 与 JobsSheet.tsx（避免死代码残留）。
第四部分：Rust 后端长期记忆（MEMORY.md / USER.md）管理模块（src-tauri/src/memories.rs）
新建 src-tauri/src/memories.rs，补齐档案台第 3 个 Tab 所需的长期记忆透明查看与修剪能力：


//! Hermes 智能体长期记忆（`memories/MEMORY.md` 与 `memories/USER.md`）的沙箱读写与远端快照查询。
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;


use crate::bots;


#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentMemoryState {
    pub bot_id: String,
    /// Agent 自身沉淀的经验与项目事实 (`memories/MEMORY.md`)
    pub agent_memory: String,
    /// Agent 记录的用户偏好画像 (`memories/USER.md`)
    pub user_memory: String,
    /// 当前连接是否允许直接编辑保存记忆文件（本机直连为 true；远端 Gateway 只读快照为 false）
    pub can_edit: bool,
    /// 远端只读模式下的合并文本快照或不支持原因说明
    pub remote_snapshot: Option<String>,
}


/// 读取本机指定分身（或 default）家目录下 `memories/MEMORY.md` 与 `memories/USER.md`。
/// 注意：M0 只读探针需核实本机 Hermes 1.1.1 记忆子目录名（标准为 `<agent_home>/memories/`）。
pub fn read_local_memories_in(hermes_home: &Path, bot_id: Option<&str>) -> Result<AgentMemoryState, String> {
    let target_bot = bots::secondary_bot_of(bot_id).unwrap_or("default");
    let home = bots::bot_dir_in(hermes_home, target_bot)?;
    let mem_dir = home.join("memories");


    let read_opt = |filename: &str| -> Result<String, String> {
        let p = mem_dir.join(filename);
        match fs::read_to_string(&p) {
            Ok(s) => Ok(s),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
            Err(e) => Err(format!("读取 {} 失败: {e}", p.display())),
        }
    };


    Ok(AgentMemoryState {
        bot_id: target_bot.to_string(),
        agent_memory: read_opt("MEMORY.md")?,
        user_memory: read_opt("USER.md")?,
        can_edit: true,
        remote_snapshot: None,
    })
}


/// 原子保存修改后的记忆文件（仅允许写 `MEMORY.md` 或 `USER.md` 两个固定白名单文件名，杜绝任意文件写入）。
pub fn save_local_memory_file_in(
    hermes_home: &Path,
    bot_id: Option<&str>,
    kind: &str, // "agent" -> MEMORY.md, "user" -> USER.md
    content: &str,
) -> Result<(), String> {
    let target_bot = bots::secondary_bot_of(bot_id).unwrap_or("default");
    let home = bots::bot_dir_in(hermes_home, target_bot)?;
    if !home.is_dir() {
        return Err(format!("分身目录 @{target_bot} 不存在"));
    }
    let filename = match kind {
        "agent" => "MEMORY.md",
        "user" => "USER.md",
        other => return Err(format!("未知的记忆文件类型: {other}")),
    };
    let target_path = home.join("memories").join(filename);
    // 复用 bots.rs 的同目录 .dermes-partial 临时文件 + 0600 权限原子替换函数
    bots::write_private_or_preserve_atomically(&target_path, content)
}

Tauri Commands 注册（lib.rs & transport.rs）：


* fetch_agent_memory(bot_id: Option<String>, state) -> Result<AgentMemoryState, String>：
   * 若 is_direct_local_profile(&profile) 为真：直接调用 memories::read_local_memories_in 返回可编辑双文件；
   * 否则若活跃引擎为 NativeGatewayTransport：对该分身连接若有活跃会话或临时只读调用 slash.exec({ command: "/memory" })，填入 remote_snapshot 并置 can_edit: false；
   * 否则（纯远端 HTTP API）：返回 can_edit: false 与友好提示文案。
* save_agent_memory(bot_id: Option<String>, kind: String, content: String, state) -> Result<(), String>：校验 local_gateway(&state) 后调用 memories::save_local_memory_file_in。
第五部分：统一空间与档案台专项验收清单（AC-W01 ～ AC-W08）
在《Doc 10》16 项门禁、《Doc 12》8 项算力门禁与《Doc 13》8 项技能门禁之上，新增以下 8 项空间布局与整合断言（并同步替换原非对称二级栏的旧断言）：


1. AC-W01（单智能体 L1 彻底隐形）：当节点仅有 default 且无圆桌会话时，shouldShowL1SpaceRail 必为 false，L1 身份轨不渲染任何 DOM，展开侧栏与旧版极简单栏完全一致；首屏 0 会话时仍为 0 侧栏。
2. AC-W02（对称双层零跳动切换）：当存在 @A、@B 时，常驻侧栏呈现 L1 身份空间 | L2 会话列；在 Hermes、@A、@B、圆桌讨论 之间任意点击切换，L2 立即切换为对应空间的会话，右侧聊天主舞台宽度保持恒定、零水平抖动。
3. AC-W03（跨空间落点记忆与草稿物理隔离）：在 @A 打开独立会话 T_A 敲入草稿 "修复死锁" -> 点 L1 Hermes（⌘1）敲入草稿 "查天气" -> 再点 L1 @A：自动回到 T_A 且输入框完整恢复 "修复死锁"，绝不强行踢回 Bot Chat、绝不串草稿。
4. AC-W04（新建对话归属 100% 确定性）：在 Hermes 空间点 [+] 或按 ⌘N，首条消息 100% 发往 default；在 @A 空间点 [+] 或按 ⌘N，首条消息 100% 发往 @A 新会话且不覆盖 @A 的置顶 Bot Chat；在 @A 空间按 ⌘Shift+N，直接切回 Hermes 空间开启默认新对话。
5. AC-W05（macOS 红绿灯与窄窗防碰撞）：在 1200px（双列展开）、840px（L1 自动折叠为 52px 色点窄轨）与 680px（单栏互斥栈 spaces -> threads -> chat）三种窗口宽度下，左上角 76px × 44px 红绿灯热区内无任何可点按钮重叠，每层均有明确返回路径。
6. AC-W06（单一档案台四合一闭环）：在 @A 空间按 ⌘I 或点 L2 [⚙]，打开 @A 的 AgentInspectorModal，无需离开面板即可顺畅切换并操作 @A 的 人设与算力、技能库、长期记忆、例行任务；输入 /soul、/skills、/memory、/jobs 分别精准直达对应 Tab。
7. AC-W07（长期记忆沙箱原子读写）：在 MemoryTab 修改并保存 MEMORY.md 与 USER.md，磁盘文件原子更新且权限合规；传入非法 kind（如 "../config.yaml"）100% 被后端白名单拦截。
8. AC-W08（废弃冗余弹窗零死代码）：旧的独立外壳 BotsSheet.tsx 与 JobsSheet.tsx 已干净移除或完全合入 src/components/inspector/，全局只剩 CommandPalette（含 ⌘M 算力透镜）、AgentInspectorModal（⌘I 四合一档案台）与 RoundtableModal 三个职责正交的浮层。
第六部分：直接交给 GPT-6.3 Astra 的六文档总装终版启动提示词
将 Docs 09 ～ 14 全部导出放入仓库 docs/ 目录后，无需再拼接零散补充指令，直接将下面这两段总装指令按阶段发给 gpt-6.3-astra 即可一次性闭环实施：
总装启动指令一（Phase 0 + Phase 1：完成架构整合与 v0.4.1 黄金封板）
请一次性完整阅读 docs/ 目录下的 09-V05-DESIGN.md、10-V05-PLAN.md、11-V05-IMPLEMENTATION.md、12-V05-COMPUTE-LENS.md、13-V05-SKILLS-MANAGEMENT.md 与 14-V05-UNIFIED-WORKSPACE.md。架构优先级裁决：前端侧栏空间布局与后台管理弹窗一律以 14-V05-UNIFIED-WORKSPACE.md 第 0 节裁决表为最高准则（采用 workspaceNav.ts 对称式 L1 身份空间 + L2 统一会话列 替代 09/11 的非对称二级栏；采用 AgentInspectorModal.tsx 四合一档案台统一承载 人设与算力、技能库、长期记忆、例行任务，移除分散的 BotsSheet / JobsSheet 外壳；同步落地 12 的 ⌘M 算力透镜与 ComputeCapsule 以及 13 的 skills.rs 安全扫描安装与对话 /learn 沉淀）。严守首屏 L0 纯净度、单一 <Composer> 实例、红绿灯几何避让及禁止私读 .hermes 下 .env 凭据等全部铁律。本轮请串行执行 M0（只读核对 Git 基线及本机 Hermes 1.1.1 tui_gateway / skills / memories 契约） → M1（对称双层空间导航、跨空间落点记忆、多槽位草稿隔离与响应式窄轨/互斥栈） → M2（四合一 AgentInspectorModal、skills.rs、memories.rs、分身 401 熔断与通用分页） → M3（⌘M 算力透镜、HTTP 409 五分类只读续聊、插话防丢稿与 SSE 断流尾部补齐）。每个 Milestone 必须同批补齐单测并通过 cargo check --all-targets、cargo test、npm test、npx tsc --noEmit && npm run build 四道硬门禁后原子提交，完成 M3 后停下向我汇报。
总装启动指令二（在 M3 通过后发送 · Phase 2 & 3：交付 v0.5.0 双擎 Gateway 终版）
v0.4.1 统一空间与四合一档案台基线已确认通过。现在请基于 M0 核实的本机 Hermes 1.1.1 真实协议字段，继续串行执