import { useCallback, useLayoutEffect, useMemo, useState } from "react";
import { buildWorkspaceAttentionMap, spaceOfThread } from "../lib/inboxAttention";
import type { NotifyBackground } from "./useBackgroundNotices";
import type { SessionDirectories } from "./useSessionDirectories";
import type { StreamState } from "./useStreamController";

const key = (profile: string, space: string, thread: string) => JSON.stringify([profile, space, thread]);

export function useInbox(session: SessionDirectories, stream: StreamState, visible: boolean, notify: NotifyBackground) {
  const { activeProfileId, visibleThreads, currentThread, bots, reading, readError, denied } = session;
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
      if (unread.has(key(row.profileId, space, row.id))) unreadThreadIds.add(row.id);
      if (row.remoteSessionId && blocked.has(key(row.profileId, space, row.remoteSessionId))) blockedThreadIds.add(row.id);
    }
    return buildWorkspaceAttentionMap({
      profileId: activeProfileId, threads: visibleThreads.map(row => currentThread?.id === row.id ? currentThread : row),
      streamingThreadId, unreadThreadIds, blockedThreadIds,
      botBusyById: Object.fromEntries(bots.map(b => [b.id, b.busy === true])),
      streamingBotId: stream.streamingBotId,
    });
  }, [activeProfileId, visibleThreads, currentThread, streamingThreadId, stream.streamingBotId, unread, blocked, bots]);
  return { ...attention, onEvent };
}
