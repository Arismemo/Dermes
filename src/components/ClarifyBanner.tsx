import { useI18n } from "../lib/i18n";
import React, { useEffect, useState } from "react";
import { HelpCircle, Send } from "lucide-react";
import type { PendingClarify } from "../types";

interface ClarifyBannerProps {
  clarify: PendingClarify;
  queuedCount?: number;
  onRespond: (clarify: PendingClarify, answer: string) => void;
}

export const ClarifyBanner: React.FC<ClarifyBannerProps> = ({
  clarify,
  queuedCount = 0,
  onRespond,
}) => {
  const { t } = useI18n();
  const [text, setText] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setSubmitting(Boolean(clarify.sending));
  }, [clarify.sending, clarify.resolved]);

  useEffect(() => {
    setText("");
    setSelected([]);
    setSubmitting(false);
  }, [clarify.promptId]);

  if (clarify.resolved) {
    return null;
  }

  const busy = submitting || Boolean(clarify.sending);
  const choices = clarify.choices ?? [];
  const combinedAnswer = () => {
    const parts = [...selected];
    if (text.trim()) parts.push(text.trim());
    return parts.join(", ");
  };

  const submitAnswer = (value: string) => {
    if (busy) return;
    setSubmitting(true);
    onRespond(clarify, value);
  };

  const toggleChoice = (option: string) => {
    if (busy) return;
    if (!clarify.multiSelect) {
      submitAnswer(option);
      return;
    }
    setSelected((prev) =>
      prev.includes(option) ? prev.filter((item) => item !== option) : [...prev, option]
    );
  };

  const canSend = clarify.multiSelect
    ? selected.length > 0 || text.trim().length > 0
    : text.trim().length > 0;

  return (
    <div
      data-pending-clarify
      className="approval-card-motion my-2.5 rounded-xl border border-amber-500/30 bg-amber-500/[0.07] dark:bg-amber-500/[0.1] px-3.5 py-2.5 text-xs select-none"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-start gap-2 min-w-0">
          <HelpCircle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
          <div className="min-w-0">
            <div className="font-medium text-zinc-900 dark:text-zinc-100">
              {t("clarify.title")}
            </div>
            {clarify.question && (
              <p className="mt-1 text-zinc-700 dark:text-zinc-200 whitespace-pre-wrap break-words selectable-text">
                {clarify.question}
              </p>
            )}
          </div>
        </div>
        {queuedCount > 0 && (
          <span className="shrink-0 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10.5px] text-amber-800 dark:text-amber-200">
            {t("approval.queuedMore", { n: queuedCount })}
          </span>
        )}
      </div>

      {choices.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {choices.map((option) => {
            const active = selected.includes(option);
            return (
              <button
                key={option}
                type="button"
                disabled={busy}
                aria-pressed={clarify.multiSelect ? active : undefined}
                onClick={() => toggleChoice(option)}
                className={`px-2.5 py-1 rounded-lg border transition-colors disabled:opacity-40 ${
                  active
                    ? "border-amber-500 bg-amber-500/20 text-zinc-900 dark:text-zinc-100 font-medium"
                    : "border-black/[0.08] dark:border-white/[0.12] bg-white/70 dark:bg-white/[0.06] text-zinc-700 dark:text-zinc-200 hover:bg-black/[0.05] dark:hover:bg-white/[0.12]"
                }`}
              >
                {option}
              </button>
            );
          })}
        </div>
      )}

      <div className="mt-2.5 flex items-center gap-1.5">
        <input
          type="text"
          value={text}
          disabled={busy}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "Enter" && canSend) {
              e.preventDefault();
              submitAnswer(clarify.multiSelect ? combinedAnswer() : text.trim());
            }
          }}
          placeholder={t("clarify.placeholder")}
          className="flex-1 min-w-0 rounded-lg border border-black/[0.09] dark:border-white/[0.12] bg-white/85 dark:bg-zinc-900/80 px-2.5 py-1 text-xs text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 selectable-text disabled:opacity-50"
        />
        <button
          type="button"
          disabled={busy || !canSend}
          onClick={() => submitAnswer(clarify.multiSelect ? combinedAnswer() : text.trim())}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900 font-medium hover:opacity-90 disabled:opacity-35 transition-opacity shrink-0"
        >
          <Send className="w-3 h-3" />
          <span>{t("clarify.submit")}</span>
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => submitAnswer("")}
          className="px-2 py-1 rounded-lg text-zinc-500 dark:text-zinc-400 hover:bg-black/[0.05] dark:hover:bg-white/[0.08] disabled:opacity-40 transition-colors shrink-0"
        >
          {t("clarify.skip")}
        </button>
      </div>
    </div>
  );
};
