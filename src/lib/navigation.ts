import type { BotSummary, ChatThread } from "../types.ts";
import { canonicalThreadId, isRoundtableThread, showBotRoster } from "./bots.ts";

export interface NavState {
  activeProfileId: string;
  activeThreadId: string | null;
  inspectedBotId: string | null;
  botPaneExpanded: boolean;
  draftTargetBotId: string;
  narrowView: "primary" | "secondary" | "chat";
}

type Target = Pick<ChatThread, "botId" | "participantBotIds">;
export type NavAction =
  | { type: "SWITCH_PROFILE"; profileId: string }
  | { type: "NEW_DEFAULT_CHAT" }
  | { type: "NEW_BOT_CHAT" | "SELECT_BOT_ROSTER"; botId: string }
  | { type: "SELECT_THREAD"; thread: Target & { id: string }; fromPalette?: boolean }
  | { type: "BIND_NEW_THREAD_CREATED"; threadId: string; botId: string }
  | { type: "START_ROUNDTABLE"; threadId: string }
  | { type: "COLLAPSE_BOT_PANE" | "NARROW_BACK" | "OPEN_NARROW_PRIMARY" | "SHOW_CHAT" }
  | { type: "ACTIVE_THREAD_DELETED"; deletedThreadBotId?: string | null }
  | { type: "BOT_DELETED_FALLBACK"; deletedBotId: string };

export function initialNavState(activeProfileId = "local"): NavState {
  return {
    activeProfileId, activeThreadId: null, inspectedBotId: null, botPaneExpanded: false,
    draftTargetBotId: "default", narrowView: "chat",
  };
}

function nonDefault(id?: string | null) {
  const bot = id?.trim();
  return bot && bot !== "default" ? bot : null;
}

export function shouldShowSecondaryBotPane(nav: NavState, bots: BotSummary[]) {
  return showBotRoster(bots) && !!nonDefault(nav.inspectedBotId) && nav.botPaneExpanded;
}

// 圆桌没有单一接收方。单聊首发只看草稿目标，后续只看会话本身。
export function resolveActualTargetBotId(nav: NavState, thread: Target | null) {
  if (thread && isRoundtableThread(thread)) return null;
  return nonDefault(thread ? thread.botId : nav.draftTargetBotId) ?? "default";
}

export function draftSlotKeyOf(nav: NavState) {
  return nav.activeThreadId
    ? `thread:${nav.activeProfileId}:${nav.activeThreadId}`
    : `new:${nav.activeProfileId}:${nav.draftTargetBotId}`;
}

export function reduceNav(state: NavState, action: NavAction): NavState {
  function select(activeThreadId: string | null, bot?: string | null, expand = false): NavState {
    const inspectedBotId = nonDefault(bot);
    return {
      ...state, activeThreadId, inspectedBotId, draftTargetBotId: inspectedBotId ?? "default",
      botPaneExpanded: inspectedBotId && expand ? true : state.botPaneExpanded,
      narrowView: "chat",
    };
  }
  switch (action.type) {
    case "SWITCH_PROFILE": return initialNavState(action.profileId);
    case "NEW_DEFAULT_CHAT": return select(null);
    case "NEW_BOT_CHAT": return select(null, action.botId, true);
    case "SELECT_BOT_ROSTER": {
      const bot = nonDefault(action.botId);
      const id = canonicalThreadId(state.activeProfileId, bot ?? "default");
      return { ...select(id, bot, true), narrowView: bot ? "secondary" : "chat" };
    }
    case "SELECT_THREAD":
      return select(action.thread.id, resolveActualTargetBotId(state, action.thread), !action.fromPalette);
    case "BIND_NEW_THREAD_CREATED": return select(action.threadId, action.botId);
    case "START_ROUNDTABLE": return select(action.threadId);
    case "COLLAPSE_BOT_PANE": return { ...state, botPaneExpanded: false, narrowView: "chat" };
    case "OPEN_NARROW_PRIMARY": return { ...state, narrowView: "primary" };
    case "SHOW_CHAT": return { ...state, narrowView: "chat" };
    case "NARROW_BACK":
      return { ...state, narrowView: state.narrowView === "chat" && state.inspectedBotId &&
        state.botPaneExpanded ? "secondary" : "primary" };
    case "ACTIVE_THREAD_DELETED": return select(null, action.deletedThreadBotId);
    case "BOT_DELETED_FALLBACK":
      return state.inspectedBotId === action.deletedBotId ? select(null) : state;
  }
}

// 目录尚未就绪或花名册缩减时，不能只隐藏二级栏却仍把聊天区留在屏幕外。
export function narrowViewOf(nav: NavState, secondary: boolean) {
  return nav.narrowView === "secondary" && !secondary ? "chat" : nav.narrowView;
}

// 每个节点/分身只有最新一代可以写入自己的目录。切到其他分身不使原缓存失效。
export function beginDirectoryRequest(sequences: Map<string, number>, scope: string) {
  const seq = (sequences.get(scope) ?? 0) + 1;
  sequences.set(scope, seq);
  return () => sequences.get(scope) !== seq;
}
