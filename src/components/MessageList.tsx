import type { ChildScope } from "../lib/subagents";
import React, { useRef, useEffect, useState, useCallback } from "react";
import { ArrowDown } from "lucide-react";
import { ChatMessage, PendingApproval } from "../types";
import type { ArtifactScope } from "./ArtifactBar";
import { MessageItem } from "./MessageItem";

interface MessageListProps {
  /** 指向滚动容器，页内查找用它限定范围 */
  scrollRef?: React.RefObject<HTMLDivElement | null>;
  /** 本机直连节点才有值；为空时不探测本地产物 */
  artifactScope?: ArtifactScope | null;
  autoExpandTrace?: boolean;
  childScope?: ChildScope | null;
  messages: ChatMessage[];
  onDecideApproval: (
    approval: PendingApproval,
    choice: "once" | "session" | "always" | "deny"
  ) => void;
  audit?: { note: string; at: number }[];
  onOpenContext?: () => void;
  onRollback?: () => void;
  onLearnFromMessage?: () => void;
  onForkFromHere: (messageId: string) => void;
  onContinueIncomplete?: () => void;
}

export const MessageList: React.FC<MessageListProps> = ({
  messages, autoExpandTrace, scrollRef, artifactScope,
  onDecideApproval,
  childScope, audit, onOpenContext, onRollback, onLearnFromMessage, onForkFromHere,
  onContinueIncomplete,
}) => {
  const ownRef = useRef<HTMLDivElement>(null);
  const containerRef = scrollRef ?? ownRef;
  const [userScrolledUp, setUserScrolledUp] = useState(false);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = "auto") => {
    const el = containerRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior });
    setUserScrolledUp(false);
  }, []);

  // 保留第一条可见消息与视口顶部之间的距离，底部阅读时继续跟底。
  const anchor = useRef<{ row: Element; offset: number } | null>(null);
  const remember = (el: HTMLDivElement) => {
    if (el.scrollHeight - el.scrollTop - el.clientHeight <= 90) {
      anchor.current = null;
      return;
    }
    const rows = el.firstElementChild?.children;
    if (!rows?.length) return;
    const top = el.getBoundingClientRect().top;
    let lo = 0, hi = rows.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (rows[mid].getBoundingClientRect().bottom <= top) lo = mid + 1;
      else hi = mid;
    }
    anchor.current = { row: rows[lo], offset: rows[lo].getBoundingClientRect().top - top };
  };
  const keepPosition = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    const saved = anchor.current;
    if (saved?.row.isConnected) {
      el.scrollTop += saved.row.getBoundingClientRect().top - el.getBoundingClientRect().top - saved.offset;
    } else el.scrollTop = el.scrollHeight;
  }, []);
  React.useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    let width = el.clientWidth;
    const observer = new ResizeObserver(() => {
      if (width === el.clientWidth) return;
      width = el.clientWidth;
      keepPosition();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const handleScroll = () => {
    const el = containerRef.current;
    if (!el) return;
    remember(el);
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setUserScrolledUp(distanceFromBottom > 90);
  };

  const lastMsg = messages[messages.length - 1];
  const sent = lastMsg?.status === "streaming" ? lastMsg.id + ":" + (lastMsg.additions?.length ?? 0) : null;
  React.useLayoutEffect(() => {
    if (sent) scrollToBottom();
  }, [sent, scrollToBottom]);
  useEffect(() => {
    if (!userScrolledUp) {
      scrollToBottom("auto");
    }
  }, [
    messages.length,
    lastMsg?.content,
    lastMsg?.additions,
    lastMsg?.status,
    lastMsg?.toolCalls?.length,
    lastMsg?.pendingApproval?.approvalId,
    userScrolledUp,
    scrollToBottom,
  ]);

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
    <div className="relative flex-1 min-h-0">
      <div
        ref={containerRef}
        onScroll={handleScroll}
        className="h-full overflow-y-auto px-6 py-3"
      >
        <div className="max-w-2xl mx-auto pb-4">
          {messages.flatMap((msg) => [
            ...notesUntil(msg.createdAt),
            <MessageItem autoExpandTrace={autoExpandTrace}
              key={msg.id}
              message={msg}
              artifactScope={artifactScope}
              onResize={keepPosition}
              childScope={childScope === null || msg.status === "streaming" && msg.runId === childScope?.runId ? childScope : undefined}
              onDecideApproval={onDecideApproval}
              onOpenContext={onOpenContext}
              onRollback={onRollback}
              onLearnFromMessage={onLearnFromMessage}
              onForkFromHere={onForkFromHere}
              onContinueIncomplete={onContinueIncomplete}
            />
          ])}
          {notesUntil(Infinity)}
        </div>
      </div>

      {userScrolledUp && (
        <button
          type="button"
          onClick={() => scrollToBottom("smooth")}
          className="absolute bottom-3 left-1/2 -translate-x-1/2 px-3 py-1 rounded-full bg-white/95 dark:bg-zinc-800/95 border border-black/[0.08] dark:border-white/[0.1] shadow-md text-xs text-zinc-600 dark:text-zinc-200 flex items-center gap-1 hover:scale-105 transition-transform"
        >
          <ArrowDown className="w-3.5 h-3.5" />
          <span>回到底部</span>
        </button>
      )}
    </div>
  );
};
