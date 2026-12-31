"""M9. Isolated production bundle, synthetic IPC, no Tauri or live account."""
from functools import partial
from pathlib import Path
from threading import Thread
from playwright.sync_api import sync_playwright, expect
from browser_support import Server, open_browser
from workspace_browser import WORKSPACE, Quiet, shot, attach

MOCK = WORKSPACE + r"""
const prior = window.__TAURI_INTERNALS__.invoke;
window.reviews = [];
window.writes = [];
window.gateway = true;
const hash1 = "ab258ffd".repeat(5), hash2 = "95cf1abe".repeat(5);
const files = [
  'diff --git a/src/config.ts b/src/config.ts','index 822825a..15240ee 100644',
  '--- a/src/config.ts','+++ b/src/config.ts','@@ -18,3 +18,4 @@ export function config() {',
  '   const mode = readMode();','-  return { mode };','+  const enabled = mode === "local";',
  '+  return { mode, enabled };',' }','diff --git a/assets/icon.png b/assets/icon.png',
  'Binary files a/assets/icon.png and b/assets/icon.png differ',
  'diff --git a/old.ts b/utils.ts','similarity index 100%','rename from old.ts','rename to utils.ts'
].join('\n');
window.__TAURI_INTERNALS__.invoke = async(cmd,args={})=>{
  const {sessionId,profileId,botId,scope,hash,onDisconnect} = args;
  if (cmd==="send_message") {
    const emit = args.onEvent.onmessage;
    args.onEvent.onmessage = ev=>{
      emit(ev);
      if(ev.type==="started" && window.mutating) {
        emit({type:"tool_call_started",callId:"t",name:"patch",arguments:"{}"});
        emit({type:"tool_call_finished",callId:"t",output:"ok"});
      }
    };
  }
  if (cmd==="load_remote_session" && window.rewound) {
    if (window.readFailure) throw "历史刷新失败";
    return {sessionId,messages:[{role:"assistant",content:"来自回退后的历史"}]};
  }
  if (cmd==="dismiss_checkpoint_review") { window.closedReview=scope.reviewId; return; }
  if (cmd==="list_session_checkpoints") {
    reviews.push({sessionId,profileId,botId});
    if (window.rejected) throw "没有权限执行此操作";
    if (onDisconnect) window.disconnectReview=()=>onDisconnect.onmessage(null);
    return {enabled:!window.disabled,scope:{sessionId,reviewId:reviews.length,revision:1,generation:3,cwd:window.unverified?null:"/tmp/mock-project"},
      checkpoints: window.empty ? [] : [
        {hash:hash1,message:"调整配置读取逻辑",timestamp:"2026-12-20T14:35:00+08:00"},
        {hash:hash2,message:"整理工具方法",timestamp:"2026-12-20T14:20:00+08:00"}]};
  }
  if (cmd==="fetch_checkpoint_diff" || cmd==="fetch_session_total_diff") {
    if(window.delayFirst && hash===hash1) await new Promise(r=>window.releaseFirst=r);
    if (window.bad) throw "差异预览失败";
    return {diff:hash===hash1?files:files.replaceAll("config.ts",hash?"other.ts":"total.ts"),
      stat:"assets/icon.png | Bin 25 -> 60 bytes\nextra.ts | 42 +++", truncated:!!window.cut, permit:hash?471:null};
  }
  if (cmd==="restore_session_checkpoint") {
    writes.push(args);
    if (window.pauseWrite) await new Promise(r=>window.releaseWrite=r);
    window.rewound=true;
    if (window.unknown) return {status:"unknown",historyRemoved:null,restoredFiles:null,detail:"连接已断开"};
    return {status:window.partial?"partial":"success",restoredFiles:2,historyRemoved:2,detail:"",
      skippedUserEdits:window.partial?1:0,skippedOversize:window.partial?2:0,failedDeletes:window.partial?3:0};
  }
  return prior(cmd,args);
};
"""

def send(page, text):
    composer = page.locator("main textarea")
    composer.fill(text)
    composer.press("Enter")


def check(page, url, mode):
    page.add_init_script(MOCK)
    if mode == "errors-en":
        page.add_init_script("localStorage.dermes_ui_prefs_v1 = JSON.stringify({language:'en'})")
    if mode in ("api", "remote"):
        page.add_init_script("window.addEventListener('DOMContentLoaded',()=>{window.gateway=false;window.remote=" +
                             str(mode=="remote").lower() + "})")
    page.goto(url)
    page.wait_for_function("records.some(r=>r.cmd==='fetch_bots_workspace')")
    text = page.locator("main textarea")
    main = page.locator("main")
    expect(text).to_have_count(1)
    expect(main.locator("header button")).to_have_count(1)
    expect(main.locator("header")).not_to_contain_text("回滚")
    page.keyboard.press("Meta+b")
    page.locator('[data-space="coder"]').click()
    page.evaluate("window.mutating=true")
    send(page, "修改配置")
    expect(main).to_contain_text("answer 修改配置")
    hover = main.get_by_text("↺ 回滚变更", exact=True)
    sheet = page.get_by_role("dialog", name="文件检查点与安全回滚")
    first = sheet.get_by_role("button", name="恢复到此检查点")
    confirm = sheet.get_by_role("button", name="确认覆盖磁盘并恢复")
    palette = page.get_by_text("查看与回滚工作区文件检查点…", exact=True)
    if mode in ("api", "remote"):
        expect(hover).to_have_count(0)
        page.keyboard.press("Meta+k")
        expect(palette).to_have_count(0)
        page.keyboard.press("Escape")
        send(page,"/rollback")
        expect(page.locator("body")).to_contain_text("远端 API 通道" if mode=="remote" else "本机 Native Gateway")
        assert page.evaluate("reviews.length===0 && calls.filter(c=>c.cmd==='send_message').length===1")
        return

    if mode == "errors-en":
        # A backend rejection goes through the translation table, so the English
        # interface shows the English sentence, not the raw Chinese message.
        sheet_en = page.get_by_role("dialog", name="File Checkpoints & Restore")
        page.evaluate("window.rejected=true")
        send(page, "/rollback")
        expect(sheet_en).to_contain_text("Permission denied for this operation")
        expect(sheet_en).not_to_contain_text("没有权限")
        page.keyboard.press("Escape")
        expect(sheet_en).to_have_count(0)
        # The messages the sheet throws on purpose are already translated and
        # must render exactly as before.
        page.evaluate("window.rejected=false;window.disabled=true")
        send(page, "/rollback")
        expect(sheet_en).to_contain_text("Checkpoints are disabled on this gateway")
        page.keyboard.press("Escape")
        page.evaluate("window.disabled=false;window.unverified=true")
        send(page, "/rollback")
        expect(sheet_en).to_contain_text("Couldn’t verify the chat workspace")
        page.keyboard.press("Escape")
        assert not page.evaluate("writes.length")
        return

    expect(hover).to_have_count(1)
    assert page.evaluate("reviews.every(x=>x.botId==='coder'&&x.sessionId==='main-coder'&&x.profileId==='node')")
    if mode=="unknown":
        page.evaluate("window.unknown=true; window.readFailure=true")
        send(page, "/rollback")
        first.click()
        confirm.click()
        expect(main).to_contain_text("历史刷新失败")
        expect(main).not_to_contain_text("answer 修改配置")
        assert not page.evaluate("localStorage.dermes_threads_v1.includes('answer 修改配置')")
        page.evaluate("window.readFailure=false")
        main.get_by_text("重试",exact=True).click()
        expect(main).to_contain_text("恢复结果未知")
        expect(main).to_contain_text("来自回退后的历史")
        expect(main).not_to_contain_text("answer 修改配置")
        assert page.evaluate("writes.length===1")
        return

    if mode=="running":
        page.evaluate("window.hold=true")
        send(page,"继续")
        page.wait_for_function("!!window.proceed")
        send(page,"/rollback")
        expect(sheet).to_contain_text("正在生成，不能恢复")
        expect(sheet).to_contain_text("src/config.ts")
        expect(first).to_be_disabled()
        page.keyboard.press("Escape")
        expect(sheet).to_have_count(0)
        assert not page.evaluate("calls.some(c=>c.cmd==='cancel_stream') || writes.length")
        page.evaluate("proceed()")
        return

    if mode=="navigation":
        send(page, "/rollback")
        first.click()
        expect(confirm).to_be_enabled()
        page.evaluate("window.dispatchEvent(new Event('blur'))")
        expect(confirm).to_have_count(0)
        first.click()
        page.evaluate("window.block='coder';window.dispatchEvent(new Event('focus'))")
        expect(sheet).to_have_count(0)
        expect(hover).to_have_count(0)
        page.keyboard.press("Meta+1")
        expect(main).not_to_contain_text("answer 修改配置")
        assert not page.evaluate("writes.length")
        return

    if mode=="errors":
        for flag, message in [("rejected","没有权限"),("empty","没有检查点"),("disabled","未启用"),("bad","差异预览失败"),
                              ("cut","预览可能已截断")]:
            page.evaluate("key=>window[key]=true",flag)
            send(page,"/rollback")
            expect(sheet).to_contain_text(message)
            expect(first).to_be_disabled()
            if flag=="cut":
                expect(sheet).to_contain_text("extra.ts")
                shot(page,"m9-cut")
            page.evaluate("key=>window[key]=false",flag)
            page.keyboard.press("Escape")
        send(page,"/cwd /tmp/another")
        send(page,"/rollback")
        expect(sheet).to_contain_text("不一致")
        expect(first).to_be_disabled()
        page.keyboard.press("Escape")
        send(page,"/cwd /tmp/mock-project")
        send(page,"/rollback")
        first.click()
        expect(confirm).to_be_visible()
        page.evaluate("disconnectReview()")
        expect(confirm).to_have_count(0)
        expect(sheet).to_contain_text("连接已断开")
        assert not page.evaluate("writes.length")
        return

    page.evaluate("window.delayFirst=true")
    hover.click()
    page.wait_for_function("!!window.releaseFirst")
    expect(first).to_be_disabled()
    sheet.get_by_text("整理工具方法").click()
    expect(sheet).to_contain_text("other.ts")
    page.evaluate("window.delayFirst=false;releaseFirst()")
    expect(sheet).not_to_contain_text("config.ts")
    first.click()
    expect(confirm).to_be_visible()
    sheet.get_by_text("调整配置读取逻辑").click()
    expect(confirm).to_have_count(0)
    expect(first).to_be_enabled()
    sheet.get_by_text("本会话总变更").click()
    expect(sheet).to_contain_text("total.ts")
    expect(first).to_have_count(0)
    page.keyboard.press("Escape")
    expect(sheet).to_have_count(0)
    page.wait_for_function("!!window.closedReview")
    text.fill("未发送草稿")
    attach(text)
    page.keyboard.press("Meta+k")
    palette.click()
    expect(sheet).to_contain_text("src/config.ts")
    expect(sheet).to_contain_text("二进制")
    expect(sheet).to_contain_text("old.ts → utils.ts")
    expect(sheet).to_contain_text("+2")
    shot(page,"m9-preview-"+mode)
    first.click()
    expect(confirm).to_be_enabled()
    expect(sheet.get_by_role("alert")).to_contain_text("整个工作区 /tmp/mock-project")
    expect(sheet.get_by_role("alert")).to_contain_text("聊天历史")
    shot(page,"m9-confirm-"+mode)
    page.keyboard.press("Escape")
    expect(first).to_be_enabled()
    expect(confirm).to_have_count(0)
    assert not page.evaluate("writes.length")
    page.evaluate("partial=>{window.partial=partial;window.pauseWrite=true}", mode=="dark")
    first.click()
    confirm.click()
    page.wait_for_function("!!window.releaseWrite")
    expect(first).to_be_disabled()
    page.keyboard.press("Escape")
    expect(sheet).to_be_visible()
    assert page.evaluate("writes.length===1 && writes[0].hash==='ab258ffd'.repeat(5) && writes[0].permit===471 && "
                         "writes[0].scope.sessionId==='main-coder' && writes[0].botId==='coder' && !('all' in writes[0])")
    page.evaluate("releaseWrite()")
    expect(sheet).to_have_count(0)
    expect(main).to_contain_text("来自回退后的历史")
    expect(main).not_to_contain_text("answer 修改配置")
    expect(main).to_contain_text("部分恢复" if mode=="dark" else "已将工作区文件恢复至检查点")
    expect(main).to_contain_text("移除聊天记录 2 条")
    expect(text).to_have_value("未发送草稿")
    expect(main.get_by_title("移除", exact=True)).to_have_count(2)
    assert not page.evaluate("localStorage.dermes_threads_v1.includes('answer 修改配置')")
    shot(page,"m9-audit-"+mode)
    page.keyboard.press("Meta+1")
    expect(main).not_to_contain_text("移除聊天记录")
    page.keyboard.press("Meta+2")
    expect(main).to_contain_text("来自回退后的历史")
    expect(main).not_to_contain_text("answer 修改配置")
    expect(text).to_have_value("未发送草稿")
    send(page,"下一轮")
    page.wait_for_function("calls.filter(c=>c.cmd==='send_message').length===2")
    sent=page.evaluate("JSON.stringify(calls.filter(c=>c.cmd==='send_message').at(-1).payload)")
    assert "聊天记录" not in sent and "修改配置" not in sent and "下一轮" in sent


if __name__=="__main__":
    handler=partial(Quiet,directory=str(Path(__file__).resolve().parents[1]/"dist"))
    with Server(("127.0.0.1",0),handler) as server,sync_playwright() as pw, open_browser(pw) as browser:
        Thread(target=server.serve_forever,daemon=True).start()
        for mode in ("light","dark","running","errors","errors-en","unknown","navigation","api","remote"):
            page=browser.new_page(color_scheme="dark" if mode=="dark" else "light",viewport={"width":900 if mode=="dark" else 1220,"height":780})
            errors=[]
            page.on("pageerror",lambda e:errors.append(str(e)))
            page.set_default_timeout(5000)
            check(page,f"http://127.0.0.1:{server.server_port}/",mode)
            assert not errors, errors
            page.close()
            print(mode,"passed")
