"""Run after npm run build with Python Playwright and an existing Chrome. No Tauri or live gateway."""
from functools import partial
from pathlib import Path
from threading import Thread
from playwright.sync_api import sync_playwright, expect
from browser_support import Quiet, Server, open_browser

MOCK = r"""
const row = (id, title, source='api_server', updatedAtMs=1) =>
  ({ id, source, title, updatedAtMs, messageCount: 1 });
const root = Array.from({length: 112}, (_, i) => row('p'+i, 'Palette '+i, 'cli', 200-i));
const sessions = JSON.parse(sessionStorage.mock || 'null') || {
  default: root, empty: [], coder: [row('old','Desktop sample','desktop',9900),
    row('same','Coder history','api_server',9800),row('task','Nightly','cron',9500),
    ...Array.from({length: 431}, (_, i) => row('c'+i,'Older '+i,'cli',9000-i))],
  writer: [row('same','Writer history')], denied: []
};
const delay = ms => new Promise(r=>setTimeout(r,ms));
window.calls = [];
let node = "node";
const profiles = [{id:"node",name:"Mock"}, {id:"two",name:"Second"}];
const health = window.health = {ok:true, capabilities:{supportsSessionsApi:true,supportsRuns:true,supportsSteer:true}};
window.__TAURI_INTERNALS__ = {
  transformCallback: () => 1,
  invoke: async (cmd, args={}) => {
    const {botId,offset,sessionId,profileId,payload,onEvent} = args;
    calls.push({cmd,transport:args.expectedTransport,botId,offset,sessionId,profileId,payload,requestId:args.requestId});
    if (cmd==='get_bootstrap_state') return {activeProfileId:node,profiles};
    if (cmd==='check_health') return health;
    if (cmd==='switch_profile') { node=profileId; return health; }
    if (cmd==='fetch_bots_workspace') return {bots:(window.singleBot?['default']:Object.keys(sessions)).map(id=>({id,name:id,isDefault:id==='default'}))};
    if (cmd==='fetch_workspace_catalog') return {runtimeModel:'test',runtimeProvider:'mock',models:[
      {id:'test',label:'Test',provider:'mock',supportsReasoning:botId!=='writer',reasoningEfforts:['low','high']},
      ...Array(5).fill({id:'luna',label:'luna',provider:'test',supportsReasoning:true}),
      {id:'luna',label:'luna',provider:'other'}, {id:'luna-high',label:'luna',provider:'test'}
    ],skills:[],remoteSessions:root};
    if (profileId && profileId!==node) throw Error('profile');
    if (cmd==='fetch_sessions_page') {
      if (args.limit!==50) throw Error('invalid page size');
      if (botId==='default' && offset===50 && window.failMore) return {status:'error',error:'timeout'};
      if (botId===window.block) return {status:'unauthorized'};
      if (botId==='coder' && window.pauseList && offset===0) {
        window.pauseList=false;
        await new Promise(r=>window.resumeList=r);
        return {status:"ok",sessions:[row("stale","Stale result")],hasMore:false,nextOffset:50};
      }
      if (botId==='denied'&&!window.retry) return {status:'unauthorized'};
      if (botId==='coder'&&window.slow) await delay(350);
      const all=sessions[botId];
      return {status:"ok",sessions:all.slice(offset,offset+50),hasMore:all.length>=offset+50,nextOffset:offset+50};
    }
    if (cmd==='create_bot_session') {
      if (window.pauseCreate) await new Promise(r=>window.resumeCreate=r);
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
      if (sessionId.startsWith('main-')) {
        const cached=JSON.parse(sessionStorage[botId+sessionId] || '[]');
        if (window.increment) cached.push({id:'ext',role:'assistant',content:'external reply'});
        return cached;
      }
      if (window.longHistory && sessionId==='old') return Array.from({length:50},(_,i)=>({
        id:String(i), role:i%2?'assistant':'user', content:i===49?'😀'.repeat(9000):'line-'+i, createdAtMs:i+1
      }));
      if (sessionId.startsWith('new-')) return JSON.parse(sessionStorage[botId+sessionId] || '[]');
      return Array.from({length:80}, (_,i)=>({id:String(i),role:i%2?'assistant':'user',
        content:botId+' '+sessionId+' line '+i+' rev '+(window.rev||1),createdAtMs:i+1}));
    }
    if (cmd==='steer_stream') {
      if (window.delaySteer) {
        await new Promise(r=>window.releaseSteer=r);
        throw {status:409,code:'steer_not_accepted',message:'opaque'};
      }
      if (window.rejectSteer) throw Error('409 run_not_accepting_steer');
      return;
    }
    if (cmd==='respond_approval') {
      window.decisions.push([args.approvalId,args.choice]);
      if (window.decisions.length===1) throw Error('mock offline');
      return;
    }
    if (cmd==='cancel_stream') return;
    if (cmd==='send_message') {
      const {sessionId:id,botId:b,prompt} = payload;
      const emit = (type,data={})=>onEvent.onmessage({type,...data});
      window.emit=emit;
      if (window.pauseSend) await new Promise(r=>window.resumeSend=r);
      if (window.apiError) {
        if (!window.rejectOnly) emit('error',window.apiError);
        throw window.apiError;
      }
      if (window.rejectSend) throw Error("401 denied");
      if (payload.sessionKey.startsWith("group-")) {
        emit("started"); emit("text_delta",{delta:"response"}); emit("completed"); return;
      }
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

def attach(text, slow=False):
    text.evaluate("""(el,slow)=>{
      const files=new DataTransfer();
      const file=new File(["mock body"],"context.txt",{type:"text/plain"});
      files.items.add(file);
      if (slow) {
        const read=File.prototype.text;
        File.prototype.text=async function(){
          File.prototype.text=read;
          await new Promise(r=>window.finishRead=r);
          return read.call(this);
        };
      }
      const bytes=Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="),c=>c.charCodeAt(0));
      files.items.add(new File([bytes],"pixel.png",{type:"image/png"}));
      el.dispatchEvent(new ClipboardEvent("paste",{clipboardData:files,bubbles:true,cancelable:true}));
    }""",slow)
    if not slow:
        expect(text.page.locator("main").get_by_title("移除",exact=True)).to_have_count(2)


def delete_from_list(side, title):
    side.get_by_title(title, exact=True).click(button="right")
    dialog = side.locator("dialog[open]")
    dialog.get_by_text("删除…", exact=True).click()
    expect(dialog).to_contain_text("服务端会话仍保留")
    assert dialog.evaluate("""el => {
        const r=el.getBoundingClientRect();
        return r.left>=0 && r.top>=0 && r.right<=innerWidth && r.bottom<=innerHeight;
    }""")
    dialog.get_by_text("确认删除", exact=True).click()
    assert not side.page.evaluate("calls.some(c=>c.cmd==='delete_session_remote')")


def archive_regression(page):
    page.add_init_script(MOCK)
    page.goto(f"http://127.0.0.1:{server.server_port}/")
    toggle = page.get_by_title("切换侧栏 (⌘B)")
    toggle.click()
    side = page.locator("nav[data-level=threads]")
    scroll = side.locator(".thread-scroll")
    expect(side.get_by_title("Palette 0", exact=True)).to_be_visible()
    scroll.hover(position={"x": 40, "y": 80})
    width = scroll.evaluate("el=>el.clientWidth")
    expect(scroll).not_to_have_attribute("data-edge", "")
    scroll.evaluate("el=>el.scrollTop=120")
    expect(scroll).to_have_attribute("data-scrolling", "")
    thumb = "el=>getComputedStyle(el, '::-webkit-scrollbar-thumb').backgroundColor"
    assert scroll.evaluate(thumb) != "rgba(0, 0, 0, 0)"
    expect(scroll).not_to_have_attribute("data-scrolling", "", timeout=2000)
    page.wait_for_function("""() => getComputedStyle(document.querySelector('.thread-scroll'),
        '::-webkit-scrollbar-thumb').backgroundColor === 'rgba(0, 0, 0, 0)'""")
    scroll.hover(position={"x": width-2, "y": 80})
    expect(scroll).to_have_attribute("data-edge", "")
    assert scroll.evaluate(thumb) != "rgba(0, 0, 0, 0)"
    assert scroll.evaluate("el=>el.clientWidth") == width
    side.get_by_text("加载更多历史…", exact=True).click()
    row = side.locator("[data-thread]").filter(has_text="Palette 56")
    row.get_by_title("在本机归档").focus()
    page.keyboard.press("Enter")
    expect(row).to_have_count(0)
    page.reload()
    expect(page.locator('[data-sidebar-shell="pinned"]')).to_be_visible()
    side.get_by_text("已归档", exact=True).click()
    expect(row).to_contain_text("只读")
    row.get_by_title("Palette 56").press("Shift+F10")
    menu = side.locator("dialog[open]")
    menu.get_by_text("删除…", exact=True).click()
    page.keyboard.press("Escape")
    expect(menu).to_have_count(0)
    row.get_by_title("Palette 56").click(button="right")
    menu.get_by_text("删除…", exact=True).click()
    menu.get_by_text("取消", exact=True).click()
    expect(menu).to_have_count(0)
    expect(row).to_have_count(1)
    row.get_by_title("恢复到列表").click()
    expect(row.get_by_title("在本机归档")).to_be_visible()
    side.get_by_text("加载更多历史…", exact=True).click()
    expect(row).to_have_count(1)
    bot = lambda name: page.locator(f'nav[data-level=spaces] button[title*="(@{name})"]')
    bot("coder").click()
    expect(side.locator("[data-thread]").filter(has_text="主对话").get_by_title("在本机归档")).to_have_count(0)
    side.get_by_title("Coder history", exact=True).click()
    page.locator("textarea").fill("retained draft")
    side.locator("[data-thread]").filter(has_text="Coder history").get_by_title("在本机归档").click()
    expect(side).not_to_contain_text("Coder history")
    bot("writer").click()
    expect(side).to_contain_text("Writer history")
    expect(side.get_by_text("已归档", exact=True)).to_have_count(0)
    bot("coder").click()
    side.get_by_text("已归档", exact=True).click()
    side.get_by_title("恢复到列表").click()
    side.get_by_title("Coder history", exact=True).click()
    expect(page.locator("textarea")).to_have_value("retained draft")
    assert not page.evaluate("calls.some(c=>c.cmd==='delete_session_remote')")
    page.close()


def navigation(page):
    page.add_init_script(MOCK)
    page.set_default_timeout(4500)
    errors=[]
    page.on("pageerror",lambda error:errors.append(str(error)))
    page.goto(f"http://127.0.0.1:{server.server_port}/")
    page.get_by_title("切换侧栏 (⌘B)").click()
    text=page.locator("textarea")
    main=page.locator("main")
    primary=page.locator("nav[data-level=spaces]")
    secondary=page.locator("nav[data-level=threads]")
    bot=lambda name: primary.locator(f'button[title*="(@{name})"]')
    plus=page.get_by_title("新建对话 (⌘N)")
    create=secondary.get_by_title("新建对话 (⌘N)",exact=True)
    files=main.get_by_title("移除",exact=True)
    press=lambda key:page.keyboard.press("Meta+"+key)
    def run(query):
        press("k")
        search=page.locator("input[type=text]")
        search.fill(query)
        search.press("Enter")
    def send(value):
        text.fill(value)
        text.press("Enter")
    def sends():
        return page.evaluate("calls.filter(c=>c.cmd==='send_message')")
    def single():
        expect(text).to_have_count(1)
        assert page.evaluate("original===document.querySelector('textarea')")
    page.evaluate("window.original=document.querySelector('textarea')")
    bot("coder").click()
    text.fill("main draft")
    attach(text,True)
    plus.click()
    page.evaluate("finishRead()")
    expect(files).to_have_count(0)
    for action in ["plus","shortcut","palette","slash"]:
        secondary.get_by_title("Bot Chat",exact=True).click()
        expect(text).to_have_value("main draft")
        expect(files).to_have_count(2)
        if action=="plus": plus.click()
        if action=="shortcut": press("n")
        if action=="palette": run("新建对话")
        if action=="slash":
            create.click()
            send("/new")
        expect(secondary).to_be_visible()
        expect(main.locator("h1")).to_have_text("coder")
        expect(primary.locator("[aria-current=true]")).to_have_attribute("data-space","coder")
        expect(files).to_have_count(0)
        expect(text).to_have_value("")
        send("normal "+action)
        expect(main).to_contain_text("answer normal "+action)
        call=sends()[-1]
        assert call["profileId"]=="node" and call["payload"]["botId"]=="coder"
        assert call["payload"]["sessionId"].startswith("new-") and not call["payload"]["images"]
        single()
    for action in ["Shift+n","palette","plus"]:
        bot("coder").click()
        if action=="Shift+n": press(action)
        if action=="palette": run("新建默认 Hermes 对话")
        if action=="plus":
            bot("default").click()
            plus.click()
        expect(main.locator("h1")).to_have_text("Hermes")
        send("default "+action)
        expect(main).to_contain_text("answer default "+action)
        assert sends()[-1]["payload"]["botId"] is None
        single()
    bot("coder").click()
    create.click()
    send("/cwd /project")
    text.fill("private draft")
    attach(text)
    press("Shift+n")
    expect(files).to_have_count(0)
    text.fill("ordinary draft")
    run("切换节点：Second")
    expect(text).to_have_value("")
    text.fill("other node")
    run("切换节点：Mock")
    expect(text).to_have_value("ordinary draft")
    bot("coder").click()
    create.click()
    expect(text).to_have_value("private draft")
    expect(files).to_have_count(2)
    page.wait_for_timeout(500)
    stored=page.evaluate("JSON.parse(localStorage.dermes_drafts_v1)")
    assert stored["new:node:coder"]["workingDir"]=="/project"
    assert stored["new:two:default"]["text"]=="other node"
    assert "attachments" not in str(stored) and "mock body" not in str(stored)
    page.evaluate("window.pauseCreate=true")
    text.press("Enter")
    page.wait_for_function("!!window.resumeCreate")
    press("Shift+n")
    page.evaluate("window.pauseCreate=false; resumeCreate()")
    expect(text).to_have_value("ordinary draft")
    assert len(sends())==7
    bot("coder").click()
    create.click()
    expect(files).to_have_count(2)
    page.evaluate("window.rejectSend=true")
    text.press("Enter")
    expect(page.get_by_text("401 denied")).to_be_visible()
    expect(text).to_have_value("private draft")
    expect(files).to_have_count(2)
    expect(secondary).to_contain_text("未获 API 授权")
    secondary.get_by_text("重试",exact=True).click()
    expect(secondary).not_to_contain_text("未获 API 授权")
    attach(text,True)
    page.evaluate("window.rejectSend=false;window.pauseSend=true")
    text.press("Enter")
    page.wait_for_function("!!window.resumeSend")
    expect(text).to_have_value("private draft")
    press("Shift+n")
    text.fill("newer")
    page.evaluate("window.pauseSend=false;resumeSend()")
    page.wait_for_function("calls.filter(c=>c.cmd==='send_message').length===9")
    expect(secondary).not_to_contain_text("private draft")
    expect(text).to_have_value("newer")
    assert sends()[-1]["payload"]["botId"]=="coder"
    assert sends()[-1]["payload"]["workingDir"]=="/project"
    assert sends()[-1]["payload"]["sessionId"].startswith("new-")
    assert page.evaluate("calls.filter(c=>c.cmd==='create_bot_session').length")==5
    page.evaluate("finishRead()")
    bot("coder").click()
    create.click()
    expect(text).to_have_value("")
    expect(files).to_have_count(2)
    expect(main.get_by_text("project",exact=True)).to_have_count(0)
    secondary.get_by_title("Bot Chat",exact=True).click()
    expect(text).to_have_value("main draft")
    # 同一节点、同一分身，旧页晚于新请求返回也不能替换已刷新的列表。
    page.evaluate("window.pauseList=true")
    secondary.get_by_title("刷新会话").click()
    page.wait_for_function("!!window.resumeList")
    secondary.get_by_title("刷新会话").click()
    page.evaluate("resumeList();window.resumeList=null")
    expect(secondary).to_contain_text("Coder history")
    expect(secondary).not_to_contain_text("Stale result")
    page.evaluate("window.pauseList=true")
    secondary.get_by_title("刷新会话").click()
    page.wait_for_function("!!window.resumeList")
    bot("writer").click()
    expect(secondary).to_contain_text("Writer history")
    bot("default").click()
    page.wait_for_timeout(2000)
    page.evaluate("resumeList();window.dispatchEvent(new Event('focus'))")
    expect(secondary).not_to_contain_text("Stale result")
    run("private draft")
    expect(main).to_contain_text("answer private draft")
    expect(primary.locator("[aria-current=true]")).to_have_attribute("data-space","coder")
    page.set_viewport_size({"width":720,"height":640})
    expect(primary).to_have_count(0)
    press("b")
    delete_from_list(secondary, "private draft")
    expect(secondary).not_to_contain_text("private draft")
    press("b")
    expect(main).to_be_visible()
    expect(main.locator("h1")).to_have_text("coder")
    expect(text).to_have_value("")
    page.set_viewport_size({"width":1180,"height":740})
    bot("coder").click()
    secondary.get_by_text("normal plus",exact=True).click()
    expect(main).to_contain_text("answer normal plus")
    bot("coder").click()
    run("/group")
    page.get_by_text("进入圆桌",exact=True).click()
    expect(primary.locator("[aria-current=true]")).to_have_attribute("data-space","roundtables")
    send("discussion")
    expect(main).to_contain_text("response")
    assert [c["payload"]["botId"] for c in sends()[-3:]]==["default","empty","coder"]
    assert all(c["payload"]["sessionKey"].startswith("group-") for c in sends()[-3:])
    single()
    secondary.get_by_title("在本机归档").click()
    secondary.get_by_text("已归档", exact=True).click()
    secondary.get_by_title("恢复到列表").click()
    expect(main).to_contain_text("response")
    page.reload()
    expect(text).to_have_value("newer")
    expect(primary).to_be_visible()
    bot("coder").click()
    expect(text).to_have_value("main draft")
    expect(files).to_have_count(0)
    assert not errors,errors
    print("new routes, draft persistence, async attachments, profile isolation, admission, deletion, roundtable passed")


def check(page):
    page.set_default_timeout(4500)
    page.add_init_script(MOCK)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(f"http://127.0.0.1:{server.server_port}/")
    toggle = page.get_by_title("切换侧栏 (⌘B)")
    sidebar = page.locator("nav[data-level=threads]")
    text = page.locator("textarea")
    main = page.locator("main")
    bot = lambda name: page.locator(f'nav button[title*="(@{name})"]')
    entry = lambda name: sidebar.get_by_title(name, exact=True)
    def send(value):
        text.fill(value)
        text.press("Enter")
    def calls(cmd):
        return page.evaluate("c=>calls.filter(x=>x.cmd===c)", cmd)
    def press(key):
        page.keyboard.press("Meta+"+key)

    toggle.click()
    primary = sidebar
    more = lambda side: side.get_by_text("加载更多历史…",exact=True).click()
    page.evaluate("window.failMore=true")
    more(primary)
    expect(primary).to_contain_text("timeout")
    page.evaluate("window.failMore=false")
    primary.get_by_text("重试",exact=True).click()
    delete_from_list(primary, "Palette 55")
    more(primary)
    expect(primary).to_contain_text("Palette 111")
    page.evaluate("window.dispatchEvent(new Event('focus'))")
    expect(primary).not_to_contain_text("Palette 111")
    more(primary)
    expect(primary).to_contain_text("Palette 56")
    expect(primary).not_to_contain_text("Palette 55")
    bot("coder").click()
    entry("Desktop sample").wait_for()
    more(sidebar)
    more(sidebar)
    entry("Older 135").wait_for()
    assert [c["offset"] for c in calls("fetch_sessions_page") if c["botId"]=="coder"][-3:] == [0,50,100]
    assert not calls("ensure_bot_chat") and not calls("create_bot_session")
    expect(text).to_have_count(1)
    page.wait_for_timeout(200)
    boxes = page.locator("nav,main").evaluate_all("xs=>xs.map(x=>x.getBoundingClientRect().x)")
    assert len(boxes)==3 and boxes[0]==0 and boxes[0]<boxes[1]<boxes[2]
    assert sidebar.get_by_title("新建对话 (⌘N)").bounding_box()["x"]>=76
    for label in ["调整身份栏宽度","调整会话栏宽度"]:
        grip=page.get_by_role("separator",name=label)
        b=grip.bounding_box()
        start=int(grip.get_attribute("aria-valuenow"))
        page.mouse.move(b["x"]+4,100)
        page.mouse.down()
        page.mouse.move(b["x"]+36,100,steps=5)
        page.mouse.up()
        assert int(grip.get_attribute("aria-valuenow"))==start+32
    widths=page.evaluate("localStorage.dermes_workspace_widths_v2")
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
    duration=sidebar.evaluate("el=>getComputedStyle(el.parentElement.parentElement).transitionDuration")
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
    expect(sidebar).to_contain_text("未获 API 授权")
    expect(sidebar).not_to_contain_text("暂无会话")
    send("denied draft")
    bot("writer").click()
    bot("denied").click()
    page.evaluate("window.dispatchEvent(new Event('focus'))")
    expect(text).to_have_value("denied draft")
    page.wait_for_timeout(150)
    assert len([c for c in calls("fetch_sessions_page") if c["botId"]=="denied"])==1
    assert not calls("ensure_bot_chat") and not calls("send_message")
    page.evaluate("window.retry=true")
    sidebar.get_by_text("重试",exact=True).click()
    expect(sidebar).to_contain_text("暂无会话")
    bot("empty").click()
    create=sidebar.get_by_title("新建对话 (⌘N)",exact=True)
    create.click()
    assert not calls("create_bot_session")
    page.evaluate("window.failCreate=true")
    send("first")
    expect(page.get_by_text("新建会话失败：404")).to_be_visible()
    expect(text).to_have_value("first")
    assert not calls("send_message")
    page.evaluate("window.failCreate=false")
    create.click()
    expect(text).to_have_value("first")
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
    assert calls("send_message")[-1]["payload"]["sessionId"]=="new-0"
    assert calls("send_message")[-1]["payload"]["botId"]=="empty"
    running = sidebar.locator("[data-thread][aria-current=true]")
    running.get_by_title("在本机归档").click()
    expect(running).to_contain_text("first")
    running.click(button="right")
    expect(sidebar.locator("dialog[open]")).to_be_visible()
    page.keyboard.press("Escape")
    expect(sidebar.locator("dialog[open]")).to_have_count(0)
    expect(main).to_contain_text("已排队")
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
    assert calls("send_message")[-1]["payload"]["sessionId"]=="new-0"
    page.reload()
    expect(page.locator('[data-sidebar-shell="pinned"]')).to_be_visible()
    assert page.evaluate("localStorage.dermes_workspace_widths_v2")==widths
    bot("empty").click()
    entry("first").click()
    expect(main).to_contain_text("answer second")
    expect(main.get_by_text("accepted note",exact=True)).to_have_count(1)
    press("k")
    search.fill("effort")
    expect(panel).to_contain_text("high ✓")
    panel.get_by_text("思考强度 · 跟随默认",exact=True).click()
    attach(text)
    page.evaluate("window.refuse=true")
    send("refused")
    expect(text).to_be_disabled()
    expect(main).to_contain_text("409")
    assert len(calls("send_message"))==1
    assert not calls("send_message")[0]["payload"].get("reasoningEffort")
    main.get_by_text("在新会话继续",exact=True).click()
    page.get_by_text("确认创建").click()
    expect(text).to_have_value("refused")
    expect(text).to_be_focused()
    expect(main.get_by_title("移除",exact=True)).to_have_count(2)
    assert len(calls("send_message"))==1
    page.evaluate("window.refuse=false")
    send("explicit next")
    expect(main).to_contain_text("answer explicit next")
    sent=calls("send_message")[-1]["payload"]
    assert "mock body" in sent["prompt"] and len(sent["images"])==1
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
    page.evaluate("window.increment=true")
    for _ in range(2):
        bot("writer").click()
        expect(main.get_by_text("external reply",exact=True)).to_have_count(1)
        expect(text).to_have_value("bind two")
    page.evaluate("window.block='writer';window.dispatchEvent(new Event('focus'))")
    expect(sidebar).to_contain_text("仅本地缓存")
    before=len(calls("load_remote_session"))
    bot("writer").click()
    expect(text).to_have_value("bind two")
    assert len(calls("load_remote_session"))==before
    page.evaluate("window.block=null")
    sidebar.get_by_text("重试",exact=True).click()
    expect(sidebar).not_to_contain_text("未获 API 授权")
    print("empty, retries, creation, sends, steer, reopen, permission and binding passed")
    page.evaluate("window.original=document.querySelector('textarea')")
    page.set_viewport_size({"width":720,"height":520})
    def only(selector):
        expect(page.locator("nav:visible, main:visible")).to_have_count(1)
        expect(page.locator(selector)).to_be_visible()
        assert page.locator(selector).bounding_box()["width"]==720
        assert page.evaluate("original===document.querySelector('textarea')")
    only("nav[data-level=threads]")
    sidebar.get_by_title("返回身份空间").click()
    only("nav[data-level=spaces]")
    bot("writer").click()
    only("nav[data-level=threads]")
    entry("Writer history").click()
    only("main")
    page.get_by_title("返回会话").click()
    only("nav[data-level=threads]")
    sidebar.get_by_title("返回身份空间").click()
    only("nav[data-level=spaces]")
    page.get_by_title("返回聊天 (⌘B)").click()
    only("main")
    press("b")
    create.click()
    only("main")
    press("n")
    only("main")
    press("b")
    sidebar.get_by_title("返回身份空间").click()
    bot("default").click()
    only("nav[data-level=threads]")
    sidebar.get_by_title("返回身份空间").click()
    bot("writer").click()
    entry("Bot Chat").click()
    expect(text).to_have_value("bind two")
    press("b")
    only("nav[data-level=threads]")
    # 后台目录缩成只有 default 时显示当前聊天，保留原分身草稿，不得静默改发。
    page.evaluate("window.singleBot=true;window.dispatchEvent(new Event('focus'))")
    expect(sidebar).to_have_count(0)
    only("main")
    expect(text).to_have_value("bind two")
    page.evaluate("window.singleBot=false;window.dispatchEvent(new Event('focus'))")
    expect(sidebar).to_be_visible()
    only("nav[data-level=threads]")
    page.set_viewport_size({"width":759,"height":520})
    expect(main).not_to_be_visible()
    page.set_viewport_size({"width":760,"height":520})
    expect(page.locator("nav:visible")).to_have_count(2)
    expect(main).to_be_visible()
    press("b")
    page.mouse.move(3,115)
    expect(page.locator('.drawer-motion[data-open="true"] button[title*="(@writer)"]')).to_be_visible()
    assert main.bounding_box()["width"]==760
    page.mouse.move(560,205)
    expect(page.locator("nav")).to_have_count(0)
    press("b")
    page.emulate_media(reduced_motion="reduce",color_scheme="dark")
    page.set_viewport_size({"width":1180,"height":740})
    expect(page.locator("nav")).to_have_count(2)
    assert sidebar.evaluate("el=>getComputedStyle(el.parentElement.parentElement).transitionDuration")=="0s"
    print("motion and color",page.locator("nav").evaluate_all("xs=>xs.map(x=>[getComputedStyle(x).transitionDuration,getComputedStyle(x).color])"))
    entry("Writer history").click()
    expect(main).to_contain_text("writer same line 79")
    page.evaluate("window.hold=true")
    send("before reload")
    expect(main).to_contain_text("已排队")
    page.reload()
    expect(page.locator('[data-sidebar-shell="pinned"]')).to_be_visible()
    bot("writer").click()
    entry("Writer history").click()
    expect(main).to_contain_text("before reload")
    expect(main).to_contain_text("本轮已中断")
    assert not calls("send_message") and not errors, errors
    print("narrow, reverse, floating, reduced motion, interrupted send passed")


def api_regression(page):
    page.set_default_timeout(5000)
    page.add_init_script(MOCK)
    errors=[]
    page.on("pageerror",lambda error:errors.append(str(error)))
    page.goto(f"http://127.0.0.1:{server.server_port}/")
    page.get_by_title("切换侧栏 (⌘B)").click()
    text=page.locator("textarea")
    main=page.locator("main")
    side=page.locator("nav[data-level=threads]")
    bot=lambda name:page.locator(f'nav button[title*="(@{name})"]')
    def send(value):
        text.fill(value)
        text.press("Enter")
    def sent():
        return page.evaluate("calls.filter(c=>c.cmd==='send_message').map(c=>c.payload)")
    def palette(query):
        page.keyboard.press("Meta+k")
        page.locator("input[type=text]").fill(query)
        return page.locator("div.overscroll-contain")
    bot("coder").click()
    for cmd in ["/new","/reset","/compact"]:
        send(cmd)
        expect(page.get_by_text("当前会话无法使用原生压缩，未发送消息")).to_be_visible()
        expect(text).to_have_value(cmd)
    assert not sent() and not page.evaluate("calls.some(c=>c.cmd==='compact_bot_session')")
    side.get_by_title("Coder history",exact=True).click()
    expect(main).to_contain_text("line 79")
    attach(text)
    for i,(status,code,label) in enumerate([
        (409,"unknown_execution","执行结果未知"),(503,"admission_queued","已受理并排队"),
        (409,"idempotency_key_conflict","幂等键冲突"),(409,"session_busy","另一端忙碌"),
        (409,"approval_not_pending","opaque"),
    ]):
        page.evaluate("([status,code,i])=>{window.rejectOnly=i%2;window.apiError={status,code,message:'opaque'}}",[status,code,i])
        send("draft-"+str(i))
        expect(main).to_contain_text(label)
        expect(main).not_to_contain_text("在新会话继续")
        expect(text).to_have_value("draft-"+str(i))
        expect(main.get_by_title("移除",exact=True)).to_have_count(2)
        if i<2:
            text.press("Enter")
            expect(main.get_by_role("alert")).to_contain_text("勿重复发送")
            main.get_by_text("已在原入口核实").click()
        assert len(sent())==i+1
    page.evaluate("window.apiError={status:409,code:'permission_denied',message:'opaque'}")
    send("readonly draft")
    expect(text).to_be_disabled()
    main.get_by_text("在新会话继续",exact=True).click()
    expect(main.get_by_role("dialog")).to_contain_text("20/40")
    main.get_by_text("取消",exact=True).click()
    expect(text).to_have_value("readonly draft")
    expect(main.get_by_title("移除",exact=True)).to_have_count(2)
    assert len(sent())==6
    page.evaluate("window.apiError=null; window.longHistory=true")
    side.get_by_title("Desktop sample",exact=True).click()
    main.get_by_text("在新会话继续",exact=True).click()
    dialog=main.get_by_role("dialog")
    for fragment in ["Mock","node","@coder","20/25","8,000","超长问答已截断","需手动发送"]:
        expect(dialog).to_contain_text(fragment)
    dialog.get_by_text("确认创建").evaluate("el=>{el.click();el.click()}")
    expect(text).to_be_focused()
    assert len(sent())==6
    page.wait_for_function("JSON.parse(localStorage.dermes_threads_v1).some(t=>t.seedHistoryOnce)")
    assert page.evaluate("JSON.parse(localStorage.dermes_threads_v1).filter(t=>t.seedHistoryOnce).length")==1
    send("manual")
    expect(main).to_contain_text("answer manual")
    first=sent()[-1]
    assert first["botId"]=="coder" and first["sessionId"] is None
    history=first["conversationHistory"]
    assert len(history)==40 and history[0]["content"]=="line-10"
    assert len(history[-1]["content"])+len(history[-2]["content"])==8000
    palette("luna").get_by_text("切换当前会话模型：luna",exact=True).first.click()
    palette("effort").get_by_text("思考强度 · high",exact=True).click()
    send("model-a")
    expect(main).to_contain_text("answer model-a")
    a=sent()[-1]
    assert not a["conversationHistory"] and a["providerOverride"]=="test" and a["reasoningEffort"]=="high"
    palette("luna").get_by_text("切换当前会话模型：luna",exact=True).last.click()
    expect(palette("effort")).to_contain_text("未声明可用档位")
    page.keyboard.press("Escape")
    page.evaluate("window.hold=true")
    send("model-b")
    expect(main).to_contain_text("已排队")
    b=sent()[-1]
    assert a["modelOverride"]==b["modelOverride"]=="luna" and b["providerOverride"]=="other" and b["reasoningEffort"] is None
    send("same")
    expect(main).to_contain_text("追加指令已接收")
    page.evaluate("window.delaySteer=true")
    send("  same  ")
    page.wait_for_function("!!window.releaseSteer")
    text.fill("later")
    attach(text)
    page.evaluate("window.hold=false;proceed()")
    expect(main).to_contain_text("answer model-b")
    bot("writer").click()
    text.fill("other slot")
    page.evaluate("releaseSteer()")
    expect(text).to_have_value("other slot")
    bot("coder").click()
    side.get_by_title("Desktop sample · 继续",exact=True).click()
    expect(text).to_have_value("  same  \nlater")
    expect(main.get_by_title("移除",exact=True)).to_have_count(2)
    expect(main.get_by_text("same",exact=True)).to_have_count(1)
    assert len({p["requestId"] for p in sent()})==len(sent())==9
    # 取消时只停止绑定的请求，迟到的 completed 不得提交半截响应。
    bot("writer").click()
    side.get_by_title("Writer history",exact=True).click()
    expect(main).to_contain_text("writer same line")
    page.evaluate("window.hold=true")
    send("cancel me")
    expect(main).to_contain_text("已排队")
    page.evaluate("window.decisions=[]")
    allow=main.get_by_role("button",name="允许一次")
    for approval in ["a1","a2"]:
        page.evaluate("""id=>emit('approval_requested',{runId:'r',approvalId:id,choices:['once','deny'],
          toolName:'terminal',commandPreview:'mock-'+id,detail:''})""",approval)
        if approval=="a1":
            allow.click()
            expect(page.get_by_text("审批没有送达",exact=False)).to_be_visible()
        expect(allow).to_be_enabled()
        allow.click()
        expect(allow).to_have_count(0)
    assert page.evaluate("decisions")==[["a1","once"],["a1","once"],["a2","once"]]
    # 生成中切换引擎，下一轮使用新通道，取消仍指向原请求。
    page.evaluate("health.activeTransport='gateway';window.dispatchEvent(new Event('focus'))")
    page.keyboard.press("Meta+k")
    expect(page.get_by_text("已连接 · Gateway",exact=False)).to_be_visible()
    page.keyboard.press("Escape")
    page.evaluate("emit('started',{responseId:'partial'});emit('activity',{name:'compact',running:true,failed:false})")
    expect(main).to_contain_text("正在压缩上下文")
    page.keyboard.press("Escape")
    expect(main).to_contain_text("本轮已中断")
    expect(main).not_to_contain_text("正在压缩上下文")
    assert page.evaluate("calls.filter(c=>c.cmd==='cancel_stream').map(c=>c.requestId)")==[sent()[-1]["requestId"]]
    page.evaluate("window.hold=false;proceed()")
    send("after stop")
    expect(main).to_contain_text("answer after stop")
    assert sent()[-1]["previousResponseId"] is None
    assert page.evaluate("calls.filter(c=>c.cmd==='send_message').at(-1).transport")== "gateway"
    bot("coder").click()
    side.get_by_title("Desktop sample · 继续",exact=True).click()
    page.evaluate("window.apiError={status:403,code:'gateway_auth_failed',message:'opaque'}")
    text.press("Enter")
    expect(side).to_contain_text("未获 API 授权")
    expect(text).to_have_value("  same  \nlater")
    assert not errors,errors
    print("structured failures, no replay, continuation caps, same-name providers, scoped late steer passed")


def gateway_regression(page):
    page.add_init_script(MOCK + r"""
health.activeTransport="gateway";
const base=window.__TAURI_INTERNALS__.invoke;
let paused=true, approval=true;
window.controls=[];
window.__TAURI_INTERNALS__.invoke=async(cmd,args={})=>{
  const {sessionId,botId}=args;
  if(cmd==="fetch_sessions_page"&&botId==="coder")return {...await base(cmd,args),canonicalSessionId:"main-coder"};
  if(cmd==="load_remote_session")return {sessionId,readOnly:false,messages:await base(cmd,args),
    pausedUnknown:sessionId==="old"&&paused?{sessionId,admissionId:"a",executionGeneration:9}:null,
    approvals:sessionId==="old"&&!paused&&approval?[{approvalId:"prompt",choices:["deny"],executionGeneration:10,
      commandPreview:"test command",toolName:"terminal",detail:""}]:[]};
  if(["compact_bot_session","respond_pending_approval","resolve_unknown_session_turn"].includes(cmd)){
    controls.push({cmd,...args});
    if(botId!=="coder"||args.profileId!=="node")throw Error("wrong target");
    if(cmd==="compact_bot_session")return "压缩完成";
    if(cmd==="resolve_unknown_session_turn")paused=false;
    if(cmd==="respond_pending_approval")approval=false;
    return;
  }
  return base(cmd,args);
};
""")
    errors=[]
    page.on("pageerror",lambda e:errors.append(str(e)))
    page.set_default_timeout(4500)
    page.goto(f"http://127.0.0.1:{server.server_port}/")
    page.get_by_title("切换侧栏 (⌘B)").click()
    text=page.locator("textarea")
    main=page.locator("main")
    side=page.locator("nav[data-level=threads]")
    page.evaluate("window.original=document.querySelector('textarea')")
    page.locator('nav[data-level=spaces] button[title*="(@coder)"]').click()
    side.get_by_title("Desktop sample",exact=True).click()
    unlock=main.get_by_text("丢弃未决状态并解锁队列",exact=True)
    expect(unlock).to_be_visible()
    expect(main).not_to_contain_text("在新会话继续")
    text.fill("retained")
    text.press("Enter")
    assert not page.evaluate("controls.length || calls.some(c=>c.cmd==='send_message')")
    unlock.click()
    expect(main).to_contain_text("test command")
    expect(main).not_to_contain_text("始终允许")
    main.get_by_text("拒绝",exact=True).click()
    expect(main).not_to_contain_text("test command")
    expect(text).to_have_value("retained")
    assert not page.evaluate("calls.some(c=>c.cmd==='send_message')")
    assert page.evaluate("controls[0]")==dict(cmd="resolve_unknown_session_turn",profileId="node",botId="coder",sessionId="old",admissionId="a",executionGeneration=9)
    assert page.evaluate("controls[1].approvalId==='prompt' && controls[1].choice==='deny' && controls[1].executionGeneration===10")
    text.press("Enter")
    expect(main).to_contain_text("answer retained")
    assert page.evaluate("calls.find(c=>c.cmd==='send_message').payload.sessionId")== "old"
    side.get_by_text("主对话 · Bot Chat",exact=True).click()
    expect(text).to_have_value("")
    attach(text)
    for cmd in ["/new","/reset","/compact"]:
        text.fill(cmd)
        text.press("Enter")
        expect(text).to_have_value("")
        expect(main.get_by_title("移除",exact=True)).to_have_count(2)
    assert page.evaluate("controls.length===5 && controls.slice(2).every(c=>c.cmd==='compact_bot_session'&&c.sessionId==='main-coder')")
    assert page.evaluate("original===document.querySelector('textarea') && calls.filter(c=>c.cmd==='send_message').length===1")
    assert not errors, errors
    print("Gateway DESK, explicit unlock, recovered approval and native compact with retained attachments passed")


if __name__ == "__main__":
    handler = partial(Quiet, directory=str(Path(__file__).resolve().parents[1] / "dist"))
    with Server(("127.0.0.1", 0), handler) as server, sync_playwright() as pw, open_browser(pw) as browser:
        Thread(target=server.serve_forever, daemon=True).start()
        page = browser.new_page(viewport={"width":1180,"height":740})
        archive_regression(browser.new_page(viewport={"width":1180,"height":740}))
        gateway_regression(browser.new_page(viewport={"width":1180,"height":740}))
        navigation(page)
        page.close()
        api_regression(browser.new_page(viewport={"width":1180,"height":740}))
        check(browser.new_page(viewport={"width":1180,"height":740}))
