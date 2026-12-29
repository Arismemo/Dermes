import { useI18n } from "../lib/i18n";
import React, { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Check, ChevronRight, CircleAlert, Clock, Loader2 } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import type { SubagentItem } from "../types";
import {
  active, editor, editorOf, watchTail,
  type ChildScope, type ChildTarget, type Tail,
} from "../lib/subagents";

function useLiveTail(target?: ChildTarget) {
  const panel = useRef<HTMLDivElement>(null);
  const [snapshot, setSnapshot] = useState<Tail | null>();
  useLayoutEffect(() => {
    setSnapshot(undefined);
    if (!target || !panel.current) return;
    let disposed = false;
    let focused = document.hasFocus();
    let visible = false;
    let stop: (() => void) | undefined;
    const pause = () => { stop?.(); stop = undefined; };
    const update = () => {
      if (disposed) return;
      if (!visible || !focused || document.hidden) {
        pause();
        setSnapshot(undefined);
      } else if (!stop) {
        stop = watchTail(target, () => invoke<Tail>("tail_subagent", { target }), setSnapshot);
      }
    };
    const focus = () => { focused = document.hasFocus(); update(); };
    const blur = () => { focused = false; update(); };
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      update();
    });
    observer.observe(panel.current);
    window.addEventListener("focus", focus);
    window.addEventListener("blur", blur);
    window.addEventListener("pagehide", blur);
    document.addEventListener("visibilitychange", update);
    return () => {
      disposed = true;
      pause();
      observer.disconnect();
      window.removeEventListener("focus", focus);
      window.removeEventListener("blur", blur);
      window.removeEventListener("pagehide", blur);
      document.removeEventListener("visibilitychange", update);
    };
  }, [target]);
  return { panel, snapshot };
}

const notes = {
  queued: "agents.steerQueued",
  rejected: "agents.steerRejected",
  missed: "agents.steerMissed",
  requested: "agents.stopRequested",
  not_found: "agents.notFound",
} as const;
type Receipt = keyof typeof notes;

function Detail({ child, scope, number }: { child: SubagentItem; scope?: ChildScope; number: number }) {
  const { t } = useI18n();
  const store = useMemo(() => editorOf(child) ?? editor(), [child.key]);
  const edit = useSyncExternalStore(store.subscribe, store.read);
  const composing = useRef(false);
  const live = child.status === "running" && child.verified && !edit.stopped;
  const target = useMemo(() => scope && live && child.subagentId
    ? { ...scope, subagentId: child.subagentId } : undefined, [scope, live, child.subagentId]);
  const { panel, snapshot } = useLiveTail(target);
  const log = useRef<HTMLPreElement>(null);
  useLayoutEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [snapshot?.text]);

  const canSend = !!target && !!snapshot && !edit.busy;
  const canSteer = canSend && child.acceptingSteer && !edit.closed;
  const act = async (steer: boolean) => {
    if (!target || !canSend || store.read().busy || composing.current ||
        document.hidden || !document.hasFocus() || (steer && (!canSteer || !edit.text.trim()))) return;
    store.write({ busy: true, note: steer ? "agents.steering" : "agents.stopping" });
    try {
      const result = steer
        ? await invoke<Receipt>("steer_subagent", { target, text: edit.text })
        : await invoke<Receipt>("interrupt_subagent", { target });
      if (!(steer ? ["queued", "missed", "rejected"] : ["requested", "not_found"]).includes(result)) throw Error();
      store.write({
        note: notes[result],
        ...(result === "queued" && { saved: [...(edit.saved ?? []), edit.text], text: "" }),
        ...(result === "rejected" && { closed: true }),
        ...(!steer && { stopped: true }),
      });
    } catch {
      store.write({ note: "agents.unknown", stopped: true });
    } finally { store.write({ busy: false }); }
  };

  return (
    <div ref={panel} className="mt-1 ml-4 mb-2 rounded-lg border border-black/[.08] dark:border-white/10 bg-zinc-50/80 dark:bg-black/20 p-2.5 space-y-2 text-[11.5px] leading-relaxed text-zinc-600 dark:text-zinc-300">
      <p className="selectable-text break-words">{child.title || t("agents.noGoal")}{child.model && <span className="text-zinc-400"> · {child.model}</span>}</p>
      {child.summary && <p className="selectable-text whitespace-pre-wrap break-words">{child.summary}</p>}
      {target ? <>
        {snapshot?.available && snapshot.text ? <>
          <div className="text-zinc-500 dark:text-zinc-400">{t("agents.tail")}{snapshot.truncated && t("agents.truncated")}</div>
          <pre ref={log} className="selectable-text font-mono text-[11px] max-h-44 overflow-auto whitespace-pre-wrap break-all">{snapshot.text}</pre>
        </> : <p>{snapshot === null ? t("agents.paused") : snapshot ? t("agents.empty") : t("agents.waiting")}</p>}
        <div className="flex gap-1.5 items-center">
          <input type="text" aria-label={t("agents.input", { number })} value={edit.text}
            className="min-w-0 flex-1 rounded-md bg-white dark:bg-zinc-800 px-2 py-1.5 border border-black/10 dark:border-white/10"
            placeholder={child.acceptingSteer && !edit.closed ? t("agents.prompt") : t("agents.closed")}
            readOnly={!canSteer} autoComplete="off" spellCheck={false}
            onCompositionStart={() => { composing.current = true; }}
            onCompositionEnd={() => { composing.current = false; }}
            onChange={e => store.write({ text: e.target.value })}
            onKeyDown={e => {
              if (composing.current || e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "Enter") e.preventDefault();
            }} />
          <button type="button" disabled={!canSteer || !edit.text.trim()} className="rounded-md bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 px-2 py-1 disabled:opacity-40" onClick={() => void act(true)}>{t("agents.steer")}</button>
          <button type="button" disabled={!canSend} className="rounded-md hover:bg-rose-500/10 text-rose-700 dark:text-rose-300 px-2 py-1 disabled:opacity-40" onClick={() => void act(false)}>{t("agents.stop")}</button>
        </div>
      </> : active(child) && !edit.stopped && <p>{!child.subagentId ? t("agents.noId") : t("agents.unverified")}</p>}
      {edit.note && !(child.missedSteer && edit.note === notes.queued) && <p role="status">{t(edit.note)}</p>}
      {child.missedSteer && <p className="text-amber-700 dark:text-amber-300">{t("agents.missedNotice")}</p>}
      {!target && edit.text && <p className="selectable-text break-all">{t("agents.kept", { text: edit.text })}</p>}
      {edit.saved && <details>
        <summary className="cursor-pointer">{t("agents.saved", { count: edit.saved.length })}</summary>
        {edit.saved.map((text, i) => <p key={i} className="selectable-text break-all">{text}</p>)}
      </details>}
    </div>
  );
}

export function SubagentTree({ rows, scope, streaming }: { rows: SubagentItem[]; scope?: ChildScope; streaming: boolean }) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState<string>();
  return <div className="space-y-1" data-subagents onKeyDown={e => e.stopPropagation()}>
    {rows.map((child, i) => {
      const open = child.key === expanded;
      const running = streaming && child.status === "running";
      const Icon = running ? Loader2 : child.status === "completed" ? Check : active(child) ? Clock : CircleAlert;
      const status = !streaming && active(child) ? t("agents.stopped") : t(`agents.${child.status}`);
      return <div key={child.key} style={{ paddingLeft: Math.max(0, child.depth - 1) * 10 }}>
        <button type="button" aria-expanded={open} onClick={() => setExpanded(open ? undefined : child.key)}
          className="w-full min-w-0 flex items-center gap-1.5 py-1 text-left text-xs text-zinc-600 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-white">
          <Icon className={`w-3.5 h-3.5 shrink-0 ${running ? "animate-spin text-amber-500" : child.status === "completed" ? "text-emerald-500" : "text-zinc-400"}`} />
          <span className="shrink-0 font-medium">{t("agents.number", { number: i + 1 })}</span>
          <span className="truncate flex-1">{child.title || t("agents.noGoal")}</span>
          {child.missedSteer && <span className="text-amber-600">{t("agents.missed")}</span>}
          <span className="shrink-0 text-zinc-500 dark:text-zinc-400">{status}</span>
          {running && child.activeTool && <code className="truncate max-w-[22%] rounded bg-zinc-500/10 px-1 text-[11px]">{child.activeTool}</code>}
          {child.durationMs != null && <span className="tabular-nums text-zinc-400">{(child.durationMs/1000).toFixed(1)}s</span>}
          <ChevronRight className={`w-3 h-3 shrink-0 ${open ? "rotate-90" : ""}`} />
        </button>
        {open && <Detail child={child} scope={scope} number={i + 1} />}
      </div>;
    })}
  </div>;
}
