import test from "node:test";
import assert from "node:assert/strict";
import {
  ENDPOINT_PRESETS, deriveProviderSlug, validateProviderSlug, isBelowRecommendedContextLength,
  normalizeProviderBaseUrl, previewResolvedEndpoint, mergeProbe, validBaseUrl, providerError,
} from "./providerStudio.ts";
import { parseSlashCommand } from "./composerInput.ts";
import { buildSlashCatalog, filterSlashCatalog } from "./slashCatalog.ts";
import { translate } from "./i18n.ts";

test("provider presets, pasted complete URLs and protocol previews", () => {
  assert.equal(ENDPOINT_PRESETS.length, 6);
  for (const p of ENDPOINT_PRESETS) {
    assert.ok(validBaseUrl(p.baseUrl));
    assert.equal(validateProviderSlug(p.defaultSlug), null);
    for (const locale of ["en","ja","zh-CN"]) assert.notEqual(translate(locale,p.labelKey),p.labelKey);
  }
  for (const [mode,path] of [["chat_completions","chat/completions"],["codex_responses","responses"],["anthropic_messages","messages"]]) {
    const full = "https://host/v1/" + path;
    assert.equal(normalizeProviderBaseUrl(" "+full+"/// "), "https://host/v1");
    assert.equal(previewResolvedEndpoint(full,mode),full);
    assert.equal(previewResolvedEndpoint("https://host",mode),full);
  }
  for (const url of ["file:///tmp","https://u:p@host","https://host?key=a","//example.com"]) assert.ok(!validBaseUrl(url));
});

test("slug boundaries, context warning, probe merge and sanitized errors", () => {
  assert.equal(deriveProviderSlug("OpenAI",""), "openai-custom");
  assert.equal(deriveProviderSlug("","https://api.example.org:1234"), "example-org-1234");
  for (const s of ["openai","../","x","x".repeat(49),"Bad"]) assert.ok(validateProviderSlug(s));
  for (const n of [0,64000,Infinity,undefined]) assert.ok(!isBelowRecommendedContextLength(n));
  assert.ok(isBelowRecommendedContextLength(63999));
  assert.deepEqual(mergeProbe([{id:"mine",contextLength:999}], [{id:"mine"},{id:"new"}]),[{id:"mine",contextLength:999},{id:"new"}]);
  assert.equal(providerError("unexpected sensitive text"),"providers.error.config");
  for(const e of ["savedRejected","newRejected","missing"]) assert.equal(providerError(e),"providers.error."+e);
});

test("only bare provider commands open the studio", () => {
  const list=buildSlashCatalog({isGateway:false,botCount:1,isCanonicalBotChat:false});
  for(const name of ["provider","providers"]){
    assert.equal(filterSlashCatalog(list,name)[0].command,"/providers");
    assert.deepEqual(parseSlashCommand("/"+name),{kind:"providers"});
    assert.equal(parseSlashCommand("/"+name+" extra"),null);
  }
});
