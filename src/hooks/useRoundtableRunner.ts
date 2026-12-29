import type { Translator } from "../lib/i18n";
import { useRef, useState, type RefObject } from "react";
import { invoke } from "@tauri-apps/api/core";
import type {
  BotSummary, ChatMessage, ChatThread, ComposerAttachment, ModelOption, ProfilePublic, WorkspaceCatalog,
} from "../types";
import { requestId as newRequestId, type ApiFailureKind } from "../lib/apiErrors";
import { buildRoundtablePrompt, runRoundtable, type RoundtableStop } from "../lib/bots";
import { resolveEffectiveCompute } from "../lib/computeLens";
import type { ComposerDraft } from "../lib/drafts";
import { sessionKeyOf } from "../lib/threads";
import type { WorkspaceNavState, WorkspaceNavAction } from "../lib/workspaceNav";
import type { NotifyBackground } from "./useBackgroundNotices";
import type { SessionDirectories } from "./useSessionDirectories";
import type { StreamController, StreamState } from "./useStreamController";
import type { ThreadStorage } from "./useThreadStorage";

/** 发起一场圆桌讨论时，用户的这一问 */
interface RoundtableInput {
  /** 用户敲的原文，里面的 @点名 决定谁先说 */
  text: string;
  /** 带上附件正文的完整提问，各位成员看到的是这一份 */
  prompt: string;
  textFiles: ComposerAttachment[];
  feedback?: ChatMessage["feedback"];
  pastedSnippets?: ChatMessage["pastedSnippets"];
  images: { name: string; dataUrl: string }[];
  now: number;
}

interface Args {
  stream: StreamState;
  storage: ThreadStorage;
  session: SessionDirectories;
  controller: StreamController;
  navRef: RefObject<WorkspaceNavState>;
  navigate: (action: WorkspaceNavAction) => void;
  draft: ComposerDraft;
  activeProfile: ProfilePublic | undefined;
  activeModelOverride: ModelOption | null;
  t: Translator;
  showToast: (text: string, path?: string) => void;
  notify: NotifyBackground;
}

/** 多专家圆桌：发起、串行接力、点名、静默跳过和全场中止 */
export function useRoundtableRunner({
  t, stream, storage, session, controller, navRef, navigate, draft, activeProfile, activeModelOverride, showToast, notify,
}: Args) {
  const { activeRequestIdRef, sendPendingRef, roundtableRef } = stream;
  const { setThreads } = storage;
  const { activeProfileId, botsWorkspace, botsRef, selection } = session;
  const { streamTurn, releaseStream } = controller;
  const [roundtableOpen, setRoundtableOpen] = useState(false);
  const speakerSessionsRef = useRef(new Map<string, string>());
  const speakerSessionKey = (profileId: string, threadId: string, botId: string) =>
    JSON.stringify([profileId, threadId, botId]);

  // 发起一场圆桌：建一段记着与会分身的空对话，把问题发进去讨论就开始
  const handleStartRoundtable = (title: string, participantBotIds: string[]) => {
    if (activeRequestIdRef.current) {
      showToast(t("roundtable.wait"));
      return;
    }
    const now = Date.now();
    const thread: ChatThread = {
      id: `th_${now}`,
      title,
      profileId: navRef.current.activeProfileId,
      participantBotIds,
      sessionKey: sessionKeyOf(`th_${now}`),
      lastResponseId: null,
      messages: [],
      updatedAt: now,
    };
    setThreads((prev) => [thread, ...prev]);
    navigate({ type: "START_ROUNDTABLE", threadId: thread.id });
  };

  const openRoundtable = () => {
    if (activeRequestIdRef.current) {
      showToast(t("roundtable.wait"));
      return;
    }
    setRoundtableOpen(true);
  };

  // 多专家圆桌：与会的分身在 `runRoundtable` 排好的次序里一位一位串行发言。
  // 轮到谁、谁点了谁接着说、最多几轮，都由它定；这里只管把每一位的发言接到对话上。
  // 整场算一次"正在生成"，按一次 Esc 全场叫停
  const runRoundtableTurn = async (
    thread: ChatThread,
    input: RoundtableInput,
    onAccepted: () => void,
    onFailure: (message: string, kind: ApiFailureKind) => void
  ): Promise<void> => {
    const threadId = thread.id;
    const participantIds = thread.participantBotIds ?? [];
    const roster = botsRef.current?.bots ?? [];
    const present = participantIds.flatMap((id) => {
      const bot = roster.find((item) => item.id === id);
      return bot ? [bot] : [];
    });
    // 与会的分身要一位不缺。被删掉的那位不能让别的分身顶替，这场讨论就开不了
    if (present.length < 2 || present.length !== participantIds.length) {
      showToast(t("roundtable.missing"));
      return;
    }
    const speakers: BotSummary[] = present;
    const memberCatalogs = new Map<string, WorkspaceCatalog>();
    if (draft.reasoningEffort || activeProfile?.reasoningEffort || speakers.some(b => b.reasoningEffort)) {
      const origin = selection.current;
      await Promise.all(speakers.map(async bot => {
        try {
          const data = await invoke<WorkspaceCatalog>("fetch_workspace_catalog",
            { profileId: activeProfileId, botId: bot.id, includeSessions: false });
          memberCatalogs.set(bot.id, data);
        } catch { /* 未声明能力的分身不传档位 */ }
      }));
      if (selection.current !== origin) return;
    }

    sendPendingRef.current = null;
    const userMessage: ChatMessage = {
      id: `u_${input.now}`,
      role: "user",
      content: input.text,
      images:
        input.images.length > 0
          ? input.images.map((image) => image.dataUrl)
          : undefined,
      feedback: input.feedback,
      pastedSnippets: input.pastedSnippets,
      attachedFiles:
        input.textFiles.length > 0
          ? input.textFiles.map((file) => file.name)
          : undefined,
      status: "done",
      createdAt: input.now,
    };
    const roundtable = {
      threadId,
      cancelled: false,
      // 给各位成员看的讨论记录。用户这一问带上附件的正文
      transcript: [
        ...thread.messages.filter((message) => message.content.trim()),
        { ...userMessage, content: input.prompt },
      ] as ChatMessage[],
    };
    roundtableRef.current = roundtable;
    // 已经请了几位发言，也用来给这一场的消息和请求编号
    let turn = 0;
    let lastRequestId: string | null = null;
    // 出错和用户叫停都会让 roundtable.cancelled 变真，只有出错才要提醒
    let failed = false;
    // 正在发言的这一位的占位气泡
    let bubble: { botId: string; messageId: string } | null = null;

    const appendMessage = (message: ChatMessage) =>
      setThreads((prev) =>
        prev.map((item) =>
          item.id !== threadId
            ? item
            : {
                ...item,
                updatedAt: message.createdAt,
                messages: [...item.messages, message],
              }
        )
      );
    const dropBubble = (messageId: string, onlyIfBlank: boolean) =>
      setThreads((prev) =>
        prev.map((item) =>
          item.id !== threadId
            ? item
            : {
                ...item,
                messages: item.messages.filter((message) => {
                  if (message.id !== messageId) return true;
                  if (!onlyIfBlank) return false;
                  // 已经说了话的留着，叫停之后能看到它说到哪里
                  return Boolean(
                    message.content.trim() ||
                      (message.reasoning || "").trim() ||
                      (message.toolCalls || []).length
                  );
                }),
              }
        )
      );

    appendMessage(userMessage);

    const threadProfileId = thread.profileId;
    if (threadProfileId === activeProfileId && thread.speakerSessionIds) {
      for (const [botId, sid] of Object.entries(thread.speakerSessionIds)) {
        const key = speakerSessionKey(threadProfileId, threadId, botId);
        if (sid && !speakerSessionsRef.current.has(key)) {
          speakerSessionsRef.current.set(key, sid);
        }
      }
    }
    const saveSpeakerSession = (botId: string, sid: string | null) => {
      const key = speakerSessionKey(threadProfileId, threadId, botId);
      if (sid) speakerSessionsRef.current.set(key, sid);
      else speakerSessionsRef.current.delete(key);
      setThreads((prev) =>
        prev.map((item) => {
          if (item.id !== threadId) return item;
          const nextMap = { ...(item.speakerSessionIds ?? {}) };
          if (sid) nextMap[botId] = sid;
          else delete nextMap[botId];
          return {
            ...item,
            speakerSessionIds: Object.keys(nextMap).length ? nextMap : undefined,
          };
        })
      );
    };

    const promptFor = (botId: string) => {
      const speaker = speakers.find((bot) => bot.id === botId);
      return buildRoundtablePrompt(speaker ?? speakers[0], speakers, roundtable.transcript);
    };

    const speak = async (botId: string): Promise<string | null> => {
      const speaker = speakers.find((bot) => bot.id === botId);
      if (!speaker) return null;
      turn += 1;
      const requestId = newRequestId();
      lastRequestId = requestId;
      const speakerMessage: ChatMessage = {
        id: `a_${input.now + turn}`,
        role: "assistant",
        authorBotId: speaker.id,
        authorBotName: speaker.name,
        content: "",
        reasoning: "",
        toolCalls: [],
        status: "streaming",
        createdAt: input.now + turn,
      };
      bubble = { botId, messageId: speakerMessage.id };
      appendMessage(speakerMessage);

      const member = memberCatalogs.get(speaker.id);
      const choice = resolveEffectiveCompute({
        activeBot: speaker, explicitDefault: botsWorkspace?.isLocalGateway, activeProfile, models: member?.models ?? [],
        activeModelFromHealth: member?.runtimeModel, runtimeProvider: member?.runtimeProvider,
        sessionModelOverride: activeModelOverride, sessionReasoningEffort: draft.reasoningEffort,
        effortSource: draft.effortSource,
      });
      const existingSessionId =
        threadProfileId === activeProfileId
          ? (speakerSessionsRef.current.get(speakerSessionKey(threadProfileId, threadId, speaker.id)) ?? null)
          : null;
      let acceptedFirstTurn = false;
      const runSpeakerTurn = (reqId: string, sessionId: string | null, allowFallback: boolean) =>
        streamTurn(
          {
            requestId: reqId,
            submittedAt: input.now,
            threadId,
            assistantMessage: speakerMessage,
            prompt: promptFor(botId),
            images: [],
            // 每位成员在圆桌里有自己的一条会话，同一场里的各次发言接得上
            sessionKey: `group-${threadId}-${speaker.id}`,
            previousResponseId: null,
            sessionId,
            conversationHistory: [],
            workingDir: thread.workingDir ?? null,
            modelOverride: choice.requestModel, reasoningEffort: choice.reasoningEffort,
            skillHint: null,
            botId: speaker.id,
          },
          {
            speaker: true,
            onAccepted: turn === 1 ? () => {
              if (!acceptedFirstTurn) {
                acceptedFirstTurn = true;
                onAccepted();
              }
            } : undefined,
            onFailure: allowFallback ? undefined : onFailure,
          }
        );

      let outcome = await runSpeakerTurn(requestId, existingSessionId, Boolean(existingSessionId));
      if (existingSessionId && outcome.error !== null && !outcome.aborted && !outcome.text.trim()) {
        // 旧会话已失效或无法续接时，清除旧会话记录并安全回退新建会话重试一次
        saveSpeakerSession(speaker.id, null);
        setThreads((prev) =>
          prev.map((item) =>
            item.id !== threadId
              ? item
              : {
                  ...item,
                  messages: item.messages.map((m) =>
                    m.id === speakerMessage.id
                      ? { ...speakerMessage, content: "", reasoning: "", toolCalls: [], status: "streaming", errorMessage: undefined }
                      : m
                  ),
                }
          )
        );
        const retryReqId = newRequestId();
        lastRequestId = retryReqId;
        outcome = await runSpeakerTurn(retryReqId, null, false);
      }

      if (outcome.aborted) {
        // 叫停的时候这位还没开口：空气泡不留
        dropBubble(speakerMessage.id, true);
        return null;
      }
      if (outcome.error !== null) {
        // 这一位没答出来，讨论接不下去：后面的人不再发言。出错的那条发言留在对话里
        roundtable.cancelled = true;
        failed = true;
        return null;
      }
      if (outcome.sessionId) {
        saveSpeakerSession(speaker.id, outcome.sessionId);
      }
      roundtable.transcript.push({
        ...speakerMessage,
        content: outcome.text,
        status: "done",
      });
      return outcome.text;
    };

    let reason: RoundtableStop = "cancelled";
    try {
      reason = await runRoundtable({
        participants: speakers.map((bot) => bot.id),
        userText: input.text,
        promptFor,
        speak,
        cancelled: () => roundtable.cancelled,
        onEvent: (event) => {
          // 没有要补充的成员：它的空气泡不留
          if (
            event.type === "turn_finished" &&
            event.passed &&
            bubble?.botId === event.botId
          ) {
            dropBubble(bubble.messageId, false);
          }
        },
      });
    } finally {
      if (roundtableRef.current === roundtable) roundtableRef.current = null;
      // 按 Esc 的时候已经放开过了。用户要是已经开了别的对话并发了消息，那一轮还在跑，不能动它
      const current = activeRequestIdRef.current;
      if (current === null || current === lastRequestId) releaseStream();
    }
    if (failed || reason !== "cancelled") {
      notify({ kind: failed ? "failed" : "finished", botId: null, elapsedMs: Date.now() - input.now },
        { profileId: activeProfileId, spaceId: "roundtables", threadId });
    }
    if (reason === "turn_cap") {
      showToast(t("roundtable.limit"));
    }
  };

  return {
    roundtableOpen, setRoundtableOpen, isRoundtableRunning: !!roundtableRef.current,
    openRoundtable, handleStartRoundtable, runRoundtableTurn,
  };
}

export type RoundtableRunner = ReturnType<typeof useRoundtableRunner>;
