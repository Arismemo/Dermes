import React, { useState, useEffect, useRef, useMemo } from "react";
import {
  Search,
  Plus,
  PanelLeft,
  SlidersHorizontal,
  RefreshCw,
  Server,
  MessageSquare,
} from "lucide-react";
import { ChatThread, ConnectionStatus, ProfilePublic } from "../types";

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  profiles: ProfilePublic[];
  activeProfileId: string;
  connection: ConnectionStatus | null;
  threads: ChatThread[];
  sidebarPinned: boolean;
  onNewChat: () => void;
  onToggleSidebarPin: () => void;
  onSelectProfile: (id: string) => void;
  onSelectThread: (id: string) => void;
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

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  onClose,
  profiles,
  activeProfileId,
  connection,
  threads,
  sidebarPinned,
  onNewChat,
  onToggleSidebarPin,
  onSelectProfile,
  onSelectThread,
  onRefreshHealth,
  onOpenConfig,
}) => {
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQuery("");
      setSelectedIndex(0);
      setTimeout(() => inputRef.current?.focus(), 10);
    }
  }, [open]);

  const actions = useMemo<PaletteAction[]>(() => {
    const list: PaletteAction[] = [
      {
        id: "new-chat",
        label: "新建对话",
        hint: "⌘N",
        icon: <Plus className="w-4 h-4" />,
        run: () => {
          onNewChat();
          onClose();
        },
      },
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
        label: "重新检测 Hermes 连接与 SSH 隧道状态",
        hint: connection?.ok
          ? `${connection.latencyMs ?? "-"}ms`
          : "未连通",
        icon: <RefreshCw className="w-4 h-4" />,
        run: () => {
          onRefreshHealth();
          onClose();
        },
      },
    ];

    profiles.forEach((p) => {
      const isCurrent = p.id === activeProfileId;
      list.push({
        id: `profile-${p.id}`,
        label: `切换节点：${p.name}${p.hasSshTunnel ? " (SSH)" : ""}`,
        hint: isCurrent ? "当前节点" : p.model,
        icon: <Server className="w-4 h-4" />,
        run: () => {
          if (!isCurrent) onSelectProfile(p.id);
          onClose();
        },
      });
    });

    // 有搜索词时先在全量会话里匹配、再截断；先截断再过滤的话，第 16 条之前的历史对话永远搜不到
    const q = query.trim().toLowerCase();
    threads
      .filter((t) => !q || (t.title || "新对话").toLowerCase().includes(q))
      .slice(0, q ? 20 : 15)
      .forEach((t) => {
        list.push({
          id: `thread-${t.id}`,
          label: `跳转对话：${t.title || "新对话"}`,
          hint: "历史",
          icon: <MessageSquare className="w-4 h-4" />,
          run: () => {
            onSelectThread(t.id);
            onClose();
          },
        });
      });

    if (!q) return list;
    return list.filter(
      (a) =>
        a.label.toLowerCase().includes(q) ||
        (a.hint && a.hint.toLowerCase().includes(q))
    );
  }, [
    query,
    sidebarPinned,
    connection,
    profiles,
    activeProfileId,
    threads,
    onNewChat,
    onToggleSidebarPin,
    onOpenConfig,
    onRefreshHealth,
    onSelectProfile,
    onSelectThread,
    onClose,
  ]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  if (!open) return null;

  const handleKeyDown = (e: React.KeyboardEvent) => {
    // 铁律：拦截 macOS 中文输入法候选词上屏回车，否则上屏时会直接执行高亮的命令
    if (e.nativeEvent.isComposing || e.keyCode === 229) {
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelectedIndex((i) => (actions.length ? (i + 1) % actions.length : 0));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelectedIndex((i) =>
        actions.length ? (i - 1 + actions.length) % actions.length : 0
      );
    } else if (e.key === "Enter" && actions[selectedIndex]) {
      e.preventDefault();
      actions[selectedIndex].run();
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
          <Search className="w-4 h-4 text-zinc-400 shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索命令、切换节点或查找历史对话..."
            className="w-full bg-transparent text-sm text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none"
          />
        </div>

        <div className="max-h-72 overflow-y-auto p-1.5 space-y-0.5">
          {actions.length === 0 ? (
            <div className="py-6 text-center text-xs text-zinc-400">
              无匹配命令
            </div>
          ) : (
            actions.map((item, idx) => {
              const active = idx === selectedIndex;
              return (
                <button
                  key={item.id}
                  type="button"
                  onMouseEnter={() => setSelectedIndex(idx)}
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
                      className={`text-[11px] font-mono shrink-0 ${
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

        {/* 底部内聚诊断栏：平时零打扰，按需一眼看清节点健康度 */}
        <div className="px-4 py-2 border-t border-black/[0.05] dark:border-white/[0.07] bg-black/[0.015] dark:bg-white/[0.02] flex items-center justify-between text-[11px] text-zinc-400">
          <span className="truncate">
            {connection?.ok
              ? `● 已连接 · ${connection.activeModel}${
                  connection.latencyMs !== null
                    ? ` · ${connection.latencyMs}ms`
                    : ""
                }`
              : `● 未连接 · ${connection?.error || "请检查 Hermes API Server"}`}
          </span>
          <span className="font-mono text-[10px] shrink-0">↑↓ 选择 · ↵ 执行</span>
        </div>
      </div>
    </div>
  );
};
