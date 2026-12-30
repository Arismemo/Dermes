import type { ChatMessage, ChatThread, ModelOption, PendingApproval, PendingClarify } from "../types.ts";
import { defaultTranslator, type Translator } from "./i18n.ts";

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

export const isAutomatic = (thread: ChatThread) =>
  /^(cron|tool|oneshot|subagent|eval[-_]?factory|eval)$/i.test(thread.source ?? "");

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
export function sanitizeStoredThreads(raw: unknown, t: Translator = defaultTranslator): ChatThread[] {
  if (!Array.isArray(raw)) return [];
  const result: ChatThread[] = [];
  for (const item of raw as unknown[]) {
    if (!isRecord(item) || typeof item.id !== "string" || !Array.isArray(item.messages)) {
      continue;
    }
    const messages: ChatMessage[] = [];
    for (const rawMessage of item.messages as unknown[]) {
      if (!isRecord(rawMessage)) continue;
      const { display_metadata: _, displayMetadata: __, ...safe } = rawMessage;
      const message = safe as unknown as ChatMessage;
      if (message.displayKind === "hidden") continue;
      const closed = closePendingPrompts(message, "aborted");
      messages.push({
        ...closed,
        ...(closed.pastedSnippets && { pastedSnippets: Array.isArray(closed.pastedSnippets)
          ? closed.pastedSnippets.filter(s => s && typeof s.id === "string" && typeof s.content === "string"
            && typeof s.preview === "string" && Number.isSafeInteger(s.lineCount)).slice(0, 8) : undefined }),
        activities: undefined,
        ...(closed.isThinking !== undefined && { isThinking: false }),
        ...(closed.thinkingSegmentStartMs !== undefined && { thinkingSegmentStartMs: undefined }),
        ...(closed.thinkingStatus !== undefined && { thinkingStatus: undefined }),
        ...(closed.generatingTool !== undefined && { generatingTool: undefined }),
        ...(closed.subagents && { subagents: Array.isArray(closed.subagents)
          ? closed.subagents.filter(row => row && typeof row.key === "string" && typeof row.title === "string")
            .map(row => ({ ...row, verified: false, acceptingSteer: false }))
          : undefined }),
        status: closed.status === "streaming" ? "cancelled" : closed.status,
        ...(Array.isArray(closed.steeredNotes) && !closed.additions && {
          additions: closed.steeredNotes.map((text, i) => ({ id: "legacy-" + i, text, status: "accepted" as const })),
          steeredNotes: undefined,
        }),
        ...(Array.isArray(closed.additions) && { additions: closed.additions.map(a =>
          a.status === "pending" ? { ...a, status: "failed" as const, error: t("message.steerClosedUnconfirmed") } : a) }),
        toolCalls: Array.isArray(closed.toolCalls)
          ? closed.toolCalls.map((call) =>
              call && typeof call === "object"
                ? call.status === "running"
                  ? { ...call, status: "done" as const, unconfirmed: true }
                  : call
                : call
            )
          : closed.toolCalls,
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
    if (!message.content.trim() || message.presentation === "notice") continue;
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
  now: number,
  t: Translator = defaultTranslator,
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
    title: t("thread.branchTitle", { title: thread.title || t("sidebar.untitled") }),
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
 * 这一轮里又来了一条需要审批的操作。
 * - 若当前队首审批已有结论，将其归档进 approvalHistory 并把新审批放到队首；
 * - 若当前队首审批尚未解决（并发到达多张审批），保留队首待答，将新审批推入 FIFO `approvalQueue`！
 */
export function withRequestedApproval(
  message: ChatMessage,
  approval: PendingApproval
): ChatMessage {
  const previous = message.pendingApproval;
  if (!previous) return { ...message, pendingApproval: approval };
  if (previous.approvalId === approval.approvalId) return message;
  if ((message.approvalQueue ?? []).some((item) => item.approvalId === approval.approvalId)) {
    return message;
  }
  if (!previous.resolvedChoice) {
    return {
      ...message,
      approvalQueue: [...(message.approvalQueue || []), approval],
    };
  }
  return {
    ...message,
    approvalHistory: [...(message.approvalHistory || []), previous],
    pendingApproval: approval,
  };
}

/**
 * 结算某条特定审批（来自本端决定或服务端 `approval.settled`）：
 * - 若命中的是当前队首且 `approvalQueue` 非空：已解决的队首进入 `approvalHistory`，队列下一项晋升为 `pendingApproval`；
 * - 若命中的是队列中的并发项：将其从队列移除并带结论归档进 `approvalHistory`，队首保持待答；
 * - 若队列为空：直接更新 `pendingApproval` 或 `approvalHistory` 中的对应记录。
 */
export function settleApprovalInMessage(
  message: ChatMessage,
  approvalId: string,
  patch: (record: PendingApproval) => PendingApproval
): ChatMessage {
  const head = message.pendingApproval;
  const queue = message.approvalQueue ?? [];
  if (head && head.approvalId === approvalId) {
    const updatedHead = patch(head);
    if (updatedHead.resolvedChoice && !updatedHead.sending && queue.length > 0) {
      const [nextHead, ...restQueue] = queue;
      return {
        ...message,
        approvalHistory: [...(message.approvalHistory || []), updatedHead],
        pendingApproval: nextHead,
        approvalQueue: restQueue.length > 0 ? restQueue : undefined,
      };
    }
    return {
      ...message,
      pendingApproval: updatedHead,
      ...(message.approvalHistory && {
        approvalHistory: message.approvalHistory.map((item) =>
          item.approvalId === approvalId ? patch(item) : item
        ),
      }),
    };
  }
  const queueIndex = queue.findIndex((item) => item.approvalId === approvalId);
  if (queueIndex >= 0) {
    const updatedQueued = patch(queue[queueIndex]);
    const restQueue = queue.filter((_, i) => i !== queueIndex);
    if (updatedQueued.resolvedChoice && !updatedQueued.sending) {
      return {
        ...message,
        approvalHistory: [...(message.approvalHistory || []), updatedQueued],
        approvalQueue: restQueue.length > 0 ? restQueue : undefined,
      };
    }
    return {
      ...message,
      approvalQueue: queue.map((item, i) => (i === queueIndex ? updatedQueued : item)),
    };
  }
  if (!message.approvalHistory) return message;
  return {
    ...message,
    approvalHistory: message.approvalHistory.map((item) =>
      item.approvalId === approvalId ? patch(item) : item
    ),
  };
}

export function withRequestedClarify(
  message: ChatMessage,
  clarify: PendingClarify
): ChatMessage {
  const previous = message.pendingClarify;
  if (!previous || previous.resolved) {
    return { ...message, pendingClarify: clarify };
  }
  if (previous.promptId === clarify.promptId) return message;
  if ((message.clarifyQueue ?? []).some((item) => item.promptId === clarify.promptId)) {
    return message;
  }
  return {
    ...message,
    clarifyQueue: [...(message.clarifyQueue || []), clarify],
  };
}

export function settleClarifyInMessage(
  message: ChatMessage,
  promptId: string,
  patch: (record: PendingClarify) => PendingClarify
): ChatMessage {
  const head = message.pendingClarify;
  const queue = message.clarifyQueue ?? [];
  if (head && head.promptId === promptId) {
    const updatedHead = patch(head);
    if (updatedHead.resolved && !updatedHead.sending && queue.length > 0) {
      const [nextHead, ...restQueue] = queue;
      return {
        ...message,
        pendingClarify: nextHead,
        clarifyQueue: restQueue.length > 0 ? restQueue : undefined,
      };
    }
    return { ...message, pendingClarify: updatedHead };
  }
  const idx = queue.findIndex((item) => item.promptId === promptId);
  if (idx < 0) return message;
  const updated = patch(queue[idx]);
  if (updated.resolved && !updated.sending) {
    const rest = queue.filter((_, i) => i !== idx);
    return { ...message, clarifyQueue: rest.length > 0 ? rest : undefined };
  }
  return {
    ...message,
    clarifyQueue: queue.map((item, i) => (i === idx ? updated : item)),
  };
}

export function closePendingPrompts(
  message: ChatMessage,
  unresolvedChoice: string
): ChatMessage {
  const head = message.pendingApproval
    ? message.pendingApproval.resolvedChoice
      ? message.pendingApproval
      : { ...message.pendingApproval, resolvedChoice: unresolvedChoice, sending: false }
    : undefined;
  const queued = Array.isArray(message.approvalQueue) ? message.approvalQueue : [];
  let nextHistory = message.approvalHistory;
  let nextPending = head;
  if (queued.length > 0) {
    const settledQueued = queued.map((item) =>
      item.resolvedChoice ? item : { ...item, resolvedChoice: unresolvedChoice, sending: false }
    );
    nextHistory = [
      ...(message.approvalHistory || []),
      ...(head ? [head] : []),
      ...settledQueued.slice(0, -1),
    ];
    nextPending = settledQueued[settledQueued.length - 1];
  }
  return {
    ...message,
    ...(nextHistory !== undefined && { approvalHistory: nextHistory }),
    ...(nextPending !== undefined && { pendingApproval: nextPending }),
    ...(message.approvalQueue !== undefined && { approvalQueue: undefined }),
    ...(message.pendingClarify !== undefined && {
      pendingClarify: message.pendingClarify
        ? { ...message.pendingClarify, resolved: true, sending: false }
        : undefined,
    }),
    ...(message.clarifyQueue !== undefined && { clarifyQueue: undefined }),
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
  unsavedWarning?: string;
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
  ): ChatMessage => {
    const closed = closePendingPrompts(message, unresolvedChoice);
    return {
      ...closed,
      responseId: turn.responseId || closed.responseId,
      runId: turn.runId || closed.runId,
      status,
      activities: undefined,
      ...(closed.isThinking !== undefined && { isThinking: false }),
      ...(closed.thinkingSegmentStartMs !== undefined && { thinkingSegmentStartMs: undefined }),
      ...(closed.thinkingStatus !== undefined && { thinkingStatus: undefined }),
      ...(closed.generatingTool !== undefined && { generatingTool: undefined }),
      ...(turn.unsavedWarning && { unsavedWarning: turn.unsavedWarning }),
      errorMessage: undefined,
      toolCalls: (closed.toolCalls || []).map((call) =>
        call.status === "running" ? { ...call, status: "done" as const, unconfirmed: true } : call
      ),
    };
  };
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

export function pendingClarifyOf(
  threads: ChatThread[],
  threadId: string | null
): ChatMessage["pendingClarify"] {
  const thread = threads.find((t) => t.id === threadId);
  const last = thread?.messages[thread.messages.length - 1];
  if (!last || last.status !== "streaming" || !last.pendingClarify) {
    return undefined;
  }
  return last.pendingClarify.resolved ? undefined : last.pendingClarify;
}
