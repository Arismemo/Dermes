import React from "react";
import { PanelLeft, Settings2, Trash2, Users } from "lucide-react";
import { BotSummary, ChatThread } from "../types";
import { botAccentHex, isRoundtableThread, showBotRoster } from "../lib/bots";

interface SidebarProps {
  mode: "pinned" | "floating";
  inspectedBotId?: string | null;
  onReturnToChat?: () => void;
  /** 当前节点上的专家分身。至少两个时，侧栏顶部才出现分身花名册 */
  bots?: BotSummary[];
  /** 当前对话发给哪个专家分身 */
  activeBotId?: string;
  /** 正在生成的这一轮属于哪个专家分身，它的色点外面会有一圈呼吸环 */
  streamingBotId?: string | null;
  threads: ChatThread[];
  footer?: React.ReactNode;
  cached?: (thread: ChatThread) => boolean;
  /** 当前选中的对话。刚点开、历史还没读回来的服务端会话也要立刻高亮 */
  activeThreadId: string | null;
  onSelectThread: (id: string) => void;
  onDeleteThread: (id: string) => void;
  onSelectBot?: (botId: string) => void;
  onOpenBotsSheet?: () => void;
}

export const Sidebar: React.FC<SidebarProps> = ({
  mode,
  inspectedBotId,
  onReturnToChat,
  bots = [],
  activeBotId = "default",
  streamingBotId = null,
  threads, footer, cached,
  activeThreadId,
  onSelectThread,
  onDeleteThread,
  onSelectBot,
  onOpenBotsSheet,
}) => {
  const isFloating = mode === "floating";
  // 单分身节点用一行入口，无需完整花名册
  const showRoster = showBotRoster(bots);
  // 分身的永久 Bot Chat 由花名册里那一行代表，列表里不再重复占一行
  const listedThreads = showRoster
    ? threads.filter((t) => !t.isCanonicalBotChat)
    : threads;

  const containerClass = isFloating
    ? "fixed left-2.5 top-12 bottom-3 w-60 rounded-2xl bg-white/90 dark:bg-zinc-900/90 backdrop-blur-2xl shadow-2xl border border-black/[0.08] dark:border-white/[0.1] flex flex-col select-none z-40"
    : "w-full shrink-0 h-full flex flex-col border-r border-black/[0.06] dark:border-white/[0.07] bg-transparent select-none";

  const listPadding = isFloating
    ? showRoster
      ? "pt-2 pb-2"
      : "pt-3 pb-2"
    : showRoster
      ? "pt-1.5 pb-1.5"
      : "py-1.5";

  return (
    <aside
      className={containerClass}
    >
      {/* 常驻时顶部留出窗口红绿灯的位置，这一条顺便用来拖动窗口。
          侧栏的展开和收起统一走顶栏的按钮和 ⌘B，这里不放标题，也不放别针 */}
      {onReturnToChat ? (
        <div data-tauri-drag-region className="h-11 shrink-0 flex items-center pl-[84px]">
          <button className="p-1.5" title="返回聊天 (⌘B)" onClick={onReturnToChat}><PanelLeft size={16}/></button>
        </div>
      ) : !isFloating && <div data-tauri-drag-region className="h-11 shrink-0" />}

      {/* 专家分身花名册：点一位就进它的永久 Bot Chat */}
      {showRoster && (
        <div
          className={`px-2 ${isFloating ? "pt-3" : ""} pb-2 border-b border-black/[0.06] dark:border-white/[0.07] shrink-0`}
        >
          <div className="flex items-center justify-between pl-2 pr-1 py-1">
            <span className="text-[10.5px] font-medium text-zinc-600 dark:text-zinc-300">
              专家分身
            </span>
            {onOpenBotsSheet && (
              <button
                type="button"
                onClick={onOpenBotsSheet}
                title="管理专家分身 (/bots)"
                className="p-1 rounded text-zinc-600 dark:text-zinc-300 hover:text-zinc-700 dark:hover:text-zinc-200 hover:bg-black/[0.05] dark:hover:bg-white/[0.07] transition-colors"
              >
                <Settings2 className="w-3 h-3" />
              </button>
            )}
          </div>
          <div className="max-h-52 overflow-y-auto space-y-0.5">
            {bots.map((bot) => {
              // 当前就在这位分身名下（还没开普通对话，或者停在它的 Bot Chat 里）
              const isSelected =
                inspectedBotId === undefined
                  ? activeBotId === bot.id && (!activeThreadId || activeThreadId.startsWith("botchat:"))
                  : inspectedBotId === bot.id || (bot.id === "default" && activeBotId === "default" &&
                    !!activeThreadId?.startsWith("botchat:"));
              const isWorking = bot.busy || streamingBotId === bot.id;
              const accent = botAccentHex(bot.id);

              return (
                <button
                  key={bot.id}
                  type="button"
                  onClick={() => onSelectBot?.(bot.id)}
                  title={`${bot.name} (@${bot.id}) · 查看会话`}
                  className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-[13px] transition-colors ${
                    isSelected
                      ? "bg-black/[0.07] dark:bg-white/[0.11] text-zinc-900 dark:text-zinc-100 font-medium"
                      : "text-zinc-700 dark:text-zinc-200 hover:bg-black/[0.04] dark:hover:bg-white/[0.05]"
                  }`}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <span
                      className="relative w-2 h-2 rounded-full shrink-0"
                      style={{ backgroundColor: accent }}
                    >
                      {isWorking && (
                        <span
                          className="absolute inset-0 rounded-full animate-ping opacity-60"
                          style={{ backgroundColor: accent }}
                        />
                      )}
                    </span>
                    <span className="truncate">{bot.name}</span>
                  </span>
                  <span className="font-mono text-[10px] text-zinc-600 dark:text-zinc-300 shrink-0 truncate max-w-[40%]">
                    @{bot.id}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {!showRoster && onSelectBot && bots.length === 1 && (
        <button className="text-left px-4 py-2 text-[13px] font-medium" onClick={() => onSelectBot(bots[0].id)}>
          {bots[0].name} · 全部会话
        </button>
      )}
      <div
        className={`flex-1 min-h-0 overflow-y-auto px-2 space-y-0.5 ${listPadding}`}
      >
        {listedThreads.map((thread) => {
          const active = thread.id === activeThreadId;
          const badge =
            thread.source && thread.source !== "api_server" && thread.source !== "api"
              ? thread.source.toUpperCase().slice(0, 4)
              : null;
          const isRoundtable = isRoundtableThread(thread);
          // 普通对话发给哪位分身。default 的对话不加标记，和以前一样
          const botBadge =
            showRoster && thread.botId && thread.botId !== "default"
              ? `@${thread.botId}`
              : null;

          return (
            <div
              key={thread.id}
              onClick={() => onSelectThread(thread.id)}
              className={`group flex items-center justify-between px-2.5 py-1.5 rounded-lg text-[13px] cursor-pointer transition-colors ${
                active
                  ? "bg-black/[0.07] dark:bg-white/[0.11] text-zinc-900 dark:text-zinc-100 font-medium"
                  : "text-zinc-700 dark:text-zinc-200 hover:bg-black/[0.04] dark:hover:bg-white/[0.05]"
              }`}
            >
              <div className="flex items-center gap-1.5 min-w-0 pr-1">
                {isRoundtable && (
                  <Users className="w-3 h-3 shrink-0 text-zinc-600 dark:text-zinc-300" />
                )}
                <span className="truncate">{thread.title || "新对话"}</span>
                {cached?.(thread) && <span className="shrink-0 text-[10px] opacity-60">仅本地缓存</span>}
                {badge && (
                  <span className="text-[9px] px-1 py-0.2 rounded bg-black/[0.05] dark:bg-white/[0.08] text-zinc-600 dark:text-zinc-300 font-mono shrink-0">
                    {badge}
                  </span>
                )}
                {botBadge && (
                  <span
                    title={`这段对话发给 ${botBadge}`}
                    className="text-[10px] px-1 py-0.2 rounded bg-black/[0.05] dark:bg-white/[0.08] text-zinc-600 dark:text-zinc-300 font-mono shrink-0"
                  >
                    {botBadge}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onDeleteThread(thread.id);
                }}
                title="删除"
                className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-black/[0.07] dark:hover:bg-white/[0.1] text-zinc-600 dark:text-zinc-300 hover:text-rose-500 transition-all shrink-0"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            </div>
          );
        })}
        {footer}
      </div>
    </aside>
  );
};
