import { DoctorPanel } from "./OnboardingSetupCard";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useFadeScrollbar } from "./ThreadScroll";
import { invoke } from "@tauri-apps/api/core";
import {
  Boxes, ExternalLink, FolderOpen, Keyboard, MessageSquare, Monitor, Moon, Pencil, Plus,
  Server, SlidersHorizontal, Sun, Trash2, X,
} from "lucide-react";
import type { BotSummary, BootstrapState, ConnectionStatus, ProfilePublic } from "../types";
import { useI18n } from "../lib/i18n";
import { errorText } from "../hooks/shared";
import { NodeDiagnosisCard } from "./NodeDiagnosisCard";
import { NodeBadges, NodeForm } from "./settings/NodeForm";
import { NotificationOptions } from "./settings/NotificationOptions";
import { SettingsGroup, SettingsRow, SubpageHeader } from "./settings/Primitives";
import { ProvidersPane } from "./settings/ProvidersPane";
import { UpdateFooter } from "./settings/UpdateFooter";
import { compactAction, icon, note, primary, segmentedBtn, segmentedGroup } from "./settings/styles";
import type { LanguagePreference, UiPreferences, ResolvedLocale } from "../lib/preferences";
import type { ProvidersWorkspaceState, StudioOrigin } from "../lib/providerStudio";

export const settingsTabs = ["appearance", "interaction", "nodes", "providers"] as const;
export type SettingsTab = typeof settingsTabs[number];

interface Props {
  initialTab?: SettingsTab;
  initialScopeBotId?: string;
  origin?: StudioOrigin;
  bots?: BotSummary[];
  onClose: () => void;
  onReturnOrigin?: () => void;
  onEscapeRoot?: () => void;
  onOpenShortcuts?: () => void;
  onCatalogInvalidated?: (workspace: ProvidersWorkspaceState) => void;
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

const languages = { "zh-CN": "简体中文", en: "English", ja: "日本語" };
const useModalLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

export function SettingsModal({
  initialTab = "appearance",
  initialScopeBotId = "default",
  origin = "direct",
  bots = [],
  onClose,
  onReturnOrigin,
  onEscapeRoot,
  onOpenShortcuts,
  onCatalogInvalidated,
  preferences: prefs,
  systemLocale,
  onUpdatePreferences: update,
  profiles,
  activeProfileId,
  connection,
  checkingHealth,
  isStreaming,
  isLocalGateway,
  onSelectProfile,
  onRefreshHealth,
  onProfilesChanged,
  onOpenConfigInEditor,
}: Props) {
  const { t, locale } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const providersEscapeRef = useRef<(() => boolean) | null>(null);
  useFadeScrollbar(panel);

  const [tab, setTab] = useState<SettingsTab>(initialTab);
  // undefined 显示节点列表，null 打开新建节点空表单，否则冻结要编辑的公开节点快照
  const [editing, setEditing] = useState<ProfilePublic | null>();
  const [confirm, setConfirm] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [providersBusy, setProvidersBusy] = useState(false);
  const [enabledProviderCount, setEnabledProviderCount] = useState<number>();
  const [error, setError] = useState("");
  const modalLocked = saving || providersBusy;
  const busy = saving || isStreaming || checkingHealth;

  useModalLayoutEffect(() => {
    const el = dialog.current;
    if (!el) return;
    if (!el.open) el.showModal();
    el.focus({ preventScroll: true });
    return () => {
      if (el.open) el.close();
    };
  }, []);

  useModalLayoutEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  useModalLayoutEffect(() => {
    if (panel.current) panel.current.scrollTop = 0;
  }, [tab, editing]);

  // 打开设置中心时静默查询当前节点的已启用渠道数量，使左栏第 4 项计数徽标即时可见
  useEffect(() => {
    if (tab === "providers") return;
    let stale = false;
    invoke<ProvidersWorkspaceState>("fetch_providers_workspace", {
      profileId: activeProfileId,
      botId: initialScopeBotId,
    })
      .then(w => {
        if (stale || !w) return;
        if (w.capability === "http_client_only") {
          setEnabledProviderCount(w.clientCustomModels?.length ?? 0);
        } else {
          const count =
            (w.builtins?.filter(b => b.hasKey).length ?? 0) +
            (w.customProviders?.length ?? 0);
          setEnabledProviderCount(count);
        }
      })
      .catch(() => {});
    return () => { stale = true; };
  }, [activeProfileId, initialScopeBotId, tab]);

  function reset() {
    setEditing(undefined);
    setConfirm(undefined);
    setError("");
  }

  function handleEscape() {
    if (modalLocked) return;
    if (tab === "providers" && providersEscapeRef.current?.()) {
      return;
    }
    if (confirm || editing !== undefined) {
      reset();
      return;
    }
    if (onEscapeRoot) onEscapeRoot();
    else onClose();
  }

  function switchTab(next: SettingsTab) {
    if (modalLocked || next === tab) return;
    reset();
    setTab(next);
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
      // 节点可能已写入磁盘，只是钥匙串旧条目未清理：以磁盘配置刷新列表并照常提示错误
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

  const activeProfile = profiles.find(p => p.id === activeProfileId);
  const status = checkingHealth
    ? t("nodes.checking")
    : !connection?.ok
      ? t("nodes.offline")
      : [
          connection.activeTransport === "gateway" ? "Gateway" : "API",
          connection.latencyMs != null && connection.latencyMs + "ms",
        ]
          .filter(Boolean)
          .join(" · ");

  const navBtnClass =
    "shrink-0 min-[720px]:w-full rounded-xl px-2.5 py-1.5 min-[720px]:px-3 min-[720px]:py-2 text-left flex items-center gap-2 text-zinc-600 dark:text-zinc-400 hover:bg-black/[0.04] dark:hover:bg-white/[0.05] hover:text-zinc-900 dark:hover:text-zinc-100 aria-selected:bg-black/[0.07] dark:aria-selected:bg-white/[0.11] aria-selected:text-zinc-950 dark:aria-selected:text-white aria-selected:font-medium disabled:opacity-40";

  return (
    <dialog
      ref={dialog}
      data-settings-modal
      data-active-tab={tab}
      aria-label={t("settings.title")}
      aria-modal="true"
      tabIndex={-1}
      onCancel={e => {
        e.preventDefault();
        handleEscape();
      }}
      onKeyDown={e => {
        if (e.key !== "Escape" || e.nativeEvent.isComposing || e.keyCode === 229) return;
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) handleEscape();
      }}
      onMouseDown={e => {
        if (e.target === e.currentTarget && !modalLocked) onClose();
      }}
      className="m-auto p-0 w-[calc(100%-2rem)] max-w-[780px] h-[min(82vh,580px)] rounded-2xl border border-black/[0.08] dark:border-white/[0.1] bg-white/95 dark:bg-zinc-900/95 text-zinc-800 dark:text-zinc-100 backdrop-blur-2xl shadow-2xl text-xs overflow-hidden outline-none backdrop:bg-black/30 backdrop:backdrop-blur-[2px]"
    >
      <div className="flex h-full flex-col overflow-hidden">
        <div className="flex flex-1 min-h-0 flex-col min-[720px]:flex-row overflow-hidden">
          {/* 左侧双分组垂直导航栏（< 720px 窄屏自动收敛为紧凑顶部横排栏，零横向溢出） */}
          <div
            role="tablist"
            data-settings-rail
            aria-orientation="vertical"
            className="w-full min-[720px]:w-[196px] shrink-0 border-b min-[720px]:border-b-0 min-[720px]:border-r border-black/[0.07] dark:border-white/[0.08] bg-zinc-500/[0.035] dark:bg-white/[0.02] px-3 py-2 min-[720px]:p-3 flex items-center min-[720px]:items-stretch min-[720px]:flex-col gap-1 overflow-x-auto"
          >
            <h2 className="text-[13px] font-semibold text-zinc-900 dark:text-zinc-100 mr-1.5 min-[720px]:mr-0 min-[720px]:px-2.5 min-[720px]:pt-0.5 min-[720px]:pb-2 shrink-0">
              {t("settings.title")}
            </h2>

            {/* 分组 1：客户端 */}
            <div className="hidden min-[720px]:block px-2.5 pt-1 pb-0.5 text-[10.5px] font-medium text-zinc-400 dark:text-zinc-500">
              {t("settings.nav.client")}
            </div>
            <button
              type="button"
              role="tab"
              data-settings-tab="appearance"
              aria-selected={tab === "appearance"}
              disabled={modalLocked}
              onClick={() => switchTab("appearance")}
              className={navBtnClass}
            >
              <SlidersHorizontal size={14} className="shrink-0 opacity-75" />
              <span className="truncate">{t("settings.tab.appearance")}</span>
            </button>
            <button
              type="button"
              role="tab"
              data-settings-tab="interaction"
              aria-selected={tab === "interaction"}
              disabled={modalLocked}
              onClick={() => switchTab("interaction")}
              className={navBtnClass}
            >
              <MessageSquare size={14} className="shrink-0 opacity-75" />
              <span className="truncate">{t("settings.tab.interaction")}</span>
            </button>

            {/* 分组 2：引擎与算力 */}
            <div className="hidden min-[720px]:block px-2.5 pt-3 pb-0.5 text-[10.5px] font-medium text-zinc-400 dark:text-zinc-500">
              {t("settings.nav.engine")}
            </div>
            <button
              type="button"
              role="tab"
              data-settings-tab="nodes"
              aria-selected={tab === "nodes"}
              disabled={modalLocked}
              onClick={() => switchTab("nodes")}
              className={navBtnClass}
            >
              <Server size={14} className="shrink-0 opacity-75" />
              <span className="truncate flex-1">{t("settings.tab.nodes")}</span>
              <span
                data-nodes-status-dot={checkingHealth ? "checking" : connection?.ok ? "online" : "offline"}
                className={
                  "size-2 rounded-full shrink-0 " +
                  (checkingHealth ? "bg-zinc-400" : connection?.ok ? "bg-emerald-500" : "bg-rose-500")
                }
                aria-hidden
              />
            </button>
            <button
              type="button"
              role="tab"
              data-settings-tab="providers"
              aria-selected={tab === "providers"}
              disabled={modalLocked}
              onClick={() => switchTab("providers")}
              className={navBtnClass}
            >
              <Boxes size={14} className="shrink-0 opacity-75" />
              <span className="truncate flex-1">{t("settings.tab.providers")}</span>
              {enabledProviderCount !== undefined && enabledProviderCount > 0 && (
                <span
                  data-providers-count-badge
                  className="shrink-0 rounded-full bg-black/[0.07] dark:bg-white/[0.12] px-1.5 py-0.5 text-[10px] leading-none font-medium tabular-nums text-zinc-700 dark:text-zinc-200"
                >
                  {enabledProviderCount}
                </span>
              )}
            </button>
          </div>

          {/* 右侧主画布 */}
          {tab === "providers" ? (
            <ProvidersPane
              key={activeProfileId}
              profileId={activeProfileId}
              profileName={activeProfile?.name}
              initialBot={initialScopeBotId}
              origin={origin}
              bots={bots}
              onClose={onClose}
              onReturnOrigin={onReturnOrigin}
              onBusyChange={setProvidersBusy}
              onEnabledCountChange={setEnabledProviderCount}
              onCatalogInvalidated={onCatalogInvalidated}
              escapeRef={providersEscapeRef}
            />
          ) : (
            <div className="flex flex-1 min-w-0 min-h-0 flex-col overflow-hidden">
              <header className="shrink-0 flex items-center justify-between gap-2 px-5 h-12 border-b border-black/[0.06] dark:border-white/[0.08]">
                {tab === "nodes" && editing !== undefined ? (
                  <SubpageHeader
                    backLabel={t("settings.nodes.backToList")}
                    title={editing ? t("settings.nodes.editTitle", { name: editing.name }) : t("settings.nodes.add")}
                    onBack={reset}
                    disabled={saving}
                  />
                ) : (
                  <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                    {t(`settings.tab.${tab}`)}
                  </h3>
                )}

                <div className="flex items-center gap-2 shrink-0">
                  {tab === "nodes" && editing === undefined && (
                    <button
                      type="button"
                      disabled={busy}
                      className={primary + " py-1 px-2.5 text-[11.5px]"}
                      onClick={() => {
                        reset();
                        setEditing(null);
                      }}
                    >
                      <Plus size={13.5} />
                      {t("settings.nodes.add")}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={modalLocked}
                    className={icon}
                    aria-label={t("close")}
                    onClick={onClose}
                  >
                    <X size={16} />
                  </button>
                </div>
              </header>

              <div
                ref={panel}
                role="tabpanel"
                className="thread-scroll flex-1 min-h-0 overflow-y-auto overscroll-contain px-5 py-4 space-y-4"
              >
                {error && (
                  <div role="alert" className="rounded-xl p-2.5 bg-rose-500/10 text-rose-600 dark:text-rose-400 break-words">
                    {error}
                  </div>
                )}

                {/* 页签 1：通用（外观与阅读 + 语言与地区） */}
                {tab === "appearance" && (
                  <>
                    <SettingsGroup title={t("settings.group.appearance")}>
                      <SettingsRow
                        label={t("settings.theme.label")}
                        control={
                          <div role="group" aria-label={t("settings.theme.label")} className={segmentedGroup}>
                            {(["system", "light", "dark"] as const).map(theme => {
                              const Icon = { system: Monitor, light: Sun, dark: Moon }[theme];
                              return (
                                <button
                                  key={theme}
                                  type="button"
                                  data-theme-option={theme}
                                  className={segmentedBtn}
                                  aria-pressed={prefs.theme === theme}
                                  onClick={() => update({ theme })}
                                >
                                  <Icon size={13} />
                                  {t(`settings.theme.${theme}`)}
                                </button>
                              );
                            })}
                          </div>
                        }
                      />
                      <SettingsRow
                        label={t("paper.surface")}
                        description={t("settings.surface.desc")}
                        control={
                          <div role="group" aria-label={t("paper.surface")} className={segmentedGroup}>
                            {(["neutral", "warm"] as const).map(surfaceStyle => (
                              <button
                                key={surfaceStyle}
                                type="button"
                                data-surface-option={surfaceStyle}
                                className={segmentedBtn}
                                aria-pressed={prefs.surfaceStyle === surfaceStyle}
                                onClick={() => update({ surfaceStyle })}
                              >
                                {t(`paper.${surfaceStyle}`)}
                              </button>
                            ))}
                          </div>
                        }
                      />
                      <SettingsRow
                        label={t("paper.type")}
                        description={t("settings.typography.desc")}
                        control={
                          <div role="group" aria-label={t("paper.type")} className={segmentedGroup}>
                            {(["sans", "editorial"] as const).map(typographyMode => (
                              <button
                                key={typographyMode}
                                type="button"
                                data-typography-option={typographyMode}
                                className={segmentedBtn}
                                aria-pressed={prefs.typographyMode === typographyMode}
                                onClick={() => update({ typographyMode })}
                              >
                                {t(`paper.${typographyMode}`)}
                              </button>
                            ))}
                          </div>
                        }
                      />
                      <SettingsRow
                        label={t("settings.font.label")}
                        description={t("settings.font.desc")}
                        control={
                          <div role="group" aria-label={t("settings.font.label")} className={segmentedGroup}>
                            {(["compact", "default", "comfortable"] as const).map(fontScale => (
                              <button
                                key={fontScale}
                                type="button"
                                data-font-option={fontScale}
                                className={segmentedBtn}
                                aria-pressed={prefs.fontScale === fontScale}
                                onClick={() => update({ fontScale })}
                              >
                                {t(`settings.font.${fontScale}`)}
                              </button>
                            ))}
                          </div>
                        }
                      />
                    </SettingsGroup>

                    <SettingsGroup title={t("settings.group.language")}>
                      <SettingsRow
                        label={t("settings.lang.label")}
                        description={t("settings.lang.desc")}
                        htmlFor="dermes-lang-select"
                        control={
                          <select
                            id="dermes-lang-select"
                            className="rounded-lg border border-black/[0.1] dark:border-white/[0.12] bg-white dark:bg-zinc-900 px-2.5 py-1.5 text-xs font-medium selectable-text"
                            value={prefs.language}
                            onChange={e => update({ language: e.target.value as LanguagePreference })}
                          >
                            <option value="system">
                              {t("settings.lang.system")} ({languages[systemLocale]})
                            </option>
                            {Object.entries(languages).map(([key, name]) => (
                              <option key={key} value={key}>
                                {name}
                              </option>
                            ))}
                          </select>
                        }
                      />
                    </SettingsGroup>
                  </>
                )}

                {/* 页签 2：对话与通知 */}
                {tab === "interaction" && (
                  <>
                    <SettingsGroup title={t("settings.group.input")}>
                      <SettingsRow
                        label={t("settings.sendKey.label")}
                        description={t("settings.sendKey.desc")}
                        control={
                          <div role="group" aria-label={t("settings.sendKey.label")} className={segmentedGroup}>
                            {(["enter", "mod_enter"] as const).map(sendKeyMode => (
                              <button
                                key={sendKeyMode}
                                type="button"
                                data-sendkey-option={sendKeyMode}
                                className={segmentedBtn}
                                aria-pressed={prefs.sendKeyMode === sendKeyMode}
                                onClick={() => update({ sendKeyMode })}
                              >
                                {t(sendKeyMode === "enter" ? "settings.sendKey.enter" : "settings.sendKey.modEnter")}
                              </button>
                            ))}
                          </div>
                        }
                      />
                      <SettingsRow
                        label={t("settings.trace.label")}
                        description={t("settings.trace.desc")}
                        control={
                          <div role="group" aria-label={t("settings.trace.label")} className={segmentedGroup}>
                            {[false, true].map(autoExpandTrace => (
                              <button
                                key={String(autoExpandTrace)}
                                type="button"
                                data-trace-option={autoExpandTrace ? "expanded" : "collapsed"}
                                className={segmentedBtn}
                                aria-pressed={prefs.autoExpandTrace === autoExpandTrace}
                                onClick={() => update({ autoExpandTrace })}
                              >
                                {t(autoExpandTrace ? "settings.trace.expanded" : "settings.trace.collapsed")}
                              </button>
                            ))}
                          </div>
                        }
                      />
                    </SettingsGroup>

                    <SettingsGroup title={t("settings.group.notifications")}>
                      <NotificationOptions preferences={prefs} onUpdate={update} />
                    </SettingsGroup>

                    <SettingsGroup title={t("settings.group.shortcuts")}>
                      <SettingsRow
                        label={t("settings.shortcuts.title")}
                        description={t("settings.shortcuts.desc")}
                        control={
                          <button
                            type="button"
                            data-open-shortcuts
                            className={compactAction}
                            onClick={() => {
                              if (onOpenShortcuts) onOpenShortcuts();
                              else onClose();
                            }}
                          >
                            <Keyboard size={13.5} />
                            {t("settings.shortcuts.openSheet")}
                          </button>
                        }
                      />
                    </SettingsGroup>
                  </>
                )}

                {/* 页签 3：连接节点 */}
                {tab === "nodes" && connection && !connection.ok && (editing === undefined || editing?.id === activeProfileId) && (
                  <NodeDiagnosisCard key={activeProfileId} profileId={activeProfileId} connection={connection} checking={checkingHealth} />
                )}

                {tab === "nodes" && (editing !== undefined ? (
                  <NodeForm profile={editing} busy={busy} cancel={reset} submit={(input, id) => void mutate(id, input)} />
                ) : (
                  <>
                    <SettingsGroup title={t("settings.nodes.currentStatus")}>
                      <DoctorPanel
                        key={activeProfileId}
                        profileId={activeProfileId}
                        busy={busy}
                        nodeName={activeProfile?.name ?? activeProfileId}
                        statusText={status}
                        healthy={Boolean(connection?.ok)}
                        checkingHealth={checkingHealth}
                        onRefreshHealth={onRefreshHealth}
                      />
                    </SettingsGroup>

                    <SettingsGroup title={t("settings.nodes.savedGroup")}>
                      {profiles.map(p => {
                        const active = p.id === activeProfileId;
                        const confirming = confirm === p.id;
                        return (
                          <div
                            key={p.id}
                            data-profile-row={p.id}
                            className="flex items-center gap-1.5 px-3.5 py-2.5 hover:bg-zinc-500/[0.04] transition-colors"
                          >
                            <button
                              type="button"
                              disabled={active || busy}
                              className="flex-1 min-w-0 text-left"
                              onClick={() => {
                                reset();
                                onSelectProfile(p.id);
                              }}
                            >
                              <span className="flex items-center gap-1.5">
                                <span
                                  className={
                                    "size-2 rounded-full shrink-0 " +
                                    (!active || checkingHealth
                                      ? "bg-zinc-400"
                                      : connection?.ok
                                        ? "bg-emerald-500"
                                        : "bg-rose-500")
                                  }
                                />
                                <span className="text-[12.5px] font-medium text-zinc-800 dark:text-zinc-100 truncate">
                                  {p.name}
                                </span>
                                <span className="truncate text-zinc-500">({p.id})</span>
                                {p.hasSshTunnel && <span className="font-mono text-[10px]">SSH</span>}
                                <NodeBadges profile={p} />
                                {active && (
                                  <span className="ml-auto shrink-0 text-[11px] text-zinc-500 dark:text-zinc-400">
                                    {t("settings.nodes.active")} · {status}
                                  </span>
                                )}
                              </span>
                              <span className={note + " block truncate font-mono mt-0.5 pl-3.5"}>{p.baseUrl}</span>
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              title={t("settings.nodes.edit")}
                              className={icon}
                              onClick={() => {
                                reset();
                                setEditing(p);
                              }}
                            >
                              <Pencil size={14} />
                            </button>
                            {!active && profiles.length > 1 && (
                              <button
                                type="button"
                                disabled={busy}
                                title={t("settings.nodes.delete")}
                                className={icon + " flex items-center gap-1 hover:text-rose-500"}
                                onClick={() => (confirming ? void mutate(p.id) : setConfirm(p.id))}
                              >
                                <Trash2 size={14} />
                                {confirming && <span className="text-rose-500">{t("settings.nodes.confirmDelete")}</span>}
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </SettingsGroup>

                    <SettingsGroup title={t("settings.nodes.advancedGroup")}>
                      <SettingsRow
                        label={t("settings.advanced.openToml")}
                        description={t("settings.advanced.openTomlDesc")}
                        control={
                          <button type="button" className={compactAction} onClick={onOpenConfigInEditor}>
                            <ExternalLink size={13.5} />
                            <span>config.toml</span>
                          </button>
                        }
                      />
                      {isLocalGateway && (
                        <SettingsRow
                          label={t("settings.advanced.openHermesHome")}
                          description={t("settings.advanced.openHermesHomeDesc")}
                          control={
                            <button
                              type="button"
                              className={compactAction}
                              onClick={() =>
                                void invoke("reveal_hermes_home_in_finder").catch(err => setError(errorText(err, locale)))
                              }
                            >
                              <FolderOpen size={13.5} />
                              <span>~/.hermes</span>
                            </button>
                          }
                        />
                      )}
                    </SettingsGroup>
                  </>
                ))}
              </div>
            </div>
          )}
        </div>
        <UpdateFooter />
      </div>
    </dialog>
  );
}
