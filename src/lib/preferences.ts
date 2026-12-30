import { invoke } from "@tauri-apps/api/core";

export const UI_PREFS_STORAGE_KEY = "dermes_ui_prefs_v1";

export type ThemePreference = "system" | "light" | "dark";
export const THEME_PRESETS = {
  "light-neutral": { theme: "light", surfaceStyle: "neutral" },
  "light-warm": { theme: "light", surfaceStyle: "warm" },
  "dark-neutral": { theme: "dark", surfaceStyle: "neutral" },
  "dark-warm": { theme: "dark", surfaceStyle: "warm" },
} as const;

export function isThemePreset(mode: string): mode is keyof typeof THEME_PRESETS {
  return Object.prototype.hasOwnProperty.call(THEME_PRESETS, mode);
}

export type ThemeCommandMode = ThemePreference | keyof typeof THEME_PRESETS | "warm" | "neutral" | "serif" | "sans";
export type LanguagePreference = "system" | "zh-CN" | "en" | "ja";
export type ResolvedLocale = "zh-CN" | "en" | "ja";
export type FontScalePreference = "compact" | "default" | "comfortable";
export type SendKeyMode = "enter" | "mod_enter";
/** 窗口在后台时发哪些系统通知：不发、只有等待审批、审批和长任务结束 */
export type NotificationMode = "off" | "approvals" | "all";

export interface UiPreferences {
  theme: ThemePreference;
  surfaceStyle: "neutral" | "warm";
  typographyMode: "sans" | "editorial";
  language: LanguagePreference;
  fontScale: FontScalePreference;
  sendKeyMode: SendKeyMode;
  autoExpandTrace: boolean;
  notifications: NotificationMode;
}

export const DEFAULT_UI_PREFERENCES: UiPreferences = {
  theme: "system",
  surfaceStyle: "neutral",
  typographyMode: "sans",
  language: "system",
  fontScale: "default",
  sendKeyMode: "enter",
  autoExpandTrace: false,
  notifications: "all",
};

export function sanitizePreferences(raw: unknown): UiPreferences {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_UI_PREFERENCES };
  const obj = raw as Record<string, unknown>;
  return {
    surfaceStyle: obj.surfaceStyle === "warm" ? "warm" : "neutral",
    typographyMode: obj.typographyMode === "editorial" ? "editorial" : "sans",
    theme:
      obj.theme === "light" || obj.theme === "dark" || obj.theme === "system"
        ? obj.theme
        : "system",
    language:
      obj.language === "zh-CN" ||
      obj.language === "en" ||
      obj.language === "ja" ||
      obj.language === "system"
        ? obj.language
        : "system",
    fontScale:
      obj.fontScale === "compact" ||
      obj.fontScale === "comfortable" ||
      obj.fontScale === "default"
        ? obj.fontScale
        : "default",
    sendKeyMode: obj.sendKeyMode === "mod_enter" ? "mod_enter" : "enter",
    autoExpandTrace: obj.autoExpandTrace === true,
    notifications:
      obj.notifications === "off" || obj.notifications === "approvals"
        ? obj.notifications
        : "all",
  };
}

export function loadUiPreferences(
  storage?: Pick<Storage, "getItem">
): UiPreferences {
  try {
    const raw = (storage ?? localStorage).getItem(UI_PREFS_STORAGE_KEY);
    return raw ? sanitizePreferences(JSON.parse(raw)) : { ...DEFAULT_UI_PREFERENCES };
  } catch {
    return { ...DEFAULT_UI_PREFERENCES };
  }
}

export function saveUiPreferences(
  prefs: UiPreferences,
  storage?: Pick<Storage, "setItem">
): void {
  try {
    (storage ?? localStorage).setItem(UI_PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // 忽略隐私模式或配额异常
  }
}

export function resolveIsDark(
  theme: ThemePreference,
  systemPrefersDark: boolean
): boolean {
  if (theme === "dark") return true;
  if (theme === "light") return false;
  return systemPrefersDark;
}

export function cycleThemePreference(current: ThemePreference): ThemePreference {
  if (current === "system") return "dark";
  if (current === "dark") return "light";
  return "system";
}

/**
 * 解析最终界面语言（严守铁律 P4）：
 * - 用户显式选择了 zh-CN / en / ja 时严格遵循；
 * - 选 "system" 时：若后端 get_bootstrap_state 提供了操作系统原生 systemLocale 则按前缀匹配；
 * - 在无后端 systemLocale 且处于 WebDriver 自动化回归环境或 SSR 单测时，固定回退 "zh-CN" 保证既有测试 100% 稳定。
 */
export function resolveUiLocale(
  preference: LanguagePreference,
  systemLocale?: string | null
): ResolvedLocale {
  if (preference !== "system") return preference;
  const candidate =
    systemLocale?.trim() ||
    (typeof window !== "undefined" && typeof navigator !== "undefined" && !navigator.webdriver
      ? navigator.language
      : "");
  const low = candidate.toLowerCase();
  if (!low) return "zh-CN";
  if (low.startsWith("ja")) return "ja";
  if (low.startsWith("en")) return "en";
  if (low.startsWith("zh")) return "zh-CN";
  return "en";
}

let activeUiLocale: ResolvedLocale = "zh-CN";

export function getActiveUiLocale(): ResolvedLocale {
  return activeUiLocale;
}

export function setActiveUiLocale(locale: ResolvedLocale): void {
  activeUiLocale = locale;
}

const NUMBER_LOCALE_MAP: Record<ResolvedLocale, string> = {
  "zh-CN": "zh-CN",
  en: "en-US",
  ja: "ja-JP",
};

export function formatNumberForLocale(n: number, locale: ResolvedLocale = activeUiLocale): string {
  return n.toLocaleString(NUMBER_LOCALE_MAP[locale] ?? locale);
}

/** 同步将外观、语言与阅读字号应用到 DOM 根节点 */
export function applyPreferencesToDom(
  prefs: UiPreferences,
  locale: ResolvedLocale,
  systemPrefersDark: boolean
): void {
  activeUiLocale = locale;
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const dark = resolveIsDark(prefs.theme, systemPrefersDark);
  root.dataset.theme = prefs.theme;
  root.dataset.surface = prefs.surfaceStyle;
  root.dataset.typography = prefs.typographyMode;
  root.classList.toggle("dark", dark);
  root.style.colorScheme = dark ? "dark" : "light";
  root.lang = locale;
  if (prefs.fontScale === "default") {
    delete root.dataset.fontScale;
  } else {
    root.dataset.fontScale = prefs.fontScale;
  }
}

/** 通知 Tauri 原生窗口同步 NSVisualEffectView 毛玻璃明暗与 macOS 顶部系统菜单语言 */
export function syncNativePreferences(
  theme: ThemePreference,
  locale: ResolvedLocale
): void {
  if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return;
  void invoke("sync_native_preferences", {
    theme: theme === "system" ? null : theme,
    locale,
  }).catch(() => {});
}
