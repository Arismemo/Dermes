import { useRef, type RefObject } from "react";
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
  showToast: (text: string, path?: string) => void;
}

/** 对整段对话的操作：派生分支、只读会话迁移、从列表移除、导出 */
export function useThreadActions({
  stream, storage, session, sessionCompute, nav, navRef, navigate, draft, draftKey, roundtables, activeProfile,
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
  const askToCopy = (source: ChatThread) => setConfirmCopy(prepareReadonlyContinuation(source, "th_" + crypto.randomUUID()));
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
    showToast("已创建本地会话。确认内容后再发送");
  };

  const handleDeleteThread = (id: string) => {
    if (id === streamingThreadIdRef.current) {
      showToast("这一轮还在生成，先按 Esc 停止再删除");
      return;
    }
    const thread = visibleThreads.find(t => t.id === id);
    const sessionId = thread?.remoteSessionId && scopeKey(activeProfileId, thread.botId ?? "default", thread.remoteSessionId);
    setThreads((prev) => prev.filter((t) => t.id !== id));
    if (navRef.current.activeThreadId === id) {
      navigate({ type: "ACTIVE_THREAD_DELETED", nextRoundtableId: roundtables.find(t => t.id !== id)?.id });
    }
    if (sessionId) {
      if (remembered.current.get(scope)?.id === id) remembered.current.delete(scope);
      // 服务端上的会话不删：别的平台可能还在用。只是从这里不再列出来
      hideRemoteSession(sessionId);
      showToast("已从列表移除，服务端上的会话原样保留");
    }
  };

  const handleForkFromHere = async (messageId: string) => {
    const thread = currentThread;
    if (draft.hold || blockedByRecovery || readError || reading || accessDenied(listing)) return;
    if (thread?.readOnly) { if (canCopy) askToCopy(thread); return; }
    if (!thread || !thread.messages.some((m) => m.id === messageId)) return;
    if (thread.id === streamingThreadIdRef.current) {
      showToast("等这一轮回答结束后再派生分支");
      return;
    }
    const origin = selection.current;
    let forked = forkThreadAt(thread, messageId, `th_${Date.now()}`, Date.now());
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
      thread.remoteSessionId && !native &&
      connection?.capabilities?.supportsSessionsApi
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
        showToast(`服务端派生没有成功，改为在本地复制：${errorText(err)}`);
      }
    }
    setThreads((prev) => [forked, ...prev]);
    if (origin !== selection.current || navRef.current.activeThreadId !== thread.id) return;
    refreshSessions();
    navigate({ type: "SELECT_THREAD", thread: forked });
    showToast("已派生出新的对话分支");
  };

  const handleForkCurrentThread = () => {
    const thread = currentThread;
    const last = thread?.messages[thread.messages.length - 1];
    if (!thread || !last) {
      showToast("当前对话还没有可以派生的回答");
      return;
    }
    void handleForkFromHere(last.id);
  };

  const exportChat = async () => {
    if (exporting.current) return;
    if (!currentThread || !currentMessages.length || denied || missingSpace || reading || readError ||
        currentThread.profileId !== activeProfileId || (!round && (currentThread.botId ?? "default") !== activeBotId)) {
      showToast("暂无可导出的会话内容");
      return;
    }
    exporting.current = true;
    const origin = selection.current;
    try {
      const path = await invoke<string>("export_thread_markdown", {
        title: archiveTitle(currentThread.title),
        content: serializeThreadToMarkdown(currentThread, new Date(), activeProfile?.name),
      });
      if (origin === selection.current && latestScope.current === viewKey) showToast("已导出到下载目录", path);
    } catch {
      if (origin === selection.current && latestScope.current === viewKey) showToast("导出失败，请检查下载目录权限和可用空间");
    } finally { exporting.current = false; }
  };

  return {
    canCopy, askToCopy, continueHere, handleDeleteThread, handleForkFromHere, handleForkCurrentThread, exportChat,
  };
}
