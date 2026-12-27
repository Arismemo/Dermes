"""Run after npm run build with Python Playwright and an existing Chrome. No Tauri or live gateway."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from playwright.sync_api import sync_playwright, expect

MOCK = r"""
const row = (id, title, source='api_server', updatedAtMs=1) =>
  ({ id, source, title, updatedAtMs, messageCount: 1 });
const root = Array.from({length: 30}, (_, i) => row('p'+i, 'Palette '+i, 'cli', 100-i));
const sessions = JSON.parse(sessionStorage.mock || 'null') || {
  default: root, empty: [], coder: [row('old','Desktop sample','desktop',9900),
    row('same','Coder history','api_server',9800),row('task','Nightly','cron',9500),
    ...Array.from({length: 431}, (_, i) => row('c'+i,'Older '+i,'cli',9000-i))],
  writer: [row('same','Writer history')], denied: []
};
const delay = ms => new Promise(r=>setTimeout(r,ms));
window.calls = [];
window.__TAURI_INTERNALS__ = {
  transformCallback: () => 1,
  invoke: async (cmd, args={}) => {
    const {botId,offset,sessionId,profileId,payload,onEvent} = args;
    calls.push({cmd,botId,offset,sessionId,profileId,payload});
    if (cmd==='get_bootstrap_state') return {activeProfileId:'node', profiles:[{id:'node',name:'Mock'}]};
    if (cmd==='check_health') return {ok:true, capabilities:{supportsSessionsApi:true,supportsRuns:true,supportsSteer:true}};
    if (cmd==='fetch_bots_workspace') return {bots:Object.keys(sessions).map(id=>({id,name:id,isDefault:id==='default'}))};
    if (cmd==='fetch_workspace_catalog') return {models:[
      ...Array(5).fill({id:'luna',label:'luna',provider:'test'}),
      {id:'luna',label:'luna',provider:'other'}, {id:'luna-high',label:'luna',provider:'test'}
    ],skills:[],remoteSessions:root};
    if (profileId && profileId!=='node') throw Error('profile');
    if (cmd==='reasoning_options') return { model:args.model||'test',provider:'mock',levels:botId==='writer'?[]:['low','high'] };
    if (cmd==='list_bot_sessions') {
      if (botId==='denied'&&!window.retry) throw Error('401');
      if (botId==='coder'&&window.slow) await delay(350);
      const all=sessions[botId];
      return {sessions:all.slice(offset,offset+200),nextOffset:all.length>offset+200?offset+200:null};
    }
    if (cmd==='create_bot_session') {
      if (window.failCreate) throw Error('404');
      const id='new-'+sessions[botId].length;
      sessions[botId].unshift(row(id,'新对话','api_server',Date.now()));
      sessionStorage.mock=JSON.stringify(sessions);
      return id;
    }
    if (cmd==='ensure_bot_chat') { await delay(300); return 'main-'+botId; }
    if (cmd==='load_remote_session') {
      if (window.failRead) throw Error('404');
      if (botId==='coder'&&window.slow) await delay(350);
      if (sessionId.startsWith('new-')) return JSON.parse(sessionStorage[botId+sessionId] || '[]');
      return Array.from({length:80}, (_,i)=>({id:String(i),role:i%2?'assistant':'user',
        content:botId+' '+sessionId+' line '+i+' rev '+(window.rev||1),createdAtMs:i+1}));
    }
    if (cmd==='steer_stream') { if (window.rejectSteer) throw Error('409 run_not_accepting_steer'); return; }
    if (cmd==='send_message') {
      const {sessionId:id,botId:b,prompt} = payload;
      const emit = (type,data={})=>onEvent.onmessage({type,...data});
      window.emit=emit;
      emit('started',{sessionId:id,runId:'r',responseId:''});
      emit('queue_state',{queued:true});
      if (window.hold) await new Promise(r=>window.proceed=r);
      emit('queue_state',{queued:false});
      if (window.refuse) {emit('error',{message:'409 permission_denied'});return;}
      emit('text_delta',{delta:'answer '+prompt});
      const items=JSON.parse(sessionStorage[b+id] || '[]');
      items.push({id:'u',role:'user',content:prompt},{id:'a',role:'assistant',content:'answer '+prompt});
      sessionStorage[b+id]=JSON.stringify(items);
      emit('completed',{sessionId:id,responseId:'',runId:'r',incomplete:false});
      return;
    }
    throw Error('Unexpected command '+cmd);
  }
};
"""

class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def check(page):
    page.set_default_timeout(4500)
    page.add_init_script(MOCK)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(f"http://127.0.0.1:{server.server_port}/")
    toggle = page.get_by_title("历史对话侧栏 (⌘B)")
    sidebar = page.locator("aside[aria-label]")
    text = page.locator("textarea")
    main = page.locator("main")
    bot = lambda name: page.locator(f'aside button[title*="(@{name})"]')
    entry = lambda name: sidebar.get_by_title(name, exact=True)
    def send(value):
        text.fill(value)
        text.press("Enter")
    def calls(cmd):
        return page.evaluate("c=>calls.filter(x=>x.cmd===c)", cmd)
    def press(key):
        page.keyboard.press("Meta+"+key)

    toggle.click()
    bot("coder").click()
    entry("Desktop sample").wait_for()
    assert [c["offset"] for c in calls("list_bot_sessions")][-3:] == [0,200,400]
    assert not calls("ensure_bot_chat") and not calls("create_bot_session")
    expect(text).to_have_count(1)
    page.wait_for_timeout(200)
    boxes = page.locator("aside,main").evaluate_all("xs=>xs.map(x=>x.getBoundingClientRect().x)")
    assert len(boxes)==3 and boxes[0]==0 and boxes[0]<boxes[1]<boxes[2]
    assert sidebar.get_by_text("新建会话").bounding_box()["y"]>=44
    for label in ["调整分身栏宽度","调整会话栏宽度"]:
        grip=page.get_by_role("separator",name=label)
        b=grip.bounding_box()
        start=int(grip.get_attribute("aria-valuenow"))
        page.mouse.move(b["x"]+4,100)
        page.mouse.down()
        page.mouse.move(b["x"]+36,100,steps=5)
        page.mouse.up()
        assert int(grip.get_attribute("aria-valuenow"))==start+32
    widths=page.evaluate("localStorage.dermes_sidebar_widths_v1")
    entry("Desktop sample").click()
    expect(text).to_be_disabled()
    expect(main).to_contain_text("只读")
    main.get_by_text("在新会话继续",exact=True).click()
    page.get_by_role("dialog").get_by_text("取消").click()
    expect(text).to_be_disabled()
    main.get_by_text("在新会话继续",exact=True).click()
    page.get_by_text("确认创建").click()
    expect(text).to_be_enabled()
    expect(main).to_contain_text("coder old line 79")
    assert not calls("fork_session") and not calls("create_bot_session")
    assert not calls("send_message")
    page.evaluate("window.failRead=true")
    entry("Coder history").click()
    expect(main).to_contain_text("404")
    page.evaluate("window.failRead=false")
    main.get_by_text("重试",exact=True).click()
    expect(main).to_contain_text("coder same line 79 rev 1")
    text.fill("draft coder")
    for _ in range(2):
        press("b")
        page.wait_for_timeout(50)
    expect(text).to_be_focused()
    expect(text).to_have_value("draft coder")
    page.wait_for_timeout(200)
    duration=sidebar.evaluate("el=>getComputedStyle(el.parentElement).transitionDuration")
    assert '0.15s' in duration, duration
    page.evaluate("window.slow=true")
    entry("Coder history").click()
    bot("writer").click()
    entry("Writer history").click()
    page.wait_for_timeout(400)
    expect(main).to_contain_text("writer same line 79")
    expect(text).to_have_value("")
    page.evaluate("window.slow=false; window.rev=2")
    bot("coder").click()
    entry("Coder history").click()
    expect(main).to_contain_text("coder same line 79 rev 2")
    expect(text).to_have_value("draft coder")
    page.evaluate("window.rev=3; window.dispatchEvent(new Event('focus'))")
    expect(main).to_contain_text("coder same line 79 rev 3")
    assert not calls("create_bot_session") and not calls("ensure_bot_chat")
    chat=main.locator(".overflow-y-auto").first
    chat.evaluate("el=>el.scrollTop=50")
    page.wait_for_timeout(100)
    scroll=chat.evaluate("el=>el.scrollTop")
    press("b")
    page.wait_for_timeout(180)
    press("b")
    page.wait_for_timeout(180)
    assert abs(chat.evaluate("el=>el.scrollTop")-scroll)<=2
    press("k")
    search=page.locator("input[type=text]")
    search.fill("luna")
    expect(page.get_by_text("切换当前会话模型：luna",exact=True)).to_have_count(2)
    expect(page.get_by_text("切换当前会话模型：luna · luna-high",exact=True)).to_have_count(1)
    search.fill("effofr")
    expect(page.get_by_text("无匹配命令",exact=True)).to_be_visible()
    expect(page.locator("div.overscroll-contain button")).to_have_count(0)
    search.fill("Palette")
    panel=page.locator("div.overscroll-contain")
    selected=panel.locator('button[aria-current=true]')
    page.mouse.move(panel.bounding_box()["x"]+90,panel.bounding_box()["y"]+42)
    search.fill("Palette ")
    for key in ["ArrowUp","ArrowDown"]+["ArrowDown"]*16+["ArrowUp"]*7:
        search.press(key)
        assert selected.evaluate("""el=>{const r=el.getBoundingClientRect(),p=el.parentElement.getBoundingClientRect();
        return r.top>=p.top-1&&r.bottom<=p.bottom+1}""")
        expect(search).to_be_focused()
    for _ in range(8):
        page.keyboard.down("ArrowDown")
    page.keyboard.up("ArrowDown")
    assert panel.evaluate("el=>el.scrollTop")>0
    assert chat.evaluate("el=>el.scrollTop")==scroll
    search.fill("Palette 18")
    expect(selected).to_contain_text("Palette 18")
    assert panel.evaluate("el=>el.scrollTop")==0
    search.press("Enter")
    expect(main).to_contain_text("default p18 line 79")
    assert chat.evaluate("el=>el.scrollHeight-el.scrollTop-el.clientHeight")<2
    print("wide, resize, pagination, readonly, race, drafts, focus, palette passed")
    bot("denied").click()
    expect(sidebar).to_contain_text("401")
    page.evaluate("window.retry=true")
    sidebar.get_by_text("重试",exact=True).click()
    expect(sidebar).to_contain_text("暂无会话")
    bot("empty").click()
    create=sidebar.get_by_text("新建会话",exact=True)
    page.evaluate("window.failCreate=true")
    create.click()
    expect(sidebar).to_contain_text("404")
    page.evaluate("window.failCreate=false")
    create.click()
    expect(entry("新会话")).to_have_count(1)
    create.click()
    expect(entry("新会话")).to_have_count(2)
    for keyword in ["思考程度","思考强度","reasoning","effort"]:
        press("k")
        search.fill(keyword)
        expect(panel).to_contain_text("跟随默认")
        expect(panel).to_contain_text("high")
        search.press("Escape")
    press("k")
    search.fill("effort")
    panel.get_by_text("思考强度 · high",exact=True).click()
    page.evaluate("window.hold=true")
    send("first")
    assert calls("send_message")[-1]["payload"]["reasoningEffort"]=="high"
    expect(main).to_contain_text("已排队")
    assert calls("send_message")[-1]["payload"]["sessionId"]=="new-1"
    assert calls("send_message")[-1]["payload"]["botId"]=="empty"
    page.evaluate("window.rejectSteer=true")
    send("rejected")
    expect(text).to_have_value("rejected")
    page.evaluate("window.rejectSteer=false")
    send("accepted note")
    expect(main).to_contain_text("追加指令已接收")
    page.evaluate("emit('activity',{name:'memory',running:true,failed:false})")
    expect(main).to_contain_text("正在处理记忆")
    page.evaluate("emit('activity',{name:'memory',running:false,failed:false})")
    expect(main).not_to_contain_text("正在处理记忆")
    assert "accepted note" in page.evaluate("localStorage.dermes_threads_v1")
    bot("writer").click()
    entry("Writer history").click()
    expect(main).not_to_contain_text("accepted note")
    page.evaluate("window.hold=false;window.proceed()")
    bot("empty").click()
    entry("first").click()
    expect(main).to_contain_text("answer first")
    expect(main.get_by_text("accepted note",exact=True)).to_have_count(1)
    send("second")
    expect(main).to_contain_text("answer second")
    assert calls("send_message")[-1]["payload"]["sessionId"]=="new-1"
    page.reload()
    toggle.click()
    assert page.evaluate("localStorage.dermes_sidebar_widths_v1")==widths
    bot("empty").click()
    entry("first").click()
    expect(main).to_contain_text("answer second")
    expect(main.get_by_text("accepted note",exact=True)).to_have_count(1)
    press("k")
    search.fill("effort")
    expect(panel).to_contain_text("high ✓")
    panel.get_by_text("思考强度 · 跟随默认",exact=True).click()
    page.evaluate("window.refuse=true")
    send("refused")
    expect(text).to_be_disabled()
    expect(main).to_contain_text("409")
    assert len(calls("send_message"))==1
    assert not calls("send_message")[0]["payload"].get("reasoningEffort")
    main.get_by_text("在新会话继续",exact=True).click()
    page.get_by_text("确认创建").click()
    expect(text).to_have_value("refused")
    assert len(calls("send_message"))==1
    page.evaluate("window.refuse=false")
    send("explicit next")
    expect(main).to_contain_text("answer explicit next")
    sent=calls("send_message")[-1]["payload"]
    assert sent["botId"]=="empty" and sent["sessionId"] is None and sent["previousResponseId"] is None
    assert [m["content"] for m in sent["conversationHistory"]]==["first","answer first","second","answer second"]
    page.evaluate("window.refuse=false")
    bot("writer").click()
    press("k")
    search.fill("effort")
    expect(panel).to_contain_text("未声明可用档位")
    expect(panel).not_to_contain_text("high")
    search.press("Escape")
    send("bind one")
    send("bind two")
    expect(main).to_contain_text("answer bind one")
    expect(text).to_have_value("bind two")
    assert len(calls("ensure_bot_chat"))==1
    print("empty, retries, creation, sends, steer, reopen, permission and binding passed")
    page.set_viewport_size({"width":680,"height":520})
    expect(page.locator("aside")).to_have_count(1)
    assert main.bounding_box()["width"]>=476
    sidebar.get_by_title("返回分身列表").click()
    bot("writer").click()
    expect(page.locator("aside")).to_have_count(1)
    for _ in range(4):
        press("b")
    expect(sidebar).to_be_visible()
    press("b")
    page.mouse.move(3,115)
    expect(bot("writer")).to_be_visible()
    assert main.bounding_box()["width"]==680
    page.mouse.move(560,205)
    expect(page.locator("aside")).to_have_count(0)
    press("b")
    page.emulate_media(reduced_motion="reduce",color_scheme="dark")
    page.set_viewport_size({"width":1180,"height":740})
    expect(page.locator("aside")).to_have_count(2)
    assert sidebar.evaluate("el=>getComputedStyle(el.parentElement).transitionDuration")=="0s"
    print("motion and color",page.locator("aside").evaluate_all("xs=>xs.map(x=>[getComputedStyle(x).transitionDuration,getComputedStyle(x).color])"))
    entry("Writer history").click()
    expect(main).to_contain_text("writer same line 79")
    page.evaluate("window.hold=true")
    send("before reload")
    expect(main).to_contain_text("已排队")
    page.reload()
    toggle.click()
    bot("writer").click()
    entry("Writer history").click()
    expect(main).to_contain_text("before reload")
    expect(main).to_contain_text("本轮已中断")
    assert not calls("send_message") and not errors, errors
    print("narrow, reverse, floating, reduced motion, interrupted send passed")


if __name__ == "__main__":
    handler = partial(Quiet, directory=str(Path(__file__).resolve().parents[1] / "dist"))
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever, daemon=True).start()
        browser = pw.chromium.launch(channel="chrome", headless=True)
        try:
            page = browser.new_page(viewport={"width":1180,"height":740})
            check(page)
        finally:
            browser.close()
            server.shutdown()
