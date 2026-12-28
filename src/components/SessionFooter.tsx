import type { Directory } from "../lib/sessionDirectory";

export function SessionFooter({ entry, onLoad }: { entry?: Directory; onLoad: (offset: number) => void }) {
  if (!entry) return null;
  return <div className="text-xs text-zinc-600 dark:text-zinc-300 p-2 break-words">
    {entry.loading ? <span role="status">正在加载会话…</span>
      : entry.error ? <span role="alert">{entry.error} <button className="underline" onClick={() => onLoad(entry.retryOffset)}>重试</button></span>
      : entry.hasMore && <button className="hover:underline" onClick={() => onLoad(entry.nextOffset)}>加载更多历史…</button>}
  </div>;
}
