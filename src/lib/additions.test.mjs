import assert from "node:assert/strict";
import test from "node:test";
import { makeAnchor, validAnchor, updateAddition, markUndelivered } from "./additions.ts";
import { refreshedMessages } from "./sessionHistory.ts";
import { sanitizeStoredThreads } from "./threads.ts";

const q = {id:"q",role:"user",content:"问题",status:"done"};
const a = content => ({id:"a",role:"assistant",content,status:"done"});
const note = (id, prefix = "原回答") => ({id, text:"今天天气如何", anchor:makeAnchor(prefix),status:"accepted"});
const steer = id => ({ ...q, id, content:note(id).text, steer:true });

test("same text, reversed late receipts, failed id only, unprocessed wins", () => {
  let rows = [];
  for (const id of ["1","2","3"]) rows = updateAddition(rows,{...note(id),status:"pending"});
  rows = updateAddition(rows,note("3"));
  rows = updateAddition(rows,{...note("2"),status:"failed"});
  rows = markUndelivered(rows,note("1").text,"r");
  rows = updateAddition(updateAddition(rows,note("3")),note("1"));
  assert.deepEqual(rows.map(a=>[a.id,a.status]),[["1","accepted"],["3","undelivered"]]);
  assert.equal(rows[0].anchor.offset,3);
});

test("reopen after interruption retains offset, unconfirmed and mismatched prefixes stay honest", () => {
  const message = {...a("原回答"),status:"streaming",additions:[{...note("1"),status:"pending"}]};
  const [t] = sanitizeStoredThreads([{id:"t",messages:[q,message]}]);
  assert.equal(t.messages[1].status,"cancelled");
  const added = t.messages[1].additions[0];
  assert.equal(added.status,"failed");
  assert.ok(validAnchor("原回答天气",added));
  assert.ok(!validAnchor("错回答天气",added));
  assert.ok(!validAnchor("",added));
});

test("remote split, merged, trailing steer and older snapshots preserve one full body and next turn", () => {
  const first = a("原回答");
  const full = a("原回答\n\n天气回复");
  const tail = [{...q,content:"下一个问题"},a("后续")];
  for (const remote of [[q,first,steer("s"),a("\n\n天气回复"),...tail],
    [q,first,steer("s"),full,...tail],[q,full,steer("s"),...tail],[q,full,...tail]]) {
    const local = [q,{...first,additions:[note("s")]}];
    const merged = refreshedMessages(local,remote);
    assert.deepEqual(merged.map(m=>m.content), [q.content,full.content,...tail.map(m=>m.content)]);
    assert.deepEqual(merged[1].additions,local[1].additions);
    assert.equal(merged[1].id,"a");
    assert.deepEqual(refreshedMessages(merged,remote),merged);
    assert.deepEqual(refreshedMessages(merged,[q,first]),merged);
    assert.equal(local[1].content,first.content);
  }
});

test("remote-only rows retain order and repeated notes, legacy notes never gain guessed anchors", () => {
  const remote = [q,a("一"),steer("s"),a("二"),steer("t"),a("三")];
  assert.deepEqual(refreshedMessages([],remote).map(m=>m.content),remote.map(m=>m.content));
  const [t] = sanitizeStoredThreads([{id:"t",messages:[q,{...a("一二三"),steeredNotes:["备注"]}]}]);
  assert.equal(t.messages[1].additions[0].anchor,undefined);
  const changed = refreshedMessages([q,{...a("原回答"),additions:[note("s")]}],[q,a("另一版"),steer("s")]);
  assert.equal(changed[1].additions[0].anchor,undefined);
  assert.equal(changed[1].content,"原回答");
});

test("local and independent remote steers share a turn without swallowing later replies", () => {
  const local = [q,{...a("原回答"),additions:[note("1")]}];
  const remote = [q,a("原回答"),steer("s"),a("天气回复"),
    {...steer("other"),content:"远端插话"},a("远端回复")];
  const merged = refreshedMessages(local,remote);
  assert.deepEqual(merged.map(m=>m.content), ["问题","原回答天气回复","远端插话","远端回复"]);
  assert.equal(merged[2].steer,true);
  assert.deepEqual(refreshedMessages(merged,remote),merged);
  const changed = refreshedMessages(local,[q,a("版本不同"),...remote.slice(2)]);
  assert.deepEqual(changed.map(m=>m.content), ["问题","原回答","天气回复","远端插话","远端回复"]);
  assert.equal(changed[1].additions[0].anchor,undefined);
});

test("native unmarked steer requires a matching anchor, text and full reply, including cached echoes", () => {
  const first = a("原回答还有一段");
  const full = {...a(first.content+"\n\n天气回复"),additions:[note("s")]};
  const unmarked = {...steer("s"),steer:false};
  const remote = [q,first,unmarked,a("天气回复")];
  const local = [q,full];
  assert.deepEqual(refreshedMessages(local,remote),local);
  const cached = [...local,{...unmarked,id:"rm_2"},{...a("天气回复"),id:"rm_3"}];
  assert.deepEqual(refreshedMessages(cached,remote),local);
  const next = [...remote,unmarked,a("真正的下一轮")];
  const merged = refreshedMessages(cached,next);
  assert.deepEqual(merged.map(m=>m.content),["问题",full.content,unmarked.content,"真正的下一轮"]);
  assert.deepEqual(refreshedMessages(merged,next),merged);
  assert.equal(refreshedMessages(local,[q,first,unmarked,a("不同回复")]).length,4);
  assert.equal(refreshedMessages([q,{...full,additions:[note("s","错误前缀")]}],remote).length,4);
  assert.equal(refreshedMessages([q,{...full,additions:[{...note("s"),anchor:undefined}]}],remote).length,4);
  assert.equal(refreshedMessages([],remote).length,4);
});

test("multiple same-text unmarked native steers fold once in submission order", () => {
  const ask = {...steer("s"),steer:false};
  const answer = {...a("原回答\n\n天气回复\n\n晴天"),additions:[note("1"),note("2","原回答\n\n天气")]};
  const remote = [q,a("原回答"),ask,a("天气回复"),ask,a("晴天")];
  assert.deepEqual(refreshedMessages([q,answer],remote),[q,answer]);
});
