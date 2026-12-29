import { extractLatestThinkingHeadline } from "../lib/agenticDigest";
import { useI18n, type Translator } from "../lib/i18n";
import { SubagentTree } from "./SubagentTree";
import { collaboration } from "../lib/subagents";
import type { SubagentItem } from "../types";
import type { ChildScope } from "../lib/subagents";
import React, { useState } from "react";
import { AlertCircle, ChevronRight, Check, Loader2, Terminal, Users, X } from "lucide-react";
import { PendingApproval, TokenUsage, ToolCallItem } from "../types";
import { approvalRecordsOf } from "../lib/threads";

interface ExecutionTraceProps {
  defaultExpanded?: boolean;
  onOpenContext?: () => void;
  childScope?: ChildScope | null;
  subagents?: SubagentItem[];
  reasoning?: string;
  thinkingHeadline?: string | null;
  thinkingStartedAtMs?: number;
  thinkingSegmentStartMs?: number;
  thinkingDurationMs?: number;
  isThinking?: boolean;
  generatingTool?: string | null;
  blockedByUser?: boolean;
  toolCalls?: ToolCallItem[];
  steeredNotes?: string[];
  usage?: TokenUsage;
  approval?: PendingApproval;
  /** 同一轮里已经处理完、从卡片收进轨迹的那些审批 */
  approvalHistory?: PendingApproval[];
  isStreaming: boolean;
}

/** 审批卡片收起后留在轨迹里的一行字 */
function describeDecision(choice: string, t: Translator): string {
  switch (choice) {
    case "once":
      return t("trace.decision.once");
    case "session":
      return t("trace.decision.session");
    case "always":
      return t("trace.decision.always");
    case "deny":
      return t("trace.decision.deny");
    case "aborted":
    case "cancelled":
      return t("trace.decision.cancelled");
    case "ended":
      return t("trace.decision.ended");
    default:
      return t("trace.decision.other", { choice });
  }
}

const GRANTED_DECISIONS = new Set(["once", "session", "always"]);

/** 放行了画对勾，拒绝了画叉；随任务中断的不算数，用灰色的叉 */
function DecisionIcon({ choice }: { choice: string }) {
  if (GRANTED_DECISIONS.has(choice)) {
    return <Check className="w-3 h-3 text-emerald-500 shrink-0" />;
  }
  return (
    <X
      className={`w-3 h-3 shrink-0 ${
        choice === "deny" ? "text-rose-500" : "text-zinc-400 dark:text-zinc-500"
      }`}
    />
  );
}

/** 一轮里先后处理过的审批，逐条列出。同一轮来了多次审批时每一条都在 */
export const ApprovalRecords: React.FC<{ records: PendingApproval[] }> = ({
  records,
}) => {
  const { t } = useI18n();
  return (
    <>
      {records.map((item, index) => (
        <div
          key={`${item.approvalId}_${index}`}
          className="flex items-center gap-1.5 text-[11px] text-zinc-500 dark:text-zinc-400"
        >
          <DecisionIcon choice={item.resolvedChoice ?? ""} />
          <span className="shrink-0">
            {describeDecision(item.resolvedChoice ?? "", t)}：{item.toolName}
          </span>
          {item.commandPreview && (
            <span className="font-mono text-zinc-400 dark:text-zinc-500 truncate">
              · {item.commandPreview}
            </span>
          )}
        </div>
      ))}
    </>
  );
};

/** 把任务转交给另一位专家分身的工具：轨迹里画成协作，不是普通的命令 */
function isBotHandoff(toolName: string): boolean {
  return toolName === "message_agent" || toolName === "delegate_task";
}

function summarizeArgs(rawArgs: string): string {
  if (!rawArgs) return "";
  try {
    const parsed = JSON.parse(rawArgs);
    const candidate =
      parsed.command ||
      parsed.cmd ||
      parsed.path ||
      parsed.file_path ||
      parsed.query ||
      parsed.url ||
      parsed.target ||
      Object.values(parsed).find((v) => typeof v === "string");
    if (typeof candidate === "string") {
      return candidate.replace(/\s+/g, " ").slice(0, 68);
    }
  } catch {
    return rawArgs.replace(/\s+/g, " ").slice(0, 56);
  }
  return "";
}

export const ExecutionTrace: React.FC<ExecutionTraceProps> = ({
  thinkingHeadline, thinkingStartedAtMs, thinkingSegmentStartMs, thinkingDurationMs,
  isThinking, generatingTool, blockedByUser,
  defaultExpanded = false, onOpenContext, subagents, childScope, reasoning,
  toolCalls,
  steeredNotes,
  usage,
  approval,
  approvalHistory,
  isStreaming,
}) => {
  const { t } = useI18n();
  const [listOpen, setListOpen] = useState(defaultExpanded);
  const [closing, setClosing] = useState(false);
  const activeSegmentStart = thinkingSegmentStartMs ?? (thinkingDurationMs == null ? thinkingStartedAtMs : undefined);
  const thinking = Boolean(
    isStreaming &&
    (isThinking ?? (thinkingStartedAtMs != null && thinkingDurationMs == null)) &&
    activeSegmentStart != null
  );
  const [now, setNow] = useState(Date.now);
  React.useEffect(() => {
    if (!thinking) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [thinking, activeSegmentStart]);
  React.useEffect(() => {
    if (!closing) return;
    // transitionend is not emitted when the window is hidden or the transition is interrupted.
    const timer = setTimeout(() => setClosing(false), 210);
    return () => clearTimeout(timer);
  }, [closing]);
  const [expandedToolIds, setExpandedToolIds] = useState<
    Record<string, boolean>
  >({});

  const tools = toolCalls || [];
  const steers = steeredNotes || [];
  const hasReasoning = Boolean(reasoning);
  const preparingTool = isStreaming && generatingTool ? generatingTool : null;
  // 审批有了结论、卡片收起之后，结论留在这里：归档过的那几条加上当前这条
  const decisions = approvalRecordsOf(approvalHistory, approval);
  const hasDecisions = decisions.length > 0;
  if (
    !subagents?.length &&
    !hasReasoning &&
    !preparingTool &&
    tools.length === 0 &&
    steers.length === 0 &&
    !hasDecisions &&
    !usage
  ) {
    return null;
  }

  const runningTool = [...tools].reverse().find((t) => t.status === "running");
  const activeSubagents = Boolean(isStreaming && subagents?.some((s) => s.status === "running"));
  const blocked = blockedByUser ?? Boolean(approval && !approval.resolvedChoice);

  const toggleToolDetail = (callId: string) => {
    setExpandedToolIds((prev) => ({ ...prev, [callId]: !prev[callId] }));
  };

  let summaryLabel = "";
  if (subagents?.length) {
    summaryLabel = collaboration(subagents, isStreaming, t);
  } else if (runningTool) {
    const argPreview = summarizeArgs(runningTool.arguments);
    if (runningTool.name === "delegate_task" && childScope === null) {
      summaryLabel = argPreview ? t("trace.delegateRunningArg", { arg: argPreview }) : t("trace.delegateRunning");
    } else if (isBotHandoff(runningTool.name)) {
      // 转交给哪位分身比工具名重要：摘要写“协作”，后面跟目标分身
      summaryLabel = argPreview
        ? t("trace.handoffRunningArg", { arg: argPreview })
        : t("trace.handoffRunning");
    } else {
      summaryLabel = argPreview
        ? t("trace.toolRunningArg", { name: runningTool.name, arg: argPreview })
        : t("trace.toolRunning", { name: runningTool.name });
    }
  } else if (preparingTool) {
    summaryLabel = t("trace.toolPreparing", { name: preparingTool });
  } else if (isStreaming && hasReasoning && tools.length === 0) {
    summaryLabel = t("trace.thinking");
  } else if (tools.length > 0 && hasReasoning) {
    summaryLabel = t("trace.completed", { count: tools.length });
  } else if (tools.length > 0) {
    summaryLabel = t("trace.actions", { count: tools.length });
  } else if (hasReasoning) {
    summaryLabel = t("trace.reasoning");
  } else if (hasDecisions) {
    summaryLabel = t("trace.approvals");
  } else {
    summaryLabel = t("trace.history");
  }

  const totalThinkingMs = thinking
    ? (thinkingDurationMs ?? 0) + Math.max(0, now - activeSegmentStart!)
    : thinkingDurationMs;

  if (thinking || totalThinkingMs != null) {
    const seconds = Math.max(0, Math.floor((totalThinkingMs ?? 0) / 1000));
    const clock = t(thinking ? "trace.thinkingLive" : "trace.thought", { n: seconds });
    summaryLabel = clock + (subagents?.length || runningTool || preparingTool ? " · " + summaryLabel
      : tools.length ? " · " + t("trace.actions", { count: tools.length }) : "");
  }

  const waitingNextStep =
    isStreaming && !blocked && !thinking && !runningTool && !preparingTool && !activeSubagents && tools.length > 0;
  if (waitingNextStep) {
    summaryLabel += " · " + t("trace.continuing");
  }

  const liveHeadline =
    !listOpen && isStreaming && !runningTool && !preparingTool
      ? (thinkingHeadline !== undefined ? thinkingHeadline : (thinking ? extractLatestThinkingHeadline(reasoning) : null))
      : null;
  const steersSuffix = steers.length
    ? " · " + t(steers.length === 1 ? "trace.steer" : "trace.steers", { count: steers.length })
    : "";

  const isActivelyWorking =
    activeSubagents || Boolean(runningTool) || Boolean(preparingTool) || (isStreaming && !blocked);

  return (
    <div className="mb-2 select-none">
      <button
        type="button"
        aria-expanded={listOpen}
        onClick={() => {
          setClosing(listOpen && !window.matchMedia("(prefers-reduced-motion: reduce)").matches);
          setListOpen(!listOpen);
        }}
        className="inline-flex items-center gap-1.5 py-0.5 text-xs text-zinc-400 hover:text-zinc-600 dark:text-zinc-500 dark:hover:text-zinc-300 transition-colors max-w-full"
      >
        {thinking ? <span className="editor-dot shrink-0"/> : isActivelyWorking ? (
          <Loader2 className="w-3 h-3 text-amber-500 motion-safe:animate-spin shrink-0" />
        ) : (
          <ChevronRight
            className={`w-3.5 h-3.5 shrink-0 transition-transform ${
              listOpen ? "rotate-90" : ""
            }`}
          />
        )}
        <span data-trace-summary className="min-w-0 truncate font-mono text-[11.5px]">
          {summaryLabel}
          {liveHeadline && <span key={liveHeadline} className="trace-headline-fade">{" · " + liveHeadline}</span>}
          {steersSuffix}
        </span>
      </button>

      <div className="trace-collapse-grid" data-expanded={listOpen}
        onTransitionEnd={e => {
          if (e.target === e.currentTarget && e.propertyName === "grid-template-rows" && !listOpen) setClosing(false);
        }}>
        <div className="trace-collapse-inner" inert={!listOpen}>
      {(listOpen || closing) && (
        <div className="mt-1.5 ml-1.5 pl-3 border-l border-black/[0.08] dark:border-white/[0.1] space-y-1.5">
          {!!subagents?.length && <SubagentTree key={String(listOpen)} rows={subagents} scope={listOpen ? childScope ?? undefined : undefined} streaming={isStreaming} />}
          {hasReasoning && (
            <div className="text-xs leading-relaxed text-zinc-500 dark:text-zinc-400 whitespace-pre-wrap selectable-text py-0.5">
              {reasoning}
            </div>
          )}

          {tools.map((tool) => {
            const detailOpen = Boolean(expandedToolIds[tool.callId]);
            const brief = summarizeArgs(tool.arguments);
            const handoff = isBotHandoff(tool.name);
            return (
              <div key={tool.callId} className="text-xs">
                <button
                  type="button"
                  onClick={() => toggleToolDetail(tool.callId)}
                  className="w-full flex items-center gap-1.5 py-0.5 text-left text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200 transition-colors"
                >
                  {tool.status === "running" ? (
                    <Loader2 className="w-3 h-3 text-amber-500 motion-safe:animate-spin shrink-0" />
                  ) : tool.isError ? (
                    <AlertCircle data-tool-status="error" className="w-3 h-3 text-rose-500 shrink-0" />
                  ) : tool.unconfirmed ? (
                    <AlertCircle data-tool-status="unconfirmed" className="w-3 h-3 text-zinc-400 dark:text-zinc-500 shrink-0" />
                  ) : (
                    <Check data-tool-status="ok" className="w-3 h-3 text-emerald-500 shrink-0" />
                  )}
                  {handoff ? (
                    <Users className="w-3 h-3 text-indigo-500 shrink-0" />
                  ) : (
                    <Terminal className="w-3 h-3 opacity-60 shrink-0" />
                  )}
                  <span className={`font-mono font-medium shrink-0 ${tool.isError ? "text-rose-600 dark:text-rose-400" : ""}`}>
                    {tool.name}
                  </span>
                  {brief && (
                    <span className="font-mono text-zinc-400 dark:text-zinc-500 truncate">
                      · {brief}
                    </span>
                  )}
                  <ChevronRight
                    className={`w-3 h-3 ml-auto opacity-50 shrink-0 transition-transform ${
                      detailOpen ? "rotate-90" : ""
                    }`}
                  />
                </button>

                {detailOpen && (
                  <div className="mt-1 mb-1.5 rounded-lg border border-black/[0.06] dark:border-white/[0.08] bg-zinc-50/80 dark:bg-black/25 px-3 py-2 space-y-2 selectable-text">
                    {tool.arguments && (
                      <div>
                        <div className="text-[10px] uppercase tracking-wider text-zinc-400 mb-0.5">
                          Input
                        </div>
                        <pre className="font-mono text-[11px] leading-relaxed text-zinc-700 dark:text-zinc-300 whitespace-pre-wrap break-all max-h-44 overflow-y-auto">
                          {tool.arguments}
                        </pre>
                      </div>
                    )}
                    {tool.output !== undefined && (
                      <div>
                        <div className="text-[10px] uppercase tracking-wider text-zinc-400 mb-0.5">
                          Output
                        </div>
                        <pre className="font-mono text-[11px] leading-relaxed text-zinc-600 dark:text-zinc-400 whitespace-pre-wrap break-all max-h-56 overflow-y-auto">
                          {tool.output || (tool.name === "delegate_task" ? t("trace.noDelegateSummary") : "(empty output)")}
                        </pre>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}

          {hasDecisions && <ApprovalRecords records={decisions} />}

          {usage && (
            <button type="button" disabled={!onOpenContext} title={t("trace.contextTitle")} onClick={onOpenContext}
              className="pt-0.5 font-mono text-[10.5px] text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-200">
              Tokens: {usage.inputTokens} in · {usage.outputTokens} out{usage.sessionTotal && t("trace.sessionTotal")}
            </button>
          )}
        </div>
      )}
        </div>
      </div>
    </div>
  );
};
