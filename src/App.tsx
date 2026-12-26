import React, { useState, useEffect, useRef, useCallback } from "react";
import { invoke, Channel } from "@tauri-apps/api/core";
import {
  BootstrapState,
  ComposerAttachment,
  ChatMessage,
  ChatThread,
  ConnectionStatus,
  PendingApproval,
  ProfilePublic,
  StreamEvent,
  WorkspaceCatalog,
} from "./types";
import {
  ApprovalChoice,
  HistoryTurn,
  forkThreadAt,
  historyTurnsOf,
  needsHistorySeed,
  pendingApprovalOf,
  sanitizeStoredThreads,
  sessionKeyOf,
} from "./lib/threads";
import { buildPrompt, imagesOf } from "./lib/attachments";
import { Sidebar } from "./components/Sidebar";
import { TitleBar } from "./components/TitleBar";
import { MessageList } from "./components/MessageList";
import { Composer, type ComposerProps } from "./components/Composer";
import { CommandPalette } from "./components/CommandPalette";

const STORAGE_KEY = "hermes_lite_threads_v2";
// 空闲时写盘的防抖时间
const PERSIST_DEBOUNCE_MS = 400;
const TOAST_MS = 2400;

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function loadStoredThreads(): ChatThread[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? sanitizeStoredThreads(JSON.parse(raw)) : [];
  } catch {
    return [];
  }
}

/** 图片以 base64 存在消息里，很占空间。整份写不下时退一步只存文字，总比历史整个丢了强 */
function withoutImages(list: ChatThread[]): ChatThread[] {
  return list.map((thread) => ({
    ...thread,
    messages: thread.messages.map((message) =>
      message.images ? { ...message, images: undefined } : message
    ),
  }));
}

function persistThreads(list: ChatThread[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  } catch {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(withoutImages(list)));
    } catch {
      // 还是写不下就只能放弃了
    }
  }
}

/** 焦点在一个有内容的输入框里时，字母键是在打字，不能当成审批快捷键 */
function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement) {
    return target.value.length > 0;
  }
  return false;
}

// 审批快捷键。始终允许影响面太大，不绑快捷键，只能点卡片上的按钮
function approvalChoiceForKey(key: string): ApprovalChoice | null {
  const lower = key.toLowerCase();
  if (lower === "y") return "once";
  if (lower === "s" || lower === "a") return "session";
  if (lower === "n") return "deny";
  return null;
}

/** 总是拿到最新一次渲染的值，给只注册一次的全局事件监听用 */
function useLatest<T>(value: T) {
  const ref = useRef(value);
  useEffect(() => {
    ref.current = value;
  });
  return ref;
}

function appendSteer(message: ChatMessage, note: string): ChatMessage {
  return {
    ...message,
    steeredNotes: [...(message.steeredNotes || []), note],
  };
}

export const App: React.FC = () => {
  // 默认不展开常驻侧边栏，保证首屏极致纯净
  const [sidebarPinned, setSidebarPinned] = useState(false);
  const [sidebarPeekOpen, setSidebarPeekOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);

  const [profiles, setProfiles] = useState<ProfilePublic[]>([]);
  const [activeProfileId, setActiveProfileId] = useState<string>("local");
  const [connection, setConnection] = useState<ConnectionStatus | null>(null);
  const [checkingHealth, setCheckingHealth] = useState(false);

  const [threads, setThreads] = useState<ChatThread[]>(loadStoredThreads);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [activeRequestId, setActiveRequestId] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  // 技能、模型、服务端会话三份目录。拉不到就是空的，不影响连接状态
  const [catalog, setCatalog] = useState<WorkspaceCatalog | null>(null);
  // 还没有对话时先记着工作目录和模型，等第一条消息建出对话再落到对话上
  const [draftWorkingDir, setDraftWorkingDir] = useState<string | null>(null);
  const [draftModelOverride, setDraftModelOverride] = useState<string | null>(
    null
  );

  const pendingTextRef = useRef("");
  const pendingReasoningRef = useRef("");
  const rafIdRef = useRef<number | null>(null);
  // 已被取消的请求：之后到达的残余事件一律丢弃，不能把"已取消"的状态再改回去
  const cancelledReqIdRef = useRef<string | null>(null);
  // 流进行期间不写 localStorage；流一结束立即写一次，其余时候空闲 400ms 防抖写
  const streamingRef = useRef(false);
  const streamJustEndedRef = useRef(false);
  const threadsRef = useRef(threads);
  // 正在跑的这一轮属于哪个请求、哪个对话。事件回调和全局快捷键只认这两位
  const activeRequestIdRef = useRef<string | null>(null);
  const streamingThreadIdRef = useRef<string | null>(null);
  const activeThreadIdRef = useRef<string | null>(null);
  const pendingApprovalRef = useRef<PendingApproval | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const catalogSeqRef = useRef(0);

  useEffect(() => {
    threadsRef.current = threads;
    pendingApprovalRef.current =
      pendingApprovalOf(threads, streamingThreadIdRef.current) || null;
  }, [threads]);

  useEffect(() => {
    activeThreadIdRef.current = activeThreadId;
  }, [activeThreadId]);

  const showToast = useCallback((text: string) => {
    setToast(text);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => setToast(null), TOAST_MS);
  }, []);

  useEffect(() => {
    if (streamingRef.current) return;
    const delay = streamJustEndedRef.current ? 0 : PERSIST_DEBOUNCE_MS;
    streamJustEndedRef.current = false;
    const timer = window.setTimeout(() => persistThreads(threads), delay);
    return () => window.clearTimeout(timer);
  }, [threads]);

  // 关窗前来不及触发的防抖写入在这里补上
  useEffect(() => {
    const persist = () => {
      if (streamingRef.current) return;
      persistThreads(threadsRef.current);
    };
    window.addEventListener("pagehide", persist);
    return () => window.removeEventListener("pagehide", persist);
  }, []);

  const applyConnection = useCallback((status: ConnectionStatus) => {
    setConnection(status);
  }, []);

  const failedConnection = useCallback(
    (err: unknown): ConnectionStatus => ({
      ok: false,
      latencyMs: null,
      activeModel: "hermes-agent",
      error: errorText(err),
    }),
    []
  );

  // 技能、模型和服务端会话列表在后台静默拉取。只是锦上添花的东西：
  // 拉不到就当没有，绝不反过来动连接状态。
  const refreshCatalog = useCallback(async () => {
    catalogSeqRef.current += 1;
    const seq = catalogSeqRef.current;
    try {
      const result = await invoke<WorkspaceCatalog>("fetch_workspace_catalog");
      // 期间切过节点的话，这份目录已经不属于当前节点了
      if (catalogSeqRef.current === seq) setCatalog(result);
    } catch {
      // 取不到目录不影响聊天
    }
  }, []);

  const refreshHealth = useCallback(
    async (silent = false) => {
      if (!silent) setCheckingHealth(true);
      try {
        const boot = await invoke<BootstrapState>("get_bootstrap_state");
        setProfiles(boot.profiles);
        setActiveProfileId(boot.activeProfileId);
        const status = await invoke<ConnectionStatus>("check_health");
        applyConnection(status);
        if (status.ok) void refreshCatalog();
      } catch (err) {
        applyConnection(failedConnection(err));
      } finally {
        if (!silent) setCheckingHealth(false);
      }
    },
    [applyConnection, failedConnection, refreshCatalog]
  );

  useEffect(() => {
    void refreshHealth();
  }, [refreshHealth]);

  // 切回窗口时静默重读配置并刷新连接状态：config.toml 可能刚在外部改过。
  // 不动 checkingHealth，顶栏的错误胶囊不会在刷新期间闪一下。
  useEffect(() => {
    const onFocus = () => {
      if (streamingRef.current) return;
      void refreshHealth(true);
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refreshHealth]);

  const handleSelectProfile = async (profileId: string) => {
    setActiveProfileId(profileId);
    setActiveThreadId(null);
    setCheckingHealth(true);
    try {
      const status = await invoke<ConnectionStatus>("switch_profile", {
        profileId,
      });
      applyConnection(status);
      if (status.ok) void refreshCatalog();
    } catch (err) {
      applyConnection(failedConnection(err));
    } finally {
      setCheckingHealth(false);
    }
  };

  const handleNewChat = useCallback(() => {
    setActiveThreadId(null);
  }, []);

  const handleOpenConfig = useCallback(async () => {
    await invoke("open_config_in_editor");
  }, []);

  const handleDeleteThread = (id: string) => {
    if (id === streamingThreadIdRef.current) {
      showToast("这一轮还在生成，先按 Esc 停止再删除");
      return;
    }
    setThreads((prev) => prev.filter((t) => t.id !== id));
    if (activeThreadIdRef.current === id) {
      setActiveThreadId(null);
    }
  };

  const handleCancelStream = useCallback(async () => {
    const requestId = activeRequestIdRef.current;
    if (!requestId) return;
    // 先记下这次取消，残余事件从此失效
    cancelledReqIdRef.current = requestId;
    activeRequestIdRef.current = null;
    streamingThreadIdRef.current = null;
    setActiveRequestId(null);
    streamingRef.current = false;
    streamJustEndedRef.current = true;
    // 没来得及渲染的增量帧一并作废，否则下一帧会把已取消的消息继续往下写
    if (rafIdRef.current !== null) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    pendingTextRef.current = "";
    pendingReasoningRef.current = "";
    try {
      await invoke("cancel_stream", { requestId });
    } catch (err) {
      showToast(`停止请求没有送达：${errorText(err)}`);
    }
    setThreads((prev) =>
      prev.map((thread) => ({
        ...thread,
        messages: thread.messages.map((message) =>
          message.status === "streaming"
            ? {
                ...message,
                status: "cancelled" as const,
                toolCalls: (message.toolCalls || []).map((call) =>
                  call.status === "running"
                    ? { ...call, status: "done" as const }
                    : call
                ),
                pendingApproval:
                  message.pendingApproval &&
                  !message.pendingApproval.resolvedChoice
                    ? { ...message.pendingApproval, resolvedChoice: "cancelled" }
                    : message.pendingApproval,
              }
            : message
        ),
      }))
    );
  }, [showToast]);

  const handleSteer = async (text: string) => {
    const requestId = activeRequestIdRef.current;
    const threadId = streamingThreadIdRef.current;
    if (!requestId || !threadId) return;
    setThreads((prev) =>
      prev.map((thread) =>
        thread.id !== threadId
          ? thread
          : {
              ...thread,
              messages: thread.messages.map((message) =>
                message.status === "streaming"
                  ? appendSteer(message, text)
                  : message
              ),
            }
      )
    );
    try {
      await invoke("steer_stream", { requestId, text });
      showToast("已向运行中的 Agent 追加指令");
    } catch (err) {
      // 没送到的插话要从轨迹里撤掉，不然看着像是已经生效
      setThreads((prev) =>
        prev.map((thread) =>
          thread.id !== threadId
            ? thread
            : {
                ...thread,
                messages: thread.messages.map((message) =>
                  message.status === "streaming"
                    ? {
                        ...message,
                        steeredNotes: (message.steeredNotes || []).filter(
                          (note) => note !== text
                        ),
                      }
                    : message
                ),
              }
        )
      );
      showToast(`插话没有送达：${errorText(err)}`);
    }
  };

  const handleDecideApproval = useCallback(
    async (approval: PendingApproval, choice: ApprovalChoice) => {
      const markResolved = (resolvedChoice: string | undefined) =>
        setThreads((prev) =>
          prev.map((thread) => ({
            ...thread,
            messages: thread.messages.map((message) =>
              message.pendingApproval?.approvalId === approval.approvalId
                ? {
                    ...message,
                    pendingApproval: message.pendingApproval
                      ? { ...message.pendingApproval, resolvedChoice }
                      : undefined,
                  }
                : message
            ),
          }))
        );
      // 先把卡片收起来，同一次审批不会被点第二下；服务端拒收时再放出来
      markResolved(choice);
      try {
        await invoke("respond_approval", {
          runId: approval.runId,
          approvalId: approval.approvalId,
          choice,
        });
      } catch (err) {
        markResolved(undefined);
        showToast(`审批没有送达：${errorText(err)}`);
      }
    },
    [showToast]
  );

  const handleForkFromHere = async (messageId: string) => {
    const thread = threadsRef.current.find(
      (t) => t.id === activeThreadIdRef.current
    );
    if (!thread || !thread.messages.some((m) => m.id === messageId)) return;
    if (thread.id === streamingThreadIdRef.current) {
      showToast("等这一轮回答结束后再派生分支");
      return;
    }
    const now = Date.now();
    const forked = forkThreadAt(thread, messageId, `th_${now}`, now);
    // 分支点就是对话末尾、而且对话挂在服务端会话上时，让服务端整份派生一份，新对话接在派生出的会话上。
    // 服务端没有这个接口就退回本地复制，新对话和原对话共用同一个会话。
    const atThreadEnd =
      thread.messages[thread.messages.length - 1]?.id === messageId;
    if (
      atThreadEnd &&
      thread.remoteSessionId &&
      connection?.capabilities?.supportsSessionsApi
    ) {
      try {
        const forkedSessionId = await invoke<string | null>("fork_session", {
          sessionId: thread.remoteSessionId,
          title: forked.title,
        });
        if (forkedSessionId) {
          forked.remoteSessionId = forkedSessionId;
          forked.lastResponseId = null;
        }
      } catch (err) {
        showToast(`服务端派生没有成功，改为在本地复制：${errorText(err)}`);
      }
    }
    setThreads((prev) => [forked, ...prev]);
    setActiveThreadId(forked.id);
    showToast("已派生出新的对话分支");
  };

  const handleContinueIncomplete = () => {
    const threadId = activeThreadIdRef.current;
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
    void handleSend("继续完成上一步数没有做完的部分，从中断的地方接着做");
  };

  // 工作目录和模型跟着对话走。还没有对话时先记成草稿，
  // 第一条消息建出对话时带过去，之后新开的对话又回到默认
  const handleSetWorkingDir = (dir: string | null) => {
    const value = dir?.trim() || null;
    const threadId = activeThreadIdRef.current;
    if (threadId && threadsRef.current.some((t) => t.id === threadId)) {
      setThreads((prev) =>
        prev.map((thread) =>
          thread.id === threadId ? { ...thread, workingDir: value } : thread
        )
      );
    } else {
      setDraftWorkingDir(value);
    }
  };

  const handleSetModelOverride = (id: string | null) => {
    const value = id?.trim() || null;
    const threadId = activeThreadIdRef.current;
    if (threadId && threadsRef.current.some((t) => t.id === threadId)) {
      setThreads((prev) =>
        prev.map((thread) =>
          thread.id === threadId ? { ...thread, modelOverride: value } : thread
        )
      );
    } else {
      setDraftModelOverride(value);
    }
  };

  const handleForkCurrentThread = () => {
    const thread = threadsRef.current.find(
      (t) => t.id === activeThreadIdRef.current
    );
    const last = thread?.messages[thread.messages.length - 1];
    if (!thread || !last) {
      showToast("当前对话还没有可以派生的回答");
      return;
    }
    void handleForkFromHere(last.id);
  };

  // 全局快捷键：⌘K 命令面板、⌘B 切换侧边栏、⌘N 新对话、⌘, 编辑配置、
  // Esc 停止生成，以及审批卡片上的 Y / S / A / N
  const keysRef = useLatest({
    cancel: () => void handleCancelStream(),
    newChat: handleNewChat,
    openConfig: () => void handleOpenConfig(),
    decide: (approval: PendingApproval, choice: ApprovalChoice) =>
      void handleDecideApproval(approval, choice),
  });
  const overlaysRef = useLatest({ paletteOpen, sidebarPeekOpen });

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey) {
        const key = e.key.toLowerCase();
        if (e.metaKey && key === "k") {
          e.preventDefault();
          setPaletteOpen((v) => !v);
        } else if (e.metaKey && key === "b") {
          e.preventDefault();
          setSidebarPeekOpen(false);
          setSidebarPinned((v) => !v);
        } else if (e.metaKey && key === "n") {
          e.preventDefault();
          setPaletteOpen(false);
          keysRef.current.newChat();
        } else if (e.metaKey && e.key === ",") {
          e.preventDefault();
          keysRef.current.openConfig();
        }
        return;
      }
      if (e.altKey) return;

      if (e.key === "Escape") {
        // 命令面板自己处理 Esc；悬停抽屉开着时先收抽屉
        if (overlaysRef.current.paletteOpen) return;
        if (activeRequestIdRef.current) {
          e.preventDefault();
          keysRef.current.cancel();
        } else if (overlaysRef.current.sidebarPeekOpen) {
          setSidebarPeekOpen(false);
        }
        return;
      }

      // 审批快捷键：输入法选词期间、或者正在输入框里打字时都不响应
      const approval = pendingApprovalRef.current;
      const choice = approval ? approvalChoiceForKey(e.key) : null;
      if (!approval || !choice) return;
      if (e.isComposing || e.keyCode === 229 || isTyping(e.target)) return;
      e.preventDefault();
      keysRef.current.decide(approval, choice);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const handleSend = async (
    text: string,
    attachments: ComposerAttachment[] = [],
    skillHint: string | null = null
  ) => {
    if (activeRequestIdRef.current) return;
    // 文本附件的正文跟在消息后面，图片单独走结构化字段
    const prompt = buildPrompt(text, attachments);
    const images = imagesOf(attachments);
    const textFiles = attachments.filter((item) => item.kind === "text");
    const draftCwd = draftWorkingDir;
    const draftModel = draftModelOverride;

    const now = Date.now();
    const selectedId = activeThreadIdRef.current;
    const existing = threads.find(
      (t) => t.id === selectedId && t.profileId === activeProfileId
    );
    if (selectedId && !existing && selectedId.startsWith("remote:")) {
      // 服务端会话的历史还在读取。这会儿发消息，读回来的记录会把新消息盖掉
      showToast("正在读取这段会话的历史，稍等一下再发送");
      return;
    }
    const targetThreadId = existing ? existing.id : `th_${now}`;
    if (!existing) {
      setActiveThreadId(targetThreadId);
      // 草稿已经落到这条新对话上，之后新开的对话回到默认
      setDraftWorkingDir(null);
      setDraftModelOverride(null);
    }

    let previousResponseId: string | null = null;
    let remoteSessionId: string | null = null;
    let workingDir: string | null = null;
    let modelOverride: string | null = null;
    let sessionKey = sessionKeyOf(targetThreadId);
    let conversationHistory: HistoryTurn[] = [];

    if (existing) {
      previousResponseId = existing.lastResponseId;
      remoteSessionId = existing.remoteSessionId ?? null;
      workingDir = existing.workingDir ?? null;
      modelOverride = existing.modelOverride ?? null;
      sessionKey = existing.sessionKey || sessionKeyOf(existing.id);
      if (needsHistorySeed(existing)) {
        conversationHistory = historyTurnsOf(existing.messages);
      }
    } else {
      workingDir = draftCwd;
      modelOverride = draftModel;
    }

    const userMessage: ChatMessage = {
      id: `u_${now}`,
      role: "user",
      content: text,
      images: images.length > 0 ? images.map((image) => image.dataUrl) : undefined,
      attachedFiles:
        textFiles.length > 0 ? textFiles.map((file) => file.name) : undefined,
      status: "done",
      createdAt: now,
    };
    const assistantMessageId = `a_${now + 1}`;
    const assistantMessage: ChatMessage = {
      id: assistantMessageId,
      role: "assistant",
      content: "",
      reasoning: "",
      toolCalls: [],
      status: "streaming",
      createdAt: now + 1,
    };

    setThreads((prev) => {
      const found = prev.some((t) => t.id === targetThreadId);
      if (!found) {
        const newThread: ChatThread = {
          id: targetThreadId,
          title: text.slice(0, 32),
          profileId: activeProfileId,
          sessionKey,
          workingDir,
          modelOverride,
          lastResponseId: null,
          messages: [userMessage, assistantMessage],
          updatedAt: now,
        };
        return [newThread, ...prev];
      }
      return prev.map((thread) =>
        thread.id === targetThreadId
          ? {
              ...thread,
              updatedAt: now,
              messages: [...thread.messages, userMessage, assistantMessage],
            }
          : thread
      );
    });

    const requestId = `req_${now}`;
    activeRequestIdRef.current = requestId;
    streamingThreadIdRef.current = targetThreadId;
    setActiveRequestId(requestId);
    streamingRef.current = true;
    cancelledReqIdRef.current = null;
    pendingTextRef.current = "";
    pendingReasoningRef.current = "";

    const patchMessage = (
      prev: ChatThread[],
      patch: (message: ChatMessage) => ChatMessage
    ) =>
      prev.map((thread) =>
        thread.id !== targetThreadId
          ? thread
          : {
              ...thread,
              messages: thread.messages.map((message) =>
                message.id === assistantMessageId ? patch(message) : message
              ),
            }
      );

    const flushPendingDeltas = () => {
      rafIdRef.current = null;
      const textChunk = pendingTextRef.current;
      const reasoningChunk = pendingReasoningRef.current;
      if (!textChunk && !reasoningChunk) return;
      pendingTextRef.current = "";
      pendingReasoningRef.current = "";
      setThreads((prev) =>
        patchMessage(prev, (message) => ({
          ...message,
          content: message.content + textChunk,
          reasoning: (message.reasoning || "") + reasoningChunk,
        }))
      );
    };

    const scheduleFlush = () => {
      if (rafIdRef.current === null) {
        rafIdRef.current = requestAnimationFrame(flushPendingDeltas);
      }
    };

    // 这一轮到此为止。completed、error 和取消只会生效一次
    let settled = false;
    const finish = () => {
      if (settled) return false;
      settled = true;
      flushPendingDeltas();
      activeRequestIdRef.current = null;
      streamingThreadIdRef.current = null;
      setActiveRequestId(null);
      streamingRef.current = false;
      streamJustEndedRef.current = true;
      return true;
    };

    const markFailed = (errorMessage: string, status: ChatMessage["status"]) =>
      setThreads((prev) =>
        patchMessage(prev, (message) => ({
          ...message,
          status,
          errorMessage,
          toolCalls: (message.toolCalls || []).map((call) =>
            call.status === "running" ? { ...call, status: "done" as const } : call
          ),
          pendingApproval:
            message.pendingApproval && !message.pendingApproval.resolvedChoice
              ? { ...message.pendingApproval, resolvedChoice: "cancelled" }
              : message.pendingApproval,
        }))
      );

    const onEvent = new Channel<StreamEvent>();
    onEvent.onmessage = (ev) => {
      // 取消之后才姗姗来迟的事件直接丢弃
      if (cancelledReqIdRef.current === requestId) return;
      switch (ev.type) {
        case "started": {
          // 响应 id 和会话 id 只记在消息与对话上。thread.lastResponseId 要等 completed 才提交：
          // 中途按 Esc 或断网时服务端没有落库，拿半截的 response id 续聊会报 400/404。
          setThreads((prev) =>
            prev.map((thread) =>
              thread.id !== targetThreadId
                ? thread
                : {
                    ...thread,
                    remoteSessionId:
                      ev.sessionId || thread.remoteSessionId || null,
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
          pendingTextRef.current += ev.delta;
          scheduleFlush();
          break;
        }
        case "reasoning_delta": {
          pendingReasoningRef.current += ev.delta;
          scheduleFlush();
          break;
        }
        case "tool_call_started": {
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
              return { ...message, toolCalls: list };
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
                  ? { ...call, output: ev.output, status: "done" as const }
                  : call
              ),
            }))
          );
          break;
        }
        case "approval_requested": {
          flushPendingDeltas();
          setThreads((prev) =>
            patchMessage(prev, (message) => ({
              ...message,
              pendingApproval: {
                runId: ev.runId,
                approvalId: ev.approvalId,
                toolName: ev.toolName,
                commandPreview: ev.commandPreview,
                detail: ev.detail,
              },
            }))
          );
          break;
        }
        case "approval_resolved": {
          setThreads((prev) =>
            patchMessage(prev, (message) =>
              message.pendingApproval?.approvalId === ev.approvalId
                ? {
                    ...message,
                    pendingApproval: {
                      ...message.pendingApproval,
                      // 用户自己点的那一下更准确，服务端的回执只在还没记录时才用
                      resolvedChoice:
                        message.pendingApproval.resolvedChoice || ev.choice,
                    },
                  }
                : message
            )
          );
          break;
        }
        case "usage": {
          setThreads((prev) =>
            patchMessage(prev, (message) => ({
              ...message,
              usage: {
                inputTokens: ev.inputTokens,
                outputTokens: ev.outputTokens,
                totalTokens: ev.totalTokens,
              },
            }))
          );
          break;
        }
        case "completed": {
          if (!finish()) return;
          setThreads((prev) =>
            prev.map((thread) => {
              if (thread.id !== targetThreadId) return thread;
              return {
                ...thread,
                // 只有这一轮真正跑完，响应 id 才能拿来续聊
                lastResponseId: ev.responseId || thread.lastResponseId,
                messages: thread.messages.map((message) =>
                  message.id === assistantMessageId
                    ? {
                        ...message,
                        responseId: ev.responseId || message.responseId,
                        runId: ev.runId || message.runId,
                        status: ev.incomplete ? "incomplete" : "done",
                        errorMessage: undefined,
                        toolCalls: (message.toolCalls || []).map((call) =>
                          call.status === "running"
                            ? { ...call, status: "done" as const }
                            : call
                        ),
                        pendingApproval:
                          message.pendingApproval &&
                          !message.pendingApproval.resolvedChoice
                            ? {
                                ...message.pendingApproval,
                                resolvedChoice: "ended",
                              }
                            : message.pendingApproval,
                      }
                    : message
                ),
              };
            })
          );
          break;
        }
        case "error": {
          if (!finish()) return;
          markFailed(ev.message, "error");
          break;
        }
      }
    };

    try {
      await invoke("send_message", {
        payload: {
          requestId,
          prompt,
          images,
          // 同一对话的各轮用同一个会话键，服务端据此把上下文归到一起
          sessionKey,
          previousResponseId,
          sessionId: remoteSessionId,
          conversationHistory,
          workingDir,
          modelOverride,
          skillHint,
        },
        onEvent,
      });
    } catch (err) {
      // 用户主动取消不算出错
      if (cancelledReqIdRef.current === requestId) return;
      if (!finish()) return;
      markFailed(errorText(err), "error");
    }
  };

  const localThreads = threads.filter((t) => t.profileId === activeProfileId);
  const currentThread =
    localThreads.find((t) => t.id === activeThreadId) || null;
  const currentMessages = currentThread?.messages || [];
  const isStageZeroEmpty = currentMessages.length === 0;
  const canUnlockHistoryNav = localThreads.length >= 2 || sidebarPinned;
  const canSteer = Boolean(connection?.capabilities?.supportsSteer);
  const activeWorkingDir = currentThread
    ? currentThread.workingDir ?? null
    : draftWorkingDir;
  const activeModelOverride = currentThread
    ? currentThread.modelOverride ?? null
    : draftModelOverride;
  const composerProps: Omit<ComposerProps, "centered"> = {
    familiarLevel: threads.length,
    isStreaming: Boolean(activeRequestId),
    canSteer,
    skills: catalog?.skills ?? [],
    workingDir: activeWorkingDir,
    modelOverride: activeModelOverride
      ? {
          id: activeModelOverride,
          label:
            catalog?.models.find((m) => m.id === activeModelOverride)?.label ??
            activeModelOverride,
        }
      : null,
    onSend: handleSend,
    onSteer: handleSteer,
    onCancel: handleCancelStream,
    onNotify: showToast,
    onOpenCommandPalette: () => setPaletteOpen(true),
    onForkCurrentThread: handleForkCurrentThread,
    onSetWorkingDir: handleSetWorkingDir,
    onSetModelOverride: handleSetModelOverride,
  };

  return (
    <div className="h-screen w-screen flex overflow-hidden bg-transparent text-zinc-900 dark:text-zinc-100">
      {/* 常驻态毛玻璃侧边栏（仅用户主动固定时占宽） */}
      {sidebarPinned && (
        <Sidebar
          mode="pinned"
          threads={localThreads}
          activeThreadId={currentThread?.id || null}
          onSelectThread={setActiveThreadId}
          onDeleteThread={handleDeleteThread}
          onTogglePin={() => setSidebarPinned(false)}
        />
      )}

      {/* 左边缘 10px 隐形悬停感应区：满 2 条历史会话后自动激活边缘抽屉 */}
      {!sidebarPinned && localThreads.length >= 2 && (
        <div
          onMouseEnter={() => setSidebarPeekOpen(true)}
          className="fixed left-0 top-11 bottom-0 w-2.5 z-30"
        />
      )}

      {/* 悬停态浮动毛玻璃抽屉 */}
      {!sidebarPinned && sidebarPeekOpen && localThreads.length >= 2 && (
        <Sidebar
          mode="floating"
          threads={localThreads}
          activeThreadId={currentThread?.id || null}
          onSelectThread={(id) => {
            setActiveThreadId(id);
            setSidebarPeekOpen(false);
          }}
          onDeleteThread={handleDeleteThread}
          onTogglePin={() => {
            setSidebarPeekOpen(false);
            setSidebarPinned(true);
          }}
          onMouseLeaveFloating={() => setSidebarPeekOpen(false)}
        />
      )}

      {/* 主舞台 */}
      <main className="flex-1 min-w-0 h-full flex flex-col bg-white/95 dark:bg-[#141416]/95 backdrop-blur-md">
        <TitleBar
          canShowSidebarToggle={canUnlockHistoryNav}
          sidebarPinned={sidebarPinned}
          onToggleSidebar={() => {
            setSidebarPeekOpen(false);
            setSidebarPinned((v) => !v);
          }}
          profiles={profiles}
          activeProfileId={activeProfileId}
          connection={connection}
          checkingHealth={checkingHealth}
          hasActiveMessages={!isStageZeroEmpty}
          onNewChat={handleNewChat}
          onOpenCommandPalette={() => setPaletteOpen(true)}
        />

        {isStageZeroEmpty ? (
          /* Stage 0：究极简洁居中聚焦态 */
          <div className="flex-1 flex flex-col items-center justify-center pb-[12vh] select-none">
            <h1 className="text-xl font-medium tracking-tight text-zinc-800 dark:text-zinc-200 mb-6">
              Hermes
            </h1>
            <Composer centered={true} {...composerProps} />
          </div>
        ) : (
          /* Stage 1+：沉浸阅读与底部输入流 */
          <>
            <MessageList
              messages={currentMessages}
              onDecideApproval={handleDecideApproval}
              onForkFromHere={handleForkFromHere}
              onContinueIncomplete={handleContinueIncomplete}
            />
            <Composer centered={false} {...composerProps} />
          </>
        )}
      </main>

      {/* Stage 2：隐形专家命令面板 (⌘K 或 /) */}
      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        profiles={profiles}
        activeProfileId={activeProfileId}
        connection={connection}
        threads={localThreads}
        sidebarPinned={sidebarPinned}
        onNewChat={handleNewChat}
        onToggleSidebarPin={() => setSidebarPinned((v) => !v)}
        onSelectProfile={handleSelectProfile}
        onSelectThread={setActiveThreadId}
        onRefreshHealth={refreshHealth}
        onOpenConfig={handleOpenConfig}
      />

      {/* 轻提示：插话送达、分支派生、请求没送达之类的一句话 */}
      {toast && (
        <div className="fixed top-12 left-1/2 -translate-x-1/2 z-[60] px-3.5 py-1.5 rounded-full bg-zinc-900/90 dark:bg-zinc-100/95 text-white dark:text-zinc-900 text-xs shadow-lg select-none pointer-events-none">
          {toast}
        </div>
      )}
    </div>
  );
};

export default App;
