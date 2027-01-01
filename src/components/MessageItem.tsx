import { MonitorHelp, isBlockedMonitor, type ProxyScope } from "./CronDiagnostics";
import { InspectableImage } from "./ImageLightboxModal";
import { isAnnotatablePlanMessage, type PlanAnnotationItem } from "../lib/structuredFeedback";
import { PlanAnnotationPopover } from "./PlanAnnotationPopover";
import { TurnVariants, type VariantActions } from "./TurnVariants";
import { useI18n } from "../lib/i18n";
import { localizeErrorMessage } from "../lib/apiErrors";
import type { ChildScope } from "../lib/subagents";
import { fileTurn } from "../lib/rollback";
import { validAnchor } from "../lib/additions";
import type { Addition } from "../types";
import React, { useState } from "react";
import {
  Sparkles, Check,
  Copy,
  AlertCircle,
  GitBranch,
  FastForward,
  FileText,
  Loader2,
} from "lucide-react";
import { ChatMessage, PendingApproval, PendingClarify } from "../types";
import { botAccentHex } from "../lib/bots";
import { WalkthroughCard } from "./WalkthroughCard";
import { extractWalkthroughDigest } from "../lib/agenticDigest";
import { ExecutionTrace } from "./ExecutionTrace";
import { splitStreamingMarkdownBlocks } from "../lib/streamingBlocks";
import { CompletedMarkdown, MarkdownRenderer } from "./MarkdownRenderer";
import { ApprovalBanner } from "./ApprovalBanner";
import { ClarifyBanner } from "./ClarifyBanner";
import { ArtifactBar, type ArtifactScope } from "./ArtifactBar";

export interface ReviewActions {
  annotations?: PlanAnnotationItem[];
  onAnnotate: (item: PlanAnnotationItem) => void;
}
interface MessageItemProps {
  proxyScope?: ProxyScope;
  review?: ReviewActions;
  artifactScope?: ArtifactScope | null;
  onResize?: () => void;
  autoExpandTrace?: boolean;
  childScope?: ChildScope | null;
  message: ChatMessage;
  variants?: VariantActions;
  index?: number;
  onDecideApproval?: (
    approval: PendingApproval,
    choice: "once" | "session" | "always" | "deny",
    include?: number[]
  ) => void;
  onRespondClarify?: (clarify: PendingClarify, answer: string) => void;
  onOpenContext?: () => void;
  onRollback?: (focusFilePath?: string) => void;
  onLearnFromMessage?: () => void;
  onForkFromHere?: (messageId: string) => void;
  onContinueIncomplete?: () => void;
}

export const MessageItem: React.FC<MessageItemProps> = React.memo(
  ({ message, proxyScope, review, variants, index, artifactScope, onResize, autoExpandTrace, childScope, onOpenContext, onRollback, onLearnFromMessage, onDecideApproval, onRespondClarify, onForkFromHere, onContinueIncomplete }) => {
    const { t, locale } = useI18n();
    const walkthrough = React.useMemo(() => extractWalkthroughDigest(message), [message]);
    const rollback = onRollback && fileTurn(message);
    const [copied, setCopied] = useState(false);

    const handleCopy = async () => {
      await navigator.clipboard.writeText(message.content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    };

    if (message.presentation === "notice") {
      const diagnostic = message.notificationCategory === "diagnostic";
      return <aside data-msg-id={message.id} data-message-id={message.id} data-notice={message.notificationCategory ?? "neutral"}
        className={"my-3 max-w-[92%] rounded-xl border px-4 py-3 text-[13px] " +
          (diagnostic ? "border-amber-500/25 bg-amber-500/[.06]" : "border-zinc-500/15 bg-zinc-500/[.04]")}>
        <header className="flex items-center gap-2 text-xs mb-1.5 text-zinc-600 dark:text-zinc-300">
          {diagnostic && <AlertCircle size={14} className="text-amber-600 dark:text-amber-400"/>}
          {t(message.producer === "cron" ? "cron.source" : "cron.system")}
          {message.notificationCategory && <span>· {t(diagnostic ? "cron.diagnostic" : "cron.result")}</span>}
          {!!message.createdAt && <time className="ml-auto tabular-nums">{new Date(message.createdAt).toLocaleString(locale)}</time>}
        </header>
        <div className="selectable-text whitespace-pre-wrap break-words">{message.content}</div>
        {diagnostic && message.producer === "cron" && isBlockedMonitor(message.content) &&
          <MonitorHelp scope={proxyScope}/>}
      </aside>;
    }

    if (message.role === "user") {
      return (
        <div data-msg-id={message.id} data-message-id={message.id} data-user-message={message.id} className="group flex flex-col items-end py-2.5 gap-1.5">
          {message.steer && <span className="text-xs text-zinc-600 dark:text-zinc-300">{t("message.steerTag")}</span>}
          {message.images && message.images.length > 0 && (
            <div className="flex flex-wrap justify-end gap-1.5 max-w-[80%]">
              {message.images.map((src, idx) => (
                <InspectableImage
                  key={idx}
                  src={src}
                  alt="attachment"
                  className="max-h-36 rounded-xl border border-black/[0.08] dark:border-white/[0.1] object-cover"
                />
              ))}
            </div>
          )}
          {message.attachedFiles && message.attachedFiles.length > 0 && (
            <div className="flex flex-wrap justify-end gap-1 max-w-[80%]">
              {message.attachedFiles.map((fname, idx) => (
                <span
                  key={idx}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-black/[0.05] dark:bg-white/[0.08] text-[11px] font-mono text-zinc-500 dark:text-zinc-400"
                >
                  <FileText className="w-3 h-3" />
                  {fname}
                </span>
              ))}
            </div>
          )}
          {!!message.feedback?.quotes && <span data-quoted-count className="text-xs text-zinc-500 dark:text-zinc-400">
            ↳ {t("quote.sent", { n: message.feedback.quotes })}</span>}
          {!!message.feedback?.annotations && <span data-annotated-count className="text-xs text-zinc-500 dark:text-zinc-400">
            ✎ {t("note.sent", { n: message.feedback.annotations })}</span>}
          {!!message.contextRefs?.length && (
            <div className="flex flex-wrap justify-end gap-1 max-w-[80%]">
              {message.contextRefs.map(label => <span key={label} className="rounded-md bg-zinc-500/10 px-2 py-0.5 text-[11px] font-mono text-zinc-600 dark:text-zinc-300 break-all">@{label}</span>)}
            </div>
          )}
          {message.pastedSnippets?.map(s => <details data-pasted key={s.id} className="max-w-[80%] px-3 py-2 text-xs bg-zinc-500/10 rounded-xl">
            <summary className="cursor-pointer flex gap-2"><b>PASTED</b><span className="truncate">{s.preview}</span>
              <span className="shrink-0">{t("paste.lines", { n: s.lineCount })}</span></summary>
            <pre className="whitespace-pre-wrap break-all selectable-text mt-2">{s.content}</pre>
            {s.truncated && <p>{t("paste.short")}</p>}
          </details>)}
          {(message.implicitPrompt || message.content) && (
            <div data-user-bubble className="max-w-[80%] px-4 py-2.5 rounded-2xl bg-zinc-900 text-zinc-50 dark:bg-zinc-100 dark:text-zinc-900 chat-prose-scale whitespace-pre-wrap break-words selectable-text">
              {message.implicitPrompt ? t(`${message.implicitPrompt}.prompt`) : message.content}
            </div>
          )}
          {variants && index != null && <TurnVariants actions={variants} index={index}/>}
        </div>
      );
    }

    const notes: Addition[] = message.additions ?? message.steeredNotes?.map((text, i) =>
      ({ id: "legacy-" + i, text, status: "accepted" as const })) ?? [];
    const inline: Addition[] = [], summary: Addition[] = [];
    for (const note of notes) (validAnchor(message.content, note) ? inline : summary).push(note);
    const renderNote = (note: Addition) => {
      const live = message.status === "streaming";
      const state = {
        pending: live ? t("message.steerPendingLive") : t("message.steerUnconfirmed"),
        accepted: live ? t("message.steerAcceptedLive") : "",
        failed: t("message.steerUnconfirmed"),
        undelivered: t("message.steerUndelivered"),
      }[note.status];
      return (
        <div key={note.id} data-addition={note.id} className="my-2 ml-auto max-w-[85%] w-fit rounded-xl bg-zinc-100 dark:bg-zinc-800 px-3 py-2 selectable-text">
          <p className="text-sm whitespace-pre-wrap break-words">{note.text}</p>
          {state && <p role="status" className="text-xs text-zinc-600 dark:text-zinc-300 mt-1 break-words">
            {state}{note.error && " · " + localizeErrorMessage(note.error, locale)}
          </p>}
        </div>
      );
    };
    const hasTrace =
      Boolean(childScope !== null && message.subagents?.length) ||
      Boolean(message.reasoning) ||
      Boolean(message.generatingTool) ||
      Boolean(message.toolCalls && message.toolCalls.length > 0);
    const hasPendingApproval = Boolean(message.pendingApproval && !message.pendingApproval.resolvedChoice);
    const hasPendingClarify = Boolean(message.pendingClarify && !message.pendingClarify.resolved);
    const blockedByUser = hasPendingApproval || hasPendingClarify;

    return (
      <div data-msg-id={message.id} data-message-id={message.id} className={message.status === "streaming" ? "group py-3 min-h-[32vh]" : "group py-3"}>
        {/* 圆桌讨论里的一条发言：先写明是哪位专家说的 */}
        {message.role === "assistant" && message.authorBotName && (
          <div className="flex items-center gap-1.5 mb-1 text-xs font-medium text-zinc-600 dark:text-zinc-300 select-none">
            <span
              className="w-2 h-2 rounded-full shrink-0"
              style={{ backgroundColor: botAccentHex(message.authorBotId) }}
            />
            <span>{message.authorBotName}</span>
            {message.authorBotId && (
              <span className="font-mono text-[10.5px] text-zinc-400">
                @{message.authorBotId}
              </span>
            )}
          </div>
        )}
        <ExecutionTrace defaultExpanded={autoExpandTrace}
          onOpenContext={onOpenContext}
          childScope={childScope}
          subagents={childScope === null ? undefined : message.subagents}
          thinkingHeadline={message.thinkingHeadline}
          thinkingStartedAtMs={message.thinkingStartedAtMs}
          thinkingSegmentStartMs={message.thinkingSegmentStartMs}
          thinkingDurationMs={message.thinkingDurationMs}
          isThinking={message.isThinking}
          generatingTool={message.generatingTool}
          blockedByUser={blockedByUser}
          reasoning={message.reasoning}
          toolCalls={message.toolCalls}
          steeredNotes={notes.filter(n => n.status === "accepted").map(n => n.text)}
          usage={message.usage}
          approval={message.pendingApproval}
          approvalHistory={message.approvalHistory}
          isStreaming={message.status === "streaming"}
        />

        {walkthrough && <WalkthroughCard digest={walkthrough} onRollback={onRollback}/>}
        {message.content || inline.length ? (
          <>
            <AnswerBody message={message} review={review} inline={inline} renderNote={renderNote}/>
            {message.status === "streaming" && Boolean(message.content) && !blockedByUser && (
              <div data-stream-alive aria-hidden="true" className="mt-1.5 flex items-center select-none">
                <span className="editor-dot" />
              </div>
            )}
          </>
        ) : message.status === "streaming" &&
          !hasTrace &&
          !blockedByUser ? (
          <div className="flex items-center gap-1.5 py-1 text-xs text-zinc-400">
            <span className="w-1.5 h-1.5 rounded-full bg-zinc-400 motion-safe:animate-pulse" />
          </div>
        ) : null}

        {message.status === "streaming" && Boolean(message.activities?.length) && (
          <p role="status" className="my-1 truncate text-xs text-teal-700 dark:text-teal-300">
            {message.activities?.map(a => {
              const subject = a.name === "skill_manage" ? "skill" : a.name;
              return <span key={a.name} className={a.failed ? "mr-3 text-amber-700 dark:text-amber-300" : "mr-3"}>
                {!a.failed && <Loader2 className="w-3 h-3 motion-safe:animate-spin inline-block mr-1.5 align-[-1px]" />}
                {t(`activity.${subject}${a.failed ? "Failed" : ""}`)}
              </span>;
            })}
          </p>
        )}
        {message.status === "streaming" && !message.activities?.length && !message.content && !blockedByUser && (
          <p role="status" className="text-xs text-zinc-600 dark:text-zinc-300">
            {message.queued
              ? t("message.queued")
              : message.thinkingStatus && (message.runId || message.responseId)
                ? message.thinkingStatus
                : message.runId || message.responseId
                  ? t("message.generating")
                  : t("message.sending")}
          </p>
        )}
        {summary.length > 0 && <section className="my-3 border-t border-black/10 dark:border-white/10 pt-2">
          <p className="text-xs text-right text-zinc-500">{t("message.steerSummary")}</p>
          {summary.map(renderNote)}
        </section>}

        {message.status === "cancelled" && <p className="text-xs text-zinc-600 dark:text-zinc-300">{t("message.cancelled")}</p>}
        {message.status === "incomplete" && onContinueIncomplete && (
          <div className="mt-2.5">
            <button
              type="button"
              onClick={onContinueIncomplete}
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs bg-amber-500/10 text-amber-700 dark:text-amber-300 hover:bg-amber-500/15 transition-colors"
            >
              <FastForward className="w-3.5 h-3.5" />
              <span>{t("message.incompleteContinue")}</span>
            </button>
          </div>
        )}

        {message.status === "error" && message.errorMessage && (
          <div className="mt-2 px-3 py-2 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-600 dark:text-rose-400 text-xs flex items-start gap-2 selectable-text">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span className="break-all">{localizeErrorMessage(message.errorMessage, locale)}</span>
          </div>
        )}

        {message.unsavedWarning && (
          <p role="status" data-unsaved-warning className="mt-2 px-3 py-1.5 rounded-lg bg-amber-500/10 border border-amber-500/20 text-amber-800 dark:text-amber-200 text-xs break-words selectable-text">
            {localizeErrorMessage(message.unsavedWarning, locale)}
          </p>
        )}

        {artifactScope && message.status === "done" && (
          <ArtifactBar scope={artifactScope} content={message.content} toolCalls={message.toolCalls} onResize={onResize} />
        )}

        {message.pendingApproval && onDecideApproval && (
          <ApprovalBanner
            approval={message.pendingApproval}
            queuedCount={message.approvalQueue?.length ?? 0}
            onDecide={onDecideApproval}
          />
        )}

        {message.pendingClarify && onRespondClarify && (
          <ClarifyBanner
            clarify={message.pendingClarify}
            queuedCount={message.clarifyQueue?.length ?? 0}
            onRespond={onRespondClarify}
          />
        )}

        {(message.content || rollback) && message.status !== "streaming" && (
          <div className="mt-1 h-5 flex items-center gap-3 opacity-0 group-hover:opacity-100 in-[[data-keyboard-nav]]:focus-within:opacity-100 transition-opacity select-none">
            {message.content && <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1 text-[11px] text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 transition-colors"
            >
              {copied ? (
                <>
                  <Check className="w-3 h-3 text-emerald-500" />
                  <span>{t("message.copied")}</span>
                </>
              ) : (
                <>
                  <Copy className="w-3 h-3" />
                  <span>{t("message.copy")}</span>
                </>
              )}
            </button>}

            {message.content && onForkFromHere && (
              <button
                type="button"
                onClick={() => onForkFromHere(message.id)}
                title={t("message.forkHint")}
                className="inline-flex items-center gap-1 text-[11px] text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 transition-colors"
              >
                <GitBranch className="w-3 h-3" />
                <span>{t("message.branch")}</span>
              </button>
            )}
            {message.content && message.status === "done" && onLearnFromMessage && (
              <button type="button" onClick={onLearnFromMessage} title={t("message.learnHint")}
                className="inline-flex items-center gap-1 text-[11px] text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200">
                <Sparkles size={12}/>{t("message.learn")}
              </button>
            )}
            {rollback && <button type="button" onClick={() => onRollback?.()} title={t("message.rollbackHint")}
              className="text-[11px] text-zinc-500 hover:text-zinc-700 dark:hover:text-zinc-200">
              {t("message.rollback")}
            </button>}
          </div>
        )}
      </div>
    );
  }
);

const FrozenMarkdownChunk = React.memo(({ text }: { text: string }) => <MarkdownRenderer content={text}/>);

// Keep completed Markdown nodes stable during unrelated deltas. Replacing the
// DOM while the user is dragging a selection destroys the browser Range.
function AnswerBody({ message, review, inline, renderNote }: {
  message: ChatMessage; review?: ReviewActions; inline: Addition[]; renderNote: (note: Addition) => React.ReactNode;
}) {
  const [editing, setEditing] = useState<{ item: PlanAnnotationItem; anchor: DOMRect }>();
  const plan = React.useMemo(() => !!review && message.role === "assistant" &&
    isAnnotatablePlanMessage(message.content, message.status), [!!review, message.role, message.content, message.status]);
  const annotations = review?.annotations;
  const body = React.useMemo(() => {
    if (message.status === "streaming" && !inline.length) {
      const { frozenBlocks, activeTail } = splitStreamingMarkdownBlocks(message.content);
      if (frozenBlocks.length) return <>
        {frozenBlocks.map((text, i) => <FrozenMarkdownChunk key={i} text={text}/>)}
        <MarkdownRenderer key="tail" content={activeTail}/>
      </>;
    }
    return (
      <MarkdownRenderer content={message.content} notes={inline} renderNote={renderNote}
        annotatable={plan} annotations={annotations?.filter(a => a.messageId === message.id)}
        onRequestAnnotate={(blockKey, excerpt, anchor) => {
          const existing = annotations?.find(a => a.messageId === message.id && a.blockKey === blockKey);
          const item = existing?.excerpt === excerpt ? existing : {
            id: crypto.randomUUID(), messageId: message.id, blockKey, excerpt, comment: "",
          };
          setEditing({ item, anchor });
        }}/>
    );
  }, [message, plan, annotations]);
  return <>
    {editing && review && plan && <PlanAnnotationPopover anchor={editing.anchor} item={editing.item}
      onClose={() => setEditing(undefined)}
      onSave={item => { review.onAnnotate(item); setEditing(undefined); }}/>}
    <CompletedMarkdown.Provider value={message.status === "done"}>{body}</CompletedMarkdown.Provider>
  </>;
}
