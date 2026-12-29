import type { ChatThread } from "../types.ts";
import { pendingApprovalOf, pendingClarifyOf } from "./threads.ts";
import { spaceForBot, spaceOfThread } from "./workspaceNav.ts";

export { spaceOfThread };
export type AttentionLevel = "idle" | "unread" | "running" | "blocked";
const priority = { idle: 0, unread: 1, running: 2, blocked: 3 };

export function higherAttention(a: AttentionLevel, b: AttentionLevel): AttentionLevel {
  return priority[a] >= priority[b] ? a : b;
}

interface State {
  streamingThreadId: string | null;
  unreadThreadIds: ReadonlySet<string>;
}

export function evaluateThreadAttention({ thread, streamingThreadId, unreadThreadIds }: State & {
  thread: ChatThread; allThreads?: ChatThread[];
}): AttentionLevel {
  if (
    thread.pausedUnknown ||
    thread.recoveredApprovals?.length ||
    thread.recoveredClarifies?.length ||
    pendingApprovalOf([thread], thread.id) ||
    pendingClarifyOf([thread], thread.id)
  ) {
    return "blocked";
  }
  if (thread.id === streamingThreadId || thread.messages[thread.messages.length - 1]?.status === "streaming") return "running";
  return unreadThreadIds.has(thread.id) ? "unread" : "idle";
}

export function buildWorkspaceAttentionMap(params: State & {
  profileId: string;
  threads: ChatThread[];
  botBusyById?: Record<string, boolean>;
  streamingBotId?: string | null;
  blockedThreadIds?: ReadonlySet<string>;
}) {
  const byThread: Record<string, AttentionLevel> = Object.create(null);
  const bySpace: Record<string, AttentionLevel> = Object.create(null);
  const add = (space: string, level: AttentionLevel) => {
    bySpace[space] = higherAttention(bySpace[space] ?? "idle", level);
  };
  for (const thread of params.threads) {
    if (thread.profileId !== params.profileId) continue;
    const level = params.blockedThreadIds?.has(thread.id) ? "blocked" : evaluateThreadAttention({ ...params, thread });
    if (level === "idle") continue;
    byThread[thread.id] = level;
    add(spaceOfThread(thread), level);
  }
  for (const [bot, busy] of Object.entries(params.botBusyById ?? {})) {
    if (busy) add(spaceForBot(bot), "running");
  }
  if (params.streamingBotId) add(spaceForBot(params.streamingBotId), "running");
  return { byThread, bySpace };
}
