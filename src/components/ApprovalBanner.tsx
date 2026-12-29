import { useI18n } from "../lib/i18n";
import React, { useEffect, useState } from "react";
import { ShieldAlert, Check, X, ChevronRight } from "lucide-react";
import { PendingApproval } from "../types";

interface ApprovalBannerProps {
  approval: PendingApproval;
  onDecide: (
    approval: PendingApproval,
    choice: "once" | "session" | "always" | "deny"
  ) => void;
}

export const ApprovalBanner: React.FC<ApprovalBannerProps> = ({
  approval,
  onDecide,
}) => {
  const { t } = useI18n();
  const [showDetail, setShowDetail] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // 审批没送达时卡片会重新放出来，按钮要能再点；
  // 同一轮里换了一条审批也是同一张卡片在显示
  useEffect(() => {
    setSubmitting(false);
  }, [approval.approvalId, approval.resolvedChoice]);

  if (approval.resolvedChoice) {
    return null;
  }

  const allowed = (choice: string) => !approval.choices || approval.choices.includes(choice);
  const choose = (choice: "once" | "session" | "always" | "deny") => {
    if (submitting || !allowed(choice)) return;
    setSubmitting(true);
    onDecide(approval, choice);
  };

  return (
    <div data-pending-approval className="my-2.5 rounded-xl border border-amber-500/30 bg-amber-500/[0.07] dark:bg-amber-500/[0.1] px-3.5 py-2.5 text-xs select-none">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2 min-w-0">
          <ShieldAlert className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
          <div className="min-w-0">
            <div className="font-medium text-zinc-900 dark:text-zinc-100">
              {t("approval.request", { tool: approval.toolName })}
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
            onClick={() => setShowDetail((v) => !v)}
            className="text-[11px] text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200 flex items-center gap-0.5 shrink-0"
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

      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
        {allowed("once") && <button
          type="button"
          disabled={submitting}
          onClick={() => choose("once")}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900 font-medium hover:opacity-90 disabled:opacity-40 transition-opacity"
        >
          <Check className="w-3 h-3" />
          <span>{t("approval.once")}</span>
        </button>}
        {allowed("session") && <button
          type="button"
          disabled={submitting}
          onClick={() => choose("session")}
          className="px-2.5 py-1 rounded-lg bg-black/[0.06] dark:bg-white/[0.1] text-zinc-700 dark:text-zinc-200 hover:bg-black/[0.1] dark:hover:bg-white/[0.16] disabled:opacity-40 transition-colors"
        >
          {t("approval.session")}
        </button>}
        {allowed("always") && <button
          type="button"
          disabled={submitting}
          onClick={() => choose("always")}
          title={t("approval.policy")}
          className="px-2.5 py-1 rounded-lg text-zinc-500 dark:text-zinc-400 hover:bg-black/[0.05] dark:hover:bg-white/[0.08] disabled:opacity-40 transition-colors"
        >
          {t("approval.always")}
        </button>}
        {allowed("deny") && <button
          type="button"
          disabled={submitting}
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
