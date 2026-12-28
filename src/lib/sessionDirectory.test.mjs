import test from "node:test";
import assert from "node:assert/strict";
import { accessDenied, emptyDirectory, hiddenIds, mergePage, PAGE_SIZE } from "./sessionDirectory.ts";
import { historyRows, refreshedMessages, scopeKey } from "./sessionHistory.ts";

test("AC-09 两栏三页含全内部页，隐藏跨页保持，置顶去重，失败原位续读", () => {
  for (const bot of ["default", "coder"]) {
    const hidden = hiddenIds([], scopeKey("p", bot, "53"));
    let entry = emptyDirectory;
    const row = n => ({ id: String(n), title: String(n), updatedAtMs: n, source: "api_server" });
    for (const offset of [0, 50, 100]) {
      assert.equal(entry.nextOffset, offset);
      const sessions = offset === 0 ? [] : Array.from({length: offset === 50 ? 50 : 8}, (_, i) => row(offset+i));
      if (offset === 100) {
        const failed = mergePage(entry, {status:"error",error:"timeout"}, offset, bot);
        assert.equal(failed.rows, entry.rows);
        assert.equal(failed.retryOffset, offset);
        entry = failed;
        sessions.push(row(51));
      }
      entry = mergePage(entry, {status:"ok", sessions, nextOffset:offset+PAGE_SIZE, hasMore:offset<100}, offset, bot);
    }
    assert.equal(entry.rows.length, 58);
    const rows = historyRows("p",bot,entry.rows,[],hidden);
    assert.equal(rows.length,57);
    assert.equal(rows[0].remoteSessionId,"107");
    assert.ok(!rows.some(t => t.remoteSessionId==="53"));
    assert.equal(entry.hasMore,false);
  }
  const ids = hiddenIds(Array.from({length:505}, (_,i) => String(i)), "10");
  assert.equal(ids.length,500);
  assert.equal(ids.at(-1),"10");
  assert.ok(!ids.includes("4"));
});

test("AC-06 拒绝与空页、路由、异常区分，拒绝后只保留本地缓存", () => {
  const old = {...emptyDirectory,rows:[{id:"old"}]};
  for (const status of ["unauthorized","unrouted","unsupported","error"]) {
    const entry = mergePage(old, {status}, 50, "coder");
    assert.equal(entry.status,status);
    assert.ok(entry.error);
    assert.equal(accessDenied(entry), ["unauthorized","unrouted"].includes(status));
    if (accessDenied(entry)) assert.deepEqual(entry.rows,[]);
    if (status === "unauthorized") {
      const retry = mergePage(entry,{status:"error",error:"timeout"},0,"coder");
      assert.equal(accessDenied(retry),true);
      assert.match(retry.error,/timeout/);
      assert.equal(accessDenied(mergePage(retry,{status:"ok",sessions:[],hasMore:false,nextOffset:50},0,"coder")),false);
    }
  }
  assert.equal(mergePage(old,{status:"ok",sessions:[],hasMore:true,nextOffset:50},50,"coder").status,"error");
});

test("主对话只追加新消息，旧快照与重复拉取不覆盖已读内容", () => {
  const remote = ["a","ok","a","ok","new"].map((content,i) =>
    ({role:i%2?"assistant":"user",id:String(i),content,createdAtMs:i}));
  const local = refreshedMessages([],remote.slice(0,2),true);
  const merged = refreshedMessages(local,remote,true);
  assert.equal(merged.length,5);
  assert.equal(merged[0],local[0]);
  assert.equal(refreshedMessages(merged,remote,true),merged);
  assert.equal(refreshedMessages(merged,remote.slice(0,2),true),merged);
});

test("不透明游标与历史归属按分身传递，原生挂载解除来源限制但保留服务端只读和未决状态", async () => {
  const { applySessionDetail } = await import("./sessionHistory.ts");
  const first = mergePage(emptyDirectory,{status:"ok",hasMore:true,nextOffset:50,nextCursor:"opaque",canonicalSessionId:"hidden",sessions:[]},0,"coder");
  assert.equal(first.nextCursor,"opaque");
  const page = mergePage(first,{status:"ok",hasMore:false,nextOffset:100,sessions:[{id:"d",source:"desktop"}]},50,"coder");
  assert.equal(page.nextCursor,undefined);
  assert.equal(page.canonicalSessionId,"hidden");
  const [desk] = historyRows("node","coder",page.rows,[],[]);
  assert.equal(desk.readOnly,true);
  const pausedUnknown={sessionId:"owner",admissionId:"turn",executionGeneration:82};
  const native = applySessionDetail(desk,{messages:[],sessionId:"owner",readOnly:false,pausedUnknown});
  assert.equal(native.readOnly,false);
  assert.equal(native.remoteSessionId,"owner");
  assert.equal(native.botId,"coder");
  assert.deepEqual(native.pausedUnknown,pausedUnknown);
  assert.equal(applySessionDetail(native,{messages:[],sessionId:"owner",readOnly:true}).readOnly,true);
  assert.equal(applySessionDetail(native,{messages:[]}).readOnly,true);
  assert.equal(desk.remoteSessionId,"d");
});
