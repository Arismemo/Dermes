import { useI18n } from "../lib/i18n";
import type { Directory } from "../lib/sessionDirectory";

export function SessionFooter({ entry, onLoad }: { entry?: Directory; onLoad: (offset: number) => void }) {
  const { t } = useI18n();
  if (!entry) return null;
  return <div className="text-xs text-zinc-600 dark:text-zinc-300 p-2 break-words">
    {entry.loading ? <span role="status">{t("sidebar.loading")}</span>
      : entry.error ? <span role="alert">{entry.error} <button className="underline" onClick={() => onLoad(entry.retryOffset)}>{t("sidebar.retry")}</button></span>
      : entry.hasMore && <button className="hover:underline" onClick={() => onLoad(entry.nextOffset)}>{t("sidebar.more")}</button>}
  </div>;
}
