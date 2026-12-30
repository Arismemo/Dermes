import { invoke } from "@tauri-apps/api/core";
import { storedSnippet } from "../lib/pastedSnippets";
import { ARCHIVE_KEY, parseArchive, type ThreadArchive } from "../lib/threadArchive";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ChatThread } from "../types";
import { DRAFTS_KEY, restoreDraftsFromStorage, serializeDraftsForStorage, type Drafts } from "../lib/drafts";
import { hiddenIds } from "../lib/sessionDirectory";
import { pendingApprovalOf, sanitizeStoredThreads } from "../lib/threads";
import type { StreamState } from "./useStreamController";

const STORAGE_KEY = "dermes_threads_v1";
// 改名前的存储键。新键下还没有数据时按顺序读它们，之后写回新键
const LEGACY_STORAGE_KEYS = ["hermes_lite_threads_v2", "hermes_lite_threads_v1"];
// 在本地移除过、不再列出来的服务端会话
const HIDDEN_SESSIONS_KEY = "dermes_hidden_sessions_v1";
// 空闲时写盘的防抖时间
const PERSIST_DEBOUNCE_MS = 400;
const AUDIT_KEY = "dermes_rollback_audit_v1";
const PENDING_DELETES_KEY = "dermes_pending_shard_deletes_v1";
const UNSYNCED_SHARDS_KEY = "dermes_unsynced_shards_v1";
const SHARD_DEGRADED_KEY = "dermes_shard_store_degraded_v1";

function loadIdSet(key: string): Set<string> {
  try {
    const raw = localStorage.getItem(key);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string" && id.length > 0) : []);
  } catch {
    return new Set();
  }
}

function saveIdSet(key: string, set: ReadonlySet<string>) {
  try {
    if (set.size === 0) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify([...set]));
  } catch {
    /* 内存队列仍在本窗口生效 */
  }
}

function hasRealTauriRuntime(): boolean {
  if (typeof window === "undefined") return false;
  const internals = (window as { __TAURI_INTERNALS__?: { invoke?: unknown } }).__TAURI_INTERNALS__;
  return typeof internals?.invoke === "function";
}

function isMockUnsupportedStoreError(err: unknown): boolean {
  const msg = String((err as { message?: unknown })?.message ?? err ?? "");
  return /Unexpected command\s+load_thread_store/i.test(msg);
}

/**
 * 原生分片库曾降级至 localStorage 镜像或有未落盘脏会话时，将镜像与分片按 updatedAt 对账合并，
 * 同时补回镜像因空间裁剪掉但磁盘分片仍持有的同消息图片，且严格尊重已删除 ID。
 */
export function reconcileThreadsAfterDegradedFallback({
  diskThreads,
  mirrorThreads,
  pendingDeleteIds,
  unsyncedIds,
  degraded,
}: {
  diskThreads: ChatThread[];
  mirrorThreads: ChatThread[];
  pendingDeleteIds: ReadonlySet<string>;
  unsyncedIds: ReadonlySet<string>;
  degraded: boolean;
}): { merged: ChatThread[]; dirtyToSync: ChatThread[] } {
  const filteredDisk = diskThreads.filter((t) => !pendingDeleteIds.has(t.id));
  if (!degraded && unsyncedIds.size === 0) {
    return { merged: filteredDisk, dirtyToSync: [] };
  }
  const diskById = new Map(filteredDisk.map((t) => [t.id, t]));
  const resultById = new Map(diskById);
  const dirtyToSync: ChatThread[] = [];

  for (const mirror of mirrorThreads) {
    if (pendingDeleteIds.has(mirror.id)) continue;
    if (!degraded && !unsyncedIds.has(mirror.id)) continue;
    const disk = diskById.get(mirror.id);
    if (!disk) {
      resultById.set(mirror.id, mirror);
      dirtyToSync.push(mirror);
      continue;
    }
    if ((mirror.updatedAt ?? 0) >= (disk.updatedAt ?? 0)) {
      // A fallback mirror can predate a shard's display upgrade even at the same timestamp.
      const notices = new Map(disk.messages.filter(m => m.presentation === "notice" && m.remoteRowId)
        .map(m => [m.remoteRowId, m]));
      const diskImagesByMsg = new Map(
        disk.messages.filter((m) => m.images?.length).map((m) => [m.id, m.images])
      );
      const hydratedMirror: ChatThread = diskImagesByMsg.size || notices.size
        ? {
            ...mirror,
            messages: mirror.messages.map(m => {
              const note = m.remoteRowId && notices.get(m.remoteRowId);
              const images = m.images?.length ? m.images : diskImagesByMsg.get(m.id);
              if (note && !m.presentation && m.role === note.role && !m.steer) {
                const { presentation, notificationCategory, displayKind, producer } = note;
                return { ...m, images, presentation, notificationCategory, displayKind, producer };
              }
              return images === m.images ? m : { ...m, images };
            }),
          }
        : mirror;
      resultById.set(mirror.id, hydratedMirror);
      dirtyToSync.push(hydratedMirror);
    }
  }
  const merged = [...resultById.values()].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  return { merged, dirtyToSync };
}

function loadAudit(): { key: string; note: string; at: number }[] {
  try {
    const notes = JSON.parse(localStorage.getItem(AUDIT_KEY) ?? "[]");
    return notes.filter((n: any) => typeof n?.key === "string" && typeof n.note === "string" && Number.isFinite(n.at));
  } catch { return []; }
}

function loadStoredThreads(): ChatThread[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return sanitizeStoredThreads(JSON.parse(raw));
  } catch {
    // 新键下的数据读不出来，退回旧键
  }
  for (const key of LEGACY_STORAGE_KEYS) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const threads = sanitizeStoredThreads(JSON.parse(raw));
      // 顺手搬到新键下，旧键原样留着
      writeMirror(storable(threads));
      return threads;
    } catch {
      // 这一份也读不出来就试下一个
    }
  }
  return [];
}

function loadHiddenSessions(): string[] {
  try {
    const raw = localStorage.getItem(HIDDEN_SESSIONS_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? hiddenIds(parsed.filter((id): id is string => typeof id === "string"))
      : [];
  } catch {
    return [];
  }
}

/** 图片以 base64 存在消息里，很占空间。整份写不下时退一步只存文字，总比历史整个丢了强 */
function withoutImages(list: ChatThread[]): ChatThread[] {
  return list.map((thread) => ({
    ...thread,
    messages: thread.messages.map((message) =>
      message.images ? { ...message, images: undefined } : message
    ),
  }));
}

function storable(list: ChatThread[]) {
  // 恢复审批与恢复澄清只信任本次挂载的快照，内容不随本地历史落盘。
  return list.map(({ recoveredApprovals: _, recoveredClarifies: __, ...thread }) => ({
    ...thread,
    messages: thread.messages.map(m => m.pastedSnippets ? {
      ...m, pastedSnippets: m.pastedSnippets.map(storedSnippet),
    } : m),
  }));
}

function writeMirror(list: ChatThread[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  } catch {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(withoutImages(list)));
    } catch {
      // 还是写不下就只能放弃了
    }
  }
}

// Resolve the authoritative snapshot once before mounting, including in StrictMode.
// A slow hydrate must never race a send or an empty initial persistence effect.
export async function openThreadStorage() {
  let initial = loadStoredThreads();
  let native = false;
  let lastMirror: ChatThread[] | undefined;
  const saved = new Map<string, ChatThread>();
  const pendingDeletes = loadIdSet(PENDING_DELETES_KEY);
  const unsyncedIds = loadIdSet(UNSYNCED_SHARDS_KEY);
  let wasDegraded = false;
  try {
    wasDegraded = localStorage.getItem(SHARD_DEGRADED_KEY) === "1";
  } catch { /* ignore */ }

  if (pendingDeletes.size > 0) {
    initial = initial.filter((t) => !pendingDeletes.has(t.id));
  }

  try {
    const raw = await invoke<ChatThread[]>("load_thread_store");
    if (Array.isArray(raw)) {
      if (pendingDeletes.size > 0) {
        await invoke("delete_thread_shards", { ids: [...pendingDeletes] });
        pendingDeletes.clear();
        saveIdSet(PENDING_DELETES_KEY, pendingDeletes);
      }
      if (raw.length) {
        const mirror = initial;
        const sanitizedDisk = sanitizeStoredThreads(raw);
        const { merged, dirtyToSync } = reconcileThreadsAfterDegradedFallback({
          diskThreads: sanitizedDisk,
          mirrorThreads: mirror,
          pendingDeleteIds: pendingDeletes,
          unsyncedIds,
          degraded: wasDegraded,
        });
        initial = merged;
        if (dirtyToSync.length > 0) {
          await invoke("save_thread_shards", { threads: storable(dirtyToSync) });
        }
        // Startup repairs a crashed stream, pending approvals and interrupted tools.
        const originals = new Map(raw.map(t => [t.id, t]));
        const syncedSet = new Set(dirtyToSync.map(t => t.id));
        for (const t of initial) {
          if (syncedSet.has(t.id)) {
            saved.set(t.id, t);
            continue;
          }
          const old = originals.get(t.id);
          if (!old) continue;
          const [before, after] = withoutImages([old, t]);
          saved.set(t.id, JSON.stringify(before) === JSON.stringify(after) ? t : old);
        }
        // Keep a matching recovery copy byte-for-byte intact. Rust may return
        // object keys and equal-time threads in a different order.
        const canonical = (list: ChatThread[]) => JSON.stringify(
          [...list].sort((a, b) => a.id.localeCompare(b.id)),
          (_, value) => value && typeof value === "object" && !Array.isArray(value)
            ? Object.fromEntries(Object.keys(value).sort().map(k => [k, value[k]])) : value,
        );
        if (canonical(mirror) === canonical(storable(withoutImages(initial)))) lastMirror = initial;
      } else if (initial.length) {
        await invoke("import_legacy_threads", { threads: storable(initial) });
        for (const t of initial) saved.set(t.id, t);
      }
      unsyncedIds.clear();
      saveIdSet(UNSYNCED_SHARDS_KEY, unsyncedIds);
      try { localStorage.removeItem(SHARD_DEGRADED_KEY); } catch { /* ignore */ }
      native = true;
    }
  } catch (err) {
    // 区分浏览器无 Tauri 分片环境（Playwright Mock）与真实运行时存储读取异常：
    // 真实存储偶发异常降级到镜像时记录标记，下次恢复时按 updatedAt 与待删集对账合并。
    if (hasRealTauriRuntime() && !isMockUnsupportedStoreError(err)) {
      wasDegraded = true;
      try { localStorage.setItem(SHARD_DEGRADED_KEY, "1"); } catch { /* ignore */ }
    }
  }

  const knownIds = new Set<string>([...initial.map((t) => t.id), ...saved.keys()]);
  let latestSnapshot: ChatThread[] = initial;
  let pending = Promise.resolve();

  const persistThreads = (list: ChatThread[]) => {
    latestSnapshot = list;
    const currentIds = new Set(list.map((t) => t.id));
    let deletesChanged = false;
    for (const id of currentIds) {
      if (pendingDeletes.delete(id)) deletesChanged = true;
      knownIds.add(id);
    }
    for (const id of knownIds) {
      if (!currentIds.has(id) && !pendingDeletes.has(id)) {
        pendingDeletes.add(id);
        deletesChanged = true;
      }
    }
    if (deletesChanged) saveIdSet(PENDING_DELETES_KEY, pendingDeletes);

    if (!native && wasDegraded) {
      let unsyncedChanged = false;
      for (const t of list) {
        if (!unsyncedIds.has(t.id)) {
          unsyncedIds.add(t.id);
          unsyncedChanged = true;
        }
      }
      for (const id of pendingDeletes) {
        if (unsyncedIds.delete(id)) unsyncedChanged = true;
      }
      if (unsyncedChanged) saveIdSet(UNSYNCED_SHARDS_KEY, unsyncedIds);
    }

    if (lastMirror !== list) {
      writeMirror(storable(native ? withoutImages(list) : list));
      lastMirror = list;
    }
    if (!native) return;

    // Keep save and delete strictly serialized, while ensuring a save failure never skips queued physical deletions.
    pending = pending.then(async () => {
      const targetList = list;
      const ids = new Set(targetList.map(t => t.id));
      const latestIds = new Set(latestSnapshot.map(t => t.id));
      const dirty = targetList.filter(t => {
        if (pendingDeletes.has(t.id) && !latestIds.has(t.id)) return false;
        const old = saved.get(t.id);
        // Stream completion, rollback and branchViewedAt can share the same timestamp.
        return old?.updatedAt !== t.updatedAt || old !== t;
      });
      if (dirty.length) {
        for (const t of dirty) unsyncedIds.add(t.id);
        saveIdSet(UNSYNCED_SHARDS_KEY, unsyncedIds);
        try {
          await invoke("save_thread_shards", { threads: storable(dirty) });
          for (const t of dirty) {
            saved.set(t.id, t);
            unsyncedIds.delete(t.id);
          }
          saveIdSet(UNSYNCED_SHARDS_KEY, unsyncedIds);
        } catch {
          // 保留 unsyncedIds 与未提交状态供下次刷新或启动对账重试
        }
      }

      const removed = [...new Set([...[...saved.keys()].filter(id => !ids.has(id)), ...pendingDeletes])]
        .filter(id => !latestIds.has(id));
      if (removed.length) {
        try {
          await invoke("delete_thread_shards", { ids: removed });
          for (const id of removed) {
            saved.delete(id);
            knownIds.delete(id);
            pendingDeletes.delete(id);
            unsyncedIds.delete(id);
          }
          saveIdSet(PENDING_DELETES_KEY, pendingDeletes);
          saveIdSet(UNSYNCED_SHARDS_KEY, unsyncedIds);
        } catch {
          // 删除失败保留在 pendingDeletes 中供下次写盘或重启时优先擦除
        }
      }
    });
  };
  return { initial, persistThreads };
}

export type ThreadStore = Awaited<ReturnType<typeof openThreadStorage>>;

/** 本地对话、草稿、隐藏的远端会话和回滚审计记录。 */
export function useThreadStorage(stream: StreamState, { initial, persistThreads }: ThreadStore) {
  const {
    activeRequestId, streamingRef, streamJustEndedRef, streamingThreadIdRef, pendingApprovalRef,
  } = stream;
  const [rollbackNotes, setRollbackNotes] = useState(loadAudit);
  const [draftsBySlot, setDraftsBySlot] = useState<Drafts>(() => {
    try { return restoreDraftsFromStorage(localStorage.getItem(DRAFTS_KEY)); }
    catch { return {}; }
  });
  useEffect(() => {
    const persist = () => {
      try { localStorage.setItem(DRAFTS_KEY, serializeDraftsForStorage(draftsBySlot)); }
      catch { /* 存储不可用时仍保留内存草稿 */ }
    };
    const timer = window.setTimeout(persist, PERSIST_DEBOUNCE_MS);
    window.addEventListener("pagehide", persist);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("pagehide", persist);
    };
  }, [draftsBySlot]);
  const [threads, setThreads] = useState<ChatThread[]>(initial);
  // 在本地移除过的服务端会话，不再混进列表
  const [hiddenRemoteIds, setHiddenRemoteIds] = useState<string[]>(
    loadHiddenSessions
  );
  const [threadArchive, setThreadArchive] = useState<ThreadArchive>(() => {
    try { return parseArchive(localStorage.getItem(ARCHIVE_KEY)); }
    catch { return new Map(); }
  });
  const restoredRows = useRef<ThreadArchive>(new Map());
  const threadsRef = useRef(threads);

  useLayoutEffect(() => {
    const prev = threadsRef.current;
    threadsRef.current = threads;
    // Sidebar group removal and bot deletion bypass the normal idle debounce.
    if (threads.length < prev.length) persistThreads(threads);
    pendingApprovalRef.current =
      pendingApprovalOf(threads, streamingThreadIdRef.current) || null;
  }, [threads]);

  useEffect(() => {
    try {
      localStorage.setItem(HIDDEN_SESSIONS_KEY, JSON.stringify(hiddenRemoteIds));
    } catch {
      // 写不下来次最多是重新列出来，不值得打扰用户
    }
  }, [hiddenRemoteIds]);

  // 发送、拿到会话 id、插话状态变化时保存一次，不随逐字增量写盘。
  const liveThread = threads.find(t => t.id === streamingThreadIdRef.current);
  const liveMessage = liveThread?.messages[liveThread.messages.length - 1];
  useLayoutEffect(() => {
    if (activeRequestId) persistThreads(threads);
  }, [activeRequestId, liveThread?.remoteSessionId, liveMessage?.id, liveMessage?.additions]);

  // 流结束那一下也要触发：圆桌散场时对话内容没有再变，只盯着对话的话最后一次写盘会漏掉
  useEffect(() => {
    if (streamingRef.current) return;
    const delay = streamJustEndedRef.current ? 0 : PERSIST_DEBOUNCE_MS;
    streamJustEndedRef.current = false;
    const timer = window.setTimeout(() => persistThreads(threads), delay);
    return () => window.clearTimeout(timer);
  }, [threads, activeRequestId]);

  // 启动时清洗过的对话马上写回去，别让"还在生成"的旧状态一直留在磁盘上。
  // 还没有任何对话时不写：新键一有内容，下次启动就不再去读旧键了。
  // 关窗前来不及触发的防抖写入也在这里补上
  useEffect(() => {
    if (threads.length > 0) persistThreads(threads);
    const persist = () => {
      persistThreads(threadsRef.current);
    };
    window.addEventListener("pagehide", persist);
    return () => window.removeEventListener("pagehide", persist);
  }, []);

  const hideRemoteSession = (sessionId: string) =>
    setHiddenRemoteIds((prev) => hiddenIds(prev, sessionId));

  const appendRollbackNote = (note: { key: string; note: string; at: number }) => {
    const notes = [...rollbackNotes, note].slice(-200);
    setRollbackNotes(notes);
    try { localStorage.setItem(AUDIT_KEY, JSON.stringify(notes)); } catch { /* 本次窗口仍可见 */ }
  };

  return {
    persistThreads, threadArchive, setThreadArchive, restoredRows, threads, setThreads, threadsRef, draftsBySlot, setDraftsBySlot, hiddenRemoteIds, hideRemoteSession,
    rollbackNotes, appendRollbackNote, liveThread, liveMessage,
  };
}

export type ThreadStorage = ReturnType<typeof useThreadStorage>;
