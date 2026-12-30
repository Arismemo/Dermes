/**
 * The control panel. It runs in a second tab and signals the app tab through localStorage,
 * which is how another process would reach the native app.
 */
import { SIGNALS } from "./backend.ts";
import { SIGNAL_KEY } from "./keys.ts";

const status = document.querySelector<HTMLElement>("[data-status]")!;
for (const signal of SIGNALS) {
  const item = document.createElement("li");
  const button = document.createElement("button");
  button.type = "button";
  button.append(signal.label);
  const hint = document.createElement("small");
  hint.append(signal.hint);
  button.append(hint);
  button.addEventListener("click", () => {
    localStorage.setItem(SIGNAL_KEY, JSON.stringify({ kind: signal.kind, at: Date.now() }));
    status.textContent = `Sent “${signal.label}”. Switch to the Dermes tab to see it.`;
  });
  item.append(button);
  document.querySelector("[data-signals]")?.append(item);
}
