import { useI18n } from "../lib/i18n";
import { createPortal } from "react-dom";
import React, { useState, useEffect, useLayoutEffect, useRef } from "react";
import { Check, Users, X } from "lucide-react";
import { BotSummary } from "../types";
import {
  MAX_ROUNDTABLE_SEATS,
  botAccentHex,
  defaultRoundtableSeats,
  toggleRoundtableSeat,
} from "../lib/bots";

interface RoundtableModalProps {
  open: boolean;
  onClose: () => void;
  bots: BotSummary[];
  /** 议题名称和与会的 2 到 4 位分身 */
  onStartRoundtable: (title: string, participantBotIds: string[]) => void;
}

/** 请 2 到 4 位专家分身围坐讨论同一个问题 */
export const RoundtableModal: React.FC<RoundtableModalProps> = ({
  open,
  onClose,
  bots,
  onStartRoundtable,
}) => {
  const { t } = useI18n();
  const [selected, setSelected] = useState<string[]>([]);
  const [title, setTitle] = useState("");
  const dialogRef = useRef<HTMLDialogElement>(null);
  const topicInputRef = useRef<HTMLInputElement>(null);
  const useModalLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

  // 打开时预选花名册的前三位。只认打开那一下的分身表：后台刷新目录不该改掉用户刚勾的人
  const botsRef = useRef(bots);
  botsRef.current = bots;
  useModalLayoutEffect(() => {
    const el = dialogRef.current;
    if (!open || !el) return;
    const prior = document.activeElement;
    setSelected(defaultRoundtableSeats(botsRef.current));
    setTitle("");
    if (!el.open) el.showModal();
    topicInputRef.current?.focus({ preventScroll: true });
    return () => {
      if (el.open) el.close();
      if (prior instanceof HTMLElement && prior.isConnected) {
        prior.focus({ preventScroll: true });
      }
    };
  }, [open]);

  if (!open) return null;

  const toggle = (id: string) => setSelected((prev) => toggleRoundtableSeat(prev, id));

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (selected.length < 2) return;
    const defaultTitle = t("roundtable.defaultTitle", { agents: selected.map((id) => `@${id}`).join(" · ") });
    onStartRoundtable(title.trim() || defaultTitle, selected);
    onClose();
  };

  const modal = (
    <dialog
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label={t("roundtable.title")}
      tabIndex={-1}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || e.nativeEvent.isComposing || e.keyCode === 229) return;
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) onClose();
      }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="mt-[16vh] mb-auto mx-auto p-0 w-[calc(100%-2rem)] max-w-md rounded-2xl bg-white/95 dark:bg-zinc-900/95 text-zinc-800 dark:text-zinc-100 backdrop-blur-2xl shadow-2xl border border-black/[0.08] dark:border-white/[0.1] overflow-hidden outline-none text-xs select-none backdrop:bg-black/25 dark:backdrop:bg-black/50 backdrop:backdrop-blur-[2px]"
    >
      <form onSubmit={handleSubmit} className="w-full overflow-hidden">
        <div className="flex items-center justify-between px-4 py-3 border-b border-black/[0.06] dark:border-white/[0.08]">
          <div className="flex items-center gap-2 text-sm font-medium text-zinc-800 dark:text-zinc-100">
            <Users className="w-4 h-4 text-zinc-400" />
            <span>{t("roundtable.title")}</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("close")}
            className="p-1 rounded-lg text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-3">
          <input
            ref={topicInputRef}
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={t("roundtable.topic")}
            className="w-full px-3 py-1.5 rounded-lg border border-black/[0.1] dark:border-white/[0.12] bg-white dark:bg-zinc-900 focus:outline-none"
          />

          <div className="space-y-1 max-h-56 overflow-y-auto">
            {bots.map((bot) => {
              const checked = selected.includes(bot.id);
              return (
                <button
                  key={bot.id}
                  type="button"
                  onClick={() => toggle(bot.id)}
                  className={`w-full flex items-center justify-between px-3 py-2 rounded-xl text-left transition-colors ${
                    checked
                      ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                      : "text-zinc-700 dark:text-zinc-300 hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
                  }`}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <span
                      className="w-2.5 h-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: botAccentHex(bot.id) }}
                    />
                    <span className="font-medium truncate">{bot.name}</span>
                    <span className="font-mono opacity-60 truncate">@{bot.id}</span>
                  </span>
                  {checked && <Check className="w-3.5 h-3.5 shrink-0" />}
                </button>
              );
            })}
          </div>

          <div className="flex items-center justify-between gap-3 pt-1">
            <span className="text-[11px] text-zinc-400">
              {t("roundtable.seats", { count: selected.length, limit: MAX_ROUNDTABLE_SEATS })}
            </span>
            <button
              type="submit"
              disabled={selected.length < 2}
              className="px-3.5 py-1.5 rounded-lg bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900 font-medium disabled:opacity-30 shrink-0"
            >
              {t("roundtable.enter")}
            </button>
          </div>
        </div>
      </form>
    </dialog>
  );
  return typeof document !== "undefined" ? createPortal(modal, document.body) : modal;
};
