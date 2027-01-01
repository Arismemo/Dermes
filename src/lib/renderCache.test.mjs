import assert from "node:assert/strict";
import test from "node:test";
import { computeMessagesDigest, reconcilePreview, TranscriptCache,
  getCachedCodeTokens as get, setCachedCodeTokens as put, cachedMarkdown, rememberMarkdown } from "./renderCache.ts";

test("equal-length edits, tool output and mount metadata are not masked by stale content", () => {
  const messages = [{ id: "1", content: "foo", toolCalls: [{ output: "a" }] }, { id: "2", content: "end" }];
  const thread = { messages };
  assert.equal(reconcilePreview(thread, structuredClone(thread)), thread);
  for (const change of [{ content: "bar" }, { toolCalls: [{ output: "b" }] }]) {
    const edited = [{ ...messages[0], ...change }, messages[1]];
    assert.notEqual(computeMessagesDigest(edited), computeMessagesDigest(messages));
    assert.equal(reconcilePreview(thread, { messages: edited }).messages, edited);
  }
  const readonly = reconcilePreview(thread, { messages: structuredClone(messages), readOnly: true });
  assert.equal(readonly.messages, messages);
  assert.equal(readonly.readOnly, true);
  assert.equal(reconcilePreview(thread, { messages, pausedUnknown: { id: 1 } }).pausedUnknown.id, 1);
});

test("16 transcript slots, hover TTL and explicit invalidation", t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1 });
  const cache = new TranscriptCache();
  for (let i = 0; i < 16; i++) cache.put(String(i), [i], i > 0);
  assert.deepEqual(cache.get("0"), [0]);
  cache.put("new", [16]);
  assert.equal(cache.get("1"), undefined);
  t.mock.timers.tick(45000);
  assert.equal(cache.get("2"), undefined);
  assert.deepEqual(cache.get("0"), [0]);
  cache.clear();
  assert.equal(cache.get("new"), undefined);
  cache.put('["node","coder","same"]', [1]);
  cache.put('["node","writer","same"]', [2]);
  cache.deleteScope('["node","coder",""]');
  assert.equal(cache.get('["node","coder","same"]'), undefined);
  assert.deepEqual(cache.get('["node","writer","same"]'), [2]);
});

test("code LRU isolates language, theme and exact content and rejects more than 64 KiB", () => {
  const value = { style: {}, lines: [] };
  const read = source => get("dark", "js", source);
  for (let i = 0; i < 240; i++) put("dark", "js", "c" + i, value);
  assert.equal(read("c0"), value);
  put("dark", "js", "next", value);
  assert.equal(read("c1"), undefined);
  assert.equal(read("c0"), value);
  assert.equal(get("dark", "ts", "c0"), undefined);
  assert.equal(get("warm-light", "js", "c0"), undefined);
  for (const long of ["x".repeat(65537), "字".repeat(30000)]) {
    put("dark", "js", long, value);
    assert.equal(read(long), undefined);
  }
  const tree = { type: "root", children: [] };
  rememberMarkdown("a", tree);
  assert.equal(cachedMarkdown("a"), tree);
  assert.equal(cachedMarkdown("b"), undefined);
});
