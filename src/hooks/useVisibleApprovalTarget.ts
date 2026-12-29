import { useMemo, useRef, type RefObject } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { Translator } from "../lib/i18n";
import { pendingApprovalOf, type ApprovalChoice } from "../lib/threads";
import type { ChatThread, PendingApproval } from "../types";
import { errorText, useLatest } from "./shared";
import type { VisibleApprovalTarget } from "./useGlobalShortcuts";

interface Args {
  showChat: boolean;
  dialogOpen: boolean;
  reading: boolean;
  readError: string;
  denied: boolean;
  missingSpace: boolean;
  currentThread: ChatThread | null;
  activeThreadId: string | null;
  activeProfileId: string;
  round: boolean;
  activeBotId: string;
  threads: ChatThread[];
  streamingThreadIdRef: RefObject<string | null>;
  activeRequestId: string | null;
  native: boolean;
  handleDecideApproval: (approval: PendingApproval, choice: ApprovalChoice, include?: number[]) => Promise<void>;
  handleResolveUnknown: (thread: ChatThread, unlocked: boolean) => void;
  showToast: (text: string, path?: string) => void;
  t: Translator;
}

/** 计算当前可见会话可响应键盘 Y/S/A/N 的队首待决审批卡（含网关快照恢复卡） */
export function useVisibleApprovalTarget({
  showChat,
  dialogOpen,
  reading,
  readError,
  denied,
  missingSpace,
  currentThread,
  activeThreadId,
  activeProfileId,
  round,
  activeBotId,
  threads,
  streamingThreadIdRef,
  activeRequestId,
  native,
  handleDecideApproval,
  handleResolveUnknown,
  showToast,
  t,
}: Args) {
  const recoveryShortcutBusyRef = useRef(false);
  const visibleApproval: VisibleApprovalTarget | null = useMemo(() => {
    if (!showChat || dialogOpen || reading || readError || denied || missingSpace || !currentThread || currentThread.readOnly) {
      return null;
    }
    if (
      currentThread.id !== activeThreadId ||
      currentThread.profileId !== activeProfileId ||
      (!round && (currentThread.botId ?? "default") !== activeBotId)
    ) {
      return null;
    }
    if (streamingThreadIdRef.current === activeThreadId) {
      const live = pendingApprovalOf(threads, activeThreadId);
      if (live && !live.sending) return { approval: live };
    }
    if (!activeRequestId && native && !currentThread.pausedUnknown && currentThread.recoveredApprovals?.length) {
      const recovered = currentThread.recoveredApprovals[0];
      return { approval: { ...recovered, runId: "" }, recoveredGeneration: recovered.executionGeneration };
    }
    return null;
  }, [
    showChat,
    dialogOpen,
    reading,
    readError,
    denied,
    missingSpace,
    currentThread,
    activeThreadId,
    activeProfileId,
    round,
    activeBotId,
    threads,
    activeRequestId,
    native,
    streamingThreadIdRef,
  ]);

  const visibleApprovalRef = useLatest(visibleApproval);

  const decideVisibleApproval = (target: VisibleApprovalTarget, choice: ApprovalChoice) => {
    if (target.recoveredGeneration === undefined) {
      void handleDecideApproval(target.approval, choice);
      return;
    }
    if (!currentThread?.remoteSessionId || recoveryShortcutBusyRef.current) return;
    recoveryShortcutBusyRef.current = true;
    void invoke("respond_pending_approval", {
      profileId: currentThread.profileId,
      botId: currentThread.botId ?? "default",
      sessionId: currentThread.remoteSessionId,
      approvalId: target.approval.approvalId,
      executionGeneration: target.recoveredGeneration,
      choice,
    })
      .then(
        () => handleResolveUnknown(currentThread, false),
        (err) => showToast(t("stream.approvalFailed", { error: errorText(err) }))
      )
      .finally(() => {
        recoveryShortcutBusyRef.current = false;
      });
  };

  return { visibleApprovalRef, decideVisibleApproval };
}
