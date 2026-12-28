"""Render the README tour from dist/ and simulated IPC in a disposable browser.

From the repository root, run npm run build, then python3 tests/showcase_browser.py.
Pass optional image stems to render a subset. Review output/playwright/shots before
copying the 2x JPEGs to assets/screenshots. No running app or account is used.
"""

from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
import sys
import re
from threading import Thread

from playwright.sync_api import sync_playwright
from workspace_browser import WORKSPACE, Quiet
from browser_support import open_browser
import os


class TourFrame(Quiet):
    # The synthetic macOS window embeds the app in a same-origin frame.
    policy = Quiet.policy.replace("frame-ancestors 'none'", "frame-ancestors 'self'")


SHOTS = [
    ("workspace-light", "light", 1080, 682),
    ("workspace-dark", "dark", 1080, 682),
    ("steering", "light", 826, 610),
    ("approval", "dark", 826, 592),
    ("agents", "light", 826, 592),
    ("lens", "dark", 780, 612),
    ("context", "light", 780, 612),
    ("rollback", "light", 970, 720),
    ("inspector", "light", 890, 720),
    ("skills", "dark", 890, 720),
    ("memory", "dark", 890, 720),
    ("routines", "light", 890, 720),
]
FIXTURES = WORKSPACE + Path(__file__).with_name("showcase_fixtures.js").read_text()
OUT = Path(os.environ.get("DERMES_SCREENSHOTS", "output/playwright/shots"))
REPORT = """## Mobile route search

The route list loads **0.8 seconds faster**, and searches take **56% less time** at the 95th percentile. I replayed 50 queries against the same 1,200 routes on both builds.

| Metric | Before | After | Change |
| :--- | ---: | ---: | ---: |
| First load | 2.1 s | 1.3 s | −38% |
| Search latency (p95) | 480 ms | 210 ms | −56% |
| Initial download | 860 KB | 516 KB | −40% |

### What changed

- **Load maps on demand.** Riders see the list before opening the map.
- **Reuse the index.** Typing a new query no longer rebuilds the route index.

I’d roll this out to 10% of riders first and track load times on slow connections."""
OFFLINE = """### Offline search results

| Scenario | App behavior | Result |
| --- | --- | --- |
| Go offline after a search | Uses the cached index | Pass |
| First launch offline | Asks the rider to connect | Pass |
| Reconnect | Refreshes the route list | Pass |

On a fresh install, riders see **“Connect to load routes”** instead of a loading spinner."""


def window_frame(mode, w, h):
    dark = mode == "dark"
    bg = "#302f32" if dark else "#f0f0f3"
    wall = (
        "radial-gradient(ellipse at 99% 0%,#faa991,transparent 54%),radial-gradient(ellipse at 4% 101%,#5482d0,transparent 65%),linear-gradient(125deg,#777ac8,#b791ec 60%,#6754bc)"
        if dark
        else "radial-gradient(ellipse at 100% 10%,#ffdcbb,transparent 60%),radial-gradient(ellipse at 0 100%,#8fcde6,transparent 59%),linear-gradient(125deg,#9eaafa,#d3c4fe 60%,#b594ee)"
    )
    return f"""<!doctype html><style>*{{margin:0}}body{{background:{wall};height:100vh;display:grid;place-items:center}}section{{position:relative;border-radius:15px;background:{bg};box-shadow:0 22px 46px -15px #17143980,0 3px 12px #23203824,0 0 0 1px #0002;overflow:hidden}}iframe{{display:block;border:0;width:{w}px;height:{h}px}}i{{position:absolute;left:18px;top:13px;width:14px;height:14px;border-radius:50%;background:#ff5f57;box-shadow:23px 0 #febc2e,46px 0 #28c840;pointer-events:none}}section:after{{position:absolute;inset:0;content:'';border-radius:15px;box-shadow:inset 0 0 0 1px #ffffff38;pointer-events:none}}</style><section><iframe src="/"></iframe><i></i></section>"""


def render(browser, base, name, mode, w, h):
    page = browser.new_page(
        color_scheme=mode,
        locale="en-US",
        timezone_id="UTC",
        viewport={"width": w + 88, "height": h + 80},
        device_scale_factor=2,
        service_workers="block",
    )
    page.set_default_timeout(8000)
    page.route("**/*", lambda r: r.continue_() if r.request.url.startswith(base) else r.abort())
    page.route(base + "frame", lambda r: r.fulfill(content_type="text/html", body=window_frame(mode, w, h)))
    page.add_init_script("if (window.top !== window.self) {" + FIXTURES + "}")
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(base + "frame")
    f = page.frames[1]
    f.wait_for_function("records.some(r=>r.cmd==='fetch_bots_workspace')")
    text = f.locator("main textarea")
    text.click()
    page.keyboard.press("Meta+b")
    f.locator('[data-space="coder"]').click()
    f.get_by_placeholder("Message Developer...", exact=True).wait_for()
    page.mouse.move(w, h)
    if name.startswith("workspace"):
        thread = f.locator("[data-thread]").filter(has_text="GPS accuracy")
        thread.get_by_title("Archive on this device").click()
        f.get_by_role("button", name="Archived", exact=True).wait_for()

    def send(msg):
        text.fill(msg)
        text.press("Enter")

    if name == "approval":
        send("/cwd /Projects/trailhead")
        page.wait_for_timeout(260)
    if name in {"approval", "agents", "steering", "context", "lens"}:
        page.keyboard.press("Meta+b")
        f.wait_for_function('!document.querySelector("nav")')
    send(
        {
            "approval": "Review @diff and @src/App.tsx, then run the search tests.",
            "agents": "Check the search index, offline cache and map loading in parallel.",
            "steering": "Can you test route search with and without a connection?",
        }.get(name, "How much faster is route search on mobile now?")
    )
    f.wait_for_function("!!window.proceed")
    f.evaluate('emit("queue_state",{queued:false})')
    if name == "approval":
        f.evaluate(
            r"""emit('tool_call_started',{name:'read_file',callId:'a',arguments:'src/App.tsx'});
            emit('tool_call_finished',{callId:'a',output:'src/App.tsx'});
            emit('tool_call_started',{name:'read_file',callId:'b',arguments:'src/search.ts'});
            emit('tool_call_finished',{callId:'b',output:'src/search.ts'});
            emit('text_delta',{delta:'The new search code reuses the last saved route index. I’ll check two cases.\n\n- **Offline:** Riders can still find saved routes.\n- **Back online:** The app picks up the latest route changes.'});
            emit('approval_requested',{runId:'r',approvalId:'verify',choices:['once','session','deny'],
                toolName:'terminal',commandPreview:'npm run test:search -- --run',detail:'Run search and offline cache tests.'})"""
        )
    elif name == "steering":
        f.evaluate(
            r"""emit("tool_call_started",{name:'terminal',callId:'t',arguments:'npm run test:search'});
            emit("tool_call_finished",{callId:'t',output:'30 tests passed'});
            emit("tool_call_started",{name:'terminal',callId:'u',arguments:'npm run test:offline'});
            emit("tool_call_finished",{callId:'u',output:'Ready'});
            emit("text_delta",{delta:'All **30 online tests passed**. I’ll switch to airplane mode and try the cached routes.\n\n'})"""
        )
        page.wait_for_timeout(300)
        send("Also try a fresh install with no connection.")
        f.locator("[data-addition]").wait_for()
        f.evaluate("a=>{window.answer=a;proceed()}", OFFLINE)
    elif name == "agents":
        f.evaluate(
            """emit('tool_call_started',{name:'delegate_task',callId:'d',arguments:'Check mobile search and offline maps'});
            ['Review the search index','Test the offline cache','Check map loading'].forEach((title,i)=>
                emit('subagent_updated',{subagent:{key:'id:#'+(i+1),subagentId:'#'+(i+1),title,
                    model:i===1?'gpt-5.4-mini':'gpt-5.4',status:i?'running':'completed',depth:1,
                    durationMs:i?null:12400,summary:i?null:'Index reuse verified',activeTool:[null,'terminal','read_file'][i],
                    verified:true,acceptingSteer:true,missedSteer:false}}))"""
        )
        f.locator("main button[aria-expanded=false]").first.click()
        f.locator("[data-subagents] button[aria-expanded]").nth(1).click()
        f.get_by_text("Running search/offline.test.ts", exact=False).wait_for()
    else:
        f.evaluate(
            'a=>{window.answer=a;emit("session_usage",{inputTokens:3620,outputTokens:576,totalTokens:4196});proceed()}',
            REPORT if name.startswith("workspace") else REPORT.split("###")[0],
        )
        f.locator("main table").wait_for()
        if name == "lens":
            page.keyboard.press("Meta+m")
        elif not name.startswith("workspace"):
            send("/" + {"context": "ctx", "inspector": "soul", "routines": "jobs"}.get(name, name))
            f.get_by_role("dialog").wait_for()
            if name in ("context", "rollback"):
                f.get_by_role("dialog").locator("div").first.click(position={"x": 10, "y": 10}, force=True)
    if name == "lens":
        f.locator('[data-model] [aria-pressed="true"]').filter(has_text="High").wait_for()
    page.mouse.move(5, 5)
    page.wait_for_timeout(650)
    visible = f.evaluate(
        r"""() => {
        const visible = el => el.checkVisibility({opacityProperty:true,visibilityProperty:true});
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        const lines = [];
        while (walker.nextNode()) {
            const {parentElement:el,textContent:s} = walker.currentNode;
            if (s.trim() && visible(el) && !el.closest('option,textarea')) lines.push(s.trim());
        }
        for (const el of document.querySelectorAll('input,textarea,select')) {
            if (visible(el)) lines.push(el.selectedOptions?.[0]?.text || el.value || el.placeholder);
        }
        return lines.join('\n');
    }"""
    )
    (OUT / (name + ".txt")).write_text(visible)
    assert not re.search(r"[㐀-鿿]|Error:|/Users/|@example|\.hermes|localhost|127\.0\.0\.1", visible), name
    for marker in {
        "approval": ["Allow once", "Allow for this session", "Deny", "npm run test:search", "@src/App.tsx"],
        "steering": ["1 follow-up", "First launch offline", "Pass"],
        "agents": ["Subagent #2", "Test the offline cache", "Stop", "Steer"],
        "context": ["Context Breakdown", "Chat history", "42,600"],
        "lens": ["High", "GPT-5.4", "Connected"],
        "rollback": ["Restore checkpoint", "src/search.ts", "index.find(term)"],
        "inspector": ["Display name", "Save agent", "SOUL.md"],
        "skills": ["Hermes skills", "code-review", "Custom", "Built-in", "Enabled"],
        "memory": ["Agent memory", "Performance targets", "Save memory"],
        "routines": ["Morning build report", "Sync route data", "Draft release notes"],
    }.get(name, ["Mobile route search", "Developer", "First load", "Archived"]):
        assert marker in visible, (name, marker)

    page.screenshot(path=OUT / (name + ".png"), animations="disabled", scale="css")
    page.screenshot(path=OUT / (name + ".jpg"), type="jpeg", quality=95, animations="disabled")
    page.close()
    assert not errors, errors
    print(name, flush=True)


if __name__ == "__main__":
    OUT.mkdir(exist_ok=True, parents=True)
    with ThreadingHTTPServer(
        ("127.0.0.1", 0), partial(TourFrame, directory="dist")
    ) as server, sync_playwright() as p, open_browser(p) as b:
        Thread(target=server.serve_forever, daemon=True).start()
        for item in SHOTS:
            if len(sys.argv) == 1 or item[0] in sys.argv[1:]:
                render(b, "http://127.0.0.1:%d/" % server.server_port, *item)
        server.shutdown()
