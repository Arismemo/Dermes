"""Mock IPC only. Run against the local production bundle."""
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from playwright.sync_api import sync_playwright, expect
from workspace_browser import WORKSPACE, Quiet, attach

REFS = WORKSPACE + r"""
const previous = window.__TAURI_INTERNALS__.invoke;
window.refs=[];
window.__TAURI_INTERNALS__.invoke=async (cmd,args={})=>{
  if(window.sshMode && cmd==="get_bootstrap_state"){
    const bootstrap=await previous(cmd,args);
    Object.assign(bootstrap.profiles[0],{hasSshTunnel:true,workspaceSshTarget:"test-target"});
    return bootstrap;
  }
  if(window.sshMode && cmd==="prepare_ssh_workspace"){
    refs.push(args);
    if(window.deny) throw "远端工作区不可访问";
    if(window.pauseRefs) await new Promise(r=>window.resumeRefs=r);
    return args.workingDir;
  }
  if(window.sshMode && cmd==="send_message" && args.payload.sshRefs){
    const emit=args.onEvent.onmessage;
    args.onEvent.onmessage=ev=>{
      emit(ev);
      if(ev.type==="started") emit({type:"workspace_resolved",labels:["diff",...args.payload.sshRefs.filePaths]});
    };
  }
  if(cmd==="complete_workspace_path"){
    refs.push(args);
    if(args.query==="old") await new Promise(r=>window.completeOld=r);
    return [{relativePath:args.query==="old"?"old.ts":args.query==="src/"?"src/App.tsx":"src/",isDir:!["src/","old"].includes(args.query)}];
  }
  if(cmd==="expand_local_context_refs"){
    if(window.sshMode) { window.localRead=true; throw "Unexpected local read"; }
    refs.push(args);
    if(window.pauseRefs) await new Promise(r=>window.resumeRefs=r);
    return {appendedMarkdown:'<context_ref dermes="diff src/App.tsx">\nPRIVATE_FIXTURE\n</context_ref>',
            resolvedLabels:["diff","src/App.tsx"],skippedNotices:[]};
  }
  return previous(cmd,args);
};
"""

def check(page, url, mode):
    page.add_init_script(REFS)
    if mode in ("ssh","ssh_api"):
        page.add_init_script(f"window.sshMode=true;window.remote=true;window.gateway={str(mode=='ssh').lower()}")
    else:
        page.add_init_script(f"window.{mode}=true")
    page.goto(url)
    text = page.locator("main textarea")
    expect(text).to_have_count(1)
    page.wait_for_function("records.some(r=>r.cmd==='fetch_bots_workspace')")
    text.fill("/cwd /tmp/mock-project")
    text.press("Enter")
    expect(text).to_have_value("")
    text.fill("@")
    expect(page.get_by_text("⚙ 管理与安装技能 (/skills)")).to_be_visible()
    if mode in ("remote","ssh_api"):
        page.wait_for_timeout(150)
        expect(page.get_by_text("工作区上下文")).to_have_count(0)
        assert not page.evaluate("refs.length")
        return
    expect(page.get_by_text("@diff",exact=True)).to_be_visible()
    text.fill("@old")
    page.wait_for_function("window.completeOld != null")
    text.fill("@s")
    text.fill("@sr")
    page.get_by_text("@src/",exact=True).click()
    expect(text).to_have_value("@src/")
    page.evaluate("completeOld()")
    page.get_by_text("@src/App.tsx",exact=True).click()
    expect(text).to_have_value("@src/App.tsx ")
    expect(page.get_by_text("@old.ts",exact=True)).to_have_count(0)
    assert not page.evaluate("refs.some(r=>r.query==='s')")
    if mode in ("gateway", "ssh"):
        # Even a successful workspace preflight can be superseded by a managed
        # create/resume snapshot. No accepted frame means no visible turn.
        page.evaluate("""window.apiError={message:"当前托管会话不支持工作区引用，消息未发送。请移除引用或在普通会话中发送，草稿和附件已保留。"};window.rejectOnly=true""")
        for first in (True, False):
            prompt = "blocked @src/App.tsx @diff now"
            text.fill(prompt)
            attach(text)
            text.press("Enter")
            expect(page.get_by_text("当前托管会话不支持", exact=False)).to_be_visible()
            expect(text).to_have_value(prompt)
            expect(page.locator("main").get_by_title("移除", exact=True)).to_have_count(2)
            assert page.locator("main").get_by_text(prompt, exact=True).evaluate_all("els => els.every(el => el.tagName === 'TEXTAREA')")
            assert "blocked @" not in page.evaluate("localStorage.dermes_threads_v1 || ''")
            for _ in range(2):
                page.locator("main").get_by_title("移除", exact=True).first.click()
            if first:
                page.evaluate("window.apiError=null")
                text.fill("plain message")
                text.press("Enter")
                expect(page.locator("main")).to_contain_text("answer plain message")
                page.evaluate('window.apiError={message:"当前托管会话不支持工作区引用"}')
        page.evaluate("window.apiError=null;calls.length=0")
    text.fill("检查 @src/App.tsx @diff 变更")
    text.press("Enter")
    expect(page.get_by_text("@diff",exact=True)).to_be_visible()
    sent=page.evaluate("calls.find(c=>c.cmd==='send_message').payload")
    assert sent["prompt"]=="检查 @src/App.tsx @diff 变更"
    if mode=="ssh":
        assert sent["sshRefs"]=={"target":"test-target","filePaths":["src/App.tsx"],"includeGitDiff":True}
        assert not sent.get("workspaceContext")
        assert page.evaluate("refs.every(r=>r.sshTarget==='test-target' && r.expectedTransport==='gateway')")
        page.evaluate("window.deny=true")
        text.fill("another @diff please")
        text.press("Enter")
        expect(page.get_by_text("远端工作区不可访问",exact=True)).to_be_visible()
        expect(text).to_have_value("another @diff please")
        page.evaluate("window.deny=false")
    else:
        assert "PRIVATE_FIXTURE" in sent["workspaceContext"]
        assert page.evaluate("refs.at(-1).filePaths.join(',')==='src/App.tsx' && refs.at(-1).includeGitDiff")
    assert "PRIVATE_FIXTURE" not in page.locator("body").inner_text()
    assert "PRIVATE_FIXTURE" not in page.evaluate("JSON.stringify(localStorage)")
    page.evaluate("window.pauseRefs=true")
    text.fill("again @src/App.tsx please")
    text.press("Enter")
    page.wait_for_function("window.resumeRefs != null")
    page.keyboard.press("Meta+n")
    expect(text).to_have_value("")
    page.evaluate("resumeRefs()")
    page.wait_for_timeout(150)
    assert page.evaluate("calls.filter(c=>c.cmd==='send_message').length===1")
    page.evaluate("window.pauseRefs=false")
    page.keyboard.press("Meta+b")
    page.locator('[data-space="coder"]').click()
    text.fill("/cwd /tmp/coder-project")
    text.press("Enter")
    text.fill("review @diff please")
    text.press("Enter")
    page.wait_for_function("calls.filter(c=>c.cmd==='send_message').length===2")
    last = page.evaluate("calls.filter(c=>c.cmd==='send_message').at(-1).payload")
    if mode=="ssh":
        assert not page.evaluate("window.localRead")
        assert last["sshRefs"]["target"]=="test-target"
    assert last["botId"]=="coder" and last["sessionId"]=="main-coder"
    assert page.evaluate("refs.at(-1).botId==='coder' && refs.at(-1).sessionId==='main-coder' && refs.at(-1).workingDir==='/tmp/coder-project'")

if __name__=="__main__":
    handler=partial(Quiet,directory=str(Path(__file__).resolve().parents[1]/"dist"))
    with ThreadingHTTPServer(("127.0.0.1",0),handler) as server,sync_playwright() as pw:
        Thread(target=server.serve_forever,daemon=True).start()
        browser=pw.chromium.launch(channel="chrome",headless=True)
        for mode in ("api","gateway","remote","ssh","ssh_api"):
            page=browser.new_page()
            errors=[]
            page.on("pageerror",lambda error:errors.append(str(error)))
            page.set_default_timeout(5000)
            check(page,f"http://127.0.0.1:{server.server_port}/",mode)
            assert not errors, errors
            page.close()
            print(mode,"passed")
        browser.close()
