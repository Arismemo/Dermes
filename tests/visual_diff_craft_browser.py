"""Doc 26. Production bundle with synthetic streams and checkpoint previews."""
from functools import partial
from threading import Thread

from playwright.sync_api import expect, sync_playwright
from agentic_ux_browser import MOCK as STREAM
from browser_support import ROOT, Quiet, Server, open_browser
from session_browser import attach
from security_browser import PIXEL
from workspace_browser import shot

MOCK = STREAM + r"""
window.opened = [];
const visualInvoke = window.__TAURI_INTERNALS__.invoke;
window.__TAURI_INTERNALS__.invoke = async (cmd, args={}) => {
  if (cmd === "open_external_url") { opened.push(args.url); return; }
  if (cmd === "fetch_checkpoint_diff") return {permit:471, truncated:false, stat:"", diff:[
    "--- a/a.ts", "+++ b/a.ts", "@@ -1 +1 @@", "-const a = 0;", "+const a = 1;",
    "--- a/src/b.rs", "+++ b/src/b.rs", "@@ -9,3 +12,3 @@",
    "- const port = 8641;", "+ const port = 8642;", " unchanged",
    "-"+"x".repeat(600)+" = 1", "+"+"x".repeat(600)+" = 2"
  ].join("\n")};
  return visualInvoke(cmd,args);
};
window.editFiles = () => {
  for (const path of ["a.ts","src/b.rs"]) {
    emit("tool_call_started",{name:"edit_file",arguments:JSON.stringify({path}),callId:path});
    emit("tool_call_finished",{callId:path,output:"ok"});
  }
};
"""


def load(page, url):
    page.add_init_script(MOCK)
    page.goto(url)
    page.wait_for_function("records.some(r=>r.cmd==='fetch_sessions_page')")


def sidebar(page, url):
    load(page, url)
    pinned = page.locator('[data-sidebar-shell="pinned"]')
    page.keyboard.press("Meta+b")
    expect(pinned).to_be_visible()
    page.reload()
    expect(pinned).to_be_visible()
    page.add_init_script("window.dayZero=true")
    page.reload()
    page.wait_for_function("records.some(r=>r.cmd==='fetch_sessions_page')")
    expect(page.locator("main h1")).to_have_text("Hermes")
    expect(page.locator("nav,main header button:visible")).to_have_count(0)
    page.close()
    print("AC-V110-10 pinned on reload, ignored on empty single-agent landing")


def check(page, url):
    load(page, url)
    text = page.locator("main textarea")
    main = page.locator("main")
    press = page.keyboard.press
    text.evaluate("e=>window.original=e")

    def send(prompt):
        text.fill(prompt)
        text.press("Enter")

    def no_edit():
        text.press("ArrowUp")
        expect(page.locator("dialog[open]")).to_have_count(0)

    no_edit()
    send("/theme light")
    send("/theme warm")
    press("Meta+b")
    pinned = page.locator('[data-sidebar-shell="pinned"]')
    expect(main).to_have_css("background-color", "rgb(250, 249, 245)")
    expect(pinned).to_have_css("background-color", "rgba(243, 241, 234, 0.8)")
    press("Meta+b")
    page.mouse.move(4, 120)
    expect(page.locator('[data-sidebar-shell="floating"]')).to_have_css("background-color", "rgba(248, 246, 240, 0.9)")
    page.mouse.move(600, 300)
    press("Meta+b")
    send("Review the changes")
    page.wait_for_function("turns.length===1")
    lines = "\n".join(f"const variable_{i} = {i};" for i in range(1, 61))
    reply = f"Review details\n\n```js\n{lines}\n```\n\n```\nplain\n```\n\n![inline]({PIXEL})\n\n![chart](https://example.com/chart.png)"
    page.evaluate("s=>{editFiles();finish(s)}", reply)
    code = main.locator("[data-code-block]").first
    scroll = code.locator("[data-code-scroll]")
    expect(code).to_have_css("background-color", "rgb(243, 239, 230)")
    expect(scroll.locator(":scope > div").first).to_have_css("background-color", "rgb(234, 228, 215)")
    expect(main.locator("[data-plain-code]")).to_have_css("color", "rgb(36, 34, 30)")
    send("/theme dark")
    expect(main).to_have_css("background-color", "rgb(25, 24, 22)")
    expect(pinned).to_have_css("background-color", "rgba(20, 19, 17, 0.85)")
    expect(code).to_have_css("background-color", "rgb(28, 28, 30)")
    send("/theme light")
    send("/theme neutral")
    expect(code).to_have_css("background-color", "rgb(28, 28, 30)")
    send("/theme warm")
    expect(scroll).to_have_css("max-height", "360px")
    expect(scroll.locator("pre > div")).to_have_count(60)
    toggle = code.locator("button[aria-expanded]")
    expect(toggle).to_have_text("展开全部 60 行")
    press("Meta+f")
    bar = page.locator("[data-find-bar]")
    bar.locator("input").fill("variable_55")
    expect(bar).to_contain_text("1/1")
    assert scroll.evaluate("""el=>{
      const head=el.firstElementChild.getBoundingClientRect(), box=el.getBoundingClientRect();
      const hit=el.querySelector("pre").children[54].getBoundingClientRect();
      return el.scrollTop>0 && Math.abs(head.top-box.top)<1 && hit.top>=head.bottom &&
        hit.bottom<=box.bottom && hit.bottom<=document.querySelector("[data-message-list]").getBoundingClientRect().bottom;
    }""")
    shot(page, "warm-code-find")
    press("Escape")
    toggle.click()
    expect(scroll).to_have_css("max-height", "none")
    toggle.click()
    expect(scroll).to_have_css("max-height", "360px")
    print("AC-V110-01–03 paper, translucent sidebar, adaptive code, sticky header and nested find")

    modal = page.locator("body > dialog[data-image-lightbox][open]")
    main.get_by_role("button", name="chart").click()
    assert page.evaluate("opened") == ["https://example.com/chart.png"]
    expect(modal).to_have_count(0)
    main.get_by_alt_text("inline", exact=True).click()
    expect(modal).to_be_visible()
    expect(modal).to_have_css("transition-duration", "0.13s, 0.13s")
    press("=")
    expect(modal.locator("output")).to_have_text("125%")
    press("0")
    expect(modal.locator("output")).to_have_text("100%")
    for _ in range(3):
        press("-")
    expect(modal.locator("output")).to_have_text("50%")
    press("Escape")
    page.emulate_media(reduced_motion="reduce")
    print("AC-V110-04–05 inline preview, zoom and external image isolation")

    card = main.locator("[data-walkthrough]")
    card.locator("[aria-expanded]").click()
    card.locator("li button", has_text="src/b.rs").click()
    sheet = page.locator("dialog[open]")
    expect(sheet).to_have_css("transition-duration", "0s")
    selected = sheet.locator('button[aria-pressed=true] bdi')
    expect(selected).to_have_text("src/b.rs")
    press("[")
    expect(selected).to_have_text("a.ts")
    press("]")
    expect(selected).to_have_text("src/b.rs")
    sheet.get_by_text("a.ts", exact=True).click()
    expect(selected).to_have_text("a.ts")
    press("]")
    expect(selected).to_have_text("src/b.rs")
    expect(sheet.locator("[data-word-change]")).to_have_text(["8641", "8642"])
    expect(sheet.locator("[data-diff-line=del]").first.locator("[data-old]")).to_have_attribute("data-old", "9")
    expect(sheet.locator("[data-diff-line=add]").first.locator("[data-new]")).to_have_attribute("data-new", "12")
    expect(sheet.locator("[data-diff-line=context] [data-new]")).to_have_attribute("data-new", "13")
    shot(page, "paired-diff")
    sheet.locator("pre code").evaluate("""el=>{
      const r=document.createRange(); r.selectNodeContents(el);
      getSelection().removeAllRanges(); getSelection().addRange(r);
    }""")
    press("ControlOrMeta+c")
    copied = page.evaluate("navigator.clipboard.readText()")
    assert "- const port = 8641;\n+ const port = 8642;\n unchanged" in copied, copied
    assert not page.evaluate("writes.length")
    press("Escape")
    print("AC-V110-06–07 file jump, bracket navigation, clean copy and bounded highlights")

    main.get_by_text("Review details", exact=True).evaluate("""el=>{
      const r=document.createRange(); r.selectNodeContents(el);
      getSelection().removeAllRanges(); getSelection().addRange(r);
      el.dispatchEvent(new MouseEvent("mouseup",{bubbles:true}));
    }""")
    page.locator("[data-quote-selection]").click()
    no_edit()
    page.locator("[data-draft-quote]").click()
    for value in (" ", "draft", "/", "@"):
        text.fill(value)
        if value == "/":
            expect(main.locator("[data-slash-popover]")).to_be_visible()
        if value == "@":
            expect(main.get_by_text("@coder", exact=True)).to_be_visible()
        no_edit()
        expect(text).to_have_value(value)
    text.fill("")
    for key in ("Shift", "Meta", "Control", "Alt"):
        text.press(key + "+ArrowUp")
        expect(sheet).to_have_count(0)
    text.dispatch_event("keydown", {"key": "ArrowUp", "isComposing": True})
    expect(sheet).to_have_count(0)
    text.press("ArrowUp")
    expect(sheet.locator("textarea")).to_have_value("Review the changes")
    expect(sheet.locator("textarea")).to_be_focused()
    expect(text).to_have_count(1)
    assert text.evaluate("e=>e===window.original")
    press("Escape")
    attach(text)
    no_edit()
    send("Inspect attachment")
    page.wait_for_function("turns.length===2")
    no_edit()
    main.locator('img[alt="attachment"]').click()
    expect(modal).to_be_visible()
    page.mouse.move(600, 400)
    page.mouse.wheel(0, -120)
    expect(modal.locator("output")).to_have_text("125%")
    for _ in range(12):
        press("=")
    expect(modal.locator("output")).to_have_text("400%")
    image = modal.locator("img")
    image.hover()
    page.mouse.down()
    page.mouse.move(650, 460)
    page.mouse.up()
    assert image.evaluate("e=>new DOMMatrix(getComputedStyle(e).transform).m41!==0")
    image.dblclick()
    expect(modal.locator("output")).to_have_text("100%")
    press("Escape")
    expect(modal).to_have_count(0)
    assert page.evaluate("cancels===0")
    page.evaluate("finish('Inspection complete')")
    expect(main).to_contain_text("Inspection complete")
    text.press("ArrowUp")
    expect(sheet.locator("textarea")).to_have_value("Inspect attachment")
    expect(text).to_have_count(1)
    print("AC-V110-04,08 attachment pan, reset and layered Esc, guarded last editable prompt")


if __name__ == "__main__":
    handler = partial(Quiet, directory=str(ROOT / "dist"))
    with Server(("127.0.0.1", 0), handler) as server, sync_playwright() as pw, open_browser(pw) as browser:
        Thread(target=server.serve_forever, daemon=True).start()
        url = f"http://127.0.0.1:{server.server_port}/"
        sidebar(browser.new_page(), url)
        page = browser.new_page(viewport={"width": 1210, "height": 860}, permissions=["clipboard-read", "clipboard-write"])
        page.set_default_timeout(5000)
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        check(page, url)
        assert not errors, errors
