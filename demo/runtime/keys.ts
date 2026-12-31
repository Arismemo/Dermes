/**
 * Storage keys and the rules that keep the demo's data apart from everything else.
 * This module is deliberately small: the reset page loads it on its own.
 */

/** The demo's own state */
export const STATE_KEY = "dermes_demo_v1";
/** Control panel signals travel through localStorage so a second tab can send them */
export const SIGNAL_KEY = "dermes_demo_signal_v1";
/** Every key the app has ever written starts with one of these */
export const APP_KEY_PREFIXES = ["dermes_", "hermes_lite_"];
/** The app's preferences key. The demo seeds it so the interface opens in English */
export const UI_PREFS_KEY = "dermes_ui_prefs_v1";

export function isAppKey(key: string): boolean {
  return APP_KEY_PREFIXES.some(prefix => key.startsWith(prefix));
}

export type KeyValueStorage = Pick<Storage, "length" | "key" | "removeItem">;

/**
 * Removes everything the app and the demo wrote on this origin. Keys that belong to
 * neither are left alone. Call it from a page that does not run the app: the app writes
 * its conversations back to localStorage when it is hidden, which would undo the reset.
 */
export async function clearAppStorage(local: KeyValueStorage, session: KeyValueStorage,
  databases?: () => Promise<{ name?: string }[]>): Promise<void> {
  for (const storage of [local, session]) {
    const keys: string[] = [];
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index);
      if (key && isAppKey(key)) keys.push(key);
    }
    keys.forEach(key => storage.removeItem(key));
  }
  // The app keeps everything in localStorage today. This covers a later move to IndexedDB.
  if (databases) {
    for (const { name } of await databases()) {
      if (name && name.startsWith("dermes")) {
        await new Promise<void>(resolve => {
          const request = indexedDB.deleteDatabase(name);
          for (const type of ["blocked", "error", "success"]) request.addEventListener(type, () => resolve());
        });
      }
    }
  }
}
