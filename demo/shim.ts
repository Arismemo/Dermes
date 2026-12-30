/**
 * Stand-in for the Tauri runtime, loaded as a module before the app. By the time the app
 * first calls a command, `window.__TAURI_INTERNALS__` answers from the demo backend.
 */
import { mountBadge } from "./runtime/badge.ts";
import { DemoBackend, SIGNALS, type Signal } from "./runtime/backend.ts";
import { SIGNAL_KEY, UI_PREFS_KEY } from "./runtime/keys.ts";
import { scaledPace } from "./runtime/turns.ts";

/** Replaced with the app version at build time by the demo config */
declare const __DERMES_APP_VERSION__: string;

export const RESET_PATH = "/__demo/reset";

/** What the shim needs from the page. The test can pass a stand-in */
export interface DemoHost {
  __TAURI_INTERNALS__?: unknown;
  __TAURI_EVENT_PLUGIN_INTERNALS__?: unknown;
  location: { search: string; replace(url: string): void; assign(url: string): void };
  localStorage: Storage;
  dispatchEvent(event: Event): boolean;
  addEventListener(type: string, listener: (event: StorageEvent) => void): void;
}

export function main(host: DemoHost = window as unknown as DemoHost): void {
  if (host.__TAURI_INTERNALS__) {
    throw new Error("Dermes demo: this page already has a Tauri runtime. The demo never replaces one.");
  }
  if (new URLSearchParams(host.location.search).get("demo") === "reset") {
    host.location.replace(RESET_PATH);
    return;
  }
  // Open in English whatever the browser language is. Later changes are the user's.
  if (host.localStorage.getItem(UI_PREFS_KEY) === null) host.localStorage.setItem(UI_PREFS_KEY, JSON.stringify({ language: "en" }));

  const query = new URLSearchParams(host.location.search);
  const backend = new DemoBackend({
    storage: host.localStorage,
    version: typeof __DERMES_APP_VERSION__ === "string" ? __DERMES_APP_VERSION__ : "0.0.0",
    // `?pace=0.1` makes the scripted agents answer ten times faster, which the browser suite uses
    pace: query.has("pace") ? scaledPace(Number(query.get("pace"))) : undefined,
    onReturn: () => host.dispatchEvent(new Event("focus")),
  });
  const callbacks = new Map<number, { callback: (raw: unknown) => void; once: boolean }>();
  host.__TAURI_INTERNALS__ = {
    invoke: (cmd: string, args?: unknown) => backend.invoke(cmd, args),
    transformCallback: (callback: (raw: unknown) => void, once = false) => {
      const id = backend.transformCallback(raw => {
        if (once && callbacks.delete(id)) backend.unregisterCallback(id);
        callback(raw);
      });
      callbacks.set(id, { callback, once });
      return id;
    },
    unregisterCallback: (id: number) => {
      callbacks.delete(id);
      backend.unregisterCallback(id);
    },
  };
  // The event API of Tauri calls this when a listener is removed
  host.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: (event: string, id: number) => backend.unlisten(event, id) };

  const push = (kind: Signal) => {
    if (SIGNALS.some(signal => signal.kind === kind)) backend.push(kind);
  };
  // The control panel runs in another tab and signals through localStorage
  host.addEventListener("storage", (event: StorageEvent) => {
    if (event.key !== SIGNAL_KEY || !event.newValue) return;
    try {
      push((JSON.parse(event.newValue) as { kind?: Signal }).kind as Signal);
    } catch {
      // A signal nobody can read is ignored
    }
  });
  // A small handle for the control panel, tests and anyone debugging in the console
  (host as unknown as { dermesDemo?: unknown }).dermesDemo = Object.freeze({
    commands: DemoBackend.handled(),
    push,
    reset: () => host.location.assign(RESET_PATH),
    /** Small enough to read in a test: counts and the latest simulated events */
    snapshot: () => {
      const state = backend.snapshot();
      return {
        health: state.health, agents: state.bots.length, sessions: state.sessions.length,
        shards: Object.keys(state.shards).length, notices: state.notices, actions: state.actions,
        log: backend.log().map(entry => entry.cmd),
      };
    },
  });
  mountBadge(backend, { reset: () => host.location.assign(RESET_PATH), control: "/__demo/control" });
}

main();
