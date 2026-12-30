import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build, createServer, resolveConfig } from "vite";
import { isAppKey, SIGNAL_KEY, STATE_KEY, UI_PREFS_KEY } from "./runtime/keys.ts";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (name) => fs.readFileSync(path.join(root, name), "utf8");
const pkg = JSON.parse(read("package.json"));

function walk(directory) {
  return fs.readdirSync(path.join(root, directory), { withFileTypes: true }).flatMap((entry) => {
    const name = `${directory}/${entry.name}`;
    return entry.isDirectory() ? walk(name) : [name];
  });
}

/** Strings that exist only in the demo. A production bundle must not contain any of them */
const DEMO_MARKERS = ["dermes-demo", "dermes_demo", "/__demo/", "/demo/shim.ts", "DemoBackend", "Trailhead"];

const PAGE_SIDE = ["demo/shim.ts", ...walk("demo/runtime").filter((name) => name.endsWith(".ts"))];
const NODE_SIDE = ["demo/devServer.ts", "demo/vite.config.ts"];

function importsOf(name) {
  const source = read(name);
  const specifiers = [
    ...source.matchAll(/\bfrom\s+["']([^"']+)["']/g),
    ...source.matchAll(/\bimport\s+["']([^"']+)["']/g),
    ...source.matchAll(/\bimport\s*\(\s*["']([^"']+)["']/g),
  ].map((match) => match[1]);
  return { source, specifiers };
}

// Each server and the build get a folder of their own, so that a test never shares a dependency
// cache with a dev server that is already running. Vite writes into its cache for a moment after
// it has closed, so the folder goes when the process ends and not before.
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "dermes-isolation-"));
process.on("exit", () => fs.rmSync(scratch, { recursive: true, force: true }));
let opened = 0;

async function startServer(options) {
  const server = await createServer({ root, logLevel: "silent", cacheDir: path.join(scratch, String(opened++)), ...options });
  await server.listen();
  const base = server.resolvedUrls.local[0].replace(/\/$/, "");
  const get = async (url, accept = "*/*") => {
    const response = await fetch(base + url, { headers: { accept } });
    return { status: response.status, type: response.headers.get("content-type") ?? "", cache: response.headers.get("cache-control"), body: await response.text() };
  };
  return { server, get, close: () => server.close() };
}

test("a production build contains nothing of the demo", async () => {
  const outDir = path.join(scratch, "build");
  try {
    await build({ root, logLevel: "silent", build: { outDir, emptyOutDir: true } });
    const produced = fs.readdirSync(outDir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name));
    assert.ok(produced.some((file) => file.endsWith("index.html")), "the build produced the app");
    assert.ok(produced.length >= 4, `the build produced ${produced.length} files`);
    const leaked = [];
    for (const file of produced) {
      const text = fs.readFileSync(file, "utf8");
      for (const marker of DEMO_MARKERS) if (text.includes(marker)) leaked.push(`${marker} in ${path.basename(file)}`);
    }
    assert.deepEqual(leaked, [], "the demo is a dev-server mode and stays out of what ships");
    const html = fs.readFileSync(path.join(outDir, "index.html"), "utf8");
    assert.doesNotMatch(html, /<script[^>]+src="\/(demo|__demo)/);
    assert.match(html, /<script[^>]+type="module"[^>]+src="\/assets\//, "the entry is a bundled asset");
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});

test("a build through the demo configuration is refused", async () => {
  await assert.rejects(
    build({ root, configFile: path.join(root, "demo/vite.config.ts"), logLevel: "silent", build: { write: false } }),
    /dev server mode/,
    "nobody can produce a bundle that carries the demo by mistake",
  );
});

test("the app does not depend on the demo", () => {
  const app = ["vite.config.ts", "index.html", "tsconfig.json", "package.json", ...walk("src")];
  for (const name of app.filter((file) => /\.(ts|tsx|css|html|json)$/.test(file) && !file.endsWith(".test.mjs"))) {
    const source = read(name);
    assert.equal(/from\s+["'][^"']*demo\//.test(source) || /import\(\s*["'][^"']*demo\//.test(source), false, `${name} imports the demo`);
    for (const marker of DEMO_MARKERS) assert.equal(source.includes(marker), false, `${name} mentions ${marker}`);
  }
  // Tailwind only scans the app, so a class name used by the demo cannot change what ships
  const stylesheet = read("src/index.css");
  assert.match(stylesheet, /@import\s+"tailwindcss"\s+source\(none\)/);
  assert.deepEqual(stylesheet.match(/@source\s+[^;]+/g)?.map((line) => line.trim()), ['@source "../src"', '@source "../index.html"']);
  // The production entry point stays what it was
  assert.match(read("index.html"), /<script type="module" src="\/src\/main\.tsx"><\/script>/);
  assert.equal(read("src-tauri/tauri.conf.json").includes("demo"), false);
});

test("the package scripts keep the demo apart from the normal commands", () => {
  const { scripts } = pkg;
  // The lock it bypasses is Vite's rule of one dev server per project. The demo has a port and
  // a dependency cache of its own, so it is meant to run next to `npm run tauri dev`
  assert.equal(scripts.demo, "vite --config demo/vite.config.ts --bypass-lock");
  for (const name of ["dev", "build", "preview", "tauri", "test:browser"]) {
    assert.equal(scripts[name].includes("demo"), false, `npm run ${name} must not involve the demo`);
  }
  assert.equal(scripts.build, "tsc && vite build", "the bundle that ships is built without any extra configuration");
  assert.equal(scripts.dev, "vite");
  assert.deepEqual(scripts.test.match(/"[^"]+"/g), ['"src/lib/*.test.mjs"', '"demo/*.test.mjs"'], "one command runs the app's tests and the demo's");
  assert.equal(scripts.check, "tsc --noEmit && npm test", "the shortest path a contributor can take before opening a pull request");
  // The demo is type-checked with the app, so a change in the app that breaks it fails `tsc`
  const tsconfig = JSON.parse(read("tsconfig.json"));
  assert.ok(tsconfig.include.includes("demo"));
  assert.deepEqual(tsconfig.exclude, ["demo/vite.config.ts"], "only the demo's Vite configuration runs outside the page");
});

test("everything the demo writes is a key that its own reset removes", () => {
  for (const key of [STATE_KEY, SIGNAL_KEY, UI_PREFS_KEY]) {
    assert.ok(isAppKey(key), key);
  }
});

test("the page side of the demo reaches nothing outside the browser tab", () => {
  const known = new Set(Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }));
  const forbidden = [/\bfetch\s*\(/, /\bXMLHttpRequest\b/, /\bWebSocket\b/, /\bEventSource\b/, /\bsendBeacon\b/, /\bwindow\.open\s*\(/,
    /\bnavigator\.clipboard\b/, /\bdocument\.cookie\b/, /\beval\s*\(/, /\bnew Function\b/];
  for (const name of PAGE_SIDE) {
    const { source, specifiers } = importsOf(name);
    for (const pattern of forbidden) assert.equal(pattern.test(source), false, `${name} uses ${pattern}`);
    assert.deepEqual(specifiers.filter((specifier) => specifier.startsWith("node:") || specifier.startsWith("/") || specifier.includes("/devServer")),
      [], `${name} imports something that does not belong in a page`);
    for (const specifier of specifiers) {
      if (specifier.startsWith(".")) {
        assert.ok(fs.existsSync(path.join(root, path.dirname(name), specifier)), `${name} imports ${specifier}, which is missing`);
      } else {
        assert.ok(known.has(specifier), `${name} imports ${specifier}, which is not a dependency of the project`);
      }
    }
  }
});

test("the server side of the demo only reads and serves", () => {
  const forbidden = [/\bfetch\s*\(/, /\bwriteFile/, /\brm(?:Sync)?\s*\(/, /\bunlink/, /\bexec(?:Sync)?\s*\(/, /\bspawn(?:Sync)?\s*\(/,
    /\bchild_process\b/, /\bcreateConnection\b/, /\brequest\s*\(/];
  for (const name of NODE_SIDE) {
    const { source, specifiers } = importsOf(name);
    for (const pattern of forbidden) assert.equal(pattern.test(source), false, `${name} uses ${pattern}`);
    for (const specifier of specifiers) {
      // Node builtins, Vite, the app's own configuration, which the demo server builds on,
      // and the demo's other server-side file. Nothing from the page side.
      const target = specifier.startsWith(".") ? path.relative(root, path.resolve(root, path.dirname(name), specifier)) : "";
      const allowed = specifier === "vite" || specifier.startsWith("node:") || target === "vite.config.ts" || NODE_SIDE.includes(target);
      assert.ok(allowed, `${name} imports ${specifier}`);
    }
  }
});

test("npm run dev serves the app as before, without the demo", async () => {
  const running = await startServer({ server: { port: 0, strictPort: true } });
  try {
    const status = await running.get("/__demo/status", "application/json");
    assert.equal(status.status, 404, "the demo's endpoints do not exist in normal development");
    const html = (await running.get("/")).body;
    assert.equal(html.includes("/demo/"), false, "the shim is not loaded");
    assert.match(html, /<script type="module" src="\/src\/main\.tsx"><\/script>/);
    assert.equal(running.server.config.define?.__DERMES_APP_VERSION__, undefined, "the demo's version constant is not defined");
  } finally {
    await running.close();
  }
});

test("npm run demo serves the same app with the demo in front of it", async () => {
  const configFile = path.join(root, "demo/vite.config.ts");
  const resolved = await resolveConfig({ root, configFile, logLevel: "silent" }, "serve");
  const plain = await resolveConfig({ root, logLevel: "silent" }, "serve");
  // Everything the app's own configuration does still happens: same plugins, same limits on files
  const own = new Set(resolved.plugins.map((plugin) => plugin.name));
  for (const name of plain.plugins.map((plugin) => plugin.name)) assert.ok(own.has(name), `the demo server lost the ${name} plugin`);
  assert.ok(own.has("dermes-demo"), "and the demo plugin is there");
  assert.deepEqual(resolved.server.fs, plain.server.fs, "files outside the project stay off limits");
  assert.equal(resolved.server.host, "127.0.0.1", "the demo can be reached from this machine only");
  assert.equal(resolved.server.proxy, undefined, "and forwards nothing anywhere");
  assert.ok(resolved.cacheDir.endsWith("/.vite-demo"), "it keeps its dependency cache apart from `npm run dev`");
  assert.equal(resolved.define.__DERMES_APP_VERSION__, JSON.stringify(pkg.version));
  assert.equal(plain.define, undefined);

  const running = await startServer({ configFile, server: { port: 0, strictPort: true } });
  try {
    const status = await running.get("/__demo/status", "application/json");
    assert.deepEqual([status.status, status.cache, JSON.parse(status.body)], [200, "no-store", { demo: true, version: pkg.version }]);
    const html = (await running.get("/")).body;
    const shim = html.indexOf('src="/demo/shim.ts"');
    assert.ok(shim > 0 && shim < html.indexOf('src="/src/main.tsx"'), "the shim is loaded before the app's entry");
    assert.match(html, /<script type="module" src="\/src\/main\.tsx"><\/script>/, "the app itself is the one from src/");
    for (const module of ["/demo/shim.ts", "/demo/runtime/reset-page.ts", "/demo/runtime/control-page.ts"]) {
      const served = await running.get(module, "text/javascript");
      assert.deepEqual([served.status, served.type], [200, "text/javascript"], module);
      assert.equal(served.body.includes("__vite__cjsImport"), false, `${module} is served without a Node builtin`);
    }
    for (const page of ["/__demo/reset", "/__demo/control"]) {
      const served = await running.get(page, "text/html");
      assert.deepEqual([served.status, served.cache], [200, "no-store"], page);
      assert.match(served.body, /<meta name="robots" content="noindex"\s*\/?>/, `${page} stays out of search engines`);
    }
    assert.equal((await running.get("/@fs/etc/hosts")).status, 403, "a file outside the project is not served");
    assert.equal(running.server.config.server.port > 0, true);
  } finally {
    await running.close();
  }
});
