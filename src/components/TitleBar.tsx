import { useI18n } from "../lib/i18n";
import React from "react";
import { ChevronLeft, PanelLeft, Plus, AlertCircle, ChevronDown, Users } from "lucide-react";
import { BotSummary, ConnectionStatus, ProfilePublic } from "../types";
import { botAccentHex } from "../lib/bots";

interface TitleBarProps {
  canShowSidebarToggle: boolean;
  sidebarPinned: boolean;
  backToSessions?: boolean;
  onToggleSidebar: () => void;
  profiles: ProfilePublic[];
  activeProfileId: string;
  connection: ConnectionStatus | null;
  checkingHealth: boolean;
  canStartNewChat: boolean;
  /** 当前对话发给哪个专家分身 */
  activeBot?: BotSummary;
  roundtable?: boolean;
  /** 当前节点上一共有几位专家分身。至少两位时，顶栏才显示分身身份胶囊 */
  totalBotsCount?: number;
  onNewChat: () => void;
  onOpenCommandPalette: () => void;
  /** 断连胶囊：直接打开设置里的节点页，看原因和下一步 */
  onOpenNodeDiagnostics: () => void;
  onOpenIdentity?: () => void;
}

export const TitleBar: React.FC<TitleBarProps> = ({
  canShowSidebarToggle,
  sidebarPinned,
  backToSessions,
  onToggleSidebar,
  profiles,
  activeProfileId,
  connection,
  checkingHealth,
  canStartNewChat,
  activeBot, roundtable,
  totalBotsCount = 0,
  onNewChat,
  onOpenCommandPalette,
  onOpenNodeDiagnostics,
  onOpenIdentity,
}) => {
  const { t } = useI18n();
  const activeProfile =
    profiles.find((p) => p.id === activeProfileId) || profiles[0];

  const hasConnectionError =
    !checkingHealth && connection !== null && !connection.ok;
  const hasMultipleProfiles = profiles.length >= 2;
  // 只有一位 default 时不显示，顶栏和以前一模一样
  const showBotCapsule = !sidebarPinned && totalBotsCount >= 2 && activeBot && !activeBot.isDefault && activeBot.id !== "default";

  return (
    <header
      data-tauri-drag-region
      className="h-11 shrink-0 flex items-center justify-between px-3 select-none z-20"
    >
      {/* 左侧区域：在有会话或身份空间时解锁侧栏按钮；仅在多节点或断连异常时显影胶囊 */}
      <div
        data-tauri-drag-region
        className={`flex items-center gap-1.5 ${
          sidebarPinned ? "pl-2" : "pl-[72px]"
        }`}
      >
        {canShowSidebarToggle && (
          <button
            type="button"
            onMouseDown={e => e.preventDefault()}
            onClick={onToggleSidebar}
            title={backToSessions ? t("sidebar.backToSessions") : t("sidebar.toggle")}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-800 dark:text-zinc-500 dark:hover:text-zinc-200 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] transition-colors"
          >
            {backToSessions ? <ChevronLeft size={16}/> : <PanelLeft className="w-4 h-4" />}
          </button>
        )}

        {/* 异常驱动显影：连接健康且单节点时彻底隐形；仅断连时报警 */}
        {hasConnectionError ? (
          <button
            type="button"
            onClick={onOpenNodeDiagnostics}
            title={connection?.error || t("title.disconnected")}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-rose-500/10 text-rose-600 dark:text-rose-400 hover:bg-rose-500/15 transition-colors"
          >
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            <span>{t("title.disconnected")}</span>
          </button>
        ) : hasMultipleProfiles ? (
          <button
            type="button"
            onClick={onOpenCommandPalette}
            title={t("title.switchNode")}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] transition-colors"
          >
            <span className="max-w-[140px] truncate">
              {activeProfile?.name}
            </span>
            <ChevronDown className="w-3 h-3 opacity-60" />
          </button>
        ) : null}

        {/* 分身身份胶囊：一眼看出现在是在跟哪位专家说话，点一下进分身管理 */}
        {roundtable && !sidebarPinned && <span className="flex items-center gap-1.5 text-zinc-500 text-xs">
          <Users size={14}/>{t("sidebar.roundtables")}
        </span>}
        {showBotCapsule && activeBot && (
          <button
            type="button"
            onClick={onOpenIdentity}
            title={`${activeBot.name} (@${activeBot.id}) · ${t("shortcut.inspector")}`}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] transition-colors"
          >
            <span
              className="w-2 h-2 rounded-full shrink-0"
              style={{ backgroundColor: botAccentHex(activeBot.id) }}
            />
            <span className="max-w-[140px] truncate">{activeBot.name}</span>
          </button>
        )}
      </div>

      {/* 中部纯净拖拽区 */}
      <div data-tauri-drag-region className="flex-1 h-full" />

      {/* 右侧区域：已选择会话或正在给分身起草时显示"新建对话"按钮 */}
      <div className="flex items-center gap-1">
        {canStartNewChat && (
          <button
            type="button"
            onClick={onNewChat}
            title={t("sidebar.newChat")}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-800 dark:text-zinc-500 dark:hover:text-zinc-200 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] transition-colors"
          >
            <Plus className="w-4 h-4" />
          </button>
        )}
      </div>
    </header>
  );
};
