import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { openThreadStorage } from "./hooks/useThreadStorage";
import { updates } from "./lib/updateCheck";
import "./index.css";

// Clear the ring before shortcuts, menu navigation or dialog dismissal move focus.
// WebKit's :focus-visible can also match autofocus and restored focus.
const root = document.documentElement;
window.addEventListener("keydown", event => {
  if (event.key === "Shift") return;
  root.toggleAttribute("data-keyboard-nav",
    event.key === "Tab" && !event.isComposing && !event.altKey && !event.ctrlKey && !event.metaKey);
}, true);
window.addEventListener("pointerdown", () => root.removeAttribute("data-keyboard-nav"), true);

void openThreadStorage().then(threadStore => ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App threadStore={threadStore} />
  </React.StrictMode>
));

// 用户打开了低频检查且满 7 天时才会联网。放在 React 之外，严格模式下也只执行一次
void updates.checkIfDue();
