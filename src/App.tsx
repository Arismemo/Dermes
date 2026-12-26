import React, { useState, useEffect, useRef, useCallback } from "react";
import { invoke, Channel } from "@tauri-apps/api/core";
import {
  BootstrapState,
  ChatMessage,
  ChatThread,
  ConnectionStatus,
  ProfilePublic,
  StreamEvent,
} from "./types";
import { Sidebar } from "./components/Sidebar";
import { TitleBar } from "./components/TitleBar";
import { MessageList } from "./components/MessageList";
import { Composer } from "./components/Composer";
import { CommandPalette } from "./components/CommandPalette";

const STORAGE_KEY = "hermes_lite_threads_v2";
// 空闲时写盘的防抖时间
const PERSIST_DEBOUNCE_MS = 400;

// 上次异常退出时正在生成的消息会带着 streaming 状态留在磁盘上，重新打开后永远转圈。
// 启动时统一收尾：流式中的消息标记为已中断，仍在运行的工具标记为完成；结构不对的条目直接丢掉。
function sanitizeStoredThreads(raw: unknown): ChatThread[] {
  if (!Array.isArray(raw)) return [];
  return (raw as ChatThread[])
    .filter((t) => t && typeof t === "object" && Array.isArray(t.messages))
    .map((t) => ({
      ...t,
      messages: (t.messages as ChatMessage[])
        .filter((m) => m && typeof m === "object")
        .map((m) => ({
          ...m,
          status: m.status === "streaming" ? ("cancelled" as const) : m.status,
          toolCalls: Array.isArray(m.toolCalls)
            ? m.toolCalls
                .filter((c) => c && typeof c === "object")
                .map((c) =>
                  c.status === "running" ? { ...c, status: "done" as const } : c
                )
            : m.toolCalls,
        })),
    }));
}

function loadStoredThreads(): ChatThread[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? sanitizeStoredThreads(JSON.parse(raw)) : [];
  } catch {
    return [];
  }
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

  const pendingTextRef = useRef("");
  const pendingReasoningRef = useRef("");
  const rafIdRef = useRef<number | null>(null);
  // 已被取消的请求：之后到达的残余事件一律丢弃，不能把"已取消"的状态再改回去
  const cancelledReqIdRef = useRef<string | null>(null);
  // 流进行期间不写 localStorage；流一结束立即写一次，其余时候空闲 400ms 防抖写
  const streamingRef = useRef(false);
  const streamJustEndedRef = useRef(false);
  const threadsRef = useRef(threads);

  useEffect(() => {
    threadsRef.current = threads;
  }, [threads]);

  useEffect(() => {
    if (streamingRef.current) return;
    const delay = streamJustEndedRef.current ? 0 : PERSIST_DEBOUNCE_MS;
    streamJustEndedRef.current = false;
    const timer = window.setTimeout(() => {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(threads));
      } catch {
        // 忽略超限写入错误
      }
    }, delay);
    return () => window.clearTimeout(timer);
  }, [threads]);

  // 关窗前来不及触发的防抖写入在这里补上
  useEffect(() => {
    const persist = () => {
      if (streamingRef.current) return;
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(threadsRef.current));
      } catch {
        // 忽略超限写入错误
      }
    };
    window.addEventListener("pagehide", persist);
    return () => window.removeEventListener("pagehide", persist);
  }, []);

  const refreshHealth = useCallback(async (silent = false) => {
    if (!silent) setCheckingHealth(true);
    try {
      const boot = await invoke<BootstrapState>("get_bootstrap_state");
      setProfiles(boot.profiles);
      setActiveProfileId(boot.activeProfileId);
      const status = await invoke<ConnectionStatus>("check_health");
      setConnection(status);
    } catch (err) {
      setConnection({
        ok: false,
        latencyMs: null,
        activeModel: "hermes-agent",
        error: String(err),
      });
    } finally {
      if (!silent) setCheckingHealth(false);
    }
  }, []);

  useEffect(() => {
    refreshHealth();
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
      setConnection(status);
    } catch (err) {
      setConnection({
        ok: false,
        latencyMs: null,
        activeModel: "hermes-agent",
        error: String(err),
      });
    } finally {
      setCheckingHealth(false);
    }
  };

  const handleNewChat = useCallback(() => {
    setActiveThreadId(null);
  }, []);

  const handleDeleteThread = (id: string) => {
    setThreads((prev) => {
      const next = prev.filter((t) => t.id !== id);
      if (activeThreadId === id) {
        setActiveThreadId(null);
      }
      return next;
    });
  };

  const handleOpenConfig = useCallback(async () => {
    await invoke("open_config_in_editor");
  }, []);

  const handleCancelStream = useCallback(async () => {
    if (!activeRequestId) return;
    const reqId = activeRequestId;
    // 先记下这次取消，残余事件从此失效
    cancelledReqIdRef.current = reqId;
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
    await invoke("cancel_stream", { requestId: reqId });
    setThreads((prev) =>
      prev.map((t) => ({
        ...t,
        messages: t.messages.map((m) =>
          m.status === "streaming"
            ? {
                ...m,
                status: "cancelled" as const,
                toolCalls: (m.toolCalls || []).map((c) => ({
                  ...c,
                  status: "done" as const,
                })),
              }
            : m
        ),
      }))
    );
  }, [activeRequestId]);

  // 全局键盘快捷键：⌘K 命令面板、⌘B 切换侧边栏、⌘N 新对话、⌘, 编辑配置、Esc 停止生成
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      } else if (e.metaKey && e.key.toLowerCase() === "b") {
        e.preventDefault();
        setSidebarPeekOpen(false);
        setSidebarPinned((v) => !v);
      } else if (e.metaKey && e.key.toLowerCase() === "n") {
        e.preventDefault();
        setPaletteOpen(false);
        handleNewChat();
      } else if (e.metaKey && e.key === ",") {
        e.preventDefault();
        handleOpenConfig();
      } else if (e.key === "Escape" && !paletteOpen && activeRequestId) {
        e.preventDefault();
        handleCancelStream();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeRequestId, paletteOpen, handleCancelStream, handleNewChat, handleOpenConfig]);

  const handleSend = async (prompt: string) => {
    if (activeRequestId) return;

    const now = Date.now();
    let threadId = activeThreadId;
    let previousResponseId: string | null = null;

    const existing = threads.find(
      (t) => t.id === threadId && t.profileId === activeProfileId
    );

    if (existing) {
      previousResponseId = existing.lastResponseId;
    } else {
      threadId = `th_${now}`;
      setActiveThreadId(threadId);
    }

    const userMsg: ChatMessage = {
      id: `u_${now}`,
      role: "user",
      content: prompt,
      status: "done",
      createdAt: now,
    };

    const assistantMsgId = `a_${now + 1}`;
    const assistantMsg: ChatMessage = {
      id: assistantMsgId,
      role: "assistant",
      content: "",
      reasoning: "",
      toolCalls: [],
      status: "streaming",
      createdAt: now + 1,
    };

    const targetThreadId = threadId!;
    setThreads((prev) => {
      const found = prev.some((t) => t.id === targetThreadId);
      if (!found) {
        const newThread: ChatThread = {
          id: targetThreadId,
          title: prompt.slice(0, 32),
          profileId: activeProfileId,
          lastResponseId: null,
          messages: [userMsg, assistantMsg],
          updatedAt: now,
        };
        return [newThread, ...prev];
      }
      return prev.map((t) =>
        t.id === targetThreadId
          ? {
              ...t,
              updatedAt: now,
              messages: [...t.messages, userMsg, assistantMsg],
            }
          : t
      );
    });

    const requestId = `req_${now}`;
    setActiveRequestId(requestId);
    streamingRef.current = true;
    cancelledReqIdRef.current = null;
    pendingTextRef.current = "";
    pendingReasoningRef.current = "";

    const flushPendingDeltas = () => {
      rafIdRef.current = null;
      const textChunk = pendingTextRef.current;
      const reasoningChunk = pendingReasoningRef.current;
      if (!textChunk && !reasoningChunk) return;
      pendingTextRef.current = "";
      pendingReasoningRef.current = "";

      setThreads((prev) =>
        prev.map((t) => {
          if (t.id !== targetThreadId) return t;
          return {
            ...t,
            messages: t.messages.map((m) =>
              m.id === assistantMsgId
                ? {
                    ...m,
                    content: m.content + textChunk,
                    reasoning: (m.reasoning || "") + reasoningChunk,
                  }
                : m
            ),
          };
        })
      );
    };

    const scheduleFlush = () => {
      if (rafIdRef.current === null) {
        rafIdRef.current = requestAnimationFrame(flushPendingDeltas);
      }
    };

    const onEvent = new Channel<StreamEvent>();
    onEvent.onmessage = (ev) => {
      // 取消之后才姗姗来迟的事件直接丢弃
      if (cancelledReqIdRef.current === requestId) return;
      switch (ev.type) {
        case "started": {
          // 只记在消息上。thread.lastResponseId 要等 completed 才提交：
          // 中途按 Esc 或断网时服务端没有落库，拿半截的 response id 续聊会报 400/404。
          setThreads((prev) =>
            prev.map((t) =>
              t.id !== targetThreadId
                ? t
                : {
                    ...t,
                    messages: t.messages.map((m) =>
                      m.id === assistantMsgId && ev.responseId
                        ? { ...m, responseId: ev.responseId }
                        : m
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
            prev.map((t) => {
              if (t.id !== targetThreadId) return t;
              return {
                ...t,
                messages: t.messages.map((m) => {
                  if (m.id !== assistantMsgId) return m;
                  const list = [...(m.toolCalls || [])];
                  const idx = list.findIndex((c) => c.callId === ev.callId);
                  if (idx >= 0) {
                    list[idx] = {
                      ...list[idx],
                      name: ev.name || list[idx].name,
                      arguments: ev.arguments || list[idx].arguments,
                    };
                  } else {
                    list.push({
                      callId: ev.callId,
                      name: ev.name,
                      arguments: ev.arguments,
                      status: "running",
                    });
                  }
                  return { ...m, toolCalls: list };
                }),
              };
            })
          );
          break;
        }
        case "tool_call_args_delta": {
          setThreads((prev) =>
            prev.map((t) => {
              if (t.id !== targetThreadId) return t;
              return {
                ...t,
                messages: t.messages.map((m) => {
                  if (m.id !== assistantMsgId) return m;
                  const list = (m.toolCalls || []).map((c) =>
                    c.callId === ev.callId
                      ? { ...c, arguments: c.arguments + ev.delta }
                      : c
                  );
                  return { ...m, toolCalls: list };
                }),
              };
            })
          );
          break;
        }
        case "tool_call_finished": {
          setThreads((prev) =>
            prev.map((t) => {
              if (t.id !== targetThreadId) return t;
              return {
                ...t,
                messages: t.messages.map((m) => {
                  if (m.id !== assistantMsgId) return m;
                  const list = (m.toolCalls || []).map((c) =>
                    c.callId === ev.callId
                      ? { ...c, output: ev.output, status: "done" as const }
                      : c
                  );
                  return { ...m, toolCalls: list };
                }),
              };
            })
          );
          break;
        }
        case "completed": {
          flushPendingDeltas();
          setActiveRequestId(null);
          streamingRef.current = false;
          streamJustEndedRef.current = true;
          setThreads((prev) =>
            prev.map((t) => {
              if (t.id !== targetThreadId) return t;
              return {
                ...t,
                lastResponseId: ev.responseId || t.lastResponseId,
                messages: t.messages.map((m) =>
                  m.id === assistantMsgId
                    ? {
                        ...m,
                        responseId: ev.responseId,
                        status: "done",
                        toolCalls: (m.toolCalls || []).map((c) => ({
                          ...c,
                          status: "done",
                        })),
                      }
                    : m
                ),
              };
            })
          );
          break;
        }
        case "error": {
          flushPendingDeltas();
          setActiveRequestId(null);
          streamingRef.current = false;
          streamJustEndedRef.current = true;
          setThreads((prev) =>
            prev.map((t) => {
              if (t.id !== targetThreadId) return t;
              return {
                ...t,
                messages: t.messages.map((m) =>
                  m.id === assistantMsgId
                    ? { ...m, status: "error", errorMessage: ev.message }
                    : m
                ),
              };
            })
          );
          break;
        }
      }
    };

    try {
      await invoke("send_message", {
        payload: {
          requestId,
          prompt,
          previousResponseId,
          // 同一对话的各轮用同一个会话键，服务端据此把上下文归到一起
          sessionKey: `hermes-lite-${targetThreadId}`,
          workingDir: null,
          modelOverride: null,
          skillHint: null,
        },
        onEvent,
      });
    } catch (err) {
      // 用户主动取消不算出错
      if (cancelledReqIdRef.current === requestId) return;
      flushPendingDeltas();
      setActiveRequestId(null);
      streamingRef.current = false;
      streamJustEndedRef.current = true;
      setThreads((prev) =>
        prev.map((t) => {
          if (t.id !== targetThreadId) return t;
          return {
            ...t,
            messages: t.messages.map((m) =>
              m.id === assistantMsgId
                ? { ...m, status: "error", errorMessage: String(err) }
                : m
            ),
          };
        })
      );
    }
  };

  const visibleThreads = threads.filter(
    (t) => t.profileId === activeProfileId
  );
  const currentThread =
    visibleThreads.find((t) => t.id === activeThreadId) || null;
  const currentMessages = currentThread?.messages || [];
  const isStageZeroEmpty = currentMessages.length === 0;
  const canUnlockHistoryNav = visibleThreads.length >= 2 || sidebarPinned;

  return (
    <div className="h-screen w-screen flex overflow-hidden bg-transparent text-zinc-900 dark:text-zinc-100">
      {/* 常驻态毛玻璃侧边栏（仅用户主动固定时占宽） */}
      {sidebarPinned && (
        <Sidebar
          mode="pinned"
          threads={visibleThreads}
          activeThreadId={currentThread?.id || null}
          onSelectThread={setActiveThreadId}
          onDeleteThread={handleDeleteThread}
          onTogglePin={() => setSidebarPinned(false)}
        />
      )}

      {/* 左边缘 10px 隐形悬停感应区：满 2 条历史会话后自动激活边缘抽屉 */}
      {!sidebarPinned && visibleThreads.length >= 2 && (
        <div
          onMouseEnter={() => setSidebarPeekOpen(true)}
          className="fixed left-0 top-11 bottom-0 w-2.5 z-30"
        />
      )}

      {/* 悬停态浮动毛玻璃抽屉 */}
      {!sidebarPinned && sidebarPeekOpen && visibleThreads.length >= 2 && (
        <Sidebar
          mode="floating"
          threads={visibleThreads}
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
            <Composer
              centered={true}
              familiarLevel={threads.length}
              isStreaming={Boolean(activeRequestId)}
              onSend={handleSend}
              onCancel={handleCancelStream}
              onOpenCommandPalette={() => setPaletteOpen(true)}
            />
          </div>
        ) : (
          /* Stage 1+：沉浸阅读与底部输入流 */
          <>
            <MessageList messages={currentMessages} />
            <Composer
              centered={false}
              familiarLevel={threads.length}
              isStreaming={Boolean(activeRequestId)}
              onSend={handleSend}
              onCancel={handleCancelStream}
              onOpenCommandPalette={() => setPaletteOpen(true)}
            />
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
        threads={visibleThreads}
        sidebarPinned={sidebarPinned}
        onNewChat={handleNewChat}
        onToggleSidebarPin={() => setSidebarPinned((v) => !v)}
        onSelectProfile={handleSelectProfile}
        onSelectThread={setActiveThreadId}
        onRefreshHealth={refreshHealth}
        onOpenConfig={handleOpenConfig}
      />
    </div>
  );
};

export default App;
