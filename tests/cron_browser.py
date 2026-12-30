"""Production renderer, isolated old shard and mock native changes. No live jobs or gateway."""
from functools import partial
from pathlib import Path
from threading import Thread

from playwright.sync_api import sync_playwright, expect
from browser_support import Quiet, Server, open_browser
from session_browser import MOCK

SCRIPT = MOCK + r"""
health.activeTransport = "gateway";
const warning = "⚠️ Policy monitor blocked: monitor_url blocked: private/internal or unsafe destination";
Object.defineProperty(navigator,"clipboard",{value:{writeText:async text=>{window.copied=text;}}});
const msg = { role:"user", content:warning, createdAtMs:1798419649000, id:"80", remoteRowId:"80",
  presentation:"notice", displayKind:"internal_notification", notificationCategory:"diagnostic", producer:"cron" };
const cached = { id:"botchat:node:coder", sessionKey:"botchat-coder", title:"Bot Chat", profileId:"node",
  remoteSessionId:"original", botId:"coder", isCanonicalBotChat:true, updatedAt:msg.createdAtMs,
  messages:[{id:"rm_0",role:"user",status:"done",content:warning,createdAt:msg.createdAtMs}] };
const plans = Array.from({length:4}, (_,i)=>({id:"job"+i,name:"[bot:writer] Watch "+i,prompt:"Check",
  enabled:i<2,paused:i===2,state:["scheduled","scheduled","paused","completed"][i],schedule:"0 9 * * 1",
  lastStatus:i<2?"error":"ok",lastError:i===0?"monitor_blocked":i===1?"blocked":null,timezone:"Asia/Shanghai",deliver:"inbox",
  lastRunAt:"2026-12-28T01:00:49Z",nextRunAt:"2027-01-04T09:00:00+08:00"}));
const callbacks = {};
const ipc = window.__TAURI_INTERNALS__, base = ipc.invoke;
ipc.transformCallback = fn => {const id=Object.keys(callbacks).length+1;callbacks[id]=fn;return id;};
window.actions = [];
window.unread = true;
window.noticeCount = 1;
window.runResult = "skipped";
ipc.invoke = async(cmd,args={}) => {
  const {botId,sessionId} = args;
  if(cmd==="plugin:event|listen") {
    if(args.event==="gateway-changed")window.change=(generation=2,botId="coder")=>callbacks[args.handler]({
      payload:{profileId:"node",botId,generation,cron:true,sessions:true}});
    return args.handler;
  }
  if(cmd==="load_thread_store") return [cached];
  if(cmd==="save_thread_shards"){ window.saved=args.threads;return; }
  if(cmd==="fetch_bots_workspace") return {isLocalGateway:true,multiplexEnabled:true,
    bots:["default","coder","writer"].map(id=>({id,name:id,isDefault:id==="default"}))};
  if(cmd==="can_configure_profile_proxy") return args.botId==="coder";
  if(cmd==="allow_profile_fake_ip_range"){
    const already=actions.some(a=>a.cmd===cmd);actions.push({...args,cmd});return {changed: !already,alreadyConfigured:already};
  }
  if(cmd==="fetch_sessions_page" && botId==="coder" && window.directoryError) {
    throw {operation:"session.list",profileId:"node",botId,reason:"permission_denied",code:4001};
  }
  if(cmd==="fetch_jobs") {
    if(botId==="writer") throw "invalid_jobs";
    return botId==="coder"?plans:[];
  }
  if(cmd==="control_cron_job"){ actions.push(args); if(runResult==="unknown") throw "unknown";return runResult; }
  if(cmd==="fetch_inbox") return botId!=="coder"?[]:[0,1].map(()=>({jobId:"job0",sessionId:"task",executionId:"id",
    deliveredAt:1798419649,unread,running:false}));
  if(cmd==="read_inbox"){actions.push({...args,cmd});window.unread=false;return true;}
  if(cmd==="load_remote_session"){
    actions.push({...args,cmd});
    if((sessionId==="original"||botId==="default")&&window.refuseMount) throw {operation:"session.resume",reason:"storage_unavailable",
      profileId:"node",botId,code:4001};
    const messages=sessionId==="original"?Array.from({length:noticeCount},(_,i)=>({...msg,remoteRowId:String(80+i)})):
      sessionId==="task"?[]:[{...msg,id:"1",remoteRowId:"1",presentation:"user",producer:null},
      {role:"assistant",id:"2",createdAtMs:123,content:"Human reply"}];
    return {sessionId,messages};
  }
  return base(cmd,args);
};
"""


def run(page, url):
    page.set_default_timeout(6000)
    page.add_init_script(SCRIPT)
    page.goto(url)
    page.get_by_title("切换侧栏 (⌘B)").click()
    page.locator('[data-space="coder"]').click()
    side = page.locator('nav[data-level="threads"]')
    notice = page.locator('[data-notice="diagnostic"]')
    expect(notice).to_contain_text("自动任务")
    expect(notice).to_contain_text("⚠️ Policy monitor blocked")
    expect(notice.locator("[data-edit-turn], [data-user-message], button[title*=重发]")).to_have_count(0)
    expect(notice.locator("[data-monitor-help]")).to_contain_text("直连")
    notice.locator("[data-allow-proxy]").click()
    expect(notice).to_contain_text("192.168.x")
    assert notice.locator("[data-confirm-proxy]").evaluate("b=>getComputedStyle(b).outlineStyle==='none'")
    assert not page.evaluate("actions.some(a=>a.cmd==='allow_profile_fake_ip_range')")
    notice.locator("[data-confirm-proxy]").click()
    expect(notice).to_contain_text("下次调度生效")
    assert page.evaluate("""JSON.stringify(actions.at(-1))===JSON.stringify({
        profileId:"node",botId:"coder",cmd:"allow_profile_fake_ip_range"}) && !actions.some(a=>a.action==="run")""")
    expect(page.locator("[data-user-message]")).to_have_count(0)
    editor = page.locator("main textarea")
    editor.press("ArrowUp")
    expect(page.locator("dialog[open]")).to_have_count(0)
    page.wait_for_function("window.saved?.some(row=>row.messages[0]?.presentation==='notice')")
    expect(side.get_by_text("自动运行会话",exact=True)).to_be_visible()
    schedule = side.locator("[data-schedules]")
    expect(schedule).to_contain_text("定时任务 · 4")
    expect(schedule).to_contain_text("上次失败 · 2 项")
    expect(side.locator("[data-unread-results]")).to_contain_text("未读结果 · 1")
    assert page.evaluate("unread")
    page.evaluate("noticeCount=2;change();change()")
    expect(notice).to_have_count(2)
    page.evaluate("noticeCount=3;change(1);change(3,'writer')")
    page.wait_for_timeout(350)
    expect(notice).to_have_count(2)
    side.get_by_title("Coder history",exact=True).click()
    expect(page.locator("[data-user-message]")).to_contain_text("⚠️ Policy monitor blocked")
    expect(page.locator("[data-edit-turn]")).to_have_count(1)
    expect(page.locator("[data-monitor-help]")).to_have_count(0)
    side.locator("[data-unread-results]").click()
    expect(page.locator("[data-inbox-entry]")).to_contain_text("job0")
    expect(side.locator("[data-unread-results]")).to_have_count(0)
    assert page.evaluate("actions.filter(a=>a.cmd==='read_inbox'&&a.sessionId==='task'&&a.botId==='coder').length===1")
    schedule.click()
    assert schedule.evaluate("b=>getComputedStyle(b).outlineStyle==='none'")
    panel = page.locator('dialog[open] [role="tabpanel"]')
    expect(panel.locator("[data-job]")).to_have_count(4)
    expect(panel.locator('[data-job="job0"]')).to_contain_text("已启用 · 上次失败")
    expect(panel.locator('[data-job="job2"]')).to_contain_text("原计划")
    watch = panel.locator('[data-job="job0"]')
    watch.locator("[data-allow-proxy]").click()
    expect(watch).to_contain_text("security.fake_ip_ranges")
    watch.locator("[data-confirm-proxy]").click()
    expect(watch).to_contain_text("当前分身已配置")
    assert page.evaluate("actions.filter(a=>a.cmd==='allow_profile_fake_ip_range').length===2")
    done = panel.locator('[data-job="job3"]')
    expect(done).to_contain_text("已完成")
    expect(done.locator("button")).to_have_count(1)
    done.get_by_title("删除任务").click()
    expect(done.get_by_role("alert")).to_contain_text("node 上 @coder")
    expect(done.get_by_role("alert")).to_contain_text("job3")
    expect(done.get_by_role("alert")).to_contain_text("清理输出目录")
    page.keyboard.press("Escape")
    expect(done.get_by_role("alert")).to_have_count(0)
    for result, label in [("skipped","已跳过"),("unknown","未自动重发")]:
        page.evaluate("r=>window.runResult=r",result)
        panel.locator('[data-job="job0"]').get_by_title("立即触发一次").click()
        expect(panel.get_by_role("status")).to_contain_text(label)
    assert page.evaluate("actions.filter(a=>a.action==='run'&&a.botId==='coder').length===2")
    panel.get_by_text("查看全局全部").click()
    expect(panel.locator('[data-job-owner="writer"]')).to_contain_text("定时任务加载失败")
    expect(panel.locator('[data-job-owner="default"]')).to_contain_text("定时任务 · 0")
    page.keyboard.press("Escape")
    side.locator('[data-thread="botchat:node:coder"] button').click()
    expect(notice).to_have_count(3)
    editor.fill("save my draft")
    page.evaluate("window.refuseMount=true")
    side.locator('[data-thread="botchat:node:coder"] button').click()
    expect(page.locator("main")).to_contain_text("只读缓存")
    expect(page.locator("main")).to_contain_text("storage_unavailable, 4001")
    expect(page.locator("[data-readonly-cache]")).to_contain_text("Policy monitor blocked")
    expect(editor).to_be_disabled()
    expect(editor).to_have_value("save my draft")
    page.get_by_role("button",name="复制预览命令").click()
    expect(page.get_by_role("button",name="已复制")).to_be_visible()
    assert page.evaluate("copied") == "hermes sessions repair-profiles --legacy-main rekey --json"
    page.locator("main").get_by_text("重试",exact=True).click()
    expect(editor).to_be_disabled()
    assert page.evaluate("""actions.at(-1).sessionId==='original' && actions.at(-1).botId==='coder'
      && !calls.some(a=>['send_message','ensure_bot_chat','create_bot_session'].includes(a.cmd))""")
    page.locator('[data-space="default"]').click()
    side.get_by_title("Palette 0",exact=True).click()
    expect(page.locator("main")).to_contain_text("storage_unavailable, 4001")
    expect(page.get_by_role("button",name="复制预览命令")).to_have_count(0)
    print("Notice upgrade, authored warning, scoped changes, Inbox read, schedules, controls and read-only refusal passed")


def run_streaming(page, url):
    page.set_default_timeout(6000)
    page.add_init_script(SCRIPT)
    page.goto(url)
    page.get_by_title("切换侧栏 (⌘B)").click()
    page.locator('[data-space="coder"]').click()
    expect(page.locator("[data-notice]")).to_have_count(1)
    editor = page.locator("main textarea")
    page.evaluate("window.hold=true")
    editor.fill("streaming test")
    editor.press("Enter")
    page.wait_for_function("typeof window.proceed==='function'")
    page.evaluate("window.noticeCount=2;change();change()")
    page.wait_for_timeout(400)
    expect(page.locator("[data-notice]")).to_have_count(1)
    before = page.evaluate("actions.filter(a=>a.cmd==='load_remote_session').length")
    page.evaluate("proceed()")
    expect(page.locator("[data-notice]")).to_have_count(2)
    assert page.evaluate("actions.filter(a=>a.cmd==='load_remote_session').length")==before+1
    page.evaluate("window.directoryError=true;change()")
    side = page.locator('nav[data-level="threads"]')
    expect(side).to_contain_text("会话目录加载失败")
    expect(side).to_contain_text("permission_denied, 4001")
    expect(side).not_to_contain_text("storage_unavailable")
    expect(page.locator("[data-readonly-cache]")).to_have_count(0)
    expect(page.get_by_role("button",name="复制预览命令")).to_have_count(0)
    assert page.evaluate("calls.filter(a=>a.cmd==='send_message').length===1")


def run_http(page, url):
    page.set_default_timeout(6000)
    page.add_init_script(SCRIPT + 'health.activeTransport="api";health.capabilities.supportsJobsApi=true;runResult="scheduled";')
    page.goto(url)
    page.get_by_title("切换侧栏 (⌘B)").click()
    page.locator('[data-space="coder"]').click()
    page.locator("[data-schedules]").click()
    panel = page.locator('dialog[open] [role="tabpanel"]')
    expect(panel.locator("[data-monitor-help]")).to_contain_text("直连")
    expect(panel.locator("[data-allow-proxy]")).to_have_count(0)
    paused = panel.locator('[data-job="job2"]')
    expect(paused).to_contain_text("重新启用")
    paused.get_by_title("立即触发一次").click()
    expect(panel.get_by_role("status")).to_contain_text("已排程")
    assert page.evaluate("actions.filter(a=>a.action==='run'&&a.expectedTransport==='api').length===1")


if __name__ == "__main__":
    handler = partial(Quiet, directory=str(Path(__file__).resolve().parents[1] / "dist"))
    with Server(("127.0.0.1", 0), handler) as server, sync_playwright() as pw, open_browser(pw) as browser:
        Thread(target=server.serve_forever, daemon=True).start()
        url = f"http://127.0.0.1:{server.server_port}/"
        run(browser.new_page(), url)
        run_http(browser.new_page(), url)
        run_streaming(browser.new_page(), url)
