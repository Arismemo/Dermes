"""Production UI with isolated browser storage and mock Tauri IPC. No live Hermes."""
import os
from pathlib import Path
from threading import Thread
from http.server import ThreadingHTTPServer
from functools import partial
from playwright.sync_api import sync_playwright, expect
from session_browser import MOCK, Quiet

MOCK += r"""
Object.assign(health,{activeTransport:"api",activeModel:"astra",latencyMs:3});
const fallback = window.__TAURI_INTERNALS__.invoke;
const rowModel = (provider,id,supportsReasoning=true)=>({provider,id,label:id,supportsReasoning});
const models = [rowModel("a","astra"),rowModel("a","same"),rowModel("b","same"),
  rowModel("b","plain",false),...Array.from({length:400},(_,i)=>rowModel("b","tail"+i,false))];
const architect = {id:"coder",name:"Architect",description:"Architect",model:"astra",provider:"a",reasoningEffort:"high"};
window.__TAURI_INTERNALS__.invoke = async(cmd,args={})=>{
  if(cmd==="load_remote_session" && args.sessionId==="lens-split") {
    window.splitLoaded=true;
    return {sessionId:args.sessionId,messages:["开始","原回答","今天天气如何","天气回复","再说一次","晴天。"]
      .map((content,i)=>({id:String(i),role:i%2?"assistant":"user",content,steer:false}))};
  }
  if(cmd==="fetch_workspace_catalog") return {models,skills:[],remoteSessions:[],runtimeModel:"astra",runtimeProvider:"a"};
  if(cmd==="fetch_bots_workspace") return {bots:[{id:"default",name:"Hermes",isDefault:true},architect],
    isLocalGateway:true,multiplexEnabled:true};
  if(cmd==="get_bot_soul") return "expert";
  if(cmd==="update_bot"){window.binding=args.input; return architect;}
  if(cmd==="steer_stream"&&window.delayed) return new Promise(r=>(window.acks??=[]).push(r));
  if(cmd==="send_message" && args.payload.prompt==="开始") {
    // The real gateway assigns a session ID on admission. The mock echoes its input ID.
    return fallback(cmd,{...args,payload:{...args.payload,sessionId:"lens-split"}});
  }
  return fallback(cmd,args);
};
"""


def run(page, url):
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.set_default_timeout(5000)
    page.add_init_script(MOCK.replace("delta:'answer '+prompt", "delta:'。'"))
    page.goto(url)
    text = page.locator("main textarea")
    search = page.locator("input[type=text]")
    lens = page.locator("[data-model]")
    pill = page.locator("[data-compute]")
    main = page.locator("main")
    press = page.keyboard.press

    def send(s):
        text.fill(s)
        text.press("Enter")

    def shots(name):
        if os.getenv("DERMES_SCREENSHOTS"):
            page.screenshot(path=str(Path(os.environ["DERMES_SCREENSHOTS"])/f"{name}.png"))

    expect(text).to_have_attribute("placeholder","发消息给 Hermes...")
    page.evaluate("window.editor=document.querySelector('textarea')")
    expect(pill).to_have_count(0)
    press("Meta+k")
    expect(page.get_by_text("切换渠道、模型与思考强度...",exact=True)).to_have_count(1)
    expect(page.get_by_text("切换当前会话模型：",exact=False)).to_have_count(0)
    search.fill("tail")
    expect(page.get_by_text("切换当前会话模型：",exact=False)).to_have_count(8)
    press("Meta+m")
    expect(lens).to_have_count(60)
    expect(search).to_be_focused()
    shots("lens")
    press("Tab")
    expect(lens).to_have_count(2)
    press("Shift+Tab")
    expect(lens).to_have_count(60)
    for _ in range(23):
        press("ArrowDown")
    active = page.locator("[data-model] [aria-current=true]")
    assert active.evaluate("""el=>{const a=el.getBoundingClientRect(),b=el.closest('.overscroll-contain').getBoundingClientRect();
      return a.top>=b.top-1&&a.bottom<=b.bottom+1}""")
    search.fill("b/tail399")
    expect(lens).to_have_count(1)
    expect(lens).to_contain_text("tail399")
    search.fill("b/same")
    press("ArrowLeft")
    assert search.evaluate("el=>el.selectionStart")==5
    expect(active.locator("button[aria-pressed=true]")).to_have_text("默认")
    press("Alt+ArrowRight")
    expect(active.locator("button[aria-pressed=true]")).to_have_text("低")
    press("Control+ArrowRight")
    expect(active.locator("button[aria-pressed=true]")).to_have_text("中")
    search.evaluate('el=>el.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,isComposing:true}))')
    expect(search).to_be_visible()
    press("Enter")
    expect(pill).to_contain_text("b / same")
    expect(pill).to_contain_text("中")
    for label in ["高","默认","低","中","高"]:
        pill.get_by_title("循环切换思考强度").click()
        expect(pill).to_contain_text(label)
    pill.locator("button").first.click()
    expect(page.get_by_text("最近常用",exact=True)).to_be_visible()
    press("ArrowLeft")
    expect(active.locator("button[aria-pressed=true]")).to_have_text("中")
    press("Meta+m")
    expect(search).to_have_count(0)
    expect(pill).to_contain_text("高")
    pill.locator("button").last.click()
    expect(pill).to_have_count(0)
    text.press_sequentially("/e high")
    text.press("Enter")
    expect(pill).to_contain_text("思考")
    send("/e")
    expect(active).to_contain_text("astra")
    press("Escape")
    send("/model b/plain")
    expect(search).to_have_value("b/plain")
    press("Enter")
    expect(pill).to_contain_text("plain")
    expect(pill.locator("button")).to_have_count(2)
    send("/e low")
    expect(page.get_by_text("当前模型不支持调节思考强度",exact=True)).to_be_visible()
    send("/m same")
    item = page.locator('[data-model="b::same"]')
    item.hover()
    item.get_by_text("高",exact=True).click()
    expect(pill).to_contain_text("高")
    assert page.evaluate("!calls.some(c=>c.cmd==='send_message')")
    page.get_by_text("当前模型不支持调节思考强度",exact=True).wait_for(state="hidden")
    shots("capsule")
    page.evaluate("window.hold=true;window.delayed=true")
    send("开始")
    expect(main).to_contain_text("已排队")
    assert page.evaluate("""()=>{const p=calls.find(c=>c.cmd==='send_message').payload;
      return p.providerOverride==='b'&&p.modelOverride==='same'&&p.reasoningEffort==='high'}""")
    text.fill("今天天气如何")
    # Same JavaScript task as the delta. No intervening RAF or React render.
    text.evaluate("""el=>{emit('text_delta',{delta:'原回答'});
      el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
      emit('text_delta',{delta:'\\n\\n天气回复'})}""")
    expect(main.get_by_text("天气回复",exact=True)).to_be_visible()
    send("再说一次")
    page.wait_for_function("acks.length===2")
    page.evaluate("acks[1]();emit('text_delta',{delta:'\\n\\n晴天'});proceed()")
    expect(main).to_contain_text("未确认送达")
    page.evaluate("acks[0]()")
    expect(main).not_to_contain_text("未确认送达")
    expect(main).not_to_contain_text("追加指令已接收")
    order = ["原回答","今天天气如何","天气回复","再说一次","晴天"]
    def verify():
        body = main.inner_text()
        assert [body.index(s) for s in order]==sorted(body.index(s) for s in order),body
        expect(main.locator("[data-addition]")).to_have_count(2)
    verify()
    shots("additions")
    page.evaluate("navigator.clipboard.writeText=async text=>{window.copied=text}")
    main.get_by_text("复制",exact=True).click()
    assert page.evaluate("window.copied")=="原回答\n\n天气回复\n\n晴天。"
    assert page.evaluate("editor===document.querySelector('textarea')")
    press("Meta+n")
    expect(pill).to_have_count(0)
    page.wait_for_function("JSON.parse(localStorage.dermes_threads_v1)[0].messages.at(-1).additions.every(n=>n.status==='accepted')")
    # Native 1.1.1 can return ordinary user rows between assistant segments.
    page.reload()
    expect(page.get_by_text("Mock",exact=True).first).to_be_visible()
    press("Meta+k")
    search.fill("开始")
    expect(page.get_by_text("跳转对话：开始",exact=True)).to_be_visible()
    press("Enter")
    page.wait_for_function("window.splitLoaded")
    expect(main).to_contain_text("天气回复")
    expect(main.get_by_text("今天天气如何",exact=True)).to_have_count(1)
    expect(main.get_by_text("再说一次",exact=True)).to_have_count(1)
    expect(main.get_by_text("晴天。",exact=True)).to_have_count(1)
    verify()
    expect(pill).to_contain_text("b / same")
    send("/bots")
    page.locator('[data-identity="coder"]').click()
    expect(page.get_by_label("默认思考强度")).to_have_value("high")
    page.get_by_text("恢复沿用节点默认").click()
    page.get_by_text("保存分身",exact=True).click()
    page.wait_for_function("window.binding?.id==='coder'")
    assert page.evaluate("['model','provider','reasoningEffort'].every(k=>binding[k]===null)")
    press("Escape")
    # The mock roster still reports the saved expert binding on re-selection.
    page.get_by_title("切换侧栏 (⌘B)").click()
    page.locator('nav button[title*="(@coder)"]').click()
    sidebar = page.locator("nav[data-level=threads]")
    sidebar.get_by_title("Desktop sample",exact=True).wait_for()
    sidebar.get_by_title("新建对话 (⌘N)",exact=True).click()
    expect(pill).to_have_count(0)
    send("继承测试")
    page.wait_for_function("calls.some(c=>c.cmd==='send_message'&&c.payload.prompt==='继承测试')")
    assert page.evaluate("""()=>{const p=calls.find(c=>c.cmd==='send_message'&&c.payload.prompt==='继承测试').payload;
      return p.botId==='coder'&&p.modelOverride==='astra'&&p.providerOverride==='a'&&p.reasoningEffort==='high'}""")
    expect(pill).to_have_count(0)
    assert not errors,errors
    print("AC-C01–08 controls, keyboard, IME, pointer, MRU, DOM limit, first send, same-frame additions, late receipts & reopen passed")


if __name__ == "__main__":
    handler = partial(Quiet, directory=str(Path(__file__).resolve().parents[1] / "dist"))
    with ThreadingHTTPServer(("127.0.0.1",0),handler) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever, daemon=True).start()
        browser = pw.chromium.launch(channel="chrome",headless=True)
        try:
            run(browser.new_page(viewport={"width":1020,"height":720}),f"http://127.0.0.1:{server.server_port}/")
        finally:
            browser.close()
            server.shutdown()
