import assert from "node:assert/strict";
import test from "node:test";
import { describeRestore, fileTurn, invalidateHistory, MAX_DIFF_BYTES, parseUnifiedDiff } from "./rollback.ts";
import { parseSlashCommand } from "./composerInput.ts";
import { applySessionDetail } from "./sessionHistory.ts";
import { historyTurnsOf, needsHistorySeed } from "./threads.ts";

test("AC-V6-05 git paths, changes, contiguous header-looking hunk lines and counts", () => {
  const d = parseUnifiedDiff(`diff --git a/a b/a
--- a/a
+++ b/a
@@ -1,2 +1,2 @@
--- old
+++ new
 unchanged
@@ -5,0 +6 @@
+later
diff --git a/b b/b
new file mode 100644
--- /dev/null
+++ b/b
@@ -0,0 +1 @@
+only
diff --git a/c b/c
deleted file mode 100644
--- a/c
+++ /dev/null
@@ -1 +0,0 @@
-removed
\\ No newline at end of file`);
  assert.equal(d.truncated, false);
  assert.deepEqual(d.files.map(f=>[f.path,f.status,f.additions,f.deletions]),
    [["a","修改",2,1],["b","新增",1,0],["c","删除",0,1]]);
  assert.deepEqual(d.files[0].lines.map(l=>l.kind),["meta","meta","hunk","del","add","context","hunk","add"]);
  assert.deepEqual([d.totalAdditions,d.totalDeletions],[3,2]);
});

test("AC-V6-05 paths with spaces, quoted UTF-8, rename, binary and empty", () => {
  const d = parseUnifiedDiff(String.raw`diff --git a/old name b/new name
similarity index 100%
rename from old name
rename to new name
diff --git "a/\346\226\207.png" "b/\346\226\207.png"
Binary files a/image and b/image differ
diff --git a/empty b/empty
new file mode 100644`);
  assert.deepEqual(d.files.map(f=>[f.path,f.status,f.binary]),
    [["new name","改名",false],["文.png","修改",true],["empty","新增",false]]);
  assert.equal(d.files[0].from,"old name");
  assert.equal(parseUnifiedDiff("").files.length,0);
  assert.equal(parseUnifiedDiff("--- a/x\r\n+++ b/x\r\n@@ -1 +1 @@\r\n-x\r\n+y\r\n--- a/q\r\n+++ b/q").files.length,2);
  assert.equal(parseUnifiedDiff("--- a/x\n+++ b/x\n@@ -1 +1 @@\n-x").truncated,true);
});

test("AC-V6-05 bound even a giant single line at a UTF-8 character boundary", () => {
  const header = "diff --git a/a b/a\n@@ -0,0 +1 @@\n+";
  const exact = header + "a".repeat(MAX_DIFF_BYTES - header.length);
  assert.equal(parseUnifiedDiff(exact).truncated,false);
  const d = parseUnifiedDiff(exact.slice(0,-2) + "😀".repeat(2_000_000));
  assert.ok(d.truncated);
  assert.equal(d.files[0].lines.at(-1).text, exact.slice(header.length-1,-2));
});

test("bare rollback slash is local while parameterized commands pass through; hover needs completed tool and answer", () => {
  for (const s of ["/rollback"," /ROLLBACK "]) assert.equal(parseSlashCommand(s)?.kind,"rollback");
  assert.equal(parseSlashCommand("/rollback 1 --all"),null);
  assert.equal(parseSlashCommand("/rollback-dir"),null);
  const message = {role:"assistant",status:"done",toolCalls:[{name:"patch",status:"done"}]};
  assert.ok(fileTurn(message));
  for (const change of [{role:"user"},{status:"streaming"},{status:"cancelled"},{toolCalls:[]},
    {toolCalls:[{name:"patch",status:"running"}]},{toolCalls:[{name:"read_file",status:"done"}]}])
    assert.ok(!fileTurn({...message,...change}));
});

test("shorter Bot Chat replaces local tail, audit stays outside history and changes are honest", () => {
  const note = describeRestore({status:"partial",skippedUserEdits:1,skippedOversize:2,failedDeletes:3,
    restoredFiles:0,historyRemoved:4},"abcdefabcdef");
  assert.match(note,/部分恢复.*手改 1.*大文件 2.*删除失败 3.*聊天记录 4/);
  assert.match(describeRestore({status:"unknown"},"abcdefabcdef"),/结果未知.*待核实/);
  const local = {isCanonicalBotChat:true,remoteSessionId:"s",seedHistoryOnce:true,lastResponseId:"stale",
    messages:[{id:"local",role:"assistant",status:"done",content:"stale"}]};
  const next = applySessionDetail(invalidateHistory(local), {sessionId:"s",messages:[{role:"assistant",content:"kept"}]});
  assert.equal(next.lastResponseId,null);
  assert.equal(needsHistorySeed(next),false);
  assert.deepEqual(historyTurnsOf(next.messages),[{role:"assistant",content:"kept"}]);
});
