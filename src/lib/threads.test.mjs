import test from "node:test";
import assert from "node:assert/strict";
import {
  forkThreadAt,
  historyTurnsOf,
  lastCommittedResponseId,
  needsHistorySeed,
  pendingApprovalOf,
  sanitizeStoredThreads,
  sessionKeyOf,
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

test("在对话末尾派生：续接方式与原对话一致", () => {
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
  assert.equal(copy.remoteSessionId, "sess_1");

  // 挂在服务端会话上的对话从中间派生时，不能带着原会话 id：原会话后面还有内容
  const middle = forkThreadAt({ ...bound, messages: [...bound.messages, message("rm_2", "user", "第二句", "done")] }, "rm_1", "th_mid", 9);
  assert.equal(middle.remoteSessionId, null);
  assert.equal(middle.lastResponseId, null);
  assert.equal(needsHistorySeed(middle), true);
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
