import { useI18n } from "../lib/i18n";
import React, { useEffect, useRef, useState } from "react";
import { ShieldAlert, Check, X, ChevronRight } from "lucide-react";
import { PendingApproval } from "../types";

interface ApprovalBannerProps {
  approval: PendingApproval;
  queuedCount?: number;
  onDecide: (
    approval: PendingApproval,
    choice: "once" | "session" | "always" | "deny",
    include?: number[]
  ) => void;
}

export const ApprovalBanner: React.FC<ApprovalBannerProps> = ({
  approval,
  queuedCount = 0,
  onDecide,
}) => {
  const { t } = useI18n();
  const [showDetail, setShowDetail] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [selectedJobs, setSelectedJobs] = useState<number[]>(
    () => approval.jobs?.map((j) => j.index) ?? []
  );
  const wasPendingRef = useRef(!approval.resolvedChoice);
  const [exiting, setExiting] = useState(false);

  // 切换至队列中的下一张审批卡时，重置详情展开态与任务勾选列表
  useEffect(() => {
    setShowDetail(false);
    setSubmitting(false);
    setExiting(false);
    setSelectedJobs(approval.jobs?.map((j) => j.index) ?? []);
    wasPendingRef.current = !approval.resolvedChoice;
  }, [approval.approvalId]);

  useEffect(() => {
    if (!approval.resolvedChoice) {
      setSubmitting(Boolean(approval.sending));
      setExiting(false);
      wasPendingRef.current = true;
      return;
    }
    if (approval.sending) {
      setSubmitting(true);
      return;
    }
    const reduceMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!wasPendingRef.current || reduceMotion) {
      wasPendingRef.current = false;
      setExiting(false);
      return;
    }
    setExiting(true);
    const timer = setTimeout(() => {
      wasPendingRef.current = false;
      setExiting(false);
    }, 110);
    return () => clearTimeout(timer);
  }, [approval.approvalId, approval.resolvedChoice, approval.sending]);

  if (approval.resolvedChoice && !approval.sending && !exiting) {
    return null;
  }

  const jobs = approval.jobs ?? [];
  const hasJobs = jobs.length > 0;
  const busy = submitting || Boolean(approval.sending) || exiting;
  const allowed = (choice: string) => !approval.choices || approval.choices.includes(choice);
  const allowBlockedByEmptySelection = hasJobs && !approval.jobsUnsupported && selectedJobs.length === 0;

  const toggleJob = (idx: number) => {
    if (busy || approval.jobsUnsupported) return;
    setSelectedJobs((prev) =>
      prev.includes(idx) ? prev.filter((item) => item !== idx) : [...prev, idx]
    );
  };

  const choose = (choice: "once" | "session" | "always" | "deny") => {
    if (busy || !allowed(choice)) return;
    if (choice !== "deny" && allowBlockedByEmptySelection) return;
    setSubmitting(true);
    if (hasJobs && choice !== "deny") {
      onDecide(approval, choice, [...selectedJobs].sort((a, b) => a - b));
    } else {
      onDecide(approval, choice);
    }
  };

  return (
    <div
      data-pending-approval
      data-exiting={exiting ? "true" : undefined}
      className="approval-card-motion my-2.5 rounded-xl border border-amber-500/30 bg-amber-500/[0.07] dark:bg-amber-500/[0.1] px-3.5 py-2.5 text-xs select-none"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2 min-w-0">
          <ShieldAlert className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium text-zinc-900 dark:text-zinc-100">
                {t("approval.request", { tool: approval.toolName })}
              </span>
              {queuedCount > 0 && (
                <span
                  data-approval-queued={queuedCount}
                  className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10.5px] text-amber-800 dark:text-amber-200"
                >
                  {t("approval.queuedMore", { n: queuedCount })}
                </span>
              )}
            </div>
            {approval.commandPreview && (
              <div className="mt-0.5 font-mono text-[11.5px] text-zinc-600 dark:text-zinc-300 break-all selectable-text">
                {approval.commandPreview}
              </div>
            )}
          </div>
        </div>

        {approval.detail && (
          <button
            type="button"
            disabled={busy}
            onClick={() => setShowDetail((v) => !v)}
            className="text-[11px] text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200 flex items-center gap-0.5 shrink-0 disabled:opacity-40"
          >
            <span>{t("approval.details")}</span>
            <ChevronRight
              className={`w-3 h-3 transition-transform ${
                showDetail ? "rotate-90" : ""
              }`}
            />
          </button>
        )}
      </div>

      {showDetail && approval.detail && (
        <pre className="mt-2 p-2 rounded-lg bg-black/[0.04] dark:bg-black/30 font-mono text-[11px] text-zinc-600 dark:text-zinc-300 whitespace-pre-wrap break-all max-h-40 overflow-y-auto selectable-text">
          {approval.detail}
        </pre>
      )}

      {hasJobs && (
        <div data-approval-jobs className="mt-2.5 space-y-1.5 rounded-lg bg-black/[0.035] dark:bg-black/25 p-2.5">
          <div className="text-[11px] font-medium text-zinc-700 dark:text-zinc-200">
            {t("approval.jobsTitle")}
          </div>
          {jobs.map((job) => {
            const checked = selectedJobs.includes(job.index);
            return (
              <label
                key={job.index}
                className={`flex items-start gap-2 rounded-md px-1.5 py-1 ${
                  approval.jobsUnsupported ? "opacity-75" : "cursor-pointer hover:bg-black/[0.03] dark:hover:bg-white/[0.04]"
                }`}
              >
                {!approval.jobsUnsupported && (
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={busy}
                    onChange={() => toggleJob(job.index)}
                    className="mt-0.5 accent-zinc-900 dark:accent-zinc-100"
                  />
                )}
                <div className="min-w-0 flex-1">
                  <div className="font-medium text-zinc-800 dark:text-zinc-100 break-words">
                    {job.name || `#${job.index}`}
                  </div>
                  {job.summary && (
                    <div className="font-mono text-[11px] text-zinc-500 dark:text-zinc-400 break-all selectable-text">
                      {job.summary}
                    </div>
                  )}
                </div>
              </label>
            );
          })}
          {approval.jobsUnsupported && (
            <p role="note" className="text-[11px] text-amber-800 dark:text-amber-200">
              {t("approval.jobsHttpUnsupported")}
            </p>
          )}
        </div>
      )}

      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
        {allowed("once") && <button
          type="button"
          disabled={busy || allowBlockedByEmptySelection}
          onClick={() => choose("once")}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900 font-medium hover:opacity-90 disabled:opacity-40 transition-opacity"
        >
          <Check className="w-3 h-3" />
          <span>{t("approval.once")}</span>
        </button>}
        {allowed("session") && <button
          type="button"
          disabled={busy || allowBlockedByEmptySelection}
          onClick={() => choose("session")}
          className="px-2.5 py-1 rounded-lg bg-black/[0.06] dark:bg-white/[0.1] text-zinc-700 dark:text-zinc-200 hover:bg-black/[0.1] dark:hover:bg-white/[0.16] disabled:opacity-40 transition-colors"
        >
          {t("approval.session")}
        </button>}
        {allowed("always") && <button
          type="button"
          disabled={busy || allowBlockedByEmptySelection}
          onClick={() => choose("always")}
          title={t("approval.policy")}
          className="px-2.5 py-1 rounded-lg text-zinc-500 dark:text-zinc-400 hover:bg-black/[0.05] dark:hover:bg-white/[0.08] disabled:opacity-40 transition-colors"
        >
          {t("approval.always")}
        </button>}
        {allowed("deny") && <button
          type="button"
          disabled={busy}
          onClick={() => choose("deny")}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 disabled:opacity-40 transition-colors"
        >
          <X className="w-3 h-3" />
          <span>{t("approval.deny")}</span>
        </button>}
      </div>
    </div>
  );
};
