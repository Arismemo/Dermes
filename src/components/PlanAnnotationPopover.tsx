import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { useI18n } from "../lib/i18n";
import { validatePaste } from "../lib/pastedSnippets";
import type { PlanAnnotationItem } from "../lib/structuredFeedback";

export function PlanAnnotationPopover({ anchor, item, onSave, onClose }: {
  anchor: DOMRect; item: PlanAnnotationItem; onSave: (item: PlanAnnotationItem) => void; onClose: () => void;
}) {
  const { t } = useI18n();
  const ref = useRef<HTMLDialogElement>(null);
  const [comment, setComment] = useState(item.comment);
  const error = validatePaste(comment) || validatePaste(item.excerpt);
  useLayoutEffect(() => {
    const el = ref.current!;
    el.showModal();
    const place = () => {
      el.style.left = Math.max(8, Math.min(innerWidth - el.offsetWidth - 8, anchor.right - el.offsetWidth)) + "px";
      el.style.top = Math.max(8, anchor.bottom + el.offsetHeight + 16 > innerHeight
        ? Math.min(innerHeight - el.offsetHeight - 8, anchor.top - el.offsetHeight - 8) : anchor.bottom + 8) + "px";
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(el);
    window.addEventListener("resize", place);
    return () => { observer.disconnect(); window.removeEventListener("resize", place); el.close(); };
  }, [anchor]);
  return createPortal(<dialog ref={ref} data-plan-popover aria-label={t("note.add")} onCancel={onClose}
    onKeyDown={e => { e.stopPropagation(); if (e.key === "Enter" && e.nativeEvent.isComposing) e.preventDefault(); }}
    className="fixed m-0 w-96 max-w-[94vw] rounded-2xl shadow-xl ring-1 ring-zinc-500/20 p-3 backdrop:bg-black/10 bg-white dark:bg-zinc-900 text-zinc-800 dark:text-zinc-100 text-sm">
    <div className="flex items-center gap-2 mb-2 text-xs text-zinc-500 dark:text-zinc-400">
      <span className="flex-1 truncate">{item.excerpt}</span>
      <button onClick={onClose} aria-label={t("close")}><X size={15}/></button>
    </div>
    <form className="flex gap-2" onSubmit={e => {
      e.preventDefault();
      if (!error && comment.trim()) onSave({ ...item, comment: comment.trim() });
    }}>
      <input type="text" className="editor-text min-w-0 flex-1" autoFocus maxLength={1600} value={comment}
        aria-label={t("note.add")} placeholder={t("note.add")} onChange={e => setComment(e.target.value)}/>
      <button className="editor-save" disabled={!!error || !comment.trim()}>{t("paste.save")}</button>
    </form>
    {error && <p role="alert">{t(error)}</p>}
  </dialog>, document.body);
}
