import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { openThreadStorage } from "./hooks/useThreadStorage";
import { updates } from "./lib/updateCheck";
import "./index.css";

// WebKit can match :focus-visible on autofocus and pointer-focused text fields.
// Track explicit navigation in capture phase, including dialogs rendered via portals.
const navigationKeys = new Set(["Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"]);
const root = document.documentElement;
window.addEventListener("keydown", event => {
  if (event.isComposing || ["Shift", "Control", "Meta", "Alt"].includes(event.key)) return;
  const el = event.target;
  const editing = el instanceof HTMLTextAreaElement || (el instanceof HTMLElement && el.isContentEditable) ||
    (el instanceof HTMLInputElement && /^(text|search|email|password|number|url|tel)$/.test(el.type));
  root.toggleAttribute("data-keyboard-nav", navigationKeys.has(event.key) && (event.key === "Tab" || !editing));
}, true);
window.addEventListener("pointerdown", () => root.removeAttribute("data-keyboard-nav"), true);

void openThreadStorage().then(threadStore => ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App threadStore={threadStore} />
  </React.StrictMode>
));

// 用户打开了低频检查且满 7 天时才会联网。放在 React 之外，严格模式下也只执行一次
void updates.checkIfDue();
