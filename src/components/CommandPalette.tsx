import React, { useState, useEffect, useRef, useMemo } from "react";
import {
  Search,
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
  effort?: ReturnType<typeof import("../lib/useEffort").useEffort>;
  /** 打开时预填的搜索词，比如 /model 带过来的"模型" */
  initialQuery?: string;
  onClose: () => void;
  profiles: ProfilePublic[];
  activeProfileId: string;
  connection: ConnectionStatus | null;
  models: ModelOption[];
  currentModelOverride: string | null;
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
  onNewChat: () => void;
  onOpenJobsSheet: () => void;
  onOpenBotsSheet?: () => void;
  onOpenRoundtable?: () => void;
  onSelectBot?: (botId: string) => void;
  onToggleSidebarPin: () => void;
  onSelectProfile: (id: string) => void;
  onSelectModelOverride: (model: ModelOption | null) => void;
  onSelectThread: (id: string) => void;
  onForkCurrentThread: () => void;
  /** 传空字符串表示恢复默认 */
  onSetWorkingDir: (dir: string) => void;
  onRefreshHealth: () => void;
  onOpenConfig: () => void;
}

interface PaletteAction {
  id: string;
  label: string;
  hint?: string;
  icon: React.ReactNode;
  run: () => void;
}

// 不带搜索词时模型和会话各最多列这么多条，免得面板被撑成长卷
const MODEL_LIMIT = 25;
const THREAD_LIMIT = 12;
const SEARCH_THREAD_LIMIT = 20;

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  initialQuery = "",
  effort,
  onClose,
  profiles,
  activeProfileId,
  connection,
  models,
  currentModelOverride,
  threads,
  sidebarPinned,
  canFork,
  jobsAvailable,
  currentWorkingDir,
  bots = [],
  onNewChat,
  onOpenJobsSheet,
  onOpenBotsSheet,
  onOpenRoundtable,
  onSelectBot,
  onToggleSidebarPin,
  onSelectProfile,
  onSelectModelOverride,
  onSelectThread,
  onForkCurrentThread,
  onSetWorkingDir,
  onRefreshHealth,
  onOpenConfig,
}) => {
  // 初值直接取预填的搜索词：面板第一次渲染时列的就是这条命令要的东西
  const [query, setQuery] = useState(initialQuery);
  // root 是命令与搜索；cwd 是在输入工作目录路径
  const [mode, setMode] = useState<"root" | "cwd">("root");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const keyboard = useRef(true);

  // 在可输入之前重置上次搜索，避免快速重开时覆盖用户刚输入的跳转目标。
  usePaletteLayoutEffect(() => {
    if (!open) return;
    setQuery(initialQuery);
    setMode("root");
    setSelectedIndex(0);
    const timer = window.setTimeout(() => inputRef.current?.focus(), 10);
    return () => window.clearTimeout(timer);
  }, [open, initialQuery]);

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
    if (mode === "cwd") return [];

    const q = query.trim().toLowerCase();
    const keywordHits = (action: PaletteAction) =>
      !q ||
      action.label.toLowerCase().includes(q) ||
      (action.hint ?? "").toLowerCase().includes(q);
    // 有搜索词时先在全量里匹配、再截断。先截断再过滤的话，排在前面的会把后面的永远挡住
    const keep = (list: PaletteAction[], limit: number) =>
      q ? takeMatching(list, keywordHits, limit) : list.slice(0, limit);

    const modelActions = (list: ModelOption[]): PaletteAction[] => {
      const key = (m: ModelOption) => JSON.stringify([m.provider ?? "", m.id]);
      const unique = [...new Map(list.map(m => [key(m), m])).values()];
      return unique.map(m => {
        const ambiguous = unique.some(other => other.id !== m.id &&
          other.provider === m.provider && other.label === m.label);
        return {
          id: "model:" + key(m),
          label: "切换当前会话模型：" + m.label + (ambiguous && m.label !== m.id ? " · " + m.id : ""),
          hint: m.provider || "model",
          icon: <Cpu className="w-4 h-4" />,
          run: () => {
            onSelectModelOverride(m);
            onClose();
          },
        };
      });
    };

    const threadActions: PaletteAction[] = threads.map((t) => ({
      id: `thread-${t.id}`,
      label: `跳转对话：${t.title || "新对话"}`,
      hint: t.source && t.source !== "local" ? t.source : "历史",
      icon: <MessageSquare className="w-4 h-4" />,
      run: () => {
        onSelectThread(t.id);
        onClose();
      },
    }));

    const jobsAction: PaletteAction = {
      id: "open-jobs",
      label: "定时自动化任务 (Cron Jobs)",
      hint: "/jobs",
      icon: <Clock className="w-4 h-4" />,
      run: () => {
        onClose();
        onOpenJobsSheet();
      },
    };
    const cwdAction: PaletteAction = {
      id: "set-cwd",
      label: "设置当前会话工作目录 (Working Directory)...",
      hint: "/cwd",
      icon: <FolderOpen className="w-4 h-4" />,
      run: enterCwdMode,
    };
    const newChatAction: PaletteAction = {
      id: "new-chat",
      label: "新建对话",
      hint: "⌘N",
      icon: <Plus className="w-4 h-4" />,
      run: () => {
        onNewChat();
        onClose();
      },
    };
    const botsAction: PaletteAction = {
      id: "open-bots",
      label: "专家分身管理 (Hermes Bots)...",
      hint: "/bots",
      icon: <Bot className="w-4 h-4" />,
      run: () => {
        onClose();
        onOpenBotsSheet?.();
      },
    };
    const roundtableAction: PaletteAction = {
      id: "open-roundtable",
      label: "发起多专家圆桌讨论 (Roundtable)...",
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
          label: `切换至专家：${bot.name} (@${bot.id})`,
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
      label: "复制会话分支 (Fork)",
      hint: canFork ? "/fork" : "当前对话还没有回答",
      icon: <GitBranch className="w-4 h-4" />,
      run: () => {
        onClose();
        onForkCurrentThread();
      },
    };

    // 搜索框里敲的是斜杠命令：只列这条命令要的东西
    if (slashKind === "jobs") return [jobsAction];
    if (slashKind === "bots") return [botsAction];
    // 只有一位分身时开不了圆桌：先去建分身
    if (slashKind === "group") return hasRoster ? [roundtableAction] : [botsAction];
    if (slashKind === "new-or-reset") return [newChatAction];
    if (slashKind === "fork") return [forkAction];
    if (slashKind === "model") {
      return [
        ...(currentModelOverride
          ? [
              {
                id: "model-reset",
                label: "恢复节点默认模型",
                hint: currentModelOverride,
                icon: <Cpu className="w-4 h-4" />,
                run: () => {
                  onSelectModelOverride(null);
                  onClose();
                },
              },
            ]
          : []),
        ...modelActions(models).slice(0, MODEL_LIMIT),
      ];
    }
    if (slashKind === "clear-cwd") {
      return [
        cwdAction,
        {
          id: "clear-cwd",
          label: "恢复默认工作目录",
          hint: currentWorkingDir || "当前是默认",
          icon: <FolderX className="w-4 h-4" />,
          run: () => {
            onSetWorkingDir("");
            onClose();
          },
        },
      ];
    }

    const effortActions: PaletteAction[] = [];
    if (effort) {
      const show = q && ["思考程度", "思考强度", "reasoning", "effort", "reasoning effort"].some(k => k.includes(q));
      const current = effort.level ?? (effort.inactive ? "设置未生效" : "跟随默认");
      if (show) {
        effortActions.push({
          id: "effort-default", label: "思考强度 · 跟随默认" + (effort.level ? "" : " ✓"),
          hint: effort.hint, icon: <Cpu size={16}/>, run: () => { effort.set(null); onClose(); },
        });
        for (const level of effort.levels) effortActions.push({
          id: "effort-" + level, label: "思考强度 · " + level + (level === effort.level ? " ✓" : ""),
          hint: level === effort.level ? "当前会话" : effort.hint, icon: <Cpu size={16}/>,
          run: () => { effort.set(level); onClose(); },
        });
        return effortActions;
      }
      effortActions.push({
        id: "effort", label: "当前会话思考强度", hint: current, icon: <Cpu size={16}/>,
        run: () => setQuery("思考强度"),
      });
    }

    const baseList: PaletteAction[] = [
      ...effortActions,
      newChatAction,
      ...(jobsAvailable ? [jobsAction] : []),
      botsAction,
      ...(hasRoster ? [roundtableAction] : []),
      cwdAction,
      {
        id: "toggle-sidebar",
        label: sidebarPinned ? "收起历史侧边栏" : "固定显示历史侧边栏",
        hint: "⌘B",
        icon: <PanelLeft className="w-4 h-4" />,
        run: () => {
          onToggleSidebarPin();
          onClose();
        },
      },
      {
        id: "open-config",
        label: "编辑 config.toml 节点与密钥配置",
        hint: "⌘,",
        icon: <SlidersHorizontal className="w-4 h-4" />,
        run: () => {
          onOpenConfig();
          onClose();
        },
      },
      {
        id: "refresh-health",
        label: "重新检测 Hermes 连接与能力状态",
        hint: connection?.ok
          ? `${connection.latencyMs ?? "-"}ms`
          : "未连通",
        icon: <RefreshCw className="w-4 h-4" />,
        run: () => {
          onRefreshHealth();
          onClose();
        },
      },
      ...(canFork ? [forkAction] : []),
      ...profiles.map((p) => ({
        id: `profile-${p.id}`,
        label: `切换节点：${p.name}${p.hasSshTunnel ? " (SSH)" : ""}`,
        hint: p.id === activeProfileId ? "当前节点" : p.model,
        icon: <Server className="w-4 h-4" />,
        run: () => {
          if (p.id !== activeProfileId) onSelectProfile(p.id);
          onClose();
        },
      })),
      ...(currentModelOverride
        ? [
            {
              id: "model-reset",
              label: "恢复节点默认模型",
              hint: currentModelOverride,
              icon: <Cpu className="w-4 h-4" />,
              run: () => {
                onSelectModelOverride(null);
                onClose();
              },
            },
          ]
        : []),
      ...botActions,
    ];

    return [
      ...keep(baseList, Infinity),
      ...keep(modelActions(models), MODEL_LIMIT),
      ...keep(threadActions, q ? SEARCH_THREAD_LIMIT : THREAD_LIMIT),
    ];
  }, [
    effort,
    mode,
    query,
    slashKind,
    canFork,
    jobsAvailable,
    currentWorkingDir,
    currentModelOverride,
    sidebarPinned,
    connection,
    profiles,
    activeProfileId,
    models,
    threads,
    bots,
    onNewChat,
    onOpenJobsSheet,
    onOpenBotsSheet,
    onOpenRoundtable,
    onSelectBot,
    onToggleSidebarPin,
    onSelectProfile,
    onSelectModelOverride,
    onSelectThread,
    onForkCurrentThread,
    onSetWorkingDir,
    onRefreshHealth,
    onOpenConfig,
    onClose,
  ]);

  usePaletteLayoutEffect(() => {
    keyboard.current = true;
    setSelectedIndex(0);
    if (results.current) results.current.scrollTop = 0;
  }, [query, mode, open]);

  // 列表变短时高亮项不能停在列表外
  const activeIndex = actions.length
    ? Math.min(selectedIndex, actions.length - 1)
    : 0;

  // 仅滚动结果容器。鼠标停在原处时，滚动引起的 enter 事件不应抢走高亮。
  usePaletteLayoutEffect(() => {
    const list = results.current;
    const row = list?.children[activeIndex];
    if (!keyboard.current || !list || !row || !actions.length) return;
    const box = list.getBoundingClientRect();
    const item = row.getBoundingClientRect();
    if (item.top < box.top) list.scrollTop -= Math.ceil(box.top - item.top);
    else if (item.bottom > box.bottom) list.scrollTop += Math.ceil(item.bottom - box.bottom);
  }, [activeIndex, actions.length, open, mode]);

  if (!open) return null;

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
      setSelectedIndex(i => (Math.min(i, actions.length - 1) + step + actions.length) % actions.length);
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
        action.run();
      }
    }
  };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 bg-black/20 dark:bg-black/45 backdrop-blur-[2px] flex items-start justify-center pt-[16vh] px-4 select-none"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
        className="w-full max-w-lg rounded-2xl bg-white/95 dark:bg-zinc-900/95 backdrop-blur-2xl shadow-2xl border border-black/[0.08] dark:border-white/[0.1] overflow-hidden"
      >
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
              mode === "cwd"
                ? "输入工作目录路径，例如 ~/code/hermes"
                : "搜索命令、切换节点或查找历史对话..."
            }
            className="w-full bg-transparent text-sm text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none"
          />
        </div>

        {mode === "cwd" ? (
          <div className="px-4 py-4 text-xs text-zinc-500 dark:text-zinc-400 space-y-1.5">
            <div className="truncate">
              当前：
              <span className="font-mono selectable-text">
                {currentWorkingDir || "跟随 Hermes 服务端的默认目录"}
              </span>
            </div>
            <div>
              之后这个对话里的终端命令和相对路径操作都会落在该目录下；~/ 指家目录。
            </div>
          </div>
        ) : (
          <div ref={results} className="max-h-72 overflow-y-auto overscroll-contain p-1.5 space-y-0.5">
            {actions.length === 0 ? (
              <div className="py-6 text-center text-xs text-zinc-400">
                无匹配命令
              </div>
            ) : (
              actions.map((item, idx) => {
                const active = idx === activeIndex;
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-current={active}
                    onMouseMove={e => {
                      if (!e.movementX && !e.movementY) return;
                      keyboard.current = false;
                      setSelectedIndex(idx);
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

        {/* 底部内聚诊断栏：平时零打扰，按需一眼看清节点健康度 */}
        <div className="px-4 py-2 border-t border-black/[0.05] dark:border-white/[0.07] bg-black/[0.015] dark:bg-white/[0.02] flex items-center justify-between gap-3 text-[11px] text-zinc-400">
          <span className="truncate">
            {connection?.ok
              ? `● 已连接${connection.activeTransport ? ` · ${connection.activeTransport === "gateway" ? "Gateway" : "API"}` : ""} · ${connection.activeModel}${
                  connection.latencyMs !== null
                    ? ` · ${connection.latencyMs}ms`
                    : ""
                }`
              : `● 未连接 · ${connection?.error || "请检查 Hermes API Server"}`}
          </span>
          <span className="font-mono text-[10px] shrink-0">
            {mode === "cwd" ? "↵ 保存 · Esc 返回" : "↑↓ 选择 · ↵ 执行"}
          </span>
        </div>
      </div>
    </div>
  );
};
