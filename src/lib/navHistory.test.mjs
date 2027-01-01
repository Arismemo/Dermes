import test from "node:test";
import assert from "node:assert/strict";
import { createNavHistory, pushNavVisit, replaceNavVisit, stepNavHistory } from "./navHistory.ts";

const visit = (spaceId, threadId = null) => ({ profileId: "node", spaceId, threadId });
const a = visit("default", "a"), b = visit("coder", "b"), c = visit("architect", "c");
const all = () => true;

test("back and forward skip invalid visits and stop at both boundaries", () => {
  const start = createNavHistory(a);
  assert.equal(pushNavVisit(start, { ...a }), start);
  assert.equal(stepNavHistory(start, -1, all), null);
  const stack = pushNavVisit(pushNavVisit(start, b), c);
  const back = stepNavHistory(stack, -1, row => row !== b);
  assert.equal(back.target, a);
  assert.equal(stepNavHistory(back.nextStack, 1, row => row !== b).target, c);
  assert.equal(stepNavHistory(stack, 1, all), null);
  assert.equal(stepNavHistory(stack, -1, () => false), null);
  assert.equal(stack.cursor, 2);
});

test("selecting a landing, binding, branching and trimming never revive a forward visit", () => {
  let stack = replaceNavVisit(createNavHistory(visit("default")), a);
  stack = replaceNavVisit(pushNavVisit(stack, visit("coder")), b);
  assert.deepEqual(stack.entries, [a, b]);
  stack = pushNavVisit(stepNavHistory(stack, -1, all).nextStack, c);
  assert.deepEqual(stack.entries, [a, c]);
  for (let i = 0; i < 60; i++) stack = pushNavVisit(stack, visit("default", String(i)));
  assert.equal(stack.entries.length, 48);
  assert.equal(stack.cursor, 47);
  assert.equal(stack.entries[0].threadId, "12");
});
