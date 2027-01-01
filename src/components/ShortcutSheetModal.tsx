import { useLayoutEffect, useRef } from "react";
import { X } from "lucide-react";
import { useI18n, type TranslationKey } from "../lib/i18n";
import { icon } from "./settings/styles";

const groups: [TranslationKey, [string, TranslationKey][]][] = [
  ["learn.nav", [["⌘K","shortcut.commands"], ["⌘B","shortcut.sidebar"], ["⌘1–9","shortcut.switch"],
    ["⌘[","shortcut.back"], ["⌘]","shortcut.forward"], ["⌘N","shortcut.new"], ["⌘⇧N","palette.defaultChat"]]],
  ["learn.chat", [["⌘M","shortcut.compute"], ["⌘I","shortcut.inspector"], ["⌘⇧P","plan.label"], ["⌘⇧> / ⌘'","quote.ask"],
    ["Y / S / N","learn.approval"], ["Esc","learn.esc"]]],
  ["learn.review", [["⌘F","shortcut.find"], ["⌘⇧E","shortcut.export"], ["⌘,","app.settings"],
    ["⌘⇧,","shortcut.config"], ["⌘/","learn.title"]]],
];

export function ShortcutSheetModal({ close }: { close: () => void }) {
  const { t } = useI18n();
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    el.showModal();
    el.focus({ preventScroll: true });
    return () => el.close();
  }, []);
  return <dialog tabIndex={-1} ref={ref} data-shortcut-sheet aria-label={t("learn.title")}
    className="m-auto max-w-3xl w-[calc(100%-2rem)] p-5 rounded-2xl bg-white/95 dark:bg-zinc-900/95 text-zinc-800 dark:text-zinc-100 text-xs backdrop-blur-xl shadow-2xl backdrop:bg-black/30"
    onMouseDown={e => { if (e.target === e.currentTarget) close(); }}
    onCancel={e => { e.preventDefault(); close(); }}
    onKeyDown={e => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat && !e.nativeEvent.isComposing && e.keyCode !== 229) close();
    }}>
    <div className="flex items-center justify-between mb-3">
      <h2 className="text-sm font-medium">{t("learn.title")}</h2>
      <button className={icon} aria-label={t("close")} onClick={close}><X size={16}/></button>
    </div>
    <div className="grid grid-cols-3 gap-3">
      {(["steer", "peek", "mention"] as const).map(key =>
        <p key={key} className="rounded-xl p-3 leading-relaxed bg-zinc-500/[.07]">{t(`learn.${key}`)}</p>)}
      {groups.map(([title, rows]) => <section className="min-w-0 p-1" key={title}>
        <h3 className="font-medium pb-2">{t(title)}</h3>
        {rows.map(([keys,label]) => <div key={keys} className="flex items-center gap-1 justify-between py-1.5 text-[11px]">
          {t(label)}<kbd className="shrink-0 rounded-md px-1.5 py-0.5 border border-zinc-500/20">{keys}</kbd>
        </div>)}
      </section>)}
    </div>
    <p className="text-zinc-500 mt-2 text-[11px]">{t("learn.link")}</p>
  </dialog>;
}
