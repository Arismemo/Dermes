import { useCallback, useState } from "react";
import type { InspectorEntry } from "../components/AgentInspectorModal";
import type { SettingsTab } from "../components/SettingsModal";
import type { StudioOrigin } from "../lib/providerStudio";

export interface UnifiedSettingsSession {
  tab: SettingsTab;
  botId: string;
  origin: StudioOrigin;
  returnInspector?: InspectorEntry;
}

interface RelayArgs {
  activeBotId: string;
  setPaletteOpen: (open: boolean) => void;
  openPalette: (query?: string, mode?: "root" | "compute") => void;
  setInspector: (entry: InspectorEntry | null) => void;
  setSidebarPeekOpen: (open: boolean) => void;
  focusComposer: () => void;
}

/**
 * Coordinates single-layer transitions into the unified SettingsModal (⌘,)
 * from CommandPalette (⌘M / ⌘K), AgentInspectorModal (⌘I) and slash commands (/providers, /settings)
 * so at most one <dialog open> exists at any moment.
 */
export function useProviderStudioRelay({
  activeBotId,
  setPaletteOpen,
  openPalette,
  setInspector,
  setSidebarPeekOpen,
  focusComposer,
}: RelayArgs) {
  const [settingsSession, setSettingsSession] = useState<UnifiedSettingsSession | null>(null);

  const closeOtherSurfaces = useCallback(() => {
    setPaletteOpen(false);
    setInspector(null);
    setSidebarPeekOpen(false);
  }, [setPaletteOpen, setInspector, setSidebarPeekOpen]);

  const openSettingsTab = useCallback(
    (tab: SettingsTab = "appearance") => {
      closeOtherSurfaces();
      setSettingsSession({
        tab,
        botId: activeBotId,
        origin: "direct",
      });
    },
    [activeBotId, closeOtherSurfaces]
  );

  const openFromPalette = useCallback(
    (origin: "direct" | "compute" = "direct") => {
      closeOtherSurfaces();
      setSettingsSession({
        tab: "providers",
        botId: activeBotId,
        origin,
      });
    },
    [activeBotId, closeOtherSurfaces]
  );

  const openProvidersDirect = useCallback(() => {
    openFromPalette("direct");
  }, [openFromPalette]);

  const openProvidersFromInspector = useCallback(
    (botId: string, tab: InspectorEntry["tab"] = "identity") => {
      closeOtherSurfaces();
      setSettingsSession({
        tab: "providers",
        botId,
        origin: "inspector",
        returnInspector: { tab, botId },
      });
    },
    [closeOtherSurfaces]
  );

  const closeSettings = useCallback(() => {
    setSettingsSession(null);
  }, []);

  const returnToOrigin = useCallback(() => {
    if (!settingsSession) return;
    const current = settingsSession;
    setSettingsSession(null);
    if (current.origin === "compute") {
      openPalette("", "compute");
    } else if (current.origin === "inspector") {
      setInspector(current.returnInspector ?? { tab: "identity", botId: current.botId });
    } else {
      focusComposer();
    }
  }, [settingsSession, openPalette, setInspector, focusComposer]);

  const escapeSettingsRoot = useCallback(() => {
    if (!settingsSession) return;
    if (settingsSession.origin === "inspector") {
      returnToOrigin();
    } else {
      setSettingsSession(null);
    }
  }, [settingsSession, returnToOrigin]);

  return {
    settingsSession,
    settingsOpen: Boolean(settingsSession),
    openSettingsTab,
    openFromPalette,
    openProvidersDirect,
    openProvidersFromInspector,
    closeSettings,
    returnToOrigin,
    escapeSettingsRoot,
  };
}
