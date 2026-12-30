import { useI18n } from "../lib/i18n";
import { createPortal } from "react-dom";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Plus, X } from "lucide-react";
import { botAccentHex } from "../lib/bots";
import type { BotSummary, ProfilePublic } from "../types";
import type { SkillEntry, SkillScope } from "../lib/skills";
import { InspectorContext, type PanelState } from "./inspector/guard";
import { IdentityTab } from "./inspector/IdentityTab";
import { SkillsTab } from "./inspector/SkillsTab";
import { MemoryTab } from "./inspector/MemoryTab";
import { RoutinesTab } from "./inspector/RoutinesTab";

const tabs = ["identity", "skills", "memory", "routines"] as const;
type Tab = typeof tabs[number];
export type InspectorEntry = { tab: Tab; entry?: SkillEntry; creating?: boolean; botId?: string };
interface Props {
  initial: InspectorEntry;
  profile: ProfilePublic;
  scope: SkillScope;
  bots: BotSummary[];
  jobsAvailable: boolean;
  local: boolean;
  multiplex: boolean;
  onClose: () => void;
  onChanged: (scope: SkillScope) => void;
  onInsert: (text: string) => void;
  onNotify: (msg: string) => void;
  onRefreshBots: () => Promise<void>;
  onCreated: (bot: BotSummary) => void;
  onDeleted: (id: string) => void;
  onOpenProviders?: (id: string, tab: Tab) => void;
  onOpenMain: (id: string) => void;
}

const chip = "rounded-lg px-2.5 py-1.5 shrink-0 flex items-center gap-1.5 hover:bg-zinc-500/10 aria-pressed:bg-zinc-500/15";
const useModalLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

export function AgentInspectorModal({ initial, profile, scope, bots, jobsAvailable, local, multiplex,
  onClose, onChanged, onInsert, onNotify, onRefreshBots, onCreated, onDeleted, onOpenProviders, onOpenMain }: Props) {
  const [tab, setTab] = useState(initial.tab);
  const [id, setId] = useState(initial.botId ?? scope.botId);
  const [creating, setCreating] = useState(!!initial.creating && local);
  const [skillCount, setSkillCount] = useState<number>();
  const [routineCount, setRoutineCount] = useState<number>();
  const [pending, setPending] = useState<() => void>();
  const state = useRef<PanelState>({dirty: false});
  const { t } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const request = useCallback((action: () => void) => {
    if (state.current.busy) return;
    if (state.current.dirty) setPending(() => action);
    else action();
  }, []);
  const select = (botId: string) => {
    setCreating(false);
    setId(botId);
    setSkillCount(undefined);
    setRoutineCount(undefined);
  };
  const bot = bots.find(b => b.id === id);
  const current = id === scope.botId;
  const skillScope = current ? scope : { ...scope, botId: id, sessionId: null, workingDir: null };
  const sshTarget = !local && profile.hasSshTunnel ? (profile.workspaceSshTarget ?? "") : undefined;
  const exit = () => request(onClose);
  useModalLayoutEffect(() => {
    const el = dialog.current;
    if (!el) return;
    const prior = document.activeElement;
    if (!el.open) el.showModal();
    el.focus({ preventScroll: true });
    return () => {
      if (el.open) el.close();
      if (prior instanceof HTMLElement && prior.isConnected) prior.focus({ preventScroll: true });
    };
  }, []);
  useModalLayoutEffect(() => {
    if (pending) cancel.current?.focus();
    else if (!dialog.current?.contains(document.activeElement)) dialog.current?.focus({ preventScroll: true });
    const keydown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (pending) setPending(undefined);
        else if (state.current.cancelConfirmation) state.current.cancelConfirmation();
        else request(state.current.back ?? onClose);
      }
      if (e.key === "Tab" && dialog.current) {
        const items = Array.from(dialog.current.querySelectorAll<HTMLElement>(
          "button:enabled, input:enabled, textarea:enabled, select:enabled, [tabindex='0']"
        )).filter(el => !!el.getClientRects().length && !el.closest("[inert]"));
        const i = items.indexOf(document.activeElement as HTMLElement);
        if (i < 0 || i === (e.shiftKey ? 0 : items.length - 1)) {
          e.preventDefault();
          items[e.shiftKey ? items.length - 1 : 0]?.focus();
        }
      }
    };
    window.addEventListener("keydown", keydown, true);
    return () => window.removeEventListener("keydown", keydown, true);
  });
  const modal = <dialog role="dialog" aria-modal="true" aria-label={t("shortcut.inspector")} ref={dialog} tabIndex={-1}
    onCancel={e => {
      e.preventDefault();
      if (pending) setPending(undefined);
      else if (state.current.cancelConfirmation) state.current.cancelConfirmation();
      else request(state.current.back ?? onClose);
    }}
    onMouseDown={e => { if (e.target === e.currentTarget && !pending) exit(); }}
    className="m-auto p-0 h-[min(640px,84vh)] w-[calc(100%-2rem)] max-w-2xl rounded-2xl border border-black/[.08] dark:border-white/10 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 shadow-2xl text-xs overflow-hidden outline-none select-none backdrop:bg-black/25 dark:backdrop:bg-black/50 backdrop:backdrop-blur-[2px]">
    <div className="relative flex h-full flex-col w-full overflow-hidden">
      <div className="flex h-full flex-col min-h-0" ref={el => { if (el) el.inert = !!pending; }}>
        <div className="shrink-0 flex items-center gap-2 px-3 py-2 border-b border-zinc-500/15">
          <div className="flex flex-1 items-center overflow-x-auto gap-1">
            {bots.map(b => <button key={b.id} title={"@" + b.id} className={chip} data-identity={b.id}
              aria-pressed={!creating && id === b.id} onClick={() => {
                if (id !== b.id || creating) request(() => select(b.id));
              }}>
              <span className="size-2 rounded-full" style={{background: botAccentHex(b.id)}}/>
              <span className="truncate max-w-36">{b.name}</span>
            </button>)}
            {local && <button className={chip + " border border-dashed border-zinc-500/30"} aria-pressed={creating}
              onClick={() => !creating && request(() => { setTab("identity"); setCreating(true); })}>
              <Plus size={13}/>{t("sidebar.newBot")}
            </button>}
          </div>
          <button className={chip} title={t("inspector.close")} onClick={exit}><X size={16}/></button>
        </div>
        <div className="shrink-0 flex gap-4 px-4 border-b border-zinc-500/15" role="tablist">
          {tabs.map(key => {
            const count = key === "skills" ? skillCount : key === "routines" ? routineCount : undefined;
            const disabled = key === "routines" && !jobsAvailable;
            return <button role="tab" key={key} aria-selected={tab === key} disabled={disabled || creating && key !== "identity"}
              title={disabled ? t("inspector.noRoutines") : undefined}
              className="px-1 py-3 border-b-2 border-transparent text-zinc-500 aria-selected:border-current aria-selected:text-zinc-950 dark:aria-selected:text-white disabled:opacity-40"
              onClick={() => key !== tab && request(() => setTab(key))}>
              {t(`inspector.${key}`)}{count != null && !creating && <span className="ml-1 text-[11px]">({count})</span>}
            </button>;
          })}
        </div>
        <InspectorContext.Provider value={{state, request}}>
          <div role="tabpanel" className="flex-1 min-h-0 overflow-auto" key={JSON.stringify([profile.id,profile.baseUrl,id,creating,tab])}>
            {tab === "identity" && (bot || creating ? <IdentityTab profile={profile}
              onOpenProviders={onOpenProviders && (() => request(() => onOpenProviders(id, tab)))} local={local} bot={creating ? undefined : bot}
              offerMultiplex={local && bots.length > 1 && !multiplex} onRefreshBots={onRefreshBots}
              onNotify={onNotify} onCancelCreate={() => setCreating(false)} onOpenSkills={() => setTab("skills")}
              onOpenMain={() => onOpenMain(id)} onCreated={b => { onCreated(b); select(b.id); }}
              onDeleted={deleted => { onDeleted(deleted); select("default"); }}/>
              : <p className="p-5 text-zinc-500">{t("inspector.noProfile")}</p>)}
            {tab === "skills" && <SkillsTab scope={skillScope} current={current} entry={current ? initial.entry ?? {} : {}}
              onCount={setSkillCount} onInsert={onInsert} onChanged={onChanged} onNotify={onNotify}/>}
            {tab === "memory" && <MemoryTab profileId={profile.id} baseUrl={profile.baseUrl} botId={id} isLocal={local} sshTarget={sshTarget}/>}
            {tab === "routines" && (jobsAvailable ?
              <RoutinesTab local={local} hasSsh={Boolean(profile.hasSshTunnel)} canEdit={jobsAvailable} profileId={profile.id} botId={id} bots={bots} native={scope.transport === "gateway"} onCount={setRoutineCount}/> :
              <p className="p-5 text-zinc-500">{t("inspector.routinesUnavailable")}</p>)}
          </div>
        </InspectorContext.Provider>
      </div>
      {pending && <div className="absolute inset-0 bg-black/20 grid place-items-center">
        <div role="alertdialog" aria-label={t("inspector.discardTitle")} className="rounded-xl bg-white dark:bg-zinc-800 shadow-lg p-5">
          <p className="mb-4 text-sm">{t("inspector.discardPrompt")}</p>
          <div className="flex justify-end gap-2">
            <button className={chip + " text-rose-500"} onClick={() => { setPending(undefined); pending(); }}>{t("inspector.discard")}</button>
            <button className={chip + " bg-zinc-500/15"} ref={cancel} onClick={() => setPending(undefined)}>{t("inspector.keepEditing")}</button>
          </div>
        </div>
      </div>}
    </div>
  </dialog>;
  return typeof document !== "undefined" ? createPortal(modal, document.body) : modal;
}
