import { useState } from "react";
import { ChevronRight, Check, AlertTriangle, Terminal } from "lucide-react";
import { useI18n } from "../lib/i18n";
import type { WalkthroughDigest } from "../lib/agenticDigest";

export function WalkthroughCard({ digest, onRollback }: { digest: WalkthroughDigest; onRollback?: () => void }) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const { mutatedFiles: files, latestVerification: run } = digest;
  const names = files.slice(0, 2).map(p => p.split(/[/\\]/).pop()).join(", ");
  const Icon = run?.verdict === "passed" ? Check : run?.verdict === "issue" ? AlertTriangle : Terminal;
  return <section data-walkthrough className="my-2 rounded-xl border border-zinc-500/15 px-3 py-2 text-xs text-zinc-600 dark:text-zinc-300">
    <div className="flex items-center gap-2">
      <span className="font-medium shrink-0">{t("walk.title")}</span>
      {!!files.length && <button className="min-w-0 inline-flex items-center hover:underline" aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}>
        <ChevronRight size={12} className={"shrink-0 " + (expanded ? "rotate-90" : "")}/>
        <span className="truncate">{t("walk.files", { n: files.length })} ({names}{files.length > 2 && " +" + (files.length - 2)})</span>
      </button>}
      {run && <span data-verdict={run.verdict} className="inline-flex min-w-0 items-center gap-1 data-[verdict=passed]:text-emerald-700 dark:data-[verdict=passed]:text-emerald-300 data-[verdict=issue]:text-amber-700 dark:data-[verdict=issue]:text-amber-300">
        <Icon size={13} className="shrink-0"/>
        <span className="truncate">{t("walk.verify")} {run.commandLabel} ({t(`walk.${run.verdict}`)})</span>
      </span>}
      {onRollback && <button className="ml-auto shrink-0 hover:underline" onClick={onRollback}>{t("walk.review")}</button>}
    </div>
    {expanded && <ul className="mt-2 space-y-1 font-mono break-all selectable-text">{files.map(p => <li key={p}>{p}</li>)}</ul>}
  </section>;
}
