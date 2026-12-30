import { isBlockedMonitor, MonitorHelp } from "../CronDiagnostics";
import { useI18n } from "../../lib/i18n";
import { invalidateJobs, useJobStores } from "../../hooks/useJobStores";
import { failureSummary, isPaused, jobTime, lastFailed, runFeedback, terminal } from "../../lib/routines";
import React, { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Play, Pause, RotateCcw, Trash2, Plus, RefreshCw } from "lucide-react";
import type { BotSummary, CronJobItem } from "../../types";
import { parseJobBotTag } from "../../lib/bots";
import { useInspectorGuard } from "./guard";

type JobAction = "run" | "pause" | "resume" | "delete";
const jobKey = (job: CronJobItem) => JSON.stringify([job.botId, job.id]);
const button = "rounded-lg px-2.5 py-1.5 aria-pressed:bg-black/[.07] dark:aria-pressed:bg-white/10 hover:bg-black/5 dark:hover:bg-white/5";

export function RoutinesTab({ local, hasSsh = false, canEdit, profileId, botId, bots, native, onCount }: {
  local: boolean; hasSsh?: boolean; canEdit: boolean;
  profileId: string; botId: string; bots: BotSummary[]; native: boolean; onCount: (count: number | undefined) => void;
}) {
  const { t, locale } = useI18n();
  const canRun = !native || local || hasSsh;
  const [all, setAll] = useState(false);
  const owners = all ? Array.from(new Set([botId, "default", ...bots.map(b => b.id)])) : [botId];
  const stores = useJobStores(profileId, owners, native);
  const current = stores.get(botId);
  const count = current && !current.error ? current.jobs.length : undefined;
  const loading = stores.size < owners.length;
  const [feedback, setFeedback] = useState("");
  const [deliver, setDeliver] = useState("");
  const [creating, setCreating] = useState(false);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [schedule, setSchedule] = useState("0 9 * * *");
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const closeForm = () => { setCreating(false); setDeliver(""); setPrompt(""); setSchedule("0 9 * * *"); };
  const request = useInspectorGuard({
    dirty: creating && (!!deliver || !!prompt || schedule !== "0 9 * * *"), busy,
    back: creating ? closeForm : undefined,
    cancelConfirmation: confirm ? () => setConfirm(null) : undefined,
  });

  useEffect(() => {
    onCount(count);
    return () => onCount(undefined);
  }, [count, onCount]);
  useEffect(() => { setConfirm(null); }, [all, loading]);

  const refresh = () => invalidateJobs(profileId);
  const mutate = async (operation: () => Promise<unknown>, run = false) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setConfirm(null);
    setFeedback(run ? t("cron.requesting") : "");
    try {
      const result = await operation();
      setFeedback(run ? t(`cron.${runFeedback(result, native)}`) : t("cron.accepted"));
    } catch (err) {
      setFeedback(err === "unknown" || run && !native && !String(err).startsWith("cron_http_")
        ? t("cron.unknown") : failureSummary(err, t));
    } finally {
      inFlight.current = false;
      setBusy(false);
      refresh();
    }
  };
  const handleAction = (job: CronJobItem, action: JobAction) => mutate(() =>
    invoke("control_cron_job", { profileId, botId: job.botId, jobId: job.id, action,
      expectedTransport: native ? "gateway" : "api" }), action === "run");
  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    if (!schedule.trim() || !prompt.trim()) return;
    void mutate(async () => {
      await invoke("create_cron_job", {
        profileId, botId, schedule: schedule.trim(), prompt: prompt.trim(), deliver: deliver || null,
        name: `[bot:${botId}] ${Array.from(prompt.trim()).slice(0, 28).join("")}`,
        expectedTransport: native ? "gateway" : "api",
      });
      closeForm();
    });
  };

  return <fieldset className="min-w-0" disabled={busy}>
    <div className="flex items-center px-3 py-2 border-b border-black/[.06] dark:border-white/10">
      <button className={button + " flex items-center gap-1 mr-auto"} title={t("routines.schedule")}
        onClick={() => { setConfirm(null); if (creating) request(closeForm); else setCreating(true); }}>
        <Plus size={14}/>{t("routines.new")}
      </button>
      <button className={button} aria-pressed={!all} onClick={() => setAll(false)}>{t("routines.current")}</button>
      <button className={button} aria-pressed={all} onClick={() => setAll(true)}>{t("routines.all")}</button>
      <button className={button} title={t("routines.refresh")} onClick={refresh}><RefreshCw size={14} className={loading ? "animate-spin" : ""}/></button>
    </div>
    {creating && <form onSubmit={handleCreate} className="p-3 border-b border-black/[.06] dark:border-white/10">
      <label className="block text-zinc-500 mb-2">{t("routines.owner", { id: botId })}</label>
      <div className="flex gap-2 flex-wrap">
        <input className="w-32 px-2.5 py-1.5 rounded-lg border border-black/10 dark:border-white/10 bg-transparent font-mono"
          aria-label={t("routines.cron")} value={schedule} onChange={e => setSchedule(e.target.value)} required/>
        <input className="min-w-0 flex-1 px-2.5 py-1.5 rounded-lg border border-black/10 dark:border-white/10 bg-transparent"
          placeholder={t("routines.prompt")} value={prompt} onChange={e => setPrompt(e.target.value)} required/>
        <button className="px-3 py-1.5 rounded-lg bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900">{t("routines.save")}</button>
      </div>
      <label className="mt-2 flex gap-2 items-center text-xs">{t("cron.delivery")}
        <select value={deliver} onChange={e => setDeliver(e.target.value)} className="bg-transparent rounded border border-zinc-500/20 p-1">
          <option value="">{t("cron.default")}</option>
          <option value="local">{t("cron.local")}</option>
          <option value="inbox">Inbox</option>
          <option value="bot-chat">Bot Chat</option>
        </select>
        <span className="text-zinc-500">{t("cron.deliveryHelp")}</span>
      </label>
    </form>}
    {feedback && <p role="status" className="px-4 py-2 bg-zinc-500/10">{feedback}</p>}
    <div className="p-2 space-y-2">
      {owners.map(owner => {
        const store = stores.get(owner);
        return <section key={owner} data-job-owner={owner}>
          <h3 className="px-3 py-1 text-xs text-zinc-500 break-words">
            @{owner} · {!store ? t("routines.loading") : store.error ? t("cron.loadFailed")
              : t("cron.plans", { n: store.jobs.length })}
            {store && <span> · {new Date(store.refreshedAt).toLocaleTimeString(locale)}</span>}
          </h3>
          {store?.error && <p role="alert" className="px-3 py-1 text-rose-600 dark:text-rose-400">{failureSummary(store.error, t)}</p>}
          {store && !store.error && !store.jobs.length && <p className="py-4 text-center text-zinc-500">{t("routines.empty")}</p>}
          {store?.jobs.map(job => <JobRow key={jobKey(job)} profileId={profileId} writable={native && local && !hasSsh} job={job} native={native}
            canRun={canRun} confirming={confirm === jobKey(job)} onAction={handleAction}
            onDelete={() => confirm === jobKey(job) ? handleAction(job, "delete") : setConfirm(jobKey(job))}/>)}
        </section>;
      })}
      {local && canEdit && !busy && count === 0 && !creating && !all &&
        <button type="button" data-job-template className={button + " block mx-auto bg-zinc-500/10"}
          onClick={() => { setSchedule("0 9 * * 1"); setPrompt(t("learn.job")); setCreating(true); }}>{t("learn.template")}</button>}
      {[...stores.values()].some(store => store.jobs.length) && <p className="text-[11px] text-zinc-500 px-3">{t("cron.noHistory")}</p>}
    </div>
  </fieldset>;
}

interface JobRowProps {
  writable?: boolean;
  profileId?: string;
  job: CronJobItem;
  native: boolean;
  canRun?: boolean;
  /** 这一条正等着再点一下确认删除 */
  confirming: boolean;
  onAction: (job: CronJobItem, action: JobAction) => void;
  onDelete: (job: CronJobItem) => void;
}

/** 列表里的一条定时任务 */
export const JobRow: React.FC<JobRowProps> = ({
  writable, profileId, job, native, canRun = !native,
  confirming,
  onAction,
  onDelete,
}) => {
  const { t, locale } = useI18n();
  const { botId: tag, cleanName } = parseJobBotTag(job.name);
  const owner = job.botId;
  const paused = isPaused(job);
  const done = terminal(job);
  const failed = lastFailed(job);
  const outcome = ["error", "failed"].includes(job.lastStatus ?? "") ? "lastFailed" : job.lastStatus === "ok" || job.lastStatus === "success" ? "lastOk"
    : job.lastStatus === "skipped" ? "skipped" : job.lastStatus === "cancelled" ? "cancelled"
    : job.lastStatus ? "unknownStatus" : "never";
  return (
    <div data-job={job.id} className="flex items-start justify-between gap-2 px-3 py-2.5 rounded-xl hover:bg-zinc-500/[.05] text-xs">
      <div className="min-w-0 space-y-1 break-words">
        <div className="flex flex-wrap gap-x-2 items-baseline">
          <span className="font-medium">{cleanName}</span>
          {owner && <span className="font-mono text-zinc-500" title={t("routines.stored", { id: owner })}>@{owner}</span>}
          {tag && tag !== owner && <span className="text-zinc-500" title={t("routines.tagged", { id: tag })}>{t("cron.oldTag", { id: tag })}</span>}
          <span className="font-mono text-[11px] text-zinc-500">{job.schedule}</span>
        </div>
        <p className="text-[11px] text-zinc-500 truncate">{job.prompt}</p>
        <div className={failed ? "text-amber-700 dark:text-amber-400" : ""}>
          {t(done ? "cron.terminal" : paused ? "cron.paused" : "cron.enabled")} · {t(`cron.${outcome}`)}
          {job.lastError && <span> · {failureSummary(job.lastError, t)}</span>}
          {job.lastFireError && <span> · {t("cron.fireError")} · {failureSummary(job.lastFireError, t)}</span>}
        </div>
        <p>{t("cron.delivery")} · {job.deliver || "—"}
          {job.lastDeliveryError && <span className="text-amber-700 dark:text-amber-400"> · {t("cron.deliveryError")} · {failureSummary(job.lastDeliveryError, t)}</span>}
        </p>
        <div className="flex flex-wrap gap-x-3 text-[11px] text-zinc-500 dark:text-zinc-400">
          <span>{t("cron.last")} · {jobTime(job.lastRunAt, job.timezone, locale)}</span>
          {!done && <span>{t(paused ? "cron.original" : "cron.next")} · {jobTime(job.nextRunAt, job.timezone, locale)}</span>}
        </div>
        {(isBlockedMonitor(job.lastError) || isBlockedMonitor(job.lastFireError)) &&
          <MonitorHelp scope={writable && profileId && owner ? { profileId, botId: owner } : undefined}/>}
        {paused && !native && <p className="text-amber-700 dark:text-amber-400">{t("cron.reactivate")}</p>}
        {confirming && <p role="alert" className="rounded-lg bg-rose-500/10 p-2 text-rose-700 dark:text-rose-300">
          {t("cron.delete", { profile: profileId ?? "", owner: owner ?? "", name: cleanName, id: job.id })}
        </p>}
      </div>
      <div className="flex items-center gap-1 shrink-0">
        {!done && canRun && <button
          type="button"
          onClick={() => onAction(job, "run")}
          title={t("routines.run")}
          className="p-1.5 rounded-md text-zinc-500 hover:text-emerald-600 hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
        >
          <Play className="w-3.5 h-3.5" />
        </button>}
        {!done && <button
          type="button"
          onClick={() => onAction(job, paused ? "resume" : "pause")}
          title={paused ? t("routines.resume") : t("routines.pause")}
          className="p-1.5 rounded-md text-zinc-500 hover:text-amber-600 hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
        >
          {paused ? (
            // 已经暂停的任务，这个按钮按下去是恢复：和运行中的"暂停"用不同的图标
            <RotateCcw className="w-3.5 h-3.5 text-amber-500" />
          ) : (
            <Pause className="w-3.5 h-3.5" />
          )}
        </button>}
        <button
          type="button"
          onClick={() => onDelete(job)}
          title={confirming ? t("routines.confirmHint") : t("routines.delete")}
          className={`p-1.5 rounded-md transition-colors ${
            confirming
              ? "text-rose-600 dark:text-rose-400 bg-rose-500/10"
              : "text-zinc-400 hover:text-rose-500 hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
          }`}
        >
          <Trash2 className="w-3.5 h-3.5" />
          {confirming && <span className="ml-1 text-[11px]">{t("routines.confirm")}</span>}
        </button>
      </div>
    </div>
  );
};
