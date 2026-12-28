import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Check, ExternalLink, FolderOpen, Monitor, Moon, Pencil, Plus, RefreshCw, Sun, Trash2, X } from "lucide-react";
import type { BootstrapState, ConnectionStatus, ProfilePublic } from "../types";
import { useI18n, type TranslationKey } from "../lib/i18n";
import { NodeDiagnosisCard } from "./NodeDiagnosisCard";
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
const icon = "rounded-lg p-1.5 text-zinc-500 dark:text-zinc-400 hover:bg-zinc-500/10 hover:text-current disabled:opacity-40";
const primary = "inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900 font-medium disabled:opacity-40";
const field = "block mt-1 w-full rounded-lg px-2.5 py-2 border border-zinc-500/20 bg-white dark:bg-zinc-950 disabled:opacity-50 selectable-text";
const note = "text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400";
const segment = "inline-flex items-center justify-center gap-1.5 flex-1 rounded-xl px-2 py-2 font-medium bg-zinc-500/5 hover:bg-zinc-500/10 aria-pressed:bg-zinc-900 aria-pressed:text-white dark:aria-pressed:bg-zinc-100 dark:aria-pressed:text-zinc-900";

function NodeForm({ profile, busy, submit, cancel }: {
  profile: ProfilePublic | null;
  busy: boolean;
  submit: (input: Record<string, unknown>, id: string) => void;
  cancel: () => void;
}) {
  const { t } = useI18n();
  const [clearKey, setClearKey] = useState(false);
  const [clearSsh, setClearSsh] = useState(false);
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    const text = (key: string) => String(data.get(key) ?? "").trim();
    const id = profile?.id ?? text("id");
    submit({
      isNew: !profile, id, name: text("name"), baseUrl: text("baseUrl"),
      expectedBaseUrl: profile?.baseUrl, expectedSshTarget: profile?.workspaceSshTarget,
      transport: text("transport") === "auto" ? null : text("transport"),
      apiKey: text("apiKey") || null, clearApiKey: clearKey,
      sshTunnel: text("sshTunnel") || null, clearSshTunnel: clearSsh,
    }, id);
  }
  return <form onSubmit={save} autoComplete="off" className="space-y-3">
    <div className="grid grid-cols-2 gap-3">
      <label>{t("settings.nodes.name")}<input name="name" className={field} required defaultValue={profile?.name}/></label>
      <label>{t("settings.nodes.id")}<input name="id" className={field} required pattern="[a-zA-Z0-9_\-]{1,48}"
        disabled={!!profile} defaultValue={profile?.id} placeholder="remote-dev"/></label>
    </div>
    <div className="grid grid-cols-3 gap-3">
      <label className="col-span-2">{t("settings.nodes.baseUrl")}<input name="baseUrl" className={field}
        type="url" required defaultValue={profile?.baseUrl ?? "http://127.0.0.1:8642"}/></label>
      <label>{t("settings.nodes.transport")}<select name="transport" className={field} defaultValue={profile?.transportMode ?? "auto"}>
        {["auto","gateway","api","runs","responses"].map(mode => <option key={mode}>{mode}</option>)}
      </select></label>
    </div>
    <div>
      {profile?.hasApiKey && <label className="float-right flex gap-1"><input type="checkbox"
        checked={clearKey} onChange={e => setClearKey(e.target.checked)}/>{t("settings.nodes.clearKey")}</label>}
      <label>{t("settings.nodes.apiKey")}<input name="apiKey" type="password" autoComplete="new-password" className={field}
        key={String(clearKey)} disabled={clearKey} placeholder={t(profile?.hasApiKey ? "settings.nodes.apiKeyKeep" : "settings.nodes.apiKeyEmpty")}/></label>
    </div>
    <div>
      {profile?.hasSshTunnel && <label className="float-right flex gap-1"><input type="checkbox"
        checked={clearSsh} onChange={e => setClearSsh(e.target.checked)}/>{t("settings.nodes.clearSsh")}</label>}
      <label>{t("settings.nodes.ssh")}<input name="sshTunnel" type="password" autoComplete="new-password" className={field}
        key={String(clearSsh)} disabled={clearSsh} placeholder={profile?.hasSshTunnel ? t("settings.nodes.sshKeep") : "ssh -N -L 18642:127.0.0.1:8642 user@remote-host"}/></label>
    </div>
    <p className={note}>{t("settings.nodes.credentials")}</p>
    <div className="flex justify-end gap-2">
      <button type="button" disabled={busy} className={icon} onClick={cancel}>{t("settings.nodes.cancel")}</button>
      <button type="submit" disabled={busy} className={primary}>{t("settings.nodes.save")}</button>
    </div>
  </form>;
}

export function SettingsModal({ initialTab = "appearance", onClose, preferences: prefs, systemLocale, onUpdatePreferences: update,
  profiles, activeProfileId, connection, checkingHealth, isStreaming, isLocalGateway, onSelectProfile,
  onRefreshHealth, onProfilesChanged, onOpenConfigInEditor }: Props) {
  const { t } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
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
      setError(String(err));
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
    className="m-auto w-[calc(100%-2rem)] max-w-lg rounded-2xl border border-zinc-500/15 bg-white/95 dark:bg-zinc-900/95 text-zinc-800 dark:text-zinc-100 backdrop-blur-2xl shadow-2xl text-xs overflow-hidden outline-none backdrop:bg-black/30 backdrop:backdrop-blur-[2px]">
    <div>
      <div className="flex items-center justify-between px-4 pt-3 pb-1">
        <h2 className="text-sm font-semibold">{t("settings.title")}</h2>
        <button disabled={saving} className={icon} aria-label={t("close")} onClick={onClose}><X size={16}/></button>
      </div>
      <div role="tablist" className="flex gap-5 px-4 border-b border-zinc-500/15">
        {tabs.map(key => <button key={key} role="tab" aria-selected={tab === key} disabled={saving}
          onClick={() => { if (key !== tab) { reset(); setTab(key); } }}
          className="py-2.5 border-b-2 font-medium border-transparent text-zinc-500 aria-selected:text-zinc-950 dark:aria-selected:text-white aria-selected:border-current">
          {t(`settings.tab.${key}`)}
        </button>)}
      </div>
      <div role="tabpanel" key={tab} className="p-4 min-h-[300px] max-h-[min(66vh,calc(100vh-120px))] overflow-y-auto space-y-4">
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
    </div>
  </dialog>;
}
