import { useI18n } from "../lib/i18n";
import React, { useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { apiFailure } from "../lib/apiErrors";
import type { ChatThread } from "../types";
import { ApprovalBanner } from "./ApprovalBanner";

interface Props {
  thread: ChatThread;
  onRefresh: (unlocked: boolean) => void;
}

// Mounted only for an outstanding admission or an approval from a fresh snapshot.
// No submission callback is available here. A successful action only refreshes the original view.
export function SessionRecovery({ thread, onRefresh }: Props) {
  const { t } = useI18n();
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const paused = thread.pausedUnknown;
  const target = { profileId: thread.profileId, botId: thread.botId ?? "default" };
  const act = async (command: string, params: object) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      await invoke(command, { ...target, ...params });
      onRefresh(command === "resolve_unknown_session_turn");
    } catch (e) {
      setError(apiFailure(e).message);
      lock.current = false;
      setBusy(false);
    }
  };
  return (
    <div className="mx-6 mb-2 text-xs text-amber-700 dark:text-amber-300">
      {paused ? (
        <p role="alert" className="text-center leading-5">
          {t("learn.recovery")}
          <button disabled={busy} className="ml-2 underline disabled:opacity-50"
            onClick={() => void act("resolve_unknown_session_turn", {
              sessionId: paused.sessionId, admissionId: paused.admissionId,
              executionGeneration: paused.executionGeneration,
            })}>
            {t("learn.unlock")}
          </button>
        </p>
      ) : !busy && thread.recoveredApprovals?.map(a => (
        <ApprovalBanner key={a.approvalId} approval={{ ...a, runId: "" }}
          onDecide={(_, choice) => void act("respond_pending_approval", {
            sessionId: thread.remoteSessionId, approvalId: a.approvalId,
            executionGeneration: a.executionGeneration, choice,
          })} />
      ))}
      {error && <p role="alert" className="text-center">{error}</p>}
    </div>
  );
}
