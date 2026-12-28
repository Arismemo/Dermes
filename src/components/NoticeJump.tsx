import { X } from "lucide-react";
import { useI18n } from "../lib/i18n";

/** 回到窗口后的一键回跳。过一会儿自己消失 */
export function NoticeJump({ node, belowToast, onJump, onDismiss }: {
  /** 要先换到的节点。就在当前节点上时为 null */
  node: string | null;
  belowToast: boolean;
  onJump: () => void;
  onDismiss: () => void;
}) {
  const { t } = useI18n();
  return <div role="status" data-notice-jump
    className={"fixed left-1/2 -translate-x-1/2 z-40 max-w-[calc(100vw-32px)] flex items-center rounded-full border border-zinc-500/15 bg-white/95 dark:bg-zinc-800/95 shadow-lg text-xs select-none " +
      (belowToast ? "top-22" : "top-12")}>
    <button type="button" className="min-w-0 truncate pl-3.5 pr-1 py-1.5 font-medium hover:underline" onClick={onJump}>
      {node === null ? t("notice.jump") : t("notice.jumpNode", { node })}
    </button>
    <button type="button" className="shrink-0 p-1.5 pr-2.5 text-zinc-500 hover:text-current" title={t("notice.dismiss")} onClick={onDismiss}>
      <X size={13}/>
    </button>
  </div>;
}
