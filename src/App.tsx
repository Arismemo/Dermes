import { WarmCodeContext } from "./components/MarkdownRenderer";
import { ShortcutSheetModal } from "./components/ShortcutSheetModal";
import { OnboardingSetupCard } from "./components/OnboardingSetupCard";
import { collapseSiblingThreadsForSidebar, editableTurn, sameGroup } from "./lib/turnVariants";
import { skillHintOf } from "./lib/composerInput";
import { useContextPressure } from "./components/ContextPressurePill";
import { SettingsModal, type SettingsTab } from "./components/SettingsModal";
import { ConversationFindBar, type FindHandle } from "./components/ConversationFindBar";
import { I18nContext, translate, type TranslationKey } from "./lib/i18n";
import {
  applyPreferencesToDom, resolveIsDark, cycleThemePreference, loadUiPreferences, resolveUiLocale,
  saveUiPreferences, syncNativePreferences, type ThemePreference, type UiPreferences,
} from "./lib/preferences";
import { ContextBreakdownModal } from "./components/ContextBreakdownModal";
import { RollbackSheet } from "./components/RollbackSheet";
import type { WorkspaceScope } from "./lib/contextRefs";
import React, { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { invoke } from "@tauri-apps/api/core";
import { AgentInspectorModal, type InspectorEntry } from "./components/AgentInspectorModal";
import { ProjectSkillsTrustBar, useSkillCatalog } from "./components/inspector/SkillsTab";
import { appendSkillDraft, composeLearnDraft, type SkillEntry, type SkillScope } from "./lib/skills";
import { completeSkill } from "./lib/composerInput";
import { SessionRecovery } from "./components/SessionRecovery";
import { Users } from "lucide-react";
import type { BootstrapState, ProfilePublic } from "./types";
import { pendingApprovalOf, type ApprovalChoice } from "./lib/threads";
import { botAccentHex, botById, ensureCanonicalBotThread, isRoundtableThread } from "./lib/bots";
import { WorkspaceSidebar } from "./components/WorkspaceSidebar";
import {
  draftSlotKeyOf, initialWorkspaceNav, reduceWorkspaceNav, shouldShowL1SpaceRail, botForSpace, spaceForBot,
  defaultWidths, workspaceLayout, WIDTH_KEY, type WorkspaceNavAction,
} from "./lib/workspaceNav";
import { emptyDraft, type ComposerDraft } from "./lib/drafts";
import { legacyEffort } from "./lib/useEffort";
import { SidebarMotion } from "./components/SidebarMotion";
import { TitleBar } from "./components/TitleBar";
import { MessageList } from "./components/MessageList";
import { Composer, type ComposerProps } from "./components/Composer";
import { CommandPalette } from "./components/CommandPalette";
import { NoticeJump } from "./components/NoticeJump";
import { RoundtableModal } from "./components/RoundtableModal";
import { errorText, useLatest } from "./hooks/shared";
import { reviewActions, scopedReview } from "./lib/reviewDraft";
import { extractSessionGrantedTools } from "./lib/agenticDigest";
import { useInbox } from "./hooks/useInbox";
import { useBackgroundNotices } from "./hooks/useBackgroundNotices";
import { useCheckpointRollback } from "./hooks/useCheckpointRollback";
import { useDeepLinks } from "./hooks/useDeepLinks";
import { useGlobalShortcuts, type VisibleApprovalTarget } from "./hooks/useGlobalShortcuts";
import { useNoticeJump } from "./hooks/useNoticeJump";
import { useRoundtableRunner } from "./hooks/useRoundtableRunner";
import { useSendMessage } from "./hooks/useSendMessage";
import { useSessionCompute } from "./hooks/useSessionCompute";
import { useSessionDirectories, useSessionSnapshot } from "./hooks/useSessionDirectories";
import { useStreamController, useStreamState } from "./hooks/useStreamController";
import { useThreadActions, type ReadonlyCopy } from "./hooks/useThreadActions";
import { useThreadStorage, type ThreadStore } from "./hooks/useThreadStorage";

const TOAST_MS = 2400;
function storedWidths() {
  try {
    const widths = JSON.parse(localStorage.getItem(WIDTH_KEY) || "null");
    if (Object.keys(defaultWidths).every(key => Number.isFinite(widths?.[key]))) return widths as typeof defaultWidths;
  } catch { /* 使用默认宽度 */ }
  return defaultWidths;
}

export const App: React.FC<{ threadStore: ThreadStore }> = ({ threadStore }) => {
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [onboarded, setOnboarded] = useState(() => {
    try { return localStorage.getItem("dermes_onboarded_v1") === "1"; } catch { return false; }
  });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("appearance");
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
  const cycleTheme = (theme?: ThemePreference | "warm" | "neutral") =>
    theme === "warm" || theme === "neutral" ? updatePreferences({ surfaceStyle: theme,
      typographyMode: theme === "warm" ? "editorial" : "sans" }) :
    updatePreferences({ theme: theme ?? cycleThemePreference(preferences.theme) });
  const [warmCode, setWarmCode] = useState(false);
  React.useLayoutEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      applyPreferencesToDom(preferences, locale, media.matches);
      setWarmCode(preferences.surfaceStyle === "warm" && !resolveIsDark(preferences.theme, media.matches));
    };
    apply();
    if (preferences.theme !== "system") return;
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [preferences, locale]);
  useEffect(() => syncNativePreferences(preferences.theme, locale), [preferences.theme, locale]);

  const [editingTurnIndex, setEditingTurnIndex] = useState<number | null>(null);
  const [pinOverride, setPinOverride] = useState<boolean | null>(null);
  const [sidebarPeekOpen, setSidebarPeekOpen] = useState(false);
  const [contextOpen, setContextOpen] = useState(false);
  const [rollbackOpen, setRollbackOpen] = useState(false);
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
  const { activeProfileId, activeThreadId } = nav;
  const [confirmCopy, setConfirmCopy] = useState<ReadonlyCopy | null>(null);
  const [toast, setToast] = useState<{ text: string; path?: string } | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const showToast = useCallback((text: string, path?: string) => {
    setToast({ text, path });
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => setToast(null), path ? 6500 : TOAST_MS);
  }, []);
  const clearToast = useCallback(() => setToast(null), []);

  const notices = useBackgroundNotices(preferences.notifications, i18n.t);

  // 先建好各领域都要读的状态，再依次装配：存储 → 目录 → 算力 → 流式 → 圆桌 → 发送
  const stream = useStreamState();
  const snapshot = useSessionSnapshot();
  const storage = useThreadStorage(stream, threadStore);
  const { threads, draftsBySlot, setDraftsBySlot, liveThread, liveMessage } = storage;
  const { selection, restoreLanding, clearSnapshot } = snapshot;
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
    setEditingTurnIndex(null);
    if (action.type === "SWITCH_PROFILE") setPinOverride(null);
    setContextOpen(false);
    setRollbackOpen(false);
    setConfirmCopy(null);
    clearSnapshot();
  }, []);
  const applyBootstrap = useCallback((boot: BootstrapState) => {
    setProfiles(boot.profiles);
    setSystemLocale(boot.systemLocale);
  }, []);
  const session = useSessionDirectories({
    t: i18n.t, nav, navRef, navigate, snapshot, stream, storage, inspectorRef, showToast, clearToast, setRollbackOpen,
    onBootstrap: applyBootstrap, onProfileReset: () => setSkillRevision(v => v + 1),
  });
  const {
    activeBotId, round, connection, native, checkingHealth, botsWorkspace, setBotsWorkspace, bots, models, listing,
    denied, reading, readError, localThreads, visibleThreads, rows, main, currentThread, currentMessages,
    blockedByRecovery, loadPage, readThread, openThread, refreshBots, refreshHealth,
  } = session;

  const roundtables = threads.filter(t => t.profileId === activeProfileId && isRoundtableThread(t))
    .sort((a,b) => b.updatedAt - a.updatedAt);
  const hasL1 = shouldShowL1SpaceRail(bots, !!roundtables.length);
  const [widths, setWidths] = useState(storedWidths);
  const [viewport, setViewport] = useState(window.innerWidth);
  const layout = workspaceLayout(viewport, widths, hasL1);
  const { narrow } = layout;
  const missingSpace = !!botsWorkspace && activeBotId !== "default" && !bots.some(b => b.id === activeBotId);
  const showChat = !narrow || nav.narrowPane === "chat" || (!hasL1 && missingSpace);
  const sidebarReachable = !!visibleThreads.length || hasL1;
  const pinKey = "dermes_sidebar_pinned_v1:" + activeProfileId;
  const rememberedPin = useMemo(() => {
    if (!sidebarReachable) return false;
    try { return localStorage.getItem(pinKey) === "1"; } catch { return false; }
  }, [pinKey, sidebarReachable]);
  // A manual ⌘B on an empty workspace only affects this visit.
  const sidebarPinned = pinOverride ?? rememberedPin;
  const toggleSidebar = () => {
    setSidebarPeekOpen(false);
    if (narrow && missingSpace && !hasL1) { selectSpace("default"); return; }
    if (narrow) navigate({ type: "NARROW_GO", pane: showChat ? "threads" : "chat" });
    else {
      setPinOverride(!sidebarPinned);
      if (sidebarReachable) {
        try { localStorage.setItem(pinKey, sidebarPinned ? "0" : "1"); } catch { /* session only */ }
      }
    }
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

  const handleOpenConfig = useCallback(async () => {
    await invoke("open_config_in_editor").catch(err => showToast(errorText(err)));
  }, [showToast]);

  const showSettings = (tab: SettingsTab) => {
    if (inspector || contextOpen || rollbackOpen || confirmCopy || roundtableOpen || settingsOpen) return;
    setPaletteOpen(false);
    setSidebarPeekOpen(false);
    setSettingsTab(tab);
    setSettingsOpen(true);
  };
  const openSettings = () => showSettings("appearance");

  const openPalette = useCallback((query = "", mode: "root" | "compute" = "root") => {
    setPaletteMode(mode);
    setPaletteQuery(query);
    setPaletteOpen(true);
  }, []);

  const openCompute = (query = "") => openPalette(query, "compute");

  const activeBot =
    activeBotId === "default"
      ? botById(bots, "default")
      : bots.find((bot) => bot.id === activeBotId);
  const paletteThreads = visibleThreads.filter(t => !t.isCanonicalBotChat || t.messages.length || t.remoteSessionId);
  const canUnlockHistoryNav = narrow ? sidebarReachable : sidebarPinned ? !hasL1 : sidebarReachable;
  const jobsAvailable = native || Boolean(connection?.capabilities?.supportsJobsApi);
  const draftKey = draftSlotKeyOf(nav);
  const reviewScope = JSON.stringify([activeProfileId, nav.activeSpaceId, activeThreadId, currentThread?.remoteSessionId]);
  const draft = scopedReview(draftsBySlot[draftKey] ?? {
    ...emptyDraft(currentThread), ...legacyEffort(activeProfileId, activeBotId, activeThreadId ?? ""),
  }, reviewScope);
  const updateDraft = (change: (current: ComposerDraft) => ComposerDraft) => {
    // 首发已消费并删除原槽后，晚读完的附件应落入空槽，不能复活旧快照。
    const fallback = draftsBySlot[draftKey] ? emptyDraft(currentThread) : draft;
    setDraftsBySlot(prev => ({ ...prev, [draftKey]: change(scopedReview(prev[draftKey] ?? fallback, reviewScope)) }));
  };
  const activeWorkingDir = draft.workingDir;
  const activeProfile = profiles.find(p => p.id === activeProfileId);
  const sessionCompute = useSessionCompute({
    t: i18n.t, stream, storage, session, navRef, draft, draftKey, updateDraft, activeProfile, activeBot, showToast,
  });
  const { compute, computeScope, checkingCompute, applyCompute, changeEffort } = sessionCompute;
  const inbox = useInbox(session, stream, showChat, notices.notify);
  const controller = useStreamController({
    t: i18n.t, stream, storage, session, navRef, draftKey, updateDraft, showToast,
    onSkillsChanged: () => setSkillRevision(v => v + 1), notify: inbox.onEvent,
  });
  const { activeRequestId, streamingThreadIdRef, handleDecideApproval, handleRespondClarify } = controller;
  const roundtable = useRoundtableRunner({
    t: i18n.t, stream, storage, session, controller, navRef, navigate, draft, activeProfile,
    activeModelOverride: sessionCompute.activeModelOverride, showToast, notify: inbox.onEvent,
  });
  const { roundtableOpen, setRoundtableOpen, openRoundtable } = roundtable;
  const { auditKey, audit, target, initialFilePath, canRollback, openRollback, restoreCheckpoint } = useCheckpointRollback({
    t: i18n.t, stream, storage, session, navRef, draft, missingSpace, rollbackOpen, setRollbackOpen, showToast,
  });

  const dialogOpen = shortcutsOpen || settingsOpen || contextOpen || rollbackOpen || paletteOpen || !!inspector || roundtableOpen || !!confirmCopy;
  const sessionId = currentThread?.remoteSessionId;
  const parent = controller.childScope.current;
  const childTarget = native && connection?.ok && parent && parent.requestId === activeRequestId &&
    parent.profileId === activeProfileId && liveThread?.id === activeThreadId && liveMessage?.runId === parent.runId &&
    currentThread?.profileId === parent.profileId && showChat && !reading && !denied && !missingSpace && !dialogOpen &&
    (round ? liveMessage.authorBotId === parent.botId :
      parent.botId === activeBotId && sessionId === parent.sessionId && !currentThread.readOnly)
    ? parent : undefined;

  const [dismissedSetup, setDismissedSetup] = useState<string>();
  const showStageZero = !audit.length && !currentMessages.length && !reading && !readError && !currentThread?.readOnly;
  const messageListRef = useRef<HTMLDivElement>(null);
  const findRef = useRef<FindHandle>(null);
  const pendingFindQueryRef = useRef<{ threadId: string; query: string } | null>(null);
  React.useLayoutEffect(() => {
    const pending = pendingFindQueryRef.current;
    if (!pending) return;
    if (activeThreadId !== pending.threadId || denied || readError || !showChat) {
      pendingFindQueryRef.current = null;
      return;
    }
    if (reading) return;
    if (currentMessages.length && messageListRef.current) {
      findRef.current?.openWithQuery(pending.query, { stealFocus: false });
    }
    pendingFindQueryRef.current = null;
  });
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
  const [contextRevision, refreshContext] = React.useReducer(n => n + 1, 0);
  const pressure = useContextPressure(target, currentMessages,
    !!activeRequestId || dialogOpen || !showChat || checkingCompute, contextRevision);
  const openContext = () => {
    if (denied || missingSpace || reading || readError) return showToast(i18n.t("chat.unreadable"));
    setContextOpen(true);
  };
  const sshTarget = native && activeProfile?.hasSshTunnel ? activeProfile.workspaceSshTarget : undefined;
  const workspace: WorkspaceScope | undefined = activeWorkingDir && (botsWorkspace?.isLocalGateway || sshTarget) &&
      !round && !currentThread?.participantBotIds && connection?.ok && !denied ? {
    profileId: activeProfileId, botId: activeBotId, workingDir: activeWorkingDir, sshTarget,
    sessionId: currentThread?.remoteSessionId ?? null, expectedTransport: native ? "gateway" : "api",
  } : undefined;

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

  const { handleSend, handleContinueIncomplete, sendOrigin } = useSendMessage({
    t: i18n.t, stream, storage, session, controller, sessionCompute, runRoundtableTurn: roundtable.runRoundtableTurn,
    nav, navRef, navigate, draft, draftKey, skills, workspace, sshTarget, missingSpace, contextOpen,
    viewKey, latestScope, ignoredProjects, showToast,
    onCompacted: refreshContext,
    onFirstTurn: () => {
      if (onboarded) return;
      setOnboarded(true);
      try { localStorage.setItem("dermes_onboarded_v1", "1"); } catch { /* in-memory only */ }
    },
  });
  const {
    canCopy, askToCopy, continueHere, handleArchiveThread, handleDeleteThread, handleForkFromHere, handleForkCurrentThread, exportChat,
  } = useThreadActions({
    t: i18n.t, locale, stream, storage, session, sessionCompute, nav, navRef, navigate, draft, draftKey, roundtables, activeProfile,
    missingSpace, confirmCopy, setConfirmCopy, viewKey, latestScope, showToast,
  });

  const canPlan = showChat && !currentThread?.readOnly && !denied && !missingSpace && !reading && !readError;
  const togglePlan = (off = false) => {
    if (canPlan) updateDraft(d => ({ ...d, planMode: !off && !d.planMode }));
  };
  const recoveryShortcutBusyRef = useRef(false);
  const visibleApproval: VisibleApprovalTarget | null = useMemo(() => {
    if (!showChat || dialogOpen || reading || readError || denied || missingSpace || !currentThread || currentThread.readOnly) {
      return null;
    }
    if (currentThread.id !== activeThreadId || currentThread.profileId !== activeProfileId ||
        (!round && (currentThread.botId ?? "default") !== activeBotId)) {
      return null;
    }
    if (streamingThreadIdRef.current === activeThreadId) {
      const live = pendingApprovalOf(threads, activeThreadId);
      if (live && !live.sending) return { approval: live };
    }
    if (!activeRequestId && native && !currentThread.pausedUnknown && currentThread.recoveredApprovals?.length) {
      const recovered = currentThread.recoveredApprovals[0];
      return { approval: { ...recovered, runId: "" }, recoveredGeneration: recovered.executionGeneration };
    }
    return null;
  }, [showChat, dialogOpen, reading, readError, denied, missingSpace, currentThread, activeThreadId, activeProfileId,
      round, activeBotId, threads, activeRequestId, native]);
  const visibleApprovalRef = useLatest(visibleApproval);
  const canCancelRef = useLatest(Boolean(activeRequestId || stream.submittingState));
  const decideVisibleApproval = (target: VisibleApprovalTarget, choice: ApprovalChoice) => {
    if (target.recoveredGeneration === undefined) {
      void handleDecideApproval(target.approval, choice);
      return;
    }
    if (!currentThread?.remoteSessionId || recoveryShortcutBusyRef.current) return;
    recoveryShortcutBusyRef.current = true;
    void invoke("respond_pending_approval", {
      profileId: currentThread.profileId, botId: currentThread.botId ?? "default",
      sessionId: currentThread.remoteSessionId, approvalId: target.approval.approvalId,
      executionGeneration: target.recoveredGeneration, choice,
    }).then(
      () => controller.handleResolveUnknown(currentThread, false),
      (err) => showToast(i18n.t("stream.approvalFailed", { error: errorText(err) }))
    ).finally(() => { recoveryShortcutBusyRef.current = false; });
  };
  const keysRef = useLatest({
    toggleShortcuts: () => setShortcutsOpen(open => !open),
    togglePlan,
    cancel: () => void controller.handleCancelStream(),
    newChat: handleNewChat, defaultChat: handleDefaultChat, openIdentity,
    selectNumber: (n: number) => {
      const id = n === 1 ? "default" : bots.filter(b => b.id !== "default")[n - 2]?.id;
      if (id) handleSelectBot(id);
    },
    toggleSidebar,
    openSettings, openConfig: () => void handleOpenConfig(),
    openPalette,
    exportChat: () => void exportChat(),
    decide: decideVisibleApproval,
    closePalette: () => setPaletteOpen(false), closeRoundtable: () => setRoundtableOpen(false),
    closeConfirmCopy: () => setConfirmCopy(null), closeSidebarPeek: () => setSidebarPeekOpen(false),
  });
  const overlaysRef = useLatest({
    shortcutsOpen,
    settingsOpen, inspector, confirmCopy, contextOpen, rollbackOpen, paletteOpen, paletteMode, roundtableOpen, sidebarPeekOpen,
  });
  useGlobalShortcuts({ overlaysRef, keysRef, findRef, canCancelRef, visibleApprovalRef });

  useDeepLinks({
    nav, navRef, navigate, session, stream, ready: !!activeProfile, dialogOpen, settingsOpen, updateDraft, openSettings,
    openInstall: installTarget => openSkills({ installTarget }), focusComposer: () => setFocusVersion(v => v + 1),
    showToast, t: i18n.t,
  });
  const offer = useNoticeJump({
    notices, session, storage, nav, navRef, navigate, profiles, showChat, dialogOpen,
    onGone: () => showToast(i18n.t("notice.gone")),
  });

  const artifactScope = useMemo(
    () => botsWorkspace?.isLocalGateway && activeProfileId ? { profileId: activeProfileId, workingDir: activeWorkingDir || undefined } : null,
    [botsWorkspace?.isLocalGateway, activeProfileId, activeWorkingDir]);
  const sendBlocked = session.switchingProfileRef.current || missingSpace || Boolean(activeThreadId && !currentThread) ||
    blockedByRecovery || Boolean(draft.hold) || denied || (activeBotId !== "default" && !listing?.status) ||
    checkingCompute || reading || Boolean(readError || currentThread?.readOnly);
  const canEdit = !round && !activeRequestId && !stream.sendPendingRef.current && !sendBlocked && !!connection?.ok;
  useEffect(() => {
    if (!canEdit) setEditingTurnIndex(null);
  }, [canEdit]);
  const activeSlotSubmitting = stream.submittingState?.slotKey === draftKey ? stream.submittingState.phase : null;
  const composerProps: Omit<ComposerProps, "centered"> = {
    draft, draftKey, onDraftChange: updateDraft,
    submittingPhase: activeSlotSubmitting,
    sessionGrantedTools: currentThread && !denied && !reading && !readError && !round
      ? extractSessionGrantedTools(currentMessages, currentThread.id, sessionId) : [],
    focusVersion, onOpenSkills: openSkills,
    pressure, onOpenContext: openContext, onExport: exportChat, onRollback: openRollback,
    onOpenSettings: openSettings, onCycleTheme: cycleTheme, sendKeyMode: preferences.sendKeyMode,
    visible: showChat && !dialogOpen, isGateway: native,
    readOnly: currentThread?.readOnly,
    isStreaming: Boolean(activeRequestId) || Boolean(stream.submittingState),
    sendBlocked,
    onEditLastTurn: () => {
      if (!canEdit || !currentThread || stream.sendPendingRef.current) return false;
      for (let index = currentThread.messages.length - 1; index >= 0; index--) {
        if (editableTurn(currentThread, index)) {
          setEditingTurnIndex(index);
          return true;
        }
      }
      return false;
    },
    canSteer: controller.admitted && controller.canSteer && streamingThreadIdRef.current === activeThreadId && !currentThread?.readOnly,
    skills,
    bots,
    activeBotId,
    isCanonicalBotChat: Boolean(currentThread?.isCanonicalBotChat),
    workingDir: activeWorkingDir, workspace,
    compute, onOpenCompute: openCompute, onChangeEffort: changeEffort, onClearCompute: () => applyCompute(null, null),
    onSend: handleSend,
    onSteer: controller.handleSteer,
    onCancel: controller.handleCancelStream,
    onNotify: showToast,
    onOpenCommandPalette: openPalette,
    onOpenRoutines: openRoutines, onOpenMemory: openMemory, onOpenIdentity: openIdentity,
    onOpenRoundtable: openRoundtable,
    onNewChat: handleNewChat,
    onForkCurrentThread: handleForkCurrentThread,
    onSetWorkingDir: sessionCompute.handleSetWorkingDir,
  };

  const collapsed = collapseSiblingThreadsForSidebar(rows, activeThreadId);
  const pinnedChat = main && collapsed.find(t => sameGroup(t, main));
  const sidebar = (mode: "pinned" | "floating") => (
    <WorkspaceSidebar mode={mode} bots={bots} nav={nav} layout={layout} streamingBotId={controller.streamingBotId}
      mountedReadOnlyId={currentThread?.readOnly ? currentThread.id : undefined}
      attentionBySpace={inbox.bySpace} attentionByThread={inbox.byThread}
      onOpenSettings={openSettings}
      spaceName={round ? i18n.t("sidebar.roundtables") : activeBot?.name ?? activeBotId} roundtables={roundtables.length}
      rows={collapsed.filter(t => t !== pinnedChat)} main={pinnedChat} entry={listing}
      onLoad={offset => void loadPage(activeProfileId, activeBotId, offset, true)}
      onRefresh={() => void loadPage(activeProfileId, activeBotId, 0, true)}
      onSelectSpace={selectSpace} onToggle={toggleSidebar} onResize={resizeColumn}
      onOpen={openThread} archive={storage.threadArchive} onArchive={handleArchiveThread} onDelete={handleDeleteThread} onNewChat={handleNewChat}
      onInspector={openIdentity} onBack={() => navigate({ type: "NARROW_BACK", hasL1Rail: hasL1 })}
      onCreateBot={botsWorkspace?.isLocalGateway ? () => setInspector({tab:"identity", creating:true}) : undefined}/>
  );

  return (
    <I18nContext.Provider value={i18n}>
    <WarmCodeContext.Provider value={warmCode}>
    <div className="h-screen w-screen flex overflow-hidden bg-transparent text-zinc-900 dark:text-zinc-100">
      {narrow ? !showChat && sidebar("pinned") :
        <SidebarMotion open={sidebarPinned}>{sidebar("pinned")}</SidebarMotion>}
      {!narrow && !sidebarPinned && (
        <div onMouseEnter={() => setSidebarPeekOpen(true)} onMouseLeave={e => { if (!e.currentTarget.querySelector("dialog[open]")) setSidebarPeekOpen(false); }}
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
          onOpenNodeDiagnostics={() => showSettings("nodes")}
          onOpenIdentity={openIdentity}
        />
        <ConversationFindBar handleRef={findRef} listRef={messageListRef}
          available={showChat && !readError && !!currentMessages.length} />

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
            {i18n.t("chat.missingAgent", { agent: activeBotId })}
          </div>}
          {readError ? (
            <div role="alert" className="m-auto p-6 text-sm break-words">{readError} <button className="underline" onClick={() => currentThread && readThread(currentThread)}>{i18n.t("sidebar.retry")}</button></div>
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
          ) : reading && !((currentThread?.isCanonicalBotChat || currentThread?.branchGroupId) && currentMessages.length) ? (
            /* 刚点开的服务端会话，历史还在读：顶部一段柔和的骨架，下面照常可以打字 */
            <div className="flex-1 min-h-0 flex flex-col items-center justify-center pb-[12vh]">
              <div className="w-full max-w-2xl px-6 space-y-3 animate-pulse">
                <div className="h-3 w-2/5 ml-auto rounded-full bg-zinc-200 dark:bg-zinc-700/60" />
                <div className="h-3 w-3/5 rounded-full bg-zinc-200/70 dark:bg-zinc-700/40" />
                <div className="h-3 w-1/2 rounded-full bg-zinc-200/70 dark:bg-zinc-700/40" />
              </div>
              <p className="mt-6 text-xs text-zinc-400 dark:text-zinc-500 select-none">
                {i18n.t("chat.loading")}
              </p>
            </div>
          ) : (
            /* Stage 1+：沉浸阅读 */
            <MessageList sendOrigin={sendOrigin} autoExpandTrace={preferences.autoExpandTrace}
              artifactScope={artifactScope} scrollRef={messageListRef}
              key={viewKey}
              review={showChat && !dialogOpen && currentThread && !composerProps.sendBlocked && !!connection?.ok &&
                !currentThread.archived && currentThread.profileId === activeProfileId &&
                (round || (currentThread.botId ?? "default") === activeBotId) ?
                reviewActions(draft, reviewScope, updateDraft, () => setFocusVersion(v => v + 1), showToast, i18n.t)
                : undefined}
              messages={currentMessages}
              variants={currentThread && !round && !denied && !missingSpace ? {
                thread: currentThread, rows, onOpen: openThread,
                canEdit, editingTurnIndex, setEditingTurnIndex,
                onRewrite: (text, cards, index) => void handleSend(text, cards, skillHintOf(text, skills), false,
                  { source: currentThread, index }),
              } : undefined}
              childScope={native ? childTarget : null}
              audit={audit}
              onOpenContext={openContext}
              onRollback={canRollback ? openRollback : undefined}
              onDecideApproval={handleDecideApproval}
              onRespondClarify={handleRespondClarify}
              onLearnFromMessage={() => insertSkill(composeLearnDraft())}
              onForkFromHere={handleForkFromHere}
              onContinueIncomplete={draft.hold || currentThread?.readOnly ? undefined : handleContinueIncomplete}
            />
          )}

          {session.remoteChanged && currentThread && (
            <button className="text-xs mb-2 underline" onClick={session.syncRemote}>{i18n.t("chat.sync")}</button>
          )}
          {blockedByRecovery && native && currentThread && !reading && !readError && !denied && (
            <SessionRecovery key={draftKey} thread={currentThread} onRefresh={unlocked => controller.handleResolveUnknown(currentThread, unlocked)} />
          )}
          {draft.hold && !(native && currentThread?.pausedUnknown) && (
            <p role="alert" className="mx-6 mb-2 text-center text-xs text-amber-700 dark:text-amber-300">
              {i18n.t(`chat.${draft.hold}`)}
              <button className="underline ml-2" onClick={() => updateDraft(d => ({ ...d, hold: undefined }))}>{i18n.t("chat.verified")}</button>
            </p>
          )}
          {canCopy && currentThread && (
            <div className="mx-6 mb-2 text-center text-xs leading-5 text-zinc-600 dark:text-zinc-300">
              {i18n.t("chat.readOnly")}
              {confirmCopy && currentThread.id === confirmCopy.sourceThreadId ? (
                <div role="dialog" aria-label={i18n.t("chat.continue")}>
                  <p>
                    {i18n.t("chat.copy", {
                      name: activeProfile?.name ?? "", node: confirmCopy.targetProfileId, agent: confirmCopy.targetBotId,
                      copied: confirmCopy.copiedTurnCount, total: confirmCopy.totalCompletedTurnCount,
                    })}
                    {confirmCopy.truncatedTurns && i18n.t("chat.omitted")}
                    {confirmCopy.truncatedChars && i18n.t("chat.truncated")}
                    {i18n.t("chat.copyNote")}
                  </p>
                  <button autoFocus className="underline mr-4" onClick={() => setConfirmCopy(null)}>{i18n.t("settings.nodes.cancel")}</button>
                  <button className="underline" onClick={continueHere}>{i18n.t("chat.create")}</button>
                </div>
              ) : <button className="underline" onClick={() => askToCopy(currentThread)}>{i18n.t("chat.continue")}</button>}
            </div>
          )}
          {activeRequestId && streamingThreadIdRef.current !== activeThreadId &&
            <p className="text-center text-xs mb-2">{i18n.t("chat.busy")}</p>}
          {denied && <p role="alert" className="text-xs text-center px-3 text-amber-700 dark:text-amber-300">
            {listing?.error} <button className="underline" onClick={() => void loadPage(activeProfileId, activeBotId, 0, true)}>{i18n.t("sidebar.retry")}</button>
          </p>}
          {draft.reasoningEffort && !compute.hasEffortOverride && !currentThread?.readOnly && <p className="text-xs text-center text-amber-700 dark:text-amber-300">{checkingCompute ? i18n.t("chat.checkingEffort") : i18n.t("chat.defaultEffort")}</p>}
          {activeWorkingDir && botsWorkspace?.isLocalGateway && !currentThread?.participantBotIds &&
            <ProjectSkillsTrustBar key={skillKey} slot={draftKey} scope={skillScope} ignored={ignoredProjects} onChanged={refreshSkills}/>}
          {showStageZero && !checkingHealth && connection && !connection.ok && !visibleThreads.length &&
            activeProfileId !== dismissedSetup && <OnboardingSetupCard key={activeProfileId} profileId={activeProfileId}
              paused={settingsOpen || !!inspector || !!activeRequestId} retry={refreshHealth} notify={showToast}
              dismiss={() => setDismissedSetup(activeProfileId)} settings={() => showSettings("nodes")}/>}
          <Composer centered={showStageZero} {...composerProps} />
          {showStageZero && connection?.ok && !visibleThreads.length && !onboarded &&
            <p data-onboarding-hint className="mt-3 text-center text-[11.5px] text-zinc-500 dark:text-zinc-400">{i18n.t("learn.hint")}</p>}
        </div>
      </main>

      {/* Stage 2：隐形专家命令面板 (⌘K 或 /) */}
      {rollbackOpen && target && <RollbackSheet initialFilePath={initialFilePath}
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
      {shortcutsOpen && <ShortcutSheetModal close={() => setShortcutsOpen(false)}/>}
      {settingsOpen && <SettingsModal initialTab={settingsTab}
        preferences={preferences} onUpdatePreferences={updatePreferences}
        systemLocale={resolveUiLocale("system", systemLocale)}
        onClose={() => setSettingsOpen(false)}
        profiles={profiles} activeProfileId={activeProfileId} connection={connection}
        checkingHealth={checkingHealth} isLocalGateway={!!botsWorkspace?.isLocalGateway}
        isStreaming={!!activeRequestId || !!stream.sendPendingRef.current || roundtable.isRoundtableRunning}
        onSelectProfile={handleSelectProfile} onRefreshHealth={() => void refreshHealth()}
        onProfilesChanged={session.profilesChanged} onOpenConfigInEditor={handleOpenConfig}
      />}
      <CommandPalette onTogglePlan={canPlan ? togglePlan : undefined} onOpenSettings={openSettings} onCycleTheme={cycleTheme}
        onOpenContext={openContext} onExport={exportChat}
        onRollback={canRollback ? openRollback : undefined}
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
        onSelectThread={(id, query) => {
          const thread = paletteThreads.find(t => t.id === id);
          if (!thread) return;
          pendingFindQueryRef.current = query ? { threadId: id, query } : null;
          openThread(thread);
        }}
        onForkCurrentThread={handleForkCurrentThread}
        onSetWorkingDir={sessionCompute.handleSetWorkingDir}
        onRefreshHealth={() => void refreshHealth()}
        onOpenConfig={handleOpenConfig}
      />

      {inspector && activeProfile && <AgentInspectorModal key={activeProfileId}
        initial={inspector} profile={activeProfile} scope={skillScope} bots={bots} jobsAvailable={jobsAvailable}
        local={!!botsWorkspace?.isLocalGateway} multiplex={!!botsWorkspace?.multiplexEnabled}
        onClose={() => setInspector(null)} onChanged={refreshSkills} onInsert={insertSkill}
        onNotify={showToast} onRefreshBots={refreshBots} onDeleted={session.handleBotDeleted}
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
        onStartRoundtable={roundtable.handleStartRoundtable}
      />

      {offer && <NoticeJump node={offer.node} belowToast={!!toast} onJump={offer.jump} onDismiss={offer.dismiss} />}
      {/* 轻提示：插话送达、分支派生、请求没送达之类的一句话 */}
      {toast && (
        <div className="fixed top-12 left-1/2 -translate-x-1/2 z-[60] max-w-[calc(100vw-32px)] px-3.5 py-1.5 rounded-full bg-zinc-900/90 dark:bg-zinc-100/95 text-white dark:text-zinc-900 text-xs text-center leading-relaxed shadow-lg select-none pointer-events-none">
          {toast.text}
          {toast.path && <button className="pointer-events-auto ml-2 underline"
            onClick={() => void invoke("reveal_thread_markdown", {path: toast.path}).catch(() => showToast(i18n.t("chat.downloads")))}>
            {i18n.t("artifact.reveal")}
          </button>}
        </div>
      )}
    </div>
    </WarmCodeContext.Provider>
    </I18nContext.Provider>
  );
};

export default App;
