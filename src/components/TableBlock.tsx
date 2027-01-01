import type { Element as TableNode } from "hast";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Maximize2, X } from "lucide-react";
import { useI18n } from "../lib/i18n";
import { extractTableMatrixFromDom, matrixToMarkdown, matrixToTsv } from "../lib/structuredFeedback";

function ExpandedTableModal({ rows, onClose }: { rows: string[][]; onClose: () => void }) {
  const { t } = useI18n();
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    el.showModal();
    el.focus({ preventScroll: true });
    return () => el.close();
  }, []);
  return createPortal(<dialog tabIndex={-1} data-expanded-table ref={ref} aria-label={t("table.expand")}
    onCancel={onClose} onKeyDown={e => e.stopPropagation()}
    className="m-auto w-[94vw] max-w-6xl max-h-[90vh] rounded-2xl p-5 bg-white dark:bg-zinc-900 text-zinc-800 dark:text-zinc-100 shadow-xl backdrop:bg-black/30">
    <header className="flex justify-between mb-3 text-sm font-medium">{t("table.size", { cols: rows[0].length, rows: rows.length - 1 })}
      <button onClick={onClose} aria-label={t("close")}><X size={18}/></button>
    </header>
    <div className="overflow-auto max-h-[75vh]">
      <table className="w-full text-left text-sm selectable-text">
        <thead className="sticky top-0 bg-zinc-100 dark:bg-zinc-800"><tr>
          {rows[0].map((cell, i) => <th key={i} className="p-3 min-w-32">{cell}</th>)}
        </tr></thead>
        <tbody>{rows.slice(1).map((row, i) => <tr key={i} className="border-b border-zinc-500/15">
          {row.map((cell, j) => <td key={j} className="p-3 align-top">{cell}</td>)}
        </tr>)}</tbody>
      </table>
    </div>
  </dialog>, document.body);
}

// Reuse the initial dimensions of cached syntax nodes, then remeasure the
// current viewport. Never retain a table element or a stale copy of its text.
type Dimensions = { cols: number; rows: number; wide: boolean };
const dimensions = new WeakMap<TableNode, Dimensions>();

// A stable component type keeps an open inspection snapshot mounted across stream renders.
export function TableBlock({ children, node }: { children?: ReactNode; node?: TableNode }) {
  const { t } = useI18n();
  const table = useRef<HTMLTableElement>(null);
  const [meta, setMeta] = useState(() => (node && dimensions.get(node)) ?? { cols: 0, rows: 0, wide: false });
  const [expanded, setExpanded] = useState<string[][]>();
  const [copy, setCopy] = useState<"tsv" | "md" | "error">();
  const timer = useRef<number>(undefined);
  useLayoutEffect(() => () => window.clearTimeout(timer.current), []);
  useLayoutEffect(() => {
    const el = table.current!, parent = el.parentElement!;
    const measure = () => {
      const cols = el.rows[0]?.cells.length ?? 0;
      const rows = Math.max(0, el.rows.length - 1);
      const wide = cols >= 4 || parent.scrollWidth > parent.clientWidth;
      if (node) dimensions.set(node, { cols, rows, wide });
      setMeta(m => m.cols === cols && m.rows === rows && m.wide === wide ? m : { cols, rows, wide });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(parent);
    observer.observe(el);
    return () => observer.disconnect();
  }, [children, node]);
  const copyAs = async (kind: "tsv" | "md") => {
    const rows = extractTableMatrixFromDom(table.current!);
    try {
      await navigator.clipboard.writeText(kind === "tsv" ? matrixToTsv(rows) : matrixToMarkdown(rows));
      setCopy(kind);
    } catch { setCopy("error"); }
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopy(undefined), 1600);
  };
  return <div data-table-block className="group/table my-3 rounded-xl overflow-hidden border border-black/[0.08] dark:border-white/10">
    {expanded && <ExpandedTableModal rows={expanded} onClose={() => setExpanded(undefined)}/>}
    <div data-table-toolbar className="flex flex-wrap items-center gap-2 px-3 py-1.5 text-[11px] select-none text-zinc-500 dark:text-zinc-400">
      <span className="mr-auto font-mono" role="status">{copy === "error" ? t("table.error") : meta.cols ? t("table.size", { cols: meta.cols, rows: meta.rows }) : ""}</span>
      <div className="flex flex-wrap gap-3 opacity-0 group-hover/table:opacity-100 focus-within:opacity-100 transition-opacity">
        <button className="hover:underline" onClick={() => void copyAs("tsv")}>{copy === "tsv" ? t("message.copied") : t("message.copy")} TSV</button>
        <button className="hover:underline" onClick={() => void copyAs("md")}>{copy === "md" ? t("message.copied") : t("message.copy")} Markdown</button>
        {meta.wide && <button className="inline-flex items-center gap-1 hover:underline" onClick={() => setExpanded(extractTableMatrixFromDom(table.current!))}>
          <Maximize2 size={11}/>{t("table.expand")}
        </button>}
      </div>
    </div>
    <div className="overflow-x-auto">
      <table ref={table} className="w-full text-left border-collapse text-xs">{children}</table>
    </div>
  </div>;
}
