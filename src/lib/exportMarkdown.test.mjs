import { test } from "node:test";
import assert from "node:assert/strict";
import { serializeThreadToMarkdown, archiveTitle } from "./exportMarkdown.ts";
import { makeAnchor } from "./additions.ts";
import { estimate } from "./context.ts";
import { parseSlashCommand } from "./composerInput.ts";

test("M11 commands are local when bare, and pass through when arguments are supplied", () => {
  for (const s of ["/ctx", " /Context "]) assert.equal(parseSlashCommand(s)?.kind, "context");
  for (const s of ["/export", " /EXPORT "]) assert.equal(parseSlashCommand(s)?.kind, "export");
  assert.equal(parseSlashCommand("/ctx unexpected"), null);
  assert.equal(parseSlashCommand("/EXPORT ../path"), null);
  assert.equal(parseSlashCommand("/contextual"), null);
});

test("local estimates keep usage separate and hidden categories unknown", () => {
  assert.deepEqual(estimate([]).counts, [null, null, null, null, null]);
  assert.equal(estimate([{content:"ok",usage:{inputTokens:999,sessionTotal:true}}]).used, null);
  const r = estimate([{content:"hello",usage:{inputTokens:11}}, {content:"ok",usage:{inputTokens:900},
    toolCalls:[{arguments:"{}",output:"result!"}]}]);
  assert.equal(r.used, 900);
  assert.deepEqual(r.counts,[null,null,null,2,3]);
  assert.equal(r.local, true);
});

test("AC-V6-11 archive keeps visible order while excluding input, audit, approval and child private fields", () => {
  const md = serializeThreadToMarkdown({title:"审查",botId:"coder",workingDir:"PRIVATE",sessionKey:"PRIVATE",
    rollbackNotes:["PRIVATE"],recoveredApprovals:["PRIVATE"],messages:[
      {role:"user",content:"question\n\n<attached_file name=\"xx\">PRIVATE</attached_file>",contextRefs:["src/a.ts","diff",".env"],
        attachedFiles:["PRIVATE"],images:["PRIVATE"]},
      {role:"assistant",authorBotName:"评审",authorBotId:"writer",content:"firstsecondthird",status:"done",
        reasoning:"thought\napi_key=PRIVATE\nvisible",toolCalls:[{name:"patch",arguments:"PRIVATE",output:"PRIVATE"}],
        additions:[{text:"middle1",status:"accepted",anchor:makeAnchor("first")},
          {text:"middle2",status:"accepted",anchor:makeAnchor("firstsecond")},{text:"late",status:"undelivered",error:"PRIVATE"}],
        subagents:[{title:"检查",status:"running",key:"PRIVATE",subagentId:"PRIVATE",summary:"PRIVATE",tail:"PRIVATE",steer:"PRIVATE"}],
        pendingApproval:{commandPreview:"PRIVATE"},approvalHistory:["PRIVATE"],errorMessage:"PRIVATE"},
      {role:"user",content:"next\n\n<context_ref dermes=\"file\">PRIVATE",steer:true},
      {role:"assistant",content:"result",status:"cancelled",steeredNotes:["legacy"]},
      {role:"system",content:"PRIVATE"},
    ]},new Date(0),"Mock");
  for (const s of ["审查","1970-01-01","Mock","@coder","@writer","@src/a.ts","@diff","<details>","thought",
    "visible","patch","子代理 #1","已停止跟踪","</details>","legacy"]) assert.ok(md.includes(s), s);
  assert.match(md,/question.*first.*middle1.*second.*middle2.*third.*late.*next.*result/s);
  assert.doesNotMatch(md,/PRIVATE|\.env|<context_ref|attached_file/);
});

test("untrusted HTML, code fences, private keys and data URLs cannot escape into the archive", () => {
  assert.doesNotMatch(archiveTitle("Bearer PRIVATE"),/PRIVATE/);
  const md = serializeThreadToMarkdown({title:"</summary>\n# title",messages:[
    {role:"assistant",status:"done",reasoning:"````\n</details>\n<script>alert(1)</script>",
      content:"before\n-----BEGIN RSA PRIVATE KEY-----\nPRIVATE\n-----END RSA PRIVATE KEY-----\nafter\n```"},
    {role:"user",content:"data:image/png;base64,PRIVATE\nsk-PRIVATE123456\nlast"}
  ]});
  assert.match(md,/`````\n````\n<\/details>.*\n`````\n\n<\/details>/s);
  assert.doesNotMatch(md,/PRIVATE|^# <\/summary>/m);
  assert.match(md,/before.*after.*last/s);
});

test("an addition inside a redacted field cannot split the following paragraph", () => {
  const md = serializeThreadToMarkdown({ title: "test", messages: [{
    role: "assistant", status: "done", content: "Authorization: PRIVATE\nNext paragraph",
    additions: [{ text: "update", status: "accepted", anchor: makeAnchor("Authorization") }],
  }] });
  assert.match(md, /\[已隐藏敏感内容\].*update.*Next paragraph/s);
  assert.doesNotMatch(md, /PRIVATE/);
});

test("a note inside a PEM header stays before text following the closing marker", () => {
  const md = serializeThreadToMarkdown({ title: "test", messages: [{
    role: "assistant", status: "done",
    content: "Intro -----BEGIN PRIVATE KEY-----\nPRIVATE\n-----END PRIVATE KEY-----after",
    additions: [{ text: "update", status: "accepted", anchor: makeAnchor("Intro -----BEGIN") }],
  }] });
  assert.match(md, /Intro \[已隐藏私钥\].*update.*after/s);
  assert.doesNotMatch(md, /PRIVATE/);
});

test("an inline note cannot split a PEM into unfiltered fragments", () => {
  const prefix = "-----BEGIN PRIVATE KEY-----\nPRIVATE";
  const md = serializeThreadToMarkdown({ title: "safe", messages: [{role: "assistant",status: "done",
    content: prefix + "PAYLOAD\n-----END PRIVATE KEY-----\nafter", additions: [
      {text:"update",status:"accepted",anchor:makeAnchor(prefix)}]}]});
  assert.match(md,/update.*after/s);
  assert.doesNotMatch(md,/PRIVATE|PAYLOAD/);
});

test("Markdown export localizes headings, trace labels and redaction markers for English and Japanese", () => {
  const sample = {
    title: "",
    botId: "coder",
    messages: [
      {
        role: "user",
        content: "Authorization: Bearer SECRET_TOKEN_123",
        contextRefs: ["src/lib/i18n.ts"],
        attachedFiles: ["a.txt"],
        pastedSnippets: [{ id: "p1", content: "line 1\nline 2", preview: "line 1", lineCount: 2, truncated: true }],
      },
      {
        role: "assistant",
        status: "cancelled",
        reasoning: "check inputs",
        toolCalls: [{ name: "read_file", status: "done" }],
        subagents: [{ title: "audit", status: "completed", key: "k1" }],
        usage: { inputTokens: 120, outputTokens: 45, sessionTotal: true },
        content: "-----BEGIN PRIVATE KEY-----\nSECRET\n-----END PRIVATE KEY-----\ndone",
      },
    ],
  };

  assert.equal(archiveTitle(""), "Dermes 对话记录");
  assert.equal(archiveTitle("", "en"), "Dermes Conversation");
  assert.equal(archiveTitle("", "ja"), "Dermes 会話ログ");

  const en = serializeThreadToMarkdown(sample, new Date(0), undefined, "en");
  for (const token of [
    "# Dermes Conversation",
    "- Exported: 1970-01-01T00:00:00.000Z",
    "- Space: Current Node",
    "### User",
    "> References: `@src/lib/i18n.ts`",
    "> Attachments · 1 (file contents and images omitted)",
    "<summary>Pasted snippet · 2 lines</summary>",
    "[REDACTED]",
    "#### Reasoning",
    "- Tool read\\_file · Finished",
    "- Subagent #1 · audit · Complete",
    "(session total)",
    "<summary>Execution trace</summary>",
    "[REDACTED PRIVATE KEY]",
    "> Stopped",
  ]) {
    assert.ok(en.includes(token), `Missing English export token: ${token}`);
  }
  assert.doesNotMatch(en, /SECRET|Dermes 对话记录|思考过程|执行轨迹/);

  const ja = serializeThreadToMarkdown(sample, new Date(0), undefined, "ja");
  for (const token of [
    "# Dermes 会話ログ",
    "- 書き出し日時：1970-01-01T00:00:00.000Z",
    "- スペース：現在のノード",
    "### ユーザー",
    "<summary>貼り付けテキスト · 2 行</summary>",
    "[機密情報を非表示]",
    "#### 思考過程",
    "<summary>実行履歴</summary>",
    "[秘密鍵を非表示]",
    "> 停止済み",
  ]) {
    assert.ok(ja.includes(token), `Missing Japanese export token: ${token}`);
  }
  assert.doesNotMatch(ja, /SECRET/);
});
