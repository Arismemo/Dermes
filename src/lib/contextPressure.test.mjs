import test from "node:test";
import assert from "node:assert/strict";
import { evaluateContextPressure as pressure } from "./contextPressure.ts";
test("only current provider occupancy can trigger pressure", () => {
  const at = (used, limit = 1000, measured = true) => pressure({used, limit, measured,
    counts: [0, 0, 0, 999999, 0], messages: [{usage: {inputTokens: 999}}]});
  for (const n of [null, 0, 400, 749, NaN, Infinity, 1001]) assert.equal(at(n), null);
  for (const n of [750, 780, 899]) assert.equal(at(n).level, "warn");
  for (const n of [900, 920]) assert.equal(at(n).level, "critical");
  assert.equal(at(1000).percent, 100);
  assert.equal(at(1000, 1000, false), null);
  assert.equal(at(999, null), null);
  assert.equal(at(999, 0), null);
  assert.equal(pressure(null), null);
});
