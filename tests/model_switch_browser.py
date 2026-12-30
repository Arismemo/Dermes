"""Gateway model picks in a real renderer with isolated IPC and storage."""
from functools import partial
from pathlib import Path
from threading import Thread

from playwright.sync_api import expect, sync_playwright
from browser_support import Server, open_browser
from compute_browser import MOCK, Quiet

SCRIPT = MOCK + r"""
health.activeTransport = "gateway";
const baseInvoke = window.__TAURI_INTERNALS__.invoke;
window.picks = [];
window.__TAURI_INTERNALS__.invoke = async (cmd, args = {}) => {
  if (cmd === "load_remote_session") return {
    sessionId: args.sessionId, model: "legacy", provider: "old",
    messages: [{role: "assistant", content: "history sample", id: "sample"}]
  };
  if (cmd === "switch_session_model") {
    picks.push(args);
    return new Promise((resolve, reject) => {
      window.finish = () => resolve({model: args.model ?? "astra", provider: args.provider ?? "a"});
      window.fail = () => reject("model rejected");
    });
  }
  return baseInvoke(cmd, args);
};
"""


def run(page, url):
    page.set_default_timeout(5000)
    page.add_init_script(SCRIPT)
    page.goto(url)
    page.get_by_title("切换侧栏 (⌘B)").click()
    page.locator("nav[data-level=threads]").get_by_title("Palette 0", exact=True).click()
    expect(page.get_by_text("history sample")).to_be_visible()
    editor = page.locator("main textarea")
    editor.fill("preserve draft")
    pill = page.locator("[data-compute]")

    expect(pill).to_contain_text("legacy")
    reset = pill.locator('button[title^="恢复默认继承"]')
    reset.click()
    page.wait_for_function("picks.length===1 && picks[0].model===null && picks[0].provider===null")
    page.evaluate("fail()")
    expect(pill).to_contain_text("legacy")
    reset.click()
    page.wait_for_function("picks.length===2")
    page.evaluate("finish()")
    expect(pill).to_have_count(0)
    expect(editor).to_have_value("preserve draft")
    page.evaluate("picks.length=0")

    page.keyboard.press("Meta+k")
    search = page.locator("input[type=text]")
    for words, label in [
        (["model", " MODELS ", "模型", "provider", "渠道", "effort", "思考"], "切换渠道、模型与思考强度"),
        (["skill", "技能"], "技能库管理"),
        (["memory", "记忆"], "长期记忆"),
        (["settings", "设置"], "编辑 config.toml"),
        (["context", "上下文"], "查看上下文构成"),
        (["sidebar", "侧栏"], "历史侧边栏"),
    ]:
        for word in words:
            search.fill(word)
            expect(page.get_by_text(label, exact=False)).to_have_count(1)
    search.fill("model")
    search.press("Enter")
    expect(page.locator("[data-model]").first).to_be_visible()
    page.keyboard.press("Escape")

    def pick(provider, count):
        page.keyboard.press("Meta+m")
        page.locator("input[type=text]").fill(provider + "/same")
        page.keyboard.press("Enter")
        page.wait_for_function("n => picks.length === n", arg=count)

    pick("b", 1)
    assert page.evaluate("""()=>picks[0].sessionId==="p0" && picks[0].botId==="default" &&
        picks[0].profileId==="node" && picks[0].provider==="b" && picks[0].model==="same" """)
    expect(pill).to_have_count(0)
    editor.press("Enter")
    assert not page.evaluate("calls.some(c=>c.cmd==='send_message')")
    page.evaluate("finish()")
    expect(pill).to_contain_text("b / same")
    pick("a", 2)
    expect(pill).to_contain_text("b / same")
    page.evaluate("fail()")
    expect(page.get_by_text("model rejected", exact=False)).to_be_visible()
    expect(pill).to_contain_text("b / same")
    expect(editor).to_have_value("preserve draft")
    editor.press("Enter")
    page.wait_for_function("calls.some(c=>c.cmd==='send_message')")
    assert page.evaluate("""()=>{const rows=calls.filter(c=>c.cmd==='send_message');
      const p=rows[0].payload;return rows.length===1 && p.sessionId==='p0' &&
      p.pinSessionModel && p.modelOverride==='same' && p.providerOverride==='b'}""")
    print("Gateway picker waits for acknowledgement, preserves draft and provider after refusal, sends once")


if __name__ == "__main__":
    handler = partial(Quiet, directory=str(Path(__file__).resolve().parents[1] / "dist"))
    with Server(("127.0.0.1", 0), handler) as server, sync_playwright() as pw, open_browser(pw) as browser:
        Thread(target=server.serve_forever, daemon=True).start()
        run(browser.new_page(), f"http://127.0.0.1:{server.server_port}/")
