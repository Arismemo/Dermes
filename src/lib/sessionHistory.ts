import type { ChatMessage, ChatThread, LoadedSessionDetail, RemoteMessageItem, RemoteSessionSummary } from "../types.ts";
import { knownReadOnly, sessionKeyOf } from "./threads.ts";

export type SessionPage = { sessions: RemoteSessionSummary[]; nextOffset: number | null };

export async function collectSessions(
  fetchPage: (offset: number) => Promise<SessionPage>,
  cancelled: () => boolean
): Promise<RemoteSessionSummary[]> {
  const sessions = new Map<string, RemoteSessionSummary>();
  let offset = 0;
  while (!cancelled()) {
    const page = await fetchPage(offset);
    if (cancelled()) return [];
    for (const row of page.sessions) {
      const previous = sessions.get(row.id);
      if (!previous || previous.updatedAtMs < row.updatedAtMs) sessions.set(row.id, row);
    }
    if (page.nextOffset === null) break;
    if (!Number.isSafeInteger(page.nextOffset) || page.nextOffset <= offset) {
      throw new Error("服务端会话分页没有前进");
    }
    offset = page.nextOffset;
  }
  return [...sessions.values()].sort((a, b) => b.updatedAtMs - a.updatedAtMs);
}

export function scopeKey(profile: string, bot: string, id: string) {
  return JSON.stringify([profile, bot, id]);
}

export function sessionThread(profileId: string, botId: string, row: RemoteSessionSummary, native = false): ChatThread {
  const key = scopeKey(profileId, botId, row.id);
  return {
    id: "remote:" + key, profileId, botId, remoteSessionId: row.id,
    sessionKey: sessionKeyOf(encodeURIComponent(key)), title: row.title || "新会话",
    source: row.source, sessionModel: row.model, updatedAt: row.updatedAtMs, lastResponseId: null, messages: [],
    // Hermes gateway/session_api_turn.py 在接收输入前检查原会话的来源。
    readOnly: native ? Boolean(row.archived) : knownReadOnly(row.source, row.archived),
    archived: row.archived,
  };
}

export function historyRows(
  profileId: string, botId: string, rows: RemoteSessionSummary[],
  threads: ChatThread[], hidden: string[], native = false
) {
  const removed = new Set(hidden);
  const visible = (id: string) => !removed.has(id) && !removed.has(scopeKey(profileId, botId, id));
  const local = threads.filter(t => t.profileId === profileId && (t.botId ?? "default") === botId && !t.participantBotIds);
  const byId = new Map(local.map(t => [t.remoteSessionId, t]));
  const result: ChatThread[] = [];
  for (const row of rows) {
    if (!visible(row.id)) continue;
    const thread = byId.get(row.id);
    const stub = sessionThread(profileId, botId, row, native);
    result.push(thread ? {
      ...thread, sessionModel: row.model ?? thread.sessionModel, source: stub.source, archived: stub.archived, readOnly: stub.readOnly || (!native && thread.readOnly),
      title: row.title === "新对话" ? thread.title : row.title,
      updatedAt: Math.max(thread.updatedAt, row.updatedAtMs),
    } : stub);
  }
  // 未绑定的本地会话可以展示。远端已隐藏或撤权的缓存不补回列表。
  return result.concat(local.filter(t => !t.remoteSessionId && !t.isCanonicalBotChat))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

/** 只在本地已确认的对话尾部找到对应位置时补入远端增量。保留本地附件、轨迹及失败记录。 */
export function refreshedMessages(local: ChatMessage[], items: RemoteMessageItem[], appendOnly = false): ChatMessage[] {
  const seenSteers = new Set<string>();
  const remote = items.filter(item => {
    // 无服务端 id 的旧消息由 Rust 按页填入 msg_<index>，不能跨页用它去重。
    if (!item.steer || !item.id || /^msg_\d+$/.test(item.id)) return true;
    if (seenSteers.has(item.id)) return false;
    seenSteers.add(item.id);
    return true;
  }).map((item, i): ChatMessage => ({
    id: "rm_" + i, role: item.role === "user" ? "user" : "assistant",
    content: item.content, status: "done", createdAt: item.createdAtMs, steer: item.steer,
  }));
  if (local.some(m => m.status === "streaming")) return local;
  const matches = (a: ChatMessage, b: ChatMessage) =>
    a.role === b.role && Boolean(a.steer) === Boolean(b.steer) && a.content.trim() === b.content.trim();
  if (local.every(m => m.id.startsWith("rm_"))) {
    if (!appendOnly) return remote;
    if (remote.length <= local.length || !local.every((m, i) => matches(m, remote[i]))) return local;
    return [...local, ...remote.slice(local.length)];
  }
  let anchor = local.length - 1;
  while (anchor >= 0 && !(local[anchor].role === "assistant" && local[anchor].status === "done" && local[anchor].content.trim())) anchor--;
  if (anchor < 0) return local.length ? local : remote;
  const occurrence = local.slice(0, anchor + 1).filter(m => matches(m, local[anchor])).length;
  let n = 0;
  const knownIndex = /^rm_(\d+)$/.exec(local[anchor].id);
  const index = knownIndex && remote[+knownIndex[1]] && matches(remote[+knownIndex[1]], local[anchor])
    ? +knownIndex[1] : remote.findIndex(m => matches(m, local[anchor]) && ++n === occurrence);
  if (index < 0) return local;
  // 有些网关把已处理的插话写在回答之后。只消耗这一轮已显示的相同插话，
  // 不按正文全局去重（用户可能有意重复发送）。
  const notes = (local[anchor].additions ?? []).filter(a => a.status === "accepted" || a.status === "pending").map(a => a.text.trim());
  const tail = local.slice(anchor + 1);
  let consumed = 0;
  const extra = remote.slice(index + 1).filter(m => {
    if (!m.steer) notes.length = 0;
    const match = notes.indexOf(m.content.trim());
    if (match !== -1) {
      notes.splice(match, 1);
      return false;
    }
    if (tail[consumed] && matches(m, tail[consumed])) { consumed++; return false; }
    return true;
  });
  return extra.length ? [...local, ...extra] : local;
}

export const defaults = { bots: 212, sessions: 236 };
export function sidebarLayout(width: number, requested: typeof defaults, open: boolean) {
  const available = width - 480;
  const single = open && available < 380;
  const bots = Math.min(Math.max(176, requested.bots), 360, Math.max(176, available - (open && !single ? 204 : 0)));
  const sessions = Math.min(Math.max(204, requested.sessions), 420, Math.max(204, available - (single ? 0 : bots)));
  return { bots, sessions, single };
}

/** 旧版拒绝续聊只留下失败气泡，迁移时可回填该问题。 */
export function refusedQuestion(source: ChatThread) {
  const last = source.messages[source.messages.length - 1];
  const previous = source.messages[source.messages.length - 2];
  return last?.status === "error" && previous?.role === "user" && !previous.steer ? previous.content : "";
}

// Only a successful native mount can supersede a cached HTTP source restriction.
// Recovery controls belong to this snapshot and never consume the composer's draft.
export function applySessionDetail(thread: ChatThread, result: LoadedSessionDetail | RemoteMessageItem[]): ChatThread {
  const detail = Array.isArray(result) ? { messages: result } : result;
  const messages = refreshedMessages(thread.messages, detail.messages, thread.isCanonicalBotChat);
  const native = Boolean(detail.sessionId);
  return {
    ...thread, messages,
    remoteSessionId: detail.sessionId || thread.remoteSessionId,
    sessionModel: detail.model ?? thread.sessionModel,
    sessionProvider: detail.provider ?? null,
    pausedUnknown: detail.pausedUnknown ?? null,
    recoveredApprovals: detail.approvals ?? [],
    readOnly: native ? Boolean(detail.readOnly || thread.archived)
      : thread.readOnly || knownReadOnly(thread.source, thread.archived),
    lastResponseId: native || messages.length > thread.messages.length ? null : thread.lastResponseId,
  };
}
