import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_UI_PREFERENCES, UI_PREFS_STORAGE_KEY, cycleThemePreference, formatNumberForLocale, loadUiPreferences,
  resolveIsDark, resolveUiLocale, sanitizePreferences, saveUiPreferences,
} from "./preferences.ts";
import { translate, ZH_CN, EN_US, JA_JP } from "./i18n.ts";
import { matchMentions, parseSlashCommand } from "./composerInput.ts";
import { fileToAttachment, MAX_IMAGE_BYTES } from "./attachments.ts";
import { mergeMentions } from "./contextRefs.ts";
import { forkThreadAt, sanitizeStoredThreads } from "./threads.ts";
import { describeRestore } from "./rollback.ts";
import { directoryFailure, emptyDirectory } from "./sessionDirectory.ts";
import { buildDefaultSkillMarkdown, inspectSkillFrontmatter, normalizeSkillInstallTarget } from "./skills.ts";
import { resolveImplicitTurnPrompt } from "./structuredFeedback.ts";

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

test("src/lib helpers localize UI copy across zh-CN, en and ja while implicit model prompts stay locale-invariant", async () => {
  const tEn = (k, v) => translate("en", k, v);
  const tJa = (k, v) => translate("ja", k, v);

  // Token number formatting follows the resolved UI locale
  assert.equal(formatNumberForLocale(128450, "zh-CN"), (128450).toLocaleString("zh-CN"));
  assert.equal(formatNumberForLocale(128450, "en"), (128450).toLocaleString("en-US"));
  assert.equal(formatNumberForLocale(128450, "ja"), (128450).toLocaleString("ja-JP"));

  // Attachment rejections
  const hugeImg = { name: "photo.png", type: "image/png", size: MAX_IMAGE_BYTES + 1 };
  assert.match((await fileToAttachment(hugeImg, tEn)).skipped, /Image exceeds 8 MB.*photo\.png/);
  assert.match((await fileToAttachment(hugeImg, tJa)).skipped, /画像が 8MB を超えている.*photo\.png/);

  // @ mention descriptions
  const bots = [
    { id: "default", name: "Hermes", description: "", isDefault: true },
    { id: "coder", name: "Coder", description: "", isDefault: false },
  ];
  assert.equal(matchMentions(bots, "coder", [], "", 9, tEn)[0].description, "Default primary agent");
  assert.equal(matchMentions(bots, "default", [], "", 9, tJa)[0].description, "専門エージェント");
  assert.equal(mergeMentions([], "di", [], new Set(), tEn)[0].description, "Current uncommitted Git changes");

  // Thread branch titles & startup unconfirmed steer note
  const baseThread = { id: "t1", title: "", profileId: "p", sessionKey: "s", lastResponseId: null, messages: [], updatedAt: 1 };
  assert.equal(forkThreadAt(baseThread, "m", "t2", 2, tEn).title, "New Chat (Branch)");
  assert.equal(forkThreadAt(baseThread, "m", "t3", 2, tJa).title, "新規チャット（分岐）");
  const [cleanedEn] = sanitizeStoredThreads([{
    id: "t", messages: [{ id: "a", role: "assistant", content: "ok", status: "done", additions: [{ id: "n", text: "hi", status: "pending" }] }],
  }], tEn);
  assert.equal(cleanedEn.messages[0].additions[0].error, "Delivery unconfirmed before previous close");

  // Rollback summary, directory errors & skill validation/templates
  assert.match(
    describeRestore({ status: "success", detail: "", restoredFiles: 2, skippedUserEdits: 0, skippedOversize: 0, failedDeletes: 0, historyRemoved: 1 }, "1234567890", tEn),
    /Restored workspace files to checkpoint 12345678 · Restored 2 files · Removed 1 chat messages/,
  );
  assert.match(directoryFailure(emptyDirectory, "unrouted", 0, "coder", null, tEn).error, /multiplex_profiles/);
  assert.equal(normalizeSkillInstallTarget("clawhub/a/b", tJa).ok, false);
  const enTemplate = buildDefaultSkillMarkdown("demo", "general", undefined, tEn);
  assert.equal(inspectSkillFrontmatter(enTemplate, tEn).valid, true);
  assert.match(enTemplate, /Describe the specific task scenarios/);

  // Empty-text implicit model instructions do not vary across UI locales
  for (const kind of ["paste", "quote", "note"]) {
    const prompt = resolveImplicitTurnPrompt(kind);
    assert.ok(prompt.length > 10);
    assert.doesNotMatch(prompt, /[\u4e00-\u9fff\u3040-\u30ff]/);
    assert.notEqual(translate("zh-CN", `${kind}.prompt`), translate("en", `${kind}.prompt`));
    assert.notEqual(translate("en", `${kind}.prompt`), translate("ja", `${kind}.prompt`));
  }
});
