"""Credential storage choice and node badges. Mock IPC only: no Keychain is involved."""
from functools import partial
from pathlib import Path
from threading import Thread
from playwright.sync_api import expect, sync_playwright
from browser_support import Server, open_browser
from workspace_browser import Quiet, WORKSPACE, shot

SCRIPT = WORKSPACE + r"""
const originalInvoke = window.__TAURI_INTERNALS__.invoke;
const state = (status, more={}) => ({status, missingBots:[], plaintextInFile:false, ...more});
const base = {model:"test",transportMode:"api",baseUrl:"http://localhost:18642"};
const nodes = [
  {...base,id:"node",name:"Local",baseUrl:"http://localhost:8642",hasApiKey:true},
  {...base,id:"ready",name:"Ready",hasApiKey:true,hasSshTunnel:true,keychain:state("ready")},
  {...base,id:"unread",name:"Unread",hasApiKey:true,keychain:state("unread")},
  {...base,id:"denied",name:"Denied",hasApiKey:true,keychain:state("denied")},
  {...base,id:"copied",name:"Copied",hasApiKey:false,
   keychain:state("missing",{missingBots:["architect","coder"]})},
  {...base,id:"typed",name:"Typed",hasApiKey:true,keychain:state("ready",{plaintextInFile:true})},
];
window.edits = [];
const boot = () => ({activeProfileId:"node",profiles:nodes.map(n=>({...n}))});
window.__TAURI_INTERNALS__.invoke = async (cmd,args={}) => {
  if (cmd==='get_bootstrap_state') return boot();
  if (cmd==='upsert_profile_config') {
    const i=args.input;
    edits.push(i);
    if (window.failure) throw window.failure;
    let target=nodes.find(n=>n.id===i.id);
    if (!target) nodes.push(target={...base,id:i.id,name:i.name});
    if (i.credentialStore==="keychain") target.keychain=state("ready");
    else if (i.credentialStore==="file") delete target.keychain;
    else if (target.keychain) target.keychain=state("ready");
    if (window.leftover) throw window.leftover;
    return boot();
  }
  return originalInvoke(cmd,args);
};
"""


def open_nodes(page, language="zh-CN"):
    page.add_init_script(SCRIPT)
    page.goto(url)
    page.wait_for_function("records.some(r=>r.cmd==='fetch_sessions_page')")
    page.keyboard.press("Meta+,")
    dialog = page.get_by_role("dialog")
    dialog.locator("select").select_option(language)
    dialog.get_by_role("tab").nth(2).click()
    return dialog


def row(dialog, node):
    return dialog.locator(f"[data-profile-row={node}]")


def edit(dialog, node):
    row(dialog, node).locator("button:has(.lucide-pencil)").click()
    expect(dialog.locator("[name=id]")).to_have_value(node)


def option(dialog, name):
    return dialog.locator(f"[data-credential-option={name}]")


def save(page, dialog):
    count = page.evaluate("edits.length")
    dialog.get_by_text("保存节点").click()
    page.wait_for_function("n=>edits.length===n+1", arg=count)
    return page.evaluate("edits.at(-1)")


def badges(page):
    dialog = open_nodes(page)
    expect(row(dialog, "ready")).to_be_visible()
    expect(row(dialog, "node").locator("[data-keychain-badge]")).to_have_count(0)
    for node, status, text in [
        ("ready", "ready", "钥匙串"), ("unread", "unread", "钥匙串"),
        ("denied", "denied", "钥匙串未授权"), ("copied", "missing", "钥匙串缺少密钥"),
    ]:
        badge = row(dialog, node).locator("[data-keychain-badge]")
        expect(badge).to_have_attribute("data-keychain-badge", status)
        expect(badge).to_have_text(text)
    shot(page, "keychain-badges")


def choice(page):
    dialog = open_nodes(page)
    edit(dialog, "node")
    expect(option(dialog, "file")).to_have_attribute("aria-pressed", "true")
    expect(option(dialog, "keychain")).to_have_attribute("aria-pressed", "false")
    # Looking at the other choice changes nothing, and an untouched choice is not sent.
    option(dialog, "keychain").click()
    expect(dialog).to_contain_text("SSH 隧道命令仍留在 config.toml")
    expect(dialog).to_contain_text("保存后移入钥匙串")
    shot(page, "keychain-choice")
    assert page.evaluate("edits.length") == 0
    option(dialog, "file").click()
    expect(dialog).not_to_contain_text("保存后")
    assert save(page, dialog)["credentialStore"] is None
    expect(row(dialog, "node").locator("[data-keychain-badge]")).to_have_count(0)

    edit(dialog, "node")
    option(dialog, "keychain").click()
    sent = save(page, dialog)
    assert sent["credentialStore"] == "keychain" and sent["apiKey"] is None and not sent["clearApiKey"], sent
    expect(row(dialog, "node").locator("[data-keychain-badge]")).to_have_text("钥匙串")

    edit(dialog, "node")
    expect(option(dialog, "keychain")).to_have_attribute("aria-pressed", "true")
    option(dialog, "file").click()
    expect(dialog).to_contain_text("保存后密钥写回 config.toml")
    assert save(page, dialog)["credentialStore"] == "file"
    expect(row(dialog, "node").locator("[data-keychain-badge]")).to_have_count(0)

    dialog.get_by_text("新增节点").click()
    expect(option(dialog, "file")).to_have_attribute("aria-pressed", "true")
    dialog.locator("[name=name]").fill("New")
    dialog.locator("[name=id]").fill("fresh")
    dialog.locator("[name=apiKey]").fill("typed-in-the-form")
    option(dialog, "keychain").click()
    expect(dialog).not_to_contain_text("保存后移入钥匙串")
    assert save(page, dialog)["credentialStore"] == "keychain"
    expect(row(dialog, "fresh").locator("[data-keychain-badge]")).to_have_count(1)


def problems(page):
    dialog = open_nodes(page)
    edit(dialog, "denied")
    expect(dialog.locator("form").get_by_role("status")).to_have_count(1)
    page.evaluate("window.failure='读取 macOS 钥匙串失败：访问被拒绝或取消'")
    dialog.get_by_text("重新读取", exact=True).click()
    expect(dialog.get_by_role("alert")).to_contain_text("访问被拒绝或取消")
    expect(dialog.locator("[name=id]")).to_have_value("denied")
    page.evaluate("window.failure=undefined")
    dialog.get_by_text("重新读取", exact=True).click()
    expect(row(dialog, "denied").locator("[data-keychain-badge]")).to_have_text("钥匙串")
    assert page.evaluate("edits.map(e=>[e.id,e.credentialStore,e.apiKey])") == [["denied", None, None]] * 2

    edit(dialog, "copied")
    expect(dialog.locator("form").get_by_role("status")).to_have_count(2)
    expect(dialog).to_contain_text("architect, coder")
    shot(page, "keychain-copied")
    dialog.locator("[name=apiKey]").fill("new-key")
    assert save(page, dialog)["apiKey"] == "new-key"

    edit(dialog, "typed")
    expect(dialog.locator("form").get_by_role("status")).to_contain_text("明文密钥")
    # Nothing to warn about once the node is set to go back to the file.
    option(dialog, "file").click()
    expect(dialog.locator("form").get_by_role("status")).to_have_count(0)


def saved_with_leftovers(page):
    """The node is saved but the old Keychain entry stays: the list is current and the reason is shown."""
    dialog = open_nodes(page)
    edit(dialog, "ready")
    option(dialog, "file").click()
    page.evaluate("window.leftover='节点已保存，但钥匙串里的旧条目没有清理干净'")
    save(page, dialog)
    expect(dialog.get_by_role("alert")).to_contain_text("没有清理干净")
    expect(row(dialog, "ready")).to_be_visible()
    expect(row(dialog, "ready").locator("[data-keychain-badge]")).to_have_count(0)


def languages(page):
    dialog = open_nodes(page, "en")
    for tab, language, label, badge, tunnel in [
        (0, "en", "Credential Storage", "Keychain access denied", "The SSH tunnel command stays in config.toml"),
        (0, "ja", "認証情報の保存先", "キーチェーン未許可", "SSH トンネルコマンドは config.toml に残る"),
    ]:
        dialog.get_by_role("tab").nth(tab).click()
        dialog.locator("select").select_option(language)
        dialog.get_by_role("tab").nth(2).click()
        expect(row(dialog, "denied")).to_contain_text(badge)
        edit(dialog, "denied")
        expect(dialog).to_contain_text(label)
        expect(dialog).to_contain_text(tunnel)
        overflow = dialog.locator("form").evaluate("e=>e.scrollWidth-e.clientWidth")
        assert overflow <= 0, (language, overflow)
        shot(page, "keychain-" + language)
        page.keyboard.press("Escape")


if __name__ == "__main__":
    handler = partial(Quiet, directory=str(Path(__file__).resolve().parents[1] / "dist"))
    with Server(("127.0.0.1", 0), handler) as server, sync_playwright() as pw, open_browser(pw) as browser:
        url = f"http://127.0.0.1:{server.server_port}/"
        Thread(target=server.serve_forever, daemon=True).start()
        failures = []
        for case in (badges, choice, problems, saved_with_leftovers, languages):
            page = browser.new_page(viewport={"width": 1200, "height": 900}, reduced_motion="reduce")
            page.set_default_timeout(5000)
            errors = []
            page.on("pageerror", lambda error: errors.append(str(error)))
            try:
                case(page)
                assert not errors, errors
                print(case.__name__, "passed")
            except Exception as error:
                failures.append(error)
                print(case.__name__, "failed", error, errors)
                shot(page, "keychain-failure-" + case.__name__)
            finally:
                page.close()
        if failures:
            raise ExceptionGroup("Keychain failures", failures)
