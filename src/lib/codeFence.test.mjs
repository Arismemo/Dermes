import assert from "node:assert/strict";
import test from "node:test";
import { classifyCodeFenceLanguage as classify } from "./codeFence.ts";

test("unlabeled fences, output, logs and plain text skip Prism", () => {
  for (const raw of [undefined, null, "", "  ", "text", "txt", "plain", "PlainText", "raw",
    "log", " LOGS ", "ascii", "tree", "output", "console"]) {
    assert.deepEqual(classify(raw), {
      displayLabel: raw?.trim().toLowerCase() || "text",
      highlightLanguage: null,
    });
  }
});

test("aliases select the grammar without changing the displayed language", () => {
  for (const [alias, grammar] of Object.entries({
    rs: "rust", py: "python", rb: "ruby", sh: "bash", shell: "bash", zsh: "bash",
    yml: "yaml", md: "markdown", js: "javascript", ts: "typescript",
    dockerfile: "docker", objc: "objectivec",
  })) {
    assert.deepEqual(classify(" " + alias.toUpperCase() + " "), {
      displayLabel: alias, highlightLanguage: grammar,
    });
  }
  for (const name of ["tsx", "rust", "my-lang", "constructor"]) {
    assert.deepEqual(classify(name), { displayLabel: name, highlightLanguage: name });
  }
});
