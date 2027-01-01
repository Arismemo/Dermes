import { DeferColdHighlight } from "./MarkdownRenderer";
import { captureScrollSnapshot, firstVisibleRow, globalScrollMemory, restoreScrollSnapshot } from "../lib/scrollMemory";
import type { ProxyScope } from "./CronDiagnostics";
import { ImageViewer } from "./ImageLightboxModal";
import { useI18n } from "../lib/i18n";
import { nextDetachedOnUserScroll, shouldDisengageOnWheel } from "../lib/streamScroll";
import type { ChildScope } from "../lib/subagents";
import React, { useRef, useEffect, useState, useCallback } from "react";
import { ArrowDown } from "lucide-react";
import { ChatMessage, PendingApproval, PendingClarify } from "../types";
import type { ArtifactScope } from "./ArtifactBar";
import { SelectionQuoteToolbar } from "./SelectionQuoteToolbar";
import { MessageItem, type ReviewActions } from "./MessageItem";
import { useFadeScrollbar } from "./ThreadScroll";

interface MessageListProps {
  threadScrollKey?: string | null;
  stageZero?: boolean;
  proxyScope?: ProxyScope;
  review?: ReviewActions & { onQuote: (text: string) => void };
  /** 指向滚动容器，页内查找用它限定范围 */
  scrollRef?: React.RefObject<HTMLDivElement | null>;
  /** 本机直连节点才有值；为空时不探测本地产物 */
  artifactScope?: ArtifactScope | null;
  autoExpandTrace?: boolean;
  childScope?: ChildScope | null;
  messages: ChatMessage[];
  sendOrigin?: React.RefObject<{ id: string; top?: number } | null>;
  variants?: import("./TurnVariants").VariantActions;
  onDecideApproval: (
    approval: PendingApproval,
    choice: "once" | "session" | "always" | "deny",
    include?: number[]
  ) => void;
  onRespondClarify?: (clarify: PendingClarify, answer: string) => void;
  audit?: { note: string; at: number }[];
  onOpenContext?: () => void;
  onRollback?: (focusFilePath?: string) => void;
  onLearnFromMessage?: () => void;
  onForkFromHere: (messageId: string) => void;
  onContinueIncomplete?: () => void;
}

export const MessageList: React.FC<MessageListProps> = ({
  messages, threadScrollKey = null, stageZero, proxyScope, sendOrigin, review, variants, autoExpandTrace, scrollRef, artifactScope,
  onDecideApproval, onRespondClarify,
  childScope, audit, onOpenContext, onRollback, onLearnFromMessage, onForkFromHere,
  onContinueIncomplete,
}) => {
  const ownRef = useRef<HTMLDivElement>(null);
  const scrollHostRef = useRef<HTMLDivElement>(null);
  const containerRef = scrollRef ?? ownRef;
  useFadeScrollbar(containerRef, scrollHostRef);
  const [userScrolledUp, setUserScrolledUp] = useState(false);

  const { t } = useI18n();
  const detached = useRef(false);
  const [unread, setUnread] = useState(false);
  const previous = useRef({ top: 0, height: 0 });
  const anchor = useRef<{ row: Element; offset: number } | null>(null);
  const remember = (el: HTMLDivElement) => {
    previous.current = { top: el.scrollTop, height: el.scrollHeight };
    anchor.current = detached.current ? firstVisibleRow(el) : null;
  };
  const lock = (el: HTMLDivElement, value: boolean) => {
    detached.current = value;
    setUserScrolledUp(value);
    if (!value) setUnread(false);
    remember(el);
  };

  const handleScroll = () => {
    const el = containerRef.current!;
    lock(el, nextDetachedOnUserScroll({
      currentlyDetached: detached.current, prevScrollTop: previous.current.top,
      prevScrollHeight: previous.current.height, current: el,
    }));
    if (el.clientHeight) globalScrollMemory.set(threadScrollKey, captureScrollSnapshot(el, anchor.current));
  };

  const keepPosition = useCallback(() => {
    const el = containerRef.current;
    if (!el?.clientHeight) return;
    // A scrollbar drag may precede delivery of the scroll event by one frame.
    if (el.scrollTop < previous.current.top - 4 && el.scrollHeight >= previous.current.height - 2) {
      lock(el, true);
      return;
    }
    const saved = anchor.current;
    if (!detached.current) el.scrollTop = el.scrollHeight;
    else if (saved?.row.isConnected) {
      el.scrollTop += saved.row.getBoundingClientRect().top - el.getBoundingClientRect().top - saved.offset;
    }
    remember(el);
  }, []);

  // Defer only cold, expensive decoration. Never put a previous thread's
  // messages, event handlers or approval targets in the new view.
  const deferred = React.useDeferredValue<ChatMessage[] | null>(messages, null);
  const lastMsg = messages[messages.length - 1];
  const sent = lastMsg?.status === "streaming" && messages[messages.length - 2]?.role === "user" &&
    messages[messages.length - 2].presentation !== "notice"
    ? lastMsg.id : null;
  const previousSent = useRef(sent);
  React.useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    if (stageZero || !threadScrollKey) {
      lock(el, false);
      return;
    }
    const saved = globalScrollMemory.get(threadScrollKey);
    lock(el, restoreScrollSnapshot(el, saved));
    return () => {
      if (el.clientHeight) globalScrollMemory.set(threadScrollKey, captureScrollSnapshot(el));
    };
  }, [threadScrollKey, stageZero]);
  React.useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    if (sent && sent !== previousSent.current) lock(el, false);
    previousSent.current = sent;
    keepPosition();
  }, [sent]);
  // Consume once after scroll positioning. Web Animations leaves no inline styles or fill.
  React.useLayoutEffect(() => {
    const origin = sendOrigin?.current;
    if (!origin) return;
    sendOrigin.current = null;
    const row = containerRef.current?.querySelector<HTMLElement>(`[data-user-message="${CSS.escape(origin.id)}"]`);
    if (!row || !containerRef.current) return;
    // A fast reply can be admitted and completed in one React batch.
    lock(containerRef.current, false);
    keepPosition();
    if (origin.top == null || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const dy = Math.min(160, Math.max(24, origin.top - row.getBoundingClientRect().top));
    // 升起动画期间不拦截指针事件，防止全宽用户消息行掠过下方执行轨迹按钮时吞掉点击。
    row.animate([
      { transform: `translate3d(0, ${dy}px, 0) scale(0.985)`, opacity: 0.35, pointerEvents: "none" },
      { transform: "translate3d(0, 0, 0) scale(1)", opacity: 1, pointerEvents: "none" },
    ], { duration: 210, easing: "cubic-bezier(0.22, 1, 0.36, 1)" });
  }, [messages, sendOrigin]);
  React.useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const observer = new ResizeObserver(keepPosition);
    observer.observe(el);
    observer.observe(el.firstElementChild!);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (detached.current && sent) setUnread(true);
  }, [sent, lastMsg?.content, lastMsg?.reasoning, lastMsg?.toolCalls, lastMsg?.additions, lastMsg?.pendingApproval, lastMsg?.pendingClarify]);

  // These local annotations are never ChatMessages, including when forking or seeding.
  let cursor = 0;
  const notesUntil = (at: number) => {
    const rows = [];
    while (audit && cursor < audit.length && audit[cursor].at <= at) {
      const note = audit[cursor++];
      rows.push(<p key={"audit-" + cursor} className="my-3 text-center text-xs text-zinc-500 dark:text-zinc-400 selectable-text">
        {note.note}
      </p>);
    }
    return rows;
  };

  return (
    <ImageViewer>
    <div ref={scrollHostRef} className={stageZero ? "h-0 overflow-clip" : "thread-scroll-host relative flex-1 min-h-0"}>
      <div
        ref={containerRef}
        data-message-list
        onWheel={e => {
          if (shouldDisengageOnWheel(e.deltaY)) lock(e.currentTarget, true);
          else if (e.deltaY > 0 && e.currentTarget.scrollHeight - e.currentTarget.scrollTop - e.currentTarget.clientHeight <= 24)
            lock(e.currentTarget, false);
        }}
        onScroll={handleScroll}
        className={stageZero ? "h-0" : "thread-scroll-port h-full overflow-y-auto px-6 py-3 [overflow-anchor:none]"}
      >
        <div className={stageZero ? undefined : "max-w-2xl mx-auto pb-4"}>
          <DeferColdHighlight.Provider value={deferred !== messages && lastMsg?.status !== "streaming"}>
            {messages.flatMap((msg, index) => [
              ...notesUntil(msg.createdAt),
              <MessageItem review={msg.role === "assistant" ? review : undefined} autoExpandTrace={autoExpandTrace}
                key={msg.id}
                proxyScope={msg.presentation === "notice" ? proxyScope : undefined}
                message={msg} index={index} variants={msg.role === "user" && msg.presentation !== "notice" ? variants : undefined}
                artifactScope={artifactScope}
                onResize={keepPosition}
                childScope={childScope === null || msg.status === "streaming" && msg.runId === childScope?.runId ? childScope : undefined}
                onDecideApproval={onDecideApproval}
                onRespondClarify={onRespondClarify}
                onOpenContext={onOpenContext}
                onRollback={onRollback}
                onLearnFromMessage={onLearnFromMessage}
                onForkFromHere={onForkFromHere}
                onContinueIncomplete={onContinueIncomplete}
              />
            ])}
            {notesUntil(Infinity)}
          </DeferColdHighlight.Provider>
        </div>
      </div>

      {review && <SelectionQuoteToolbar root={containerRef} onQuote={review.onQuote}/>}
      {userScrolledUp && (
        <button
          type="button"
          data-scroll-end
          onClick={() => {
            const el = containerRef.current!;
            el.scrollTop = el.scrollHeight;
            lock(el, false);
          }}
          className="absolute bottom-3 left-1/2 -translate-x-1/2 px-3 py-1 rounded-full bg-white/95 dark:bg-zinc-800/95 border border-black/[0.08] dark:border-white/[0.1] shadow-md text-xs text-zinc-600 dark:text-zinc-200 flex items-center gap-1 hover:scale-105 transition-transform"
        >
          <ArrowDown className="w-3.5 h-3.5" />
          <span>{t("scroll.end")}</span>
          {unread && <span className="editor-dot" aria-label={t("scroll.new")}/>}
        </button>
      )}
    </div>
    </ImageViewer>
  );
};
