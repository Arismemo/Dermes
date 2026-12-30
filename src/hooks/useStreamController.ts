import type { Translator } from "../lib/i18n";
import { useCallback, useRef, useState, type RefObject } from "react";
import { extractLatestThinkingHeadline, thinkingWindow } from "../lib/agenticDigest";
import { Channel, invoke } from "@tauri-apps/api/core";
import type {
  ApprovalAck, CancelAck, ChatMessage, ChatThread, ModelOption, PendingApproval, PendingClarify, StreamEvent,
} from "../types";
import { makeAnchor, markUndelivered, updateAddition } from "../lib/additions";
import { apiFailure, failureNotices, type ApiFailureKind } from "../lib/apiErrors";
import type { ComposerDraft } from "../lib/drafts";
import { mergeChild, type ChildScope } from "../lib/subagents";
import {
  closePendingPrompts, settleApprovalInMessage, settleClarifyInMessage, settleTurn,
  withRequestedApproval, withRequestedClarify, type ApprovalChoice, type HistoryTurn,
} from "../lib/threads";
import { botForSpace, draftSlotKeyOf, spaceForBot, type WorkspaceNavState } from "../lib/workspaceNav";
import { errorText } from "./shared";
import type { NotifyBackground } from "./useBackgroundNotices";
import type { SessionDirectories } from "./useSessionDirectories";
import type { ThreadStorage } from "./useThreadStorage";

/** 发起一轮流式回答要的东西。消息怎么续接（响应链、会话 id、补种的历史）由调用方定好 */
export interface TurnRequest {
  workspaceContext?: string;
  sshRefs?: { target: string; filePaths: string[]; includeGitDiff: boolean };
  requestId: string;
  /** 用户按下发送的时刻，包括发送前的准备。后台通知按它算耗时 */
  submittedAt: number;
  threadId: string;
  /** 已经追加进对话的占位回答，事件到达后往它上面写 */
  assistantMessage: ChatMessage;
  prompt: string;
  images: { name: string; dataUrl: string }[];
  sessionKey: string;
  previousResponseId: string | null;
  sessionId: string | null;
  conversationHistory: HistoryTurn[];
  workingDir: string | null;
  modelOverride: ModelOption | null;
  pinSessionModel?: boolean;
  noTools?: boolean;
  reasoningEffort?: string | null;
  skillHint: string | null;
  /** 发给哪位专家分身，null 就是 default */
  botId: string | null;
}

/** 一轮流式回答结束时的情况 */
export interface TurnOutcome {
  /** 已经生成出来的正文 */
  text: string;
  /** 用户按 Esc 打断的 */
  aborted: boolean;
  /** 出错时的原因 */
  error: string | null;
  /** 服务端已确认的本轮会话 id（供圆桌逐棒续接同一发言人上下文） */
  sessionId?: string | null;
}

export interface SubmittingState {
  slotKey: string;
  phase: "preparing" | "sending";
}

/**
 * 正在生成的这一轮的状态。存储、会话目录和圆桌都要读它，
 * 所以在它们之前建好，再交给 useStreamController 驱动
 */
export function useStreamState() {
  const [activeRequestId, setActiveRequestId] = useState<string | null>(null);
  // 正在生成的这一轮属于哪位分身，侧栏花名册里它的色点会呼吸
  const [streamingBotId, setStreamingBotId] = useState<string | null>(null);
  const [admitted, setAdmitted] = useState(false);
  const [canSteer, setCanSteer] = useState(false);
  const [submittingState, setSubmittingState] = useState<SubmittingState | null>(null);
  // 流进行期间只保存关键状态，流结束立即写一次，其余时候空闲 400ms 防抖写
  const streamingRef = useRef(false);
  const streamJustEndedRef = useRef(false);
  // 正在跑的这一轮属于哪个请求、哪个对话。事件回调和全局快捷键只认这两位
  const activeRequestIdRef = useRef<string | null>(null);
  const streamingThreadIdRef = useRef<string | null>(null);
  const pendingApprovalRef = useRef<PendingApproval | null>(null);

  // 正在进行的这一场圆桌。Esc 之后记下"用户叫停了"，调度器在请下一位发言之前看到就收场。
  // 给各位成员看的讨论记录也记在这里
  const roundtableRef = useRef<{
    threadId: string;
    cancelled: boolean;
    transcript: ChatMessage[];
  } | null>(null);
  // 发送前的准备（给永久 Bot Chat 绑会话或展开工作区引用）期间不算空闲，连按回车不会发出两条
  const sendPendingRef = useRef<symbol | null>(null);
  const cancelPreparationRef = useRef<(() => void) | null>(null);
  const restoring = useRef(false);
  return {
    activeRequestId, setActiveRequestId, streamingBotId, setStreamingBotId,
    admitted, setAdmitted, canSteer, setCanSteer, submittingState, setSubmittingState,
    streamingRef, streamJustEndedRef, activeRequestIdRef, streamingThreadIdRef, pendingApprovalRef,
    roundtableRef, sendPendingRef, cancelPreparationRef, restoring,
  };
}

export type StreamState = ReturnType<typeof useStreamState>;

interface Args {
  stream: StreamState;
  storage: ThreadStorage;
  session: SessionDirectories;
  navRef: RefObject<WorkspaceNavState>;
  draftKey: string;
  updateDraft: (change: (current: ComposerDraft) => ComposerDraft) => void;
  t: Translator;
  showToast: (text: string, path?: string) => void;
  onSkillsChanged: () => void;
  notify: NotifyBackground;
}

/** 单轮流式回答：发起、逐帧合并增量、停止、插话、审批与澄清，以及结果未知时的解锁 */
export function useStreamController({
  t, stream, storage, session, navRef, draftKey, updateDraft, showToast, onSkillsChanged, notify,
}: Args) {
  const {
    setActiveRequestId, setStreamingBotId, setAdmitted, setCanSteer, setSubmittingState,
    streamingRef, streamJustEndedRef, activeRequestIdRef, streamingThreadIdRef,
    roundtableRef, cancelPreparationRef,
  } = stream;
  const { setThreads, threadsRef } = storage;
  const { activeProfileId, activeBotId, connection, native, setPreview, recordDenial, readThread } = session;

  // 读到的正文在增量回调中同步累积，不依赖 React 提交或下一帧。
  const streamBody = useRef<{ id: string; snapshot: () => string; flush: () => void } | undefined>(undefined);
  const pendingTextRef = useRef("");
  const pendingReasoningRef = useRef("");
  const pendingLiveReasoningRef = useRef(false);
  const rafIdRef = useRef<number | null>(null);
  const childScope = useRef<ChildScope | undefined>(undefined);

  // 这一轮生成结束：放开输入框，之后写盘不再推迟
  const releaseStream = useCallback(() => {
    // 没来得及渲染的增量帧一并作废，否则下一帧会把已经结束的消息继续往下写
    if (rafIdRef.current !== null) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    streamBody.current = undefined;
    childScope.current = undefined;
    activeRequestIdRef.current = null;
    streamingThreadIdRef.current = null;
    setActiveRequestId(null);
    setStreamingBotId(null);
    setCanSteer(false);
    setSubmittingState(null);
    streamingRef.current = false;
    streamJustEndedRef.current = true;
  }, []);

  // 按下 Esc 或点击停止按钮：前置准备期直接中断准备并保稿；流式期停掉正在生成的那一轮
  const handleCancelStream = useCallback(async () => {
    const requestId = activeRequestIdRef.current;
    if (!requestId) {
      if (cancelPreparationRef.current) {
        const cancelPrep = cancelPreparationRef.current;
        cancelPreparationRef.current = null;
        cancelPrep();
      }
      return;
    }
    // 先记下这次取消，残余事件从此失效
    const cancelledThreadId = streamingThreadIdRef.current;
    streamBody.current?.flush();
    releaseStream();
    pendingTextRef.current = "";
    pendingReasoningRef.current = "";
    pendingLiveReasoningRef.current = false;
    // 调度器在请下一位发言之前会看到它，不再往下进行
    if (roundtableRef.current) roundtableRef.current.cancelled = true;
    const now = Date.now();
    // 在等待停止回执之前结算当前轮，迟到回执不能取消下一轮。
    setThreads((prev) =>
      prev.map((thread) => thread.id !== cancelledThreadId ? thread : ({
        ...thread,
        messages: thread.messages.map((message) => {
          if (message.status !== "streaming") return message;
          const closed = closePendingPrompts(message, "cancelled");
          const totalThinking =
            closed.isThinking && closed.thinkingSegmentStartMs != null
              ? (closed.thinkingDurationMs ?? 0) + Math.max(0, now - closed.thinkingSegmentStartMs)
              : (closed.thinkingDurationMs ?? (closed.thinkingStartedAtMs != null
                ? Math.max(0, now - closed.thinkingStartedAtMs)
                : undefined));
          return {
            ...closed,
            status: "cancelled" as const,
            isThinking: false,
            thinkingSegmentStartMs: undefined,
            thinkingStatus: undefined,
            generatingTool: undefined,
            thinkingDurationMs: totalThinking,
            activities: undefined,
            toolCalls: (closed.toolCalls || []).map((call) =>
              call.status === "running"
                ? { ...call, status: "done" as const, unconfirmed: true }
                : call
            ),
          };
        }),
      }))
    );
    try {
      const ack = await invoke<CancelAck | undefined>("cancel_stream", { requestId });
      if (ack?.localOnly) {
        showToast(t("stream.stoppedLocalOnly"));
      }
    } catch (err) {
      showToast(t("stream.stopFailed", { error: errorText(err) }));
    }
  }, [releaseStream, showToast, t]);

  const handleSteer = async (input: string) => {
    const requestId = activeRequestIdRef.current;
    const threadId = streamingThreadIdRef.current;
    const message = threadsRef.current.find(t => t.id === threadId)?.messages.find(m => m.status === "streaming");
    if (!requestId || !message || streamBody.current?.id !== message.id || threadId !== navRef.current.activeThreadId ||
        draftSlotKeyOf(navRef.current) !== draftKey) {
      showToast(t("stream.changed"));
      return;
    }
    const anchor = makeAnchor(streamBody.current.snapshot());
    streamBody.current.flush();
    const steerId = "st_" + crypto.randomUUID();
    const text = input.trim();
    const round = roundtableRef.current;
    const record = (status: "pending" | "accepted" | "failed") => {
      const patch = (t: ChatThread): ChatThread => t.id !== threadId ? t : {
        ...t, messages: t.messages.map(m => m.id !== message.id ? m : {
          ...m, additions: updateAddition(m.additions, { id: steerId, text, status, anchor }),
        }),
      };
      setThreads(prev => prev.map(patch));
      setPreview(prev => prev && patch(prev));
    };
    // 快照和 updateDraft 均绑定提交时的槽位。回执期间可以切走、继续输入或粘贴附件。
    updateDraft(d => ({ ...d, text: "", textVersion: (d.textVersion ?? 0) + 1 }));
    record("pending");
    try {
      await invoke("steer_stream", { requestId, text });
      record("accepted");
      if (round && roundtableRef.current === round) {
        round.transcript.push({ id: steerId, role: "user", content: text, status: "done", createdAt: Date.now() });
      }
    } catch (err) {
      record("failed");
      updateDraft(d => ({ ...d, text: d.text ? input + "\n" + d.text : input, textVersion: (d.textVersion ?? 0) + 1 }));
      const kind = recordDenial(activeProfileId, message.authorBotId ?? activeBotId, err);
      showToast(failureNotices(t)[kind] ?? t("stream.unconfirmed", { error: errorText(err) }));
    }
  };

  const handleDecideApproval = useCallback(
    async (approval: PendingApproval, choice: ApprovalChoice, include?: number[]) => {
      if (approval.choices && !approval.choices.includes(choice)) return;
      const originId = streamingThreadIdRef.current;
      if (!originId || approval.requestId !== activeRequestIdRef.current) return;
      const markResolved = (
        resolvedChoice: string | undefined,
        sending = false,
        recordGrant = true
      ) =>
        setThreads((prev) =>
          prev.map((thread) => {
            if (thread.id !== originId || thread.profileId !== activeProfileId) return thread;
            return {
              ...thread,
              messages: thread.messages.map((message) =>
                settleApprovalInMessage(message, approval.approvalId, (record) =>
                  record.requestId === approval.requestId && record.runId === approval.runId
                    ? {
                        ...record,
                        resolvedChoice,
                        sending,
                        ...(recordGrant
                          ? { grantThreadId: thread.id, grantSessionId: thread.remoteSessionId }
                          : { grantThreadId: undefined, grantSessionId: undefined }),
                      }
                    : record
                )
              ),
            };
          })
        );
      // 先标记发送中防止重复点击；确认回执后再归档并弹出队列中的下一张卡片
      markResolved(choice, true, true);
      try {
        const ack = await invoke<ApprovalAck | undefined>("respond_approval", {
          runId: approval.runId,
          approvalId: approval.approvalId,
          choice,
          requestId: approval.requestId,
          ...(include?.length ? { include } : {}),
        });
        if (ack?.alreadyResolved) {
          markResolved("ended", false, false);
          showToast(t("approval.alreadyResolved"));
        } else {
          markResolved(choice, false, true);
        }
      } catch (err) {
        markResolved(undefined, false, false);
        showToast(t("stream.approvalFailed", { error: errorText(err) }));
      }
    },
    [showToast, activeProfileId, t]
  );

  const handleRespondClarify = useCallback(
    async (clarify: PendingClarify, answer: string) => {
      const originId = streamingThreadIdRef.current;
      if (!originId || clarify.requestId !== activeRequestIdRef.current) return;
      const patchClarify = (resolved: boolean, sending: boolean) =>
        setThreads((prev) =>
          prev.map((thread) =>
            thread.id !== originId || thread.profileId !== activeProfileId
              ? thread
              : {
                  ...thread,
                  messages: thread.messages.map((message) =>
                    settleClarifyInMessage(message, clarify.promptId, (record) =>
                      record.requestId === clarify.requestId && record.runId === clarify.runId
                        ? { ...record, resolved, sending }
                        : record
                    )
                  ),
                }
          )
        );
      patchClarify(false, true);
      try {
        const ack = await invoke<ApprovalAck | undefined>("respond_clarify", {
          requestId: clarify.requestId,
          runId: clarify.runId,
          promptId: clarify.promptId,
          answer,
        });
        patchClarify(true, false);
        if (ack?.alreadyResolved) {
          showToast(t("approval.alreadyResolved"));
        }
      } catch (err) {
        patchClarify(false, false);
        showToast(t("clarify.failed", { error: errorText(err) }));
      }
    },
    [showToast, activeProfileId, t]
  );

  // 发起一轮流式回答并等它结束。用户消息由调用方先追加进对话，
  // 事件到达后写进 request.assistantMessage 这条占位回答。
  // speaker 为真是圆桌里一位成员的发言：整场圆桌算一次"正在生成"，各棒之间不放开输入框，
  // 等散场再由发起方收尾
  const streamTurn = async (
    request: TurnRequest,
    options: { speaker?: boolean; onAccepted?: () => void; onFailure?: (message: string, kind: ApiFailureKind) => void } = {}
  ): Promise<TurnOutcome> => {
    const { threadId, assistantMessage, requestId } = request;
    const assistantMessageId = assistantMessage.id;
    let text = "";
    let failure: string | null = null;
    let resolvedSessionId: string | null = request.sessionId ?? null;

    childScope.current = undefined;
    activeRequestIdRef.current = requestId;
    streamingThreadIdRef.current = threadId;
    setActiveRequestId(requestId);
    setStreamingBotId(request.botId);
    setCanSteer(false);
    streamingRef.current = true;
    setAdmitted(false);
    let mayChangeSkills = /^\s*\/learn\s/.test(request.prompt);
    let accepted = false;
    pendingTextRef.current = "";
    pendingReasoningRef.current = "";
    pendingLiveReasoningRef.current = false;

    const patchMessage = (
      prev: ChatThread[],
      patch: (message: ChatMessage) => ChatMessage
    ) =>
      prev.map((thread) =>
        thread.id !== threadId
          ? thread
          : {
              ...thread,
              messages: thread.messages.map((message) =>
                message.id === assistantMessageId ? patch(message) : message
              ),
            }
      );

    let reasoningWindow = thinkingWindow();
    let firstThinkingStartedAtMs: number | undefined;
    let segmentStartMs: number | undefined;
    let accumulatedThinkingMs = 0;
    let hadLiveThinking = false;

    const settleThinkingSegment = () => {
      if (segmentStartMs === undefined) return;
      accumulatedThinkingMs += Math.max(0, Date.now() - segmentStartMs);
      segmentStartMs = undefined;
      setThreads((prev) =>
        patchMessage(prev, (m) => ({
          ...m,
          isThinking: false,
          thinkingSegmentStartMs: undefined,
          thinkingDurationMs: accumulatedThinkingMs,
        }))
      );
    };

    const flushPendingDeltas = () => {
      if (rafIdRef.current !== null) cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
      const textChunk = pendingTextRef.current;
      const reasoningChunk = pendingReasoningRef.current;
      const liveReasoning = pendingLiveReasoningRef.current;
      if (!textChunk && !reasoningChunk) return;
      const extractedHeadline =
        reasoningChunk && liveReasoning
          ? extractLatestThinkingHeadline(reasoningWindow(reasoningChunk))
          : null;
      pendingTextRef.current = "";
      pendingReasoningRef.current = "";
      pendingLiveReasoningRef.current = false;
      setThreads((prev) =>
        patchMessage(prev, (message) => ({
          ...message,
          queued: false,
          content: message.content + textChunk,
          ...(firstThinkingStartedAtMs !== undefined && {
            thinkingStartedAtMs: firstThinkingStartedAtMs,
          }),
          isThinking: segmentStartMs !== undefined,
          thinkingSegmentStartMs: segmentStartMs,
          ...(hadLiveThinking && { thinkingDurationMs: accumulatedThinkingMs }),
          thinkingHeadline: textChunk ? null : (extractedHeadline ?? message.thinkingHeadline),
          ...(textChunk && { thinkingStatus: null, generatingTool: null }),
          reasoning: (message.reasoning || "") + reasoningChunk,
        }))
      );
    };

    streamBody.current = { id: assistantMessageId, snapshot: () => text, flush: flushPendingDeltas };
    const scheduleFlush = () => {
      if (rafIdRef.current === null) {
        rafIdRef.current = requestAnimationFrame(flushPendingDeltas);
      }
    };

    const noticeTarget = {
      profileId: activeProfileId, threadId,
      spaceId: options.speaker ? "roundtables" : spaceForBot(request.botId),
    };
    // 圆桌由发起方在散场时提醒一次，各位成员说完不单独提醒
    const notifyEnd = (kind: "finished" | "failed") => {
      if (options.speaker) return;
      notify({ kind, botId: request.botId ?? "default", elapsedMs: Date.now() - request.submittedAt }, noticeTarget);
    };

    // 这一轮到此为止。completed、error 和取消只会生效一次
    let settled = false;
    const finish = () => {
      if (settled) return false;
      settled = true;
      settleThinkingSegment();
      flushPendingDeltas();
      setSubmittingState(null);
      if (!options.speaker) releaseStream();
      return true;
    };

    const hasBoundSession = Boolean(request.sessionId || request.previousResponseId);
    const markFailed = (error: unknown) => {
      const kind = recordDenial(activeProfileId, request.botId ?? "default", error, !accepted, hasBoundSession);
      // permission_denied 也可来自策略检查。只有续接已有会话时才提供迁移。
      const readonly = !options.speaker && hasBoundSession
        && ((kind === "readonly_session_409" && (!accepted || !apiFailure(error).code || apiFailure(error).status === 403))
          || apiFailure(error).code === "session_read_only");
      const errorMessage = failureNotices(t)[kind] ??
        (readonly && !native ? t("stream.denied") : errorText(error));
      failure = errorMessage;
      setThreads((prev) =>
        patchMessage(prev.map(t => t.id === threadId && readonly
          ? { ...t, readOnly: true } : t), (message) => {
          const closed = closePendingPrompts(message, "cancelled");
          return {
            ...closed,
            status: "error",
            isThinking: false,
            thinkingSegmentStartMs: undefined,
            thinkingStatus: undefined,
            generatingTool: undefined,
            activities: undefined,
            errorMessage,
            toolCalls: (closed.toolCalls || []).map((call) =>
              call.status === "running" ? { ...call, status: "done" as const, unconfirmed: true } : call
            ),
          };
        })
      );
      options.onFailure?.(errorMessage, kind);
      notifyEnd("failed");
    };

    const onEvent = new Channel<StreamEvent>();
    onEvent.onmessage = (ev) => {
      // 取消之后才姗姗来迟的事件直接丢弃
      if (settled || activeRequestIdRef.current !== requestId) return;
      if (ev.type === "paused_unknown") {
        if (!options.speaker) {
          setThreads(prev => prev.map(t => t.id === threadId
            ? { ...t, remoteSessionId: ev.admission.sessionId, pausedUnknown: ev.admission } : t));
        }
        return;
      }
      if (!accepted && ev.type !== "error") {
        accepted = true;
        setAdmitted(true);
        setSubmittingState(null);
        options.onAccepted?.();
      }
      switch (ev.type) {
        case "activity":
          setThreads(prev => patchMessage(prev, m => ({
            ...m, queued: false, activities: [
              ...(m.activities ?? []).filter(a => a.name !== ev.name),
              ...(ev.running || ev.failed ? [ev] : []),
            ],
          })));
          break;
        case "thinking_status":
          setThreads(prev => patchMessage(prev, m => ({
            ...m, thinkingStatus: ev.text ? ev.text : null,
          })));
          break;
        case "tool_generating":
          settleThinkingSegment();
          flushPendingDeltas();
          setThreads(prev => patchMessage(prev, m => ({
            ...m, queued: false, generatingTool: ev.name || null, thinkingHeadline: null, thinkingStatus: null,
          })));
          break;
        case "text_replace":
          settleThinkingSegment();
          pendingTextRef.current = "";
          flushPendingDeltas();
          text = ev.content;
          setThreads(prev => patchMessage(prev, m => ({
            ...m, queued: false, content: ev.content, thinkingStatus: null, generatingTool: null,
          })));
          break;
        case "queue_state":
          setThreads(prev => patchMessage(prev, m => ({ ...m, queued: ev.queued })));
          break;
        case "workspace_resolved":
          setThreads(prev => prev.map(thread => {
            if (thread.id !== threadId) return thread;
            const index = thread.messages.findIndex(m => m.id === assistantMessageId) - 1;
            if (thread.messages[index]?.role !== "user" || thread.messages[index].presentation === "notice") return thread;
            return { ...thread, messages: thread.messages.map((m, i) =>
              i === index ? { ...m, contextRefs: ev.labels } : m) };
          }));
          if (ev.notice && navRef.current.activeThreadId === threadId) showToast(ev.notice);
          break;
        case "pending_steer":
          setThreads(prev => patchMessage(prev, m => ({
            ...m, additions: markUndelivered(m.additions, ev.text, requestId),
          })));
          break;
        case "subagent_updated":
          if (native) setThreads(prev => patchMessage(prev, m => ({
            ...m, queued: false, subagents: mergeChild(m.subagents, ev.subagent),
          })));
          break;
        case "started": {
          if (ev.sessionId) resolvedSessionId = ev.sessionId;
          if (native && ev.sessionId && ev.runId) {
            childScope.current = {
              requestId, profileId: activeProfileId, botId: request.botId ?? "default",
              sessionId: ev.sessionId, runId: ev.runId,
            };
          }
          // 必须拿到本轮真实 runId 控制句柄且节点支持插话时才开放插话入口（走 Responses 无 runId 时不开放）
          const turnCanSteer =
            Boolean(ev.runId) &&
            (ev.supportsSteer ?? Boolean(connection?.capabilities?.supportsSteer));
          setCanSteer(turnCanSteer);
          // 响应 id 和会话 id 只记在消息与对话上。thread.lastResponseId 要等 completed 才提交：
          // 中途按 Esc 或断网时服务端没有落库，拿半截的 response id 续聊会报 400/404。
          setThreads((prev) =>
            prev.map((thread) =>
              thread.id !== threadId
                ? thread
                : {
                    ...thread,
                    // 圆桌里成员的会话属于它自己的分身，不记在这段对话上
                    remoteSessionId: options.speaker
                      ? (thread.remoteSessionId ?? null)
                      : ev.sessionId || thread.remoteSessionId || null,
                    messages: thread.messages.map((message) =>
                      message.id === assistantMessageId
                        ? {
                            ...message,
                            responseId: ev.responseId || message.responseId,
                            runId: ev.runId || message.runId,
                          }
                        : message
                    ),
                  }
            )
          );
          break;
        }
        case "text_delta": {
          settleThinkingSegment();
          text += ev.delta;
          pendingTextRef.current += ev.delta;
          scheduleFlush();
          break;
        }
        case "reasoning_delta": {
          if (!ev.summaryOnly) {
            hadLiveThinking = true;
            firstThinkingStartedAtMs ??= Date.now();
            if (segmentStartMs === undefined) {
              segmentStartMs = Date.now();
              reasoningWindow = thinkingWindow();
            }
            pendingLiveReasoningRef.current = true;
          }
          pendingReasoningRef.current += ev.delta;
          scheduleFlush();
          break;
        }
        case "tool_call_started": {
          settleThinkingSegment();
          if (ev.name === "skill_manage") mayChangeSkills = true;
          flushPendingDeltas();
          setThreads((prev) =>
            patchMessage(prev, (message) => {
              const list = [...(message.toolCalls || [])];
              const index = list.findIndex((c) => c.callId === ev.callId);
              if (index >= 0) {
                list[index] = {
                  ...list[index],
                  name: ev.name || list[index].name,
                  arguments: ev.arguments || list[index].arguments,
                };
              } else {
                list.push({
                  callId: ev.callId,
                  name: ev.name,
                  arguments: ev.arguments,
                  status: "running",
                });
              }
              return {
                ...message,
                thinkingHeadline: null,
                thinkingStatus: null,
                generatingTool: null,
                toolCalls: list,
              };
            })
          );
          break;
        }
        case "tool_call_args_delta": {
          setThreads((prev) =>
            patchMessage(prev, (message) => ({
              ...message,
              toolCalls: (message.toolCalls || []).map((call) =>
                call.callId === ev.callId
                  ? { ...call, arguments: call.arguments + ev.delta }
                  : call
              ),
            }))
          );
          break;
        }
        case "tool_call_finished": {
          setThreads((prev) =>
            patchMessage(prev, (message) => ({
              ...message,
              toolCalls: (message.toolCalls || []).map((call) =>
                call.callId === ev.callId
                  ? {
                      ...call,
                      output: ev.output,
                      ...(ev.isError ? { isError: true } : {}),
                      status: "done" as const,
                    }
                  : call
              ),
            }))
          );
          break;
        }
        case "approval_requested": {
          settleThinkingSegment();
          flushPendingDeltas();
          notify({
            kind: "approval", botId: request.botId ?? "default", toolName: ev.toolName,
            key: JSON.stringify([requestId, ev.runId, ev.approvalId]),
          }, noticeTarget);
          setThreads((prev) =>
            patchMessage(prev, (message) =>
              withRequestedApproval(
                { ...message, generatingTool: null, thinkingStatus: null },
                {
                  requestId,
                  runId: ev.runId,
                  approvalId: ev.approvalId,
                  choices: ev.choices,
                  jobs: ev.jobs,
                  jobsUnsupported: ev.jobsUnsupported,
                  toolName: ev.toolName,
                  commandPreview: ev.commandPreview,
                  detail: ev.detail,
                }
              )
            )
          );
          break;
        }
        case "approval_resolved": {
          setThreads((prev) =>
            patchMessage(prev, (message) =>
              settleApprovalInMessage(message, ev.approvalId, (approval) => ({
                ...approval,
                // 用户自己点的那一下更准确，服务端的回执只在还没记录时才用
                resolvedChoice: approval.resolvedChoice || ev.choice,
                sending: false,
              }))
            )
          );
          break;
        }
        case "clarify_requested": {
          settleThinkingSegment();
          flushPendingDeltas();
          notify({
            kind: "approval", botId: request.botId ?? "default", toolName: "clarify",
            key: JSON.stringify([requestId, ev.runId, ev.promptId]),
          }, noticeTarget);
          setThreads((prev) =>
            patchMessage(prev, (message) =>
              withRequestedClarify(
                { ...message, generatingTool: null, thinkingStatus: null },
                {
                  requestId,
                  runId: ev.runId,
                  promptId: ev.promptId,
                  question: ev.question,
                  choices: ev.choices,
                  multiSelect: ev.multiSelect,
                }
              )
            )
          );
          break;
        }
        case "clarify_resolved": {
          setThreads((prev) =>
            patchMessage(prev, (message) =>
              settleClarifyInMessage(message, ev.promptId, (clarify) => ({
                ...clarify,
                resolved: true,
                sending: false,
              }))
            )
          );
          break;
        }
        case "session_usage":
        case "usage": {
          setThreads((prev) =>
            patchMessage(prev, (message) => ({
              ...message,
              usage: {
                sessionTotal: ev.type === "session_usage",
                inputTokens: ev.inputTokens,
                outputTokens: ev.outputTokens,
                totalTokens: ev.totalTokens,
              },
            }))
          );
          break;
        }
        case "completed": {
          if (ev.sessionId) resolvedSessionId = ev.sessionId;
          if (!finish()) return;
          const unsavedWarning =
            ev.warning || (ev.unsaved ? t("message.unsaved") : undefined);
          if (unsavedWarning && navRef.current.activeThreadId === threadId) {
            showToast(unsavedWarning);
          }
          if (!ev.cancelled) notifyEnd(ev.incomplete ? "failed" : "finished");
          if (mayChangeSkills && navRef.current.activeProfileId === activeProfileId &&
              (botForSpace(navRef.current.activeSpaceId) ?? "default") === (request.botId ?? "default")) onSkillsChanged();
          setThreads((prev) =>
            prev.map((thread) => {
              if (thread.id !== threadId) return thread;
              const settledThread = settleTurn(thread, {
                messageId: assistantMessageId,
                responseId: ev.responseId,
                runId: ev.runId,
                sessionId: options.speaker ? null : ev.sessionId,
                incomplete: ev.incomplete,
                cancelled: Boolean(ev.cancelled),
                unsavedWarning,
              });
              // 成员的发言各接各的响应链，这段对话本身不接在任何一位后面
              return options.speaker
                ? { ...settledThread, lastResponseId: null }
                : settledThread;
            })
          );
          break;
        }
        case "error": {
          if (!finish()) return;
          markFailed(ev);
          break;
        }
      }
    };

    try {
      await invoke("send_message", {
        profileId: activeProfileId, expectedTransport: connection?.activeTransport,
        payload: {
          requestId,
          prompt: request.prompt,
          workspaceContext: request.workspaceContext,
          sshRefs: request.sshRefs,
          images: request.images,
          // 同一对话的各轮用同一个会话键，服务端据此把上下文归到一起
          sessionKey: request.sessionKey,
          previousResponseId: request.previousResponseId,
          sessionId: request.sessionId,
          noTools: request.noTools,
          conversationHistory: request.conversationHistory,
          workingDir: request.workingDir,
          modelOverride: request.modelOverride?.id ?? null,
          providerOverride: request.modelOverride?.provider ?? null,
          pinSessionModel: request.pinSessionModel,
          reasoningEffort: request.reasoningEffort,
          skillHint: request.skillHint,
          // 发给哪位专家分身，不带就是 default
          botId: request.botId,
        },
        onEvent,
      });
    } catch (err) {
      // 用户主动取消不算出错
      if (!settled && activeRequestIdRef.current !== requestId) {
        return { text, aborted: true, error: null, sessionId: resolvedSessionId };
      }
      if (!finish()) return { text, aborted: false, error: failure, sessionId: resolvedSessionId };
      markFailed(err);
    }
    // 按 Esc 之后后端把任务掐掉，这个调用本身是正常返回的
    if (!settled && activeRequestIdRef.current !== requestId) {
      return { text, aborted: true, error: null, sessionId: resolvedSessionId };
    }
    return { text, aborted: false, error: failure, sessionId: resolvedSessionId };
  };

  // 恢复胶囊处理完之后只刷新原来的会话。确认解锁时一并放开草稿，不会重发消息
  const handleResolveUnknown = (thread: ChatThread, unlocked: boolean) => {
    if (unlocked) updateDraft(d => d.hold === "unknown_execution_409" ? { ...d, hold: undefined } : d);
    readThread(thread);
  };

  return {
    activeRequestId: stream.activeRequestId, activeRequestIdRef, streamingBotId: stream.streamingBotId,
    streamingThreadIdRef, admitted: stream.admitted, pendingApprovalRef: stream.pendingApprovalRef,
    childScope, canSteer: stream.canSteer,
    releaseStream, streamTurn, handleSteer, handleCancelStream, handleDecideApproval, handleRespondClarify, handleResolveUnknown,
  };
}

export type StreamController = ReturnType<typeof useStreamController>;
