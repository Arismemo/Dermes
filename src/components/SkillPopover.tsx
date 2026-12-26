import React from "react";
import { Sparkles } from "lucide-react";
import { SkillSummary } from "../types";

interface SkillPopoverProps {
  skills: SkillSummary[];
  selectedIndex: number;
  onSelect: (skill: SkillSummary) => void;
}

export const SkillPopover: React.FC<SkillPopoverProps> = ({
  skills,
  selectedIndex,
  onSelect,
}) => {
  if (skills.length === 0) return null;

  return (
    <div className="absolute bottom-full left-0 mb-2 w-80 max-h-56 overflow-y-auto rounded-xl bg-white/95 dark:bg-zinc-900/95 backdrop-blur-xl shadow-xl border border-black/[0.08] dark:border-white/[0.1] p-1 z-30 select-none">
      <div className="px-2.5 py-1 text-[10px] uppercase tracking-wider text-zinc-400">
        Hermes Skills
      </div>
      {skills.map((sk, idx) => {
        const active = idx === selectedIndex;
        return (
          <button
            key={sk.name}
            type="button"
            onMouseDown={(e) => {
              e.preventDefault();
              onSelect(sk);
            }}
            className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs flex items-start gap-2 transition-colors ${
              active
                ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                : "text-zinc-700 dark:text-zinc-300 hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
            }`}
          >
            <Sparkles className="w-3.5 h-3.5 mt-0.5 shrink-0 opacity-75" />
            <div className="min-w-0">
              <div className="font-mono font-medium truncate">@{sk.name}</div>
              {sk.description && (
                <div
                  className={`text-[11px] truncate ${
                    active
                      ? "text-zinc-300 dark:text-zinc-600"
                      : "text-zinc-400 dark:text-zinc-500"
                  }`}
                >
                  {sk.description}
                </div>
              )}
            </div>
          </button>
        );
      })}
    </div>
  );
};
