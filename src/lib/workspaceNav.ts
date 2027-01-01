import type { BotSummary, ChatThread } from "../types.ts";
import { canonicalThreadId, isRoundtableThread, showBotRoster } from "./bots.ts";

export type SpaceId = string;
type Thread = Pick<ChatThread, "id" | "botId" | "participantBotIds">;
type Landing = {
  activeSpaceId: SpaceId;
  activeThreadId: string | null;
  lastThreadBySpace: Record<SpaceId, string | null>;
};
export interface WorkspaceNavState extends Landing {
  activeProfileId: string;
  otherProfiles: Record<string, Landing>;
  narrowPane: "spaces" | "threads" | "chat";
}

export type WorkspaceNavAction =
  | { type: "SWITCH_PROFILE"; profileId: string }
  | { type: "SELECT_SPACE"; spaceId: SpaceId; fallbackThreadId?: string | null }
  | { type: "NEW_CHAT_IN_ACTIVE_SPACE" | "NEW_DEFAULT_HERMES_CHAT" }
  | { type: "RESTORE_VISIT"; spaceId: SpaceId; threadId: string | null }
  | { type: "SELECT_THREAD"; thread: Thread }
  | { type: "BIND_CREATED_THREAD"; threadId: string; spaceId: SpaceId }
  | { type: "START_ROUNDTABLE"; threadId: string }
  | { type: "ACTIVE_THREAD_DELETED"; nextRoundtableId?: string }
  | { type: "BOT_DELETED"; deletedBotId: string }
  | { type: "NARROW_GO"; pane: WorkspaceNavState["narrowPane"] }
  | { type: "NARROW_BACK"; hasL1Rail: boolean };

export function initialWorkspaceNav(activeProfileId = "local"): WorkspaceNavState {
  return { activeProfileId, activeSpaceId: "default", activeThreadId: null,
    lastThreadBySpace: { default: null }, otherProfiles: {}, narrowPane: "chat" };
}

// “roundtables” is a valid Hermes profile slug. Keep that real home distinct from the virtual space.
export function spaceForBot(id?: string | null): SpaceId {
  const bot = id?.trim() || "default";
  return bot === "roundtables" ? "bot:roundtables" : bot;
}

export function botForSpace(space: SpaceId) {
  return space === "roundtables" ? null : space === "bot:roundtables" ? "roundtables" : space;
}

export function spaceOfThread(thread: Omit<Thread, "id">): SpaceId {
  return isRoundtableThread(thread) ? "roundtables" : spaceForBot(thread.botId);
}

export function filterThreadsForSpace(threads: ChatThread[], space: SpaceId) {
  return threads.filter(t => spaceOfThread(t) === space);
}

export function shouldShowL1SpaceRail(bots: BotSummary[], hasRoundtables: boolean) {
  return showBotRoster(bots) || hasRoundtables;
}

export function resolveActualTargetBotId(nav: WorkspaceNavState, thread: Omit<Thread, "id"> | null) {
  return botForSpace(thread ? spaceOfThread(thread) : nav.activeSpaceId);
}

export function draftSlotKeyOf(nav: WorkspaceNavState) {
  return nav.activeThreadId
    ? `thread:${nav.activeProfileId}:${nav.activeThreadId}`
    : `new:${nav.activeProfileId}:${botForSpace(nav.activeSpaceId)}`;
}

export function reduceWorkspaceNav(state: WorkspaceNavState, action: WorkspaceNavAction): WorkspaceNavState {
  const { activeProfileId, activeSpaceId, activeThreadId, lastThreadBySpace, narrowPane } = state;
  function land(space: SpaceId, id: string | null, pane: WorkspaceNavState["narrowPane"] = "chat"): WorkspaceNavState {
    return { ...state, activeSpaceId: space, activeThreadId: id,
      lastThreadBySpace: { ...lastThreadBySpace, [space]: id }, narrowPane: pane };
  }
  switch (action.type) {
    case "SWITCH_PROFILE": {
      if (action.profileId === activeProfileId) return state;
      const otherProfiles = { ...state.otherProfiles,
        [activeProfileId]: { activeSpaceId, activeThreadId, lastThreadBySpace } };
      const remembered = Object.prototype.hasOwnProperty.call(otherProfiles, action.profileId)
        ? otherProfiles[action.profileId] : undefined;
      delete otherProfiles[action.profileId];
      return { ...initialWorkspaceNav(action.profileId), ...remembered, otherProfiles };
    }
    case "SELECT_SPACE": {
      const space = action.spaceId.trim() || "default";
      const bot = botForSpace(space);
      const id = Object.prototype.hasOwnProperty.call(lastThreadBySpace, space)
        ? lastThreadBySpace[space]
        : action.fallbackThreadId ?? (bot && bot !== "default" ? canonicalThreadId(activeProfileId, bot) : null);
      if (!bot && !id) return state;
      return land(space, id, "threads");
    }
    case "NEW_CHAT_IN_ACTIVE_SPACE":
      // The caller opens RoundtableModal instead. Never create an implicit default chat.
      return activeSpaceId === "roundtables" ? state : land(activeSpaceId, null);
    case "NEW_DEFAULT_HERMES_CHAT": return land("default", null);
    case "RESTORE_VISIT": return land(action.spaceId, action.threadId);
    case "SELECT_THREAD": return land(spaceOfThread(action.thread), action.thread.id);
    case "BIND_CREATED_THREAD": return land(action.spaceId, action.threadId);
    case "START_ROUNDTABLE": return land("roundtables", action.threadId);
    case "ACTIVE_THREAD_DELETED": {
      if (activeSpaceId !== "roundtables") return land(activeSpaceId, null, "threads");
      if (action.nextRoundtableId) return land("roundtables", action.nextRoundtableId, "threads");
      const next = land("default", lastThreadBySpace.default);
      delete next.lastThreadBySpace.roundtables;
      return next;
    }
    case "BOT_DELETED": {
      const space = spaceForBot(action.deletedBotId);
      if (space === "default") return state;
      const next = activeSpaceId === space ? land("default", lastThreadBySpace.default)
        : { ...state, lastThreadBySpace: { ...lastThreadBySpace } };
      delete next.lastThreadBySpace[space];
      return next;
    }
    case "NARROW_GO": return { ...state, narrowPane: action.pane };
    case "NARROW_BACK":
      return { ...state, narrowPane: narrowPane === "chat" ? "threads"
        : narrowPane === "threads" && action.hasL1Rail ? "spaces" : "chat" };
  }
}

export function beginDirectoryRequest(sequences: Map<string, number>, scope: string) {
  const seq = (sequences.get(scope) ?? 0) + 1;
  sequences.set(scope, seq);
  return () => sequences.get(scope) !== seq;
}

// Never use v1's asymmetric column widths as defaults for the new geometry.
export const WIDTH_KEY = "dermes_workspace_widths_v2";
export const defaultWidths = { spaces: 152, threads: 220, single: 224 };
export type Widths = typeof defaultWidths;

export function workspaceLayout(viewport: number, widths: Widths, rail: boolean) {
  const narrow = viewport < 760;
  const compact = !narrow && rail && viewport < 960;
  const clamp = (n: number, fallback: number, min: number, max: number) =>
    Math.min(max, Math.max(min, Number.isFinite(n) ? Math.round(n) : fallback));
  const spaces = !rail ? 0 : narrow ? viewport : compact ? 52 : clamp(widths.spaces, 152, 124, 240);
  const single = clamp(widths.single, 224, 192, 420);
  const threads = narrow ? viewport : !rail ? single : compact ? 208
    : clamp(widths.threads, 220, 192, Math.min(420, viewport - 480 - spaces));
  return { narrow, compact, spaces, threads, single };
}
