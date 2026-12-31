/**
 * Runs on a page of its own, with none of the app's code loaded. The app writes its
 * conversations back to storage when it is hidden, so clearing has to happen somewhere the
 * app is not running.
 */
import { clearAppStorage } from "./keys.ts";

const status = document.querySelector<HTMLElement>("[data-status]")!;
try {
  await clearAppStorage(localStorage, sessionStorage, () => indexedDB.databases());
  status.textContent = "Demo data cleared. Going back to the app.";
  location.replace("/");
} catch (error) {
  status.textContent = `The demo data could not be cleared: ${String(error)}. Open ${location.origin} in a private window instead.`;
}
