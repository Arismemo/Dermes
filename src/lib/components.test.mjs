import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { approvalRecordsOf } from "./threads.ts";
import { botAccentHex } from "./bots.ts";

/**
 * 组件是 .tsx，Node 自己读不了。仓库里现成的 typescript 能把它们转成 CommonJS，
 * 不用另引测试框架：装一个 require 钩子按需编译，再用 react-dom/server 渲染成 HTML 来断言。
 */
const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const ts = require("typescript");

for (const extension of [".ts", ".tsx"]) {
  require.extensions[extension] = (module, filename) => {
    const { outputText } = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        jsx: ts.JsxEmit.ReactJSX,
        target: ts.ScriptTarget.ES2021,
        esModuleInterop: true,
      },
      fileName: filename,
    });
    // `Module#_compile` 是 Node 的内部接口，仓库要求的 Node 22 上可用
    module._compile(outputText, filename);
  };
}

const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const components = (file) => require(path.join(here, "..", "components", file));

const render = (element) => renderToStaticMarkup(element);

/** 标签之间的文字，按出现顺序排成一列 */
const textsOf = (html) =>
  html
    .replace(/<svg[\s\S]*?<\/svg>/g, "")
    .split(/<[^>]+>/)
    .map((text) => text.trim())
    .filter(Boolean);

const approval = (approvalId, extra = {}) => ({
  runId: "run_1",
  approvalId,
  toolName: "terminal",
  commandPreview: "ls",
  detail: "",
  ...extra,
});

test("审批卡片上有始终允许，而且四个按钮都能点", () => {
  const { ApprovalBanner } = components("ApprovalBanner.tsx");
  const banner = (extra) =>
    render(React.createElement(ApprovalBanner, { approval: approval("ap_1", extra), onDecide() {} }));
  // 按钮顺序：有详情时展开按钮在最上，下面一行依次是三个放行档位和拒绝
  const html = banner({ commandPreview: "rm -rf build", detail: '{"command":"rm -rf build"}' });
  const labels = [...html.matchAll(/<button([^>]*)>([\s\S]*?)<\/button>/g)].map(([, attrs, body]) => ({
    disabled: /\sdisabled(?!:)/.test(attrs),
    label: textsOf(body).join(""),
  }));
  assert.deepEqual(
    labels.map((button) => button.label),
    ["详情", "允许一次", "本会话允许", "始终允许", "拒绝"]
  );
  // 刚渲染出来、还没点的时候没有哪个按钮是禁用的
  assert.deepEqual(labels.filter((button) => button.disabled), []);
  assert.ok(html.includes("rm -rf build"));

  // 服务端没给详情时只有四个决定按钮，始终允许也在
  const brief = banner({ detail: "" });
  assert.deepEqual(
    [...brief.matchAll(/<button([^>]*)>([\s\S]*?)<\/button>/g)].map(([, , body]) => textsOf(body).join("")),
    ["允许一次", "本会话允许", "始终允许", "拒绝"]
  );

  // 有了结论的卡片不再显示
  assert.equal(banner({ resolvedChoice: "always" }), "");
});

test("侧栏高亮的是传进来的那个对话，刚点开的服务端会话也算", () => {
  const { Sidebar } = components("Sidebar.tsx");
  const thread = (id, title, extra = {}) => ({
    id,
    title,
    profileId: "local",
    sessionKey: `dermes-${id}`,
    lastResponseId: null,
    messages: [],
    updatedAt: 1,
    ...extra,
  });
  const threads = [
    thread("th_1", "本地对话"),
    // 还没点开过的服务端会话，侧栏里只是一个占位
    thread("remote:sess_9", "CLI 里的对话", { remoteSessionId: "sess_9", source: "CLI" }),
  ];
  const props = { threads, onSelectThread() {}, onDeleteThread() {} };

  // 选中态写在每一行的开头；行内删除按钮的悬停底色是另一个值，不能拿来判断
  const highlighted = (html) => [...html.matchAll(/<div class="group([^"]*)"/g)].map(([, classes]) =>
    classes.split(/\s+/).includes("bg-black/[0.07]")
  );

  for (const mode of ["pinned", "floating"]) {
    // 以前这里传的是"当前已经读回来的对话"，刚点开的会话要等历史读完才高亮
    const html = render(React.createElement(Sidebar, { ...props, mode, activeThreadId: "remote:sess_9" }));
    assert.deepEqual(highlighted(html), [false, true], mode);
    // 没有选中任何对话时都不高亮
    const none = render(React.createElement(Sidebar, { ...props, mode, activeThreadId: null }));
    assert.deepEqual(highlighted(none), [false, false], mode);
    // 侧栏里不再有别针按钮，展开收起走顶栏和 ⌘B
    assert.ok(!/lucide-pin|固定侧边栏|收起侧边栏/.test(html), mode);
  }
});

test("同一轮里的多次审批逐条留在执行轨迹里", () => {
  const { ApprovalRecords, ExecutionTrace } = components("ExecutionTrace.tsx");
  const history = [
    approval("ap_1", { commandPreview: "rm -rf build", resolvedChoice: "once" }),
    approval("ap_2", { toolName: "browser", commandPreview: "https://example.com", resolvedChoice: "deny" }),
  ];
  const current = approval("ap_3", { toolName: "editor", commandPreview: "main.rs", resolvedChoice: "session" });

  // 三条都在，顺序和先后一致，各带自己的结论
  const html = render(
    React.createElement(ApprovalRecords, { records: approvalRecordsOf(history, current) })
  );
  assert.deepEqual(textsOf(html), [
    "已允许一次：terminal",
    "· rm -rf build",
    "已拒绝：browser",
    "· https://example.com",
    "本会话已允许：editor",
    "· main.rs",
  ]);
  // 放行的是对勾，拒绝的是红色的叉
  assert.equal((html.match(/lucide-check/g) || []).length, 2);
  assert.equal((html.match(/lucide-x/g) || []).length, 1);
  assert.ok(html.includes("text-rose-500"));

  // 随任务中断的那条用灰色的叉，不画成放行
  const interrupted = render(
    React.createElement(ApprovalRecords, { records: approvalRecordsOf([], approval("ap_9", { resolvedChoice: "cancelled" })) })
  );
  assert.deepEqual(textsOf(interrupted), ["随任务中断，未执行：terminal", "· ls"]);
  assert.ok(!interrupted.includes("text-emerald-500") && !interrupted.includes("text-rose-500"));

  // 轨迹折叠时，标题上能看出有审批记录
  const trace = (props) => render(React.createElement(ExecutionTrace, { isStreaming: false, ...props }));
  assert.deepEqual(textsOf(trace({ approvalHistory: history, approval: current })), ["审批记录"]);
  // 当前这条还没决定、以前也没有归档过的：什么都不显示
  assert.equal(trace({ approval: approval("ap_3") }), "");
  assert.equal(trace({}), "");
});

test("消息上的审批历史会交给执行轨迹显示", () => {
  const { MessageItem } = components("MessageItem.tsx");
  const message = (extra) =>
    render(
      React.createElement(MessageItem, {
        message: {
          id: "a1",
          role: "assistant",
          content: "",
          status: "done",
          createdAt: 1,
          ...extra,
        },
        onDecideApproval() {},
      })
    );
  // 归档的审批即使消息上已经没有挂着的卡片，也要在轨迹里留着
  const html = message({ approvalHistory: [approval("ap_1", { resolvedChoice: "always" })] });
  assert.ok(textsOf(html).includes("审批记录"), html);
  assert.equal(message({}).includes("审批记录"), false);
});

test("暂停中的定时任务显示恢复图标，不和运行中的暂停图标混在一起", () => {
  const { JobRow, JobsSheet } = components("JobsSheet.tsx");
  const job = (extra) => ({ id: "job_1", name: "每日巡检", schedule: "0 9 * * *", prompt: "看一眼服务状态", paused: false, ...extra });
  const props = { onAction() {}, onDelete() {} };

  // 运行中：按钮按下去是暂停
  const running = render(React.createElement(JobRow, { ...props, confirming: false, job: job({}) }));
  assert.ok(running.includes("lucide-pause") && !running.includes("lucide-rotate-ccw"));
  assert.ok(running.includes('title="暂停任务"'));

  // 已暂停：按下去是恢复。以前这里还是同一个暂停图标
  const paused = render(React.createElement(JobRow, { ...props, confirming: false, job: job({ paused: true }) }));
  assert.ok(paused.includes("lucide-rotate-ccw") && !paused.includes("lucide-pause"));
  assert.ok(paused.includes('title="恢复任务"'));
  // 琥珀色的恢复图标，和灰色的暂停区分开
  const icon = paused.match(/<svg[^>]*lucide-rotate-ccw[^>]*>/)[0];
  assert.ok(icon.includes("text-amber-500"), icon);
  assert.ok(!paused.includes("确认删除"));

  // 第二次点删除才真删：第一次只是把它变成确认态
  const confirming = render(React.createElement(JobRow, { ...props, confirming: true, job: job({ paused: true }) }));
  assert.ok(confirming.includes("确认删除") && confirming.includes('title="再点一下确认删除"'));

  // 面板没打开时什么都不渲染
  const escapeGuardRef = { current: () => false };
  assert.equal(
    render(React.createElement(JobsSheet, { open: false, onClose() {}, escapeGuardRef })),
    ""
  );
});

const bots = [
  { id: "default", name: "Hermes", description: "默认主控 Agent", model: "gpt-x", isDefault: true, hasSoul: true, busy: false },
  { id: "coder", name: "Rust 架构师", description: "负责并发安全审计", model: "glm-5.3-flash", isDefault: false, hasSoul: true, busy: false },
  { id: "reviewer", name: "挑刺员", description: "负责找反例", isDefault: false, hasSoul: false, busy: true },
];
const chatThread = (id, title, extra = {}) => ({
  id,
  title,
  profileId: "local",
  sessionKey: `dermes-${id}`,
  lastResponseId: null,
  messages: [],
  updatedAt: 1,
  ...extra,
});

test("@ 补全浮层先列专家分身再列技能，只有技能时和以前一样", () => {
  const { SkillPopover } = components("SkillPopover.tsx");
  const skill = (name, description) => ({ kind: "skill", name, label: name, description });
  const bot = (name, label) => ({ kind: "bot", name, label, description: "", accentHex: "#6366f1" });

  // 没有分身候选：标题还是原来那句，没有多出分组
  const skillsOnly = render(
    React.createElement(SkillPopover, { candidates: [skill("pdf", "Extract text")], selectedIndex: 0, onSelect() {} })
  );
  assert.deepEqual(textsOf(skillsOnly), ["Hermes Skills", "@pdf", "Extract text"]);
  assert.equal((skillsOnly.match(/lucide-sparkles/g) || []).length, 1);

  const mixed = render(
    React.createElement(SkillPopover, {
      candidates: [bot("coder", "Rust 架构师"), bot("reviewer", "挑刺员"), skill("pdf", "Extract text")],
      selectedIndex: 1,
      onSelect() {},
    })
  );
  assert.deepEqual(textsOf(mixed), [
    "专家分身 (Bots)",
    "@coder",
    "· Rust 架构师",
    "@reviewer",
    "· 挑刺员",
    "技能 (Skills)",
    "@pdf",
    "Extract text",
  ]);
  // 分身用色点，技能用星号
  assert.equal((mixed.match(/background-color:#6366f1/g) || []).length, 2);
  assert.equal((mixed.match(/lucide-sparkles/g) || []).length, 1);
  // 高亮的是传进来的那一项
  const highlighted = [...mixed.matchAll(/<button[^>]*class="([^"]*)"/g)].filter(([, classes]) =>
    classes.split(/\s+/).includes("bg-zinc-900")
  );
  assert.equal(highlighted.length, 1);
  assert.equal(render(React.createElement(SkillPopover, { candidates: [], selectedIndex: 0, onSelect() {} })), "");
});

test("侧栏的花名册只在两位以上分身时出现，出现后也不带标题和别针", () => {
  const { Sidebar } = components("Sidebar.tsx");
  const props = { onSelectThread() {}, onDeleteThread() {} };
  const threads = [
    chatThread("t1", "本地对话"),
    chatThread("botchat:local:coder", "Bot Chat", { botId: "coder", isCanonicalBotChat: true }),
    chatThread("t2", "圆桌：@coder · @reviewer", { participantBotIds: ["coder", "reviewer"] }),
    chatThread("t3", "给 coder 的普通对话", { botId: "coder" }),
  ];

  // 只有一位 default：和 v0.3.1 一模一样，没有花名册，永久 Bot Chat 当普通对话列出来
  const single = render(
    React.createElement(Sidebar, { ...props, mode: "pinned", threads, bots: [bots[0]], activeBotId: "default" })
  );
  assert.equal(single.includes("专家分身"), false);
  assert.deepEqual(textsOf(single), ["本地对话", "Bot Chat", "圆桌：@coder · @reviewer", "给 coder 的普通对话"]);
  assert.equal((single.match(/title="这段对话发给 @coder"/g) || []).length, 0);

  // 两位以上：顶部出现花名册。永久 Bot Chat 由花名册那一行代表，不再在列表里重复占一行
  const roster = render(
    React.createElement(Sidebar, {
      ...props,
      mode: "pinned",
      threads,
      bots,
      activeBotId: "coder",
      onSelectBot() {},
      onOpenBotsSheet() {},
    })
  );
  assert.deepEqual(textsOf(roster), [
    "专家分身",
    "Hermes",
    "@default",
    "Rust 架构师",
    "@coder",
    "挑刺员",
    "@reviewer",
    "本地对话",
    "圆桌：@coder · @reviewer",
    "给 coder 的普通对话",
    "@coder",
  ]);
  assert.ok(roster.includes('title="管理专家分身 (/bots)"'), "花名册旁有进入管理的入口");
  // 圆桌对话带图标；发给分身的普通对话带 @ 标记，default 的不带
  assert.equal((roster.match(/lucide-users/g) || []).length, 1);
  assert.equal((roster.match(/title="这段对话发给 @coder"/g) || []).length, 1);

  // 用户确认过不要的东西没有回来：侧栏标题、别针按钮
  assert.ok(!/历史对话|工作区|lucide-pin|固定侧边栏|收起侧边栏/.test(roster));
  // 常驻模式给红绿灯留的拖动条还在，悬停抽屉里没有
  assert.ok(roster.includes('data-tauri-drag-region="true" class="h-11 shrink-0"'));

  // 高亮：停在 coder 的 Bot Chat 上，或者还没开普通对话时，亮的都是花名册里的 coder
  const floating = (extra) =>
    render(React.createElement(Sidebar, { ...props, mode: "floating", threads, bots, activeBotId: "coder", ...extra }));
  const litBots = (html) =>
    [...html.matchAll(/<button[^>]*class="([^"]*)"/g)].filter(([, classes]) => classes.split(/\s+/).includes("bg-black/[0.07]")).length;
  assert.ok(!floating({}).includes("data-tauri-drag-region"));
  assert.equal(litBots(floating({ activeThreadId: "botchat:local:coder" })), 1);
  assert.equal(litBots(floating({ activeThreadId: null })), 1);
  assert.equal(litBots(floating({ activeThreadId: null, activeBotId: "default", inspectedBotId: null })), 0);
  assert.equal(litBots(floating({ activeThreadId: "t3", inspectedBotId: "coder" })), 1);
  // 停在普通对话上时，亮的是那一行对话，不是分身
  assert.equal(litBots(floating({ activeThreadId: "t1" })), 0);
  // 花名册在两种侧栏形态里都排在对话列表前面
  assert.ok(floating({}).indexOf("Rust 架构师") < floating({}).indexOf("本地对话"));
  const threadsLit = (html) =>
    [...html.matchAll(/<div class="group([^"]*)"/g)].filter(([, classes]) => classes.split(/\s+/).includes("bg-black/[0.07]")).length;
  assert.equal(threadsLit(floating({ activeThreadId: "t1" })), 1);

  // 正在生成的分身（coder）和网关报了忙碌的分身（reviewer），色点外面有一圈呼吸环
  assert.equal((floating({ activeThreadId: "t1", streamingBotId: "coder" }).match(/animate-ping/g) || []).length, 2);
  assert.equal((floating({ activeThreadId: "t1" }).match(/animate-ping/g) || []).length, 1);
  // 色点用的是各自的身份色
  assert.ok(roster.includes(`background-color:${botAccentHex("coder")}`));
});

test("顶栏的分身身份胶囊只在两位以上分身时出现", () => {
  const { TitleBar } = components("TitleBar.tsx");
  const props = {
    canShowSidebarToggle: false,
    sidebarPinned: false,
    onToggleSidebar() {},
    profiles: [],
    activeProfileId: "local",
    connection: null,
    checkingHealth: false,
    canStartNewChat: false,
    onNewChat() {},
    onOpenCommandPalette() {},
  };
  const narrow = render(React.createElement(TitleBar, {
    ...props, canStartNewChat: true, canShowSidebarToggle: true, backToSessions: true,
  }));
  assert.match(narrow, /返回分身会话/);
  assert.match(narrow, /新建对话 \(⌘N\)/);
  // 只有一位分身：顶栏和以前一模一样
  assert.equal(render(React.createElement(TitleBar, { ...props, activeBot: bots[1], totalBotsCount: 1 })), render(React.createElement(TitleBar, props)));

  const capsule = render(React.createElement(TitleBar, { ...props, activeBot: bots[1], totalBotsCount: 3, onOpenBotsSheet() {} }));
  assert.ok(capsule.includes('title="Rust 架构师 (@coder) · 管理专家分身"'), capsule);
  assert.ok(capsule.includes(`background-color:${botAccentHex("coder")}`));
  assert.deepEqual(textsOf(capsule), ["Rust 架构师"]);
});

test("转交给其他分身的工具调用在轨迹里显示成协作", () => {
  const { ExecutionTrace } = components("ExecutionTrace.tsx");
  const running = (name, args) =>
    render(
      React.createElement(ExecutionTrace, {
        isStreaming: true,
        toolCalls: [{ callId: "c1", name, arguments: JSON.stringify(args), status: "running" }],
      })
    );
  // 折着的时候摘要上就能看出是在找哪位分身
  assert.ok(running("message_agent", { target: "coder", message: "看一下这段并发代码" }).includes("正在与专家分身协作 · coder"));
  assert.ok(running("delegate_task", { target: "reviewer", task: "找反例" }).includes("正在与专家分身协作 · reviewer"));
  // 目标不在第一个参数上时也认得出来是谁
  assert.ok(running("message_agent", { message: "帮我看看这段代码", target: "reviewer" }).includes("正在与专家分身协作 · reviewer"));
  // 普通工具照旧
  assert.ok(running("terminal", { command: "ls" }).includes("正在执行 terminal · ls"));
  // 参数还没收全的时候只有一句概括
  assert.ok(running("message_agent", {}).includes("正在与专家分身协作..."));
  assert.ok(running("terminal", {}).includes("正在执行 terminal..."));
});

test("圆桌里的发言在回答上方写明是哪位专家说的", () => {
  const { MessageItem } = components("MessageItem.tsx");
  const message = (extra) =>
    render(
      React.createElement(MessageItem, {
        message: { id: "a1", role: "assistant", content: "我看完了。", status: "done", createdAt: 1, ...extra },
      })
    );
  const signed = message({ authorBotId: "coder", authorBotName: "Rust 架构师" });
  assert.deepEqual(textsOf(signed).slice(0, 3), ["Rust 架构师", "@coder", "我看完了。"]);
  assert.ok(signed.includes(`background-color:${botAccentHex("coder")}`));
  // 平时的回答没有署名行
  assert.deepEqual(textsOf(message({})).slice(0, 1), ["我看完了。"]);
});

test("分身名下的定时任务标题不带前缀，改成一个小标记", () => {
  const { JobRow } = components("JobsSheet.tsx");
  const job = (extra) => ({ id: "job_1", name: "每日巡检", schedule: "0 9 * * *", prompt: "看一眼服务状态", paused: false, ...extra });
  const row = (extra) => textsOf(render(React.createElement(JobRow, { onAction() {}, onDelete() {}, confirming: false, job: job(extra) })));
  // 合并列表时记下了归属
  assert.deepEqual(row({ name: "[bot:coder] 每日巡检", botId: "coder" }).slice(0, 4), ["每日巡检", "@coder", "0 9 * * *", "看一眼服务状态"]);
  // 别的客户端建的任务：名字里的前缀就是归属
  assert.deepEqual(row({ name: "[bot:reviewer] 周报" }).slice(0, 2), ["周报", "@reviewer"]);
  // default 的任务照旧，不加标记
  assert.deepEqual(row({}).slice(0, 2), ["每日巡检", "0 9 * * *"]);
  assert.deepEqual(row({ name: "[bot:default] 汇总", botId: "default" }).slice(0, 2), ["汇总", "0 9 * * *"]);
  // 存在 default 的任务表里、却是给别的分身建的任务（官方桌面端的委派式任务）：标记跟着名字走
  const delegated = render(
    React.createElement(JobRow, { onAction() {}, onDelete() {}, confirming: false, job: job({ name: "[bot:writer] 周报", botId: "default" }) })
  );
  assert.deepEqual(textsOf(delegated).slice(0, 2), ["周报", "@writer"]);
  assert.ok(delegated.includes('title="为 @writer 建的任务"'));
});

test("命令面板里常驻分身管理，两位以上分身才有圆桌和按分身跳转", () => {
  const { CommandPalette } = components("CommandPalette.tsx");
  const noop = () => {};
  const props = {
    open: true,
    onClose: noop,
    profiles: [],
    activeProfileId: "local",
    connection: null,
    models: [],
    currentModelOverride: null,
    threads: [],
    sidebarPinned: false,
    canFork: false,
    jobsAvailable: true,
    currentWorkingDir: null,
    onNewChat: noop,
    onOpenJobsSheet: noop,
    onToggleSidebarPin: noop,
    onSelectProfile: noop,
    onSelectModelOverride: noop,
    onSelectThread: noop,
    onForkCurrentThread: noop,
    onSetWorkingDir: noop,
    onRefreshHealth: noop,
    onOpenConfig: noop,
  };
  const labels = (html) =>
    [...html.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)].map(([, body]) =>
      (body.match(/<span class="truncate">([^<]*)<\/span>/) || [])[1]
    );

  const alone = labels(render(React.createElement(CommandPalette, { ...props, bots: [bots[0]] })));
  assert.ok(alone.includes("专家分身管理 (Hermes Bots)..."));
  assert.ok(!alone.some((label) => label.includes("圆桌") || label.startsWith("切换至专家")));

  const team = labels(render(React.createElement(CommandPalette, { ...props, bots })));
  assert.ok(team.includes("发起多专家圆桌讨论 (Roundtable)..."));
  assert.deepEqual(
    team.filter((label) => label.startsWith("切换至专家")),
    ["切换至专家：Hermes (@default)", "切换至专家：Rust 架构师 (@coder)", "切换至专家：挑刺员 (@reviewer)"]
  );
  // 这几项排在"新建对话"和定时任务之后，别把日常用的挤到下面去
  assert.ok(team.indexOf("专家分身管理 (Hermes Bots)...") < team.indexOf("编辑 config.toml 节点与密钥配置"));

  // 搜索框里敲的是斜杠命令：只列这条命令要的东西
  const slash = (query, list = bots) => labels(render(React.createElement(CommandPalette, { ...props, bots: list, initialQuery: query })));
  assert.deepEqual(slash("/bots"), ["专家分身管理 (Hermes Bots)..."]);
  assert.deepEqual(slash("/group"), ["发起多专家圆桌讨论 (Roundtable)..."]);
  // 只有一位分身时开不了圆桌：转去分身管理
  assert.deepEqual(slash("/group", [bots[0]]), ["专家分身管理 (Hermes Bots)..."]);
  assert.deepEqual(slash("/new"), ["新建对话"]);
});

test("分身管理面板：本机网关才能新建和改文件，网关没在路由分身时才提示", () => {
  const { BotsSheet } = components("BotsSheet.tsx");
  const escapeGuardRef = { current: () => false };
  const props = {
    onClose() {},
    escapeGuardRef,
    bots,
    activeBotId: "default",
    models: [],
    onSelectBot() {},
    async onRefreshBots() {},
    onNotify() {},
  };
  const sheet = (extra) => render(React.createElement(BotsSheet, { ...props, open: true, ...extra }));

  // 没打开时什么都不渲染
  assert.equal(render(React.createElement(BotsSheet, { ...props, open: false, isLocalGateway: true, multiplexEnabled: true })), "");

  const local = sheet({ isLocalGateway: true, multiplexEnabled: true });
  assert.deepEqual(textsOf(local).slice(0, 10), [
    "专家分身 (Hermes Bots)",
    "新建分身",
    "Hermes",
    "@default",
    "gpt-x",
    "默认主控 Agent",
    "Rust 架构师",
    "@coder",
    "glm-5.3-flash",
    "负责并发安全审计",
  ]);
  // 点名字进它的永久 Bot Chat；主分身不能删
  assert.equal((local.match(/title="[^"]* · 进入永久 Bot Chat"/g) || []).length, 3);
  assert.equal((local.match(/title="编辑 SOUL.md 与模型"/g) || []).length, 3);
  assert.equal((local.match(/title="删除分身"/g) || []).length, 2);
  // 网关已经在路由分身：不提示
  assert.ok(!local.includes("网关还没有路由各分身"));

  // 已有多位分身、网关却没在路由：给出原因和一键写入
  const unrouted = sheet({ isLocalGateway: true, multiplexEnabled: false });
  assert.ok(unrouted.includes("网关还没有路由各分身") && unrouted.includes("写入配置"));

  // 远端节点：分身目录不在本机，不能在这里建分身、改文件，也不提示多路复用
  const remote = sheet({ isLocalGateway: false, multiplexEnabled: false });
  assert.deepEqual(textsOf(remote).slice(0, 6), ["专家分身 (Hermes Bots)", "Hermes", "@default", "gpt-x", "默认主控 Agent", "Rust 架构师"]);
  assert.ok(!remote.includes("新建分身") && !remote.includes("网关还没有路由各分身"));
  assert.ok(!remote.includes('title="编辑 SOUL.md 与模型"') && !remote.includes('title="删除分身"'));

  // 只有一位 default 时即使没开多路复用也不提示：没有第二个分身要路由
  assert.ok(!sheet({ isLocalGateway: true, multiplexEnabled: false, bots: [bots[0]] }).includes("网关还没有路由各分身"));
});

test("圆桌发起器没打开时什么都不渲染，打开时列出全部分身", () => {
  const { RoundtableModal } = components("RoundtableModal.tsx");
  const props = { bots, onStartRoundtable() {} };
  assert.equal(render(React.createElement(RoundtableModal, { ...props, open: false, onClose() {} })), "");
  const html = render(React.createElement(RoundtableModal, { ...props, open: true, onClose() {} }));
  assert.deepEqual(textsOf(html), [
    "发起多专家圆桌讨论 (2–4 位)",
    "Hermes",
    "@default",
    "Rust 架构师",
    "@coder",
    "挑刺员",
    "@reviewer",
    "已选 0 / 4 位 · 最多 2 轮 6 次发言，Esc 叫停",
    "进入圆桌",
  ]);
  // 一位都没勾时不给进入
  assert.ok(/<button type="submit" disabled="" class="[^"]*">进入圆桌<\/button>/.test(html), html.slice(-400));
});


test("二级栏始终可返回、可新建和进入主对话，失败与空结果分开", () => {
  const { SessionSidebar } = components("SessionSidebar.tsx");
  const html = extra => render(React.createElement(SessionSidebar, {
    bot: "Coder", rows: [], entry: {status:"ok"}, main: { id: "m", title: "Bot Chat", messages: [] }, activeId: "m", ...extra,
  }));
  const empty = html({});
  assert.match(empty, /新建会话/);
  assert.match(empty, /返回分身列表/);
  const narrow = html({ onReturnAll() {} });
  assert.match(narrow, /返回全部/);
  assert.match(narrow, /收起会话栏/);
  assert.match(empty, /主对话 · Bot Chat/);
  assert.match(empty, /暂无历史对话/);
  assert.doesNotMatch(empty, />历史对话<|lucide-pin/);
  const denied = html({entry: {status:"unauthorized",error:"未获 API 授权"}, rows:[{id:"a",title:"old"}]});
  assert.match(denied, /重试/);
  assert.match(denied, /仅本地缓存/);
  assert.doesNotMatch(denied, /暂无历史对话/);
  assert.doesNotMatch(html({entry:{status:"unrouted",error:"404"}}), /暂无历史对话/);
  assert.match(html({entry:{status:"ok",hasMore:true}}), /加载更多/);
  assert.match(html({ rows: [{ id: "a", source: "cron", readOnly: true, title: "任务" }] }), /自动任务/);
});

test("折叠执行记录时仍能直接看到已接收与未处理的插话", () => {
  const { MessageItem } = components("MessageItem.tsx");
  const html = render(React.createElement(MessageItem, { message: {
    role: "assistant", status: "done", content: "", additions: [
      { id: "1", text: "第一条补充", status: "accepted" }, { id: "2", text: "第二条补充", status: "undelivered" }
    ],
  }}));
  assert.match(html, /1 条插话/);
  assert.equal(html.split("第一条补充").length, 2);
  assert.match(html, /本轮未处理/);
});

test("挂起恢复条只提供显式解锁，审批仅显示服务端允许的选项", () => {
  const { SessionRecovery } = components("SessionRecovery.tsx");
  const show = thread => render(React.createElement(SessionRecovery, {thread, onRefresh() {}}));
  const paused = show({pausedUnknown:{sessionId:"s",admissionId:"a",executionGeneration:1}});
  assert.match(paused,/执行结果未知/);
  assert.match(paused,/丢弃未决状态并解锁队列/);
  assert.equal((paused.match(/<button/g) || []).length,1);
  const prompt = show({ recoveredApprovals:[approval("q",{choices:["once","deny"]})] });
  assert.match(prompt,/允许一次/);
  assert.match(prompt,/拒绝/);
  assert.doesNotMatch(prompt,/始终允许|本会话允许/);
});

test("AC-C01/02/03 silent capsule and exact provider display", async () => {
  const { ComputeCapsule } = components("ComputeCapsule.tsx");
  const { resolveEffectiveCompute } = await import("./computeLens.ts");
  const a = {id:"same",provider:"p",label:"Same"};
  const b = {...a,provider:"openrouter"};
  const capsule = (models, model) => render(React.createElement(ComputeCapsule, {
    compute:resolveEffectiveCompute({models,sessionModelOverride:model,sessionReasoningEffort:null}),
  }));
  assert.equal(capsule([a],null),"");
  assert.match(capsule([a,b],b),/openrouter \/ Same/);
  assert.doesNotMatch(capsule([b],b),/openrouter|切换思考强度/);
});

test("insertion preserves GFM containers, emoji, original order and terminal state", async () => {
  const { MessageItem } = components("MessageItem.tsx");
  const { makeAnchor } = await import("./additions.ts");
  const bubble = (content, prefix, status="done", delivery="accepted") => render(React.createElement(MessageItem,{
    message:{id:"original",role:"assistant",status,content,
      additions:[{id:"1",text:"今天天气如何",status:delivery,anchor:makeAnchor(prefix)}]},
    onForkFromHere(){}
  }));
  for (const [block,prefix,tag] of [["- x\n- y","- x","</ul>"],["```js\na\n\nb\n```","```js\na","</pre>"],
    ["|x|y|\n|-|-|\n|a|b|","|x|y|","</table>"],["👩‍💻","👩","👩‍💻"],["原回答","原回答","原回答"]]) {
    const html = bubble(block+"\n\n天气回复",prefix);
    assert.ok(html.includes(tag) && html.indexOf(tag)<html.indexOf("今天天气如何") && html.indexOf("今天天气如何")<html.indexOf("天气回复"),html);
    assert.doesNotMatch(html,/已接收|摘要/);
    assert.equal(html.split("今天天气如何").length,2);
    assert.equal(textsOf(html).filter(t=>t==="分支").length,1);
  }
  assert.match(bubble("原回答天气回复","原回答"),/原回答[\s\S]+今天天气如何[\s\S]+天气回复/);
  assert.match(bubble("改过","原文"),/本轮插话摘要/);
  assert.match(bubble("","","cancelled","pending"),/未确认送达/);
  assert.match(bubble("","","done","undelivered"),/本轮未处理/);
});
