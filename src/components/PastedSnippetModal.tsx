import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { useI18n } from "../lib/i18n";
import { validatePaste } from "../lib/pastedSnippets";

export function EditDialog({ title, children, onClose, onSubmit }: {
  title: string; children: ReactNode; onClose: () => void; onSubmit: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const { t } = useI18n();
  useLayoutEffect(() => {
    const el = ref.current!;
    el.showModal();
    el.focus({ preventScroll: true });
    return () => el.close();
  }, []);
  return createPortal(<dialog tabIndex={-1} ref={ref} aria-label={title} onCancel={onClose}
    onKeyDown={e => {
      e.stopPropagation();
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
        e.preventDefault();
        onSubmit();
      }
    }}
    className="m-auto p-5 w-[560px] max-w-[94vw] max-h-[85vh] rounded-2xl shadow-xl backdrop:bg-black/30 bg-white dark:bg-zinc-900 text-zinc-800 dark:text-zinc-100 text-sm space-y-3">
    <header className="flex justify-between font-medium">{title}
      <button onClick={onClose} aria-label={t("close")}><X size={16}/></button>
    </header>
    {children}
  </dialog>, document.body);
}

export function PastedSnippetModal({ initial, onClose, onSave }: {
  initial: string; onClose: () => void; onSave: (value: string, expand: boolean) => void;
}) {
  const { t } = useI18n();
  const [value, setValue] = useState(initial);
  const error = validatePaste(value);
  const save = (expand = false) => { if (!error && value.trim()) onSave(value, expand); };
  return <EditDialog title="PASTED" onClose={onClose} onSubmit={save}>
    <textarea className="editor-text h-[42vh] font-mono" value={value} onChange={e => setValue(e.target.value)}/>
    {error && <p role="alert">{t(error)}</p>}
    <div className="flex justify-end gap-4">
      <button disabled={!!error || !value.trim()} onClick={() => save(true)}>{t("paste.expand")}</button>
      <button className="editor-save" disabled={!!error || !value.trim()} onClick={() => save()}>{t("paste.save")}</button>
    </div>
  </EditDialog>;
}
