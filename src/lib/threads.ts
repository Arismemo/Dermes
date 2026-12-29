import type { ChatMessage, ChatThread, ModelOption, PendingApproval } from "../types.ts";

/** 会话键的前缀：同一对话的各轮在服务端归到同一个会话名下 */
const SESSION_KEY_PREFIX = "dermes-";

// Changing the UI language must not change the instruction sent to Hermes.
export const CONTINUE_PROMPT = "继续完成上一步数没有做完的部分，从中断的地方接着做";

/** 带给服务端的历史里的一轮 */
export interface HistoryTurn {
  role: "user" | "assistant";
  content: string;
}

export type ApprovalChoice = "once" | "session" | "always" | "deny";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function sessionKeyOf(threadId: string): string {
  return `${SESSION_KEY_PREFIX}${threadId}`;
}

/** 旧字符串没有锁定提供商。同名时不猜测，保持原有的模型路由。 */
export function normalizeModelOverride(raw: unknown, models: ModelOption[] = []): ModelOption | null {
  const item = typeof raw === "string" ? { id: raw } : raw as Partial<ModelOption> | null;
  if (typeof item?.id !== "string" || !item.id.trim()) return null;
  const id = item.id.trim();
  const provider = typeof item.provider === "string" ? item.provider.trim() || null : null;
  const matches = models.filter(m => m.id === id && (!provider || m.provider === provider));
  const label = typeof item.label === "string" && item.label.trim() ? item.label.trim()
    : matches.length === 1 ? matches[0].label : id;
  return { id, provider, label };
}

export function knownReadOnly(source?: string, archived?: boolean) {
  const origin = typeof source === "string" ? source.trim().toLowerCase() : "";
  return Boolean(archived || (origin && !["api_server", "api", "bot_room"].includes(origin)));
}

/**
 * 最后一条真正完成的回答的响应 id。只有 completed 事件才会把它写进消息；
 * 中途取消或出错的那一轮在服务端没有落库，拿它的 id 续聊会报 400/404。
 */
export function lastCommittedResponseId(messages: ChatMessage[]): string | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (
      message.role === "assistant" &&
      (message.status === "done" || message.status === "incomplete") &&
      message.responseId
    ) {
      return message.responseId;
    }
  }
  return null;
}

/**
 * 上次异常退出时正在生成的消息会带着 streaming 状态留在磁盘上，重新打开后永远转圈。
 * 启动时统一收尾：流式中的消息标记为已中断，仍在运行的工具标记为完成，
 * 没等到答复的审批卡片收起，再把 lastResponseId 修到最后一条真正完成的回答上。
 * 结构不对的条目直接丢掉。
 */
export function sanitizeStoredThreads(raw: unknown): ChatThread[] {
  if (!Array.isArray(raw)) return [];
  const result: ChatThread[] = [];
  for (const item of raw as unknown[]) {
    if (!isRecord(item) || typeof item.id !== "string" || !Array.isArray(item.messages)) {
      continue;
    }
    const messages: ChatMessage[] = [];
    for (const rawMessage of item.messages as unknown[]) {
      if (!isRecord(rawMessage)) continue;
      const message = rawMessage as unknown as ChatMessage;
      messages.push({
        ...message,
        ...(message.pastedSnippets && { pastedSnippets: Array.isArray(message.pastedSnippets)
          ? message.pastedSnippets.filter(s => s && typeof s.id === "string" && typeof s.content === "string"
            && typeof s.preview === "string" && Number.isSafeInteger(s.lineCount)).slice(0, 8) : undefined }),
        activities: undefined,
        ...(message.subagents && { subagents: Array.isArray(message.subagents)
          ? message.subagents.filter(row => row && typeof row.key === "string" && typeof row.title === "string")
            .map(row => ({ ...row, verified: false, acceptingSteer: false }))
          : undefined }),
        status: message.status === "streaming" ? "cancelled" : message.status,
        ...(Array.isArray(message.steeredNotes) && !message.additions && {
          additions: message.steeredNotes.map((text, i) => ({ id: "legacy-" + i, text, status: "accepted" as const })),
          steeredNotes: undefined,
        }),
        ...(Array.isArray(message.additions) && { additions: message.additions.map(a =>
          a.status === "pending" ? { ...a, status: "failed" as const, error: "上次关闭时未确认送达" } : a) }),
        toolCalls: Array.isArray(message.toolCalls)
          ? message.toolCalls.map((call) =>
              call && typeof call === "object"
                ? call.status === "running"
                  ? { ...call, status: "done" as const, unconfirmed: true }
                  : call
                : call
            )
          : message.toolCalls,
        pendingApproval:
          message.pendingApproval && !message.pendingApproval.resolvedChoice
            ? { ...message.pendingApproval, resolvedChoice: "aborted" }
            : message.pendingApproval,
      });
    }
    const stored = item as unknown as ChatThread;
    result.push({
      ...stored,
      ...(stored.remoteSessionId && knownReadOnly(stored.source, stored.archived)
        ? { readOnly: true } : {}),
      sessionKey:
        typeof item.sessionKey === "string" && item.sessionKey
          ? item.sessionKey
          : sessionKeyOf(item.id),
      lastResponseId: lastCommittedResponseId(messages),
      messages,
    });
  }
  return result;
}

/**
 * 一段对话里值得带给服务端的轮次：用户说过的话，和已经答完的回答。
 * 半截的、出错的那一轮不算。
 */
export function historyTurnsOf(messages: ChatMessage[]): HistoryTurn[] {
  const turns: HistoryTurn[] = [];
  for (const message of messages) {
    if (!message.content.trim()) continue;
    if (message.role === "user") {
      // 附件正文没有跟过来，至少让模型知道当时带过哪些文件
      const note =
        message.attachedFiles && message.attachedFiles.length > 0
          ? `\n（这条消息附带了文件：${message.attachedFiles.join("、")}，内容没有带过来）`
          : "";
      turns.push({ role: "user", content: message.content + note });
    } else if (message.status === "done" || message.status === "incomplete") {
      turns.push({ role: "assistant", content: message.content });
    }
  }
  return turns;
}

/** 该会话是否已经在服务端成功跑完过至少一轮（含 Runs 模式的 runId 或 Responses 模式的 responseId） */
export function hasCommittedServerTurn(thread: ChatThread): boolean {
  if (thread.remoteSessionId || thread.lastResponseId) return true;
  return thread.messages.some(
    (m) =>
      m.role === "assistant" &&
      (m.status === "done" || m.status === "incomplete") &&
      Boolean(m.runId || m.responseId)
  );
}

/**
 * 仅在以下两种情况才随请求附带 conversation_history：
 * 1. 本地派生分支后的第一轮发言（thread.seedHistoryOnce === true）；
 * 2. 新对话此前所有尝试均在中途报错/取消，服务端从未成功落库过任何一轮（!hasCommittedServerTurn(thread)）。
 * 严禁在已成功建立服务端会话的后续轮次重复发送 conversation_history，否则会覆盖服务端隐藏的工具上下文！
 */
export function needsHistorySeed(thread: ChatThread): boolean {
  if (thread.seedHistoryOnce) {
    return historyTurnsOf(thread.messages).length > 0;
  }
  if (thread.seedHistoryOnce === false || hasCommittedServerTurn(thread)) return false;
  return historyTurnsOf(thread.messages).length > 0;
}

/**
 * 以 `messageId` 这条消息为终点复制出一个新对话。
 * 分支点正好是对话末尾时，续接方式和原对话保持一致；
 * 从中间派生时不能再接原对话后面的内容：响应链断在分支点上，
 * 原对话挂在服务端会话上的，连会话 id 也不带，交给历史补种。
 */
export function forkThreadAt(
  thread: ChatThread,
  messageId: string,
  newId: string,
  now: number
): ChatThread {
  const index = thread.messages.findIndex((message) => message.id === messageId);
  const cut = index >= 0 ? index + 1 : thread.messages.length;
  const atThreadEnd = cut === thread.messages.length;
  const anchor = index >= 0 ? thread.messages[index] : undefined;
  const inheritedResponseId = atThreadEnd
    ? thread.lastResponseId
    : thread.remoteSessionId
      ? null
      : anchor?.responseId || null;

  // 注意：本地刚 fork 出来时默认不继承原会话的 remoteSessionId（防止服务端不支持 /fork 时串台污染原对话）！
  // 只有当 App.tsx 调用服务端 fork_session 成功拿到全新的 forkedSessionId 后，才填入 remoteSessionId 并关掉 seedHistoryOnce。
  return {
    id: newId,
    title: `${thread.title || "新对话"}（分支）`,
    ...(thread.noTools && { noTools: true }),
    profileId: thread.profileId,
    // 分支还是同一位专家分身的对话：在分支里说的话照样发给它。
    // 永久主对话和圆桌的身份不带过来，分支就是一段普通对话
    ...(thread.botId ? { botId: thread.botId } : {}),
    sessionKey: sessionKeyOf(newId),
    remoteSessionId: null,
    seedHistoryOnce: !inheritedResponseId,
    workingDir: thread.workingDir ?? null,
    modelOverride: thread.modelOverride ?? null,
    lastResponseId: inheritedResponseId,
    messages: thread.messages.slice(0, cut),
    updatedAt: now,
  };
}

/**
 * 服务端把原会话整份派生了一份：新对话接在派生出的会话上，不需要再补种历史。
 * 只有拿到新的会话 id 才调用它。拿不到时分支不带原会话 id，靠 forkThreadAt 留下的补种标记接上上下文，
 * 不然在分支里说的话会写进原会话。
 */
export function bindServerFork(
  thread: ChatThread,
  forkedSessionId: string
): ChatThread {
  return {
    ...thread,
    remoteSessionId: forkedSessionId,
    seedHistoryOnce: false,
    lastResponseId: null,
  };
}

/**
 * 这一轮里又来了一条需要审批的操作。还挂在消息上的上一条先归档进 approvalHistory，
 * 同一轮先后出现过多张卡片时，每一条的处理结果都留在轨迹里，不会互相覆盖。
 */
export function withRequestedApproval(
  message: ChatMessage,
  approval: PendingApproval
): ChatMessage {
  const previous = message.pendingApproval;
  if (!previous) return { ...message, pendingApproval: approval };
  return {
    ...message,
    // 还没记下决定的（服务端自己跳过了这条审批、没发回执）按任务已结束收起，不能悄悄丢掉
    approvalHistory: [
      ...(message.approvalHistory || []),
      previous.resolvedChoice ? previous : { ...previous, resolvedChoice: "ended" },
    ],
    pendingApproval: approval,
  };
}

/** 轨迹里要列出的审批记录：已经归档的那些，加上当前这条已经有了结论的 */
export function approvalRecordsOf(
  approvalHistory: PendingApproval[] | undefined,
  approval: PendingApproval | undefined
): PendingApproval[] {
  return [
    ...(approvalHistory || []),
    ...(approval?.resolvedChoice ? [approval] : []),
  ].filter((record) => Boolean(record?.resolvedChoice));
}

/** 一轮收尾时后端给的那份结果 */
export interface SettledTurn {
  messageId: string;
  responseId: string;
  runId?: string | null;
  sessionId?: string | null;
  incomplete: boolean;
  cancelled: boolean;
}

/**
 * 一轮结束时对话上的变化。只有真正跑完的这一轮才提交续接点、关掉"首轮补种历史"：
 * 中途取消或出错的那一轮在服务端没有落库，拿它的 id 续聊会报 400/404。
 * 在 CLI 或别处被取消的那一轮按 cancelled 收尾，对话上什么都不改。
 */
export function settleTurn(thread: ChatThread, turn: SettledTurn): ChatThread {
  const finishMessage = (
    message: ChatMessage,
    status: ChatMessage["status"],
    unresolvedChoice: string
  ): ChatMessage => ({
    ...message,
    responseId: turn.responseId || message.responseId,
    runId: turn.runId || message.runId,
    status,
    activities: undefined,
    errorMessage: undefined,
    toolCalls: (message.toolCalls || []).map((call) =>
      call.status === "running" ? { ...call, status: "done" as const, unconfirmed: true } : call
    ),
    pendingApproval:
      message.pendingApproval && !message.pendingApproval.resolvedChoice
        ? { ...message.pendingApproval, resolvedChoice: unresolvedChoice }
        : message.pendingApproval,
  });
  if (turn.cancelled) {
    return {
      ...thread,
      messages: thread.messages.map((message) =>
        message.id !== turn.messageId ? message : finishMessage(message, "cancelled", "cancelled")
      ),
    };
  }
  return {
    ...thread,
    // Runs 模式下排队中的任务要到这一刻才拿得到会话 id
    remoteSessionId: turn.sessionId || thread.remoteSessionId || null,
    seedHistoryOnce: false,
    lastResponseId: turn.responseId || thread.lastResponseId,
    messages: thread.messages.map((message) =>
      message.id !== turn.messageId
        ? message
        : finishMessage(message, turn.incomplete ? "incomplete" : "done", "ended")
    ),
  };
}

/** 正在等用户决定的那张审批卡片，只可能出现在这一轮的回答上；没有就返回 undefined */
export function pendingApprovalOf(
  threads: ChatThread[],
  threadId: string | null
): ChatMessage["pendingApproval"] {
  const thread = threads.find((t) => t.id === threadId);
  const last = thread?.messages[thread.messages.length - 1];
  if (!last || last.status !== "streaming" || !last.pendingApproval) {
    return undefined;
  }
  return last.pendingApproval.resolvedChoice
    ? undefined
    : last.pendingApproval;
}
