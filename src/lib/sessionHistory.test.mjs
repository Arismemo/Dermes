import test from "node:test";
import assert from "node:assert/strict";
import { collectSessions, historyRows, sessionThread, refreshedMessages, scopeKey, sidebarLayout, defaults } from "./sessionHistory.ts";
import { sanitizeStoredThreads } from "./threads.ts";

const row = (id, source = "api_server", updatedAtMs = 1) => ({ id, source, title: id, updatedAtMs, messageCount: 0 });
test("读取完整窗口，去掉跨页置顶重复项，保留更新版本和空会话", async () => {
  const offsets = [];
  const sessions = await collectSessions(async offset => {
    offsets.push(offset);
    return { sessions: [row("pinned", "desktop", offset), ...Array.from({ length: 200 }, (_, i) => row(String(offset + i), "cli", offset + i))],
      nextOffset: offset < 2000 ? offset + 200 : null };
  }, () => false);
  assert.equal(sessions.length, 2201);
  assert.equal(sessions[0].id, "2199");
  assert.equal(sessions.find(r => r.id === "pinned").updatedAtMs, 2000);
  assert.equal(offsets.length, 11);
});

test("不把 401、重复页、切换后的旧响应当成成功结果", async () => {
  await assert.rejects(collectSessions(async () => { throw Error("401"); }, () => false), /401/);
  await assert.rejects(collectSessions(async () => ({ sessions: [], nextOffset: 0 }), () => false), /分页/);
  let cancelled = false;
  assert.deepEqual(await collectSessions(async () => {
    cancelled = true;
    return { sessions: [row("old")], nextOffset: 200 };
  }, () => cancelled), []);
});

test("同 id 依节点与分身隔离，隐藏、撤权、来源决定可见性和只读状态", () => {
  const rows = ["desktop", "cli", "local", "api_server", "cron", "bot_room"].map(id => row(id, id));
  const a = sessionThread("one", "a", rows[0]);
  const b = sessionThread("one", "b", rows[0]);
  const other = sessionThread("two", "a", rows[0]);
  assert.equal(new Set([a.id, b.id, other.id]).size, 3);
  assert.equal(new Set([a.sessionKey, b.sessionKey, other.sessionKey]).size, 3);
  const hidden = [scopeKey("one", "a", "desktop")];
  assert.equal(historyRows("one", "a", rows, [a, b, other], hidden).length, 5);
  const list = historyRows("one", "b", rows, [a, b, other], hidden);
  assert.deepEqual(list.filter(t => !t.readOnly).map(t => t.title), ["api_server", "bot_room"]);
  assert.deepEqual(historyRows("one", "a", [], [a], []), []);
  assert.ok(sessionThread("one", "b", { ...rows[3], archived: true }).readOnly);
});

const user = content => ({ role: "user", content, status: "done" });
const reply = content => ({ role: "assistant", content, status: "done" });
test("重新进入同步外部增量，不重复插话，不覆盖附件、失败或流式消息", () => {
  const local = [{ ...user("task"), id: "u", images: ["img"] },
    { ...reply("ok"), id: "a", additions: [{ id: "1", text: "note", status: "accepted" }] }];
  const remote = [user("task"), reply("ok"), { ...user("note"), steer: true }, user("note"), reply("ok")];
  const merged = refreshedMessages(local, remote);
  assert.deepEqual(merged.map(m => m.content), ["task", "ok", "note", "ok"]);
  assert.deepEqual(merged[0].images, ["img"]);
  assert.deepEqual(refreshedMessages(merged, remote), merged);
  const active = [...local, { ...reply(""), id: "a2", status: "streaming" }];
  assert.equal(refreshedMessages(active, remote), active);
  const failed = [...local, { ...reply(""), id: "a3", status: "error" }];
  assert.equal(refreshedMessages(failed, [user("task"), reply("ok")])[2].status, "error");
});

test("旧版插话只迁移一次，恢复中断状态及只读来源", () => {
  const [thread] = sanitizeStoredThreads([{ id: "remote:old", remoteSessionId: "old", source: "DESK",
    messages: [{ id: "a", ...reply(""), status: "streaming", steeredNotes: ["补充"] }] }]);
  assert.equal(thread.readOnly, true);
  assert.equal(thread.messages[0].status, "cancelled");
  assert.equal(sanitizeStoredThreads([thread])[0].messages[0].additions.length, 1);
});

test("宽窗两栏，窄窗单栏。拖宽不会侵占聊天区预留宽度", () => {
  for (const width of [680, 740, 859, 860, 1020, 1410]) {
    for (const size of [defaults, { bots: 999, sessions: 999 }]) {
      const layout = sidebarLayout(width, size, true);
      assert.equal(layout.single, width < 860);
      assert.ok(width - layout.sessions - (layout.single ? 0 : layout.bots) >= 476);
    }
  }
});

test("用户确认的续聊只带可见已完成文字，不沿用旧路由、失败问题、工具及附件", async () => {
  const { refusedQuestion } = await import("./sessionHistory.ts");
  const { prepareReadonlyContinuation } = await import("./apiErrors.ts");
  const src = { ...sessionThread("node","a",row("desk","desktop")), messages: [
    { ...user("ok"), images: ["img"] }, { ...reply("yes"), reasoning: "private" },
    { ...user("extra"), steer: true }, user("draft"), { ...reply(""), status:"error" },
  ]};
  const original = structuredClone(src);
  const {newThread:thread} = prepareReadonlyContinuation(src,"fresh",12);
  const draft = refusedQuestion(src);
  assert.deepEqual(src,original);
  assert.equal(thread.botId,"a");
  assert.equal(thread.profileId,"node");
  assert.equal(thread.remoteSessionId,undefined);
  assert.equal(thread.lastResponseId,null);
  assert.equal(thread.seedHistoryOnce,true);
  assert.deepEqual(thread.messages.map(m=>m.content),["ok","yes"]);
  assert.equal(draft,"draft");
  assert.doesNotMatch(JSON.stringify(thread),/private|img|draft/);
});
