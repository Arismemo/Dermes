"""Production UI with isolated IPC. Provider operations run the real SSH helper in a temp home."""
from functools import partial
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
import json
import os
import subprocess
import sys

import yaml
from playwright.sync_api import sync_playwright, expect
from browser_support import Quiet, Server, open_browser, ROOT
from session_browser import MOCK


STUDIO = MOCK + r"""
const fallback = window.__TAURI_INTERNALS__.invoke;
window.revisions=0;
let client=[], reasoning=[];
window.__TAURI_INTERNALS__.invoke = async(cmd,args={})=>{
  const {botId,edit}=args;
  if(cmd==="fetch_bots_workspace") return {bots:[{id:"default",name:"Hermes",isDefault:true},
    ...(!window.dayZero?[{id:"coder",name:"Coder"}]:[])],isLocalGateway:true,multiplexEnabled:true};
  if(cmd==="fetch_sessions_page") return {status:"ok",sessions:[],hasMore:false,nextOffset:0};
  if(cmd==="get_bot_soul") return "fixture";
  if(cmd==="fetch_workspace_catalog"){revisions++;return {models:[],skills:[],remoteSessions:[]};}
  if(cmd==="upsert_client_custom_models"){client=args.models;return;}
  if(cmd==="fetch_providers_workspace" && window.httpOnly)
    return {capability:"http_client_only",clientCustomModels:client,botId,builtins:[],customProviders:[]};
  if(["fetch_providers_workspace","update_provider","probe_provider_endpoint"].includes(cmd)){
    const action=edit?.action??"list";
    const res=await window.remote({bot:botId,action,edit});
    if(res.error) throw res.error;
    if(action==="upsert_custom") reasoning=[...reasoning.filter(id=>!edit.models.some(m=>m.id===id)),
      ...edit.models.filter(m=>m.supportsReasoning).map(m=>m.id)];
    if(action==="list") for(const p of res.result.customProviders) for(const m of p.models)
      m.supportsReasoning=reasoning.includes(m.id);
    return res.result;
  }
  return fallback(cmd,args);
};
"""


class Handler(Quiet):
    def do_GET(self):
        if self.path != "/v1/models":
            return super().do_GET()
        if self.headers.get("Authorization") != "Bearer fake-private":
            self.send_error(401)
            return
        self.send_response(200)
        self.end_headers()
        self.wfile.write(json.dumps({"data": [{"id": f"m{i:03}"} for i in range(120)]}).encode())


def run(browser, url, root):
    page = browser.new_page(viewport={"width": 1020, "height": 720})
    page.set_default_timeout(5000)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.add_init_script(STUDIO)
    coder = root / "profiles/coder"
    coder.mkdir(parents=True)
    (coder / "config.yaml").write_text("skills: {}\n")
    (root / ".env").write_text("# keep\n\nAPI_SERVER_KEY=other\n")
    config = root / "config.yaml"
    config.write_text(f"""custom_providers:
- name: old-proxy
  key_env: HERMES_CUSTOM_OLD_API_KEY
  base_url: {url}/v1
  model: legacy
  extra_headers: {{mode: test}}
  capabilities: {{openai_native_compaction: true}}
""")

    def remote(data):
        data["builtins"] = [dict(id="openrouter", name="OpenRouter", optionalKey=False, keyEnv="OPENROUTER_API_KEY")]
        reply = subprocess.run([sys.executable, "-I", "-B", str(ROOT / "src-tauri/src/providers/ssh.py")],
                               env=dict(os.environ, HERMES_HOME=str(root), HOME=str(root)), input=json.dumps(data),
                               text=True, capture_output=True, check=True)
        assert "fake-private" not in reply.stdout and not reply.stderr
        return json.loads(reply.stdout)

    page.expose_function("remote", remote)
    page.goto(url)
    studio = page.locator("dialog[data-provider-studio]")
    text = page.locator("main textarea")
    press = page.keyboard.press
    entry = page.locator("[data-provider-entry]")
    add = studio.locator("[data-add-provider]")
    password = studio.locator("input[type=password]")
    manual = studio.get_by_label("手动添加模型 ID")
    save = studio.locator("[data-save-provider]")
    scope = studio.get_by_label("作用域")
    rows = studio.locator("[data-model-id]")

    def append(mid):
        manual.fill(mid)
        manual.press("Enter")

    def shot(name):
        if os.getenv("DERMES_SCREENSHOTS"):
            page.screenshot(path=str(Path(os.environ["DERMES_SCREENSHOTS"]) / f"providers-{name}.png"), animations="disabled")

    expect(text).to_have_attribute("placeholder", "发消息给 Hermes...")
    press("Meta+m")
    expect(entry).to_contain_text("配置第一个")
    entry.click()
    add.wait_for()
    expect(text).to_have_count(1)
    assert studio.evaluate("e=>e.parentElement===document.body")
    studio.evaluate("e=>Promise.all(e.getAnimations().map(a=>a.finished))")
    box = studio.bounding_box()
    shot("list")
    studio.locator("[data-builtin] button").click()
    password.fill("fake-private")
    studio.get_by_text("保存", exact=True).click()
    add.wait_for()
    dot = root / ".env"
    assert dot.stat().st_mode & 0o777 == 0o600 and dot.read_text().startswith("# keep\n\nAPI_SERVER_KEY=other\n")
    assert "fake-private" not in studio.inner_text()
    add.click()
    studio.locator("[data-preset=responses]").click()
    studio.get_by_label("接口地址").fill(url + "/v1/responses")
    password.fill("fake-private")
    expect(studio.get_by_label("接口地址")).to_have_value(url + "/v1")
    studio.locator("[data-probe]").click()
    expect(rows).to_have_count(120)
    expect(studio.get_by_text("已选 5 / 120")).to_be_visible()
    studio.get_by_text("清空", exact=True).click()
    search = studio.get_by_label("搜索模型")
    for mid in ["m052", "m116"]:
        search.fill(mid)
        expect(rows).to_have_count(1)
        rows.get_by_role("checkbox").check()
    append("private-id")
    selected = studio.locator('[data-model-id="m052"]')
    selected.get_by_label("上下文长度").fill("8192")
    selected.get_by_label("支持思考强度").check()
    expect(selected).to_contain_text("64,000")
    assert studio.bounding_box() == box
    shot("shortlist")
    revision = page.evaluate("revisions")
    save.click()
    add.wait_for()
    page.wait_for_function("n=>revisions>n", arg=revision)
    row = yaml.safe_load(config.read_text())["providers"]["responses-gw"]
    assert list(row["models"]) == ["m052", "m116", "private-id"] and not row["discover_models"]
    assert row["base_url"] == url + "/v1" and row["api_mode"] == "codex_responses"
    assert row["key_env"] == "PROVIDER_RESPONSES_GW_API_KEY" and "fake-private" not in config.read_text()
    studio.locator('[data-provider="responses-gw"] button').first.click()
    expect(password).to_have_value("")
    studio.locator("[data-probe]").click()
    expect(rows).to_have_count(121)
    expect(studio.get_by_text("已选 3 / 121")).to_be_visible()
    press("Escape")
    add.wait_for()
    studio.locator('[data-provider="old-proxy"] button').first.click()
    append("new-model")
    studio.locator('[data-model-id="new-model"] button').click()
    save.click()
    add.wait_for()
    upgraded = yaml.safe_load(config.read_text())
    old = upgraded["providers"]["old-proxy"]
    assert "custom_providers" not in upgraded and old["model"] == "new-model"
    assert old["key_env"] == "HERMES_CUSTOM_OLD_API_KEY" and old["capabilities"]["openai_native_compaction"]
    assert old["extra_headers"] == {"mode": "test"}
    studio.locator('[data-provider="old-proxy"] button').last.click()
    press("Escape")
    add.wait_for()
    press("Escape")
    expect(studio).to_have_count(0)
    press("Meta+m")
    expect(entry).to_contain_text("/providers")
    page.locator("input[type=text]").fill("responses-gw/")
    expect(page.locator("[data-model]")).to_have_count(3)
    page.locator("input[type=text]").fill("m052")
    for label in ("低", "中", "高"):
        press("Alt+ArrowRight")
        expect(page.locator("[data-model] button[aria-pressed=true]")).to_have_text(label)
    press("Escape")
    press("Meta+i")
    expect(page.get_by_role("tab")).to_have_count(4)
    page.locator('[data-identity="coder"]').click()
    entry.click()
    add.wait_for()
    expect(scope).to_have_value("coder")
    before = dot.read_bytes(), config.read_bytes()
    add.click()
    studio.locator("[data-preset=ollama]").click()
    password.fill("fake-private")
    append("isolated")
    save.click()
    add.wait_for()
    assert "isolated" in (coder / "config.yaml").read_text() and (coder / ".env").is_file()
    assert before == (dot.read_bytes(), config.read_bytes())
    scope.select_option("default")
    studio.locator('[data-provider="responses-gw"]').wait_for()
    press("Escape")
    press("Meta+,")
    expect(page.get_by_role("tab")).to_have_count(3)
    page.get_by_role("tab").nth(2).click()
    entry.click()
    add.wait_for()
    press("Escape")
    text.fill("/prov")
    page.locator('[data-slash-command="/providers"]').wait_for()
    text.fill("/provider")
    text.press("Enter")
    add.wait_for()
    press("Escape")
    press("Meta+k")
    page.locator("input[type=text]").fill("添加模型")
    press("Enter")
    add.wait_for()
    press("Escape")
    page.evaluate("window.httpOnly=true")
    text.fill("/providers")
    text.press("Enter")
    manual.wait_for()
    expect(password).to_have_count(0)
    expect(studio).not_to_contain_text(".env")
    append("client-id")
    studio.get_by_label("支持思考强度").check()
    save.click()
    studio.get_by_role("status").wait_for()
    press("Escape")
    press("Meta+m")
    expect(page.locator("[data-model]")).to_contain_text("client-id")
    entry.click()
    rows.get_by_label("删除").click()
    save.click()
    studio.get_by_role("status").wait_for()
    press("Escape")
    press("Meta+m")
    expect(page.locator("[data-model]")).to_have_count(0)
    press("Escape")
    page.evaluate("window.hold=true;window.httpOnly=false")
    text.fill("fixture")
    text.press("Enter")
    page.wait_for_function("window.proceed !== undefined")
    press("Meta+m")
    entry.click()
    add.click()
    press("Escape")
    add.wait_for()
    press("Escape")
    expect(studio).to_have_count(0)
    assert page.evaluate("!calls.some(c=>c.cmd==='cancel_stream')")
    page.evaluate("window.proceed()")
    assert not errors, errors
    print("Provider UI, scoped SSH persistence, model shortlist, client registry, shortcuts and live Esc passed")


if __name__ == "__main__":
    with TemporaryDirectory() as tmp, Server(("127.0.0.1", 0), partial(Handler, directory=str(ROOT / "dist"))) as server, \
            sync_playwright() as pw, open_browser(pw) as browser:
        Thread(target=server.serve_forever, daemon=True).start()
        run(browser, f"http://127.0.0.1:{server.server_port}", Path(tmp).resolve())
