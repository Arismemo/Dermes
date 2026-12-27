import React, { useState } from "react";
import { ChevronLeft, Plus, RefreshCw } from "lucide-react";
import { accessDenied, type Directory } from "../lib/sessionDirectory";
import { SessionFooter } from "./SessionFooter";
import type { ChatThread } from "../types";

interface Props {
  bot: string;
  rows: ChatThread[];
  activeId: string | null;
  main: ChatThread;
  entry?: Directory;
  onLoad: (offset: number) => void;
  onReturnAll?: () => void;
  onCreate: () => void;
  onOpen: (thread: ChatThread) => void;
  onBack: () => void;
  onRefresh: () => void;
}

const category = (thread: ChatThread) => thread.archived ? "归档"
  : /^(cron|tool|oneshot|subagent|eval[-_]?factory|eval)$/i.test(thread.source ?? "") ? "自动任务" : "普通";

export function SessionSidebar({ bot, rows, activeId, main, entry, onLoad, onReturnAll, onCreate, onOpen, onBack, onRefresh }: Props) {
  const [group, setGroup] = useState("全部");
  const cached = accessDenied(entry);
  const loading = entry?.loading;
  const groups = ["全部", ...["自动任务", "归档"].filter(g => rows.some(t => category(t) === g))];
  const selected = groups.includes(group) ? group : "全部";
  const visible = selected === "全部" ? rows : rows.filter(t => category(t) === selected);
  const row = (thread: ChatThread, canonical = false) => (
    <button key={thread.id} type="button" aria-current={thread.id === activeId}
      style={{ opacity: cached ? 0.55 : 1 }} className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-black/5 dark:hover:bg-white/10 aria-current:bg-black/10 dark:aria-current:bg-white/15"
      title={thread.title} onClick={() => onOpen(thread)}>
      <span className="block truncate text-[13px] font-medium">{canonical ? "主对话 · Bot Chat" : thread.title}</span>
      {cached && (!canonical || thread.messages.length > 0) && <span className="text-[11px]">仅本地缓存</span>}
      {!canonical && <span className="flex gap-2 mt-0.5 text-[11px] text-zinc-600 dark:text-zinc-300">
        <span className="truncate">{thread.source || "本地"}{thread.readOnly && " · 只读"}</span>
        {thread.updatedAt > 0 && <time className="ml-auto shrink-0">{new Date(thread.updatedAt).toLocaleDateString()}</time>}
      </span>}
    </button>
  );
  return (
    <aside aria-label={bot + " 的会话"} className="w-full min-w-0 h-full flex flex-col px-2 text-zinc-800 dark:text-zinc-100 border-r border-black/10 dark:border-white/10">
      <div data-tauri-drag-region className="h-11 shrink-0" />
      <div className="flex items-center mb-1 text-xs">
        <button className="flex gap-1 items-center min-w-0 p-1.5 hover:underline" title={onReturnAll ? "返回全部" : "返回分身列表"} onClick={onReturnAll ?? onBack}>
          <ChevronLeft size={15} className="shrink-0"/><span className="truncate">{onReturnAll ? "返回全部 · " : ""}{bot}</span>
        </button>
        {onReturnAll && <button className="ml-auto shrink-0 p-2" title="收起会话栏" onClick={onBack}>收起</button>}
        <button title="刷新会话" className={onReturnAll ? "p-2" : "ml-auto p-2"} onClick={onRefresh}><RefreshCw size={14} className={loading ? "animate-spin" : ""}/></button>
      </div>
      <button onClick={() => { setGroup("全部"); onCreate(); }}
        className="flex gap-1.5 items-center px-2.5 py-2 mb-1 rounded-lg text-[13px] font-medium bg-black/5 dark:bg-white/10 hover:bg-black/10 dark:hover:bg-white/15 disabled:opacity-60">
        <Plus size={15}/>新建会话
      </button>
      {row(main, true)}
      {groups.length > 1 && <div className="flex gap-1 py-1 text-xs">{groups.map(g =>
        <button key={g} aria-pressed={selected === g} className="p-1.5 rounded-md aria-pressed:bg-black/10 dark:aria-pressed:bg-white/15"
          onClick={() => { setGroup(g); }}>{g}</button>)}</div>}
      <div className="flex-1 min-h-0 overflow-y-auto border-t border-black/10 dark:border-white/10 mt-1 pt-1 text-xs">
        {cached && <SessionFooter entry={entry} onLoad={onLoad}/>}
        {visible.map(t => row(t))}
        {!loading && entry?.status === "ok" && !entry.hasMore && !visible.length &&
          <p className="p-2">暂无历史对话</p>}
        {!cached && <SessionFooter entry={entry} onLoad={onLoad}/>}
      </div>
    </aside>
  );
}

export function ResizableColumn({ width, label, onResize, children }: {
  width: number; label: string; onResize: (width: number) => void; children: React.ReactNode;
}) {
  const start = React.useRef(0);
  return <div style={{ width }} className="relative shrink-0 h-full">
    {children}
    <div role="separator" aria-orientation="vertical" aria-label={label} aria-valuenow={width} aria-valuemax={420}
      tabIndex={0} className="absolute z-10 -right-1 top-11 bottom-0 w-2 cursor-col-resize touch-none hover:bg-sky-500/30 focus-visible:bg-sky-500/30"
      onPointerDown={e => {
        e.currentTarget.parentElement?.setAttribute("data-dragging", "true");
        start.current = e.clientX - width;
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onLostPointerCapture={e => e.currentTarget.parentElement?.removeAttribute("data-dragging")}
      onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) onResize(e.clientX - start.current); }}
      onKeyDown={e => {
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") onResize(width + (e.key === "ArrowLeft" ? -10 : 10));
      }}/>
  </div>;
}
