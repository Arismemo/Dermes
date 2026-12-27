import React from "react";
import { Sparkles } from "lucide-react";
import { MentionCandidate } from "../types";

interface SkillPopoverProps {
  onOpenSkillsSheet?: () => void;
  candidates: MentionCandidate[];
  selectedIndex: number;
  onSelect: (candidate: MentionCandidate) => void;
}

/** 敲 @ 时浮出来的补全：有专家分身时先列分身，再列技能 */
export const SkillPopover: React.FC<SkillPopoverProps> = ({
  onOpenSkillsSheet, candidates,
  selectedIndex,
  onSelect,
}) => {
  if (!onOpenSkillsSheet && candidates.length === 0) return null;

  const hasBots = candidates.some((c) => c.kind === "bot");
  const hasSkills = candidates.some((c) => c.kind === "skill");

  return (
    <div className="absolute bottom-full left-0 mb-2 w-80 max-h-56 overflow-y-auto rounded-xl bg-white/95 dark:bg-zinc-900/95 backdrop-blur-xl shadow-xl border border-black/[0.08] dark:border-white/[0.1] p-1 z-30 select-none">
      {candidates.map((item, idx) => {
        const active = idx === selectedIndex;
        const prev = idx > 0 ? candidates[idx - 1] : null;
        const showBotHeader = item.kind === "bot" && idx === 0;
        const showSkillHeader =
          item.kind === "skill" && (!prev || prev.kind !== "skill");

        return (
          <React.Fragment key={`${item.kind}:${item.name}`}>
            {showBotHeader && (
              <div className="px-2.5 py-1 text-[10px] uppercase tracking-wider text-zinc-400">
                专家分身 (Bots)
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
                {hasBots ? "技能 (Skills)" : "Hermes Skills"}
              </div>
            )}
            <button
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
                <Sparkles className="w-3.5 h-3.5 mt-0.5 shrink-0 opacity-75" />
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
      {onOpenSkillsSheet && <button type="button"
        onMouseDown={e => {e.preventDefault(); onOpenSkillsSheet();}}
        onClick={e => {if (!e.detail) onOpenSkillsSheet();}}
        className="sticky bottom-0 w-full bg-white dark:bg-zinc-900 border-t border-zinc-500/15 py-1.5 px-2.5 text-left text-[11px] text-zinc-500 hover:underline">
        ⚙ 管理与安装技能 (/skills)
      </button>}
    </div>
  );
};
