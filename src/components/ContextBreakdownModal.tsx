import { useI18n } from "../lib/i18n";
import React, { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { X } from "lucide-react";
import type { ChatMessage } from "../types";
import type { Target } from "../lib/rollback";
import { estimate, type Breakdown } from "../lib/context";

const labels = ["系统与人设", "持久记忆", "技能索引", "对话历史", "工具"];
const colors = ["bg-indigo-500", "bg-rose-400", "bg-amber-400", "bg-teal-500", "bg-sky-500"];
const fmt = (n: number) => n.toLocaleString("zh-CN");

interface Props {
  target: Target | null;
  messages: ChatMessage[];
  onCompact?: () => Promise<string>;
  onClose: () => void;
}

export function ContextBreakdownModal({target, messages, onCompact, onClose}: Props) {
  const { t } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const [remote, setRemote] = useState<Breakdown | null>();
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [revision, refresh] = useState(0);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    if (!target) return;
    let live = true;
    setRemote(undefined);
    invoke<Breakdown | null>("fetch_context_breakdown", { ...target })
      .then(value => { if (live) setRemote(value); })
      .catch(() => { if (live) setRemote(null); });
    return () => { live = false; };
  }, [target, revision]);

  const loading = target && remote === undefined;
  const view = remote ?? estimate(messages);
  const total = view.counts.reduce<number>((n, v) => n + (v ?? 0), 0);
  const compact = async () => {
    if (!onCompact || busy) return;
    setBusy(true);
    try {
      setNotice(await onCompact());
      refresh(v => v + 1);
    } catch {
      setNotice("未确认压缩完成，请核对原会话。未自动重试。");
    } finally { setBusy(false); }
  };
  return <dialog ref={dialog} aria-label={t("context.title")} onCancel={onClose}
    onClick={e => { if (e.target === dialog.current) onClose(); }}
    className="m-auto p-0 w-[420px] max-w-[94vw] max-h-[90vh] rounded-2xl bg-white text-zinc-800 dark:bg-zinc-900 dark:text-zinc-100 shadow-2xl backdrop:bg-black/30">
    <div className="p-5 text-xs space-y-4">
      <header className="flex items-center justify-between">
        <h2 className="text-sm font-semibold">{t("context.title")}</h2>
        <button aria-label={t("close")} onClick={onClose}><X size={16}/></button>
      </header>
      {loading ? <p>正在读取网关数据…</p> : <>
        <p>{view.local ? "本地估算" : view.slash ? "网关 /context · 分类估算" : "网关 · 分类估算"}
          {total > 0 && " · " + fmt(total) + " Tokens"}</p>
        {view.used != null && <p>{view.local ? "最近一轮输入" : view.measured ? "服务商用量" : "网关估计占用"} · {fmt(view.used)}
          {view.limit ? " / " + fmt(view.limit) : ""} Tokens</p>}
        {total > 0 ? <>
          <div className="flex rounded-full h-2.5 overflow-hidden" data-context-bar>
            {view.counts.map((v,i) => <span key={i} className={colors[i]} style={{width: (v ?? 0) / total * 100 + "%"}}/>)}
          </div>
          <ul className="space-y-2.5 tabular-nums">
            {labels.map((name,i) => {
              const n = view.counts[i];
              return <li key={name} className="flex gap-2 items-center">
                <span className={"w-2 h-2 rounded-full " + colors[i]}/><span className="flex-1">{name}</span>
                {n == null ? "未知" : fmt(n)}
                <span className="text-right text-zinc-500 dark:text-zinc-400 w-14">{n == null ? "—" : (n / total * 100).toFixed(1) + "%"}</span>
              </li>;
            })}
          </ul>
        </> : <p>暂无可用的分类数据</p>}
        <p className="text-zinc-500 dark:text-zinc-400 leading-relaxed">
          {view.local ? (target ? "网关未提供可用分类。" : "") + "按可见消息和工具文本每 4 个字符约 1 Token 估算，最近一轮输入单独列出。"
            : "工具含工具定义、MCP 与委派定义，工具结果计入对话历史。占比按分类合计计算，可能与实际占用不同。"}
        </p>
      </>}
      {notice && <p role="status">{notice}</p>}
      {target && <button disabled={busy || !onCompact || !!loading} onClick={compact}
        className="w-full rounded-lg bg-zinc-900 text-white dark:bg-white dark:text-zinc-900 py-2 disabled:opacity-40">
        {busy ? "正在压缩…" : "立即压缩会话上下文 (/compact)"}
      </button>}
    </div>
  </dialog>;
}
