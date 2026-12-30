import { sessionThread } from "../lib/sessionHistory";
import { spaceForBot } from "../lib/workspaceNav";
import { useEffect, type RefObject } from "react";
import type { ProfilePublic } from "../types";
import type { WorkspaceNavAction, WorkspaceNavState } from "../lib/workspaceNav";
import type { BackgroundNotices } from "./useBackgroundNotices";
import type { SessionDirectories } from "./useSessionDirectories";
import type { ThreadStorage } from "./useThreadStorage";

const OFFER_MS = 12_000;

interface Args {
  notices: BackgroundNotices;
  session: SessionDirectories;
  storage: ThreadStorage;
  nav: WorkspaceNavState;
  navRef: RefObject<WorkspaceNavState>;
  navigate: (action: WorkspaceNavAction) => void;
  profiles: ProfilePublic[];
  /** 窄窗口里对话可能不在屏幕上 */
  showChat: boolean;
  dialogOpen: boolean;
  onGone: () => void;
}

/**
 * 回到窗口后，提议跳到引起通知的那段对话。只在用户点了之后才跳：
 * 草稿按对话分别保存，跳走不会丢；要换节点时按钮上会写明
 */
export function useNoticeJump({
  notices, session, storage, nav, navRef, navigate, profiles, showChat, dialogOpen, onGone,
}: Args) {
  const { target, away, clear } = notices;
  const here = !!target && showChat && nav.activeProfileId === target.profileId && nav.activeThreadId === target.threadId;
  const visible = !!target && !away && !here && !dialogOpen;
  useEffect(() => {
    // 人已经在那段对话里了，不用再提
    if (here && !away) clear();
  }, [here, away, clear]);
  useEffect(() => {
    if (!visible) return;
    const timer = window.setTimeout(clear, OFFER_MS);
    return () => window.clearTimeout(timer);
  }, [visible, target, clear]);

  const jump = async () => {
    if (!target) return;
    clear();
    const { profileId, spaceId, threadId } = target;
    if (navRef.current.activeProfileId !== profileId) {
      if (!profiles.some(p => p.id === profileId)) return onGone();
      await session.refreshHealth(false, profileId);
      // 没换成的话（比如另一轮正在生成），原因已经提示过了
      if (navRef.current.activeProfileId !== profileId) return;
    }
    const thread = [...session.visibleThreads, ...storage.threadsRef.current]
      .find(t => t.id === threadId && t.profileId === profileId);
    if (thread) session.openThread(thread);
    else if (target.inbox && spaceForBot(target.inbox.botId) === spaceId) {
      const { botId, sessionId, deliveredAt } = target.inbox;
      session.openThread(sessionThread(profileId, botId, {
        id: sessionId, title: "Inbox", source: "cron", messageCount: 0, updatedAtMs: deliveredAt * 1000,
      }, true));
    } else {
      navigate({ type: "SELECT_SPACE", spaceId });
      navigate({ type: "NARROW_GO", pane: "chat" });
    }
  };

  const node = target && target.profileId !== nav.activeProfileId
    ? profiles.find(p => p.id === target.profileId)?.name ?? target.profileId : null;
  return visible ? { node, jump: () => void jump(), dismiss: clear } : null;
}
