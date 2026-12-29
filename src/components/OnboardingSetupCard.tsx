import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Copy, RefreshCw, Stethoscope, Terminal } from "lucide-react";
import { useI18n, type Translator } from "../lib/i18n";
import { icon, note, primary } from "./settings/styles";

interface DoctorReport {
  kind: "healthy" | "timeout" | "credentials" | "local_cli_missing" | "local_gateway_stopped"
    | "placeholder_api_key" | "auth_rejected" | "ssh_tunnel_failed" | "unknown";
  localCliFound: boolean;
  isLocalProfile: boolean;
  multiplexMissing: boolean;
  recommendedCommand?: string | null;
  latencyMs?: number;
  modelCount?: number;
  engine?: string;
  steps: { id: "reachability" | "engine" | "auth" | "catalog"; status: "pass" | "warn" | "fail" | "skipped" }[];
}

function explanation(t: Translator, report: DoctorReport) {
  const { kind } = report;
  if (kind === "timeout" || kind === "healthy" || kind === "credentials") return t(`doctor.${kind}`);
  return t(`diagnosis.${kind}.title`) + " · " +
    (kind === "local_gateway_stopped" ? t("doctor.found") : t(`diagnosis.${kind}.next`));
}

function runDoctor(profileId: string) {
  return invoke<DoctorReport>("run_connection_doctor", { profileId });
}

export function OnboardingSetupCard({ profileId, connectionError, retry, dismiss, settings, notify, paused }: {
  profileId: string; connectionError?: string | null; retry: (silent: boolean) => Promise<void>; dismiss: () => void;
  settings: () => void; notify: (text: string) => void; paused: boolean;
}) {
  const { t } = useI18n();
  const [report, setReport] = useState<DoctorReport>();
  const [failed, setFailed] = useState(false);
  const [copied, setCopied] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [probing, setProbing] = useState(false);
  const [diagnosing, setDiagnosing] = useState(false);
  const busy = useRef(false);
  const liveRef = useRef(true);
  const doctorSeqRef = useRef(0);

  useEffect(() => {
    liveRef.current = true;
    return () => {
      liveRef.current = false;
      doctorSeqRef.current += 1;
    };
  }, []);

  const refreshDoctor = useCallback(() => {
    const seq = ++doctorSeqRef.current;
    setDiagnosing(true);
    return runDoctor(profileId).then(
      (r) => {
        if (liveRef.current && seq === doctorSeqRef.current && r) {
          setFailed(false);
          setReport(r);
        }
      },
      () => {
        if (liveRef.current && seq === doctorSeqRef.current) setFailed(true);
      }
    ).finally(() => {
      if (liveRef.current && seq === doctorSeqRef.current) setDiagnosing(false);
    });
  }, [profileId]);

  useEffect(() => {
    setReport(undefined);
    setFailed(false);
    void refreshDoctor();
  }, [refreshDoctor, connectionError]);

  const probeOnce = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    setProbing(true);
    try {
      await retry(true);
      if (liveRef.current) await refreshDoctor();
    } finally {
      busy.current = false;
      if (liveRef.current) setProbing(false);
    }
  }, [retry, refreshDoctor]);

  useEffect(() => {
    if (paused) return;
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      void probeOnce();
    }, 2000);
    return () => window.clearInterval(timer);
  }, [probeOnce, paused]);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);
  async function launch() {
    setLaunching(true);
    try {
      await invoke("launch_local_gateway_in_terminal");
      notify(t("doctor.launched"));
    } catch { notify(t("doctor.manual")); }
    finally {
      setLaunching(false);
      if (liveRef.current) void probeOnce();
    }
  }
  const cmd = report?.isLocalProfile && report.recommendedCommand;
  return <section data-onboarding-card className="w-[calc(100%-3rem)] max-w-xl mb-4 p-4 rounded-2xl border border-zinc-500/20 bg-zinc-500/[.035] text-xs space-y-2.5 leading-relaxed max-h-[44vh] overflow-y-auto">
    <div className="flex items-center gap-3 justify-between">
      <h2 className="font-medium text-sm">{t("doctor.title")}</h2>
      <button onClick={dismiss} className={icon}>{t("doctor.dismiss")}</button>
    </div>
    <p role="status">{report ? explanation(t, report) : t(failed ? "doctor.failed" : "doctor.intro")}</p>
    {cmd && <div className="flex items-center gap-2 py-1 px-2.5 rounded-lg bg-zinc-950 text-zinc-100">
      <code className="selectable-text flex-1 break-all">{cmd}</code>
      <button className="flex items-center gap-1 shrink-0 p-1 text-zinc-300 hover:text-white"
        onClick={() => void navigator.clipboard.writeText(cmd).then(() => setCopied(true), () => notify(t("doctor.failed")))}>
        <Copy size={12}/>{t(copied ? "diagnosis.copied" : "diagnosis.copy")}
      </button>
    </div>}
    <div className="flex gap-2 flex-wrap items-center">
      {cmd === "hermes gateway" && report?.localCliFound && report.kind === "local_gateway_stopped" &&
        <button data-launch-gateway disabled={launching} className={primary} onClick={launch}>
          <Terminal size={14}/>{t("doctor.launch")}
        </button>}
      <button className="px-2 py-1.5 rounded-lg bg-zinc-500/10 hover:bg-zinc-500/20" onClick={settings}>
        {t(report?.steps[2]?.status === "fail" ? "doctor.key" : "doctor.nodes")} · ⌘,
      </button>
      <button type="button" data-onboarding-retry onClick={() => void probeOnce()}
        className={note + " ml-auto inline-flex items-center gap-1 hover:text-zinc-700 dark:hover:text-zinc-300"}>
        <RefreshCw size={11} className={probing || diagnosing ? "animate-spin" : ""}/>
        {t("doctor.wait")}
      </button>
    </div>
  </section>;
}

const statusColor = {
  pass: "text-emerald-600 dark:text-emerald-400", warn: "text-amber-600 dark:text-amber-400",
  fail: "text-rose-600 dark:text-rose-400", skipped: "text-zinc-500",
};

export function DoctorPanel({ profileId, busy }: { profileId: string; busy: boolean }) {
  const { t } = useI18n();
  const [report, setReport] = useState<DoctorReport>();
  const [running, setRunning] = useState(false);
  const [message, setMessage] = useState<"failed" | "restart" | "timeout">();
  async function check(enable = false) {
    setRunning(true);
    setMessage(undefined);
    setReport(undefined);
    try {
      if (enable) {
        await invoke("enable_multiplex_config", { profileId });
        setMessage("restart");
      }
      setReport(await runDoctor(profileId));
    } catch (err) { setMessage(err === "timeout" ? "timeout" : "failed"); }
    finally { setRunning(false); }
  }
  return <section data-doctor className="space-y-2">
    <button className={primary} disabled={busy || running} onClick={() => check()}>
      <Stethoscope size={14}/>{t(running ? "diagnosis.checking" : "doctor.check")}
    </button>
    {message && <p role="status">{t(`doctor.${message}`)}</p>}
    {report && <div className="p-3 rounded-xl bg-zinc-500/5 space-y-2">
      <p role="status" className="leading-relaxed">{explanation(t, report)}</p>
      {report.steps.map(s => <div data-step={s.id} data-status={s.status} key={s.id} className="flex items-center gap-2">
        <span>{t(`doctor.${s.id}`)}</span>
        <span className={note + " ml-auto"}>
          {s.id === "reachability" && report.latencyMs != null && `${report.latencyMs} ms`}
          {s.id === "engine" && report.engine}
          {s.id === "catalog" && report.modelCount != null && t("doctor.models", { count: report.modelCount })}
        </span>
        <span className={statusColor[s.status]}>● {t(`doctor.${s.status}`)}</span>
      </div>)}
      {report.isLocalProfile && report.multiplexMissing && report.kind === "healthy" &&
        <div className="flex items-center gap-2 flex-wrap">
          <span className={note}>{t("doctor.routing")}</span>
          <button data-enable-routing disabled={busy || running} className="underline" onClick={() => check(true)}>{t("doctor.enable")}</button>
        </div>}
    </div>}
  </section>;
}
