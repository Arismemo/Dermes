import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_UI_PREFERENCES, UI_PREFS_STORAGE_KEY, cycleThemePreference, loadUiPreferences,
  resolveIsDark, resolveUiLocale, sanitizePreferences, saveUiPreferences,
} from "./preferences.ts";
import { translate, ZH_CN, EN_US, JA_JP } from "./i18n.ts";
import { parseSlashCommand } from "./composerInput.ts";

test("only typed UI fields survive storage, including strict boolean defaults", () => {
  assert.deepEqual(sanitizePreferences({ language: "fr", sendKeyMode: "other", autoExpandTrace: "false",
    theme: [], fontScale: null, notifications: "everything", apiKey: "ignored" }), DEFAULT_UI_PREFERENCES);
  const sample = {language:"ja",sendKeyMode:"mod_enter",autoExpandTrace:true,theme:"dark",fontScale:"compact",notifications:"off"};
  for (const notifications of ["off","approvals","all"]) assert.equal(sanitizePreferences({notifications}).notifications, notifications);
  // 旧版本存下来的设置里没有这一项，按默认开启
  assert.equal(sanitizePreferences({theme:"dark"}).notifications, "all");
  let data;
  saveUiPreferences(sample, { setItem(key, value) { assert.equal(key, UI_PREFS_STORAGE_KEY); data = value; } });
  assert.deepEqual(loadUiPreferences({ getItem: () => data }), { ...sample, surfaceStyle:"neutral", typographyMode:"sans" });
  for (const getItem of [() => "{", () => null, () => { throw Error("denied"); }]) {
    assert.deepEqual(loadUiPreferences({getItem}), DEFAULT_UI_PREFERENCES);
  }
  assert.doesNotThrow(() => saveUiPreferences(sample, { setItem() { throw Error("quota"); } }));
});

test("system language prefers native locale and falls back to Chinese for SSR", () => {
  assert.equal(resolveUiLocale("system"), "zh-CN");
  for (const [os, tag] of [["ja_JP","ja"], ["EN-gb","en"], ["zh-Hant","zh-CN"], ["de-DE","en"]]) {
    assert.equal(resolveUiLocale("system", os), tag);
    assert.equal(resolveUiLocale("ja", os), "ja");
  }
  assert.equal(translate("en", "composer.placeholder.bot", {name:"Test"}), "Message Test...");
  for (const other of [EN_US, JA_JP]) {
    assert.deepEqual(Object.keys(other).sort(), Object.keys(ZH_CN).sort());
    for (const key of Object.keys(ZH_CN)) {
      const slots = s => (s.match(/\{\w+\}/g) ?? []).sort();
      assert.deepEqual(slots(other[key]), slots(ZH_CN[key]), key);
    }
  }
});

test("manual theme wins, and local commands consume only the documented forms", () => {
  for (const system of [false,true]) {
    assert.equal(resolveIsDark("system",system),system);
    assert.equal(resolveIsDark("light",system),false);
    assert.equal(resolveIsDark("dark",system),true);
  }
  assert.deepEqual(["system","dark","light"].map(cycleThemePreference), ["dark","light","system"]);
  for (const cmd of ["/settings"," /prefs "]) assert.deepEqual(parseSlashCommand(cmd), {kind:"settings"});
  assert.deepEqual(parseSlashCommand("/theme"), {kind:"theme"});
  for (const mode of ["system","dark","light","auto"]) {
    assert.deepEqual(parseSlashCommand("/theme "+mode), {kind:"theme",mode:mode==="auto"?"system":mode});
  }
  for (const cmd of ["/theme invalid","/theme light dark","/settings path","/prefs/dev"]) {
    assert.equal(parseSlashCommand(cmd), null);
  }
});

test("English effort labels leave model identifiers and unknown levels intact", async () => {
  const { formatEffortLabel } = await import("./computeLens.ts");
  const en = (key, vars) => translate("en", key, vars);
  assert.equal(formatEffortLabel(null, en), "Default");
  assert.equal(formatEffortLabel("high", en), "High");
  assert.equal(formatEffortLabel("provider-level", en), "provider-level");
  assert.equal(formatEffortLabel("high"), "高");
  assert.equal(translate("zh-CN", "approval.once"), "允许一次");
  assert.equal(translate("ja", "approval.once"), "1回のみ許可");
  assert.equal(translate("en", "skills.count", { enabled: 3, total: 5 }), "Enabled 3 / 5");
});

test("chat notices, continuation details and Finder actions follow the selected language", () => {
  const vars = { name: "Mock", node: "node", agent: "coder", copied: 20, total: 25 };
  assert.equal(translate("zh-CN", "chat.loading"), "正在读取服务端会话...");
  assert.equal(translate("zh-CN", "chat.sync"), "服务端有更新，点击同步");
  assert.equal(translate("zh-CN", "artifact.reveal"), "在 Finder 中显示");
  for (const [locale, action] of [["zh-CN", "在新会话继续"], ["en", "Continue in a new chat"], ["ja", "新しいチャットで続ける"]]) {
    assert.equal(translate(locale, "chat.continue"), action);
    const copy = translate(locale, "chat.copy", vars);
    for (const text of ["Mock", "node", "@coder", "20/25", "8,000"]) assert.ok(copy.includes(text));
    if (locale !== "zh-CN") {
      for (const key of Object.keys(ZH_CN).filter(key => key.startsWith("chat."))) {
        assert.notEqual(translate(locale, key), ZH_CN[key], key);
      }
    }
  }
});

test("core UI preserves literal names and arguments during interpolation", () => {
  const name = "$& {arg}";
  const arg = "$' file.ts";
  for (const [locale, prefix] of [["zh-CN", "正在执行 "], ["en", "Running "], ["ja", ""]]) {
    const suffix = locale === "ja" ? " を実行中" : "";
    assert.equal(translate(locale, "trace.toolRunningArg", { name, arg }), prefix + name + suffix + " · " + arg);
  }
});
