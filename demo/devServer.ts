/**
 * The Vite plugin behind `npm run demo`. It loads the demo shim ahead of the app and serves
 * the two small pages the demo needs. It only exists for the dev server: nothing it does is
 * part of a production build, and a build through the demo config is refused outright.
 */
import type { Connect, Plugin, ViteDevServer } from "vite";

export const SHIM_PATH = "/demo/shim.ts";
export const RESET_PATH = "/__demo/reset";
export const CONTROL_PATH = "/__demo/control";
export const STATUS_PATH = "/__demo/status";

export interface DemoPluginOptions {
  /** Version of the app being demonstrated */
  version: string;
}

interface Answer {
  statusCode: number;
  setHeader(name: string, value: string): void;
  end(body: string): void;
}

const page = (title: string, main: string, script: string): string => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex" />
    <link rel="icon" href="data:," />
    <title>${title}</title>
    <style>
      body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #f4f4f5; color: #27272a;
        font: 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
      main { width: min(30rem, calc(100vw - 2rem)); padding: 1.5rem; border-radius: 16px; background: #fff;
        box-shadow: 0 18px 40px -18px rgba(0, 0, 0, .35); }
      h1 { margin: 0 0 .25rem; font-size: 16px; }
      p { margin: .5rem 0 1rem; color: #52525b; }
      ul { margin: 0; padding: 0; list-style: none; display: grid; gap: .5rem; }
      button, a { font: inherit; color: inherit; }
      button { width: 100%; text-align: left; padding: .6rem .75rem; border: 1px solid rgba(0, 0, 0, .14);
        border-radius: 10px; background: #fff; cursor: pointer; }
      button:hover { background: rgba(0, 0, 0, .04); }
      small { display: block; color: #71717a; }
      nav { display: flex; gap: 1rem; margin-top: 1rem; }
    </style>
  </head>
  <body>
    <main>${main}</main>
    <script type="module" src="${script}"></script>
  </body>
</html>
`;

function serve(options: DemoPluginOptions): Plugin {
  return {
    name: "dermes-demo",
    apply: "serve",
    enforce: "pre",
    config() {
      return { define: { __DERMES_APP_VERSION__: JSON.stringify(options.version) } };
    },
    // A module tag in the head runs before the app's entry in the body
    transformIndexHtml() {
      return [
        { tag: "script", attrs: { type: "module", src: SHIM_PATH }, injectTo: "head-prepend" },
        // A plain browser asks for an icon; without one every load logs a 404
        { tag: "link", attrs: { rel: "icon", href: "/src-tauri/icons/32x32.png" }, injectTo: "head" },
      ];
    },
    configureServer(server: ViteDevServer) {
      const answer = (response: Answer, type: string, body: string) => {
        response.statusCode = 200;
        response.setHeader("Content-Type", type);
        response.setHeader("Cache-Control", "no-store");
        response.end(body);
      };
      const handle: Connect.NextHandleFunction = (request, response, next) => {
        const path = ((request as { url?: string }).url ?? "").split("?")[0];
        if (path === STATUS_PATH) answer(response, "application/json", JSON.stringify({ demo: true, version: options.version }));
        else if (path === RESET_PATH) {
          answer(response, "text/html; charset=utf-8", page("Dermes demo · reset", `
            <h1>Dermes demo</h1>
            <p data-status>Clearing the demo data…</p>
            <nav><a href="/">Back to the app</a></nav>`, "/demo/runtime/reset-page.ts"));
        } else if (path === CONTROL_PATH) {
          answer(response, "text/html; charset=utf-8", page("Dermes demo · control panel", `
            <h1>Dermes demo · control panel</h1>
            <p>Each button makes something happen in the app tab, the way the native runtime would. Keep this tab next to it.</p>
            <ul data-signals></ul>
            <p data-status role="status">Nothing sent yet.</p>
            <nav><a href="/" target="_blank" rel="noopener">Open the app</a><a href="${RESET_PATH}">Reset demo data</a></nav>`,
            "/demo/runtime/control-page.ts"));
        } else next();
      };
      server.middlewares.use(handle);
    },
  };
}

function refuseBuild(): Plugin {
  return {
    name: "dermes-demo-build-guard",
    apply: "build",
    buildStart() {
      this.error("The demo is a dev server mode. Run `npm run demo`; production bundles come from `npm run build`.");
    },
  };
}

export function demoDevServer(options: DemoPluginOptions): Plugin[] {
  return [serve(options), refuseBuild()];
}
