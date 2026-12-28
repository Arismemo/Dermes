import test from "node:test";
import assert from "node:assert/strict";
import { evaluatePlainTextPaste as paste, pastedSnippets, toStoredPastedSnippets } from "./pastedSnippets.ts";
import { buildPrompt, MAX_TEXT_BYTES } from "./attachments.ts";
import { visibleUserMessage } from "./contextRefs.ts";
import { serializeThreadToMarkdown } from "./exportMarkdown.ts";

test("paste boundaries, bypass and safety", () => {
  for (const s of ["a\n".repeat(16)+"x", "x".repeat(1199)]) assert.equal(paste(s,0).kind,"inline");
  for (const s of ["a\r\n".repeat(17)+"x", "x".repeat(1200)]) {
    assert.equal(paste(s,7).kind,"collapse");
    assert.equal(paste(s,8).kind,"blocked");
    assert.equal(paste(s,8,true).kind,"inline");
  }
  for (const s of ["-----BEGIN RSA PRIVATE KEY-----","漢".repeat(70000)]) {
    for (const bypass of [false,true]) assert.equal(paste(s,0,bypass).kind,"blocked");
  }
});

test("full wire payload, bounded local history and safe Markdown", () => {
  const text="token=fixture\n".padEnd(MAX_TEXT_BYTES,"x");
  const a=paste(text,0).attachment;
  const request=buildPrompt("review",[a]);
  assert.ok(request.includes(text));
  assert.equal(pastedSnippets([a])[0].content,text);
  const msg=visibleUserMessage(request);
  assert.deepEqual(msg.pastedSnippets[0].content,toStoredPastedSnippets([a])[0].content);
  assert.equal(msg.pastedSnippets[0].content.length,24000);
  assert.equal(msg.pastedSnippets[0].truncated,true);
  const md=serializeThreadToMarkdown({title:"test",messages:[{role:"user",...msg}]});
  assert.match(md,/<details><summary>粘贴片段/);
  assert.match(md,/已隐藏敏感内容/);
  assert.doesNotMatch(md,/fixture|pasted_text/);
});
