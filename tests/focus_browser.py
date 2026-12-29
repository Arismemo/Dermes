"""Pointer clicks, dialog focus return and explicit Tab navigation in the production UI."""
from functools import partial
from threading import Thread

from playwright.sync_api import expect, sync_playwright

from agentic_ux_browser import MOCK
from browser_support import ROOT, Quiet, Server, open_browser


def unframed(control):
    # Include the actual values in failures. A transparent/none outline can still have a color.
    style = control.evaluate("""el => {
        const s = getComputedStyle(el);
        return [s.outlineStyle, s.outlineWidth, s.outlineColor, s.boxShadow];
    }""")
    assert style[0] == "none" and style[3] == "none", (control, style)


def check(page, url, theme, surface, stroke):
    page.set_default_timeout(6000)
    page.add_init_script(MOCK + f"""
        localStorage.dermes_ui_prefs_v1 = JSON.stringify({{
            theme: '{theme}', surfaceStyle: '{surface}', language: 'zh-CN'
        }});
    """)
    page.goto(url)
    page.wait_for_function("records.some(r=>r.cmd==='fetch_sessions_page')")
    press = page.keyboard.press
    dialog = page.get_by_role("dialog")

    def pointer_mode():
        assert not page.evaluate("document.documentElement.hasAttribute('data-keyboard-nav')")
        # WebKit doesn't always focus a clicked button. Also check the actual focus recipient.
        active = page.locator(":focus:not(dialog, [role=dialog], body)")
        if active.count():
            unframed(active)

    def click(control):
        control.click()
        unframed(control)
        pointer_mode()

    def close():
        press("Escape")
        expect(dialog).to_have_count(0)
        pointer_mode()

    def tab_to(key, control):
        press(key)
        expect(control).to_be_focused()
        expect(control).to_have_css("outline-style", "solid")
        expect(control).to_have_css("outline-width", "1px")
        expect(control).to_have_css("outline-color", stroke)
        expect(control).to_have_css("box-shadow", "none")

    page.get_by_title("切换侧栏 (⌘B)").click()
    row = page.get_by_title("Palette 0", exact=True)
    row.click(button="right")
    actions = dialog.locator("button")
    expect(actions.first).to_be_focused()
    pointer_mode()
    press("ArrowDown")
    expect(actions.last).to_be_focused()
    pointer_mode()
    close()
    expect(row).to_be_focused()
    unframed(row)

    gear = page.get_by_title("偏好设置 (⌘,)")
    click(gear)
    expect(dialog).to_be_visible()
    click(dialog.locator("[data-font-option=compact]"))
    for key in ("ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "x"):
        press(key)
        pointer_mode()
    language = dialog.locator("#dermes-lang-select")
    click(language)
    language.select_option("zh-CN")
    pointer_mode()
    click(dialog.get_by_role("checkbox"))
    click(dialog.get_by_role("tab").nth(1))
    click(dialog.locator("[data-sendkey-option=enter]"))
    press("Tab")
    close()
    unframed(gear)
    click(gear)
    page.mouse.click(5, 5)
    expect(dialog).to_have_count(0)
    pointer_mode()
    click(gear)
    dialog.get_by_role("button", name="关闭", exact=True).click()
    expect(dialog).to_have_count(0)
    pointer_mode()

    inspector = page.get_by_title("智能体档案台 (⌘I)")
    click(inspector)
    # The inspector wraps at both ends, even on macOS with button tabbing disabled.
    expect(dialog.locator("textarea")).to_be_visible()
    first = dialog.locator("[data-identity=default]")
    tab_to("Tab", first)
    tab_to("Shift+Tab", dialog.locator("button:enabled").last)
    tab_to("Tab", first)
    for i in (1, 2, 3, 0):
        click(dialog.get_by_role("tab").nth(i))
    close()
    unframed(inspector)

    text = page.locator("main textarea")
    expect(text).to_have_count(1)
    text.fill("/pl")
    page.locator("[data-slash-popover]").get_by_text("/plan", exact=True).click()
    plan = page.locator("[data-plan-mode]")
    expect(plan).to_be_visible()
    plan.click()
    pointer_mode()
    text.fill("Review")
    page.locator("[data-composer-card] button:has(svg.lucide-arrow-up)").click()
    page.wait_for_function("!!window.approve")
    page.evaluate("approve('session')")
    page.get_by_text("本会话允许", exact=True).click()
    grants = page.locator("[data-session-grants] summary")
    # Focus on a child control must not outline the entire composer.
    card = page.locator("[data-composer-card]")
    page.locator("main header").click()

    def settled_border():
        return card.evaluate("""el => {
            el.getAnimations().forEach(a => a.finish());
            return getComputedStyle(el).borderColor;
        }""")

    border = settled_border()
    click(grants)
    assert settled_border() == border
    expect(page.locator("[data-session-grants]")).to_have_attribute("open", "")
    click(grants)
    page.evaluate("answer => finish(answer)", "| A | B | C | D |\n|---|---|---|---|\n| 1 | 2 | 3 | 4 |")
    # Closing the wide table can restore focus directly to its trigger.
    expand = page.get_by_role("button", name="舒展宽表")
    expand.hover()
    click(expand)
    expect(dialog).to_be_visible()
    press("Tab")
    close()
    unframed(expand)
    if page.context.browser.browser_type.name == "chromium":
        expect(expand).to_be_focused()
        # Move off the message. Its hover-only actions must still be visible to Tab users.
        page.locator("main header").hover()
        copy = page.get_by_role("button", name="复制", exact=True)
        tab_to("Tab", copy)
        expect(copy.locator("..")).to_have_css("opacity", "1")
    page.close()
    print("Pointer and Tab focus passed", theme, surface)


if __name__ == "__main__":
    handler = partial(Quiet, directory=str(ROOT / "dist"))
    with Server(("127.0.0.1", 0), handler) as server, sync_playwright() as pw, open_browser(pw) as browser:
        Thread(target=server.serve_forever, daemon=True).start()
        url = f"http://127.0.0.1:{server.server_port}/"
        for theme, surface, stroke in [
            ("dark", "neutral", "rgb(161, 161, 170)"),
            ("light", "neutral", "rgb(113, 113, 122)"),
            ("light", "warm", "rgb(132, 117, 99)"),
        ]:
            check(browser.new_page(reduced_motion="reduce"), url, theme, surface, stroke)
