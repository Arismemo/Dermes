import test from "node:test";
import assert from "node:assert/strict";
import {
  beginDirectoryRequest, initialNavState, reduceNav, resolveActualTargetBotId,
  draftSlotKeyOf, narrowViewOf, shouldShowSecondaryBotPane,
} from "./navigation.ts";
import { collectSessions, scopeKey } from "./sessionHistory.ts";
import {
  consumeDraft, continuationDraft, emptyDraft, restoreDraftsFromStorage, returnDraft, serializeDraftsForStorage,
} from "./drafts.ts";

const bots = ["default", "A", "B"].map(id => ({ id }));
const initial = initialNavState("p");
const roster = (state, botId) => reduceNav(state, { type: "SELECT_BOT_ROSTER", botId });
const select = (state, thread, fromPalette) => reduceNav(state, { type: "SELECT_THREAD", thread, fromPalette });
const step = (state, type) => reduceNav(state, { type });
const a = roster(initial, "A");
const fresh = reduceNav(a, { type: "NEW_BOT_CHAT", botId: "A" });
const collapsed = step(a, "COLLAPSE_BOT_PANE");
const history = { id: "t", botId: "A" };
const round = { id: "r", botId: "A", participantBotIds: ["A", "B"] };
const attachment = { id: "1", kind: "text", textContent: "secret" };
const image = { id: "2", kind: "image", dataUrl: "data:image/png;base64,abc" };
const draft = { ...emptyDraft(), text: "keep", attachments: [attachment, image], workingDir: "/project",
  modelOverride: "model", reasoningEffort: "high" };

function check(nav, bot, id, view, pane, thread = null) {
  assert.equal(nav.activeThreadId, id);
  assert.equal(nav.inspectedBotId, bot === "default" ? null : bot);
  assert.equal(nav.draftTargetBotId, bot ?? "default");
  assert.equal(resolveActualTargetBotId(nav, thread), bot);
  assert.equal(draftSlotKeyOf(nav), id ? "thread:p:" + id : "new:p:" + bot);
  assert.equal(shouldShowSecondaryBotPane(nav, bots), pane);
  assert.equal(nav.narrowView, view);
}

test("01 普通新建统一清除浏览和首发目标，保留原槽", () => {
  const map = { [draftSlotKeyOf(a)]: draft };
  for (const start of [a, fresh, collapsed, select(a, history)]) {
    const nav = step(start, "NEW_DEFAULT_CHAT");
    check(nav, "default", null, "chat", false);
    assert.equal(nav.botPaneExpanded, start.botPaneExpanded);
    assert.equal(map[draftSlotKeyOf(nav)], undefined);
    assert.equal(map[draftSlotKeyOf(roster(nav, "A"))], draft);
  }
});
test("02 默认花名册只进主对话，任何入口都不把 default 存入 inspectedBotId", () => {
  check(roster(a, "default"), "default", "botchat:p:default", "chat", false, {});
  for (const botId of [" default ", "", " "]) {
    assert.equal(roster(a, botId).inspectedBotId, null);
    assert.equal(reduceNav(a, { type: "NEW_BOT_CHAT", botId }).inspectedBotId, null);
  }
  assert.equal(shouldShowSecondaryBotPane(a, bots.slice(0, 1)), false);
});
test("03 普通历史不受旧分身或展开意愿干扰", () => {
  check(select(a, { id: "t" }), "default", "t", "chat", false, {});
  assert.equal(resolveActualTargetBotId(a, {}), "default");
});
test("04 非默认花名册显式展开，窄窗先进入二级", () => {
  check(a, "A", "botchat:p:A", "secondary", true, history);
  assert.equal(narrowViewOf(a, false), "chat");
});
test("05 分身独立新建与首发绑定不覆盖主对话", () => {
  check(fresh, "A", null, "chat", true);
  const bound = reduceNav(fresh, { type: "BIND_NEW_THREAD_CREATED", threadId: "th_new", botId: "A" });
  check(bound, "A", "th_new", "chat", true, history);
  const map = consumeDraft({ "new:p:A": draft, "thread:p:botchat:p:A": draft }, "new:p:A", draft, draftSlotKeyOf(bound));
  assert.equal(map["new:p:A"], undefined);
  assert.equal(map["thread:p:botchat:p:A"], draft);
  assert.deepEqual(map["thread:p:th_new"], { ...draft, text: "", attachments: [] });
});
test("06 分身历史跟随会话，窄窗两级返回", () => {
  const next = select(a, history);
  check(next, "A", "t", "chat", true, history);
  const back = step(next, "NARROW_BACK");
  assert.equal(back.narrowView, "secondary");
  assert.equal(step(back, "NARROW_BACK").narrowView, "primary");
  assert.equal(step(back, "SHOW_CHAT").narrowView, "chat");
  assert.equal(step(initial, "NARROW_BACK").narrowView, "primary");
});
test("07 A → B 切换，晚到分页只能写原节点原分身，旧代响应丢弃", async () => {
  const sequences = new Map();
  const cache = {};
  const key = (bot, p = "p") => scopeKey(p, bot, "");
  const load = async (scope, page) => {
    const stale = beginDirectoryRequest(sequences, scope);
    const rows = await collectSessions(() => page, stale);
    if (!stale()) cache[scope] = rows[0].id;
  };
  let finish;
  const page = id => ({ sessions: [{ id }], nextOffset: null });
  const slow = load(key("A"), new Promise(resolve => { finish = resolve; }));
  const b = roster(a, "B");
  await load(key("B"), page("new B"));
  await load(key("A", "other"), page("other"));
  await load(key("A"), page("new A"));
  finish(page("old A"));
  await slow;
  assert.deepEqual(cache, { [key("A")]: "new A", [key("B")]: "new B", [key("A","other")]: "other" });
  check(b, "B", "botchat:p:B", "secondary", true, { botId: "B" });
});
test("08 收起不改分身、目标和草稿，返回路径仍可用", () => {
  check(collapsed, "A", a.activeThreadId, "chat", false, history);
  assert.equal(step(collapsed, "NARROW_BACK").narrowView, "primary");
  check(step(fresh, "COLLAPSE_BOT_PANE"), "A", null, "chat", false);
});
test("09 命令面板跨分身跳转遵守收起意愿", () => {
  const b = { id: "b", botId: "B" };
  check(select(collapsed, b, true), "B", "b", "chat", false, b);
  check(select(a, b, true), "B", "b", "chat", true, b);
  check(select(a, { id: "t" }, true), "default", "t", "chat", false, {});
  check(select(a, round, true), null, "r", "chat", false, round);
});
test("10 圆桌无单聊接收方，即使历史里留有 botId", () => {
  check(reduceNav(a, { type: "START_ROUNDTABLE", threadId: "r" }), null, "r", "chat", false, round);
  check(select(a, round), null, "r", "chat", false, round);
});
test("11 只读续聊沿用原分身和展开意愿，复制文字和两种未发附件", () => {
  const next = reduceNav(collapsed, { type: "BIND_NEW_THREAD_CREATED", threadId: "th_copy", botId: "A" });
  check(next, "A", "th_copy", "chat", false, history);
  const copy = continuationDraft(draft, "fallback");
  assert.equal(continuationDraft(emptyDraft(), "fallback").text, "fallback");
  assert.deepEqual(copy.attachments, [attachment, image]);
  assert.equal(copy.text, "keep");
});
test("12 删除当前会话回到归属槽，删除其他分身零影响，切节点隔离", () => {
  check(reduceNav(collapsed, { type: "ACTIVE_THREAD_DELETED", deletedThreadBotId: "A" }), "A", null, "chat", false);
  check(step(select(a, {id: "t"}), "ACTIVE_THREAD_DELETED"), "default", null, "chat", false);
  assert.equal(reduceNav(a, { type: "BOT_DELETED_FALLBACK", deletedBotId: "B" }), a);
  check(reduceNav(a, { type: "BOT_DELETED_FALLBACK", deletedBotId: "A" }), "default", null, "chat", false);
  const other = reduceNav(fresh, { type: "SWITCH_PROFILE", profileId: "q" });
  assert.equal(draftSlotKeyOf(other), "new:q:default");
  assert.equal(draftSlotKeyOf(select(other, history)), "thread:q:t");
});
test("草稿持久化只包含文字和预设，恢复忽略注入的附件与损坏数据", () => {
  const raw = serializeDraftsForStorage({ "new:p:A": draft, "thread:p:t": emptyDraft() });
  assert.doesNotMatch(raw, /attachments|secret|base64|thread:p:t/);
  assert.deepEqual(restoreDraftsFromStorage(raw), { "new:p:A": { ...draft, attachments: [] } });
  assert.deepEqual(restoreDraftsFromStorage(JSON.stringify({ "new:p:A": draft }))["new:p:A"].attachments, []);
  for (const text of [null, "{", "null", "[]"]) assert.deepEqual(restoreDraftsFromStorage(text), {});
});
test("慢受理只消费原快照，保留重输文字、晚到附件和其他槽，失败合并恢复", () => {
  const late = { id: "later", kind: "text" };
  const current = { ...draft, textVersion: 1, attachments: [...draft.attachments, late] };
  const next = consumeDraft({ a: current, b: draft }, "a", draft, "t");
  assert.equal(next.b, draft);
  assert.equal(next.a.text, draft.text);
  assert.deepEqual(next.a.attachments, [late]);
  assert.deepEqual(returnDraft({ ...next.a, text: "more" }, draft), { ...current, text: "keep\nmore" });
});
