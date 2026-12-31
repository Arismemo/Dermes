"""Doc 18. Chromium renderer only, with isolated per-case storage and mock IPC."""
from functools import partial
from pathlib import Path
from threading import Thread
from playwright.sync_api import expect, sync_playwright
from browser_support import Server, open_browser
from workspace_browser import Quiet, WORKSPACE, shot

SCRIPT = WORKSPACE + r"""
const originalInvoke = window.__TAURI_INTERNALS__.invoke;
const nodes = [
  {id:"node",name:"Local",model:"test",baseUrl:"http://localhost:8642",transportMode:"auto"},
  {id:"remote",name:"Second",model:"test",baseUrl:"http://localhost:18642",hasApiKey:true,
   hasSshTunnel:true,workspaceSshTarget:"opaque",transportMode:"responses"}
];
window.syncs = [];
window.edits = [];
const boot = () => ({activeProfileId:node,profiles:[...nodes],systemLocale:window.osLocale});
window.__TAURI_INTERNALS__.invoke = async (cmd,args={}) => {
  if (cmd==='get_bootstrap_state') return boot();
  if (cmd==='sync_native_preferences') {syncs.push(args); return;}
  if (cmd==='open_config_in_editor') {window.configOpened=(window.configOpened||0)+1; return;}
  if (cmd==='reveal_hermes_home_in_finder') {
    if (window.revealFailure) throw "没有权限执行此操作";
    window.revealed=(window.revealed||0)+1; return;
  }
  if (cmd==='upsert_profile_config') {
    const i=args.input;
    edits.push(i);
    if(i.isNew) nodes.push({id:i.id,name:i.name,baseUrl:i.baseUrl});
    return boot();
  }
  if (cmd==='delete_profile_config') {
    const index=nodes.findIndex(n=>n.id===args.profileId);
    if(index<0 || node===args.profileId) throw Error("unsafe delete");
    nodes.splice(index,1);
    return boot();
  }
  if (cmd==='switch_profile') {
    node=args.profileId;
    window.remote=node==='remote';
    return {...health,activeTransport:"api",latencyMs:13};
  }
  if (cmd==='send_message') {
    const emit=(type,data={})=>args.onEvent.onmessage({type,...data});
    calls.push({cmd,payload:args.payload});
    emit('started',{sessionId:args.payload.sessionId,runId:'r',responseId:''});
    emit('reasoning_delta',{delta:"trace-proof"});
    emit('text_delta',{delta:"reply\n\n~~~js\nconst test = 1\n~~~"});
    if(window.hold) await new Promise(resolve=>window.finish=resolve);
    emit('completed',{sessionId:args.payload.sessionId,responseId:'',runId:'r',incomplete:false});
    return;
  }
  return originalInvoke(cmd,args);
};
"""


def start(page, flags=""):
    page.add_init_script(SCRIPT + flags)
    page.goto(url)
    page.wait_for_function("records.some(r=>r.cmd==='fetch_sessions_page') && syncs.length>0")
    return page.locator("main textarea"), page.get_by_role("dialog")


def placement(page):
    _, dialog = start(page)
    press = page.keyboard.press
    gear = page.locator("nav button:has(svg.lucide-settings)")
    press("Meta+b")
    for width, sizes in [(1200, [152, 220]), (800, [52, 208]), (700, [700])]:
        page.set_viewport_size({"width": width, "height": 740})
        if width == 700:
            expect(page.locator("nav")).to_have_count(0)
            press("Meta+b")
        expect(page.locator("nav")).to_have_count(len(sizes))
        for i, size in enumerate(sizes):
            expect(page.locator("nav").nth(i)).to_have_css("width", f"{size}px")
        expect(gear).to_have_count(1)
        assert page.locator("nav").evaluate_all("els=>els.map(e=>e.offsetWidth)") == sizes
        assert gear.bounding_box()["y"] > 650
        gear.click()
        expect(dialog).to_be_visible()
        press("Escape")
        if width == 700:
            if page.locator("nav[data-level=threads]").count():
                page.get_by_title("返回身份空间").click()
            expect(gear).to_have_count(1)
            page.locator('[data-space="default"]').click()
            expect(page.locator("nav[data-level=threads] .lucide-settings")).to_have_count(1)
            gear.click()
            expect(dialog).to_be_visible()
            press("Escape")
    page.set_viewport_size({"width": 1200, "height": 740})
    expect(page.locator("nav")).to_have_count(2)
    expect(page.locator("nav .lucide-sliders-horizontal")).to_have_count(1)
    press("Meta+b")
    expect(page.locator("nav")).to_have_count(0)
    page.mouse.move(3, 110)
    expect(gear).to_have_count(1)
    gear.click()
    expect(dialog).to_be_visible()
    expect(page.locator("aside")).to_have_count(0)


def single(page):
    _, dialog = start(page, "window.dayZero=true;")
    page.keyboard.press("Meta+b")
    expect(page.locator("nav")).to_have_css("width", "224px")
    page.locator("nav button:has(.lucide-settings)").click()
    expect(dialog).to_be_visible()
    dialog.locator("[data-font-option=compact]").click()
    expect(page.locator("nav")).to_have_css("width", "224px")


def appearance(page):
    editor, dialog = start(page, "window.osLocale='ja-JP';")
    press = page.keyboard.press
    expect(page.locator("html")).to_have_attribute("lang", "ja")
    press("Meta+b")
    press("Meta+,")
    expect(dialog).to_contain_text("環境設定")
    for lang, title, hint, placeholder in [
        ("en", "Preferences", "New Chat (⌘N)", "Message Hermes..."),
        ("zh-CN", "偏好设置", "新建对话 (⌘N)", "发消息给 Hermes..."),
        ("ja", "環境設定", "新規チャット (⌘N)", "Hermes にメッセージを送信..."),
    ]:
        dialog.locator("select").select_option(lang)
        expect(dialog).to_have_attribute("aria-label", title)
        expect(page.locator("html")).to_have_attribute("lang", lang)
        expect(page.locator("nav").get_by_title(hint)).to_have_count(1)
        expect(editor).to_have_attribute("placeholder", placeholder)
        page.wait_for_function("lang=>syncs.at(-1).locale===lang", arg=lang)
    def theme(mode, system, expected):
        page.emulate_media(color_scheme=system)
        dialog.locator(f"[data-theme-option={mode}]").click()
        dark = expected == "dark"
        expect(page.locator("html")).to_have_css("color-scheme", expected)
        assert page.evaluate("document.documentElement.classList.contains('dark')") == dark
        assert page.locator(".sidebar-resizer").first.evaluate(
            "e=>getComputedStyle(e,'::after').backgroundColor") == ("rgb(255, 255, 255)" if dark else "rgb(0, 0, 0)")
    for os_theme, computed in [("dark", "rgb(255, 255, 255)"), ("light", "rgb(0, 0, 0)")]:
        page.emulate_media(color_scheme=os_theme)
        assert page.locator(".sidebar-resizer").first.evaluate(
            "e=>getComputedStyle(e,'::after').backgroundColor") == computed
    theme("light", "dark", "light")
    theme("system", "dark", "dark")
    page.emulate_media(color_scheme="light")
    expect(page.locator("html")).to_have_css("color-scheme", "light")
    theme("dark", "light", "dark")
    shot(page, "settings-dark-ja")
    page.wait_for_function("syncs.at(-1).theme==='dark'")
    # With the module blocked, only the synchronous head script can set the first paint and html[lang].
    page.route("**/assets/*.js", lambda route: route.abort())
    page.reload()
    expect(page.locator("#root")).to_be_empty()
    expect(page.locator("html")).to_have_css("color-scheme", "dark")
    expect(page.locator("html")).to_have_attribute("lang", "ja")


def commands(page):
    editor, dialog = start(page)
    press = page.keyboard.press
    for word in ["settings", "设置"]:
        press("Meta+k")
        search = page.locator("input[type=text]")
        search.fill(word)
        expect(page.get_by_text("编辑 config.toml", exact=False)).to_have_count(1)
        expect(page.locator('button[aria-current=true]')).to_contain_text("偏好设置")
        search.press("Enter")
        expect(dialog).to_be_visible()
        press("Meta+m")
        expect(page.locator("input[type=text]")).to_have_count(0)
        press("Escape")
    press("Meta+Shift+,")
    page.wait_for_function("window.configOpened===1")
    for command in ["/settings", "/prefs"]:
        editor.fill(command)
        editor.press("Enter")
        expect(dialog).to_be_visible()
        if command == "/settings":
            expect(dialog.get_by_role("tab")).to_have_count(4)
            box = dialog.bounding_box()
            assert box["width"] == 780 and box["height"] == 580, box
            rail = dialog.locator("[data-settings-rail]").bounding_box()
            assert rail["width"] == 196, rail
            rects = []
            for idx in (0, 1, 2, 3, 0):
                dialog.get_by_role("tab").nth(idx).click()
                rects.append(dialog.evaluate("""el => {
                  const r = el.getBoundingClientRect();
                  const f = el.querySelector('[data-update-footer]').getBoundingClientRect();
                  return { top: r.top, height: r.height, footerTop: f.top };
                }"""))
            for key in ("top", "height", "footerTop"):
                vals = [r[key] for r in rects]
                assert max(vals) - min(vals) < 1, (key, vals)
            # Narrow viewports (700px and 680x460): zero horizontal overflow across all 4 tabs
            for vw, vh in [(700, 740), (680, 460)]:
                page.set_viewport_size({"width": vw, "height": vh})
                for idx in range(4):
                    dialog.get_by_role("tab").nth(idx).click()
                    overflow = dialog.evaluate("el => el.scrollWidth - el.clientWidth")
                    assert overflow <= 0, (vw, vh, idx, overflow)
            page.set_viewport_size({"width": 1200, "height": 800})
        press("Escape")
    pop = page.locator("[data-slash-popover]")
    editor.fill("/th")
    expect(pop).to_be_visible()
    expect(pop.locator("[aria-selected=true]")).to_contain_text("/theme")
    expect(pop.locator("[aria-selected=true]")).to_contain_text("light-neutral | light-warm | dark-neutral | dark-warm | system")
    editor.press("Tab")
    expect(editor).to_have_value("/theme ")

    def check_menu(current):
        expect(pop.locator("[role=option]")).to_have_count(5)
        expect(pop.get_by_text("✓ 当前", exact=True)).to_have_count(1)
        active = pop.locator("[data-active=true]")
        expect(active).to_have_count(1)
        expect(active).to_have_attribute("data-slash-command", "/theme " + current)

    check_menu("system")
    for preset, theme, surface in [
        ("dark-warm", "dark", "warm"), ("light-neutral", "light", "neutral"),
        ("light-warm", "light", "warm"), ("system", "system", "warm"),
        ("dark-neutral", "dark", "neutral"),
    ]:
        pop.locator(f"[data-slash-command='/theme {preset}']").click()
        expect(editor).to_have_value("")
        page.wait_for_function("mode=>JSON.parse(localStorage.dermes_ui_prefs_v1).theme===mode", arg=theme)
        expect(page.locator("html")).to_have_attribute("data-surface", surface)
        expect(page.locator("html")).to_have_attribute("data-typography", "sans")
        editor.fill("/theme ")
        check_menu(preset)
    editor.fill("/theme w")
    check_menu("dark-neutral")
    editor.press("Enter")
    expect(editor).to_have_value("")
    expect(page.locator("html")).to_have_attribute("data-surface", "warm")
    for mode, typography in [("warm", "editorial"), ("sans", "sans"), ("serif", "editorial")]:
        editor.fill("/theme " + mode)
        editor.press("Enter")
        expect(editor).to_have_value("")
        expect(page.locator("html")).to_have_attribute("data-typography", typography)
        editor.fill("/theme ")
        check_menu("light-warm")
    editor.fill("/theme neutral")
    editor.press("Enter")
    expect(page.locator("html")).to_have_attribute("data-surface", "neutral")
    expect(page.locator("html")).to_have_attribute("data-typography", "sans")
    for text, mode in [("/theme dark","dark"),("/theme","light"),("/theme auto","system")]:
        editor.fill(text)
        editor.press("Enter")
        page.wait_for_function("mode=>JSON.parse(localStorage.dermes_ui_prefs_v1).theme===mode", arg=mode)
    assert not page.evaluate("calls.some(r=>r.cmd==='send_message')")


def interaction(page):
    editor, dialog = start(page)
    press = page.keyboard.press
    press("Meta+b")
    press("Meta+,")
    dialog.locator("select").select_option("en")
    dialog.get_by_role("tab").nth(1).click()
    dialog.locator("[data-sendkey-option=mod_enter]").click()
    dialog.locator("[data-trace-option=expanded]").click()
    shot(page, "settings-interaction-en")
    # Clicking the shortcut sheet button smoothly closes SettingsModal and opens ShortcutSheetModal
    dialog.locator("[data-open-shortcuts]").click()
    sheet = page.locator("dialog[data-shortcut-sheet]")
    expect(sheet).to_be_visible()
    expect(page.locator("dialog[open]")).to_have_count(1)
    press("Escape")
    expect(sheet).to_have_count(0)
    editor.fill("@cod")
    editor.press("Enter")
    expect(editor).to_have_value("@coder ")
    editor.fill("first")
    editor.press("Enter")
    expect(editor).to_have_value("first\n")
    editor.evaluate("""el=>el.dispatchEvent(new KeyboardEvent('keydown',
      {key:'Enter',metaKey:true,isComposing:true,bubbles:true}))""")
    assert not page.evaluate("calls.some(r=>r.cmd==='send_message')")
    page.evaluate("window.hold=true")
    editor.fill("first\nsecond")
    editor.press("Meta+Enter")
    page.wait_for_function("!!window.finish")
    expect(page.get_by_text("trace-proof")).to_be_visible()
    assert page.evaluate("calls.filter(r=>r.cmd==='send_message').map(r=>r.payload.prompt)") == ["first\nsecond"]
    press("Meta+,")
    dialog.get_by_role("tab").nth(2).click()
    expect(dialog.get_by_text("Add Node")).to_be_disabled()
    press("Escape")
    assert not page.evaluate("calls.some(r=>r.cmd==='cancel_stream')")
    page.evaluate("finish()")
    expect(page.locator("pre.chat-code-scale")).to_be_visible()
    press("Meta+,")
    for scale, prose, code in [("compact","13px","11.5px"),("comfortable","16px","13.5px"),("default","14.5px","12.5px")]:
        dialog.locator(f"[data-font-option={scale}]").click()
        expect(editor).to_have_css("font-size", prose)
        for bubble in page.locator("main div.chat-prose-scale").all():
            expect(bubble).to_have_css("font-size", prose)
        expect(page.locator("pre.chat-code-scale")).to_have_css("font-size", code)
        expect(page.locator("nav[data-level=spaces]")).to_have_css("width", "152px")
        expect(page.locator("nav[data-level=threads]")).to_have_css("width", "220px")
    page.reload()
    expect(editor).to_have_attribute("placeholder", "Message Hermes...")
    editor.fill("ctrl")
    editor.press("Control+Enter")
    page.wait_for_function("calls.some(r=>r.cmd==='send_message' && r.payload.prompt==='ctrl')")
    # Empty-text attachment submission keeps model payload invariant across UI languages while localizing the bubble.
    snippet = "\n".join(f"line {i}" for i in range(22))
    for lang, expected_bubble in [("en", "Review these attachments"), ("zh-CN", "看一下这些内容")]:
        press("Meta+,")
        dialog.locator("select").select_option(lang)
        press("Escape")
        editor.evaluate(
            """(el, text) => {
              const dt = new DataTransfer();
              dt.setData('text/plain', text);
              el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
            }""",
            snippet,
        )
        expect(page.locator("button[data-pasted]")).to_have_count(1)
        editor.press("Meta+Enter")
        expect(page.locator("main [data-user-bubble]").last).to_have_text(expected_bubble)
    implicit_prompts = page.evaluate("calls.filter(r=>r.cmd==='send_message').slice(-2).map(r=>r.payload.prompt)")
    assert len(implicit_prompts) == 2 and implicit_prompts[0] == implicit_prompts[1], implicit_prompts
    assert "看一下这些内容" not in implicit_prompts[0]


def nodes(page):
    _, dialog = start(page)
    press = page.keyboard.press
    page.evaluate("dispatchEvent(new Event('dermes-settings'))")
    dialog.get_by_role("tab").nth(2).click()
    # Healthy connection keeps 4-step diagnostics collapsed by default
    expect(dialog.locator('[data-nodes-status-dot="online"]')).to_be_visible()
    expect(dialog.locator("[data-doctor-toggle]")).to_have_attribute("aria-expanded", "false")
    expect(dialog.locator("[data-step]")).to_have_count(0)
    expect(dialog.get_by_text("在 Finder 中打开", exact=False)).to_be_visible()
    remote = dialog.locator('[data-profile-row=remote]')
    remote.get_by_title("编辑").click()
    expect(dialog.locator("[name=id]")).to_be_disabled()
    expect(dialog.locator("select")).to_have_value("responses")
    for name in ["apiKey", "sshTunnel"]:
        field = dialog.locator(f"[name={name}]")
        expect(field).to_have_value("")
        expect(field).to_have_attribute("type", "password")
    dialog.locator("[name=name]").fill("Revised Node")
    dialog.get_by_text("保存节点").click()
    page.wait_for_function("edits.length===1")
    assert page.evaluate("edits[0].apiKey===null && edits[0].sshTunnel===null && edits[0].expectedSshTarget==='opaque'")
    remote.get_by_title("删除").click()
    expect(remote).to_contain_text("确认删除")
    press("Escape")
    expect(remote).not_to_contain_text("确认删除")
    dialog.get_by_text("新增节点").click()
    dialog.locator("[name=name]").fill("Test")
    dialog.locator("[name=id]").fill("test-a")
    dialog.get_by_text("保存节点").click()
    added = dialog.locator('[data-profile-row=test-a]')
    expect(added).to_be_visible()
    added.get_by_title("删除").click()
    added.get_by_text("确认删除").click()
    expect(added).to_have_count(0)
    remote.get_by_text("Second").click()
    expect(remote).to_contain_text("API · 13ms")
    expect(remote.get_by_title("删除")).to_have_count(0)
    expect(dialog.get_by_text("在 Finder 中打开", exact=False)).to_have_count(0)
    shot(page, "settings-nodes")
    remote.get_by_title("编辑").click()
    press("Escape")
    expect(remote).to_be_visible()
    press("Escape")
    expect(dialog).to_have_count(0)


def reveal_error(page):
    # A rejected reveal goes through the translation table, so the English
    # interface shows the English sentence, not the raw Chinese message.
    _, dialog = start(page)
    page.evaluate("dispatchEvent(new Event('dermes-settings'))")
    dialog.locator("select").select_option("en")
    dialog.get_by_role("tab").nth(2).click()
    page.evaluate("window.revealFailure=true")
    dialog.locator("button", has_text="~/.hermes").click()
    expect(dialog).to_contain_text("Permission denied for this operation")
    expect(dialog).not_to_contain_text("没有权限")


if __name__ == "__main__":
    handler = partial(Quiet, directory=str(Path(__file__).resolve().parents[1] / "dist"))
    with Server(("127.0.0.1", 0), handler) as server, sync_playwright() as pw, open_browser(pw) as browser:
        url = f"http://127.0.0.1:{server.server_port}/"
        Thread(target=server.serve_forever, daemon=True).start()
        failures = []
        for case in (placement, single, appearance, commands, interaction, nodes, reveal_error):
            page = browser.new_page(viewport={"width":1200, "height":800}, reduced_motion="reduce")
            page.set_default_timeout(5000)
            errors = []
            page.on("pageerror", lambda error: errors.append(str(error)))
            try:
                case(page)
                assert not errors, errors
                print(case.__name__, "passed")
            except Exception as error:
                failures.append(error)
                print(case.__name__, "failed", error, errors)
                shot(page, "settings-failure-" + case.__name__)
            finally:
                page.close()
        if failures:
            raise ExceptionGroup("Settings failures", failures)
