import React, { useState, useRef, useEffect, useMemo } from "react";
import { ArrowUp, FileText, Folder, Square, X, Zap } from "lucide-react";
import type {
  BotSummary,
  ComposerAttachment,
  MentionCandidate,
  SkillSummary,
} from "../types";
import { fileToAttachment, filesFromClipboard, isSvgFile } from "../lib/attachments";
import {
  SlashCommand,
  SkillToken,
  completeSkill,
  matchMentions,
  parseSlashCommand,
  skillHintOf,
  skillTokenBefore,
} from "../lib/composerInput";
import { SkillPopover } from "./SkillPopover";

// 一次最多带这么多张图，再多模型也看不过来
const MAX_IMAGES = 6;

export interface ComposerProps {
  centered: boolean;
  draftKey: string;
  copyDraft: React.MutableRefObject<(target: string, fallback: string) => void>;
  readOnly?: boolean;
  isStreaming: boolean;
  /** 这会儿发不出去（比如正在读服务端会话的历史）。输入框照常可以打字，只是先不发送 */
  sendBlocked?: boolean;
  /** 当前节点支持运行中插话时，生成期间输入的文字可以发给正在跑的任务 */
  canSteer: boolean;
  /** 服务端已安装的技能，敲 @ 时用来补全 */
  skills: SkillSummary[];
  /** 当前节点上的专家分身。至少两个时敲 @ 才会把它们列进补全；不给就和以前一样只有技能 */
  bots?: BotSummary[];
  /** 当前对话发给哪个专家分身。它自己不出现在补全里 */
  activeBotId?: string;
  /** 当前对话是不是分身的永久主对话：在这里 /new 和 /reset 改发 /compact，不换会话 */
  isCanonicalBotChat?: boolean;
  /** 当前对话的工作目录。没设置时界面上一片不留 */
  workingDir: string | null;
  /** 当前对话覆盖的模型。没覆盖时界面上一片不留 */
  modelOverride: { id: string; label: string } | null;
  onSend: (
    text: string,
    attachments: ComposerAttachment[],
    skillHint: string | null,
    accepted?: () => void
  ) => void;
  onSteer: (text: string) => Promise<boolean>;
  onCancel: () => void;
  onNotify: (text: string) => void;
  onOpenCommandPalette: (query: string) => void;
  onOpenJobsSheet: () => void;
  onOpenBotsSheet?: () => void;
  onOpenRoundtable?: () => void;
  /** 普通对话里的 /new：开一段新对话 */
  onNewChat?: () => void;
  onForkCurrentThread: () => void;
  onSetWorkingDir: (dir: string | null) => void;
  onSetModelOverride: (id: string | null) => void;
}

/** 工作目录胶囊上只显示最后一级目录名 */
function dirLabel(dir: string): string {
  const parts = dir.replace(/[\\/]+$/, "").split(/[\\/]/);
  return parts[parts.length - 1] || dir;
}

export const Composer: React.FC<ComposerProps> = ({
  centered,
  draftKey,
  copyDraft,
  readOnly,
  isStreaming,
  sendBlocked = false,
  canSteer,
  skills,
  bots = [],
  activeBotId = "default",
  isCanonicalBotChat = false,
  workingDir,
  modelOverride,
  onSend,
  onSteer,
  onCancel,
  onNotify,
  onOpenCommandPalette,
  onOpenJobsSheet,
  onOpenBotsSheet,
  onOpenRoundtable,
  onNewChat,
  onForkCurrentThread,
  onSetWorkingDir,
  onSetModelOverride,
}) => {
  // 一个 Composer，按节点、分身和对话分别保留草稿。文件异步读完也回到原草稿。
  type Draft = { input: string; attachments: ComposerAttachment[] };
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const draft = drafts[draftKey] ?? { input: "", attachments: [] };
  const { input, attachments } = draft;
  React.useLayoutEffect(() => {
    copyDraft.current = (target, fallback) => setDrafts(prev => ({
      ...prev, [target]: { input: prev[draftKey]?.input || fallback, attachments: [] },
    }));
  }, [copyDraft, draftKey]);
  const update = (change: (d: Draft) => Draft) => setDrafts(prev => ({
    ...prev, [draftKey]: change(prev[draftKey] ?? draft),
  }));
  const setInput = (value: string) => update(d => ({ ...d, input: value }));
  const setAttachments = (change: (a: ComposerAttachment[]) => ComposerAttachment[]) =>
    update(d => ({ ...d, attachments: change(d.attachments) }));
  const accepted = () => {
    update(d => ({
      input: d.input === input ? "" : d.input,
      attachments: d.attachments.filter(a => !attachments.includes(a)),
    }));
  };
  const [dragOver, setDragOver] = useState(false);
  // 光标前那个还没写完的 @，以及浮层里高亮的是第几项
  const [mention, setMention] = useState<{
    token: SkillToken;
    index: number;
  } | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  // 光标位置。方向键挪光标不改内容、不触发 onChange，所以另外记一份
  const caretRef = useRef(0);
  const caretAfterRenderRef = useRef<number | null>(null);
  // 用户按 Esc 关掉过哪个 @ 的补全，在换到下一个 @ 之前不再弹
  const dismissedTokenRef = useRef<number | null>(null);

  React.useLayoutEffect(() => { setMention(null); dismissedTokenRef.current = null; }, [draftKey]);

  const skillToken = mention?.token ?? null;
  const skillIndex = mention?.index ?? 0;
  const matchedMentions = useMemo(
    () => (skillToken ? matchMentions(bots, activeBotId, skills, skillToken.query) : []),
    [skillToken, skills, bots, activeBotId]
  );
  const popoverOpen = matchedMentions.length > 0;

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [input, attachments.length]);

  useEffect(() => {
    textareaRef.current?.focus();
  }, [centered]);

  // 补全选中之后把光标放到技能名后面
  useEffect(() => {
    const caret = caretAfterRenderRef.current;
    if (caret === null) return;
    caretAfterRenderRef.current = null;
    caretRef.current = caret;
    textareaRef.current?.setSelectionRange(caret, caret);
  }, [input]);

  const trackSkillToken = (text: string, caret: number) => {
    const token = skillTokenBefore(text, caret);
    // 光标已经离开那个 @ 了，下次再敲 @ 重新弹
    if (!token) dismissedTokenRef.current = null;
    const next =
      !token || token.start === dismissedTokenRef.current
        ? null
        : { token, index: 0 };
    // 还是同一个 @ 就保持原状，不然松开方向键时高亮会被重置
    setMention((prev) =>
      prev &&
      next &&
      prev.token.start === next.token.start &&
      prev.token.query === next.token.query
        ? prev
        : next
    );
  };

  const handleChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const el = e.currentTarget;
    const caret = el.selectionStart ?? el.value.length;
    caretRef.current = caret;
    setInput(el.value);
    trackSkillToken(el.value, caret);
  };

  const syncCaret = (e: React.SyntheticEvent<HTMLTextAreaElement>) => {
    const el = e.currentTarget;
    caretRef.current = el.selectionStart ?? el.value.length;
    trackSkillToken(el.value, caretRef.current);
  };

  const applyMention = (candidate: MentionCandidate) => {
    const next = completeSkill(input, caretRef.current, candidate.name);
    dismissedTokenRef.current = null;
    caretAfterRenderRef.current = next.caret;
    setInput(next.text);
    setMention(null);
    textareaRef.current?.focus();
  };

  const addFiles = async (files: File[]) => {
    let images = attachments.filter((item) => item.kind === "image").length;
    for (const file of files) {
      // SVG 按文本带，不占图片的名额
      if (
        !isSvgFile(file) &&
        file.type.startsWith("image/") &&
        images >= MAX_IMAGES
      ) {
        onNotify(`一次最多带 ${MAX_IMAGES} 张图片，多出来的没有带上：${file.name}`);
        continue;
      }
      const { attachment, skipped } = await fileToAttachment(file);
      if (attachment) {
        if (attachment.kind === "image") images += 1;
        setAttachments((prev) => [...prev, attachment]);
      } else if (skipped) {
        onNotify(skipped);
      }
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const files = filesFromClipboard(e.clipboardData);
    if (files.length === 0) return;
    e.preventDefault();
    void addFiles(files);
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    // 拖进来的是一段文字时不用管，输入框自己会接住
    if (e.dataTransfer.files.length === 0) return;
    e.preventDefault();
    setDragOver(false);
    void addFiles(Array.from(e.dataTransfer.files));
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (!Array.from(e.dataTransfer.types).includes("Files")) return;
    e.preventDefault();
    setDragOver(true);
  };

  const handleDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    // 在输入框内部的子元素之间移动也会触发 dragleave，只有真正离开才算
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setDragOver(false);
    }
  };

  const runCommand = (command: SlashCommand) => {
    switch (command.kind) {
      case "palette":
        onOpenCommandPalette("");
        break;
      case "jobs":
        onOpenJobsSheet();
        break;
      case "bots":
        onOpenBotsSheet?.();
        break;
      case "group":
        onOpenRoundtable?.();
        break;
      case "new-or-reset":
        // 铁律 18：分身的永久 Bot Chat 不能换会话。在这里 /new 和 /reset 改发 /compact，
        // 压缩上下文，长期合作记忆保留
        if (isCanonicalBotChat) {
          onSend("/compact", [], null);
          onNotify("已在永久 Bot Chat 中转为 /compact 压缩上下文，长期合作记忆保留");
        } else {
          onNewChat?.();
        }
        break;
      case "model":
        onOpenCommandPalette("模型");
        break;
      case "cwd":
        onSetWorkingDir(command.path);
        break;
      case "clear-cwd":
        onSetWorkingDir(null);
        break;
      case "fork":
        onForkCurrentThread();
        break;
    }
  };

  const submit = () => {
    if (readOnly || sendBlocked) return;
    const trimmed = input.trim();
    const command = trimmed ? parseSlashCommand(trimmed) : null;
    if (command) {
      runCommand(command);
      setInput("");
      setMention(null);
      return;
    }
    if (!trimmed) {
      // 只有附件、没写文字也可以直接发
      if (!isStreaming && attachments.length > 0) {
        onSend("看一下这些内容", attachments, null, accepted);
      }
      return;
    }
    if (isStreaming) {
      if (attachments.length) { onNotify("插话仅支持文字，附件已留在草稿中"); return; }
      if (canSteer) {
        setInput("");
        void onSteer(trimmed).then(ok => {
          if (!ok) update(d => ({ ...d, input: d.input ? input + "\n" + d.input : input }));
        });
        setMention(null);
      } else {
        onNotify("当前节点不支持运行中插话，等这一轮结束后再发送");
      }
      return;
    }
    onSend(trimmed, attachments, skillHintOf(trimmed, skills), accepted);
    setMention(null);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // 铁律：拦截 macOS 中文输入法候选词上屏回车
    if (e.nativeEvent.isComposing || e.keyCode === 229) {
      return;
    }

    if (popoverOpen) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const step = e.key === "ArrowDown" ? 1 : -1;
        setMention((prev) =>
          prev
            ? {
                ...prev,
                index: (prev.index + step + matchedMentions.length) % matchedMentions.length,
              }
            : prev
        );
        return;
      }
      // Enter / Tab 选中；Shift+Enter 照常换行
      if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
        e.preventDefault();
        applyMention(matchedMentions[Math.min(skillIndex, matchedMentions.length - 1)]);
        return;
      }
      if (e.key === "Escape") {
        // 只关补全浮层，不冒泡到全局的"停止生成"
        e.preventDefault();
        e.stopPropagation();
        dismissedTokenRef.current = skillToken?.start ?? null;
        setMention(null);
        return;
      }
    }

    // 空输入框按 "/" 直接唤出命令面板
    if (input.length === 0 && e.key === "/" && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      onOpenCommandPalette("");
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  };

  // 生成期间：能插话的节点保留输入，敲了字按钮就变成插话；不能插话的节点只给停止按钮
  const steerMode = isStreaming && canSteer;
  const showStop = isStreaming && !(steerMode && input.trim());
  const canSubmit = input.trim().length > 0 || attachments.length > 0;
  const buttonTitle = showStop
    ? "停止生成 (Esc)"
    : steerMode
      ? "插话给正在运行的任务 (Enter)"
      : "发送 (Enter)";

  return (
    <div className={centered ? "w-full max-w-xl mx-auto px-6" : "shrink-0 px-6 pb-5 pt-1.5"}>
      <div className={centered ? "" : "max-w-2xl mx-auto"}>
        <div
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          className={`relative rounded-2xl border bg-white dark:bg-zinc-900/95 px-3.5 py-2.5 shadow-sm transition-colors ${
            dragOver
              ? "border-amber-400 dark:border-amber-500/70"
              : "border-black/[0.09] dark:border-white/[0.11] focus-within:border-zinc-400 dark:focus-within:border-zinc-600"
          }`}
        >
          {/* 附件栏：有附件才长出来，平时不占一个像素 */}
          {attachments.length > 0 && (
            <div className="flex flex-wrap items-end gap-2 pb-2.5">
              {attachments.map((item) => (
                <div key={item.id} className="relative">
                  {item.kind === "image" ? (
                    <img
                      src={item.dataUrl}
                      alt={item.name}
                      className="w-16 h-16 object-cover rounded-xl border border-black/[0.08] dark:border-white/[0.1]"
                    />
                  ) : (
                    <span className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-lg bg-black/[0.05] dark:bg-white/[0.08] text-[11.5px] font-mono text-zinc-600 dark:text-zinc-300 max-w-[14rem]">
                      <FileText className="w-3 h-3 shrink-0" />
                      <span className="truncate">{item.name}</span>
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      setAttachments((prev) => prev.filter((a) => a.id !== item.id))
                    }
                    title="移除"
                    className="absolute -top-1.5 -right-1.5 w-4 h-4 rounded-full bg-zinc-700 text-white dark:bg-zinc-200 dark:text-zinc-900 flex items-center justify-center shadow hover:bg-zinc-900 dark:hover:bg-white"
                  >
                    <X className="w-2.5 h-2.5" />
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="flex items-end gap-2">
            <textarea
              ref={textareaRef}
              rows={1}
              value={input}
              onChange={handleChange}
              onKeyDown={handleKeyDown}
              onKeyUp={syncCaret}
              onClick={syncCaret}
              onPaste={handlePaste}
              disabled={readOnly || (isStreaming && !canSteer)}
              placeholder={
                readOnly ? "只读会话" : steerMode
                  ? "补充一句要求，Enter 插话给正在运行的任务..."
                  : "发消息给 Hermes..."
              }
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
                disabled={!canSubmit || sendBlocked || readOnly}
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

          {/* 上下文微胶囊：只有本对话设了工作目录或覆盖了模型才出现，点 × 即恢复默认 */}
          {(workingDir || modelOverride) && (
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              {workingDir && (
                <span
                  title={`本对话的工作目录：${workingDir}`}
                  className="inline-flex items-center gap-1 pl-2 pr-1 py-0.5 rounded-full bg-black/[0.05] dark:bg-white/[0.08] text-[11px] text-zinc-600 dark:text-zinc-300 select-none"
                >
                  <Folder className="w-3 h-3 opacity-70 shrink-0" />
                  <span className="max-w-[12rem] truncate font-mono">{dirLabel(workingDir)}</span>
                  <button
                    type="button"
                    onClick={() => onSetWorkingDir(null)}
                    title="恢复默认工作目录"
                    className="p-0.5 rounded hover:bg-black/[0.08] dark:hover:bg-white/[0.12]"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              )}
              {modelOverride && (
                <span
                  title={`本对话的模型：${modelOverride.label}`}
                  className="inline-flex items-center gap-1 pl-2 pr-1 py-0.5 rounded-full bg-black/[0.05] dark:bg-white/[0.08] text-[11px] text-zinc-600 dark:text-zinc-300 select-none"
                >
                  <Zap className="w-3 h-3 opacity-70 shrink-0" />
                  <span className="max-w-[12rem] truncate font-mono">{modelOverride.label}</span>
                  <button
                    type="button"
                    onClick={() => onSetModelOverride(null)}
                    title="恢复节点默认模型"
                    className="p-0.5 rounded hover:bg-black/[0.08] dark:hover:bg-white/[0.12]"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              )}
            </div>
          )}

          <SkillPopover
            candidates={matchedMentions}
            selectedIndex={skillIndex}
            onSelect={applyMention}
          />
        </div>
      </div>
    </div>
  );
};
