import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { useI18n } from "../lib/i18n";
import type { ChatThread } from "../types";

const previewCommand = "hermes sessions repair-profiles --legacy-main rekey --json";
const action = "rounded-md px-2 py-1 bg-zinc-500/10 hover:bg-zinc-500/20 text-xs";
const range = "198.18.0.0/16";

export function MountFailure({ thread, error, legacyHint, retry }: {
  thread: ChatThread | null; error: string; legacyHint: boolean; retry: () => void;
}) {
  const { t, locale } = useI18n();
  const [copy, setCopy] = useState<"copy" | "copied" | "failed">("copy");
  useEffect(() => {
    if (copy === "copy") return;
    const timer = window.setTimeout(() => setCopy("copy"), 2400);
    return () => window.clearTimeout(timer);
  }, [copy]);
  const messages = thread?.readOnly ? thread.messages : [];
  const time = messages[messages.length - 1]?.createdAt || thread?.updatedAt;
  return <>
    <div role="alert" className="mx-6 py-2 text-xs leading-5 break-words text-amber-700 dark:text-amber-400">
      {error} <button className="underline" onClick={retry}>{t("sidebar.retry")}</button>
      {legacyHint && <div className="my-2 space-y-1 text-zinc-600 dark:text-zinc-300">
        <p>{t("cron.rekeyHelp")}</p>
        <button className={action} title={previewCommand} onClick={async () => {
          try { await navigator.clipboard.writeText(previewCommand); setCopy("copied"); }
          catch { setCopy("failed"); }
        }}>{t(`cron.${copy}`)}</button>
      </div>}
      {!!messages.length && <p>{t("cron.cached", { time: time ? new Date(time).toLocaleString(locale) : "—" })}</p>}
    </div>
    {!!messages.length && <div data-readonly-cache className="flex-1 overflow-y-auto px-6 selectable-text">
      {messages.map(row => <p key={row.id} className="my-3 whitespace-pre-wrap break-words">
        {row.presentation === "notice" && <strong>{t(row.producer === "cron" ? "cron.source" : "cron.system")} · </strong>}
        {row.content}
      </p>)}
    </div>}
  </>;
}

export interface ProxyScope { profileId: string; botId: string }

export function isBlockedMonitor(reason?: string | null) {
  return reason === "monitor_blocked" || !!reason?.includes("monitor_url blocked: private/internal or unsafe destination");
}

export function MonitorHelp({ scope }: { scope?: ProxyScope }) {
  const { t } = useI18n();
  const [writable, setWritable] = useState(false);
  const [phase, setPhase] = useState<"idle" | "confirm" | "saving" | "saved" | "already" | "failed">("idle");
  useEffect(() => {
    let live = true;
    setWritable(false);
    setPhase("idle");
    if (scope) void invoke<boolean>("can_configure_profile_proxy", { ...scope })
      .then(ok => { if (live && ok === true) setWritable(true); }).catch(() => {});
    return () => { live = false; };
  }, [scope?.profileId, scope?.botId]);
  const write = async () => {
    if (!scope || !writable || phase !== "confirm") return;
    setPhase("saving");
    try {
      const result = await invoke<{ changed: boolean; alreadyConfigured: boolean }>(
        "allow_profile_fake_ip_range", { ...scope });
      setPhase(result.changed ? "saved" : result.alreadyConfigured ? "already" : "failed");
    } catch { setPhase("failed"); }
  };
  return <div data-monitor-help className="mt-2 space-y-1 text-xs leading-5 text-zinc-600 dark:text-zinc-300">
    <p>{t("cron.proxyHelp")}</p>
    {scope && writable && (phase === "confirm" ? <div className="rounded-lg p-2 bg-amber-500/10 space-y-2">
      <p>{t("cron.proxyConfirm", { range, bot: scope.botId, node: scope.profileId })}</p>
      <button className={action} onClick={() => setPhase("idle")}>{t("settings.nodes.cancel")}</button>{" "}
      <button className={action} data-confirm-proxy onClick={write}>{t("cron.proxyWrite")}</button>
    </div> : <>
      <button className={action} data-allow-proxy disabled={phase === "saving"}
        onClick={() => setPhase("confirm")}>{t("cron.proxyAllow", { range })}</button>
      {phase !== "idle" && <p role="status">{t(`cron.${phase}`)}</p>}
    </>)}
  </div>;
}
