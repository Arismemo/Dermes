import test from "node:test";
import assert from "node:assert/strict";
import { splitStreamingMarkdownBlocks as split, hasReferenceDefinitions } from "./streamingBlocks.ts";

const prefix = "first ".repeat(50) + "\n\n";
function tail(body) {
  assert.deepEqual(split(prefix + body), { frozenBlocks: [prefix], activeTail: body });
}

test("the last paragraph remains live, even through trailing blank lines", () => {
  assert.equal(split(prefix).activeTail, prefix);
  tail("last\n\n\n");
  tail("last\nnext");
  const text = prefix + "a\r\n\r\nb\n\nlast";
  const { frozenBlocks, activeTail } = split(text);
  assert.equal(frozenBlocks.length, 3);
  assert.equal(frozenBlocks.join("") + activeTail, text);
});

test("fence closing requires the same marker, enough width and no info string", () => {
  for (const marker of ["```", "~~~~", "`````"]) {
    const code = marker + "rust\n\n~~~\n\n``\n\n" + marker + "comment\n\nbody";
    tail(code);
    tail(code + "\n" + marker + "\n\n");
    assert.equal(split(prefix + code + "\n" + marker + "\n\nafter").activeTail, "after");
  }
});

test("tables, loose lists and indented sublists stay together", () => {
  tail("| a | b |\n| --- | --- |\n| one | two |\n\n| three |");
  tail("- one\ncontinued\n\n  - two\n\n    continuation\n\n- three");
  tail("1. one\n\n2. two\n\n\t* child");
});

test("reference definitions and short responses require one tree", () => {
  for (const text of ["a\n\nb", prefix + "[ref]: https://example.org", prefix + "[ref]:\n  /link"]) {
    assert.deepEqual(split(text), { frozenBlocks: [], activeTail: text });
  }
  assert.ok(hasReferenceDefinitions("  [image]: /image.png"));
});
