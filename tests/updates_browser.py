"""Update check (Doc 21, R4 and R5). Mock IPC only: nothing here may reach GitHub."""
from functools import partial
from threading import Thread
import json
import re

from playwright.sync_api import expect, sync_playwright
from browser_support import ROOT, Quiet, Server, open_browser
from settings_browser import SCRIPT
from workspace_browser import shot

VERSION = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["version"]
KEY = "dermes_update_check_v1"
PAGE = "https://github.com/Arismemo/Dermes/releases/tag/v"
BREW = "brew upgrade --cask arismemo/tap/dermes"
DAY = 24 * 3600 * 1000

# Counts live in sessionStorage, so that they add up over reloads
UPDATES = SCRIPT + r"""
const beforeUpdates = window.__TAURI_INTERNALS__.invoke;
window.opened = [];
window.__TAURI_INTERNALS__.invoke = async (cmd, args={}) => {
  if (cmd==='check_app_update') {
    sessionStorage.checks = Number(sessionStorage.checks||0)+1;
    if (window.holdCheck) await new Promise(resolve=>window.finishCheck=resolve);
    const reply = sessionStorage.reply;
    if (!reply) throw 'network';
    if (!reply.startsWith('{')) throw reply;
    return JSON.parse(reply);
  }
  if (cmd==='open_external_url') {opened.push(args.url); return;}
  return beforeUpdates(cmd,args);
};
"""


def reply(version, url=None):
    return json.dumps({"currentVersion": VERSION, "latestVersion": version, "hasUpdate": True,
                       "releaseUrl": url or PAGE + version, "publishedAt": None, "brewUpgradeCmd": BREW})


class App:
    def __init__(self, page, stored=None, answer=None, flags=""):
        self.page = page
        page.add_init_script(UPDATES + flags)
        # The first load only opens the origin, so that storage is in place before the app starts
        page.route("**/blank", lambda route: route.fulfill(body="<html></html>", content_type="text/html"))
        page.goto(url + "blank")
        self.answer(answer)
        if stored is not None:
            self.store(stored)
        page.goto(url)
        self.ready()
        self.dialog = page.get_by_role("dialog")
        self.footer = page.locator("[data-update-footer]")
        self.check = self.footer.get_by_role("button").first
        self.auto = self.footer.get_by_role("checkbox")
        self.status = page.locator("[data-update-status]")
        self.available = page.locator("[data-update-available]")
        self.dot = page.locator("nav [data-update-dot]")
        self.gear = page.locator("nav button:has(svg.lucide-settings)")

    def ready(self):
        self.page.wait_for_function("records.some(r=>r.cmd==='fetch_sessions_page') && syncs.length>0")

    def reload(self):
        self.page.reload()
        self.ready()

    def answer(self, value):
        self.page.evaluate("value=>{sessionStorage.reply=value??''}", value)

    def store(self, value):
        self.page.evaluate("([key,value])=>{localStorage[key]=value}",
                           [KEY, value if isinstance(value, str) else json.dumps(value)])

    def stored(self):
        return json.loads(self.page.evaluate("key=>localStorage[key]??'null'", KEY))

    def now(self):
        return self.page.evaluate("Date.now()")

    def checks(self):
        return int(self.page.evaluate("sessionStorage.checks||0"))

    def settings(self):
        self.page.keyboard.press("Meta+,")
        expect(self.footer).to_be_visible()


def release(version, at=1_700_000_000_000):
    return {"latestVersion": version, "releaseUrl": PAGE + version, "checkedAt": at}


def quiet_by_default(page):
    app = App(page, answer=reply("99.0.0"))
    editor = page.locator("main textarea")
    editor.fill("hello")
    editor.press("Enter")
    page.wait_for_function("calls.some(r=>r.cmd==='send_message')")
    page.keyboard.press("Meta+b")
    app.settings()
    expect(app.footer).to_contain_text(f"Dermes v{VERSION} · MIT")
    expect(app.auto).not_to_be_checked()
    expect(app.status).to_have_count(0)
    expect(app.dot).to_have_count(0)
    shot(page, "updates-default")
    for stored in ["{", {"auto": "true"}, {"auto": False, "lastAttemptAt": 1}]:
        app.store(stored)
        app.reload()
    page.wait_for_timeout(300)
    assert app.checks() == 0


def manual(page):
    page.context.grant_permissions(["clipboard-read", "clipboard-write"])
    app = App(page, answer=reply(VERSION))
    page.keyboard.press("Meta+b")
    before = app.gear.bounding_box()
    icon = app.gear.locator("svg").bounding_box()
    app.settings()
    app.check.click()
    expect(app.status).to_contain_text("已是最新版本")
    expect(app.available).to_have_count(0)
    expect(app.dot).to_have_count(0)

    page.evaluate("window.holdCheck=true")
    app.answer(reply("99.0.0"))
    app.check.click()
    expect(app.check).to_be_disabled()
    expect(app.check).to_have_text("正在检查…")
    page.wait_for_function("!!window.finishCheck")
    # The check goes on while the dialog is closed
    page.keyboard.press("Escape")
    app.settings()
    expect(app.check).to_be_disabled()
    page.evaluate("window.holdCheck=false; finishCheck()")
    expect(app.available).to_contain_text("有新版本 99.0.0")
    expect(app.status).to_have_count(0)
    expect(app.check).to_be_enabled()
    assert app.checks() == 2

    app.available.get_by_text("复制升级命令").click()
    expect(app.available).to_contain_text("已复制")
    assert page.evaluate("navigator.clipboard.readText()") == BREW
    app.available.get_by_text("打开发布页").click()
    page.wait_for_function("opened.length===1")
    assert page.evaluate("opened") == [PAGE + "99.0.0"]
    shot(page, "updates-available")

    # A failure is shown, and what is known stays
    for code, text in [("network", "无法连接 GitHub"), ("no_release", "还没有正式发布"), ("rate_limited", "过于频繁"),
                       ("http_502", "HTTP 502"), ("invalid_response", "无效"), ("<b>boom</b>", "检查更新失败"),
                       (reply("99.0.1", "https://evil.example/"), "无效")]:
        app.answer(code)
        app.check.click()
        expect(app.status).to_contain_text(text)
        expect(app.available).to_contain_text("99.0.0")
    expect(app.footer).not_to_contain_text("boom")

    expect(app.dialog).to_have_count(1)
    page.keyboard.press("Escape")
    expect(app.dialog).to_have_count(0)
    expect(app.dot).to_have_count(1)
    assert app.gear.bounding_box() == before
    assert app.gear.locator("svg").bounding_box() == icon


def languages(page):
    app = App(page, stored={"result": release("99.0.0")}, answer="network")
    app.settings()
    seen = set()
    for lang, available in [("en", "Version 99.0.0 is available"), ("ja", "新しいバージョン 99.0.0"), ("zh-CN", "有新版本 99.0.0")]:
        app.dialog.locator("select").select_option(lang)
        app.check.click()
        expect(app.available).to_contain_text(available)
        expect(app.status).to_be_visible()
        seen.add(app.footer.inner_text())
        fits(app)
        shot(page, "updates-" + lang)
    assert len(seen) == 3


def fits(app):
    """No line of the footer is cut off."""
    cut = app.footer.locator("span.truncate, button, label").evaluate_all(
        "els=>els.filter(e=>e.scrollWidth>e.clientWidth+1 || e.offsetHeight>26).map(e=>e.textContent)")
    assert not cut, cut


def weekly(page):
    app = App(page, answer=reply(VERSION))
    app.settings()
    app.auto.check()
    assert app.stored()["auto"] is True
    # The first silent check comes with the next start
    assert app.checks() == 0
    app.reload()
    page.wait_for_function("sessionStorage.checks==='1'")
    page.wait_for_function("key=>JSON.parse(localStorage[key]).result", arg=KEY)
    app.reload()
    app.settings()
    expect(app.auto).to_be_checked()
    expect(app.status).to_contain_text("已是最新版本")

    def restart(age, expected):
        app.store({**app.stored(), "lastAttemptAt": app.now() - age})
        app.reload()
        page.wait_for_timeout(200)
        assert app.checks() == expected, (age / DAY, app.checks())

    restart(6.9 * DAY, 1)
    app.answer(None)
    restart(7 * DAY, 2)
    # It failed: no error on screen, and it counts all the same
    app.settings()
    expect(app.status).to_contain_text("已是最新版本")
    app.reload()
    page.wait_for_timeout(200)
    assert app.checks() == 2
    # The clock was set back since the last check
    restart(-300 * DAY, 2)
    assert abs(app.stored()["lastAttemptAt"] - app.now()) < 60_000
    app.settings()
    app.auto.uncheck()
    page.keyboard.press("Escape")
    restart(30 * DAY, 2)


def stored_result(page):
    app = App(page, stored={"auto": False, "result": release("99.0.0")})
    page.keyboard.press("Meta+b")
    expect(app.dot).to_have_count(1)
    app.settings()
    expect(app.available).to_contain_text("99.0.0")
    # After an upgrade the same kind of result says nothing any more
    for result in [release(VERSION), release("0.0.1"), {**release("99.0.0"), "releaseUrl": "https://evil.example/"},
                   {**release("99.0.0"), "releaseUrl": PAGE + "1/../../../../../other"}, {**release("99.0.0"), "checkedAt": 1e300},
                   release("latest")]:
        app.store({"auto": False, "result": result})
        app.reload()
        expect(page.locator('[data-sidebar-shell="pinned"]')).to_be_visible()
        expect(app.gear).to_have_count(1)
        expect(app.dot).to_have_count(0)
        expect(app.gear).not_to_have_attribute("aria-label", re.compile("."))
        app.settings()
        expect(app.available).to_have_count(0)
    assert app.checks() == 0


def dot(page):
    app = App(page, stored={"auto": True, "lastAttemptAt": page.evaluate("Date.now()")})
    page.keyboard.press("Meta+b")
    places = {}

    def measure():
        found = []
        for width, columns in [(1200, [152, 220]), (800, [52, 208]), (700, [700])]:
            page.set_viewport_size({"width": width, "height": 740})
            if width == 700:
                expect(page.locator("nav")).to_have_count(0)
                page.keyboard.press("Meta+b")
            # The layout follows the resize a moment later
            expect(page.locator("nav")).to_have_count(len(columns))
            for index, size in enumerate(columns):
                expect(page.locator("nav").nth(index)).to_have_css("width", f"{size}px")
            expect(app.gear).to_have_count(1)
            found.append([app.gear.bounding_box(), app.gear.locator("svg").bounding_box()])
            if app.dot.count():
                places[width] = app.dot.bounding_box()
                shot(page, f"updates-dot-{width}")
        page.set_viewport_size({"width": 1200, "height": 740})
        return found

    without = measure()
    assert not places
    app.store({**app.stored(), "result": release("99.0.0")})
    app.reload()
    expect(page.locator('[data-sidebar-shell="pinned"]')).to_be_visible()
    expect(app.dot).to_have_count(1)
    with_dot = measure()
    assert with_dot == without, (with_dot, without)
    assert len(places) == 3
    for (_, icon), box in zip(without, places.values()):
        assert (box["width"], box["height"]) == (6, 6), box
        assert 0 <= box["x"] - icon["x"] - icon["width"] + 4 <= 6 and box["y"] < icon["y"] + 4, (icon, box)
    expect(app.dot).to_have_css("animation-name", "none")
    expect(app.dot).to_have_css("transition-duration", "0s")
    expect(page.get_by_role("button", name="有新版本 99.0.0")).to_have_count(1)
    # No dialog or toast announces it
    expect(app.dialog).to_have_count(0)
    expect(page.locator("main")).not_to_contain_text("99.0.0")
    assert app.checks() == 0


def small_window(page):
    """The footer stays inside the smallest window, 680 by 460."""
    app = App(page, stored={"result": release("99.0.0")}, answer="rate_limited")
    page.set_viewport_size({"width": 680, "height": 460})
    app.settings()
    app.check.click()
    expect(app.status).to_be_visible()
    for tab in range(3):
        app.dialog.get_by_role("tab").nth(tab).click()
        outer, inner = app.dialog.bounding_box(), app.footer.bounding_box()
        assert inner["y"] + inner["height"] <= outer["y"] + outer["height"] + 0.5, (outer, inner)
        assert outer["y"] >= 0 and outer["y"] + outer["height"] <= 460
    fits(app)
    shot(page, "updates-small-window")
    app.available.get_by_text("打开发布页").click()
    page.wait_for_function("opened.length===1")


if __name__ == "__main__":
    with Server(("127.0.0.1", 0), partial(Quiet, directory=str(ROOT / "dist"))) as server, \
            sync_playwright() as pw, open_browser(pw) as browser:
        url = f"http://127.0.0.1:{server.server_port}/"
        Thread(target=server.serve_forever, daemon=True).start()
        failures = []
        for case in (quiet_by_default, manual, languages, weekly, stored_result, dot, small_window):
            context = browser.new_context(viewport={"width": 1200, "height": 800}, reduced_motion="reduce")
            page = context.new_page()
            page.set_default_timeout(5000)
            errors, outside = [], []
            page.on("pageerror", lambda error: errors.append(str(error)))
            page.on("request", lambda request: request.url.startswith((url, "data:", "blob:")) or outside.append(request.url))
            try:
                case(page)
                assert not errors, errors
                assert not outside, outside
                print(case.__name__, "passed")
            except Exception as error:
                failures.append(error)
                print(case.__name__, "failed", error, errors)
                shot(page, "updates-failure-" + case.__name__)
            finally:
                context.close()
        if failures:
            raise ExceptionGroup("Update check failures", failures)
