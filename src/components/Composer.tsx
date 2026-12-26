import React, { useState, useRef, useEffect } from "react";
import { ArrowUp, Square } from "lucide-react";

interface ComposerProps {
  centered: boolean;
  familiarLevel: number;
  isStreaming: boolean;
  /** 当前节点支持运行中插话时，生成期间输入的文字可以发给正在跑的任务 */
  canSteer: boolean;
  onSend: (text: string) => void;
  onSteer: (text: string) => void;
  onCancel: () => void;
  onOpenCommandPalette: () => void;
}

export const Composer: React.FC<ComposerProps> = ({
  centered,
  familiarLevel,
  isStreaming,
  canSteer,
  onSend,
  onSteer,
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
    if (!trimmed) return;
    if (isStreaming) {
      if (!canSteer) return;
      onSteer(trimmed);
      setInput("");
      return;
    }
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
    }
  };

  // 渐进式占位文案：新手期零噪音，满 3 次对话后轻声提示高阶入口
  const placeholder =
    familiarLevel >= 3
      ? "发消息给 Hermes... (输入 / 或按 ⌘K 唤出命令)"
      : "发消息给 Hermes...";

  // 生成期间：能插话的节点保留输入，敲了字按钮就变成插话；不能插话的节点只给停止按钮
  const steerMode = isStreaming && canSteer;
  const showStop = isStreaming && !(steerMode && input.trim());
  const buttonTitle = showStop
    ? "停止生成 (Esc)"
    : steerMode
      ? "插话给正在运行的任务 (Enter)"
      : "发送 (Enter)";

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
            disabled={isStreaming && !canSteer}
            placeholder={steerMode ? "补充一句要求，Enter 插话给正在运行的任务..." : placeholder}
            className="flex-1 max-h-[180px] resize-none bg-transparent text-[14.5px] leading-6 text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus:outline-none selectable-text disabled:opacity-60"
          />

          {showStop ? (
            <button
              type="button"
              onClick={onCancel}
              title={buttonTitle}
              className="w-7 h-7 rounded-xl bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 flex items-center justify-center shrink-0 hover:opacity-90 transition-opacity"
            >
              <Square className="w-3 h-3 fill-current" />
            </button>
          ) : (
            <button
              type="button"
              onClick={submit}
              disabled={!input.trim()}
              title={buttonTitle}
              className={`w-7 h-7 rounded-xl text-white flex items-center justify-center shrink-0 disabled:opacity-20 transition-colors ${
                steerMode
                  ? "bg-amber-500 hover:bg-amber-600"
                  : "bg-zinc-900 dark:bg-zinc-100 dark:text-zinc-900 hover:opacity-90"
              }`}
            >
              <ArrowUp className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
