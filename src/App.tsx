import React, { useState, useEffect, useRef, useCallback } from "react";
import { invoke, Channel } from "@tauri-apps/api/core";
import { Users } from "lucide-react";
import {
  BootstrapState,
  BotsWorkspaceState,
  BotSummary,
  ChatMessage,
  ChatThread,
  ComposerAttachment,
  ConnectionStatus,
  PendingApproval,
  ProfilePublic,
  RemoteMessageItem,
  RemoteSessionSummary,
  StreamEvent,
  WorkspaceCatalog,
} from "./types";
import {
  ApprovalChoice,
  HistoryTurn,
  bindServerFork,
  forkThreadAt,
  historyTurnsOf,
  needsHistorySeed,
  pendingApprovalOf,
  sanitizeStoredThreads,
  sessionKeyOf,
  settleTurn,
  withRequestedApproval,
} from "./lib/threads";
import {
  botAccentHex,
  botById,
  buildRoundtablePrompt,
  canonicalThreadId,
  ensureCanonicalBotThread,
  isRoundtableThread,
  runRoundtable,
  showBotRoster,
  type RoundtableStop,
} from "./lib/bots";
import { buildPrompt, imagesOf } from "./lib/attachments";
import { Sidebar } from "./components/Sidebar";
import { TitleBar } from "./components/TitleBar";
import { MessageList } from "./components/MessageList";
import { Composer, type ComposerProps } from "./components/Composer";
import { CommandPalette } from "./components/CommandPalette";
import { JobsSheet } from "./components/JobsSheet";
import { BotsSheet } from "./components/BotsSheet";
import { RoundtableModal } from "./components/RoundtableModal";

const STORAGE_KEY = "dermes_threads_v1";
// 改名前的存储键。新键下还没有数据时按顺序读它们，之后写回新键
const LEGACY_STORAGE_KEYS = ["hermes_lite_threads_v2", "hermes_lite_threads_v1"];
// 在本地移除过、不再列出来的服务端会话
const HIDDEN_SESSIONS_KEY = "dermes_hidden_sessions_v1";
// 空闲时写盘的防抖时间
const PERSIST_DEBOUNCE_MS = 400;
const TOAST_MS = 2400;
// 从服务端会话列表点开的对话，id 用这个前缀
const REMOTE_THREAD_PREFIX = "remote:";

// 服务端会话来源的短标。侧栏里标题旁边只放得下两三个字母
const SOURCE_LABELS: Record<string, string> = {
  cli: "CLI",
  tui: "CLI",
  terminal: "CLI",
  local: "CLI",
  telegram: "TG",
  cron: "CRON",
  slack: "SLACK",
  feishu: "FS",
  lark: "FS",
  discord: "DC",
  whatsapp: "WA",
  signal: "SG",
  email: "MAIL",
  web: "WEB",
  desktop: "DESK",
  api: "api",
  api_server: "api",
};

function sourceLabel(source: string): string {
  const key = source.trim().toLowerCase();
  return SOURCE_LABELS[key] ?? key.slice(0, 4).toUpperCase();
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function loadStoredThreads(): ChatThread[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return sanitizeStoredThreads(JSON.parse(raw));
  } catch {
    // 新键下的数据读不出来，退回旧键
  }
  for (const key of LEGACY_STORAGE_KEYS) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const threads = sanitizeStoredThreads(JSON.parse(raw));
      // 顺手搬到新键下，旧键原样留着
      persistThreads(threads);
      return threads;
    } catch {
      // 这一份也读不出来就试下一个
    }
  }
  return [];
}

function loadHiddenSessions(): string[] {
  try {
    const raw = localStorage.getItem(HIDDEN_SESSIONS_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.filter((id): id is string => typeof id === "string")
      : [];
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

/**
 * 只是服务端会话的镜像：里面的消息全是从服务端读回来的，
 * 用户没有在桌面端往里说过话。
 */
function isMirrorThread(thread: ChatThread): boolean {
  return thread.messages.every((message) => message.id.startsWith("rm_"));
}

function remoteStubOf(
  session: RemoteSessionSummary,
  profileId: string
): ChatThread {
  return {
    id: `${REMOTE_THREAD_PREFIX}${session.id}`,
    title: session.title || "新对话",
    profileId,
    sessionKey: sessionKeyOf(`remote-${session.id}`),
    remoteSessionId: session.id,
    source: sourceLabel(session.source),
    lastResponseId: null,
    messages: [],
    updatedAt: session.updatedAtMs || 0,
  };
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

/** 总是拿到最新一次渲染的值，给只注册一次的事件回调和异步流程用 */
function useLatest<T>(value: T) {
  const ref = useRef(value);
  useEffect(() => {
    ref.current = value;
  });
  return ref;
}

/** 发起一轮流式回答要的东西。消息怎么续接（响应链、会话 id、补种的历史）由调用方定好 */
interface TurnRequest {
  requestId: string;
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
  modelOverride: string | null;
  skillHint: string | null;
  /** 发给哪位专家分身，null 就是 default */
  botId: string | null;
}

/** 一轮流式回答结束时的情况 */
interface TurnOutcome {
  /** 已经生成出来的正文 */
  text: string;
  /** 用户按 Esc 打断的 */
  aborted: boolean;
  /** 出错时的原因 */
  error: string | null;
}

/** 发起一场圆桌讨论时，用户的这一问 */
interface RoundtableInput {
  /** 用户敲的原文，里面的 @点名 决定谁先说 */
  text: string;
  /** 带上附件正文的完整提问，各位成员看到的是这一份 */
  prompt: string;
  textFiles: ComposerAttachment[];
  images: { name: string; dataUrl: string }[];
  now: number;
}

export const App: React.FC = () => {
  // 默认不展开常驻侧边栏，保证首屏极致纯净
  const [sidebarPinned, setSidebarPinned] = useState(false);
  const [sidebarPeekOpen, setSidebarPeekOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteQuery, setPaletteQuery] = useState("");
  const [jobsOpen, setJobsOpen] = useState(false);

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
  // 在本地移除过的服务端会话，不再混进列表
  const [hiddenRemoteIds, setHiddenRemoteIds] = useState<string[]>(
    loadHiddenSessions
  );
  // 正在读取历史的服务端会话
  const [loadingRemoteIds, setLoadingRemoteIds] = useState<string[]>([]);
  // 还没有对话时先记着工作目录和模型，等第一条消息建出对话再落到对话上
  const [draftWorkingDir, setDraftWorkingDir] = useState<string | null>(null);
  const [draftModelOverride, setDraftModelOverride] = useState<string | null>(
    null
  );

  // 当前节点上的专家分身。取到之前是 null：这会儿按只有 default 处理，
  // 花名册、@分身补全、圆桌这些一概不出现，界面和以前一样
  const [botsWorkspace, setBotsWorkspace] = useState<BotsWorkspaceState | null>(
    null
  );
  // 接下来这段对话发给哪位专家分身。跟着选中的对话走；没有选中对话时，
  // 新开的对话也归在它名下
  const [activeBotId, setActiveBotId] = useState<string>("default");
  const [botsSheetOpen, setBotsSheetOpen] = useState(false);
  const [roundtableOpen, setRoundtableOpen] = useState(false);
  // 正在生成的这一轮属于哪位分身，侧栏花名册里它的色点会呼吸
  const [streamingBotId, setStreamingBotId] = useState<string | null>(null);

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
  // 上次看到每个服务端会话有多少条消息，用来发现别的平台上又往前聊过的会话
  const sessionCountsRef = useRef(new Map<string, number>());
  const activeBotIdRef = useRef("default");
  const botsSeqRef = useRef(0);
  const botsEscapeGuardRef = useRef<() => boolean>(() => false);
  // 正在进行的这一场圆桌。Esc 之后记下"用户叫停了"，调度器在请下一位发言之前看到就收场。
  // 给各位成员看的讨论记录也记在这里
  const roundtableRef = useRef<{
    threadId: string;
    cancelled: boolean;
    transcript: ChatMessage[];
  } | null>(null);
  // 发送前的准备（给永久 Bot Chat 绑会话）期间不算空闲，连按回车不会发出两条
  const sendPendingRef = useRef(false);
  // 正在进行的"绑定永久 Bot Chat"请求，按节点和分身各留一份
  const botChatBindsRef = useRef(new Map<string, Promise<string | null>>());

  const activeProfileIdRef = useLatest(activeProfileId);
  const catalogRef = useLatest(catalog);
  const botsRef = useLatest(botsWorkspace);
  const connectionRef = useLatest(connection);

  useEffect(() => {
    threadsRef.current = threads;
    pendingApprovalRef.current =
      pendingApprovalOf(threads, streamingThreadIdRef.current) || null;
  }, [threads]);

  useEffect(() => {
    activeThreadIdRef.current = activeThreadId;
  }, [activeThreadId]);

  useEffect(() => {
    try {
      localStorage.setItem(HIDDEN_SESSIONS_KEY, JSON.stringify(hiddenRemoteIds));
    } catch {
      // 写不下来次最多是重新列出来，不值得打扰用户
    }
  }, [hiddenRemoteIds]);

  const showToast = useCallback((text: string) => {
    setToast(text);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => setToast(null), TOAST_MS);
  }, []);

  // 切换接下来对话发给哪位专家分身。ref 同步更新，紧接着的异步流程里读到的就是新值
  const switchActiveBot = (botId: string) => {
    activeBotIdRef.current = botId;
    setActiveBotId(botId);
  };

  // 流结束那一下也要触发：圆桌散场时对话内容没有再变，只盯着对话的话最后一次写盘会漏掉
  useEffect(() => {
    if (streamingRef.current) return;
    const delay = streamJustEndedRef.current ? 0 : PERSIST_DEBOUNCE_MS;
    streamJustEndedRef.current = false;
    const timer = window.setTimeout(() => persistThreads(threads), delay);
    return () => window.clearTimeout(timer);
  }, [threads, activeRequestId]);

  // 启动时清洗过的对话马上写回去，别让"还在生成"的旧状态一直留在磁盘上。
  // 还没有任何对话时不写：新键一有内容，下次启动就不再去读旧键了。
  // 关窗前来不及触发的防抖写入也在这里补上
  useEffect(() => {
    if (threads.length > 0) persistThreads(threads);
    const persist = () => {
      if (streamingRef.current) return;
      persistThreads(threadsRef.current);
    };
    window.addEventListener("pagehide", persist);
    return () => window.removeEventListener("pagehide", persist);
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

  // 读取一个服务端会话的消息记录，第一次点开时才读。
  // 读不出来也把这个对话留出来：服务端记得上下文，照样能接着聊。
  // threadId 和 botId 是给分身的永久主对话用的：读回来的记录写进那段对话，请求走分身自己的作用域。
  // 不给就是服务端会话列表里的一段对话
  const loadRemoteThread = useCallback(
    async (
      sessionId: string,
      options: {
        silent?: boolean;
        threadId?: string;
        botId?: string | null;
      } = {}
    ) => {
      const threadId = options.threadId ?? `${REMOTE_THREAD_PREFIX}${sessionId}`;
      const profileId = activeProfileIdRef.current;
      if (!options.silent) {
        setLoadingRemoteIds((prev) =>
          prev.includes(sessionId) ? prev : [...prev, sessionId]
        );
      }
      try {
        const items = await invoke<RemoteMessageItem[]>("load_remote_session", {
          sessionId,
          botId: options.botId ?? null,
        });
        // 读取期间切过节点的话，这份记录已经不属于当前节点了
        if (activeProfileIdRef.current !== profileId) return;
        const loaded: ChatMessage[] = items.map((item, index) => ({
          id: `rm_${index}`,
          role: item.role === "user" ? "user" : "assistant",
          content: item.content,
          status: "done",
          createdAt: item.createdAtMs || Date.now(),
        }));
        setThreads((prev) => {
          const existing = prev.find((t) => t.id === threadId);
          if (existing) {
            // 用户已经在这里接着聊过的对话不动：里面的工具轨迹和附件只有本地有
            if (!isMirrorThread(existing)) return prev;
            return prev.map((t) =>
              t.id === threadId ? { ...t, messages: loaded } : t
            );
          }
          const summary = catalogRef.current?.remoteSessions.find(
            (s) => s.id === sessionId
          );
          if (!summary) return prev;
          return [{ ...remoteStubOf(summary, profileId), messages: loaded }, ...prev];
        });
      } catch (err) {
        if (activeProfileIdRef.current !== profileId) return;
        setThreads((prev) => {
          if (prev.some((t) => t.id === threadId)) return prev;
          const summary = catalogRef.current?.remoteSessions.find(
            (s) => s.id === sessionId
          );
          return summary ? [remoteStubOf(summary, profileId), ...prev] : prev;
        });
        if (!options.silent) showToast(`读取服务端会话失败：${errorText(err)}`);
      } finally {
        if (!options.silent) {
          setLoadingRemoteIds((prev) => prev.filter((id) => id !== sessionId));
        }
      }
    },
    [activeProfileIdRef, catalogRef, showToast]
  );

  const applyCatalog = useCallback(
    (result: WorkspaceCatalog) => {
      setCatalog(result);
      // 已经不在服务端上的会话，不用一直记着"被移除过"
      if (result.remoteSessions.length > 0) {
        setHiddenRemoteIds((prev) =>
          prev.filter((id) => result.remoteSessions.some((s) => s.id === id))
        );
      }
      // 别的平台上又往前聊过的会话：本地只是镜像、没插过话的，悄悄跟上
      const grown: string[] = [];
      for (const session of result.remoteSessions) {
        const known = sessionCountsRef.current.get(session.id);
        sessionCountsRef.current.set(session.id, session.messageCount);
        const thread = threadsRef.current.find(
          (t) => t.id === `${REMOTE_THREAD_PREFIX}${session.id}`
        );
        if (
          known !== undefined &&
          session.messageCount > known &&
          thread &&
          isMirrorThread(thread)
        ) {
          grown.push(session.id);
        }
      }
      for (const sessionId of grown) {
        void loadRemoteThread(sessionId, { silent: true });
      }
    },
    [loadRemoteThread]
  );

  // 技能、模型和服务端会话列表在后台静默拉取。只是锦上添花的东西：
  // 拉不到就当没有，绝不反过来动连接状态。
  const refreshCatalog = useCallback(async () => {
    catalogSeqRef.current += 1;
    const seq = catalogSeqRef.current;
    try {
      const result = await invoke<WorkspaceCatalog>("fetch_workspace_catalog");
      // 期间切过节点的话，这份目录已经不属于当前节点了
      if (catalogSeqRef.current === seq) applyCatalog(result);
    } catch {
      // 取不到目录不影响聊天
    }
  }, [applyCatalog]);

  // 专家分身表和目录一起在后台取。取不到就当这个节点只有 default，聊天照常
  const refreshBots = useCallback(async () => {
    const profileId = activeProfileIdRef.current;
    botsSeqRef.current += 1;
    const seq = botsSeqRef.current;
    try {
      const result = await invoke<BotsWorkspaceState>("fetch_bots_workspace");
      // 期间刷新过、或者切过节点的话，这份分身表已经过时了
      if (botsSeqRef.current !== seq || activeProfileIdRef.current !== profileId) {
        return;
      }
      setBotsWorkspace(result);
      // 当前这位分身已经不在节点上了（在别处删掉的），回到 default
      if (!result.bots.some((bot) => bot.id === activeBotIdRef.current)) {
        switchActiveBot("default");
      }
    } catch {
      // 取不到分身表不影响聊天
    }
  }, [activeProfileIdRef]);

  // 把分身的永久主对话绑到服务端上标题为 "Bot Chat" 的会话上，返回会话 id。
  // 节点没有会话接口时返回 null；别的原因绑不上就把原因抛出来
  const bindBotChat = useCallback(
    (botId: string): Promise<string | null> => {
      const profileId = activeProfileIdRef.current;
      const key = `${profileId}:${botId}`;
      // 同一位分身的绑定不并发：两个请求都查不到会话的话，会建出两个 "Bot Chat"
      const inFlight = botChatBindsRef.current.get(key);
      if (inFlight) return inFlight;
      const task = (async () => {
        if (!connectionRef.current?.capabilities?.supportsSessionsApi) return null;
        const sessionId = await invoke<string>("ensure_bot_chat", {
          botId: botId === "default" ? null : botId,
        });
        // 绑定期间切过节点的话，这个会话已经不属于当前节点了
        if (activeProfileIdRef.current === profileId) {
          setThreads((prev) =>
            prev.map((t) =>
              t.id === canonicalThreadId(profileId, botId)
                ? { ...t, remoteSessionId: sessionId }
                : t
            )
          );
        }
        return sessionId;
      })();
      botChatBindsRef.current.set(key, task);
      // 成了败了都忘掉，下次要绑再发一次
      task.then(
        () => botChatBindsRef.current.delete(key),
        () => botChatBindsRef.current.delete(key)
      );
      return task;
    },
    [connectionRef, activeProfileIdRef]
  );

  const refreshHealth = useCallback(
    async (silent = false) => {
      if (!silent) setCheckingHealth(true);
      try {
        const boot = await invoke<BootstrapState>("get_bootstrap_state");
        setProfiles(boot.profiles);
        setActiveProfileId(boot.activeProfileId);
        const status = await invoke<ConnectionStatus>("check_health");
        setConnection(status);
        if (status.ok) {
          void refreshCatalog();
          void refreshBots();
        }
      } catch (err) {
        setConnection(failedConnection(err));
      } finally {
        if (!silent) setCheckingHealth(false);
      }
    },
    [failedConnection, refreshCatalog, refreshBots]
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
    // 上一个节点的会话列表、分身表不能挂在下一个节点名下
    setCatalog(null);
    setBotsWorkspace(null);
    switchActiveBot("default");
    botsSeqRef.current += 1;
    sessionCountsRef.current.clear();
    setCheckingHealth(true);
    try {
      const status = await invoke<ConnectionStatus>("switch_profile", {
        profileId,
      });
      setConnection(status);
      if (status.ok) {
        void refreshCatalog();
        void refreshBots();
      }
    } catch (err) {
      setConnection(failedConnection(err));
    } finally {
      setCheckingHealth(false);
    }
  };

  const handleNewChat = useCallback(() => {
    setActiveThreadId(null);
  }, []);

  // 点一位专家分身：打开它的永久主对话。第一次进来先绑到服务端上标题为 "Bot Chat" 的会话，
  // 会话里已经有记录的话（在别处聊过，或者本地存储清过）顺手读回来
  const handleSelectBot = useCallback(
    async (botId: string) => {
      const profileId = activeProfileIdRef.current;
      switchActiveBot(botId);
      const { thread, nextThreads } = ensureCanonicalBotThread(
        threadsRef.current,
        profileId,
        { id: botId }
      );
      if (nextThreads !== threadsRef.current) setThreads(nextThreads);
      setActiveThreadId(thread.id);
      setSidebarPeekOpen(false);
      if (thread.remoteSessionId) return;
      try {
        const sessionId = await bindBotChat(botId);
        if (!sessionId) return;
        if (thread.messages.length === 0) {
          await loadRemoteThread(sessionId, {
            threadId: thread.id,
            botId,
            silent: true,
          });
        }
      } catch (err) {
        showToast(
          `${botId === "default" ? "主控分身" : `@${botId}`} 的永久 Bot Chat 没有接上：${errorText(err)}`
        );
      }
    },
    [bindBotChat, loadRemoteThread, showToast]
  );

  // 删掉一位分身后，它的永久主对话没有去处了，一并收走
  const handleBotDeleted = (botId: string) => {
    const threadId = canonicalThreadId(activeProfileIdRef.current, botId);
    setThreads((prev) => prev.filter((t) => t.id !== threadId));
    if (activeThreadIdRef.current === threadId) setActiveThreadId(null);
  };

  // 发起一场圆桌：建一段记着与会分身的空对话，把问题发进去讨论就开始
  const handleStartRoundtable = (title: string, participantBotIds: string[]) => {
    if (activeRequestIdRef.current) {
      showToast("等这一轮回答结束后再发起圆桌");
      return;
    }
    const now = Date.now();
    const thread: ChatThread = {
      id: `th_${now}`,
      title,
      profileId: activeProfileIdRef.current,
      participantBotIds,
      sessionKey: sessionKeyOf(`th_${now}`),
      lastResponseId: null,
      messages: [],
      updatedAt: now,
    };
    setThreads((prev) => [thread, ...prev]);
    setActiveThreadId(thread.id);
    switchActiveBot("default");
    setSidebarPeekOpen(false);
  };

  const handleOpenConfig = useCallback(async () => {
    await invoke("open_config_in_editor");
  }, []);

  const openPalette = useCallback((query = "") => {
    setPaletteQuery(query);
    setPaletteOpen(true);
  }, []);

  const openBotsSheet = useCallback(() => setBotsSheetOpen(true), []);

  const openRoundtable = () => {
    if (activeRequestIdRef.current) {
      showToast("等这一轮回答结束后再发起圆桌");
      return;
    }
    setRoundtableOpen(true);
  };

  const handleSelectThread = (id: string) => {
    const thread = threadsRef.current.find((t) => t.id === id);
    // 对话发给哪位专家分身，跟着选中的对话走
    switchActiveBot(thread?.botId ?? "default");
    setActiveThreadId(id);
    setSidebarPeekOpen(false);
    if (!id.startsWith(REMOTE_THREAD_PREFIX)) {
      // 永久主对话已经绑上了会话、本地却还是空的：上次的历史没读回来，再读一次
      if (thread?.isCanonicalBotChat && thread.remoteSessionId && thread.messages.length === 0) {
        void loadRemoteThread(thread.remoteSessionId, {
          threadId: thread.id,
          botId: thread.botId ?? null,
          silent: true,
        });
      }
      return;
    }
    // 服务端会话点开时才去读消息记录
    if (threadsRef.current.some((t) => t.id === id)) return;
    void loadRemoteThread(id.slice(REMOTE_THREAD_PREFIX.length));
  };

  const handleDeleteThread = (id: string) => {
    if (id === streamingThreadIdRef.current) {
      showToast("这一轮还在生成，先按 Esc 停止再删除");
      return;
    }
    const sessionId = threadsRef.current.find((t) => t.id === id)?.remoteSessionId;
    setThreads((prev) => prev.filter((t) => t.id !== id));
    if (activeThreadIdRef.current === id) {
      setActiveThreadId(null);
    }
    if (sessionId) {
      // 服务端上的会话不删：别的平台可能还在用。只是从这里不再列出来
      setHiddenRemoteIds((prev) =>
        prev.includes(sessionId) ? prev : [...prev, sessionId]
      );
      showToast("已从列表移除，服务端上的会话原样保留");
    }
  };

  // 这一轮生成结束：放开输入框，之后写盘不再推迟
  const releaseStream = useCallback(() => {
    // 没来得及渲染的增量帧一并作废，否则下一帧会把已经结束的消息继续往下写
    if (rafIdRef.current !== null) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    activeRequestIdRef.current = null;
    streamingThreadIdRef.current = null;
    setActiveRequestId(null);
    setStreamingBotId(null);
    streamingRef.current = false;
    streamJustEndedRef.current = true;
  }, []);

  // 按下 Esc：停掉正在生成的那一轮。圆桌进行中的话，整场一起叫停
  const handleCancelStream = useCallback(async () => {
    const requestId = activeRequestIdRef.current;
    if (!requestId) return;
    // 先记下这次取消，残余事件从此失效
    cancelledReqIdRef.current = requestId;
    releaseStream();
    pendingTextRef.current = "";
    pendingReasoningRef.current = "";
    // 调度器在请下一位发言之前会看到它，不再往下进行
    if (roundtableRef.current) roundtableRef.current.cancelled = true;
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
  }, [releaseStream, showToast]);

  const handleSteer = async (text: string) => {
    const requestId = activeRequestIdRef.current;
    const threadId = streamingThreadIdRef.current;
    if (!requestId || !threadId) return;
    const setSteeredNotes = (map: (notes: string[]) => string[]) =>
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
                        steeredNotes: map(message.steeredNotes || []),
                      }
                    : message
                ),
              }
        )
      );
    setSteeredNotes((notes) => [...notes, text]);
    try {
      await invoke("steer_stream", { requestId, text });
      // 圆桌进行中的话，后面发言的成员也要看到这句插话
      roundtableRef.current?.transcript.push({
        id: "",
        role: "user",
        content: text,
        status: "done",
        createdAt: Date.now(),
      });
      showToast("已向运行中的 Agent 追加指令");
    } catch (err) {
      // 没送到的插话要从轨迹里撤掉，不然看着像是已经生效
      setSteeredNotes((notes) => notes.filter((note) => note !== text));
      showToast(`插话没有送达：${errorText(err)}`);
    }
  };

  // 一张审批属于哪位专家分身的任务：圆桌里记在发言上，其余看对话发给谁
  const botOfApproval = (approvalId: string): string | null => {
    for (const thread of threadsRef.current) {
      const message = thread.messages.find(
        (item) =>
          item.pendingApproval?.approvalId === approvalId ||
          item.approvalHistory?.some(
            (record) => record.approvalId === approvalId
          )
      );
      if (!message) continue;
      const botId = message.authorBotId ?? thread.botId ?? "default";
      return botId === "default" ? null : botId;
    }
    return null;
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
          // 请求要打到这位分身自己的作用域下，不带就是 default 的
          botId: botOfApproval(approval.approvalId),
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
    let forked = forkThreadAt(thread, messageId, `th_${Date.now()}`, Date.now());
    // 圆桌的分支是一段普通对话：成员的响应链接不上，第一轮带着讨论记录补种
    if (isRoundtableThread(thread)) {
      forked = {
        ...forked,
        lastResponseId: null,
        seedHistoryOnce: historyTurnsOf(forked.messages).length > 0,
      };
    }
    // 分支点就是对话末尾、而且对话挂在服务端会话上时，让服务端整份派生一份，新对话接在派生出的会话上。
    // 服务端没有这个接口、或者派生失败，就退回本地：分支不带原会话 id，第一轮用历史补种，
    // 在分支里说的话不会写进原会话。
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
          // 分支还是同一位专家分身的对话，服务端也在它的作用域下派生
          botId: thread.botId && thread.botId !== "default" ? thread.botId : null,
        });
        if (forkedSessionId) {
          forked = bindServerFork(forked, forkedSessionId);
          void refreshCatalog();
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
  const overrideFor = (value: string | null, field: "workingDir" | "modelOverride") => {
    const threadId = activeThreadIdRef.current;
    if (threadId && threadsRef.current.some((t) => t.id === threadId)) {
      setThreads((prev) =>
        prev.map((thread) =>
          thread.id === threadId ? { ...thread, [field]: value } : thread
        )
      );
    } else if (field === "workingDir") {
      setDraftWorkingDir(value);
    } else {
      setDraftModelOverride(value);
    }
  };

  const handleSetWorkingDir = (dir: string | null) =>
    overrideFor(dir?.trim() || null, "workingDir");

  const handleSetModelOverride = (id: string | null) =>
    overrideFor(id?.trim() || null, "modelOverride");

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
    openPalette: () => openPalette(),
    decide: (approval: PendingApproval, choice: ApprovalChoice) =>
      void handleDecideApproval(approval, choice),
  });
  const overlaysRef = useLatest({
    paletteOpen,
    botsSheetOpen,
    roundtableOpen,
    jobsOpen,
    sidebarPeekOpen,
  });
  // 定时任务面板的新建栏、确认删除要先于面板本身收起；专家分身面板的编辑表单也是。
  // 面板把判断登记在这里，全局 Esc 来问一声
  const jobsEscapeGuardRef = useRef<() => boolean>(() => false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey) {
        const key = e.key.toLowerCase();
        if (e.metaKey && key === "k") {
          e.preventDefault();
          if (overlaysRef.current.paletteOpen) {
            setPaletteOpen(false);
          } else {
            keysRef.current.openPalette();
          }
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
        // 命令面板自己处理 Esc；其余的浮层从上往下，一下关一层
        if (overlaysRef.current.paletteOpen) return;
        if (overlaysRef.current.botsSheetOpen) {
          // 编辑表单还开着：这一下只退回列表
          if (botsEscapeGuardRef.current()) return;
          setBotsSheetOpen(false);
          return;
        }
        if (overlaysRef.current.roundtableOpen) {
          setRoundtableOpen(false);
          return;
        }
        if (overlaysRef.current.jobsOpen) {
          // 新建栏或确认删除还开着：这一下只收起它们
          if (jobsEscapeGuardRef.current()) return;
          setJobsOpen(false);
          return;
        }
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
  }, [keysRef, overlaysRef]);

  // 发起一轮流式回答并等它结束。用户消息由调用方先追加进对话，
  // 事件到达后写进 request.assistantMessage 这条占位回答。
  // speaker 为真是圆桌里一位成员的发言：整场圆桌算一次"正在生成"，各棒之间不放开输入框，
  // 等散场再由发起方收尾
  const streamTurn = async (
    request: TurnRequest,
    options: { speaker?: boolean } = {}
  ): Promise<TurnOutcome> => {
    const { threadId, assistantMessage, requestId } = request;
    const assistantMessageId = assistantMessage.id;
    let text = "";
    let failure: string | null = null;

    activeRequestIdRef.current = requestId;
    streamingThreadIdRef.current = threadId;
    setActiveRequestId(requestId);
    setStreamingBotId(request.botId);
    streamingRef.current = true;
    cancelledReqIdRef.current = null;
    pendingTextRef.current = "";
    pendingReasoningRef.current = "";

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
      if (!options.speaker) releaseStream();
      return true;
    };

    const markFailed = (errorMessage: string) =>
      setThreads((prev) =>
        patchMessage(prev, (message) => ({
          ...message,
          status: "error",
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
          text += ev.delta;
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
            patchMessage(prev, (message) =>
              withRequestedApproval(message, {
                runId: ev.runId,
                approvalId: ev.approvalId,
                toolName: ev.toolName,
                commandPreview: ev.commandPreview,
                detail: ev.detail,
              })
            )
          );
          break;
        }
        case "approval_resolved": {
          // 回执可能来晚：刚归档的那一条也按它补上结论
          const settle = (approval: PendingApproval): PendingApproval =>
            approval.approvalId === ev.approvalId
              ? {
                  ...approval,
                  // 用户自己点的那一下更准确，服务端的回执只在还没记录时才用
                  resolvedChoice: approval.resolvedChoice || ev.choice,
                }
              : approval;
          setThreads((prev) =>
            patchMessage(prev, (message) => ({
              ...message,
              pendingApproval: message.pendingApproval
                ? settle(message.pendingApproval)
                : undefined,
              approvalHistory: message.approvalHistory?.map(settle),
            }))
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
              if (thread.id !== threadId) return thread;
              const settledThread = settleTurn(thread, {
                messageId: assistantMessageId,
                responseId: ev.responseId,
                runId: ev.runId,
                sessionId: options.speaker ? null : ev.sessionId,
                incomplete: ev.incomplete,
                cancelled: Boolean(ev.cancelled),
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
          failure = ev.message;
          markFailed(ev.message);
          break;
        }
      }
    };

    try {
      await invoke("send_message", {
        payload: {
          requestId,
          prompt: request.prompt,
          images: request.images,
          // 同一对话的各轮用同一个会话键，服务端据此把上下文归到一起
          sessionKey: request.sessionKey,
          previousResponseId: request.previousResponseId,
          sessionId: request.sessionId,
          conversationHistory: request.conversationHistory,
          workingDir: request.workingDir,
          modelOverride: request.modelOverride,
          skillHint: request.skillHint,
          // 发给哪位专家分身，不带就是 default
          botId: request.botId,
        },
        onEvent,
      });
    } catch (err) {
      // 用户主动取消不算出错
      if (cancelledReqIdRef.current === requestId) {
        return { text, aborted: true, error: null };
      }
      if (!finish()) return { text, aborted: false, error: failure };
      failure = errorText(err);
      markFailed(failure);
    }
    // 按 Esc 之后后端把任务掐掉，这个调用本身是正常返回的
    if (cancelledReqIdRef.current === requestId) {
      return { text, aborted: true, error: null };
    }
    return { text, aborted: false, error: failure };
  };

  // 多专家圆桌：与会的分身在 `runRoundtable` 排好的次序里一位一位串行发言。
  // 轮到谁、谁点了谁接着说、最多几轮，都由它定；这里只管把每一位的发言接到对话上。
  // 整场算一次"正在生成"，按一次 Esc 全场叫停
  const runRoundtableTurn = async (
    thread: ChatThread,
    input: RoundtableInput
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
      showToast("这场圆桌里有分身已经不在了，没法接着讨论");
      return;
    }
    const speakers: BotSummary[] = present;

    const userMessage: ChatMessage = {
      id: `u_${input.now}`,
      role: "user",
      content: input.text,
      images:
        input.images.length > 0
          ? input.images.map((image) => image.dataUrl)
          : undefined,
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

    const promptFor = (botId: string) => {
      const speaker = speakers.find((bot) => bot.id === botId);
      return buildRoundtablePrompt(speaker ?? speakers[0], speakers, roundtable.transcript);
    };

    const speak = async (botId: string): Promise<string | null> => {
      const speaker = speakers.find((bot) => bot.id === botId);
      if (!speaker) return null;
      turn += 1;
      const requestId = `req_${input.now + turn}`;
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

      const outcome = await streamTurn(
        {
          requestId,
          threadId,
          assistantMessage: speakerMessage,
          prompt: promptFor(botId),
          images: [],
          // 每位成员在圆桌里有自己的一条会话，同一场里的各次发言接得上
          sessionKey: `group-${threadId}-${speaker.id}`,
          previousResponseId: null,
          sessionId: null,
          conversationHistory: [],
          workingDir: thread.workingDir ?? null,
          modelOverride: thread.modelOverride ?? null,
          skillHint: null,
          botId: speaker.id,
        },
        { speaker: true }
      );

      if (outcome.aborted) {
        // 叫停的时候这位还没开口：空气泡不留
        dropBubble(speakerMessage.id, true);
        return null;
      }
      if (outcome.error !== null) {
        // 这一位没答出来，讨论接不下去：后面的人不再发言。出错的那条发言留在对话里
        roundtable.cancelled = true;
        return null;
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
    if (reason === "turn_cap") {
      showToast("这场圆桌到了发言上限，先讨论到这里");
    }
  };

  const handleSend = async (
    text: string,
    attachments: ComposerAttachment[] = [],
    skillHint: string | null = null
  ) => {
    // 发送前的准备（给永久 Bot Chat 绑会话）期间也算在生成：连按回车不会发出两条
    if (activeRequestIdRef.current || sendPendingRef.current) return;
    sendPendingRef.current = true;
    try {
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
      if (
        selectedId &&
        !existing &&
        selectedId.startsWith(REMOTE_THREAD_PREFIX)
      ) {
        // 服务端会话的历史还在读取。这会儿发消息，读回来的记录会把新消息盖掉
        showToast("正在读取这段会话的历史，稍等一下再发送");
        return;
      }

      if (existing && isRoundtableThread(existing)) {
        const run = runRoundtableTurn(existing, {
          text,
          prompt,
          textFiles,
          images,
          now,
        });
        // 走到这里第一位成员的请求已经登记上了，后面按 Esc 停的就是它
        sendPendingRef.current = false;
        if (images.length > 0) {
          showToast("圆桌讨论不带图片：图片留在对话里，文字才会带给各位专家");
        }
        await run;
        return;
      }

      // 这段对话发给哪位专家分身：已有的对话跟着自己走，新开的对话归在当前这位名下
      const botId = existing ? existing.botId ?? "default" : activeBotIdRef.current;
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
        // 永久 Bot Chat 还没绑到服务端的会话上：发这一条之前补绑一次。
        // 绑不上也照发，这一轮照样靠会话键归到同一个对话里；路由不通的话会在回答里报出来
        if (existing.isCanonicalBotChat && !remoteSessionId) {
          remoteSessionId = await bindBotChat(botId).catch(() => null);
          // 绑定期间切过节点：这条消息不发了，发出去会落到另一个节点上
          if (activeProfileIdRef.current !== activeProfileId) {
            showToast("节点切换了，这条消息没有发出");
            return;
          }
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
      const assistantMessage: ChatMessage = {
        id: `a_${now + 1}`,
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
          // default 的对话和以前存的一模一样，不多这个字段
          if (botId !== "default") newThread.botId = botId;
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

      const stream = streamTurn({
        requestId: `req_${now}`,
        threadId: targetThreadId,
        assistantMessage,
        prompt,
        images,
        sessionKey,
        previousResponseId,
        sessionId: remoteSessionId,
        conversationHistory,
        workingDir,
        modelOverride,
        skillHint,
        botId: botId === "default" ? null : botId,
      });
      // 走到这里请求已经登记上了，之后按 Esc 停的就是它
      sendPendingRef.current = false;
      const outcome = await stream;
      // 这一轮出错：多半是这位分身这会儿路由不过去。顺手刷新分身表，面板里的提示条才是最新的
      if (outcome.error !== null) void refreshBots();
    } finally {
      sendPendingRef.current = false;
    }
  };

  // 本地对话和还没点开的服务端会话合成一份列表，按时间排。
  // 已经点开过的服务端会话在 threads 里，按会话 id 去重，不再重复列出。
  const localThreads = threads.filter((t) => t.profileId === activeProfileId);
  const knownSessionIds = new Set(
    localThreads
      .map((t) => t.remoteSessionId)
      .filter((id): id is string => Boolean(id))
  );
  const remoteSessions = (catalog?.remoteSessions ?? []).filter(
    (session) =>
      !knownSessionIds.has(session.id) && !hiddenRemoteIds.includes(session.id)
  );
  const visibleThreads: ChatThread[] = [
    ...localThreads,
    ...remoteSessions.map((session) => remoteStubOf(session, activeProfileId)),
  ].sort((a, b) => b.updatedAt - a.updatedAt);

  const currentThread =
    localThreads.find((t) => t.id === activeThreadId) || null;
  const currentMessages = currentThread?.messages || [];
  const isStageZeroEmpty = currentMessages.length === 0;
  const isReadingRemoteThread =
    activeThreadId !== null &&
    activeThreadId.startsWith(REMOTE_THREAD_PREFIX) &&
    loadingRemoteIds.includes(activeThreadId.slice(REMOTE_THREAD_PREFIX.length));
  // 读服务端会话的历史时也按对话状态布局：输入框留在底部，不和居中的空状态来回切换
  const showStageZero = isStageZeroEmpty && !isReadingRemoteThread;
  const bots = botsWorkspace?.bots ?? [];
  const rosterShown = showBotRoster(bots);
  const activeBot =
    activeBotId === "default"
      ? botById(bots, "default")
      : bots.find((bot) => bot.id === activeBotId);
  // 花名册列出来之后，各分身的永久主对话由"切换至专家"代表，不再在对话列表里重复一行
  const paletteThreads = rosterShown
    ? visibleThreads.filter((t) => !t.isCanonicalBotChat)
    : visibleThreads;
  // 节点上有两位以上分身时侧栏也值得打开：花名册在那里面
  const sidebarReachable = visibleThreads.length >= 2 || rosterShown;
  const canUnlockHistoryNav = sidebarReachable || sidebarPinned;
  const canSteer = Boolean(connection?.capabilities?.supportsSteer);
  const jobsAvailable = Boolean(connection?.capabilities?.supportsJobsApi);
  const activeWorkingDir = currentThread
    ? currentThread.workingDir ?? null
    : draftWorkingDir;
  const activeModelOverride = currentThread
    ? currentThread.modelOverride ?? null
    : draftModelOverride;

  const composerProps: Omit<ComposerProps, "centered"> = {
    isStreaming: Boolean(activeRequestId),
    sendBlocked: isReadingRemoteThread,
    canSteer,
    skills: catalog?.skills ?? [],
    bots,
    activeBotId,
    isCanonicalBotChat: Boolean(currentThread?.isCanonicalBotChat),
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
    onOpenCommandPalette: openPalette,
    onOpenJobsSheet: () => setJobsOpen(true),
    onOpenBotsSheet: openBotsSheet,
    onOpenRoundtable: openRoundtable,
    onNewChat: handleNewChat,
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
          bots={bots}
          activeBotId={activeBotId}
          streamingBotId={streamingBotId}
          threads={visibleThreads}
          activeThreadId={activeThreadId}
          onSelectThread={handleSelectThread}
          onDeleteThread={handleDeleteThread}
          onSelectBot={(botId) => void handleSelectBot(botId)}
          onOpenBotsSheet={openBotsSheet}
        />
      )}

      {/* 左边缘 10px 隐形悬停感应区：满 2 条历史会话（或者节点上有多位专家分身）后自动激活边缘抽屉 */}
      {!sidebarPinned && sidebarReachable && (
        <div
          onMouseEnter={() => setSidebarPeekOpen(true)}
          className="fixed left-0 top-11 bottom-0 w-2.5 z-30"
        />
      )}

      {/* 悬停态浮动毛玻璃抽屉 */}
      {!sidebarPinned && sidebarPeekOpen && sidebarReachable && (
        <Sidebar
          mode="floating"
          bots={bots}
          activeBotId={activeBotId}
          streamingBotId={streamingBotId}
          threads={visibleThreads}
          activeThreadId={activeThreadId}
          onSelectThread={handleSelectThread}
          onDeleteThread={handleDeleteThread}
          onSelectBot={(botId) => void handleSelectBot(botId)}
          onOpenBotsSheet={openBotsSheet}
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
          activeBot={activeBot}
          totalBotsCount={bots.length}
          onNewChat={handleNewChat}
          onOpenCommandPalette={() => openPalette()}
          onOpenBotsSheet={openBotsSheet}
        />

        {/* 整个应用只有这一个输入框实例。空状态、读取中和对话状态之间切换时它不卸载，
            正在写的草稿和贴了一半的附件都不会丢 */}
        <div
          className={
            showStageZero
              ? "flex-1 flex flex-col items-center justify-center pb-[12vh] select-none"
              : "flex-1 min-h-0 flex flex-col"
          }
        >
          {showStageZero ? (
            currentThread && isRoundtableThread(currentThread) ? (
              /* 刚开的圆桌：议题当标题，把问题发出去讨论就开始 */
              <h1 className="flex items-center gap-2 text-xl font-medium tracking-tight text-zinc-800 dark:text-zinc-200 mb-6 text-center">
                <Users className="w-5 h-5 shrink-0 text-zinc-400 dark:text-zinc-500" />
                {currentThread.title}
              </h1>
            ) : activeBot && activeBot.id !== "default" ? (
              /* 当前这位不是 default：标题换成它的名字，下面一行是它的职责 */
              <div className="flex flex-col items-center mb-6">
                <h1 className="flex items-center gap-2.5 text-xl font-medium tracking-tight text-zinc-800 dark:text-zinc-200">
                  <span
                    className="w-2.5 h-2.5 rounded-full"
                    style={{ backgroundColor: botAccentHex(activeBot.id) }}
                  />
                  {activeBot.name}
                </h1>
                {activeBot.description && (
                  <p className="mt-2 max-w-md text-center text-xs leading-relaxed text-zinc-400 dark:text-zinc-500">
                    {activeBot.description}
                  </p>
                )}
              </div>
            ) : (
              /* Stage 0：究极简洁居中聚焦态 */
              <h1 className="text-xl font-medium tracking-tight text-zinc-800 dark:text-zinc-200 mb-6">
                Hermes
              </h1>
            )
          ) : isReadingRemoteThread ? (
            /* 刚点开的服务端会话，历史还在读：顶部一段柔和的骨架，下面照常可以打字 */
            <div className="flex-1 min-h-0 flex flex-col items-center justify-center pb-[12vh]">
              <div className="w-full max-w-2xl px-6 space-y-3 animate-pulse">
                <div className="h-3 w-2/5 ml-auto rounded-full bg-zinc-200 dark:bg-zinc-700/60" />
                <div className="h-3 w-3/5 rounded-full bg-zinc-200/70 dark:bg-zinc-700/40" />
                <div className="h-3 w-1/2 rounded-full bg-zinc-200/70 dark:bg-zinc-700/40" />
              </div>
              <p className="mt-6 text-xs text-zinc-400 dark:text-zinc-500 select-none">
                正在读取服务端会话...
              </p>
            </div>
          ) : (
            /* Stage 1+：沉浸阅读 */
            <MessageList
              messages={currentMessages}
              onDecideApproval={handleDecideApproval}
              onForkFromHere={handleForkFromHere}
              onContinueIncomplete={handleContinueIncomplete}
            />
          )}

          <Composer centered={showStageZero} {...composerProps} />
        </div>
      </main>

      {/* Stage 2：隐形专家命令面板 (⌘K 或 /) */}
      <CommandPalette
        open={paletteOpen}
        initialQuery={paletteQuery}
        onClose={() => setPaletteOpen(false)}
        profiles={profiles}
        activeProfileId={activeProfileId}
        connection={connection}
        models={catalog?.models ?? []}
        currentModelOverride={activeModelOverride}
        threads={paletteThreads}
        bots={bots}
        sidebarPinned={sidebarPinned}
        canFork={Boolean(currentThread?.messages.length)}
        jobsAvailable={jobsAvailable}
        currentWorkingDir={activeWorkingDir}
        onNewChat={handleNewChat}
        onOpenJobsSheet={() => setJobsOpen(true)}
        onOpenBotsSheet={openBotsSheet}
        onOpenRoundtable={openRoundtable}
        onSelectBot={(botId) => void handleSelectBot(botId)}
        onToggleSidebarPin={() => setSidebarPinned((v) => !v)}
        onSelectProfile={handleSelectProfile}
        onSelectModelOverride={handleSetModelOverride}
        onSelectThread={handleSelectThread}
        onForkCurrentThread={handleForkCurrentThread}
        onSetWorkingDir={handleSetWorkingDir}
        onRefreshHealth={() => void refreshHealth()}
        onOpenConfig={handleOpenConfig}
      />

      {/* 定时任务：一周才碰两次的东西，只在叫它的时候出现 */}
      <JobsSheet
        open={jobsOpen}
        onClose={() => setJobsOpen(false)}
        escapeGuardRef={jobsEscapeGuardRef}
        bots={bots}
        defaultBotId={activeBotId}
      />

      {/* 专家分身：花名册、新建、改 SOUL.md。单分身时这里是唯一能建第二位的入口 */}
      <BotsSheet
        open={botsSheetOpen}
        onClose={() => setBotsSheetOpen(false)}
        escapeGuardRef={botsEscapeGuardRef}
        bots={bots}
        activeBotId={activeBotId}
        isLocalGateway={Boolean(botsWorkspace?.isLocalGateway)}
        multiplexEnabled={Boolean(botsWorkspace?.multiplexEnabled)}
        models={catalog?.models ?? []}
        onSelectBot={(botId) => void handleSelectBot(botId)}
        onBotDeleted={handleBotDeleted}
        onRefreshBots={refreshBots}
        onNotify={showToast}
      />

      {/* 多专家圆桌的发起器：勾 2 到 4 位分身 */}
      <RoundtableModal
        open={roundtableOpen}
        onClose={() => setRoundtableOpen(false)}
        bots={bots}
        onStartRoundtable={handleStartRoundtable}
      />

      {/* 轻提示：插话送达、分支派生、请求没送达之类的一句话 */}
      {toast && (
        <div className="fixed top-12 left-1/2 -translate-x-1/2 z-[60] max-w-[calc(100vw-32px)] px-3.5 py-1.5 rounded-full bg-zinc-900/90 dark:bg-zinc-100/95 text-white dark:text-zinc-900 text-xs text-center leading-relaxed shadow-lg select-none pointer-events-none">
          {toast}
        </div>
      )}
    </div>
  );
};

export default App;
