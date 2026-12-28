import { useLayoutEffect, useRef, useState } from "react";
import { Archive, ArchiveRestore, Trash2 } from "lucide-react";
import { useI18n } from "../lib/i18n";
import { threadLabels } from "../lib/threadLabels";
import type { ChatThread } from "../types";

export type ActionTarget = { key: string; x: number; y: number; origin: HTMLElement };

export function ThreadActions({ target, thread, archived, onArchive, onDelete, onClose }: {
  target: ActionTarget; thread: ChatThread; archived: boolean;
  onArchive: () => void; onDelete: () => void; onClose: () => void;
}) {
  const { locale, t } = useI18n();
  const labels = threadLabels[locale];
  const [confirm, setConfirm] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => {
      el.close();
      if (target.origin.isConnected) target.origin.focus({ preventScroll: true });
    };
  }, [target]);
  useLayoutEffect(() => {
    const el = dialog.current!;
    const position = () => {
      const { width, height } = el.getBoundingClientRect();
      el.style.left = Math.max(8, Math.min(target.x, innerWidth - width - 8)) + "px";
      el.style.top = Math.max(8, Math.min(target.y, innerHeight - height - 8)) + "px";
    };
    position();
    window.addEventListener("resize", position);
    el.querySelector("button")?.focus();
    return () => window.removeEventListener("resize", position);
  }, [target, confirm]);
  const action = "flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-black/5 dark:hover:bg-white/10";
  return <dialog ref={dialog} data-thread-actions="" aria-label={confirm ? labels.confirm : labels.actions}
    aria-describedby={confirm ? "thread-delete-scope" : undefined}
    className={"fixed m-0 max-w-[calc(100vw-16px)] max-h-[calc(100vh-16px)] overflow-auto rounded-xl border border-black/10 dark:border-white/15 bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-xl text-[13px] backdrop:bg-transparent " + (confirm ? "w-80 p-4" : "p-1 min-w-36")}
    onCancel={e => { e.preventDefault(); onClose(); }}
    onClick={e => { if (e.target === e.currentTarget) onClose(); }}
    onContextMenu={e => e.preventDefault()}
    onKeyDown={e => {
      e.stopPropagation();
      if (e.key === "Escape") { e.preventDefault(); onClose(); }
      if (!confirm && ["ArrowDown", "ArrowUp"].includes(e.key)) {
        e.preventDefault();
        const buttons = Array.from(e.currentTarget.querySelectorAll("button"));
        buttons[(buttons.indexOf(document.activeElement as HTMLButtonElement) + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length].focus();
      }
    }}>
    {confirm ? <div>
      <p className="truncate font-medium">{thread.title}</p>
      <p id="thread-delete-scope" className="my-3">{thread.remoteSessionId ? labels.remote : labels.local} {thread.branchGroupId && t("variant.delete")}</p>
      <div className="flex flex-wrap justify-end gap-2">
        <button className={action} onClick={onClose}>{labels.cancel}</button>
        <button className={action + " text-red-600 dark:text-red-400"} onClick={onDelete}>{labels.confirm}</button>
      </div>
    </div> : <div className="flex flex-col">
      {!thread.archived && <button className={action} onClick={onArchive}>
        {archived ? <ArchiveRestore size={14}/> : <Archive size={14}/>}
        {archived ? labels.restore : labels.archive}
      </button>}
      <button className={action + " text-red-600 dark:text-red-400"} onClick={() => setConfirm(true)}>
        <Trash2 size={14}/>{labels.remove}
      </button>
    </div>}
  </dialog>;
}
