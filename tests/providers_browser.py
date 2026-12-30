"""Doc 31 unified two-column SettingsModal & ProvidersPane acceptance (AC-US01 through AC-US12) with real SSH helper."""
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
window.revisions = 0;
window.botsFetches = 0;
window.dayZero = true;
let client = [], reasoning = [];
window.__TAURI_INTERNALS__.invoke = async (cmd, args = {}) => {
  const { botId, edit } = args;
  if (cmd === "get_bootstrap_state" && window.dayZero) {
    return { activeProfileId: "node", profiles: [{ id: "node", name: "Mock" }] };
  }
  if (cmd === "fetch_bots_workspace") {
    window.botsFetches++;
    return {
      bots: [
        { id: "default", name: "Hermes", isDefault: true },
        ...(!window.dayZero ? [{ id: "coder", name: "Coder" }] : []),
      ],
      isLocalGateway: true,
      multiplexEnabled: true,
    };
  }
  if (cmd === "fetch_sessions_page") return { status: "ok", sessions: [], hasMore: false, nextOffset: 0 };
  if (cmd === "get_bot_soul") return "fixture";
  if (cmd === "fetch_workspace_catalog") { revisions++; return { models: [], skills: [], remoteSessions: [] }; }
  if (cmd === "upsert_client_custom_models") { client = args.models; return; }
  if (cmd === "fetch_providers_workspace" && window.httpOnly) {
    return { capability: "http_client_only", clientCustomModels: client, botId, builtins: [], customProviders: [] };
  }
  if (["fetch_providers_workspace", "update_provider", "probe_provider_endpoint"].includes(cmd)) {
    const action = edit?.action ?? "list";
    const res = await window.remote({ bot: botId, action, edit });
    if (res.error) throw res.error;
    if (action === "upsert_custom") {
      reasoning = [
        ...reasoning.filter(id => !edit.models.some(m => m.id === id)),
        ...edit.models.filter(m => m.supportsReasoning).map(m => m.id),
      ];
    }
    if (action === "list") {
      for (const p of res.result.customProviders) {
        for (const m of p.models) m.supportsReasoning = reasoning.includes(m.id);
      }
    }
    return res.result;
  }
  return fallback(cmd, args);
};
"""

BUILTINS = [
    dict(id="openrouter", name="OpenRouter", optionalKey=False, keyEnv="OPENROUTER_API_KEY"),
    dict(id="anthropic", name="Anthropic", optionalKey=False, keyEnv="ANTHROPIC_API_KEY"),
    dict(id="openai", name="OpenAI", optionalKey=False, keyEnv="OPENAI_API_KEY"),
    dict(id="deepseek", name="DeepSeek", optionalKey=False, keyEnv="DEEPSEEK_API_KEY"),
    dict(id="zai", name="Z.ai / GLM", optionalKey=False, keyEnv="GLM_API_KEY"),
    dict(id="lmstudio", name="LM Studio (Local)", optionalKey=True, keyEnv="LMSTUDIO_API_KEY"),
]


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
    page = browser.new_page(viewport={"width": 1080, "height": 760}, reduced_motion="reduce")
    page.set_default_timeout(5000)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.add_init_script(STUDIO)

    coder = root / "profiles/coder"
    coder.mkdir(parents=True)
    (coder / "config.yaml").write_text("skills: {}\n")
    dot = root / ".env"
    dot.write_text("# keep\n\nAPI_SERVER_KEY=other\n")
    config = root / "config.yaml"
    config.write_text("terminal: {keep: true}\n")

    def remote(data):
        data["builtins"] = BUILTINS
        reply = subprocess.run(
            [sys.executable, "-I", "-B", str(ROOT / "src-tauri/src/providers/ssh.py")],
            env=dict(os.environ, HERMES_HOME=str(root), HOME=str(root)),
            input=json.dumps(data),
            text=True,
            capture_output=True,
            check=True,
        )
        for secret in ("fake-initial", "fake-private"):
            assert secret not in reply.stdout
        assert not reply.stderr
        return json.loads(reply.stdout)

    page.expose_function("remote", remote)
    page.goto(url)

    settings = page.locator("dialog[data-settings-modal]")
    pane = settings.locator("[data-providers-pane]")
    open_dialogs = page.locator("dialog[open]")
    text = page.locator("main textarea")
    press = page.keyboard.press
    entry = page.locator("[data-provider-entry]")
    add = pane.locator("[data-add-provider]")
    password = pane.locator("input[type=password]")
    manual = pane.get_by_label("手动输入模型 ID")
    save = pane.locator("[data-save-provider]")
    scope = pane.get_by_label("作用域")
    rows = pane.locator("[data-model-id]")
    enabled_cards = pane.locator("[data-enabled-card]")
    count_badge = settings.locator("[data-providers-count-badge]")

    def shot(name):
        if os.getenv("DERMES_SCREENSHOTS"):
            page.screenshot(
                path=str(Path(os.environ["DERMES_SCREENSHOTS"]) / f"providers-{name}.png"),
                animations="disabled",
            )

    def settle():
        settings.evaluate("e => Promise.all(e.getAnimations().map(a => a.finished))")

    # ── AC-US01 & AC-US02 & AC-US03 (Day-0 stage zero, single unified SettingsModal from ⌘M, 780px 2-column geometry) ──
    expect(text).to_have_attribute("placeholder", "发消息给 Hermes...")
    expect(text).to_have_count(1)
    expect(page.locator("nav,main header button:visible")).to_have_count(0)
    expect(page.locator("dialog[data-provider-studio]")).to_have_count(0)

    press("Meta+m")
    expect(open_dialogs).to_have_count(1)
    expect(entry).to_contain_text("配置第一个")
    entry.click()

    pane.locator("[data-day0-empty]").wait_for()
    expect(open_dialogs).to_have_count(1)
    expect(page.locator("dialog[data-provider-studio]")).to_have_count(0)
    expect(text).to_have_count(1)
    # SettingsModal stays outside <main>, locking 4 tabs in strict order with nth(3) active
    assert settings.evaluate("e => !e.closest('main')")
    tabs = settings.get_by_role("tab")
    expect(tabs).to_have_count(4)
    expect(tabs.nth(0)).to_contain_text("通用")
    expect(tabs.nth(1)).to_contain_text("对话与通知")
    expect(tabs.nth(2)).to_contain_text("连接节点")
    expect(tabs.nth(3)).to_contain_text("渠道与模型")
    expect(tabs.nth(3)).to_have_attribute("aria-selected", "true")
    expect(count_badge).to_have_count(0)

    # Single-agent workspace hides scope selector
    expect(scope).to_have_count(0)
    expect(pane.locator('[data-return-origin="compute"]')).to_have_text("← 返回算力透镜")
    # Breadcrumb returns cleanly to ⌘M compute lens without stacking dialogs
    pane.locator('[data-return-origin="compute"]').click()
    expect(settings).to_have_count(0)
    expect(page.locator("dialog[data-command-palette][open]")).to_have_count(1)
    expect(open_dialogs).to_have_count(1)
    entry.click()
    pane.locator("[data-day0-empty]").wait_for()
    settle()
    box = settings.bounding_box()
    assert box["width"] == 780 and box["height"] == 580, box
    shot("stage-4a-day0")

    # ── AC-US04 & AC-US06 (Day-0 quick card -> 4A enabled-first overview, inline key update, 0600 .env & zero echo) ──
    pane.locator('[data-day0-builtin="openrouter"]').click()
    password.fill("fake-initial")
    pane.locator('[data-enable-builtin="openrouter"]').click()
    expect(enabled_cards).to_have_count(1)
    expect(pane.locator('[data-enabled-card="openrouter"]')).to_be_visible()
    expect(count_badge).to_have_text("1")
    for unconfigured in ("Anthropic", "OpenAI", "DeepSeek", "Z.ai / GLM"):
        expect(pane).not_to_contain_text(unconfigured)
    assert dot.stat().st_mode & 0o777 == 0o600 and dot.read_text().startswith("# keep\n\nAPI_SERVER_KEY=other\n")
    assert "fake-initial" not in settings.inner_text()

    # Inline key update inside 4A card without page jump or modal resize
    pane.locator('[data-edit-builtin-key="openrouter"]').click()
    expect(pane).to_have_attribute("data-stage", "overview")
    password.fill("fake-private")
    pane.get_by_role("button", name="保存", exact=True).click()
    expect(pane.locator('[data-inline-key-form="openrouter"]')).to_have_count(0)
    assert "OPENROUTER_API_KEY=fake-private" in dot.read_text()
    assert "fake-private" not in settings.inner_text()
    assert settings.bounding_box() == box

    # ── AC-US04 (4B catalog pushed inside right canvas while left rail stays steady) ──
    add.click()
    expect(pane).to_have_attribute("data-stage", "catalog")
    expect(settings.locator("[data-settings-rail]")).to_be_visible()
    assert settings.bounding_box() == box
    shot("stage-4b-catalog")
    expect(pane.locator('[data-builtin="openrouter"]')).to_have_count(0)
    pane.get_by_label("搜索内置渠道").fill("deep")
    expect(pane.locator("[data-builtin]")).to_have_count(1)
    pane.locator('[data-toggle-builtin="deepseek"]').click()
    password.fill("fake-private")
    pane.locator('[data-enable-builtin="deepseek"]').click()
    # Automatically returns to 4A with 2 enabled cards and badge = 2
    expect(pane).to_have_attribute("data-stage", "overview")
    expect(enabled_cards).to_have_count(2)
    expect(count_badge).to_have_text("2")
    expect(pane.locator('[data-enabled-card="deepseek"]')).to_be_visible()
    assert settings.bounding_box() == box

    # ── AC-US06 ~ AC-US09 (4C two-phase form, collapsed advanced options, probe latency & top-sorted shortlist) ──
    add.click()
    pane.locator("[data-catalog-gateway]").click()
    expect(pane).to_have_attribute("data-stage", "custom")
    assert settings.bounding_box() == box
    expect(pane.locator("[data-model-guide]")).to_be_visible()
    expect(pane.locator("[data-model-shortlist]")).to_have_count(0)
    expect(pane.locator("[data-advanced-toggle]")).to_have_attribute("aria-expanded", "false")
    expect(pane.locator("[data-advanced-panel]")).to_have_count(0)
    expect(pane.get_by_label("渠道代号 (Slug)")).to_have_count(0)
    expect(pane.get_by_label("默认上下文窗口")).to_have_count(0)
    shot("stage-4c-phase1")

    pane.locator('[data-preset="responses"]').click()
    expect(pane.locator('[data-api-mode="codex_responses"]')).to_have_attribute("aria-pressed", "true")
    pane.get_by_label("接口地址 (Base URL)").fill(url + "/v1/responses")
    password.fill("fake-private")
    expect(pane.get_by_label("接口地址 (Base URL)")).to_have_value(url + "/v1")
    expect(pane).to_contain_text(url + "/v1/responses")

    pane.locator("[data-probe]").click()
    expect(pane.locator("[data-model-shortlist]")).to_be_visible()
    expect(rows).to_have_count(120)
    expect(pane.locator("[data-probe-status]")).to_contain_text("✓ 探测成功 ·")
    expect(pane.locator("[data-probe-status]")).to_contain_text("ms")
    assert settings.bounding_box() == box

    pane.locator("[data-clear-models]").click()
    search = pane.get_by_label("搜索模型 ID…")
    for mid in ["m052", "m116"]:
        search.fill(mid)
        expect(rows).to_have_count(1)
        rows.get_by_role("checkbox").check()
    search.fill("")
    pane.locator("[data-toggle-manual]").click()
    manual.fill("private-id")
    manual.press("Enter")

    pane.locator('[data-model-id="m052"] [data-reasoning-toggle]').click()
    expect(pane.locator('[data-model-id="m052"] [data-reasoning-toggle]')).to_have_attribute("aria-pressed", "true")
    pane.locator('[data-model-id="m116"] [data-prefer-model]').click()

    # Expand Advanced Options and verify slug preview + 64K non-blocking amber warning
    pane.locator("[data-advanced-toggle]").click()
    expect(pane.locator("[data-advanced-toggle]")).to_have_attribute("aria-expanded", "true")
    expect(pane.locator("[data-advanced-panel]")).to_contain_text("PROVIDER_RESPONSES_GW_API_KEY")
    pane.get_by_label("默认上下文窗口").fill("8192")
    expect(pane.locator("[data-context-warning]")).to_contain_text("64,000")
    assert settings.bounding_box() == box
    shot("stage-4c-phase2")

    revision = page.evaluate("revisions")
    save.click()
    expect(pane).to_have_attribute("data-stage", "overview")
    expect(enabled_cards).to_have_count(3)
    expect(count_badge).to_have_text("3")
    shot("stage-4a-enabled")
    page.wait_for_function("n => revisions > n", arg=revision)

    saved_cfg = yaml.safe_load(config.read_text())
    gw = saved_cfg["providers"]["responses-gw"]
    assert set(gw["models"]) == {"m116", "m052", "private-id"} and not gw["discover_models"]
    assert gw["model"] == "m116" and gw["models"]["m052"]["context_length"] == 8192
    assert gw["base_url"] == url + "/v1" and gw["api_mode"] == "codex_responses"
    assert gw["key_env"] == "PROVIDER_RESPONSES_GW_API_KEY" and "fake-private" not in config.read_text()

    # Re-open 4C for editing: empty password hydration probe (AC-US07) & selected/primary pinned at top (AC-US08)
    pane.locator('[data-edit-custom="responses-gw"]').click()
    expect(password).to_have_value("")
    pane.locator("[data-probe]").click()
    expect(rows).to_have_count(121)
    expect(pane.locator("[data-probe-status]")).to_contain_text("ms")
    top_ids = [rows.nth(i).get_attribute("data-model-id") for i in range(4)]
    assert top_ids == ["m116", "m052", "private-id", "m000"], top_ids
    # Layered Esc: 4C -> 4A -> close SettingsModal (origin === "compute")
    press("Escape")
    expect(pane).to_have_attribute("data-stage", "overview")
    expect(settings).to_be_visible()
    press("Escape")
    expect(settings).to_have_count(0)
    expect(open_dialogs).to_have_count(0)

    # ── AC-US08 & AC-US10 (⌘M shortlist & reasoning effort levels) ──
    press("Meta+m")
    expect(entry).to_contain_text("/providers")
    page.locator("input[type=text]").fill("responses-gw/")
    expect(page.locator("[data-model]")).to_have_count(3)
    page.locator("input[type=text]").fill("m052")
    for label in ("低", "中", "高"):
        press("Alt+ArrowRight")
        expect(page.locator("[data-model] button[aria-pressed=true]")).to_have_text(label)
    press("Escape")

    # ── AC-US09 (Legacy custom_providers upgrade + dedicated key cleanup on delete) ──
    config.write_text(
        config.read_text()
        + f"""custom_providers:
- name: old-proxy
  key_env: HERMES_CUSTOM_OLD_API_KEY
  base_url: {url}/v1
  model: legacy
  extra_headers: {{mode: test}}
  capabilities: {{openai_native_compaction: true}}
"""
    )
    page.evaluate("window.dayZero = false")
    before_fetches = page.evaluate("window.botsFetches")
    page.evaluate("window.dispatchEvent(new Event('focus'))")
    page.wait_for_function("n => window.botsFetches > n", arg=before_fetches)

    text.fill("/providers")
    text.press("Enter")
    pane.locator('[data-enabled-card="old-proxy"]').wait_for()
    expect(open_dialogs).to_have_count(1)
    expect(tabs.nth(3)).to_have_attribute("aria-selected", "true")
    expect(pane.locator("[data-return-origin]")).to_have_count(0)
    expect(scope).to_have_count(1)
    expect(count_badge).to_have_text("4")

    pane.locator('[data-edit-custom="old-proxy"]').click()
    pane.locator("[data-toggle-manual]").click()
    manual.fill("new-model")
    manual.press("Enter")
    pane.locator('[data-model-id="new-model"] [data-prefer-model]').click()
    save.click()
    expect(pane).to_have_attribute("data-stage", "overview")
    upgraded = yaml.safe_load(config.read_text())
    old = upgraded["providers"]["old-proxy"]
    assert "custom_providers" not in upgraded and old["model"] == "new-model"
    assert old["key_env"] == "HERMES_CUSTOM_OLD_API_KEY" and old["capabilities"]["openai_native_compaction"]
    assert old["extra_headers"] == {"mode": "test"}

    # Two-step removal confirmation cancelled by Esc
    remove_old = pane.locator('[data-remove-provider="old-proxy"]')
    remove_old.click()
    expect(remove_old).to_have_text("确认移除")
    press("Escape")
    expect(pane).to_have_attribute("data-stage", "overview")
    expect(remove_old).to_have_text("移除")

    # Add temporary custom provider with dedicated key, then delete it and verify dedicated .env variable cleanup
    add.click()
    pane.locator("[data-catalog-gateway]").click()
    pane.get_by_label("渠道名称").fill("Temp Clean")
    pane.get_by_label("接口地址 (Base URL)").fill(url + "/v1")
    password.fill("fake-private")
    pane.locator("[data-open-manual]").click()
    manual.fill("temp-m")
    manual.press("Enter")
    save.click()
    pane.locator('[data-enabled-card="temp-clean"]').wait_for()
    assert "PROVIDER_TEMP_CLEAN_API_KEY=fake-private" in dot.read_text()
    pane.locator('[data-remove-provider="temp-clean"]').click()
    pane.locator('[data-remove-provider="temp-clean"]').click()
    expect(pane.locator('[data-enabled-card="temp-clean"]')).to_have_count(0)
    assert "PROVIDER_TEMP_CLEAN_API_KEY" not in dot.read_text()
    assert "OPENROUTER_API_KEY=fake-private" in dot.read_text()
    press("Escape")
    expect(settings).to_have_count(0)

    # ── AC-US01 & AC-US03 & AC-US10 & AC-US12 (⌘I AgentInspectorModal -> unified SettingsModal tab 4 on @coder) ──
    press("Meta+i")
    expect(open_dialogs).to_have_count(1)
    expect(page.get_by_role("tab")).to_have_count(4)
    page.locator('[data-identity="coder"]').click()
    entry.click()
    settings.wait_for()
    expect(open_dialogs).to_have_count(1)
    expect(tabs.nth(3)).to_have_attribute("aria-selected", "true")
    expect(pane.locator('[data-return-origin="inspector"]')).to_have_text("← 返回智能体档案台")
    expect(scope).to_have_value("coder")

    before_default = dot.read_bytes(), config.read_bytes()
    pane.locator("[data-day0-local]").click()
    pane.locator("[data-open-manual]").click()
    manual.fill("isolated")
    manual.press("Enter")
    save.click()
    pane.locator('[data-enabled-card="ollama-local"]').wait_for()
    assert "isolated" in (coder / "config.yaml").read_text()
    assert before_default == (dot.read_bytes(), config.read_bytes())

    # Layered Esc from 4B -> 4A -> smoothly returns back to AgentInspectorModal on @coder!
    add.click()
    expect(pane).to_have_attribute("data-stage", "catalog")
    press("Escape")
    expect(pane).to_have_attribute("data-stage", "overview")
    press("Escape")
    expect(settings).to_have_count(0)
    expect(open_dialogs).to_have_count(1)
    expect(page.locator('[data-identity="coder"]')).to_have_attribute("aria-pressed", "true")
    # Also test clicking the breadcrumb button back to AgentInspectorModal
    entry.click()
    settings.wait_for()
    expect(open_dialogs).to_have_count(1)
    pane.locator('[data-return-origin="inspector"]').click()
    expect(settings).to_have_count(0)
    expect(open_dialogs).to_have_count(1)
    expect(page.locator('[data-identity="coder"]')).to_have_attribute("aria-pressed", "true")
    press("Escape")
    expect(open_dialogs).to_have_count(0)

    # ── AC-US01 & AC-US02 (⌘, SettingsModal opens General tab with live provider count badge on 4th tab) ──
    press("Meta+,")
    expect(open_dialogs).to_have_count(1)
    expect(tabs).to_have_count(4)
    expect(tabs.nth(0)).to_have_attribute("aria-selected", "true")
    expect(count_badge).to_have_text("4")
    # Zero height/footer jitter across all 4 tabs
    base_rect = settings.bounding_box()
    for idx in (1, 2, 3, 0):
        tabs.nth(idx).click()
        assert settings.bounding_box() == base_rect
    press("Escape")
    expect(open_dialogs).to_have_count(0)

    # ── AC-US03 (Slash /provider, /providers & ⌘K command search all open unified SettingsModal tab 4) ──
    text.fill("/prov")
    page.locator('[data-slash-command="/providers"]').wait_for()
    text.fill("/provider")
    text.press("Enter")
    settings.wait_for()
    expect(open_dialogs).to_have_count(1)
    expect(tabs.nth(3)).to_have_attribute("aria-selected", "true")
    expect(pane.locator("[data-return-origin]")).to_have_count(0)
    press("Escape")

    press("Meta+k")
    page.locator("input[type=text]").fill("渠道")
    press("Enter")
    settings.wait_for()
    expect(open_dialogs).to_have_count(1)
    expect(tabs.nth(3)).to_have_attribute("aria-selected", "true")
    expect(pane.locator("[data-return-origin]")).to_have_count(0)
    press("Escape")

    # ── AC-US11 (HTTP-only node single-page supplemental model catalog inside tab 4) ──
    page.evaluate("window.httpOnly = true")
    text.fill("/providers")
    text.press("Enter")
    expect(pane).to_have_attribute("data-stage", "http")
    expect(password).to_have_count(0)
    expect(pane).not_to_contain_text(".env")
    pane.locator("[data-http-reasoning]").click()
    manual.fill("client-id")
    pane.locator("[data-http-add]").click()
    expect(rows).to_have_count(1)
    shot("http-client-catalog")
    press("Escape")
    press("Meta+m")
    expect(page.locator("[data-model]")).to_contain_text("client-id")
    entry.click()
    rows.get_by_role("button", name="移除").click()
    expect(rows).to_have_count(0)
    press("Escape")
    press("Meta+m")
    expect(page.locator("[data-model]")).to_have_count(0)
    press("Escape")

    # ── AC-US12 (Layered Esc during active background stream never triggers cancel_stream) ──
    page.evaluate("window.hold = true; window.httpOnly = false")
    text.fill("fixture")
    text.press("Enter")
    page.wait_for_function("window.proceed !== undefined")
    press("Meta+m")
    entry.click()
    add.click()
    pane.locator("[data-catalog-gateway]").click()
    expect(pane).to_have_attribute("data-stage", "custom")
    press("Escape")
    expect(pane).to_have_attribute("data-stage", "overview")
    press("Escape")
    expect(settings).to_have_count(0)
    assert page.evaluate("!calls.some(c => c.cmd === 'cancel_stream')")
    page.evaluate("window.proceed()")

    assert not errors, errors
    print("Doc 31 unified two-column SettingsModal, ProvidersPane, and AC-US01..12 passed")


if __name__ == "__main__":
    with TemporaryDirectory() as tmp, Server(("127.0.0.1", 0), partial(Handler, directory=str(ROOT / "dist"))) as server, \
            sync_playwright() as pw, open_browser(pw) as browser:
        Thread(target=server.serve_forever, daemon=True).start()
        run(browser, f"http://127.0.0.1:{server.server_port}", Path(tmp).resolve())
