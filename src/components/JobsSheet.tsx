import React, { useState, useEffect, useCallback, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Clock,
  Play,
  Pause,
  RotateCcw,
  Trash2,
  Plus,
  RefreshCw,
  X,
} from "lucide-react";
import { BotSummary, CronJobItem } from "../types";
import {
  botAccentHex,
  formatBotJobName,
  jobBotId,
  jobStoresToFetch,
  parseJobBotTag,
  showBotRoster,
} from "../lib/bots";

type JobAction = "run" | "pause" | "resume" | "delete";

/** 任务列表看哪个分身的。“all”是把各分身的任务表合在一起看 */
type BotFilter = "all" | string;

interface JobsSheetProps {
  profileId: string;
  open: boolean;
  onClose: () => void;
  /**
   * Esc 的分层在 App 的全局按键处理里（命令面板先关，再轮到这里）。
   * 新建栏或确认删除还开着时，面板把"这一下我来处理"登记在这个 ref 上，
   * 焦点不在面板里时（比如刚点过按钮）也照样生效。
   */
  escapeGuardRef: React.MutableRefObject<() => boolean>;
  /** 当前节点上的专家分身。至少两个时，面板顶部才出现分身过滤条 */
  bots?: BotSummary[];
  /** 打开面板时所在的专家分身：不是 default 就先看它自己的任务 */
  defaultBotId?: string;
}

/** 没有任务表归属的旧数据按 default 算 */
const storeOf = (job: CronJobItem) => job.botId ?? "default";

export const JobsSheet: React.FC<JobsSheetProps> = ({
  profileId,
  open,
  onClose,
  escapeGuardRef,
  bots = [],
  defaultBotId = "default",
}) => {
  const [jobs, setJobs] = useState<CronJobItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  // 删除不可撤销：第一下只是把它变成"确认删除"，再点一下才真删
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [botFilter, setBotFilterState] = useState<BotFilter>("all");

  const [schedule, setSchedule] = useState("0 9 * * *");
  const [prompt, setPrompt] = useState("");

  // 读列表时要用当下最新的过滤条件和分身表，所以各留一份 ref
  const botFilterRef = useRef<BotFilter>("all");
  const profileRef = useRef(profileId);
  profileRef.current = profileId;
  const botsRef = useRef(bots);
  botsRef.current = bots;
  const setBotFilter = (next: BotFilter) => {
    botFilterRef.current = next;
    setBotFilterState(next);
  };

  const showFilters = showBotRoster(bots);

  // 换一位分身就去读它自己的任务表。上一位的列表先清掉，不留在那里充数
  const chooseBotFilter = (next: BotFilter) => {
    setConfirmDeleteId(null);
    setBotFilter(next);
    setJobs([]);
    void loadJobs();
  };

  const loadJobs = useCallback(async () => {
    setLoading(true);
    setError(null);
    const filter = botFilterRef.current;
    const currentBots = botsRef.current;
    try {
      // 各张表一起读。合起来看的时候某一位读不到（比如它没有自己的网关密钥）不影响其余的；
      // 只看一位时读不到就把原因报出来，不说成“名下没有任务”
      const stores = jobStoresToFetch(filter, currentBots);
      const merged = stores.length > 1;
      const lists = await Promise.all(
        stores.map((botId) =>
          botId === null
            ? invoke<CronJobItem[]>("fetch_jobs", { profileId })
            : invoke<CronJobItem[]>("fetch_jobs", { profileId, botId }).catch((err) => {
                if (!merged) throw err;
                return [] as CronJobItem[];
              })
        )
      );
      // 读回来的任务记着它是从谁的任务表里来的，暂停、删除时要回到那里去做
      const list = lists.flatMap((items, index) => {
        const botId = stores[index];
        return botId ? items.map((item) => ({ ...item, botId })) : items;
      });
      // 读取期间用户又换了过滤条件：这份结果已经过时，不留下
      if (profileRef.current !== profileId || botFilterRef.current !== filter) return;
      setJobs(list);
    } catch (err) {
      if (profileRef.current !== profileId || botFilterRef.current !== filter) return;
      setError(String(err));
    } finally {
      // 更晚开始的那一次读取还在路上时，转圈要留给它
      if (profileRef.current === profileId && botFilterRef.current === filter) setLoading(false);
    }
  }, [profileId]);

  useEffect(() => { setJobs([]); }, [profileId]);

  useEffect(() => {
    setConfirmDeleteId(null);
    if (!open) return;
    // 每次打开都回到当前所在的分身：不在 default 名下就先看它自己的任务
    const current = botsRef.current.find((bot) => bot.id === defaultBotId);
    setBotFilter(current && !current.isDefault ? current.id : "all");
    void loadJobs();
  }, [open, loadJobs, defaultBotId]);

  // 新建栏、确认删除要先于面板本身收起：按 Esc 时先收起它们，不关整个面板
  useEffect(() => {
    escapeGuardRef.current = () => {
      if (!confirmDeleteId && !creating) return false;
      setConfirmDeleteId(null);
      setCreating(false);
      return true;
    };
  }, [escapeGuardRef, confirmDeleteId, creating]);

  if (!open) return null;

  // 新建的任务落在过滤条选中的那位分身的任务表里；“全部”和 default 都是 default 的
  const targetBot =
    botFilter !== "all" && botFilter !== "default" ? botFilter : null;
  const targetName = bots.find((bot) => bot.id === targetBot)?.name;

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!schedule.trim() || !prompt.trim()) return;
    setLoading(true);
    try {
      await invoke("create_cron_job", {
        profileId,
        name: formatBotJobName(targetBot, prompt.trim().slice(0, 28)),
        schedule: schedule.trim(),
        prompt: prompt.trim(),
        botId: targetBot,
      });
      setPrompt("");
      setCreating(false);
      await loadJobs();
    } catch (err) {
      setError(String(err));
      setLoading(false);
    }
  };

  const handleAction = async (job: CronJobItem, action: JobAction) => {
    try {
      // 暂停、恢复、删除都要回到这条任务所在的那个分身的任务表里去做
      const owner = storeOf(job);
      await invoke("control_cron_job", {
        profileId,
        jobId: job.id,
        action,
        botId: owner === "default" ? null : owner,
      });
      await loadJobs();
    } catch (err) {
      setError(String(err));
    }
  };

  const handleDelete = (job: CronJobItem) => {
    if (confirmDeleteId !== job.id) {
      setConfirmDeleteId(job.id);
      return;
    }
    setConfirmDeleteId(null);
    void handleAction(job, "delete");
  };

  // 取列表失败的原因写在上方那行里（比如节点没有定时任务接口），这里不重复一遍
  const emptyText = loading
    ? "正在读取定时任务..."
    : error
      ? "没有取到定时任务列表"
      : botFilter === "all"
        ? "暂无后台定时任务"
        : `${bots.find((bot) => bot.id === botFilter)?.name ?? "@" + botFilter} 名下没有定时任务`;

  const filterChip = (selected: boolean) =>
    `shrink-0 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs transition-colors ${
      selected
        ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
        : "text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 bg-black/[0.04] dark:bg-white/[0.06]"
    }`;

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

        {/* 分身过滤条：定时任务按分身各存各的，选一位只看它名下的 */}
        {showFilters && (
          <div className="flex items-center gap-1 px-4 py-2 overflow-x-auto border-b border-black/[0.06] dark:border-white/[0.08]">
            <button
              type="button"
              onClick={() => chooseBotFilter("all")}
              className={filterChip(botFilter === "all")}
            >
              全部
            </button>
            {bots.map((bot) => (
              <button
                key={bot.id}
                type="button"
                onClick={() => chooseBotFilter(bot.id)}
                title={`@${bot.id}`}
                className={filterChip(botFilter === bot.id)}
              >
                <span
                  className="w-1.5 h-1.5 rounded-full shrink-0"
                  style={{ backgroundColor: botAccentHex(bot.id) }}
                />
                <span className="max-w-[96px] truncate">{bot.name}</span>
              </button>
            ))}
          </div>
        )}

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
                placeholder={
                  targetName
                    ? `要让 @${targetName} 定时执行的指令...`
                    : "要让 Hermes 定时执行的指令..."
                }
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
              <JobRow
                key={`${storeOf(job)}:${job.id}`}
                job={job}
                confirming={confirmDeleteId === job.id}
                onAction={handleAction}
                onDelete={handleDelete}
              />
            ))
          )}
        </div>
      </div>
    </div>
  );
};

interface JobRowProps {
  job: CronJobItem;
  /** 这一条正等着再点一下确认删除 */
  confirming: boolean;
  onAction: (job: CronJobItem, action: JobAction) => void;
  onDelete: (job: CronJobItem) => void;
}

/** 列表里的一条定时任务 */
export const JobRow: React.FC<JobRowProps> = ({
  job,
  confirming,
  onAction,
  onDelete,
}) => {
  // 名字前面带着 [bot:<id>] 的，标题只显示后面的正事，前缀换成一个小标记
  const taggedFor = parseJobBotTag(job.name).botId;
  const { cleanName } = parseJobBotTag(job.name);
  // 标记显示这条任务是给谁建的：先看名字里的前缀，再看它存在谁的任务表里
  const shownBot = taggedFor ?? jobBotId(job);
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
                  ? `为 @${taggedFor} 建的任务`
                  : `这条任务存在 @${shownBot} 的任务表里`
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
        <button
          type="button"
          onClick={() => onAction(job, "run")}
          title="立即触发一次"
          className="p-1.5 rounded-md text-zinc-500 hover:text-emerald-600 hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
        >
          <Play className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => onAction(job, job.paused ? "resume" : "pause")}
          title={job.paused ? "恢复任务" : "暂停任务"}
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
          title={confirming ? "再点一下确认删除" : "删除任务"}
          className={`p-1.5 rounded-md transition-colors ${
            confirming
              ? "text-rose-600 dark:text-rose-400 bg-rose-500/10"
              : "text-zinc-400 hover:text-rose-500 hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
          }`}
        >
          <Trash2 className="w-3.5 h-3.5" />
          {confirming && <span className="ml-1 text-[11px]">确认删除</span>}
        </button>
      </div>
    </div>
  );
};
