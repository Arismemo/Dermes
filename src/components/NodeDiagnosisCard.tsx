import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { AlertCircle, Check, Copy } from "lucide-react";
import type { ConnectionStatus } from "../types";
import { useI18n } from "../lib/i18n";

/** 与 Rust 侧 `NodeDiagnosticKind` 一一对应 */
type NodeDiagnosticKind =
  | "placeholder_api_key"
  | "local_cli_missing"
  | "local_gateway_stopped"
  | "ssh_tunnel_failed"
  | "auth_rejected"
  | "unknown";

interface NodeDiagnosis {
  kind: NodeDiagnosticKind;
  command?: string;
}

/** 当前节点连不上时的原因与下一步。只展示和复制，不替用户启动任何东西 */
export function NodeDiagnosisCard({ profileId, connection, checking }: {
  profileId: string;
  connection: ConnectionStatus;
  checking: boolean;
}) {
  const { t } = useI18n();
  const [result, setResult] = useState<NodeDiagnosis | null>(null);
  const [copied, setCopied] = useState(false);
  // 每次探活得到新结论后重查一遍；探活途中先保留上一次的说明
  useEffect(() => {
    if (checking) return;
    let live = true;
    invoke<NodeDiagnosis>("diagnose_active_node", { profileId }).then(
      next => { if (live) setResult(next); },
      () => { if (live) setResult({ kind: "unknown" }); }
    );
    return () => { live = false; };
  }, [profileId, connection, checking]);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const command = result?.command;
  return <section role="status" data-node-diagnosis={result?.kind ?? "checking"}
    className="flex gap-2.5 rounded-xl border border-amber-500/25 bg-amber-500/10 p-3 leading-relaxed">
    <AlertCircle size={15} className="mt-0.5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden/>
    {!result ? <p>{t("diagnosis.checking")}</p> : <div className="min-w-0 flex-1 space-y-1.5">
      <h3 className="font-medium">{t(`diagnosis.${result.kind}.title`)}</h3>
      <p className="text-zinc-600 dark:text-zinc-300">{t(`diagnosis.${result.kind}.next`)}</p>
      {result.kind === "unknown" && connection.error &&
        <p className="break-words text-[11px] text-zinc-500 dark:text-zinc-400 selectable-text">{connection.error}</p>}
      {command && <div className="flex items-center gap-2 rounded-lg bg-black/[0.05] dark:bg-black/30 py-1 pl-2.5 pr-1">
        <code className="flex-1 font-mono selectable-text">{command}</code>
        <button type="button" className="inline-flex items-center gap-1 rounded-md px-2 py-1 hover:bg-zinc-500/15"
          onClick={() => void navigator.clipboard.writeText(command).then(() => setCopied(true), () => {})}>
          {copied ? <Check size={13}/> : <Copy size={13}/>}{t(copied ? "diagnosis.copied" : "diagnosis.copy")}
        </button>
      </div>}
    </div>}
  </section>;
}
