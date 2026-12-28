import type { ChatThread } from "../types.ts";
import { spaceOfThread } from "./workspaceNav.ts";
import { scopeKey, sessionThread } from "./sessionHistory.ts";
import type { Directory } from "./sessionDirectory.ts";

export const ARCHIVE_KEY = "dermes_thread_archive_v1";
// Remote-only rows can be many pages away after a refresh. Keep just enough to
// reopen them through the normal authorized detail loader, never a transcript.
type Bookmark = { profileId: string; botId: string; id: string; title: string;
  source: string; updatedAtMs: number; readOnly: boolean };
export type ThreadArchive = Map<string, Bookmark | null>;

export function archiveKey(t: ChatThread) {
  return JSON.stringify([t.profileId, spaceOfThread(t), t.remoteSessionId ? "remote" : "local", t.remoteSessionId || t.id]);
}

export function bookmark(t: ChatThread): Bookmark | null {
  return t.remoteSessionId ? { profileId: t.profileId, botId: t.botId || "default", id: t.remoteSessionId,
    title: t.title, source: t.source || "", updatedAtMs: t.updatedAt, readOnly: !!t.readOnly } : null;
}

export function parseArchive(raw: string | null): ThreadArchive {
  const result: ThreadArchive = new Map();
  try {
    for (const [key, item] of JSON.parse(raw ?? "[]")) {
      if (typeof key !== "string") continue;
      if (item === null) result.set(key, null);
      else if (item && [item.profileId, item.botId, item.id, item.title, item.source].every(v => typeof v === "string")
        && item.id && Number.isFinite(item.updatedAtMs) && typeof item.readOnly === "boolean"
        && archiveKey(sessionThread(item.profileId, item.botId, item)) === key) result.set(key, item);
    }
  } catch { /* Invalid entries cannot supply session identities. */ }
  return result;
}

export function archiveFallbacks(index: ThreadArchive, profile: string, directories: Record<string, Directory>, native: boolean) {
  const rows: ChatThread[] = [];
  for (const item of index.values()) {
    if (!item || item.profileId !== profile || directories[scopeKey(profile, item.botId, "")]?.status !== "ok") continue;
    const row = sessionThread(profile, item.botId, { ...item, messageCount: 0 }, native);
    rows.push({ ...row, readOnly: item.readOnly || row.readOnly });
  }
  return rows;
}
