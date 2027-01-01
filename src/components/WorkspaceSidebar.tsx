import { isAutomatic } from "../lib/threads";
import { lastFailed } from "../lib/routines";
import { useJobStores } from "../hooks/useJobStores";
import { useI18n } from "../lib/i18n";
import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import type { AttentionLevel } from "../lib/inboxAttention";
import { Loader2, ChevronLeft, PanelLeft, Plus, RefreshCw, Settings, SlidersHorizontal, Archive, ArchiveRestore, Users } from "lucide-react";
import { botAccentHex } from "../lib/bots";
import { accessDenied, type Directory } from "../lib/sessionDirectory";
import { spaceForBot, type Widths, type WorkspaceNavState, workspaceLayout } from "../lib/workspaceNav";
import { ThreadActions, type ActionTarget } from "./ThreadActions";
import { ThreadScroll, useFadeScrollbar } from "./ThreadScroll";
import { archiveKey, type ThreadArchive } from "../lib/threadArchive";
import { threadLabels } from "../lib/threadLabels";
import { SessionFooter } from "./SessionFooter";
import { availableUpdate, useUpdates } from "../lib/updateCheck";
import { version } from "../../package.json";
import type { BotSummary, ChatThread } from "../types";

interface Props {
  hover?: ReturnType<typeof import("../hooks/useHoverPrefetch").useHoverPrefetch>;
  nav: WorkspaceNavState;
  layout: ReturnType<typeof workspaceLayout>;
  mode: "pinned" | "floating";
  bots: BotSummary[];
  routines?: { botId: string; native: boolean; open: () => void; unread: number; openResult: () => void };
  mountedReadOnlyId?: string;
  attentionBySpace?: Record<string, AttentionLevel>;
  attentionByThread?: Record<string, AttentionLevel>;
  streamingBotId?: string | null;
  roundtables: number;
  spaceName: string;
  rows: ChatThread[];
  main?: ChatThread;
  entry?: Directory;
  onLoad: (offset: number) => void;
  onRefresh: () => void;
  onResize: (key: keyof Widths, width: number) => void;
  onToggle: () => void;
  onBack: () => void;
  onSelectSpace: (id: string) => void;
  onOpen: (thread: ChatThread) => void;
  archive: ThreadArchive;
  onArchive: (thread: ChatThread) => boolean;
  onDelete: (thread: ChatThread) => void;
  onOpenSettings?: () => void;
  onInspector: () => void;
  onCreateBot?: () => void;
  onNewChat: () => void;
}

const icon = "shrink-0 rounded-lg p-1.5 text-zinc-500 dark:text-zinc-400 hover:bg-black/5 dark:hover:bg-white/10 hover:text-zinc-900 dark:hover:text-white";
const item = "flex items-center w-full text-left text-[13px] gap-2 rounded-lg hover:bg-black/5 dark:hover:bg-white/10 aria-current:bg-black/[.07] dark:aria-current:bg-white/[.11] aria-current:font-medium";
const top = "h-11 shrink-0 flex items-center gap-0.5";
const column = "h-full min-w-0 flex flex-col border-r border-black/[.06] dark:border-white/[.08]";

function Column({ width, label, onResize, children }: {
  width: number; label: string; onResize?: (width: number) => void; children: ReactNode;
}) {
  const start = useRef(0);
  function endDrag(e: PointerEvent<HTMLDivElement>) {
    delete e.currentTarget.dataset.dragging;
  }
  return <div style={{ width }} className="relative shrink-0 h-full">
    {children}
    {onResize && <div role="separator" aria-orientation="vertical" aria-label={label} aria-valuenow={width} aria-valuemax={420}
      tabIndex={0} className="absolute z-10 -right-1 top-11 bottom-0 w-2 cursor-col-resize touch-none sidebar-resizer"
      onPointerDown={e => {
        delete e.currentTarget.dataset.keyboardResize;
        if (!e.isPrimary || e.button !== 0) return;
        start.current = e.clientX - width;
        e.currentTarget.setPointerCapture(e.pointerId);
        e.currentTarget.dataset.dragging = "true";
      }}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onLostPointerCapture={endDrag}
      onBlur={e => { delete e.currentTarget.dataset.keyboardResize; }}
      onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) onResize(e.clientX - start.current); }}
      onKeyDown={e => {
        const resizing = e.key === "ArrowLeft" || e.key === "ArrowRight";
        e.currentTarget.toggleAttribute("data-keyboard-resize", resizing);
        if (!resizing) return;
        e.preventDefault();
        onResize(width + (e.key === "ArrowLeft" ? -10 : 10));
      }}/>}
  </div>;
}

function Spaces({ hover, attentionBySpace, bots, streamingBotId, nav, layout: { compact, narrow }, mode, roundtables, onToggle,
  onSelectSpace, onCreateBot, onOpenSettings }: Props) {
  const { t } = useI18n();
  const spacesScrollRef = useRef<HTMLDivElement>(null);
  useFadeScrollbar(spacesScrollRef);
  const toggle = <button className={icon} title={t("sidebar.collapse")} onClick={onToggle}><PanelLeft size={16}/></button>;
  function space(id: string, name: string, badge: ReactNode, shortcut?: number) {
    const round = id === "roundtables";
    const level = attentionBySpace?.[id];
    const unread = level === "unread" && <span aria-label={t("inbox.unread")} className="size-1.5 shrink-0 rounded-full bg-sky-500"/>;
    return <button key={id} title={round ? name : `${name} (@${id === "bot:roundtables" ? "roundtables" : id}) · ${t("sidebar.view")}`}
      aria-keyshortcuts={shortcut ? `Meta+${shortcut}` : undefined}
      onPointerEnter={() => hover?.onHoverSpace(id)} onPointerLeave={hover?.cancelHover}
      onPointerDown={hover?.cancelHover} onPointerCancel={hover?.cancelHover}
      aria-current={nav.activeSpaceId === id} data-space={id} data-attention={level} onClick={() => onSelectSpace(id)}
      className={item + (compact ? " justify-center py-1.5" : " px-2.5 py-2")}>
      <span className="relative flex shrink-0">
        {badge}
        {level === "blocked" && <span aria-label={t("inbox.blocked")} className="absolute -top-1 -right-1 size-2 rounded-full bg-amber-500 ring-2 ring-white dark:ring-zinc-900"/>}
        {compact && unread && <span className="absolute right-0 top-0 flex">{unread}</span>}
        {round && level === "running" && <span aria-label={t("sidebar.busy")} className="absolute -inset-1 rounded-full border-2 motion-safe:animate-pulse"/>}
      </span>
      {!compact && <><span className="truncate flex-1">{name}</span>{unread}
        {round && <span className="text-[10px] text-zinc-500 dark:text-zinc-400">{roundtables}</span>}</>}
    </button>;
  }
  const botRow = (bot: BotSummary, i: number) => {
    const level = attentionBySpace?.[spaceForBot(bot.id)];
    const busy = level ? level === "running" : bot.busy || streamingBotId === bot.id;
    const color = botAccentHex(bot.id);
    return space(spaceForBot(bot.id), bot.name,
      <span className={"relative shrink-0 rounded-full " + (compact
        ? "size-7 grid place-items-center text-xs font-semibold" : "size-2")}
        style={{ backgroundColor: compact ? color + "28" : color }}>
        {compact && Array.from(bot.name || bot.id)[0]?.toUpperCase()}
        {busy && <span aria-label={t("sidebar.busy")} className="absolute -inset-0.5 rounded-full border-2 motion-safe:animate-pulse" style={{ borderColor: color }}/>}
      </span>, i < 9 ? i + 1 : undefined);
  };
  const primary = bots.find(b => b.id === "default");
  return <nav data-level="spaces" aria-label={t("sidebar.spaces")} className={column + " px-1.5"}>
    <div data-tauri-drag-region className={top + " justify-end"}>
      {mode === "pinned" && !compact && (narrow
        ? <button className={icon} title={t("sidebar.backToChat")} onClick={onToggle}><PanelLeft size={16}/></button> : toggle)}
    </div>
    <div ref={spacesScrollRef} className="thread-scroll flex-1 min-h-0 overflow-y-auto space-y-0.5">
      {primary && botRow(primary, 0)}
      {roundtables > 0 && space("roundtables", t("sidebar.roundtables"), <Users size={compact ? 17 : 14}/>)}
      {bots.some(b => b.id !== "default") && <div className="mx-1 my-2 border-b border-black/[.06] dark:border-white/10"/>}
      {bots.filter(b => b.id !== "default").map((b, i) => botRow(b, i + 1))}
    </div>
    <div className={"flex items-center gap-1 mb-1 " + (compact ? "flex-col" : "")}>
      {onCreateBot && <button className={icon + " flex items-center gap-1.5 min-w-0 text-[13px] flex-1"} title={t("sidebar.newBot")} onClick={onCreateBot}>
        <Plus className="shrink-0" size={15}/>{!compact && <span className="truncate">{t("sidebar.newBot")}</span>}
      </button>}
      <SettingsButton onClick={onOpenSettings} label={!compact && !onCreateBot}/>
    </div>
  </nav>;
}

function SettingsButton({ onClick, label }: { onClick?: () => void; label: boolean }) {
  const { t } = useI18n();
  const update = availableUpdate(useUpdates(), version);
  const name = update && `${t("app.settings.hint")} · ${t("updates.available", { version: update.latestVersion })}`;
  return <button title={name ?? t("app.settings.hint")} aria-label={name ?? undefined} onClick={onClick}
    className={icon + " relative flex items-center gap-1.5 text-[13px]" + (label ? " flex-1" : "")}>
    <Settings size={15}/>{label && t("app.settings.short")}
    {/* 绝对定位，出现和消失都不影响齿轮的大小和位置 */}
    {update && <span aria-hidden data-update-dot className="absolute left-[19px] top-1 size-1.5 rounded-full bg-blue-500"/>}
  </button>;
}

type ThreadGroup = "all" | "auto" | "archived";
function ScheduleEntry({ profile, routines }: { profile: string; routines: NonNullable<Props["routines"]> }) {
  const { t } = useI18n();
  const store = useJobStores(profile, [routines.botId], routines.native).get(routines.botId);
  const failures = store?.jobs.filter(lastFailed).length;
  return <div className="py-1 border-b border-zinc-500/10">
    <button data-schedules className={item + " px-2 py-1.5 flex-wrap gap-y-0.5"} onClick={routines.open}>
      <span>{!store ? t("cron.loading") : store.error ? t("cron.loadFailed") : t("cron.plans", { n: store.jobs.length })}</span>
      {!!failures && <span className="text-[11px] text-amber-700 dark:text-amber-400">{t("cron.failures", { n: failures })}</span>}
    </button>
    {!!routines.unread && <button data-unread-results className={item + " px-2 py-1 text-xs"} onClick={routines.openResult}>
      <span className="size-1.5 rounded-full bg-sky-500"/>{t("cron.unread", { n: routines.unread })}
    </button>}
  </div>;
}

function Threads({ hover, routines, mountedReadOnlyId, attentionByThread, nav, layout: { spaces, compact, narrow }, spaceName, mode, entry, rows, main,
  onToggle, onBack, onOpenSettings, onInspector, onNewChat, onRefresh, onOpen, onLoad, onDelete, archive, onArchive }: Props) {
  const { t, locale } = useI18n();
  const labels = threadLabels[locale];
  const [group, setGroup] = useState<ThreadGroup>("all");
  const [target, setTarget] = useState<ActionTarget | null>(null);
  const archived = (thread: ChatThread) => !!thread.archived || !!archive?.has(archiveKey(thread));
  const regular = rows.filter(thread => !archived(thread));
  const saved = rows.filter(archived);
  const groups: ThreadGroup[] = ["all"];
  if (regular.some(isAutomatic) || group === "auto") groups.push("auto");
  if (saved.length) groups.push("archived");
  const selected = groups.includes(group) ? group : "all";
  const visible = selected === "archived" ? saved : selected === "all" ? regular : regular.filter(isAutomatic);
  const activeTarget = target && visible.find(t => archiveKey(t) === target.key);
  useEffect(() => {
    if (target && !activeTarget) setTarget(null);
    if (group !== selected) setGroup(selected);
  }, [target, activeTarget, group, selected]);
  const toggleArchive = (thread: ChatThread) => {
    if (!onArchive(thread)) return;
    if (selected === "archived" && saved.length === 1) setGroup("all");
  };
  const denied = accessDenied(entry);
  const round = nav.activeSpaceId === "roundtables";
  const pinned = mode === "pinned";
  const row = (thread: ChatThread, canonical = false) => {
    const level = attentionByThread?.[thread.id];
    const action = archived(thread) ? labels.restore : labels.archive;
    const open = (el: HTMLElement, x: number, y: number) =>
      setTarget({ key: archiveKey(thread), x, y, origin: el.querySelector("button") ?? el });
    return <div key={thread.id} data-thread={thread.id} data-attention={level} aria-current={nav.activeThreadId === thread.id}
      onPointerEnter={() => hover?.onHoverThread(thread)} onPointerLeave={hover?.cancelHover}
      onPointerDown={hover?.cancelHover} onPointerCancel={hover?.cancelHover}
      onContextMenu={e => {
        if (canonical) return;
        e.preventDefault();
        open(e.currentTarget, e.clientX, e.clientY);
      }}
      onKeyDown={e => {
        if (canonical || !(e.key === "ContextMenu" || (e.shiftKey && e.key === "F10"))) return;
        e.preventDefault();
        const rect = e.currentTarget.getBoundingClientRect();
        open(e.currentTarget, rect.left + 12, rect.bottom);
      }}
      className={item + " group px-2 gap-0" + (denied ? " opacity-60" : "")}>
      <button className="flex-1 min-w-0 py-2 flex items-center gap-1.5 text-left" title={thread.title} onClick={() => onOpen(thread)}>
        <span className="truncate">{canonical ? t("sidebar.botChat") : thread.title || t("sidebar.untitled")}</span>
        {denied && (!canonical || thread.messages.length > 0) && <span className="text-[10px] shrink-0">{t("sidebar.cachedOnly")}</span>}
        {(thread.readOnly || mountedReadOnlyId === thread.id) && <span className="shrink-0 text-[10px]">{t("sidebar.readOnly")}</span>}
        {level === "blocked" && <span className="ml-auto shrink-0 rounded-md bg-amber-500/15 px-1 text-[10px] text-amber-800 dark:text-amber-300">{t("inbox.blocked")}</span>}
        {level === "running" && <Loader2 aria-label={t("sidebar.busy")} size={12} className="ml-auto shrink-0 motion-safe:animate-spin"/>}
        {level === "unread" && <span aria-label={t("inbox.unread")} className="ml-auto shrink-0 size-1.5 rounded-full bg-sky-500"/>}
      </button>
      {!canonical && (thread.archived
        ? <span className="max-w-[42%] truncate text-[10px] text-zinc-500 dark:text-zinc-400" title={labels.server}>{labels.server}</span>
        : <button title={action} aria-label={action}
          className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 p-1 rounded hover:bg-black/5 dark:hover:bg-white/10"
          onClick={() => toggleArchive(thread)}>
          {archived(thread) ? <ArchiveRestore size={12}/> : <Archive size={12}/>}
        </button>)}
    </div>;
  };
  return <nav data-level="threads" aria-label={t("sidebar.sessions", { name: spaceName })} className={column + " px-2"}>
    <div data-tauri-drag-region className={top}
      style={{ paddingLeft: pinned ? (narrow || !spaces ? 76 : compact ? 40 : 0) : 0 }}>
      {narrow && <button title={spaces ? t("sidebar.backToSpaces") : t("sidebar.back")} onClick={onBack} className={icon}><ChevronLeft size={16}/></button>}
      {compact && pinned && <button title={t("sidebar.collapse")} onClick={onToggle} className={icon}><PanelLeft size={16}/></button>}
      {spaces && nav.activeSpaceId !== "default"
        ? <span data-tauri-drag-region className="flex-1 text-[13px] font-medium truncate pl-1" title={spaceName}>{spaceName}</span>
        : <div data-tauri-drag-region className="flex-1 h-full"/>}
      {!round && <button title={t("sidebar.inspector")} onClick={onInspector} className={icon}><SlidersHorizontal size={15}/></button>}
      <button title={round ? t("sidebar.newRoundtable") : t("sidebar.newChat")} onClick={onNewChat} className={icon}><Plus size={16}/></button>
    </div>
    {!round && routines && !denied && <ScheduleEntry profile={nav.activeProfileId} routines={routines}/>}
    {main && <div className="pb-1 mb-1 border-b border-black/[.05] dark:border-white/10">{row(main, true)}</div>}
    {groups.length > 1 && <div className="flex flex-wrap gap-1 py-1 text-xs">{groups.map(g =>
      <button key={g} aria-pressed={selected === g} className="p-1.5 rounded-md aria-pressed:bg-black/10 dark:aria-pressed:bg-white/15"
        onClick={() => setGroup(g)}>{g === "archived" ? labels.archived : t(g === "all" ? "sidebar.filter.all" : "sidebar.filter.auto")}</button>)}</div>}
    <ThreadScroll>
      {denied && <div className="rounded-lg bg-amber-500/10">
        <SessionFooter entry={entry} onLoad={onLoad}/>
        {entry?.status === "unauthorized" && nav.activeSpaceId !== "default" &&
          <p className="px-2 pb-2">{t("sidebar.permission")}</p>}
      </div>}
      {visible.map(t => row(t))}
      {!visible.length && entry?.status === "ok" && !entry.hasMore && !entry.loading &&
        <p className="p-2 text-zinc-500">{t(selected !== "all" || rows.length ? "cron.filtered" : "sidebar.empty")}</p>}
      {entry?.hasMore && !entry.loading && !entry.error && <p className="px-2 text-xs text-zinc-500">{t("cron.partial")}</p>}
      {!denied && <SessionFooter entry={entry} onLoad={onLoad}/>}
    </ThreadScroll>
    {target && activeTarget && <ThreadActions target={target} thread={activeTarget} archived={archived(activeTarget)}
      onClose={() => setTarget(null)}
      onArchive={() => { setTarget(null); toggleArchive(activeTarget); }}
      onDelete={() => { setTarget(null); onDelete(activeTarget); }}/>}
    <div className="flex items-center justify-between mb-1">
      {(!spaces || narrow) && <SettingsButton onClick={onOpenSettings} label/>}
      {entry && !denied && <button className={icon + " ml-auto"} title={t("sidebar.refresh")} onClick={onRefresh}>
      <RefreshCw size={13} className={entry.loading ? "animate-spin" : ""}/>
      </button>}
    </div>
  </nav>;
}

export function WorkspaceSidebar(props: Props) {
  const { t } = useI18n();
  const { nav, layout: { narrow, compact, spaces, threads }, mode, onResize } = props;
  const floating = mode === "floating";
  const resize = (key: keyof Widths) => narrow || compact || floating ? undefined : (width: number) => onResize(key, width);
  const pane = nav.narrowPane === "spaces" && !spaces ? "threads" : nav.narrowPane;
  const content = <>
    {spaces > 0 && (!narrow || pane === "spaces") && <Column width={spaces} label={t("sidebar.resizeSpaces")} onResize={resize("spaces")}>
      <Spaces {...props}/>
    </Column>}
    {(!narrow || pane === "threads") && <Column width={threads} label={t("sidebar.resizeThreads")} onResize={resize(spaces ? "threads" : "single")}>
      <Threads key={JSON.stringify([nav.activeProfileId, nav.activeSpaceId])} {...props}/>
    </Column>}
  </>;
  const base = "flex shrink-0 select-none text-zinc-800 dark:text-zinc-100 ";
  return floating
    ? <aside data-sidebar-shell={mode} className={base + "fixed left-2.5 top-12 bottom-3 rounded-2xl overflow-hidden bg-white/90 dark:bg-zinc-900/90 backdrop-blur-2xl shadow-2xl border border-black/[0.08] dark:border-white/[0.1] z-40"}>{content}</aside>
    : <div data-sidebar-shell={mode} className={base + "h-full bg-zinc-100/80 dark:bg-zinc-900/90 backdrop-blur-2xl"}>{content}</div>;
}
