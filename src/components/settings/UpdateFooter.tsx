import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Check, Copy, ExternalLink, RefreshCw } from "lucide-react";
import { version } from "../../../package.json";
import { useI18n } from "../../lib/i18n";
import { BREW_UPGRADE_COMMAND, availableUpdate, updateErrorText, updates, useUpdates } from "../../lib/updateCheck";

const action = "inline-flex items-center gap-1 shrink-0 rounded-md px-1.5 py-0.5 font-medium bg-zinc-500/10 hover:bg-zinc-500/20 disabled:opacity-50";

/** 设置面板底部的版本与更新栏。只提示和给出升级办法，不下载也不替换应用 */
export function UpdateFooter() {
  const { t, locale } = useI18n();
  const state = useUpdates();
  const [copied, setCopied] = useState(false);
  const update = availableUpdate(state, version);
  const status = state.error !== null ? t(...updateErrorText(state.error))
    : state.result && !update && t("updates.upToDate", { date: new Date(state.result.checkedAt).toLocaleDateString(locale) });
  // 窗口很矮时面板放不下，贴住底边才不会被裁掉
  return <footer data-update-footer className="shrink-0 sticky bottom-0 px-4 py-2 text-[11px] border-t border-zinc-500/15 bg-white dark:bg-zinc-900 text-zinc-500 dark:text-zinc-400">
    <div className="flex items-center gap-3">
      <span className="flex-1 truncate selectable-text">Dermes v{version} · MIT</span>
      <label title={t("updates.autoHint")} className="flex items-center gap-1.5">
        <input type="checkbox" checked={state.auto} onChange={e => updates.setAuto(e.target.checked)}/>{t("updates.auto")}
      </label>
      <button className={action} disabled={state.checking} onClick={() => void updates.check()}>
        <RefreshCw size={11}/>{t(state.checking ? "updates.checking" : "updates.check")}
      </button>
    </div>
    <div role="status">
      {status && <p data-update-status className={"pt-1.5 " + (state.error !== null ? "text-rose-600 dark:text-rose-400" : "")}>{status}</p>}
      {update && <div data-update-available className="pt-1.5 flex items-center gap-2">
        <span className="flex-1 truncate font-medium text-blue-600 dark:text-blue-400">{t("updates.available", { version: update.latestVersion })}</span>
        <button className={action} title={BREW_UPGRADE_COMMAND}
          onClick={() => void navigator.clipboard.writeText(BREW_UPGRADE_COMMAND).then(() => setCopied(true), () => {})}>
          {copied ? <Check size={11}/> : <Copy size={11}/>}{t(copied ? "updates.copied" : "updates.copy")}
        </button>
        <button className={action} onClick={() => void invoke("open_external_url", { url: update.releaseUrl }).catch(() => {})}>
          <ExternalLink size={11}/>{t("updates.open")}
        </button>
      </div>}
    </div>
  </footer>;
}
