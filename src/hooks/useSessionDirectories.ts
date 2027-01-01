import { reconcilePreview, TranscriptCache } from "../lib/renderCache";
import { failedPreview, refusalText, sessionRefusal } from "../lib/sessionRecovery";
import { useGatewayChanges } from "./useGatewayChanges";
import type { ProvidersWorkspaceState } from "../lib/providerStudio";
import type { Translator } from "../lib/i18n";
import { sameThread } from "../lib/turnVariants";
import { archiveFallbacks } from "../lib/threadArchive";
import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type RefObject } from "react";
import { invoke } from "@tauri-apps/api/core";
import type {
  BootstrapState, BotsWorkspaceState, ChatThread, ConnectionStatus, LoadedSessionDetail, RemoteMessageItem,
  SessionsPageResult, WorkspaceCatalog,
} from "../types";
import { apiFailure, classifyApiFailure } from "../lib/apiErrors";
import { canonicalThreadId, ensureCanonicalBotThread } from "../lib/bots";
import { uniqueModels } from "../lib/computeLens";
import {
  accessDenied, directoryFailure, emptyDirectory, mergePage, PAGE_SIZE, type Directory,
} from "../lib/sessionDirectory";
import { applySessionDetail, scopeKey } from "../lib/sessionHistory";
import {
  beginDirectoryRequest, botForSpace, filterThreadsForSpace, spaceOfThread, type WorkspaceNavState, type WorkspaceNavAction,
} from "../lib/workspaceNav";
import { workspaceThreads } from "../lib/workspaceThreads";
import type { StreamState } from "./useStreamController";
import type { ThreadStorage } from "./useThreadStorage";
import { errorText, useLatest } from "./shared";

/** 正在浏览的服务端快照。导航会清掉它，目录会写入它，所以单独先建好 */
export function useSessionSnapshot() {
  // 服务端浏览态不写入本地消息库。仅在用户发送时把快照纳入对话。
  const [preview, setPreview] = useState<ChatThread | null>(null);
  const [reading, setReading] = useState(false);
  const [mounted, setMounted] = useState<string | null>(null);
  const [mountReason, setMountReason] = useState<string | null>(null);
  const [readError, setReadError] = useState("");
  const selection = useRef(0);
  const restoreLanding = useRef(false);
  const remembered = useRef(new Map<string, ChatThread>());
  const clearSnapshot = useCallback(() => {
    setPreview(null);
    setMounted(null);
    setReading(false);
    setMountReason(null);
    setReadError("");
  }, []);
  return {
    mountReason, setMountReason, mounted, setMounted, preview, setPreview, reading, setReading, readError, setReadError, selection, restoreLanding, remembered,
    clearSnapshot,
  };
}

interface Args {
  nav: WorkspaceNavState;
  /** navigate 同步更新它，异步流程只认这一份 */
  navRef: RefObject<WorkspaceNavState>;
  navigate: (action: WorkspaceNavAction) => void;
  snapshot: ReturnType<typeof useSessionSnapshot>;
  stream: StreamState;
  storage: ThreadStorage;
  /** 档案台或设置弹窗开着的时候不重读配置，暂缓回焦刷新待关闭后补刷 */
  inspectorRef: RefObject<unknown>;
  modalBlockingRefresh?: boolean;
  t: Translator;
  showToast: (text: string, path?: string) => void;
  clearToast: () => void;
  setRollbackOpen: (open: boolean) => void;
  onBootstrap: (boot: BootstrapState) => void;
  onProfileReset: () => void;
}

/** 按 (profileId, botId) 分区的远端会话目录，以及节点连接、分身表和模型目录 */
export function useSessionDirectories({
  t, nav, navRef, navigate, snapshot, stream, storage, inspectorRef, modalBlockingRefresh = false, showToast, clearToast, setRollbackOpen,
  onBootstrap, onProfileReset,
}: Args) {
  const { activeProfileId, activeThreadId, activeSpaceId } = nav;
  const scopedBotId = botForSpace(activeSpaceId) ?? "default";
  const round = activeSpaceId === "roundtables";
  const {
    preview, setPreview, reading, setReading, setMountReason, setReadError, selection, restoreLanding, remembered,
  } = snapshot;
  const {
    activeRequestId, activeRequestIdRef, streamingRef, streamingThreadIdRef, sendPendingRef, roundtableRef, restoring,
  } = stream;
  const { threadArchive, restoredRows, threads, setThreads, hiddenRemoteIds } = storage;

  const [connection, setConnection] = useState<ConnectionStatus | null>(null);
  const native = connection?.activeTransport === "gateway";
  const [checkingHealth, setCheckingHealth] = useState(false);
  const [botsWorkspace, setBotsWorkspace] = useState<BotsWorkspaceState | null>(null);
  const bots = botsWorkspace?.bots ?? [];
  // 技能、模型、服务端会话三份目录。拉不到就是空的，不影响连接状态
  const [catalogResult, setCatalog] = useState<{ key: string; data: WorkspaceCatalog } | null>(null);
  const catalogKey = scopeKey(activeProfileId, scopedBotId, connection?.activeTransport ?? "api");
  const catalog = catalogResult?.key === catalogKey ? catalogResult.data : null;
  const [providerLists, setProviderLists] = useState<Record<string, ProvidersWorkspaceState>>({});
  const [catalogRevision, invalidateCatalog] = useReducer(n => n + 1, 0);
  const refreshProviders = (workspace: ProvidersWorkspaceState) => {
    const key = scopeKey(activeProfileId, workspace.botId, connection?.activeTransport ?? "api");
    setProviderLists(current => ({ ...current, [key]: workspace }));
    invalidateCatalog();
  };
  const studio = providerLists[catalogKey];
  const models = useMemo(() => {
    const rows = catalog?.models ?? [];
    if (!studio) return uniqueModels(rows);
    const curated = new Set(studio.customProviders.filter(p => !p.discoverModels).map(p => p.id));
    return uniqueModels([
      ...rows.filter(m => !m.provider || !curated.has(m.provider)),
      ...studio.customProviders.flatMap(p => p.models.map(m => ({ ...m, label: m.id, provider: p.id }))),
      ...studio.clientCustomModels.map(m => ({ ...m, label: m.id })),
    ]);
  }, [catalog, studio]);
  const catalogSeqRef = useRef(0);
  const healthSeqRef = useRef(0);
  const switchingProfileRef = useRef(false);
  const botsSeqRef = useRef(0);
  // 正在进行的"绑定永久 Bot Chat"请求，按节点和分身各留一份
  const botChatBindsRef = useRef(new Map<string, Promise<string | null>>());
  const translator = useLatest(t);
  const botsRef = useLatest(botsWorkspace);
  const connectionRef = useLatest(connection);
  const modalBlockingRef = useLatest(Boolean(modalBlockingRefresh));
  const pendingFocusRefreshRef = useRef(false);

  const failedConnection = useCallback(
    (err: unknown): ConnectionStatus => ({
      ok: false,
      latencyMs: null,
      activeModel: "hermes-agent",
      error: errorText(err),
    }),
    []
  );

  const [revision, refreshSessions] = useReducer((n: number) => n + 1, 0);
  const scope = scopeKey(activeProfileId, scopedBotId, "");
  const botSessionsReqSeqRef = useRef(new Map<string, number>());
  const [directories, setDirectories] = useState<Record<string, Directory>>({});
  const transcripts = useRef(new TranscriptCache());
  const warmPages = useRef(new Map<string, Directory>());
  const resetPreviews = useCallback(() => {
    transcripts.current = new TranscriptCache();
    warmPages.current.clear();
  }, []);
  useLayoutEffect(resetPreviews, [activeProfileId, connection?.activeTransport, resetPreviews]);
  const directoryRef = useRef<Record<string, Directory>>({});
  const listing = round ? undefined : directories[scope];
  // 在创建完成与首帧受理之间保存返回的 id，切走不发送，也不重复 POST。
  const reservations = useRef(new Map<string, string>());
  const cacheDirectory = useCallback((key: string, entry: Directory) => {
    warmPages.current.delete(key);
    if (accessDenied(entry)) transcripts.current.deleteScope(key);
    for (const [id, row] of restoredRows.current) {
      if (row && scopeKey(row.profileId, row.botId, "") === key &&
          (accessDenied(entry) || entry.rows.some(r => r.id === row.id))) restoredRows.current.delete(id);
    }
    directoryRef.current = { ...directoryRef.current, [key]: entry };
    setDirectories(directoryRef.current);
  }, []);
  const loadPage = useCallback(async (profileId: string, botId: string, offset = 0, manual = false, prefetch = false) => {
    const key = scopeKey(profileId, botId, "");
    const previous = directoryRef.current[key] ?? emptyDirectory;
    if (!manual && accessDenied(previous)) return;
    if (previous.loading && offset) return;
    const cache = transcripts.current;
    const stale = beginDirectoryRequest(botSessionsReqSeqRef.current, key);
    if (!prefetch) cacheDirectory(key, { ...previous, loading: true });
    try {
      const page = await invoke<SessionsPageResult>("fetch_sessions_page", {
        profileId, botId, limit: PAGE_SIZE, offset, cursor: offset ? previous.nextCursor : undefined,
      });
      if (stale() || (prefetch && (navRef.current.activeProfileId !== profileId || cache !== transcripts.current))) return;
      const next = mergePage(previous, page, offset, botId, translator.current);
      if (!prefetch) cacheDirectory(key, next);
      else if (next.status === "ok" || accessDenied(next)) {
        // Do not publish another space's roster, unread state or binding on hover.
        warmPages.current.set(key, next);
      }
    } catch (err) {
      if (prefetch) return;
      const refusal = sessionRefusal(err, profileId, botId);
      const message = refusal ? refusalText(refusal, translator.current) : errorText(err);
      if (!stale()) cacheDirectory(key, directoryFailure(previous, "error", offset, botId, message, translator.current));
    }
  }, [cacheDirectory]);

  // 明确拒绝也可能来自消息、绑定或创建接口。失效在途列表，不能让旧成功结果解除熔断。
  const recordDenial = useCallback((profileId: string, botId: string, error: unknown, submitted = false, hasBoundSession = false) => {
    const { status, code, message } = apiFailure(error);
    const kind = classifyApiFailure(status, code, message, botId !== "default", hasBoundSession);
    // 单条会话级只读（如 403 session_read_only 或续聊单会话 permission_denied）不锁死整个分身空间。
    const isSessionLevelReadonly = kind === "readonly_session_409";
    const denial = !isSessionLevelReadonly && (status === 401 || status === 403) ? "unauthorized"
      : submitted && kind === "bot_unrouted" && (!code || code === "profile_unknown") ? "unrouted" : null;
    if (denial) {
      const key = scopeKey(profileId, botId, "");
      beginDirectoryRequest(botSessionsReqSeqRef.current, key);
      cacheDirectory(key, directoryFailure(emptyDirectory, denial, 0, botId, undefined, translator.current));
    }
    return kind;
  }, [cacheDirectory]);

  // API 的拒绝只在该通道内有效。切换通道时重新核验目录，不复用旧的分页游标。
  const clearDirectories = useCallback((profileId: string) => {
    if (profileId === navRef.current.activeProfileId) resetPreviews();
    for (const [key, row] of restoredRows.current) {
      if (row?.profileId === profileId) restoredRows.current.delete(key);
    }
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
  useLayoutEffect(() => {
    if (!connection?.ok || !connection.activeTransport) return;
    const previous = directoryEngines.current.get(activeProfileId);
    directoryEngines.current.set(activeProfileId, connection.activeTransport);
    if (!previous || previous === connection.activeTransport) return;
    clearDirectories(activeProfileId);
    if (activeThreadId && !round && !streamingRef.current && !sendPendingRef.current) {
      selection.current++;
      snapshot.clearSnapshot();
      restoreLanding.current = true;
    }
  }, [activeProfileId, connection?.ok, connection?.activeTransport, clearDirectories]);
  useLayoutEffect(() => {
    const page = warmPages.current.get(scope);
    if (!round && page && !directoryRef.current[scope]) cacheDirectory(scope, page);
  }, [scope, round, cacheDirectory]);
  useEffect(() => {
    if (connection?.ok) void loadPage(activeProfileId, "default");
  }, [activeProfileId, connection?.ok, connection?.activeTransport, revision, loadPage]);
  useEffect(() => {
    if (connection?.ok && !round && scopedBotId !== "default" && (native || !directoryRef.current[scope]?.status)) {
      void loadPage(activeProfileId, scopedBotId);
    }
  }, [activeProfileId, scopedBotId, scope, round, connection?.ok, connection?.activeTransport, loadPage]);
  useEffect(() => {
    if (!revision || !connection?.ok || round || scopedBotId === "default") return;
    void loadPage(activeProfileId, scopedBotId);
  }, [revision]);

  // 同步历史只能替换当前快照。后台刷新不派发任何导航事件。
  const readThread = useCallback((thread: ChatThread, background = false) => {
    const { profileId, remoteSessionId: sessionId } = thread;
    const botId = thread.botId ?? "default";
    if (profileId !== navRef.current.activeProfileId || spaceOfThread(thread) !== navRef.current.activeSpaceId ||
        navRef.current.activeThreadId !== thread.id ||
        streamingThreadIdRef.current === thread.id) return;
    const seq = ++selection.current;
    if (!background) setRollbackOpen(false);
    if (!sessionId && !thread.isCanonicalBotChat) return;
    if (sessionId && !thread.isCanonicalBotChat) {
      remembered.current.set(scopeKey(profileId, botId, ""), { ...thread, messages: [] });
    }
    snapshot.setMounted(null);
    const key = scopeKey(profileId, botId, "");
    const cacheKey = scopeKey(profileId, botId, sessionId ?? "");
    const cache = transcripts.current;
    const cached = sessionId && !thread.messages.length && !accessDenied(directoryRef.current[key])
      ? cache.get(cacheKey) : undefined;
    const displayed = cached ? { ...thread, messages: cached } : thread;
    setPreview(displayed);
    if (!sessionId || accessDenied(directoryRef.current[key])) { setReading(false); return; }
    setMountReason(null);
    setReadError("");
    setReading(true);
    invoke<LoadedSessionDetail | RemoteMessageItem[]>("load_remote_session", { profileId, botId, sessionId })
      .then(items => {
        if (seq !== selection.current || streamingThreadIdRef.current === thread.id) return;
        if (cache !== transcripts.current || accessDenied(directoryRef.current[key])) return;
        const next = reconcilePreview(displayed, applySessionDetail(thread, items));
        if (thread.messages.every(m => m.id.startsWith("rm_"))) cache.put(cacheKey, next.messages);
        snapshot.setMounted(scopeKey(profileId, botId, Array.isArray(items) ? sessionId : items.sessionId || sessionId));
        if (next === displayed) return;
        setPreview(prev => prev === displayed ? next : prev);
        if (!thread.isCanonicalBotChat && !thread.messages.some(m => m.additions?.length) &&
            !next.messages.some(m => m.presentation === "notice")) return;
        // Update only existing shards. Browsing a remote-only row must not create a local copy.
        setThreads(prev => prev.map(t => {
          if (!sameThread(t, thread) || t.remoteSessionId !== sessionId || t.messages !== thread.messages) return t;
          return {
            ...t, messages: next.messages, lastResponseId: next.lastResponseId,
            remoteSessionId: next.remoteSessionId, sessionModel: next.sessionModel, sessionProvider: next.sessionProvider,
          };
        }));
      })
      .catch(err => {
        if (seq !== selection.current || cache !== transcripts.current) return;
        cache.put(cacheKey, []);
        const refusal = sessionRefusal(err, profileId, botId);
        const cached = failedPreview(thread, err);
        if (refusal && cached && !accessDenied(directoryRef.current[key])) {
          setPreview(cached);
          setMountReason(refusal.reason);
          setReadError(refusalText(refusal, translator.current));
          // Pin a roster-only canonical binding even if a later list omits it.
          if (thread.isCanonicalBotChat) setThreads(prev => {
            const { thread: main, nextThreads } = ensureCanonicalBotThread(prev, profileId, { id: botId });
            return nextThreads.map(t => t.id === main.id && !t.remoteSessionId ? { ...t, remoteSessionId: sessionId } : t);
          });
          return;
        }
        recordDenial(profileId, botId, err, false, true);
        if (!accessDenied(directoryRef.current[key])) setReadError(errorText(err));
      })
      .finally(() => { if (seq === selection.current) setReading(false); });
  }, [recordDenial]);

  const openThread = (thread: ChatThread) => {
    if (thread.profileId !== navRef.current.activeProfileId) return;
    if (thread.branchGroupId) {
      const branchViewedAt = Date.now();
      setThreads(prev => prev.map(t => sameThread(t, thread) ? { ...t, branchViewedAt } : t));
      thread = { ...thread, branchViewedAt };
    }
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
  }, [activeProfileId, scopedBotId, catalogKey, connection, catalogRevision]);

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
          cacheDirectory(key, directoryFailure(emptyDirectory, "unauthorized", 0, result.unauthorizedBot, undefined, translator.current));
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
      if (accessDenied(entry) || entry?.status === "error") return Promise.reject(entry.error);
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
    clearToast();
    setCatalog(null);
    setBotsWorkspace(null);
    setConnection(null);
    botsSeqRef.current++;
    catalogSeqRef.current++;
  }, [navigate, clearToast]);

  const refreshHealth = useCallback(
    async (silent = false, profileId?: string) => {
      // 保存节点期间，焦点事件读到的旧配置不能抢回导航。
      if (switchingProfileRef.current) return;
      if (profileId && (streamingRef.current || sendPendingRef.current || activeRequestIdRef.current || roundtableRef.current)) {
        showToast(translator.current("session.wait"));
        return;
      }
      switchingProfileRef.current = !!profileId;
      const seq = ++healthSeqRef.current;
      if (!silent) setCheckingHealth(true);
      try {
        if (!profileId) {
          const boot = await invoke<BootstrapState>("get_bootstrap_state");
          if (seq !== healthSeqRef.current) return;
          if (inspectorRef.current || (silent && modalBlockingRef.current)) {
            pendingFocusRefreshRef.current = true;
            return;
          }
          onBootstrap(boot);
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
    [failedConnection, refreshBots, switchProfile, showToast, onBootstrap]
  );

  useEffect(() => {
    void refreshHealth();
  }, [refreshHealth]);

  // 切回窗口时静默重读配置并刷新连接状态：config.toml 可能刚在外部改过。
  // 档案台或设置弹窗打开期间暂缓刷新并记下标记，待弹窗关闭后补执行一次轻量刷新。
  useEffect(() => {
    const onFocus = () => {
      if (inspectorRef.current || modalBlockingRef.current) {
        pendingFocusRefreshRef.current = true;
        return;
      }
      pendingFocusRefreshRef.current = false;
      // 活动轮次仍由原连接处理。刷新下一轮的通道，但不覆盖流中的历史。
      if (!native && !streamingRef.current) refreshSessions();
      void refreshHealth(true);
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refreshHealth, inspectorRef, modalBlockingRef, native]);

  useEffect(() => {
    if (modalBlockingRefresh || Boolean(inspectorRef.current) || !pendingFocusRefreshRef.current) return;
    pendingFocusRefreshRef.current = false;
    if (!native && !streamingRef.current) refreshSessions();
    void refreshHealth(true);
  }, [modalBlockingRefresh, refreshHealth, inspectorRef, native]);

  function profilesChanged(next: BootstrapState, id: string) {
    onBootstrap(next);
    clearDirectories(id);
    directoryEngines.current.delete(id);
    if (id === next.activeProfileId || next.activeProfileId !== activeProfileId) {
      switchProfile(next.activeProfileId);
      onProfileReset();
      if (id === activeProfileId) navigate({ type: "NEW_DEFAULT_HERMES_CHAT" });
      void refreshHealth();
    }
  }

  const handleBotDeleted = (botId: string) => {
    const threadId = canonicalThreadId(activeProfileId, botId);
    setThreads(prev => prev.filter(t => t.id !== threadId));
    const deletedScope = scopeKey(activeProfileId, botId, "");
    transcripts.current.deleteScope(deletedScope);
    warmPages.current.delete(deletedScope);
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

  const localThreads = useMemo(() => threads.filter(t => t.profileId === activeProfileId), [threads, activeProfileId]);
  const visibleThreads = useMemo(() => workspaceThreads(activeProfileId, [...bots.map(b => b.id), scopedBotId],
    localThreads, directories, botsWorkspace?.canonicalSessions, hiddenRemoteIds, reservations.current,
    native, [...remembered.current.values(), ...archiveFallbacks(threadArchive, activeProfileId, directories, native),
      ...archiveFallbacks(restoredRows.current, activeProfileId, directories, native)],
    nav.lastThreadBySpace.default === canonicalThreadId(activeProfileId, "default"), t),
    [activeProfileId, bots, scopedBotId, localThreads, directories, botsWorkspace, hiddenRemoteIds, native, nav.lastThreadBySpace, threadArchive, t]);
  const rows = filterThreadsForSpace(visibleThreads, activeSpaceId);
  const main = rows.find(t => t.isCanonicalBotChat);
  const selectedRow = rows.find(t => t.id === activeThreadId);
  const denied = accessDenied(listing);
  const currentThread = !denied && preview?.profileId === activeProfileId && preview.id === activeThreadId &&
    spaceOfThread(preview) === activeSpaceId
    ? preview : selectedRow ?? null;
  useLayoutEffect(() => {
    if (!restoreLanding.current || !selectedRow || !connection?.ok) return;
    restoreLanding.current = false;
    readThread(selectedRow);
  }, [selectedRow, connection?.ok, connection?.activeTransport, readThread]);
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
      if (!native && currentThread.messages.every(m => m.id.startsWith("rm_"))) readThread(currentThread);
    };
    window.addEventListener("focus", syncMirror);
    return () => window.removeEventListener("focus", syncMirror);
  }, [currentThread, denied, reading, readThread, native]);
  const gatewayRevision = useGatewayChanges(activeProfileId, scopedBotId,
    native && !!connection?.ok && !round && !denied, !!activeRequestId || reading, () => {
      if (streamingRef.current || sendPendingRef.current || restoring.current) return false;
      void loadPage(activeProfileId, scopedBotId);
      if (currentThread?.remoteSessionId && !snapshot.readError) readThread(currentThread, true);
      return true;
    });
  const remoteTime = listing?.rows.find(r => r.id === currentRow?.remoteSessionId)?.updatedAtMs ?? 0;
  const remoteChanged = currentThread && !reading && !activeRequestId &&
    currentThread.messages.some(m => !m.id.startsWith("rm_")) &&
    remoteTime > Math.max(currentThread.updatedAt, lastSync.current.get(currentThread.id) ?? 0) + 1000;
  const blockedByRecovery = Boolean(
    currentThread?.pausedUnknown ||
    currentThread?.recoveredApprovals?.length ||
    currentThread?.recoveredClarifies?.length
  );
  const syncRemote = () => {
    if (!currentThread) return;
    lastSync.current.set(currentThread.id, remoteTime);
    readThread(currentThread);
  };

  return {
    ...snapshot, activeProfileId, activeThreadId, activeBotId: scopedBotId, round,
    connection, native, checkingHealth, switchingProfileRef, botsWorkspace, setBotsWorkspace, bots, botsRef,
    catalog, models, refreshProviders, scope, directories, directoryRef, listing, denied, reservations,
    warmPages, transcripts, localThreads, visibleThreads, rows, main, currentThread, currentMessages, blockedByRecovery,
    gatewayRevision, remoteChanged, syncRemote,
    loadPage, readThread, openThread, bindBotChat, recordDenial,
    refreshBots, refreshHealth, refreshSessions, profilesChanged, handleBotDeleted,
  };
}

export type SessionDirectories = ReturnType<typeof useSessionDirectories>;
