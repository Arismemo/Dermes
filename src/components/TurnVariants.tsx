import { useLayoutEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Pencil } from "lucide-react";
import { useI18n } from "../lib/i18n";
import { makeSnippet, validatePaste } from "../lib/pastedSnippets";
import { editableTurn, getTurnVariantCarousel } from "../lib/turnVariants";
import type { ChatThread, ComposerAttachment } from "../types";
import { EditDialog } from "./PastedSnippetModal";

export interface VariantActions {
  thread: ChatThread;
  rows: ChatThread[];
  canEdit: boolean;
  editingTurnIndex: number | null;
  setEditingTurnIndex: (index: number | null) => void;
  onOpen: (thread: ChatThread) => void;
  onRewrite: (text: string, attachments: ComposerAttachment[], index: number) => void;
}

function RewriteDialog({ actions, index, close }: { actions: VariantActions; index: number; close: () => void }) {
  const { t } = useI18n();
  const message = actions.thread.messages[index];
  const field = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = field.current!;
    el.focus({ preventScroll: true });
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  const [text, setText] = useState(message.content);
  const [snippets, setSnippets] = useState(message.pastedSnippets ?? []);
  const error = [text, ...snippets.map(s => s.content)].map(validatePaste).find(Boolean);
  const disabled = !!error || !text.trim() || text.trim().toLowerCase() === "/compact";
  const submit = () => {
    if (disabled) return;
    actions.onRewrite(text, snippets.filter(s => s.content.trim()).map(s => makeSnippet(s.content)), index);
    close();
  };
  return <EditDialog title={t("variant.edit")} onClose={close} onSubmit={submit}>
    <textarea ref={field} className="editor-text h-32" value={text} onChange={e => setText(e.target.value)}/>
    {snippets.map((s, i) => <label key={s.id} className="block text-xs">
      PASTED · {s.truncated ? t("paste.short") : s.preview}
      <textarea className="editor-text mt-1 h-24 font-mono" value={s.content}
        onChange={e => setSnippets(snippets.map(a => a === s ? { ...s, content: e.target.value } : a))}/>
    </label>)}
    {(!!message.attachedFiles?.length || !!message.images?.length || !!message.contextRefs?.length || !!message.feedback) &&
      <p className="text-xs">{t("variant.attach")}</p>}
    {error && <p role="alert">{t(error)}</p>}
    <div className="text-right"><button className="editor-save" disabled={disabled} onClick={submit}>
      {t("variant.submit")} ⌘↵
    </button></div>
  </EditDialog>;
}

export function TurnVariants({ actions, index }: { actions: VariantActions; index: number }) {
  const { t } = useI18n();
  const { editingTurnIndex, setEditingTurnIndex } = actions;
  const { rows, thread, canEdit, onOpen } = actions;
  // Keep the row's height stable while a foreground mount verifies access.
  const editable = editableTurn(thread, index);
  const versions = getTurnVariantCarousel(rows, thread, index);
  if (!editable && !versions) return null;
  const go = (id: string | null) => {
    const sibling = rows.find(r => r.id === id);
    if (sibling) onOpen(sibling);
  };
  return <div className="flex items-center gap-2 text-[11px] text-zinc-500 dark:text-zinc-400">
    {editable && <button disabled={!canEdit} data-edit-turn={index} onClick={() => setEditingTurnIndex(index)}
      className="flex gap-1 items-center opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:text-zinc-800 dark:hover:text-white">
      <Pencil size={11}/>{t("variant.edit")}
    </button>}
    {editingTurnIndex === index && editable && canEdit && <RewriteDialog actions={actions} index={index} close={() => setEditingTurnIndex(null)}/>}
    {versions && <span data-variants className="flex items-center gap-1 tabular-nums">
      <button aria-label={t("variant.prev")} className="disabled:opacity-30" disabled={!versions.prevThreadId}
        onClick={() => go(versions.prevThreadId)}><ChevronLeft size={14}/></button>
      {versions.currentIndex} / {versions.total}
      <button aria-label={t("variant.next")} className="disabled:opacity-30" disabled={!versions.nextThreadId}
        onClick={() => go(versions.nextThreadId)}><ChevronRight size={14}/></button>
    </span>}
  </div>;
}
