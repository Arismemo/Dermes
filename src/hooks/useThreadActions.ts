import type { Translator } from "../lib/i18n";
import { sameThread, sameGroup } from "../lib/turnVariants";
import { ARCHIVE_KEY, archiveKey, bookmark, type ThreadArchive } from "../lib/threadArchive";
import { threadLabels } from "../lib/threadLabels";
import { useEffect, useRef, type RefObject } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { ProfilePublic, ChatThread } from "../types";
import { prepareReadonlyContinuation } from "../lib/apiErrors";
import { isRoundtableThread } from "../lib/bots";
import { continuationDraft, type ComposerDraft } from "../lib/drafts";
import { archiveTitle, serializeThreadToMarkdown } from "../lib/exportMarkdown";
import { accessDenied } from "../lib/sessionDirectory";
import { refusedQuestion, scopeKey } from "../lib/sessionHistory";
import { bindServerFork, forkThreadAt, historyTurnsOf } from "../lib/threads";
import {
  draftSlotKeyOf, reduceWorkspaceNav, spaceForBot, type WorkspaceNavState, type WorkspaceNavAction,
} from "../lib/workspaceNav";
import { errorText } from "./shared";
import type { SessionCompute } from "./useSessionCompute";
import type { SessionDirectories } from "./useSessionDirectories";
import type { StreamState } from "./useStreamController";
import type { ThreadStorage } from "./useThreadStorage";

export type ReadonlyCopy = ReturnType<typeof prepareReadonlyContinuation>;

interface Args {
  locale: keyof typeof threadLabels;
  stream: StreamState;
  storage: ThreadStorage;
  session: SessionDirectories;
  sessionCompute: SessionCompute;
  nav: WorkspaceNavState;
  navRef: RefObject<WorkspaceNavState>;
  navigate: (action: WorkspaceNavAction) => void;
  draft: ComposerDraft;
  draftKey: string;
  roundtables: ChatThread[];
  activeProfile: ProfilePublic | undefined;
  missingSpace: boolean;
  confirmCopy: ReadonlyCopy | null;
  setConfirmCopy: (copy: ReadonlyCopy | null) => void;
  viewKey: string;
  latestScope: RefObject<string>;
  t: Translator;
  showToast: (text: string, path?: string) => void;
}

/** 对整段对话的操作：派生分支、只读会话迁移、从列表移除、导出 */
export function useThreadActions({
  t, locale, stream, storage, session, sessionCompute, nav, navRef, navigate, draft, draftKey, roundtables, activeProfile,
  missingSpace, confirmCopy, setConfirmCopy, viewKey, latestScope, showToast,
}: Args) {
  const { streamingThreadIdRef } = stream;
  const { setThreads, setDraftsBySlot, hideRemoteSession } = storage;
  const {
    activeProfileId, activeBotId, round, scope, connection, native, listing, denied, remembered, selection, reading,
    readError, visibleThreads, currentThread, currentMessages, blockedByRecovery, refreshSessions,
  } = session;
  const { activeModelOverride } = sessionCompute;
  const activeWorkingDir = draft.workingDir;
  const exporting = useRef(false);
  const labels = threadLabels[locale];
  const askToCopy = (source: ChatThread) =>
    setConfirmCopy(prepareReadonlyContinuation(source, "th_" + crypto.randomUUID(), Date.now(), t));
  const canCopy = currentThread?.readOnly && !blockedByRecovery && !denied && !draft.hold && !readError && !reading && !currentThread.participantBotIds;
  const continueHere = () => {
    if (!canCopy || !currentThread || !confirmCopy || currentThread.id !== confirmCopy.sourceThreadId ||
        activeProfileId !== confirmCopy.targetProfileId || activeBotId !== confirmCopy.targetBotId ||
        draftSlotKeyOf(navRef.current) !== draftKey) return;
    const thread = confirmCopy.newThread;
    const action = { type: "BIND_CREATED_THREAD", threadId: thread.id, spaceId: spaceForBot(confirmCopy.targetBotId) } as const;
    const target = draftSlotKeyOf(reduceWorkspaceNav(nav, action));
    // navigate 同步更新 navRef，第二次点击无法再通过原槽校验。
    navigate(action);
    setDraftsBySlot(prev => ({
      ...prev, [target]: continuationDraft(prev[draftKey] ?? draft, refusedQuestion(currentThread)),
    }));
    setThreads(prev => [{ ...thread, workingDir: activeWorkingDir, modelOverride: activeModelOverride }, ...prev]);
    showToast(t("thread.created"));
  };

  const { threadArchive, setThreadArchive, restoredRows, threads } = storage;
  const { rows, preview } = session;
  const { roundtableRef, sendPendingRef } = stream;
  const saveArchive = (next: ThreadArchive) => {
    try { localStorage.setItem(ARCHIVE_KEY, JSON.stringify([...next])); }
    catch { showToast(threadLabels[locale].failed); return false; }
    setThreadArchive(next);
    return true;
  };

  // When a variant is created in the archive, or a local fork gains a server id,
  // carry the device bookmark forward without modifying server metadata.
  useEffect(() => {
    if (!threadArchive.size) return;
    let next: ThreadArchive | undefined;
    for (const t of threads) {
      if (t.isCanonicalBotChat || t.archived || threadArchive.has(archiveKey(t))) continue;
      const local = archiveKey({ ...t, remoteSessionId: null });
      if (!threadArchive.has(local) && !(t.branchGroupId && threads.some(s =>
        sameGroup(t, s) && threadArchive.has(archiveKey(s))))) continue;
      next ??= new Map(threadArchive);
      next.delete(local);
      next.set(archiveKey(t), bookmark(t));
    }
    if (next) saveArchive(next);
  }, [threadArchive, threads]);

  const managedGroup = (thread: ChatThread) => {
    if (thread.profileId !== navRef.current.activeProfileId ||
        !rows.some(t => sameThread(t, thread) && archiveKey(t) === archiveKey(thread))) return;
    const group = rows.filter(t => sameGroup(t, thread));
    for (const member of group) {
      const detail = preview && sameThread(preview, member) ? preview : member;
      if (member.isCanonicalBotChat) return;
      if (member.id === streamingThreadIdRef.current || member.id === roundtableRef.current?.threadId ||
          sendPendingRef.current || (reading && member.id === navRef.current.activeThreadId) ||
          detail.pausedUnknown || detail.recoveredApprovals?.length) {
        showToast(threadLabels[locale].busy);
        return;
      }
    }
    return group;
  };

  const handleArchiveThread = (thread: ChatThread) => {
    const group = managedGroup(thread);
    if (!group || group.some(t => t.archived)) return false;
    const restoring = threadArchive.has(archiveKey(thread));
    const next = new Map(threadArchive);
    for (const t of group) {
      if (restoring) next.delete(archiveKey(t));
      else next.set(archiveKey(t), bookmark(t));
    }
    if (!saveArchive(next)) return false;
    for (const t of group) {
      if (restoring && t.remoteSessionId && !listing?.rows.some(r => r.id === t.remoteSessionId))
        restoredRows.current.set(archiveKey(t), bookmark(t));
      else restoredRows.current.delete(archiveKey(t));
    }
    return true;
  };

  const handleDeleteThread = (thread: ChatThread) => {
    const group = managedGroup(thread);
    if (!group) return;
    const next = new Map(threadArchive);
    for (const t of group) next.delete(archiveKey(t));
    if (next.size !== threadArchive.size && !saveArchive(next)) return;
    setThreads(prev => prev.filter(t => !group.some(g => sameThread(g, t) && archiveKey(g) === archiveKey(t))));
    if (group.some(t => navRef.current.activeThreadId === t.id)) {
      navigate({ type: "ACTIVE_THREAD_DELETED", nextRoundtableId: roundtables.find(t =>
        !sameGroup(thread, t) && !threadArchive.has(archiveKey(t)))?.id });
    }
    for (const t of group) {
      restoredRows.current.delete(archiveKey(t));
      if (!t.remoteSessionId) continue;
      if (remembered.current.get(scope)?.remoteSessionId === t.remoteSessionId) remembered.current.delete(scope);
      hideRemoteSession(scopeKey(activeProfileId, t.botId ?? "default", t.remoteSessionId));
    }
    if (group.some(t => t.remoteSessionId)) showToast(threadLabels[locale].removed);
  };

  const handleForkFromHere = async (messageId: string) => {
    const thread = currentThread;
    if (draft.hold || blockedByRecovery || readError || reading || accessDenied(listing)) return;
    if (thread?.readOnly) { if (canCopy) askToCopy(thread); return; }
    if (!thread || !thread.messages.some((m) => m.id === messageId && m.presentation !== "notice")) return;
    if (thread.id === streamingThreadIdRef.current) {
      showToast(t("thread.wait"));
      return;
    }
    const origin = selection.current;
    let forked = forkThreadAt(thread, messageId, `th_${Date.now()}`, Date.now(), t);
    // 圆桌的分支是一段普通对话：成员的响应链接不上，第一轮带着讨论记录补种
    if (isRoundtableThread(thread)) {
      forked = {
        ...forked,
        lastResponseId: null,
        seedHistoryOnce: historyTurnsOf(forked.messages).length > 0,
      };
    }
    // 分支点就是对话末尾、而且对话挂在服务端会话上时，让服务端整份派生一份，新对话接在派生出的会话上。
    // 服务端没有这个接口、或者派生失败，就退回本地：分支不带原会话 id，第一轮用历史补种，
    // 在分支里说的话不会写进原会话。
    const atThreadEnd =
      thread.messages[thread.messages.length - 1]?.id === messageId;
    if (
      atThreadEnd &&
      thread.remoteSessionId &&
      (native || connection?.capabilities?.supportsSessionsApi)
    ) {
      try {
        const forkedSessionId = await invoke<string | null>("fork_session", {
          profileId: thread.profileId,
          sessionId: thread.remoteSessionId,
          title: forked.title,
          // 分支还是同一位专家分身的对话，服务端也在它的作用域下派生
          botId: thread.botId && thread.botId !== "default" ? thread.botId : null,
        });
        if (forkedSessionId) {
          forked = bindServerFork(forked, forkedSessionId);
        }
      } catch (err) {
        showToast(t("thread.localFork", { error: errorText(err) }));
      }
    }
    setThreads((prev) => [forked, ...prev]);
    if (origin !== selection.current || navRef.current.activeThreadId !== thread.id) return;
    refreshSessions();
    navigate({ type: "SELECT_THREAD", thread: forked });
    showToast(t("thread.forked"));
  };

  const handleForkCurrentThread = () => {
    const thread = currentThread;
    const last = thread?.messages.slice().reverse().find(m => m.presentation !== "notice");
    if (!thread || !last) {
      showToast(t("thread.noAnswer"));
      return;
    }
    void handleForkFromHere(last.id);
  };

  const exportChat = async () => {
    if (exporting.current) return;
    if (!currentThread || !currentMessages.length || denied || missingSpace || reading || readError ||
        currentThread.profileId !== activeProfileId || (!round && (currentThread.botId ?? "default") !== activeBotId)) {
      showToast(t("thread.noExport"));
      return;
    }
    exporting.current = true;
    const origin = selection.current;
    try {
      const path = await invoke<string>("export_thread_markdown", {
        title: archiveTitle(currentThread.title, locale),
        content: serializeThreadToMarkdown(currentThread, new Date(), activeProfile?.name, locale),
      });
      if (origin === selection.current && latestScope.current === viewKey) showToast(labels.exported, path);
    } catch (error) {
      if (origin === selection.current && latestScope.current === viewKey) {
        showToast(errorText(error) === "archive_redaction_unavailable"
          ? labels.redactionFailed : labels.writeFailed);
      }
    } finally { exporting.current = false; }
  };

  return {
    canCopy, askToCopy, continueHere, handleArchiveThread, handleDeleteThread, handleForkFromHere, handleForkCurrentThread, exportChat,
  };
}
