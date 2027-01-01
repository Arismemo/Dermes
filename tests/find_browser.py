"""AC-V8-02, AC-V8-03 and AC-V8-09: find in chat and the disconnected-node card. Mock IPC, no gateway."""
from functools import partial
from threading import Thread
import json

from playwright.sync_api import expect, sync_playwright
from browser_support import ROOT, Quiet, Server, open_browser
from workspace_browser import WORKSPACE, shot

REPLY = """- list Needle one
- split **nee**dle two

```js
const answer = needleValue(42); // comment
```

nee

dle stays apart

İİİ after growing letters needle

""" + "\n\n".join(f"filler paragraph {i}" for i in range(60)) + "\n\nlast needle"
# user message, two list items, code, the line after İ, last line
TOTAL = 6

SCRIPT = "const REPLY = " + json.dumps(REPLY) + ";" + WORKSPACE + r"""
const inner = window.__TAURI_INTERNALS__.invoke;
window.copied = [];
Object.defineProperty(navigator, "clipboard", {value: {writeText: async text => { copied.push(text); }}});
window.nodes = [{id:"node",name:"Local",model:"test",baseUrl:"http://localhost:8642",transportMode:"auto"}];
window.asked = [];
window.__TAURI_INTERNALS__.invoke = async (cmd, args={}) => {
  asked.push({cmd, args});
  if (cmd==='get_bootstrap_state') return {activeProfileId:"node",profiles:[...nodes]};
  if (cmd==='check_health' && window.down) return {ok:false,latencyMs:null,activeModel:"test",error:"connection refused"};
  if (cmd==='diagnose_active_node') {
    if (!window.diagnosis) throw "probe failed";
    return window.diagnosis;
  }
  if (cmd==='load_remote_session') return {sessionId:args.sessionId,messages:[
    {id:"1",role:"user",content:"needle asked by the user"},{id:"2",role:"assistant",content:REPLY}]};
  if (cmd==='fetch_sessions_page' && args.botId==='default')
    return {status:"ok",sessions:[{id:"s1",source:"api_server",title:"Sample",updatedAtMs:9,messageCount:2}],hasMore:false,nextOffset:50};
  return inner(cmd, args);
};
window.marked = name => [...(CSS.highlights.get(name) ?? [])].map(range => range.toString());
window.shape = () => [...document.querySelectorAll("main .selectable-text")]
  .filter(el => !el.closest("[data-find-bar]"))
  .map(el => [el, ...el.querySelectorAll("*")].map(e => e.tagName + e.childNodes.length).join());
"""


class Chat:
    def __init__(self, page, flags=""):
        self.page = page
        page.add_init_script(SCRIPT + flags)
        page.goto(url)
        page.wait_for_function("asked.some(c=>c.cmd==='fetch_sessions_page') || window.down && asked.some(c=>c.cmd==='check_health')")
        self.main = page.locator("main")
        self.editor = self.main.locator("textarea")
        self.bar = page.get_by_role("search")
        self.field = self.bar.locator("input")
        self.count = self.bar.get_by_role("status")
        self.press = page.keyboard.press

    def open_thread(self):
        self.press("Meta+b")
        self.page.locator("nav[data-level=threads]").get_by_title("Sample", exact=True).click()
        expect(self.main.get_by_text("last needle")).to_be_visible()
        self.press("Meta+b")
        self.editor.focus()
        return self

    def find(self, text):
        self.press("Meta+f")
        self.field.fill(text)

    def marked(self, name="dermes-find-active"):
        return self.page.evaluate("name=>marked(name)", name)

    def cancels(self):
        return self.page.evaluate("calls.filter(c=>c.cmd==='cancel_stream').length")

    def stream(self, prompt="go"):
        """Leaves a turn running that the test feeds through emit()."""
        self.page.evaluate("window.hold=true")
        self.editor.fill(prompt)
        self.editor.press("Enter")
        self.page.wait_for_function("!!window.proceed")

    def emit(self, text):
        self.page.evaluate("delta=>emit('text_delta',{delta})", text)


# The match has to end up below the bar and above the bottom edge, unless the list is already at its top.
VISIBLE = """()=>{
  const [range] = CSS.highlights.get("dermes-find-active");
  const hit = range.getBoundingClientRect();
  const list = document.querySelector("main .overflow-y-auto");
  const box = list.getBoundingClientRect();
  return hit.height > 0 && hit.top >= box.top + (list.scrollTop ? 40 : 0) && hit.bottom <= box.bottom;
}"""


def default(page):
    chat = Chat(page)
    absent = page.locator("[data-find-bar],[data-node-diagnosis],[role=search]")
    header = chat.main.locator("header").inner_html()
    # Nothing to search on the start page
    chat.press("Meta+f")
    expect(absent).to_have_count(0)
    assert chat.main.locator("header").inner_html() == header
    chat.open_thread()
    expect(absent).to_have_count(0)
    expect(page.get_by_title("查找", exact=False)).to_have_count(0)
    assert page.evaluate("CSS.highlights.size") == 0
    chat.press("Meta+,")
    page.get_by_role("tab").nth(2).click()
    expect(page.locator("[data-profile-row]")).to_have_count(1)
    expect(absent).to_have_count(0)
    assert not page.evaluate("asked.some(c=>c.cmd==='diagnose_active_node')")


def matches(page):
    chat = Chat(page).open_thread()
    chat.editor.fill("draft")
    # Cold Prism decoration can finish after the text becomes visible. Compare
    # the fully tokenized tree before and after searching across those tokens.
    expect(chat.main.locator("[data-code-block] pre span").first).to_be_visible()
    before = page.evaluate("shape()")
    # Every render of the app rebuilds the Markdown nodes, so late start-up requests have to be over first
    page.evaluate("""()=>new Promise(settled=>{
      let timer = setTimeout(settled, 400);
      new MutationObserver((_, observer)=>{
        clearTimeout(timer);
        timer = setTimeout(()=>{ observer.disconnect(); settled(); }, 400);
      }).observe(document.querySelector("main .overflow-y-auto"), {subtree:true, childList:true});
    })""")
    page.evaluate("""()=>{
      window.list = document.querySelector("main .overflow-y-auto");
      window.box = JSON.stringify(list.getBoundingClientRect());
      window.mutations = [];
      new MutationObserver(rs => rs.forEach(r => mutations.push(r.type + " " + r.attributeName + " " + r.target.className)))
        .observe(list, {subtree:true, childList:true, characterData:true, attributes:true});
    }""")
    chat.press("Meta+f")
    expect(chat.field).to_be_focused()
    assert page.evaluate("JSON.stringify(list.getBoundingClientRect()) === box"), "the bar moved the messages"
    bar, stage = chat.bar.bounding_box(), chat.main.bounding_box()
    assert stage["x"] + stage["width"] - bar["x"] - bar["width"] == 16 and bar["y"] < 60, bar

    chat.field.fill("needle")
    expect(chat.count).to_have_text(f"1/{TOTAL}")
    assert chat.marked("dermes-find") == ["needle", "Needle"] + ["needle"] * 4
    page.wait_for_function(VISIBLE)
    shot(page, "find-bar")
    for key, k in [("Enter", 2), ("Enter", 3), ("Shift+Enter", 2), ("Meta+g", 3), ("Meta+g", 4),
                   ("Meta+Shift+g", 3), ("Shift+Enter", 2), ("Shift+Enter", 1), ("Shift+Enter", TOTAL), ("Enter", 1)]:
        chat.press(key)
        expect(chat.count).to_have_text(f"{k}/{TOTAL}")
        page.wait_for_function(VISIBLE)
    chat.bar.get_by_title("下一处", exact=False).click()
    expect(chat.count).to_have_text(f"2/{TOTAL}")
    expect(chat.field).to_be_focused()

    # Prism splits this line into one text node per token
    code = "answer = needleValue(42)"
    chat.field.fill(code.upper())
    expect(chat.count).to_have_text("1/1")
    assert chat.marked() == [code]
    assert page.evaluate("[...CSS.highlights.get('dermes-find-active')].every(r=>r.startContainer!==r.endContainer)")
    # İ takes two characters in lower case. The offsets behind it must not move
    chat.field.fill("letters NEEDLE")
    expect(chat.count).to_have_text("1/1")
    assert chat.marked() == ["letters needle"]
    # Neither the label and copy button of a code block nor two paragraphs count as one text
    for nothing in ["复制", "needle stays", "missing"]:
        chat.field.fill(nothing)
        expect(chat.count).to_have_text("0/0")
        assert page.evaluate("CSS.highlights.size") == 0
    expect(chat.bar.get_by_title("下一处", exact=False)).to_be_disabled()

    chat.field.fill("needle")
    chat.press("Meta+f")
    assert page.evaluate("getSelection().toString()") == "needle", "⌘F again selects the query"
    assert page.evaluate("shape()") == before
    assert page.evaluate("mutations") == [], page.evaluate("mutations")
    # Closing gives the focus and the caret back
    chat.press("Escape")
    expect(chat.bar).to_have_count(0)
    expect(chat.editor).to_be_focused()
    assert page.evaluate("CSS.highlights.size") == 0
    page.keyboard.type("!")
    expect(chat.editor).to_have_value("draft!")
    # The native menu item sends this event
    page.evaluate("dispatchEvent(new KeyboardEvent('keydown',{key:'F',metaKey:true}))")
    expect(chat.field).to_be_focused()
    page.set_viewport_size({"width": 620, "height": 740})
    assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
    chat.bar.get_by_title("关闭查找", exact=False).click()
    expect(chat.editor).to_be_focused()


def layers(page):
    """Whatever lies on top of the bar takes Esc before it does."""
    chat = Chat(page).open_thread()
    chat.find("needle")
    chat.press("Meta+k")
    expect(page.locator("input[type=text]")).to_have_count(2)
    chat.press("Escape")
    expect(page.locator("input[type=text]")).to_have_count(1)
    expect(chat.bar).to_have_count(1)
    chat.press("Meta+,")
    expect(page.get_by_role("dialog")).to_be_visible()
    chat.press("Meta+f")
    chat.press("Escape")
    expect(page.get_by_role("dialog")).to_have_count(0)
    expect(chat.count).to_have_text(f"1/{TOTAL}")
    # Leaving for an empty chat closes the bar
    chat.press("Meta+n")
    expect(chat.main.locator("h1")).to_be_visible()
    expect(chat.bar).to_have_count(0)


def streaming(page):
    chat = Chat(page).open_thread()
    chat.stream()
    chat.emit("first needle\n\n")
    chat.editor.fill("needle note")
    chat.editor.press("Enter")
    expect(page.locator("[data-addition]")).to_contain_text("追加指令已接收")
    chat.emit("after the note")
    expect(chat.main).to_contain_text("after the note")
    before = page.evaluate("shape()")
    chat.find("needle")
    # The nested bubble counts once
    total = TOTAL + 2
    expect(chat.count).to_have_text(f"1/{total}")
    assert page.evaluate("shape()") == before
    page.wait_for_function(VISIBLE)
    chat.press("Enter")
    chat.press("Enter")
    expect(chat.count).to_have_text(f"3/{total}")
    # New text arrives in every frame and the last match is split between two deltas
    page.evaluate("""async ()=>{
      for (let i=0;i<40;i++) {
        emit('text_delta',{delta:' word'+i+(i%10===0 ? ' nee' : '')});
        if (i%10===0) emit('text_delta',{delta:'dle'});
        await new Promise(requestAnimationFrame);
      }
    }""")
    total += 4
    expect(chat.count).to_have_text(f"3/{total}")
    # Every painted frame has the highlights in place, not the one after it
    assert page.evaluate("""async total => {
      let intact = true;
      for (let i=0;i<20;i++) {
        emit('text_delta',{delta:' more'+i});
        await new Promise(requestAnimationFrame);
        await new Promise(r=>setTimeout(r));
        const all = marked('dermes-find');
        intact &&= all.length===total && all.every(t=>t.toLowerCase()==='needle');
      }
      return intact;
    }""", total)
    assert page.evaluate(VISIBLE), "new text pulled the view away from the match"
    chat.press("Shift+Enter")
    chat.press("Shift+Enter")
    chat.press("Shift+Enter")
    expect(chat.count).to_have_text(f"{total}/{total}")
    chat.emit("\n\n```js\nconst needle = 1\n```\n")
    expect(chat.count).to_have_text(f"{total}/{total + 1}")

    # AC-V8-03. The composer swallows Esc for its @ list, the bar still comes first
    chat.editor.fill("@cod")
    expect(chat.main.get_by_text("代码实现")).to_be_visible()
    page.keyboard.down("Escape")
    expect(chat.bar).to_have_count(0)
    page.keyboard.down("Escape")  # key repeat of the same press
    page.keyboard.up("Escape")
    assert chat.cancels() == 0
    expect(chat.editor).to_be_focused()
    chat.editor.fill("")
    chat.press("Meta+f")
    chat.press("Escape")
    expect(chat.bar).to_have_count(0)
    assert chat.cancels() == 0
    chat.press("Escape")
    page.wait_for_function("calls.filter(c=>c.cmd==='cancel_stream').length===1")


def typing(page):
    """Input methods, and letters that double as approval shortcuts."""
    chat = Chat(page).open_thread()
    chat.press("Meta+f")
    cdp = page.context.new_cdp_session(page)
    cdp.send("Input.imeSetComposition", {"text": "nee", "selectionStart": 3, "selectionEnd": 3})
    expect(chat.field).to_have_value("nee")
    expect(chat.count).to_have_text("")
    for key in ["Enter", "Escape"]:
        chat.field.evaluate("""(el,key)=>el.dispatchEvent(new KeyboardEvent('keydown',
          {key,keyCode:229,isComposing:true,bubbles:true,cancelable:true}))""", key)
    expect(chat.bar).to_have_count(1)
    expect(chat.count).to_have_text("")
    cdp.send("Input.insertText", {"text": "needle"})
    expect(chat.field).to_have_value("needle")
    expect(chat.count).to_have_text(f"1/{TOTAL}")
    chat.press("Escape")

    chat.stream()
    page.evaluate("""emit('approval_requested',{runId:'r',approvalId:'a1',choices:['once','deny'],
      toolName:'terminal',commandPreview:'mock command',detail:''})""")
    expect(chat.main.get_by_text("mock command")).to_be_visible()
    chat.press("Meta+f")
    chat.press("y")
    expect(chat.field).to_have_value("y")
    assert not page.evaluate("asked.some(c=>c.cmd==='respond_approval')")


def fallback(page):
    """Without the Highlight API the match is selected, and typing still goes into the field."""
    chat = Chat(page, "delete window.Highlight;").open_thread()
    selected = "getSelection().toString()"
    chat.press("Meta+f")
    page.keyboard.type("needle", delay=20)
    expect(chat.field).to_have_value("needle")
    expect(chat.count).to_have_text(f"1/{TOTAL}")
    assert page.evaluate(selected) == "needle"
    chat.press("Enter")
    expect(chat.count).to_have_text(f"2/{TOTAL}")
    assert page.evaluate(selected) == "Needle"
    expect(chat.field).to_be_focused()
    page.keyboard.type("Va", delay=20)
    expect(chat.field).to_have_value("needleVa")
    expect(chat.count).to_have_text("1/1")
    chat.press("Backspace")
    expect(chat.field).to_have_value("needleV")
    chat.press("Escape")
    expect(chat.editor).to_be_focused()
    assert page.evaluate(selected) == ""


def diagnosis(page):
    chat = Chat(page, """window.down = true;
      window.diagnosis = {kind:"local_gateway_stopped",command:"hermes gateway"};""")
    pill = chat.main.get_by_text("未连接 Hermes · 点击排查")
    dialog = page.get_by_role("dialog")
    card = dialog.locator("[data-node-diagnosis]")
    expect(pill).to_be_visible()
    assert not page.evaluate("asked.some(c=>c.cmd==='diagnose_active_node')"), "no probing before the user asks"
    pill.click()
    expect(dialog.get_by_role("tab").nth(2)).to_have_attribute("aria-selected", "true")
    expect(card).to_have_attribute("data-node-diagnosis", "local_gateway_stopped")
    expect(card).to_contain_text("本机网关没有运行")
    assert card.bounding_box()["y"] < dialog.locator("[data-profile-row]").bounding_box()["y"]
    card.get_by_role("button", name="复制命令").click()
    expect(card.get_by_role("button", name="已复制")).to_be_visible()
    assert page.evaluate("copied") == ["hermes gateway"]
    assert page.evaluate("asked.find(c=>c.cmd==='diagnose_active_node').args") == {"profileId": "node"}
    shot(page, "diagnosis")

    # It covers the active node only
    dialog.get_by_text("新增节点").click()
    expect(card).to_have_count(0)
    chat.press("Escape")
    expect(card).to_have_count(1)
    refresh = dialog.get_by_title("刷新节点健康度")
    for kind in ["placeholder_api_key", "local_cli_missing", "ssh_tunnel_failed", "auth_rejected", "unknown"]:
        page.evaluate("kind=>{window.diagnosis={kind}}", kind)
        refresh.click()
        expect(card).to_have_attribute("data-node-diagnosis", kind)
        expect(card.locator("h3")).not_to_be_empty()
        expect(card.get_by_role("button")).to_have_count(0)
    expect(card).to_contain_text("connection refused")
    page.evaluate("window.diagnosis={kind:'auth_rejected'}")
    refresh.click()
    expect(card).to_have_attribute("data-node-diagnosis", "auth_rejected")
    page.evaluate("window.diagnosis=null")
    refresh.click()
    expect(card).to_have_attribute("data-node-diagnosis", "unknown")

    page.evaluate("window.down=false")
    refresh.click()
    expect(card).to_have_count(0)
    chat.press("Escape")
    expect(dialog).to_have_count(0)
    expect(pill).to_have_count(0)
    chat.press("Meta+,")
    expect(dialog.get_by_role("tab").first).to_have_attribute("aria-selected", "true")


def switcher(page):
    chat = Chat(page, 'nodes.push({id:"two",name:"Second",model:"test",baseUrl:"http://localhost:1"});')
    chat.main.get_by_title("切换节点 (⌘K)").click()
    expect(page.get_by_placeholder("搜索命令", exact=False)).to_be_visible()
    expect(page.locator("body > dialog[data-command-palette][open]")).to_be_visible()
    expect(page.get_by_role("dialog", name="偏好设置")).to_have_count(0)


if __name__ == "__main__":
    with Server(("127.0.0.1", 0), partial(Quiet, directory=str(ROOT / "dist"))) as server, \
            sync_playwright() as pw, open_browser(pw) as browser:
        url = f"http://127.0.0.1:{server.server_port}/"
        Thread(target=server.serve_forever, daemon=True).start()
        failures = []
        for case in (default, matches, layers, streaming, typing, fallback, diagnosis, switcher):
            page = browser.new_page(viewport={"width": 1200, "height": 800}, reduced_motion="reduce")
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
                shot(page, "find-failure-" + case.__name__)
            finally:
                page.close()
        if failures:
            raise ExceptionGroup("Find failures", failures)
