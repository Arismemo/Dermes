import React, { useState, useRef, useEffect } from "react";
import { ArrowUp, Square } from "lucide-react";

interface ComposerProps {
  centered: boolean;
  familiarLevel: number;
  isStreaming: boolean;
  onSend: (text: string) => void;
  onCancel: () => void;
  onOpenCommandPalette: () => void;
}

export const Composer: React.FC<ComposerProps> = ({
  centered,
  familiarLevel,
  isStreaming,
  onSend,
  onCancel,
  onOpenCommandPalette,
}) => {
  const [input, setInput] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [input]);

  useEffect(() => {
    textareaRef.current?.focus();
  }, [centered]);

  const submit = () => {
    const trimmed = input.trim();
    if (!trimmed || isStreaming) return;
    onSend(trimmed);
    setInput("");
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // 铁律：拦截 macOS 中文输入法候选词上屏回车
    if (e.nativeEvent.isComposing || e.keyCode === 229) {
      return;
    }
    // 空输入框按 "/" 直接唤出命令面板
    if (
      input.length === 0 &&
      e.key === "/" &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey
    ) {
      e.preventDefault();
      onOpenCommandPalette();
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submit();
    } else if (e.key === "Escape" && isStreaming) {
      e.preventDefault();
      onCancel();
    }
  };

  // 渐进式占位文案：新手期零噪音，满 3 次对话后轻声提示高阶入口
  const placeholder =
    familiarLevel >= 3
      ? "发消息给 Hermes... (输入 / 或按 ⌘K 唤出命令)"
      : "发消息给 Hermes...";

  return (
    <div className={centered ? "w-full max-w-xl mx-auto px-6" : "shrink-0 px-6 pb-5 pt-1.5"}>
      <div className={centered ? "" : "max-w-2xl mx-auto"}>
        <div className="relative flex items-end gap-2 rounded-2xl border border-black/[0.09] dark:border-white/[0.11] bg-white dark:bg-zinc-900/95 px-3.5 py-2.5 shadow-sm focus-within:border-zinc-400 dark:focus-within:border-zinc-600 transition-all">
          <textarea
            ref={textareaRef}
            rows={1}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={placeholder}
            className="flex-1 max-h-[180px] resize-none bg-transparent text-[14.5px] leading-6 text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus:outline-none selectable-text"
          />

          {isStreaming ? (
            <button
              type="button"
              onClick={onCancel}
              title="停止生成 (Esc)"
              className="w-7 h-7 rounded-xl bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 flex items-center justify-center shrink-0 hover:opacity-90 transition-opacity"
            >
              <Square className="w-3 h-3 fill-current" />
            </button>
          ) : (
            <button
              type="button"
              onClick={submit}
              disabled={!input.trim()}
              title="发送 (Enter)"
              className="w-7 h-7 rounded-xl bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 flex items-center justify-center shrink-0 disabled:opacity-20 transition-opacity"
            >
              <ArrowUp className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
