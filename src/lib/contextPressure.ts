import type { Breakdown } from "./context.ts";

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
// A category estimate can saturate at the window limit. Session throughput and
// historical message usage are not measurements of the current prompt either.
export function evaluateContextPressure(sample: Breakdown | null): ContextPressureState | null {
  if (!sample?.measured) return null;
  const { used, limit } = sample;
  if (!used || !limit || !Number.isSafeInteger(used) || !Number.isSafeInteger(limit) ||
      used <= 0 || limit <= 0 || used > limit) return null;

  const ratio = used / limit;
  if (ratio < CONTEXT_WARN_RATIO) return null;

  const percent = Math.floor(used * 100 / limit);
  return {
    level: ratio >= CONTEXT_CRITICAL_RATIO ? "critical" : "warn",
    percent,
    usedTokens: used,
    limitTokens: limit,
  };
}
