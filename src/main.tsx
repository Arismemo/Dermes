import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { updates } from "./lib/updateCheck";
import "./index.css";

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);

// 用户打开了低频检查且满 7 天时才会联网。放在 React 之外，严格模式下也只执行一次
void updates.checkIfDue();
