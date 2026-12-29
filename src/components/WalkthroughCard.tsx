import { useEffect, useState } from "react";
import { ChevronRight, Check, AlertTriangle, Terminal } from "lucide-react";
import { useI18n } from "../lib/i18n";
import type { WalkthroughDigest } from "../lib/agenticDigest";

export function WalkthroughCard({ digest, onRollback }: { digest: WalkthroughDigest; onRollback?: (focusFilePath?: string) => void }) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const [closing, setClosing] = useState(false);
  useEffect(() => {
    if (!closing) return;
    const timer = window.setTimeout(() => setClosing(false), 210);
    return () => window.clearTimeout(timer);
  }, [closing]);
  const { mutatedFiles: files, latestVerification: run } = digest;
  const fileLink = (path: string, label = path) => onRollback
    ? <button type="button" className="hover:underline text-left" title={path} onClick={() => onRollback(path)}>{label}</button>
    : label;
  const Icon = run?.verdict === "passed" ? Check : run?.verdict === "issue" ? AlertTriangle : Terminal;
  return <section data-walkthrough className="my-2 rounded-xl border border-zinc-500/15 px-3 py-2 text-xs text-zinc-600 dark:text-zinc-300">
    <div className="flex items-center gap-2">
      <span className="font-medium shrink-0">{t("walk.title")}</span>
      {!!files.length && <button className="shrink-0 inline-flex items-center hover:underline" aria-expanded={expanded}
        onClick={() => {
          setClosing(expanded && typeof window !== "undefined" && !window.matchMedia("(prefers-reduced-motion: reduce)").matches);
          setExpanded(!expanded);
        }}>
        <ChevronRight size={12} className={"shrink-0 transition-transform duration-150 " + (expanded ? "rotate-90" : "")}/>
        <span className="truncate">{t("walk.files", { n: files.length })}</span>
      </button>}
      {!!files.length && <span className="truncate">({files.slice(0, 2).map((path, i) =>
        <span key={path}>{i > 0 && ", "}{fileLink(path, path.split(/[/\\]/).pop())}</span>
      )}{files.length > 2 && " +" + (files.length - 2)})</span>}
      {run && <span data-verdict={run.verdict} className="inline-flex min-w-0 items-center gap-1 data-[verdict=passed]:text-emerald-700 dark:data-[verdict=passed]:text-emerald-300 data-[verdict=issue]:text-amber-700 dark:data-[verdict=issue]:text-amber-300">
        <Icon size={13} className="shrink-0"/>
        <span className="truncate">{t("walk.verify")} {run.commandLabel} ({t(`walk.${run.verdict}`)})</span>
      </span>}
      {onRollback && <button className="ml-auto shrink-0 hover:underline" onClick={() => onRollback(files.length === 1 ? files[0] : undefined)}>{t("walk.review")}</button>}
    </div>
    <div className="trace-collapse-grid" data-expanded={expanded}
      onTransitionEnd={e => {
        if (e.target === e.currentTarget && e.propertyName === "grid-template-rows" && !expanded) setClosing(false);
      }}>
      <div className="trace-collapse-inner" inert={!expanded}>
        {(expanded || closing) && <ul className="mt-2 space-y-1 font-mono break-all selectable-text">{files.map(p => <li key={p}>{fileLink(p)}</li>)}</ul>}
      </div>
    </div>
  </section>;
}
