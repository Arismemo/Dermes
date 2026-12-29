import type { ChatMessage, ChatThread, LoadedSessionDetail, RemoteMessageItem, RemoteSessionSummary } from "../types.ts";
import { visibleUserMessage } from "./contextRefs.ts";
import { validAnchor } from "./additions.ts";
import { defaultTranslator, EN_US, JA_JP, ZH_CN, type Translator } from "./i18n.ts";
import { knownReadOnly, sessionKeyOf } from "./threads.ts";

export type SessionPage = { sessions: RemoteSessionSummary[]; nextOffset: number | null };

export async function collectSessions(
  fetchPage: (offset: number) => Promise<SessionPage>,
  cancelled: () => boolean,
  t: Translator = defaultTranslator,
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
      throw new Error(t("directory.paginationStalled"));
    }
    offset = page.nextOffset;
  }
  return [...sessions.values()].sort((a, b) => b.updatedAtMs - a.updatedAtMs);
}

export function scopeKey(profile: string, bot: string, id: string) {
  return JSON.stringify([profile, bot, id]);
}

export const UNTITLED_SESSION = ZH_CN["session.untitled"];

const UNTITLED_SESSION_TITLES = new Set([
  ZH_CN["session.untitled"],
  EN_US["session.untitled"],
  JA_JP["session.untitled"],
]);

export function isUntitledSessionTitle(title?: string | null): boolean {
  return !title || UNTITLED_SESSION_TITLES.has(title);
}

export function sessionThread(
  profileId: string,
  botId: string,
  row: RemoteSessionSummary,
  native = false,
  t: Translator = defaultTranslator,
): ChatThread {
  const key = scopeKey(profileId, botId, row.id);
  return {
    id: "remote:" + key, profileId, botId, remoteSessionId: row.id,
    sessionKey: sessionKeyOf(encodeURIComponent(key)), title: row.title || t("session.untitled"),
    source: row.source, sessionModel: row.model, updatedAt: row.updatedAtMs, lastResponseId: null, messages: [],
    // Hermes gateway/session_api_turn.py 在接收输入前检查原会话的来源。
    readOnly: native ? Boolean(row.archived) : knownReadOnly(row.source, row.archived),
    archived: row.archived,
  };
}

export function historyRows(
  profileId: string, botId: string, rows: RemoteSessionSummary[],
  threads: ChatThread[], hidden: string[], native = false,
  t: Translator = defaultTranslator,
) {
  const removed = new Set(hidden);
  const visible = (id: string) => !removed.has(id) && !removed.has(scopeKey(profileId, botId, id));
  const local = threads.filter(t => t.profileId === profileId && (t.botId ?? "default") === botId && !t.participantBotIds);
  const byId = new Map(local.map(t => [t.remoteSessionId, t]));
  const result: ChatThread[] = [];
  for (const row of rows) {
    if (!visible(row.id)) continue;
    const thread = byId.get(row.id);
    const stub = sessionThread(profileId, botId, row, native, t);
    result.push(thread ? {
      ...thread, sessionModel: row.model ?? thread.sessionModel, source: stub.source, archived: stub.archived, readOnly: stub.readOnly || (!native && thread.readOnly),
      title: row.title === ZH_CN["sidebar.untitled"] ? thread.title : row.title,
      updatedAt: Math.max(thread.updatedAt, row.updatedAtMs),
    } : stub);
  }
  // 未绑定的本地会话可以展示。远端已隐藏或撤权的缓存不补回列表。
  return result.concat(local.filter(t => !t.remoteSessionId && !t.isCanonicalBotChat))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

// 1.1.1 的原生 transcript 也会把已消费的插话作为无 steer 标志的普通 user 行返回。
// 仅当插话、锚点和完整回答逐段吻合时才认作同一轮，不能仅凭同文吃掉独立提问。
function unmarkedEchoEnd(answer: ChatMessage, remote: ChatMessage[], start: number) {
  if (remote[start]?.role !== "assistant" || !answer.additions?.length) return;
  const notes = answer.additions.filter(a => a.status === "accepted" || a.status === "pending");
  if (!notes.length) return;
  for (const separator of ["\n\n", "\n", ""]) {
    let prefix = remote[start].content;
    let cursor = start + 1;
    let unmarked = false;
    for (const note of notes) {
      const row = remote[cursor];
      if (row?.role !== "user" || row.content !== note.text || !validAnchor(prefix, note) ||
          !answer.content.startsWith(prefix)) break;
      unmarked ||= !row.steer;
      cursor++;
      const next = remote[cursor];
      if (next?.role === "assistant") {
        prefix += separator + next.content;
        cursor++;
        if (unmarked && prefix === answer.content) return cursor;
      }
    }
  }
}

// 限定到同一条普通提问和下一条普通提问之间。Hermes 可能把一轮写成
// assistant / steer / assistant，也可能写为一条完整回复和若干独立插话。
function mergeSplitTurn(local: ChatMessage[], remote: ChatMessage[], index: number) {
  const answer = local[index];
  const question = local[index - 1];
  if (!answer?.additions?.length) return;
  let start = 0;
  if (question?.role === "user" && !question.steer) {
    const sameQuestion = (m: ChatMessage) => m.role === "user" && !m.steer && m.content.trim() === question.content.trim();
    const candidates = remote.flatMap((m, i) => sameQuestion(m) ? [i] : []);
    const ordinal = local.slice(0, index).filter(sameQuestion).length;
    if (ordinal > candidates.length) return;
    start = candidates[ordinal - 1] + 1;
  } else if (index !== 0 || remote[0]?.role !== "assistant") return;
  const echoEnd = unmarkedEchoEnd(answer, remote, start);
  if (echoEnd !== undefined) {
    // 旧版重开可能已经把同一段远端行附到了本地。只折叠原序号、角色和正文均吻合的缓存行。
    const repeated = remote.slice(start + 1, echoEnd);
    const copied = repeated.every((row, i) => {
      const cached = local[index + 1 + i];
      return cached?.id === row.id && cached.role === row.role && cached.content === row.content &&
        !cached.additions?.length;
    });
    const kept = copied ? [...local.slice(0, index + 1), ...local.slice(index + 1 + repeated.length)] : local;
    const rest = remote.slice(echoEnd);
    const tail = kept.slice(index + 1);
    if (!tail.every((row, i) => row.role === rest[i]?.role && row.content === rest[i].content)) return kept;
    return rest.length > tail.length ? [...kept, ...rest.slice(tail.length)] : kept;
  }
  if (local.slice(index + 1).some(m => m.role === "assistant")) return;
  const remaining = answer.additions.filter(a => a.status !== "undelivered");
  const parts: string[] = [];
  let end = start;
  let afterSteer = -1;
  for (; end < remote.length; end++) {
    const row = remote[end];
    if (row.role === "assistant") {
      parts.push(row.content);
      continue;
    }
    if (!row.steer) break;
    const match = remaining.findIndex(a => a.text.trim() === row.content.trim());
    // 来自别处的独立插话及其回复仍是独立行，交给尾部逐条合并。
    if (match < 0) break;
    remaining.splice(match, 1);
    if (afterSteer < 0) afterSteer = end + 1;
  }
  if (!parts.length) return;
  const body = answer.content;
  // 部分历史在插话后给出包含首段的完整快照，不能再次拼接首段。
  const last = parts[parts.length - 1];
  const cumulative = parts.length > 1 && parts[0] && last.length > parts[0].length &&
    parts.slice(0, -1).every(part => last.startsWith(part)) && (last.startsWith(body) || body.startsWith(last));
  const variants = cumulative ? [last] : ["", "\n", "\n\n"].map(separator => parts.join(separator));
  const complete = variants.find(s => s.startsWith(body));
  const covered = variants.some(s => body.startsWith(s) || body.trim() === s.trim());
  // 远端快照较旧时不截短本地回复。不同版本的正文不能套用旧位置。
  let merged = answer;
  const partsAfterMismatch: ChatMessage[] = [];
  if (complete && complete.length > body.length) merged = { ...answer, content: complete };
  else if (!covered) {
    merged = { ...answer, additions: answer.additions.map(a => ({ ...a, anchor: undefined })) };
    // 首段已经失配，仍保留服务端明确标在插话后的独立回复。
    if (afterSteer >= 0 && afterSteer < end && !body.endsWith(last)) {
      for (let i = afterSteer; i < end; i++) {
        if (!remote[i].steer) partsAfterMismatch.push(remote[i]);
      }
    }
  }
  const localTail = local.slice(index + 1);
  const tail = [...partsAfterMismatch, ...remote.slice(end)];
  let matched = 0;
  while (matched < localTail.length && matched < tail.length) {
    const a = localTail[matched], b = tail[matched];
    if (a.role !== b.role || Boolean(a.steer) !== Boolean(b.steer) || a.content !== b.content) break;
    matched++;
  }
  if (merged === answer && matched === tail.length) return local;
  return [...local.slice(0, index), merged, ...localTail, ...tail.slice(matched)];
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
    ...(item.role === "user" ? visibleUserMessage(item.content) : { content: item.content }), status: "done", createdAt: item.createdAtMs, steer: item.steer,
  }));
  if (local.some(m => m.status === "streaming")) return local;
  const matches = (a: ChatMessage, b: ChatMessage) =>
    a.role === b.role && Boolean(a.steer) === Boolean(b.steer) && a.content.trim() === b.content.trim();
  if (local.every(m => m.id.startsWith("rm_") && !m.additions?.length)) {
    if (!appendOnly) return remote;
    if (remote.length <= local.length || !local.every((m, i) => matches(m, remote[i]))) return local;
    return [...local, ...remote.slice(local.length)];
  }
  const lastAssistant = local.reduce((i, m, idx) => m.role === "assistant" && (m.content || m.additions?.length) ? idx : i, -1);
  // 已缓存的远端回显可能排在原始本地回答后面。
  let candidate = lastAssistant;
  while (candidate >= 0 && local[candidate].id.startsWith("rm_") && !local[candidate].additions?.length) candidate--;
  const split = mergeSplitTurn(local, remote, candidate);
  if (split) return split;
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
    ...(detail.noTools && { noTools: true }),
    remoteSessionId: detail.sessionId || thread.remoteSessionId,
    sessionModel: detail.model ?? thread.sessionModel,
    sessionProvider: detail.provider ?? null,
    pausedUnknown: detail.pausedUnknown ?? null,
    recoveredApprovals: detail.approvals ?? [],
    ...(detail.clarifies?.length ? { recoveredClarifies: detail.clarifies } : thread.recoveredClarifies !== undefined ? { recoveredClarifies: [] } : {}),
    readOnly: native ? Boolean(detail.readOnly || thread.archived)
      : thread.readOnly || knownReadOnly(thread.source, thread.archived),
    lastResponseId: native || messages !== thread.messages ? null : thread.lastResponseId,
  };
}
