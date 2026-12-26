import React from "react";
import { Trash2, Pin, PinOff } from "lucide-react";
import { ChatThread } from "../types";

interface SidebarProps {
  mode: "pinned" | "floating";
  threads: ChatThread[];
  activeThreadId: string | null;
  onSelectThread: (id: string) => void;
  onDeleteThread: (id: string) => void;
  onTogglePin: () => void;
  onMouseLeaveFloating?: () => void;
}

export const Sidebar: React.FC<SidebarProps> = ({
  mode,
  threads,
  activeThreadId,
  onSelectThread,
  onDeleteThread,
  onTogglePin,
  onMouseLeaveFloating,
}) => {
  const isFloating = mode === "floating";

  const containerClass = isFloating
    ? "fixed left-2.5 top-12 bottom-3 w-60 rounded-2xl bg-white/90 dark:bg-zinc-900/90 backdrop-blur-2xl shadow-2xl border border-black/[0.08] dark:border-white/[0.1] flex flex-col select-none z-40"
    : "w-56 shrink-0 h-full flex flex-col border-r border-black/[0.06] dark:border-white/[0.07] bg-transparent select-none";

  return (
    <aside
      onMouseLeave={isFloating ? onMouseLeaveFloating : undefined}
      className={containerClass}
    >
      <div
        data-tauri-drag-region={!isFloating ? true : undefined}
        className={`flex items-center justify-between px-3 ${
          isFloating ? "h-9 pt-1" : "h-11 pl-[76px]"
        } shrink-0`}
      >
        <span className="text-[11px] font-medium text-zinc-400 dark:text-zinc-500">
          历史对话
        </span>
        <button
          type="button"
          onClick={onTogglePin}
          title={isFloating ? "固定侧边栏 (⌘B)" : "收起侧边栏 (⌘B)"}
          className="p-1 rounded-md text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 hover:bg-black/[0.05] dark:hover:bg-white/[0.07] transition-colors"
        >
          {isFloating ? (
            <Pin className="w-3.5 h-3.5" />
          ) : (
            <PinOff className="w-3.5 h-3.5" />
          )}
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-2 py-1.5 space-y-0.5">
        {threads.map((thread) => {
          const active = thread.id === activeThreadId;
          const badge =
            thread.source && thread.source !== "local" && thread.source !== "api"
              ? thread.source.toUpperCase().slice(0, 4)
              : null;

          return (
            <div
              key={thread.id}
              onClick={() => onSelectThread(thread.id)}
              className={`group flex items-center justify-between px-2.5 py-1.5 rounded-lg text-[13px] cursor-pointer transition-colors ${
                active
                  ? "bg-black/[0.07] dark:bg-white/[0.11] text-zinc-900 dark:text-zinc-100 font-medium"
                  : "text-zinc-600 dark:text-zinc-400 hover:bg-black/[0.04] dark:hover:bg-white/[0.05]"
              }`}
            >
              <div className="flex items-center gap-1.5 min-w-0 pr-1">
                <span className="truncate">{thread.title || "新对话"}</span>
                {badge && (
                  <span className="text-[9px] px-1 py-0.2 rounded bg-black/[0.05] dark:bg-white/[0.08] text-zinc-400 font-mono shrink-0">
                    {badge}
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
                className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-black/[0.07] dark:hover:bg-white/[0.1] text-zinc-400 hover:text-rose-500 transition-all shrink-0"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            </div>
          );
        })}
      </div>
    </aside>
  );
};
