import { DoctorPanel } from "./OnboardingSetupCard";
import { useLayoutEffect, useRef, useState } from "react";
import { useFadeScrollbar } from "./ThreadScroll";
import { invoke } from "@tauri-apps/api/core";
import { Check, ExternalLink, FolderOpen, Monitor, Moon, Pencil, Plus, RefreshCw, Sun, Trash2, X } from "lucide-react";
import type { BootstrapState, ConnectionStatus, ProfilePublic } from "../types";
import { useI18n, type TranslationKey } from "../lib/i18n";
import { errorText } from "../hooks/shared";
import { NodeDiagnosisCard } from "./NodeDiagnosisCard";
import { NodeBadges, NodeForm } from "./settings/NodeForm";
import { NotificationOptions } from "./settings/NotificationOptions";
import { UpdateFooter } from "./settings/UpdateFooter";
import { field, icon, note, primary, segment } from "./settings/styles";
import type { LanguagePreference, UiPreferences, ResolvedLocale } from "../lib/preferences";

export type SettingsTab = typeof tabs[number];

interface Props {
  initialTab?: SettingsTab;
  onClose: () => void;
  preferences: UiPreferences;
  systemLocale: ResolvedLocale;
  onUpdatePreferences: (patch: Partial<UiPreferences>) => void;
  profiles: ProfilePublic[];
  activeProfileId: string;
  connection: ConnectionStatus | null;
  checkingHealth: boolean;
  isStreaming: boolean;
  isLocalGateway: boolean;
  onSelectProfile: (id: string) => void;
  onRefreshHealth: () => void;
  onProfilesChanged: (next: BootstrapState, id: string) => void;
  onOpenProviders?: (tab: SettingsTab) => void;
  onOpenConfigInEditor: () => void;
}

const tabs = ["appearance", "interaction", "nodes"] as const;
const languages = { "zh-CN": "简体中文", en: "English", ja: "日本語" };
const shortcuts: [string, TranslationKey][] = [
  ["⌘K", "shortcut.commands"], ["⌘M", "shortcut.compute"],
  ["⌘I", "shortcut.inspector"], ["⌘B", "shortcut.sidebar"],
  ["⌘F", "shortcut.find"], ["⌘N", "shortcut.new"], ["⌘⇧N", "palette.defaultChat"],
  ["⌘1–9", "shortcut.switch"], ["⌘⇧E", "shortcut.export"],
  ["⌘,", "app.settings"], ["⌘⇧,", "shortcut.config"],
];

export function SettingsModal({ initialTab = "appearance", onClose, preferences: prefs, systemLocale, onUpdatePreferences: update,
  profiles, activeProfileId, connection, checkingHealth, isStreaming, isLocalGateway, onSelectProfile,
  onRefreshHealth, onProfilesChanged, onOpenProviders, onOpenConfigInEditor }: Props) {
  const { t, locale } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  useFadeScrollbar(panel);
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  // undefined shows the list, null opens a blank form, otherwise freeze the public edit snapshot.
  const [editing, setEditing] = useState<ProfilePublic | null>();
  const [confirm, setConfirm] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const busy = saving || isStreaming || checkingHealth;
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    el.focus();
    return () => el.close();
  }, []);
  useLayoutEffect(() => {
    if (panel.current) panel.current.scrollTop = 0;
  }, [tab]);

  function reset() {
    setEditing(undefined);
    setConfirm(undefined);
    setError("");
  }
  function back() {
    if (saving) return;
    if (confirm || editing !== undefined) reset();
    else onClose();
  }
  async function mutate(id: string, input?: Record<string, unknown>) {
    if (busy) return;
    setSaving(true);
    setError("");
    try {
      const next = input
        ? await invoke<BootstrapState>("upsert_profile_config", { input })
        : await invoke<BootstrapState>("delete_profile_config", { profileId: id });
      onProfilesChanged(next, id);
      reset();
    } catch (err) {
      // 节点可能已经存好，只是钥匙串没清理干净：以磁盘上的配置为准刷新列表，错误照样显示
      const next = await invoke<BootstrapState>("get_bootstrap_state").catch(() => null);
      if (next && JSON.stringify(next.profiles) !== JSON.stringify(profiles)) {
        onProfilesChanged(next, id);
        reset();
      }
      setError(errorText(err, locale));
    } finally {
      setSaving(false);
    }
  }
  const status = checkingHealth ? t("nodes.checking") : !connection?.ok ? t("nodes.offline")
    : [connection.activeTransport === "gateway" ? "Gateway" : "API",
      connection.latencyMs != null && connection.latencyMs + "ms"].filter(Boolean).join(" · ");
  return <dialog ref={dialog} aria-label={t("settings.title")} aria-modal="true" tabIndex={-1}
    onCancel={e => { e.preventDefault(); back(); }}
    onKeyDown={e => {
      if (e.key !== "Escape" || e.nativeEvent.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) back();
    }}
    onMouseDown={e => { if (e.target === e.currentTarget && !saving) onClose(); }}
    className="m-auto p-0 h-[min(560px,82vh)] w-[calc(100%-2rem)] max-w-lg rounded-2xl border border-zinc-500/15 bg-white/95 dark:bg-zinc-900/95 text-zinc-800 dark:text-zinc-100 backdrop-blur-2xl shadow-2xl text-xs overflow-hidden outline-none backdrop:bg-black/30 backdrop:backdrop-blur-[2px]">
    <div className="flex h-full flex-col overflow-hidden">
      <div className="shrink-0 flex items-center justify-between px-4 pt-3 pb-1">
        <h2 className="text-sm font-semibold">{t("settings.title")}</h2>
        <button disabled={saving} className={icon} aria-label={t("close")} onClick={onClose}><X size={16}/></button>
      </div>
      <div role="tablist" className="shrink-0 flex gap-5 px-4 border-b border-zinc-500/15">
        {tabs.map(key => <button key={key} role="tab" aria-selected={tab === key} disabled={saving}
          onClick={() => { if (key !== tab) { reset(); setTab(key); } }}
          className="py-2.5 border-b-2 font-medium border-transparent text-zinc-500 aria-selected:text-zinc-950 dark:aria-selected:text-white aria-selected:border-current">
          {t(`settings.tab.${key}`)}
        </button>)}
      </div>
      <div ref={panel} role="tabpanel" className="thread-scroll flex-1 min-h-0 overflow-y-auto p-4 space-y-4">
        {error && <div role="alert" className="rounded-lg p-2 bg-rose-500/10 text-rose-600 dark:text-rose-400 break-words">{error}</div>}
        {tab === "appearance" && <>
          <fieldset><legend className="font-medium mb-2">{t("settings.theme.label")}</legend>
            <div className="flex gap-2">{(["system","light","dark"] as const).map(theme => {
              const Icon = {system:Monitor, light:Sun, dark:Moon}[theme];
              return <button key={theme} data-theme-option={theme} className={segment} aria-pressed={prefs.theme === theme}
                onClick={() => update({theme})}><Icon size={14}/>{t(`settings.theme.${theme}`)}</button>;
            })}</div>
          </fieldset>
          <div className="space-y-1.5">
            <label htmlFor="dermes-lang-select" className="font-medium">{t("settings.lang.label")}</label>
            <select id="dermes-lang-select" className={field} value={prefs.language}
              onChange={e => update({ language:e.target.value as LanguagePreference })}>
              <option value="system">{t("settings.lang.system")} ({languages[systemLocale]})</option>
              {Object.entries(languages).map(([key,name]) => <option key={key} value={key}>{name}</option>)}
            </select>
            <p className={note}>{t("settings.lang.desc")}</p>
          </div>
          <fieldset><legend className="font-medium mb-2">{t("paper.surface")}</legend>
            <div className="flex gap-2">{(["neutral","warm"] as const).map(surfaceStyle =>
              <button key={surfaceStyle} data-surface-option={surfaceStyle} className={segment} aria-pressed={prefs.surfaceStyle === surfaceStyle}
                onClick={() => update({surfaceStyle})}>{t(`paper.${surfaceStyle}`)}</button>)}</div>
          </fieldset>
          <fieldset><legend className="font-medium mb-2">{t("paper.type")}</legend>
            <div className="flex gap-2">{(["sans","editorial"] as const).map(typographyMode =>
              <button key={typographyMode} data-typography-option={typographyMode} className={segment} aria-pressed={prefs.typographyMode === typographyMode}
                onClick={() => update({typographyMode})}>{t(`paper.${typographyMode}`)}</button>)}</div>
          </fieldset>
          <fieldset><legend className="font-medium mb-2">{t("settings.font.label")}</legend>
            <div className="flex gap-2">{(["compact","default","comfortable"] as const).map(fontScale =>
              <button key={fontScale} data-font-option={fontScale} className={segment} aria-pressed={prefs.fontScale === fontScale}
                onClick={() => update({fontScale})}>{t(`settings.font.${fontScale}`)}</button>)}</div>
            <p className={note + " mt-1.5"}>{t("settings.font.desc")}</p>
          </fieldset>
        </>}
        {tab === "interaction" && <>
          <fieldset><legend className="font-medium mb-2">{t("settings.sendKey.label")}</legend>
            <div className="grid gap-1.5">{(["enter","mod_enter"] as const).map(sendKeyMode =>
              <button key={sendKeyMode} className={segment + " justify-between px-3"} data-sendkey-option={sendKeyMode}
                aria-pressed={prefs.sendKeyMode === sendKeyMode} onClick={() => update({sendKeyMode})}>
                {t(sendKeyMode === "enter" ? "settings.sendKey.enter" : "settings.sendKey.modEnter")}
                {prefs.sendKeyMode === sendKeyMode && <Check size={14}/>}
              </button>)}</div>
            <p className={note + " mt-1.5"}>{t("settings.sendKey.desc")}</p>
          </fieldset>
          <fieldset><legend className="font-medium mb-2">{t("settings.trace.label")}</legend>
            <div className="flex gap-2">{[false,true].map(autoExpandTrace =>
              <button key={String(autoExpandTrace)} className={segment} aria-pressed={prefs.autoExpandTrace === autoExpandTrace}
                onClick={() => update({autoExpandTrace})}>{t(autoExpandTrace ? "settings.trace.expanded" : "settings.trace.collapsed")}</button>)}</div>
          </fieldset>
          <NotificationOptions preferences={prefs} onUpdate={update}/>
          <section className="border-t border-zinc-500/15 pt-3">
            <h3 className="font-medium mb-2">{t("settings.shortcuts.title")}</h3>
            <div className="grid grid-cols-2 gap-x-5 gap-y-1.5 text-[11px] text-zinc-600 dark:text-zinc-300">
              {shortcuts.map(([key,label]) => <div key={key} className="flex items-center justify-between gap-1">
                {t(label)}<kbd className="rounded bg-zinc-500/10 px-1.5 py-0.5 shrink-0">{key}</kbd>
              </div>)}
            </div>
          </section>
        </>}
        {/* 正在编辑别的节点时不显示，免得把当前节点的问题看成它的 */}
        {tab === "nodes" && connection && !connection.ok && (editing === undefined || editing?.id === activeProfileId) &&
          <NodeDiagnosisCard key={activeProfileId} profileId={activeProfileId} connection={connection} checking={checkingHealth}/>}
        {tab === "nodes" && (editing !== undefined
          ? <NodeForm profile={editing} busy={busy} cancel={reset} submit={(input,id) => void mutate(id,input)}/>
          : <>
            <div className="flex items-center gap-2">
              <h3 className="flex-1 font-medium">{t("settings.nodes.title")}</h3>
              <button disabled={busy} className={icon} title={t("nodes.refresh")} onClick={onRefreshHealth}>
                <RefreshCw size={14} className={checkingHealth ? "animate-spin" : ""}/>
              </button>
              <button disabled={busy} className={primary} onClick={() => { reset(); setEditing(null); }}>
                <Plus size={14}/>{t("settings.nodes.add")}
              </button>
            </div>
            <DoctorPanel key={activeProfileId} profileId={activeProfileId} busy={busy}/>
            <div className="space-y-1.5">{profiles.map(p => {
              const active = p.id === activeProfileId;
              const confirming = confirm === p.id;
              return <div key={p.id} data-profile-row={p.id} className="flex items-center gap-1 p-2.5 rounded-xl border border-zinc-500/15 hover:bg-zinc-500/5">
                <button disabled={active || busy} className="flex-1 min-w-0 text-left" onClick={() => { reset(); onSelectProfile(p.id); }}>
                  <span className="flex items-center gap-1.5">
                    <span className={"size-2 rounded-full shrink-0 " + (!active || checkingHealth ? "bg-zinc-400" : connection?.ok ? "bg-emerald-500" : "bg-rose-500")}/>
                    <span className="font-medium truncate">{p.name}</span>
                    <span className="truncate text-zinc-500">({p.id})</span>
                    {p.hasSshTunnel && <span className="font-mono text-[10px]">SSH</span>}
                    <NodeBadges profile={p}/>
                    {active && <span className="ml-auto shrink-0 text-[11px]">{t("settings.nodes.active")} · {status}</span>}
                  </span>
                  <span className={note + " block truncate font-mono mt-1"}>{p.baseUrl}</span>
                </button>
                <button disabled={busy} title={t("settings.nodes.edit")} className={icon} onClick={() => { reset(); setEditing(p); }}><Pencil size={14}/></button>
                {!active && profiles.length > 1 && <button disabled={busy} title={t("settings.nodes.delete")}
                  className={icon + " flex items-center gap-1 hover:text-rose-500"}
                  onClick={() => confirming ? void mutate(p.id) : setConfirm(p.id)}>
                  <Trash2 size={14}/>{confirming && <span className="text-rose-500">{t("settings.nodes.confirmDelete")}</span>}
                </button>}
              </div>;
            })}</div>
            <div className="flex flex-wrap justify-between gap-2 pt-3 border-t border-zinc-500/15">
              {onOpenProviders && <button data-provider-entry disabled={busy} className="hover:underline font-medium text-zinc-800 dark:text-zinc-100"
                onClick={() => onOpenProviders(tab)}>{t("providers.manageNodeEntry")}</button>}
              <button className="inline-flex items-center gap-1 hover:underline" onClick={onOpenConfigInEditor}>
                <ExternalLink size={14}/>{t("settings.advanced.openToml")}
              </button>
              {isLocalGateway && <button className="inline-flex items-center gap-1 hover:underline"
                onClick={() => void invoke("reveal_hermes_home_in_finder").catch(err => setError(String(err)))}>
                <FolderOpen size={14}/>{t("settings.advanced.openHermesHome")}
              </button>}
            </div>
          </>)}
      </div>
      <UpdateFooter/>
    </div>
  </dialog>;
}
