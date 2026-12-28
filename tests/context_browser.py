"""M11. Production frontend against synthetic channels. No Downloads or Finder access."""
from functools import partial
from pathlib import Path
from threading import Thread
from playwright.sync_api import sync_playwright, expect
from browser_support import Server, open_browser
from workspace_browser import WORKSPACE, Quiet, shot, attach

MOCK = WORKSPACE + r"""
const prior = window.__TAURI_INTERNALS__.invoke;
window.hold=true;
window.reads=[]; window.writes=[]; window.exports=[]; window.revealed=[];
window.__TAURI_INTERNALS__.invoke=async(cmd,args={})=>{
  if(cmd==='list_session_checkpoints')return {enabled:false,checkpoints:[]};
  if(cmd==='fetch_context_breakdown'){
    reads.push(args);
    if(window.delayRead) await new Promise(r=>window.finishRead=r);
    if(window.absent)return null;
    return {counts:[1400,300,500,writes.length?600:9600,1200],used:writes.length?3900:13000,
            measured:true,limit:64000};
  }
  if(cmd==='compact_bot_session'){
    writes.push(args);
    if(window.rejectWrite) throw Error('private');
    if(window.waitWrite) await new Promise(r=>window.finishWrite=r);
    return '已压缩当前会话的上下文';
  }
  if(cmd==='export_thread_markdown'){
    exports.push(args);
    if (window.missingCredential) throw 'archive_redaction_unavailable';
    if (window.rejectSave) throw Error('private');
    return '/synthetic/archive.md';
  }
  if(cmd==='reveal_thread_markdown'){revealed.push(args.path);return;}
  return prior(cmd,args);
};
"""


def check(page, url, mode):
    api = mode in ("api", "remote")
    page.add_init_script(MOCK + f"window.gateway={str(not api).lower()};window.remote={str(mode=='remote').lower()};")
    page.goto(url)
    page.wait_for_function("records.some(r=>r.cmd==='fetch_bots_workspace')")
    main = page.locator("main")
    text = main.locator("textarea")
    dialog = page.get_by_role("dialog", name="上下文构成")
    button = dialog.get_by_role("button", name="立即压缩")
    press = page.keyboard.press

    def command(value):
        text.fill(value)
        text.press("Enter")

    expect(text).to_have_count(1)
    assert page.evaluate("!reads.length && !exports.length")
    command("/ctx")
    expect(dialog).to_contain_text("暂无可用的分类数据")
    press("Escape")
    press("Meta+b")
    page.locator('[data-space="coder"]').click()
    command("核对工作区")
    page.wait_for_function("!!window.proceed")
    page.evaluate("type => emit(type,{inputTokens:824,outputTokens:60,totalTokens:884})",
                  "usage" if api else "session_usage")
    command("/context")
    expect(dialog).to_be_visible()
    if not api:
        expect(button).to_be_disabled()
    press("Escape")
    page.evaluate("proceed()")
    expect(main).to_contain_text("answer 核对工作区")
    main.get_by_role("button", name="执行记录").click()
    token = main.get_by_role("button", name="Tokens:")
    expect(token).to_contain_text("824")
    if not api:
        expect(token).to_contain_text("会话累计")
    attach(text)
    text.fill("未发送草稿")
    if mode == "late":
        page.evaluate("window.delayRead=true")
        token.click()
        page.wait_for_function("!!window.finishRead")
        press("Escape")
        page.locator('[data-space="writer"]').click()
        page.evaluate("finishRead()")
        command("/ctx")
        expect(dialog).not_to_contain_text("9,600")
        press("Escape")
        page.locator('[data-space="coder"]').click()
        expect(text).to_have_value("未发送草稿")
        return
    if mode == "absent":
        page.evaluate("window.absent=true")
    token.click()
    expect(dialog.locator("[data-context-bar] span")).to_have_count(5)
    if api or mode == "absent":
        expect(dialog).to_contain_text("本地估算")
        if api:
            expect(dialog).to_contain_text("824")
            expect(button).to_have_count(0)
            assert page.evaluate("!reads.length")
        else:
            expect(dialog).not_to_contain_text("824")
        shot(page, "m11-" + mode)
    else:
        expect(dialog).to_contain_text("9,600")
        shot(page, "m11-context-" + mode)
        page.evaluate("window.waitWrite=true")
        button.click()
        page.wait_for_function("!!window.finishWrite")
        expect(dialog.get_by_role("button", name="正在压缩")).to_be_disabled()
        if mode == "late-write":
            press("Escape")
            page.locator('[data-space="writer"]').click()
            text.fill("新分身草稿")
            page.evaluate("finishWrite()")
            command("/ctx")
            expect(dialog).not_to_contain_text("3,900")
            press("Escape")
            page.locator('[data-space="coder"]').click()
            expect(text).to_have_value("未发送草稿")
            assert page.evaluate("writes.length===1 && reads.length===2")
            return
        page.evaluate("finishWrite()")
        expect(dialog).to_contain_text("3,900")
        assert page.evaluate("""writes.length===1 && reads.length===3 && [...writes,...reads].every(
          a=>a.profileId==='node'&&a.botId==='coder'&&a.sessionId==='main-coder')""")
        shot(page, "m11-compact-" + mode)
        page.evaluate("window.rejectWrite=true")
        button.click()
        expect(dialog).to_contain_text("未确认压缩")
        assert page.evaluate("writes.length===2 && reads.length===3")
    press("Escape")
    expect(text).to_have_value("未发送草稿")
    text.evaluate("""e=>e.dispatchEvent(new KeyboardEvent('keydown',
      {key:'E',metaKey:true,shiftKey:true,isComposing:true,bubbles:true}))""")
    assert page.evaluate("!exports.length")
    press("Meta+Shift+e")
    reveal = page.get_by_role("button", name="在 Finder 中显示")
    expect(reveal).to_be_visible()
    expect(text).to_have_value("未发送草稿")
    shot(page, "m11-export-" + mode)
    reveal.click()
    assert page.evaluate("revealed[0]==='/synthetic/archive.md'")
    command("/export")
    page.wait_for_function("exports.length===2")
    press("Meta+k")
    page.keyboard.type("context")
    page.get_by_text("查看上下文构成", exact=True).click()
    expect(dialog).to_be_visible()
    press("Escape")
    page.evaluate("window.rejectSave=true")
    press("Meta+k")
    page.keyboard.type("export")
    page.get_by_text("导出当前对话为 Markdown…", exact=True).click()
    expect(page.get_by_text("导出失败", exact=False)).to_be_visible()
    assert page.evaluate("""exports.length===3 && exports.every(x=>x.content.includes('answer 核对工作区') &&
        x.content.includes('@coder') && !x.content.includes('mock body') && !x.content.includes('未发送草稿')) &&
        calls.filter(c=>c.cmd==='send_message').length===1 && !calls.some(c=>['cancel_stream','steer_stream'].includes(c.cmd))""")
    expect(main.get_by_title("移除", exact=True)).to_have_count(2)
    if mode == "light":
        page.evaluate("window.missingCredential=true")
        command("/export")
        expect(page.get_by_text("导出已停止，无法确认内容已脱敏", exact=False)).to_be_visible()
        expect(reveal).to_have_count(0)
        assert page.evaluate("exports.length===4 && revealed.length===1")


if __name__ == "__main__":
    handler = partial(Quiet, directory=str(Path(__file__).resolve().parents[1] / "dist"))
    with Server(("127.0.0.1", 0), handler) as server, sync_playwright() as pw, open_browser(pw) as browser:
        Thread(target=server.serve_forever, daemon=True).start()
        for mode in ("light", "dark", "api", "remote", "absent", "late", "late-write"):
            page = browser.new_page(color_scheme="dark" if mode == "dark" else "light",
                                    viewport={"width": 1020, "height": 720})
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.set_default_timeout(5000)
            check(page, f"http://127.0.0.1:{server.server_port}/", mode)
            assert not errors, errors
            page.close()
            print(mode, "passed", flush=True)
