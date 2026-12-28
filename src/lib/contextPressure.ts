import type { ChatMessage } from "../types.ts";

export const CONTEXT_WARN_RATIO = 0.75;
export const CONTEXT_CRITICAL_RATIO = 0.90;

export interface ContextPressureState {
  level: "warn" | "critical";
  percent: number;
  usedTokens: number;
  limitTokens: number;
}

/**
 * 计算输入框右下角是否需要显影上下文容量预警微标：
 * - 平时 (< 75% 或无可靠上限参考) 严格返回 null（占 0 像素）；
 * - 75% ~ 89% 返回 "warn"，>= 90% 返回 "critical"。
 */
export function evaluateContextPressure(params: {
  measuredUsed?: number | null;
  measuredLimit?: number | null;
  messages: ChatMessage[];
  fallbackLimit?: number | null;
}): ContextPressureState | null {
  const limit =
    params.measuredLimit && params.measuredLimit > 0
      ? params.measuredLimit
      : params.fallbackLimit && params.fallbackLimit > 0
        ? params.fallbackLimit
        : null;
  if (!limit || !Number.isFinite(limit)) return null;

  let used =
    params.measuredUsed && params.measuredUsed > 0 ? params.measuredUsed : null;

  if (params.measuredUsed == null) {
    for (let i = params.messages.length - 1; i >= 0; i--) {
      const u = params.messages[i].usage;
      if (u && !u.sessionTotal && u.inputTokens > 0) {
        used = u.inputTokens;
        break;
      }
    }
  }
  if (!used || !Number.isFinite(used) || used <= 0) return null;

  const ratio = used / limit;
  if (ratio < CONTEXT_WARN_RATIO) return null;

  const percent = Math.min(99, Math.floor(ratio * 100));
  return {
    level: ratio >= CONTEXT_CRITICAL_RATIO ? "critical" : "warn",
    percent,
    usedTokens: used,
    limitTokens: limit,
  };
}
