import { invoke } from "@tauri-apps/api/core";
import {
  Activity, ArrowLeft, ChevronDown, ChevronRight, Cpu, KeyRound, Plus, Search, Server, Star, Trash2, X,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { BotSummary } from "../types";
import { useI18n, type TranslationKey } from "../lib/i18n";
import { useFadeScrollbar } from "./ThreadScroll";
import {
  deriveProviderSlug, ENDPOINT_PRESETS, isBelowRecommendedContextLength, mergeProbe,
  normalizeProviderBaseUrl, previewResolvedEndpoint, providerError, sortCandidateModels,
  validBaseUrl, validateProviderSlug,
  type ConfiguredModel, type CustomEndpointPreset, type CustomProvider, type ProbeModelsResult,
  type ProviderApiMode, type ProvidersWorkspaceState, type StudioOrigin,
} from "../lib/providerStudio";

type Props = {
  profileId: string;
  profileName?: string;
  initialBot: string;
  origin?: StudioOrigin;
  bots: BotSummary[];
  onDismiss: () => void;
  onReturnOrigin: () => void;
  onEscapeRoot: () => void;
  onCatalogInvalidated: (workspace: ProvidersWorkspaceState) => void;
};

type Stage =
  | { kind: "overview" }
  | { kind: "catalog"; initialBuiltinId?: string }
  | { kind: "custom"; row?: CustomProvider; presetId?: string };

const control = "rounded-lg border border-zinc-500/20 px-2.5 py-1.5 bg-zinc-500/[.035] min-w-0 selectable-text";
const input = control + " w-full mt-1";
const button = "inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 shrink-0 hover:bg-zinc-500/10 disabled:opacity-40";
const primary = button + " bg-zinc-900 text-white hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-300";
const muted = "text-[11px] text-zinc-500 dark:text-zinc-400";
const useModalLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

const DAY0_OFFICIAL_IDS = ["openrouter", "anthropic", "openai"] as const;

export function ProviderStudioModal(props: Props) {
  const { t } = useI18n();
  const {
    profileId, profileName, bots, origin = "direct",
    onDismiss, onReturnOrigin, onEscapeRoot, onCatalogInvalidated,
  } = props;
  const dialog = useRef<HTMLDialogElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  useFadeScrollbar(scrollRef);

  const [botId, setBot] = useState(props.initialBot);
  const [workspace, setWorkspace] = useState<ProvidersWorkspaceState>();
  const [stage, setStage] = useState<Stage>({ kind: "overview" });
  const [filter, setFilter] = useState("");
  const [inlineBuiltinId, setInlineBuiltinId] = useState<string>();
  const [inlineKey, setInlineKey] = useState("");
  const [confirmRemoveKey, setConfirmRemoveKey] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey>();
  const [saved, setSaved] = useState(false);
  const [retry, setRetry] = useState(0);
  const [probeLatencyMs, setProbeLatencyMs] = useState<number>();

  const scope = { profileId, botId, route: workspace?.route };
  const client = workspace?.capability === "http_client_only";
  const isOverview = stage.kind === "overview";

  const scopeIds = [...new Set(["default", ...bots.map(b => b.id), ...(botId !== "default" ? [botId] : [])])];
  const showScopeSelector = !client && scopeIds.length > 1;

  const resetTransient = () => {
    setError(undefined);
    setSaved(false);
    setInlineBuiltinId(undefined);
    setInlineKey("");
    setConfirmRemoveKey(undefined);
    setProbeLatencyMs(undefined);
  };

  const goStage = (next: Stage) => {
    resetTransient();
    if (next.kind === "catalog" && next.initialBuiltinId) {
      setInlineBuiltinId(next.initialBuiltinId);
    }
    setStage(next);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  };

  const handleEscape = () => {
    if (busy) return;
    if (confirmRemoveKey) {
      setConfirmRemoveKey(undefined);
      return;
    }
    if (isOverview && inlineBuiltinId) {
      setInlineBuiltinId(undefined);
      setInlineKey("");
      return;
    }
    if (!client && !isOverview) {
      goStage({ kind: "overview" });
      return;
    }
    onEscapeRoot();
  };

  useModalLayoutEffect(() => {
    const el = dialog.current;
    if (!el) return;
    const prior = document.activeElement;
    if (!el.open) el.showModal();
    el.focus({ preventScroll: true });
    return () => {
      if (el.open) el.close();
      if (
        prior instanceof HTMLElement &&
        prior.isConnected &&
        (!document.activeElement || document.activeElement === document.body || el.contains(document.activeElement))
      ) {
        prior.focus({ preventScroll: true });
      }
    };
  }, []);

  useEffect(() => {
    let stale = false;
    setError(undefined);
    invoke<ProvidersWorkspaceState>("fetch_providers_workspace", { profileId, botId })
      .then(w => { if (!stale) setWorkspace(w); })
      .catch(err => { if (!stale) setError(providerError(err)); });
    return () => { stale = true; };
  }, [profileId, botId, retry]);

  async function save(edit: Record<string, unknown>, stayInCurrentView = false) {
    setBusy(true);
    setError(undefined);
    setSaved(false);
    let written = false;
    try {
      if (client) await invoke("upsert_client_custom_models", { ...scope, models: edit.models });
      else await invoke("update_provider", { ...scope, edit });
      written = true;
      if (!client && !stayInCurrentView) {
        setStage({ kind: "overview" });
      }
      setInlineBuiltinId(undefined);
      setInlineKey("");
      setConfirmRemoveKey(undefined);
      setProbeLatencyMs(undefined);
      const next = await invoke<ProvidersWorkspaceState>("fetch_providers_workspace", scope);
      setWorkspace(next);
      onCatalogInvalidated(next);
      setSaved(true);
    } catch (err) {
      if (written || err === "partial") {
        setStage({ kind: "overview" });
        setWorkspace(undefined);
        setError("providers.error.partial");
      } else {
        setError(providerError(err));
      }
    } finally {
      setBusy(false);
    }
  }

  const enabledBuiltins = workspace?.builtins.filter(b => b.hasKey) ?? [];
  const unconfiguredBuiltins = workspace?.builtins.filter(b => !b.hasKey) ?? [];
  const customProviders = workspace?.customProviders ?? [];
  const totalEnabled = enabledBuiltins.length + customProviders.length;

  const activeModelSummary = workspace?.activeModel
    ? (workspace.activeProvider ? `${workspace.activeProvider} / ${workspace.activeModel}` : workspace.activeModel)
    : t("providers.footerAuto");

  const headerTitle = client
    ? t("providers.registry") + (profileName ? ` (${profileName})` : "")
    : stage.kind === "catalog"
      ? t("providers.stageB.title")
      : stage.kind === "custom"
        ? (stage.row ? t("providers.stageC.editTitle", { name: stage.row.name }) : t("providers.stageC.newTitle"))
        : t("providers.title");

  const originBackKey: TranslationKey | null =
    origin === "compute"
      ? "providers.return.compute"
      : origin === "inspector"
        ? "providers.return.inspector"
        : origin === "settings"
          ? "providers.return.settings"
          : null;

  const modal = (
    <dialog
      ref={dialog}
      data-provider-studio
      data-stage={client ? "http" : stage.kind}
      aria-label={t("providers.title")}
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
        if (e.target === e.currentTarget && !busy) onDismiss();
      }}
      className="m-auto p-0 h-[min(600px,84vh)] w-[calc(100%-2rem)] max-w-xl rounded-2xl border border-zinc-500/15 bg-white/95 dark:bg-zinc-900/95 text-zinc-800 dark:text-zinc-100 backdrop-blur-2xl shadow-2xl text-xs overflow-hidden outline-none select-none backdrop:bg-black/30 backdrop:backdrop-blur-[2px]"
    >
      <div className="flex flex-col h-full overflow-hidden">
        {/* 顶栏（固定不滚） */}
        <header className="shrink-0 flex items-center gap-2 px-4 py-3 border-b border-zinc-500/15">
          {!client && !isOverview ? (
            <button
              type="button"
              data-studio-back
              className={button + " px-2 py-1 text-zinc-600 dark:text-zinc-300"}
              disabled={busy}
              onClick={() => goStage({ kind: "overview" })}
            >
              {t("providers.stageBack")}
            </button>
          ) : originBackKey ? (
            <button
              type="button"
              data-return-origin={origin}
              className={button + " px-2 py-1 text-zinc-600 dark:text-zinc-300"}
              disabled={busy}
              onClick={onReturnOrigin}
            >
              {t(originBackKey)}
            </button>
          ) : null}

          <h2 className="font-semibold text-sm truncate mr-auto">{headerTitle}</h2>

          {workspace?.capability === "ssh" && (
            <span className={muted + " shrink-0"}>{t("providers.ssh")}</span>
          )}

          {showScopeSelector && (
            <label className="flex items-center gap-1.5 shrink-0">
              <span className={muted}>{t("providers.scope")}:</span>
              <select
                className={control + " max-w-36 py-1"}
                aria-label={t("providers.scope")}
                value={botId}
                disabled={!isOverview || busy}
                onChange={e => {
                  resetTransient();
                  setWorkspace(undefined);
                  setBot(e.target.value);
                }}
              >
                {scopeIds.map(id => (
                  <option key={id} value={id}>
                    {id === "default" ? t("providers.global") : "@" + id}
                  </option>
                ))}
              </select>
            </label>
          )}

          <button
            type="button"
            className={button + " px-1.5"}
            aria-label={t("close")}
            disabled={busy}
            onClick={onDismiss}
          >
            <X size={16} />
          </button>
        </header>

        {/* 中部单画布三态滚动区（接入渐隐滚动条） */}
        <div
          ref={scrollRef}
          className="thread-scroll flex-1 min-h-0 overflow-y-auto overscroll-contain p-4"
        >
          {!workspace && !error && <p className={muted}>{t("providers.busy")}</p>}
          {!workspace && error && (
            <div className="py-8 text-center space-y-3">
              <p role="alert" className="text-rose-600 dark:text-rose-400">{t(error)}</p>
              <button type="button" className={button + " border border-zinc-500/20"} onClick={() => setRetry(n => n + 1)}>
                {t("sidebar.retry")}
              </button>
            </div>
          )}

          {workspace && (
            <fieldset className="min-w-0" disabled={busy}>
              {client ? (
                <HttpClientCatalog
                  models={workspace.clientCustomModels}
                  onSaveModels={models => save({ models }, true)}
                  onError={setError}
                />
              ) : stage.kind === "custom" ? (
                <StageCCustomEditor
                  key={stage.row?.id ?? stage.presetId ?? "new-custom"}
                  initial={stage.row}
                  initialPresetId={stage.presetId}
                  existingIds={new Set(customProviders.map(p => p.id))}
                  scope={scope}
                  onBusy={setBusy}
                  onError={setError}
                  onProbedLatency={setProbeLatencyMs}
                  onSave={edit => save(edit)}
                />
              ) : stage.kind === "catalog" ? (
                /* Stage B：添加渠道分类目录与内置官方渠道行内启用 */
                <div className="space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      data-catalog-gateway
                      onClick={() => goStage({ kind: "custom", presetId: "oneapi" })}
                      className="flex flex-col items-start gap-1 rounded-xl border border-zinc-500/15 bg-zinc-500/[.025] hover:bg-zinc-500/[.07] p-3 text-left transition-colors"
                    >
                      <span className="flex items-center gap-1.5 font-semibold text-zinc-900 dark:text-zinc-100">
                        <Server size={14} className="text-zinc-500 shrink-0" />
                        {t("providers.card.gatewayTitle")}
                      </span>
                      <span className={muted}>{t("providers.card.gatewayDesc")}</span>
                    </button>
                    <button
                      type="button"
                      data-catalog-local
                      onClick={() => goStage({ kind: "custom", presetId: "ollama" })}
                      className="flex flex-col items-start gap-1 rounded-xl border border-zinc-500/15 bg-zinc-500/[.025] hover:bg-zinc-500/[.07] p-3 text-left transition-colors"
                    >
                      <span className="flex items-center gap-1.5 font-semibold text-zinc-900 dark:text-zinc-100">
                        <Cpu size={14} className="text-zinc-500 shrink-0" />
                        {t("providers.card.localTitle")}
                      </span>
                      <span className={muted}>{t("providers.card.localDesc")}</span>
                    </button>
                  </div>

                  <div className="space-y-2.5 pt-1">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="font-semibold">
                        {t("providers.unconfiguredHeading", { count: unconfiguredBuiltins.length })}
                      </h3>
                      {unconfiguredBuiltins.length > 0 && (
                        <label className={control + " flex items-center gap-1.5 py-1 w-44"}>
                          <Search size={13} className="text-zinc-400 shrink-0" />
                          <input
                            aria-label={t("providers.filter")}
                            placeholder={t("providers.filter")}
                            className="bg-transparent w-full min-w-0"
                            value={filter}
                            onChange={e => setFilter(e.target.value)}
                          />
                        </label>
                      )}
                    </div>

                    {unconfiguredBuiltins.length === 0 ? (
                      <p className={muted + " py-3"}>{t("providers.allBuiltinsConfigured")}</p>
                    ) : (
                      <div className="rounded-xl border border-zinc-500/15 divide-y divide-zinc-500/10 overflow-hidden">
                        {unconfiguredBuiltins
                          .filter(b => (b.name + " " + b.keyEnv).toLowerCase().includes(filter.trim().toLowerCase()))
                          .map(row => {
                            const expanded = inlineBuiltinId === row.id;
                            return (
                              <div key={row.id} data-builtin={row.id} className="px-3 py-2.5 bg-zinc-500/[.015]">
                                <button
                                  type="button"
                                  data-toggle-builtin={row.id}
                                  aria-expanded={expanded}
                                  onClick={() => {
                                    setError(undefined);
                                    if (expanded) {
                                      setInlineBuiltinId(undefined);
                                      setInlineKey("");
                                    } else {
                                      setInlineBuiltinId(row.id);
                                      setInlineKey("");
                                    }
                                  }}
                                  className="w-full flex items-center justify-between gap-2 text-left"
                                >
                                  <span className="font-medium">{row.name}</span>
                                  <span className="flex items-center gap-2 min-w-0">
                                    {row.optionalKey && <span className={muted}>{t("providers.optional")}</span>}
                                    <code className={muted + " truncate"}>{row.keyEnv}</code>
                                  </span>
                                </button>
                                {expanded && (
                                  <div data-inline-key-form={row.id} className="mt-2.5 flex items-center gap-2">
                                    <input
                                      autoFocus
                                      type="password"
                                      autoComplete="new-password"
                                      aria-label={t("providers.key")}
                                      placeholder={t("providers.enterKeyPlaceholder", { env: row.keyEnv })}
                                      className={control + " flex-1"}
                                      value={inlineKey}
                                      onChange={e => setInlineKey(e.target.value)}
                                      onKeyDown={e => {
                                        if (e.key === "Enter" && !e.nativeEvent.isComposing && inlineKey.trim()) {
                                          e.preventDefault();
                                          void save({ action: "set_builtin_key", id: row.id, apiKey: inlineKey.trim() });
                                        }
                                      }}
                                    />
                                    <button
                                      type="button"
                                      className={button}
                                      onClick={() => {
                                        setInlineBuiltinId(undefined);
                                        setInlineKey("");
                                      }}
                                    >
                                      {t("providers.cancel")}
                                    </button>
                                    <button
                                      type="button"
                                      data-enable-builtin={row.id}
                                      className={primary}
                                      disabled={!inlineKey.trim()}
                                      onClick={() =>
                                        void save({ action: "set_builtin_key", id: row.id, apiKey: inlineKey.trim() })
                                      }
                                    >
                                      {t("providers.enable")}
                                    </button>
                                  </div>
                                )}
                              </div>
                            );
                          })}
                      </div>
                    )}
                  </div>
                </div>
              ) : totalEnabled === 0 ? (
                /* Stage A · 形态 A2：Day-0 零已配渠道起步引导卡 */
                <div data-day0-empty className="py-3 space-y-5">
                  <div className="text-center space-y-1">
                    <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                      {t("providers.day0.title")}
                    </h3>
                    <p className={muted}>{t("providers.day0.subtitle")}</p>
                  </div>

                  <div className="space-y-2">
                    <p className={muted + " font-medium"}>{t("providers.day0.officialLabel")}</p>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      {DAY0_OFFICIAL_IDS.map(id => {
                        const spec = workspace.builtins.find(b => b.id === id);
                        const label = spec?.name ?? (id === "openrouter" ? "OpenRouter" : id === "anthropic" ? "Anthropic" : "OpenAI");
                        const active = inlineBuiltinId === id && !!spec;
                        return (
                          <button
                            key={id}
                            type="button"
                            data-day0-builtin={id}
                            aria-pressed={active}
                            onClick={() => {
                              setError(undefined);
                              if (!spec) {
                                goStage({ kind: "catalog" });
                              } else if (active) {
                                setInlineBuiltinId(undefined);
                                setInlineKey("");
                              } else {
                                setInlineBuiltinId(id);
                                setInlineKey("");
                              }
                            }}
                            className={
                              "rounded-xl border px-3 py-2.5 font-medium text-center transition-colors " +
                              (active
                                ? "border-zinc-900 bg-zinc-900/5 dark:border-zinc-100 dark:bg-zinc-100/10"
                                : "border-zinc-500/15 bg-zinc-500/[.025] hover:bg-zinc-500/[.07]")
                            }
                          >
                            {label}
                          </button>
                        );
                      })}
                      <button
                        type="button"
                        data-day0-more
                        data-add-provider
                        onClick={() => goStage({ kind: "catalog" })}
                        className="rounded-xl border border-zinc-500/15 bg-zinc-500/[.025] hover:bg-zinc-500/[.07] px-3 py-2.5 font-medium text-center transition-colors"
                      >
                        {t("providers.day0.moreOfficial")}
                      </button>
                    </div>

                    {inlineBuiltinId && workspace.builtins.some(b => b.id === inlineBuiltinId) && (() => {
                      const target = workspace.builtins.find(b => b.id === inlineBuiltinId)!;
                      return (
                        <div data-inline-key-form={target.id} className="rounded-xl border border-zinc-500/20 bg-zinc-500/[.03] p-3 space-y-2">
                          <div className="flex items-center justify-between">
                            <span className="font-medium">{target.name}</span>
                            <code className={muted}>{target.keyEnv}</code>
                          </div>
                          <div className="flex items-center gap-2">
                            <input
                              autoFocus
                              type="password"
                              autoComplete="new-password"
                              aria-label={t("providers.key")}
                              placeholder={t("providers.enterKeyPlaceholder", { env: target.keyEnv })}
                              className={control + " flex-1"}
                              value={inlineKey}
                              onChange={e => setInlineKey(e.target.value)}
                              onKeyDown={e => {
                                if (e.key === "Enter" && !e.nativeEvent.isComposing && inlineKey.trim()) {
                                  e.preventDefault();
                                  void save({ action: "set_builtin_key", id: target.id, apiKey: inlineKey.trim() });
                                }
                              }}
                            />
                            <button
                              type="button"
                              className={button}
                              onClick={() => {
                                setInlineBuiltinId(undefined);
                                setInlineKey("");
                              }}
                            >
                              {t("providers.cancel")}
                            </button>
                            <button
                              type="button"
                              data-enable-builtin={target.id}
                              className={primary}
                              disabled={!inlineKey.trim()}
                              onClick={() =>
                                void save({ action: "set_builtin_key", id: target.id, apiKey: inlineKey.trim() })
                              }
                            >
                              {t("providers.enable")}
                            </button>
                          </div>
                        </div>
                      );
                    })()}
                  </div>

                  <div className="space-y-2">
                    <p className={muted + " font-medium"}>{t("providers.day0.customLabel")}</p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <button
                        type="button"
                        data-day0-gateway
                        onClick={() => goStage({ kind: "custom", presetId: "oneapi" })}
                        className="flex flex-col items-start gap-1 rounded-xl border border-zinc-500/15 bg-zinc-500/[.025] hover:bg-zinc-500/[.07] p-3 text-left transition-colors"
                      >
                        <span className="flex items-center gap-1.5 font-semibold text-zinc-900 dark:text-zinc-100">
                          <Server size={14} className="text-zinc-500 shrink-0" />
                          {t("providers.card.gatewayTitle")}
                        </span>
                        <span className={muted}>{t("providers.card.gatewayDesc")}</span>
                      </button>
                      <button
                        type="button"
                        data-day0-local
                        onClick={() => goStage({ kind: "custom", presetId: "ollama" })}
                        className="flex flex-col items-start gap-1 rounded-xl border border-zinc-500/15 bg-zinc-500/[.025] hover:bg-zinc-500/[.07] p-3 text-left transition-colors"
                      >
                        <span className="flex items-center gap-1.5 font-semibold text-zinc-900 dark:text-zinc-100">
                          <Cpu size={14} className="text-zinc-500 shrink-0" />
                          {t("providers.card.localTitle")}
                        </span>
                        <span className={muted}>{t("providers.card.localDesc")}</span>
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                /* Stage A · 形态 A1：已启用优先纯净概览（零未配置渠道平铺刷屏） */
                <div data-stage-a-enabled className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="font-semibold">
                      {t("providers.enabledHeading", { count: totalEnabled })}
                    </h3>
                    <button
                      type="button"
                      data-add-provider
                      className={primary}
                      onClick={() => goStage({ kind: "catalog" })}
                    >
                      {t("providers.addChannel")}
                    </button>
                  </div>

                  <div className="rounded-xl border border-zinc-500/15 divide-y divide-zinc-500/10 overflow-hidden bg-zinc-500/[.015]">
                    {enabledBuiltins.map(row => {
                      const editingKey = inlineBuiltinId === row.id;
                      const confirmingRemove = confirmRemoveKey === "builtin:" + row.id;
                      return (
                        <div
                          key={"builtin:" + row.id}
                          data-enabled-card={row.id}
                          data-builtin={row.id}
                          className="p-3 space-y-2"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="flex items-center gap-2 font-medium min-w-0">
                              <span className="size-2 rounded-full bg-emerald-500 shrink-0" />
                              <span className="truncate">{row.name}</span>
                            </span>
                            <span className={muted + " shrink-0"}>{t("providers.officialBadge")}</span>
                          </div>
                          <div className="flex items-center justify-between gap-2 pl-4">
                            <code className={muted + " truncate"}>{row.keyEnv}</code>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                data-edit-builtin-key={row.id}
                                className={button + " py-1 px-2"}
                                onClick={() => {
                                  setConfirmRemoveKey(undefined);
                                  setError(undefined);
                                  if (editingKey) {
                                    setInlineBuiltinId(undefined);
                                    setInlineKey("");
                                  } else {
                                    setInlineBuiltinId(row.id);
                                    setInlineKey("");
                                  }
                                }}
                              >
                                <KeyRound size={12} />
                                {t("providers.changeKey")}
                              </button>
                              <button
                                type="button"
                                data-remove-provider={row.id}
                                className={
                                  button +
                                  " py-1 px-2 " +
                                  (confirmingRemove ? "text-rose-600 dark:text-rose-400 bg-rose-500/10 font-medium" : "")
                                }
                                onClick={() => {
                                  setInlineBuiltinId(undefined);
                                  if (confirmingRemove) {
                                    void save({ action: "set_builtin_key", id: row.id, apiKey: "" }, true);
                                  } else {
                                    setConfirmRemoveKey("builtin:" + row.id);
                                  }
                                }}
                              >
                                {t(confirmingRemove ? "providers.confirmRemove" : "providers.remove")}
                              </button>
                            </div>
                          </div>

                          {editingKey && (
                            <div data-inline-key-form={row.id} className="pl-4 pt-1 flex items-center gap-2">
                              <input
                                autoFocus
                                type="password"
                                autoComplete="new-password"
                                aria-label={t("providers.key")}
                                placeholder={t("providers.newKeyPlaceholder", { env: row.keyEnv })}
                                className={control + " flex-1"}
                                value={inlineKey}
                                onChange={e => setInlineKey(e.target.value)}
                                onKeyDown={e => {
                                  if (e.key === "Enter" && !e.nativeEvent.isComposing && inlineKey.trim()) {
                                    e.preventDefault();
                                    void save({ action: "set_builtin_key", id: row.id, apiKey: inlineKey.trim() }, true);
                                  }
                                }}
                              />
                              <button
                                type="button"
                                className={button}
                                onClick={() => {
                                  setInlineBuiltinId(undefined);
                                  setInlineKey("");
                                }}
                              >
                                {t("providers.cancel")}
                              </button>
                              <button
                                type="button"
                                className={primary}
                                disabled={!inlineKey.trim()}
                                onClick={() =>
                                  void save({ action: "set_builtin_key", id: row.id, apiKey: inlineKey.trim() }, true)
                                }
                              >
                                {t("providers.save")}
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}

                    {customProviders.map(row => {
                      const confirmingRemove = confirmRemoveKey === "custom:" + row.id;
                      const modeLabel = t(`providers.modeShort.${row.apiMode}`);
                      const countLabel = row.discoverModels
                        ? t("providers.dynamicBadge")
                        : t("providers.count", { count: row.models.length });
                      const subDetail = row.defaultModel
                        ? `★ ${row.defaultModel}`
                        : row.hasKey
                          ? row.keyEnv
                          : t("providers.keylessLocal");

                      return (
                        <div
                          key={"custom:" + row.id}
                          data-enabled-card={row.id}
                          data-provider={row.id}
                          className="p-3 space-y-1.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="flex items-center gap-2 min-w-0">
                              <span className="size-2 rounded-full bg-emerald-500 shrink-0" />
                              <span className="font-medium truncate">{row.name}</span>
                              <span className={muted + " truncate"}>({row.id})</span>
                            </span>
                            <span className={muted + " shrink-0"}>
                              {modeLabel} · {countLabel}
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-2 pl-4">
                            <span className={muted + " truncate"}>
                              {row.baseUrl} · {subDetail}
                            </span>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                data-edit-custom={row.id}
                                className={button + " py-1 px-2"}
                                onClick={() => goStage({ kind: "custom", row })}
                              >
                                {t("providers.edit")}
                              </button>
                              <button
                                type="button"
                                data-remove-provider={row.id}
                                className={
                                  button +
                                  " py-1 px-2 " +
                                  (confirmingRemove ? "text-rose-600 dark:text-rose-400 bg-rose-500/10 font-medium" : "")
                                }
                                onClick={() => {
                                  setInlineBuiltinId(undefined);
                                  if (confirmingRemove) {
                                    void save({ action: "delete_custom", id: row.id, editing: true }, true);
                                  } else {
                                    setConfirmRemoveKey("custom:" + row.id);
                                  }
                                }}
                              >
                                {t(confirmingRemove ? "providers.confirmRemove" : "providers.remove")}
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </fieldset>
          )}
        </div>

        {/* 底栏（固定黏性操作与状态区） */}
        <footer className="shrink-0 flex items-center justify-between gap-3 px-4 py-2.5 border-t border-zinc-500/15 bg-white/90 dark:bg-zinc-900/90">
          {stage.kind === "custom" && !client ? (
            <>
              <div className="min-w-0 flex-1 truncate">
                {error ? (
                  <span role="alert" className="text-rose-600 dark:text-rose-400">{t(error)}</span>
                ) : busy ? (
                  <span role="status" className={muted}>{t("providers.busy")}</span>
                ) : probeLatencyMs !== undefined ? (
                  <span role="status" data-probe-status className="text-emerald-600 dark:text-emerald-400 font-medium">
                    {t("providers.probeOk", { ms: probeLatencyMs })}
                  </span>
                ) : null}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  className={button}
                  disabled={busy}
                  onClick={() => goStage({ kind: "overview" })}
                >
                  {t("providers.cancel")}
                </button>
                <button
                  type="submit"
                  form="provider-stage-c-form"
                  data-save-provider
                  disabled={busy}
                  className={primary}
                >
                  {t("providers.saveProvider")}
                </button>
              </div>
            </>
          ) : error ? (
            <span role="alert" className="text-rose-600 dark:text-rose-400 truncate">{t(error)}</span>
          ) : busy ? (
            <span role="status" className={muted}>{t("providers.busy")}</span>
          ) : client ? (
            <span role="status" className={muted + " truncate"}>
              {t(saved ? "providers.httpSaved" : "providers.footerHint")}
            </span>
          ) : stage.kind === "catalog" ? (
            <span className={muted + " truncate"}>{t("providers.envPrivacyHint")}</span>
          ) : saved ? (
            <>
              <span role="status" className={muted + " truncate"}>{t("providers.saved")}</span>
              <span className={muted + " shrink-0"}>{t("providers.footerHint")}</span>
            </>
          ) : (
            <>
              <span className={muted + " truncate"}>
                {t("providers.footerActive", { model: activeModelSummary })}
              </span>
              <span className={muted + " shrink-0"}>{t("providers.footerHint")}</span>
            </>
          )}
        </footer>
      </div>
    </dialog>
  );

  return typeof document !== "undefined" ? createPortal(modal, document.body) : modal;
}

interface HttpCatalogProps {
  models: ConfiguredModel[];
  onSaveModels: (models: ConfiguredModel[]) => Promise<void>;
  onError: (key?: TranslationKey) => void;
}

function HttpClientCatalog({ models, onSaveModels, onError }: HttpCatalogProps) {
  const { t } = useI18n();
  const [draftId, setDraftId] = useState("");
  const [draftReasoning, setDraftReasoning] = useState(false);

  const addModel = () => {
    const id = draftId.trim();
    if (!id || /[\s*]/.test(id)) {
      onError("providers.error.invalid");
      return;
    }
    onError(undefined);
    const exists = models.some(m => m.id === id);
    const next = exists
      ? models.map(m => (m.id === id ? { ...m, supportsReasoning: draftReasoning } : m))
      : [...models, { id, supportsReasoning: draftReasoning }];
    setDraftId("");
    void onSaveModels(next);
  };

  return (
    <div className="space-y-4">
      <p className={muted + " leading-relaxed"}>{t("providers.http")}</p>

      <div className="flex items-center gap-2">
        <input
          className={control + " flex-1"}
          aria-label={t("providers.manual")}
          placeholder={t("providers.httpInputPlaceholder")}
          value={draftId}
          onChange={e => setDraftId(e.target.value)}
          onKeyDown={e => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              addModel();
            }
          }}
        />
        <button
          type="button"
          data-http-reasoning
          aria-pressed={draftReasoning}
          onClick={() => setDraftReasoning(v => !v)}
          className={
            button +
            " border " +
            (draftReasoning
              ? "border-zinc-900 bg-zinc-900/10 dark:border-zinc-100 dark:bg-zinc-100/15 font-medium"
              : "border-zinc-500/20 text-zinc-500")
          }
        >
          {t(draftReasoning ? "providers.reasonOn" : "providers.reasonShort")}
        </button>
        <button
          type="button"
          data-http-add
          className={primary}
          disabled={!draftId.trim()}
          onClick={addModel}
        >
          {t("providers.httpAdd")}
        </button>
      </div>

      {models.length === 0 ? (
        <p className={muted + " py-4 text-center"}>{t("providers.httpEmpty")}</p>
      ) : (
        <div className="rounded-xl border border-zinc-500/15 divide-y divide-zinc-500/10 overflow-hidden">
          {models.map(m => (
            <div key={m.id} data-model-id={m.id} className="flex items-center gap-2 px-3 py-2">
              <span className="flex-1 truncate font-mono" title={m.id}>{m.id}</span>
              <button
                type="button"
                data-reasoning-toggle
                aria-pressed={!!m.supportsReasoning}
                onClick={() =>
                  void onSaveModels(
                    models.map(row =>
                      row.id === m.id ? { ...row, supportsReasoning: !row.supportsReasoning } : row
                    )
                  )
                }
                className={
                  button +
                  " py-1 px-2 border " +
                  (m.supportsReasoning
                    ? "border-zinc-900/30 bg-zinc-900/5 dark:border-zinc-100/30 dark:bg-zinc-100/10 font-medium"
                    : "border-zinc-500/15 text-zinc-500")
                }
              >
                {t(m.supportsReasoning ? "providers.reasonOn" : "providers.reasonShort")}
              </button>
              <button
                type="button"
                aria-label={t("providers.remove")}
                className={button + " py-1 px-2 text-zinc-500 hover:text-rose-600"}
                onClick={() => void onSaveModels(models.filter(row => row.id !== m.id))}
              >
                {t("providers.remove")}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

interface StageCEditorProps {
  initial?: CustomProvider;
  initialPresetId?: string;
  existingIds: ReadonlySet<string>;
  scope: { profileId: string; botId: string; route?: string };
  onBusy: (flag: boolean) => void;
  onError: (key?: TranslationKey) => void;
  onProbedLatency: (ms?: number) => void;
  onSave: (edit: Record<string, unknown>) => Promise<void>;
}

function resolveUniquePresetSlug(baseSlug: string, existingIds: ReadonlySet<string>): string {
  if (!existingIds.has(baseSlug)) return baseSlug;
  for (let i = 2; i < 100; i++) {
    const candidate = `${baseSlug}-${i}`;
    if (!existingIds.has(candidate)) return candidate;
  }
  return baseSlug;
}

function StageCCustomEditor({
  initial,
  initialPresetId,
  existingIds,
  scope,
  onBusy,
  onError,
  onProbedLatency,
  onSave,
}: StageCEditorProps) {
  const { t } = useI18n();
  const initialPreset = !initial && initialPresetId
    ? ENDPOINT_PRESETS.find(p => p.id === initialPresetId)
    : undefined;

  const [name, setName] = useState(initial?.name ?? initialPreset?.defaultName ?? "");
  const [presetSlug, setPresetSlug] = useState<string | undefined>(
    initialPreset ? resolveUniquePresetSlug(initialPreset.defaultSlug, existingIds) : undefined
  );
  const [slugInput, setSlugInput] = useState(initial?.id ?? "");
  const [url, setUrl] = useState(initial?.baseUrl ?? initialPreset?.baseUrl ?? "");
  const [apiMode, setMode] = useState<ProviderApiMode>(
    initial?.apiMode ?? initialPreset?.apiMode ?? "chat_completions"
  );
  const [apiKey, setKey] = useState("");
  const [rows, setRows] = useState<ConfiguredModel[]>(initial?.models ?? []);
  const [selected, setSelected] = useState<Set<string>>(() => new Set((initial?.models ?? []).map(m => m.id)));
  const [preferred, setPreferred] = useState<string | undefined>(initial?.defaultModel);
  const [discoverModels, setDiscoverModels] = useState(initial?.discoverModels ?? false);
  const [setDefault, setPrimaryDefault] = useState(false);
  const [contextOverride, setContextOverride] = useState("");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [manualOpen, setManualOpen] = useState(false);
  const [manualInput, setManualInput] = useState("");
  const [probed, setProbed] = useState(false);
  const manualInputRef = useRef<HTMLInputElement>(null);

  const baseUrl = normalizeProviderBaseUrl(url);
  const autoDerived = presetSlug ?? deriveProviderSlug(name, baseUrl);
  const id = initial ? initial.id : slugInput.trim() || autoDerived;
  const resolvedKeyEnv = initial?.keyEnv || `PROVIDER_${id.toUpperCase().replace(/-/g, "_")}_API_KEY`;

  const parsedContext = contextOverride.trim() ? Number(contextOverride.trim()) : undefined;
  const contextInvalid =
    parsedContext !== undefined && (!Number.isInteger(parsedContext) || parsedContext <= 0);

  const selectedModels = rows
    .filter(m => selected.has(m.id))
    .map(m => (parsedContext !== undefined && !contextInvalid ? { ...m, contextLength: parsedContext } : m));

  const defaultModel =
    preferred && selected.has(preferred) ? preferred : selectedModels[0]?.id;

  const sortedRows = sortCandidateModels(rows, selected, defaultModel);
  const filteredRows = sortedRows.filter(m =>
    m.id.toLowerCase().includes(query.trim().toLowerCase())
  );

  const shortlistExpanded = Boolean(initial || probed || rows.length > 0 || manualOpen);

  const invalid: TranslationKey | undefined =
    validateProviderSlug(id) ??
    (!validBaseUrl(baseUrl) ? "providers.error.url" : undefined) ??
    (contextInvalid ? "providers.error.invalid" : undefined);

  const applyPreset = (p: CustomEndpointPreset) => {
    setName(p.defaultName);
    setPresetSlug(resolveUniquePresetSlug(p.defaultSlug, existingIds));
    setSlugInput("");
    setUrl(p.baseUrl);
    setMode(p.apiMode);
    setKey("");
    setRows([]);
    setSelected(new Set());
    setPreferred(undefined);
    setProbed(false);
    onProbedLatency(undefined);
    onError(undefined);
  };

  async function handleProbe() {
    if (invalid) {
      onError(invalid);
      return;
    }
    onBusy(true);
    onError(undefined);
    onProbedLatency(undefined);
    try {
      const edit = {
        id,
        name: name.trim() || id,
        baseUrl,
        apiMode,
        apiKey,
        editing: !!initial,
        action: "probe",
      };
      const res = await invoke<ProbeModelsResult>("probe_provider_endpoint", { ...scope, edit });
      const found = res.models ?? [];
      setRows(prev => mergeProbe(prev, found));
      if (!probed && !initial && rows.length === 0) {
        const firstFive = found.slice(0, 5).map(m => m.id);
        setSelected(new Set(firstFive));
        if (firstFive[0]) setPreferred(firstFive[0]);
      }
      setProbed(true);
      onProbedLatency(res.latencyMs);
      setQuery("");
      if (!found.length) onError("providers.noModels");
    } catch (err) {
      onError(providerError(err));
    } finally {
      onBusy(false);
    }
  }

  function appendManualModel() {
    const mid = manualInput.trim();
    if (!mid || /[\s*]/.test(mid)) {
      onError("providers.error.invalid");
      return;
    }
    onError(undefined);
    setRows(prev => mergeProbe(prev, [{ id: mid }]));
    setSelected(prev => {
      const next = new Set(prev);
      next.add(mid);
      return next;
    });
    if (!defaultModel) setPreferred(mid);
    setManualInput("");
    setQuery("");
  }

  function updateModel(mid: string, patch: Partial<ConfiguredModel>) {
    setRows(prev => prev.map(m => (m.id === mid ? { ...m, ...patch } : m)));
  }

  const showContextWarning =
    parsedContext !== undefined
      ? isBelowRecommendedContextLength(parsedContext)
      : selectedModels.some(m => isBelowRecommendedContextLength(m.contextLength));

  return (
    <form
      id="provider-stage-c-form"
      className="space-y-3.5"
      onSubmit={e => {
        e.preventDefault();
        if (invalid) {
          onError(invalid);
          return;
        }
        if (!selectedModels.length && !discoverModels) {
          onError("providers.error.invalid");
          return;
        }
        void onSave({
          id,
          name: name.trim() || id,
          baseUrl,
          apiMode,
          apiKey,
          editing: !!initial,
          action: "upsert_custom",
          models: selectedModels,
          defaultModel,
          discoverModels,
          setDefault: Boolean(defaultModel && setDefault),
        });
      }}
    >
      {/* 快捷预设芯片（仅新建时显示） */}
      {!initial && (
        <div className="flex items-center gap-1 flex-wrap">
          <span className={muted + " mr-0.5"}>{t("providers.presetsLabel")}:</span>
          {ENDPOINT_PRESETS.map(p => (
            <button
              type="button"
              key={p.id}
              data-preset={p.id}
              onClick={() => applyPreset(p)}
              className="rounded-md px-2 py-0.5 text-[11px] border border-zinc-500/15 bg-zinc-500/[.04] hover:bg-zinc-500/10"
            >
              {t(p.labelKey)}
            </button>
          ))}
        </div>
      )}

      {/* 第一态：连接四要素（名称 + 协议分段胶囊 + Base URL + API 密钥与探测按钮） */}
      <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-2.5 items-end">
        <label className="block min-w-0">
          <span className="font-medium">{t("providers.name")}</span>
          <input
            className={input}
            aria-label={t("providers.name")}
            value={name}
            onChange={e => {
              setName(e.target.value);
              setPresetSlug(undefined);
            }}
          />
        </label>

        <div>
          <span className="block font-medium mb-1">{t("providers.mode")}</span>
          <div
            role="group"
            aria-label={t("providers.mode")}
            className="inline-flex rounded-lg border border-zinc-500/20 p-0.5 bg-zinc-500/[.04]"
          >
            {(["chat_completions", "codex_responses", "anthropic_messages"] as const).map(m => {
              const active = apiMode === m;
              return (
                <button
                  type="button"
                  key={m}
                  data-api-mode={m}
                  aria-pressed={active}
                  onClick={() => setMode(m)}
                  className={
                    "rounded-md px-2 py-1 text-[11px] font-medium transition-colors " +
                    (active
                      ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                      : "text-zinc-600 dark:text-zinc-300 hover:bg-zinc-500/10")
                  }
                >
                  {t(`providers.modeShort.${m}`)}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <div className="space-y-1">
        <label className="block">
          <span className="font-medium">{t("providers.base")}</span>
          <input
            className={input}
            aria-label={t("providers.base")}
            value={url}
            onBlur={() => {
              if (url.trim()) setUrl(baseUrl);
            }}
            onChange={e => setUrl(e.target.value)}
          />
        </label>
        {url.trim() && (
          <p className={muted + " break-all selectable-text"}>
            {!validBaseUrl(baseUrl)
              ? t("providers.error.url")
              : `${t("providers.preview")}: ${previewResolvedEndpoint(baseUrl, apiMode)}`}
          </p>
        )}
      </div>

      <div className="flex gap-2 items-end">
        <label className="flex-1 min-w-0">
          <span className="font-medium">{t("providers.keyLabel")}</span>
          <input
            type="password"
            autoComplete="new-password"
            aria-label={t("providers.key")}
            className={input}
            value={apiKey}
            placeholder={t(initial?.hasKey ? "providers.keep" : "providers.keyHint")}
            onChange={e => setKey(e.target.value)}
          />
        </label>
        <button
          type="button"
          data-probe
          onClick={() => void handleProbe()}
          className={button + " border border-zinc-500/25 bg-zinc-500/[.04] font-medium"}
        >
          <Activity size={13} />
          {t("providers.probe")}
        </button>
      </div>

      {/* 模型清单区：两段式展开（未探测且无模型时仅展示轻量引导框） */}
      {!shortlistExpanded ? (
        <div
          data-model-guide
          className="rounded-xl border border-dashed border-zinc-500/25 bg-zinc-500/[.02] px-3.5 py-3 flex items-center justify-between gap-2 flex-wrap"
        >
          <span className={muted}>{t("providers.guidePrompt")}</span>
          <button
            type="button"
            data-open-manual
            className="font-medium text-zinc-800 dark:text-zinc-100 hover:underline"
            onClick={() => {
              setManualOpen(true);
              queueMicrotask(() => manualInputRef.current?.focus());
            }}
          >
            {t("providers.guideManual")}
          </button>
        </div>
      ) : (
        <div data-model-shortlist className="space-y-2 pt-1 border-t border-zinc-500/15">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className={muted + " font-medium"}>
              {t("providers.shortlistTitle", { count: selected.size, total: rows.length })}
            </span>
            {rows.length > 0 && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  className={button + " py-0.5 px-2 text-[11px]"}
                  onClick={() => setSelected(new Set(rows.map(m => m.id)))}
                >
                  {t("providers.all")}
                </button>
                <button
                  type="button"
                  data-clear-models
                  className={button + " py-0.5 px-2 text-[11px]"}
                  onClick={() => setSelected(new Set())}
                >
                  {t("providers.clear")}
                </button>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2">
            {rows.length > 0 && (
              <label className={control + " flex-1 flex items-center gap-1.5"}>
                <Search size={13} className="text-zinc-400 shrink-0" />
                <input
                  aria-label={t("providers.search")}
                  placeholder={t("providers.search")}
                  className="bg-transparent w-full min-w-0"
                  value={query}
                  onChange={e => setQuery(e.target.value)}
                />
              </label>
            )}
            {!manualOpen && (
              <button
                type="button"
                data-toggle-manual
                className={button + " border border-zinc-500/20"}
                onClick={() => {
                  setManualOpen(true);
                  queueMicrotask(() => manualInputRef.current?.focus());
                }}
              >
                {t("providers.manualToggle")}
              </button>
            )}
          </div>

          {manualOpen && (
            <div className="flex items-center gap-2">
              <input
                ref={manualInputRef}
                className={control + " flex-1"}
                aria-label={t("providers.manual")}
                placeholder={t("providers.manual")}
                value={manualInput}
                onChange={e => setManualInput(e.target.value)}
                onKeyDown={e => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    appendManualModel();
                  }
                }}
              />
              <button
                type="button"
                data-append-model
                className={button + " border border-zinc-500/20"}
                disabled={!manualInput.trim()}
                onClick={appendManualModel}
              >
                <Plus size={13} />
                {t("providers.append")}
              </button>
            </div>
          )}

          {rows.length > 0 && (
            <div className="max-h-48 overflow-y-auto rounded-xl border border-zinc-500/15 divide-y divide-zinc-500/10">
              {filteredRows.map(m => {
                const isSelected = selected.has(m.id);
                const isPrimary = defaultModel === m.id;
                return (
                  <div
                    key={m.id}
                    data-model-id={m.id}
                    className="flex items-center gap-2 px-3 py-1.5 min-h-8"
                  >
                    <label className="flex items-center gap-2 min-w-0 flex-1 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={e => {
                          const next = new Set(selected);
                          if (e.target.checked) next.add(m.id);
                          else next.delete(m.id);
                          setSelected(next);
                        }}
                      />
                      <span className="truncate font-mono" title={m.id}>{m.id}</span>
                    </label>

                    {isSelected && (
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          data-reasoning-toggle
                          aria-label={t("providers.reason")}
                          aria-pressed={!!m.supportsReasoning}
                          onClick={() => updateModel(m.id, { supportsReasoning: !m.supportsReasoning })}
                          className={
                            "rounded-md px-2 py-0.5 text-[11px] border transition-colors " +
                            (m.supportsReasoning
                              ? "border-zinc-900/30 bg-zinc-900/5 dark:border-zinc-100/30 dark:bg-zinc-100/10 font-medium"
                              : "border-zinc-500/15 text-zinc-500 hover:bg-zinc-500/10")
                          }
                        >
                          {t(m.supportsReasoning ? "providers.reasonOn" : "providers.reasonShort")}
                        </button>
                        <button
                          type="button"
                          data-prefer-model
                          aria-pressed={isPrimary}
                          title={t("providers.default")}
                          onClick={() => setPreferred(m.id)}
                          className={
                            "inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] transition-colors " +
                            (isPrimary
                              ? "bg-amber-500/15 text-amber-700 dark:text-amber-300 font-medium"
                              : "text-zinc-500 hover:bg-zinc-500/10")
                          }
                        >
                          <Star size={11} fill={isPrimary ? "currentColor" : "none"} />
                          {t(isPrimary ? "providers.preferredBadge" : "providers.setPreferred").replace(/^★\s*/, "")}
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* 默认折叠的 ▸ 高级选项 */}
      <div className="pt-1 border-t border-zinc-500/15">
        <button
          type="button"
          data-advanced-toggle
          aria-expanded={advancedOpen}
          onClick={() => setAdvancedOpen(v => !v)}
          className="w-full flex items-center gap-1.5 py-1 text-left font-medium text-zinc-700 dark:text-zinc-200"
        >
          {advancedOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          <span>{t("providers.advancedToggle")}</span>
          {!advancedOpen && (
            <span className={muted + " truncate ml-1 font-normal"}>
              ({t("providers.advancedSummary", { slug: id })})
            </span>
          )}
        </button>

        {advancedOpen && (
          <div data-advanced-panel className="mt-2.5 pl-4 space-y-2.5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 items-end">
              <label className="block min-w-0">
                <span className={muted + " block"}>{t("providers.slug")}</span>
                <input
                  className={input + " font-mono"}
                  aria-label={t("providers.slug")}
                  disabled={!!initial}
                  placeholder={autoDerived}
                  value={slugInput}
                  onChange={e => setSlugInput(e.target.value)}
                />
              </label>
              <div className="min-w-0 pb-1">
                <span className={muted + " block"}>{t("providers.keyEnvLabel")}</span>
                <code className="block truncate text-[11px] font-mono text-zinc-700 dark:text-zinc-300 mt-1 selectable-text">
                  {resolvedKeyEnv}
                </code>
              </div>
            </div>

            {validateProviderSlug(id) && (
              <p className="text-rose-600 dark:text-rose-400 text-[11px]">
                {t(validateProviderSlug(id)!)}
              </p>
            )}

            <div>
              <label className="block">
                <span className={muted + " block"}>{t("providers.length")}</span>
                <input
                  type="number"
                  min="1"
                  aria-label={t("providers.length")}
                  placeholder={t("providers.contextHint")}
                  className={control + " block mt-1 w-full sm:w-56"}
                  value={contextOverride}
                  onChange={e => setContextOverride(e.target.value)}
                />
              </label>
              {showContextWarning && (
                <p data-context-warning className="text-amber-700 dark:text-amber-300 text-[11px] mt-1">
                  {t("providers.short")}
                </p>
              )}
            </div>

            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={discoverModels}
                onChange={e => setDiscoverModels(e.target.checked)}
              />
              <span>{t("providers.dynamic")}</span>
            </label>

            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                disabled={!defaultModel}
                checked={Boolean(defaultModel && setDefault)}
                onChange={e => setPrimaryDefault(e.target.checked)}
              />
              <span>{t("providers.primary")}</span>
            </label>
          </div>
        )}
      </div>
    </form>
  );
}
