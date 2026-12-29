"""First launch, discovery and permissions in disposable browser contexts with synthetic IPC."""
from functools import partial
from pathlib import Path
from threading import Thread
from playwright.sync_api import expect, sync_playwright
from browser_support import Server, open_browser
from workspace_browser import Quiet, WORKSPACE, shot

SCRIPT = WORKSPACE + r"""
window.dayZero = true;
window.launches = [];
window.writes = [];
window.diagnosis = 'healthy';
const original = window.__TAURI_INTERNALS__.invoke;
window.__TAURI_INTERNALS__.invoke = async (cmd,args={})=>{
  const kind=window.diagnosis;
  if(cmd==='check_health' && kind!=='healthy') return {ok:false,error:"offline"};
  if(cmd==='run_connection_doctor') {
    const statuses={
      local_cli_missing:['fail','fail','skipped','skipped'],
      local_gateway_stopped:['warn','fail','skipped','skipped'],
      placeholder_api_key:['pass','pass','fail','skipped'],
      healthy:['pass','pass','pass','warn']
    }[kind];
    return {kind,hasPlaceholderKey:true,localCliFound:kind!=='local_cli_missing',isLocalProfile:true,
      multiplexMissing:kind==='healthy',latencyMs:3,modelCount:kind==='healthy'?42:null,
      engine:kind==='healthy'?'hermes-gateway-v1':null,
      recommendedCommand:kind==='local_cli_missing'?'curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash':
        kind==='local_gateway_stopped'?'hermes gateway':null,
      steps:['reachability','engine','auth','catalog'].map((id,i)=>({id,status:statuses[i]}))};
  }
  if(cmd==='launch_local_gateway_in_terminal'){ launches.push(args); throw Error('denied'); }
  if(cmd==='list_ssh_config_hosts')return ['dev-box','gpu-node'];
  if(cmd==='diagnose_active_node')return {kind};
  if(cmd==='enable_multiplex_config'||cmd==='save_agent_memory'||cmd==='create_cron_job'||cmd==='upsert_profile_config'){
    writes.push(cmd);return true;
  }
  if(cmd==='fetch_jobs')return [];
  if(cmd==='fetch_agent_memory'&&!window.remote)return {botId:args.botId,canEdit:!window.locked,
    file:{content:'',exists:false,revision:'v1'}};
  return original(cmd,args);
};
"""


def start(flags=""):
    page = browser.new_page(viewport={"width": 1020, "height": 720}, reduced_motion="reduce")
    page.set_default_timeout(6000)
    page.add_init_script(SCRIPT + flags)
    page.goto(url)
    text = page.locator("main textarea")
    expect(text).to_have_count(1)
    page.evaluate("window.initialEditor=document.querySelector('main textarea')")
    return page, text


def doctor(page, statuses):
    panel = page.locator("[data-doctor]")
    panel.get_by_role("button").first.click()
    expect(panel.locator("[data-step]")).to_have_count(4)
    assert panel.locator("[data-step]").evaluate_all("els=>els.map(el=>el.dataset.status)") == statuses.split()
    assert page.evaluate("writes.length===0")


def offline(kind, statuses):
    page, text = start(f"window.diagnosis='{kind}';")
    card = page.locator("[data-onboarding-card]")
    expect(card).to_be_visible()
    expect(text).to_have_count(1)
    launch = card.locator("[data-launch-gateway]")
    if kind == "local_gateway_stopped":
        expect(card.locator("code")).to_have_text("hermes gateway")
        shot(page, "onboarding-gateway")
        launch.click()
        page.wait_for_function("launches.length===1")
        assert page.evaluate("JSON.stringify(launches)==='[{}]'")
        expect(page.get_by_text("无法打开终端，请手动运行 hermes gateway。")).to_be_visible()
    elif kind == "local_cli_missing":
        expect(card.locator("code")).to_contain_text("install.sh")
        expect(launch).to_have_count(0)
    else:
        expect(card).to_contain_text("填写 API Key")
        expect(card.locator("code, [data-launch-gateway]")).to_have_count(0)
    card.get_by_text("⌘,", exact=False).click()
    doctor(page, statuses)
    page.keyboard.press("Escape")
    if kind == "local_gateway_stopped":
        text.fill("keep draft")
        elapsed = page.evaluate("""async () => {
          const start = performance.now();
          window.diagnosis='healthy';
          return new Promise(resolve=>{
            const observer = new MutationObserver(()=>{
              if(!document.querySelector('[data-onboarding-card]')){
                observer.disconnect();
                resolve(performance.now()-start);
              }
            });
            observer.observe(document.body,{childList:true,subtree:true});
            setTimeout(()=>{observer.disconnect();resolve(Infinity)},2500);
          });
        }""")
        print("Card removed after", elapsed, "ms")
        assert elapsed <= 2500
        expect(text).to_have_value("keep draft")
        expect(page.locator("nav,main header button:visible")).to_have_count(0)
        expect(page.locator("main h1")).to_have_text("Hermes")
    else:
        card.get_by_text("稍后配置").click()
        expect(card).to_have_count(0)
    assert page.evaluate("initialEditor===document.querySelector('main textarea')")
    page.close()


def nodes():
    page, _ = start("window.gateway=true;")
    page.keyboard.press("Meta+,")
    dialog = page.get_by_role("dialog")
    dialog.get_by_role("tab").nth(2).click()
    doctor(page, "pass pass pass warn")
    expect(dialog.locator("[data-enable-routing]")).to_be_visible()
    expect(dialog.locator("[data-doctor]")).to_contain_text("42")
    shot(page, "onboarding-doctor")
    dialog.locator("[data-enable-routing]").click()
    expect(dialog.get_by_text("已写入配置", exact=False)).to_be_visible()
    dialog.get_by_text("新增节点").click()
    dialog.locator("[name=baseUrl]").fill("https://example.invalid")
    dialog.locator("[data-ssh-alias=dev-box]").click()
    for key, value in [("transport","gateway"),("baseUrl","http://127.0.0.1:8642"),("sshTunnel","ssh dev-box")]:
        expect(dialog.locator(f"[name={key}]")).to_have_value(value)
    expect(dialog.locator("optgroup option")).to_have_count(2)
    assert page.evaluate("writes.join(',')==='enable_multiplex_config'")
    page.close()


def keyboard():
    page, text = start()
    pop = page.locator("[data-slash-popover]")
    hint = page.locator("p[data-onboarding-hint]")
    expect(hint).to_be_visible()
    expect(hint.locator("button,a")).to_have_count(0)
    text.fill("cursor test")
    for key in ("ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"):
        text.press(key)
        expect(text).to_be_focused()
        assert not page.evaluate("document.documentElement.hasAttribute('data-keyboard-nav')")
        expect(text).to_have_css("outline-style", "none")
        expect(text).to_have_css("box-shadow", "none")
    text.fill("/")
    expect(pop).to_be_visible()
    shot(page, "onboarding-slash")
    text.press("ArrowDown")
    text.press("Enter")
    expect(text).to_have_value("/cwd ")
    for key in ("Tab", "Enter"):
        text.fill("/cw")
        text.press(key)
        expect(text).to_have_value("/cwd ")
        expect(text).to_be_focused()
        expect(text).to_have_css("outline-style", "none")
        expect(text).to_have_css("box-shadow", "none")
    text.fill("/")
    pop.get_by_text("/cwd", exact=False).click()
    expect(text).to_have_value("/cwd ")
    text.fill("/pl")
    text.press("Tab")
    expect(page.locator("[data-plan-mode]")).to_be_visible()
    text.fill("/fast")
    text.press("Enter")
    expect(page.locator("[data-plan-mode]")).to_have_count(0)
    assert page.evaluate("!calls.some(r=>r.cmd==='send_message')")
    text.fill("/ro")
    expect(pop.locator("[aria-selected=true]")).to_contain_text("/rollback")
    expect(pop.locator("[aria-selected=true]")).to_contain_text("Gateway")
    text.press("ArrowLeft")
    expect(pop).to_have_count(0)
    text.press("End")
    expect(pop).to_be_visible()
    text.press("Escape")
    expect(pop).to_have_count(0)
    for path in ("/usr/bin","看看 /etc/hosts","/cw ","/tmp","//"):
        text.fill(path)
        expect(pop).to_have_count(0)
    text.fill("/cw")
    text.dispatch_event("keydown", {"key":"Enter","isComposing":True})
    expect(text).to_have_value("/cw")
    text.press("Shift+Enter")
    expect(text).to_have_value("/cw\n")
    page.evaluate("window.hold=true")
    text.fill("hello")
    text.press("Enter")
    page.wait_for_function("!!window.proceed && localStorage.dermes_onboarded_v1==='1'")
    expect(hint).to_have_count(0)
    text.fill("/ro")
    expect(pop).to_have_count(0)
    sheet = page.locator("dialog[data-shortcut-sheet]")
    for key, opened in [("Meta+/",True),("Escape",False),("Meta+Shift+/",True),("Meta+/",False)]:
        page.keyboard.press(key)
        if opened:
            expect(sheet).to_be_visible()
            expect(sheet.locator("section")).to_have_count(3)
            expect(sheet).to_be_focused()
            expect(sheet).to_have_css("outline-style", "none")
            shot(page, "onboarding-keys")
            page.keyboard.press("Tab")
            close = sheet.get_by_role("button")
            expect(close).to_be_focused()
            expect(close).to_have_css("outline-style", "solid")
            assert close.evaluate("""el => {
                const probe = document.createElement('span');
                probe.style.color = 'var(--focus-stroke)';
                el.append(probe);
                const matches = getComputedStyle(el).outlineColor === getComputedStyle(probe).color;
                probe.remove();
                return matches;
            }""")
            close.hover()
            page.mouse.down()
            expect(close).to_have_css("outline-style", "none")
            page.mouse.move(0, 0)
            page.mouse.up()
        if key == "Escape":
            expect(sheet).to_have_count(0)
    expect(sheet).to_have_count(0)
    assert page.evaluate("!calls.some(r=>r.cmd==='cancel_stream')")
    page.evaluate("proceed()")
    expect(page.locator("main")).to_contain_text("answer hello")
    page.reload()
    page.wait_for_function("records.some(r=>r.cmd==='fetch_sessions_page')")
    expect(hint).to_have_count(0)
    page.close()


def templates():
    for cmd in ["/memory","/jobs"]:
        for remote in [True,False]:
            page, text = start("window.gateway=true; window.remote=" + str(remote).lower() + ";")
            page.wait_for_function("records.some(r=>r.cmd==='fetch_sessions_page')")
            text.fill(cmd)
            text.press("Enter")
            panel = page.get_by_role("dialog",name="智能体档案台")
            expect(panel).to_be_visible()
            sample = panel.locator("[data-job-template],[data-memory-template]")
            if remote:
                expect(panel).to_contain_text("无完整记忆快照" if cmd == "/memory" else "暂无")
                expect(sample).to_have_count(0)
                expect(panel.locator("textarea")).to_have_count(0)
            elif cmd == "/memory":
                panel.get_by_text("用户画像 (USER.md)").click()
                expect(panel.get_by_label("用户画像 (USER.md)")).to_be_visible()
                sample.click()
                expect(panel.locator("textarea")).to_have_value("我喜欢简短的回答。请先说明结论，再列出下一步。")
            else:
                sample.click()
                expect(panel.get_by_label("Cron 表达式")).to_have_value("0 9 * * 1")
                expect(panel.get_by_placeholder("定时执行的指令")).not_to_have_value("")
            assert page.evaluate("writes.length===0")
            page.close()


if __name__ == "__main__":
    handler = partial(Quiet, directory=str(Path(__file__).resolve().parents[1] / "dist"))
    with Server(("127.0.0.1",0), handler) as server, sync_playwright() as pw, open_browser(pw) as browser:
        url = f"http://127.0.0.1:{server.server_port}/"
        Thread(target=server.serve_forever, daemon=True).start()
        offline("local_cli_missing","fail fail skipped skipped")
        offline("local_gateway_stopped","warn fail skipped skipped")
        offline("placeholder_api_key","pass pass fail skipped")
        nodes()
        keyboard()
        templates()
        print("Onboarding and discovery passed")
