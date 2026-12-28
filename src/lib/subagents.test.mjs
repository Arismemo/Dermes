import assert from "node:assert/strict";
import test from "node:test";
import { collaboration, editorOf, mergeChild, watchTail } from "./subagents.ts";
import { historyTurnsOf, sanitizeStoredThreads, settleTurn } from "./threads.ts";

function child(n, extra = {}) {
  return {
    key: "id:#" + n, subagentId: "#" + n, title: "同一目标", model: null,
    activeTool: "terminal", status: "running", summary: null, durationMs: null,
    depth: 1, verified: true, acceptingSteer: true, missedSteer: false, ...extra,
  };
}

test("AC-V6-07 同名子代理按 ID 更新，迟到的排队、启动及错误快照不能覆盖终态", () => {
  let rows = [child(1), child(2), child(3), child(2, { activeTool: "read_file" }),
    child(1, { status: "completed" }), child(1), child(1, { status: "failed" }),
    child(2, { status: "queued" }), child(3, { subagentId: "#2" })].reduce(mergeChild, []);
  assert.equal(collaboration(rows, true), "正在并行协作 · 2 个子代理运行中（1/3 已完成）");
  assert.deepEqual(rows.map(r=>r.subagentId), ["#1", "#2", "#3"]);
  assert.equal(rows[1].activeTool, "read_file");
  assert.equal(rows[0].activeTool, null);
  assert.equal(rows[0].verified, false);
  assert.doesNotMatch(collaboration(rows, false), /运行中/);
  for (const status of ["failed","timeout","interrupted","cancelled","error","ended"]) {
    const snapshot = mergeChild(rows, child(2, { status, missedSteer:true }));
    assert.equal(mergeChild(snapshot, child(2))[1].status, status);
    assert.equal(mergeChild(snapshot, child(2,{status}))[1].missedSteer,true);
  }
});

test("草稿仅留在当前消息内存，轨迹和插话副本不进入模型历史", () => {
  let rows = mergeChild([], child(1));
  const edit = editorOf(rows[0]);
  edit.write({ text: "独立文字", saved: ["排队副本"] });
  rows = mergeChild(rows, child(1,{ status:"interrupted", summary:"脱敏摘要" }));
  assert.equal(editorOf(rows[0]), edit);
  assert.notEqual(editorOf(mergeChild([], child(1))[0]), edit);
  const thread = settleTurn({id:"one",messages:[{
    id:"m", role:"assistant", status:"streaming", content:"汇总", subagents:rows,
  }]}, {messageId:"m",responseId:"r"});
  const raw = JSON.stringify([thread]);
  assert.doesNotMatch(raw, /独立文字|排队副本/);
  assert.deepEqual(historyTurnsOf(thread.messages), [{role:"assistant",content:"汇总"}]);
  assert.equal(editorOf(sanitizeStoredThreads(JSON.parse(raw))[0].messages[0].subagents[0]),undefined);
});

test("AC-V6-08 只有一份快照与一个 1500ms 定时器，收起后迟到请求不再显示或重启", async () => {
  let pending = [], timers = new Map(), visible = "";
  const start = () => watchTail({ requestId: "request", subagentId: "#2" },
    () => new Promise(resolve => pending.push(text=>resolve({available:true,text}))),
    v => { visible = v?.text ?? "失败"; },
    (run, ms) => { assert.equal(ms, 1500); timers.set(0,run); return 0; },
    key => timers.delete(key));
  const tick = () => new Promise(resolve=>setImmediate(resolve));
  const first = start();
  assert.equal(pending.length,1);
  first();
  const second = start();
  assert.equal(pending.length,1);
  pending.shift()("迟到结果");
  await tick();
  assert.equal(visible,"");
  assert.equal(pending.length,1);
  assert.equal(timers.size,0);
  const lines = Array.from({length:40},(_,i)=>String(i));
  pending.shift()(lines.join("\r\n")+"\r\n");
  await tick();
  assert.equal(visible,lines.slice(-30).join("\n"));
  assert.equal(timers.size,1);
  const action = timers.get(0);
  timers.clear();
  void action();
  pending.shift()(lines.join("\n"));
  await tick();
  assert.equal(visible,lines.slice(-30).join("\n"));
  second();
  assert.equal(timers.size,0);
  void action();
  assert.equal(pending.length,0);
});
