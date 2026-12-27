import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_ROUNDTABLE_ROUNDS,
  MAX_ROUNDTABLE_TURNS,
  botAccentHex,
  botById,
  buildRoundtablePrompt,
  canonicalSessionKey,
  canonicalThreadId,
  ensureCanonicalBotThread,
  filterJobsByBot,
  formatBotJobName,
  initialRoundtableQueue,
  isRoundtablePass,
  isRoundtableThread,
  jobBotId,
  mentionedRoomBots,
  parseJobBotTag,
  defaultRoundtableSeats,
  runRoundtable,
  showBotRoster,
  toggleRoundtableSeat,
} from "./bots.ts";

const bots = [
  { id: "default", name: "Hermes", description: "默认主控 Agent", isDefault: true, hasSoul: true, busy: false },
  { id: "coder", name: "Rust 架构师", description: "负责并发安全审计", isDefault: false, hasSoul: true, busy: false },
  { id: "reviewer", name: "挑刺员", description: "负责找反例", isDefault: false, hasSoul: true, busy: false },
  { id: "writer", name: "写手", description: "负责成文", isDefault: false, hasSoul: true, busy: false },
];
const bot = (id) => bots.find((b) => b.id === id);

test("身份色由代号决定：同一个代号永远是同一个颜色，主分身固定是灰色", () => {
  assert.equal(botAccentHex("default"), "#71717a");
  assert.equal(botAccentHex(null), "#71717a");
  assert.equal(botAccentHex(""), "#71717a");
  // 大小写、首尾空白不影响结果
  assert.equal(botAccentHex(" Coder "), botAccentHex("coder"));
  // 取值始终在色盘里，与输入无关
  const palette = new Set(["#6366f1", "#10b981", "#f59e0b", "#ec4899", "#0ea5e9", "#8b5cf6", "#14b8a6", "#f97316"]);
  for (const id of ["coder", "reviewer", "writer", "u5bb6-u5ead-u751f-u6d3b", "a", "zzz", "🤖"]) {
    assert.ok(palette.has(botAccentHex(id)), `${id}: ${botAccentHex(id)}`);
  }
  // 同一个代号每次算出来都一样（不是随机色）
  assert.notEqual(botAccentHex("coder"), botAccentHex("reviewer"));
});

test("按代号找分身，找不到或者没给代号时退回主分身", () => {
  assert.equal(botById(bots, "coder")?.name, "Rust 架构师");
  assert.equal(botById(bots, " coder ")?.id, "coder");
  assert.equal(botById(bots, undefined)?.id, "default");
  assert.equal(botById(bots, null)?.id, "default");
  assert.equal(botById(bots, "ghost")?.id, "default");
  // 列表里没有 default 这个 id 时退回标了 isDefault 的那个
  const noDefault = [{ ...bots[1], isDefault: true }, bots[2]];
  assert.equal(botById(noDefault, "ghost")?.id, "coder");
  assert.equal(botById([], "coder"), undefined);
});

test("至少两个分身时花名册、补全、过滤条、圆桌入口才出现", () => {
  assert.equal(showBotRoster([]), false);
  assert.equal(showBotRoster([bot("default")]), false);
  assert.equal(showBotRoster([bot("default"), bot("coder")]), true);
});

test("每个分身在每个节点上只有一段永久 Bot Chat，标题固定", () => {
  const first = ensureCanonicalBotThread([], "local", bot("coder"), 1000);
  assert.equal(first.thread.title, "Bot Chat");
  assert.equal(first.thread.id, "botchat:local:coder");
  assert.equal(first.thread.sessionKey, "botchat-coder");
  assert.equal(first.thread.botId, "coder");
  assert.equal(first.thread.isCanonicalBotChat, true);
  assert.equal(first.thread.profileId, "local");
  assert.deepEqual(first.thread.messages, []);
  // 新对话排在最前，原有的顺序不变
  const other = { id: "t1", title: "新对话", profileId: "local", sessionKey: "k1", lastResponseId: null, messages: [], updatedAt: 1 };
  const second = ensureCanonicalBotThread([other], "local", bot("reviewer"), 2000);
  assert.deepEqual(second.nextThreads.map((t) => t.id), ["botchat:local:reviewer", "t1"]);
  // 已经有了就原样取用，列表不变
  const again = ensureCanonicalBotThread(first.nextThreads, "local", bot("coder"), 3000);
  assert.equal(again.thread, first.thread);
  assert.equal(again.nextThreads, first.nextThreads);
  // 换一个节点是另一段对话
  assert.equal(canonicalThreadId("remote", "coder"), "botchat:remote:coder");
  assert.equal(canonicalThreadId("local", "default"), "botchat:local:default");
  assert.equal(canonicalSessionKey("coder"), "botchat-coder");
});

test("两位以上与会的分身才算圆桌对话", () => {
  assert.equal(isRoundtableThread({ participantBotIds: ["coder", "reviewer"] }), true);
  assert.equal(isRoundtableThread({ participantBotIds: ["a", "b", "c", "d"] }), true);
  assert.equal(isRoundtableThread({ participantBotIds: ["coder"] }), false);
  assert.equal(isRoundtableThread({}), false);
});

test("任务名里的 [bot:<id>] 前缀能读能写，读写往返一致", () => {
  assert.deepEqual(parseJobBotTag("[bot:coder] 每日巡检"), { botId: "coder", cleanName: "每日巡检" });
  assert.deepEqual(parseJobBotTag("  [BOT:Coder]  空格随意 "), { botId: "coder", cleanName: "空格随意" });
  assert.deepEqual(parseJobBotTag("普通任务"), { botId: null, cleanName: "普通任务" });
  // 只有前缀没有名字时保留原名，不给出一个空标题
  assert.deepEqual(parseJobBotTag("[bot:coder]"), { botId: "coder", cleanName: "[bot:coder]" });
  // 名字中间出现的不算前缀
  assert.deepEqual(parseJobBotTag("讨论 [bot:coder] 的用法"), { botId: null, cleanName: "讨论 [bot:coder] 的用法" });

  assert.equal(formatBotJobName("coder", " 每日巡检 "), "[bot:coder] 每日巡检");
  // default 的任务和“全部”不加前缀
  assert.equal(formatBotJobName("default", "每日巡检"), "每日巡检");
  assert.equal(formatBotJobName(null, "每日巡检"), "每日巡检");
  assert.equal(formatBotJobName("all", "每日巡检"), "每日巡检");
  assert.equal(formatBotJobName(undefined, "每日巡检"), "每日巡检");
  // 名字再长也原样保留
  const long = "一个非常非常非常非常非常非常非常非常非常长的任务名";
  assert.equal(parseJobBotTag(formatBotJobName("coder", long)).cleanName, long);
});

test("任务按归属它的分身过滤：合并时记下的归属优先，其次看名字里的前缀", () => {
  const jobs = [
    { id: "1", name: "每日巡检", schedule: "0 9 * * *", prompt: "x", paused: false },
    { id: "2", name: "汇总", schedule: "0 8 * * *", prompt: "x", paused: false, botId: "reviewer" },
    { id: "3", name: "[bot:writer] 周报", schedule: "0 9 * * 1", prompt: "x", paused: false, botId: "default" },
    { id: "4", name: "[bot:coder] 审计", schedule: "0 9 * * 1", prompt: "x", paused: false },
  ];
  assert.equal(jobBotId(jobs[0]), "default");
  assert.equal(jobBotId(jobs[1]), "reviewer");
  // 任务在 default 的任务表里、名字却带着别的分身的标记：以它实际所在的表为准
  assert.equal(jobBotId(jobs[2]), "default");
  assert.equal(jobBotId(jobs[3]), "coder");

  assert.deepEqual(filterJobsByBot(jobs, "all").map((j) => j.id), ["1", "2", "3", "4"]);
  assert.deepEqual(filterJobsByBot(jobs, "").map((j) => j.id), ["1", "2", "3", "4"]);
  assert.deepEqual(filterJobsByBot(jobs, "default").map((j) => j.id), ["1", "3"]);
  assert.deepEqual(filterJobsByBot(jobs, "reviewer").map((j) => j.id), ["2"]);
  assert.deepEqual(filterJobsByBot(jobs, "coder").map((j) => j.id), ["4"]);
  assert.deepEqual(filterJobsByBot(jobs, "ghost"), []);
});

test("圆桌成员说“没补充”的几种写法都算跳过，有内容的发言不算", () => {
  for (const silent of ["[PASS]", "[pass]", " [Pass] ", "", "   ", "\n", "[SILENT]", "NO_REPLY", "[no_reply]", "[静默]", "pass"]) {
    assert.equal(isRoundtablePass(silent), true, JSON.stringify(silent));
  }
  // 加粗、反引号、句末标点不影响判断
  for (const silent of ["**[PASS]**", "`[PASS]`", "[PASS]。", "[pass]!", "_NO_REPLY_"]) {
    assert.equal(isRoundtablePass(silent), true, JSON.stringify(silent));
  }
  for (const real of [
    "[PASS] 之外我还有一点：并发那里要加锁。",
    "我觉得不能 pass 这一行。",
    "pass 之前请先看下 reviewer 的反例。",
    "我不同意。",
  ]) {
    assert.equal(isRoundtablePass(real), false, JSON.stringify(real));
  }
});

test("从发言里认出被 @点名的房间内成员，按出现先后去重，排除自己", () => {
  assert.deepEqual(mentionedRoomBots("请 @reviewer 看看，@coder 也确认下，@reviewer 再来", ["coder", "reviewer"], "writer"), ["reviewer", "coder"]);
  // 不在房间里的不算；邮箱、代码里的 @ 不算
  assert.deepEqual(mentionedRoomBots("@ghost @writer a@coder x@reviewer", ["coder", "reviewer", "writer"]), ["writer"]);
  // 自己 @自己不算
  assert.deepEqual(mentionedRoomBots("@coder @reviewer", ["coder", "reviewer"], "coder"), ["reviewer"]);
  // 大小写不敏感，结果用小写代号；行首的 @ 也认
  assert.deepEqual(mentionedRoomBots("@Reviewer\n@CODER", ["coder", "reviewer"]), ["reviewer", "coder"]);
  // 紧跟在中文标点后面的点名也算：中文里不会在逗号后面再敲一个空格
  assert.deepEqual(mentionedRoomBots("请 @reviewer 看看，@coder 也确认下。", ["coder", "reviewer"]), ["reviewer", "coder"]);
  assert.deepEqual(mentionedRoomBots("（@reviewer）", ["coder", "reviewer"]), ["reviewer"]);
  // 代号里的字符接在前面时不认，免得把别的名字截一段出来
  assert.deepEqual(mentionedRoomBots("x@reviewer _@coder -@coder a.b@reviewer", ["coder", "reviewer"]), []);
  assert.deepEqual(mentionedRoomBots("没有点名", ["coder"]), []);
  assert.deepEqual(mentionedRoomBots("", ["coder"]), []);
});

test("圆桌提示词带上了成员身份、同伴、最近的发言和跳过的约定", () => {
  const history = [
    { id: "u", role: "user", content: "这个方案有什么问题？", createdAt: 1 },
    { id: "a", role: "assistant", content: "我先说。", authorBotId: "coder", authorBotName: "Rust 架构师", createdAt: 2 },
    { id: "b", role: "assistant", content: "   ", createdAt: 3 },
  ];
  const prompt = buildRoundtablePrompt(bot("reviewer"), [bot("coder"), bot("reviewer"), bot("writer")], history);
  assert.ok(prompt.includes("你现在是专家分身 @reviewer (挑刺员)"), prompt);
  // 同伴列表里没有自己
  assert.ok(prompt.includes("@coder (Rust 架构师), @writer (写手)"), prompt);
  assert.ok(prompt.includes("只从你的专业职责（负责找反例）出发"), prompt);
  assert.ok(prompt.includes("[User]: 这个方案有什么问题？"), prompt);
  assert.ok(prompt.includes("[@coder (Rust 架构师)]: 我先说。"), prompt);
  // 空白的发言不进记录
  assert.ok(!prompt.includes("   \n"), prompt);
  assert.ok(prompt.includes("只回复 [PASS]"), prompt);
  assert.ok(prompt.endsWith("请给出 @reviewer 的本轮发言（或回复 [PASS]）："), prompt);
  // 没有简介时用名字顶上；没有署名的回答标成 Assistant
  const bare = buildRoundtablePrompt({ ...bot("writer"), description: "" }, [bot("writer")], [
    { id: "x", role: "assistant", content: "旧回答", createdAt: 1 },
  ]);
  assert.ok(bare.includes("专业职责（写手）"), bare);
  assert.ok(bare.includes("与 其他专家 进行"), bare);
  assert.ok(bare.includes("[Assistant]: 旧回答"), bare);
});

test("第 1 轮的发言顺序：被 @点名 的成员排最前，其余按参与者顺序跟上", () => {
  const participants = ["coder", "reviewer", "writer"];
  assert.deepEqual(initialRoundtableQueue(participants, "大家看看"), participants);
  assert.deepEqual(initialRoundtableQueue(participants, "@writer 你先说，再 @coder"), ["writer", "coder", "reviewer"]);
  // 点了房间里没有的不影响顺序
  assert.deepEqual(initialRoundtableQueue(participants, "@ghost 看看"), participants);
});

/**
 * 按脚本回答的假成员：每位成员依次给出 `script[botId]` 里的回答，用完后再被问到就回 [PASS]。
 * `cancelAt`：第 N 次发言进行中用户按 Esc；`cancelAfter`：第 N 次发言刚返回时按 Esc。
 */
function fakeRoundtable(script, participants, extra = {}) {
  const queues = Object.fromEntries(Object.entries(script).map(([id, replies]) => [id, [replies].flat()]));
  const calls = [];
  const events = [];
  let cancelled = false;
  const finished = runRoundtable({
    participants,
    userText: extra.userText ?? "大家看看",
    promptFor: (id) => `prompt for ${id}`,
    speak: async (id, prompt) => {
      calls.push([id, prompt]);
      if (extra.cancelAt === calls.length) cancelled = true;
      const replies = queues[id] ?? [];
      const reply = replies.length > 0 ? replies.shift() : "[PASS]";
      if (extra.cancelAfter === calls.length) cancelled = true;
      return reply;
    },
    cancelled: () => cancelled,
    onEvent: (event) => events.push(event),
    maxRounds: extra.maxRounds,
    maxTurns: extra.maxTurns,
  });
  return { finished, calls, events };
}

test("圆桌发起器默认勾上前三位，坐满四位后不能再加", () => {
  assert.deepEqual(defaultRoundtableSeats(bots), ["default", "coder", "reviewer"]);
  assert.deepEqual(defaultRoundtableSeats([bot("default")]), []);
  assert.deepEqual(defaultRoundtableSeats([]), []);

  // 勾上的再点一下取消；没勾的加到末尾；满四位后点别人不生效，点已勾的仍能取消
  assert.deepEqual(toggleRoundtableSeat([], "coder"), ["coder"]);
  assert.deepEqual(toggleRoundtableSeat(["default"], "coder"), ["default", "coder"]);
  assert.deepEqual(toggleRoundtableSeat(["default", "coder"], "default"), ["coder"]);
  const full = ["default", "coder", "reviewer", "writer"];
  assert.deepEqual(toggleRoundtableSeat(full, "guest"), full);
  assert.deepEqual(toggleRoundtableSeat(full, "reviewer"), ["default", "coder", "writer"]);
  // 不改原数组
  const original = ["default"];
  toggleRoundtableSeat(original, "coder");
  assert.deepEqual(original, ["default"]);
});

const speakerOrder = (calls) => calls.map(([id]) => id);
const startedRounds = (events) => events.filter((e) => e.type === "turn_started").map((e) => `${e.round}:${e.botId}`);

test("圆桌第一轮按参与者顺序各说一次，没有人被点名追问就收轮", async () => {
  const run = fakeRoundtable(
    { coder: ["我先说。"], reviewer: ["[PASS]"], writer: ["我补一句。"] },
    ["coder", "reviewer", "writer"]
  );
  assert.equal(await run.finished, "settled");
  // 提示词是发给对应的人的
  assert.deepEqual(run.calls, [
    ["coder", "prompt for coder"],
    ["reviewer", "prompt for reviewer"],
    ["writer", "prompt for writer"],
  ]);
  assert.deepEqual(startedRounds(run.events), ["1:coder", "1:reviewer", "1:writer"]);
  assert.deepEqual(run.events.at(-1), { type: "finished", reason: "settled" });
});

test("发言里新 @到的同伴进下一轮追问；本来就在这一轮队列里的不算追问", async () => {
  const run = fakeRoundtable(
    {
      coder: ["我觉得可行。"],
      reviewer: ["有一个反例。请 @writer 看看怎么写。"],
      writer: ["我来写。请 @coder 和 @reviewer 再确认。"],
    },
    ["coder", "reviewer", "writer"]
  );
  assert.equal(await run.finished, "settled");
  // reviewer 点名的 writer 本来就排在后面，这一轮内就答了；writer 点名的两位进入第 2 轮
  assert.deepEqual(speakerOrder(run.calls), ["coder", "reviewer", "writer", "coder", "reviewer"]);
  assert.deepEqual(startedRounds(run.events), ["1:coder", "1:reviewer", "1:writer", "2:coder", "2:reviewer"]);
  // 第 2 轮两位都回 [PASS]：这两条不算有效发言，界面据此把占空气泡去掉
  const secondRound = run.events.filter((e) => e.type === "turn_finished" && e.round === 2);
  assert.deepEqual(secondRound.map((e) => [e.botId, e.passed]), [["coder", true], ["reviewer", true]]);
  const firstRound = run.events.filter((e) => e.type === "turn_finished" && e.round === 1);
  assert.deepEqual(firstRound.map((e) => [e.botId, e.passed, e.text]), [
    ["coder", false, "我觉得可行。"],
    ["reviewer", false, "有一个反例。请 @writer 看看怎么写。"],
    ["writer", false, "我来写。请 @coder 和 @reviewer 再确认。"],
  ]);
});

test("用户 @点名 的成员先说；只回 [PASS] 的不算有效发言也不触发追问", async () => {
  const run = fakeRoundtable(
    { coder: ["[PASS]"], reviewer: ["我有一个反例。"], writer: ["[PASS]"] },
    ["coder", "reviewer", "writer"],
    { userText: "@writer 先写个草案，大家看看" }
  );
  assert.equal(await run.finished, "settled");
  // writer 被点到所以排第一；没有人 @别人，一轮结束
  assert.deepEqual(speakerOrder(run.calls), ["writer", "coder", "reviewer"]);
  const passes = run.events.filter((e) => e.type === "turn_finished" && e.passed).map((e) => e.botId);
  assert.deepEqual(passes, ["writer", "coder"]);
  // [PASS] 后面还带着别的话的不算跳过：它是正经发言，里面点到的同伴照常进下一轮
  const passWithMention = fakeRoundtable(
    { coder: ["我先说。"], reviewer: ["[PASS] @coder 再看看"] },
    ["coder", "reviewer"]
  );
  assert.equal(await passWithMention.finished, "settled");
  assert.deepEqual(speakerOrder(passWithMention.calls), ["coder", "reviewer", "coder"]);
  assert.deepEqual(
    passWithMention.events.filter((e) => e.type === "turn_finished").map((e) => [e.botId, e.passed]),
    [["coder", false], ["reviewer", false], ["coder", true]]
  );
});

test("整轮没有一句有效发言就立即收轮", async () => {
  const run = fakeRoundtable({ coder: ["[PASS]"], reviewer: ["[SILENT]"] }, ["coder", "reviewer"], { userText: "@reviewer 先说" });
  assert.equal(await run.finished, "settled");
  assert.deepEqual(speakerOrder(run.calls), ["reviewer", "coder"]);
  assert.deepEqual(run.events.at(-1), { type: "finished", reason: "settled" });
});

test("最多两轮、总共最多六次发言，超出就停", async () => {
  assert.equal(MAX_ROUNDTABLE_ROUNDS, 2);
  assert.equal(MAX_ROUNDTABLE_TURNS, 6);
  // 四位成员，最后一位点名了前面三位：第 1 轮 4 次，第 2 轮只剩 2 次名额，用完就停
  const four = ["a", "b", "c", "d"];
  const run = fakeRoundtable(
    { a: ["请 @b 看。"], b: ["请 @c 看。"], c: ["请 @d 看。"], d: ["请 @a、@b、@c 看。"] },
    four
  );
  assert.equal(await run.finished, "turn_cap");
  assert.deepEqual(speakerOrder(run.calls), ["a", "b", "c", "d", "a", "b"]);
  assert.deepEqual(run.events.at(-1), { type: "finished", reason: "turn_cap" });
  // 第 7 次没有被发出去
  assert.equal(run.calls.length, MAX_ROUNDTABLE_TURNS);

  // 第 2 轮里再点到同伴也不会开第 3 轮
  const two = fakeRoundtable(
    { a: ["我先说。请 @b 看。", "再说一句。请 @b 再看。"], b: ["@a 再看。", "@a 再看。"] },
    ["a", "b"]
  );
  assert.equal(await two.finished, "settled");
  assert.deepEqual(speakerOrder(two.calls), ["a", "b", "a"]);
  assert.deepEqual(startedRounds(two.events), ["1:a", "1:b", "2:a"]);
});

test("上限可以按需调小", async () => {
  const run = fakeRoundtable(
    { coder: ["请 @reviewer 看。"], reviewer: ["请 @coder 看。"] },
    ["coder", "reviewer"],
    { maxRounds: 1 }
  );
  // 只许一轮：即使有人被点名追问也不开第 2 轮
  assert.equal(await run.finished, "settled");
  assert.deepEqual(speakerOrder(run.calls), ["coder", "reviewer"]);
  const capped = fakeRoundtable({ coder: ["说。"], reviewer: ["说。"] }, ["coder", "reviewer"], { maxTurns: 1 });
  assert.equal(await capped.finished, "turn_cap");
  assert.deepEqual(speakerOrder(capped.calls), ["coder"]);
});

test("开始之前就已经取消的圆桌一次都不发言", async () => {
  const calls = [];
  const events = [];
  const finished = await runRoundtable({
    participants: ["coder", "reviewer"],
    userText: "看看",
    promptFor: (id) => id,
    speak: async (id) => {
      calls.push(id);
      return "说。";
    },
    cancelled: () => true,
    onEvent: (event) => events.push(event),
  });
  assert.equal(finished, "cancelled");
  assert.deepEqual(calls, []);
  assert.deepEqual(events, [{ type: "finished", reason: "cancelled" }]);
});

test("按 Esc 立即停：下一棒不再开始，正在答的那一棒返回后也不再继续", async () => {
  // 第 1 次发言刚返回时用户按了 Esc：第 2 次不再发出
  const between = fakeRoundtable({ coder: ["我先说。"], reviewer: ["我补充。"] }, ["coder", "reviewer"], { cancelAfter: 1 });
  assert.equal(await between.finished, "cancelled");
  assert.deepEqual(speakerOrder(between.calls), ["coder"]);
  assert.deepEqual(between.events.at(-1), { type: "finished", reason: "cancelled" });
  // 第 1 次发言期间按的 Esc：这次发言算发出去了，但它的结果不再处理，后面都不发
  const during = fakeRoundtable({ coder: ["我先说。"], reviewer: ["我补充。"] }, ["coder", "reviewer"], { cancelAt: 1 });
  assert.equal(await during.finished, "cancelled");
  assert.deepEqual(speakerOrder(during.calls), ["coder"]);
  assert.deepEqual(
    during.events.filter((e) => e.type === "turn_finished"),
    []
  );
  assert.deepEqual(during.events.at(-1), { type: "finished", reason: "cancelled" });
});

test("某一棒没答出来（出错或者被取消）不算有效发言，也不耽误后面的成员", async () => {
  const calls = [];
  const events = [];
  const finished = await runRoundtable({
    participants: ["coder", "reviewer"],
    userText: "看看",
    promptFor: (id) => id,
    speak: async (id) => {
      calls.push(id);
      return id === "coder" ? null : "coder 那边没答上来，我先说。";
    },
    cancelled: () => false,
    onEvent: (event) => events.push(event),
  });
  assert.equal(finished, "settled");
  assert.deepEqual(calls, ["coder", "reviewer"]);
  assert.deepEqual(events.filter((e) => e.type === "turn_finished").map((e) => e.botId), ["reviewer"]);
  // 两棒都没答出来：整轮无有效发言，照常收轮
  const silent = await runRoundtable({
    participants: ["coder", "reviewer"],
    userText: "看看",
    promptFor: (id) => id,
    speak: async () => null,
    cancelled: () => false,
    onEvent: () => {},
  });
  assert.equal(silent, "settled");
});

test("全员都答不上来的那一轮直接收轮，不会再追问", async () => {
  const calls = [];
  const events = [];
  const finished = await runRoundtable({
    participants: ["coder", "reviewer", "writer"],
    userText: "看看",
    promptFor: (id) => id,
    speak: async (id) => {
      calls.push(id);
      return null;
    },
    cancelled: () => false,
    onEvent: (event) => events.push(event),
  });
  // 每人试了一次，整轮没有一句有效发言，到此为止
  assert.deepEqual(calls, ["coder", "reviewer", "writer"]);
  assert.equal(finished, "settled");
  assert.deepEqual(events.filter((e) => e.type === "turn_finished"), []);
});
