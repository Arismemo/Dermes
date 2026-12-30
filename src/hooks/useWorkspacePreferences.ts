import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import {
  THEME_PRESETS,
  isThemePreset,
  applyPreferencesToDom,
  cycleThemePreference,
  loadUiPreferences,
  resolveIsDark,
  resolveUiLocale,
  saveUiPreferences,
  syncNativePreferences,
  type ThemeCommandMode,
  type UiPreferences,
} from "../lib/preferences";
import { translate, type TranslationKey } from "../lib/i18n";
import { defaultWidths, WIDTH_KEY, workspaceLayout, type WorkspaceNavAction } from "../lib/workspaceNav";

function storedWidths() {
  try {
    const widths = JSON.parse(localStorage.getItem(WIDTH_KEY) || "null");
    if (Object.keys(defaultWidths).every((key) => Number.isFinite(widths?.[key]))) {
      return widths as typeof defaultWidths;
    }
  } catch {
    /* 使用默认宽度 */
  }
  return defaultWidths;
}

export function useUiPreferencesState(systemLocale: string | null | undefined) {
  const [preferences, setPreferences] = useState(() => loadUiPreferences());
  const locale = resolveUiLocale(preferences.language, systemLocale);
  const i18n = useMemo(
    () => ({
      locale,
      t: (key: TranslationKey, vars?: Record<string, string | number>) => translate(locale, key, vars),
    }),
    [locale]
  );
  const updatePreferences = (patch: Partial<UiPreferences>) => {
    const next = { ...preferences, ...patch };
    saveUiPreferences(next);
    setPreferences(next);
  };
  const cycleTheme = (mode?: ThemeCommandMode) => {
    if (mode === undefined) return updatePreferences({ theme: cycleThemePreference(preferences.theme) });
    if (isThemePreset(mode)) return updatePreferences(THEME_PRESETS[mode]);
    if (mode === "serif" || mode === "sans") {
      return updatePreferences({ typographyMode: mode === "serif" ? "editorial" : "sans" });
    }
    // Legacy surface commands also set the reply typeface.
    if (mode === "warm" || mode === "neutral") {
      return updatePreferences({ surfaceStyle: mode, typographyMode: mode === "warm" ? "editorial" : "sans" });
    }
    updatePreferences({ theme: mode });
  };

  const [warmCode, setWarmCode] = useState(false);
  useLayoutEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      applyPreferencesToDom(preferences, locale, media.matches);
      setWarmCode(preferences.surfaceStyle === "warm" && !resolveIsDark(preferences.theme, media.matches));
    };
    apply();
    if (preferences.theme !== "system") return;
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [preferences, locale]);

  useEffect(() => syncNativePreferences(preferences.theme, locale), [preferences.theme, locale]);

  return { preferences, locale, i18n, updatePreferences, cycleTheme, warmCode };
}

export function useWorkspaceShellLayout({
  activeProfileId,
  hasL1,
  missingSpace,
  narrowPane,
  sidebarReachable,
  pinOverride,
  setPinOverride,
  setSidebarPeekOpen,
  navigate,
  selectDefaultSpace,
}: {
  activeProfileId: string;
  hasL1: boolean;
  missingSpace: boolean;
  narrowPane: "spaces" | "threads" | "chat";
  sidebarReachable: boolean;
  pinOverride: boolean | null;
  setPinOverride: (pin: boolean | null) => void;
  setSidebarPeekOpen: (open: boolean) => void;
  navigate: (action: WorkspaceNavAction) => void;
  selectDefaultSpace: () => void;
}) {
  const [widths, setWidths] = useState(storedWidths);
  const [viewport, setViewport] = useState(window.innerWidth);
  const layout = workspaceLayout(viewport, widths, hasL1);
  const { narrow } = layout;
  const showChat = !narrow || narrowPane === "chat" || (!hasL1 && missingSpace);
  const pinKey = "dermes_sidebar_pinned_v1:" + activeProfileId;
  const rememberedPin = useMemo(() => {
    if (!sidebarReachable) return false;
    try {
      return localStorage.getItem(pinKey) === "1";
    } catch {
      return false;
    }
  }, [pinKey, sidebarReachable]);
  const sidebarPinned = pinOverride ?? rememberedPin;

  const toggleSidebar = () => {
    setSidebarPeekOpen(false);
    if (narrow && missingSpace && !hasL1) {
      selectDefaultSpace();
      return;
    }
    if (narrow) navigate({ type: "NARROW_GO", pane: showChat ? "threads" : "chat" });
    else {
      setPinOverride(!sidebarPinned);
      if (sidebarReachable) {
        try {
          localStorage.setItem(pinKey, sidebarPinned ? "0" : "1");
        } catch {
          /* session only */
        }
      }
    }
  };

  useEffect(() => {
    if (narrow) setSidebarPeekOpen(false);
  }, [narrow, setSidebarPeekOpen]);

  useEffect(() => {
    const resize = () => setViewport(window.innerWidth);
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(WIDTH_KEY, JSON.stringify(widths));
    } catch {
      /* 只在本次窗口生效 */
    }
  }, [widths]);

  const resizeColumn = (key: keyof typeof widths, value: number) => {
    const next = workspaceLayout(viewport, { ...widths, [key]: value }, hasL1);
    setWidths((prev) => ({ ...prev, [key]: next[key] }));
  };

  return { layout, narrow, showChat, sidebarPinned, toggleSidebar, resizeColumn };
}
