import assert from "node:assert/strict";
import test from "node:test";
import { findInChunks } from "./findText.ts";

/** 把命中还原成原文，直接比较文字 */
const found = (chunks, query, limit) => findInChunks(chunks, query, limit).map(({ start, end }) =>
  start.chunk === end.chunk
    ? chunks[start.chunk].slice(start.offset, end.offset)
    : [chunks[start.chunk].slice(start.offset), ...chunks.slice(start.chunk + 1, end.chunk),
      chunks[end.chunk].slice(0, end.offset)].join("|"));

test("ignores case and never overlaps", () => {
  assert.deepEqual(found(["Foo foo FOO"], "fOo"), ["Foo", "foo", "FOO"]);
  assert.equal(findInChunks(["aaaaa"], "aa").length, 2);
  assert.deepEqual(findInChunks(["abc"], ""), []);
  assert.deepEqual(findInChunks([], "a"), []);
  assert.deepEqual(findInChunks(["short"], "much longer"), []);
});

test("matches run across text nodes and end inside the last one", () => {
  const code = ["const", " ", "answer", " ", "=", " ", "", "42"];
  assert.deepEqual(found(code, "const answer = 42"), ["const| |answer| |=| ||42"]);
  assert.deepEqual(findInChunks(code, "answer"), [{ start: { chunk: 2, offset: 0 }, end: { chunk: 2, offset: 6 } }]);
  assert.deepEqual(found(["ab", "ab", "ab"], "ba"), ["b|a", "b|a"]);
});

test("offsets survive letters that grow in lower case", () => {
  assert.equal("İ".toLowerCase().length, 2);
  assert.deepEqual(found(["İİ İstanbul target"], "target"), ["target"]);
  assert.deepEqual(found(["İİ ", "x İSTANBUL y"], "stanbul"), ["STANBUL"]);
  assert.deepEqual(found(["İstanbul"], "İSTANBUL"), ["İstanbul"]);
  assert.deepEqual(found(["😀İ😀 needle"], "😀 needle"), ["😀 needle"]);
});

test("treats line breaks, no-break spaces and final sigma as their plain form", () => {
  assert.deepEqual(found(["one\ntwo one\u00a0two"], "one two"), ["one\ntwo", "one\u00a0two"]);
  assert.deepEqual(found(["ΟΔΟΣ οδος"], "οδοσ"), ["ΟΔΟΣ", "οδος"]);
});

test("stops at the limit", () => {
  assert.equal(findInChunks(["a".repeat(50)], "a", 7).length, 7);
});
