import test from "node:test";
import assert from "node:assert/strict";
import {
  ENDPOINT_PRESETS, deriveProviderSlug, validateProviderSlug, isBelowRecommendedContextLength,
  normalizeProviderBaseUrl, previewResolvedEndpoint, mergeProbe, validBaseUrl, providerError,
  sortCandidateModels,
} from "./providerStudio.ts";
import { parseSlashCommand } from "./composerInput.ts";
import { buildSlashCatalog, filterSlashCatalog } from "./slashCatalog.ts";
import { translate } from "./i18n.ts";

test("provider presets, categories, pasted complete URLs and protocol previews", () => {
  assert.equal(ENDPOINT_PRESETS.length, 6);
  assert.deepEqual(
    ENDPOINT_PRESETS.filter((p) => p.category === "gateway").map((p) => p.id),
    ["oneapi", "responses", "anthropic-proxy"]
  );
  assert.deepEqual(
    ENDPOINT_PRESETS.filter((p) => p.category === "local").map((p) => p.id),
    ["ollama", "lmstudio", "vllm"]
  );
  for (const p of ENDPOINT_PRESETS) {
    assert.ok(p.defaultName.length > 0);
    assert.ok(validBaseUrl(p.baseUrl));
    assert.equal(validateProviderSlug(p.defaultSlug), null);
    for (const locale of ["en", "ja", "zh-CN"]) assert.notEqual(translate(locale, p.labelKey), p.labelKey);
  }
  for (const [mode, path] of [
    ["chat_completions", "chat/completions"],
    ["codex_responses", "responses"],
    ["anthropic_messages", "messages"],
  ]) {
    const full = "https://host/v1/" + path;
    assert.equal(normalizeProviderBaseUrl(" " + full + "/// "), "https://host/v1");
    assert.equal(previewResolvedEndpoint(full, mode), full);
    assert.equal(previewResolvedEndpoint("https://host", mode), full);
  }
  for (const url of ["file:///tmp", "https://u:p@host", "https://host?key=a", "//example.com"]) {
    assert.ok(!validBaseUrl(url));
  }
});

test("slug boundaries, context warning, probe merge and sanitized errors", () => {
  assert.equal(deriveProviderSlug("OpenAI", ""), "openai-custom");
  assert.equal(deriveProviderSlug("", "https://api.example.org:1234"), "example-org-1234");
  for (const s of ["openai", "../", "x", "x".repeat(49), "Bad"]) assert.ok(validateProviderSlug(s));
  for (const n of [0, 64000, Infinity, undefined]) assert.ok(!isBelowRecommendedContextLength(n));
  assert.ok(isBelowRecommendedContextLength(63999));
  assert.deepEqual(
    mergeProbe([{ id: "mine", contextLength: 999 }], [{ id: "mine" }, { id: "new" }]),
    [{ id: "mine", contextLength: 999 }, { id: "new" }]
  );
  assert.equal(providerError("unexpected sensitive text"), "providers.error.config");
  for (const e of ["savedRejected", "newRejected", "missing"]) {
    assert.equal(providerError(e), "providers.error." + e);
  }
});

test("sortCandidateModels pins primary first, selected next, and sorts remaining alphabetically", () => {
  const input = [
    { id: "zeta" },
    { id: "alpha" },
    { id: "selected-b" },
    { id: "primary-m" },
    { id: "selected-a" },
    { id: "beta" },
  ];
  const selected = new Set(["selected-b", "primary-m", "selected-a"]);
  const sorted = sortCandidateModels(input, selected, "primary-m");
  assert.deepEqual(
    sorted.map((m) => m.id),
    ["primary-m", "selected-a", "selected-b", "alpha", "beta", "zeta"]
  );
  // Original array must not be mutated
  assert.equal(input[0].id, "zeta");
});

test("only bare provider commands open the studio", () => {
  const list = buildSlashCatalog({ isGateway: false, botCount: 1, isCanonicalBotChat: false });
  for (const name of ["provider", "providers"]) {
    assert.equal(filterSlashCatalog(list, name)[0].command, "/providers");
    assert.deepEqual(parseSlashCommand("/" + name), { kind: "providers" });
    assert.equal(parseSlashCommand("/" + name + " extra"), null);
  }
});
