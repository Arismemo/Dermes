import type { Translator } from "../lib/i18n";
import { useEffect, useMemo, useState, type RefObject } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { ComposerDraft } from "../lib/drafts";
import {
  describeRestore, invalidateHistory, type CheckpointList, type RestoreOutcome, type ReviewScope,
} from "../lib/rollback";
import { accessDenied } from "../lib/sessionDirectory";
import { scopeKey } from "../lib/sessionHistory";
import type { WorkspaceNavState } from "../lib/workspaceNav";
import type { SessionDirectories } from "./useSessionDirectories";
import type { StreamState } from "./useStreamController";
import { persistThreads, type ThreadStorage } from "./useThreadStorage";

interface Args {
  stream: StreamState;
  storage: ThreadStorage;
  session: SessionDirectories;
  navRef: RefObject<WorkspaceNavState>;
  draft: ComposerDraft;
  missingSpace: boolean;
  rollbackOpen: boolean;
  setRollbackOpen: (open: boolean) => void;
  t: Translator;
  showToast: (text: string, path?: string) => void;
}

/** Native Gateway 会话的文件检查点：入口是否可用、审计记录和还原 */
export function useCheckpointRollback({
  t, stream, storage, session, navRef, draft, missingSpace, rollbackOpen, setRollbackOpen, showToast,
}: Args) {
  const { activeRequestId, activeRequestIdRef, streamingRef, sendPendingRef, restoring } = stream;
  const { setThreads, threadsRef, rollbackNotes, appendRollbackNote } = storage;
  const {
    activeProfileId, activeBotId, round, scope, connection, native, botsWorkspace, directoryRef, listing, denied,
    currentThread, blockedByRecovery, reading, readError, readThread, refreshSessions,
  } = session;

  const sessionId = currentThread?.remoteSessionId;
  const auditKey = sessionId && !round && !denied && !missingSpace
    ? scopeKey(activeProfileId, activeBotId, sessionId) : null;
  const audit = auditKey ? rollbackNotes.filter(n => n.key === auditKey) : [];
  const canReview = !!(auditKey && native && connection?.ok && currentThread && !currentThread.readOnly &&
    !currentThread.archived && !currentThread.participantBotIds && currentThread.profileId === activeProfileId &&
    (currentThread.botId ?? "default") === activeBotId && !blockedByRecovery && !reading && !readError &&
    !draft.hold && listing?.status === "ok");
  const target = useMemo(() => canReview && sessionId
    ? { profileId: activeProfileId, botId: activeBotId, sessionId } : null,
    [canReview, activeProfileId, activeBotId, sessionId]);
  const [available, setAvailable] = useState<typeof target>(null);
  useEffect(() => {
    setAvailable(null);
    if (!target || activeRequestId || rollbackOpen) return;
    let live = true;
    invoke<CheckpointList>("list_session_checkpoints", { ...target, onDisconnect: null })
      .then(list => { if (live && list.enabled && list.checkpoints.length) setAvailable(target); })
      .catch(() => { /* A missing RPC or permission never enables an entry. /rollback reports details. */ });
    return () => { live = false; };
  }, [target, activeRequestId, rollbackOpen, connection]);
  useEffect(() => { if (!target) setRollbackOpen(false); }, [target]);

  const [initialFilePath, setInitialFilePath] = useState<string>();
  const openRollback = (focusFilePath?: string) => {
    if (!native) {
      showToast(botsWorkspace?.isLocalGateway ? t("rollback.localGateway")
        : t("rollback.remoteApi"));
    } else if (!target) showToast(t("rollback.openSession"));
    else {
      setInitialFilePath(focusFilePath);
      setRollbackOpen(true);
    }
  };
  const restoreCheckpoint = async (review: ReviewScope, hash: string, permit: number) => {
    const thread = currentThread;
    if (!target || !thread || !auditKey || target.sessionId !== review.sessionId ||
        navRef.current.activeThreadId !== thread.id || navRef.current.activeProfileId !== target.profileId ||
        activeRequestIdRef.current || streamingRef.current || sendPendingRef.current || restoring.current ||
        accessDenied(directoryRef.current[scope])) throw t("rollback.changed");
    restoring.current = true;
    try {
      const result = await invoke<RestoreOutcome>("restore_session_checkpoint", { ...target, scope: review, hash, permit });
      const message = describeRestore(result, hash);
      const note = { key: auditKey, at: Date.now(), note: new Date().toLocaleString() + " · " + message };
      appendRollbackNote(note);

      // Never append a shorter transcript to the pre-rewind mirror. Invalidate
      // both the original local ID (possibly a physical alias) and owner ID.
      const mayRewind = result.status === "unknown" || (result.status !== "failed" && result.historyRemoved !== 0);
      const clean = mayRewind ? invalidateHistory(thread) : thread;
      if (mayRewind) {
        const cleared = threadsRef.current.map(t => {
          if (t.profileId !== target.profileId || (t.botId ?? "default") !== target.botId) return t;
          if (t.id === thread.id) return clean;
          return t.remoteSessionId === target.sessionId ? invalidateHistory(t) : t;
        });
        threadsRef.current = cleared;
        persistThreads(cleared);
        setThreads(cleared);
      }
      setRollbackOpen(false);
      if (navRef.current.activeProfileId === target.profileId && navRef.current.activeThreadId === thread.id) {
        showToast(message);
        readThread(clean);
        refreshSessions();
      }
    } finally { restoring.current = false; }
  };

  return {
    auditKey, audit, target, initialFilePath, canRollback: !!target && available === target, openRollback, restoreCheckpoint,
  };
}
