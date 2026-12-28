import test from "node:test";
import assert from "node:assert/strict";
import { buildSiblingBaseThread as rewrite, collapseSiblingThreadsForSidebar as collapse,
  getTurnVariantCarousel as carousel, editableTurn, sameGroup } from "./turnVariants.ts";
import { forkThreadAt } from "./threads.ts";

const pair = (id,createdAt) => ["user","assistant"].map(role => ({
  role, id:id+role, createdAt, status:"done", content:id, responseId:"old",
}));
const source = {id:"one",noTools:true, profileId:"p",botId:"b",remoteSessionId:"original",title:"test",updatedAt:1,
  messages:[...pair("first",1),...pair("second",2)]};
test("isolated variants, stable nested positions and explicit forks", () => {
  const {updatedSource:a,siblingBase:b}=rewrite(source,2,"two",3);
  assert.equal(source.branchGroupId,undefined);
  assert.equal(a.remoteSessionId,"original");
  assert.equal(a.messages.length,4);
  assert.equal(b.remoteSessionId,null);
  assert.equal(b.noTools,true);
  assert.equal(b.lastResponseId,null);
  assert.equal(b.seedHistoryOnce,true);
  assert.deepEqual(b.messages,source.messages.slice(0,2));
  b.messages.push(...pair("replacement",3),...pair("later",4));
  const c=rewrite(b,4,"three",5).siblingBase;
  c.messages.push(...pair("last",5));
  const d=rewrite(a,0,"four",6).siblingBase;
  assert.equal(d.messages.length,0);
  d.messages.push(...pair("new",6));
  const rows=[a,b,c,d];
  assert.equal(carousel(rows,c,0).total,2);
  assert.equal(carousel(rows,b,2).total,2);
  assert.equal(carousel(rows,c,4).prevThreadId,b.id);
  assert.equal(carousel(rows,c,2).prevThreadId,a.id);
  assert.deepEqual(collapse(rows,"two"),[b]);
  assert.deepEqual(collapse([{...a,branchViewedAt:7},b,c,d],null).map(t=>t.id),["one"]);
  assert.equal(collapse([...rows,forkThreadAt(c,c.messages[1].id,"fork",7)],null).length,2);
  assert.equal(rewrite({...source,remoteSessionId:null},2,"other",7).siblingBase.lastResponseId,null);
});
test("same group name cannot cross node, bot, roundtable or standalone boundaries", () => {
  const a={...source,branchGroupId:"group"};
  for (const extra of [{botId:"other"},{profileId:"other"},{participantBotIds:["a","b"]},{branchGroupId:undefined}]) {
    const b={...a,id:"other",...extra};
    assert.equal(sameGroup(a,b),false);
    assert.equal(collapse([a,b],null).length,2);
    assert.equal(carousel([a,b],a,0),null);
  }
  for (const extra of [{readOnly:true},{archived:true},{participantBotIds:["a"]},{pausedUnknown:{}}])
    assert.equal(editableTurn({...a,...extra},0),false);
});
