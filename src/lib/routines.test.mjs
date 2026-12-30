import test from "node:test";
import assert from "node:assert/strict";
import { refreshedMessages, refusedQuestion } from "./sessionHistory.ts";
import { historyTurnsOf, sanitizeStoredThreads } from "./threads.ts";
import { completedPairs } from "./apiErrors.ts";
import { editableTurn } from "./turnVariants.ts";
import { defaultTranslator } from "./i18n.ts";
import { failedPreview, refusalText, sessionRefusal, remoteModelOverride, shouldSwitchModel } from "./sessionRecovery.ts";
import { jobTime, lastFailed, runFeedback, terminal } from "./routines.ts";
import { noticeFor } from "./nativeBridge.ts";

const text = "⚠️ identical";
const user = { id:"u", role:"user", content:text, createdAt:10, status:"done" };
const alert = { id:"80", remoteRowId:"80", role:"user", content:text, createdAtMs:20,
  presentation:"notice", displayKind:"internal_notification", producer:"cron", notificationCategory:"diagnostic" };
const answer = { id:"a", role:"assistant", status:"done", content:"ok" };

test("legacy canonical shards upgrade in place and repeated broadcasts do not duplicate a notice", () => {
  const old = [{...user,id:"rm_0"}];
  const rows = refreshedMessages(old,[alert,alert],true);
  assert.equal(rows.length,1);
  assert.equal(rows[0].presentation,"notice");
  assert.equal(rows[0].remoteRowId,"80");
  assert.equal(rows[0].producer,"cron");
  assert.equal(refreshedMessages(rows,[alert],true),rows);
  const [cache] = sanitizeStoredThreads([{id:"main",messages:[{...rows[0],display_metadata:{secret:true}}]}]);
  assert.equal(cache.messages[0].display_metadata,undefined);
});

test("duplicate words, stale snapshots, local failures, attachments and steers preserve authored rows", () => {
  const local = [{...user,images:["img"]},{...answer,status:"error"}, {...user,id:"n",steer:true},
    {...user,id:"rm_2",remoteRowId:"80"}];
  const merged = refreshedMessages(local,[alert]);
  assert.deepEqual(merged.slice(0,3),local.slice(0,3));
  assert.equal(merged[3].presentation,"notice");
  assert.deepEqual(refreshedMessages(merged, [alert]),merged);
  const first = refreshedMessages(local.slice(0,2),[alert]);
  assert.equal(first.length,3);
  assert.deepEqual(first.slice(0,2),local.slice(0,2));
  const both = refreshedMessages([], [{...alert,remoteRowId:"79",presentation:"user"},alert]);
  assert.deepEqual(both.map(m=>m.presentation),["user","notice"]);
  const legacy = [{...user, id:"rm_0"}, {...user, id:"rm_1", createdAt:20}];
  const distinct = refreshedMessages(legacy, [{...alert, createdAtMs:10, remoteRowId:"79", presentation:"user"}, alert],true);
  assert.deepEqual(distinct.map(m => m.presentation), ["user", "notice"]);
  assert.equal(historyTurnsOf(both).length,1);
  assert.equal(editableTurn({messages:[both[1],answer]},0),false);
  assert.equal(completedPairs([both[1],answer]).length,0);
  assert.equal(refusedQuestion({messages:[both[1],{...answer,status:"error"}]}),"");
});

test("session refusal preserves local binding and drafts without poisoning another bot or the directory", () => {
  const thread = {id:"main",profileId:"node",botId:"biz",remoteSessionId:"same",messages:[user],draft:"keep"};
  const error = {operation:"session.resume",profileId:"node",botId:"biz",reason:"storage_unavailable",code:4001};
  const result = failedPreview(thread,error);
  assert.equal(result.readOnly,true);
  assert.equal(result.remoteSessionId,"same");
  assert.equal(result.draft,"keep");
  assert.equal(result.messages,thread.messages);
  assert.equal(failedPreview({...thread,botId:"other"},error),null);
  assert.equal(failedPreview(thread,{...error,operation:"session.list"}),null);
  assert.equal(sessionRefusal(error,"other","biz"),null);
  assert.doesNotMatch(refusalText({...error,reason:"invalid_params"},defaultTranslator),/storage_unavailable|存储/);
});

test("explicit reset reaches the server for a remote-only route, effort changes do not reset it", () => {
  const remote = remoteModelOverride("legacy","g","astra","a");
  assert.equal(shouldSwitchModel(null,false,null,remote),true);
  assert.equal(shouldSwitchModel(null,true,null,remote),false);
  assert.equal(remoteModelOverride("astra","a","astra","a"),null);
  assert.equal(shouldSwitchModel(null,false,null,remoteModelOverride("same","g","same","a")),true);
});

test("lifecycle, time offsets and trigger confirmation do not imply successful execution", () => {
  const job = {state:"completed",lastStatus:"error"};
  assert.equal(terminal(job),true);
  assert.equal(lastFailed(job),true);
  assert.equal(jobTime("1800000000","Asia/Shanghai","en"), jobTime("1800000000000","Asia/Shanghai","en"));
  assert.equal(jobTime("2026-12-28T09:00:00+08:00","Asia/Shanghai","en"), jobTime("2026-12-28T01:00:00Z","Asia/Shanghai","en"));
  assert.equal(runFeedback(null,true),"accepted");
  assert.equal(runFeedback(null,false),"scheduled");
  assert.equal(runFeedback("skipped",true),"skipped");
});

test("desktop notifications exclude server text, URLs, paths and inferred prompt-based titles", () => {
  const event = {kind:"routine",diagnostic:true,botId:"coder",preview:"private",jobName:"https://secret /private"};
  assert.equal(noticeFor("off",event,defaultTranslator),null);
  const notice = noticeFor("all",event,defaultTranslator);
  assert.match(notice.body,/@coder/);
  assert.doesNotMatch(JSON.stringify(notice),/secret|private/);
});
