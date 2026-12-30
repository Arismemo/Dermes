import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "../lib/i18n";
import { noticeFor, type NoticeEvent } from "../lib/nativeBridge";
import type { NotificationMode } from "../lib/preferences";
import { useLatest } from "./shared";

/** 引起通知的那段对话。首发没被受理的失败没有留下对话，只能回到那个身份空间 */
export interface NoticeTarget {
  profileId: string;
  spaceId: string;
  threadId: string;
  /** Local navigation only. Never forwarded to the system notification. */
  inbox?: { botId: string; sessionId: string; deliveredAt: number };
}

export type NotifyBackground = (event: NoticeEvent, target: NoticeTarget) => void;

const inBackground = () => !document.hasFocus() || document.hidden;

/** 窗口在后台时发系统通知，并记住是哪段对话引起的，回到前台后用来跳转 */
export function useBackgroundNotices(mode: NotificationMode, t: ReturnType<typeof useI18n>["t"]) {
  const latest = useLatest({ mode, t });
  const approvals = useRef(new Set<string>());
  const [target, setTarget] = useState<NoticeTarget | null>(null);
  const [away, setAway] = useState(false);

  useEffect(() => {
    // 收到 focus 事件就算回来了，不再问 hasFocus：WebKit 可能先发事件、后更新它
    const back = () => setAway(false);
    const leave = () => setAway(true);
    const visibility = () => {
      if (document.hidden) leave();
      else if (document.hasFocus()) back();
    };
    window.addEventListener("focus", back);
    window.addEventListener("blur", leave);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      window.removeEventListener("focus", back);
      window.removeEventListener("blur", leave);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, []);

  const notify = useCallback<NotifyBackground>((event, from) => {
    if (!inBackground()) return;
    // Always use the localized allow-list projection, including for unattended deliveries.
    const notice = noticeFor(latest.current.mode, event, latest.current.t);
    if (!notice) return;
    if (event.kind === "approval") {
      if (approvals.current.has(event.key)) return;
      approvals.current.add(event.key);
    }
    setAway(true);
    // Rust 会再核对一次焦点，真的发出去了才需要回跳
    invoke<boolean>("notify_background_event", notice).then(
      sent => { if (sent) setTarget(from); },
      () => { /* 通知发不出去不影响对话本身 */ },
    );
  }, []);
  const clear = useCallback(() => setTarget(null), []);

  return { notify, target, away, clear };
}

export type BackgroundNotices = ReturnType<typeof useBackgroundNotices>;
