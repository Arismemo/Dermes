import type { ChatMessage, ChatThread, RemoteMessageItem, RemoteSessionSummary } from "../types.ts";
import { sessionKeyOf } from "./threads.ts";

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

export function sessionThread(profileId: string, botId: string, row: RemoteSessionSummary): ChatThread {
  const key = scopeKey(profileId, botId, row.id);
  return {
    id: "remote:" + key, profileId, botId, remoteSessionId: row.id,
    sessionKey: sessionKeyOf(encodeURIComponent(key)), title: row.title || "新会话",
    source: row.source, sessionModel: row.model, updatedAt: row.updatedAtMs, lastResponseId: null, messages: [],
    // Hermes gateway/session_api_turn.py 在接收输入前检查原会话的来源。
    readOnly: row.archived || !["api_server", "bot_room"].includes(row.source),
    archived: row.archived,
  };
}

export function historyRows(
  profileId: string, botId: string, rows: RemoteSessionSummary[],
  threads: ChatThread[], hidden: string[]
) {
  const removed = new Set(hidden);
  const visible = (id: string) => !removed.has(id) && !removed.has(scopeKey(profileId, botId, id));
  const local = threads.filter(t => t.profileId === profileId && (t.botId ?? "default") === botId && !t.participantBotIds);
  const byId = new Map(local.map(t => [t.remoteSessionId, t]));
  const result: ChatThread[] = [];
  for (const row of rows) {
    if (!visible(row.id)) continue;
    const thread = byId.get(row.id);
    const stub = sessionThread(profileId, botId, row);
    result.push(thread ? {
      ...thread, sessionModel: row.model ?? thread.sessionModel, source: stub.source, archived: stub.archived, readOnly: stub.readOnly || thread.readOnly,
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
  const remote = items.map((item, i): ChatMessage => ({
    id: "rm_" + i, role: item.role === "user" ? "user" : "assistant",
    content: item.content, status: "done", createdAt: item.createdAtMs, steer: item.steer,
  }));
  if (local.some(m => m.status === "streaming")) return local;
  const matches = (a: ChatMessage, b: ChatMessage) =>
    a.role === b.role && a.content.trim() === b.content.trim();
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
  const notes = (local[anchor].additions ?? []).filter(a => a.status === "accepted").map(a => a.text);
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

/** 只复制可见的已完成文字，不带远端标识、附件、工具调用、系统指令或未发送内容。 */
export function continuation(source: ChatThread, id: string, now: number) {
  const failed = source.messages[source.messages.length - 1]?.status === "error";
  const previous = source.messages[source.messages.length - 2];
  const draft = failed && previous?.role === "user" ? previous.content : "";
  const messages: ChatMessage[] = [];
  for (const [index, m] of source.messages.entries()) {
    if (m.status !== "done" || !m.content.trim() || m.steer) continue;
    if (m.role === "user" && source.messages[index + 1]?.status === "error") continue;
    messages.push({ id: "copy_" + index, role: m.role, content: m.content, status: "done", createdAt: m.createdAt });
  }
  const thread: ChatThread = {
    id, profileId: source.profileId, botId: source.botId ?? "default", title: source.title + " · 继续",
    sessionKey: sessionKeyOf(id), messages, lastResponseId: null, seedHistoryOnce: messages.length > 0,
    updatedAt: now,
  };
  return { thread, draft };
}
