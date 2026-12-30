import { SlashPopover } from "./SlashPopover";
import { useSlashMenu } from "../hooks/useSlashMenu";
import type { SlashCatalogItem, SlashThemeState } from "../lib/slashCatalog";
import { PastedSnippetModal } from "./PastedSnippetModal";
import { evaluatePlainTextPaste, formatByteSize, makeSnippet } from "../lib/pastedSnippets";
import { ContextPressurePill } from "./ContextPressurePill";
import type { ContextPressureState } from "../lib/contextPressure";
import { useI18n } from "../lib/i18n";
import type { SendKeyMode, ThemeCommandMode } from "../lib/preferences";
import { ComputeCapsule } from "./ComputeCapsule";
import { parseEffortAlias, formatEffortLabel, type EffectiveCompute } from "../lib/computeLens";
import React, { useState, useRef, useEffect, useMemo } from "react";
import { ClipboardList, ShieldCheck, ArrowUp, FileText, Folder, Square, X } from "lucide-react";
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
  matchMentions,
  parseSlashCommand,
  skillHintOf,
} from "../lib/composerInput";
import type { ComposerDraft } from "../lib/drafts";
import { invoke } from "@tauri-apps/api/core";
import type { WorkspacePathCandidate } from "../types";
import { completeMentionToken, isSecretRelativePath, mentionTokenBeforeCaret, mergeMentions, type WorkspaceScope } from "../lib/contextRefs";
import { SkillPopover } from "./SkillPopover";

// 一次最多带这么多张图，再多模型也看不过来
const MAX_IMAGES = 6;

export interface ComposerProps {
  centered: boolean;
  submittingPhase?: "preparing" | "sending" | null;
  isGateway?: boolean;
  pressure?: ContextPressureState | null;
  draftKey: string;
  draft: ComposerDraft;
  onDraftChange: (change: (draft: ComposerDraft) => ComposerDraft) => void;
  visible: boolean;
  readOnly?: boolean;
  sessionGrantedTools?: string[];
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
  /** 当前对话是否为多专家圆桌讨论（仅共享文本，挂图时前置提示移除图片） */
  isRoundtable?: boolean;
  /** 当前对话的工作目录。没设置时界面上一片不留 */
  workingDir: string | null;
  workspace?: WorkspaceScope;
  /** 当前对话覆盖的模型。没覆盖时界面上一片不留 */
  compute: EffectiveCompute;
  onSend: (
    text: string,
    attachments: ComposerAttachment[],
    skillHint: string | null,
    fromDraft?: boolean,
    rewrite?: undefined,
    implicitKind?: import("../lib/structuredFeedback").ImplicitPromptKind,
  ) => void;
  onSteer: (text: string) => Promise<void>;
  onCancel: () => void;
  onNotify: (text: string) => void;
  sendKeyMode?: SendKeyMode;
  themeState?: SlashThemeState;
  onOpenProviders?: () => void;
  onOpenSettings?: () => void;
  onCycleTheme?: (mode?: ThemeCommandMode) => void;
  onOpenCommandPalette: (query: string) => void;
  onOpenSkills: (entry: import("../lib/skills").SkillEntry) => void;
  focusVersion: number;
  onOpenMemory: () => void;
  onOpenRoutines: () => void;
  onOpenIdentity?: () => void;
  onOpenRoundtable?: () => void;
  /** 普通对话里的 /new：开一段新对话 */
  onNewChat?: () => void;
  onOpenContext?: () => void;
  onExport?: () => void;
  onRollback: () => void;
  onEditLastTurn?: () => boolean;
  onForkCurrentThread: () => void;
  onSetWorkingDir: (dir: string | null) => void;
  onOpenCompute: (query: string) => void;
  onChangeEffort: (level: string | null) => void;
  onClearCompute: () => void;
}

/** 工作目录胶囊上只显示最后一级目录名 */
function dirLabel(dir: string): string {
  const parts = dir.replace(/[\\/]+$/, "").split(/[\\/]/);
  return parts[parts.length - 1] || dir;
}

export const Composer: React.FC<ComposerProps> = ({
  centered, submittingPhase = null, pressure, isGateway = false,
  draftKey,
  draft,
  onDraftChange: update,
  visible,
  readOnly, sessionGrantedTools = [],
  isStreaming,
  sendBlocked = false,
  canSteer,
  skills,
  bots = [],
  activeBotId = "default",
  isCanonicalBotChat = false,
  isRoundtable = false,
  workingDir, workspace,
  compute,
  onSend,
  onSteer,
  onCancel,
  onNotify,
  onOpenCommandPalette, sendKeyMode = "enter", themeState, onOpenProviders, onOpenSettings, onCycleTheme,
  focusVersion, onOpenSkills, onOpenRoutines, onOpenMemory,
  onOpenIdentity,
  onOpenRoundtable,
  onNewChat,
  onExport, onOpenContext, onRollback, onEditLastTurn, onForkCurrentThread,
  onSetWorkingDir,
  onOpenCompute, onChangeEffort, onClearCompute,
}) => {
  const { t } = useI18n();
  // update 由父组件绑定到本次渲染的槽位，异步读文件及插话失败也写回原槽。
  const { text: input, attachments } = draft;
  const setInput = (text: string) => update(d => ({ ...d, text, textVersion: (d.textVersion ?? 0) + 1 }));
  const setAttachments = (change: (a: ComposerAttachment[]) => ComposerAttachment[]) =>
    update(d => ({ ...d, attachments: change(d.attachments) }));
  const [dragOver, setDragOver] = useState(false);
  // 光标前那个还没写完的 @，以及浮层里高亮的是第几项
  const [mention, setMention] = useState<{
    token: SkillToken;
    index: number;
  } | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const centeredTopRef = useRef<number | null>(null);
  const wasCenteredRef = useRef(centered);
  // 光标位置。方向键挪光标不改内容、不触发 onChange，所以另外记一份
  const caretRef = useRef(0);
  const caretAfterRenderRef = useRef<number | null>(null);
  // 用户按 Esc 关掉过哪个 @ 的补全，在换到下一个 @ 之前不再弹
  const dismissedTokenRef = useRef<number | null>(null);

  React.useLayoutEffect(() => {
    const el = cardRef.current;
    if (centered) {
      centeredTopRef.current = el ? el.getBoundingClientRect().top : null;
      wasCenteredRef.current = true;
      return;
    }
    if (wasCenteredRef.current && el && centeredTopRef.current != null) {
      const reduceMotion =
        typeof window !== "undefined" &&
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (!reduceMotion && typeof el.animate === "function") {
        const dy = centeredTopRef.current - el.getBoundingClientRect().top;
        if (Math.abs(dy) > 12) {
          el.animate(
            [
              { transform: `translate3d(0, ${dy}px, 0)` },
              { transform: "translate3d(0, 0, 0)" },
            ],
            { duration: 220, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }
          );
        }
      }
    }
    wasCenteredRef.current = false;
    centeredTopRef.current = null;
  }, [centered]);

  React.useLayoutEffect(() => {
    setMention(null);
    setDragOver(false);
    dismissedTokenRef.current = null;
    caretAfterRenderRef.current = null;
    caretRef.current = input.length;
    textareaRef.current?.setSelectionRange(input.length, input.length);
    if (visible) textareaRef.current?.focus();
  }, [draftKey, visible, focusVersion]);

  const skillToken = mention?.token ?? null;
  const skillIndex = mention?.index ?? 0;
  const query = skillToken?.query;
  const lookup = visible && !isStreaming && workspace && query != null && (!query || !isSecretRelativePath(query))
    ? JSON.stringify({ ...workspace, query }) : null;
  const [completion, setCompletion] = useState<{ key: string; paths: WorkspacePathCandidate[]; error?: string }>();
  useEffect(() => {
    setCompletion(undefined);
    if (!lookup) return;
    let stale = false;
    const timer = setTimeout(() => {
      invoke<WorkspacePathCandidate[]>("complete_workspace_path", JSON.parse(lookup)).then(
        paths => { if (!stale) setCompletion({ key: lookup, paths }); },
        () => { if (!stale) setCompletion({ key: lookup, paths: [], error: workspace?.sshTarget ? t("composer.remotePaths") : t("composer.localPaths") }); }
      );
    }, 80);
    return () => { stale = true; clearTimeout(timer); };
  }, [lookup, draftKey, t]);
  const matchedMentions = useMemo(() => {
    if (query == null) return [];
    const primary = matchMentions(bots, activeBotId, skills, query, 9, t);
    if (!lookup || (completion?.key === lookup && completion.error)) return primary;
    const known = new Set([...bots.map(b => b.id), ...skills.map(s => s.name)].map(n => n.toLowerCase()));
    return mergeMentions(primary, query, completion?.key === lookup ? completion.paths : [], known, t);
  }, [query, skills, bots, activeBotId, completion, lookup, t]);
  const popoverOpen = matchedMentions.length > 0;
  const slash = useSlashMenu(input, visible && !isStreaming && !readOnly && !skillToken,
    draftKey, isGateway, bots.length, isCanonicalBotChat, skills, themeState);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [input, attachments.length, draftKey, visible, centered]);

  // 补全选中之后把光标放到技能名后面
  useEffect(() => {
    const caret = caretAfterRenderRef.current;
    if (caret === null) return;
    caretAfterRenderRef.current = null;
    caretRef.current = caret;
    textareaRef.current?.setSelectionRange(caret, caret);
  }, [input]);

  const trackSkillToken = (text: string, caret: number) => {
    const token = mentionTokenBeforeCaret(text, caret);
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
    slash.sync(el);
    const caret = el.selectionStart ?? el.value.length;
    caretRef.current = caret;
    setInput(el.value);
    trackSkillToken(el.value, caret);
  };

  const syncCaret = (e: React.SyntheticEvent<HTMLTextAreaElement>) => {
    const el = e.currentTarget;
    slash.sync(el);
    caretRef.current = el.selectionStart ?? el.value.length;
    trackSkillToken(el.value, caretRef.current);
  };

  const applyMention = (candidate: MentionCandidate) => {
    const next = completeMentionToken(input, caretRef.current, candidate.name, candidate.isDir);
    dismissedTokenRef.current = null;
    caretAfterRenderRef.current = next.caret;
    setInput(next.text);
    if (candidate.isDir) trackSkillToken(next.text, next.caret);
    else setMention(null);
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
        onNotify(t("composer.imageLimit", { limit: MAX_IMAGES, name: file.name }));
        continue;
      }
      const { attachment, skipped } = await fileToAttachment(file, t);
      if (attachment) {
        if (attachment.kind === "image") images += 1;
        setAttachments((prev) => [...prev, attachment]);
      } else if (skipped) {
        onNotify(skipped);
      }
    }
  };

  const directPaste = useRef(false);
  const pasteGesture = useRef(0);
  const [editing, setEditing] = useState<string>();
  React.useLayoutEffect(() => { setEditing(undefined); ++pasteGesture.current; directPaste.current = false; }, [draftKey]);
  const card = attachments.find(a => a.id === editing && a.kind === "pasted");

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const files = filesFromClipboard(e.clipboardData);
    ++pasteGesture.current;
    const direct = directPaste.current;
    directPaste.current = false;
    if (files.length === 0) {
      const result = evaluatePlainTextPaste(e.clipboardData.getData("text/plain"),
        attachments.filter(a => a.kind === "pasted").length, direct);
      if (result.kind === "inline") return;
      e.preventDefault();
      if (result.kind === "blocked") onNotify(t(result.reason));
      else setAttachments(prev => [...prev, result.attachment]);
      return;
    }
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
      case "plan-toggle":
      case "plan-off":
        update(d => ({ ...d, planMode: command.kind === "plan-toggle" && !d.planMode }));
        break;
      case "providers":
        onOpenProviders?.();
        break;
      case "settings":
        onOpenSettings?.();
        break;
      case "theme":
        onCycleTheme?.(command.mode);
        break;
      case "palette":
        onOpenCommandPalette("");
        break;
      case "skills":
        onOpenSkills({installTarget: command.installTarget});
        break;
      case "learn-sheet":
        onOpenSkills({learn:true});
        break;
      case "memory":
        onOpenMemory();
        break;
      case "jobs":
        onOpenRoutines();
        break;
      case "bots":
        onOpenIdentity?.();
        break;
      case "group":
        onOpenRoundtable?.();
        break;
      case "new-or-reset":
        // 铁律 18：分身的永久 Bot Chat 不能换会话。在这里 /new 和 /reset 改发 /compact，
        // 压缩上下文，长期合作记忆保留
        if (isCanonicalBotChat) {
          onSend("/compact", [], null, true);
        } else {
          onNewChat?.();
        }
        break;
      case "compute":
        onOpenCompute(command.query);
        break;
      case "effort": {
        const parsed = parseEffortAlias(command.rawLevel);
        if (!compute.supportsReasoning) onNotify(t("composer.noReasoning"));
        else if (!parsed.valid || (parsed.effort && !compute.availableEfforts.includes(parsed.effort))) {
          onNotify(t("composer.invalidEffort", { levels: ["default", ...compute.availableEfforts].join(" / ") }));
        } else {
          onChangeEffort(parsed.effort);
          onNotify(t("palette.effortItem", { level: formatEffortLabel(parsed.effort, t) }));
        }
        break;
      }
      case "cwd":
        onSetWorkingDir(command.path);
        break;
      case "clear-cwd":
        onSetWorkingDir(null);
        break;
      case "context":
        onOpenContext?.();
        break;
      case "export":
        onExport?.();
        break;
      case "rollback":
        onRollback();
        break;
      case "fork":
        onForkCurrentThread();
        break;
    }
  };

  const feedback = !!(draft.planAnnotations?.length || draft.quotes?.length);
  const submit = (selected?: string) => {
    if (centered && cardRef.current) {
      centeredTopRef.current = cardRef.current.getBoundingClientRect().top;
    }
    const trimmed = (selected ?? input).trim();
    const command = trimmed ? parseSlashCommand(trimmed) : null;
    if (readOnly || (sendBlocked && command?.kind !== "theme" && command?.kind !== "settings")) return;
    if (/^\/compact\s/i.test(trimmed)) {
      onNotify(t("composer.compactOnly"));
      return;
    }
    if (trimmed.toLowerCase() === "/compact") {
      onSend("/compact", [], null, true);
      return;
    }
    if (command) {
      runCommand(command);
      if (command.kind !== "new-or-reset" || !isCanonicalBotChat) setInput("");
      setMention(null);
      return;
    }
    if (feedback && isStreaming) { onNotify(t("note.wait")); return; }
    if (!trimmed && feedback) {
      const kind = draft.planAnnotations?.length ? "note" : "quote";
      onSend(t(`${kind}.prompt`), attachments, null, true, undefined, kind);
      return;
    }
    if (!trimmed) {
      // 只有附件、没写文字也可以直接发
      if (!isStreaming && attachments.length > 0) {
        onSend(t("paste.prompt"), attachments, null, true, undefined, "paste");
      }
      return;
    }
    if (isStreaming) {
      if (attachments.length) { onNotify(t("composer.textOnly")); return; }
      if (canSteer) {
        void onSteer(input);
        setMention(null);
      } else {
        onNotify(t("composer.noSteer"));
      }
      return;
    }
    onSend(trimmed.startsWith("/") ? input : trimmed, attachments, skillHintOf(trimmed, skills), true);
    setMention(null);
  };

  const selectSlash = (item: SlashCatalogItem) => {
    if (item.disabledReason) { onNotify(item.disabledReason); return; }
    if (item.argPlaceholder || item.completeOnly) {
      const next = item.command + " ";
      caretAfterRenderRef.current = next.length;
      setInput(next);
      slash.openFor(next);
      textareaRef.current?.focus();
      return;
    }
    slash.close();
    submit(item.command);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    directPaste.current = e.shiftKey && (e.metaKey || e.ctrlKey) && (e.code === "KeyV" || e.key.toLowerCase() === "v");
    if (directPaste.current && navigator.clipboard?.readText && e.nativeEvent.isTrusted) {
      // Some macOS webviews deliver this shortcut without a paste event. Let
      // a native paste win, and never insert a late read into a different slot.
      const gesture = ++pasteGesture.current;
      const field = e.currentTarget;
      const { selectionStart, selectionEnd } = field;
      void navigator.clipboard.readText().then(text => {
        if (!text || gesture !== pasteGesture.current || field !== document.activeElement ||
            field.value !== input || field.selectionStart !== selectionStart || field.selectionEnd !== selectionEnd) return;
        const result = evaluatePlainTextPaste(text, 0, true);
        if (result.kind === "blocked") { onNotify(t(result.reason)); return; }
        caretAfterRenderRef.current = selectionStart + text.length;
        setInput(input.slice(0, selectionStart) + text + input.slice(selectionEnd));
      }).catch(() => { /* Clipboard permission declined. Native paste remains available. */ });
    }
    // 铁律：拦截 macOS 中文输入法候选词上屏回车
    if (slash.composing || e.nativeEvent.isComposing || e.keyCode === 229) {
      return;
    }

    const enter = !e.shiftKey && (sendKeyMode === "enter" || e.metaKey || e.ctrlKey);
    if (slash.handle(e, enter, selectSlash)) return;

    if (popoverOpen || (skillToken && e.key === "Escape")) {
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

    if (e.key === "ArrowUp" && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey &&
        visible && input === "" && attachments.length === 0 && !feedback &&
        !popoverOpen && !slash.items.length && !isStreaming && !readOnly && !sendBlocked &&
        !document.querySelector("dialog[open]") && onEditLastTurn?.()) {
      e.preventDefault();
      return;
    }

    if (e.key === "Enter" && enter) {
      e.preventDefault();
      submit();
    }
  };

  // 生成期间：能插话的节点保留输入，敲了字按钮就变成插话；不能插话的节点只给停止按钮
  const steerMode = isStreaming && canSteer;
  const showStop = isStreaming && !(steerMode && input.trim());
  const canSubmit = feedback || input.trim().length > 0 || attachments.length > 0;
  const buttonTitle = showStop
    ? t("composer.stop")
    : steerMode
      ? t("composer.steer", { key: sendKeyMode === "enter" ? "Enter" : "⌘↵" })
      : t(sendKeyMode === "enter" ? "composer.send.hint.enter" : "composer.send.hint.modEnter");

  return (
    <div className={centered ? "w-full max-w-xl mx-auto px-6" : "shrink-0 px-6 pb-5 pt-1.5"}>
      <div className={centered ? "" : "max-w-2xl mx-auto"}>
        <div
          ref={cardRef}
          data-composer-card
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          className={`relative rounded-2xl border bg-white dark:bg-zinc-900/95 px-3.5 py-2.5 shadow-sm transition-colors ${
            dragOver
              ? "border-amber-400 dark:border-amber-500/70"
              : "border-black/[0.09] dark:border-white/[0.11] has-[textarea:focus]:border-zinc-400 dark:has-[textarea:focus]:border-zinc-600"
          }`}
        >
          {card && <PastedSnippetModal initial={card.textContent ?? ""} onClose={() => setEditing(undefined)}
            onSave={(value, expand) => {
              if (expand) {
                const pos = textareaRef.current?.selectionStart ?? input.length;
                caretAfterRenderRef.current = pos + value.length;
                setInput(input.slice(0, pos) + value + input.slice(pos));
                setAttachments(prev => prev.filter(a => a.id !== card.id));
              } else setAttachments(prev => prev.map(a => a.id === card.id ? makeSnippet(value, a.id) : a));
              setEditing(undefined);
            }}/>}
          {!!draft.quotes?.length && <div className="flex flex-wrap gap-1.5 pb-2">
            {draft.quotes.map(q => <button key={q.id} data-draft-quote title={t("composer.remove") + " · " + q.text}
              className="inline-flex items-center gap-1 max-w-[16rem] rounded-lg bg-sky-500/10 px-2 py-1 text-xs text-sky-800 dark:text-sky-200"
              onClick={() => update(d => ({ ...d, quotes: d.quotes?.filter(other => other.id !== q.id) }))}>
              <span className="truncate">❝ {q.text}</span><X size={12} className="shrink-0"/>
            </button>)}
          </div>}
          {!!draft.planAnnotations?.length && <div data-review-summary className="mb-2 p-2 rounded-xl bg-amber-500/10 text-xs text-amber-800 dark:text-amber-200">
            <div className="flex justify-between font-medium mb-1">
              {t("note.pending", { n: draft.planAnnotations.length })}
              <button onClick={() => update(d => ({ ...d, planAnnotations: [] }))}>{t("note.clear")}</button>
            </div>
            <ol className="space-y-1 max-h-24 overflow-auto">
              {draft.planAnnotations.map(a => <li key={a.id} className="flex items-center gap-1">
                <span className="truncate max-w-[40%]" title={a.excerpt}>{a.excerpt}</span> →
                <span className="truncate flex-1" title={a.comment}>{a.comment}</span>
                <button title={t("composer.remove")} onClick={() => update(d => ({
                  ...d, planAnnotations: d.planAnnotations?.filter(other => other.id !== a.id),
                }))}><X size={12}/></button>
              </li>)}
            </ol>
          </div>}
          {/* 附件栏：有附件才长出来，平时不占一个像素 */}
          {isRoundtable && attachments.some((item) => item.kind === "image") && (
            <div role="status" data-roundtable-image-notice className="mb-2 flex items-center justify-between gap-2 rounded-xl bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-800 dark:text-amber-200">
              <span>{t("roundtable.imagesBlocked")}</span>
              <button
                type="button"
                className="shrink-0 underline font-medium"
                onClick={() => setAttachments((prev) => prev.filter((a) => a.kind !== "image"))}
              >
                {t("roundtable.removeImages")}
              </button>
            </div>
          )}
          {attachments.length > 0 && (
            <div className="flex flex-wrap items-end gap-2 pb-2.5">
              {attachments.map((item) => (
                <div key={item.id} className="relative">
                  {item.kind === "pasted" ? (
                    <button data-pasted onClick={() => setEditing(item.id)} className="text-left block rounded-xl bg-zinc-500/10 px-3 py-2 text-xs max-w-[15rem]">
                      <span className="block truncate"><b className="text-[10px]">PASTED</b> {item.name}</span>
                      <span className="opacity-70">{t("paste.lines", { n: item.lineCount! })} · {formatByteSize(item.byteLength!)}</span>
                    </button>
                  ) : item.kind === "image" ? (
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
                    title={t("composer.remove")}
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
              aria-controls={slash.items.length ? "slash-options" : undefined}
              aria-activedescendant={slash.items.length ? "slash-" + slash.index : undefined}
              onCompositionStart={() => slash.setComposing(true)}
              onCompositionEnd={e => { slash.setComposing(false); slash.sync(e.currentTarget); }}
              onSelect={e => slash.sync(e.currentTarget)}
              onChange={handleChange}
              onKeyDown={handleKeyDown}
              onKeyUp={e => { directPaste.current = false; syncCaret(e); }}
              onBlur={() => { slash.close(); ++pasteGesture.current; directPaste.current = false; }}
              onClick={syncCaret}
              onPaste={handlePaste}
              disabled={readOnly}
              placeholder={readOnly ? t("composer.placeholder.readOnly")
                : steerMode ? t(sendKeyMode === "enter" ? "composer.placeholder.steer" : "composer.modSteer")
                : activeBotId && activeBotId !== "default"
                  ? t("composer.placeholder.bot", { name: bots.find(b => b.id === activeBotId)?.name ?? activeBotId })
                  : t("composer.placeholder.default")}
              className="flex-1 max-h-[180px] resize-none bg-transparent chat-prose-scale text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus:outline-none selectable-text disabled:opacity-60"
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
                onClick={() => submit()}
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

          {/* Only active context, planning, submitting status or approval history adds a row. */}
          {(submittingPhase || workingDir || compute?.hasSessionOverride || pressure || draft.planMode || sessionGrantedTools.length > 0) && (
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              {submittingPhase && (
                <span
                  role="status"
                  data-submitting-phase={submittingPhase}
                  className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-amber-500/10 text-[11px] text-amber-800 dark:text-amber-200 select-none"
                >
                  <span className="editor-dot shrink-0" />
                  <span>{t(submittingPhase === "preparing" ? "message.preparing" : "message.sending")}</span>
                </span>
              )}
              {workingDir && (
                <span
                  title={t("composer.cwd", { dir:workingDir })}
                  className="inline-flex items-center gap-1 pl-2 pr-1 py-0.5 rounded-full bg-black/[0.05] dark:bg-white/[0.08] text-[11px] text-zinc-600 dark:text-zinc-300 select-none"
                >
                  <Folder className="w-3 h-3 opacity-70 shrink-0" />
                  <span className="max-w-[12rem] truncate font-mono">{dirLabel(workingDir)}</span>
                  <button
                    type="button"
                    onClick={() => onSetWorkingDir(null)}
                    title={t("composer.reset")}
                    className="p-0.5 rounded hover:bg-black/[0.08] dark:hover:bg-white/[0.12]"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              )}
              {compute && <ComputeCapsule compute={compute} onOpen={() => onOpenCompute("")}
                onChangeEffort={onChangeEffort} onClear={onClearCompute}/>}
              {draft.planMode && <button type="button" data-plan-mode title={t("plan.hint")}
                onClick={() => update(d => ({ ...d, planMode: false }))}
                className="inline-flex items-center gap-1 rounded-full bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 px-2 py-1 text-[11px]">
                <ClipboardList size={12}/>{t("plan.label")}<X size={11}/>
              </button>}
              {sessionGrantedTools.length > 0 && <details key={draftKey} data-session-grants
                className="max-w-full rounded-xl bg-black/5 px-2 py-1 text-[11px] text-zinc-600 dark:bg-white/10 dark:text-zinc-300">
                <summary className="flex cursor-pointer items-center gap-1" title={t("grant.hint") + "\n" + sessionGrantedTools.join(", ")}>
                  <ShieldCheck size={12}/><span className="truncate">{t("grant.label")}: {sessionGrantedTools[0]}</span>
                  {sessionGrantedTools.length > 1 && <span>(+{sessionGrantedTools.length - 1})</span>}
                </summary>
                <p className="max-h-20 overflow-auto break-all">{t("grant.hint")} · {sessionGrantedTools.join(", ")}</p>
              </details>}
              {pressure && <ContextPressurePill pressure={pressure} onOpen={onOpenContext}/>}
            </div>
          )}

          {!!slash.items.length && <SlashPopover items={slash.items} selectedIndex={slash.index} onSelect={selectSlash}/>}
          <SkillPopover
            onOpenSkills={skillToken ? () => {
              dismissedTokenRef.current = skillToken.start;
              setMention(null);
              onOpenSkills({mentionCaret:caretRef.current});
            } : undefined}
            workspaceError={completion?.key === lookup ? completion.error : undefined}
            candidates={matchedMentions}
            selectedIndex={skillIndex}
            onSelect={applyMention}
          />
        </div>
      </div>
    </div>
  );
};
