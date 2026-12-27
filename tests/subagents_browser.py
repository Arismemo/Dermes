"""M10. Production frontend in a disposable profile with synthetic Tauri channels."""
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from playwright.sync_api import sync_playwright, expect
from workspace_browser import WORKSPACE, Quiet, shot

MOCK = WORKSPACE + r"""
window.hold = true;
window.operations = [];
window.timers = new Set();
const startTimer = window.setTimeout, stopTimer = window.clearTimeout;
window.setTimeout = (fn, wait, ...args) => {
  if (wait !== 1500) return startTimer(fn,wait,...args);
  const id = startTimer(()=>{timers.delete(id); fn(...args)},wait);
  timers.add(id);
  return id;
};
window.clearTimeout = id => { timers.delete(id); stopTimer(id); };
const upstream=window.__TAURI_INTERNALS__.invoke;
window.__TAURI_INTERNALS__.invoke=async (cmd,args={})=>{
  if (cmd==='list_session_checkpoints') return {enabled:false,checkpoints:[]};
  if (!cmd.endsWith('_subagent')) return upstream(cmd,args);
  operations.push({cmd,...args});
  if (cmd==='tail_subagent') {
    const late=window.slowRead;
    if(late) await new Promise(r=>window.finishRead=r);
    if(window.failRead) throw Error('private error');
    const text = late?'迟到日志':Array.from({length:40},(_,i)=>'模拟输出 '+i).join('\n')+'\n';
    return {available:true,text,truncated:true};
  }
  if (window.slowWrite) await new Promise(r=>window.finishWrite=r);
  if (window.failed) throw Error('private error');
  return window.reply || (cmd==='steer_subagent'?'queued':'requested');
};
window.child=(n,row={})=>emit('subagent_updated',{subagent:{
  key:'id:#'+n,subagentId:'#'+n,title:['核对协议','检查回归','检查回归'][n-1],
  status:'running',activeTool:'read_file',model:'mock',summary:null,depth:1,
  durationMs:null,verified:true,acceptingSteer:true,missedSteer:false,...row}});
window.delegate=()=>emit('tool_call_started',{name:'delegate_task',callId:'d',arguments:'模拟委派目标'});
window.done=()=>emit('tool_call_finished',{callId:'d',output:'汇总结果'});
window.tails=()=>operations.filter(o=>o.cmd==='tail_subagent').length;
"""


def check(page, url, mode):
    api = mode in ("api", "remote")
    page.add_init_script(MOCK + f"window.gateway={str(not api).lower()};window.remote={str(mode=='remote').lower()};")
    page.goto(url)
    page.wait_for_function("records.some(r=>r.cmd==='fetch_bots_workspace')")
    main = page.locator("main")
    composer = main.locator("textarea")
    expect(main.locator("header button")).to_have_count(1)
    expect(main.locator("[data-subagents]")).to_have_count(0)
    expect(composer).to_have_count(1)
    page.keyboard.press("Meta+b")
    page.locator('[data-space="coder"]').click()
    composer.fill("并行核对实现和测试")
    composer.press("Enter")
    page.wait_for_function("!!window.proceed")
    page.evaluate("window.original=document.querySelector('main textarea')")
    assert page.evaluate("!operations.length && !timers.size")
    page.evaluate("delegate(); child(1); child(2); child(3); child(2,{activeTool:'terminal'});"
                  "child(1,{status:'completed',durationMs:12400,summary:'核对完成'}); child(1)")
    tree = main.locator("[data-subagents]")
    trace = main.get_by_role("button", name="正在并行协作")
    if api:
        page.evaluate("done(); proceed()")
        expect(main).to_contain_text("answer 并行核对")
        main.get_by_role("button", name="已执行 1 项操作").click()
        main.get_by_role("button", name="delegate_task").click()
        expect(main).to_contain_text("模拟委派目标")
        expect(main).to_contain_text("汇总结果")
        expect(tree).to_have_count(0)
        expect(main).not_to_contain_text("子代理")
        assert page.evaluate("!operations.length && !timers.size")
        return

    expect(trace).to_contain_text("2 个子代理运行中（1/3 已完成）")
    expect(tree).to_have_count(0)
    trace.click()
    rows=tree.locator("button[aria-expanded]")
    expect(rows).to_have_count(3)
    expect(rows.nth(1)).to_contain_text("terminal")
    expect(rows.nth(2)).to_contain_text("read_file")
    rows.first.click()
    expect(tree).to_contain_text("核对完成")
    assert page.evaluate("!timers.size && !tails()")
    if mode=="late":
        page.evaluate("window.slowRead=true")
    if mode=="unverified":
        page.evaluate("child(4,{subagentId:null,title:'旧版事件',verified:false});child(5,{title:'仅有名单',verified:false})")
        for i in (3,4):
            rows.nth(i).click()
            expect(tree.get_by_role("textbox")).to_have_count(0)
            expect(tree).to_contain_text("仅供查看")
        assert page.evaluate("!operations.length && !timers.size")
        page.evaluate("child(2,{acceptingSteer:false})")
        rows.nth(1).click()
        expect(tree.get_by_role("button",name="中止",exact=True)).to_be_enabled()
        expect(tree.get_by_role("button",name="插话",exact=True)).to_be_disabled()
        page.evaluate("child(2,{verified:false})")
        expect(tree.get_by_role("textbox")).to_have_count(0)
        assert page.evaluate("!timers.size")
        page.evaluate("done();proceed()")
        return
    rows.nth(1).click()
    field=tree.get_by_role("textbox")
    steer=tree.get_by_role("button",name="插话",exact=True)
    interrupt=tree.get_by_role("button",name="中止",exact=True)
    log=tree.locator("pre")
    if mode=="late":
        page.wait_for_function("!!window.finishRead")
        rows.nth(1).click()
        rows.nth(1).click()
        page.wait_for_timeout(1600)
        assert page.evaluate("tails()===1 && !timers.size")
        page.evaluate("window.slowRead=false;finishRead()")
        expect(log).to_contain_text("模拟输出 39")
        expect(tree).not_to_contain_text("迟到日志")
        assert page.evaluate("tails()===2")
        page.evaluate("window.slowRead=true; window.finishRead=null")
        page.wait_for_function("!!window.finishRead")
        page.evaluate("emit('error',{message:'模拟连接已断开'})")
        expect(field).to_have_count(0)
        page.evaluate("finishRead();proceed()")
        expect(main).not_to_contain_text("迟到日志")
        assert page.evaluate("!timers.size && tails()===3")
        return

    expect(log).to_contain_text("模拟输出 39")
    assert log.inner_text().splitlines()==[f"模拟输出 {i}" for i in range(10,40)]
    assert page.evaluate("timers.size===1 && tails()===1")
    composer.fill("主输入框草稿")
    field.fill("仅检查测试")
    for key in ("Enter","Escape","Meta+k","Meta+m","Meta+n","Meta+1"):
        field.press(key)
    field.dispatch_event("compositionstart")
    field.press("Enter")
    field.dispatch_event("compositionend")
    expect(field).to_have_value("仅检查测试")
    expect(composer).to_have_value("主输入框草稿")
    assert page.evaluate("!operations.some(o=>o.cmd!=='tail_subagent') && "
                         "!calls.some(c=>['steer_stream','cancel_stream'].includes(c.cmd)) && "
                         "calls.filter(c=>c.cmd==='send_message').length===1 && original===document.querySelector('main textarea')")

    if mode=="switch":
        page.locator('[data-space="writer"]').click()
        expect(tree).to_have_count(0)
        assert page.evaluate("!timers.size")
        page.locator('[data-space="coder"]').click()
        trace.click()
        rows.nth(1).click()
        expect(field).to_have_value("仅检查测试")
        expect(composer).to_have_value("主输入框草稿")
        page.wait_for_function("timers.size===1")
        page.get_by_title("Desktop sample",exact=True).click()
        expect(tree).to_have_count(0)
        assert page.evaluate("!timers.size")
        page.evaluate("proceed()")
        return
    if mode=="timers":
        page.wait_for_function("tails()===2")
        assert len(log.inner_text().splitlines())==30
        rows.nth(1).click()
        assert page.evaluate("!timers.size")
        rows.nth(1).click()
        page.wait_for_function("timers.size===1")
        page.evaluate("window.dispatchEvent(new Event('blur'))")
        assert page.evaluate("!timers.size")
        page.evaluate("window.dispatchEvent(new Event('focus'))")
        page.wait_for_function("timers.size===1")
        page.evaluate("""Object.defineProperty(document,'hidden',{value:true,configurable:true});
            document.dispatchEvent(new Event('visibilitychange'))""")
        assert page.evaluate("!timers.size")
        page.evaluate("delete document.hidden; document.dispatchEvent(new Event('visibilitychange'))")
        page.wait_for_function("timers.size===1")
        # Scroll the selected detail above the viewport during a long parent reply.
        page.evaluate(r"emit('text_delta',{delta:'父级进度\n\n'.repeat(60)})")
        page.wait_for_function("timers.size===0")
        rows.nth(1).scroll_into_view_if_needed()
        page.wait_for_function("timers.size===1")
        trace.click()
        assert page.evaluate("!timers.size")
        trace.click()
        rows.nth(1).click()
        page.wait_for_function("timers.size===1")
        page.evaluate("child(2,{status:'completed'})")
        expect(field).to_have_count(0)
        assert page.evaluate("!timers.size")
        rows.nth(2).click()
        page.wait_for_function("timers.size===1")
        page.evaluate("done();proceed()")
        expect(main).to_contain_text("已停止跟踪")
        n=page.evaluate("tails()")
        page.wait_for_timeout(1650)
        assert page.evaluate("!timers.size && tails()=== "+str(n))
        return
    if mode=="rejected":
        page.evaluate("window.reply='rejected'")
        steer.click()
        expect(tree).to_contain_text("拒绝了插话")
        expect(field).to_have_value("仅检查测试")
        expect(steer).to_be_disabled()
        page.evaluate("window.reply='not_found'")
        interrupt.click()
        expect(tree).to_contain_text("未找到运行中的子代理")
    elif mode=="unknown":
        page.evaluate("window.failed=true")
        steer.click()
        expect(tree).to_contain_text("结果不明")
        expect(tree).not_to_contain_text("private")
        expect(tree).to_contain_text("仅检查测试")
    else:
        shot(page,"m10-"+mode)
        page.evaluate("window.slowWrite=true")
        steer.click()
        page.wait_for_function("!!window.finishWrite")
        expect(steer).to_be_disabled()
        expect(interrupt).to_be_disabled()
        page.evaluate("window.slowWrite=false;finishWrite()")
        expect(tree).to_contain_text("已排队，尚未确认送达")
        interrupt.click()
        expect(tree).to_contain_text("已请求中止")
        assert page.evaluate("""operations.every(o=>o.target.profileId==='node' && o.target.botId==='coder' &&
            o.target.sessionId==='main-coder' && o.target.requestId===calls.find(c=>c.cmd==='send_message').payload.requestId &&
            o.target.runId==='r' && o.target.subagentId==='#2') &&
            operations.filter(o=>o.cmd!=='tail_subagent').map(o=>o.cmd).join(',')==='steer_subagent,interrupt_subagent' &&
            operations.find(o=>o.cmd==='steer_subagent').text==='仅检查测试'""")
        page.evaluate("child(2,{status:'interrupted',missedSteer:true});child(3,{status:'completed'});done()")
        expect(tree).to_contain_text("插话未送达")
        expect(rows.nth(2)).to_contain_text("已完成")
    assert page.evaluate("!timers.size")
    page.evaluate("proceed()")
    expect(main).to_contain_text("answer 并行核对")
    expect(composer).to_have_value("主输入框草稿")
    assert page.evaluate("""!calls.some(c=>['steer_stream','cancel_stream'].includes(c.cmd)) &&
      !JSON.stringify(localStorage).includes('模拟输出') && !JSON.stringify(localStorage).includes('仅检查测试')""")
    if mode in ("light","dark"):
        shot(page,"m10-settled-"+mode)


if __name__=="__main__":
    handler=partial(Quiet,directory=str(Path(__file__).resolve().parents[1]/"dist"))
    with ThreadingHTTPServer(("127.0.0.1",0),handler) as server,sync_playwright() as pw:
        Thread(target=server.serve_forever,daemon=True).start()
        browser=pw.chromium.launch(channel="chrome",headless=True)
        for mode in ("light","dark","timers","late","switch","unverified","rejected","unknown","api","remote"):
            page=browser.new_page(color_scheme="dark" if mode=="dark" else "light",
                viewport={"width":900 if mode=="dark" else 1220,"height":780})
            errors=[]
            page.on("pageerror",lambda e:errors.append(str(e)))
            page.set_default_timeout(5000)
            check(page,f"http://127.0.0.1:{server.server_port}/",mode)
            assert not errors, errors
            page.close()
            print(mode,"passed",flush=True)
        browser.close()
