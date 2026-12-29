import type { TranslationKey, Translator } from "./i18n.ts";
import type { SubagentItem } from "../types.ts";

export type ChildScope = {
  profileId: string;
  botId: string;
  sessionId: string;
  requestId: string;
  runId: string;
};
export type ChildTarget = ChildScope & { subagentId: string };

export const statusLabel = {
  running: "执行中", queued: "排队中", completed: "已完成", failed: "失败", error: "出错",
  interrupted: "已中止", cancelled: "已取消", timeout: "超时", ended: "已结束",
};

export function active(child: SubagentItem) {
  return child.status === "running" || child.status === "queued";
}

export function collaboration(rows: SubagentItem[], streaming: boolean, t?: Translator) {
  const running = streaming ? rows.filter(r => r.status === "running").length : 0;
  const done = rows.filter(r => r.status === "completed").length;
  if (t) return t(running ? "agents.active" : "agents.summary", { running, done, total: rows.length });
  const prefix = running ? `正在并行协作 · ${running} 个子代理运行中` : "子代理协作";
  return `${prefix}（${done}/${rows.length} 已完成）`;
}

// One stable handle per child for this window only. Symbol keys are omitted
// from JSON, and no drafts, pending writes or log buffers enter model history.
const local = Symbol("child editor");
type Row = SubagentItem & { [local]?: Editor };
export type Edit = {
  text: string;
  saved?: string[];
  busy?: boolean;
  note?: TranslationKey;
  stopped?: boolean;
  closed?: boolean;
};

export function editor() {
  let value: Edit = { text: "" };
  const listeners = new Set<() => void>();
  return {
    read: () => value,
    write: (change: Partial<Edit>) => {
      value = { ...value, ...change };
      listeners.forEach(fn => fn());
    },
    subscribe: (fn: () => void) => {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
  };
}
type Editor = ReturnType<typeof editor>;
export const editorOf = (row: Row) => row[local];

export function mergeChild(rows: Row[] = [], update: SubagentItem): Row[] {
  const i = rows.findIndex(r => r.key === update.key);
  if (i < 0) return [...rows, { ...update, [local]: editor() }];
  const previous = rows[i];
  if (previous.subagentId && previous.subagentId !== update.subagentId) return rows;
  if (!active(previous) && previous.status !== update.status ||
      previous.status === "running" && update.status === "queued") return rows;
  const next = { ...previous, ...update, missedSteer: previous.missedSteer || update.missedSteer };
  if (!active(next)) {
    next.activeTool = null;
    next.verified = next.acceptingSteer = false;
  }
  return rows.map((r, index) => index === i ? next : r);
}

export type Tail = { available: boolean; text: string; truncated: boolean };

// Wait out an obsolete read before starting a fresh one, including across
// collapse/remount. Never reuse its contents in the next view.
const reading = new Map<string, Promise<void>>();
export function watchTail(
  target: ChildTarget, read: () => Promise<Tail>,
  show: (snapshot: Tail | null) => void,
  schedule = setTimeout, cancel = clearTimeout,
) {
  const key = JSON.stringify([target.requestId, target.runId, target.profileId,
    target.botId, target.sessionId, target.subagentId]);
  let disposed = false;
  let timer: ReturnType<typeof schedule> | undefined;
  const tick = async () => {
    while (!disposed && reading.has(key)) await reading.get(key);
    if (disposed) return;
    const task = read().then(snapshot => {
      if (disposed) return;
      const lines = snapshot.text.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
      show({ ...snapshot, text: snapshot.available ? lines.slice(-30).join("\n") : "" });
      timer = schedule(tick, 1500);
    }).catch(() => { if (!disposed) show(null); });
    reading.set(key, task);
    await task;
    if (reading.get(key) === task) reading.delete(key);
  };
  void tick();
  return () => {
    disposed = true;
    if (timer !== undefined) cancel(timer);
  };
}
