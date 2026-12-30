export interface ProfilePublic {
  provider?: string | null;
  reasoningEffort?: string | null;
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  hasSshTunnel: boolean;
  hasApiKey?: boolean;
  transportMode?: "auto" | "gateway" | "api" | "runs" | "responses";
  workspaceSshTarget?: string;
  /** 只在密钥存放于 macOS 钥匙串时出现 */
  keychain?: {
    /** unread：不是当前节点，本次运行还没有读过 */
    status: "ready" | "unread" | "denied" | "missing";
    missingBots: string[];
    plaintextInFile: boolean;
  };
}

export interface BootstrapState {
  profiles: ProfilePublic[];
  activeProfileId: string;
  configPath: string;
  systemLocale?: string | null;
}

export interface NodeCapabilities {
  supportsRuns: boolean;
  supportsApprovals: boolean;
  supportsSteer: boolean;
  supportsSessionsApi: boolean;
  supportsJobsApi: boolean;
}

export interface ConnectionStatus {
  readonly activeTransport?: "gateway" | "api";
  ok: boolean;
  latencyMs: number | null;
  activeModel: string;
  error: string | null;
  capabilities?: NodeCapabilities;
}

/**
 * 节点上的一位专家分身（Hermes Profile）。`id` 是代号，同时也是 `/p/<id>/` 路由里的那一段；
 * `default` 是主分身。
 */
export interface BotSummary {
  provider?: string | null;
  reasoningEffort?: string | null;
  id: string;
  name: string;
  description: string;
  model?: string | null;
  isDefault: boolean;
  hasSoul: boolean;
  busy: boolean;
}

export interface BotsWorkspaceState {
  canonicalSessions?: Record<string, string>;
  bots: BotSummary[];
  /** 当前节点是不是本机直连的网关：只有这种节点能在这里建分身、改 SOUL.md */
  isLocalGateway: boolean;
  /** 网关有没有在按 `/p/<分身>/` 路由各分身 */
  multiplexEnabled: boolean;
  unauthorizedBot?: string;
}

export interface CreateBotInput {
  provider?: string | null;
  reasoningEffort?: string | null;
  id: string;
  name: string;
  description: string;
  model: string | null;
  soul: string;
}

export interface UpdateBotInput {
  provider?: string | null;
  reasoningEffort?: string | null;
  id: string;
  name: string;
  description: string;
  model?: string | null;
  soul: string;
}

export interface SkillSummary {
  name: string;
  description: string;
  category: string;
}

export interface WorkspacePathCandidate {
  relativePath: string;
  isDir: boolean;
}

export interface MentionCandidate {
  kind: "bot" | "skill" | "diff" | "file";
  isDir?: boolean;
  name: string;
  label: string;
  description: string;
  accentHex?: string;
}

export interface ModelOption {
  supportsReasoning?: boolean;
  reasoningEfforts?: string[];
  id: string;
  label: string;
  provider?: string | null;
}

export type ModelOverride = ModelOption | string;

export interface RemoteSessionSummary {
  archived?: boolean;
  id: string;
  title: string;
  source: string;
  model?: string | null;
  messageCount: number;
  updatedAtMs: number;
}

export interface MessageDisplay {
  presentation?: "notice" | "user";
  displayKind?: string;
  notificationCategory?: "diagnostic" | "result";
  producer?: string;
  remoteRowId?: string;
}

export interface RemoteMessageItem extends MessageDisplay {
  steer?: boolean;
  id: string;
  role: string;
  content: string;
  createdAtMs: number;
}

export interface WorkspaceCatalog {
  runtimeModel?: string;
  runtimeProvider?: string;
  skills: SkillSummary[];
  models: ModelOption[];
  remoteSessions: RemoteSessionSummary[];
}

export interface InboxItem {
  sessionId: string;
  executionId?: string | null;
  jobId: string;
  deliveredAt: number;
  unread: boolean;
  running: boolean;
}

export interface CronJobItem {
  state?: string;
  enabled?: boolean;
  lastStatus?: string | null;
  lastError?: string | null;
  lastDeliveryError?: string | null;
  lastFireError?: string | null;
  nextRunAt?: string | null;
  deliver?: string | null;
  timezone?: string | null;
  id: string;
  name: string;
  schedule: string;
  prompt: string;
  paused: boolean;
  lastRunAt?: string | null;
  /**
   * 这条任务存在哪个分身的任务表里（合并各分身的列表时由前端记下）。
   * 暂停、恢复、删除要回到同一个分身下去做。
   */
  botId?: string | null;
}

export interface ComposerAttachment {
  id: string;
  kind: "image" | "text" | "pasted";
  lineCount?: number;
  byteLength?: number;
  name: string;
  dataUrl?: string;
  textContent?: string;
}

export interface PausedUnknown {
  sessionId: string;
  admissionId: string;
  executionGeneration: number;
  text?: string;
  detectedAtMs?: number;
}

export interface ApprovalJob {
  index: number;
  name: string;
  summary: string;
}

export interface ApprovalAck {
  alreadyResolved?: boolean;
}

export interface CancelAck {
  localOnly?: boolean;
}

export interface LoadedSessionDetail {
  noTools?: boolean;
  messages: RemoteMessageItem[];
  sessionId?: string | null;
  pausedUnknown?: PausedUnknown | null;
  approvals?: RecoveredApproval[];
  clarifies?: RecoveredClarify[];
  readOnly?: boolean | null;
  model?: string | null;
  provider?: string | null;
}

export type RecoveredApproval = Omit<PendingApproval, "runId"> & { executionGeneration: number };

export interface PendingApproval {
  choices?: string[];
  jobs?: ApprovalJob[];
  jobsUnsupported?: boolean;
  requestId?: string;
  runId: string;
  approvalId: string;
  toolName: string;
  commandPreview: string;
  detail: string;
  resolvedChoice?: string;
  sending?: boolean;
  grantThreadId?: string;
  grantSessionId?: string | null;
}

export interface PendingClarify {
  requestId?: string;
  runId: string;
  promptId: string;
  question: string;
  choices?: string[];
  multiSelect?: boolean;
  resolved?: boolean;
  sending?: boolean;
}

export type RecoveredClarify = Omit<PendingClarify, "runId"> & { executionGeneration: number };

export interface TokenUsage {
  sessionTotal?: boolean;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export type Activity = { name: "compact" | "memory" | "skill_manage"; running: boolean; failed: boolean };

export interface SubagentItem {
  key: string;
  subagentId: string | null;
  title: string;
  model: string | null;
  activeTool: string | null;
  status: keyof typeof import("./lib/subagents").statusLabel;
  summary: string | null;
  durationMs: number | null;
  depth: number;
  verified: boolean;
  acceptingSteer: boolean;
  missedSteer: boolean;
}

export type StreamEvent =
  | { type: "subagent_updated"; subagent: SubagentItem }
  | { type: "paused_unknown"; admission: PausedUnknown }
  | ({ type: "activity" } & Activity)
  | { type: "queue_state"; queued: boolean }
  | { type: "workspace_resolved"; labels: string[]; notice?: string | null }
  | { type: "pending_steer"; text: string }
  | { type: "thinking_status"; text: string }
  | { type: "tool_generating"; name: string }
  | { type: "text_replace"; content: string }
  | {
      type: "started";
      responseId: string;
      runId?: string | null;
      sessionId?: string | null;
      supportsSteer?: boolean;
    }
  | { type: "reasoning_delta"; delta: string; summaryOnly?: boolean }
  | { type: "text_delta"; delta: string }
  | {
      type: "tool_call_started";
      callId: string;
      name: string;
      arguments: string;
    }
  | { type: "tool_call_args_delta"; callId: string; delta: string }
  | { type: "tool_call_finished"; callId: string; output: string; isError?: boolean }
  | {
      type: "approval_requested";
      choices?: string[];
      jobs?: ApprovalJob[];
      jobsUnsupported?: boolean;
      runId: string;
      approvalId: string;
      toolName: string;
      commandPreview: string;
      detail: string;
    }
  | { type: "approval_resolved"; approvalId: string; choice: string }
  | {
      type: "clarify_requested";
      runId: string;
      promptId: string;
      question: string;
      choices?: string[];
      multiSelect?: boolean;
    }
  | { type: "clarify_resolved"; promptId: string; status: string }
  | {
      type: "usage" | "session_usage";
      inputTokens: number;
      outputTokens: number;
      totalTokens: number;
    }
  | {
      type: "completed";
      responseId: string;
      runId?: string | null;
      /** Runs 模式下任务排队时要到收尾才拿得到的会话 id */
      sessionId?: string | null;
      incomplete: boolean;
      /** 在 CLI 或别处被取消的任务：这一轮没答完 */
      cancelled?: boolean;
      warning?: string;
      unsaved?: boolean;
    }
  | { type: "error"; message: string; status?: number | null; code?: string | null };

export interface ToolCallItem {
  unconfirmed?: boolean;
  isError?: boolean;
  callId: string;
  name: string;
  arguments: string;
  output?: string;
  status: "running" | "done";
}

export interface Addition {
  id: string;
  text: string;
  status: "pending" | "accepted" | "failed" | "undelivered";
  error?: string;
  anchor?: { offset: number; prefixHash: number };
}

export interface ChatMessage extends MessageDisplay {
  thinkingHeadline?: string | null;
  thinkingStartedAtMs?: number;
  thinkingSegmentStartMs?: number;
  thinkingDurationMs?: number;
  isThinking?: boolean;
  thinkingStatus?: string | null;
  generatingTool?: string | null;
  id: string;
  role: "user" | "assistant";
  content: string;
  implicitPrompt?: import("./lib/structuredFeedback").ImplicitPromptKind;
  /** 多专家圆桌里，这条回答出自哪位专家分身 */
  authorBotId?: string;
  authorBotName?: string;
  images?: string[];
  attachedFiles?: string[];
  feedback?: import("./lib/structuredFeedback").FeedbackCounts;
  contextRefs?: string[];
  pastedSnippets?: import("./lib/pastedSnippets").PastedSnippetMeta[];
  steer?: boolean;
  steeredNotes?: string[];
  additions?: Addition[];
  queued?: boolean;
  activities?: Activity[];
  reasoning?: string;
  toolCalls?: ToolCallItem[];
  subagents?: SubagentItem[];
  pendingApproval?: PendingApproval;
  /** 同一轮并发到达、排在队首之后的待决审批队列 */
  approvalQueue?: PendingApproval[];
  /** 同一轮里已经处理完的审批，按先后排列。单轮多次审批时每一条都留在这里 */
  approvalHistory?: PendingApproval[];
  pendingClarify?: PendingClarify;
  clarifyQueue?: PendingClarify[];
  unsavedWarning?: string;
  usage?: TokenUsage;
  responseId?: string;
  runId?: string;
  status: "streaming" | "done" | "incomplete" | "error" | "cancelled";
  errorMessage?: string;
  createdAt: number;
}

export interface ChatThread {
  branchGroupId?: string;
  branchViewedAt?: number;
  noTools?: boolean;
  pausedUnknown?: PausedUnknown | null;
  recoveredApprovals?: RecoveredApproval[];
  recoveredClarifies?: RecoveredClarify[];
  sessionProvider?: string | null;
  readOnly?: boolean;
  sessionModel?: string | null;
  archived?: boolean;
  id: string;
  title: string;
  profileId: string;
  /** 这段对话发给哪个专家分身（缺省为 "default"）。`profileId` 指的是机器连接，两者不是一回事 */
  botId?: string;
  /** 该分身唯一的置顶永久对话（Canonical "Bot Chat"） */
  isCanonicalBotChat?: boolean;
  /** 多专家圆桌：参与讨论的 2 到 4 位分身 */
  participantBotIds?: string[];
  /** 圆桌讨论中每位发言人对应的原生会话 id（按 botId 索引） */
  speakerSessionIds?: Record<string, string>;
  sessionKey: string;
  remoteSessionId?: string | null;
  /**
   * 本地派生出来的分支，第一轮发言要带上分支点之前的历史。
   * 服务端没接住这一轮之前一直是 true，任何一轮答完就关掉
   */
  seedHistoryOnce?: boolean;
  source?: string;
  workingDir?: string | null;
  modelOverride?: ModelOverride | null;
  lastResponseId: string | null;
  messages: ChatMessage[];
  updatedAt: number;
}

export interface SessionsPageResult {
  status: "ok" | "unauthorized" | "unrouted" | "unsupported" | "error";
  sessions: RemoteSessionSummary[];
  hasMore: boolean;
  nextOffset: number;
  nextCursor?: string;
  canonicalSessionId?: string;
  error?: string | null;
}

export type SkillSourceKind = "bundled" | "hub" | "custom" | "external" | "remote" | "unknown";

export interface ManagedSkillItem {
  name: string;
  description: string;
  category: string;
  tags: string[];
  toggleBlock?: string | null;
  revision?: string;
  enabled: boolean;
  readOnly?: boolean;
  sourceKind: SkillSourceKind;
  /** 本机可定位时的相对路径，如 "devops/github/SKILL.md" */
  relativePath?: string | null;
  /** 是否包含 references/、templates/ 或 scripts/ 等附属资源目录 */
  hasSupportFiles?: boolean;
}

export interface SkillsWorkspaceState {
  botId: string;
  skills: ManagedSkillItem[];
  /** 当前分身是否开启了 .no-bundled-skills 净空标记 */
  bundledOptedOut: boolean;
  /** 能力裁剪位（前端据此诚实隐藏不支持的写按钮，严守铁律 S5） */
  warning?: string;
  canToggle: boolean;
  canEditFiles: boolean;
  canCliInstall: boolean;
  canRevealInFinder: boolean;
}

export interface SaveSkillMarkdownInput {
  original?: string;
  /** 新建时传期望的分类与技能代号；编辑已有技能时传原 relativePath */
  category: string;
  name: string;
  relativePath?: string | null;
  content: string;
}

export interface InstallSkillResult {
  installedName?: string | null;
  warning?: string;
}

export interface ProjectSkillsProbe {
  workingDir: string;
  root: string;
  skillNames: string[];
  needsTrust: boolean;
}
