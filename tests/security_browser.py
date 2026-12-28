"""AC-V7-03 and AC-V7-05: the packaged page under its real CSP, and images in chat. Mock IPC, no network."""
from functools import partial
from threading import Thread
import json
import re
import time

from playwright.sync_api import expect, sync_playwright
from browser_support import CSP, ROOT, Quiet, Server, open_browser
from compute_browser import MOCK
from session_browser import attach

PIXEL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
REPLY = f"""history sample

![inline pixel]({PIXEL})

![chart](https://example.com/a.png?ctx=secret)

![](//tracker.example/b.png)

![by reference][ref]

[![badge](https://img.example/badge.svg)](https://example.org/project)

![not an image](data:text/html;base64,PHNjcmlwdD4=)

![script](javascript:alert(1))

[data link]({PIXEL})

```js
const highlighted = "token";
```

[ref]: http://plain.example/c.png
"""

SCRIPT = MOCK + r"""
window.opened = [];
window.violations = [];
addEventListener("securitypolicyviolation", e => violations.push(e.effectiveDirective + " " + e.blockedURI));
// State of <html> at the moment the app root is parsed, which is before the app itself runs
new MutationObserver((_, observer) => {
  if (!document.getElementById("root")) return;
  const html = document.documentElement;
  window.firstPaint = {dark: html.classList.contains("dark"), scheme: html.style.colorScheme,
    theme: html.dataset.theme, font: html.dataset.fontScale ?? null};
  observer.disconnect();
}).observe(document, {childList: true, subtree: true});
const securityInvoke = window.__TAURI_INTERNALS__.invoke;
window.__TAURI_INTERNALS__.invoke = async (cmd, args = {}) => {
  if (cmd === "open_external_url") { opened.push(args.url); return; }
  if (cmd === "load_remote_session") return {sessionId: args.sessionId,
    messages: [{role: "assistant", content: REPLY, id: "sample"}]};
  return securityInvoke(cmd, args);
};
"""


class Strict(Quiet):
    policy = CSP


def until(page, expression):
    """wait_for_function evaluates strings inside the page, which this policy forbids."""
    deadline = time.monotonic() + 5
    while not page.evaluate(expression):
        assert time.monotonic() < deadline, expression
        page.wait_for_timeout(50)


def policy():
    directives = {name: values for name, *values in (part.split() for part in CSP.split(";"))}
    assert directives["default-src"] == ["'none'"] and directives["script-src"] == ["'self'"], directives
    assert not {"https:", "http:", "*"} & set(directives["img-src"] + directives["connect-src"]), directives
    html = (ROOT / "dist/index.html").read_text(encoding="utf-8")
    scripts = re.findall(r"<script\b([^>]*)>(.*?)</script>", html, re.S)
    assert scripts and all("src=" in attrs and not body.strip() for attrs, body in scripts), scripts
    assert not re.search(r"<[^>]+\son\w+\s*=", html), "inline event handler"
    print("policy passed")


def prepare(context, url, prefs=None):
    """Records every request that leaves the loopback server. None may get further than this."""
    outside = []

    def route(handler):
        if handler.request.url.startswith((url, "data:", "blob:")):
            handler.continue_()
        else:
            outside.append(handler.request.url)
            handler.abort()

    context.route("**/*", route)
    page = context.new_page()
    page.set_default_timeout(5000)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.add_init_script(f"const REPLY = {json.dumps(REPLY)};" + SCRIPT)
    if prefs:
        page.add_init_script(f"localStorage.dermes_ui_prefs_v1 = {json.dumps(json.dumps(prefs))};")
    page.goto(url)
    return page, outside, errors


def first_paint(browser, url):
    for scheme, prefs, expected in [
        ("light", {"theme": "dark", "fontScale": "compact"},
         {"dark": True, "scheme": "dark", "theme": "dark", "font": "compact"}),
        ("dark", {"theme": "light"}, {"dark": False, "scheme": "light", "theme": "light", "font": None}),
        ("dark", None, {"dark": True, "scheme": "dark", "theme": "system", "font": None}),
    ]:
        context = browser.new_context(color_scheme=scheme)
        page, _, errors = prepare(context, url, prefs)
        assert page.evaluate("firstPaint") == expected, (prefs, page.evaluate("firstPaint"))
        assert not errors, errors
        context.close()
    print("first_paint passed")


def images(browser, url, enforced):
    # Without the CSP the renderer alone has to keep remote images from loading
    context = browser.new_context(viewport={"width": 1180, "height": 900}, bypass_csp=not enforced)
    page, outside, errors = prepare(context, url)
    page.get_by_title("切换侧栏 (⌘B)").click()
    page.locator("nav[data-level=threads]").get_by_title("Palette 0", exact=True).click()
    main = page.locator("main")
    expect(main.get_by_text("history sample")).to_be_visible()
    expect(main.get_by_text("highlighted").last).to_be_visible()

    pixel = main.get_by_alt_text("inline pixel")
    expect(pixel).to_be_visible()
    until(page, "document.querySelector('main img')?.naturalWidth === 1")
    # The only <img> is the inline one. Remote, text/html and script sources never reach the DOM.
    expect(main.locator("img")).to_have_count(1)
    expect(main.get_by_text("not an image")).to_be_visible()
    assert not main.locator("a", has_text="data link").get_attribute("href")

    for name, target in [
        ("chart", "https://example.com/a.png?ctx=secret"),
        ("在浏览器中查看外部图片", "https://tracker.example/b.png"),
        ("by reference", "http://plain.example/c.png"),
        ("badge", "https://img.example/badge.svg"),
    ]:
        button = main.get_by_role("button", name=name)
        expect(button).to_contain_text(target.split("/")[2])
        expect(button).to_have_attribute("title", re.compile(re.escape(target)))
        assert page.evaluate("opened.length") == 0
        button.click()
        assert page.evaluate("opened.splice(0)") == [target]

    editor = main.locator("textarea")
    attach(editor)
    editor.fill("look")
    editor.press("Enter")
    sent = main.get_by_alt_text("attachment")
    expect(sent).to_be_visible()
    until(page, "document.querySelector('main img[alt=attachment]')?.naturalWidth === 1")

    assert not outside, outside
    assert page.url == url and not errors, errors
    assert page.evaluate("violations") == [], page.evaluate("violations")
    if enforced:
        blocked(page, outside)
    context.close()
    print("images", "with CSP" if enforced else "without CSP", "passed")


def blocked(page, outside):
    """The policy itself, in case something gets past the renderer."""
    page.evaluate("""() => {
      const script = document.createElement("script");
      script.textContent = "window.injected = true";
      const image = document.createElement("img");
      image.src = "https://example.com/leak.png";
      document.body.append(script, image);
      fetch("https://example.com/leak").catch(() => {});
      // Code run by the debugger is exempt from the eval rule, a timer callback is not
      setTimeout(() => {
        try { window.evaluated = String(eval("1")); } catch (error) { window.evaluated = error.name; }
      });
    }""")
    until(page, "violations.length >= 4 && window.evaluated")
    found = {entry.split()[0] for entry in page.evaluate("violations")}
    assert found == {"script-src-elem", "script-src", "img-src", "connect-src"}, found
    assert page.evaluate("window.injected === undefined")
    assert page.evaluate("window.evaluated") == "EvalError"
    assert not outside, outside


if __name__ == "__main__":
    handler = partial(Strict, directory=str(ROOT / "dist"))
    with Server(("127.0.0.1", 0), handler) as server, sync_playwright() as pw, open_browser(pw) as browser:
        Thread(target=server.serve_forever, daemon=True).start()
        address = f"http://127.0.0.1:{server.server_port}/"
        policy()
        first_paint(browser, address)
        images(browser, address, enforced=True)
        images(browser, address, enforced=False)
