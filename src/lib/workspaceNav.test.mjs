import test from "node:test";
import assert from "node:assert/strict";
import {
  beginDirectoryRequest, initialWorkspaceNav, reduceWorkspaceNav as reduce, resolveActualTargetBotId,
  draftSlotKeyOf as slot, shouldShowL1SpaceRail as rail, filterThreadsForSpace, spaceForBot, workspaceLayout, defaultWidths,
} from "./workspaceNav.ts";
import { workspaceThreads } from "./workspaceThreads.ts";
import { parseSlashCommand } from "./composerInput.ts";
import { resolveEffectiveCompute } from "./computeLens.ts";
import { collectSessions, scopeKey } from "./sessionHistory.ts";
import {
  consumeDraft, continuationDraft, emptyDraft, restoreDraftsFromStorage, returnDraft, serializeDraftsForStorage,
} from "./drafts.ts";

const initial = initialWorkspaceNav("p");
const select = (state, spaceId) => reduce(state, { type: "SELECT_SPACE", spaceId });
const open = (state, thread) => reduce(state, { type: "SELECT_THREAD", thread });
const step = (state, type) => reduce(state, { type });
const a = select(initial, "A");
const fresh = step(a, "NEW_CHAT_IN_ACTIVE_SPACE");
const history = { id: "t", botId: "A" };
const round = { id: "r", botId: "A", participantBotIds: ["A", "B"] };
const attachment = { id: "1", kind: "text", textContent: "secret" };
const image = { id: "2", kind: "image", dataUrl: "data:image/png;base64,abc" };
const draft = { ...emptyDraft(), text: "keep", attachments: [attachment, image], workingDir: "/project",
  modelOverride: "model", reasoningEffort: "high" };


test("W01/02/05 单身份隐藏 L1，圆桌显影，断点和拖宽约束", () => {
  assert.equal(rail([{}], false), false);
  assert.equal(rail([{}], true), true);
  assert.equal(rail([{},{}], false), true);
  for (const [width, spaces, threads] of [[1200,152,220],[960,152,220],[959,52,208],[840,52,208],
    [760,52,208],[759,759,759],[680,680,680]]) {
    const layout = workspaceLayout(width, defaultWidths, true);
    assert.deepEqual([layout.spaces, layout.threads, layout.narrow], [spaces, threads, width < 760]);
  }
  assert.equal(workspaceLayout(840, defaultWidths, false).threads, 224);
  const wide = workspaceLayout(960, { spaces: 400, threads: 900 }, true);
  assert.ok(wide.spaces + wide.threads <= 480);
  assert.equal(workspaceLayout(1200, { spaces: NaN, threads: Infinity }, true).threads, 220);
  assert.deepEqual(filterThreadsForSpace([history, round, {id:"d"}], "A"), [history]);
});

test("01/02/05 首次默认空白、具名主对话，切回恢复各自落点", () => {
  assert.equal(slot(a), "thread:p:botchat:p:A");
  const home = select(a, "default");
  assert.equal(slot(home), "new:p:default");
  const main = open(home, { id: "botchat:p:default" });
  assert.equal(slot(select(select(main, "A"), "default")), slot(main));
  assert.equal(slot(select(main, "constructor")), "thread:p:botchat:p:constructor");
  assert.equal(slot(select(main, spaceForBot("roundtables"))), "thread:p:botchat:p:roundtables");
});

test("03/04 ⌘N 和 ⌘Shift+N 之间保留 null 及各自的算力、附件和文本", () => {
  const home = step(fresh, "NEW_DEFAULT_HERMES_CHAT");
  const map = { [slot(fresh)]: draft, [slot(home)]: { text: "查天气" } };
  assert.equal(slot(fresh), "new:p:A");
  assert.equal(resolveActualTargetBotId(fresh, null), "A");
  assert.equal(slot(home), "new:p:default");
  assert.equal(resolveActualTargetBotId(home, null), "default");
  assert.equal(map[slot(select(home, "A"))], draft);
  const bound = reduce(fresh, { type: "BIND_CREATED_THREAD", threadId: "th_new", spaceId: "A" });
  const next = consumeDraft({ ...map, [slot(a)]: draft }, slot(fresh), draft, slot(bound));
  assert.equal(next[slot(fresh)], undefined);
  assert.equal(next[slot(a)], draft);
  assert.deepEqual(next["thread:p:th_new"], { ...draft, text: "", attachments: [] });
  assert.equal(slot(select(select(bound, "default"), "A")), "thread:p:th_new");
});

test("06/08 跨空间搜索、历史与窄窗返回只更换对应落点", () => {
  const next = open(initial, history);
  const home = open(next, { id: "plain" });
  assert.equal(resolveActualTargetBotId(next, {}), "default");
  assert.equal(slot(select(home, "A")), "thread:p:t");
  const back = state => reduce(state, { type:"NARROW_BACK", hasL1Rail:true });
  assert.equal(back(next).narrowPane, "threads");
  assert.equal(back(back(next)).narrowPane, "spaces");
  assert.equal(back(back(back(next))).narrowPane, "chat");
  assert.equal(reduce(back(next), { type:"NARROW_BACK", hasL1Rail:false }).narrowPane, "chat");
  assert.equal(slot(back(next)), slot(next));
});

test("07 圆桌无单聊接收方，删除最后一场恢复 default，重新显影不读旧记录", () => {
  const start = open(a, { id:"home" });
  const r = reduce(start, { type:"START_ROUNDTABLE", threadId:"r" });
  assert.equal(resolveActualTargetBotId(r, round), null);
  assert.equal(resolveActualTargetBotId(r, null), null);
  assert.equal(step(r, "NEW_CHAT_IN_ACTIVE_SPACE"), r);
  assert.equal(slot(open(start,round)), "thread:p:r");
  const next = reduce(r, { type:"ACTIVE_THREAD_DELETED", nextRoundtableId:"r2" });
  assert.equal(slot(select(select(next,"A"),"roundtables")), "thread:p:r2");
  const end = step(next, "ACTIVE_THREAD_DELETED");
  assert.equal(slot(end), "thread:p:home");
  assert.equal(slot(reduce(end, {type:"SELECT_SPACE", spaceId:"roundtables", fallbackThreadId:"r3"})), "thread:p:r3");
});

test("09 同身份续聊载入附件，未发草稿优先，不自动发送", () => {
  const next = reduce(open(a,history), { type: "BIND_CREATED_THREAD", threadId: "th_copy", spaceId:"A" });
  assert.equal(slot(next), "thread:p:th_copy");
  assert.equal(resolveActualTargetBotId(next,null), "A");
  assert.deepEqual(continuationDraft(draft,"fallback"), draft);
  assert.equal(continuationDraft(emptyDraft(),"fallback").text,"fallback");
});

test("10 删会话留在空间，删分身还原 default，切节点独立记忆", () => {
  const next = open(open(a,{id:"home"}), history);
  const other = reduce(next, {type:"SWITCH_PROFILE", profileId:"q"});
  assert.equal(slot(other),"new:q:default");
  assert.equal(slot(select(other,"A")), "thread:q:botchat:q:A");
  const back = reduce(select(other,"A"), {type:"SWITCH_PROFILE", profileId:"p"});
  assert.equal(slot(back),"thread:p:t");
  assert.equal(slot(step(back,"ACTIVE_THREAD_DELETED")), "new:p:A");
  const deleted = reduce(back,{type:"BOT_DELETED",deletedBotId:"A"});
  assert.equal(slot(deleted),"thread:p:home");
  assert.equal(slot(select(deleted,"A")),slot(a));
  assert.equal(slot(reduce(back,{type:"BOT_DELETED",deletedBotId:"B"})),slot(back));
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
  const b = select(a, "B");
  await load(key("B"), page("new B"));
  await load(key("A", "other"), page("other"));
  await load(key("A"), page("new A"));
  finish(page("old A"));
  await slow;
  assert.deepEqual(cache, { [key("A")]: "new A", [key("B")]: "new B", [key("A","other")]: "other" });
  assert.equal(slot(b), "thread:p:botchat:p:B");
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

test("统一目录按节点与身份合并，保留唯一主对话和撤权后的本地行", () => {
  const key = scopeKey("p","A","");
  const row = {id:"1",title:"remote",updatedAtMs:11};
  const cached = {profileId:"p",botId:"A",id:"local",remoteSessionId:"1",updatedAt:7};
  const dirs = {
    [key]: {status:"ok",rows:[row,{...row,id:"2",title:"Bot Chat"}]},
    [scopeKey("p","B","")]: {status:"ok",rows:[row]},
  };
  const list = (hidden=[], reserved = new Map()) => workspaceThreads("p",["A","B","constructor"],
    [cached,{...round,profileId:"p"},{...cached,profileId:"elsewhere",id:"foreign"}],
    dirs,{},hidden,reserved,true,[cached],false);
  assert.equal(list().filter(t=>t.remoteSessionId==="1").length,2);
  assert.equal(list().filter(t=>t.remoteSessionId==="2").length,1);
  assert.equal(list().find(t=>t.remoteSessionId==="2").id,"botchat:p:A");
  assert.equal(list().find(t=>t.botId==="constructor").remoteSessionId,null);
  assert.equal(list().filter(t=>t.id==="r").length,1);
  assert.equal(list().find(t=>t.id==="foreign"),undefined);
  assert.equal(list([scopeKey("p","A","1")]).filter(t=>t.remoteSessionId==="1").length,1);
  assert.equal(list([],new Map([[scopeKey("p","B",""),"1"]])).filter(t=>t.remoteSessionId==="1").length,1);
  dirs[key].status="unauthorized";
  assert.equal(list().find(t=>t.id==="local").title,cached.title);
  assert.equal(list().some(t=>t.remoteSessionId==="2"),false);
});

test("W06 本地命令只处理指定形式，带参记忆审批命令留给原通道", () => {
  for(const [text,kind] of [["/soul","bots"],["/bots","bots"],["/memory","memory"],["/cron","jobs"],["/jobs","jobs"]])
    assert.equal(parseSlashCommand(text)?.kind,kind);
  for(const text of ["/memory approve 1","/cron list","/soul hello"]) assert.equal(parseSlashCommand(text),null);
});

test("默认身份仅在本机显式绑定时覆盖节点", () => {
  const base = {activeProfile:{model:"node"},activeBot:{id:"default",isDefault:true,model:"bot"},models:[]};
  assert.equal(resolveEffectiveCompute(base).modelId,"node");
  assert.equal(resolveEffectiveCompute({...base,explicitDefault:true}).modelId,"bot");
});
