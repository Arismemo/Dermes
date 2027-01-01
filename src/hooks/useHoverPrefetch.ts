import { invoke } from "@tauri-apps/api/core";
import { useLayoutEffect, useRef } from "react";
import { accessDenied } from "../lib/sessionDirectory";
import { refreshedMessages, scopeKey } from "../lib/sessionHistory";
import { botForSpace } from "../lib/workspaceNav";
import type { ChatThread, LoadedSessionDetail, RemoteMessageItem } from "../types";
import type { SessionDirectories } from "./useSessionDirectories";

export function useHoverPrefetch(session: SessionDirectories, blocked: boolean) {
  const { activeProfileId: profileId, activeBotId, activeThreadId, connection, directoryRef,
    loadPage, warmPages, transcripts, selection, switchingProfileRef } = session;
  const timer = useRef<number | undefined>(undefined);
  const inFlight = useRef(false);
  const generation = useRef(0);

  function cancelHover() {
    window.clearTimeout(timer.current);
    timer.current = undefined;
  }

  useLayoutEffect(() => () => {
    generation.current++;
    cancelHover();
  }, [profileId, activeBotId, activeThreadId, blocked, connection]);

  function schedule(botId: string | null, thread?: ChatThread) {
    cancelHover();
    if (!botId || !connection?.ok || blocked) return;
    const epoch = generation.current;
    const visit = selection.current;
    const cache = transcripts.current;
    const scope = scopeKey(profileId, botId, "");
    const valid = () => cache === transcripts.current && epoch === generation.current && !switchingProfileRef.current &&
      selection.current === visit && !accessDenied(directoryRef.current[scope]) &&
      !document.querySelector("dialog[open]");
    timer.current = window.setTimeout(async () => {
      if (inFlight.current || !valid()) return;
      const entry = directoryRef.current[scope];
      if (entry?.loading || (!thread && (entry?.status || warmPages.current.has(scope)))) return;
      inFlight.current = true;
      try {
        if (!thread) {
          await loadPage(profileId, botId, 0, false, true);
          return;
        }
        const sessionId = thread.remoteSessionId;
        if (!sessionId || thread.isCanonicalBotChat || thread.messages.length || thread.id === activeThreadId ||
            thread.profileId !== profileId || botId !== activeBotId || entry?.status !== "ok" ||
            !entry.rows.some(row => row.id === sessionId)) return;
        const key = scopeKey(profileId, botId, sessionId);
        if (cache.get(key)) return;
        const result = await invoke<LoadedSessionDetail | RemoteMessageItem[]>("load_remote_session", {
          profileId, botId, sessionId, prefetch: true,
        });
        if (!valid() || entry !== directoryRef.current[scope] || cache.get(key)) return;
        if (!Array.isArray(result) && result.sessionId && result.sessionId !== sessionId) return;
        const messages = refreshedMessages([], Array.isArray(result) ? result : result.messages);
        cache.put(key, messages, true);
      } catch {
        // Only a real visit may show a mount failure or change the selection.
      } finally {
        inFlight.current = false;
      }
    }, 80);
  }

  return {
    cancelHover,
    onHoverSpace: (id: string) => schedule(botForSpace(id)),
    onHoverThread: (thread: ChatThread) => schedule(thread.botId ?? "default", thread),
  };
}
