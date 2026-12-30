import { defineConfig, mergeConfig, type UserConfig } from "vite";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import base from "../vite.config.ts";
import { demoDevServer } from "./devServer.ts";

// Same app, same modules, same hot reload as `npm run dev`. The demo adds a stand-in for
// the Rust backend and takes over nothing else, which is why it starts from the usual config.
const { version } = JSON.parse(readFileSync(fileURLToPath(new URL("../package.json", import.meta.url)), "utf8"));

// The usual hot-reload settings point at the Tauri dev server's own port. The demo server
// uses its own address for hot reload, so those settings are left out.
const { server, ...everythingElse } = base as UserConfig;
const { hmr: _tauriHotReload, ...serverSettings } = server ?? {};

export default defineConfig({
  ...mergeConfig(everythingElse, {
    plugins: demoDevServer({ version }),
    // Apart from `.vite`, which `npm run dev` owns, so the two do not re-bundle each other's dependencies
    cacheDir: "node_modules/.vite-demo",
  }),
  // Not 1420 or 1421, which `npm run dev` owns. Its own port is its own origin, so the demo
  // can only ever see data it created. A busy port moves to the next one. The package script
  // passes --bypass-lock, because Vite otherwise allows one dev server per project.
  server: { ...serverSettings, host: "127.0.0.1", port: 1430, strictPort: false },
});
