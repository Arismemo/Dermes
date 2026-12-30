import { useI18n } from "../../lib/i18n";
import { extractProviders, filterModelsForLens, findCatalogModel, keyOf, modelKeyOf,
  formatEffortLabel, effortsForModel, uniqueModels } from "../../lib/computeLens";
import React, { useState, useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { AlertTriangle, Check, Trash2 } from "lucide-react";
import type { BotSummary, ProfilePublic, WorkspaceCatalog } from "../../types";
import { useInspectorGuard } from "./guard";
import { errorText } from "../../hooks/shared";

const MAX_ID_LENGTH = 64;
const inputClass =
  "w-full px-2.5 py-1.5 rounded-lg border border-black/[0.1] dark:border-white/[0.12] bg-white dark:bg-zinc-900 focus:outline-none";
const labelClass = "block text-[11px] text-zinc-500 mb-1";


type Props = {
  profile: ProfilePublic;
  bot?: BotSummary;
  local: boolean;
  offerMultiplex: boolean;
  onCreated: (bot: BotSummary) => void;
  onCancelCreate: () => void;
  onDeleted: (id: string) => void;
  onRefreshBots: () => Promise<void>;
  onNotify: (text: string) => void;
  onOpenSkills: () => void;
  onOpenProviders?: () => void;
  onOpenMain: () => void;
};

// The inspector remounts this panel on deliberate identity changes, never on a roster refresh.
export function IdentityTab({ profile: activeProfile, bot, local, offerMultiplex, onCreated,
  onCancelCreate, onDeleted, onRefreshBots, onNotify, onOpenSkills, onOpenProviders, onOpenMain }: Props) {
  const { t } = useI18n();
  const profileId = activeProfile.id;
  const creating = !bot;
  const [initial, setInitial] = useState(bot);
  const [idInput, setIdInput] = useState(bot?.id ?? "");
  const [nameInput, setNameInput] = useState(bot?.name ?? "");
  const [descInput, setDescInput] = useState(bot?.description ?? "");
  const [modelInput, setModelInput] = useState(bot?.model ?? "");
  const [provider, setProvider] = useState(bot?.provider ?? "");
  const [level, setLevel] = useState(bot?.reasoningEffort ?? "");
  const [query, setQuery] = useState("");
  const [edited, setEdited] = useState(false);
  const [catalog, setCatalog] = useState<WorkspaceCatalog>();
  const [original, setOriginal] = useState<string | null>(creating ? "" : null);
  const [soulInput, setSoulInput] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [retry, setRetry] = useState(0);
  const dirty = edited || (creating && !!idInput) || nameInput !== (initial?.name ?? "") ||
    descInput !== (initial?.description ?? "") || soulInput !== (original ?? "");
  const request = useInspectorGuard({
    dirty, busy: saving, back: creating ? onCancelCreate : undefined,
    cancelConfirmation: confirming ? () => setConfirming(false) : undefined,
  });

  const manage = !creating && onOpenProviders && <button type="button" data-provider-entry
    className="text-[11px] hover:underline shrink-0" onClick={onOpenProviders}>{t("providers.manageShort")}</button>;

  useEffect(() => {
    if (!local) return;
    let stale = false;
    const botId = bot?.id ?? "default";
    invoke<WorkspaceCatalog>("fetch_workspace_catalog", { profileId, botId, includeSessions: false })
      .then(data => { if (!stale) setCatalog(data); })
      .catch(() => { if (!stale) setCatalog({ models: [], skills: [], remoteSessions: [] }); });
    if (!creating) {
      invoke<string>("get_bot_soul", { profileId, botId })
        .then(soul => {
          if (stale) return;
          if (typeof soul !== "string") throw new Error(t("identity.noSoul"));
          setOriginal(soul);
          setSoulInput(soul);
        })
        .catch(err => { if (!stale) setError(t("identity.readError", { error: errorText(err) })); });
    }
    return () => { stale = true; };
  }, [profileId, bot?.id, creating, local, retry]);

  const choices = uniqueModels(catalog?.models ?? []);
  const providers = extractProviders(choices);
  const filtered = filterModelsForLens(choices, query, provider || "all");
  const nodeId = activeProfile?.model === "hermes-agent" ? catalog?.runtimeModel : activeProfile?.model;
  const bound = modelInput ? findCatalogModel(choices, provider, modelInput)
    : findCatalogModel(choices, activeProfile?.provider || (nodeId === catalog?.runtimeModel ? catalog?.runtimeProvider : null), nodeId);
  const levels = effortsForModel(bound);
  const binding = {
    model: modelInput || null, provider: modelInput && provider || null,
    reasoningEffort: levels.includes(level) ? level : null,
  };
  const resetBinding = () => {
    setModelInput(""); setProvider(""); setLevel(""); setQuery(""); setEdited(true);
  };

  const run = async (operation: () => Promise<void>) => {
    if (saving) return;
    setConfirming(false);
    setSaving(true);
    setError("");
    try { await operation(); }
    catch (err) { setError(errorText(err)); }
    finally { setSaving(false); }
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!local || original === null) return;
    void run(async () => {
      const id = idInput.trim().toLowerCase();
      const input = { id, name: nameInput.trim() || id, description: descInput.trim(),
        ...(edited || creating ? binding : {}), soul: soulInput };
      const result = await invoke<BotSummary>(creating ? "create_bot" : "update_bot", {
        profileId, input, editDefault: !!bot?.isDefault,
      });
      if (result.id !== id) throw new Error(t("identity.wrongAgent"));
      if (creating) {
        onCreated(result);
      } else {
        setOriginal(soulInput);
        setInitial({ ...result, name: nameInput, description: descInput });
        setEdited(false);
      }
      await onRefreshBots();
      onNotify(creating ? t("identity.created", { id }) : t("identity.saved", { id }));
    });
  };

  const handleDelete = () => {
    if (!bot || bot.isDefault || !local) return;
    if (!confirming) { setConfirming(true); return; }
    request(() => void run(async () => {
      await invoke("delete_bot", { profileId, botId: bot.id });
      onDeleted(bot.id);
      await onRefreshBots();
      onNotify(t("identity.deleted", { id: bot.id }));
    }));
  };

  const enableMultiplex = () => run(async () => {
    const changed = await invoke<boolean>("enable_multiplex_config", { profileId });
    await onRefreshBots();
    onNotify(changed ? t("identity.enabled")
      : t("identity.alreadyEnabled"));
  });

  if (!local) return <div className="p-5 space-y-3">
    <h3 className="font-medium">{bot?.name} · @{bot?.id}</h3>
    {manage}
    <p>{bot?.description}</p>
    <p>{[bot?.provider, bot?.model, bot?.reasoningEffort].filter(Boolean).join(" / ") || t("identity.inherit")}</p>
    <p className="text-zinc-500">{t("identity.remote")}</p>
    <button className="underline" onClick={onOpenMain}>{t("identity.main")}</button>
  </div>;

  return <fieldset disabled={saving} className="min-w-0">
    {offerMultiplex && <div className="flex items-center justify-between gap-3 px-4 py-2 bg-amber-500/10 text-amber-700 dark:text-amber-300">
      <AlertTriangle size={15}/>
      <span className="flex-1">{t("identity.noRouting")}</span>
      <button className="underline" onClick={enableMultiplex}>{t("identity.writeConfig")}</button>
    </div>}
    {error && <p role="alert" className="px-4 py-2 text-rose-600 dark:text-rose-400">{error}</p>}
    {original === null ? <div className="p-4">{error
      ? <button onClick={() => { setError(""); setRetry(n => n + 1); }}>{t("sidebar.retry")}</button>
      : t("identity.reading")}</div> :
      <form onSubmit={handleSave} className="p-4 space-y-3 text-xs">
        <div className="grid grid-cols-2 gap-2.5">
          <div>
            <label className={labelClass}>
              {t("identity.handle")}
            </label>
            <input
              type="text"
              required
              disabled={!creating}
              maxLength={MAX_ID_LENGTH}
              value={idInput}
              onChange={(e) => setIdInput(e.target.value)}
              placeholder={t("identity.idExample")}
              className={`${inputClass} font-mono disabled:opacity-50`}
            />
          </div>
          <div>
            <label className={labelClass}>{t("identity.name")}</label>
            <input
              type="text"
              value={nameInput}
              onChange={(e) => setNameInput(e.target.value)}
              placeholder={t("identity.nameExample")}
              className={inputClass}
            />
          </div>
        </div>

        <div className="space-y-2">
          <div>
            <label className={labelClass}>{t("identity.description")}</label>
            <input
              type="text"
              value={descInput}
              onChange={(e) => setDescInput(e.target.value)}
              placeholder={t("identity.roleExample")}
              className={inputClass}
            />
          </div>
          <div className="flex gap-2 items-end">
            {providers.length >= 2 && <label className="w-[28%]">
              <span className={labelClass}>{t("identity.provider")}</span>
              <select aria-label={t("identity.provider")} value={provider} className={inputClass} onChange={e => {
                setProvider(e.target.value); setModelInput(""); setLevel(""); setQuery(""); setEdited(true);
              }}>
                <option value="">{t("identity.auto")}</option>
                {providers.map(name => <option key={name}>{name}</option>)}
              </select>
            </label>}
            <div className="flex-1 min-w-0">
              <div className="flex items-baseline justify-between gap-1">
                <span className={labelClass}>{t("identity.model")}</span>{manage}
              </div>
              <select aria-label={t("identity.model")} value={modelInput ? modelKeyOf(provider, modelInput) : ""}
                className={inputClass} onChange={e => {
                  const model = choices.find(m => keyOf(m) === e.target.value);
                  if (!model) { resetBinding(); return; }
                  setProvider(model.provider ?? ""); setModelInput(model.id); setLevel(""); setEdited(true);
                }}>
                <option value="">{t("identity.inherit")}</option>
                {modelInput && !filtered.some(m => keyOf(m) === modelKeyOf(provider, modelInput)) &&
                  <option value={modelKeyOf(provider, modelInput)}>{modelInput}</option>}
                {filtered.map(m => <option key={keyOf(m)} value={keyOf(m)}>
                  {m.provider && !provider ? m.provider + " / " : ""}{m.label}{m.id !== m.label ? " · " + m.id : ""}
                </option>)}
              </select>
            </div>
            {levels.length > 0 && <label className="w-[24%]">
              <span className={labelClass}>{t("identity.reasoning")}</span>
              <select aria-label={t("identity.reasoning")} className={inputClass} value={level}
                onChange={e => { setLevel(e.target.value); setEdited(true); }}>
                <option value="">{t("effort.default")}</option>
                {levels.map(v => <option key={v} value={v}>{formatEffortLabel(v, t)}</option>)}
              </select>
            </label>}
          </div>
          <div className="flex gap-2">
            {choices.length > 60 && <input className={inputClass} value={query}
              onChange={e => setQuery(e.target.value)} placeholder={t("identity.filter")}/>}
            <button type="button" className="shrink-0 text-xs text-zinc-500 hover:underline"
              onClick={resetBinding}>{t("identity.reset")}</button>
          </div>
        </div>

      <div>
        <label className={labelClass}>
          {bot?.isDefault
            ? t("identity.instructions")
            : t("identity.template")}
        </label>
        <textarea
          rows={6} aria-label="SOUL.md"
          value={soulInput}
          onChange={(e) => setSoulInput(e.target.value)}
          placeholder={t("identity.soulExample")}
          className="w-full p-2.5 rounded-xl border border-black/[0.1] dark:border-white/[0.12] bg-white dark:bg-zinc-900 font-mono text-[11.5px] leading-relaxed resize-y focus:outline-none selectable-text"
        />
      </div>
        <div className="flex items-center gap-3 flex-wrap">
          {creating ? <button type="button" onClick={() => request(onCancelCreate)}>{t("identity.cancel")}</button> : <>
            <button type="button" onClick={() => request(onOpenMain)} className="hover:underline">{t("identity.main")}</button>
            <button type="button" onClick={() => request(onOpenSkills)} className="hover:underline">{t("identity.manage")}</button>
            {!bot.isDefault && <button type="button" title={t("identity.delete")} onClick={handleDelete}
              className="inline-flex items-center gap-1 text-rose-600 dark:text-rose-400">
              <Trash2 size={13}/>{confirming ? t("identity.confirm") : t("identity.delete")}
            </button>}
          </>}
          <button type="submit" disabled={saving || (!creating && !dirty)}
            className="ml-auto inline-flex items-center gap-1 px-3.5 py-1.5 rounded-lg bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900 font-medium disabled:opacity-40">
            <Check size={14}/>{saving ? t("identity.saving") : creating ? t("identity.creating") : t("identity.save")}
          </button>
        </div>
      </form>}
  </fieldset>;
}
