"""Doc 22. Production UI with synthetic gateway, clipboard and export data."""
from functools import partial
from pathlib import Path
from threading import Thread
from playwright.sync_api import sync_playwright, expect
from browser_support import Quiet, Server, open_browser
from workspace_browser import WORKSPACE, shot

MOCK = WORKSPACE + r"""
window.dayZero = true;
window.gateway = true;
window.percent = 40;
window.turns = [];
window.exports = [];
window.rises=[];
window.composerDrops=[];
const animate = Element.prototype.animate;
Element.prototype.animate = function(frames, options) {
  if (this.matches('[data-user-message]')) rises.push({frames,options});
  if (this.matches('[data-composer-card]')) composerDrops.push({frames,options});
  return animate.call(this, frames, options);
};
const originalInvoke = window.__TAURI_INTERNALS__.invoke;
window.__TAURI_INTERNALS__.invoke = async (cmd, args={}) => {
  if(cmd === 'export_thread_markdown') { exports.push(args); return '/synthetic/turn.md'; }
  if(cmd === 'list_session_checkpoints') return {enabled:false,checkpoints:[]};
  if(cmd === 'compact_bot_session') { window.percent=20; return 'ok'; }
  if(cmd === 'fetch_context_breakdown') {
    window.measured=percent;
    return {used:percent,limit:100,measured:!window.estimated,counts:[0,0,0,percent,0]};
  }
  if(cmd === 'load_remote_session') return {sessionId:args.sessionId,messages:[]};
  if(cmd === 'cancel_stream') {
    if(window.abortBeforeStart) { const abort=window.abortBeforeStart; window.abortBeforeStart=null; abort(); }
    return {localOnly:false};
  }
  if(cmd !== 'send_message') return originalInvoke(cmd,args);
  const {payload:p,onEvent} = args;
  if(window.holdBeforeStart) {
    await new Promise((_,reject)=>{ window.abortBeforeStart=()=>reject(new Error('cancelled before start')); });
  }
  turns.push(p);
  const sessionId=p.sessionId || 'new-'+turns.length;
  window.emit=(type,data={})=>onEvent.onmessage({type,...data});
  emit('started',{sessionId,runId:'test'+turns.length,responseId:''});
  if(window.pause) await new Promise(r=>window.resume=r);
  emit('text_delta',{delta:'answer '+p.prompt.split('\n')[0]+'\n\n```js\nlet x = 1;\n```'});
  emit('completed',{sessionId,responseId:'',runId:'test',incomplete:false});
};
"""


def check(page, url):
    page.add_init_script(MOCK)
    page.goto(url)
    page.wait_for_function("records.some(r=>r.cmd==='fetch_sessions_page')")
    text = page.locator("main textarea")
    main = page.locator("main")
    expect(page.locator("nav,main header button:visible")).to_have_count(0)
    text.evaluate("e=>window.original=e")

    def same():
        expect(text).to_have_count(1)
        assert text.evaluate("e=>e===window.original")

    def send(value):
        text.fill(value)
        text.press("Enter")

    def paste(content, key="ControlOrMeta+v"):
        page.evaluate("s=>navigator.clipboard.writeText(s)", content)
        text.press(key)

    short = "one\ntwo\nthree"
    long = "token=synthetic\n" + "\n".join(f"log {i}" for i in range(24))
    paste(short)
    expect(text).to_have_value(short)
    text.fill("")
    paste(long, "ControlOrMeta+Shift+v")
    expect(text).to_have_value(long)
    text.fill("")
    paste("-----BEGIN RSA PRIVATE KEY-----\n"+long)
    expect(page.get_by_text("检测到私钥", exact=False)).to_be_visible()
    expect(text).to_have_value("")
    paste(long)
    card = page.locator("button[data-pasted]")
    expect(card).to_contain_text("25 行")
    expect(text).to_have_value("")
    card.click()
    same()
    page.get_by_text("展开至输入框", exact=True).click()
    expect(text).to_have_value(long)
    expect(card).to_have_count(0)
    text.fill("")
    paste(long)
    card.click()
    page.locator("dialog textarea").fill(long.replace("log 23", "edited"))
    page.get_by_text("保存", exact=True).click()
    page.evaluate("window.holdBeforeStart=true")
    send("pre-start draft")
    page.wait_for_function("!!window.abortBeforeStart")
    expect(main.locator("[data-submitting-phase='sending']")).to_be_visible()
    expect(main.locator("[data-composer-card] button:has(svg.lucide-square)")).to_be_visible()
    page.keyboard.press("Escape")
    expect(main.locator("[data-submitting-phase]")).to_have_count(0)
    expect(text).to_have_value("pre-start draft")
    expect(card).to_have_count(1)
    same()
    page.evaluate("window.holdBeforeStart=false")
    send("first")
    expect(main).to_contain_text("answer first")
    assert page.evaluate("""composerDrops.length===1 && composerDrops[0].options.duration===220 &&
      composerDrops[0].frames[0].transform.startsWith('translate3d(0,')""")
    page.wait_for_function("""() => {
      const box=document.querySelector('[data-composer-card]');
      return !box.getAnimations().length && getComputedStyle(box).transform==='none';
    }""")
    assert page.evaluate("""rises.length===1 && rises[0].options.duration===210 &&
      rises[0].frames[0].transform.startsWith('translate3d') && rises[0].frames[0].pointerEvents==='none' &&
      rises[0].frames[1].opacity===1""")
    page.wait_for_function("""() => {
      const row=document.querySelector('[data-user-message]');
      const css=getComputedStyle(row);
      return !row.getAnimations().length && css.transform==='none' && css.opacity==='1' &&
        css.pointerEvents==='auto' && css.willChange==='auto';
    }""")
    detail = main.locator("details[data-pasted]")
    detail.locator("summary").click()
    expect(detail.locator("pre")).to_contain_text("edited")
    detail.locator("summary").click()
    send("/export")
    page.wait_for_function("exports.length===1")
    assert page.evaluate("""exports[0].content.includes('<details><summary>粘贴片段') &&
      exports[0].content.includes('[已隐藏敏感内容]') && exports[0].content.includes('edited')
      && !exports[0].content.includes('synthetic') && turns[0].prompt.includes('<pasted_text')""")
    print("AC-E01–04 paste, edit, expand, send, redact")
    pressure = page.locator("[data-pressure]")
    page.wait_for_function("window.measured===40")
    expect(pressure).to_have_count(0)
    page.evaluate("window.percent=78")
    page.emulate_media(reduced_motion="reduce")
    send("second")
    expect(pressure).to_contain_text("78%")
    expect(pressure).to_have_attribute("data-pressure","warn")
    assert page.evaluate("rises.length===1")
    page.emulate_media(reduced_motion="no-preference")
    send("/theme warm")
    expect(page.locator("html")).to_have_attribute("data-typography","editorial")
    expect(main).to_have_css("background-color","rgb(250, 249, 245)")
    assert "New York" in main.locator(".assistant-prose p").first.evaluate("e=>getComputedStyle(e).fontFamily")
    assert "New York" not in main.locator("pre").last.evaluate("e=>getComputedStyle(e).fontFamily")
    shot(page,"editorial-warm")
    send("/theme dark")
    expect(main).to_have_css("background-color","rgb(25, 24, 22)")
    send("/settings")
    page.locator('[data-surface-option="neutral"]').click()
    page.locator('[data-typography-option="sans"]').click()
    page.keyboard.press("Escape")
    send("/theme light")
    expect(page.locator("html")).to_have_attribute("data-surface","neutral")
    print("AC-E06 live warm light, dark and default")

    def edit(value):
        bubble = main.locator("[data-user-bubble]").nth(1)
        bubble.hover()
        main.locator('[data-edit-turn="2"]').click()
        same()
        editor = page.locator("dialog textarea").first
        editor.fill(value)
        editor.press("Meta+Enter")
        expect(main).to_contain_text("answer "+value)

    page.evaluate("window.percent=92")
    edit("revised")
    assert page.evaluate("""turns[2].sessionId == null && turns[2].sessionKey !== turns[1].sessionKey &&
        turns[2].conversationHistory.length===2 && turns[2].conversationHistory[0].content==='first'""")
    expect(pressure).to_have_attribute("data-pressure","critical")
    expect(pressure).to_contain_text("92%")
    pressure.click()
    expect(page.get_by_role("dialog",name="上下文构成")).to_be_visible()
    page.keyboard.press("Escape")
    versions = main.locator("[data-variants]")
    expect(versions).to_have_text("2 / 2")
    page.evaluate("window.percent=100; window.estimated=true")
    versions.locator("button").first.click()
    expect(pressure).to_have_count(0)
    page.wait_for_function("window.measured===100")
    expect(pressure).to_have_count(0)
    page.evaluate("window.percent=92; window.estimated=false")
    expect(versions).to_have_text("1 / 2")
    expect(main).to_contain_text("answer second")
    versions.locator("button").last.click()
    expect(main).to_contain_text("answer revised")
    expect(pressure).to_contain_text("92%")
    assert page.evaluate("rises.length===1")
    send("/compact")
    page.wait_for_function("window.measured===20")
    expect(pressure).to_have_count(0)
    edit("third")
    edit("fourth")
    page.keyboard.press("Meta+b")
    rows = page.locator("nav [data-thread]")
    expect(rows).to_have_count(1)
    expect(versions).to_have_text("4 / 4")
    shot(page,"editorial-versions")
    send("/fork")
    expect(rows).to_have_count(2)
    expect(rows.first).to_contain_text("分支")
    expect(versions).to_have_count(0)
    rows.last.hover()
    rows.last.get_by_role("button", name="在本机归档").click()
    expect(rows).to_have_count(1)
    page.get_by_text("已归档",exact=True).click()
    expect(rows).to_have_count(1)
    rows.first.get_by_role("button",name="恢复到列表").click()
    expect(rows).to_have_count(2)
    rows.last.click(button="right")
    page.get_by_text("删除…",exact=True).click()
    page.get_by_text("确认删除",exact=True).click()
    expect(rows).to_have_count(1)
    expect(rows.first).to_contain_text("分支")
    page.wait_for_function("JSON.parse(localStorage.dermes_threads_v1).length===1")
    assert page.evaluate("JSON.parse(localStorage.dermes_hidden_sessions_v1).length===4")
    print("AC-E07,09–11 pressure, isolated variants, fork, group archive and removal")
    page.evaluate("window.pause=true")
    send("scroll")
    page.wait_for_function("!!window.resume")
    page.evaluate("emit('reasoning_delta',{delta:'thinking'})")
    expect(main).to_contain_text("正在思考 · 1s")
    page.evaluate("emit('text_delta',{delta:'line\\n\\n'.repeat(80)})")
    expect(main).to_contain_text("已思考")
    scroller = main.locator("[data-message-list]")
    page.wait_for_function("document.querySelector('[data-message-list]').scrollTop > 400")
    top = scroller.evaluate("""el=>{
      el.dispatchEvent(new WheelEvent('wheel',{bubbles:true,deltaY:-18}));
      el.scrollTop-=18; return el.scrollTop;
    }""")
    expect(main.locator("[data-scroll-end]")).to_be_visible()
    values = page.evaluate("""async()=>{const s=document.querySelector('[data-message-list]'),values=[];
      for(let i=0;i<10;i++){emit('text_delta',{delta:'more\\n\\n'});
        await new Promise(requestAnimationFrame); values.push(s.scrollTop)}
      return values}""")
    assert values == [top]*10, values
    shot(page,"editorial-detached")
    main.locator("[data-scroll-end]").click()
    page.evaluate("resume()")
    expect(main).to_contain_text("answer scroll")
    trace = main.get_by_role("button",name="已思考")
    label = trace.inner_text()
    trace.click()
    expect(main.locator(".trace-collapse-inner").last).to_contain_text("thinking")
    trace.click()
    expect(main.locator(".trace-collapse-inner").last.locator(":scope > *")).to_have_count(0)
    expect(trace).to_have_text(label)
    expect(main.locator("[data-subagents]")).to_have_count(0)
    same()
    print("AC-E05,08 wheel, ten frames, timing and trace teardown",values)

    # Full-lifecycle streaming animations: thinking_status isolation, headline persistence,
    # tool.generating, post-tool gap spinner, failed tool error badge, and multi-segment thinking.
    page.evaluate("window.pause=true; window.resume=null")
    send("lifecycle")
    page.wait_for_function("!!window.resume")
    page.evaluate("emit('thinking_status',{text:'(ﾉ◕ヮ◕)ﾉ'})")
    expect(main).to_contain_text("(ﾉ◕ヮ◕)ﾉ")
    page.evaluate("emit('reasoning_delta',{delta:'**阶段一：读取配置**\\n'})")
    live_trace = main.locator("button:has([data-trace-summary])").last
    expect(live_trace).to_contain_text("阶段一：读取配置")
    expect(live_trace.locator(".editor-dot")).to_be_visible()
    page.evaluate("emit('reasoning_delta',{delta:'继续检查边界条件而不产生新标题'})")
    expect(live_trace).to_contain_text("阶段一：读取配置")
    page.evaluate("emit('tool_generating',{name:'patch'})")
    expect(live_trace).to_contain_text("正在准备 patch…")
    expect(live_trace.locator("svg.lucide-loader-circle")).to_be_visible()
    page.evaluate("""emit('tool_call_started',{callId:'t_fail',name:'write_file',arguments:'{"path":"src/fail.ts"}'})""")
    expect(live_trace.locator("svg.lucide-loader-circle")).to_be_visible()
    page.evaluate("emit('tool_call_finished',{callId:'t_fail',output:'permission denied',isError:true})")
    expect(live_trace.locator("svg.lucide-loader-circle")).to_be_visible()
    expect(live_trace).to_contain_text("正在继续推理…")
    page.evaluate("emit('reasoning_delta',{delta:'**阶段二：汇总结论**\\n'})")
    expect(live_trace).to_contain_text("阶段二：汇总结论")
    expect(live_trace.locator(".editor-dot")).to_be_visible()
    page.evaluate("resume()")
    expect(main).to_contain_text("answer lifecycle")
    live_trace.click()
    expect(main.locator("[data-tool-status='error']")).to_have_count(1)
    send("/export")
    page.wait_for_function("exports.length===2")
    assert not page.evaluate("exports[1].content.includes('(ﾉ◕ヮ◕)ﾉ')")
    same()
    print("Full-lifecycle streaming animations, multi-segment thinking and thinking.delta isolation")


if __name__ == "__main__":
    handler = partial(Quiet, directory=str(Path(__file__).resolve().parents[1] / "dist"))
    with Server(("127.0.0.1", 0), handler) as server, sync_playwright() as pw, open_browser(pw) as browser:
        Thread(target=server.serve_forever, daemon=True).start()
        page = browser.new_page(viewport={"width":1100,"height":760},permissions=["clipboard-read","clipboard-write"])
        page.set_default_timeout(6000)
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        check(page, f"http://127.0.0.1:{server.server_port}/")
        assert not errors, errors
