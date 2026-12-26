import React from "react";
import { PanelLeft, Plus, AlertCircle, ChevronDown } from "lucide-react";
import { ConnectionStatus, ProfilePublic } from "../types";

interface TitleBarProps {
  canShowSidebarToggle: boolean;
  sidebarPinned: boolean;
  onToggleSidebar: () => void;
  profiles: ProfilePublic[];
  activeProfileId: string;
  connection: ConnectionStatus | null;
  checkingHealth: boolean;
  hasActiveMessages: boolean;
  onNewChat: () => void;
  onOpenCommandPalette: () => void;
}

export const TitleBar: React.FC<TitleBarProps> = ({
  canShowSidebarToggle,
  sidebarPinned,
  onToggleSidebar,
  profiles,
  activeProfileId,
  connection,
  checkingHealth,
  hasActiveMessages,
  onNewChat,
  onOpenCommandPalette,
}) => {
  const activeProfile =
    profiles.find((p) => p.id === activeProfileId) || profiles[0];

  const hasConnectionError =
    !checkingHealth && connection !== null && !connection.ok;
  const hasMultipleProfiles = profiles.length >= 2;

  return (
    <header
      data-tauri-drag-region
      className="h-11 shrink-0 flex items-center justify-between px-3 select-none z-20"
    >
      {/* 左侧区域：仅在会话数 >= 2 时解锁侧栏按钮；仅在多节点或断连异常时显影胶囊 */}
      <div
        data-tauri-drag-region
        className={`flex items-center gap-1.5 ${
          sidebarPinned ? "pl-2" : "pl-[72px]"
        } transition-all duration-200`}
      >
        {canShowSidebarToggle && (
          <button
            type="button"
            onClick={onToggleSidebar}
            title="历史对话侧栏 (⌘B)"
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-800 dark:text-zinc-500 dark:hover:text-zinc-200 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] transition-colors"
          >
            <PanelLeft className="w-4 h-4" />
          </button>
        )}

        {/* 异常驱动显影：连接健康且单节点时彻底隐形；仅断连时报警 */}
        {hasConnectionError ? (
          <button
            type="button"
            onClick={onOpenCommandPalette}
            title={connection?.error || "点击排查连接配置"}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-rose-500/10 text-rose-600 dark:text-rose-400 hover:bg-rose-500/15 transition-colors"
          >
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            <span>未连接 Hermes · 点击排查</span>
          </button>
        ) : hasMultipleProfiles ? (
          <button
            type="button"
            onClick={onOpenCommandPalette}
            title="切换节点 (⌘K)"
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] transition-colors"
          >
            <span className="max-w-[140px] truncate">
              {activeProfile?.name}
            </span>
            <ChevronDown className="w-3 h-3 opacity-60" />
          </button>
        ) : null}
      </div>

      {/* 中部纯净拖拽区 */}
      <div data-tauri-drag-region className="flex-1 h-full" />

      {/* 右侧区域：仅在当前已有对话内容时才浮现"新建对话"按钮 */}
      <div className="flex items-center gap-1">
        {hasActiveMessages && (
          <button
            type="button"
            onClick={onNewChat}
            title="新建对话 (⌘N)"
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-800 dark:text-zinc-500 dark:hover:text-zinc-200 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] transition-colors"
          >
            <Plus className="w-4 h-4" />
          </button>
        )}
      </div>
    </header>
  );
};
