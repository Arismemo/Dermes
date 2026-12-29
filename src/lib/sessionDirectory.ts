import type { RemoteSessionSummary, SessionsPageResult } from "../types.ts";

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

export function directoryFailure(previous: Directory, status: SessionsPageResult["status"],
  offset: number, botId: string, error?: string | null): Directory {
  const message = status === "unauthorized" ? botId === "default"
    ? "节点未获 API 授权，请检查 api_key"
    : "未获 API 授权。当前 API 通道未配置该分身密钥或密钥无效，请检查 config.toml 中的 [profiles.bot_keys]"
    : status === "unrouted" ? "分身未路由，请检查网关是否启用多路复用"
    : status === "unsupported" ? "该节点不支持会话列表"
    : error || "获取会话失败，请检查连接";
  // 重试时网络异常不能解除原先的拒绝状态。只有一次成功的列表请求可以恢复。
  if (previous.status === "unauthorized" && status !== "unauthorized") {
    return { ...previous, loading: false, error: "仍未获 API 授权。" + message };
  }
  const denied = status === "unauthorized" || status === "unrouted";
  return { ...(denied ? emptyDirectory : previous), loading: false, status,
    error: message, retryOffset: denied ? 0 : offset };
}

export function mergePage(previous: Directory, page: SessionsPageResult, offset: number, botId: string): Directory {
  if (page.status !== "ok") return directoryFailure(previous, page.status, offset, botId, page.error);
  const rawHasMore = (page as SessionsPageResult & { has_more?: unknown }).has_more;
  const hasMore =
    typeof page.hasMore === "boolean"
      ? page.hasMore
      : typeof rawHasMore === "boolean"
        ? rawHasMore
        : page.sessions.length >= PAGE_SIZE;
  if (hasMore && (!Number.isSafeInteger(page.nextOffset) || page.nextOffset <= offset)) {
    return directoryFailure(previous, "error", offset, botId, "服务端会话分页没有前进");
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
