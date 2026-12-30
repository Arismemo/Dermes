"""Production build, isolated Chromium contexts and mock IPC only. No native window or real CLI."""
import os
from functools import partial
from pathlib import Path
from threading import Thread
from playwright.sync_api import sync_playwright, expect
from browser_support import Server, open_browser
from session_browser import MOCK, Quiet, attach

IPC = MOCK + r"""
health.activeTransport="api";
let original=window.__TAURI_INTERNALS__.invoke;
const skill=(name,sourceKind="custom",enabled=true,extra={})=>({name,description:"Example "+name,category:"general",tags:["test"],
 enabled,sourceKind,revision:"original",relativePath:"general/"+name+"/SKILL.md",...extra});
const catalogs={default:[skill("ascii-art"),skill("github","bundled"),skill("library","hub",false),
 skill("ego-browser","external",true,{readOnly:true,relativePath:"ego-browser/SKILL.md"})],
 coder:[skill("coder-only")],writer:[skill("writer-only")]};
const grants=new Set(), markers=new Map();
window.ops=[];
window.__TAURI_INTERNALS__.invoke=async(cmd,args={})=>{
  const scope=args.scope;
  if(cmd==="fetch_bots_workspace")return {bots:["default","coder","writer"].map(id=>({id,name:id,isDefault:id==="default",description:""})),
    isLocalGateway:node==="node",multiplexEnabled:true};
  if(cmd==="get_bot_soul")return "expert";
  if(!scope)return original(cmd,args);
  const {profileId,botId,workingDir}=scope;
  const remote=profileId==="two", ssh=window.ssh;
  if(profileId!==node)throw Error("stale profile");
  const items=catalogs[botId];
  if(cmd==="fetch_skills_workspace"){
    if(botId==="coder"&&window.pauseCatalog)await new Promise(r=>window.resumeCatalog=r);
    return {botId,skills:structuredClone(remote?[skill("remote-only","remote")]:items),canToggle:!remote,canCliInstall:!remote,
      canEditFiles:!remote&&!ssh,canRevealInFinder:!remote&&!ssh,bundledOptedOut:markers.get(botId)};
  }
  if(cmd==="probe_cwd_skills")return {workingDir,root:workingDir,skillNames:["alpha"],needsTrust:!grants.has(workingDir)};
  ops.push({cmd,...args});
  if(remote)throw Error("remote write");
  if(cmd==="trust_cwd_skills"){if(!args.confirmed||args.root!==workingDir)throw Error("missing grant");grants.add(workingDir);return {};}
  if(cmd==="toggle_skill_enabled"){items.find(i=>i.name===args.skillName).enabled=args.enabled; return {};}
  if(cmd==="install_external_skill"){
    if(!args.confirmed)throw Error("no user confirmation");
    if(args.identifier.endsWith("blocked"))throw Error("扫描拒绝\npolicy finding 007");
    items.push(skill("installed","hub"));return {warning:"变更已保存，网关热刷新未确认"};
  }
  if(cmd==="set_bot_bundled_opt_out"){markers.set(botId,args.optOut);return {};}
  if(cmd==="delete_custom_skill"){if(!args.confirmed)throw Error("confirmation");items.splice(items.findIndex(i=>i.name===args.skillName),1);return {};}
  if(cmd==="save_skill_markdown"){if(!args.input.relativePath)items.push(skill(args.input.name));return {};}
  if(cmd==="read_skill_markdown"){
    if(window.pauseRead)await new Promise(r=>window.resumeRead=r);
    return "---\nname: ascii-art\ndescription: sample\n---\nbody";
  }
  if(cmd==="reveal_skill_in_finder")return;
  throw Error("unknown operation");
};
"""

def run(page, url):
    page.set_default_timeout(5000)
    errors=[]
    page.on("pageerror",lambda e:errors.append(str(e)))
    page.add_init_script(IPC)
    page.goto(url)
    text=page.locator("main textarea")
    dialog=page.get_by_role("dialog",name="智能体档案台")
    row=lambda name:dialog.locator('[data-skill="'+name+'"]')
    button=lambda label:dialog.get_by_role("button",name=label,exact=True)
    press=page.keyboard.press
    ev=page.evaluate
    def send(s):
        text.fill(s)
        text.press("Enter")
    def shot(name):
        if os.getenv("DERMES_SCREENSHOTS"):
            page.locator("div.fixed.top-12").wait_for(state="hidden")
            page.screenshot(path=str(Path(os.environ["DERMES_SCREENSHOTS"])/("skills-"+name+".png")))
    def esc():
        press("Escape")
    expect(text).to_have_attribute("placeholder","发消息给 Hermes...")
    expect(dialog).to_have_count(0)
    ev("window.editor=document.querySelector('main textarea')")
    press("Meta+k")
    page.locator("input[type=text]").fill("skill")
    page.get_by_text("技能库管理 (Hermes Skills)...",exact=True).click()
    expect(row("ascii-art")).to_be_visible()
    expect(row("github").get_by_title("删除技能目录")).to_have_count(0)
    expect(row("ego-browser").get_by_title("删除技能目录")).to_have_count(0)
    row("ego-browser").get_by_title("查看 SKILL.md（只读）").click()
    expect(dialog.get_by_label("SKILL.md",exact=True)).to_have_attribute("readonly","")
    expect(button("保存 SKILL.md")).to_have_count(0)
    button("返回列表").click()
    inspector_rects=[]
    for tab_idx in (0,1,2,1):
        tab_btn=dialog.get_by_role("tab").nth(tab_idx)
        if not tab_btn.is_disabled():
            tab_btn.click()
            inspector_rects.append(dialog.evaluate("el=>{const r=el.getBoundingClientRect();return {top:r.top,height:r.height}}"))
    assert max(r["top"] for r in inspector_rects)-min(r["top"] for r in inspector_rects)<1, inspector_rects
    assert max(r["height"] for r in inspector_rects)-min(r["height"] for r in inspector_rects)<1, inspector_rects
    shot("library")
    search=dialog.get_by_placeholder("搜索名称",exact=False)
    search.fill("GITHUB")
    expect(row("ascii-art")).to_have_count(0)
    search.fill("")
    row("ascii-art").get_by_title("停用 ascii-art").click()
    expect(row("ascii-art").get_by_title("启用 ascii-art")).to_be_visible()
    button("已停用").click()
    expect(row("github")).to_have_count(0)
    esc()
    slash_pop=page.locator("[data-slash-popover]")
    text.fill("/asc")
    expect(slash_pop).to_have_count(0)
    text.fill("/ego")
    expect(slash_pop).to_be_visible()
    expect(slash_pop).to_contain_text("技能")
    expect(slash_pop.locator("[aria-selected=true]")).to_contain_text("/ego-browser")
    text.press("Tab")
    expect(text).to_have_value("/ego-browser ")
    expect(text).to_be_focused()
    text.fill("@asc")
    expect(page.get_by_text("@ascii-art",exact=True)).to_have_count(0)
    page.get_by_text("管理与安装技能",exact=False).click()
    row("ascii-art").get_by_title("启用 ascii-art").click()
    expect(row("ascii-art").get_by_title("停用 ascii-art")).to_be_visible()
    row("ascii-art").get_by_text("@ascii-art").click()
    expect(text).to_have_value("@ascii-art ")
    text.fill("@as")
    expect(page.get_by_text("@ascii-art",exact=True)).to_be_visible()
    esc()
    send("/skills install hermes://skill/install?identifier=official%2Fsecurity%2F1password")
    expect(dialog.get_by_text("official/security/1password",exact=False)).to_be_visible()
    assert not ev("ops.some(o=>o.cmd==='install_external_skill')")
    target=dialog.get_by_label("安装标识")
    target.fill("clawhub/owner/repo")
    button("确认扫描并安装").click()
    expect(dialog.get_by_role("alert")).to_contain_text("ClawHub")
    assert not ev("ops.some(o=>o.cmd==='install_external_skill')")
    target.fill("owner/repo/blocked")
    button("确认扫描并安装").click()
    expect(dialog.get_by_role("alert")).to_contain_text("policy finding 007")
    shot("scan")
    target.fill("owner/repo/approved")
    button("确认扫描并安装").click()
    expect(row("installed")).to_be_visible()
    expect(dialog).to_contain_text("网关热刷新未确认")
    button("安装 / 提炼").click()
    button("手写新建 SKILL.md").click()
    md=dialog.get_by_label("SKILL.md",exact=True)
    md.fill("---\nname: test\ndescription: incomplete")
    expect(button("保存 SKILL.md")).to_be_disabled()
    md.fill("---\nname: test\ndescription: "+"字"*61+"\n---\n# test")
    expect(dialog.locator("strong.text-amber-500")).to_have_text("61")
    shot("editor")
    button("保存 SKILL.md").click()
    expect(row("test")).to_be_visible()
    row("ascii-art").get_by_title("查看 / 编辑 SKILL.md").click()
    button("在 Finder 中显示").click()
    expect(md).to_be_enabled()
    md.fill(md.input_value()+" changed")
    esc()
    expect(dialog.get_by_role("alertdialog")).to_be_visible()
    button("继续编辑").click()
    assert md.input_value().endswith(" changed")
    button("保存 SKILL.md").click()
    expect(row("ascii-art")).to_be_visible()
    assert ev("ops.some(o=>o.cmd==='save_skill_markdown'&&o.input.original?.endsWith('body'))")
    row("test").get_by_title("删除技能目录").click()
    expect(dialog).to_contain_text("确认删除整个目录")
    esc()
    expect(dialog).not_to_contain_text("确认删除整个目录")
    assert not ev("ops.some(o=>o.cmd==='delete_custom_skill')")
    row("test").get_by_title("删除技能目录").click()
    dialog.get_by_text("确认删除整个目录").click()
    expect(row("test")).to_have_count(0)
    dialog.get_by_text("同步内置 · 拒收新内置",exact=False).click()
    expect(dialog).to_contain_text("恢复同步")
    ev("window.pauseCatalog=true")
    dialog.get_by_title("@coder",exact=True).click()
    page.wait_for_function("!!window.resumeCatalog")
    expect(row("ascii-art")).to_have_count(0)
    dialog.get_by_title("@writer",exact=True).click()
    expect(row("writer-only")).to_be_visible()
    ev("window.pauseCatalog=false;window.resumeCatalog()")
    expect(row("coder-only")).to_have_count(0)
    dialog.get_by_title("@default",exact=True).click()
    ev("window.pauseRead=true")
    row("ascii-art").get_by_title("查看 / 编辑 SKILL.md").click()
    page.wait_for_function("!!window.resumeRead")
    dialog.get_by_title("@coder",exact=True).click()
    ev("window.resumeRead()")
    expect(row("coder-only")).to_be_visible()
    expect(md).to_have_count(0)
    esc()
    send("/bots")
    dialog.get_by_title("@coder",exact=True).click()
    dialog.get_by_role("tab",name="技能库").click()
    expect(dialog.get_by_title("@coder",exact=True)).to_have_attribute("aria-pressed","true")
    expect(dialog.get_by_title("@default",exact=True)).to_have_count(1)
    expect(dialog.locator('[data-identity]')).to_have_count(3)
    expect(row("coder-only")).to_be_visible()
    expect(dialog).not_to_contain_text("恢复同步")
    shot("locked")
    button("安装 / 提炼").click()
    expect(dialog).to_contain_text("安装目标 @coder")
    esc()
    expect(dialog).to_be_visible()
    esc()
    ev("window.ssh=true")
    send("/skills")
    expect(row("ascii-art")).to_be_visible()
    expect(button("安装 / 提炼")).to_be_visible()
    shot("ssh")
    expect(dialog.get_by_title("查看 / 编辑 SKILL.md")).to_have_count(0)
    expect(dialog.get_by_title("删除技能目录")).to_have_count(0)
    esc()
    ev("window.ssh=false")
    send("/cwd /mock/project")
    ignore=page.get_by_role("button",name="忽略",exact=True)
    expect(ignore).to_be_visible()
    shot("project")
    ignore.click()
    send("/cwd /mock/other")
    expect(ignore).to_be_visible()
    send("/cwd /mock/project")
    expect(ignore).to_have_count(0)
    assert not ev("ops.some(o=>o.cmd==='trust_cwd_skills')")
    send("/cwd /mock/other")
    page.get_by_role("button",name="信任并加载").click()
    expect(ignore).to_have_count(0)
    assert ev("ops.at(-1).root==='/mock/other' && ops.at(-1).confirmed")
    send("/learn")
    dialog.get_by_label("提炼材料").fill("example")
    button("填入对话提炼").click()
    expect(text).to_have_value("/learn example")
    assert not ev("calls.some(c=>c.cmd==='send_message')")
    for s in ["/learn example","/plan 请求","/github /tdd  修 bug","/skills search a"]:
        send(s)
        expect(page.locator("main")).to_contain_text("answer "+s.replace("  "," "))
        assert ev("calls.filter(c=>c.cmd==='send_message').at(-1).payload.prompt")==s
    text.fill("补充说明")
    attach(text)
    learn=page.get_by_text("沉淀为技能",exact=True).last
    learn.hover()
    learn.click()
    assert text.input_value().startswith("补充说明\n/learn ")
    expect(text).to_be_focused()
    expect(page.locator("main").get_by_title("移除",exact=True)).to_have_count(2)
    assert ev("calls.filter(c=>c.cmd==='send_message').length")==4
    shot("learn")
    # A different conversation on the very same HTTP bot must get its own decision.
    press("Meta+n")
    send("new conversation")
    expect(page.locator("main")).to_contain_text("answer new conversation")
    send("/cwd /mock/project")
    expect(ignore).to_be_visible()
    ignore.click()
    press("Meta+k")
    page.get_by_text("切换节点：Second",exact=True).click()
    expect(text).to_have_value("")
    send("/skills")
    expect(row("remote-only")).to_be_visible()
    expect(button("AI 提炼技能")).to_be_visible()
    expect(dialog.get_by_title("查看 / 编辑 SKILL.md")).to_have_count(0)
    expect(dialog.get_by_title("删除技能目录")).to_have_count(0)
    expect(dialog.get_by_title("停用 remote-only")).to_have_count(0)
    button("AI 提炼技能").click()
    expect(dialog).not_to_contain_text("安装")
    expect(dialog).not_to_contain_text("Finder")
    shot("http")
    esc()
    row("remote-only").get_by_text("@remote-only").click()
    expect(text).to_have_value("@remote-only ")
    text.fill("/rem")
    expect(page.locator("[data-slash-popover]")).to_contain_text("/remote-only")
    text.press("Enter")
    expect(text).to_have_value("/remote-only ")
    send("/remote-only")
    expect(page.locator("main")).to_contain_text("answer /remote-only")
    assert ev("calls.filter(c=>c.cmd==='send_message').at(-1).payload.prompt")=="/remote-only"
    assert ev("document.querySelector('main textarea')===window.editor")
    assert not errors, errors
    print("AC-S01–08 browser, drafts, stale reads, SSH, HTTP, trust and isolation passed")

if __name__=="__main__":
    handler=partial(Quiet,directory=str(Path(__file__).resolve().parents[1]/"dist"))
    with Server(("127.0.0.1",0),handler) as server,sync_playwright() as pw, open_browser(pw) as browser:
        Thread(target=server.serve_forever,daemon=True).start()
        page=browser.new_page(viewport={"width":1020,"height":720})
        run(page,f"http://127.0.0.1:{server.server_port}/")
