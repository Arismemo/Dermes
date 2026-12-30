import { useCallback, useState } from "react";
import type { InspectorEntry } from "../components/AgentInspectorModal";
import type { SettingsTab } from "../components/SettingsModal";
import type { StudioOrigin } from "../lib/providerStudio";

export interface ProviderStudioSession {
  botId: string;
  origin: StudioOrigin;
  returnInspector?: InspectorEntry;
  returnSettingsTab?: SettingsTab;
}

interface RelayArgs {
  activeBotId: string;
  setPaletteOpen: (open: boolean) => void;
  openPalette: (query?: string, mode?: "root" | "compute") => void;
  setSettingsOpen: (open: boolean) => void;
  setSettingsTab: (tab: SettingsTab) => void;
  setInspector: (entry: InspectorEntry | null) => void;
  setSidebarPeekOpen: (open: boolean) => void;
  focusComposer: () => void;
}

/**
 * Coordinates single-layer modal transitions between CommandPalette (⌘M / ⌘K),
 * AgentInspectorModal (⌘I), SettingsModal (⌘,), and ProviderStudioModal (/providers)
 * so at most one <dialog open> exists at any moment.
 */
export function useProviderStudioRelay({
  activeBotId,
  setPaletteOpen,
  openPalette,
  setSettingsOpen,
  setSettingsTab,
  setInspector,
  setSidebarPeekOpen,
  focusComposer,
}: RelayArgs) {
  const [providerStudio, setProviderStudio] = useState<ProviderStudioSession | null>(null);

  const closeOtherSurfaces = useCallback(() => {
    setPaletteOpen(false);
    setSettingsOpen(false);
    setInspector(null);
    setSidebarPeekOpen(false);
  }, [setPaletteOpen, setSettingsOpen, setInspector, setSidebarPeekOpen]);

  const openFromPalette = useCallback(
    (origin: "direct" | "compute" = "direct") => {
      closeOtherSurfaces();
      setProviderStudio({ botId: activeBotId, origin });
    },
    [activeBotId, closeOtherSurfaces]
  );

  const openProvidersDirect = useCallback(() => {
    openFromPalette("direct");
  }, [openFromPalette]);

  const openProvidersFromInspector = useCallback(
    (botId: string, tab: InspectorEntry["tab"] = "identity") => {
      closeOtherSurfaces();
      setProviderStudio({
        botId,
        origin: "inspector",
        returnInspector: { tab, botId },
      });
    },
    [closeOtherSurfaces]
  );

  const openProvidersFromSettings = useCallback(
    (tab: SettingsTab = "nodes") => {
      closeOtherSurfaces();
      setProviderStudio({
        botId: activeBotId,
        origin: "settings",
        returnSettingsTab: tab,
      });
    },
    [activeBotId, closeOtherSurfaces]
  );

  const dismissProviders = useCallback(() => {
    setProviderStudio(null);
    focusComposer();
  }, [focusComposer]);

  const returnToOrigin = useCallback(() => {
    if (!providerStudio) return;
    const current = providerStudio;
    setProviderStudio(null);
    if (current.origin === "compute") {
      openPalette("", "compute");
    } else if (current.origin === "inspector") {
      setInspector(current.returnInspector ?? { tab: "identity", botId: current.botId });
    } else if (current.origin === "settings") {
      setSettingsTab(current.returnSettingsTab ?? "nodes");
      setSettingsOpen(true);
    } else {
      focusComposer();
    }
  }, [providerStudio, openPalette, setInspector, setSettingsTab, setSettingsOpen, focusComposer]);

  const escapeFromStageA = useCallback(() => {
    if (!providerStudio) return;
    if (providerStudio.origin === "inspector" || providerStudio.origin === "settings") {
      returnToOrigin();
    } else {
      dismissProviders();
    }
  }, [providerStudio, returnToOrigin, dismissProviders]);

  return {
    providerStudio,
    openFromPalette,
    openProvidersDirect,
    openProvidersFromInspector,
    openProvidersFromSettings,
    returnToOrigin,
    escapeFromStageA,
    dismissProviders,
  };
}
