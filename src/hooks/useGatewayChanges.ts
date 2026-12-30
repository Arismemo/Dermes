import { invalidateJobs } from "./useJobStores";
import { useEffect, useReducer, useRef } from "react";
import { listen } from "@tauri-apps/api/event";
import { subscribeNativeEvent } from "./menuAction";
import { scopeKey } from "../lib/sessionHistory";
import { useLatest } from "./shared";

interface Change {
  profileId: string;
  botId: string;
  generation: number;
  cron: boolean;
  sessions: boolean;
}

// Session-less events invalidate a scope, never carry transcript or job data.
export function useGatewayChanges(profile: string, bot: string, enabled: boolean, busy: boolean,
  refresh: () => boolean) {
  const [revision, bump] = useReducer(n => n + 1, 0);
  const current = useLatest({ profile, bot, enabled, busy, refresh });
  const dirty = useRef(new Set<string>());
  const generations = useRef(new Map<string, number>());
  const scope = scopeKey(profile, bot, "");
  useEffect(() => {
    const mark = () => {
      const active = current.current;
      if (!active.enabled) return;
      dirty.current.add(scopeKey(active.profile, active.bot, ""));
      bump();
    };
    const stop = subscribeNativeEvent<Change>(handler => listen("gateway-changed", handler), event => {
      if (!event?.cron && !event?.sessions) return;
      const key = scopeKey(event.profileId, event.botId, "");
      if (event.generation < (generations.current.get(key) ?? 0)) return;
      generations.current.set(key, event.generation);
      dirty.current.add(key);
      const active = current.current;
      if (active.enabled && key === scopeKey(active.profile, active.bot, "")) bump();
    });
    const timer = window.setInterval(mark, 120000);
    window.addEventListener("focus", mark);
    return () => { stop(); window.clearInterval(timer); window.removeEventListener("focus", mark); };
  }, []);
  const previous = useRef({ enabled, scope });
  useEffect(() => {
    if (enabled && !previous.current.enabled && previous.current.scope === scope) dirty.current.add(scope);
    previous.current = { enabled, scope };
  }, [enabled, scope]);
  const [synced, syncedOnce] = useReducer(n => n + 1, 0);
  useEffect(() => {
    if (!enabled || busy || !dirty.current.has(scope)) return;
    // A model change or admission may hold only a ref, with no render when it releases.
    const timer = window.setTimeout(() => {
      if (!current.current.refresh()) { bump(); return; }
      invalidateJobs(profile, bot);
      dirty.current.delete(scope);
      syncedOnce();
    }, 200);
    return () => window.clearTimeout(timer);
  }, [revision, enabled, scope, busy]);
  return synced;
}
