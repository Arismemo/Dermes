"""Doc 32. Production assets, isolated storage and simulated Tauri IPC only."""
from functools import partial
from threading import Thread
from playwright.sync_api import sync_playwright, expect
from browser_support import ROOT, Quiet, Server, open_browser
from session_browser import MOCK, delete_from_list

SCRIPT = MOCK + r"""
health.activeTransport = "gateway"; window.delay = delay;
sessions.default = Array.from({length:10}, (_,i) => row('p'+i,'Topic '+i,'desktop',100-i));
sessions.coder = [row('same','B','desktop')];
sessions.architect = [row('same','C','desktop')];
delete sessions.empty;
delete sessions.writer;
delete sessions.denied;
sessions.denied = [];
const base = window.__TAURI_INTERNALS__.invoke, handlers = [];
window.__TAURI_INTERNALS__.transformCallback = callback => handlers.push(callback);
window.reads = []; window.seen = []; window.skeletons = []; window.lag = 0;
window.__TAURI_INTERNALS__.invoke = async (cmd, args={}) => {
  const {sessionId:id, botId:bot, prefetch} = args;
  if(cmd==='plugin:event|listen' && args.event==='dermes://menu-action') {
    window.menu = key => handlers[args.handler-1]({payload:{kind:"shortcut",key,shift:false}});
    return args.handler;
  }
  if(cmd==='fetch_inbox') return bot==="default" ?
    [{jobId:"routine",sessionId:"p6",deliveredAt:123,executionId:"run",unread:true}] : [];
  if(cmd==='read_inbox') { seen.push(id); return true; }
  if(cmd==='send_message') {
    const emit = (type,data={}) => args.onEvent.onmessage({type,...data});
    if(window.gate) await new Promise(r=>window.admit=r);
    emit('started',{sessionId:args.payload.sessionId || "bound",runId:"mock",responseId:""});
    emit('text_delta',{delta:'mock reply'});
    if(window.gate) await new Promise(r=>window.complete=r);
    emit('completed',{sessionId:args.payload.sessionId || "bound",runId:"mock",responseId:"",incomplete:false});
    return;
  }
  if(cmd!=='load_remote_session') return base(cmd,args);
  const entry = {id,bot,prefetch:!!prefetch,at:performance.now()};
  reads.push(entry);
  if(prefetch && window.blockHover) await new Promise(r=>window.releaseHover=r);
  if(!prefetch && lag) await delay(lag);
  const rows=Array.from({length:id==='p0'?80:2},(_,i)=>({
    id:String(i),role:i%2?'assistant':'user',createdAtMs:i+1,content:bot+'/'+id+' row '+i
  }));
  if(id==='p0' && window.extra) rows.push({id:"new",role:"assistant",content:"external reply",createdAtMs:100});
  if(id==='p5') rows[1].content=Array.from({length:30},(_,i)=>"\x60\x60\x60js\nconst x"+i+" = "+i+";\n\x60\x60\x60").join("\n\n");
  if(prefetch && window.stale) rows[1].content="stale prefetch";
  entry.done=performance.now();
  return {messages:rows,sessionId:id,readOnly:false};
};
window.startWatching=()=>{
  window.original=document.querySelector("main textarea");
  new MutationObserver(changes=>{
    if(document.querySelectorAll("main textarea").length!==1 || original!==document.querySelector("main textarea") ||
       document.querySelectorAll("[data-message-list]").length>1) window.duplicate=true;
    for(const change of changes) for(const node of change.addedNodes)
      if(node.textContent.includes("正在读取服务端会话...")) {
        skeletons.push(performance.now());
        requestAnimationFrame(()=>{
          const label=[...document.querySelectorAll("main p")].find(p=>p.textContent==="正在读取服务端会话...");
          const bars=label?.previousElementSibling?.children;
          if(label?.checkVisibility() && bars?.length===3 && [...bars].every(bar=>bar.offsetHeight>0))
            window.visibleSkeletonAt=performance.now();
        });
      }
  }).observe(document.querySelector("main"),{childList:true,subtree:true});
};
window.press = key => dispatchEvent(new KeyboardEvent("keydown",{key,metaKey:true,cancelable:true}));
window.side = button => dispatchEvent(new MouseEvent("mouseup",{button,cancelable:true}));
window.frame = () => new Promise(resolve=>requestAnimationFrame(()=>resolve({
  text:document.querySelector("main").textContent, draft:original.value,
  space:document.querySelector("[data-space][aria-current=true]")?.dataset.space,
  top:document.querySelector("[data-message-list]")?.scrollTop,
  at:performance.now()
})));
"""

def new_page(browser, extra=""):
    page = browser.new_page(viewport={"width": 1180, "height": 740})
    page.set_default_timeout(5000)
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.add_init_script(SCRIPT + extra)
    page.goto(f"http://127.0.0.1:{server.server_port}/")
    page.get_by_title("切换侧栏 (⌘B)").click()
    expect(page.locator('[data-space="coder"]')).to_be_visible()
    expect(topic(page, 0)).to_be_visible()
    page.evaluate("startWatching()")
    return page


def topic(page, n):
    return page.locator("nav[data-level=threads]").get_by_title(f"Topic {n}", exact=True)


def finish(page):
    assert page.evaluate("!window.duplicate && original===document.querySelector('main textarea')")
    assert not errors, errors
    page.close()


def reading(browser):
    p = new_page(browser)
    main, feed = p.locator("main"), p.locator("[data-message-list]")
    p.evaluate("lag=350")
    # A pointer move can start hover prefetch before a slow runner dispatches
    # the click. Activate directly and sample the short-lived view in-page.
    topic(p, 0).evaluate("el=>el.click()")
    expect(main).to_contain_text("default/p0 row 79")
    reads, inserted, visible = p.evaluate("[reads.filter(r=>r.id==='p0'),skeletons,window.visibleSkeletonAt]")
    assert len(reads)==1 and not reads[0]["prefetch"], reads
    assert inserted and visible and inserted[0] <= visible < reads[0]["done"], (reads, inserted, visible)
    ms = inserted[0] - reads[0]["at"]
    assert 95 <= ms < 350, ms
    p.evaluate("skeletons=[]; lag=0")
    feed.evaluate("el=>el.scrollTop=420")
    expect(p.locator("[data-scroll-end]")).to_be_visible()
    p.evaluate("press('2')")
    expect(p.locator('[data-space=coder]')).to_have_attribute("aria-current", "true")
    p.locator("main textarea").fill("coder draft")
    result = p.evaluate("""async()=>{lag=300;window.extra=true;const start=performance.now();press('1');
      const f=await frame();return {...f,elapsed:f.at-start}}""")
    assert "default/p0 row 79" in result["text"] and abs(result["top"]-420)<=2, result
    expect(main).to_contain_text("external reply")
    assert abs(feed.evaluate("el=>el.scrollTop")-420)<=2
    expect(p.locator("[data-scroll-end]")).to_be_visible()
    assert p.evaluate("skeletons.length===0")
    expect(p.locator("[data-msg-id]")).to_have_count(81)
    expect(p.locator("[data-user-bubble]")).to_have_count(40)
    p.evaluate("lag=0")
    text=p.locator("main textarea")
    text.fill("mock followup")
    text.press("Enter")
    expect(main).to_contain_text("mock reply")
    expect(p.locator("[data-scroll-end]")).to_have_count(0)
    p.evaluate("press('2')")
    expect(text).to_have_value("coder draft")
    p.evaluate("press('1')")
    expect(main).to_contain_text("mock reply")
    assert feed.evaluate("el=>el.scrollHeight-el.clientHeight-el.scrollTop<=2")
    print(f"AC-SW01–05 slow skeleton {ms:.1f} ms, warm first RAF {result['elapsed']:.1f} ms, scrollTop {result['top']}")
    finish(p)


def admission(browser):
    p = new_page(browser)
    p.evaluate("window.stage=document.querySelector('[data-message-list]');window.gate=true")
    text = p.locator("main textarea")
    text.fill("first turn")
    text.press("Enter")
    p.wait_for_function("!!window.admit")
    assert p.evaluate("stage && stage===document.querySelector('[data-message-list]')")
    p.evaluate("admit()")
    expect(p.locator("main")).to_contain_text("mock reply")
    assert p.evaluate("stage===document.querySelector('[data-message-list]')")
    p.evaluate("complete()")
    expect(text).to_have_value("")
    assert p.evaluate("stage===document.querySelector('[data-message-list]')")
    print("AC-SW06 same Stage-0 scrollport before and after admission")
    finish(p)


def hover(browser):
    p = new_page(browser)
    p.mouse.move(1100, 700)
    p.evaluate("""async()=>{reads=[]; for(let i=0;i<5;i++){
      const row=document.querySelector('[title="Topic '+i+'"]');
      row.dispatchEvent(new PointerEvent('pointerover',{bubbles:true}));await delay(30);
      row.dispatchEvent(new PointerEvent('pointerout',{bubbles:true}));
    } await delay(100)}""")
    assert p.evaluate("reads.length===0")
    unread=p.locator("[data-thread]").filter(has_text="Topic 6")
    expect(unread).to_have_attribute("data-attention","unread")
    topic(p, 6).evaluate("el=>el.addEventListener('pointerenter',()=>window.entered=performance.now(),{once:true})")
    topic(p, 6).hover()
    p.wait_for_function("reads.some(r=>r.id==='p6' && r.prefetch && r.done)")
    intent_ms = p.evaluate("reads.find(r=>r.id==='p6').at-entered")
    assert intent_ms>=79, intent_ms
    expect(unread).to_have_attribute("data-attention","unread")
    assert p.evaluate("seen.length===0 && !calls.some(c=>['ensure_bot_chat','create_bot_session'].includes(c.cmd))")
    result=p.evaluate("""async()=>{lag=300;document.querySelector('[title="Topic 6"]').click();return frame()}""")
    assert "default/p6 row 1" in result["text"]
    p.wait_for_function("seen.includes('p6')")
    p.evaluate("lag=0;window.blockHover=true")
    topic(p, 7).hover()
    p.wait_for_function("!!window.releaseHover")
    topic(p, 8).hover()
    p.wait_for_timeout(130)
    coder=p.locator('[data-space=coder]')
    coder.hover()
    p.wait_for_timeout(130)
    assert p.evaluate("!reads.some(r=>r.id==='p8') && !calls.some(c=>c.cmd==='fetch_sessions_page'&&c.botId==='coder')")
    topic(p, 7).click()
    expect(p.locator("main")).to_contain_text("default/p7 row 1")
    p.evaluate("window.stale=true;releaseHover()")
    coder.hover()
    p.wait_for_function("calls.some(c=>c.cmd==='fetch_sessions_page'&&c.botId==='coder')")
    topic(p, 6).click()
    p.evaluate("lag=300")
    topic(p, 7).click()
    expect(p.locator("main")).to_contain_text("default/p7 row 1")
    denied=p.locator('[data-space=denied]')
    denied.click()
    expect(p.locator("nav[data-level=threads]")).to_contain_text("未获 API 授权")
    p.evaluate("press('1')")
    denied.hover()
    p.wait_for_timeout(210)
    assert p.evaluate("calls.filter(c=>c.cmd==='fetch_sessions_page'&&c.botId==='denied').length===1 && !reads.some(r=>r.bot==='denied')")
    print(f"AC-SW07–08 quick sweep, unread, prefetch {intent_ms:.1f} ms, L1/L2 single flight, stale completion and denial")
    finish(p)


def highlight(browser):
    p = new_page(browser)
    topic(p, 5).click()
    def colors():
        return p.locator("[data-code-block] pre span").evaluate_all("els=>els.map(el=>[el.textContent,getComputedStyle(el).color])")
    expect(p.locator("[data-token-cache]")).to_have_count(30)
    initial=colors()
    assert initial
    topic(p, 0).click()
    expect(p.locator("main")).to_contain_text("default/p0 row 79")
    elapsed=p.evaluate("""async()=>{const t=performance.now();document.querySelector('[title="Topic 5"]').click();
      return (await frame()).at-t}""")
    expect(p.locator('[data-token-cache=hit]')).to_have_count(30)
    assert initial==colors()
    text=p.locator("main textarea")
    for mode in ["dark-neutral", "light-warm"]:
        text.fill("/theme "+mode)
        text.press("Enter")
        expect(text).to_have_value("")
        if mode=="dark-neutral":
            dark=colors()
    assert dark!=colors()
    topic(p, 1).click()
    expect(p.locator("main")).to_contain_text("default/p1 row 1")
    topic(p, 5).click()
    expect(p.locator('[data-token-cache=hit]')).to_have_count(30)
    assert dark!=colors()
    print(f"AC-SW09 all 30 code blocks hit, identical colors, warm / dark isolated, first RAF {elapsed:.1f} ms")
    finish(p)


def history(browser):
    p = new_page(browser)
    text=p.locator("main textarea")
    main=p.locator("main")
    nav=p.locator("nav[data-level=threads]")
    topic(p, 0).click()
    expect(main).to_contain_text("default/p0 row 79")
    text.fill("draft A")
    for space, label in [("coder","B"),("architect","C")]:
        p.locator(f'[data-space="{space}"]').click()
        nav.get_by_title(label, exact=True).click()
        expect(main).to_contain_text(space+"/same row 1")
        text.fill("draft "+label)
    p.evaluate("press('[')")
    expect(text).to_have_value("draft B")
    p.evaluate("press('[')")
    expect(text).to_have_value("draft A")
    p.evaluate("press(']')")
    expect(text).to_have_value("draft B")
    p.evaluate("side(4)")
    expect(text).to_have_value("draft C")
    p.evaluate("side(3)")
    expect(text).to_have_value("draft B")
    p.evaluate("side(4);press('/')")
    expect(p.locator("[data-shortcut-sheet]")).to_contain_text("⌘[")
    p.evaluate("press('[');side(3);menu('[')")
    expect(text).to_have_value("draft C")
    p.keyboard.press("Escape")
    p.evaluate("press('['); menu('[')")
    expect(text).to_have_value("draft B")
    delete_from_list(nav,"B")
    p.evaluate("side(4)")
    expect(text).to_have_value("draft C")
    p.evaluate("side(3)")
    expect(text).to_have_value("draft A")
    print("AC-SW11 keyboard, mouse, native deduplication, modal guards and deleted visit")
    finish(p)


def rapid(browser):
    p = new_page(browser)
    text=p.locator("main textarea")
    for n in "123":
        p.evaluate("n=>press(n)",n)
        text.fill("slot "+n)
    p.evaluate("press('1')")
    topic(p, 5).click()
    expect(p.locator("[data-token-cache]")).to_have_count(30)
    text.fill("slot 1")
    p.evaluate("press('3')")
    timings=p.evaluate("""async()=>{const out=[];for(const key of '123123123'){
      const t=performance.now();press(key);await Promise.resolve();
      const rows=document.querySelectorAll('[data-code-block]').length;
      out.push([document.querySelector('[data-space][aria-current=true]').dataset.space,original.value,performance.now()-t,rows]);
    }return out}""")
    for index, (space,draft,ms,rows) in enumerate(timings):
        assert rows==(30 if index%3==0 else 0),timings
        assert (space,draft)==(["default","coder","architect"][index%3],"slot "+str(index%3+1)),timings
    print("AC-SW10 same microtask after keydown, draft and aria-current, ms", [round(t[2],2) for t in timings])
    finish(p)


if __name__ == "__main__":
    errors=[]
    with Server(("127.0.0.1",0),partial(Quiet,directory=str(ROOT/"dist"))) as server, sync_playwright() as pw, open_browser(pw) as browser:
        Thread(target=server.serve_forever,daemon=True).start()
        for check in [reading, admission, hover, highlight, rapid, history]:
            check(browser)
