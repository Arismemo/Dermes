import { useEffect, useReducer, useRef, useState, type RefObject } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { ComposerDraft } from "../lib/drafts";
import type { useI18n } from "../lib/i18n";
import { agentLabel, parseDermesDeepLink, type DeepLinkIntent } from "../lib/nativeBridge";
import { appendSkillDraft } from "../lib/skills";
import { spaceForBot, type WorkspaceNavAction, type WorkspaceNavState } from "../lib/workspaceNav";
import { subscribeNativeEvent } from "./menuAction";
import type { SessionDirectories } from "./useSessionDirectories";
import type { StreamState } from "./useStreamController";

const DEEP_LINK_EVENT = "dermes://deep-link";
const MAX_WAITING_LINKS = 8;
/** 节点连上了却一直拿不到分身表时，等这么久就放弃 */
const ROSTER_WAIT_MS = 15_000;
/** 送出消息的过程只记在 ref 里，变化不会触发渲染，只能隔一会儿看一次 */
const RECHECK_MS = 250;

/** 处理完了；等下一次渲染；等正在送出的消息；或者过这么多毫秒再看 */
type Step = "done" | "wait" | "sending" | number;

interface Args {
  nav: WorkspaceNavState;
  navRef: RefObject<WorkspaceNavState>;
  navigate: (action: WorkspaceNavAction) => void;
  session: SessionDirectories;
  stream: StreamState;
  /** 已经读到节点配置，当前节点是真实的那一个 */
  ready: boolean;
  dialogOpen: boolean;
  settingsOpen: boolean;
  updateDraft: (change: (current: ComposerDraft) => ComposerDraft) => void;
  openSettings: () => void;
  openInstall: (identifier: string) => void;
  focusComposer: () => void;
  showToast: (text: string) => void;
  t: ReturnType<typeof useI18n>["t"];
}

/**
 * 处理 dermes:// 与 hermes:// 链接：打开设置、打开安装确认栏，或者把文字填进草稿。
 * 从不发送消息，也不安装技能。
 *
 * Rust 的队列是唯一来源，事件只用来通知"去取"。先登记事件再取第一次，
 * 两者之间到达的链接要么在这次取到，要么会再触发一次事件。
 */
export function useDeepLinks(args: Args) {
  const [queue, setQueue] = useState<DeepLinkIntent[]>([]);
  const [, recheck] = useReducer((n: number) => n + 1, 0);
  // 出队要等下一次渲染，中间若插进别的渲染，不能把同一条再做一遍
  const finished = useRef(new WeakSet<DeepLinkIntent>());
  const announced = useRef(new WeakSet<DeepLinkIntent>());
  const rosterDeadline = useRef<{ link: DeepLinkIntent; at: number } | null>(null);

  useEffect(() => {
    const drain = () => {
      invoke<unknown>("take_pending_deep_links").then(urls => {
        const links = (Array.isArray(urls) ? urls : []).flatMap(url => parseDermesDeepLink(url) ?? []);
        if (links.length) setQueue(prev => [...prev, ...links].slice(0, MAX_WAITING_LINKS));
      }, () => { /* 浏览器里没有这个命令 */ });
    };
    return subscribeNativeEvent<unknown>(
      handler => listen(DEEP_LINK_EVENT, handler).finally(drain),
      drain,
    );
  }, []);

  const sending = () => {
    const { stream, session } = args;
    return !!stream.sendPendingRef.current || stream.restoring.current || session.switchingProfileRef.current;
  };
  const openChat = (botId: string, text: string, link: DeepLinkIntent): Step => {
    const { nav, navRef, navigate, session, stream, updateDraft, focusComposer, showToast, t } = args;
    // 消息正在送出时换空间会让它作废，改草稿会让刚发出的文字留在输入框里
    if (sending()) return "sending";
    if (stream.activeRequestId && !stream.admitted) return "wait";
    if (navRef.current !== nav) return "wait";

    if (botId !== "default" && !session.bots.some(bot => bot.id === botId)) {
      const { connection, botsWorkspace } = session;
      if (!botsWorkspace && !connection) return "wait";
      if (!botsWorkspace && connection?.ok) {
        if (rosterDeadline.current?.link !== link) rosterDeadline.current = { link, at: Date.now() + ROSTER_WAIT_MS };
        const left = rosterDeadline.current.at - Date.now();
        if (left > 0) return left;
      }
      showToast(t(botsWorkspace ? "link.unknownSpace" : "link.unverifiedSpace", { space: botId }));
      return "done";
    }
    const spaceId = spaceForBot(botId);
    if (nav.activeSpaceId !== spaceId) {
      navigate({ type: "SELECT_SPACE", spaceId });
      return "wait";
    }
    if (session.currentThread?.readOnly) {
      // 只读会话没有输入框可填
      navigate({ type: "NEW_CHAT_IN_ACTIVE_SPACE" });
      return "wait";
    }
    navigate({ type: "NARROW_GO", pane: "chat" });
    if (text) {
      updateDraft(draft => appendSkillDraft(draft, text));
      showToast(t("link.filled", { agent: agentLabel(botId) }));
    }
    focusComposer();
    return "done";
  };

  const step = (link: DeepLinkIntent): Step => {
    const { dialogOpen, settingsOpen, ready, session, openSettings, openInstall, showToast, t } = args;
    if (link.kind === "open-settings" && settingsOpen) return "done";
    if (dialogOpen) {
      if (!announced.current.has(link)) showToast(t("link.waiting"));
      announced.current.add(link);
      return "wait";
    }
    if (link.kind === "open-settings") {
      openSettings();
      return "done";
    }
    if (!ready) return "wait";
    if (link.kind === "open-chat") return openChat(link.botId, link.draft, link);
    // 档案台打开时就定下走哪个通道，要等连接有了结果
    if (!session.connection) return "wait";
    openInstall(link.identifier);
    return "done";
  };

  const link = queue[0];
  useEffect(() => {
    if (!link || finished.current.has(link)) return;
    const next = step(link);
    if (next === "done") {
      finished.current.add(link);
      setQueue(prev => prev.filter(item => item !== link));
    } else if (next === "sending") {
      // 等的时候不重新渲染，整个对话重画一遍会丢掉用户选中的文字
      const timer = window.setInterval(() => { if (!sending()) recheck(); }, RECHECK_MS);
      return () => window.clearInterval(timer);
    } else if (next !== "wait") {
      const timer = window.setTimeout(recheck, next);
      return () => window.clearTimeout(timer);
    }
  });
}
