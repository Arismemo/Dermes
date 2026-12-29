import type { Translator } from "../lib/i18n";
import { buildSiblingBaseThread, editableTurn, sameThread } from "../lib/turnVariants";
import { feedbackForTurn, resolveImplicitTurnPrompt, type ImplicitPromptKind } from "../lib/structuredFeedback";
import { pastedSnippets } from "../lib/pastedSnippets";
import { useRef, type RefObject } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { ChatMessage, ChatThread, ComposerAttachment, SkillSummary } from "../types";
import {
  completedPairs, requestId as newRequestId, type ApiFailureKind,
} from "../lib/apiErrors";
import { buildPrompt, imagesOf } from "../lib/attachments";
import { isRoundtableThread } from "../lib/bots";
import { extractWorkspaceRefTokens, type ExpandedRefsBlock, type WorkspaceScope } from "../lib/contextRefs";
import { consumeDraft, returnDraft, type ComposerDraft } from "../lib/drafts";
import { accessDenied } from "../lib/sessionDirectory";
import { isUntitledSessionTitle, scopeKey } from "../lib/sessionHistory";
import { CONTINUE_PROMPT, historyTurnsOf, needsHistorySeed, sessionKeyOf } from "../lib/threads";
import { forgetLegacyEffort } from "../lib/useEffort";
import {
  botForSpace, draftSlotKeyOf, reduceWorkspaceNav, resolveActualTargetBotId, spaceForBot,
  type WorkspaceNavState, type WorkspaceNavAction,
} from "../lib/workspaceNav";
import { errorText, useLatest } from "./shared";
import type { RoundtableRunner } from "./useRoundtableRunner";
import type { SessionCompute } from "./useSessionCompute";
import type { SessionDirectories } from "./useSessionDirectories";
import type { StreamController, StreamState, TurnRequest } from "./useStreamController";
import type { ThreadStorage } from "./useThreadStorage";

interface Args {
  onFirstTurn: () => void;
  stream: StreamState;
  storage: ThreadStorage;
  session: SessionDirectories;
  controller: StreamController;
  sessionCompute: SessionCompute;
  runRoundtableTurn: RoundtableRunner["runRoundtableTurn"];
  nav: WorkspaceNavState;
  navRef: RefObject<WorkspaceNavState>;
  navigate: (action: WorkspaceNavAction) => void;
  draft: ComposerDraft;
  draftKey: string;
  skills: SkillSummary[];
  workspace: WorkspaceScope | undefined;
  sshTarget: string | null | undefined;
  missingSpace: boolean;
  contextOpen: boolean;
  onCompacted: () => void;
  /** 当前视图的指纹和它的最新值。请求回来时两者不同，说明用户已经切走了 */
  viewKey: string;
  latestScope: RefObject<string>;
  ignoredProjects: RefObject<Set<string>>;
  t: Translator;
  showToast: (text: string, path?: string) => void;
}

/** 从输入框到一轮回答：校验、绑定或新建会话、展开引用，再交给流式控制器或圆桌 */
export function useSendMessage({
  t, onFirstTurn, onCompacted,
  stream, storage, session, controller, sessionCompute, runRoundtableTurn, nav, navRef, navigate, draft, draftKey,
  skills, workspace, sshTarget, missingSpace, contextOpen, viewKey, latestScope, ignoredProjects, showToast,
}: Args) {
  const { activeRequestIdRef, sendPendingRef, cancelPreparationRef, setSubmittingState, restoring } = stream;
  const { setThreads, setDraftsBySlot } = storage;
  const {
    activeProfileId, activeThreadId, connection, native, bots, botsWorkspace, directoryRef, reservations, selection,
    setPreview, reading, readError, currentThread, blockedByRecovery, readThread, bindBotChat, recordDenial,
    refreshBots, refreshSessions,
  } = session;
  const { streamTurn } = controller;
  const { activeModelOverride, compute, checkingCompute } = sessionCompute;

  // First send can bind an initially empty Bot Chat while expansion awaits IPC.
  const workspaceKey = JSON.stringify([draftKey, workspace?.profileId, workspace?.botId,
    workspace?.workingDir, workspace?.expectedTransport, workspace?.sshTarget]);
  const latestWorkspace = useLatest({ key: workspaceKey, sessionId: workspace?.sessionId });

  const sendOrigin = useRef<{ id: string; top: number } | null>(null);
  const handleSend = async (
    text: string,
    attachments: ComposerAttachment[] = [],
    skillHint: string | null = null,
    fromDraft = false,
    rewrite?: { source: ChatThread; index: number },
    implicitKind?: ImplicitPromptKind,
  ) => {
    // 发送前的准备（给永久 Bot Chat 绑会话）期间也算在生成：连按回车不会发出两条
    if (activeRequestIdRef.current || sendPendingRef.current || restoring.current) {
      showToast(t("send.pending"));
      return;
    }
    const pending = Symbol();
    sendPendingRef.current = pending;
    let prepCancelled = false;
    cancelPreparationRef.current = () => {
      prepCancelled = true;
      if (sendPendingRef.current === pending) sendPendingRef.current = null;
      setSubmittingState(null);
    };
    const isPrepAborted = () => prepCancelled || sendPendingRef.current !== pending;
    try {
      // 文本附件的正文跟在消息后面，图片单独走结构化字段。
      // 空文字提交附件/引用/批注时，发给模型的默认指令使用语言无关的固定指令，避免切换 UI 语言污染模型 Prompt。
      const modelText = implicitKind ? resolveImplicitTurnPrompt(implicitKind) : text;
      const feedback = fromDraft ? feedbackForTurn(modelText, draft) : undefined;
      const prompt = buildPrompt(modelText, attachments) + (feedback?.suffix ?? "");
      const images = imagesOf(attachments);
      const textFiles = attachments.filter((item) => item.kind === "text");
      const now = Date.now();
      const top = fromDraft && !rewrite && !window.matchMedia("(prefers-reduced-motion: reduce)").matches
        ? document.querySelector("main textarea")?.getBoundingClientRect().top : undefined;
      const origin = selection.current;
      if (missingSpace || draftSlotKeyOf(navRef.current) !== draftKey || reading || readError ||
          currentThread?.readOnly || blockedByRecovery || draft.hold || checkingCompute || (activeThreadId && !currentThread)) return;
      if (!connection?.ok) {
        showToast(connection?.error || t("send.disconnected"));
        return;
      }
      if (rewrite && (currentThread !== rewrite.source || !editableTurn(rewrite.source, rewrite.index) ||
          rewrite.source.profileId !== activeProfileId || (rewrite.source.botId ?? "default") !== session.activeBotId ||
          text.trim().toLowerCase() === "/compact")) return;
      const variant = rewrite && buildSiblingBaseThread(rewrite.source, rewrite.index, "th_" + crypto.randomUUID(), now);
      const existing = variant?.siblingBase ?? currentThread;
      for (const target of existing?.participantBotIds ?? [resolveActualTargetBotId(nav, existing)]) {
        if (!target) continue;
        const entry = directoryRef.current[scopeKey(activeProfileId, target, "")];
        if (accessDenied(entry)) {
          showToast(entry.error);
          return;
        }
      }
      setSubmittingState({ slotKey: draftKey, phase: "preparing" });
      // 程序触发的续跑不消费输入框。/compact 也只消费命令本身，不清理未提交的附件。
      const sent = { ...draft, attachments, ...(!feedback && { quotes: undefined, planAnnotations: undefined }) };
      let acceptedKey: string | undefined;
      const consume = (key: string) => {
        if (!fromDraft) return;
        if (text !== "/compact") onFirstTurn();
        acceptedKey = key;
        setDraftsBySlot(prev => consumeDraft(prev, draftKey, sent, key));
      };
      const restore = (error: string, kind: ApiFailureKind) => {
        const key = variant ? draftSlotKeyOf(reduceWorkspaceNav(nav, { type: "SELECT_THREAD", thread: variant.siblingBase }))
          : acceptedKey ?? draftKey;
        const hold = kind === "unknown_execution_409" || kind === "admission_queued_503" ? kind : undefined;
        if (acceptedKey || hold) setDraftsBySlot(prev => {
          const current = prev[key] ?? (variant ? { ...sent, text, planMode: undefined } : draft);
          const restored = acceptedKey ? returnDraft(current, sent) : current;
          return { ...prev, [key]: { ...restored, hold } };
        });
        if (!existing && !acceptedKey && !hold && selection.current === origin) showToast(error);
      };

      if (text === "/compact") {
        if (!native || !existing?.remoteSessionId || existing.participantBotIds) {
          showToast(t("send.noCompact"));
          return;
        }
        try {
          const result = await invoke<string>("compact_bot_session", {
            profileId: existing.profileId, botId: existing.botId ?? "default",
            sessionId: existing.remoteSessionId, requestId: newRequestId(),
          });
          if (origin !== selection.current || latestScope.current !== viewKey) return;
          onCompacted();
          consume(draftKey);
          if (!contextOpen) showToast(result);
          readThread(existing);
          return result;
        } catch (err) {
          if (origin === selection.current && latestScope.current === viewKey && !contextOpen) showToast(errorText(err));
        }
        return;
      }

      if (existing && isRoundtableThread(existing)) {
        if (images.length > 0) {
          setSubmittingState(null);
          showToast(t("roundtable.imagesBlocked"));
          return;
        }
        await runRoundtableTurn(existing, {
          text,
          prompt,
          feedback: feedback?.counts, textFiles, pastedSnippets: pastedSnippets(attachments),
          images,
          now,
        }, () => consume(draftKey), restore);
        return;
      }

      const botId = resolveActualTargetBotId(nav, existing);
      if (!botId) return;
      const destination = scopeKey(activeProfileId, botId, "");
      const targetThreadId = existing?.id ?? `th_${crypto.randomUUID()}`;
      const previousResponseId = existing?.lastResponseId ?? null;
      let remoteSessionId = existing?.remoteSessionId ?? null;
      const workingDir = draft.workingDir;
      const modelOverride = activeModelOverride;
      const sessionKey = existing?.sessionKey || sessionKeyOf(targetThreadId);
      const conversationHistory = existing && needsHistorySeed(existing) ? historyTurnsOf(completedPairs(existing.messages).flat()) : [];

      try {
        if (existing?.isCanonicalBotChat && !remoteSessionId) {
          remoteSessionId = await bindBotChat(botId);
        } else if (!native && !existing && botId !== "default" && connection.capabilities?.supportsSessionsApi) {
          // 独立分身会话延迟到首发才创建，绝不复用永久主对话。
          remoteSessionId = reservations.current.get(destination) ??
            await invoke<string>("create_bot_session", { profileId: activeProfileId, botId });
          reservations.current.set(destination, remoteSessionId);
        }
      } catch (err) {
        if (isPrepAborted()) return;
        recordDenial(activeProfileId, botId, err);
        showToast(t(existing ? "send.bindFailed" : "send.createFailed", { error: errorText(err) }));
        return;
      }
      if (isPrepAborted()) return;
      if (accessDenied(directoryRef.current[destination])) {
        showToast(directoryRef.current[destination].error);
        return;
      }
      if (selection.current !== origin) {
        showToast(t("send.changed"));
        return;
      }

      // Never expand attachments, generated continuations or a roundtable transcript.
      // The block lives only in this invocation, never in a draft or ChatMessage.
      let contextRefs: string[] | undefined;
      let workspaceContext: string | undefined;
      let sshRefs: TurnRequest["sshRefs"];
      let submitDir = workingDir;
      const refs = extractWorkspaceRefTokens(implicitKind ? "" : text, new Set(bots.map(b => b.id.toLowerCase())),
        new Set(skills.map(s => s.name.toLowerCase())));
      if (fromDraft && (refs.includeGitDiff || refs.filePaths.length)) {
        if (!workspace) {
          if (refs.includeGitDiff || refs.filePaths.some(p => /[./]/.test(p))) {
            showToast(botsWorkspace?.isLocalGateway || sshTarget ? t("send.needDirectory") : t("send.remoteFiles"));
          }
        } else {
          try {
            const scope = { ...workspace, botId, sessionId: remoteSessionId };
            let block: ExpandedRefsBlock | undefined;
            if (workspace.sshTarget) {
              submitDir = await invoke<string>("prepare_ssh_workspace", scope);
              sshRefs = { target: workspace.sshTarget, ...refs };
            } else {
              block = await invoke<ExpandedRefsBlock>("expand_local_context_refs", { ...scope, ...refs });
            }
            if (isPrepAborted()) return;
            const current = latestWorkspace.current;
            if (selection.current !== origin || current.key !== workspaceKey ||
                (current.sessionId && current.sessionId !== remoteSessionId) ||
                accessDenied(directoryRef.current[destination])) {
              showToast(t("send.workspaceChanged"));
              return;
            }
            if (block?.skippedNotices.length) showToast(block.skippedNotices[0]);
            if (block?.appendedMarkdown) {
              contextRefs = block.resolvedLabels;
              workspaceContext = block.appendedMarkdown;
            }
          } catch (err) {
            if (isPrepAborted()) return;
            if (selection.current === origin && latestWorkspace.current.key === workspaceKey) showToast(errorText(err));
            return;
          }
        }
      }
      if (isPrepAborted()) return;

      const userMessage: ChatMessage = {
        feedback: feedback?.counts, contextRefs, pastedSnippets: pastedSnippets(attachments),
        ...(implicitKind && { implicitPrompt: implicitKind }),
        id: `u_${now}`,
        role: "user",
        content: text,
        images: images.length > 0 ? images.map((image) => image.dataUrl) : undefined,
        attachedFiles:
          textFiles.length > 0 ? textFiles.map((file) => file.name) : undefined,
        status: "done",
        createdAt: now,
      };
      const assistantMessage: ChatMessage = {
        id: `a_${now + 1}`,
        role: "assistant",
        content: "",
        reasoning: "",
        toolCalls: [],
        status: "streaming",
        createdAt: now + 1,
      };

      const untitledTitle = t("session.untitled");
      const base: ChatThread = existing ?? {
        id: targetThreadId, profileId: activeProfileId, sessionKey, workingDir, modelOverride,
        botId,
        title: untitledTitle, lastResponseId: null, messages: [], updatedAt: now,
      };
      const updated: ChatThread = {
        ...base, remoteSessionId, workingDir, modelOverride,
        title: isUntitledSessionTitle(base.title) ? text.slice(0, 32) : base.title,
        messages: [...base.messages, userMessage, assistantMessage], updatedAt: now,
      };
      const appendTurn = () => {
        if (top != null && selection.current === origin) sendOrigin.current = { id: userMessage.id, top };
        setThreads(prev => {
          if (!variant) return [updated, ...prev.filter(t => !sameThread(t, updated))];
          // A remote-only original may exist only in the mounted preview. Keep it and its entire tail.
          const source = variant.updatedSource;
          return [updated, source, ...prev.filter(t => !sameThread(t, source))];
        });
      };
      // The create/resume snapshot may reject references after preflight.
      // Keep the original slot untouched until the gateway accepts the turn.
      const waitForAdmission = native && Boolean(workspaceContext || sshRefs);
      if (existing && !waitForAdmission) {
        setPreview(null);
        appendTurn();
        setSubmittingState(null);
        if (variant) navigate({ type: "SELECT_THREAD", thread: updated });
      } else {
        setSubmittingState({ slotKey: draftKey, phase: "sending" });
      }
      const onAccepted = () => {
        if (existing) {
          if (waitForAdmission) {
            if (selection.current === origin) setPreview(null);
            appendTurn();
          }
          consume(draftKey);
          return;
        }
        reservations.current.delete(destination);
        const action = { type: "BIND_CREATED_THREAD", threadId: targetThreadId, spaceId: spaceForBot(botId) } as const;
        appendTurn();
        const boundSlot = draftSlotKeyOf(reduceWorkspaceNav(nav, action));
        const ignored = JSON.stringify([draftKey, workingDir]);
        if (ignoredProjects.current.delete(ignored)) ignoredProjects.current.add(JSON.stringify([boundSlot, workingDir]));
        consume(boundSlot);
        forgetLegacyEffort(activeProfileId, botId, "");
        // 等待首帧时可能已经切走了。只写原槽和原会话，不切回、不抢焦点。
        if (selection.current === origin && navRef.current.narrowPane === nav.narrowPane) navigate(action);
      };

      const stream = streamTurn({
        requestId: newRequestId(),
        submittedAt: now,
        threadId: targetThreadId,
        assistantMessage,
        prompt, workspaceContext, sshRefs,
        images,
        sessionKey,
        previousResponseId,
        sessionId: remoteSessionId,
        noTools: existing?.noTools,
        conversationHistory,
        workingDir: submitDir,
        modelOverride: compute.requestModel,
        pinSessionModel: native && !!activeModelOverride,
        reasoningEffort: compute.reasoningEffort,
        skillHint,
        botId: botId === "default" ? null : botId,
      }, { onAccepted, onFailure: (error, kind) => {
        if (existing && waitForAdmission && !acceptedKey && selection.current === origin) showToast(error);
        restore(error, kind);
      } });
      // 走到这里请求已经登记上了，之后按 Esc 停的就是它
      cancelPreparationRef.current = null;
      sendPendingRef.current = null;
      const outcome = await stream;
      // 这一轮出错：多半是这位分身这会儿路由不过去。顺手刷新分身表，面板里的提示条才是最新的
      if (navRef.current.activeProfileId === activeProfileId && (botForSpace(navRef.current.activeSpaceId) ?? "default") === botId) {
        if (outcome.error !== null) void refreshBots();
        refreshSessions();
      }
    } finally {
      if (sendPendingRef.current === pending) {
        cancelPreparationRef.current = null;
        sendPendingRef.current = null;
        setSubmittingState(null);
      }
    }
  };

  const handleContinueIncomplete = () => {
    const threadId = navRef.current.activeThreadId;
    // 续跑之后这条回答就算处理过了，续跑胶囊不再出现
    setThreads((prev) =>
      prev.map((thread) =>
        thread.id !== threadId
          ? thread
          : {
              ...thread,
              messages: thread.messages.map((message) =>
                message.status === "incomplete"
                  ? { ...message, status: "done" as const }
                  : message
              ),
            }
      )
    );
    void handleSend(CONTINUE_PROMPT);
  };

  return { handleSend, handleContinueIncomplete, sendOrigin };
}
