import { useCallback, useLayoutEffect, useRef } from "react";
import type { FindHandle } from "../components/ConversationFindBar";
import type { ChatMessage, ChatThread } from "../types";

interface PendingFindJump {
  threadId: string;
  query: string;
  targetMessageId?: string;
}

interface Args {
  activeThreadId: string | null;
  denied: boolean;
  readError: string;
  reading: boolean;
  showChat: boolean;
  currentMessages: ChatMessage[];
  paletteThreads: ChatThread[];
  openThread: (thread: ChatThread) => void;
}

/** 协调 ⌘K 全文检索选中会话后自动唤起 ⌘F 页内查找并优先定位命中消息 */
export function usePendingFindJump({
  activeThreadId,
  denied,
  readError,
  reading,
  showChat,
  currentMessages,
  paletteThreads,
  openThread,
}: Args) {
  const messageListRef = useRef<HTMLDivElement>(null);
  const findRef = useRef<FindHandle>(null);
  const pendingFindQueryRef = useRef<PendingFindJump | null>(null);

  useLayoutEffect(() => {
    const pending = pendingFindQueryRef.current;
    if (!pending) return;
    if (activeThreadId !== pending.threadId || denied || readError || !showChat) {
      pendingFindQueryRef.current = null;
      return;
    }
    if (reading) return;
    if (currentMessages.length && messageListRef.current) {
      findRef.current?.openWithQuery(pending.query, {
        stealFocus: false,
        targetMessageId: pending.targetMessageId,
      });
    }
    pendingFindQueryRef.current = null;
  });

  const handleSelectPaletteThread = useCallback(
    (id: string, query?: string, targetMessageId?: string) => {
      const thread = paletteThreads.find((t) => t.id === id);
      if (!thread) return;
      pendingFindQueryRef.current = query ? { threadId: id, query, targetMessageId } : null;
      openThread(thread);
    },
    [paletteThreads, openThread]
  );

  return { messageListRef, findRef, handleSelectPaletteThread };
}
