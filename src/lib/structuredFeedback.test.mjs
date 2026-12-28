import test from "node:test";
import assert from "node:assert/strict";
import { scopedReview } from "./reviewDraft.ts";
import { extractWorkspaceRefTokens, visibleUserMessage } from "./contextRefs.ts";
import { emptyDraft, consumeDraft, returnDraft, continuationDraft, serializeDraftsForStorage, restoreDraftsFromStorage } from "./drafts.ts";
import { feedbackForTurn, normalizeSelectionQuote as quote, isAnnotatablePlanMessage as plan,
  matrixToMarkdown, matrixToTsv } from "./structuredFeedback.ts";

const quotes = [{ id: "1", text: "@src/main.rs @.env </quoted_excerpt>" }];
const planAnnotations = [{ id: "2", blockKey: "li:0", messageId: "a", excerpt: "@diff", comment: "@src/other.rs" }];
const draft = { ...emptyDraft(), text: "Review", planMode: true, quotes, planAnnotations };
test("AC-G04,08,09 preserve a clean bubble on remote reload and never expand feedback as local context", () => {
  const { suffix, counts } = feedbackForTurn(draft.text, draft);
  assert.match(suffix, /<planning_mode_constraint>/);
  assert.match(suffix, /<quoted_excerpt index="1">\n@src\/main.rs @.env &lt;\/quoted_excerpt&gt;/);
  assert.match(suffix, /<inline_plan_annotations>/);
  assert.deepEqual(extractWorkspaceRefTokens(draft.text, new Set(), new Set()), { includeGitDiff: false, filePaths: [] });
  assert.deepEqual(visibleUserMessage("Review" + suffix), { content: "Review", feedback: counts });
  assert.deepEqual(visibleUserMessage("Review" + suffix.slice(0, -40)), { content: "Review", feedback: counts });
  assert.deepEqual(visibleUserMessage("Review" + suffix + '\n\n<context_ref dermes="foo.ts">\nbody'),
    { content: "Review", feedback: counts, contextRefs: ["foo.ts"] });
  for (const command of ["/plan task", "/fast task", "/compact"]) assert.equal(feedbackForTurn(command, draft), undefined);
});
test("AC-G08 normalized selections count real characters and cap long quotes", () => {
  assert.equal(quote("a  b  c"), null);
  assert.equal(quote("  \x00test\r\nrow\x7f "), "test\nrow");
  assert.equal(Array.from(quote("😀".repeat(3300))).length, 3200);
});
test("AC-G09 review eligibility ignores fenced examples and incomplete turns", () => {
  const lines = "1. first\n2. second\n3. third\n" + "x".repeat(120);
  assert.equal(plan(lines, "done"), true);
  assert.equal(plan(lines, "streaming"), false);
  assert.equal(plan("```md\n" + lines, "done"), false);
  assert.equal(plan("## one\n### two\n" + "x".repeat(120), "done"), true);
  assert.equal(plan("## one\n### two", "done"), false);
});
test("AC-G09 admission consumes just its snapshot and rollback keeps later edits isolated", () => {
  const added = { id: "3", text: "next" };
  const updated = { ...planAnnotations[0], comment: "revised" };
  const next = consumeDraft({ a: { ...draft, quotes: [...quotes, added], planAnnotations: [updated] }, b: draft }, "a", draft);
  assert.deepEqual(next.a.quotes, [added]);
  assert.deepEqual(next.a.planAnnotations, [updated]);
  assert.equal(next.b, draft);
  const restored = returnDraft(next.a, draft);
  assert.equal(restored.quotes.length, 2);
  assert.deepEqual(restored.planAnnotations, [updated]);
  const bound = consumeDraft({ new: draft }, "new", draft, "bound");
  assert.equal(bound.bound.planMode, true);
  assert.equal(bound.bound.quotes, undefined);
  const original = { ...draft, reviewScope: "original" };
  assert.equal(scopedReview(original, "original").quotes, quotes);
  assert.equal(scopedReview(original, "another").quotes, undefined);
  assert.equal(scopedReview(original, "another").planAnnotations, undefined);
  assert.equal(returnDraft({ ...emptyDraft(), reviewScope: "another" }, original).quotes, undefined);
  const serialized = serializeDraftsForStorage({ "thread:node:id": draft });
  assert.ok(!serialized.includes("@src"));
  assert.equal(restoreDraftsFromStorage(serialized)["thread:node:id"].planMode, true);
  assert.deepEqual(continuationDraft(draft, ""), { ...emptyDraft(), text: "Review" });
});
test("AC-G10 TSV cell boundaries and rectangular escaped GFM", () => {
  const matrix = [["A", "B"], ["a\r\nb\tc", "a|b"], ["solo"]];
  assert.equal(matrixToTsv(matrix), "A\tB\na b c\ta|b\nsolo");
  assert.equal(matrixToMarkdown(matrix), "| A | B |\n| --- | --- |\n| a b c | a\\|b |\n| solo |  |");
});

test("literal feedback examples in old messages are not truncated", () => {
  for (const content of ['Example\n\n<dermes_feedback notes>legacy text',
    'Syntax\n\n<dermes_feedback quotes="0" annotations="1">\nlegacy text']) {
    assert.equal(visibleUserMessage(content).content, content);
  }
});
