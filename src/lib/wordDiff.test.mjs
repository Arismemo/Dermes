import test from "node:test";
import assert from "node:assert/strict";
import { computeIntraLinePair, enrichDiffLines, matchDiffFileIndex, resolveDiffFileMatch } from "./wordDiff.ts";
import { parseUnifiedDiff } from "./rollback.ts";

test("highlight just the changed tokens without losing whitespace or splitting emoji", () => {
  const pair = computeIntraLinePair(" const port = 8641;", " const port = 8642;");
  for (const [segments, port] of [[pair.oldSegments, "8641"], [pair.newSegments, "8642"]]) {
    assert.deepEqual(segments.filter(s => s.changed), [{ text: port, changed: true }]);
    assert.equal(segments.map(s => s.text).join(""), " const port = " + port + ";");
  }
  assert.equal(computeIntraLinePair("a🌳", "a🌴").newSegments.at(-1).text, "🌴");
  for (const [a, b] of [["", "x"], ["x", "x"], ["x", "y"], ["a ".repeat(300), "a b"]]) {
    assert.equal(computeIntraLinePair(a, b), null);
  }
  assert.ok(computeIntraLinePair("a ".repeat(200), "a b"));
});

test("number both sides across hunks and ignore metadata", () => {
  const diff = "--- a/a\n+++ b/a\n@@ -9,2 +11,2 @@ fn\n shared\n-x=1\n+x=2\n@@ -30,0 +33 @@\n+added";
  const rows = enrichDiffLines(parseUnifiedDiff(diff).files[0].lines);
  assert.deepEqual(rows.map(r => [r.oldLine, r.newLine]), [
    [null, null], [null, null], [null, null], [9, 11], [10, null], [null, 12], [null, null], [null, 33],
  ]);
  assert.equal(rows[4].segments.at(-1).text, "1");
  assert.equal(rows[5].segments.at(-1).text, "2");
  assert.equal(rows[7].segments, undefined);
});

test("only pair balanced runs up to 32 rows per side, even on large input", () => {
  const lines = (a, b) => enrichDiffLines([
    ...Array(a).fill({ kind: "del", text: "-a=1" }),
    ...Array(b).fill({ kind: "add", text: "+a=2" }),
  ]);
  assert.ok(lines(32, 32).every(l => l.segments));
  for (const [a, b] of [[32, 31], [33, 33], [20000, 20000]]) {
    assert.ok(lines(a, b).every(l => !l.segments));
  }
});

test("exact, rename, suffix and basename matches fall back to the first file", () => {
  const files = [{ path: "a.ts" }, { path: "lib/b.rs" }, { path: "src/b.rs", from: "old/c.rs" }];
  assert.equal(matchDiffFileIndex([{ path: "b.rs" }, ...files], "/repo/src/b.rs"), 3);
  for (const [path, index] of [["b.rs", 1], ["./src/b.rs", 2], ["/repo/src/b.rs", 2],
    ["c.rs", 2], ["old/c.rs", 2], ["missing", 0], ["", 0], [undefined, 0]]) {
    assert.equal(matchDiffFileIndex(files, path), index);
  }
});

test("resolveDiffFileMatch distinguishes exact, unique suffix, ambiguous basename/directory and missing files", () => {
  const files = [{ path: "apps/web/index.ts" }, { path: "apps/api/index.ts" }, { path: "packages/core/util.ts" }];
  assert.deepEqual(resolveDiffFileMatch(files, "apps/api/index.ts"), {
    index: 1,
    kind: "exact",
    requestedPath: "apps/api/index.ts",
  });
  assert.deepEqual(resolveDiffFileMatch(files, "/workspace/repo/packages/core/util.ts"), {
    index: 2,
    kind: "suffix",
    requestedPath: "workspace/repo/packages/core/util.ts",
  });
  // 同名多目录歧义：返回全部候选索引，不静默假装精确命中
  assert.deepEqual(resolveDiffFileMatch(files, "index.ts"), {
    index: 0,
    kind: "ambiguous",
    requestedPath: "index.ts",
    candidates: [0, 1],
  });
  // 异目录同名文件（如 packages/other/util.ts vs packages/core/util.ts）：按歧义提醒
  assert.deepEqual(resolveDiffFileMatch(files, "packages/other/util.ts"), {
    index: 2,
    kind: "ambiguous",
    requestedPath: "packages/other/util.ts",
    candidates: [2],
  });
  assert.deepEqual(resolveDiffFileMatch(files, "src/nonexistent.rs"), {
    index: 0,
    kind: "missing",
    requestedPath: "src/nonexistent.rs",
  });
});
