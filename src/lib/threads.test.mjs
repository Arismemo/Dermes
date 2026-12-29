import test from "node:test";
import assert from "node:assert/strict";
import {
  approvalRecordsOf,
  bindServerFork,
  closePendingPrompts,
  forkThreadAt,
  hasCommittedServerTurn,
  historyTurnsOf,
  lastCommittedResponseId,
  needsHistorySeed,
  pendingApprovalOf,
  pendingClarifyOf,
  sanitizeStoredThreads,
  sessionKeyOf,
  settleApprovalInMessage,
  settleClarifyInMessage,
  settleTurn,
  withRequestedApproval,
  withRequestedClarify,
} from "./threads.ts";

const message = (id, role, content, status, extra = {}) => ({
  id,
  role,
  content,
  status,
  createdAt: 1,
  ...extra,
});
const approval = {
  runId: "run_1",
  approvalId: "prompt_1",
  toolName: "terminal",
  commandPreview: "ls",
  detail: "",
};

const crashedThread = () => ({
  id: "th_1",
  title: "旧对话",
  profileId: "local",
  lastResponseId: "resp_half",
  messages: [
    message("u1", "user", "第一句", "done"),
    message("a1", "assistant", "答完了", "done", { responseId: "resp_1" }),
    message("u2", "user", "第二句", "done"),
    message("a2", "assistant", "写了一半", "streaming", {
      responseId: "resp_half",
      toolCalls: [{ callId: "c1", name: "terminal", arguments: "{}", status: "running" }],
      pendingApproval: approval,
    }),
  ],
});

test("启动清洗把异常退出留下的半截状态收尾", () => {
  const raw = [crashedThread()];

  const [thread] = sanitizeStoredThreads(raw);

  const half = thread.messages[3];
  assert.equal(half.status, "cancelled");
  assert.equal(half.toolCalls[0].status, "done");
  assert.equal(half.pendingApproval.resolvedChoice, "aborted");
  // 没有会话键的旧数据补上，之后发消息时服务端才能把各轮归到一起
  assert.equal(thread.sessionKey, "dermes-th_1");
  // 传入的数据不被改动
  assert.equal(raw[0].lastResponseId, "resp_half");
  assert.equal(raw[0].messages[3].status, "streaming");
});

test("启动清洗不把半截的响应 id 当成续接点", () => {
  const [thread] = sanitizeStoredThreads([crashedThread()]);
  // 续接点修回最后一条真正完成的回答。中途断掉的那一轮在服务端没有落库，拿它的 id 续聊会 400/404
  assert.equal(thread.lastResponseId, "resp_1");
});

test("启动清洗丢掉结构不对的条目，留下还能用的", () => {
  assert.deepEqual(sanitizeStoredThreads("不是数组"), []);
  assert.deepEqual(sanitizeStoredThreads([null, 7, { id: 1 }, { title: "没有消息" }]), []);

  const mixed = sanitizeStoredThreads([
    { id: "t1", messages: "不是数组" },
    { id: "t2", messages: [null, "坏消息", message("u1", "user", "好的", "done")] },
  ]);
  assert.equal(mixed.length, 1);
  assert.equal(mixed[0].id, "t2");
  assert.equal(mixed[0].messages.length, 1);
});

test("已经有结论的审批记录原样保留", () => {
  const [thread] = sanitizeStoredThreads([
    {
      id: "th_9",
      lastResponseId: null,
      messages: [
        message("a1", "assistant", "好的", "done", {
          pendingApproval: { ...approval, resolvedChoice: "once" },
        }),
      ],
    },
  ]);
  assert.equal(thread.messages[0].pendingApproval.resolvedChoice, "once");
});

test("续接点只认跑完的回答，不认出错和被取消的", () => {
  const messages = [
    message("a1", "assistant", "出错", "error", { responseId: "resp_err" }),
    message("a2", "assistant", "停了", "cancelled", { responseId: "resp_cut" }),
    message("a3", "assistant", "跑完", "done", { responseId: "resp_ok" }),
  ];
  assert.equal(lastCommittedResponseId(messages), "resp_ok");

  // 步数用尽的那一轮也算落了库，可以接着续跑
  assert.equal(
    lastCommittedResponseId([message("a4", "assistant", "没做完", "incomplete", { responseId: "resp_half_done" })]),
    "resp_half_done"
  );
  assert.equal(lastCommittedResponseId(messages.slice(0, 2)), null);
  // Runs 模式下响应 id 是空的
  assert.equal(lastCommittedResponseId([message("a5", "assistant", "好的", "done", { responseId: "" })]), null);
});

test("带给服务端的历史只含说过的话和答完的回答", () => {
  const turns = historyTurnsOf([
    message("u1", "user", "看看这个文件", "done", { attachedFiles: ["main.rs", "lib.rs"] }),
    message("a1", "assistant", "半截", "cancelled"),
    message("a2", "assistant", "出错", "error"),
    message("a3", "assistant", "  ", "done"),
    message("a4", "assistant", "答完了", "done"),
  ]);
  assert.deepEqual(turns, [
    {
      role: "user",
      content: "看看这个文件\n（这条消息附带了文件：main.rs、lib.rs，内容没有带过来）",
    },
    { role: "assistant", content: "答完了" },
  ]);
});

test("没有响应链也没有服务端会话可续时，下一句要带上之前的历史", () => {
  const twoTurns = [
    message("u1", "user", "第一句", "done"),
    message("a1", "assistant", "答完了", "done", { responseId: "resp_1" }),
    message("u2", "user", "第二句", "done"),
    message("a2", "assistant", "又答完了", "done", { responseId: "resp_2" }),
  ];
  const threadOf = (messages, extra = {}) => ({
    id: "th_x",
    profileId: "local",
    sessionKey: "dermes-th_x",
    lastResponseId: null,
    messages,
    updatedAt: 0,
    ...extra,
  });
  // 响应链和服务端会话任有一个能续，就不带历史：服务端自己的记录才是准的
  assert.equal(needsHistorySeed(threadOf(twoTurns, { lastResponseId: "resp_2" })), false);
  assert.equal(needsHistorySeed(threadOf(twoTurns, { remoteSessionId: "sess_1" })), false);
  // 刚建出来还没有内容的对话没什么可带
  assert.equal(needsHistorySeed(threadOf([])), false);
  // 第一轮没跑完就断掉的新对话：服务端完全不知道上一句说过什么
  assert.equal(
    needsHistorySeed({ messages: [message("u1", "user", "第一句", "done"), message("a1", "assistant", "半截", "cancelled")] }),
    true
  );
});

test("从对话中间派生：本地分支切到分支点为止", () => {
  const source = {
    id: "th_1",
    title: "原对话",
    profileId: "local",
    sessionKey: "dermes-th_1",
    lastResponseId: "resp_2",
    workingDir: "~/code",
    modelOverride: "relay/reasoning-max",
    messages: [
      message("u1", "user", "第一句", "done"),
      message("a1", "assistant", "第一答", "done", { responseId: "resp_1" }),
      message("u2", "user", "第二句", "done"),
      message("a2", "assistant", "第二答", "done", { responseId: "resp_2" }),
    ],
    updatedAt: 1,
  };

  const branch = forkThreadAt(source, "a1", "th_branch", 9);
  assert.equal(branch.id, "th_branch");
  assert.equal(branch.title, "原对话（分支）");
  assert.equal(branch.sessionKey, "dermes-th_branch");
  assert.deepEqual(branch.messages.map((m) => m.id), ["u1", "a1"]);
  // 响应链断在分支点上，之后的对话从那里分叉
  assert.equal(branch.lastResponseId, "resp_1");
  assert.equal(branch.remoteSessionId, null);
  assert.equal(branch.workingDir, "~/code");
  assert.equal(branch.modelOverride, "relay/reasoning-max");
  assert.equal(branch.updatedAt, 9);
  // 原对话不受影响
  assert.equal(source.messages.length, 4);
});

test("分支记着原对话发给哪位专家分身，但不带走永久主对话和圆桌的身份", () => {
  const canonical = {
    id: "botchat:local:coder",
    title: "Bot Chat",
    profileId: "local",
    botId: "coder",
    isCanonicalBotChat: true,
    sessionKey: "botchat-coder",
    remoteSessionId: "sess_1",
    lastResponseId: null,
    messages: [message("u1", "user", "第一句", "done")],
    updatedAt: 1,
  };
  const branch = forkThreadAt(canonical, "u1", "th_branch", 9);
  // 分支里说的话照样发给 coder，不会串到 default 去
  assert.equal(branch.botId, "coder");
  // 分支是一段普通对话：不藏在花名册后面，/new 也不必改成 /compact
  assert.equal(branch.isCanonicalBotChat, undefined);
  assert.equal(branch.remoteSessionId, null);

  const roundtable = { ...canonical, id: "th_1", isCanonicalBotChat: undefined, participantBotIds: ["coder", "reviewer"] };
  const copy = forkThreadAt(roundtable, "u1", "th_copy", 9);
  assert.equal(copy.participantBotIds, undefined);

  // 没有分身的对话，分支里也不多出这个字段
  const plain = { ...canonical, botId: undefined, isCanonicalBotChat: undefined };
  assert.equal(Object.hasOwn(forkThreadAt(plain, "u1", "th_plain", 9), "botId"), false);
});

test("在对话末尾派生：接得上响应链，但不带原会话 id", () => {
  const bound = {
    id: "remote:sess_1",
    title: "CLI 里的对话",
    profileId: "local",
    remoteSessionId: "sess_1",
    lastResponseId: null,
    workingDir: null,
    modelOverride: null,
    messages: [message("rm_0", "user", "第一句", "done"), message("rm_1", "assistant", "第一答", "done")],
    updatedAt: 1,
  };
  const copy = forkThreadAt(bound, "rm_1", "th_copy", 9);
  // 刚派生出来的分支不认原会话：服务端不支持派生时接着聊，会写进原会话里
  assert.equal(copy.remoteSessionId, null);
  // 响应链和会话都接不上，第一轮靠历史补种
  assert.equal(copy.seedHistoryOnce, true);
  assert.equal(needsHistorySeed(copy), true);

  // 挂在服务端会话上的对话从中间派生时，不能带着原会话 id：原会话后面还有内容
  const middle = forkThreadAt({ ...bound, messages: [...bound.messages, message("rm_2", "user", "第二句", "done")] }, "rm_1", "th_mid", 9);
  assert.equal(middle.remoteSessionId, null);
  assert.equal(middle.lastResponseId, null);
  assert.equal(middle.seedHistoryOnce, true);
  assert.equal(needsHistorySeed(middle), true);

  // 本地对话在末尾派生：响应链还在，不需要补种
  const chained = forkThreadAt(
    {
      ...bound,
      remoteSessionId: null,
      lastResponseId: "resp_2",
      messages: [...bound.messages, message("a2", "assistant", "第二答", "done", { responseId: "resp_2" })],
    },
    "a2",
    "th_chain",
    9
  );
  assert.equal(chained.lastResponseId, "resp_2");
  assert.equal(chained.seedHistoryOnce, false);
  assert.equal(needsHistorySeed(chained), false);
});

test("服务端派生成功后，分支接在新的会话上，不再补种历史", () => {
  const source = {
    id: "remote:sess_1",
    title: "CLI 里的对话",
    profileId: "local",
    remoteSessionId: "sess_1",
    lastResponseId: null,
    messages: [message("rm_0", "user", "第一句", "done"), message("rm_1", "assistant", "第一答", "done")],
    updatedAt: 1,
  };
  const forked = forkThreadAt(source, "rm_1", "th_fork", 9);
  const bound = bindServerFork(forked, "sess_forked");
  assert.equal(bound.remoteSessionId, "sess_forked");
  assert.equal(bound.seedHistoryOnce, false);
  assert.equal(bindServerFork({ ...forked, lastResponseId: "resp_old" }, "sess_forked").lastResponseId, null);
  // 新会话自己带着上下文，不能再把历史覆盖上去
  assert.equal(needsHistorySeed(bound), false);
  // 原对话和刚派生出来的那份都不受影响
  assert.equal(forked.remoteSessionId, null);
  assert.equal(source.remoteSessionId, "sess_1");
});

test("Runs 模式下服务端已经记住了前面的轮次，后续不再每轮重发历史", () => {
  // Runs 模式没有响应 id；任务排队时连会话 id 也没带回来
  const runsThread = {
    id: "th_runs",
    profileId: "local",
    sessionKey: "dermes-th_runs",
    remoteSessionId: null,
    lastResponseId: null,
    messages: [
      message("u1", "user", "第一句", "done"),
      message("a1", "assistant", "第一答", "done", { runId: "run_1", responseId: "" }),
      message("u2", "user", "第二句", "done"),
      message("a2", "assistant", "第二答", "done", { runId: "run_2", responseId: "" }),
    ],
    updatedAt: 0,
  };
  // 第一轮已经跑完：服务端记得它和中间的工具调用，再带 conversation_history 会把这些冲掉
  assert.equal(hasCommittedServerTurn(runsThread), true);
  assert.equal(needsHistorySeed(runsThread), false);

  // 没跑完的不算：出错、被取消的那一轮服务端没有落库
  for (const status of ["error", "cancelled", "streaming"]) {
    const failed = { ...runsThread, messages: [message("u1", "user", "第一句", "done"), message("a1", "assistant", "半截", status, { runId: "run_1" })] };
    assert.equal(hasCommittedServerTurn(failed), false, status);
    assert.equal(needsHistorySeed(failed), true, status);
  }
  // 步数用尽的那一轮算落了库
  assert.equal(hasCommittedServerTurn({ ...runsThread, messages: [message("a1", "assistant", "没做完", "incomplete", { runId: "run_1" })] }), true);
  // 空的 runId / responseId 不算
  assert.equal(hasCommittedServerTurn({ ...runsThread, messages: [message("a1", "assistant", "答完了", "done", { runId: "", responseId: "" })] }), false);
  // 用户说的话不算服务端的轮次
  assert.equal(hasCommittedServerTurn({ ...runsThread, messages: [message("u1", "user", "第一句", "done")] }), false);
  // 响应链和服务端会话任有一个能续也算
  assert.equal(hasCommittedServerTurn({ ...runsThread, messages: [], lastResponseId: "resp_1" }), true);
  assert.equal(hasCommittedServerTurn({ ...runsThread, messages: [], remoteSessionId: "sess_1" }), true);
});

test("本地分支只在第一轮补种历史，答完一轮就关掉", () => {
  const branch = {
    id: "th_branch",
    profileId: "local",
    sessionKey: "dermes-th_branch",
    remoteSessionId: null,
    lastResponseId: null,
    seedHistoryOnce: true,
    messages: [
      message("u1", "user", "原问题", "done"),
      message("a1", "assistant", "原回答", "done", { responseId: "resp_1" }),
    ],
    updatedAt: 0,
  };
  // 第一轮要带：分支里服务端还什么都不知道
  assert.equal(needsHistorySeed(branch), true);
  // 第一轮没跑完：下一轮还得带
  const interrupted = { ...branch, messages: [...branch.messages, message("u2", "user", "接着问", "done"), message("a2", "assistant", "半截", "error", { runId: "run_2" })] };
  assert.equal(needsHistorySeed(interrupted), true);
  // 跑完一轮之后关掉：之后每轮再带历史会覆盖服务端的工具上下文
  const settled = settleTurn(interrupted, {
    messageId: "a2",
    responseId: "",
    runId: "run_2",
    incomplete: false,
    cancelled: false,
  });
  assert.equal(settled.seedHistoryOnce, false);
  assert.equal(needsHistorySeed(settled), false);
  // 分支里没有可带的内容时没什么可补种
  assert.equal(needsHistorySeed({ ...branch, messages: [] }), false);
});

test("分支点找不到时整份复制", () => {
  const source = { ...crashedThread(), remoteSessionId: null };
  const copy = forkThreadAt(source, "不存在", "th_copy", 9);
  assert.equal(copy.messages.length, 4);
  assert.equal(copy.lastResponseId, "resp_half");
});

test("等用户决定的审批卡片只认当前这一轮的回答", () => {
  const waiting = crashedThread();
  assert.equal(pendingApprovalOf([waiting], "th_1").approvalId, "prompt_1");
  assert.equal(pendingApprovalOf([waiting], "别的对话"), undefined);
  // 已经有结论、或者不在最后一条上的，都不算在等
  assert.equal(pendingApprovalOf([{ ...waiting, messages: [...waiting.messages.slice(0, 3)] }], "th_1"), undefined);
  const resolved = { ...waiting, messages: waiting.messages.map((m) => (m.pendingApproval ? { ...m, pendingApproval: { ...approval, resolvedChoice: "once" } } : m)) };
  assert.equal(pendingApprovalOf([resolved], "th_1"), undefined);
});

test("会话键跟着对话 id 走", () => {
  assert.equal(sessionKeyOf("th_1"), "dermes-th_1");
  assert.equal(sessionKeyOf("remote-sess_1"), "dermes-remote-sess_1");
});

test("同一轮里先后来了多条审批，处理过的逐条归档，不互相覆盖", () => {
  const first = { ...approval, approvalId: "prompt_1", commandPreview: "rm -rf build" };
  const second = { ...approval, approvalId: "prompt_2", commandPreview: "git push --force" };
  const third = { ...approval, approvalId: "prompt_3", commandPreview: "sudo systemctl restart app" };

  let messageState = message("a1", "assistant", "先清理再推送", "streaming");
  messageState = withRequestedApproval(messageState, first);
  assert.equal(messageState.pendingApproval.approvalId, "prompt_1");
  assert.deepEqual(messageState.approvalHistory, undefined);

  // 第一条已经点了"允许一次"，第二条才来：第一条进历史，第二条挂在消息上
  messageState = withRequestedApproval({ ...messageState, pendingApproval: { ...first, resolvedChoice: "once" } }, second);
  assert.equal(messageState.pendingApproval.approvalId, "prompt_2");
  assert.deepEqual(messageState.approvalHistory.map((a) => [a.approvalId, a.resolvedChoice]), [["prompt_1", "once"]]);

  messageState = withRequestedApproval({ ...messageState, pendingApproval: { ...second, resolvedChoice: "deny" } }, third);
  assert.equal(messageState.pendingApproval.approvalId, "prompt_3");
  // 以前这里是直接覆盖，前两条的记录就没了
  assert.deepEqual(
    messageState.approvalHistory.map((a) => [a.approvalId, a.resolvedChoice]),
    [
      ["prompt_1", "once"],
      ["prompt_2", "deny"],
    ]
  );

  // 轨迹里列出的是历史加上已经有结论的当前这条；还没决定的当前这条不列
  assert.deepEqual(approvalRecordsOf(messageState.approvalHistory, messageState.pendingApproval).map((a) => a.approvalId), ["prompt_1", "prompt_2"]);
  assert.deepEqual(
    approvalRecordsOf(messageState.approvalHistory, { ...third, resolvedChoice: "session" }).map((a) => a.approvalId),
    ["prompt_1", "prompt_2", "prompt_3"]
  );
  assert.deepEqual(approvalRecordsOf(undefined, { ...approval, resolvedChoice: "once" }), [{ ...approval, resolvedChoice: "once" }]);
  assert.deepEqual(approvalRecordsOf(undefined, approval), []);
  assert.deepEqual(approvalRecordsOf(undefined, undefined), []);

  // 上一条还没记下决定就来了并发新审批：保留队首待答，新审批进入 FIFO 队列，绝不把未答的队首误标为 ended
  const queued = withRequestedApproval(withRequestedApproval(message("a9", "assistant", "", "streaming"), first), second);
  assert.equal(queued.pendingApproval.approvalId, "prompt_1");
  assert.equal(queued.pendingApproval.resolvedChoice, undefined);
  assert.deepEqual(queued.approvalQueue.map((a) => a.approvalId), ["prompt_2"]);
  assert.equal(queued.approvalHistory, undefined);

  // 第三条并发到达同样排队；若后台第二条先在别处 settled，从后台队列直接归档，不冲掉队首第一条
  const queued3 = withRequestedApproval(queued, third);
  assert.deepEqual(queued3.approvalQueue.map((a) => a.approvalId), ["prompt_2", "prompt_3"]);
  const outOfOrder = settleApprovalInMessage(queued3, "prompt_2", (item) => ({ ...item, resolvedChoice: "deny" }));
  assert.equal(outOfOrder.pendingApproval.approvalId, "prompt_1");
  assert.deepEqual(outOfOrder.approvalQueue.map((a) => a.approvalId), ["prompt_3"]);
  assert.deepEqual(outOfOrder.approvalHistory.map((a) => [a.approvalId, a.resolvedChoice]), [["prompt_2", "deny"]]);

  // 队首解决后，下一条待决审批自动晋升为 pendingApproval
  const promoted = settleApprovalInMessage(outOfOrder, "prompt_1", (item) => ({ ...item, resolvedChoice: "once" }));
  assert.equal(promoted.pendingApproval.approvalId, "prompt_3");
  assert.equal(promoted.approvalQueue, undefined);
  assert.deepEqual(promoted.approvalHistory.map((a) => [a.approvalId, a.resolvedChoice]), [
    ["prompt_2", "deny"],
    ["prompt_1", "once"],
  ]);

  // 轮次结束或中断时，队首与队列中所有未决审批统一归档为 ended/cancelled
  const closedAll = closePendingPrompts(queued3, "ended");
  assert.equal(closedAll.approvalQueue, undefined);
  assert.equal(closedAll.pendingApproval.approvalId, "prompt_3");
  assert.equal(closedAll.pendingApproval.resolvedChoice, "ended");
  assert.deepEqual(closedAll.approvalHistory.map((a) => [a.approvalId, a.resolvedChoice]), [
    ["prompt_1", "ended"],
    ["prompt_2", "ended"],
  ]);
});

test("待澄清请求同样支持 FIFO 队列、去重晋升与会话级检索", () => {
  const c1 = { runId: "run_1", promptId: "cl_1", question: "选哪种格式？", choices: ["JSON", "YAML"] };
  const c2 = { runId: "run_1", promptId: "cl_2", question: "是否覆盖原文件？" };

  let m = withRequestedClarify(message("a1", "assistant", "", "streaming"), c1);
  m = withRequestedClarify(m, c1); // 重复重放不重复入队
  m = withRequestedClarify(m, c2);
  assert.equal(m.pendingClarify.promptId, "cl_1");
  assert.deepEqual(m.clarifyQueue.map((c) => c.promptId), ["cl_2"]);

  const th = { id: "th_c", profileId: "local", sessionKey: "dermes-th_c", lastResponseId: null, messages: [m], updatedAt: 1 };
  assert.equal(pendingClarifyOf([th], "th_c")?.promptId, "cl_1");

  m = settleClarifyInMessage(m, "cl_1", (item) => ({ ...item, resolved: true, answer: "JSON" }));
  assert.equal(m.pendingClarify.promptId, "cl_2");
  assert.equal(m.clarifyQueue, undefined);

  m = settleClarifyInMessage(m, "cl_2", (item) => ({ ...item, resolved: true, answer: "是" }));
  assert.equal(m.pendingClarify.answer, "是");
  assert.equal(m.pendingClarify.resolved, true);
  assert.equal(pendingClarifyOf([{ ...th, messages: [m] }], "th_c"), undefined);
});

test("一轮答完：提交续接点，并记下收尾时才拿到的会话 id", () => {
  const threadOf = (extra = {}) => ({
    id: "th_x",
    profileId: "local",
    sessionKey: "dermes-th_x",
    lastResponseId: null,
    messages: [
      message("u1", "user", "看看目录", "done"),
      message("a1", "assistant", "两个文件", "streaming", {
        runId: "run_1",
        responseId: "",
        toolCalls: [{ callId: "c1", name: "terminal", arguments: "{}", status: "running" }],
        pendingApproval: approval,
      }),
    ],
    updatedAt: 0,
    ...extra,
  });

  // Runs 模式、任务排队：started 事件没有会话 id，completed 事件才带回来
  const settled = settleTurn(threadOf({ seedHistoryOnce: true }), {
    messageId: "a1",
    responseId: "",
    runId: "run_1",
    sessionId: "sess_late",
    incomplete: false,
    cancelled: false,
  });
  assert.equal(settled.remoteSessionId, "sess_late");
  assert.equal(settled.seedHistoryOnce, false);
  // Runs 模式没有响应 id，续接点保持原样
  assert.equal(settled.lastResponseId, null);
  assert.equal(settled.messages[1].status, "done");
  assert.equal(settled.messages[1].errorMessage, undefined);
  assert.equal(settled.messages[1].toolCalls[0].status, "done");
  // 还挂着的审批卡片随任务结束收起
  assert.equal(settled.messages[1].pendingApproval.resolvedChoice, "ended");
  // 已经有的审批结论不被改写
  assert.equal(
    settleTurn(
      {
        ...threadOf(),
        messages: threadOf().messages.map((m) => (m.pendingApproval ? { ...m, pendingApproval: { ...approval, resolvedChoice: "deny" } } : m)),
      },
      { messageId: "a1", responseId: "", incomplete: false, cancelled: false }
    ).messages[1].pendingApproval.resolvedChoice,
    "deny"
  );
  // 已经有的会话 id 不会被空的覆盖掉
  assert.equal(settleTurn(threadOf({ remoteSessionId: "sess_old" }), { messageId: "a1", responseId: "", incomplete: false, cancelled: false }).remoteSessionId, "sess_old");
  // Responses 模式：响应 id 就是续接点
  const responses = settleTurn(threadOf({ lastResponseId: "resp_1" }), {
    messageId: "a1",
    responseId: "resp_2",
    sessionId: null,
    incomplete: false,
    cancelled: false,
  });
  assert.equal(responses.lastResponseId, "resp_2");
  assert.equal(responses.messages[1].responseId, "resp_2");
  assert.equal(responses.remoteSessionId, null);

  // 没做完：标成 incomplete，续接点照常提交，界面给出"继续执行"
  const incomplete = settleTurn(threadOf(), { messageId: "a1", responseId: "resp_3", incomplete: true, cancelled: false });
  assert.equal(incomplete.messages[1].status, "incomplete");
  assert.equal(incomplete.lastResponseId, "resp_3");

  // 传入的数据不被改动
  const original = threadOf();
  settleTurn(original, { messageId: "a1", responseId: "", incomplete: false, cancelled: false });
  assert.equal(original.messages[1].status, "streaming");
  assert.equal(original.messages[1].toolCalls[0].status, "running");
});

test("服务端取消的这一轮按 cancelled 收尾，续接点原样保留", () => {
  const thread = {
    id: "th_x",
    profileId: "local",
    sessionKey: "dermes-th_x",
    remoteSessionId: "sess_1",
    lastResponseId: "resp_prev",
    seedHistoryOnce: false,
    messages: [
      message("u1", "user", "继续", "done"),
      message("a1", "assistant", "写到一半", "streaming", {
        runId: "run_2",
        responseId: "resp_half",
        toolCalls: [{ callId: "c1", name: "terminal", arguments: "{}", status: "running" }],
        pendingApproval: approval,
      }),
    ],
    updatedAt: 0,
  };
  const settled = settleTurn(thread, {
    messageId: "a1",
    // 被取消时后端把响应 id 留空
    responseId: "",
    runId: "run_2",
    sessionId: "sess_1",
    incomplete: false,
    cancelled: true,
  });
  // 以前这一轮会被标成 done
  assert.equal(settled.messages[1].status, "cancelled");
  // 半截的响应 id 不能拿来续聊
  assert.equal(settled.lastResponseId, "resp_prev");
  assert.equal(settled.remoteSessionId, "sess_1");
  assert.equal(settled.messages[1].toolCalls[0].status, "done");
  assert.equal(settled.messages[1].pendingApproval.resolvedChoice, "cancelled");
  // 被取消的轮次不算服务端落过库
  assert.equal(lastCommittedResponseId(settled.messages), null);

  // 被取消的这一轮不动"首轮补种历史"：下一轮还得带上
  const branch = { ...thread, remoteSessionId: null, lastResponseId: null, seedHistoryOnce: true };
  assert.equal(settleTurn(branch, { messageId: "a1", responseId: "", incomplete: false, cancelled: true }).seedHistoryOnce, true);
  assert.equal(settleTurn(branch, { messageId: "a1", responseId: "", sessionId: "sess_new", incomplete: false, cancelled: false }).seedHistoryOnce, false);
});
