import { useI18n } from "../../lib/i18n";
import { errorText } from "../../hooks/shared";
import React, { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Play, Pause, RotateCcw, Trash2, Plus, RefreshCw } from "lucide-react";
import type { BotSummary, CronJobItem } from "../../types";
import { jobBotId, parseJobBotTag } from "../../lib/bots";
import { useInspectorGuard } from "./guard";

type JobAction = "run" | "pause" | "resume" | "delete";
const jobKey = (job: CronJobItem) => JSON.stringify([job.botId, job.id]);
const button = "rounded-lg px-2.5 py-1.5 aria-pressed:bg-black/[.07] dark:aria-pressed:bg-white/10 hover:bg-black/5 dark:hover:bg-white/5";

export function RoutinesTab({ local, hasSsh = false, canEdit, profileId, botId, bots, native, onCount }: {
  local: boolean; hasSsh?: boolean; canEdit: boolean;
  profileId: string; botId: string; bots: BotSummary[]; native: boolean; onCount: (count: number) => void;
}) {
  const { t, locale } = useI18n();
  const canRun = !native || local || hasSsh;
  const [all, setAll] = useState(false);
  const [jobs, setJobs] = useState<CronJobItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [creating, setCreating] = useState(false);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [schedule, setSchedule] = useState("0 9 * * *");
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const inFlight = useRef(false);
  const closeForm = () => { setCreating(false); setPrompt(""); setSchedule("0 9 * * *"); };
  const request = useInspectorGuard({
    dirty: creating && (!!prompt || schedule !== "0 9 * * *"), busy,
    back: creating ? closeForm : undefined,
    cancelConfirmation: confirm ? () => setConfirm(null) : undefined,
  });

  const stores = JSON.stringify(all ? Array.from(new Set(["default", ...bots.map(b => b.id)])) : [botId]);
  useEffect(() => {
    let current = true;
    setLoading(true);
    setError("");
    setConfirm(null);
    setJobs([]);
    const ids: string[] = JSON.parse(stores);
    void Promise.allSettled(ids.map(id => invoke<CronJobItem[]>("fetch_jobs", {
      profileId, botId: id, expectedTransport: native ? "gateway" : "api",
    }))).then(results => {
      if (!current) return;
      const errors: string[] = [];
      const list = results.flatMap((result, index) => {
        const owner = ids[index];
        if (result.status === "rejected") {
          errors.push(`@${owner} · ${errorText(result.reason, locale)}`);
          return [];
        }
        if (owner === botId) onCount(result.value.length);
        return result.value.map(item => ({ ...item, botId: owner }));
      });
      setError(errors.join("\n"));
      setJobs(list);
      setLoading(false);
    });
    return () => { current = false; };
  }, [profileId, botId, native, stores, revision, onCount]);

  const refresh = () => setRevision(n => n + 1);
  const mutate = async (operation: () => Promise<void>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setConfirm(null);
    try {
      await operation();
      refresh();
    } catch (err) { setError(errorText(err, locale)); }
    finally { inFlight.current = false; setBusy(false); }
  };
  const handleAction = (job: CronJobItem, action: JobAction) => mutate(() =>
    invoke("control_cron_job", { profileId, botId: job.botId, jobId: job.id, action, expectedTransport: native ? "gateway" : "api" }));
  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    if (!schedule.trim() || !prompt.trim()) return;
    void mutate(async () => {
      await invoke("create_cron_job", {
        profileId, botId, schedule: schedule.trim(), prompt: prompt.trim(),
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
    </form>}
    {error && <p role="alert" className="px-4 py-2 text-rose-600 dark:text-rose-400 whitespace-pre-wrap">{error}</p>}
    <div className="p-2 space-y-1">
      {!jobs.length && !error && <p className="py-8 text-center text-zinc-500">{loading ? t("routines.loading") : t("routines.empty")}</p>}
      {local && canEdit && !loading && !busy && !jobs.length && !error && !creating && !all &&
        <button type="button" data-job-template className={button + " block mx-auto bg-zinc-500/10"}
          onClick={() => { setSchedule("0 9 * * 1"); setPrompt(t("learn.job")); setCreating(true); }}>{t("learn.template")}</button>}
      {jobs.map(job => <JobRow key={jobKey(job)} job={job} native={native} canRun={canRun} confirming={confirm === jobKey(job)}
        onAction={handleAction} onDelete={() => confirm === jobKey(job) ? handleAction(job, "delete") : setConfirm(jobKey(job))}/>)}
    </div>
  </fieldset>;
}

interface JobRowProps {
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
  job, native, canRun = !native,
  confirming,
  onAction,
  onDelete,
}) => {
  const { t, locale } = useI18n();
  // 名字前面带着 [bot:<id>] 的，标题只显示后面的正事，前缀换成一个小标记
  const taggedFor = parseJobBotTag(job.name).botId;
  const { cleanName } = parseJobBotTag(job.name);
  // 实际存储位置优先，不能用可编辑的名字决定操作对象。
  const shownBot = taggedFor || jobBotId(job);
  return (
    <div className="flex items-center justify-between gap-3 px-3 py-2 rounded-xl hover:bg-black/[0.03] dark:hover:bg-white/[0.04] text-xs">
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <span
            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
              job.paused ? "bg-zinc-400" : "bg-emerald-500"
            }`}
          />
          <span className="font-medium text-zinc-800 dark:text-zinc-100 truncate">
            {cleanName}
          </span>
          {shownBot !== "default" && (
            <span
              title={
                taggedFor
                  ? t("routines.tagged", { id: taggedFor })
                  : t("routines.stored", { id: shownBot })
              }
              className="font-mono text-[10px] px-1 py-0.2 rounded bg-black/[0.05] dark:bg-white/[0.08] text-zinc-400 shrink-0"
            >
              @{shownBot}
            </span>
          )}
          <span className="font-mono text-[11px] text-zinc-400 shrink-0">
            {job.schedule}
          </span>
        </div>
        <div className="text-[11px] text-zinc-400 truncate mt-0.5 pl-3.5">
          {job.prompt}
        </div>
      </div>

      <div className="flex items-center gap-1 shrink-0">
        {canRun && <button
          type="button"
          onClick={() => onAction(job, "run")}
          title={t("routines.run")}
          className="p-1.5 rounded-md text-zinc-500 hover:text-emerald-600 hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
        >
          <Play className="w-3.5 h-3.5" />
        </button>}
        <button
          type="button"
          onClick={() => onAction(job, job.paused ? "resume" : "pause")}
          title={job.paused ? t("routines.resume") : t("routines.pause")}
          className="p-1.5 rounded-md text-zinc-500 hover:text-amber-600 hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
        >
          {job.paused ? (
            // 已经暂停的任务，这个按钮按下去是恢复：和运行中的"暂停"用不同的图标
            <RotateCcw className="w-3.5 h-3.5 text-amber-500" />
          ) : (
            <Pause className="w-3.5 h-3.5" />
          )}
        </button>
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
