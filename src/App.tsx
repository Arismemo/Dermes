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

function loadStoredThreads(): ChatThread[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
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

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(threads));
    } catch {
      // 忽略超限写入错误
    }
  }, [threads]);

  const refreshHealth = useCallback(async () => {
    setCheckingHealth(true);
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
      setCheckingHealth(false);
    }
  }, []);

  useEffect(() => {
    refreshHealth();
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
    setActiveRequestId(null);
    await invoke("cancel_stream", { requestId: reqId });
    setThreads((prev) =>
      prev.map((t) => ({
        ...t,
        messages: t.messages.map((m) =>
          m.status === "streaming" ? { ...m, status: "cancelled" } : m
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
      switch (ev.type) {
        case "started": {
          setThreads((prev) =>
            prev.map((t) =>
              t.id === targetThreadId && ev.responseId
                ? { ...t, lastResponseId: ev.responseId }
                : t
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
        requestId,
        prompt,
        previousResponseId,
        onEvent,
      });
    } catch (err) {
      flushPendingDeltas();
      setActiveRequestId(null);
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
