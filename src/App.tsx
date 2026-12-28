import { SettingsModal } from "./components/SettingsModal";
import { I18nContext, translate, type TranslationKey } from "./lib/i18n";
import {
  applyPreferencesToDom, cycleThemePreference, loadUiPreferences, resolveUiLocale,
  saveUiPreferences, syncNativePreferences, type ThemePreference, type UiPreferences,
} from "./lib/preferences";
import { mergeChild, type ChildScope } from "./lib/subagents";
import { ContextBreakdownModal } from "./components/ContextBreakdownModal";
import { archiveTitle, serializeThreadToMarkdown } from "./lib/exportMarkdown";
import { RollbackSheet } from "./components/RollbackSheet";
import { describeRestore, invalidateHistory, type CheckpointList, type RestoreOutcome, type ReviewScope } from "./lib/rollback";
import { extractWorkspaceRefTokens, type ExpandedRefsBlock, type WorkspaceScope } from "./lib/contextRefs";
import React, { useState, useEffect, useRef, useCallback } from "react";
import { invoke, Channel } from "@tauri-apps/api/core";
import { AgentInspectorModal, type InspectorEntry } from "./components/AgentInspectorModal";
import { ProjectSkillsTrustBar, useSkillCatalog } from "./components/inspector/SkillsTab";
import { appendSkillDraft, composeLearnDraft, type SkillEntry, type SkillScope } from "./lib/skills";
import { completeSkill } from "./lib/composerInput";
import { SessionRecovery } from "./components/SessionRecovery";
import { Users } from "lucide-react";
import {
  BootstrapState,
  BotsWorkspaceState,
  BotSummary,
  ChatMessage,
  ChatThread,
  ComposerAttachment,
  ConnectionStatus,
  ModelOption,
  PendingApproval,
  ProfilePublic,
  RemoteMessageItem,
  LoadedSessionDetail,
  SessionsPageResult,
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
  normalizeModelOverride,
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
  type RoundtableStop,
} from "./lib/bots";
import { buildPrompt, imagesOf } from "./lib/attachments";
import { WorkspaceSidebar } from "./components/WorkspaceSidebar";
import {
  beginDirectoryRequest, draftSlotKeyOf, initialWorkspaceNav, reduceWorkspaceNav, resolveActualTargetBotId,
  shouldShowL1SpaceRail, botForSpace, spaceForBot, filterThreadsForSpace, defaultWidths, workspaceLayout,
  WIDTH_KEY, type WorkspaceNavAction,
} from "./lib/workspaceNav";
import { workspaceThreads } from "./lib/workspaceThreads";
import {
  consumeDraft, continuationDraft, DRAFTS_KEY, emptyDraft, restoreDraftsFromStorage, returnDraft,
  serializeDraftsForStorage, type ComposerDraft, type Drafts,
} from "./lib/drafts";
import { makeAnchor, updateAddition, markUndelivered } from "./lib/additions";
import { resolveEffectiveCompute, rememberSelection, uniqueModels, keyOf, modelKeyOf, effortsForModel, findCatalogModel } from "./lib/computeLens";
import { legacyEffort, forgetLegacyEffort } from "./lib/useEffort";
import {
  apiFailure, classifyApiFailure, completedPairs, failureNotice, prepareReadonlyContinuation,
  requestId as newRequestId, type ApiFailureKind,
} from "./lib/apiErrors";
import { refusedQuestion, historyRows, applySessionDetail, scopeKey } from "./lib/sessionHistory";
import { accessDenied, directoryFailure, emptyDirectory, hiddenIds, mergePage, PAGE_SIZE, type Directory } from "./lib/sessionDirectory";
import { SidebarMotion } from "./components/SidebarMotion";
import { TitleBar } from "./components/TitleBar";
import { MessageList } from "./components/MessageList";
import { Composer, type ComposerProps } from "./components/Composer";
import { CommandPalette } from "./components/CommandPalette";
import { RoundtableModal } from "./components/RoundtableModal";

const STORAGE_KEY = "dermes_threads_v1";
// 改名前的存储键。新键下还没有数据时按顺序读它们，之后写回新键
const LEGACY_STORAGE_KEYS = ["hermes_lite_threads_v2", "hermes_lite_threads_v1"];
// 在本地移除过、不再列出来的服务端会话
const HIDDEN_SESSIONS_KEY = "dermes_hidden_sessions_v1";
// 空闲时写盘的防抖时间
const PERSIST_DEBOUNCE_MS = 400;
const AUDIT_KEY = "dermes_rollback_audit_v1";
function loadAudit(): { key: string; note: string; at: number }[] {
  try {
    const notes = JSON.parse(localStorage.getItem(AUDIT_KEY) ?? "[]");
    return notes.filter((n: any) => typeof n?.key === "string" && typeof n.note === "string" && Number.isFinite(n.at));
  } catch { return []; }
}
const TOAST_MS = 2400;
function storedWidths() {
  try {
    const widths = JSON.parse(localStorage.getItem(WIDTH_KEY) || "null");
    if (Object.keys(defaultWidths).every(key => Number.isFinite(widths?.[key]))) return widths as typeof defaultWidths;
  } catch { /* 使用默认宽度 */ }
  return defaultWidths;
}

function errorText(err: unknown): string {
  return apiFailure(err).message;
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
      ? hiddenIds(parsed.filter((id): id is string => typeof id === "string"))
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
  // 恢复审批只信任本次挂载的快照，审批内容不随本地历史落盘。
  list = list.map(({ recoveredApprovals: _, ...thread }) => thread);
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
  workspaceContext?: string;
  sshRefs?: { target: string; filePaths: string[]; includeGitDiff: boolean };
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
  modelOverride: ModelOption | null;
  pinSessionModel?: boolean;
  reasoningEffort?: string | null;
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
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [preferences, setPreferences] = useState(() => loadUiPreferences());
  const [systemLocale, setSystemLocale] = useState<string | null>();
  const locale = resolveUiLocale(preferences.language, systemLocale);
  const i18n = React.useMemo(() => ({
    locale, t: (key: TranslationKey, vars?: Record<string, string | number>) => translate(locale, key, vars),
  }), [locale]);
  const updatePreferences = (patch: Partial<UiPreferences>) => {
    const next = { ...preferences, ...patch };
    saveUiPreferences(next);
    setPreferences(next);
  };
  const cycleTheme = (theme?: ThemePreference) =>
    updatePreferences({ theme: theme ?? cycleThemePreference(preferences.theme) });
  React.useLayoutEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => applyPreferencesToDom(preferences, locale, media.matches);
    apply();
    if (preferences.theme !== "system") return;
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [preferences, locale]);
  useEffect(() => syncNativePreferences(preferences.theme, locale), [preferences.theme, locale]);

  // 默认不展开常驻侧边栏，保证首屏极致纯净
  const [sidebarPinned, setSidebarPinned] = useState(false);
  const [sidebarPeekOpen, setSidebarPeekOpen] = useState(false);
  const [rollbackNotes, setRollbackNotes] = useState(loadAudit);
  const [contextOpen, setContextOpen] = useState(false);
  const exporting = useRef(false);
  const [rollbackOpen, setRollbackOpen] = useState(false);
  const restoring = useRef(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteMode, setPaletteMode] = useState<"root" | "compute">("root");
  const [paletteQuery, setPaletteQuery] = useState("");
  const [inspector, setInspector] = useState<InspectorEntry | null>(null);
  const openSkills = (entry: SkillEntry) => setInspector({ tab: "skills", entry });
  const openIdentity = () => setInspector({ tab: "identity" });
  const openRoutines = () => setInspector({ tab: "routines" });
  const openMemory = () => setInspector({ tab: "memory" });
  const inspectorRef = useLatest(inspector);
  const [focusVersion, setFocusVersion] = useState(0);
  const [skillRevision, setSkillRevision] = useState(0);
  const ignoredProjects = useRef(new Set<string>());
  const [profiles, setProfiles] = useState<ProfilePublic[]>([]);
  const [nav, setNav] = useState(() => initialWorkspaceNav());
  const navRef = useRef(nav);
  const { activeProfileId, activeThreadId, activeSpaceId } = nav;
  const scopedBotId = botForSpace(activeSpaceId) ?? "default";
  const round = activeSpaceId === "roundtables";
  const restoreLanding = useRef(false);
  const remembered = useRef(new Map<string, ChatThread>());
  const [draftsBySlot, setDraftsBySlot] = useState<Drafts>(() => {
    try { return restoreDraftsFromStorage(localStorage.getItem(DRAFTS_KEY)); }
    catch { return {}; }
  });
  useEffect(() => {
    const persist = () => {
      try { localStorage.setItem(DRAFTS_KEY, serializeDraftsForStorage(draftsBySlot)); }
      catch { /* 存储不可用时仍保留内存草稿 */ }
    };
    const timer = window.setTimeout(persist, PERSIST_DEBOUNCE_MS);
    window.addEventListener("pagehide", persist);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("pagehide", persist);
    };
  }, [draftsBySlot]);
  const [connection, setConnection] = useState<ConnectionStatus | null>(null);
  const native = connection?.activeTransport === "gateway";
  const [checkingHealth, setCheckingHealth] = useState(false);

  const [threads, setThreads] = useState<ChatThread[]>(loadStoredThreads);
  // 服务端浏览态不写入本地消息库。仅在用户发送时把快照纳入对话。
  const [preview, setPreview] = useState<ChatThread | null>(null);
  const [reading, setReading] = useState(false);
  const [readError, setReadError] = useState("");
  const selection = useRef(0);
  const [confirmCopy, setConfirmCopy] = useState<ReturnType<typeof prepareReadonlyContinuation> | null>(null);
  const askToCopy = (source: ChatThread) => setConfirmCopy(prepareReadonlyContinuation(source, "th_" + crypto.randomUUID()));
  const navigate = useCallback((action: WorkspaceNavAction) => {
    const activeSpaceIdBefore = navRef.current.activeSpaceId;
    const next = reduceWorkspaceNav(navRef.current, action);
    if (next === navRef.current) return;
    navRef.current = next;
    setNav(next);
    if (action.type === "BOT_DELETED" && next.activeSpaceId === activeSpaceIdBefore) return;
    if (action.type === "NARROW_BACK" || action.type === "NARROW_GO") return;
    restoreLanding.current = !!next.activeThreadId && (
      action.type === "SELECT_SPACE" || action.type === "SWITCH_PROFILE" ||
      action.type === "BOT_DELETED" || action.type === "ACTIVE_THREAD_DELETED");
    selection.current++;
    setContextOpen(false);
    setRollbackOpen(false);
    setConfirmCopy(null);
    setPreview(null);
    setReading(false);
    setReadError("");
  }, []);
  const [botsWorkspace, setBotsWorkspace] = useState<BotsWorkspaceState | null>(null);
  const bots = botsWorkspace?.bots ?? [];
  const roundtables = threads.filter(t => t.profileId === activeProfileId && isRoundtableThread(t))
    .sort((a,b) => b.updatedAt - a.updatedAt);
  const hasL1 = shouldShowL1SpaceRail(bots, !!roundtables.length);
  const [widths, setWidths] = useState(storedWidths);
  const [viewport, setViewport] = useState(window.innerWidth);
  const layout = workspaceLayout(viewport, widths, hasL1);
  const { narrow } = layout;
  const missingSpace = !!botsWorkspace && scopedBotId !== "default" && !bots.some(b => b.id === scopedBotId);
  const showChat = !narrow || nav.narrowPane === "chat" || (!hasL1 && missingSpace);
  const toggleSidebar = () => {
    setSidebarPeekOpen(false);
    if (narrow && missingSpace && !hasL1) { selectSpace("default"); return; }
    if (narrow) navigate({ type: "NARROW_GO", pane: showChat ? "threads" : "chat" });
    else setSidebarPinned(v => !v);
  };
  useEffect(() => { if (narrow) setSidebarPeekOpen(false); }, [narrow]);
  useEffect(() => {
    const resize = () => setViewport(window.innerWidth);
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  useEffect(() => {
    try { localStorage.setItem(WIDTH_KEY, JSON.stringify(widths)); } catch { /* 只在本次窗口生效 */ }
  }, [widths]);
  const resizeColumn = (key: keyof typeof widths, value: number) => {
    const next = workspaceLayout(viewport, { ...widths, [key]: value }, hasL1);
    setWidths(prev => ({ ...prev, [key]: next[key] }));
  };
  const [activeRequestId, setActiveRequestId] = useState<string | null>(null);
  const [toast, setToast] = useState<{ text: string; path?: string } | null>(null);

  // 技能、模型、服务端会话三份目录。拉不到就是空的，不影响连接状态
  const [catalogResult, setCatalog] = useState<{ key: string; data: WorkspaceCatalog } | null>(null);
  const catalogKey = scopeKey(activeProfileId, scopedBotId, connection?.activeTransport ?? "api");
  const catalog = catalogResult?.key === catalogKey ? catalogResult.data : null;
  const models = React.useMemo(() => uniqueModels(catalog?.models ?? []), [catalog]);
  // 在本地移除过的服务端会话，不再混进列表
  const [hiddenRemoteIds, setHiddenRemoteIds] = useState<string[]>(
    loadHiddenSessions
  );
  const [roundtableOpen, setRoundtableOpen] = useState(false);
  // 正在生成的这一轮属于哪位分身，侧栏花名册里它的色点会呼吸
  const [streamingBotId, setStreamingBotId] = useState<string | null>(null);

  // 读到的正文在增量回调中同步累积，不依赖 React 提交或下一帧。
  const streamBody = useRef<{ id: string; snapshot: () => string; flush: () => void } | undefined>(undefined);
  const pendingTextRef = useRef("");
  const pendingReasoningRef = useRef("");
  const rafIdRef = useRef<number | null>(null);
  const [admitted, setAdmitted] = useState(false);
  // 流进行期间只保存关键状态，流结束立即写一次，其余时候空闲 400ms 防抖写
  const streamingRef = useRef(false);
  const streamSupportsSteer = useRef(false);
  const streamJustEndedRef = useRef(false);
  const threadsRef = useRef(threads);
  // 正在跑的这一轮属于哪个请求、哪个对话。事件回调和全局快捷键只认这两位
  const childScope = useRef<ChildScope | undefined>(undefined);
  const activeRequestIdRef = useRef<string | null>(null);
  const streamingThreadIdRef = useRef<string | null>(null);
  const pendingApprovalRef = useRef<PendingApproval | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const catalogSeqRef = useRef(0);
  const healthSeqRef = useRef(0);
  const switchingProfileRef = useRef(false);
  const botsSeqRef = useRef(0);

  // 正在进行的这一场圆桌。Esc 之后记下"用户叫停了"，调度器在请下一位发言之前看到就收场。
  // 给各位成员看的讨论记录也记在这里
  const roundtableRef = useRef<{
    threadId: string;
    cancelled: boolean;
    transcript: ChatMessage[];
  } | null>(null);
  // 发送前的准备（给永久 Bot Chat 绑会话）期间不算空闲，连按回车不会发出两条
  const sendPendingRef = useRef<symbol | null>(null);
  // 正在进行的"绑定永久 Bot Chat"请求，按节点和分身各留一份
  const botChatBindsRef = useRef(new Map<string, Promise<string | null>>());


  const botsRef = useLatest(botsWorkspace);
  const connectionRef = useLatest(connection);

  useEffect(() => {
    threadsRef.current = threads;
    pendingApprovalRef.current =
      pendingApprovalOf(threads, streamingThreadIdRef.current) || null;
  }, [threads]);

  useEffect(() => {
    try {
      localStorage.setItem(HIDDEN_SESSIONS_KEY, JSON.stringify(hiddenRemoteIds));
    } catch {
      // 写不下来次最多是重新列出来，不值得打扰用户
    }
  }, [hiddenRemoteIds]);

  const showToast = useCallback((text: string, path?: string) => {
    setToast({ text, path });
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => setToast(null), path ? 6500 : TOAST_MS);
  }, []);

  // 发送、拿到会话 id、插话状态变化时保存一次，不随逐字增量写盘。
  const liveThread = threads.find(t => t.id === streamingThreadIdRef.current);
  const liveMessage = liveThread?.messages[liveThread.messages.length - 1];
  React.useLayoutEffect(() => {
    if (activeRequestId) persistThreads(threads);
  }, [activeRequestId, liveThread?.remoteSessionId, liveMessage?.id, liveMessage?.additions]);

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

  const [revision, refreshSessions] = React.useReducer((n: number) => n + 1, 0);
  const scope = scopeKey(activeProfileId, scopedBotId, "");
  const botSessionsReqSeqRef = useRef(new Map<string, number>());
  const [directories, setDirectories] = useState<Record<string, Directory>>({});
  const directoryRef = useRef<Record<string, Directory>>({});
  const listing = round ? undefined : directories[scope];
  // 在创建完成与首帧受理之间保存返回的 id，切走不发送，也不重复 POST。
  const reservations = useRef(new Map<string, string>());
  const cacheDirectory = useCallback((key: string, entry: Directory) => {
    directoryRef.current = { ...directoryRef.current, [key]: entry };
    setDirectories(directoryRef.current);
  }, []);
  const loadPage = useCallback(async (profileId: string, botId: string, offset = 0, manual = false) => {
    const key = scopeKey(profileId, botId, "");
    const previous = directoryRef.current[key] ?? emptyDirectory;
    if (!manual && accessDenied(previous)) return;
    if (previous.loading && offset) return;
    const stale = beginDirectoryRequest(botSessionsReqSeqRef.current, key);
    cacheDirectory(key, { ...previous, loading: true });
    try {
      const page = await invoke<SessionsPageResult>("fetch_sessions_page", {
        profileId, botId, limit: PAGE_SIZE, offset, cursor: offset ? previous.nextCursor : undefined,
      });
      if (!stale()) cacheDirectory(key, mergePage(previous, page, offset, botId));
    } catch (err) {
      if (!stale()) cacheDirectory(key, directoryFailure(previous, "error", offset, botId, errorText(err)));
    }
  }, [cacheDirectory]);

  // 明确拒绝也可能来自消息、绑定或创建接口。失效在途列表，不能让旧成功结果解除熔断。
  const recordDenial = useCallback((profileId: string, botId: string, error: unknown, submitted = false) => {
    const { status, code, message } = apiFailure(error);
    const kind = classifyApiFailure(status, code, message, botId !== "default");
    // 单条消息/会话不存在不代表整个分身未路由。
    const denial = status === 401 || status === 403 ? "unauthorized"
      : submitted && kind === "bot_unrouted" && (!code || code === "profile_unknown") ? "unrouted" : null;
    if (denial) {
      const key = scopeKey(profileId, botId, "");
      beginDirectoryRequest(botSessionsReqSeqRef.current, key);
      cacheDirectory(key, directoryFailure(emptyDirectory, denial, 0, botId));
    }
    return kind;
  }, [cacheDirectory]);

  // API 的拒绝只在该通道内有效。切换通道时重新核验目录，不复用旧的分页游标。
  const clearDirectories = useCallback((profileId: string) => {
    const entries = { ...directoryRef.current };
    for (const key of Object.keys(entries)) {
      if (JSON.parse(key)[0] !== profileId) continue;
      beginDirectoryRequest(botSessionsReqSeqRef.current, key);
      delete entries[key];
      remembered.current.delete(key);
      reservations.current.delete(key);
    }
    directoryRef.current = entries;
    setDirectories(entries);
  }, []);
  const directoryEngines = useRef(new Map<string, string>());
  useEffect(() => {
    if (!connection?.ok || !connection.activeTransport) return;
    const previous = directoryEngines.current.get(activeProfileId);
    directoryEngines.current.set(activeProfileId, connection.activeTransport);
    if (!previous || previous === connection.activeTransport) return;
    clearDirectories(activeProfileId);
  }, [activeProfileId, connection?.ok, connection?.activeTransport, clearDirectories]);
  useEffect(() => {
    if (connection?.ok) void loadPage(activeProfileId, "default");
  }, [activeProfileId, connection?.ok, connection?.activeTransport, revision, loadPage]);
  useEffect(() => {
    if (connection?.ok && !round && scopedBotId !== "default" && !directoryRef.current[scope]?.status) {
      void loadPage(activeProfileId, scopedBotId);
    }
  }, [activeProfileId, scopedBotId, scope, round, connection?.ok, connection?.activeTransport, loadPage]);
  useEffect(() => {
    if (!revision || !connection?.ok || round || scopedBotId === "default") return;
    void loadPage(activeProfileId, scopedBotId);
  }, [revision]);

  // 同步历史只能替换当前快照。后台刷新不派发任何导航事件。
  const readThread = useCallback((thread: ChatThread) => {
    const { profileId, remoteSessionId: sessionId } = thread;
    const botId = thread.botId ?? "default";
    if (profileId !== navRef.current.activeProfileId || navRef.current.activeThreadId !== thread.id ||
        streamingThreadIdRef.current === thread.id) return;
    const seq = ++selection.current;
    setRollbackOpen(false);
    if (!sessionId && !thread.isCanonicalBotChat) return;
    if (sessionId && !thread.isCanonicalBotChat) {
      remembered.current.set(scopeKey(profileId, botId, ""), { ...thread, messages: [] });
    }
    setPreview(thread);
    const key = scopeKey(profileId, botId, "");
    if (!sessionId || accessDenied(directoryRef.current[key])) { setReading(false); return; }
    setReadError("");
    setReading(true);
    invoke<LoadedSessionDetail | RemoteMessageItem[]>("load_remote_session", { profileId, botId, sessionId })
      .then(items => {
        if (seq !== selection.current || streamingThreadIdRef.current === thread.id) return;
        if (accessDenied(directoryRef.current[key])) return;
        const sync = (t: ChatThread) => applySessionDetail(t, items);
        setPreview(prev => prev?.id === thread.id && prev.remoteSessionId === sessionId ? sync(prev) : prev);
        if (thread.isCanonicalBotChat || thread.messages.some(m => m.additions?.length)) {
          setThreads(prev => prev.map(t => t.id === thread.id && t.remoteSessionId === sessionId &&
            t.messages === thread.messages ? sync(t) : t));
        }
      })
      .catch(err => {
        if (seq !== selection.current) return;
        recordDenial(profileId, botId, err);
        if (!accessDenied(directoryRef.current[key])) setReadError(errorText(err));
      })
      .finally(() => { if (seq === selection.current) setReading(false); });
  }, [recordDenial]);

  const openThread = (thread: ChatThread) => {
    if (thread.profileId !== navRef.current.activeProfileId) return;
    navigate({ type: "SELECT_THREAD", thread });
    readThread(thread);
  };

  // 技能、模型和服务端会话列表在后台静默拉取。只是锦上添花的东西：
  // 拉不到就当没有，绝不反过来动连接状态。
  useEffect(() => {
    if (!connection?.ok) return;
    const seq = ++catalogSeqRef.current;
    const botId = scopedBotId;
    const publish = (data: WorkspaceCatalog) => {
      if (catalogSeqRef.current === seq) setCatalog({ key: catalogKey, data });
    };
    invoke<WorkspaceCatalog>("fetch_workspace_catalog", { profileId: activeProfileId, botId, includeSessions: false })
      .then(publish).catch(() => publish({ skills: [], models: [], remoteSessions: [] }));
    return () => { catalogSeqRef.current++; };
  }, [activeProfileId, scopedBotId, catalogKey, connection]);

  // 专家分身表和目录一起在后台取。取不到就当这个节点只有 default，聊天照常
  const refreshBots = useCallback(async () => {
    const profileId = navRef.current.activeProfileId;
    botsSeqRef.current += 1;
    const seq = botsSeqRef.current;
    const beforeProbe = new Map(botSessionsReqSeqRef.current);
    try {
      const excluded = Object.entries(directoryRef.current)
        .filter(([, entry]) => entry.status === "unauthorized")
        .map(([key]) => JSON.parse(key) as string[])
        .filter(([id]) => id === profileId).map(([, bot]) => bot);
      const result = await invoke<BotsWorkspaceState>("fetch_bots_workspace", { profileId, excluded });
      // 期间刷新过、或者切过节点的话，这份分身表已经过时了
      if (botsSeqRef.current !== seq || navRef.current.activeProfileId !== profileId) {
        return;
      }
      if (result.unauthorizedBot) {
        const key = scopeKey(profileId, result.unauthorizedBot, "");
        if (beforeProbe.get(key) === botSessionsReqSeqRef.current.get(key)) {
          beginDirectoryRequest(botSessionsReqSeqRef.current, key);
          cacheDirectory(key, directoryFailure(emptyDirectory, "unauthorized", 0, result.unauthorizedBot));
        }
      }
      setBotsWorkspace(result);
    } catch {
      // 取不到分身表不影响聊天
    }
  }, [cacheDirectory]);

  // 把分身的永久主对话绑到服务端上标题为 "Bot Chat" 的会话上，返回会话 id。
  // 节点没有会话接口时返回 null；别的原因绑不上就把原因抛出来
  const bindBotChat = useCallback(
    (botId: string): Promise<string | null> => {
      const profileId = navRef.current.activeProfileId;
      const key = scopeKey(profileId, botId, "");
      const entry = directoryRef.current[key];
      if (accessDenied(entry)) return Promise.reject(entry.error);
      // 同一位分身的绑定不并发：两个请求都查不到会话的话，会建出两个 "Bot Chat"
      const inFlight = botChatBindsRef.current.get(key);
      if (inFlight) return inFlight;
      const task = (async () => {
        if (!connectionRef.current?.capabilities?.supportsSessionsApi) return null;
        const sessionId = await invoke<string>("ensure_bot_chat", {
          profileId, botId,
        });
        // 写回原节点、原分身，不更改当前导航或草稿。
        setThreads(prev => {
          const { thread, nextThreads } = ensureCanonicalBotThread(prev, profileId, { id: botId });
          return nextThreads.map(t => t.id === thread.id && !t.remoteSessionId
            ? { ...t, remoteSessionId: sessionId } : t);
        });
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
    [connectionRef]
  );

  const switchProfile = useCallback((profileId: string) => {
    navigate({ type: "SWITCH_PROFILE", profileId });
    setToast(null);
    setCatalog(null);
    setBotsWorkspace(null);
    setConnection(null);
    botsSeqRef.current++;
    catalogSeqRef.current++;
  }, [navigate]);

  const refreshHealth = useCallback(
    async (silent = false, profileId?: string) => {
      // 保存节点期间，焦点事件读到的旧配置不能抢回导航。
      if (switchingProfileRef.current) return;
      if (profileId && (streamingRef.current || sendPendingRef.current || activeRequestIdRef.current || roundtableRef.current)) {
        showToast("请等待当前对话结束后再切换节点");
        return;
      }
      switchingProfileRef.current = !!profileId;
      const seq = ++healthSeqRef.current;
      if (!silent) setCheckingHealth(true);
      try {
        if (!profileId) {
          const boot = await invoke<BootstrapState>("get_bootstrap_state");
          if (seq !== healthSeqRef.current || inspectorRef.current) return;
          setProfiles(boot.profiles);
          setSystemLocale(boot.systemLocale);
          if (boot.activeProfileId !== navRef.current.activeProfileId) {
            if (streamingRef.current) return;
            switchProfile(boot.activeProfileId);
          }
        }
        const status = profileId
          ? await invoke<ConnectionStatus>("switch_profile", { profileId })
          : await invoke<ConnectionStatus>("check_health");
        if (seq !== healthSeqRef.current) return;
        if (profileId) switchProfile(profileId);
        setConnection(status);
        if (status.ok) {
          void refreshBots();
        }
      } catch (err) {
        if (seq === healthSeqRef.current) {
          if (profileId) showToast(errorText(err));
          else setConnection(failedConnection(err));
        }
      } finally {
        if (seq === healthSeqRef.current) {
          switchingProfileRef.current = false;
          setCheckingHealth(false);
        }
      }
    },
    [failedConnection, refreshBots, switchProfile, showToast]
  );

  useEffect(() => {
    void refreshHealth();
  }, [refreshHealth]);

  // 切回窗口时静默重读配置并刷新连接状态：config.toml 可能刚在外部改过。
  // 不动 checkingHealth，顶栏的错误胶囊不会在刷新期间闪一下。
  useEffect(() => {
    const onFocus = () => {
      if (inspectorRef.current) return;
      // 活动轮次仍由原连接处理。刷新下一轮的通道，但不覆盖流中的历史。
      if (!streamingRef.current) refreshSessions();
      void refreshHealth(true);
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refreshHealth, inspectorRef]);

  function profilesChanged(next: BootstrapState, id: string) {
    setProfiles(next.profiles);
    setSystemLocale(next.systemLocale);
    clearDirectories(id);
    directoryEngines.current.delete(id);
    if (id === next.activeProfileId || next.activeProfileId !== activeProfileId) {
      switchProfile(next.activeProfileId);
      setSkillRevision(v => v + 1);
      if (id === activeProfileId) navigate({ type: "NEW_DEFAULT_HERMES_CHAT" });
      void refreshHealth();
    }
  }
  const handleSelectProfile = (profileId: string) => refreshHealth(false, profileId);
  const handleNewChat = () => {
    if (round) openRoundtable();
    else navigate({ type: "NEW_CHAT_IN_ACTIVE_SPACE" });
  };
  const handleDefaultChat = () => navigate({ type: "NEW_DEFAULT_HERMES_CHAT" });
  const selectSpace = (spaceId: string) => {
    if (navRef.current.activeProfileId !== activeProfileId) return;
    navigate({ type: "SELECT_SPACE", spaceId,
      fallbackThreadId: spaceId === "roundtables" ? roundtables[0]?.id : undefined });
  };
  const handleSelectBot = (botId: string) => selectSpace(spaceForBot(botId));

  const handleBotDeleted = (botId: string) => {
    const threadId = canonicalThreadId(activeProfileId, botId);
    setThreads(prev => prev.filter(t => t.id !== threadId));
    const deletedScope = scopeKey(activeProfileId, botId, "");
    beginDirectoryRequest(botSessionsReqSeqRef.current, deletedScope);
    const copy = { ...directoryRef.current };
    delete copy[deletedScope];
    directoryRef.current = copy;
    setDirectories(copy);
    reservations.current.delete(deletedScope);
    remembered.current.delete(deletedScope);
    setBotsWorkspace(old => old && { ...old, bots: old.bots.filter(b => b.id !== botId) });
    if (navRef.current.activeProfileId === activeProfileId) navigate({ type: "BOT_DELETED", deletedBotId: botId });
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

  const handleOpenConfig = useCallback(async () => {
    await invoke("open_config_in_editor").catch(err => showToast(errorText(err)));
  }, [showToast]);

  const openSettings = () => {
    if (inspector || contextOpen || rollbackOpen || confirmCopy || roundtableOpen || settingsOpen) return;
    setPaletteOpen(false);
    setSidebarPeekOpen(false);
    setSettingsOpen(true);
  };

  const openPalette = useCallback((query = "", mode: "root" | "compute" = "root") => {
    setPaletteMode(mode);
    setPaletteQuery(query);
    setPaletteOpen(true);
  }, []);

  const openCompute = (query = "") => openPalette(query, "compute");
  const openRoundtable = () => {
    if (activeRequestIdRef.current) {
      showToast("等这一轮回答结束后再发起圆桌");
      return;
    }
    setRoundtableOpen(true);
  };

  const handleDeleteThread = (id: string) => {
    if (id === streamingThreadIdRef.current) {
      showToast("这一轮还在生成，先按 Esc 停止再删除");
      return;
    }
    const thread = visibleThreads.find(t => t.id === id);
    const sessionId = thread?.remoteSessionId && scopeKey(activeProfileId, thread.botId ?? "default", thread.remoteSessionId);
    setThreads((prev) => prev.filter((t) => t.id !== id));
    if (navRef.current.activeThreadId === id) {
      navigate({ type: "ACTIVE_THREAD_DELETED", nextRoundtableId: roundtables.find(t => t.id !== id)?.id });
    }
    if (sessionId) {
      if (remembered.current.get(scope)?.id === id) remembered.current.delete(scope);
      // 服务端上的会话不删：别的平台可能还在用。只是从这里不再列出来
      setHiddenRemoteIds((prev) =>
        hiddenIds(prev, sessionId)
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
    streamBody.current = undefined;
    childScope.current = undefined;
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
    const cancelledThreadId = streamingThreadIdRef.current;
    streamBody.current?.flush();
    releaseStream();
    pendingTextRef.current = "";
    pendingReasoningRef.current = "";
    // 调度器在请下一位发言之前会看到它，不再往下进行
    if (roundtableRef.current) roundtableRef.current.cancelled = true;
    // 在等待停止回执之前结算当前轮，迟到回执不能取消下一轮。
    setThreads((prev) =>
      prev.map((thread) => thread.id !== cancelledThreadId ? thread : ({
        ...thread,
        messages: thread.messages.map((message) =>
          message.status === "streaming"
            ? {
                ...message,
                status: "cancelled" as const,
                activities: undefined,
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
    try {
      await invoke("cancel_stream", { requestId });
    } catch (err) {
      showToast(`停止请求没有送达：${errorText(err)}`);
    }
  }, [releaseStream, showToast]);

  const handleSteer = async (input: string) => {
    const requestId = activeRequestIdRef.current;
    const threadId = streamingThreadIdRef.current;
    const message = threadsRef.current.find(t => t.id === threadId)?.messages.find(m => m.status === "streaming");
    if (!requestId || !message || streamBody.current?.id !== message.id || threadId !== navRef.current.activeThreadId ||
        draftSlotKeyOf(navRef.current) !== draftKey) {
      showToast("运行状态已变化，内容已保留");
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
      showToast(failureNotice[kind] ?? "插话未确认，文字已退回原草稿。" + errorText(err));
    }
  };

  const handleDecideApproval = useCallback(
    async (approval: PendingApproval, choice: ApprovalChoice) => {
      if (approval.choices && !approval.choices.includes(choice)) return;
      const markResolved = (resolvedChoice: string | undefined) =>
        setThreads((prev) =>
          prev.map((thread) => ({
            ...thread,
            messages: thread.messages.map((message) =>
              message.pendingApproval?.requestId === approval.requestId &&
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
          requestId: approval.requestId,
        });
      } catch (err) {
        markResolved(undefined);
        showToast(`审批没有送达：${errorText(err)}`);
      }
    },
    [showToast]
  );

  const handleForkFromHere = async (messageId: string) => {
    const thread = currentThread;
    if (draft.hold || blockedByRecovery || readError || reading || accessDenied(listing)) return;
    if (thread?.readOnly) { if (canCopy) askToCopy(thread); return; }
    if (!thread || !thread.messages.some((m) => m.id === messageId)) return;
    if (thread.id === streamingThreadIdRef.current) {
      showToast("等这一轮回答结束后再派生分支");
      return;
    }
    const origin = selection.current;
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
      thread.remoteSessionId && !native &&
      connection?.capabilities?.supportsSessionsApi
    ) {
      try {
        const forkedSessionId = await invoke<string | null>("fork_session", {
          profileId: thread.profileId,
          sessionId: thread.remoteSessionId,
          title: forked.title,
          // 分支还是同一位专家分身的对话，服务端也在它的作用域下派生
          botId: thread.botId && thread.botId !== "default" ? thread.botId : null,
        });
        if (forkedSessionId) {
          forked = bindServerFork(forked, forkedSessionId);
        }
      } catch (err) {
        showToast(`服务端派生没有成功，改为在本地复制：${errorText(err)}`);
      }
    }
    setThreads((prev) => [forked, ...prev]);
    if (origin !== selection.current || navRef.current.activeThreadId !== thread.id) return;
    refreshSessions();
    navigate({ type: "SELECT_THREAD", thread: forked });
    showToast("已派生出新的对话分支");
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
    void handleSend("继续完成上一步数没有做完的部分，从中断的地方接着做");
  };

  // 工作目录和模型跟着对话走。还没有对话时先记成草稿，
  // 第一条消息建出对话时带过去，之后新开的对话又回到默认
  const overrideFor = (patch: Partial<Pick<ComposerDraft, "workingDir" | "modelOverride" | "reasoningEffort" | "effortSource">>) => {
    updateDraft(d => ({ ...d, ...patch }));
    const fields = { ...("workingDir" in patch && { workingDir: patch.workingDir }),
      ...("modelOverride" in patch && { modelOverride: patch.modelOverride }) };
    if (preview) setPreview(prev => prev && { ...prev, ...fields });
    if (activeThreadId) setThreads(prev => prev.map(thread => thread.id === activeThreadId
      ? { ...thread, ...fields } : thread));
  };

  const handleSetWorkingDir = (dir: string | null) => overrideFor({ workingDir: dir?.trim() || null });

  const applyCompute = async (value: ModelOption | null, level: string | null, effortOnly = false) => {
    if (draftSlotKeyOf(navRef.current) !== draftKey) return;
    const model = normalizeModelOverride(value);
    const selected = model ?? findCatalogModel(models, compute.provider, compute.modelId);
    const declared = selected && findCatalogModel(models, selected.provider, selected.id);
    const valid = level && effortsForModel(declared).includes(level) ? level : null;
    const remote = native && !round && currentThread?.remoteSessionId;
    if (remote && (model || (!effortOnly && activeModelOverride))) {
      if (sendPendingRef.current || activeRequestIdRef.current || restoring.current || reading ||
          readError || currentThread?.readOnly || blockedByRecovery || !connection?.ok) {
        showToast("当前会话暂时无法切换模型，草稿已保留");
        return;
      }
      const pending = Symbol();
      const origin = selection.current;
      sendPendingRef.current = pending;
      try {
        const route = await invoke<{ model: string; provider: string | null }>("switch_session_model", {
          profileId: activeProfileId, botId: activeBotId, sessionId: remote,
          requestId: newRequestId(), model: model?.id ?? null, provider: model?.provider || null,
        });
        if (origin !== selection.current || draftSlotKeyOf(navRef.current) !== draftKey) return;
        const accept = (t: ChatThread) => t.id === activeThreadId && t.remoteSessionId === remote
          ? { ...t, sessionModel: route.model, sessionProvider: route.provider } : t;
        setPreview(prev => prev && accept(prev));
        setThreads(prev => prev.map(accept));
      } catch (error) {
        if (origin === selection.current) showToast("切换模型失败，草稿已保留 · " + errorText(error));
        return;
      } finally {
        if (sendPendingRef.current === pending) sendPendingRef.current = null;
      }
    }
    if (value && declared) rememberSelection(computeScope, declared, valid);
    const sameBase = !remote && model && keyOf(model) === modelKeyOf(baseCompute.provider, baseCompute.modelId);
    const sessionLevel = sameBase && valid === baseCompute.reasoningEffort ? null : valid;
    overrideFor({
      modelOverride: sameBase ? null : model,
      reasoningEffort: sessionLevel,
      effortSource: sessionLevel && declared ? { model: declared.id, provider: declared.provider ?? "" } : undefined,
    });
    forgetLegacyEffort(activeProfileId, activeBotId, activeThreadId ?? "");
  };
  const changeEffort = (level: string | null) => {
    const selected = findCatalogModel(models, compute.provider, compute.modelId);
    if (!activeModelOverride && selected) rememberSelection(computeScope, selected, level);
    void applyCompute(activeModelOverride, !activeModelOverride && level === baseCompute.reasoningEffort ? null : level, true);
  };

  const handleForkCurrentThread = () => {
    const thread = currentThread;
    const last = thread?.messages[thread.messages.length - 1];
    if (!thread || !last) {
      showToast("当前对话还没有可以派生的回答");
      return;
    }
    void handleForkFromHere(last.id);
  };

  // 全局快捷键：⌘K 命令面板、⌘B 切换侧边栏、⌘N 新对话、⌘, 偏好设置、⌘⇧, 编辑配置、
  // Esc 停止生成，以及审批卡片上的 Y / S / A / N
  const keysRef = useLatest({
    cancel: () => void handleCancelStream(),
    newChat: handleNewChat, defaultChat: handleDefaultChat, openIdentity,
    selectNumber: (n: number) => {
      const id = n === 1 ? "default" : bots.filter(b => b.id !== "default")[n - 2]?.id;
      if (id) handleSelectBot(id);
    },
    toggleSidebar,
    openSettings, openConfig: () => void handleOpenConfig(),
    openPalette,
    exportChat: () => void exportChat(),
    decide: (approval: PendingApproval, choice: ApprovalChoice) =>
      void handleDecideApproval(approval, choice),
  });
  const overlaysRef = useLatest({
    settingsOpen, inspector, confirmCopy, contextOpen, rollbackOpen, paletteOpen, paletteMode, roundtableOpen, sidebarPeekOpen,
  });

  useEffect(() => {
    const togglePalette = (mode: "compute" | "root") => {
      if (overlaysRef.current.settingsOpen || overlaysRef.current.contextOpen || overlaysRef.current.rollbackOpen || overlaysRef.current.confirmCopy || overlaysRef.current.inspector || overlaysRef.current.roundtableOpen) return;
      if (overlaysRef.current.paletteOpen && overlaysRef.current.paletteMode === mode) {
        setPaletteOpen(false);
      } else {
        keysRef.current.openPalette("", mode);
      }
    };
    const nativeSettings = () => keysRef.current.openSettings();
    const nativeConfig = () => {
      const o = overlaysRef.current;
      if (!o.inspector && !o.contextOpen && !o.rollbackOpen && !o.confirmCopy && !o.roundtableOpen) {
        setPaletteOpen(false);
        keysRef.current.openConfig();
      }
    };
    const nativeCompute = () => {
      if (!document.activeElement?.closest("[data-subagents]")) togglePalette("compute");
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229 || e.defaultPrevented) return;
      if (e.metaKey && !e.altKey && !e.ctrlKey && (e.code === "Comma" || e.key === "," || (e.shiftKey && e.key === "<"))) {
        e.preventDefault();
        if (!e.repeat) e.shiftKey ? nativeConfig() : nativeSettings();
        return;
      }
      if (overlaysRef.current.settingsOpen || overlaysRef.current.contextOpen || overlaysRef.current.rollbackOpen || overlaysRef.current.inspector) return;
      if (overlaysRef.current.roundtableOpen) {
        if (e.key === "Escape") setRoundtableOpen(false);
        return;
      }
      if (overlaysRef.current.confirmCopy) { if (e.key === "Escape") setConfirmCopy(null); return; }
      if (e.metaKey || e.ctrlKey) {
        const key = e.key.toLowerCase();
        if (e.metaKey && e.shiftKey && !e.altKey && !e.ctrlKey && key === "e") {
          e.preventDefault();
          if (!e.repeat && !overlaysRef.current.paletteOpen && !document.activeElement?.closest("[data-subagents]")) keysRef.current.exportChat();
        } else if (e.metaKey && !e.altKey && !e.shiftKey && (key === "k" || key === "m")) {
          e.preventDefault();
          togglePalette(key === "m" ? "compute" : "root");
        } else if (e.metaKey && !e.altKey && (key === "n" || !e.shiftKey && /^[bi1-9]$/.test(key))) {
          e.preventDefault();
          setPaletteOpen(false);
          if (key === "n") e.shiftKey ? keysRef.current.defaultChat() : keysRef.current.newChat();
          else if (key === "b") keysRef.current.toggleSidebar();
          else if (key === "i") keysRef.current.openIdentity();
          else keysRef.current.selectNumber(Number(key));

        }
        return;
      }
      if (e.altKey) return;

      if (e.key === "Escape") {
        // 命令面板自己处理 Esc；其余的浮层从上往下，一下关一层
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
    window.addEventListener("dermes-compute", nativeCompute);
    window.addEventListener("dermes-settings", nativeSettings);
    window.addEventListener("dermes-config", nativeConfig);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("dermes-compute", nativeCompute);
      window.removeEventListener("dermes-settings", nativeSettings);
      window.removeEventListener("dermes-config", nativeConfig);
    };
  }, [keysRef, overlaysRef]);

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

    childScope.current = undefined;
    activeRequestIdRef.current = requestId;
    streamingThreadIdRef.current = threadId;
    setActiveRequestId(requestId);
    setStreamingBotId(request.botId);
    streamSupportsSteer.current = Boolean(connection?.capabilities?.supportsSteer);
    streamingRef.current = true;
    setAdmitted(false);
    let mayChangeSkills = /^\s*\/learn\s/.test(request.prompt);
    let accepted = false;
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
      if (rafIdRef.current !== null) cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
      const textChunk = pendingTextRef.current;
      const reasoningChunk = pendingReasoningRef.current;
      if (!textChunk && !reasoningChunk) return;
      pendingTextRef.current = "";
      pendingReasoningRef.current = "";
      setThreads((prev) =>
        patchMessage(prev, (message) => ({
          ...message,
          queued: false,
          content: message.content + textChunk,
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

    // 这一轮到此为止。completed、error 和取消只会生效一次
    let settled = false;
    const finish = () => {
      if (settled) return false;
      settled = true;
      flushPendingDeltas();
      if (!options.speaker) releaseStream();
      return true;
    };

    const markFailed = (error: unknown) => {
      const kind = recordDenial(activeProfileId, request.botId ?? "default", error, !accepted);
      // permission_denied 也可来自策略检查。只有续接已有会话时才提供迁移。
      const readonly = !options.speaker && Boolean(request.sessionId || request.previousResponseId)
        && ((kind === "readonly_session_409" && (!accepted || !apiFailure(error).code))
          || apiFailure(error).code === "session_read_only");
      const errorMessage = failureNotice[kind] ??
        (readonly && !native ? "服务端拒绝在此会话续聊（409 permission_denied）" : errorText(error));
      failure = errorMessage;
      setThreads((prev) =>
        patchMessage(prev.map(t => t.id === threadId && readonly
          ? { ...t, readOnly: true } : t), (message) => ({
          ...message,
          status: "error",
          activities: undefined,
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
      options.onFailure?.(errorMessage, kind);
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
        case "queue_state":
          setThreads(prev => patchMessage(prev, m => ({ ...m, queued: ev.queued })));
          break;
        case "workspace_resolved":
          setThreads(prev => prev.map(thread => {
            if (thread.id !== threadId) return thread;
            const index = thread.messages.findIndex(m => m.id === assistantMessageId) - 1;
            if (thread.messages[index]?.role !== "user") return thread;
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
          if (native && ev.sessionId && ev.runId) {
            childScope.current = {
              requestId, profileId: activeProfileId, botId: request.botId ?? "default",
              sessionId: ev.sessionId, runId: ev.runId,
            };
          }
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
                requestId,
                runId: ev.runId,
                approvalId: ev.approvalId,
                choices: ev.choices,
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
          if (!finish()) return;
          if (mayChangeSkills && navRef.current.activeProfileId === activeProfileId &&
              (botForSpace(navRef.current.activeSpaceId) ?? "default") === (request.botId ?? "default")) setSkillRevision(v => v+1);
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
        return { text, aborted: true, error: null };
      }
      if (!finish()) return { text, aborted: false, error: failure };
      markFailed(err);
    }
    // 按 Esc 之后后端把任务掐掉，这个调用本身是正常返回的
    if (!settled && activeRequestIdRef.current !== requestId) {
      return { text, aborted: true, error: null };
    }
    return { text, aborted: false, error: failure };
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
      showToast("这场圆桌里有分身已经不在了，没法接着讨论");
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
          modelOverride: choice.requestModel, reasoningEffort: choice.reasoningEffort,
          skillHint: null,
          botId: speaker.id,
        },
        { speaker: true, onAccepted: turn === 1 ? onAccepted : undefined, onFailure }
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
    skillHint: string | null = null,
    fromDraft = false
  ) => {
    // 发送前的准备（给永久 Bot Chat 绑会话）期间也算在生成：连按回车不会发出两条
    if (activeRequestIdRef.current || sendPendingRef.current || restoring.current) {
      showToast("上一条消息正在处理，草稿已保留");
      return;
    }
    const pending = Symbol();
    sendPendingRef.current = pending;
    try {
      // 文本附件的正文跟在消息后面，图片单独走结构化字段
      const prompt = buildPrompt(text, attachments);
      const images = imagesOf(attachments);
      const textFiles = attachments.filter((item) => item.kind === "text");
      const now = Date.now();
      const origin = selection.current;
      if (missingSpace || draftSlotKeyOf(navRef.current) !== draftKey || isReadingRemoteThread || readError ||
          currentThread?.readOnly || blockedByRecovery || draft.hold || checkingCompute || (activeThreadId && !currentThread)) return;
      if (!connection?.ok) {
        showToast(connection?.error || "节点尚未连接，草稿已保留");
        return;
      }
      const existing = currentThread;
      for (const target of existing?.participantBotIds ?? [resolveActualTargetBotId(nav, existing)]) {
        if (!target) continue;
        const entry = directoryRef.current[scopeKey(activeProfileId, target, "")];
        if (accessDenied(entry)) {
          showToast(entry.error);
          return;
        }
      }
      // 程序触发的续跑不消费输入框。/compact 也只消费命令本身，不清理未提交的附件。
      const sent = { ...draft, attachments };
      let acceptedKey: string | undefined;
      const consume = (key: string) => {
        if (!fromDraft) return;
        acceptedKey = key;
        setDraftsBySlot(prev => consumeDraft(prev, draftKey, sent, key));
      };
      const restore = (error: string, kind: ApiFailureKind) => {
        const key = acceptedKey ?? draftKey;
        const hold = kind === "unknown_execution_409" || kind === "admission_queued_503" ? kind : undefined;
        if (acceptedKey || hold) setDraftsBySlot(prev => {
          const current = prev[key] ?? draft;
          const restored = acceptedKey ? returnDraft(current, sent) : current;
          return { ...prev, [key]: { ...restored, hold } };
        });
        if (!existing && !acceptedKey && !hold && selection.current === origin) showToast(error);
      };

      if (text === "/compact") {
        if (!native || !existing?.remoteSessionId || existing.participantBotIds) {
          showToast("当前会话无法使用原生压缩，未发送消息");
          return;
        }
        try {
          const result = await invoke<string>("compact_bot_session", {
            profileId: existing.profileId, botId: existing.botId ?? "default",
            sessionId: existing.remoteSessionId, requestId: newRequestId(),
          });
          if (origin !== selection.current || latestScope.current !== viewKey) return;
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
        await runRoundtableTurn(existing, {
          text,
          prompt,
          textFiles,
          images,
          now,
        }, () => consume(draftKey), restore);
        if (images.length > 0) {
          showToast("圆桌讨论不带图片：图片留在对话里，文字才会带给各位专家");
        }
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
        recordDenial(activeProfileId, botId, err);
        showToast((existing ? "主对话绑定失败：" : "新建会话失败：") + errorText(err));
        return;
      }
      if (accessDenied(directoryRef.current[destination])) {
        showToast(directoryRef.current[destination].error);
        return;
      }
      if (selection.current !== origin) {
        showToast("会话已切换，消息未发送，草稿已保留");
        return;
      }

      // Never expand attachments, generated continuations or a roundtable transcript.
      // The block lives only in this invocation, never in a draft or ChatMessage.
      let contextRefs: string[] | undefined;
      let workspaceContext: string | undefined;
      let sshRefs: TurnRequest["sshRefs"];
      let submitDir = workingDir;
      const refs = extractWorkspaceRefTokens(text, new Set(bots.map(b => b.id.toLowerCase())),
        new Set(skills.map(s => s.name.toLowerCase())));
      if (fromDraft && (refs.includeGitDiff || refs.filePaths.length)) {
        if (!workspace) {
          if (refs.includeGitDiff || refs.filePaths.some(p => /[./]/.test(p))) {
            showToast(botsWorkspace?.isLocalGateway || sshTarget ? "请先用 /cwd 绑定工作目录，引用仅按文字发送" : "远端节点不支持安全引用本机文件，引用仅按文字发送");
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
            const current = latestWorkspace.current;
            if (selection.current !== origin || current.key !== workspaceKey ||
                (current.sessionId && current.sessionId !== remoteSessionId) ||
                accessDenied(directoryRef.current[destination])) {
              showToast("会话或工作区已切换，未发送引用，草稿已保留");
              return;
            }
            if (block?.skippedNotices.length) showToast(block.skippedNotices[0]);
            if (block?.appendedMarkdown) {
              contextRefs = block.resolvedLabels;
              workspaceContext = block.appendedMarkdown;
            }
          } catch (err) {
            if (selection.current === origin && latestWorkspace.current.key === workspaceKey) showToast(errorText(err));
            return;
          }
        }
      }

      const userMessage: ChatMessage = {
        contextRefs,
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

      const base: ChatThread = existing ?? {
        id: targetThreadId, profileId: activeProfileId, sessionKey, workingDir, modelOverride,
        botId,
        title: "新会话", lastResponseId: null, messages: [], updatedAt: now,
      };
      const updated: ChatThread = {
        ...base, remoteSessionId, workingDir, modelOverride,
        title: base.title === "新会话" ? text.slice(0, 32) : base.title,
        messages: [...base.messages, userMessage, assistantMessage], updatedAt: now,
      };
      const appendTurn = () => setThreads(prev => [updated, ...prev.filter(t => t.id !== updated.id)]);
      // The create/resume snapshot may reject references after preflight.
      // Keep the original slot untouched until the gateway accepts the turn.
      const waitForAdmission = native && Boolean(workspaceContext || sshRefs);
      if (existing && !waitForAdmission) {
        setPreview(null);
        appendTurn();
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
        threadId: targetThreadId,
        assistantMessage,
        prompt, workspaceContext, sshRefs,
        images,
        sessionKey,
        previousResponseId,
        sessionId: remoteSessionId,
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
      sendPendingRef.current = null;
      const outcome = await stream;
      // 这一轮出错：多半是这位分身这会儿路由不过去。顺手刷新分身表，面板里的提示条才是最新的
      if (navRef.current.activeProfileId === activeProfileId && (botForSpace(navRef.current.activeSpaceId) ?? "default") === botId) {
        if (outcome.error !== null) void refreshBots();
        refreshSessions();
      }
    } finally {
      if (sendPendingRef.current === pending) sendPendingRef.current = null;
    }
  };

  const localThreads = React.useMemo(() => threads.filter(t => t.profileId === activeProfileId), [threads, activeProfileId]);
  const visibleThreads = React.useMemo(() => workspaceThreads(activeProfileId, [...bots.map(b => b.id), scopedBotId],
    localThreads, directories, botsWorkspace?.canonicalSessions, hiddenRemoteIds, reservations.current,
    native, [...remembered.current.values()], nav.lastThreadBySpace.default === canonicalThreadId(activeProfileId, "default")),
    [activeProfileId, bots, scopedBotId, localThreads, directories, botsWorkspace, hiddenRemoteIds, native, nav.lastThreadBySpace]);
  const rows = filterThreadsForSpace(visibleThreads, activeSpaceId);
  const main = rows.find(t => t.isCanonicalBotChat);
  const selectedRow = rows.find(t => t.id === activeThreadId);
  const currentThread = preview?.profileId === activeProfileId && preview.id === activeThreadId
    ? preview : selectedRow ?? null;
  const activeBotId = scopedBotId;
  const denied = accessDenied(listing);
  React.useLayoutEffect(() => {
    if (!restoreLanding.current || !selectedRow || !connection?.ok) return;
    restoreLanding.current = false;
    readThread(selectedRow);
  }, [selectedRow, connection?.ok, readThread]);
  useEffect(() => {
    if (listing?.status === "ok" && main?.remoteSessionId && activeThreadId === main.id &&
      preview && !preview.remoteSessionId && !sendPendingRef.current) readThread(main);
  }, [listing, activeThreadId, main?.remoteSessionId, preview?.remoteSessionId, readThread]);

  const previousAccess = useRef({ scope, denied });
  useEffect(() => {
    const prior = previousAccess.current;
    previousAccess.current = { scope, denied };
    if (prior.scope === scope && prior.denied && listing?.status === "ok" && currentThread?.remoteSessionId) {
      readThread(currentThread);
    }
  }, [scope, denied, listing?.status, currentThread, readThread]);
  const currentMessages = currentThread?.messages ?? [];
  const currentRow = rows.find(t => t.id === activeThreadId);
  const lastSync = useRef(new Map<string, number>());
  useEffect(() => {
    const syncMirror = () => {
      if (inspectorRef.current || restoring.current || denied || !currentThread?.remoteSessionId || streamingRef.current || reading || sendPendingRef.current) return;
      if (currentThread.messages.every(m => m.id.startsWith("rm_"))) readThread(currentThread);
    };
    window.addEventListener("focus", syncMirror);
    return () => window.removeEventListener("focus", syncMirror);
  }, [currentThread, denied, reading, readThread]);
  const remoteTime = listing?.rows.find(r => r.id === currentRow?.remoteSessionId)?.updatedAtMs ?? 0;
  const remoteChanged = currentThread && !reading && !activeRequestId &&
    currentThread.messages.some(m => !m.id.startsWith("rm_")) &&
    remoteTime > Math.max(currentThread.updatedAt, lastSync.current.get(currentThread.id) ?? 0) + 1000;
  const blockedByRecovery = Boolean(currentThread?.pausedUnknown || currentThread?.recoveredApprovals?.length);
  const isReadingRemoteThread = reading;

  const activeBot =
    activeBotId === "default"
      ? botById(bots, "default")
      : bots.find((bot) => bot.id === activeBotId);
  const paletteThreads = visibleThreads.filter(t => !t.isCanonicalBotChat || t.messages.length || t.remoteSessionId);
  const sidebarReachable = !!visibleThreads.length || hasL1;
  const canUnlockHistoryNav = narrow ? sidebarReachable : sidebarPinned ? !hasL1 : sidebarReachable;
  const canSteer = streamSupportsSteer.current;
  const jobsAvailable = native || Boolean(connection?.capabilities?.supportsJobsApi);
  const draftKey = draftSlotKeyOf(nav);
  const draft = draftsBySlot[draftKey] ?? {
    ...emptyDraft(currentThread), ...legacyEffort(activeProfileId, activeBotId, activeThreadId ?? ""),
  };
  const updateDraft = (change: (current: ComposerDraft) => ComposerDraft) => {
    // 首发已消费并删除原槽后，晚读完的附件应落入空槽，不能复活旧快照。
    const fallback = draftsBySlot[draftKey] ? emptyDraft(currentThread) : draft;
    setDraftsBySlot(prev => ({ ...prev, [draftKey]: change(prev[draftKey] ?? fallback) }));
  };
  const activeWorkingDir = draft.workingDir;
  const sessionId = currentThread?.remoteSessionId;
  const auditKey = sessionId && !round && !denied && !missingSpace
    ? scopeKey(activeProfileId, activeBotId, sessionId) : null;
  const audit = auditKey ? rollbackNotes.filter(n => n.key === auditKey) : [];
  const canReview = !!(auditKey && native && connection?.ok && currentThread && !currentThread.readOnly &&
    !currentThread.archived && !currentThread.participantBotIds && currentThread.profileId === activeProfileId &&
    (currentThread.botId ?? "default") === activeBotId && !blockedByRecovery && !reading && !readError &&
    !draft.hold && listing?.status === "ok");
  const target = React.useMemo(() => canReview && sessionId
    ? { profileId: activeProfileId, botId: activeBotId, sessionId } : null,
    [canReview, activeProfileId, activeBotId, sessionId]);
  const parent = childScope.current;
  const childTarget = native && connection?.ok && parent && parent.requestId === activeRequestId &&
    parent.profileId === activeProfileId && liveThread?.id === activeThreadId && liveMessage?.runId === parent.runId &&
    currentThread?.profileId === parent.profileId && showChat && !reading && !denied && !missingSpace &&
    !settingsOpen && !contextOpen && !rollbackOpen && !paletteOpen && !inspector && !roundtableOpen && !confirmCopy &&
    (round ? liveMessage.authorBotId === parent.botId :
      parent.botId === activeBotId && sessionId === parent.sessionId && !currentThread.readOnly)
    ? parent : undefined;
  const [available, setAvailable] = useState<typeof target>(null);
  useEffect(() => {
    setAvailable(null);
    if (!target || activeRequestId || rollbackOpen) return;
    let live = true;
    invoke<CheckpointList>("list_session_checkpoints", { ...target, onDisconnect: null })
      .then(list => { if (live && list.enabled && list.checkpoints.length) setAvailable(target); })
      .catch(() => { /* A missing RPC or permission never enables an entry. /rollback reports details. */ });
    return () => { live = false; };
  }, [target, activeRequestId, rollbackOpen, connection]);
  useEffect(() => { if (!target) setRollbackOpen(false); }, [target]);

  const openRollback = () => {
    if (!native) {
      showToast(botsWorkspace?.isLocalGateway ? "文件检查点回滚需要启用本机 Native Gateway 连接"
        : "远端 API 通道不支持文件系统回滚，请使用 Native Gateway");
    } else if (!target) showToast("请先打开有权限的可写 Gateway 会话");
    else setRollbackOpen(true);
  };
  const restoreCheckpoint = async (review: ReviewScope, hash: string, permit: number) => {
    const thread = currentThread;
    if (!target || !thread || !auditKey || target.sessionId !== review.sessionId ||
        navRef.current.activeThreadId !== thread.id || navRef.current.activeProfileId !== target.profileId ||
        activeRequestIdRef.current || streamingRef.current || sendPendingRef.current || restoring.current ||
        accessDenied(directoryRef.current[scope])) throw "会话正在处理其他操作或已变化，请重新预览";
    restoring.current = true;
    try {
      const result = await invoke<RestoreOutcome>("restore_session_checkpoint", { ...target, scope: review, hash, permit });
      const message = describeRestore(result, hash);
      const note = { key: auditKey, at: Date.now(), note: new Date().toLocaleString() + " · " + message };
      const notes = [...rollbackNotes, note].slice(-200);
      setRollbackNotes(notes);
      try { localStorage.setItem(AUDIT_KEY, JSON.stringify(notes)); } catch { /* 本次窗口仍可见 */ }

      // Never append a shorter transcript to the pre-rewind mirror. Invalidate
      // both the original local ID (possibly a physical alias) and owner ID.
      const mayRewind = result.status === "unknown" || (result.status !== "failed" && result.historyRemoved !== 0);
      const clean = mayRewind ? invalidateHistory(thread) : thread;
      if (mayRewind) {
        const cleared = threadsRef.current.map(t => {
          if (t.profileId !== target.profileId || (t.botId ?? "default") !== target.botId) return t;
          if (t.id === thread.id) return clean;
          return t.remoteSessionId === target.sessionId ? invalidateHistory(t) : t;
        });
        threadsRef.current = cleared;
        persistThreads(cleared);
        setThreads(cleared);
      }
      setRollbackOpen(false);
      if (navRef.current.activeProfileId === target.profileId && navRef.current.activeThreadId === thread.id) {
        showToast(message);
        readThread(clean);
        refreshSessions();
      }
    } finally { restoring.current = false; }
  };

  const showStageZero = !audit.length && !currentMessages.length && !reading && !readError && !currentThread?.readOnly;
  const activeProfile = profiles.find(p => p.id === activeProfileId);
  const viewKey = JSON.stringify([activeProfileId, activeBotId, activeThreadId, sessionId, native, denied, missingSpace, connection?.ok]);
  const latestScope = useRef(viewKey);
  React.useLayoutEffect(() => {
    latestScope.current = viewKey;
    setContextOpen(false);
    setToast(prev => prev?.path ? null : prev);
  }, [viewKey]);
  const contextTarget = React.useMemo(() => auditKey && native && connection?.ok && sessionId &&
    currentThread?.profileId === activeProfileId && (currentThread.botId ?? "default") === activeBotId
    ? {profileId: activeProfileId, botId: activeBotId, sessionId} : null,
    [auditKey, native, connection?.ok, sessionId, activeProfileId, activeBotId, currentThread?.profileId, currentThread?.botId]);
  const openContext = () => {
    if (denied || missingSpace || reading || readError) return showToast("当前会话暂不可读");
    setContextOpen(true);
  };
  const exportChat = async () => {
    if (exporting.current) return;
    if (!currentThread || !currentMessages.length || denied || missingSpace || reading || readError ||
        currentThread.profileId !== activeProfileId || (!round && (currentThread.botId ?? "default") !== activeBotId)) {
      showToast("暂无可导出的会话内容");
      return;
    }
    exporting.current = true;
    const origin = selection.current;
    try {
      const path = await invoke<string>("export_thread_markdown", {
        title: archiveTitle(currentThread.title),
        content: serializeThreadToMarkdown(currentThread, new Date(), activeProfile?.name),
      });
      if (origin === selection.current && latestScope.current === viewKey) showToast("已导出到下载目录", path);
    } catch {
      if (origin === selection.current && latestScope.current === viewKey) showToast("导出失败，请检查下载目录权限和可用空间");
    } finally { exporting.current = false; }
  };
  const sshTarget = native && activeProfile?.hasSshTunnel ? activeProfile.workspaceSshTarget : undefined;
  const workspace: WorkspaceScope | undefined = activeWorkingDir && (botsWorkspace?.isLocalGateway || sshTarget) &&
      !round && !currentThread?.participantBotIds && connection?.ok && !denied ? {
    profileId: activeProfileId, botId: activeBotId, workingDir: activeWorkingDir, sshTarget,
    sessionId: currentThread?.remoteSessionId ?? null, expectedTransport: native ? "gateway" : "api",
  } : undefined;
  // First send can bind an initially empty Bot Chat while expansion awaits IPC.
  const workspaceKey = JSON.stringify([draftKey, workspace?.profileId, workspace?.botId,
    workspace?.workingDir, workspace?.expectedTransport, workspace?.sshTarget]);
  const latestWorkspace = useLatest({ key: workspaceKey, sessionId: workspace?.sessionId });
  const activeModelOverride = React.useMemo(() => normalizeModelOverride(draft.modelOverride, models), [draft.modelOverride, models]);
  const computeScope = scopeKey(activeProfileId, activeBotId, "");
  const sessionModel = currentThread?.sessionModel !== "hermes-agent" ? currentThread?.sessionModel : null;
  const runtimeModel = sessionModel || catalog?.runtimeModel || (activeBotId === "default" ? connection?.activeModel : null);
  const runtimeProvider = sessionModel ? currentThread?.sessionProvider : catalog?.runtimeProvider;
  const [baseCompute, compute] = React.useMemo(() => {
    const params = { activeProfile, activeBot, explicitDefault: botsWorkspace?.isLocalGateway, models, activeModelFromHealth: runtimeModel, runtimeProvider };
    const base = resolveEffectiveCompute({ ...params, sessionModelOverride: null, sessionReasoningEffort: null });
    const selected = draft.modelOverride || draft.reasoningEffort ? resolveEffectiveCompute({ ...params,
      sessionModelOverride: activeModelOverride,
      sessionReasoningEffort: draft.reasoningEffort, effortSource: draft.effortSource }) : base;
    return [base, selected];
  }, [activeProfile, activeBot, botsWorkspace?.isLocalGateway, models, runtimeModel, runtimeProvider, activeModelOverride, draft.reasoningEffort, draft.effortSource]);
  const checkingCompute = !catalog && Boolean(draft.reasoningEffort || ((activeBotId !== "default" || botsWorkspace?.isLocalGateway) && activeBot?.model) || activeBot?.reasoningEffort ||
    activeProfile?.reasoningEffort || activeProfile?.model && activeProfile.model !== "hermes-agent");
  useEffect(() => {
    if (!draft.reasoningEffort || compute.hasEffortOverride || !models.length || reading || readError ||
        (activeBotId !== "default" && !activeBot) || !findCatalogModel(models, compute.provider, compute.modelId)) return;
    updateDraft(d => d.reasoningEffort === draft.reasoningEffort && d.effortSource === draft.effortSource
      ? { ...d, reasoningEffort: null, effortSource: undefined } : d);
    forgetLegacyEffort(activeProfileId, activeBotId, activeThreadId ?? "");
  }, [draftKey, draft.reasoningEffort, models, compute.modelId, compute.provider, compute.hasEffortOverride, reading, readError, activeBot]);
  const canCopy = currentThread?.readOnly && !blockedByRecovery && !denied && !draft.hold && !readError && !reading && !currentThread.participantBotIds;
  const continueHere = () => {
    if (!canCopy || !currentThread || !confirmCopy || currentThread.id !== confirmCopy.sourceThreadId ||
        activeProfileId !== confirmCopy.targetProfileId || activeBotId !== confirmCopy.targetBotId ||
        draftSlotKeyOf(navRef.current) !== draftKey) return;
    const thread = confirmCopy.newThread;
    const action = { type: "BIND_CREATED_THREAD", threadId: thread.id, spaceId: spaceForBot(confirmCopy.targetBotId) } as const;
    const target = draftSlotKeyOf(reduceWorkspaceNav(nav, action));
    // navigate 同步更新 navRef，第二次点击无法再通过原槽校验。
    navigate(action);
    setDraftsBySlot(prev => ({
      ...prev, [target]: continuationDraft(prev[draftKey] ?? draft, refusedQuestion(currentThread)),
    }));
    setThreads(prev => [{ ...thread, workingDir: activeWorkingDir, modelOverride: activeModelOverride }, ...prev]);
    showToast("已创建本地会话。确认内容后再发送");
  };

  const skillScope: SkillScope = {profileId:activeProfileId, botId:activeBotId, transport:native?"gateway":"api",
    sessionId:native ? currentThread?.remoteSessionId : null, workingDir:activeWorkingDir};
  const skillKey = JSON.stringify([draftKey, skillScope]);
  const skills = useSkillCatalog(skillScope, !!connection?.ok && !denied, skillRevision);
  const refreshSkills = (scope:SkillScope) => {
    const now = navRef.current;
    if (scope.profileId === now.activeProfileId && scope.botId === (botForSpace(now.activeSpaceId) ?? "default"))
      setSkillRevision(v => v+1);
  };
  const insertSkill = (text:string) => {
    if (draftSlotKeyOf(navRef.current) !== draftKey) return;
    const caret = inspector?.entry?.mentionCaret;
    updateDraft(d => {
      if (caret != null && text.startsWith("@") && d.text === draft.text) {
        const result = completeSkill(d.text, caret, text.slice(1).trim());
        if (result.text !== d.text) return {...d, text:result.text, textVersion:(d.textVersion ?? 0)+1};
      }
      return appendSkillDraft(d,text);
    });
    setInspector(null);
    navigate({type:"NARROW_GO", pane:"chat"});
    setFocusVersion(v => v+1);
  };
  const composerProps: Omit<ComposerProps, "centered"> = {
    draft, draftKey, onDraftChange: updateDraft,
    focusVersion, onOpenSkills: openSkills,
    onOpenContext: openContext, onExport: exportChat, onRollback: openRollback,
    onOpenSettings: openSettings, onCycleTheme: cycleTheme, sendKeyMode: preferences.sendKeyMode,
    visible: showChat && !settingsOpen && !contextOpen && !rollbackOpen && !inspector && !paletteOpen && !roundtableOpen && !confirmCopy,
    readOnly: currentThread?.readOnly,
    isStreaming: Boolean(activeRequestId),
    sendBlocked: switchingProfileRef.current || missingSpace || Boolean(activeThreadId && !currentThread) || blockedByRecovery || Boolean(draft.hold) || denied || (activeBotId !== "default" && !listing?.status) || checkingCompute || reading || Boolean(readError || currentThread?.readOnly),
    canSteer: admitted && canSteer && streamingThreadIdRef.current === activeThreadId && !currentThread?.readOnly,
    skills,
    bots,
    activeBotId,
    isCanonicalBotChat: Boolean(currentThread?.isCanonicalBotChat),
    workingDir: activeWorkingDir, workspace,
    compute, onOpenCompute: openCompute, onChangeEffort: changeEffort, onClearCompute: () => applyCompute(null, null),
    onSend: handleSend,
    onSteer: handleSteer,
    onCancel: handleCancelStream,
    onNotify: showToast,
    onOpenCommandPalette: openPalette,
    onOpenRoutines: openRoutines, onOpenMemory: openMemory, onOpenIdentity: openIdentity,
    onOpenRoundtable: openRoundtable,
    onNewChat: handleNewChat,
    onForkCurrentThread: handleForkCurrentThread,
    onSetWorkingDir: handleSetWorkingDir,
  };

  const sidebar = (mode: "pinned" | "floating") => (
    <WorkspaceSidebar mode={mode} bots={bots} nav={nav} layout={layout} streamingBotId={streamingBotId}
      onOpenSettings={openSettings}
      spaceName={round ? i18n.t("sidebar.roundtables") : activeBot?.name ?? scopedBotId} roundtables={roundtables.length}
      rows={rows.filter(t => !t.isCanonicalBotChat)} main={main} entry={listing}
      onLoad={offset => void loadPage(activeProfileId, scopedBotId, offset, true)}
      onRefresh={() => void loadPage(activeProfileId, scopedBotId, 0, true)}
      onSelectSpace={selectSpace} onToggle={toggleSidebar} onResize={resizeColumn}
      onOpen={openThread} onDelete={handleDeleteThread} onNewChat={handleNewChat}
      onInspector={openIdentity} onBack={() => navigate({ type: "NARROW_BACK", hasL1Rail: hasL1 })}
      onCreateBot={botsWorkspace?.isLocalGateway ? () => setInspector({tab:"identity", creating:true}) : undefined}/>
  );

  return (
    <I18nContext.Provider value={i18n}>
    <div className="h-screen w-screen flex overflow-hidden bg-transparent text-zinc-900 dark:text-zinc-100">
      {narrow ? !showChat && sidebar("pinned") :
        <SidebarMotion open={sidebarPinned}>{sidebar("pinned")}</SidebarMotion>}
      {!narrow && !sidebarPinned && (
        <div onMouseEnter={() => setSidebarPeekOpen(true)} onMouseLeave={() => setSidebarPeekOpen(false)}
          className="fixed left-0 top-11 bottom-0 w-2.5 z-30">
          <SidebarMotion floating open={sidebarPeekOpen}>{sidebar("floating")}</SidebarMotion>
        </div>
      )}

      {/* 主舞台 */}
      <main style={showChat ? undefined : { display: "none" }} className="flex-1 min-w-0 h-full flex flex-col bg-white/95 dark:bg-[#141416]/95 backdrop-blur-md">
        <TitleBar
          canShowSidebarToggle={canUnlockHistoryNav}
          sidebarPinned={!narrow && sidebarPinned}
          backToSessions={narrow}
          onToggleSidebar={toggleSidebar}
          profiles={profiles}
          activeProfileId={activeProfileId}
          connection={connection}
          checkingHealth={checkingHealth}
          canStartNewChat={!!activeThreadId && (narrow || !sidebarPinned)}
          activeBot={round ? undefined : activeBot} roundtable={round}
          totalBotsCount={bots.length}
          onNewChat={handleNewChat}
          onOpenCommandPalette={() => openPalette()}
          onOpenIdentity={openIdentity}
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
          {missingSpace && <div role="alert" className="text-xs text-amber-600 p-2">
            当前节点未列出 @{scopedBotId}，草稿已保留，请刷新分身或切换至其他身份。
          </div>}
          {readError ? (
            <div role="alert" className="m-auto p-6 text-sm break-words">{readError} <button className="underline" onClick={() => currentThread && readThread(currentThread)}>重试</button></div>
          ) : showStageZero ? (
            currentThread && isRoundtableThread(currentThread) ? (
              /* 刚开的圆桌：议题当标题，把问题发出去讨论就开始 */
              <h1 className="flex items-center gap-2 text-xl font-medium tracking-tight text-zinc-800 dark:text-zinc-200 mb-6 text-center">
                <Users className="w-5 h-5 shrink-0 text-zinc-400 dark:text-zinc-500" />
                {currentThread.title}
              </h1>
            ) : activeBotId !== "default" ? (
              /* 当前这位不是 default：标题换成它的名字，下面一行是它的职责 */
              <div className="flex flex-col items-center mb-6">
                <h1 className="flex items-center gap-2.5 text-xl font-medium tracking-tight text-zinc-800 dark:text-zinc-200">
                  <span
                    className="w-2.5 h-2.5 rounded-full"
                    style={{ backgroundColor: botAccentHex(activeBotId) }}
                  />
                  {activeBot?.name ?? "@" + activeBotId}
                </h1>
                {activeBot?.description && (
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
          ) : isReadingRemoteThread && !(currentThread?.isCanonicalBotChat && currentMessages.length) ? (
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
            <MessageList autoExpandTrace={preferences.autoExpandTrace}
              key={activeThreadId}
              messages={currentMessages}
              childScope={native ? childTarget : null}
              audit={audit}
              onOpenContext={openContext}
              onRollback={target && available === target ? openRollback : undefined}
              onDecideApproval={handleDecideApproval}
              onLearnFromMessage={() => insertSkill(composeLearnDraft())}
              onForkFromHere={handleForkFromHere}
              onContinueIncomplete={draft.hold || currentThread?.readOnly ? undefined : handleContinueIncomplete}
            />
          )}

          {remoteChanged && currentThread && (
            <button className="text-xs mb-2 underline" onClick={() => {
              lastSync.current.set(currentThread.id, remoteTime);
              readThread(currentThread);
            }}>服务端有更新，点击同步</button>
          )}
          {blockedByRecovery && native && currentThread && !reading && !readError && !denied && (
            <SessionRecovery key={draftKey} thread={currentThread} onRefresh={unlocked => {
              if (unlocked) updateDraft(d => d.hold === "unknown_execution_409" ? { ...d, hold: undefined } : d);
              readThread(currentThread);
            }} />
          )}
          {draft.hold && !(native && currentThread?.pausedUnknown) && (
            <p role="alert" className="mx-6 mb-2 text-center text-xs text-amber-700 dark:text-amber-300">
              {failureNotice[draft.hold]}
              <button className="underline ml-2" onClick={() => updateDraft(d => ({ ...d, hold: undefined }))}>已在原入口核实</button>
            </p>
          )}
          {canCopy && currentThread && (
            <div className="mx-6 mb-2 text-center text-xs leading-5 text-zinc-600 dark:text-zinc-300">
              此会话只读，无法在原会话续聊。
              {confirmCopy && currentThread.id === confirmCopy.sourceThreadId ? (
                <div role="dialog" aria-label="在新会话继续">
                  <p>在原节点 {profiles.find(p => p.id === activeProfileId)?.name}（{confirmCopy.targetProfileId}）· @{confirmCopy.targetBotId} 新建对话。
                    仅复制最近 20 轮已完成的可见问答，每轮合计最多 8,000 字。
                    将带入 {confirmCopy.copiedTurnCount}/{confirmCopy.totalCompletedTurnCount} 轮。
                    {confirmCopy.truncatedTurns && "更早的问答已省略。"}{confirmCopy.truncatedChars && "超长问答已截断。"}
                    历史附件、插话和工具状态不迁移。保留草稿和未发附件，确认后需手动发送。</p>
                  <button autoFocus className="underline mr-4" onClick={() => setConfirmCopy(null)}>取消</button>
                  <button className="underline" onClick={continueHere}>确认创建</button>
                </div>
              ) : <button className="underline" onClick={() => askToCopy(currentThread)}>在新会话继续</button>}
            </div>
          )}
          {activeRequestId && streamingThreadIdRef.current !== activeThreadId &&
            <p className="text-center text-xs mb-2">其他会话正在生成，结束后可发送</p>}
          {denied && <p role="alert" className="text-xs text-center px-3 text-amber-700 dark:text-amber-300">
            {listing?.error} <button className="underline" onClick={() => void loadPage(activeProfileId, activeBotId, 0, true)}>重试</button>
          </p>}
          {draft.reasoningEffort && !compute.hasEffortOverride && !currentThread?.readOnly && <p className="text-xs text-center text-amber-700 dark:text-amber-300">{checkingCompute ? "正在核实思考强度…" : "思考强度暂不可用，发送将跟随默认"}</p>}
          {activeWorkingDir && botsWorkspace?.isLocalGateway && !currentThread?.participantBotIds &&
            <ProjectSkillsTrustBar key={skillKey} slot={draftKey} scope={skillScope} ignored={ignoredProjects} onChanged={refreshSkills}/>}
          <Composer centered={showStageZero} {...composerProps} />
        </div>
      </main>

      {/* Stage 2：隐形专家命令面板 (⌘K 或 /) */}
      {rollbackOpen && target && <RollbackSheet
        key={JSON.stringify([target, activeThreadId, activeWorkingDir, activeRequestId])}
        target={target} streaming={!!activeRequestId} workingDir={activeWorkingDir}
        onClose={() => setRollbackOpen(false)} onRestore={restoreCheckpoint} />}
      {contextOpen && <ContextBreakdownModal key={viewKey} target={contextTarget} messages={currentMessages}
        onClose={() => setContextOpen(false)}
        onCompact={target && !activeRequestId && !checkingCompute ? async () => {
          const result = await handleSend("/compact");
          if (!result) throw Error();
          return result;
        } : undefined} />}
      {settingsOpen && <SettingsModal
        preferences={preferences} onUpdatePreferences={updatePreferences}
        systemLocale={resolveUiLocale("system", systemLocale)}
        onClose={() => setSettingsOpen(false)}
        profiles={profiles} activeProfileId={activeProfileId} connection={connection}
        checkingHealth={checkingHealth} isLocalGateway={!!botsWorkspace?.isLocalGateway}
        isStreaming={!!activeRequestId || !!sendPendingRef.current || !!roundtableRef.current}
        onSelectProfile={handleSelectProfile} onRefreshHealth={() => void refreshHealth()}
        onProfilesChanged={profilesChanged} onOpenConfigInEditor={handleOpenConfig}
      />}
      <CommandPalette onOpenSettings={openSettings} onCycleTheme={cycleTheme}
        onOpenContext={openContext} onExport={exportChat}
        onRollback={target && available === target ? openRollback : undefined}
        onOpenSkills={openSkills}
        initialMode={paletteMode}
        effectiveCompute={compute}
        scope={computeScope}
        onOpenCompute={openCompute}
        onChangeEffort={changeEffort}
        open={paletteOpen}
        initialQuery={paletteQuery}
        onClose={() => setPaletteOpen(false)}
        profiles={profiles}
        activeProfileId={activeProfileId}
        connection={connection}
        models={models}
        threads={paletteThreads}
        bots={bots}
        sidebarPinned={sidebarPinned && !narrow}
        canFork={Boolean(currentThread?.messages.length)}
        jobsAvailable={jobsAvailable}
        currentWorkingDir={activeWorkingDir}
        onNewChat={handleNewChat}
        onOpenRoutines={openRoutines} onOpenMemory={openMemory} onDefaultChat={handleDefaultChat}
        onOpenIdentity={openIdentity}
        onOpenRoundtable={openRoundtable}
        onSelectBot={(botId) => void handleSelectBot(botId)}
        onToggleSidebarPin={toggleSidebar}
        onSelectProfile={handleSelectProfile}
        onApplyComputeOverride={applyCompute}
        onSelectThread={id => {
          const thread = paletteThreads.find(t => t.id === id);
          if (thread) openThread(thread);
        }}
        onForkCurrentThread={handleForkCurrentThread}
        onSetWorkingDir={handleSetWorkingDir}
        onRefreshHealth={() => void refreshHealth()}
        onOpenConfig={handleOpenConfig}
      />

      {inspector && activeProfile && <AgentInspectorModal key={activeProfileId}
        initial={inspector} profile={activeProfile} scope={skillScope} bots={bots} jobsAvailable={jobsAvailable}
        local={!!botsWorkspace?.isLocalGateway} multiplex={!!botsWorkspace?.multiplexEnabled}
        onClose={() => setInspector(null)} onChanged={refreshSkills} onInsert={insertSkill}
        onNotify={showToast} onRefreshBots={refreshBots} onDeleted={handleBotDeleted}
        onCreated={bot => {
          setBotsWorkspace(old => old && { ...old, bots: [...old.bots.filter(b => b.id !== bot.id), bot] });
          handleSelectBot(bot.id);
        }}
        onOpenMain={id => {
          const stored = ensureCanonicalBotThread(localThreads, activeProfileId, { id }).thread;
          openThread(visibleThreads.find(t => t.id === stored.id) ?? stored);
          setInspector(null);
        }}/>}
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
          {toast.text}
          {toast.path && <button className="pointer-events-auto ml-2 underline"
            onClick={() => void invoke("reveal_thread_markdown", {path: toast.path}).catch(() => showToast("请在下载目录中查看导出文件"))}>
            在 Finder 中显示
          </button>}
        </div>
      )}
    </div>
    </I18nContext.Provider>
  );
};

export default App;
