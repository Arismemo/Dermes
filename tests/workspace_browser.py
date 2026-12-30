"""Doc 14 browser regressions, isolated dist, mock IPC and synthetic data only."""
import os
import re
from functools import partial
from pathlib import Path
from threading import Thread
from playwright.sync_api import expect, sync_playwright
from browser_support import Server, open_browser
from session_browser import MOCK, Quiet, attach


WORKSPACE = MOCK + r"""
const fallback = window.__TAURI_INTERNALS__.invoke;
localStorage.dermes_sidebar_widths_v1 = JSON.stringify({bots:212,sessions:236});
window.records = [];
const roster = [
  {id:'default',name:'Hermes',isDefault:true},
  {id:'coder',name:'代码实现',description:'检查构建与回归',busy:true},
  {id:'writer',name:'架构评审',description:'复核技术方案'}
];
const memory = {};
const jobs = {};
window.__TAURI_INTERNALS__.invoke = async (cmd,args={})=>{
  const {profileId,botId,kind} = args;
  records.push({cmd,botId,kind,profileId});
  if(cmd==='get_bootstrap_state') return {activeProfileId:node,profiles:[
    {id:node,name:'Mock',model:'test',baseUrl:window.remote?'https://mock.invalid':'http://localhost:8642'}]};
  if(cmd==='check_health') return {...health,activeTransport:window.gateway?'gateway':'api',
    capabilities:{...health.capabilities,supportsJobsApi:!window.remote}};
  if(cmd==='fetch_bots_workspace') return {bots:window.dayZero?roster.slice(0,1):roster,
    multiplexEnabled:true,isLocalGateway:!window.remote};
  if(cmd==='fetch_sessions_page' && window.dayZero) return {status:'ok',sessions:[],nextOffset:0,hasMore:false};
  if(cmd==='get_bot_soul') return '# '+botId;
  if(cmd==='create_bot') {
    const created = {...args.input, isDefault:false};
    roster.push(created);
    sessions[created.id]=[];
    return created;
  }
  if(cmd==='delete_bot') {roster.splice(roster.findIndex(b=>b.id===botId),1); return;}
  if(cmd==='fetch_agent_memory') {
    if(window.remote) return {botId,canEdit:false,unavailable:window.gateway?'Gateway 无完整记忆快照':'远端 API 不支持直读'};
    if(window.readFailure) throw '读取失败';
    if(window.pauseMemory && botId==='coder') await new Promise(r=>window.resumeMemory=r);
    const file=memory[botId+kind]??{revision:'first',content:botId+'-'+kind+'-fixture',exists:true};
    return {botId,canEdit:true,file};
  }
  if(cmd==='save_agent_memory') {
    if(window.conflict || args.expectedRevision!==(memory[botId+kind]?.revision??'first')) throw '记忆已被更新';
    return memory[botId+kind]={revision:'second',content:args.content,exists:true};
  }
  if(cmd==='fetch_jobs') return jobs[botId]??[{id:'same',name:'[bot:'+botId+'] '+botId+' routine',schedule:'0 9 * * *',prompt:'Check',paused:false}];
  if(cmd==='create_cron_job') {
    if(!args.name.startsWith('[bot:'+botId+'] ')) throw Error('prefix');
    jobs[botId]=[{id:'new',...args}];
    return;
  }
  if(cmd==='control_cron_job') return;
  return fallback(cmd,args);
};
"""


def shot(page, name):
    root = os.environ.get("DERMES_SCREENSHOTS")
    if root:
        page.screenshot(path=Path(root) / (name + ".png"), animations="disabled")


def landing(page):
    page.add_init_script("window.dayZero = true")
    page.goto(url)
    page.wait_for_function("records.some(r=>r.cmd==='fetch_sessions_page')")
    expect(page.locator("nav,main header button:visible")).to_have_count(0)
    expect(page.locator("main h1")).to_have_text("Hermes")
    expect(page.get_by_placeholder("发消息给 Hermes...", exact=True)).to_have_count(1)
    shot(page, "day-zero")
    page.keyboard.press("Meta+b")
    expect(page.locator("nav")).to_have_count(1)
    expect(page.locator("nav")).to_have_css("width", "224px")
    page.locator("[data-sidebar-shell]").evaluate("el => Promise.all(el.getAnimations().map(a => a.finished))")
    assert page.locator("nav").bounding_box()["width"] == 224
    expect(page.locator("nav")).not_to_contain_text("历史对话")
    expect(page.locator("nav [data-space]")).to_have_count(0)
    clear_corner(page)


def clear_corner(page):
    offenders = page.evaluate("""() => Array.from(document.querySelectorAll('button,a,input,[role=button],[role=separator]'))
      .filter(el=>{const r=el.getBoundingClientRect();return r.width && r.height && r.right>0 && r.bottom>0 &&
        r.x<76 && r.y<44 && !el.closest('[inert]')}).map(el=>el.outerHTML.slice(0,120))""")
    assert not offenders, offenders
    assert page.evaluate("document.documentElement.scrollWidth===innerWidth")


def geometry(page):
    page.goto(url)
    text = page.locator("main textarea")
    main = page.locator("main")
    spaces = page.get_by_role("navigation", name="身份空间")
    threads = page.locator('nav[aria-label$="的会话"]')
    press = page.keyboard.press
    page.wait_for_function("records.some(r=>r.cmd==='fetch_bots_workspace')")
    page.evaluate("window.original=document.querySelector('main textarea')")
    header=page.locator("main header")
    def clean_spaces(mode):
        panel = page.locator(f'[data-sidebar-shell="{mode}"] nav[data-level="spaces"]')
        expect(panel).to_contain_text("Hermes")
        expect(panel).to_contain_text("代码实现")
        expect(panel).not_to_contain_text(re.compile(r"⌘[1-9]"))
    def clean_header():
        expect(header).not_to_contain_text("Hermes")
        expect(header.locator("button[title*=default],button span.rounded-full")).to_have_count(0)
    clean_header()
    expect(header.locator("button")).to_have_count(1)
    shot(page, "default-collapsed")
    press("Meta+b")
    expect(spaces).to_be_visible()
    clean_header()
    clean_spaces("pinned")
    expect(threads.locator(":scope > div").first).not_to_contain_text("Hermes")
    threads.get_by_title("Palette 0",exact=True).click()
    expect(main).to_contain_text("default p0 line")
    clean_header()
    shot(page, "default-pinned")
    press("Meta+b")
    page.mouse.move(4,115)
    expect(page.locator(".drawer-motion nav")).to_have_count(2)
    clean_header()
    clean_spaces("floating")
    shot(page, "default-floating")
    page.mouse.move(600,300)
    press("Meta+b")
    press("Meta+n")
    expect(spaces).not_to_contain_text("Palette 0")
    expect(threads).to_contain_text("Palette 0")
    expect(spaces.locator('[data-space="roundtables"]')).to_have_count(0)
    text.fill("/roundtable")
    text.press("Enter")
    page.get_by_text("进入圆桌", exact=True).click()
    expect(spaces.locator('[data-space="roundtables"]')).to_have_attribute("aria-current", "true")
    press("Meta+n")
    expect(page.get_by_text("进入圆桌", exact=True)).to_be_visible()
    press("Escape")
    for width in (1200, 960, 959, 840, 760):
        page.set_viewport_size({"width": width, "height": 740})
        a, b = (152, 220) if width >= 960 else (52, 208)
        expect(spaces).to_have_css("width", f"{a}px")
        expect(threads).to_have_css("width", f"{b}px")
        for space in ("default", "writer", "roundtables", "coder"):
            spaces.locator(f'[data-space="{space}"]').click()
            expect(spaces.locator('[aria-current=true]')).to_have_attribute("data-space", space)
            assert main.bounding_box()["width"] == width - a - b
            assert page.evaluate("original===document.querySelector('main textarea')")
            clear_corner(page)
        expect(threads).to_contain_text("Coder history")
        expect(threads).not_to_contain_text("Writer history")
        if width in (1200, 840):
            shot(page, f"workspace-{width}")
    threads.get_by_title("Coder history", exact=True).click()
    expect(main).to_contain_text("coder same line 79")
    text.fill("修复死锁")
    attach(text)
    press("Meta+1")
    text.fill("查天气")
    press("Meta+2")
    expect(text).to_have_value("修复死锁")
    expect(main.get_by_title("移除", exact=True)).to_have_count(2)
    press("Meta+n")
    text.fill("新的代码任务")
    press("Meta+Shift+n")
    expect(text).to_have_value("查天气")
    press("Meta+2")
    expect(text).to_have_value("新的代码任务")
    press("Meta+3")
    expect(spaces.locator('[aria-current=true]')).to_have_attribute("data-space","writer")
    threads.get_by_title("Writer history",exact=True).click()
    expect(main).to_contain_text("writer same line 79")
    press("Meta+k")
    search = page.locator("input[type=text]")
    search.fill("Coder history")
    page.get_by_text("跳转对话：Coder history", exact=True).click()
    expect(text).to_have_value("修复死锁")
    expect(spaces.locator('[aria-current=true]')).to_have_attribute("data-space","coder")
    for width in (759, 680):
        page.set_viewport_size({"width":width,"height":640})
        expect(main.get_by_title("返回会话")).to_be_visible()
        press("Meta+1")
        expect(threads).to_have_css("width", f"{width}px")
        press("Meta+b")
        expect(main).to_be_visible()
        clean_header()
        shot(page,"default-narrow-"+str(width))
        press("Meta+2")
        threads.get_by_title("Coder history",exact=True).click()
        expect(header).to_contain_text("代码实现")
        for pane in (main, threads, spaces):
            expect(page.locator("main:visible,nav:visible")).to_have_count(1)
            expect(pane).to_have_css("width", f"{width}px")
            clear_corner(page)
            if width == 680:
                shot(page, "narrow-" + ("chat" if pane is main else "threads" if pane is threads else "spaces"))
            if pane is main:
                main.get_by_title("返回会话").click()
            elif pane is threads:
                threads.get_by_title("返回身份空间").click()
            else:
                spaces.locator('[data-space="coder"]').click()
        threads.get_by_title("Coder history",exact=True).click()
        expect(text).to_have_value("修复死锁")
        assert page.evaluate("original===document.querySelector('main textarea')")
    page.set_viewport_size({"width":1200,"height":800})
    page.emulate_media(color_scheme="dark",reduced_motion="reduce")
    expect(spaces).to_be_visible()
    assert spaces.evaluate("""el => {
      const canvas = document.createElement("canvas")
      const c = canvas.getContext("2d")
      c.fillStyle = getComputedStyle(el.parentElement.parentElement).backgroundColor
      c.fillRect(0,0,1,1)
      const [r,g,b,a] = c.getImageData(0,0,1,1).data
      return Math.max(r,g,b)<80 && a>175
    }""")
    shot(page,"workspace-dark")
    press("Meta+b")
    expect(page.locator("nav")).to_have_count(0)
    page.mouse.move(30,100)
    page.mouse.move(5,100)
    expect(page.locator(".drawer-motion nav")).to_have_count(2)
    spaces.locator('[data-space="writer"]').click()
    expect(threads).to_contain_text("Writer history")
    threads.get_by_title("Writer history",exact=True).click()
    assert main.bounding_box()["width"] == 1200
    page.mouse.move(700,300)
    expect(page.locator("nav")).to_have_count(0)
    assert page.evaluate("original===document.querySelector('main textarea')")


def dividers(page):
    page.goto(url)
    page.wait_for_function("records.some(r=>r.cmd==='fetch_bots_workspace')")
    page.keyboard.press("Meta+b")
    grips = page.get_by_role("separator")
    expect(grips).to_have_count(2)
    for theme, color in [("light", "rgb(0, 0, 0)"), ("dark", "rgb(255, 255, 255)")]:
        page.emulate_media(color_scheme=theme, reduced_motion="reduce")
        for grip in grips.all():
            def check(width, opacity):
                assert grip.evaluate("""el => {
                    const line = getComputedStyle(el, '::after');
                    return [getComputedStyle(el).backgroundColor, line.width, line.opacity,
                            line.backgroundColor, line.transitionDuration];
                }""") == ["rgba(0, 0, 0, 0)", width, opacity, color, "0s"]

            box = grip.bounding_box()
            assert box["width"] == 8
            start = int(grip.get_attribute("aria-valuenow"))
            check("1px", "0")
            # Start near the edge of the transparent grab area, outside the line.
            page.mouse.move(box["x"] + 1, 160)
            check("1px", "0.2")
            page.mouse.down()
            page.mouse.move(box["x"] + 13, 160)
            expect(grip).to_have_attribute("aria-valuenow", str(start + 12))
            check("2px", "0.42")
            page.mouse.up()
            check("1px", "0.2")
            page.mouse.move(700, 160)
            check("1px", "0")
            grip.press("ArrowRight")
            expect(grip).to_have_attribute("aria-valuenow", str(start + 22))
            check("1px", "0.65")
            grip.blur()
    page.emulate_media(reduced_motion="no-preference")
    assert grips.first.evaluate("el=>getComputedStyle(el,'::after').transitionDuration") == "0.12s"


def inspector(page):
    page.goto(url)
    press = page.keyboard.press
    page.wait_for_function("records.some(r=>r.cmd==='fetch_bots_workspace')")
    text = page.locator("main textarea")
    press("Meta+2")
    press("Meta+i")
    panel = page.get_by_role("dialog",name="智能体档案台")
    tab = lambda name: panel.get_by_role("tab",name=name)
    identity = lambda name: panel.locator(f'[data-identity="{name}"]')
    expect(panel.get_by_label("SOUL.md",exact=True)).to_have_value("# coder")
    assert not page.evaluate("records.some(r=>r.cmd==='fetch_agent_memory')")
    panel.evaluate("el => Promise.all(el.getAnimations().map(a => a.finished))")
    geometry = panel.bounding_box()
    shot(page,"identity")
    panel.get_by_label("SOUL.md",exact=True).fill("unsaved")
    tab("长期记忆").click()
    panel.get_by_text("继续编辑",exact=True).click()
    expect(panel.get_by_label("SOUL.md",exact=True)).to_have_value("unsaved")
    tab("长期记忆").click()
    panel.get_by_text("放弃修改",exact=True).click()
    agent = panel.get_by_label("Agent 记忆 (MEMORY.md)",exact=True)
    user = panel.get_by_label("用户画像 (USER.md)",exact=True)
    expect(agent).to_have_value("coder-agent-fixture")
    assert panel.bounding_box() == geometry
    agent.fill("新的测试记录")
    panel.get_by_text("用户画像 (USER.md)",exact=True).click()
    expect(user).to_have_value("coder-user-fixture")
    user.fill("测试偏好")
    panel.get_by_text("保存记忆",exact=True).click()
    expect(panel.get_by_text("已保存",exact=True)).to_be_visible()
    panel.get_by_text("Agent 记忆 (MEMORY.md)",exact=False).first.click()
    expect(agent).to_have_value("新的测试记录")
    page.evaluate("window.conflict=true")
    panel.get_by_text("保存记忆",exact=True).click()
    expect(panel.get_by_role("alert")).to_contain_text("已被更新")
    press("Escape")
    panel.get_by_text("继续编辑",exact=True).click()
    expect(agent).to_have_value("新的测试记录")
    page.evaluate("window.conflict=false")
    panel.get_by_text("保存记忆",exact=True).click()
    expect(panel.get_by_text("已保存",exact=True)).to_be_visible()
    shot(page,"memory")
    page.evaluate("window.readFailure=true")
    identity("writer").click()
    expect(panel.get_by_role("alert")).to_contain_text("读取失败")
    expect(panel.locator("textarea")).to_have_count(0)
    page.evaluate("window.readFailure=false;window.pauseMemory=true")
    identity("coder").click()
    page.wait_for_function("!!window.resumeMemory")
    identity("writer").click()
    page.evaluate("window.resumeMemory();window.pauseMemory=false")
    expect(agent).to_have_value("writer-agent-fixture")
    identity("coder").click()
    expect(agent).to_have_value("新的测试记录")
    assert not page.evaluate("JSON.stringify(localStorage).includes('新的测试记录')")
    tab("例行任务").click()
    expect(panel).to_contain_text("coder routine")
    expect(panel).not_to_contain_text("writer routine")
    assert panel.bounding_box() == geometry
    shot(page,"routines")
    panel.get_by_text("查看全局全部",exact=True).click()
    expect(panel).to_contain_text("writer routine")
    panel.get_by_title("删除任务").first.click()
    expect(panel.get_by_text("确认删除",exact=True)).to_have_count(1)
    press("Escape")
    expect(panel.get_by_text("确认删除",exact=True)).to_have_count(0)
    panel.get_by_title("新建定时任务").click()
    panel.get_by_placeholder("定时执行的指令").fill("检查项目")
    panel.get_by_text("保存任务",exact=True).click()
    expect(panel).to_contain_text("检查项目")
    panel.get_by_title("新建定时任务").click()
    panel.get_by_placeholder("定时执行的指令").fill("未完成的例行任务")
    press("Escape")
    expect(panel.get_by_role("alertdialog")).to_be_visible()
    panel.get_by_text("放弃修改",exact=True).click()
    expect(panel.get_by_placeholder("定时执行的指令")).to_have_count(0)
    assert page.evaluate("records.filter(r=>r.cmd==='create_cron_job').at(-1).botId==='coder'")
    press("Escape")
    expect(panel).to_have_count(0)
    for cmd, name in [("/memory","长期记忆"),("/jobs","例行任务"),("/cron","例行任务"),("/soul","人设与算力"),("/bots","人设与算力")]:
        text.fill(cmd)
        text.press("Enter")
        expect(tab(name)).to_have_attribute("aria-selected","true")
        press("Escape")
    assert not page.evaluate("records.some(r=>r.cmd==='send_message')")
    press("Meta+i")
    panel.get_by_text("新建分身",exact=True).click()
    press("Escape")
    expect(panel).to_be_visible()
    panel.get_by_text("新建分身",exact=True).click()
    panel.get_by_placeholder("如 coder、researcher").fill("reviewer")
    panel.get_by_text("创建分身",exact=True).click()
    expect(identity("reviewer")).to_have_attribute("aria-pressed","true")
    panel.get_by_title("删除分身").click()
    press("Escape")
    expect(panel).to_be_visible()
    panel.get_by_title("删除分身").click()
    panel.get_by_title("删除分身").click()
    expect(identity("reviewer")).to_have_count(0)
    expect(identity("default")).to_have_attribute("aria-pressed","true")
    press("Escape")


def remote(page):
    page.add_init_script("window.remote=true")
    page.goto(url)
    page.wait_for_function("records.some(r=>r.cmd==='fetch_bots_workspace')")
    text = page.locator("main textarea")
    text.fill("/memory")
    text.press("Enter")
    panel = page.get_by_role("dialog", name="智能体档案台")
    expect(panel).to_contain_text("远端 API 不支持直读")
    expect(panel.locator("textarea")).to_have_count(0)
    expect(panel.get_by_role("tab",name="例行任务")).to_be_disabled()
    page.keyboard.press("Escape")
    page.evaluate("window.gateway=true;window.dispatchEvent(new Event('focus'))")
    page.wait_for_function("records.filter(r=>r.cmd==='check_health').length>=2")
    text.fill("/memory")
    text.press("Enter")
    expect(panel).to_contain_text("Gateway 无完整记忆快照")
    expect(panel.get_by_role("tab",name="例行任务")).to_be_enabled()
    expect(panel.locator("textarea")).to_have_count(0)
    assert not page.evaluate("records.some(r=>['send_message','load_remote_session','ensure_bot_chat','save_agent_memory'].includes(r.cmd))")


if __name__ == "__main__":
    handler = partial(Quiet, directory=str(Path(__file__).resolve().parents[1] / "dist"))
    with Server(("127.0.0.1", 0), handler) as server, sync_playwright() as pw, open_browser(pw) as browser:
        url = f"http://127.0.0.1:{server.server_port}/"
        Thread(target=server.serve_forever, daemon=True).start()
        for case in (landing, geometry, dividers, inspector, remote):
            page = browser.new_page(viewport={"width":1200,"height":800})
            page.set_default_timeout(5000)
            errors = []
            page.on("pageerror", lambda error: errors.append(str(error)))
            page.add_init_script(WORKSPACE)
            case(page)
            assert not errors, errors
            page.close()
            print(case.__name__, "passed")
