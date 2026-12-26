import React, { useState, useEffect, useCallback } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Clock,
  Play,
  Pause,
  Trash2,
  Plus,
  RefreshCw,
  X,
} from "lucide-react";
import { CronJobItem } from "../types";

interface JobsSheetProps {
  open: boolean;
  /** 当前节点有没有定时任务接口。没有时直说，不摆一句"暂无任务"让人误会 */
  available: boolean;
  onClose: () => void;
}

export const JobsSheet: React.FC<JobsSheetProps> = ({
  open,
  available,
  onClose,
}) => {
  const [jobs, setJobs] = useState<CronJobItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  // 删除不可撤销：第一下只是把它变成"确认删除"，再点一下才真删
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const [schedule, setSchedule] = useState("0 9 * * *");
  const [prompt, setPrompt] = useState("");

  const loadJobs = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await invoke<CronJobItem[]>("fetch_jobs");
      setJobs(list);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    setConfirmDeleteId(null);
    if (open) {
      loadJobs();
    }
  }, [open, loadJobs]);

  if (!open) return null;

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!schedule.trim() || !prompt.trim()) return;
    setLoading(true);
    try {
      await invoke("create_cron_job", {
        name: prompt.trim().slice(0, 28),
        schedule: schedule.trim(),
        prompt: prompt.trim(),
      });
      setPrompt("");
      setCreating(false);
      await loadJobs();
    } catch (err) {
      setError(String(err));
      setLoading(false);
    }
  };

  const handleAction = async (
    jobId: string,
    action: "run" | "pause" | "resume" | "delete"
  ) => {
    try {
      await invoke("control_cron_job", { jobId, action });
      await loadJobs();
    } catch (err) {
      setError(String(err));
    }
  };

  const handleDelete = (jobId: string) => {
    if (confirmDeleteId !== jobId) {
      setConfirmDeleteId(jobId);
      return;
    }
    setConfirmDeleteId(null);
    void handleAction(jobId, "delete");
  };

  const emptyText = loading
    ? "正在读取定时任务..."
    : available
      ? "暂无后台定时任务（点击右上角 + 可快速创建）"
      : "当前节点没有启用定时任务接口";

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 bg-black/25 dark:bg-black/50 backdrop-blur-[2px] flex items-start justify-center pt-[14vh] px-4 select-none"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg rounded-2xl bg-white/95 dark:bg-zinc-900/95 backdrop-blur-2xl shadow-2xl border border-black/[0.08] dark:border-white/[0.1] overflow-hidden"
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-black/[0.06] dark:border-white/[0.08]">
          <div className="flex items-center gap-2 text-sm font-medium text-zinc-800 dark:text-zinc-100">
            <Clock className="w-4 h-4 text-zinc-400" />
            <span>Hermes 定时自动化任务 (Cron)</span>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setCreating((v) => !v)}
              disabled={!available}
              title="新建定时任务"
              className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-black/[0.05] dark:hover:bg-white/[0.07]"
            >
              <Plus className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={loadJobs}
              title="刷新"
              className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-black/[0.05] dark:hover:bg-white/[0.07]"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`}
              />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {creating && (
          <form
            onSubmit={handleCreate}
            className="p-3.5 border-b border-black/[0.06] dark:border-white/[0.08] bg-black/[0.015] dark:bg-white/[0.02] space-y-2"
          >
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={schedule}
                onChange={(e) => setSchedule(e.target.value)}
                placeholder="Cron 表达式 (如 0 9 * * *)"
                className="w-36 px-2.5 py-1.5 rounded-lg border border-black/[0.1] dark:border-white/[0.12] bg-white dark:bg-zinc-900 font-mono text-xs focus:outline-none"
              />
              <input
                type="text"
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="要让 Hermes 定时执行的指令..."
                className="flex-1 px-2.5 py-1.5 rounded-lg border border-black/[0.1] dark:border-white/[0.12] bg-white dark:bg-zinc-900 text-xs focus:outline-none"
              />
              <button
                type="submit"
                className="px-3 py-1.5 rounded-lg bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900 text-xs font-medium shrink-0"
              >
                保存
              </button>
            </div>
          </form>
        )}

        {error && (
          <div className="px-4 py-2 text-xs text-rose-500 bg-rose-500/10">
            {error}
          </div>
        )}

        <div className="max-h-80 overflow-y-auto p-2 space-y-1">
          {jobs.length === 0 ? (
            <div className="py-8 text-center text-xs text-zinc-400">
              {emptyText}
            </div>
          ) : (
            jobs.map((job) => (
              <div
                key={job.id}
                className="flex items-center justify-between gap-3 px-3 py-2 rounded-xl hover:bg-black/[0.03] dark:hover:bg-white/[0.04] text-xs"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span
                      className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                        job.paused ? "bg-zinc-400" : "bg-emerald-500"
                      }`}
                    />
                    <span className="font-medium text-zinc-800 dark:text-zinc-100 truncate">
                      {job.name}
                    </span>
                    <span className="font-mono text-[11px] text-zinc-400 shrink-0">
                      {job.schedule}
                    </span>
                  </div>
                  <div className="text-[11px] text-zinc-400 truncate mt-0.5 pl-3.5">
                    {job.prompt}
                  </div>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleAction(job.id, "run")}
                    title="立即触发一次"
                    className="p-1.5 rounded-md text-zinc-500 hover:text-emerald-600 hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
                  >
                    <Play className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      handleAction(job.id, job.paused ? "resume" : "pause")
                    }
                    title={job.paused ? "恢复任务" : "暂停任务"}
                    className="p-1.5 rounded-md text-zinc-500 hover:text-amber-600 hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
                  >
                    <Pause className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDelete(job.id)}
                    title={confirmDeleteId === job.id ? "再点一下确认删除" : "删除任务"}
                    className={`p-1.5 rounded-md transition-colors ${
                      confirmDeleteId === job.id
                        ? "text-rose-600 dark:text-rose-400 bg-rose-500/10"
                        : "text-zinc-400 hover:text-rose-500 hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
                    }`}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    {confirmDeleteId === job.id && (
                      <span className="ml-1 text-[11px]">确认删除</span>
                    )}
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
