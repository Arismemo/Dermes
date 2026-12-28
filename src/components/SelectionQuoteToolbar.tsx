import { useEffect, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../lib/i18n";
import { normalizeSelectionQuote } from "../lib/structuredFeedback";
import { validatePaste } from "../lib/pastedSnippets";
import { useLatest } from "../hooks/shared";

function selection(root: HTMLElement) {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount !== 1 || document.querySelector("dialog[open]")) return;
  const range = sel.getRangeAt(0);
  const node = range.commonAncestorContainer;
  const prose = (node instanceof Element ? node : node.parentElement)?.closest(".assistant-prose.selectable-text");
  if (!prose || !root.contains(prose)) return;
  const controls = "button, input, textarea, [data-addition], [data-table-toolbar], [data-annotation], [contenteditable=true]";
  if (Array.from(prose.querySelectorAll(controls)).some(el => range.intersectsNode(el))) return;
  const raw = sel.toString();
  if (validatePaste(raw)) return;
  const text = normalizeSelectionQuote(raw);
  if (!text) return;
  const rect = range.getBoundingClientRect();
  const viewport = root.getBoundingClientRect();
  if (rect.bottom < viewport.top || rect.top > viewport.bottom) return;
  return { text, left: Math.max(85, Math.min(innerWidth - 85, rect.left + rect.width / 2)), top: Math.max(40, rect.top - 8) };
}

export function SelectionQuoteToolbar({ root, onQuote }: {
  root: RefObject<HTMLDivElement | null>; onQuote: (text: string) => void;
}) {
  const { t } = useI18n();
  const [position, setPosition] = useState<ReturnType<typeof selection>>();
  const latest = useLatest(onQuote);
  const submit = () => {
    const selected = root.current && selection(root.current);
    if (!selected) return;
    window.getSelection()?.removeAllRanges();
    setPosition(undefined);
    latest.current(selected.text);
  };
  useEffect(() => {
    const el = root.current!;
    const update = () => setPosition(selection(el));
    const hide = () => setPosition(undefined);
    const changed = () => { if (window.getSelection()?.isCollapsed) hide(); };
    const shortcut = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing && !event.defaultPrevented &&
          document.querySelector("[data-quote-selection]") && selection(el)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        window.getSelection()?.removeAllRanges();
        hide();
        return;
      }
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.altKey || event.ctrlKey ||
          !event.metaKey || !(event.shiftKey ? event.key === ">" || event.code === "Period" : event.key === "'")) return;
      if (!selection(el)) return;
      event.preventDefault();
      if (!event.repeat) submit();
    };
    el.addEventListener("mouseup", update);
    document.addEventListener("keyup", update);
    document.addEventListener("selectionchange", changed);
    window.addEventListener("keydown", shortcut, true);
    window.addEventListener("resize", hide);
    el.addEventListener("scroll", hide, true);
    return () => {
      el.removeEventListener("mouseup", update);
      document.removeEventListener("keyup", update);
      document.removeEventListener("selectionchange", changed);
      window.removeEventListener("keydown", shortcut, true);
      window.removeEventListener("resize", hide);
      el.removeEventListener("scroll", hide, true);
    };
  }, [root]);
  return position && createPortal(<button data-quote-selection type="button"
    onMouseDown={e => e.preventDefault()} onClick={submit} title="⌘⇧> · ⌘'"
    style={{ left: position.left, top: position.top }}
    className="fixed z-50 -translate-x-1/2 -translate-y-full rounded-full px-3 py-1.5 text-xs font-medium bg-white/90 dark:bg-zinc-800/90 text-zinc-900 dark:text-zinc-100 shadow-lg ring-1 ring-zinc-500/20 backdrop-blur-md">
    ↳ {t("quote.ask")}
  </button>, document.body);
}
