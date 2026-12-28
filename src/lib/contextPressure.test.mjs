import test from "node:test";
import assert from "node:assert/strict";
import { evaluateContextPressure as pressure } from "./contextPressure.ts";
test("requires reliable current context data and respects both thresholds", () => {
  const at=measuredUsed=>pressure({messages:[],measuredUsed,measuredLimit:100});
  for(const n of [0,40,74.9,NaN,Infinity]) assert.equal(at(n),null);
  for(const n of [75,78,89.9]) assert.equal(at(n).level,"warn");
  for(const n of [90,92]) assert.equal(at(n).level,"critical");
  const messages=[{usage:{sessionTotal:true,inputTokens:99}}];
  assert.equal(pressure({messages,fallbackLimit:100}),null);
  assert.equal(pressure({messages,measuredUsed:99}),null);
  messages[0].usage.sessionTotal=false;
  assert.equal(pressure({messages,fallbackLimit:100}).percent,99);
  assert.equal(pressure({messages,measuredUsed:0,measuredLimit:100}),null);
});
