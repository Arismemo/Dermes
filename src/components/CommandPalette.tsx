import { searchThreadBodies } from "../lib/fullTextSearch";
import { createPortal } from "react-dom";
import { useI18n } from "../lib/i18n";
import type { ThemeCommandMode } from "../lib/preferences";
import {
  extractProviders, effortsForModel, filterModelsForLens, formatEffortLabel, keyOf, modelKeyOf,
  MAX_RENDERED_MODELS, recentModels, stagedFor, stepReasoningEffort, type EffectiveCompute,
} from "../lib/computeLens";
import React, { useState, useEffect, useRef, useMemo } from "react";
import {
  Sparkles, Search, Settings,
  Plus,
  PanelLeft,
  Bot,
  Users,
  SlidersHorizontal,
  RefreshCw,
  Server,
  MessageSquare,
  Clock,
  Cpu,
  FolderOpen,
  GitBranch,
  FolderX,
} from "lucide-react";
import {
  BotSummary,
  ChatThread,
  ConnectionStatus,
  ModelOption,
  ProfilePublic,
} from "../types";
import { parseSlashCommand } from "../lib/composerInput";
import { botAccentHex, showBotRoster } from "../lib/bots";
import { takeMatching } from "../lib/search";

// 静态渲染没有 DOM。WebView 中仍在绘制前同步焦点和滚动位置。
const usePaletteLayoutEffect = typeof window === "undefined" ? useEffect : React.useLayoutEffect;

interface CommandPaletteProps {
  open: boolean;
  initialMode?: "root" | "compute" | "cwd";
  effectiveCompute: EffectiveCompute;
  scope: string;
  onOpenCompute: (query: string) => void;
  onChangeEffort: (level: string | null) => void;
  /** 打开时预填的搜索词，例如 /m openrouter/ */
  initialQuery?: string;
  onClose: () => void;
  profiles: ProfilePublic[];
  activeProfileId: string;
  connection: ConnectionStatus | null;
  models: ModelOption[];
  threads: ChatThread[];
  sidebarPinned: boolean;
  /** 当前对话有没有可以派生的回答 */
  canFork: boolean;
  /** 当前节点有没有定时任务接口 */
  jobsAvailable: boolean;
  /** 当前对话的工作目录，设置工作目录时显示出来作参照 */
  currentWorkingDir: string | null;
  /** 当前节点上的专家分身。至少两个时才有圆桌和按分身跳转 */
  bots?: BotSummary[];
  onDefaultChat: () => void;
  onNewChat: () => void;
  onOpenSkills?: (entry: import("../lib/skills").SkillEntry) => void;
  onOpenMemory: () => void;
  onOpenRoutines: () => void;
  onOpenIdentity?: () => void;
  onOpenRoundtable?: () => void;
  onSelectBot?: (botId: string) => void;
  onToggleSidebarPin: () => void;
  onSelectProfile: (id: string) => void;
  onApplyComputeOverride: (model: ModelOption | null, effort: string | null) => void;
  onSelectThread: (id: string, highlightQuery?: string, targetMessageId?: string) => void;
  onOpenContext?: () => void;
  onTogglePlan?: (off?: boolean) => void;
  onExport?: () => void;
  onRollback?: () => void;
  onForkCurrentThread: () => void;
  /** 传空字符串表示恢复默认 */
  onSetWorkingDir: (dir: string) => void;
  onRefreshHealth: () => void;
  onOpenProviders?: (origin?: "direct" | "compute") => void;
  onOpenSettings?: () => void;
  onCycleTheme?: (mode?: ThemeCommandMode) => void;
  onOpenConfig: () => void;
}

interface PaletteAction {
  id: string;
  label: string;
  hint?: string;
  icon: React.ReactNode;
  run: () => void;
  model?: ModelOption;
  section?: string;
}

// Index commands by stable ID. Keep aliases out of user titles, routing IDs
// and the searchable model catalog so each command appears only once.
const commandAliases: Record<string, string> = {
  compute: "model models switch model change model provider providers channel compute lens reasoning effort 算力透镜 切换模型 模型切换 切换渠道 供应商 推理强度 思考程度",
  "new-chat": "new chat new conversation new session 新建会话 新对话",
  "default-chat": "new default chat default session 默认会话",
  "open-jobs": "cron jobs schedules automation 自动化 计划任务",
  "open-bots": "agents bots profiles persona 专家分身 机器人",
  skills: "skill library manage skills 技能管理",
  memory: "memory memories 记忆管理",
  "open-roundtable": "group roundtable round table 群聊",
  "set-cwd": "cwd working directory workspace folder 工作区 文件夹",
  "toggle-sidebar": "toggle sidebar side bar 侧栏 边栏",
  "open-providers": "provider providers add model custom endpoint api key 渠道 模型 供应商 添加模型 自定义渠道 プロバイダー モデル追加",
  "open-settings": "settings preferences theme language appearance shortcuts nodes 设置 偏好设置 主题 语言 外观 交互 字号 快捷键 节点 設定",
  "open-config": "settings preferences configuration api key 设置 偏好设置",
  "refresh-health": "refresh health status connection reconnect 刷新 重连",
  context: "context usage tokens 上下文用量",
  export: "export markdown save 保存",
  rollback: "rollback restore checkpoints 恢复 快照",
  fork: "fork branch copy conversation 派生",
};

const effortAliases = ["思考", "思考程度", "思考强度", "reasoning", "reasoning effort", "effort", "思考レベル"];
const MODEL_LIMIT = 8;
const THREAD_LIMIT = 12;
const SEARCH_THREAD_LIMIT = 20;

/**
 * 标题分词/保序子序列模糊匹配打分（仅在连续子串未命中时作降权候选）。
 * 返回 null 表示不命中；返回正数越大相关性越高。
 */
export function fuzzyTitleMatchScore(rawTitle: string, rawQuery: string): number | null {
  const title = rawTitle.trim().toLowerCase();
  const query = rawQuery.trim().toLowerCase();
  if (!title || query.length < 2 || query.startsWith("/")) return null;

  const tokens = query.split(/\s+/).filter(Boolean);
  if (tokens.length >= 2 && tokens.every((tok) => title.includes(tok))) {
    let cursor = 0;
    let inOrder = true;
    for (const tok of tokens) {
      const idx = title.indexOf(tok, cursor);
      if (idx < 0) {
        inOrder = false;
        break;
      }
      cursor = idx + tok.length;
    }
    return inOrder ? 300 - Math.min(80, title.length) : 200 - Math.min(80, title.length);
  }

  const needleChars = Array.from(query.replace(/\s+/g, ""));
  if (needleChars.length < 2) return null;
  const hasNonAscii = needleChars.some((ch) => ch.charCodeAt(0) > 127);
  // 纯 ASCII 短词至少 3 字符才启用跨字符子序列，避免 2 字母缩写误匹配长英文标题
  if (!hasNonAscii && needleChars.length < 3) return null;

  const titleChars = Array.from(title);
  let tIdx = 0;
  let firstIdx = -1;
  let lastIdx = -1;
  let prevMatchIdx = -2;
  let consecutive = 0;
  for (const ch of needleChars) {
    let found = -1;
    while (tIdx < titleChars.length) {
      if (titleChars[tIdx] === ch) {
        found = tIdx;
        tIdx += 1;
        break;
      }
      tIdx += 1;
    }
    if (found < 0) return null;
    if (firstIdx < 0) firstIdx = found;
    if (found === prevMatchIdx + 1) consecutive += 1;
    prevMatchIdx = found;
    lastIdx = found;
  }
  const span = lastIdx - firstIdx + 1;
  if (span > needleChars.length * 4 + 6) return null;
  return 100 + consecutive * 12 - (span - needleChars.length) * 3;
}

export function nextPaletteScrollTop(
  list: { scrollTop: number; clientHeight: number },
  row: { offsetTop: number; offsetHeight: number },
) {
  if (row.offsetTop < list.scrollTop) return row.offsetTop;
  const bottom = row.offsetTop + row.offsetHeight;
  if (bottom > list.scrollTop + list.clientHeight) return bottom - list.clientHeight;
  return list.scrollTop;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  initialQuery = "",
  initialMode = "root", effectiveCompute: compute, scope, onOpenCompute, onChangeEffort,
  onClose,
  profiles,
  activeProfileId,
  connection,
  models,
  threads,
  sidebarPinned,
  canFork,
  jobsAvailable,
  currentWorkingDir,
  bots = [],
  onNewChat, onDefaultChat,
  onOpenSkills, onOpenRoutines, onOpenMemory,
  onOpenIdentity,
  onOpenRoundtable,
  onSelectBot,
  onToggleSidebarPin,
  onSelectProfile,
  onApplyComputeOverride,
  onSelectThread,
  onTogglePlan, onExport, onOpenContext, onRollback, onForkCurrentThread,
  onSetWorkingDir,
  onRefreshHealth,
  onOpenConfig, onOpenProviders, onOpenSettings, onCycleTheme,
}) => {
  const { t } = useI18n();
  // 初值直接取预填的搜索词：面板第一次渲染时列的就是这条命令要的东西
  const [query, setQuery] = useState(initialQuery);
  const [mode, setMode] = useState(initialMode);
  const [provider, setProvider] = useState("all");
  const providers = useMemo(() => extractProviders(models), [models]);
  const [stage, setStage] = useState<{ id: string; value: string | null }>();
  const computeMode = mode === "compute";
  const currentKey = compute && modelKeyOf(compute.provider, compute.modelId);
  const commit = (m: ModelOption | null, value: string | null) => {
    onApplyComputeOverride(m, value);
    onClose();
  };
  const [selectedIndex, setSelectedIndex] = useState(0);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const keyboard = useRef(true);

  usePaletteLayoutEffect(() => {
    const el = dialogRef.current;
    if (!open || !el) return;
    const prior = document.activeElement;
    if (!el.open) el.showModal();
    inputRef.current?.focus({ preventScroll: true });
    return () => {
      if (el.open) el.close();
      if (prior instanceof HTMLElement && prior.isConnected) {
        prior.focus({ preventScroll: true });
      }
    };
  }, [open]);

  // 在可输入之前重置上次搜索，避免快速重开时覆盖用户刚输入的跳转目标。
  usePaletteLayoutEffect(() => {
    if (!open) return;
    setQuery(initialQuery);
    setMode(initialMode);
    setProvider("all");
    setStage(undefined);
    setSelectedIndex(0);
    inputRef.current?.focus({ preventScroll: true });
  }, [open, initialQuery, initialMode, scope]);

  // 在搜索框里直接敲 /cwd <路径>：转到输入目录的那一格，路径已经填好
  const slash = mode === "root" ? parseSlashCommand(query) : null;
  const slashKind = slash?.kind;
  const slashPath = slash?.kind === "cwd" ? slash.path : "";
  useEffect(() => {
    if (slashKind !== "cwd") return;
    setMode("cwd");
    setQuery(slashPath);
    setSelectedIndex(0);
  }, [slashKind, slashPath]);

  const enterCwdMode = () => {
    setMode("cwd");
    setQuery("");
    setSelectedIndex(0);
  };

  const actions = useMemo<PaletteAction[]>(() => {
    if (!open || mode === "cwd") return [];

    const q = query.trim().toLowerCase();
    const keywordHits = (action: PaletteAction) =>
      !q ||
      action.label.toLowerCase().includes(q) ||
      (action.hint ?? "").toLowerCase().includes(q) ||
      Boolean(commandAliases[action.id]?.includes(q));
    // 有搜索词时先在全量里匹配、再截断。先截断再过滤的话，排在前面的会把后面的永远挡住
    const keep = (list: PaletteAction[], limit: number) =>
      q ? takeMatching(list, keywordHits, limit) : list.slice(0, limit);

    if (computeMode) {
      const items: PaletteAction[] = [];
      if (compute.hasSessionOverride) items.push({
        id: "reset", label: t("compute.restoreInherited", { summary: compute.inheritedSummary }),
        icon: "↺", run: () => commit(null, null),
      });
      const recent = !q && provider === "all" ? recentModels(scope, models) : [];
      const filtered = filterModelsForLens(models, query, provider);
      const pinned = new Set(recent.map(keyOf));
      // 当前模型可能位于第 60 行之外，/e 也必须能直接定位。
      const current = !q && provider === "all" && models.find(m => keyOf(m) === currentKey);
      const regular = filtered.filter(m => !pinned.has(keyOf(m)));
      if (current && !pinned.has(currentKey) && !regular.slice(0, MAX_RENDERED_MODELS - recent.length).includes(current)) {
        regular.unshift(current);
      }
      const rows = [...recent, ...regular].slice(0, MAX_RENDERED_MODELS);
      rows.forEach((m, i) => items.push({
        id: keyOf(m), label: m.label, hint: m.provider || "", model: m,
        section: i < recent.length ? (i === 0 ? t("lens.recent") : undefined)
          : i === recent.length ? t("lens.models") + models.length : undefined,
        icon: keyOf(m) === currentKey ? "●" : "",
        run: () => commit(m, stagedFor(scope, m, compute)),
      }));
      return items;
    }

    const effortQuery = effortAliases.includes(q);
    const hits = !q ? [] : effortQuery ? models.filter(m => effortsForModel(m).length).slice(0, MODEL_LIMIT)
      : filterModelsForLens(models, slash?.kind === "compute" ? slash.query : q, "all", MODEL_LIMIT);
    const modelActions = hits.map(m => ({
      id: "model:" + keyOf(m),
      label: t("palette.switchModel", { label: m.label }) + (m.id !== m.label &&
        models.some(other => other.id !== m.id && other.provider === m.provider && other.label === m.label) ? " · " + m.id : ""),
      hint: m.provider || "model",
      icon: <Cpu size={16}/>,
      run: () => commit(m, stagedFor(scope, m, compute)),
    }));

    const threadActions: PaletteAction[] = threads.map((thread) => ({
      id: `thread-${thread.id}`,
      label: t("palette.jumpThread", { title: thread.title || t("sidebar.untitled") }),
      hint: [thread.participantBotIds ? t("palette.roundtable") : "@" + (thread.botId || "default"), thread.source && thread.source !== "local" ? thread.source : t("palette.history")].join(" · "),
      icon: <MessageSquare className="w-4 h-4" />,
      run: () => {
        onSelectThread(thread.id);
        onClose();
      },
    }));

    const skillsAction: PaletteAction = {
      id: "skills", label: t("palette.skills"), hint: "/skills", icon: <Sparkles size={16}/>,
      run: () => {
        onClose();
        onOpenSkills?.({learn: slash?.kind === "learn-sheet",
          installTarget: slash?.kind === "skills" ? slash.installTarget : undefined});
      },
    };
    const jobsAction: PaletteAction = {
      id: "open-jobs",
      label: t("palette.jobs"),
      hint: "/jobs",
      icon: <Clock className="w-4 h-4" />,
      run: () => {
        onClose();
        onOpenRoutines();
      },
    };
    const cwdAction: PaletteAction = {
      id: "set-cwd",
      label: t("palette.cwd"),
      hint: "/cwd",
      icon: <FolderOpen className="w-4 h-4" />,
      run: enterCwdMode,
    };
    const newChatAction: PaletteAction = {
      id: "new-chat",
      label: t("palette.new"),
      hint: "⌘N",
      icon: <Plus className="w-4 h-4" />,
      run: () => {
        onNewChat();
        onClose();
      },
    };
    const memoryAction: PaletteAction = {
      id: "memory", label: t("palette.memory"), hint: "/memory", icon: <Sparkles size={16}/>,
      run: () => { onClose(); onOpenMemory(); },
    };
    const botsAction: PaletteAction = {
      id: "open-bots",
      label: t("palette.bots"),
      hint: "⌘I · /bots",
      icon: <Bot className="w-4 h-4" />,
      run: () => {
        onClose();
        onOpenIdentity?.();
      },
    };
    const roundtableAction: PaletteAction = {
      id: "open-roundtable",
      label: t("palette.group"),
      hint: "/group",
      icon: <Users className="w-4 h-4" />,
      run: () => {
        onClose();
        onOpenRoundtable?.();
      },
    };
    // 圆桌和按分身跳转只在节点上有两位以上分身时出现
    const hasRoster = showBotRoster(bots);
    const botActions: PaletteAction[] = hasRoster
      ? bots.map((bot) => ({
          id: `bot-${bot.id}`,
          label: t("palette.switchBot", { name: bot.name, id: bot.id }),
          hint: "Bot Chat",
          icon: (
            <span className="w-4 h-4 flex items-center justify-center">
              <span
                className="w-2 h-2 rounded-full"
                style={{ backgroundColor: botAccentHex(bot.id) }}
              />
            </span>
          ),
          run: () => {
            onClose();
            onSelectBot?.(bot.id);
          },
        }))
      : [];
    const forkAction: PaletteAction = {
      id: "fork",
      label: t("palette.fork"),
      hint: canFork ? "/fork" : t("palette.noAnswerToFork"),
      icon: <GitBranch className="w-4 h-4" />,
      run: () => {
        onClose();
        onForkCurrentThread();
      },
    };

    const planning: PaletteAction[] = onTogglePlan ? [{
      id: "plan", label: t("plan.toggle"), hint: "/plan · /fast · ⌘⇧P", icon: "☷",
      run: () => { onClose(); onTogglePlan(slashKind === "plan-off"); },
    }] : [];
    if (slashKind === "plan-toggle" || slashKind === "plan-off") return planning;
    const context: PaletteAction[] = onOpenContext ? [{
      id: "context", label: t("palette.context"), hint: "/ctx · /context", icon: "◒",
      run: () => { onClose(); onOpenContext(); },
    }] : [];
    const archive: PaletteAction[] = onExport ? [{
      id: "export", label: t("palette.export"), hint: "/export · ⌘⇧E", icon: "↓",
      run: () => { onClose(); onExport(); },
    }] : [];
    if (slashKind === "context") return context;
    if (slashKind === "export") return archive;
    const rollback: PaletteAction[] = onRollback ? [{
      id: "rollback", label: t("palette.rollback"), hint: "/rollback", icon: "↺",
      run: () => { onClose(); onRollback(); },
    }] : [];
    if (slashKind === "rollback") return rollback;
    // 搜索框里敲的是斜杠命令：只列这条命令要的东西
    if (slashKind === "skills" || slashKind === "learn-sheet") return [skillsAction];
    if (slashKind === "memory") return [memoryAction];
    if (slashKind === "jobs") return [jobsAction];
    if (slashKind === "bots") return [botsAction];
    // 只有一位分身时开不了圆桌：先去建分身
    if (slashKind === "group") return hasRoster ? [roundtableAction] : [botsAction];
    if (slashKind === "new-or-reset") return [newChatAction];
    if (slashKind === "fork") return [forkAction];
    if (slashKind === "clear-cwd") {
      return [
        cwdAction,
        {
          id: "clear-cwd",
          label: t("palette.resetCwd"),
          hint: currentWorkingDir || t("palette.cwdIsDefault"),
          icon: <FolderX className="w-4 h-4" />,
          run: () => {
            onSetWorkingDir("");
            onClose();
          },
        },
      ];
    }

    const computeAction: PaletteAction = {
      id: "compute", label: t("palette.compute"), hint: "⌘M", icon: <Cpu size={16}/>,
      run: () => onOpenCompute(""),
    };
    if (effortQuery) {
      const levels = compute?.availableEfforts ?? [];
      return [
        { ...computeAction, hint: levels.length ? "⌘M" : t("palette.noEfforts") },
        ...(levels.length ? [null, ...levels].map(level => ({
          id: "effort-" + level,
          label: t("palette.effortItem", { level: level ?? t("palette.effortFollowDefault") }) + (level === compute.reasoningEffort ? " ✓" : ""),
          icon: <Cpu size={16}/>, run: () => { onChangeEffort(level); onClose(); },
        })) : []),
        ...modelActions,
      ];
    }

    const studio: PaletteAction = {
      id: "open-providers", label: t("providers.manageEntry"), hint: "/providers", icon: <Server size={16}/>,
      run: () => { onClose(); onOpenProviders?.("direct"); },
    };
    if (slash?.kind === "providers") return [studio];
    const settings: PaletteAction = {
      id: "open-settings", label: t("palette.openSettings"), hint: "⌘,", icon: <Settings size={16}/>,
      run: () => { onClose(); onOpenSettings?.(); },
    };
    if (slash?.kind === "settings") return [settings];
    if (slash?.kind === "theme") return [{
      ...settings, label: t("settings.theme.label"), hint: query,
      run: () => { onClose(); onCycleTheme?.(slash.mode); },
    }];
    const prioritizeProviders =
      Boolean(onOpenProviders) &&
      q.length >= 2 &&
      (q === "provider" ||
        q === "providers" ||
        t("settings.tab.providers").toLowerCase().startsWith(q) ||
        t("providers.manageShort").toLowerCase().startsWith(q) ||
        t("providers.addChannel").toLowerCase().replace(/^\+\s*/, "").startsWith(q));
    const baseList: PaletteAction[] = [
      ...(prioritizeProviders ? [studio] : []),
      computeAction,
      newChatAction,
      ...(jobsAvailable ? [jobsAction] : []),
      botsAction, skillsAction, memoryAction,
      { ...newChatAction, id: "default-chat", label: t("palette.defaultChat"), hint: "⌘⇧N",
        run: () => { onClose(); onDefaultChat(); } },
      ...(hasRoster ? [roundtableAction] : []),
      cwdAction,
      {
        id: "toggle-sidebar",
        label: sidebarPinned ? t("palette.collapse") : t("palette.pin"),
        hint: "⌘B",
        icon: <PanelLeft className="w-4 h-4" />,
        run: () => {
          onToggleSidebarPin();
          onClose();
        },
      },
      settings, ...(onOpenProviders && !prioritizeProviders ? [studio] : []),
      {
        id: "open-config",
        label: t("palette.openConfig"),
        hint: "⌘⇧,",
        icon: <SlidersHorizontal className="w-4 h-4" />,
        run: () => {
          onOpenConfig();
          onClose();
        },
      },
      {
        id: "refresh-health",
        label: t("palette.health"),
        hint: connection?.ok
          ? `${connection.latencyMs ?? "-"}ms`
          : t("nodes.offline"),
        icon: <RefreshCw className="w-4 h-4" />,
        run: () => {
          onRefreshHealth();
          onClose();
        },
      },
      ...context, ...archive, ...rollback, ...planning,
      ...(canFork ? [forkAction] : []),
      ...profiles.map((p) => ({
        id: `profile-${p.id}`,
        label: `${t("palette.switch")}${p.name}${p.hasSshTunnel ? " (SSH)" : ""}`,
        hint: p.id === activeProfileId ? t("palette.active") : p.model,
        icon: <Server className="w-4 h-4" />,
        run: () => {
          if (p.id !== activeProfileId) onSelectProfile(p.id);
          onClose();
        },
      })),
      ...botActions,
    ];

    const exactMatches: PaletteAction[] = [];
    const fuzzyMatches: { action: PaletteAction; score: number }[] = [];
    if (!q) {
      exactMatches.push(...threadActions);
    } else {
      threads.forEach((thread, idx) => {
        const action = threadActions[idx];
        const rawTitle = (thread.title || t("sidebar.untitled")).toLowerCase();
        if (rawTitle === q) {
          exactMatches.unshift(action);
        } else if (keywordHits(action)) {
          exactMatches.push(action);
        } else {
          const score = fuzzyTitleMatchScore(thread.title || t("sidebar.untitled"), query);
          if (score !== null) fuzzyMatches.push({ action, score });
        }
      });
      fuzzyMatches.sort((a, b) => b.score - a.score);
    }
    const matches = [...exactMatches, ...fuzzyMatches.map((item) => item.action)];
    const bodyHits = q.length < 2 ? [] : searchThreadBodies({
      threads, rawQuery: query, excludeThreadIds: new Set(matches.map(item => item.id.slice("thread-".length))),
    });
    return [
      ...keep(baseList, Infinity).sort((a, b) =>
        Number(!!commandAliases[b.id]?.includes(q) && !!q) - Number(!!commandAliases[a.id]?.includes(q) && !!q)),
      ...modelActions,
      ...matches.slice(0, q ? SEARCH_THREAD_LIMIT : THREAD_LIMIT),
      ...bodyHits.map(({ thread, snippet, matchedQuery, messageId }) => ({
        id: "body-hit-" + thread.id,
        label: t("palette.bodyHit", { title: thread.title || t("sidebar.untitled") }),
        hint: snippet,
        icon: <Search size={16}/>,
        run: () => { onClose(); onSelectThread(thread.id, matchedQuery, messageId); },
      })),
    ];
  }, [
    open, compute, scope, currentKey, provider, onOpenCompute, onChangeEffort,
    mode,
    query,
    slashKind,
    canFork,
    jobsAvailable,
    currentWorkingDir,
    sidebarPinned,
    connection,
    profiles,
    activeProfileId,
    models,
    threads,
    bots,
    onNewChat, onDefaultChat,
    onOpenSkills, onOpenRoutines, onOpenMemory,
    onOpenIdentity,
    onOpenRoundtable,
    onSelectBot,
    onToggleSidebarPin,
    onSelectProfile,
    onApplyComputeOverride,
    onSelectThread,
    onTogglePlan, onExport, onOpenContext, onRollback, onForkCurrentThread,
    onSetWorkingDir,
    onRefreshHealth,
    onOpenConfig, onOpenProviders, onOpenSettings, onCycleTheme, t,
    onClose,
  ]);

  usePaletteLayoutEffect(() => {
    keyboard.current = true;
    setStage(undefined);
    const current = computeMode && !query && provider === "all" ? actions.findIndex(a => a.id === currentKey) : -1;
    const first = computeMode ? actions.findIndex(a => a.model) : 0;
    setSelectedIndex(current >= 0 ? current : Math.max(first, 0));
    if (results.current) results.current.scrollTop = 0;
  }, [query, mode, open, provider, currentKey, scope, models]);

  // 列表变短时高亮项不能停在列表外
  const activeIndex = actions.length
    ? Math.min(selectedIndex, actions.length - 1)
    : 0;

  // 仅滚动结果容器（基于未缩放布局坐标，不受原生 dialog 入场缩放过渡影响）。鼠标停在原处时，滚动引起的 enter 事件不应抢走高亮。
  usePaletteLayoutEffect(() => {
    const list = results.current;
    const row = list?.children[activeIndex] as HTMLElement | undefined;
    if (!keyboard.current || !list || !row || !actions.length) return;
    list.scrollTop = nextPaletteScrollTop(list, row);
  }, [activeIndex, actions.length, open, mode]);

  if (!open) return null;

  const active = actions[activeIndex];
  const staged = active?.model && (stage?.id === active.id ? stage.value : stagedFor(scope, active.model, compute));
  const select = (index: number) => {
    if (index !== activeIndex) setStage(undefined);
    setSelectedIndex(index);
  };
  const confirmCwd = () => {
    const dir = query.trim();
    if (!dir) return;
    onSetWorkingDir(dir);
    onClose();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    // 铁律：拦截 macOS 中文输入法候选词上屏回车，否则上屏时会直接执行高亮的命令
    if (e.nativeEvent.isComposing || e.keyCode === 229) {
      return;
    }
    if (computeMode && e.key === "Tab") {
      e.preventDefault();
      if (providers.length >= 2) {
        const options = ["all", ...providers];
        setProvider(options[(options.indexOf(provider) + (e.shiftKey ? -1 : 1) + options.length) % options.length]);
      }
      return;
    }
    if (computeMode && (e.key === "ArrowLeft" || e.key === "ArrowRight") &&
        (!query || e.altKey || e.ctrlKey) && active?.model && effortsForModel(active.model).length) {
      e.preventDefault();
      setStage({ id: active.id, value: stepReasoningEffort(effortsForModel(active.model), staged ?? null,
        e.key === "ArrowLeft" ? -1 : 1) });
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      if (mode === "cwd") {
        setMode("root");
        setQuery("");
      } else {
        onClose();
      }
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!actions.length) return;
      keyboard.current = true;
      const step = e.key === "ArrowDown" ? 1 : -1;
      select((activeIndex + step + actions.length) % actions.length);
    } else if (mode === "cwd" && e.key === "Tab") {
      e.preventDefault();
      confirmCwd();
    } else if (e.key === "Enter") {
      if (mode === "cwd") {
        e.preventDefault();
        confirmCwd();
        return;
      }
      const action = actions[activeIndex];
      if (action) {
        e.preventDefault();
        if (action.model) commit(action.model, staged ?? null);
        else action.run();
      }
    }
  };

  const modal = (
    <dialog
      ref={dialogRef}
      data-command-palette
      role="dialog"
      aria-modal="true"
      aria-label={computeMode ? t("palette.compute") : t("shortcut.commands")}
      tabIndex={-1}
      onCancel={(e) => {
        e.preventDefault();
        if (mode === "cwd") {
          setMode("root");
          setQuery("");
        } else {
          onClose();
        }
      }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      onKeyDown={handleKeyDown}
      className="mt-[16vh] mb-auto mx-auto p-0 w-[calc(100%-2rem)] max-w-lg max-h-[80vh] rounded-2xl bg-white/95 dark:bg-zinc-900/95 text-zinc-900 dark:text-zinc-100 backdrop-blur-2xl shadow-2xl border border-black/[0.08] dark:border-white/[0.1] overflow-hidden outline-none select-none backdrop:bg-black/20 dark:backdrop:bg-black/45 backdrop:backdrop-blur-[2px]"
    >
      <div className="flex flex-col max-h-[80vh] overflow-hidden">
        <div className="flex items-center gap-2.5 px-4 py-3 border-b border-black/[0.06] dark:border-white/[0.08]">
          {mode === "cwd" ? (
            <FolderOpen className="w-4 h-4 text-zinc-400 shrink-0" />
          ) : (
            <Search className="w-4 h-4 text-zinc-400 shrink-0" />
          )}
          <input
            ref={inputRef}
            type="text"
            spellCheck={false}
            autoComplete="off"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={
              computeMode ? t("lens.search") : mode === "cwd"
                ? t("palette.cwdPlaceholder")
                : t("palette.search")
            }
            className="w-full bg-transparent text-sm text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none"
          />
          {computeMode && <kbd className="text-xs text-zinc-400">⌘M</kbd>}
        </div>
        {computeMode && providers.length >= 2 && (
          <div className="flex gap-1 overflow-x-auto shrink-0 px-3 py-2 text-xs" onMouseDown={e => e.preventDefault()}>
            {["all", ...providers].map(name => <button type="button" key={name}
              ref={el => { if (el && provider === name) el.scrollIntoView({ inline: "nearest", block: "nearest" }); }}
              className="px-2.5 py-1 rounded-full aria-pressed:bg-black/10 dark:aria-pressed:bg-white/15 shrink-0"
              aria-pressed={provider === name} onClick={() => setProvider(name)}>{name === "all" ? t("lens.all") : name}</button>)}
          </div>
        )}

        {mode === "cwd" ? (
          <div className="px-4 py-4 text-xs text-zinc-500 dark:text-zinc-400 space-y-1.5">
            <div className="truncate">
              {t("palette.currentCwd")}
              <span className="font-mono selectable-text">
                {currentWorkingDir || t("palette.defaultCwd")}
              </span>
            </div>
            <div>
              {t("palette.cwdNote")}
            </div>
          </div>
        ) : (
          <div ref={results} className="relative max-h-72 overflow-y-auto overscroll-contain p-1.5 space-y-0.5">
            {actions.length === 0 ? (
              <div className="py-6 text-center text-xs text-zinc-400">
                {computeMode && !models.length && onOpenProviders
                  ? <button data-provider-entry className="text-zinc-700 dark:text-zinc-200 hover:underline"
                      onClick={() => onOpenProviders("compute")}>{t("providers.first")}</button>
                  : t("lens.empty")}
              </div>
            ) : (
              actions.map((item, idx) => {
                const active = idx === activeIndex;
                if (item.model) {
                  const model = item.model;
                  const levels = effortsForModel(model);
                  const value = active ? staged ?? null : null;
                  return <div key={item.id} data-model={item.id} onMouseDown={e => e.preventDefault()}
                    onMouseMove={e => {
                      if (!e.movementX && !e.movementY) return;
                      keyboard.current = false;
                      select(idx);
                    }}>
                    {item.section && <p className="px-3 py-1 text-[11px] text-zinc-500">{item.section}</p>}
                    <div aria-current={active} className="flex items-center rounded-xl pr-2 aria-current:bg-black/[0.07] dark:aria-current:bg-white/[0.1]">
                      <button type="button" className="flex flex-1 min-w-0 gap-2 items-center text-left text-[13px] px-3 py-2"
                        title={model.id} onClick={() => active ? commit(model, value) : item.run()}>
                        <span className="text-[9px] w-2 shrink-0">{item.icon}</span>
                        <span className="truncate flex-1">{item.label}</span>
                        <span className="truncate max-w-[42%] text-[11px] text-zinc-500">{item.hint}</span>
                      </button>
                      {active && levels.length > 0 && <div className="flex max-w-[60%] overflow-x-auto rounded-lg bg-black/5 dark:bg-white/10 p-0.5 text-[11px]">
                        {[null, ...levels].map(level => <button key={level ?? "default"} type="button"
                          className="px-1.5 py-0.5 shrink-0 rounded-md hover:bg-black/10 aria-pressed:bg-white aria-pressed:text-black"
                          aria-pressed={level === value} onClick={() => commit(model, level)}>
                          {formatEffortLabel(level, t)}
                        </button>)}
                      </div>}
                    </div>
                  </div>;
                }
                return (
                  <button
                    key={item.id}
                    data-result={item.id}
                    type="button"
                    aria-current={active}
                    onMouseMove={e => {
                      if (!e.movementX && !e.movementY) return;
                      keyboard.current = false;
                      select(idx);
                    }}
                    onClick={item.run}
                    className={`w-full flex items-center justify-between px-3 py-2 rounded-xl text-left text-[13px] transition-colors ${
                      active
                        ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                        : "text-zinc-700 dark:text-zinc-300"
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0 pr-3">
                      <span className="opacity-75 shrink-0">{item.icon}</span>
                      <span className="truncate">{item.label}</span>
                    </div>
                    {item.hint && (
                      <span
                        className={`text-[11px] font-mono shrink-0 max-w-[40%] truncate ${
                          active
                            ? "text-zinc-300 dark:text-zinc-600"
                            : "text-zinc-400 dark:text-zinc-500"
                        }`}
                      >
                        {item.hint}
                      </span>
                    )}
                  </button>
                );
              })
            )}
          </div>
        )}

        {computeMode && !!models.length && onOpenProviders && <button data-provider-entry
          className="shrink-0 flex items-center gap-2 px-4 py-2 border-t border-zinc-500/15 text-xs hover:bg-zinc-500/10"
          onClick={() => onOpenProviders("compute")}>
          <Plus size={14}/>{t("providers.manageEntry")}<span className="ml-auto text-zinc-500">/providers</span>
        </button>}
        {/* 底部内聚诊断栏：平时零打扰，按需一眼看清节点健康度 */}
        <div className="px-4 py-2 border-t border-black/[0.05] dark:border-white/[0.07] bg-black/[0.015] dark:bg-white/[0.02] flex items-center justify-between gap-3 text-[11px] text-zinc-400">
          <span className="truncate">
            {connection?.ok
              ? `● ${t("lens.connected")}${connection.activeTransport ? ` · ${connection.activeTransport === "gateway" ? "Gateway" : "API"}` : ""} · ${connection.activeModel}${
                  connection.latencyMs !== null
                    ? ` · ${connection.latencyMs}ms`
                    : ""
                }`
              : t("palette.offline", { reason: connection?.error || t("palette.checkServer") })}
          </span>
          <span className="font-mono text-[10px] shrink-0">
            {computeMode ? t("lens.keys") : mode === "cwd" ? t("palette.cwdKeys") : t("palette.keys")}
          </span>
        </div>
      </div>
    </dialog>
  );
  return typeof document !== "undefined" ? createPortal(modal, document.body) : modal;
};
