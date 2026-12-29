import assert from "node:assert/strict";
import test from "node:test";
import { searchThreadBodies } from "./fullTextSearch.ts";

const thread = (id, ...messages) => ({ id, messages });
const search = (threads, rawQuery = "BCM89586", opts = {}) =>
  searchThreadBodies({ threads, rawQuery, excludeThreadIds: new Set(), ...opts });

test("short queries and commands stay out of body results", () => {
  for (const query of ["", "  ", "中", "🌱", " /models"]) {
    assert.deepEqual(search([thread("x", { content: query })], query), []);
  }
});

test("newest message wins, including a collapsed pasted card", () => {
  const t = thread("x", { content: "old bcm89586" }, { content: "plain",
    pastedSnippets: [{ content: "new\nBCM89586 status" }] });
  assert.deepEqual(search([t], " bcm89586 "), [{ thread: t, matchedQuery: "bcm89586", snippet: "new BCM89586 status" }]);
});

test("never expose wrappers, attached files or hidden fields in excerpts", () => {
  for (const tag of ["context_private", "attached_file", "pasted_text", "quoted_excerpt",
    "planning_mode_constraint", "inline_plan_annotations"]) {
    const t = thread(tag, { content: "visible <" + tag + "> secret", reasoning: "secret", attachedFiles: ["secret"] });
    assert.equal(search([t], "secret").length, 0);
    assert.equal(search([t], "visible")[0].snippet, "visible");
  }
});

test("title exclusion, ten result cap and hard character bound", () => {
  const rows = Array.from({ length: 20 }, (_, i) => thread(i, { content: "BCM89586" }));
  const hits = search(rows, undefined, { excludeThreadIds: new Set([0]), limit: 20 });
  assert.equal(hits.length, 10);
  assert.equal(hits[0].thread.id, 1);
  assert.deepEqual(search(rows, undefined, { maxScannedChars: 7 }), []);
  const prefix = "x".repeat(16380);
  assert.equal(search([thread("x", { content: prefix + "BCM89586" })]).length, 1);
  assert.equal(search([thread("x", { content: prefix + "<context_file>BCM89586" })]).length, 0);
});
