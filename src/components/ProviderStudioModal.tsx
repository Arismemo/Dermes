import { invoke } from "@tauri-apps/api/core";
import { ArrowLeft, KeyRound, Plus, Search, Star, Trash2, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { BotSummary } from "../types";
import { useI18n, type TranslationKey } from "../lib/i18n";
import {
  deriveProviderSlug, ENDPOINT_PRESETS, isBelowRecommendedContextLength, mergeProbe,
  normalizeProviderBaseUrl, previewResolvedEndpoint, providerError, validBaseUrl, validateProviderSlug,
  type ConfiguredModel, type CustomProvider, type ProviderApiMode, type ProviderStatus, type ProvidersWorkspaceState,
} from "../lib/providerStudio";

type Props = {
  profileId: string;
  initialBot: string;
  bots: BotSummary[];
  onClose: () => void;
  onCatalogInvalidated: (workspace: ProvidersWorkspaceState) => void;
};
type View = { kind: "list" } | { kind: "custom"; row?: CustomProvider } |
  { kind: "builtin" | "delete"; row: ProviderStatus };
const control = "rounded-lg border border-zinc-500/20 px-2.5 py-1.5 bg-zinc-500/[.035] min-w-0";
const input = control + " w-full mt-1";
const button = "inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 shrink-0 hover:bg-zinc-500/10 disabled:opacity-40";
const primary = button + " bg-zinc-900 text-white hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-300";
const muted = "text-[11px] text-zinc-500 dark:text-zinc-400";
const line = "flex items-center gap-2 py-2.5 border-b border-zinc-500/10 last:border-0";

export function ProviderStudioModal(props: Props) {
  const { t } = useI18n();
  const { profileId, bots, onClose, onCatalogInvalidated } = props;
  const dialog = useRef<HTMLDialogElement>(null);
  const [botId, setBot] = useState(props.initialBot);
  const [workspace, setWorkspace] = useState<ProvidersWorkspaceState>();
  const [view, setView] = useState<View>({ kind: "list" });
  const [filter, setFilter] = useState("");
  const [key, setKey] = useState("");
  const [clear, setClear] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey>();
  const [saved, setSaved] = useState(false);
  const [retry, setRetry] = useState(0);
  const scope = { profileId, botId, route: workspace?.route };
  const list = view.kind === "list";
  const client = workspace?.capability === "http_client_only";
  const change = (next: View) => {
    setView(next); setError(undefined); setSaved(false); setKey(""); setClear(false);
  };
  const back = () => {
    if (busy) return;
    if (list) onClose();
    else change({ kind: "list" });
  };
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    let stale = false;
    setError(undefined);
    invoke<ProvidersWorkspaceState>("fetch_providers_workspace", { profileId, botId })
      .then(w => { if (!stale) setWorkspace(w); })
      .catch(err => { if (!stale) setError(providerError(err)); });
    return () => { stale = true; };
  }, [profileId, botId, retry]);

  async function save(edit: Record<string, unknown>) {
    setBusy(true); setError(undefined); setSaved(false);
    let written = false;
    try {
      if (client) await invoke("upsert_client_custom_models", { ...scope, models: edit.models });
      else await invoke("update_provider", { ...scope, edit });
      written = true;
      change({ kind: "list" });
      const next = await invoke<ProvidersWorkspaceState>("fetch_providers_workspace", scope);
      setWorkspace(next);
      onCatalogInvalidated(next);
      setSaved(true);
    } catch (err) {
      if (written || err === "partial") {
        change({ kind: "list" });
        setWorkspace(undefined);
        setError("providers.error.partial");
      } else setError(providerError(err));
    } finally { setBusy(false); }
  }

  return createPortal(<dialog ref={dialog} data-provider-studio aria-label={t("providers.title")} tabIndex={-1}
    onCancel={e => { e.preventDefault(); back(); }}
    onKeyDown={e => {
      if (e.key !== "Escape" || e.nativeEvent.isComposing || e.keyCode === 229) return;
      e.preventDefault(); e.stopPropagation();
      if (!e.repeat) back();
    }}
    onMouseDown={e => { if (e.target === e.currentTarget) back(); }}
    className="m-auto p-0 h-[min(640px,84vh)] w-[calc(100%-2rem)] max-w-2xl rounded-2xl border border-zinc-500/15 bg-white/95 dark:bg-zinc-900/95 text-zinc-800 dark:text-zinc-100 backdrop-blur-2xl shadow-2xl text-xs overflow-hidden outline-none backdrop:bg-black/30 backdrop:backdrop-blur-[2px]">
    <div className="flex flex-col h-full">
      <header className="flex items-center gap-2 px-4 py-3 border-b border-zinc-500/15">
        {!list && <button className={button} disabled={busy} onClick={back} aria-label={t("providers.back")}><ArrowLeft size={15}/></button>}
        <h2 className="font-semibold text-sm mr-auto">{t("providers.title")}</h2>
        {workspace && <span className={muted}>{t(`providers.${workspace.capability}`)}</span>}
        {!client && <select className={control + " max-w-44"} aria-label={t("providers.scope")}
          value={botId} disabled={!list || busy} onChange={e => {
            setWorkspace(undefined); setSaved(false); setBot(e.target.value);
          }}>
          {[...new Set(["default", ...bots.map(b => b.id), botId])].map(id =>
            <option key={id} value={id}>{id === "default" ? t("providers.global") : "@" + id}</option>)}
        </select>}
        <button className={button} aria-label={t("close")} disabled={busy} onClick={back}><X size={16}/></button>
      </header>
      <div key={botId + view.kind} className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-5 py-4">
        {!workspace && !error && <p>{t("providers.busy")}</p>}
        {workspace && <fieldset className="min-w-0" disabled={busy}>
          {client || view.kind === "custom" ? <Editor
            key={client ? JSON.stringify(workspace.clientCustomModels) : "custom"}
            initial={view.kind === "custom" ? view.row : undefined}
            clientModels={client ? workspace.clientCustomModels : undefined}
            scope={scope} save={save} busy={setBusy} error={setError}/>
          : view.kind === "builtin" ? <div className="space-y-4">
            <h3 className="font-semibold">{view.row.name} · {view.row.keyEnv}</h3>
            <label className="block">{t("providers.key")}
              <input className={input} type="password" autoComplete="new-password" value={key}
                onChange={e => { setKey(e.target.value); setClear(false); }}/>
            </label>
            <div className="flex justify-end gap-2">
              {view.row.hasKey && <button className={button + " text-rose-600"} onClick={() => clear ?
                save({ action: "set_builtin_key", id: view.row.id, apiKey: "" }) : setClear(true)}>
                {t(clear ? "providers.clearConfirm" : "providers.removeKey")}</button>}
              <button className={primary} disabled={!key.trim()} onClick={() =>
                save({ action: "set_builtin_key", id: view.row.id, apiKey: key })}>{t("providers.save")}</button>
            </div>
          </div> : view.kind === "delete" ? <div className="space-y-4">
            <h3 className="font-semibold">{t("providers.confirm", { name: view.row.name })}</h3>
            <p className={muted}>{t("providers.retain")}</p>
            <button className={button} onClick={back}>{t("providers.back")}</button>
            <button className={button + " text-rose-600 bg-rose-500/10"} onClick={() =>
              save({ action: "delete_custom", id: view.row.id, editing: true })}>{t("providers.delete")}</button>
          </div> : <>
            <div className="flex justify-between items-center">
              <h3 className="font-semibold">{t("providers.custom")}</h3>
              <button className={primary} data-add-provider onClick={() => change({ kind: "custom" })}>
                <Plus size={14}/>{t("providers.add")}</button>
            </div>
            {!workspace.customProviders.length && <p className={muted + " py-3"}>{t("providers.empty")}</p>}
            {workspace.customProviders.map(row => <div className={line} key={row.id} data-provider={row.id}>
              <div className="flex-1 min-w-0">
                <div className="truncate font-medium">{row.name} <span className={muted}>{row.id} · {t(`providers.${row.apiMode}`)} · {t("providers.count", {count: row.models.length})}</span></div>
                <div className={muted + " truncate mt-1"}>{row.baseUrl} · {t(row.hasKey ? "providers.configured" : "providers.none")} {row.keyEnv}</div>
              </div>
              <button className={button} onClick={() => change({ kind: "custom", row })}>{t("providers.edit")}</button>
              <button className={button} aria-label={t("providers.delete")} onClick={() => change({ kind: "delete", row })}><Trash2 size={14}/></button>
            </div>)}
            <div className="mt-4 pt-4 border-t border-zinc-500/15 flex items-center justify-between">
              <h3 className="font-semibold">{t("providers.builtin")}</h3>
              <label className={control + " flex gap-2 items-center"}><Search size={13}/>
                <input aria-label={t("providers.filter")} placeholder={t("providers.filter")} className="bg-transparent" value={filter}
                  onChange={e => setFilter(e.target.value)}/></label>
            </div>
            {workspace.builtins.filter(b => (b.name + b.keyEnv).toLowerCase().includes(filter.trim().toLowerCase())).map(row =>
              <div className={line} key={row.id} data-builtin={row.id}>
                <span className={"size-1.5 rounded-full " + (row.hasKey ? "bg-emerald-500" : "bg-zinc-400/50")}/>
                <span className="w-32 font-medium">{row.name}</span>
                <code className={muted + " flex-1 truncate"}>{row.keyEnv}</code>
                <span className={muted}>{t(row.hasKey ? "providers.configured" : row.optionalKey ? "providers.optional" : "providers.none")}</span>
                <button className={button} onClick={() => change({kind: "builtin", row})}>
                  <KeyRound size={13}/>{t(row.hasKey ? "providers.editKey" : "providers.addKey")}</button>
              </div>)}
          </>}
        </fieldset>}
      </div>
      {(error || busy || saved) && <div role={error ? "alert" : "status"} className={"shrink-0 px-5 py-3 border-t border-zinc-500/15 " + (error ? "text-rose-600 dark:text-rose-400" : muted)}>
        {t(error ?? (busy ? "providers.busy" : "providers.saved"))}
        {error && !workspace && <button className={button} onClick={() => setRetry(n => n + 1)}>{t("sidebar.retry")}</button>}
      </div>}
    </div>
  </dialog>, document.body);
}

interface EditorProps {
  initial?: CustomProvider;
  clientModels?: ConfiguredModel[];
  scope: { profileId: string; botId: string };
  busy: (flag: boolean) => void;
  error: (key?: TranslationKey) => void;
  save: (edit: Record<string, unknown>) => Promise<void>;
}

function Editor({ initial, clientModels, scope, busy, error, save }: EditorProps) {
  const { t } = useI18n();
  const [name, setName] = useState(initial?.name ?? "");
  const [slug, setSlug] = useState(initial?.id ?? "");
  const [url, setUrl] = useState(initial?.baseUrl ?? "");
  const [apiMode, setMode] = useState<ProviderApiMode>(initial?.apiMode ?? "chat_completions");
  const [apiKey, setKey] = useState("");
  const [rows, setRows] = useState(clientModels ?? initial?.models ?? []);
  const [selected, select] = useState(() => new Set(rows.map(m => m.id)));
  const [preferred, prefer] = useState(initial?.defaultModel);
  const [discoverModels, discover] = useState(initial?.discoverModels ?? false);
  const [setDefault, primaryModel] = useState(false);
  const [query, search] = useState("");
  const [manual, type] = useState("");
  const [probed, markProbed] = useState(false);
  const baseUrl = normalizeProviderBaseUrl(url);
  const derived = deriveProviderSlug(name, baseUrl);
  const id = slug.trim() || derived;
  const models = rows.filter(m => selected.has(m.id));
  const defaultModel = preferred && selected.has(preferred) ? preferred : models[0]?.id;
  const edit = { id, name: name.trim() || id, baseUrl, apiMode, apiKey, editing: !!initial };
  const invalid = validateProviderSlug(id) ?? (!validBaseUrl(baseUrl) ? "providers.error.url" : undefined);

  async function probe() {
    if (invalid) return error(invalid);
    busy(true); error();
    try {
      const found = await invoke<ConfiguredModel[]>("probe_provider_endpoint", { ...scope, edit: { ...edit, action: "probe" } });
      setRows(mergeProbe(rows, found));
      if (!probed && !initial && !rows.length) select(new Set(found.slice(0, 5).map(m => m.id)));
      markProbed(true); search("");
      if (!found.length) error("providers.noModels");
    } catch (err) { error(providerError(err)); }
    finally { busy(false); }
  }
  function append() {
    const id = manual.trim();
    if (!id || /[\s*]/.test(id)) return error("providers.error.invalid");
    error(); setRows(mergeProbe(rows, [{ id }])); select(new Set(selected).add(id)); type(""); search("");
  }
  function update(id: string, patch: Partial<ConfiguredModel>) {
    setRows(rows.map(m => m.id === id ? { ...m, ...patch } : m));
  }

  return <div className="space-y-3">
    {clientModels ? <>
      <h3 className="font-semibold">{t("providers.registry")}</h3>
      <p className={muted}>{t("providers.http")}</p>
    </> : <>
      {!initial && <div className="flex flex-wrap gap-1">{ENDPOINT_PRESETS.map(p =>
        <button key={p.id} data-preset={p.id} className={button + " bg-zinc-500/[.06]"} onClick={() => {
          setName(t(p.labelKey)); setSlug(p.defaultSlug); setUrl(p.baseUrl); setMode(p.apiMode);
          setKey(""); setRows([]); select(new Set()); markProbed(false); error();
        }}>{t(p.labelKey)}</button>)}</div>}
      <div className="grid grid-cols-[3fr_2fr] gap-2">
        <label>{t("providers.name")}<input className={input} value={name} onChange={e => setName(e.target.value)}/></label>
        <label>{t("providers.slug")}<input className={input} disabled={!!initial} placeholder={derived} value={slug} onChange={e => setSlug(e.target.value)}/></label>
        <label>{t("providers.base")}<input className={input} value={url} onBlur={() => setUrl(baseUrl)} onChange={e => setUrl(e.target.value)}/></label>
        <label>{t("providers.mode")}<select className={input} value={apiMode} onChange={e => setMode(e.target.value as ProviderApiMode)}>
          {(["chat_completions", "codex_responses", "anthropic_messages"] as const).map(m =>
            <option key={m} value={m}>{t(`providers.${m}`)}</option>)}
        </select></label>
      </div>
      {url && <p className={muted + " break-all"}>{invalid ? t(invalid) :
        t("providers.preview") + " → " + previewResolvedEndpoint(baseUrl, apiMode)}</p>}
      <div className="flex gap-2 items-end">
        <label className="flex-1">{t("providers.key")} <span className={muted}>{initial?.keyEnv}</span>
          <input type="password" autoComplete="new-password" className={input} value={apiKey}
            placeholder={t(initial?.hasKey ? "providers.keep" : "providers.keyHint")} onChange={e => setKey(e.target.value)}/></label>
        <button className={button + " border border-zinc-500/20"} data-probe onClick={probe}>{t("providers.probe")}</button>
      </div>
    </>}
    <div className="flex gap-2 border-t border-zinc-500/15 pt-3 items-center">
      <input className={control + " flex-1"} placeholder={t("providers.manual")} aria-label={t("providers.manual")} value={manual}
        onChange={e => type(e.target.value)} onKeyDown={e => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); append(); }
        }}/>
      <button className={button} disabled={!manual.trim()} onClick={append}><Plus size={13}/>{t("providers.append")}</button>
      {!!rows.length && <input className={control + " w-40"} placeholder={t("providers.search")} aria-label={t("providers.search")}
        value={query} onChange={e => search(e.target.value)}/>}
    </div>
    {!!rows.length && <>
      {!clientModels && <div className="flex items-center">
        <span className={muted + " mr-auto"}>{t("providers.selected", { count: selected.size, total: rows.length })}</span>
        <button className={button} onClick={() => select(new Set(rows.map(m => m.id)))}>{t("providers.all")}</button>
        <button className={button} onClick={() => select(new Set())}>{t("providers.clear")}</button>
      </div>}
      <div className="max-h-44 overflow-y-auto px-2 border border-zinc-500/15 rounded-xl">
        {rows.filter(m => m.id.toLowerCase().includes(query.trim().toLowerCase())).map(m =>
          <div key={m.id} data-model-id={m.id} className="border-b border-zinc-500/10 last:border-0 py-1">
            <div className="flex items-center gap-2 min-h-8">
              <label className="flex gap-2 items-center min-w-0 flex-1">
                {!clientModels && <input type="checkbox" checked={selected.has(m.id)} onChange={e => {
                  const next = new Set(selected);
                  if (e.target.checked) next.add(m.id); else next.delete(m.id);
                  select(next);
                }}/>}
                <span className="truncate font-mono" title={m.id}>{m.id}</span>
              </label>
              {selected.has(m.id) && <>
                <input className={control + " w-28"} type="number" min="1" value={m.contextLength ?? ""}
                  aria-label={t("providers.length")} placeholder={t("providers.length")}
                  onChange={e => update(m.id, { contextLength: e.target.value ? Number(e.target.value) : undefined })}/>
                <label className="flex items-center gap-1"><input type="checkbox" checked={!!m.supportsReasoning}
                  onChange={e => update(m.id, { supportsReasoning: e.target.checked })}/>{t("providers.reason")}</label>
                {clientModels ? <button className={button} aria-label={t("providers.delete")} onClick={() => {
                  setRows(rows.filter(row => row.id !== m.id)); const next = new Set(selected); next.delete(m.id); select(next);
                }}><Trash2 size={13}/></button> :
                  <button className={button} title={t("providers.default")} aria-pressed={defaultModel === m.id}
                    onClick={() => prefer(m.id)}><Star size={14} fill={defaultModel === m.id ? "currentColor" : "none"}/></button>}
              </>}
            </div>
            {selected.has(m.id) && isBelowRecommendedContextLength(m.contextLength) &&
              <p className="text-amber-700 dark:text-amber-300 text-[11px] py-1">{t("providers.short")}</p>}
          </div>)}
      </div>
    </>}
    <div className="sticky -bottom-4 flex items-center gap-3 flex-wrap border-t border-zinc-500/15 py-2 bg-white/95 dark:bg-zinc-900/95 backdrop-blur-lg">
      {!clientModels && <>
        <label className="flex gap-1"><input type="checkbox" checked={discoverModels} onChange={e => discover(e.target.checked)}/>{t("providers.dynamic")}</label>
        <label className="flex gap-1"><input type="checkbox" disabled={!defaultModel} checked={!!defaultModel && setDefault} onChange={e => primaryModel(e.target.checked)}/>{t("providers.primary")}</label>
      </>}
      <button className={primary + " ml-auto"} data-save-provider disabled={!clientModels && (!!invalid || (!models.length && !discoverModels))}
        onClick={() => save(clientModels ? { models } : {
          ...edit, action: "upsert_custom", models, defaultModel, discoverModels, setDefault: !!defaultModel && setDefault,
        })}>{t("providers.save")}</button>
    </div>
  </div>;
}
