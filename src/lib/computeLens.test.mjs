import test from "node:test";
import assert from "node:assert/strict";
import {
  resolveEffectiveCompute, parseEffortAlias, keyOf, findCatalogModel, extractProviders, filterModelsForLens,
  stepReasoningEffort, cycleReasoningEffort, updateComputeMruList, loadComputeMru, recentModels,
  stagedFor, rememberSelection, uniqueModels,
} from "./computeLens.ts";
import { parseSlashCommand } from "./composerInput.ts";
import { consumeDraft, emptyDraft, restoreDraftsFromStorage, serializeDraftsForStorage } from "./drafts.ts";

const model = (provider, id, supportsReasoning = true) => ({ provider, id, label: id, supportsReasoning });
const astra = model("openai", "gpt-6.3-astra");
const glm = model("zhipu", "glm-5.4", false);
const claude = model("anthropic", "claude-sonnet-4-5", false);
const other = model("openrouter", claude.id);
const models = [astra, glm, claude, other];
const activeProfile = { model: glm.id, provider: glm.provider, name: "Node" };
const activeBot = { id: "architect", model: astra.id, provider: "openai", reasoningEffort: "high" };
const resolve = extra => resolveEffectiveCompute({ models, activeProfile, activeBot,
  sessionModelOverride: null, sessionReasoningEffort: null, ...extra });

test("AC-C01 L1 > L2 > L3 > L4 and silent inheritance", () => {
  const base = resolve();
  assert.equal(base.hasSessionOverride, false);
  assert.deepEqual(base.requestModel, { provider: "openai", id: astra.id, label: astra.label });
  assert.equal(base.reasoningEffort, "high");
  assert.equal(resolve({ sessionReasoningEffort: "low" }).reasoningEffort, "low");
  assert.equal(resolve({ activeBot: null }).modelId, glm.id);
  assert.equal(resolve({ activeBot: { isDefault:true, model:"ignored" } }).modelId, glm.id);
  const runtime = resolve({ activeProfile: { model:"hermes-agent" }, activeBot:null, activeModelFromHealth:astra.id });
  assert.equal(runtime.modelId, astra.id);
  assert.equal(runtime.requestModel, null);
});

test("AC-C02/03 exact provider, no stale level or inherited effort on model change", () => {
  const pick = resolve({ sessionModelOverride: other, sessionReasoningEffort:"high" });
  assert.equal(pick.requestModel.provider, "openrouter");
  assert.equal(pick.isAmbiguousAcrossProviders, true);
  assert.equal(resolve().isAmbiguousAcrossProviders, false);
  assert.equal(findCatalogModel(models, "missing", claude.id), undefined);
  assert.equal(findCatalogModel(models, null, claude.id), undefined);
  assert.equal(resolve({ sessionModelOverride:glm, sessionReasoningEffort:"high" }).reasoningEffort, null);
  assert.equal(resolve({ sessionModelOverride:other }).reasoningEffort, null);
  assert.equal(resolve({ sessionModelOverride:other, sessionReasoningEffort:"high",
    effortSource:{model:other.id,provider:claude.provider} }).reasoningEffort, null);
});

test("AC-C04/05 metadata only, filter before limiting, exact providers and aliases", () => {
  const big = Array.from({length:400}, (_,i) => model("p", "id"+i));
  big.push(model("openrouter","deepseek-tail"), model("openrouter2","deepseek-tail"));
  assert.equal(filterModelsForLens(big, "").length, 60);
  assert.equal(filterModelsForLens(big, "openrouter/deepseek")[0], big[400]);
  assert.equal(filterModelsForLens(big, "", "openrouter").length, 1);
  assert.deepEqual(extractProviders(uniqueModels([...big, model("P","id1")])), ["p","openrouter","openrouter2"]);
  assert.equal(resolve({models:[{id:astra.id,label:"unknown",provider:"openai"}]}).supportsReasoning,false);
});

test("AC-C06/07 stage clamps, capsule cycles, slash commands never become text", () => {
  const levels = resolve().availableEfforts;
  assert.equal(stepReasoningEffort(levels,"high",1),"high");
  assert.equal(stepReasoningEffort(levels,null,-1),null);
  let level = null;
  for (const next of [...levels,null]) {
    level = cycleReasoningEffort(levels,level);
    assert.equal(level,next);
  }
  for (const cmd of ["/m","/model"]) assert.deepEqual(parseSlashCommand(cmd+" abc/"),{kind:"compute",query:"abc/"});
  for (const cmd of ["/e","/effort"]) {
    assert.deepEqual(parseSlashCommand(cmd),{kind:"compute",query:""});
    assert.deepEqual(parseSlashCommand(cmd+" h"),{kind:"effort",rawLevel:"h"});
  }
  for (const [raw,effort] of Object.entries({l:"low",m:"medium",h:"high",min:"minimal",xh:"xhigh",default:null,off:null,reset:null})) {
    assert.deepEqual(parseEffortAlias(raw), {valid:true,effort});
  }
  assert.equal(parseEffortAlias("constructor").valid,false);
});

test("MRU 8/4, per-bot and per-node preference, current level wins", () => {
  const list = Array.from({length:12},(_,i)=>model("p",String(i)));
  let saved = "broken";
  for (const row of list) saved = updateComputeMruList(saved,row,"high");
  assert.equal(JSON.parse(saved).length,8);
  assert.deepEqual(loadComputeMru(saved,list).map(keyOf),list.slice(-4).reverse().map(keyOf));
  assert.deepEqual(loadComputeMru(saved,[model("q","11")]),[]);
  const data = new Map();
  globalThis.localStorage = { getItem:key=>data.get(key), setItem:(k,v)=>data.set(k,v) };
  try {
    rememberSelection("a/b",other,"high");
    assert.equal(stagedFor("a/b",other,resolve()),"high");
    assert.equal(stagedFor("a/c",other,resolve()),null);
    assert.equal(stagedFor("x/b",other,resolve()),null);
    assert.equal(stagedFor("a/b",other,resolve({sessionModelOverride:other})) ,null);
    assert.deepEqual(recentModels("a/b",models),[other]);
  } finally { delete globalThis.localStorage; }
});

test("first admission moves snapshot only, slot isolated on restart", () => {
  const sent = { ...emptyDraft(), text:"hi", modelOverride:other, reasoningEffort:"high",
    effortSource:{model:other.id,provider:other.provider} };
  const map = consumeDraft({ "new:p:b":sent,"new:p:c":{...emptyDraft(),text:"other"} },"new:p:b",sent,"thread:p:t");
  const restored = restoreDraftsFromStorage(serializeDraftsForStorage(map));
  assert.equal(restored["thread:p:t"].modelOverride.provider,"openrouter");
  assert.equal(restored["thread:p:t"].reasoningEffort,"high");
  assert.equal(restored["new:p:b"],undefined);
  assert.equal(restored["new:p:c"].modelOverride,null);
});
