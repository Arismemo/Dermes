import React, { useState } from "react";
import { Check, Copy, AlertCircle } from "lucide-react";
import { ChatMessage } from "../types";
import { ExecutionTrace } from "./ExecutionTrace";
import { MarkdownRenderer } from "./MarkdownRenderer";

interface MessageItemProps {
  message: ChatMessage;
}

export const MessageItem: React.FC<MessageItemProps> = React.memo(
  ({ message }) => {
    const [copied, setCopied] = useState(false);

    const handleCopy = async () => {
      await navigator.clipboard.writeText(message.content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    };

    if (message.role === "user") {
      return (
        <div className="flex justify-end py-2.5">
          <div className="max-w-[80%] px-4 py-2.5 rounded-2xl bg-zinc-900 text-zinc-50 dark:bg-zinc-100 dark:text-zinc-900 text-[14.5px] leading-relaxed whitespace-pre-wrap break-words selectable-text">
            {message.content}
          </div>
        </div>
      );
    }

    const hasTrace =
      Boolean(message.reasoning) ||
      Boolean(message.toolCalls && message.toolCalls.length > 0);

    return (
      <div className="group py-3">
        <ExecutionTrace
          reasoning={message.reasoning}
          toolCalls={message.toolCalls}
          isStreaming={message.status === "streaming"}
        />

        {message.content ? (
          <MarkdownRenderer content={message.content} />
        ) : message.status === "streaming" && !hasTrace ? (
          <div className="flex items-center gap-1.5 py-1 text-xs text-zinc-400">
            <span className="w-1.5 h-1.5 rounded-full bg-zinc-400 animate-pulse" />
          </div>
        ) : null}

        {message.status === "error" && message.errorMessage && (
          <div className="mt-2 px-3 py-2 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-600 dark:text-rose-400 text-xs flex items-start gap-2 selectable-text">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span className="break-all">{message.errorMessage}</span>
          </div>
        )}

        {message.content && message.status !== "streaming" && (
          <div className="mt-1 h-5 flex items-center opacity-0 group-hover:opacity-100 transition-opacity">
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1 text-[11px] text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 transition-colors"
            >
              {copied ? (
                <>
                  <Check className="w-3 h-3 text-emerald-500" />
                  <span>已复制</span>
                </>
              ) : (
                <>
                  <Copy className="w-3 h-3" />
                  <span>复制</span>
                </>
              )}
            </button>
          </div>
        )}
      </div>
    );
  }
);
