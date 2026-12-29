import { useI18n } from "../lib/i18n";
import React from "react";
import { Sparkles, Folder, GitBranch, FileCode } from "lucide-react";
import { MentionCandidate } from "../types";

interface SkillPopoverProps {
  workspaceError?: string;
  onOpenSkills?: () => void;
  candidates: MentionCandidate[];
  selectedIndex: number;
  onSelect: (candidate: MentionCandidate) => void;
}

/** 单一 @ 浮层依次列出分身、技能和当前工作区。 */
export const SkillPopover: React.FC<SkillPopoverProps> = ({
  onOpenSkills, candidates, workspaceError,
  selectedIndex,
  onSelect,
}) => {
  const { t } = useI18n();
  const selected = React.useRef<HTMLButtonElement>(null);
  React.useLayoutEffect(() => {
    selected.current?.scrollIntoView({ block: "nearest" });
  }, [selectedIndex, candidates]);
  if (!onOpenSkills && candidates.length === 0) return null;

  const hasBots = candidates.some((c) => c.kind === "bot");
  const hasSkills = candidates.some((c) => c.kind === "skill");

  return (
    <div className="absolute bottom-full left-0 mb-2 w-80 max-h-56 overflow-y-auto scroll-pb-8 rounded-xl bg-white/95 dark:bg-zinc-900/95 backdrop-blur-xl shadow-xl border border-black/[0.08] dark:border-white/[0.1] p-1 z-30 select-none">
      {candidates.map((item, idx) => {
        const Icon = item.kind === "diff" ? GitBranch : item.kind === "skill" ? Sparkles : item.isDir ? Folder : FileCode;
        const active = idx === selectedIndex;
        const prev = idx > 0 ? candidates[idx - 1] : null;
        const showBotHeader = item.kind === "bot" && idx === 0;
        const showSkillHeader =
          item.kind === "skill" && (!prev || prev.kind !== "skill");

        return (
          <React.Fragment key={`${item.kind}:${item.name}`}>
            {showBotHeader && (
              <div className="px-2.5 py-1 text-[10px] uppercase tracking-wider text-zinc-400">
                {t("popover.bots")}
              </div>
            )}
            {showSkillHeader && (
              <div
                className={`px-2.5 py-1 text-[10px] uppercase tracking-wider text-zinc-400 ${
                  hasBots && hasSkills
                    ? "mt-1 pt-1.5 border-t border-black/[0.05] dark:border-white/[0.07]"
                    : ""
                }`}
              >
                {/* 没有分身候选时和以前一模一样，不多出一个分组标题 */}
                {hasBots ? t("popover.skills") : "Hermes Skills"}
              </div>
            )}
            {(item.kind === "file" || item.kind === "diff") && prev?.kind !== "file" && prev?.kind !== "diff" && (
              <div className="px-2.5 py-1 text-[10px] text-zinc-400">{t("popover.workspace")}</div>
            )}
            <button
              ref={active ? selected : undefined}
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                onSelect(item);
              }}
              className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs flex items-start gap-2 transition-colors ${
                active
                  ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                  : "text-zinc-700 dark:text-zinc-300 hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
              }`}
            >
              {item.kind === "bot" ? (
                <span
                  style={{ backgroundColor: item.accentHex || "#6366f1" }}
                  className="w-2.5 h-2.5 rounded-full mt-1 shrink-0"
                />
              ) : (
                <Icon className="w-3.5 h-3.5 mt-0.5 shrink-0 opacity-75" />
              )}
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="font-mono font-medium truncate">
                    @{item.name}
                  </span>
                  {item.kind === "bot" && item.label !== item.name && (
                    <span
                      className={`text-[11px] truncate ${
                        active
                          ? "text-zinc-300 dark:text-zinc-600"
                          : "text-zinc-500 dark:text-zinc-400"
                      }`}
                    >
                      · {item.label}
                    </span>
                  )}
                </div>
                {item.description && (
                  <div
                    className={`text-[11px] truncate ${
                      active
                        ? "text-zinc-300 dark:text-zinc-600"
                        : "text-zinc-400 dark:text-zinc-500"
                    }`}
                  >
                    {item.description}
                  </div>
                )}
              </div>
            </button>
          </React.Fragment>
        );
      })}
      {workspaceError && <div className="px-2.5 py-1 text-xs text-zinc-500 dark:text-zinc-400">{workspaceError}</div>}
      {onOpenSkills && <button type="button"
        onMouseDown={e => {e.preventDefault(); onOpenSkills();}}
        onClick={e => {if (!e.detail) onOpenSkills();}}
        className="sticky bottom-0 w-full bg-white dark:bg-zinc-900 border-t border-zinc-500/15 py-1.5 px-2.5 text-left text-[11px] text-zinc-500 hover:underline">
        {t("popover.manage")}
      </button>}
    </div>
  );
};
