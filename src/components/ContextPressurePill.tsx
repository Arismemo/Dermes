import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "../lib/i18n";
import { evaluateContextPressure, type ContextPressureState } from "../lib/contextPressure";
import type { Breakdown } from "../lib/context";
import type { Target } from "../lib/rollback";
import type { ChatMessage } from "../types";

// One idle read per settled turn. Never carry capacity across scopes, or poll while streaming.
export function useContextPressure(target: Target | null, messages: ChatMessage[], paused: boolean) {
  const [sample, setSample] = useState<{ key: string; data: Breakdown | null }>();
  const last = messages[messages.length - 1];
  const key = target && last ? JSON.stringify([target, last.id, last.createdAt]) : "";
  useEffect(() => {
    if (!target || !key || paused) return;
    let stale = false;
    const timer = setTimeout(() => {
      invoke<Breakdown | null>("fetch_context_breakdown", { ...target })
        .catch(() => null).then(data => { if (!stale) setSample({ key, data }); });
    }, 900);
    return () => { stale = true; clearTimeout(timer); };
  }, [target, key, paused]);
  const data = sample?.key === key && sample.data;
  return data ? evaluateContextPressure({ messages, measuredUsed: data.used, measuredLimit: data.limit }) : null;
}

export function ContextPressurePill({ pressure, onOpen }: { pressure: ContextPressureState; onOpen?: () => void }) {
  const { t } = useI18n();
  const critical = pressure.level === "critical";
  return <button data-pressure={pressure.level} onClick={onOpen} title={t("pressure.hint", { n: pressure.percent })}
    className={"ml-auto rounded-full px-2 py-1 text-[11px] tabular-nums " + (critical
      ? "bg-rose-500/10 text-rose-700 dark:text-rose-300" : "bg-amber-500/10 text-amber-800 dark:text-amber-300")}>
    {critical ? "◕ " : "◐ "}{pressure.percent}%{critical && " · " + t("pressure.compact")}
  </button>;
}
