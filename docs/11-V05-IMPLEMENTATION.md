# **Dermes 11：v0.4.1 收敛与 v0.5 双擎 Gateway 详细实施文档（GPT-6.3 Astra 专版）**

**给执行模型（GPT-6.3 Astra / `gpt-6.3-astra`）的施工总纲**：

1. 本文档是《Dermes 09：设计方案》与《Dermes 10：任务规划》的落地施工蓝图，覆盖 **M0 ～ M7** 全部前后端契约、状态机完整源码与双擎协议栈实现。  
2. **防越界硬约束**：前端 UI 严守极简纪律——一级栏无标题、无 `Pin/PinOff` 图标；全局仅保留**唯一一个 `<Composer>` 实例**不卸载；主界面顶栏零协议运维开关；所有新增诊断仅出现在 `⌘K` 底部单行状态栏或发生异常时的原位内联卡片中。  
3. **先探后写**：进入 M5 编写 `native_gateway.rs` 前，必须按第 0 节在只读模式下核对本机 Hermes 1.1.1 的实际帧字段，若有字段别名差异，在反序列化层做双字段兼容（如 `first_str(&val, &["field_a", "field_b"])`），严禁硬编码单一猜测名。

# **第 0 部分：M0 基线核验与 Hermes 1.1.1 协议只读校准清单**

在修改任何源码前，先在终端依次执行以下**纯只读核验步骤**（绝不附带 `--start` / `--recover`，绝不写任何 `.hermes` 文件）：

```
# 1. 核对当前 Git 分支与基线（确认处于 7da11c5 还是 fc352ff）
git rev-parse --short HEAD
git status -sb
git log -n 5 --oneline

# 2. 核对本机 Hermes CLI 版本与网关子命令帮助
which hermes && hermes --version
hermes gateway --help

# 3. 定位本机 Hermes Python 包内的 tui_gateway 契约源码路径（只读查阅）
python3 -c '
import importlib.util, pathlib
for mod in ("tui_gateway", "gateway"):
    spec = importlib.util.find_spec(mod)
    if spec and spec.origin:
        print(mod, "->", pathlib.Path(spec.origin).parent)
'
```

**基线自适应策略**：

* 若当前 HEAD 为 **`7da11c5`**（已含双栏二级列表、⌘K 思考强度、只读续聊初版与彩色进度）：在保留其双栏拖宽记忆与动效样式的基础上，用第 1 部分的 `NavState` 纯函数状态机替换原有的散落开关与 `activeBotIdRef` 推导，并补齐槽位草稿隔离、`401` 熔断、`409` 五分类及 `BackendTransport` 双擎。  
* 若当前 HEAD 为 **`fc352ff`**（公开 `v0.4.0` 基线）：按本文档第 1～3 部分一次性完整构建正交双栏导航、思考强度、只读续聊与双擎 Gateway 架构。

**只读查阅 `tui_gateway/` 时需核对的 6 个关键协议点**：

1. `hermes [-p <bot>] gateway attach --json` 与 `tickets --json` 输出 JSON 中的 `url`、`protocols`、`endpoint.profile_id` 键名；  
2. `runtime.describe` 返回结构中允许的 `session_create.sources`（默认 `"tui"`）与 `session_create.parameters`（是否接受 `client: { name, version }`）；  
3. `session.list`、`session.resume`、`session.transcript`（或 `session.history`）的参数名与 `pending_submissions` 中 `unknown` 轮次的字段（`admission_id`、`execution_generation`、`status`、`text`）；  
4. `prompt.submit` 返回的 `admission_id` 字段路径，以及 `prompt.cancel` / `session.interrupt` / `session.steer` / `prompt.steer_queued` 的入参结构；  
5. 流式事件通知的 `method` / `event` 名称集合（正文增量、思考增量、工具启停、上下文压缩进度、终态完成）；  
6. 服务端反向发往客户端的 `approval` JSON-RPC 请求帧结构与期待的 `result` 返回结构。

# **第一部分：前端契约升级、正交导航状态机与多槽位草稿（对应 M1 ～ M3）**

## **1.1 `src/types.ts` 增量与升级类型定义**

在保留现有类型的基础上，升级/新增以下跨前后端精确对齐的契约类型：s  
export type TransportEngineKind \= "gateway" \| "api";

export type BotAccessState \= "ok" \| "unauthorized" \| "unrouted" \| "offline";  
\|---\|---\|  
export interface ConnectionStatus {  
ok: boolean;  
latencyMs: number \| null;  
activeModel: string;  
error: string \| null;  
/\*\* 当前节点握手决议生效的底层传输通道，仅供 ⌘K 底部诊断栏显示 \*/  
activeTransport?: TransportEngineKind;  
capabilities?: NodeCapabilities;  
}

export interface ModelOption {  
id: string;  
label: string;  
provider?: string \| null;  
/\*\* 该模型是否明确支持推理强度调节（未知或不支持时不展示档位） \*/  
supportsReasoning?: boolean;  
reasoningEfforts?: string\[\];  
}

/\*\* 结构化会话级模型覆盖：同时锁定 provider 与 model id，解决多提供商同名模型路由歧义 \*/  
export interface StructuredModelOverride {  
id: string;  
provider?: string \| null;  
label: string;  
}

/\*\* 网关崩溃重启后遗留在会话 FIFO 队头的未决轮次（严禁自动重发，须由用户显式解锁） \*/  
export interface PausedUnknownAdmission {  
sessionId: string;  
admissionId: string;  
executionGeneration: number;  
text: string;  
}

export interface SessionsPageResult {  
status: "ok" \| "unauthorized" \| "unrouted" \| "unsupported" \| "error";  
sessions: RemoteSessionSummary\[\];  
hasMore: boolean;  
nextOffset: number;  
error?: string \| null;  
}

export interface LoadedSessionDetail {  
messages: RemoteMessageItem\[\];  
pausedUnknown?: PausedUnknownAdmission \| null;  
}

export interface RemoteMessageItem {  
id: string;  
role: string;  
content: string;  
createdAtMs: number;  
/\*\* 如 "steer"，用于重开同步时与本地插话记录做幂等去重 \*/  
displayKind?: string \| null;  
}

export interface SteerNoteItem {  
id: string;  
text: string;  
}

// StreamEvent 的 error 变体升级为携带可选 HTTP status 与机器可读 code：  
// \| { type: "error"; message: string; status?: number \| null; code?: string \| null }  
// 并可选支持压缩生命周期通知：  
// \| { type: "lifecycle\_status"; phase: "compacting" \| "compacted" \| "idle"; label?: string }

// ChatThread 中升级字段：  
// modelOverride?: StructuredModelOverride \| string \| null; // 兼容旧 localStorage 纯字符串  
// reasoningEffort?: string \| null;  
// pausedUnknown?: PausedUnknownAdmission \| null;

````

兼容旧版 `modelOverride` 字符串的辅助归一化函数（放入 `src/lib/threads.ts`）：

```ts
export function normalizeModelOverride(
  raw: StructuredModelOverride | string | null | undefined,
  models: ModelOption[] = []
): StructuredModelOverride | null {
  if (!raw) return null;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const matched = models.find((m) => m.id === trimmed);
    return {
      id: trimmed,
      provider: matched?.provider ?? null,
      label: matched?.label ?? trimmed,
    };
  }
  if (!raw.id?.trim()) return null;
  return {
    id: raw.id.trim(),
    provider: raw.provider ?? null,
    label: raw.label || raw.id.trim(),
  };
}
````

## **1.2 新建 `src/lib/navigation.ts`（完整生产源码）**

s  
import type {  
BotSummary,  
ChatThread,  
ComposerAttachment,  
StructuredModelOverride,  
} from "../types.ts";  
import { showBotRoster } from "./bots.ts";

export interface ComposerDraft {  
text: string;  
attachments: ComposerAttachment\[\];  
workingDir: string \| null;  
modelOverride: StructuredModelOverride \| null;  
reasoningEffort: string \| null;  
}

export const EMPTY\_DRAFT: ComposerDraft \= {  
text: "",  
attachments: \[\],  
workingDir: null,  
modelOverride: null,  
reasoningEffort: null,  
};

export interface NavState {  
activeProfileId: string;  
/\*\* 当前打开的已有会话 ID；null 表示正处于空白新建草稿态 \*/  
activeThreadId: string \| null;  
/\*\*

* 二级栏当前聚焦的非默认分身代号。  
* 铁律不变量：永远只能是 null 或非 "default" 的分身 ID，绝不允许存入 "default"！  
  */*  
  *inspectedBotId: string \| null;*  
  */*\* 用户是否希望二级栏展开；手动收起后置 false，任何异步刷新无权改回 true */*  
  *botPaneExpanded: boolean;*  
  */*\* 当 activeThreadId \=== null 时，当前空白新会话准备发往的分身 ID（默认 "default"） */*  
  *draftTargetBotId: string;*  
  */*\* \< 860px 窄窗下的单栏互斥活动视图 \*/  
  narrowView: "primary" \| "secondary" \| "chat";  
  }

export type NavAction \=  
\| { type: "SWITCH\_PROFILE"; profileId: string }  
\| { type: "NEW\_DEFAULT\_CHAT" }  
\| { type: "NEW\_BOT\_CHAT"; botId: string }  
\| { type: "SELECT\_BOT\_ROSTER"; botId: string; canonicalThreadId: string }  
\| {  
type: "SELECT\_THREAD";  
thread: Pick\<ChatThread, "id" \| "botId" \| "participantBotIds"\>;  
fromPalette?: boolean;  
}  
\| { type: "BIND\_NEW\_THREAD\_CREATED"; threadId: string; botId: string }  
\| { type: "START\_ROUNDTABLE"; threadId: string }  
\| { type: "COLLAPSE\_BOT\_PANE" }  
\| { type: "EXPAND\_BOT\_PANE" }  
\| { type: "OPEN\_NARROW\_PRIMARY" }  
\| { type: "NARROW\_BACK" }  
\| { type: "ACTIVE\_THREAD\_DELETED"; deletedThreadBotId?: string \| null }  
\| { type: "BOT\_DELETED\_FALLBACK"; deletedBotId: string };

export function sanitizeNonDefaultBot(botId?: string \| null): string \| null {  
const clean \= (botId \|\| "").trim();  
return \!clean \|\| clean \=== "default" ? null : clean;  
}

export function initialNavState(activeProfileId \= "local"): NavState {  
return {  
activeProfileId,  
activeThreadId: null,  
inspectedBotId: null,  
botPaneExpanded: false,  
draftTargetBotId: "default",  
narrowView: "chat",  
};  
}

/\*\* 二级栏渲染的唯一充要条件 \*/  
export function shouldShowSecondaryBotPane(  
nav: NavState,  
bots: BotSummary\[\]  
): boolean {  
return (  
showBotRoster(bots) &&  
nav.inspectedBotId \!== null &&  
nav.inspectedBotId \!== "default" &&  
nav.botPaneExpanded  
);  
}

/\*\* 纯函数唯一推导下一条单聊消息的真实目标分身（圆桌由 isRoundtableThread 优先拦截） \*/  
export function resolveActualTargetBotId(  
nav: NavState,  
currentThread: Pick\<ChatThread, "botId" \| "participantBotIds"\> \| null  
): string {  
if (currentThread) {  
if ((currentThread.participantBotIds ?? \[\]).length \>= 2\) return "default";  
return sanitizeNonDefaultBot(currentThread.botId) ?? "default";  
}  
return sanitizeNonDefaultBot(nav.draftTargetBotId) ?? "default";  
}

/\*\* 纯函数计算当前激活的输入框草稿槽位 Key \*/  
export function draftSlotKeyOf(nav: NavState): string {  
if (nav.activeThreadId) {  
return `thread:${nav.activeProfileId}:${nav.activeThreadId}`;  
}  
const target \= sanitizeNonDefaultBot(nav.draftTargetBotId) ?? "default";  
return `new:${nav.activeProfileId}:${target}`;  
}

/\*\* 持久化草稿字典前剥离内存态附件（防 Base64 撑爆 localStorage），完整保留文本与会话预设 \*/  
export function serializeDraftsForStorage(  
map: Record\<string, ComposerDraft\>  
): string {  
const slim: Record\<string, Omit\<ComposerDraft, "attachments"\>\> \= {};  
for (const \[key, draft\] of Object.entries(map)) {  
if (  
\!draft.text.trim() &&  
\!draft.workingDir &&  
\!draft.modelOverride &&  
\!draft.reasoningEffort  
) {  
continue;  
}  
slim\[key\] \= {  
text: draft.text,  
workingDir: draft.workingDir,  
modelOverride: draft.modelOverride,  
reasoningEffort: draft.reasoningEffort,  
};  
}  
return JSON.stringify(slim);  
}

export function restoreDraftsFromStorage(  
raw: string \| null  
): Record\<string, ComposerDraft\> {  
if (\!raw) return {};  
try {  
const parsed \= JSON.parse(raw) as Record\<string, Partial\>;  
const out: Record\<string, ComposerDraft\> \= {};  
for (const \[key, val\] of Object.entries(parsed)) {  
if (\!val \|\| typeof val \!== "object") continue;  
out\[key\] \= {  
text: typeof val.text \=== "string" ? val.text : "",  
attachments: \[\],  
workingDir: typeof val.workingDir \=== "string" ? val.workingDir : null,  
modelOverride: val.modelOverride ?? null,  
reasoningEffort:  
typeof val.reasoningEffort \=== "string" ? val.reasoningEffort : null,  
};  
}  
return out;  
} catch {  
return {};  
}  
}

export function reduceNav(state: NavState, action: NavAction): NavState {  
switch (action.type) {  
case "SWITCH\_PROFILE":  
return initialNavState(action.profileId);

```
case "NEW_DEFAULT_CHAT":
  return {
    ...state,
    activeThreadId: null,
    inspectedBotId: null,
    draftTargetBotId: "default",
    narrowView: "chat",
  };

case "NEW_BOT_CHAT": {
  const nonDefault = sanitizeNonDefaultBot(action.botId);
  if (!nonDefault) {
    return reduceNav(state, { type: "NEW_DEFAULT_CHAT" });
  }
  return {
    ...state,
    activeThreadId: null,
    inspectedBotId: nonDefault,
    botPaneExpanded: true,
    draftTargetBotId: nonDefault,
    narrowView: "chat",
  };
}

case "SELECT_BOT_ROSTER": {
  const nonDefault = sanitizeNonDefaultBot(action.botId);
  if (!nonDefault) {
    return {
      ...state,
      activeThreadId: action.canonicalThreadId,
      inspectedBotId: null,
      draftTargetBotId: "default",
      narrowView: "chat",
    };
  }
  return {
    ...state,
    activeThreadId: action.canonicalThreadId,
    inspectedBotId: nonDefault,
    botPaneExpanded: true,
    draftTargetBotId: nonDefault,
    narrowView: "secondary",
  };
}

case "SELECT_THREAD": {
  const isRoundtable =
    (action.thread.participantBotIds ?? []).length >= 2;
  const nonDefault = isRoundtable
    ? null
    : sanitizeNonDefaultBot(action.thread.botId);
  return {
    ...state,
    activeThreadId: action.thread.id,
    inspectedBotId: nonDefault,
    botPaneExpanded:
      nonDefault === null
        ? state.botPaneExpanded
        : action.fromPalette
          ? state.botPaneExpanded
          : true,
    draftTargetBotId: nonDefault ?? "default",
    narrowView: "chat",
  };
}

case "BIND_NEW_THREAD_CREATED": {
  const nonDefault = sanitizeNonDefaultBot(action.botId);
  return {
    ...state,
    activeThreadId: action.threadId,
    inspectedBotId: nonDefault,
    draftTargetBotId: nonDefault ?? "default",
    narrowView: "chat",
  };
}

case "START_ROUNDTABLE":
  return {
    ...state,
    activeThreadId: action.threadId,
    inspectedBotId: null,
    draftTargetBotId: "default",
    narrowView: "chat",
  };

case "COLLAPSE_BOT_PANE":
  return {
    ...state,
    botPaneExpanded: false,
    narrowView: "chat",
  };

case "EXPAND_BOT_PANE":
  return state.inspectedBotId
    ? { ...state, botPaneExpanded: true }
    : state;

case "OPEN_NARROW_PRIMARY":
  return { ...state, narrowView: "primary" };

case "NARROW_BACK":
  if (state.narrowView === "chat" && state.inspectedBotId && state.botPaneExpanded) {
    return { ...state, narrowView: "secondary" };
  }
  return { ...state, narrowView: "primary" };

case "ACTIVE_THREAD_DELETED": {
  const keepBot = sanitizeNonDefaultBot(action.deletedThreadBotId);
  const stayInBot = keepBot && state.inspectedBotId === keepBot;
  return {
    ...state,
    activeThreadId: null,
    inspectedBotId: stayInBot ? keepBot : null,
    draftTargetBotId: stayInBot ? keepBot : "default",
    narrowView: stayInBot ? "secondary" : "chat",
  };
}

case "BOT_DELETED_FALLBACK":
  if (
    state.inspectedBotId !== action.deletedBotId &&
    state.draftTargetBotId !== action.deletedBotId
  ) {
    return state;
  }
  return {
    ...state,
    activeThreadId: null,
    inspectedBotId: null,
    draftTargetBotId: "default",
    narrowView: "chat",
  }
```

;  
}  
}

````

### 1.3 新建 `src/lib/apiErrors.ts`（HTTP 401/409 五分类与只读续聊透明迁移计划）

```ts
import type { ChatThread } from "../types.ts";
import { historyTurnsOf, sessionKeyOf } from "./threads.ts";

export const MAX_SEED_TURNS = 20;
export const MAX_SEED_CHARS_PER_TURN = 8000;

export type ApiFailureKind =
  | "bot_unauthorized"
  | "bot_unrouted"
  | "readonly_session_409"
  | "unknown_execution_409"
  | "admission_conflict_409"
  | "session_busy_409"
  | "steer_too_late_409"
  | "other";

export function classifyApiFailure(
  status?: number | null,
  code?: string | null,
  message = "",
  isSecondaryBot = false
): ApiFailureKind {
  const normCode = (code || "").trim().toLowerCase();
  const normMsg = message.toLowerCase();

  if (status === 401 || status === 403) {
    return isSecondaryBot ? "bot_unauthorized" : "other";
  }
  if ((status === 404 || status === 405) && isSecondaryBot) {
    return "bot_unrouted";
  }
  if (status === 409 || normMsg.includes("http 409")) {
    if (
      normCode === "run_not_accepting_steer" ||
      normMsg.includes("run_not_accepting_steer")
    ) {
      return "steer_too_late_409";
    }
    if (
      normCode === "unknown_execution" ||
      normMsg.includes("unknown_execution")
    ) {
      return "unknown_execution_409";
    }
    if (
      normCode === "admission_conflict" ||
      normMsg.includes("admission_conflict")
    ) {
      return "admission_conflict_409";
    }
    if (
      normCode === "session_busy" ||
      normCode === "already_running" ||
      normMsg.includes("already running") ||
      normMsg.includes("queue is paused")
    ) {
      return "session_busy_409";
    }
    if (
      normCode === "permission_denied" ||
      normCode === "native_session_refusal" ||
      normCode === "read_only" ||
      normMsg.includes("permission_denied") ||
      normMsg.includes("native session") ||
      normMsg.includes("source")
    ) {
      return "readonly_session_409";
    }
  }
  return "other";
}

export interface ContinuationPlan {
  sourceThreadId: string;
  targetProfileId: string;
  targetBotId: string;
  copiedTurnCount: number;
  totalCompletedTurnCount: number;
  truncatedTurns: boolean;
  truncatedChars: boolean;
  newThread: ChatThread;
}

export function prepareReadonlyContinuation(
  sourceThread: ChatThread,
  newThreadId: string,
  now = Date.now()
): ContinuationPlan {
  const completedMessages = sourceThread.messages.filter(
    (m) =>
      (m.role === "user" && m.content.trim().length > 0 && m.status === "done") ||
      (m.role === "assistant" &&
        (m.status === "done" || m.status === "incomplete") &&
        m.content.trim().length > 0)
  );
  const allTurns = historyTurnsOf(completedMessages);
  const keptMessages = completedMessages.slice(-MAX_SEED_TURNS);
  const keptTurns = allTurns.slice(-MAX_SEED_TURNS);
  const truncatedTurns = allTurns.length > MAX_SEED_TURNS;
  const truncatedChars = keptTurns.some(
    (t) => t.content.length > MAX_SEED_CHARS_PER_TURN
  );
  const targetBotId =
    sourceThread.botId && sourceThread.botId !== "default"
      ? sourceThread.botId
      : "default";

  const newThread: ChatThread = {
    id: newThreadId,
    title: `${sourceThread.title || "历史对话"}（继续）`,
    profileId: sourceThread.profileId,
    ...(targetBotId !== "default" ? { botId: targetBotId } : {}),
    sessionKey: sessionKeyOf(newThreadId),
    remoteSessionId: null,
    seedHistoryOnce: keptTurns.length > 0,
    workingDir: sourceThread.workingDir ?? null,
    modelOverride: sourceThread.modelOverride ?? null,
    reasoningEffort: sourceThread.reasoningEffort ?? null,
    lastResponseId: null,
    messages: keptMessages.map((m, idx) => ({
      id: `cont_${now}_${idx}`,
      role: m.role,
      content: m.content,
      attachedFiles: m.attachedFiles,
      status: "done",
      createdAt: m.createdAt,
    })),
    updatedAt: now,
  };

  return {
    sourceThreadId: sourceThread.id,
    targetProfileId: sourceThread.profileId,
    targetBotId,
    copiedTurnCount: keptTurns.length,
    totalCompletedTurnCount: allTurns.length,
    truncatedTurns,
    truncatedChars,
    newThread,
  };
}
````

## **1.4 前端视图集成关键实施要点（`App.tsx` / `Composer.tsx` / `Sidebar.tsx`）**

1. **受控单实例 `<Composer>`**：  
   * `<Composer>` 接收 `draftText: string`、`attachments: ComposerAttachment[]`、`onDraftChange: (patch: Partial<ComposerDraft>) => void`。  
   * `Composer` 内部仅保留光标 `caretRef`、`@` 补全浮层 `mention` 与拖拽 `dragOver` 瞬态；当 `slotKey` 变化时，自动 `useEffect` 重算 `textarea` 高度并将光标置于当前槽位草稿末尾，**组件绝不卸载**。  
2. **只读会话 `409` 与崩溃未决 `unknown` 的两条轻量内联横幅（置于 `<Composer>` 正上方）**：  
   * **`ReadonlyContinuationBar`**：仅当当前会话触发 `readonly_session_409` 时显示，文案清晰列出：「此会话由原生客户端创建，当前 API 通道仅只读。将在节点 `<profile>` · `<@bot/Hermes>` 下新建对话并带入最近 `<copied>/<total>` 条已完成问答（不迁移服务端隐藏工具状态，草稿将保留待你手动发送）」+ `[在新会话继续]` \+ `[取消]`。防重入锁保护确保快速双击不会建出两条会话。  
   * **`UnknownTurnRecoveryBar`**：仅当 `currentThread.pausedUnknown` 非空（Gateway 模式下检出）或刚收到 `unknown_execution_409` 时显示；Gateway 模式下提供 `[丢弃未决状态并解锁会话]` 按钮（调用 `resolve_unknown_session_turn`，解锁后清除横幅，不自动重发消息）。  
3. **运行中插话失败无损退回草稿**：  
   * `handleSteer(text)` 生成 `steerId = "st_" + crypto.randomUUID().slice(0, 8)`，先推入消息列表/轨迹；若 `invoke("steer_stream")` 抛错（特别是 `run_not_accepting_steer`），按 `steerId` 移除乐观项，并执行 `updateDraft(currentSlotKey, (d) => ({ ...d, text: d.text ? d.text + "\n" + text : text }))`，实现零丢字。

# **第二部分：Rust 后端 API 加固与 `BackendTransport` 双擎路由层（对应 M2 ～ M4）**

## **2.1 `src-tauri/Cargo.toml` 依赖升级（纯 Rust TLS，零 OpenSSL 污染）**

在 `[dependencies]` 中仅新增 `tokio-tungstenite`（复用已有的 `futures-util`、`url`、`tokio`）：

```
tokio-tungstenite = { version = "0.24", default-features = false, features = ["connect", "rustls-tls-webpki-roots"] }
```

## **2.2 `src-tauri/src/config.rs` 与 `bots.rs` 凭据合规补丁**

1. **`config.rs`**：

```
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TransportMode {
    Auto,
    Gateway,
    Api,
    ApiRunsOnly,
    ApiResponsesOnly,
}

// 在 ProfileConfig 中新增：
#[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
pub bot_keys: std::collections::BTreeMap<String, String>,

impl ProfileConfig {
    pub fn transport_mode(&self) -> TransportMode {
        match self.transport.as_deref().map(|s| s.trim().to_ascii_lowercase()).as_deref() {
            Some("gateway") | Some("native_ws") | Some("ws") => TransportMode::Gateway,
            Some("api") => TransportMode::Api,
            Some("runs") => TransportMode::ApiRunsOnly,
            Some("responses") => TransportMode::ApiResponsesOnly,
            _ => TransportMode::Auto,
        }
    }

    pub fn scoped_to_bot(&self, bot_id: Option<&str>) -> Result<ProfileConfig, String> {
        let Some(bot) = crate::bots::secondary_bot_of(bot_id) else {
            return Ok(self.clone());
        };
        let bot = crate::bots::validate_bot_id(bot)?;
        let mut derived = self.clone();
        derived.base_url = with_bot_prefix(&self.base_url, &bot);
        // 铁律 3：仅使用用户在 Dermes config.toml 显式授权的 bot_keys，绝不私自扫描 ~/.hermes 下的 .env
        if let Some(explicit_key) = self.bot_keys.get(&bot).map(|k| k.trim()).filter(|k| !k.is_empty()) {
            derived.api_key = explicit_key.to_string();
        }
        Ok(derived)
    }
}
```

2. **`bots.rs`**：  
   * 删除 `bot_gateway_key_in`（原 `L683-687`），`scoped_profile_for_bot` 直接委托给 `profile.scoped_to_bot(bot_id)`；  
   * 在 `create_local_bot_in` 中：当 `cli.is_some()` 时，若第一次（带 `--no-alias`）和第二次（不带 `--no-alias`）均返回 `Some(Err(e))`，若 `!target_dir.exists()` 或目录为空则清理并返回 `Err(e)`，绝不掩盖 CLI 错误制造半成品目录。

## **2.3 新建双擎路由器 `src-tauri/src/transport.rs`（完整模块架构）**

```
//! 双擎传输路由器：按节点连接配置在 `NativeGatewayTransport` (/api/ws) 与 `ApiServerTransport` (HTTP/SSE) 之间分发。
//!
//! 铁律 4：
//! 1. 用户显式指定 `transport = "gateway"` 或 `"api"` 时，严格锁定单引擎，失败直报，严禁静默跨引擎回退；
//! 2. `transport = "auto"` 时，仅在 `check_health`（或首次冷启动未探测时）做握手级引擎决议并缓存；
//! 3. 任何一轮 `send_message` 一旦选定引擎开始提交，绝不在中途报错时换另一引擎自动重发消息！

use std::collections::HashMap;
use std::sync::Arc;
use tauri::ipc::Channel;
use tokio::sync::Mutex;

use crate::bots::BotsWorkspaceState;
use crate::config::{ProfileConfig, TransportMode};
use crate::hermes::{self, ConnectionStatus, NodeCapabilities, SendMessagePayload, StreamEvent};
use crate::management::{
    self, CronJobItem, LoadedSessionDetail, SessionsPageResult, WorkspaceCatalog,
};
use crate::native_gateway::GatewayPool;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ActiveEngine {
    Gateway,
    Api,
}

impl ActiveEngine {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Gateway => "gateway",
            Self::Api => "api",
        }
    }
}

pub struct TransportRouter {
    pub http_client: reqwest::Client,
    pub gateway_pool: Arc<GatewayPool>,
    resolved_engines: Mutex<HashMap<String, ActiveEngine>>,
    api_capabilities: Mutex<HashMap<String, NodeCapabilities>>,
}

impl TransportRouter {
    pub fn new(http_client: reqwest::Client) -> Self {
        Self {
            http_client,
            gateway_pool: Arc::new(GatewayPool::new()),
            resolved_engines: Mutex::new(HashMap::new()),
            api_capabilities: Mutex::new(HashMap::new()),
        }
    }

    /// 握手期探活并锁定当前节点的活跃传输引擎。
    pub async fn check_health_and_resolve(&self, profile: &ProfileConfig) -> ConnectionStatus {
        match profile.transport_mode() {
            TransportMode::Gateway => {
                let status = self.gateway_pool.check_health(profile).await;
                self.resolved_engines
                    .lock()
                    .await
                    .insert(profile.id.clone(), ActiveEngine::Gateway);
                status
            }
            TransportMode::Api | TransportMode::ApiRunsOnly | TransportMode::ApiResponsesOnly => {
                let mut status = hermes::check_node_health(&self.http_client, profile).await;
                status.active_transport = Some("api".to_string());
                self.api_capabilities
                    .lock()
                    .await
                    .insert(profile.id.clone(), status.capabilities.clone());
                self.resolved_engines
                    .lock()
                    .await
                    .insert(profile.id.clone(), ActiveEngine::Api);
                status
            }
            TransportMode::Auto => {
                // 本机直连（或支持 CLI 票据的 SSH 节点）优先尝试无损 Gateway attach（严禁带 --start）
                if self.gateway_pool.can_attempt_auto(profile) {
                    let gw_status = self.gateway_pool.check_health(profile).await;
                    if gw_status.ok {
                        self.resolved_engines
                            .lock()
                            .await
                            .insert(profile.id.clone(), ActiveEngine::Gateway);
                        return gw_status;
                    }
                }
                // 共享网关未启用或仅暴露 HTTP API Server：在握手阶段平滑落回 ApiServerTransport
                let mut api_status = hermes::check_node_health(&self.http_client, profile).await;
                api_status.active_transport = Some("api".to_string());
                self.api_capabilities
                    .lock()
                    .await
                    .insert(profile.id.clone(), api_status.capabilities.clone());
                self.resolved_engines
                    .lock()
                    .await
                    .insert(profile.id.clone(), ActiveEngine::Api);
                api_status
            }
        }
    }

    pub async fn engine_for(&self, profile: &ProfileConfig) -> ActiveEngine {
        match profile.transport_mode() {
            TransportMode::Gateway => ActiveEngine::Gateway,
            TransportMode::Api | TransportMode::ApiRunsOnly | TransportMode::ApiResponsesOnly => {
                ActiveEngine::Api
            }
            TransportMode::Auto => {
                if let Some(cached) = self.resolved_engines.lock().await.get(&profile.id).copied() {
                    return cached;
                }
                let status = self.check_health_and_resolve(profile).await;
                if status.active_transport.as_deref() == Some("gateway") {
                    ActiveEngine::Gateway
                } else {
                    ActiveEngine::Api
                }
            }
        }
    }

    pub async fn shutdown(&self) {
        self.gateway_pool.close_all().await;
    }
}
```

（在 `TransportRouter` 上继续为 `fetch_catalog`、`list_bots_workspace`、`fetch_sessions_page`、`load_session_detail`、`ensure_bot_chat`、`execute_turn`、`cancel_turn`、`steer_turn`、`respond_approval`、`resolve_unknown_turn`、`compact_session`、`cron_jobs_*` 实现干净的 `match self.engine_for(profile).await` 双分支委派。）

# **第三部分：Rust `NativeGatewayTransport`（`hermes-gateway-v1`）核心协议栈实现（对应 M5 ～ M6）**

新建 `src-tauri/src/native_gateway.rs`，严格按以下工业级并发模型落地：

## **3.1 单次票据签发、强 `profile_id` 校验与无 `Origin` WebSocket 握手**

```
//! Hermes 1.1.1 原生共享网关客户端（WebSocket `/api/ws`，子协议 `hermes-gateway-v1`）。
//!
//! 关键安全与稳定性不变量：
//! 1. 票据单次有效（30s TTL）：每次建连与重连必须重新调用 `mint_ticket`，绝不重放旧票；
//! 2. 严禁带 `--start` / `--recover` 自动拉起后台守护进程（铁律 5）；
//! 3. 强校验 `endpoint.profile_id == expected_profile_id`，防止跨分身串台；
//! 4. WebSocket Upgrade 请求严禁包含 `Origin` 请求头，且必须核验服务端选中了 `"hermes-gateway-v1"`；
//! 5. 除 `"approval"` 外的任何服务端反向 JSON-RPC 请求帧必须立即同步回写 `-32601`（铁律 7）。

use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::process::Command;
use tokio::sync::{mpsc, oneshot, Mutex};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::Message;

use crate::bots::{self, BotSummary, BotsWorkspaceState};
use crate::config::ProfileConfig;
use crate::hermes::{ConnectionStatus, NodeCapabilities, SendMessagePayload, StreamEvent};

const TICKET_TIMEOUT: Duration = Duration::from_secs(6);
const RPC_TIMEOUT: Duration = Duration::from_secs(10);
const PING_INTERVAL: Duration = Duration::from_secs(20);
const IDLE_EVICT_AFTER: Duration = Duration::from_secs(300);

#[derive(Debug, Clone, Deserialize)]
pub struct AttachEndpoint {
    pub profile_id: String,
    #[serde(default)]
    pub instance_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct AttachTicket {
    pub url: String,
    pub protocols: Vec<String>,
    pub endpoint: AttachEndpoint,
}

/// 调用本机 `hermes [-p <bot>] gateway attach --json` 获取 30s 一次性连接票据。
pub async fn mint_local_ticket(
    cli_path: &Path,
    hermes_home: &Path,
    bot_id: Option<&str>,
) -> Result<AttachTicket, String> {
    let expected_bot = bots::secondary_bot_of(bot_id).unwrap_or("default");
    if expected_bot != "default" {
        bots::validate_bot_id(expected_bot)?;
    }

    let mut cmd = Command::new(cli_path);
    if expected_bot != "default" {
        cmd.args(["-p", expected_bot]);
    }
    // 铁律 5：严禁附加 --start 或 --recover
    cmd.args(["gateway", "attach", "--json"])
        .env("HERMES_HOME", hermes_home)
        .kill_on_drop(true);

    let output = tokio::time::timeout(TICKET_TIMEOUT, cmd.output())
        .await
        .map_err(|_| "获取 Hermes 网关票据超时 (6s)".to_string())?
        .map_err(|e| format!("无法执行 hermes gateway attach: {e}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let stdout = String::from_utf8_lossy(&output.stdout);
        let detail = if !stderr.trim().is_empty() { stderr } else { stdout };
        return Err(format!(
            "本机 Hermes 共享网关未就绪 ({}): {}",
            output.status,
            detail.lines().last().unwrap_or("无输出").trim()
        ));
    }

    let ticket: AttachTicket = serde_json::from_slice(&output.stdout)
        .map_err(|e| format!("解析 gateway attach 票据 JSON 失败: {e}"))?;

    // 防串台硬门禁：票据归属的 profile_id 必须与请求的目标分身完全一致
    if ticket.endpoint.profile_id.trim() != expected_bot {
        return Err(format!(
            "网关票据分身归属不匹配：请求 `{expected_bot}`，但票据指向 `{}`",
            ticket.endpoint.profile_id
        ));
    }
    if !ticket.protocols.iter().any(|p| p == "hermes-gateway-v1") {
        return Err("网关票据未宣告 hermes-gateway-v1 协议".to_string());
    }
    Ok(ticket)
}

/// 使用单次票据执行无 Origin 的 WebSocket 握手，并校验选中的子协议。
async fn dial_gateway_ws(
    ticket: &AttachTicket,
) -> Result<
    tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>,
    String,
> {
    let mut request = ticket
        .url
        .as_str()
        .into_client_request()
        .map_err(|e| format!("无效的网关 WebSocket URL `{}`: {e}", ticket.url))?;

    // 显式移除任何可能的 Origin 头，防止触发本地网关 CSWSH 拒绝
    request.headers_mut().remove("Origin");
    request.headers_mut().remove("origin");

    let proto_header = ticket.protocols.join(", ");
    let header_val = HeaderValue::from_str(&proto_header)
        .map_err(|e| format!("无效的子协议票据头: {e}"))?;
    request
        .headers_mut()
        .insert("Sec-WebSocket-Protocol", header_val);

    let (ws_stream, response) = tokio::time::timeout(
        Duration::from_secs(5),
        tokio_tungstenite::connect_async(request),
    )
    .await
    .map_err(|_| "连接 Hermes 网关 WebSocket 超时 (5s)".to_string())?
    .map_err(|e| format!("Hermes 网关 WebSocket 握手失败: {e}"))?;

    let negotiated = response
        .headers()
        .get("Sec-WebSocket-Protocol")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if negotiated != "hermes-gateway-v1" {
        return Err(format!(
            "网关未协商 hermes-gateway-v1 子协议（返回: `{negotiated}`）"
        ));
    }

    Ok(ws_stream)
}
```

## **3.2 `GatewayConnection` 双向 JSON-RPC Actor 与反向 `-32601` 秒拒机制**

每条 `(profile_id, bot_id)` 连接由一个独立的 `GatewayConnection` 托管：

```
#[derive(Debug, Clone)]
pub struct RpcError {
    pub code: i64,
    pub message: String,
    pub data: Option<Value>,
}

pub struct GatewayConnection {
    next_id: AtomicU64,
    outbound_tx: mpsc::UnboundedSender<Message>,
    pending_calls: Arc<Mutex<HashMap<u64, oneshot::Sender<Result<Value, RpcError>>>>>,
    /// 按 session_id（及通配活跃监听）分发服务端推送的事件与反向审批请求
    turn_listeners: Arc<Mutex<HashMap<String, mpsc::UnboundedSender<Value>>>>,
    /// 挂起中的服务端反向审批请求：approval_id -> 原始 JSON-RPC request `id` (可能是字符串如 "srq-1" 或数字)
    pending_approval_rpc_ids: Arc<Mutex<HashMap<String, Value>>>,
    pub runtime_meta: Value,
    last_used: Mutex<Instant>,
    alive: Arc< std::sync::atomic::AtomicBool >,
}
```

**Reader 循环的核心三路分发逻辑（必须一字不漏遵守）**：

```
// 在 tokio::spawn 的 WebSocket 读取协程中：
while let Some(frame_res) = ws_reader.next().await {
    let Ok(msg) = frame_res else { break; };
    let Message::Text(text) = msg else {
        if matches!(msg, Message::Close(_)) { break; }
        continue;
    };
    let Ok(parsed) = serde_json::from_str::<Value>(&text) else { continue; };

    let has_id = parsed.get("id").is_some_and(|id| !id.is_null());
    let method = parsed.get("method").and_then(Value::as_str);

    match (has_id, method) {
        // 分支 1：本地发起的 RPC 调用的返回帧（有 id，无 method）
        (true, None) => {
            if let Some(req_id) = parsed["id"].as_u64() {
                if let Some(tx) = pending_calls.lock().await.remove(&req_id) {
                    if let Some(err_obj) = parsed.get("error").filter(|e| !e.is_null()) {
                        let _ = tx.send(Err(RpcError {
                            code: err_obj["code"].as_i64().unwrap_or(-32000),
                            message: err_obj["message"].as_str().unwrap_or("RPC 错误").to_string(),
                            data: err_obj.get("data").cloned(),
                        }));
                    } else {
                        let _ = tx.send(Ok(parsed.get("result").cloned().unwrap_or(Value::Null)));
                    }
                }
            }
        }

        // 分支 2：服务端反向发给客户端的 JSON-RPC 请求帧（同时有 id 和 method）
        (true, Some(m)) => {
            let raw_rpc_id = parsed["id"].clone();
            if m == "approval" || m == "approval.request" {
                let params = parsed.get("params").unwrap_or(&parsed);
                let approval_id = params["approval_id"]
                    .as_str()
                    .or_else(|| params["request_id"].as_str())
                    .or_else(|| raw_rpc_id.as_str())
                    .unwrap_or("approval_pending")
                    .to_string();
                pending_approval_rpc_ids
                    .lock()
                    .await
                    .insert(approval_id.clone(), raw_rpc_id);

                // 转发给对应 session_id 的活跃流监听器以向前端渲染 ApprovalBanner
                dispatch_to_session_listener(&turn_listeners, params, &parsed).await;
            } else {
                // 铁律 7：任何未实现的桌面私有反向 RPC 必须立即秒回 -32601，严禁静默忽略导致服务端协程死锁！
                let reject = json!({
                    "jsonrpc": "2.0",
                    "id": raw_rpc_id,
                    "error": {
                        "code": -32601,
                        "message": format!("Method `{m}` is not supported by Dermes")
                    }
                });
                let _ = outbound_tx.send(Message::Text(reject.to_string().into()));
            }
        }

        // 分支 3：服务端单向事件通知帧（无 id，有 method 或 event/type）
        (false, _) => {
            let params = parsed.get("params").unwrap_or(&parsed);
            dispatch_to_session_listener(&turn_listeners, params, &parsed).await;
        }
    }
}
alive.store(false, std::sync::atomic::Ordering::SeqCst);
// 连接断开时唤醒所有挂起的 pending_calls 并关闭 turn_listeners，杜绝前端永久转圈！
```

## **3.3 原生网关核心业务流与 `ActiveGatewayTurn` 映射规则**

1. **握手后能力协商（`connect_and_handshake`）**：  
   * 建连后立刻调 `call("runtime.describe", json!({}))` 存入 `runtime_meta`；  
   * 若 `runtime_meta` 支持或网关不拒绝，发送 `call("client.hello", json!({ "client": { "name": "dermes", "version": "0.5.0" } }))`（若返回 `-32601` 静默忽略）；  
   * 启动后台心跳任务：每 20 秒调用 `call("gateway.ping", json!({}))`。  
2. **原地续聊与新建对话（`execute_gateway_turn`）**：  
   * **步骤 A（确定或挂载 `session_id`）**：  
     * 若 `payload.session_id` 非空（包括此前从 `DESK`、`TUI`、`CLI` 发现的历史会话或已绑定的永久 `"Bot Chat"`）：调用 `session.resume`（`json!({ "session_id": sid })`）。  
       * 检查 `resume_res["pending_submissions"]`：若存在 `status == "unknown"` 的挂起项，不强行提交新消息，直接发出结构化错误提示前端渲染 `UnknownTurnRecoveryBar`！  
     * 若无 `session_id`：检查 `runtime_meta` 中 `session_create.parameters` 是否包含 `"client"`，调用 `session.create`：

```
let mut create_params = json!({ "source": "tui" });
if supports_client_param(&conn.runtime_meta) {
    create_params["client"] = json!({ "name": "dermes", "version": "0.5.0" });
}
```

       若为本地分支首轮补种（`!payload.conversation_history.is_empty()`），可通过 `session.foreign.import` 或将精简历史摘要拼入首轮上下文，随后拿到正式 `session_id`。

     

   * **步骤 B（注册事件监听通道并发射 `StreamEvent::Started`）**：  
     * 在发起 `prompt.submit` **之前**先把 `session_id` 订阅进 `conn.turn_listeners`，确保不会漏掉极快返回的首个增量帧！  
   * **步骤 C（图片附件上传与 `prompt.submit`）**：  
     * 若 `payload.images` 非空：对每张 `data:image/<ext>;base64,<b64>` 调用 `image.attach_bytes`（或按 M0 核实的 `runtime.describe` 附件方法）换取服务端附件引用；  
     * 组装并调用 `prompt.submit`（携带 `session_id`、`text`、附件列表、可选 `model` / `provider` / `reasoning_effort` 及工作目录上下文）；  
     * 从返回结果提取 **`admission_id`**（`res["admission_id"]` 或 `res["id"]`），立刻写入 `ActiveStreamEntry` 的 `gateway_handle` 槽位（供 `Esc` 取消使用）！  
   * **步骤 D（取消、插话、审批与原生 `/compact`）**：  
     * **按 `Esc` 取消**：调用 `conn.call("prompt.cancel", json!({ "session_id": sid, "admission_id": admission_id }))`（若返回 `-32601` 则回退调 `session.interrupt` `json!({ "session_id": sid })`）；  
     * **运行中插话**：调用 `conn.call("session.steer", json!({ "session_id": sid, "text": text }))`（若提示仍在排队中则调 `prompt.steer_queued`）；  
     * **回答审批**：优先检查 `conn.pending_approval_rpc_ids.lock().await.remove(approval_id)`——若存在反向请求 `raw_id`，直接向 WS 发送 `{"jsonrpc": "2.0", "id": raw_id, "result": {"choice": choice}}`；同时若服务端要求显式方法则调用 `approval.respond`；  
     * **原生 `/compact`**：新增 Tauri Command `compact_bot_session(session_id: String, bot_id: Option<String>)`，在 Gateway 模式下直接调用 `conn.call("slash.exec", json!({ "session_id": session_id, "command": "/compact" }))`，把服务端返回的压缩摘要作为系统轻提示反馈给用户！

# **第四部分：自动化测试矩阵要求（每个模块必补测试清单）**

1. **`src/lib/navigation.test.mjs`（前端必测）**：  
   * 覆盖 `@A` 展开二级栏 → 点主顶栏 `+` / `⌘N` / `⌘K 新建` → `inspectedBotId === null`、`shouldShowSecondaryBotPane === false`、`resolveActualTargetBotId === "default"`、`draftSlotKey` 切至 `new:<p>:default` 且原 `@A` 草稿完好保留；  
   * 覆盖 `@A` 二级栏内点「新建分身会话」→ `draftTargetBotId === "A"`，首发归属 `@A` 且不覆盖 `botchat:<p>:A`；  
   * 覆盖手动收起二级栏后，`⌘K` 跳转会话或后台刷新均不强行重开二级栏；  
   * 覆盖 `< 860px` 窄窗 `primary -> secondary -> chat` 前进与 `NARROW_BACK` 逐级返回。  
2. **`src/lib/apiErrors.test.mjs`（前端必测）**：  
   * 断言 `409 permission_denied`、`409 unknown_execution`、`409 admission_conflict`、`409 run_not_accepting_steer`、`401`（次级分身 vs 默认节点）各自精确归类，绝不混淆；  
   * 断言 `prepareReadonlyContinuation` 在 25 轮长对话下的 20 轮截断计数、`botId` 继承与原会话不可变性。  
3. **`src-tauri/src/native_gateway.rs` 内置 `mod tests`（Rust 异步 Mock WS 必测）**：  
   * **单次票据与防串台测试**：Mock 脚本返回错误 `profile_id` 时立即拦截报错；断线重连时必须重新执行脚本换取第 2 张新票据；  
   * **无 `Origin` 与子协议校验测试**：Mock WS 服务端断言收到的握手请求 `headers.get("Origin").is_none()` 且 `Sec-WebSocket-Protocol` 含票据；  
   * **未知反向 RPC 秒拒测试**：Mock WS 服务端在流中途发 `{"jsonrpc":"2.0","id":"srv-9","method":"display.open","params":{}}`，断言客户端在 100ms 内回写 `code == -32601` 且后续文本流正常完成不卡死；  
   * **端到端流、审批、取消与 `unknown` 解锁测试**：完整模拟 `session.resume`（含 `unknown` 挂起项 → `prompt.resolve_unknown`）→ `prompt.submit` → 反向 `approval` 放行 → `Esc` 携带 `admission_id` 取消。

# **第五部分：直接复制给 `GPT-6.3 Astra` 的分阶段执行提示词**

将三份文档导出保存至仓库 `docs/09-V05-DESIGN.md`、`docs/10-V05-PLAN.md`、`docs/11-V05-IMPLEMENTATION.md` 后，分两次对话（或两个阶段指令）发给 gpt-6.3-astra 执行：

## **启动指令一（执行 M0 \+ Phase 1：交付 `v0.4.1` 稳定封板）**

请完整阅读 `docs/09-V05-DESIGN.md`、`docs/10-V05-PLAN.md` 与 `docs/11-V05-IMPLEMENTATION.md`，无条件遵守《09》第 2 节的 10 条架构与防越界铁律（特别注意：一级栏不加标题与图钉、全局保持唯一 `<Composer>` 实例不卸载、主界面顶栏不加任何协议开关、移除 bots.rs 私读 .hermes 下 .env 的逻辑）。本轮请按顺序执行 **Milestone 0 → Milestone 1 → Milestone 2 → Milestone 3**（先只读核对 Git 基线与本机 Hermes 1.1.1 `tui_gateway` 协议字段并输出简短核对摘要，随后完成 `v0.4.1` 全部前端正交导航状态机、多槽位草稿隔离、`< 860px` 窄窗互斥栈、分身 `401` 熔断与通用分页、`409` 五分类与只读续聊确认、插话防丢稿、多提供商模型路由及 SSE 半程断流尾部补齐）。每完成一个 Milestone，必须同步补齐单测并依次跑通 `(cd src-tauri && cargo check --all-targets && cargo test)`、`npm test`、`npx tsc --noEmit && npm run build` 四道门禁，0 Error 后创建原子 Commit。完成 M3 封板后停下向我汇报。

## **启动指令二（在 M3 通过后发送，执行 Phase 2 & 3：交付 `v0.5.0` 双擎 Gateway 终版）**

`v0.4.1` 基线已确认通过。现在请基于 M0 核实的本机 Hermes 1.1.1 真实协议字段，继续严格按《10-V05-PLAN.md》与《11-V05-IMPLEMENTATION.md》串行执