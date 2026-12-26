import test from "node:test";
import assert from "node:assert/strict";
import { takeMatching } from "./search.ts";

const threads = Array.from({ length: 20 }, (_, index) => ({
  id: `t${index + 1}`,
  title: `历史对话 ${index + 1}`,
}));

test("有搜索词时先在全量里搜、再截断", () => {
  // 列表平时只露前 12 条，但排在后面的也得搜得到
  const needle = "历史对话 19";
  const found = takeMatching(
    threads,
    (t) => t.title.includes(needle),
    12
  );
  assert.deepEqual(found.map((t) => t.id), ["t19"]);
});

test("没有搜索词时只截断，匹配上的条数超过上限就丢掉后面的", () => {
  assert.deepEqual(
    takeMatching(threads, () => true, 12).map((t) => t.id),
    threads.slice(0, 12).map((t) => t.id)
  );
  assert.deepEqual(takeMatching(threads, () => true, 100).length, 20);
  assert.deepEqual(takeMatching(threads, () => false, 12), []);
  assert.deepEqual(takeMatching([], () => true, 12), []);
});
