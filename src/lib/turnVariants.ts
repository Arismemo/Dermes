import type { ChatMessage, ChatThread } from "../types.ts";
import { forkThreadAt, sessionKeyOf } from "./threads.ts";

export interface TurnVariantCarousel {
  /** 当前展示的是第几个变体（从 1 开始） */
  currentIndex: number;
  /** 该分叉点共有多少个兄弟变体（>= 2 时才显示轮播器） */
  total: number;
  prevThreadId: string | null;
  nextThreadId: string | null;
}

export function branchGroupOf(thread: ChatThread): string {
  return thread.branchGroupId || thread.id;
}

export function sameThread(a: ChatThread, b: ChatThread) {
  return a.id === b.id && a.profileId === b.profileId && (a.botId ?? "default") === (b.botId ?? "default")
    && !!a.participantBotIds === !!b.participantBotIds;
}

export function sameGroup(a: ChatThread, b: ChatThread) {
  return sameThread(a, b) || Boolean(a.branchGroupId && a.branchGroupId === b.branchGroupId &&
    a.profileId === b.profileId && (a.botId ?? "default") === (b.botId ?? "default") &&
    !a.participantBotIds && !b.participantBotIds);
}

export function editableTurn(thread: ChatThread, index: number) {
  const msg = thread.messages[index], answer = thread.messages[index + 1];
  return !thread.participantBotIds && !thread.archived && !thread.readOnly && !thread.pausedUnknown &&
    !thread.recoveredApprovals?.length && msg?.role === "user" && msg.presentation !== "notice" && msg.status === "done" && !msg.steer &&
    answer?.role === "assistant" && answer.status === "done";
}

function activity(t: ChatThread) {
  return Math.max(t.branchViewedAt ?? 0, t.updatedAt);
}

/** 判断两条会话在前 prefixCount 条消息上是否拥有相同的对话前缀 */
function sharesMessagePrefix(
  a: ChatMessage[],
  b: ChatMessage[],
  prefixCount: number
): boolean {
  if (a.length < prefixCount || b.length < prefixCount) return false;
  for (let i = 0; i < prefixCount; i++) {
    if (a[i].id !== b[i].id || a[i].role !== b[i].role || a[i].content !== b[i].content) {
      return false;
    }
  }
  return true;
}

/**
 * 计算当前会话在 userMessageIndex 这条用户提问处是否存在原位改写兄弟分支。
 * 仅当存在 >= 2 个不同变体时返回 `< m / N >` 导航数据，否则返回 null（0 像素渲染）。
 */
export function getTurnVariantCarousel(
  allProfileThreads: ChatThread[],
  currentThread: ChatThread,
  userMessageIndex: number
): TurnVariantCarousel | null {
  const targetMsg = currentThread.messages[userMessageIndex];
  if (!targetMsg || targetMsg.role !== "user" || targetMsg.presentation === "notice") return null;

  if (!currentThread.branchGroupId) return null;
  const siblings = allProfileThreads.filter(
    (t) =>
      sameGroup(t, currentThread) &&
      t.messages.length > userMessageIndex &&
      t.messages[userMessageIndex].role === "user" && t.messages[userMessageIndex].presentation !== "notice" &&
      sharesMessagePrefix(currentThread.messages, t.messages, userMessageIndex)
  );

  if (siblings.length < 2) return null;

  // 按该分叉位置首次出现的先后顺序稳定排序（最早创建的原版为 1/N）
  const ordered: ChatThread[] = [];
  const seenPromptSignatures = new Map<string, ChatThread>();
  const sortedByCreation = [...siblings].sort((x, y) => {
    const tx = x.messages[userMessageIndex].createdAt || 0;
    const ty = y.messages[userMessageIndex].createdAt || 0;
    return tx - ty || x.id.localeCompare(y.id);
  });

  for (const t of sortedByCreation) {
    // 若在更深层再次产生孙分支，当前层每个不同的第 userMessageIndex 条消息只选最新活跃代表（若包含 currentThread 则优先选 currentThread）
    const msg = t.messages[userMessageIndex];
    const sig = `${msg.id}::${msg.content}`;
    const existing = seenPromptSignatures.get(sig);
    if (!existing) {
      seenPromptSignatures.set(sig, t);
      ordered.push(t);
    } else if (
      t.id === currentThread.id ||
      (existing.id !== currentThread.id && activity(t) > activity(existing))
    ) {
      const idx = ordered.indexOf(existing);
      ordered[idx] = t;
      seenPromptSignatures.set(sig, t);
    }
  }

  if (ordered.length < 2) return null;
  const pos = ordered.findIndex((t) => t.id === currentThread.id);
  if (pos === -1) return null;

  return {
    currentIndex: pos + 1,
    total: ordered.length,
    prevThreadId: pos > 0 ? ordered[pos - 1].id : null,
    nextThreadId: pos < ordered.length - 1 ? ordered[pos + 1].id : null,
  };
}

/**
 * 侧栏防刷屏聚合：将同一 `branchGroupId` 的多个原位改写变体折叠为唯一一条侧栏会话行。
 * - 若当前正在查看该组中的某个变体（activeThreadId），直接以该变体作为侧栏代表行（保持侧栏选中高亮准确）；
 * - 否则选取该组中 `updatedAt` 最新的变体。
 */
export function collapseSiblingThreadsForSidebar(
  rows: ChatThread[],
  activeThreadId: string | null
): ChatThread[] {
  const byGroup = new Map<string, ChatThread[]>();
  const standalone: ChatThread[] = [];

  for (const row of rows) {
    if (!row.branchGroupId || row.participantBotIds) {
      standalone.push(row);
      continue;
    }
    const key = JSON.stringify([row.profileId, row.botId ?? "default", row.branchGroupId]);
    const list = byGroup.get(key) ?? [];
    list.push(row);
    byGroup.set(key, list);
  }

  if (byGroup.size === 0) return rows;

  const representatives: ChatThread[] = [...standalone];
  for (const [, members] of byGroup) {
    const activeHit = members.find((m) => m.id === activeThreadId);
    if (activeHit) {
      representatives.push(activeHit);
    } else {
      const latest = [...members].sort((a, b) => activity(b) - activity(a))[0];
      representatives.push(latest);
    }
  }

  return representatives.sort((a, b) => activity(b) - activity(a));
}

/**
 * 基于原会话在 `userMessageIndex` 处的改写动作，构造干净隔离的兄弟会话基座（不含新的 userMessage，交由提交流程统一追加并流式请求）。
 */
export function buildSiblingBaseThread(
  sourceThread: ChatThread,
  userMessageIndex: number,
  newThreadId: string,
  now: number
): { updatedSource: ChatThread; siblingBase: ChatThread } {
  const groupId = branchGroupOf(sourceThread);
  const updatedSource: ChatThread = sourceThread.branchGroupId
    ? sourceThread
    : { ...sourceThread, branchGroupId: groupId };

  if (userMessageIndex <= 0) {
    const siblingBase: ChatThread = {
      id: newThreadId,
      title: sourceThread.title,
      ...(sourceThread.noTools && { noTools: true }),
      profileId: sourceThread.profileId,
      ...(sourceThread.botId ? { botId: sourceThread.botId } : {}),
      branchGroupId: groupId,
      sessionKey: sessionKeyOf(newThreadId),
      remoteSessionId: null,
      seedHistoryOnce: false,
      workingDir: sourceThread.workingDir ?? null,
      modelOverride: sourceThread.modelOverride ?? null,
      lastResponseId: null,
      messages: [],
      updatedAt: now,
    };
    return { updatedSource, siblingBase };
  }

  const prevMsg = sourceThread.messages[userMessageIndex - 1];
  const forked = forkThreadAt(updatedSource, prevMsg.id, newThreadId, now);
  return {
    updatedSource,
    siblingBase: {
      ...forked,
      lastResponseId: null,
      seedHistoryOnce: true,
      // 保持与原会话一致的干净标题，不在末尾叠叠乐追加"（分支）（分支）"
      title: sourceThread.title,
      ...(sourceThread.noTools && { noTools: true }),
      branchGroupId: groupId,
    },
  };
}
