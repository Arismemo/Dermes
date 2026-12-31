"""The browser demo: the real interface in a plain browser, with the in-page stand-in for the Rust backend.
Starts its own `npm run demo` server, so it needs neither `npm run build` nor Hermes.
python3 tests/demo_browser.py"""
from http.client import HTTPConnection
from functools import partial
import json
import re
import socket
import subprocess
import tempfile
import time

from playwright.sync_api import Error, expect, sync_playwright
from browser_support import ROOT, open_browser
from run_all import stop

FAST = "?pace=0.05"  # The scripted agents answer about twenty times sooner than in the demo
SLOW = "?pace=1.2"  # Longer than the demo's own pace, to use the controls while a turn is running
SEED_SESSIONS = 76
TYPED_KEY = "sk-demo-0123456789abcdef"
# Counts finished turns. A turn is running while the composer offers a note instead of a message
TRACKER = """(() => { window.demoTurns = 0; window.demoBusy = false; let wasBusy = false;
  setInterval(() => { const area = document.querySelector('main textarea');
    window.demoBusy = !!area && (!/^Message /.test(area.placeholder) || /Continuing|Sending/.test(document.querySelector('main').innerText));
    if (wasBusy && !window.demoBusy) window.demoTurns++; wasBusy = window.demoBusy; }, 40); })()"""
STATUSES = re.compile(r"Running|Completed|Interrupted|Queued")


class DemoServer:
    """`npm run demo` on a port of its own, for the length of the suite"""

    def __enter__(self):
        with socket.socket() as reserve:
            reserve.bind(("127.0.0.1", 0))
            self.port = reserve.getsockname()[1]
        self.url = f"http://127.0.0.1:{self.port}"
        self.log = tempfile.TemporaryFile()
        self.process = subprocess.Popen(
            ["npm", "run", "demo", "--", "--port", str(self.port), "--strictPort"], cwd=ROOT, stdin=subprocess.DEVNULL,
            stdout=self.log, stderr=subprocess.STDOUT, start_new_session=True)
        deadline = time.monotonic() + 60
        while time.monotonic() < deadline and self.process.poll() is None:
            if self.ready():
                return self
            time.sleep(0.2)
        self.__exit__()
        raise RuntimeError("The demo server did not start. The last of its output:\n" + self.output)

    def ready(self):
        try:
            connection = HTTPConnection("127.0.0.1", self.port, timeout=2)
            connection.request("GET", "/__demo/status")
            status = json.loads(connection.getresponse().read())
            connection.close()
            return status.get("demo") is True
        except OSError:
            return False

    def __exit__(self, *_):
        stop(self.process)
        self.output = self.log.read().decode("utf-8", "replace")[-2000:]
        self.log.close()


def open_app(context, base, query, errors, step):
    """Opens the app on a new page. Vite reloads the page once while it bundles dependencies on a cold cache."""
    page = context.new_page()
    page.set_default_timeout(8000)
    page.on("pageerror", lambda error: errors.append(f"{step[0]}: {error}"))
    page.on("console", lambda message: errors.append(f"{step[0]}: console {message.text}") if message.type == "error" else None)
    for _ in range(4):
        page.goto(f"{base}/{query}")
        try:
            page.wait_for_function("window.dermesDemo && document.querySelector('main textarea')", timeout=30000)
            page.evaluate(TRACKER)
            return App(page)
        except Error as error:
            if "destroyed" not in str(error) and "navigat" not in str(error):
                raise
    raise AssertionError("The app did not come up")


class App:
    """The app page and what every step needs from it"""

    def __init__(self, page):
        self.page = page
        self.text = page.locator("main textarea")

    @property
    def main(self):
        return self.page.locator("main").inner_text()

    def snapshot(self):
        return self.page.evaluate("dermesDemo.snapshot()")

    def turn(self):
        """The number of turns finished so far. Read it before sending a message"""
        return self.page.evaluate("window.demoTurns")

    def settled(self, turn):
        self.page.wait_for_function("n => window.demoTurns > n && !window.demoBusy", arg=turn, timeout=30000)

    def send(self, message):
        turn = self.turn()
        self.text.fill(message)
        self.text.press("Enter")
        self.settled(turn)

    def dialog(self):
        dialog = self.page.locator("dialog[open]")
        expect(dialog).to_be_visible()
        return dialog


def landing(app):
    page = app.page
    expect(page.locator("html")).to_have_attribute("lang", "en")
    expect(page.locator(".dd-pill")).to_have_text("Demo")
    assert page.title() == "Dermes"
    assert [app.snapshot()[name] for name in ("agents", "sessions", "health")] == [5, SEED_SESSIONS, "ok"]
    print("The demo opens in English with five agents, 76 conversations and a badge")


def mentions_and_skills(app):
    page, text, popover = app.page, app.text, app.page.locator("div.bottom-full.left-0.w-80")
    # Files can only be mentioned once a folder is bound for the turn, exactly as in the app
    text.fill("@sea")
    expect(popover).to_contain_text("@research")
    assert "src/search/" not in popover.inner_text()
    text.fill("/cwd /Projects/trailhead")
    text.press("Enter")
    expect(page.locator("main [title^='Working directory']")).to_have_text("trailhead")

    text.fill("")
    text.type("@sea", delay=10)
    expect(popover).to_contain_text("Workspace context")
    for entry in ("@src/search/", "@tests/search/", "@src/search/index.ts"):
        expect(popover).to_contain_text(entry)
    text.fill("@.env")
    page.wait_for_timeout(300)
    assert "Workspace context" not in popover.inner_text(), "a credentials file is never offered"
    text.fill("@src/search/o")
    expect(popover).to_contain_text("@src/search/offline.ts")
    text.press("Enter")
    expect(text).to_have_value("@src/search/offline.ts ")

    text.fill("/code-review @diff")
    expect(popover).to_contain_text("@diff")
    text.press("Enter")
    app.send(text.input_value())
    assert "Verdict: approve." in app.main
    assert page.evaluate("dermesDemo.snapshot().log.includes('expand_local_context_refs')"), "the change was read for the skill"
    print("@ mentions complete against the fictional project only, and a skill reads @diff")


def approval(app):
    turn = app.turn()
    app.text.fill("Run the search tests")
    app.text.press("Enter")
    main = app.page.locator("main")
    expect(main).to_contain_text("Hermes requests approval · terminal")
    app.page.get_by_role("button", name="Details", exact=True).click()
    expect(main).to_contain_text("writes nothing outside the test cache")
    app.page.get_by_role("button", name="Deny", exact=True).click()
    app.settled(turn)
    assert "Understood, I did not run anything." in app.main and "42 tests passed" not in app.main

    turn = app.turn()
    app.text.fill("Run the tests once more")
    app.text.press("Enter")
    allow = app.page.get_by_role("button", name="Allow once", exact=True)
    allow.wait_for()
    allow.click()
    app.settled(turn)
    assert "42 tests passed" in app.main and "I will ask again before the next command." in app.main
    expect(app.page.get_by_text("↺ Review changes", exact=True).first).to_be_visible()
    print("A command waits for approval: denied it does nothing, allowed it reports the test run")


def clarify(app):
    turn = app.turn()
    app.text.fill("Should night mode follow the system setting or get its own toggle?")
    app.text.press("Enter")
    app.page.get_by_role("button", name="Both", exact=True).wait_for()
    expect(app.page.locator("main")).to_contain_text("Clarification needed")
    app.page.get_by_role("button", name="Both", exact=True).click()
    app.settled(turn)
    assert "Going with both." in app.main
    print("A clarifying question offers choices, and the answer follows the one picked")


def report_and_preview(app):
    app.send("How accurate is GPS on older phones? I need a report")
    assert "The full write-up is saved to ~/Projects/trailhead/docs/reports/" in app.main
    app.page.locator("button[aria-label^='Preview ']").first.click()
    app.page.wait_for_function("dermesDemo.snapshot().actions.at(-1)?.label === 'Previewed a file'")
    print("A report answer points at a file, and opening it is recorded instead of done")


def settings_and_routines(app):
    page = app.page
    page.keyboard.press("Meta+Comma")
    dialog = app.dialog()
    expect(dialog).to_have_attribute("aria-label", "Preferences")
    dialog.get_by_role("tab", name="Nodes", exact=True).click()
    expect(dialog).to_contain_text("http://dermes-demo.invalid:8642")
    dialog.get_by_role("tab", name="Providers & Models", exact=False).click()
    # The fourth tab opens on the demo's own providers. The stand-in answers the command the tab sends
    # when it opens; nothing is requested from the network for it
    enabled = dialog.locator("[data-stage-a-enabled]")
    expect(enabled).to_be_visible()
    expect(dialog.locator("[data-enabled-card]")).to_have_count(3)
    for name in ("OpenAI", "Anthropic", "Team gateway"):
        expect(enabled.get_by_text(name, exact=True).first).to_be_visible()
    expect(dialog.get_by_role("alert")).to_have_count(0)
    dialog.get_by_role("button", name="Change key", exact=True).first.click()
    page.get_by_label("API key", exact=True).fill(TYPED_KEY)
    dialog.get_by_role("button", name="Save", exact=True).click()
    expect(dialog).to_contain_text("Saved.")
    expect(dialog.get_by_role("alert")).to_have_count(0)
    for store in ("localStorage", "dermesDemo.snapshot()"):
        assert TYPED_KEY not in page.evaluate(f"JSON.stringify({store})"), store
    page.keyboard.press("Escape")
    expect(page.locator("dialog[open]")).to_have_count(0)

    page.keyboard.press("Meta+i")
    page.get_by_role("tab", name=re.compile("^Routines")).click()
    expect(page.get_by_text("Sync route data", exact=True).first).to_be_visible()
    assert "Next run · —" not in page.locator("body").inner_text(), "a routine says when it runs next"
    page.keyboard.press("Escape")
    print("Settings show the fictional node and the demo's three providers, a typed key is noted and not kept, and routines have a next run")


def signals(app, context, base):
    """The control panel in a second tab stands in for what the native runtime would do"""
    page = app.page
    control = context.new_page()
    control.goto(f"{base}/__demo/control")
    expect(control.get_by_role("button")).to_have_count(5)
    sessions = app.snapshot()["sessions"]
    # A hidden page still reports focus in a headless browser, so the window is declared away by hand
    page.evaluate("document.hasFocus = () => false; window.dispatchEvent(new Event('blur'))")
    control.get_by_role("button", name="Routine finished", exact=False).first.click()
    page.wait_for_function("dermesDemo.snapshot().notices.length === 1")
    notice = app.snapshot()["notices"][0]
    assert notice["title"] and notice["urgent"] is False, notice
    page.evaluate("delete document.hasFocus; window.dispatchEvent(new Event('focus'))")
    assert app.snapshot()["sessions"] == sessions + 1

    control.get_by_role("button", name="Deep link", exact=False).first.click()
    expect(app.text).to_have_value("Explain how the offline cache expires")
    control.get_by_role("button", name="Node offline", exact=False).first.click()
    expect(page.locator("header")).to_contain_text("Hermes Disconnected")
    assert app.snapshot()["health"] == "down"
    control.get_by_role("button", name="Node back online", exact=False).first.click()
    expect(page.locator("header")).not_to_contain_text("Hermes Disconnected")
    control.get_by_role("button", name="Menu action", exact=False).first.click()
    expect(app.dialog()).to_have_attribute("aria-label", "Preferences")
    page.keyboard.press("Escape")
    control.close()
    print("The control panel delivers a routine, a deep link, a disconnect and a menu action, and a background window is notified")


def export(app):
    page = app.page
    page.keyboard.press("Meta+Shift+e")
    expect(page.get_by_text("Exported to Downloads", exact=False)).to_be_visible()
    page.locator(".dd-pill").click()
    log = page.locator('.dd-panel [data-log="actions"]')
    expect(log).to_contain_text(".md")
    expect(log).to_contain_text("The demo does not write files.")
    page.keyboard.press("Escape")
    print("Exporting a conversation ends in the badge's log, not in a file")


def roundtable(app):
    page = app.page
    app.text.fill("/group")
    app.text.press("Enter")
    page.get_by_role("button", name="Join roundtable").click()
    app.send("How should we ship offline maps this quarter?")
    for words in ("Feasible in three weeks", "Two gaps for a new rider", "Agreed with the estimates"):
        assert words in app.main, words
    # Each speaker answers from its own conversation, which stays out of every history list
    for agent in ("default", "coder", "writer"):
        titles = page.evaluate("""async bot => (await window.__TAURI_INTERNALS__.invoke("fetch_sessions_page",
            { profileId: "trailhead", botId: bot, offset: 0, limit: 50 })).sessions.map(row => row.title)""", agent)
        assert "How should we ship offline maps this quarter?" not in titles, agent
    print("A roundtable passes the floor from agent to agent until nobody is addressed")


def subagents_steer_and_stop(app):
    """Three subagents at work: a note to one and a stop for another. Then a note to the agent
    itself mid-answer, and a turn stopped with Esc"""
    page = app.page
    tree = page.locator("[data-subagents]")
    rows = tree.locator("button[aria-expanded]")
    statuses = lambda: [STATUSES.findall(row)[-1] for row in rows.all_inner_texts()]
    app.text.fill("/cwd /Projects/trailhead")
    app.text.press("Enter")
    turn = app.turn()
    app.text.fill("Check the index, the offline cache and map loading in parallel")
    app.text.press("Enter")
    page.get_by_text("3 running", exact=False).first.click()
    rows.nth(2).wait_for()
    assert statuses() == ["Running", "Running", "Running"]
    rows.nth(1).click()
    expect(tree.locator("pre")).to_contain_text("still running")
    page.get_by_label("Steer subagent #2").fill("also try airplane mode")
    tree.get_by_role("button", name="Steer", exact=True).click()
    expect(tree.get_by_role("status")).to_have_text("Follow-up queued. Delivery is unconfirmed.")
    page.wait_for_function("document.querySelector('[data-subagents] pre').innerText.includes('note from you: also try airplane mode')")
    rows.nth(2).click()
    tree.get_by_role("button", name="Stop", exact=True).click()
    expect(tree.get_by_role("status")).to_have_text("Requested a stop for this subagent")
    assert statuses() == ["Running", "Running", "Interrupted"]
    app.settled(turn)
    table = app.main.replace("\t", " ")
    assert "2 finished and you stopped 1." in table and "Check map loading Stopped by you" in table
    assert statuses() == ["Completed", "Completed", "Interrupted"]

    turn = app.turn()
    app.text.fill("Summarize this week's rider feedback")
    app.text.press("Enter")
    # The run takes notes only once it is under way
    page.wait_for_function("document.querySelector('main textarea').placeholder.includes('Generating')")
    page.wait_for_timeout(500)
    app.text.type("keep it under 80 words")
    app.text.press("Meta+Enter")
    expect(page.get_by_text("Follow-up received", exact=True)).to_be_visible()
    app.settled(turn)
    assert "Your note while I was answering." in app.main and "“keep it under 80 words”" in app.main
    assert "1 follow-up" in app.main

    closing, headline = app.main.count("I can hand this to Developer"), app.main.count("Here is where")
    turn = app.turn()
    app.text.fill("Layout of the download button")
    app.text.press("Enter")
    page.wait_for_function("n => document.querySelector('main').innerText.split('Here is where').length > n + 1", arg=headline)
    page.wait_for_timeout(600)
    page.keyboard.press("Escape")
    app.settled(turn)
    assert app.main.count("Here is where") == headline + 1 and app.main.count("I can hand this to Developer") == closing, \
        "the answer stopped where Esc was pressed, and stays in the conversation"
    print("Subagents run at once and take a note and a stop; a note reaches the agent mid-answer; Esc stops a turn")


def reset(app):
    page = app.page
    keys = page.evaluate("Object.keys(localStorage)")
    assert all(key.startswith(("dermes_", "hermes_lite_")) for key in keys), keys
    page.evaluate("localStorage.setItem('unrelated', 'keep me')")
    page.locator(".dd-pill").click()
    button = page.locator('.dd-panel [data-act="reset"]')
    button.click()
    expect(button).to_have_text("Click again to confirm")
    button.click()
    page.wait_for_function("window.dermesDemo && dermesDemo.snapshot().log.length > 3", timeout=30000)
    page.evaluate(TRACKER)
    after = app.snapshot()
    assert [after["sessions"], after["notices"], after["actions"]] == [SEED_SESSIONS, [], []]
    assert page.evaluate("localStorage.getItem('unrelated')") == "keep me"
    expect(page.locator("html")).to_have_attribute("lang", "en")
    expect(page.locator(".dd-pill")).to_have_text("Demo")
    print("Reset restores the seed, keeps what is not ours, and stays in English")


def run(context, base):
    urls, sockets, errors, step = [], [], [], [""]
    context.on("request", lambda request: urls.append(request.url))
    context.on("websocket", lambda socket: sockets.append(socket.url))
    app = open_app(context, base, FAST, errors, step)
    for name, check in [("landing", landing), ("mentions", mentions_and_skills), ("approval", approval), ("clarify", clarify),
                        ("report", report_and_preview), ("settings", settings_and_routines),
                        ("signals", partial(signals, context=context, base=base)), ("export", export), ("roundtable", roundtable)]:
        step[0] = name
        check(app)
    app.page.close()
    step[0] = "subagents"
    app = open_app(context, base, SLOW, errors, step)
    subagents_steer_and_stop(app)
    app.page.close()
    step[0] = "reset"
    app = open_app(context, base, FAST, errors, step)
    reset(app)
    outside = [url for url in urls + sockets if not url.startswith(base) and not url.startswith(("data:", "blob:", "about:"))]
    assert not outside, outside
    assert not errors, errors
    print("Nothing left the demo server's own address, and no page reported an error")


if __name__ == "__main__":
    with DemoServer() as server, sync_playwright() as pw, open_browser(pw) as browser:
        run(browser.new_context(viewport={"width": 1200, "height": 800}, locale="en-US"), server.url)
