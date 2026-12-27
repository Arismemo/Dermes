import React, { useRef, useEffect, useState, useCallback } from "react";
import { ArrowDown } from "lucide-react";
import { ChatMessage, PendingApproval } from "../types";
import { MessageItem } from "./MessageItem";

interface MessageListProps {
  messages: ChatMessage[];
  onDecideApproval: (
    approval: PendingApproval,
    choice: "once" | "session" | "always" | "deny"
  ) => void;
  onForkFromHere: (messageId: string) => void;
  onContinueIncomplete: () => void;
}

export const MessageList: React.FC<MessageListProps> = ({
  messages,
  onDecideApproval,
  onForkFromHere,
  onContinueIncomplete,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [userScrolledUp, setUserScrolledUp] = useState(false);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = "auto") => {
    const el = containerRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior });
    setUserScrolledUp(false);
  }, []);

  const handleScroll = () => {
    const el = containerRef.current;
    if (!el) return;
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

  return (
    <div className="relative flex-1 min-h-0">
      <div
        ref={containerRef}
        onScroll={handleScroll}
        className="h-full overflow-y-auto px-6 py-3"
      >
        <div className="max-w-2xl mx-auto pb-4">
          {messages.map((msg) => (
            <MessageItem
              key={msg.id}
              message={msg}
              onDecideApproval={onDecideApproval}
              onForkFromHere={onForkFromHere}
              onContinueIncomplete={onContinueIncomplete}
            />
          ))}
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
