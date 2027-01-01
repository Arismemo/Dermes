import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { createNavHistory, pushNavVisit, replaceNavVisit, sameNavEntry, stepNavHistory, visitOf } from "../lib/navHistory";
import { accessDenied } from "../lib/sessionDirectory";
import { scopeKey } from "../lib/sessionHistory";
import { botForSpace, spaceOfThread, type WorkspaceNavAction, type WorkspaceNavState } from "../lib/workspaceNav";
import type { SessionDirectories } from "./useSessionDirectories";
import type { StreamState } from "./useStreamController";

export function useDelayedReading(cold: boolean, sequence: number) {
  const [slow, setSlow] = useState<number>();
  useEffect(() => {
    if (!cold) return;
    const timer = window.setTimeout(() => setSlow(sequence), 100);
    return () => window.clearTimeout(timer);
  }, [cold, sequence]);
  return cold && slow === sequence;
}

export function useInstantSwitching(navRef: RefObject<WorkspaceNavState>) {
  const history = useRef(createNavHistory(visitOf(navRef.current)));
  const provisionalSpace = useRef<string | null>(null);
  const [messageListKey, setMessageListKey] = useState(() => JSON.stringify(visitOf(navRef.current)));

  const recordVisit = useCallback((action: WorkspaceNavAction, next: WorkspaceNavState) => {
    const before = navRef.current;
    const visit = visitOf(next);
    if (sameNavEntry(visitOf(before), visit)) return;
    // Promote the empty stage in place through the first admission. Neither
    // sessionId nor connectivity participates in this view's lifetime.
    const firstSend = action.type === "BIND_CREATED_THREAD" && !before.activeThreadId &&
      before.activeSpaceId === next.activeSpaceId;
    if (!firstSend) setMessageListKey(JSON.stringify(visit));
    if (next.activeProfileId !== before.activeProfileId) {
      history.current = createNavHistory(visit);
    } else if (firstSend || (action.type === "SELECT_THREAD" && provisionalSpace.current === visit.spaceId)) {
      history.current = replaceNavVisit(history.current, visit);
    } else if (action.type !== "RESTORE_VISIT" && action.type !== "ACTIVE_THREAD_DELETED" && action.type !== "BOT_DELETED") {
      history.current = pushNavVisit(history.current, visit);
    }
    provisionalSpace.current = action.type === "SELECT_SPACE" && before.activeSpaceId !== next.activeSpaceId &&
      !Object.prototype.hasOwnProperty.call(before.lastThreadBySpace, next.activeSpaceId) ? next.activeSpaceId : null;
  }, [navRef]);

  function step(delta: -1 | 1, session: SessionDirectories, stream: StreamState, navigate: (action: WorkspaceNavAction) => void) {
    const { activeProfileId, visibleThreads, bots, directoryRef } = session;
    if (session.switchingProfileRef.current || stream.restoring.current || stream.sendPendingRef.current ||
        navRef.current.activeProfileId !== activeProfileId) return;
    const result = stepNavHistory(history.current, delta, entry => {
      if (entry.profileId !== activeProfileId || sameNavEntry(entry, visitOf(navRef.current))) return false;
      const bot = botForSpace(entry.spaceId);
      if (bot && (accessDenied(directoryRef.current[scopeKey(activeProfileId, bot, "")]) ||
          bot !== "default" && !bots.some(b => b.id === bot))) return false;
      if (!entry.threadId) return !!bot;
      return visibleThreads.some(row => row.id === entry.threadId && row.profileId === entry.profileId &&
        spaceOfThread(row) === entry.spaceId);
    });
    if (!result) return;
    history.current = result.nextStack;
    navigate({ type: "RESTORE_VISIT", spaceId: result.target.spaceId, threadId: result.target.threadId });
  }

  return { recordVisit, messageListKey, step };
}
