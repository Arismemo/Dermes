import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { TranslationKey } from "./i18n.ts";

export const UPDATE_STORAGE_KEY = "dermes_update_check_v1";
export const CHECK_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;
export const BREW_UPGRADE_COMMAND = "brew upgrade --cask arismemo/tap/dermes";
const RELEASE_PAGE = "https://github.com/Arismemo/Dermes/releases/tag/";
/** Date 能表示的最大时间，再大格式化时会抛错 */
const MAX_TIME = 8.64e15;

export interface ReleaseInfo {
  latestVersion: string;
  releaseUrl: string;
  checkedAt: number;
}

export interface UpdateState {
  /** 用户自己打开的低频检查，默认关闭 */
  auto: boolean;
  /** 上次发起检查的时间，失败的也算 */
  lastAttemptAt: number | null;
  /** 上次成功的结果。有没有更新不存，每次都和正在运行的版本重新比较 */
  result: ReleaseInfo | null;
}

export interface UpdateSnapshot extends UpdateState {
  checking: boolean;
  /** 后端返回的错误代号，只有用户自己点的检查才会留下 */
  error: string | null;
}

/** 与 Rust 侧 `parse_version` 的规则一致。末位 1 是正式版，排在同号的预发布版之后 */
function parseVersion(raw: string): number[] | null {
  const number = "(0|[1-9][0-9]{0,8})";
  const match = new RegExp(`^v?${number}\\.${number}\\.${number}(-[0-9A-Za-z.-]{1,32})?$`).exec(raw);
  return match && [Number(match[1]), Number(match[2]), Number(match[3]), match[4] ? 0 : 1];
}

export function isNewerVersion(current: string, candidate: string): boolean {
  const from = parseVersion(current);
  const to = parseVersion(candidate);
  if (!from || !to) return false;
  const at = to.findIndex((part, index) => part !== from[index]);
  return at >= 0 && to[at] > from[at];
}

function sanitizeTime(raw: unknown): number | null {
  return typeof raw === "number" && raw >= 0 && raw <= MAX_TIME ? raw : null;
}

function sanitizeRelease(raw: unknown): ReleaseInfo | null {
  if (!raw || typeof raw !== "object") return null;
  const { latestVersion, releaseUrl, checkedAt } = raw as Record<string, unknown>;
  const time = sanitizeTime(checkedAt);
  if (typeof latestVersion !== "string" || !parseVersion(latestVersion) || time === null) return null;
  const official = [RELEASE_PAGE + latestVersion, RELEASE_PAGE + "v" + latestVersion].find(url => url === releaseUrl);
  return official ? { latestVersion, releaseUrl: official, checkedAt: time } : null;
}

export function sanitizeUpdateState(raw: unknown): UpdateState {
  const { auto, lastAttemptAt, result } = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return { auto: auto === true, lastAttemptAt: sanitizeTime(lastAttemptAt), result: sanitizeRelease(result) };
}

/** 已知的比 `current` 新的版本。升级之后旧结果自然不再算数 */
export function availableUpdate(state: UpdateState, current: string): ReleaseInfo | null {
  return state.result && isNewerVersion(current, state.result.latestVersion) ? state.result : null;
}

export function updateErrorText(code: string): [TranslationKey, { status: string }?] {
  switch (code) {
    case "network": return ["updates.error.network"];
    case "no_release": return ["updates.error.noRelease"];
    case "rate_limited": return ["updates.error.rateLimited"];
    case "invalid_response": return ["updates.error.invalid"];
  }
  const status = /^http_(\d{3})$/.exec(code)?.[1];
  return status ? ["updates.error.http", { status }] : ["updates.error.unknown"];
}

export function createUpdateStore({ storage, now, request }: {
  storage: () => Pick<Storage, "getItem" | "setItem">;
  now: () => number;
  request: () => Promise<unknown>;
}) {
  let current: UpdateSnapshot | undefined;
  const listeners = new Set<() => void>();

  function snapshot(): UpdateSnapshot {
    if (!current) {
      let raw: unknown;
      try {
        raw = JSON.parse(storage().getItem(UPDATE_STORAGE_KEY) ?? "null");
      } catch {
        // 读不到或不是 JSON，按默认值处理
      }
      current = { ...sanitizeUpdateState(raw), checking: false, error: null };
    }
    return current;
  }

  /** 返回这次改动是否已经存下来 */
  function update(patch: Partial<UpdateSnapshot>): boolean {
    current = { ...snapshot(), ...patch };
    listeners.forEach(listener => listener());
    const { auto, lastAttemptAt, result } = current;
    try {
      storage().setItem(UPDATE_STORAGE_KEY, JSON.stringify({ auto, lastAttemptAt, result }));
      return true;
    } catch {
      return false;
    }
  }

  async function check(silent = false): Promise<void> {
    if (snapshot().checking) return;
    // 先记时间再发请求：失败和中途退出都算一次。
    // 记不下来时静默检查就不发，否则每次启动都会再发一次
    if (!update({ lastAttemptAt: now(), error: null }) && silent) return;
    update({ checking: true });
    let result: ReleaseInfo | null = null;
    let error = "invalid_response";
    try {
      result = sanitizeRelease({ ...(await request() as object), checkedAt: now() });
    } catch (err) {
      error = String(err);
    }
    update(result ? { checking: false, result } : { checking: false, error: silent ? null : error });
  }

  return {
    snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    check: () => check(),
    setAuto: (auto: boolean) => { update({ auto }); },
    /** 启动时调用。没打开开关时什么也不做 */
    async checkIfDue(): Promise<void> {
      const { auto, lastAttemptAt } = snapshot();
      if (!auto) return;
      const elapsed = lastAttemptAt === null ? Infinity : now() - lastAttemptAt;
      // 时钟往回拨过：从现在重新计时，既不会反复检查，也不会一直等到那个未来的时间
      if (elapsed < 0) update({ lastAttemptAt: now() });
      else if (elapsed >= CHECK_INTERVAL_MS) await check(true);
    },
  };
}

export const updates = createUpdateStore({
  storage: () => localStorage,
  now: Date.now,
  request: () => invoke("check_app_update"),
});

export function useUpdates(): UpdateSnapshot {
  return useSyncExternalStore(updates.subscribe, updates.snapshot, updates.snapshot);
}
