import type { CronJobItem } from "../types.ts";
import type { Translator } from "./i18n.ts";

export const terminal = (job: CronJobItem) =>
  ["completed", "cancelled", "expired", "finished"].includes(job.state ?? "");
export const isPaused = (job: CronJobItem) =>
  !terminal(job) && (job.enabled === false || job.paused || job.state === "paused");
export const lastFailed = (job: CronJobItem) =>
  ["failed", "error"].includes(job.lastStatus ?? "") || !!job.lastFireError;
export const runStates = ["accepted", "scheduled", "running", "completed", "skipped", "failed", "unknown"] as const;
export type RunState = typeof runStates[number];

export function runFeedback(value: unknown, native: boolean): RunState {
  return runStates.includes(value as RunState) ? value as RunState : native ? "accepted" : "scheduled";
}

export function failureSummary(code: unknown, t: Translator): string {
  switch (code) {
    case "monitor_blocked": return t("cron.blocked");
    case "timeout": case "blocked": case "credentials": case "missing": case "script": case "invalid_jobs":
      return t(`cron.${code}`);
    default: return t("cron.failed");
  }
}

export function jobTime(raw: string | number | null | undefined, zone: string | null | undefined, locale: string) {
  if (raw == null || raw === "") return "—";
  const numeric = Number(raw);
  const date = new Date(Number.isFinite(numeric) ? numeric < 1e12 ? numeric * 1000 : numeric : raw);
  if (!Number.isFinite(date.getTime())) return "—";
  const format = (timeZone?: string) => new Intl.DateTimeFormat(locale, {
    year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
    timeZone, timeZoneName: "short",
  }).format(date);
  try {
    const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return zone ? format(zone) + (zone !== local ? " · " + zone : "") : format();
  } catch { return format("UTC"); }
}
