import type { ChatMessage, ChatThread } from "../types.ts";

/** 会话键的前缀：同一对话的各轮在服务端归到同一个会话名下 */
const SESSION_KEY_PREFIX = "hermes-lite-";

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
        status: message.status === "streaming" ? "cancelled" : message.status,
        toolCalls: Array.isArray(message.toolCalls)
          ? message.toolCalls.map((call) =>
              call && typeof call === "object"
                ? call.status === "running"
                  ? { ...call, status: "done" as const }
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

/**
 * 从对话中间派生出来的本地分支，既没有响应链、也没有服务端会话可以续接，
 * 第一轮要把分支点之前的对话当作历史一起带过去，否则服务端不知道前因。
 */
export function needsHistorySeed(thread: ChatThread): boolean {
  if (thread.remoteSessionId || thread.lastResponseId) return false;
  return historyTurnsOf(thread.messages).some((turn) => turn.role === "assistant");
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
  return {
    id: newId,
    title: `${thread.title || "新对话"}（分支）`,
    profileId: thread.profileId,
    sessionKey: sessionKeyOf(newId),
    remoteSessionId: atThreadEnd ? (thread.remoteSessionId ?? null) : null,
    workingDir: thread.workingDir ?? null,
    modelOverride: thread.modelOverride ?? null,
    lastResponseId: atThreadEnd
      ? thread.lastResponseId
      : thread.remoteSessionId
        ? null
        : anchor?.responseId || null,
    messages: thread.messages.slice(0, cut),
    updatedAt: now,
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
