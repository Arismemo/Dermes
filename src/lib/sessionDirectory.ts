import type { RemoteSessionSummary, SessionsPageResult } from "../types.ts";
import { defaultTranslator, type Translator } from "./i18n.ts";

export const PAGE_SIZE = 50;
export type Directory = {
  rows: RemoteSessionSummary[];
  status?: SessionsPageResult["status"];
  loading: boolean;
  nextOffset: number;
  nextCursor?: string;
  canonicalSessionId?: string;
  retryOffset: number;
  hasMore: boolean;
  error: string;
};

export const emptyDirectory: Directory = {
  rows: [], loading: false, nextOffset: 0, retryOffset: 0, hasMore: false, error: "",
};

export function hiddenIds(ids: string[], added?: string) {
  const unique = new Set(ids);
  if (added) {
    unique.delete(added);
    unique.add(added);
  }
  return [...unique].slice(-500);
}

export function accessDenied(entry?: Directory) {
  return entry?.status === "unauthorized" || entry?.status === "unrouted";
}

export function directoryFailure(
  previous: Directory,
  status: SessionsPageResult["status"],
  offset: number,
  botId: string,
  error?: string | null,
  t: Translator = defaultTranslator,
): Directory {
  const message = status === "unauthorized" ? botId === "default"
    ? t("directory.nodeUnauthorized")
    : t("directory.botUnauthorized")
    : status === "unrouted" ? t("directory.botUnrouted")
    : status === "unsupported" ? t("directory.unsupported")
    : error || t("directory.fetchFailed");
  // 重试时网络异常不能解除原先的拒绝状态。只有一次成功的列表请求可以恢复。
  if (previous.status === "unauthorized" && status !== "unauthorized") {
    return { ...previous, loading: false, error: t("directory.stillUnauthorized", { message }) };
  }
  const denied = status === "unauthorized" || status === "unrouted";
  return { ...(denied ? emptyDirectory : previous), loading: false, status,
    error: message, retryOffset: denied ? 0 : offset };
}

export function mergePage(
  previous: Directory,
  page: SessionsPageResult,
  offset: number,
  botId: string,
  t: Translator = defaultTranslator,
): Directory {
  if (page.status !== "ok") return directoryFailure(previous, page.status, offset, botId, page.error, t);
  const rawHasMore = (page as SessionsPageResult & { has_more?: unknown }).has_more;
  const hasMore =
    typeof page.hasMore === "boolean"
      ? page.hasMore
      : typeof rawHasMore === "boolean"
        ? rawHasMore
        : page.sessions.length >= PAGE_SIZE;
  if (hasMore && (!Number.isSafeInteger(page.nextOffset) || page.nextOffset <= offset)) {
    return directoryFailure(previous, "error", offset, botId, t("directory.paginationStalled"), t);
  }
  const rows = new Map((offset ? previous.rows : []).map(row => [row.id, row]));
  for (const row of page.sessions) {
    const old = rows.get(row.id);
    if (!old || row.updatedAtMs >= old.updatedAtMs) rows.set(row.id, row);
  }
  const mainId = offset ? previous.canonicalSessionId : page.canonicalSessionId;
  return { ...emptyDirectory, status: "ok", rows: [...rows.values()],
    ...(mainId && { canonicalSessionId: mainId }),
    hasMore, nextOffset: page.nextOffset, ...(page.nextCursor && { nextCursor: page.nextCursor }) };
}
