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

export interface NodeCapabilities {
  supportsRuns: boolean;
  supportsApprovals: boolean;
  supportsSteer: boolean;
  supportsSessionsApi: boolean;
  supportsJobsApi: boolean;
}

export interface ConnectionStatus {
  ok: boolean;
  latencyMs: number | null;
  activeModel: string;
  error: string | null;
  capabilities?: NodeCapabilities;
}

export interface SkillSummary {
  name: string;
  description: string;
  category: string;
}

export interface ModelOption {
  id: string;
  label: string;
  provider?: string | null;
}

export interface RemoteSessionSummary {
  id: string;
  title: string;
  source: string;
  model?: string | null;
  messageCount: number;
  updatedAtMs: number;
}

export interface RemoteMessageItem {
  id: string;
  role: string;
  content: string;
  createdAtMs: number;
}

export interface WorkspaceCatalog {
  skills: SkillSummary[];
  models: ModelOption[];
  remoteSessions: RemoteSessionSummary[];
}

export interface CronJobItem {
  id: string;
  name: string;
  schedule: string;
  prompt: string;
  paused: boolean;
  lastRunAt?: string | null;
}

export interface ComposerAttachment {
  id: string;
  kind: "image" | "text";
  name: string;
  dataUrl?: string;
  textContent?: string;
}

export interface PendingApproval {
  runId: string;
  approvalId: string;
  toolName: string;
  commandPreview: string;
  detail: string;
  resolvedChoice?: string;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export type StreamEvent =
  | {
      type: "started";
      responseId: string;
      runId?: string | null;
      sessionId?: string | null;
    }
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
  | {
      type: "approval_requested";
      runId: string;
      approvalId: string;
      toolName: string;
      commandPreview: string;
      detail: string;
    }
  | { type: "approval_resolved"; approvalId: string; choice: string }
  | {
      type: "usage";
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
    }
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
  images?: string[];
  attachedFiles?: string[];
  steeredNotes?: string[];
  reasoning?: string;
  toolCalls?: ToolCallItem[];
  pendingApproval?: PendingApproval;
  /** 同一轮里已经处理完的审批，按先后排列。单轮多次审批时每一条都留在这里 */
  approvalHistory?: PendingApproval[];
  usage?: TokenUsage;
  responseId?: string;
  runId?: string;
  status: "streaming" | "done" | "incomplete" | "error" | "cancelled";
  errorMessage?: string;
  createdAt: number;
}

export interface ChatThread {
  id: string;
  title: string;
  profileId: string;
  sessionKey: string;
  remoteSessionId?: string | null;
  /**
   * 本地派生出来的分支，第一轮发言要带上分支点之前的历史。
   * 服务端没接住这一轮之前一直是 true，任何一轮答完就关掉
   */
  seedHistoryOnce?: boolean;
  source?: string;
  workingDir?: string | null;
  modelOverride?: string | null;
  lastResponseId: string | null;
  messages: ChatMessage[];
  updatedAt: number;
}
