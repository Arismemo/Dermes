"""Artifact pills below finished answers. Mock IPC only: Quick Look and Finder are never opened."""
from functools import partial
from pathlib import Path
from threading import Thread
from playwright.sync_api import sync_playwright, expect
from browser_support import Server, open_browser
from workspace_browser import WORKSPACE, Quiet, shot

CHART = "/tmp/mock-project/网络 拓扑图.png"
PLAN = ".hermes/plans/p1.md"

ARTIFACTS = WORKSPACE + r"""
const before = window.__TAURI_INTERNALS__.invoke;
window.probes=[];
window.opened=[];
window.__TAURI_INTERNALS__.invoke=async (cmd,args={})=>{
  if(cmd==='probe_local_artifacts'){
    probes.push(args);
    if(window.probeFails) throw 'denied';
    if(window.holdProbes) await new Promise(r=>holdProbes.push(r));
    return args.candidates.filter(path=>!path.includes('missing')).map(path=>(
      {path:path.startsWith('/')?path:args.workingDir+'/'+path,fileName:path.split('/').pop(),sizeBytes:4}));
  }
  if(cmd==='preview_local_artifact'){
    opened.push(args);
    if(window.openFails) throw 'changed';
    return;
  }
  if(cmd==='load_remote_session') return Array.from({length:40},(_,i)=>({id:String(i),role:i%2?'assistant':'user',
    content:i%2?'answer '+i+' '+'words '.repeat(200)+'/tmp/'+i+'.png':'question '+i,createdAtMs:i+1}));
  if(cmd==='send_message' && window.answer){
    const emit=(type,data={})=>args.onEvent.onmessage({type,...data});
    emit('started',{sessionId:args.payload.sessionId,runId:'r',responseId:''});
    emit('text_delta',{delta:window.answer});
    await new Promise(r=>window.finish=r);
    emit('completed',{sessionId:args.payload.sessionId,responseId:'',runId:'r',incomplete:false});
    return;
  }
  return before(cmd,args);
};
"""


def start(page):
    page.goto(url)
    page.wait_for_function("records.some(r=>r.cmd==='fetch_bots_workspace')")
    text = page.locator("main textarea")
    text.fill("/cwd /tmp/mock-project")
    text.press("Enter")
    expect(text).to_have_value("")
    return text


def ask(page, text, answer, marker):
    """Streams an answer, checks that nothing is probed meanwhile, then finishes it."""
    page.evaluate("answer=>{window.answer=answer;window.finish=null}", answer)
    count = page.evaluate("probes.length")
    text.fill("draw it")
    text.press("Enter")
    page.wait_for_function("!!window.finish")
    expect(page.locator("main")).to_contain_text(marker)
    bars = page.locator("[data-artifacts]").count()
    page.wait_for_timeout(150)
    assert page.evaluate("probes.length") == count
    assert page.locator("[data-artifacts]").count() == bars
    page.evaluate("finish()")
    expect(page.locator("main").get_by_text("复制", exact=True)).not_to_have_count(0)


def local(page):
    text = start(page)
    ask(page, text, f"first answer\n\n`{CHART}` 和 `{PLAN}`\n\n/tmp/missing.png\n\n" + "filler\n\n" * 60, "first answer")
    bar = page.locator("[data-artifacts]")
    expect(bar).to_have_count(1)
    assert page.evaluate("probes") == [{
        "profileId": "node", "workingDir": "/tmp/mock-project", "candidates": [CHART, PLAN, "/tmp/missing.png"]}]
    expect(bar.get_by_role("button")).to_have_count(4)
    expect(bar).not_to_contain_text("missing")
    # The bar arrives after the answer and must not push the end of the list out of view
    expect(bar).to_be_in_viewport(ratio=1)
    copy = page.locator("main").get_by_text("复制", exact=True).last
    expect(copy).to_be_in_viewport(ratio=1)
    assert bar.bounding_box()["y"] + bar.bounding_box()["height"] <= copy.bounding_box()["y"]
    shot(page, "artifacts")

    preview = bar.get_by_role("button", name="预览 网络 拓扑图.png")
    preview.click()
    for key in ("Space", "Enter"):
        preview.focus()
        page.keyboard.press(key)
    bar.get_by_role("button", name="在 Finder 中显示 p1.md").click()
    page.wait_for_function("opened.length===4")
    same = {"profileId": "node", "workingDir": "/tmp/mock-project"}
    assert page.evaluate("opened") == [{**same, "path": CHART, "revealInFinder": False}] * 3 + [
        {**same, "path": "/tmp/mock-project/" + PLAN, "revealInFinder": True}]
    expect(bar.get_by_role("alert")).to_have_count(0)
    page.evaluate("window.openFails=true")
    preview.click()
    expect(bar.get_by_role("alert")).to_contain_text("无法打开该文件")
    page.evaluate("window.openFails=false")
    preview.click()
    expect(bar.get_by_role("alert")).to_have_count(0)

    # Nothing confirmed, nothing mentioned, or a failed probe: no further bar
    ask(page, text, "second answer /tmp/missing.png", "second answer")
    page.wait_for_function("probes.length===2")
    ask(page, text, "third answer without files", "third answer")
    page.wait_for_timeout(150)
    assert page.evaluate("probes.length") == 2
    page.evaluate("window.probeFails=true")
    ask(page, text, "fourth answer /tmp/a.png", "fourth answer")
    page.wait_for_function("probes.length===3")
    page.wait_for_timeout(150)
    expect(bar).to_have_count(1)


def history(page):
    """Every old answer gets its bar after the list was drawn. That must not move what the user reads."""
    page.goto(url)
    page.wait_for_function("records.some(r=>r.cmd==='fetch_bots_workspace')")
    page.keyboard.press("Meta+b")
    bars = page.locator("[data-artifacts]")
    release = "()=>{const waiting=window.holdProbes;window.holdProbes=null;waiting.forEach(r=>r())}"
    for title, up in (("Palette 0", False), ("Palette 1", True)):
        page.evaluate("window.holdProbes=[]")
        page.get_by_title(title, exact=True).first.click()
        page.wait_for_function("holdProbes.length===20")
        expect(bars).to_have_count(0)
        # Chrome corrects the position on its own; the app's WebKit view may not
        page.evaluate("document.querySelector('main .overflow-y-auto').style.overflowAnchor='none'")
        last = page.get_by_text("/tmp/39.png")
        expect(last).to_be_in_viewport()
        if up:
            page.mouse.move(700, 300)
            page.mouse.wheel(0, -2500)
            expect(last).not_to_be_in_viewport()
            page.wait_for_timeout(200)
        # The row at the top edge. Rows below it may move when a bar appears inside the visible part.
        measure = """()=>{
          const edge=document.querySelector('main .overflow-y-auto').getBoundingClientRect().top;
          const row=Array.from(document.querySelectorAll('main .overflow-y-auto > div > *'))
            .find(el=>el.getBoundingClientRect().bottom>edge);
          return {id:row.innerText.slice(0,12),top:row.getBoundingClientRect().top};
        }"""
        seen = page.evaluate(measure)
        page.evaluate(release)
        expect(bars).to_have_count(20)
        page.wait_for_timeout(150)
        if up:
            now = page.evaluate(measure)
            assert seen["id"] == now["id"] and abs(seen["top"] - now["top"]) <= 2, (seen, now)
        else:
            expect(bars.last).to_be_in_viewport(ratio=1)


def remote(page):
    page.add_init_script("window.remote=true")
    text = start(page)
    ask(page, text, f"remote answer `{CHART}`", "remote answer")
    page.wait_for_timeout(200)
    assert page.evaluate("probes.length") == 0
    expect(page.locator("[data-artifacts]")).to_have_count(0)


if __name__ == "__main__":
    handler = partial(Quiet, directory=str(Path(__file__).resolve().parents[1] / "dist"))
    with Server(("127.0.0.1", 0), handler) as server, sync_playwright() as pw, open_browser(pw) as browser:
        url = f"http://127.0.0.1:{server.server_port}/"
        Thread(target=server.serve_forever, daemon=True).start()
        for case in (local, history, remote):
            page = browser.new_page(viewport={"width": 1200, "height": 800})
            page.set_default_timeout(5000)
            page.add_init_script(ARTIFACTS)
            errors = []
            page.on("pageerror", lambda error: errors.append(str(error)))
            case(page)
            assert not errors, errors
            page.close()
            print(case.__name__, "passed")
