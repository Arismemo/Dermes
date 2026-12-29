"""Doc 27 production assets. Exercise native storage IPC and browser fallback without a gateway."""
from functools import partial
from threading import Thread

from playwright.sync_api import expect, sync_playwright
from browser_support import ROOT, Quiet, Server, open_browser
from editorial_craft_browser import MOCK
from workspace_browser import shot

STORE = MOCK + r"""
const legacy = [
  {id:'text', title:'日常排障', messages:[
    {role:'user',content:'Palette 18 / 开始', images:['data:image/png;base64,iVBORw0KGgo='],
     pastedSnippets:[{id:'card',preview:'logs',lineCount:3,content:'logs\ntrace Paste1001\nend'}]},
    {role:'assistant',content:'before\n\n'+'paragraph\n\n'.repeat(24)+'switch BCM89586 status\n\n' +
      'more\n\n'.repeat(50)+'BCM89586 again'}]},
  {id:'title', title:'Palette 18', messages:[{role:'user',content:'Palette 18'}]},
  {id:'a', title:'variant one', branchGroupId:'g',messages:[{role:'user',content:'first'}]},
  {id:'b', title:'variant two', branchGroupId:'g',messages:[{role:'user',content:'second'}]},
].map((t,i)=>({...t,profileId:'node',botId:'default',updatedAt:i+1,
    messages:t.messages.map((m,j)=>({...m,id:t.id+j,status:'done',createdAt:i+1}))}));
if (!sessionStorage.db) localStorage.dermes_threads_v1 = JSON.stringify(legacy);
const bridge = window.__TAURI_INTERNALS__.invoke;
window.writes = [];
window.__TAURI_INTERNALS__.invoke = async(cmd,args={})=>{
  if(cmd==='load_thread_store') return JSON.parse(sessionStorage.db || '[]');
  if(cmd==='import_legacy_threads' || cmd==='save_thread_shards'){
    const map=new Map(JSON.parse(sessionStorage.db||'[]').map(t=>[t.id,t]));
    for(const t of args.threads) map.set(t.id,t);
    sessionStorage.db=JSON.stringify([...map.values()]);
    writes.push([cmd,args.threads.map(t=>t.id)]);
    return;
  }
  if(cmd==='delete_thread_shards'){
    writes.push([cmd,args.ids.sort()]);
    sessionStorage.db=JSON.stringify(JSON.parse(sessionStorage.db).filter(t=>!args.ids.includes(t.id)));
    return;
  }
  return bridge(cmd,args);
};
"""


def check_store(page, url):
    page.add_init_script(STORE)
    page.goto(url)
    page.wait_for_function("records.some(r=>r.cmd==='fetch_sessions_page')")
    assert page.evaluate("writes") == [["import_legacy_threads", ["text", "title", "a", "b"]]]
    assert page.evaluate("sessionStorage.db.includes('data:image/') && !localStorage.dermes_threads_v1.includes('data:image/')")
    page.reload()
    page.wait_for_function("records.some(r=>r.cmd==='fetch_sessions_page')")
    assert page.evaluate("writes") == []
    print("AC-V120-07 one import, no base64 in mirror, no second import")

    def palette(query):
        page.keyboard.press("Meta+k")
        expect(page.locator("body > dialog[data-command-palette][open]")).to_be_visible()
        page.locator("input[placeholder*='搜索命令']").fill(query)
        return page.locator("[data-result]")

    rows = palette("Palette 18")
    expect(rows.first).to_have_attribute("data-result", "thread-title")
    expect(rows.last).to_have_attribute("data-result", "body-hit-text")
    expect(rows).to_have_count(2)
    page.keyboard.press("Enter")
    expect(page.locator("[data-user-bubble]")).to_have_text("Palette 18")
    expect(page.locator("[data-find-bar]")).to_have_count(0)
    hits = palette("BCM89586")
    expect(hits.first).to_contain_text("switch BCM89586 status")
    page.keyboard.press("Enter")
    bar = page.locator("[data-find-bar]")
    expect(bar.locator("input")).to_have_value("BCM89586")
    expect(bar.locator("input")).not_to_be_focused()
    expect(bar.get_by_role("status")).to_have_text("1/2")
    expect(page.locator("img[alt=attachment]")).to_have_count(1)
    page.wait_for_function("""()=>{
      const [r] = CSS.highlights.get('dermes-find-active')||[];
      const list = document.querySelector('[data-message-list]').getBoundingClientRect();
      return r && r.toString()==='BCM89586' &&
        Math.abs(r.getBoundingClientRect().top - list.top - list.height/2)<40;
    }""")
    shot(page, "v120-find")
    page.keyboard.press("Meta+g")
    expect(bar.get_by_role("status")).to_have_text("2/2")
    palette("Paste1001").first.click()
    expect(bar.get_by_role("status")).to_have_text("1/1")
    expect(page.locator("details[data-pasted] pre")).to_be_visible()
    assert page.evaluate("[...CSS.highlights.get('dermes-find-active')][0].toString()") == "Paste1001"
    page.keyboard.press("Escape")
    expect(bar).to_have_count(0)
    print("AC-V120-08–10 title priority, cross-chat jump, centered range, next match and folded PASTED")

    palette("variant two").first.click()
    page.wait_for_function("writes.some(([cmd])=>cmd==='save_thread_shards')")
    assert page.evaluate("writes") == [["save_thread_shards", ["b"]]]
    page.keyboard.press("Meta+b")
    page.locator("nav [data-thread=b]").click(button="right")
    page.get_by_text("删除…", exact=True).click()
    page.get_by_text("确认删除", exact=True).click()
    page.wait_for_function("writes.some(([cmd])=>cmd==='delete_thread_shards')")
    assert page.evaluate("writes.at(-1)") == ["delete_thread_shards", ["a", "b"]]
    assert page.evaluate("JSON.parse(sessionStorage.db).length===2 && JSON.parse(localStorage.dermes_threads_v1).length===2")
    print("AC-V120-06 only dirty branch saved, both group shards deleted")


def check_fuzzy_markdown_and_serial_delete(page, url):
    page.add_init_script(MOCK + r"""
const seed = [
  {id:'fuzzy', title:'模型部署失败', messages:[{role:'user',content:'检查日志'}]},
  {id:'md', title:'常规记录', messages:[
    {role:'assistant',content:'early red apple mention\n\n' + 'spacer\n\n'.repeat(35)},
    {role:'assistant',content:'final step: follow **red** apple carefully'}
  ]},
  {id:'victim', title:'待删草稿', messages:[{role:'user',content:'remove me'}]},
].map((t,i)=>({...t,profileId:'node',botId:'default',updatedAt:100+i,
  messages:t.messages.map((m,j)=>({...m,id:t.id+'_'+j,status:'done',createdAt:100+i+j}))}));
if (!sessionStorage.db2) localStorage.dermes_threads_v1 = JSON.stringify(seed);
const baseInvoke = window.__TAURI_INTERNALS__.invoke;
window.ops = [];
window.__TAURI_INTERNALS__.invoke = async (cmd, args={}) => {
  if (cmd === 'load_thread_store') return JSON.parse(sessionStorage.db2 || '[]');
  if (cmd === 'import_legacy_threads') {
    sessionStorage.db2 = JSON.stringify(args.threads);
    ops.push(['import', args.threads.map(t=>t.id)]);
    return;
  }
  if (cmd === 'save_thread_shards') {
    if (window.holdSave) await new Promise(r => { window.releaseSave = r; });
    ops.push(['save', args.threads.map(t=>t.id)]);
    const map = new Map(JSON.parse(sessionStorage.db2 || '[]').map(t=>[t.id,t]));
    for (const t of args.threads) map.set(t.id, t);
    sessionStorage.db2 = JSON.stringify([...map.values()]);
    return;
  }
  if (cmd === 'delete_thread_shards') {
    ops.push(['delete', args.ids.sort()]);
    sessionStorage.db2 = JSON.stringify(JSON.parse(sessionStorage.db2 || '[]').filter(t=>!args.ids.includes(t.id)));
    return;
  }
  return baseInvoke(cmd, args);
};
""")
    page.goto(url)
    page.wait_for_function("records.some(r=>r.cmd==='fetch_sessions_page')")

    # 1. ⌘K 模糊标题匹配："模型失败" 命中 "模型部署失败"
    page.keyboard.press("Meta+k")
    expect(page.locator("body > dialog[data-command-palette][open]")).to_be_visible()
    page.locator("input[placeholder*='搜索命令']").fill("模型失败")
    expect(page.locator("[data-result='thread-fuzzy']")).to_be_visible()

    # 2. 跨 Markdown 行内加粗检索 "red apple" 并直接定位最新命中消息 md_1（2/2）
    page.locator("input[placeholder*='搜索命令']").fill("red apple")
    hit = page.locator("[data-result='body-hit-md']")
    expect(hit).to_be_visible()
    hit.click()
    bar = page.locator("[data-find-bar]")
    expect(bar.get_by_role("status")).to_have_text("2/2")
    page.keyboard.press("Escape")
    expect(bar).to_have_count(0)

    # 3. 无参斜杠命令带额外参数时原样直通后端，不静默吞稿打开本地弹窗
    editor = page.locator("main textarea")
    editor.fill("/agents list")
    editor.press("Enter")
    page.wait_for_function("turns.some(p=>p.prompt==='/agents list')")
    expect(page.locator("dialog[open]")).to_have_count(0)

    # 4. 在途 save_thread_shards 未完成期间删除另一条会话，严格串行完成 save -> delete
    page.evaluate("window.holdSave = true; ops.length = 0;")
    editor.fill("trigger save")
    editor.press("Enter")
    page.wait_for_function("!!window.releaseSave")
    page.keyboard.press("Meta+b")
    page.locator("nav [data-thread=victim]").click(button="right")
    page.get_by_text("删除…", exact=True).click()
    page.get_by_text("确认删除", exact=True).click()
    assert page.evaluate("ops.length === 0"), "delete must wait behind in-flight save_thread_shards"
    page.evaluate("window.holdSave = false; window.releaseSave();")
    page.wait_for_function("ops.some(([kind]) => kind === 'delete')")
    assert page.evaluate("ops[0][0] === 'save' && ops.at(-1)[0] === 'delete' && ops.at(-1)[1][0] === 'victim'")
    print("Fuzzy title match, Markdown projection target jump, slash arg passthrough and serialized shard delete passed")


def check_stream(page, url):
    page.add_init_script(MOCK + "window.pause=true;")
    page.goto(url)
    page.wait_for_function("records.some(r=>r.cmd==='fetch_sessions_page')")
    editor = page.locator("main textarea")
    editor.fill("stream")
    editor.press("Enter")
    page.wait_for_function("!!window.resume")
    page.evaluate("delta=>emit('text_delta',{delta})",
                  "".join(f"paragraph {i}\n\n```js\nconst value={i};\n```\n\n" for i in range(30)) + "tail")
    prose = page.locator(".assistant-prose")
    expect(prose).to_have_count(61)
    assert page.evaluate("""async()=>{
      const p=document.querySelector('.assistant-prose p'), code=document.querySelector('pre span');
      for(let i=0;i<8;i++){
        emit('text_delta',{delta:' word'});
        await new Promise(requestAnimationFrame);
        if (!p.isConnected || !code.isConnected) return false;
      }
      return true;
    }""")
    expect(prose.last).to_contain_text("word word")
    page.evaluate("resume()")
    expect(prose).to_have_count(1)
    expect(prose.locator("pre")).to_have_count(31)
    expect(editor).to_have_count(1)
    page.wait_for_function("JSON.parse(localStorage.dermes_threads_v1)[0].messages.at(-1).status==='done'")
    print("AC-V120-02,07 frozen paragraph and code nodes survived eight frames, one final tree, browser fallback")


if __name__ == "__main__":
    handler = partial(Quiet, directory=str(ROOT / "dist"))
    with Server(("127.0.0.1", 0), handler) as server, sync_playwright() as pw, open_browser(pw) as browser:
        Thread(target=server.serve_forever, daemon=True).start()
        for check in [check_stream, check_store, check_fuzzy_markdown_and_serial_delete]:
            page = browser.new_page(viewport={"width": 1100, "height": 760})
            page.set_default_timeout(7000)
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            check(page, f"http://127.0.0.1:{server.server_port}/")
            assert not errors, errors
            page.close()
