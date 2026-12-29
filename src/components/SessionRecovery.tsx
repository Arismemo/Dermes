import { useI18n } from "../lib/i18n";
import React, { useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { localizedErrorText } from "../lib/apiErrors";
import type { ChatThread } from "../types";
import { ApprovalBanner } from "./ApprovalBanner";
import { ClarifyBanner } from "./ClarifyBanner";

interface Props {
  thread: ChatThread;
  onRefresh: (unlocked: boolean) => void;
}

// Mounted only for an outstanding admission or a prompt from a fresh snapshot.
// No submission callback is available here. A successful action only refreshes the original view.
export function SessionRecovery({ thread, onRefresh }: Props) {
  const { t, locale } = useI18n();
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const paused = thread.pausedUnknown;
  const pausedMeta = React.useMemo(() => {
    if (!paused) return "";
    const excerpt = paused.text?.trim();
    const base = excerpt
      ? t("learn.recoveryExcerpt", { text: excerpt, gen: paused.executionGeneration })
      : t("learn.recoveryGeneration", { gen: paused.executionGeneration });
    if (typeof paused.detectedAtMs === "number" && Number.isFinite(paused.detectedAtMs) && paused.detectedAtMs > 0) {
      const stamp = new Date(paused.detectedAtMs).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      return `${base} · ${stamp}`;
    }
    return base;
  }, [paused, t]);
  const approvals = thread.recoveredApprovals ?? [];
  const clarifies = thread.recoveredClarifies ?? [];
  const firstApproval = approvals[0];
  const firstClarify = clarifies[0];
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
      setError(localizedErrorText(e, locale));
      lock.current = false;
      setBusy(false);
    }
  };
  return (
    <div className="mx-6 mb-2 text-xs text-amber-700 dark:text-amber-300">
      {paused ? (
        <p role="alert" className="text-center leading-5">
          {pausedMeta && (
            <span data-recovery-turn className="font-medium mr-1.5">
              [{pausedMeta}]
            </span>
          )}
          {t("learn.recovery")}
          <button disabled={busy} className="ml-2 underline disabled:opacity-50"
            onClick={() => void act("resolve_unknown_session_turn", {
              sessionId: paused.sessionId, admissionId: paused.admissionId,
              executionGeneration: paused.executionGeneration,
            })}>
            {t("learn.unlock")}
          </button>
        </p>
      ) : !busy && (
        <>
          {firstApproval && (
            <ApprovalBanner
              key={firstApproval.approvalId}
              approval={{ ...firstApproval, runId: "" }}
              queuedCount={Math.max(0, approvals.length - 1)}
              onDecide={(_, choice, include) => void act("respond_pending_approval", {
                sessionId: thread.remoteSessionId,
                approvalId: firstApproval.approvalId,
                executionGeneration: firstApproval.executionGeneration,
                choice,
                ...(include?.length ? { include } : {}),
              })}
            />
          )}
          {!firstApproval && firstClarify && (
            <ClarifyBanner
              key={firstClarify.promptId}
              clarify={{ ...firstClarify, runId: "" }}
              queuedCount={Math.max(0, clarifies.length - 1)}
              onRespond={(_, answer) => void act("respond_pending_clarify", {
                sessionId: thread.remoteSessionId,
                promptId: firstClarify.promptId,
                executionGeneration: firstClarify.executionGeneration,
                answer,
              })}
            />
          )}
        </>
      )}
      {error && <p role="alert" className="text-center">{error}</p>}
    </div>
  );
}
