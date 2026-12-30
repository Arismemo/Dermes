import { defaultTranslator, ZH_CN, type Translator } from "./i18n.ts";
import { getActiveUiLocale, type ResolvedLocale } from "./preferences.ts";
import { localizeBackendError } from "./strings/backendErrors.ts";
import type { ChatMessage, ChatThread } from "../types.ts";
import { sessionKeyOf } from "./threads.ts";

export interface ApiFailure {
  status?: number | null;
  code?: string | null;
  message: string;
}

export function apiFailure(error: unknown): ApiFailure {
  const value = error as Partial<ApiFailure> | null;
  const message = typeof value?.message === "string" ? value.message : String(error);
  // 兼容旧版命令的文本错误。结构化状态优先，不匹配任意正文里的数字。
  const legacy = message.match(/(?:^|\bHTTP\s+|认证失败 \(|（)(401|403|404|405|409|503)\b/i);
  return {
    message,
    status: typeof value?.status === "number" ? value.status : legacy ? Number(legacy[1]) : null,
    code: typeof value?.code === "string" ? value.code.trim().toLowerCase() : null,
  };
}

export type ApiFailureKind =
  | "bot_unauthorized" | "bot_unrouted" | "readonly_session_409"
  | "unknown_execution_409" | "admission_conflict_409" | "session_busy_409"
  | "steer_too_late_409" | "admission_queued_503" | "other";

export function classifyApiFailure(status?: number | null, code?: string | null,
  message = "", isSecondaryBot = false, hasBoundSession = false): ApiFailureKind {
  status ??= apiFailure(message).status;
  const exact = code?.trim().toLowerCase();
  const has = (token: string) => exact ? exact === token : new RegExp("\\b" + token + "\\b", "i").test(message);
  // 会话级只读错误（如 403 session_read_only 或续聊单条会话的 permission_denied）优先归为只读会话，
  // 避免将单条跨来源只读会话的 403 误判为 bot_unauthorized 锁死整个二级分身空间。
  if (status === 403 && (
      exact === "session_read_only" || exact === "native_session_refusal" || exact === "read_only" ||
      (exact === "permission_denied" && hasBoundSession) ||
      (!exact && /\bsession[ _-]*(?:is[ _-]*)?read[ _-]*only\b/i.test(message)))) {
    return "readonly_session_409";
  }
  if (isSecondaryBot && (status === 401 || status === 403)) return "bot_unauthorized";
  if (isSecondaryBot && (status === 404 || status === 405)) return "bot_unrouted";
  // 断流后 GET /runs/{id} 可能以成功响应报告未决状态，此时只有机器码。
  if (status == null && exact === "unknown_execution") return "unknown_execution_409";
  if ((status === 503 && has("admission_queued")) || (status == null && exact === "admission_queued")) return "admission_queued_503";
  if (status !== 409) return "other";
  if (has("unknown_execution")) return "unknown_execution_409";
  if (has("admission_conflict") || has("idempotency_key_conflict")) return "admission_conflict_409";
  if (has("run_not_accepting_steer") || has("steer_not_accepted")) return "steer_too_late_409";
  if (has("session_busy") || has("already_running") || has("queue_paused") ||
      (!exact && /\balready running\b|\bqueue is paused\b/i.test(message))) return "session_busy_409";
  if (has("permission_denied") || has("native_session_refusal") || has("read_only") || has("session_read_only")) return "readonly_session_409";
  return "other";
}

export function failureNotices(t: Translator): Partial<Record<ApiFailureKind, string>> {
  return {
    unknown_execution_409: t("chat.unknown_execution_409"),
    admission_queued_503: t("chat.admission_queued_503"),
    admission_conflict_409: t("chat.admission_conflict_409"),
    session_busy_409: t("chat.session_busy_409"),
    steer_too_late_409: t("chat.steer_too_late_409"),
  };
}

export const failureNotice = failureNotices(key => ZH_CN[key]);

export function requestId() {
  return `req_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
}

export const MAX_SEED_TURNS = 20;
export const MAX_SEED_CHARS_PER_TURN = 8000;

// 插话不是新问题。失败、中断、空回答都结束当前配对，不能跨轮拼接。
export function completedPairs(messages: ChatMessage[]) {
  const pairs: [ChatMessage, ChatMessage][] = [];
  let question: ChatMessage | undefined;
  for (const m of messages) {
    if (m.steer || m.presentation === "notice") continue;
    const visible = m.status === "done" && m.content.trim();
    if (m.role === "user") question = visible ? m : undefined;
    else {
      if (question && visible && m.role === "assistant") pairs.push([question, m]);
      question = undefined;
    }
  }
  return pairs;
}

export function localizeErrorMessage(
  rawMessage: string,
  locale: ResolvedLocale = getActiveUiLocale(),
  code?: string | null,
): string {
  return localizeBackendError(rawMessage, locale, code);
}

export function localizedErrorText(
  error: unknown,
  locale: ResolvedLocale = getActiveUiLocale(),
): string {
  const parsed = apiFailure(error);
  return localizeBackendError(parsed.message, locale, parsed.code);
}

export function prepareReadonlyContinuation(
  source: ChatThread,
  newThreadId: string,
  now = Date.now(),
  t: Translator = defaultTranslator,
) {
  const all = completedPairs(source.messages);
  const kept = all.slice(-MAX_SEED_TURNS);
  let truncatedChars = false;
  const messages = kept.flatMap((pair, index) => {
    const [question, answer] = pair.map(m => Array.from(m.content));
    // 按 Unicode 码点计数。超长时两边各保留至多一半，短的一方让出余量。
    const limit = MAX_SEED_CHARS_PER_TURN;
    const q = Math.min(question.length, Math.max(limit / 2, limit - answer.length));
    truncatedChars ||= question.length + answer.length > limit;
    return pair.map(({ role, createdAt }, i): ChatMessage => ({
      id: `copy_${index}_${i}`, role, createdAt, status: "done",
      content: (i ? answer.slice(0, limit - q) : question.slice(0, q)).join(""),
    }));
  });
  const targetBotId = source.botId || "default";
  const newThread: ChatThread = {
    id: newThreadId, profileId: source.profileId, botId: targetBotId,
    title: t("thread.continueTitle", { title: source.title }),
    sessionKey: sessionKeyOf(newThreadId), lastResponseId: null, seedHistoryOnce: true,
    workingDir: source.workingDir ?? null, modelOverride: source.modelOverride ?? null,
    messages, updatedAt: now,
  };
  return {
    sourceThreadId: source.id, targetProfileId: source.profileId, targetBotId,
    copiedTurnCount: kept.length, totalCompletedTurnCount: all.length,
    truncatedTurns: kept.length < all.length, truncatedChars, newThread,
  };
}
