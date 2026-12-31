/**
 * The "Demo" pill and the panel behind it. It sits in the corner the app keeps free for
 * the window controls, outside the React root, and covers what the demo adds on its own:
 * resetting, the control panel, things to try, and what it did instead of a native action.
 */
import type { DemoBackend } from "./backend.ts";
import type { DemoState } from "./store.ts";

const CONTROL = "/__demo/control";

/** Requests that show a scripted behaviour. The note says what to look at */
const HINTS: readonly { text: string; note: string }[] = [
  { text: "Run the search tests", note: "Asks before running a command" },
  { text: "Check the index, the offline cache and map loading in parallel", note: "Delegates to subagents" },
  { text: "Should night mode follow the system setting or get its own toggle?", note: "Asks a clarifying question" },
  { text: "/code-review @diff", note: "Uses a skill and reads the change" },
  { text: "How accurate is GPS on older phones? I need a report", note: "Points at a file below the answer" },
];

const STYLE = `
.dd{position:fixed;left:12px;top:10px;z-index:45;font:12px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#27272a;text-align:left}
.dd *{box-sizing:border-box}
.dd-pill{height:24px;padding:0 9px;border-radius:999px;border:1px solid rgba(0,0,0,.14);background:rgba(255,255,255,.88);color:inherit;font:inherit;font-size:11.5px;font-weight:500;cursor:pointer;display:inline-flex;align-items:center;gap:6px}
.dd-pill::before{content:"";width:6px;height:6px;border-radius:50%;background:#f59e0b}
.dd-pill:focus-visible{outline:2px solid #6366f1;outline-offset:2px}
.dd-panel{position:absolute;left:0;top:32px;width:312px;padding:14px;border-radius:14px;border:1px solid rgba(0,0,0,.1);background:#fff;box-shadow:0 18px 40px -18px rgba(0,0,0,.45)}
.dd-panel h3{margin:0;font-size:13px;font-weight:600}
.dd-panel h3 span{font-weight:400;color:#71717a;margin-left:6px}
.dd-panel p{margin:6px 0 0;color:#52525b}
.dd-panel h4{margin:14px 0 6px;font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.04em;color:#71717a}
.dd-row{display:flex;gap:8px;margin-top:12px}
.dd-button,.dd-link{border:1px solid rgba(0,0,0,.14);border-radius:8px;padding:5px 9px;background:transparent;color:inherit;font:inherit;cursor:pointer;text-decoration:none}
.dd-button:hover,.dd-link:hover{background:rgba(0,0,0,.05)}
.dd-button[data-warn="true"]{border-color:#b45309;color:#b45309}
.dd-hints{list-style:none;margin:0;padding:0;display:grid;gap:4px}
.dd-hints button{width:100%;text-align:left;border:0;border-radius:8px;padding:5px 7px;background:transparent;color:inherit;font:inherit;cursor:pointer}
.dd-hints button:hover{background:rgba(0,0,0,.05)}
.dd-hints button:disabled{opacity:.45;cursor:default}
.dd-hints small{display:block;color:#71717a}
.dd-log{list-style:none;margin:0;padding:0;display:grid;gap:4px;font-size:11.5px;color:#52525b}
.dd-log li{border-left:2px solid #d4d4d8;padding-left:8px;overflow-wrap:anywhere}
.dd-log li[data-urgent="true"]{border-left-color:#f59e0b}
.dd-empty{color:#a1a1aa}
.dd code{font:11px ui-monospace,SFMono-Regular,Menlo,monospace;background:rgba(0,0,0,.06);padding:1px 4px;border-radius:4px}
:root.dark .dd{color:#f4f4f5}
:root.dark .dd-pill{background:rgba(24,24,27,.88);border-color:rgba(255,255,255,.16)}
:root.dark .dd-panel{background:#18181b;border-color:rgba(255,255,255,.12)}
:root.dark .dd-panel p,:root.dark .dd-log{color:#a1a1aa}
:root.dark .dd-button:hover,:root.dark .dd-link:hover,:root.dark .dd-hints button:hover{background:rgba(255,255,255,.08)}
:root.dark .dd code{background:rgba(255,255,255,.1)}
`;

/** Puts text in the composer the way typing does, so the app sees an ordinary edit */
function draft(text: string): boolean {
  const composer = [...document.querySelectorAll<HTMLTextAreaElement>("main textarea")]
    .find(element => element.getClientRects().length > 0);
  if (!composer || composer.disabled || composer.readOnly) return false;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(composer, text);
  composer.dispatchEvent(new Event("input", { bubbles: true }));
  composer.focus();
  return true;
}

function list(element: HTMLElement, empty: string, rows: { title?: string; detail?: string; body?: string; urgent?: boolean }[]): void {
  element.replaceChildren(...(rows.length ? rows.map(row => {
    const item = document.createElement("li");
    if (row.urgent) item.dataset.urgent = "true";
    item.append([row.title, row.detail ?? row.body].filter(Boolean).join(" · "));
    return item;
  }) : [Object.assign(document.createElement("li"), { className: "dd-empty", textContent: empty })]));
}

export function mountBadge(backend: DemoBackend, links: { reset: () => void; control?: string }): void {
  if (typeof document === "undefined") return;
  document.head.insertAdjacentHTML("beforeend", `<style>${STYLE}</style>`);
  const root = document.createElement("div");
  root.className = "dd";
  root.lang = "en";
  root.innerHTML = `
    <button type="button" class="dd-pill" aria-expanded="false" aria-controls="dd-panel" title="Dermes demo: simulated workspace">Demo</button>
    <section class="dd-panel" id="dd-panel" hidden aria-label="About this demo">
      <h3>Dermes demo <span>simulated workspace</span></h3>
      <p>Agents, sessions and settings live only in this browser. Nothing is sent to a model, and nothing is written outside this page.</p>
      <div class="dd-row">
        <button type="button" class="dd-button" data-act="reset">Reset demo data</button>
        <a class="dd-link" data-act="control" href="${links.control ?? CONTROL}" target="_blank" rel="noopener">Control panel</a>
      </div>
      <h4>Try asking</h4>
      <ul class="dd-hints">${HINTS.map((hint, index) =>
        `<li><button type="button" data-hint="${index}">${hint.text}<small>${hint.note}</small></button></li>`).join("")}</ul>
      <p>Type <code>/group</code> to start a roundtable, and <code>/cwd /Projects/trailhead</code> before an <code>@</code> mention.</p>
      <h4>Instead of a native action</h4>
      <ul class="dd-log" data-log="actions"></ul>
      <h4>System notifications</h4>
      <ul class="dd-log" data-log="notices"></ul>
    </section>`;
  document.body.append(root);

  const pill = root.querySelector<HTMLElement>(".dd-pill")!;
  const panel = root.querySelector<HTMLElement>(".dd-panel")!;
  const reset = root.querySelector<HTMLElement>('[data-act="reset"]')!;
  const close = () => {
    panel.hidden = true;
    pill.setAttribute("aria-expanded", "false");
  };
  const open = () => {
    reset.textContent = "Reset demo data";
    reset.dataset.warn = "false";
    panel.hidden = false;
    pill.setAttribute("aria-expanded", "true");
  };
  pill.addEventListener("click", () => (panel.hidden ? open() : close()));
  root.addEventListener("keydown", event => {
    if (event.key === "Escape" && !panel.hidden) { close(); pill.focus(); }
  });
  document.addEventListener("pointerdown", event => {
    if (!panel.hidden && event.target instanceof Node && !root.contains(event.target)) close();
  });
  // The app's dialogs cover the whole page. Nothing behind them can be reached.
  new MutationObserver(() => { if (document.querySelector("dialog[open]")) close(); })
    .observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["open"] });

  reset.addEventListener("click", () => {
    // Two clicks, so a stray one does not throw away a session's work
    if (reset.dataset.warn !== "true") {
      reset.dataset.warn = "true";
      reset.textContent = "Click again to confirm";
      return;
    }
    links.reset();
  });
  root.querySelector(".dd-hints")?.addEventListener("click", event => {
    const button = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-hint]") : null;
    if (!button) return;
    const hint = HINTS[Number(button.dataset.hint)];
    if (!hint || !draft(hint.text)) button.title = "Close any dialog first, then try again";
  });

  const render = (state: Readonly<DemoState>) => {
    list(root.querySelector('[data-log="actions"]')!, "Nothing yet. Export a conversation or open a link.", state.actions.slice(-3).reverse());
    list(root.querySelector('[data-log="notices"]')!, "None. Notifications are sent while this window is in the background.", state.notices.slice(-3).reverse());
  };
  render(backend.snapshot());
  backend.subscribe(render);
}
