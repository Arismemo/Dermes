import { invoke } from "@tauri-apps/api/core";
import { scopeKey, sessionThread } from "../lib/sessionHistory";
import { useI18n } from "../lib/i18n";
import { spaceForBot } from "../lib/workspaceNav";
import type { InboxItem } from "../types";
import { useCallback, useRef, useEffect, useLayoutEffect, useMemo, useState } from "react";
import { buildWorkspaceAttentionMap, spaceOfThread } from "../lib/inboxAttention";
import type { NotifyBackground } from "./useBackgroundNotices";
import type { SessionDirectories } from "./useSessionDirectories";
import type { StreamState } from "./useStreamController";

const key = (profile: string, space: string, thread: string) => JSON.stringify([profile, space, thread]);

export function useInbox(session: SessionDirectories, stream: StreamState, visible: boolean, notify: NotifyBackground) {
  const { activeProfileId, visibleThreads, currentThread, bots, reading, readError, denied } = session;
  const { native, scope, activeBotId, gatewayRevision, connection, round } = session;
  const { t } = useI18n();
  const [server, setServer] = useState<{ scope: string; items: InboxItem[] }>();
  const initialized = useRef(new Set<string>());
  const seen = useRef(new Set<string>());
  const enabled = native && !round && !denied && connection?.ok;
  const items = enabled && server?.scope === scope ? server.items : [];
  const entry = items.find(item => item.sessionId === currentThread?.remoteSessionId);
  const unreadResults = items.filter(item => item.unread);
  const threadFor = (item: InboxItem) =>
    session.rows.find(row => row.remoteSessionId === item.sessionId) ??
    sessionThread(activeProfileId, activeBotId, {
      id: item.sessionId, title: item.jobId || t("cron.result"), source: "cron", messageCount: 0,
      updatedAtMs: item.deliveredAt * 1000,
    }, true);
  const openResult = () => {
    if (unreadResults.length) session.openThread(threadFor(unreadResults[0]));
  };
  useEffect(() => {
    if (!enabled) { setServer(undefined); return; }
    let live = true;
    void invoke<InboxItem[] | null>("fetch_inbox", { profileId: activeProfileId, botId: activeBotId })
      .then(rows => {
        if (!live) return;
        const unique = new Map<string, InboxItem>();
        for (const item of rows ?? []) {
          const id = key(scope, "inbox", item.executionId || JSON.stringify([item.sessionId, item.deliveredAt]));
          unique.set(id, item);
          if (item.unread && !seen.current.has(id) && initialized.current.has(scope)) {
            notify({ kind: "routine", botId: activeBotId, diagnostic: false },
              { profileId: activeProfileId, spaceId: spaceForBot(activeBotId), threadId: threadFor(item).id,
                inbox: { botId: activeBotId, sessionId: item.sessionId, deliveredAt: item.deliveredAt } });
          }
          seen.current.add(id);
        }
        initialized.current.add(scope);
        setServer({ scope, items: [...unique.values()] });
      }).catch(() => { /* Unsupported or disconnected. Never clear a known watermark on error. */ });
    return () => { live = false; };
  }, [enabled, scope, gatewayRevision, connection, notify]);

  const mountedId = currentThread?.remoteSessionId && scopeKey(activeProfileId, activeBotId, currentThread.remoteSessionId);
  const loaded = enabled && mountedId && session.mounted === mountedId && !reading && !readError;
  useEffect(() => {
    if (!loaded || !currentThread) return;
    for (const row of currentThread.messages) {
      if (row.presentation !== "notice" || !row.remoteRowId) continue;
      const id = key(mountedId!, "notice", row.remoteRowId);
      if (initialized.current.has(mountedId!) && !seen.current.has(id)) {
        notify({ kind: "routine", botId: activeBotId, diagnostic: row.notificationCategory === "diagnostic" },
          { profileId: activeProfileId, spaceId: spaceOfThread(currentThread), threadId: currentThread.id });
      }
      seen.current.add(id);
    }
    initialized.current.add(mountedId!);
  }, [loaded, mountedId, currentThread, notify]);

  const pending = useRef(new Set<string>());
  useEffect(() => {
    if (!loaded || !visible || !entry?.unread || entry.running || stream.activeRequestId) return;
    const list = document.querySelector<HTMLElement>("[data-message-list]");
    const marker = document.querySelector<HTMLElement>("[data-inbox-entry]");
    if (!marker) return;
    const id = key(scope, entry.sessionId, entry.executionId || String(entry.deliveredAt));
    // A scroll event and the initial animation frame may arrive before
    // React commits the acknowledged watermark.
    let acknowledged = false;
    const read = () => {
      if (acknowledged || !document.hasFocus() || document.hidden || document.querySelector("dialog[open]") ||
          !marker.getClientRects().length || pending.current.has(id) ||
          list && list.scrollHeight - list.clientHeight - list.scrollTop > 24) return;
      pending.current.add(id);
      void invoke<boolean>("read_inbox", { profileId: activeProfileId, botId: activeBotId, sessionId: entry.sessionId })
        .then(ok => {
          if (!ok) return;
          acknowledged = true;
          setServer(old => old?.scope !== scope ? old : { scope, items: old.items.map(item =>
            item.sessionId === entry.sessionId && item.deliveredAt === entry.deliveredAt
              ? { ...item, unread: false } : item) });
        }).catch(() => {}).finally(() => pending.current.delete(id));
    };
    const frame = requestAnimationFrame(read);
    list?.addEventListener("scroll", read);
    document.addEventListener("visibilitychange", read);
    window.addEventListener("focus", read);
    return () => {
      cancelAnimationFrame(frame);
      list?.removeEventListener("scroll", read);
      document.removeEventListener("visibilitychange", read);
      window.removeEventListener("focus", read);
    };
  }, [loaded, visible, entry, scope, stream.activeRequestId]);
  // End events can be batched with admission. A render that observes "streaming" is not guaranteed.
  const [unread, setUnread] = useState(() => new Set<string>());
  const onEvent = useCallback<NotifyBackground>((event, target) => {
    if (event.kind !== "approval") {
      setUnread(old => new Set(old).add(key(target.profileId, target.spaceId, target.threadId)));
    }
    notify(event, target);
  }, [notify]);
  const viewed = visible && !reading && !readError && currentThread
    ? key(activeProfileId, spaceOfThread(currentThread), currentThread.id) : null;
  useLayoutEffect(() => {
    if (!viewed || !unread.has(viewed)) return;
    const read = () => {
      if (!document.hidden) setUnread(old => {
        const next = new Set(old);
        next.delete(viewed);
        return next;
      });
    };
    read();
    document.addEventListener("visibilitychange", read);
    return () => document.removeEventListener("visibilitychange", read);
  }, [viewed, unread]);

  // Remember only the indicator for a mounted remote preview. Never cache an approval payload or infer write access.
  const [blocked, setBlocked] = useState(() => new Set<string>());
  const recovered = !!(
    currentThread?.pausedUnknown ||
    currentThread?.recoveredApprovals?.length ||
    currentThread?.recoveredClarifies?.length
  );
  const mounted = currentThread?.remoteSessionId && !reading && !readError && !denied
    ? key(activeProfileId, spaceOfThread(currentThread), currentThread.remoteSessionId) : null;
  useLayoutEffect(() => {
    if (!mounted || blocked.has(mounted) === recovered) return;
    const next = new Set(blocked);
    if (recovered) next.add(mounted);
    else next.delete(mounted);
    setBlocked(next);
  }, [mounted, recovered, blocked]);

  const streamingThreadId = stream.streamingThreadIdRef.current;
  const attention = useMemo(() => {
    const unreadThreadIds = new Set<string>(), blockedThreadIds = new Set<string>();
    for (const row of visibleThreads) {
      const space = spaceOfThread(row);
      if (row.profileId === activeProfileId && (row.botId ?? "default") === activeBotId &&
          unreadResults.some(item => item.sessionId === row.remoteSessionId)) unreadThreadIds.add(row.id);
      if (unread.has(key(row.profileId, space, row.id))) unreadThreadIds.add(row.id);
      if (row.remoteSessionId && blocked.has(key(row.profileId, space, row.remoteSessionId))) blockedThreadIds.add(row.id);
    }
    return buildWorkspaceAttentionMap({
      profileId: activeProfileId, threads: visibleThreads.map(row => currentThread?.id === row.id ? currentThread : row),
      streamingThreadId, unreadThreadIds, blockedThreadIds,
      botBusyById: Object.fromEntries(bots.map(b => [b.id, b.busy === true])),
      streamingBotId: stream.streamingBotId,
    });
  }, [activeProfileId, visibleThreads, currentThread, streamingThreadId, stream.streamingBotId, unread, blocked, bots, server, enabled, scope]);
  return { ...attention, onEvent, entry: loaded ? entry : undefined, unreadCount: unreadResults.length, openResult };
}
