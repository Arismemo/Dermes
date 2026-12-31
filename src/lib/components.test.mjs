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
const { API, ModuleKind, JsxEmit, ScriptTarget } = require("typescript/sync");
const ts = new API();

for (const extension of [".ts", ".tsx"]) {
  require.extensions[extension] = (module, filename) => {
    const { outputText } = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
      compilerOptions: {
        module: ModuleKind.CommonJS,
        jsx: JsxEmit.ReactJSX,
        target: ScriptTarget.ES2021,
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

test("固定和悬浮空间栏保留数字快捷键的无障碍提示，行内只显示名称和圆桌计数", () => {
  const { WorkspaceSidebar } = components("WorkspaceSidebar.tsx");
  const bots = Array.from({ length: 10 }, (_, i) => ({ id: i ? `bot${i}` : "default", name: `Agent ${i}` }));
  for (const mode of ["pinned", "floating"]) {
    const html = render(React.createElement(WorkspaceSidebar, {
      mode, bots, roundtables: 12, rows: [], nav: {}, layout: { spaces: 212, threads: 224 },
    }));
    const spaces = html.match(/<nav data-level="spaces".*?<\/nav>/s)[0];
    assert.doesNotMatch(spaces, /⌘[1-9]/);
    assert.match(spaces, />12<\/span>/);
    assert.deepEqual([...spaces.matchAll(/aria-keyshortcuts="([^"]+)"/g)].map(m => m[1]),
      Array.from({ length: 9 }, (_, i) => `Meta+${i + 1}`));
  }
});

test("侧栏高亮的是传进来的那个对话，刚点开的服务端会话也算", () => {
  const { WorkspaceSidebar: Sidebar } = components("WorkspaceSidebar.tsx");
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
  const props = { rows: threads, layout: {spaces:0,threads:224}, bots: [], spaceName: "Hermes" };
  const highlighted = html => [...html.matchAll(/data-thread="[^"]+" aria-current="(true|false)"/g)].map(m=>m[1]==="true");

  for (const mode of ["pinned", "floating"]) {
    // 以前这里传的是"当前已经读回来的对话"，刚点开的会话要等历史读完才高亮
    const html = render(React.createElement(Sidebar, { ...props, mode, nav:{activeThreadId: "remote:sess_9"} }));
    assert.deepEqual(highlighted(html), [false, true], mode);
    // 没有选中任何对话时都不高亮
    const none = render(React.createElement(Sidebar, { ...props, mode, nav:{activeThreadId: null} }));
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
  const pending = approval("ap_2");
  const streaming = message({ status: "streaming", content: "Body before approval", pendingApproval: pending });
  assert.match(streaming, /Body before approval[\s\S]*data-pending-approval/);
  assert.match(message({ status: "streaming", pendingApproval: pending }), /data-pending-approval/);
  const resolved = message({ content: "Final answer", pendingApproval: { ...pending, resolvedChoice: "once" } });
  assert.doesNotMatch(resolved, /data-pending-approval/);
  assert.match(resolved, /审批记录[\s\S]*Final answer/);
  // 归档的审批即使消息上已经没有挂着的卡片，也要在轨迹里留着
  const html = message({ approvalHistory: [approval("ap_1", { resolvedChoice: "always" })] });
  assert.ok(textsOf(html).includes("审批记录"), html);
  assert.equal(message({}).includes("审批记录"), false);
});

test("暂停中的定时任务显示恢复图标，不和运行中的暂停图标混在一起", () => {
  const { JobRow } = components("inspector/RoutinesTab.tsx");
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

test("W01/02 身份栏只列空间，会话仅出现一次，忙碌环与身份高亮独立", () => {
  const { WorkspaceSidebar } = components("WorkspaceSidebar.tsx");
  const renderSide = (mode, spaces, activeThreadId, streamingBotId) => render(React.createElement(WorkspaceSidebar, {
    mode, bots, roundtables: spaces ? 1 : 0, spaceName: "Rust 架构师", streamingBotId,
    nav:{activeSpaceId:"coder",activeThreadId}, layout:{spaces,threads:220},
    main:chatThread("main","Bot Chat"), rows:[chatThread("t","会话标题")],
  }));
  for (const mode of ["pinned","floating"]) {
    assert.doesNotMatch(renderSide(mode,0,null), /data-space|身份空间|历史对话|lucide-pin/);
    for (const id of [null,"t","main"]) {
      const html = renderSide(mode,152,id,"coder");
      const [l1,l2] = html.split("</nav>");
      assert.doesNotMatch(l1,/data-thread|会话标题|Bot Chat/);
      assert.doesNotMatch(l2,/data-space|历史对话|lucide-pin/);
      assert.match(l1,/aria-current="true" data-space="coder"/);
      assert.equal((l1.match(/aria-current="true"/g) || []).length,1);
      assert.equal((l1.match(/animate-pulse/g) || []).length,2);
      assert.equal((l2.match(/aria-current="true"/g) || []).length,id ? 1 : 0);
      assert.equal((html.match(/data-thread="t"/g) || []).length,1);
      assert.match(l2,/主对话 · Bot Chat/);
      assert.match(l1,/圆桌讨论/);
      assert.ok(l1.includes(`background-color:${botAccentHex("coder")}`));
    }
  }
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
  assert.match(narrow, /返回会话/);
  assert.match(narrow, /新建对话 \(⌘N\)/);
  // 只有一位分身：顶栏和以前一模一样
  assert.equal(render(React.createElement(TitleBar, { ...props, activeBot: bots[1], totalBotsCount: 1 })), render(React.createElement(TitleBar, props)));

  for (const sidebarPinned of [true, false]) {
    const defaultBar = { ...props, sidebarPinned, totalBotsCount: 3, canShowSidebarToggle: true };
    assert.equal(render(React.createElement(TitleBar,{...defaultBar, activeBot:bots[0]})),
      render(React.createElement(TitleBar,defaultBar)));
  }
  const capsule = render(React.createElement(TitleBar, { ...props, activeBot: bots[1], totalBotsCount: 3, onOpenIdentity() {} }));
  assert.ok(capsule.includes('title="Rust 架构师 (@coder) · 智能体档案台"'), capsule);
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
  const { JobRow } = components("inspector/RoutinesTab.tsx");
  const job = (extra) => ({ id: "job_1", name: "每日巡检", schedule: "0 9 * * *", prompt: "看一眼服务状态", paused: false, ...extra });
  const row = (extra) => textsOf(render(React.createElement(JobRow, { onAction() {}, onDelete() {}, confirming: false, job: job(extra) })));
  // 合并列表时记下了归属
  assert.deepEqual(row({ name: "[bot:coder] 每日巡检", botId: "coder" }).slice(0, 4), ["每日巡检", "@coder", "0 9 * * *", "看一眼服务状态"]);
  // A legacy tag is a note, never proof of where the job lives.
  assert.deepEqual(row({ name: "[bot:reviewer] 周报" }).slice(0, 2), ["周报", "名称标签 @reviewer"]);
  assert.deepEqual(row({}).slice(0, 2), ["每日巡检", "0 9 * * *"]);
  assert.deepEqual(row({ name: "[bot:default] 汇总", botId: "default" }).slice(0, 2), ["汇总", "@default"]);
  const delegated = render(
    React.createElement(JobRow, { onAction() {}, onDelete() {}, confirming: false, job: job({ name: "[bot:writer] 周报", botId: "default" }) })
  );
  assert.deepEqual(textsOf(delegated).slice(0, 3), ["周报", "@default", "名称标签 @writer"]);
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
    onOpenRoutines: noop, onOpenMemory: noop, onDefaultChat: noop,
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
  assert.ok(alone.includes("智能体档案台 · 人设与算力 (Hermes Bots)"));
  assert.ok(!alone.some((label) => label.includes("圆桌") || label.startsWith("切换至专家")));

  const team = labels(render(React.createElement(CommandPalette, { ...props, bots })));
  assert.ok(team.includes("发起多专家圆桌讨论 (Roundtable)..."));
  assert.deepEqual(
    team.filter((label) => label.startsWith("切换至专家")),
    ["切换至专家：Hermes (@default)", "切换至专家：Rust 架构师 (@coder)", "切换至专家：挑刺员 (@reviewer)"]
  );
  // 这几项排在"新建对话"和定时任务之后，别把日常用的挤到下面去
  assert.ok(team.indexOf("智能体档案台 · 人设与算力 (Hermes Bots)") < team.indexOf("编辑 config.toml 节点与密钥配置"));

  // 搜索框里敲的是斜杠命令：只列这条命令要的东西
  const slash = (query, list = bots) => labels(render(React.createElement(CommandPalette, { ...props, bots: list, initialQuery: query })));
  assert.deepEqual(slash("/bots"), ["智能体档案台 · 人设与算力 (Hermes Bots)"]);
  assert.deepEqual(slash("/group"), ["发起多专家圆桌讨论 (Roundtable)..."]);
  // 只有一位分身时开不了圆桌：转去分身管理
  assert.deepEqual(slash("/group", [bots[0]]), ["智能体档案台 · 人设与算力 (Hermes Bots)"]);
  assert.deepEqual(slash("/new"), ["新建对话"]);
});

test("W06/08 只有一条身份栏与四个档案标签，本机才开放创建和路由配置", () => {
  const { AgentInspectorModal } = components("AgentInspectorModal.tsx");
  const panel = extra => render(React.createElement(AgentInspectorModal, {
    bots, local:true, profile:{id:"local"}, scope:{botId:"default"}, initial:{tab:"identity"}, ...extra,
  }));
  const local = panel({});
  assert.equal((local.match(/role="dialog"/g)||[]).length,1);
  assert.equal((local.match(/role="tab"/g)||[]).length,4);
  assert.equal((local.match(/data-identity=/g)||[]).length,3);
  assert.match(local,/新建分身/);
  assert.match(local,/写入配置/);
  assert.doesNotMatch(panel({multiplex:true}),/写入配置/);
  assert.doesNotMatch(panel({bots:[bots[0]]}),/写入配置/);
  const remote = panel({local:false});
  assert.doesNotMatch(remote,/新建分身|写入配置|删除分身|textarea/);
  assert.match(remote,/打开主对话/);
  assert.match(remote,/默认主控 Agent/);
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
  // 关闭按钮只有图标，名字只在 aria-label 里，三种语言都要对
  const { I18nContext, translate } = require("./i18n.ts");
  for (const [locale, name] of [["zh-CN", "关闭"], ["en", "Close"], ["ja", "閉じる"]]) {
    const opened = render(React.createElement(I18nContext.Provider, {
      value: { locale, t: (key, vars) => translate(locale, key, vars) },
    }, React.createElement(RoundtableModal, { ...props, open: true, onClose() {} })));
    const named = [...opened.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)]
      .filter(([, attrs, inner]) => attrs.includes('type="button"') && attrs.includes(`aria-label="${name}"`) &&
        !textsOf(inner).length);
    assert.equal(named.length, 1, `${locale}: ${opened.match(/<button[^>]*>/g)?.join(" ")}`);
  }
});


test("L2 窄屏可返回、可新建和进入主对话，失败与空结果分开", () => {
  const { WorkspaceSidebar } = components("WorkspaceSidebar.tsx");
  const html = extra => render(React.createElement(WorkspaceSidebar, {
    mode:"pinned", nav:{activeSpaceId:"coder",narrowPane:"threads"}, layout:{narrow:true,spaces:680,threads:680},
    spaceName:"Coder",rows:[],entry:{status:"ok"}, main:chatThread("m","Bot Chat"), ...extra,
  }));
  const empty = html({});
  assert.match(empty, /新建对话/);
  assert.match(empty, /返回身份空间/);
  assert.match(empty, /主对话 · Bot Chat/);
  assert.match(empty, /暂无会话/);
  assert.doesNotMatch(empty, />历史对话<|lucide-pin/);
  const denied = html({entry: {status:"unauthorized",error:"未获 API 授权"}, rows:[{id:"a",title:"old"}]});
  assert.match(denied, /重试/);
  assert.match(denied, /仅本地缓存/);
  assert.doesNotMatch(denied, /暂无会话/);
  assert.doesNotMatch(html({entry:{status:"unrouted",error:"404"}}), /暂无会话/);
  assert.match(html({entry:{status:"ok",hasMore:true}}), /加载更多/);
  const list = html({
    rows: [
      { id: "a", source: "cron", readOnly: true, title: "任务" },
      { id: "b", source: "desktop", title: "桌面会话" },
      { id: "c", source: "local", title: "本地会话" },
      { id: "d", source: "cli", title: "终端会话" },
      { id: "e", source: "telegram", title: "消息" },
    ],
    attentionByThread: { b: "blocked", c: "running", d: "unread" },
  });
  assert.doesNotMatch(list, />(CRON|DESK|LOCA|LOCAL|CLI|TG)</);
  for (const label of ["任务", "桌面会话", "本地会话", "终端会话", "消息", "自动运行会话", "只读", "待确认"]) {
    assert.ok(textsOf(list).includes(label), label);
  }
  assert.match(list, /aria-label="忙碌"/);
  assert.match(list, /aria-label="未读"/);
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

test("检查点入口仅在有权限、完成文件工具调用的回答悬停区出现", () => {
  const { MessageItem } = components("MessageItem.tsx");
  const message = {id:"m", role:"assistant", content:"完成", status:"done", createdAt:1,
    toolCalls:[{callId:"fixture", name:"write_file", arguments:"{}", status:"done"}]};
  const bubble = (extra, enabled=true) => render(React.createElement(MessageItem,
    {message:{...message,...extra},onRollback:enabled ? ()=>{} : undefined}));
  assert.match(bubble({}),/group-hover:opacity-100.*回滚变更/s);
  assert.match(bubble({content:""}),/回滚变更/);
  assert.doesNotMatch(bubble({},false),/回滚变更/);
  for(const variant of [{status:"streaming"},{role:"user"},{toolCalls:[]},{status:"error"}])
    assert.doesNotMatch(bubble(variant),/回滚变更/);
});

test("M10 仅有子代理事件也能展开轨迹，默认不挂载日志与控制，API 不显示历史控件", () => {
  const { MessageItem } = components("MessageItem.tsx");
  const message = {role:"assistant",content:"",status:"streaming",subagents:[
    {status:"running",title:"目标一"},{status:"completed"},{status:"running"},
  ]};
  const html = render(React.createElement(MessageItem, {message}));
  assert.match(html,/2 个子代理运行中（1\/3 已完成）/);
  assert.doesNotMatch(html,/目标一|<input|data-subagents|中止/);
  const api = render(React.createElement(MessageItem,{message,childScope:null}));
  assert.doesNotMatch(api,/子代理|协作|<input/);
  const settled = render(React.createElement(MessageItem,{message:{...message,status:"done"}}));
  assert.doesNotMatch(settled,/运行中|animate-spin/);
});

test("one settings gear per visible sidebar, with sliders reserved for the inspector", () => {
  const { WorkspaceSidebar } = components("WorkspaceSidebar.tsx");
  for (const [spaces, compact, narrow, narrowPane, level] of [
    [0,false,false,"chat","threads"], [152,false,false,"chat","spaces"],
    [52,true,false,"chat","spaces"], [680,false,true,"threads","threads"],
    [680,false,true,"spaces","spaces"],
  ]) {
    for (const mode of ["pinned","floating"]) {
      const html = render(React.createElement(WorkspaceSidebar, {
        mode, bots, nav:{activeSpaceId:"default",narrowPane}, rows:[], spaceName:"Hermes",
        layout:{spaces,compact,narrow,threads:220}, onOpenSettings(){}, onCreateBot(){},
      }));
      assert.equal((html.match(/lucide-settings/g) ?? []).length, 1);
      const anchor = html.split("</nav>").find(part => part.includes("lucide-settings"));
      assert.ok(anchor.includes('data-level="' + level + '"'));
      assert.match(anchor,/偏好设置 \(⌘,\)/);
      if (html.includes('data-level="threads"')) assert.match(html, /lucide-sliders-horizontal/);
    }
  }
});

test("English approval and subagent controls preserve tool names, payloads and allowed choices", () => {
  const { I18nContext, translate } = require("./i18n.ts");
  const { ApprovalBanner } = components("ApprovalBanner.tsx");
  const { MessageItem } = components("MessageItem.tsx");
  const en = { locale: "en", t: (key, vars) => translate("en", key, vars) };
  const english = (view, props) => render(React.createElement(I18nContext.Provider, { value: en },
    React.createElement(view, props)));
  const card = english(ApprovalBanner, { approval: approval("once", {
    choices: ["once", "deny"], toolName: "terminal", commandPreview: "echo 路线",
  }) });
  assert.match(card, /Hermes requests approval · terminal/);
  assert.match(card, /echo 路线/);
  assert.deepEqual(textsOf(card).slice(-2), ["Allow once", "Deny"]);
  assert.doesNotMatch(card, /Always allow|Allow for this session|允许/);
  const message = { role: "assistant", content: "", status: "streaming", runId: "r",
    subagents: [{ key: "a", title: "Check routes", status: "running", depth: 1 }] };
  const trace = english(MessageItem, { message, autoExpandTrace: true });
  assert.match(trace, /Parallel tasks · 1 running · 0\/1 complete/);
  assert.match(trace, /Subagent #1/);
  assert.match(trace, /Check routes/);
  assert.match(trace, /Generating…/);
});

test("Markdown fences distinguish plain output, code and inline text in each locale", () => {
  const { I18nContext, translate } = require("./i18n.ts");
  const { MarkdownRenderer } = components("MarkdownRenderer.tsx");
  const markdown = (locale, content) => render(React.createElement(I18nContext.Provider, {
    value: { locale, t: (key, vars) => translate(locale, key, vars) },
  }, React.createElement(MarkdownRenderer, { content })));
  for (const [locale, label, language] of [["zh-CN", "复制", ""], ["en", "Copy", "LOG"], ["ja", "コピー", "tree"]]) {
    const html = markdown(locale, "```" + language + "\n  42 in <root>\n    child\n```");
    assert.ok(html.includes(">" + label + "<"), html);
    assert.ok(html.includes('data-code-lang="' + (language.toLowerCase() || "text") + '"'));
    assert.equal(html.match(/<pre\b/g)?.length, 1);
    assert.match(html, /<pre data-plain-code="true" class="[^"]*chat-code-scale[^"]*"><code>  42 in &lt;root&gt;\n    child<\/code>/);
  }
  assert.match(markdown("en", "```\n```"), /data-plain-code="true"/);
  const js = markdown("en", "```js\nconst n = 42;\n```");
  assert.match(js, /token keyword/);
  assert.doesNotMatch(js, /data-plain-code/);
  assert.doesNotMatch(markdown("en", "`inline`"), /<pre|data-code-block/);
});

test("流式全周期轨迹：定格思考后运行工具与等待下一轮仍显示旋转圈，失败工具标错，支持 tool.generating", () => {
  const { ExecutionTrace } = components("ExecutionTrace.tsx");

  // 1) 之前已有定格思考时长，随后运行工具：折叠态左侧依然显示旋转 Loader2（animate-spin）
  const runningAfterThink = render(React.createElement(ExecutionTrace, {
    isStreaming: true,
    isThinking: false,
    reasoning: "第一段推理",
    thinkingDurationMs: 3200,
    toolCalls: [{ callId: "c1", name: "terminal", arguments: '{"command":"cargo test"}', status: "running" }],
  }));
  assert.match(runningAfterThink, /animate-spin/);
  assert.match(runningAfterThink, /正在执行 terminal · cargo test/);

  // 2) 工具已返回但模型下一轮推理/正文尚未到达：保持旋转 Loader2 并提示“正在继续推理…”
  const postToolGap = render(React.createElement(ExecutionTrace, {
    isStreaming: true,
    isThinking: false,
    reasoning: "第一段推理",
    thinkingDurationMs: 3200,
    toolCalls: [{ callId: "c1", name: "terminal", arguments: '{"command":"cargo test"}', status: "done", output: "ok" }],
  }));
  assert.match(postToolGap, /animate-spin/);
  assert.match(postToolGap, /正在继续推理…/);

  // 3) tool.generating 长参数生成期：显示“正在准备 {name}…”
  const generating = render(React.createElement(ExecutionTrace, {
    isStreaming: true,
    generatingTool: "patch",
  }));
  assert.match(generating, /animate-spin/);
  assert.match(generating, /正在准备 patch…/);

  // 4) 失败工具在展开态显示 error 状态与警示图标，不画绿色对勾
  const failedTool = render(React.createElement(ExecutionTrace, {
    isStreaming: false,
    defaultExpanded: true,
    toolCalls: [{ callId: "c_bad", name: "patch", arguments: "{}", status: "error", isError: true, output: "Hunk failed" }],
  }));
  assert.match(failedTool, /data-tool-status="error"/);
  assert.match(failedTool, /lucide-circle-alert/);
  assert.doesNotMatch(failedTool, /lucide-check/);
});

test("审批队列角标、批量定时任务勾选、待澄清卡片与流式活动/阻塞态去矛盾", () => {
  const { ApprovalBanner } = components("ApprovalBanner.tsx");
  const { ClarifyBanner } = components("ClarifyBanner.tsx");
  const { MessageItem } = components("MessageItem.tsx");

  // 批量定时任务审批卡：显示队列待批角标与逐项复选框
  const batchHtml = render(React.createElement(ApprovalBanner, {
    queuedCount: 2,
    onDecide() {},
    approval: approval("ap_batch", {
      toolName: "cronjob",
      choices: ["once", "deny"],
      jobs: [
        { index: 1, name: "晨检", schedule: "0 9 * * *", prompt: "看服务" },
        { index: 2, name: "晚报", schedule: "0 18 * * *", prompt: "看日志" },
      ],
    }),
  }));
  assert.match(batchHtml, /另有 2 项待确认/);
  assert.equal((batchHtml.match(/type="checkbox"/g) || []).length, 2);
  assert.match(batchHtml, /晨检/);
  assert.match(batchHtml, /晚报/);

  // HTTP 传输不支持批量任务明细勾选时：如实提示限制并只留拒绝按钮
  const unsupportedHtml = render(React.createElement(ApprovalBanner, {
    onDecide() {},
    approval: approval("ap_http_jobs", {
      choices: ["deny"],
      jobsUnsupported: true,
      jobs: [{ index: 1, name: "晨检" }],
    }),
  }));
  assert.match(unsupportedHtml, /当前 HTTP 连接不支持勾选批准批量定时任务/);
  assert.doesNotMatch(unsupportedHtml, /允许一次|始终允许/);

  // 待澄清卡片使用 <input type="text">，不引入第二个 <textarea>
  const clarifyHtml = render(React.createElement(ClarifyBanner, {
    queuedCount: 1,
    onRespond() {},
    clarify: {
      runId: "run_1",
      promptId: "cl_1",
      question: "请选择目标分支",
      choices: ["main", "develop"],
    },
  }));
  assert.match(clarifyHtml, /请选择目标分支/);
  assert.match(clarifyHtml, /另有 1 项待确认/);
  assert.match(clarifyHtml, /<input[^>]+type="text"/);
  assert.doesNotMatch(clarifyHtml, /<textarea/);

  // 运行中的后台活动显示旋转 Loader2；处于未决审批阻塞时隐藏“正在生成…”；正常流式正文尾部有呼吸提示点
  const activeActivity = render(React.createElement(MessageItem, {
    message: {
      id: "m_act",
      role: "assistant",
      content: "正在整理长上下文",
      status: "streaming",
      createdAt: 1,
      activities: [{ name: "compact", failed: false }],
    },
  }));
  assert.match(activeActivity, /正在压缩上下文/);
  assert.match(activeActivity, /animate-spin/);
  assert.match(activeActivity, /data-stream-alive="true"/);

  const blockedByClarify = render(React.createElement(MessageItem, {
    onRespondClarify() {},
    message: {
      id: "m_blk",
      role: "assistant",
      content: "",
      status: "streaming",
      createdAt: 1,
      runId: "r",
      pendingClarify: { runId: "r", promptId: "c", question: "确认吗？" },
    },
  }));
  assert.doesNotMatch(blockedByClarify, /正在生成/);
  assert.match(blockedByClarify, /data-pending-clarify/);
});

test("三个高频模态框统一使用原生 <dialog>、模糊标题匹配、恢复条标识、分片降级对账与 App.tsx < 750 行门禁", () => {
  const { CommandPalette, fuzzyTitleMatchScore } = components("CommandPalette.tsx");
  const { AgentInspectorModal } = components("AgentInspectorModal.tsx");
  const { RoundtableModal } = components("RoundtableModal.tsx");
  const { SessionRecovery } = components("SessionRecovery.tsx");
  const { JobRow } = components("inspector/RoutinesTab.tsx");
  const { Composer } = components("Composer.tsx");
  const { reconcileThreadsAfterDegradedFallback } = require(path.join(here, "..", "hooks", "useThreadStorage.ts"));

  // 1. 三个模态框均渲染原生 <dialog>
  const noop = () => {};
  const paletteHtml = render(React.createElement(CommandPalette, {
    open: true,
    onClose: noop,
    effectiveCompute: { provider: null, modelId: "m", label: "M", supportsReasoning: false, availableEfforts: [], reasoningEffort: null, hasSessionOverride: false, hasEffortOverride: false, inheritedSummary: "M" },
    scope: "s",
    onOpenCompute: noop,
    onChangeEffort: noop,
    profiles: [],
    activeProfileId: "local",
    connection: null,
    models: [],
    threads: [],
    sidebarPinned: false,
    canFork: false,
    jobsAvailable: true,
    currentWorkingDir: null,
    onDefaultChat: noop,
    onNewChat: noop,
    onOpenMemory: noop,
    onOpenRoutines: noop,
    onToggleSidebarPin: noop,
    onSelectProfile: noop,
    onApplyComputeOverride: noop,
    onSelectThread: noop,
    onForkCurrentThread: noop,
    onSetWorkingDir: noop,
    onRefreshHealth: noop,
    onOpenConfig: noop,
  }));
  const inspectorHtml = render(React.createElement(AgentInspectorModal, {
    bots,
    local: true,
    multiplex: true,
    jobsAvailable: true,
    profile: { id: "local", name: "Local", baseUrl: "http://127.0.0.1:8642", model: "m", hasSshTunnel: false },
    scope: { profileId: "local", botId: "default", transport: "gateway" },
    initial: { tab: "identity" },
    onClose: noop,
    onChanged: noop,
    onInsert: noop,
    onNotify: noop,
    onRefreshBots: async () => {},
    onCreated: noop,
    onDeleted: noop,
    onOpenMain: noop,
  }));
  const roundtableHtml = render(React.createElement(RoundtableModal, {
    open: true,
    onClose: noop,
    bots,
    onStartRoundtable: noop,
  }));
  assert.match(paletteHtml, /^<dialog[^>]+data-command-palette/);
  assert.match(inspectorHtml, /^<dialog[^>]+role="dialog"/);
  assert.match(roundtableHtml, /^<dialog[^>]+role="dialog"/);

  // 2. ⌘K 标题分词与子序列模糊匹配打分
  assert.ok(fuzzyTitleMatchScore("模型部署失败", "模型失败") > 0);
  assert.ok(fuzzyTitleMatchScore("Gateway deploy failed", "deploy failed") > 0);
  assert.equal(fuzzyTitleMatchScore("日常排障", "Palette 18"), null);

  // 3. SessionRecovery 展示未决轮次可见短摘要与代次
  const recoveryHtml = render(React.createElement(SessionRecovery, {
    onRefresh: noop,
    thread: {
      id: "t1",
      profileId: "local",
      pausedUnknown: {
        sessionId: "s1",
        admissionId: "a1",
        executionGeneration: 7,
        text: "修复分支接口",
      },
    },
  }));
  assert.match(recoveryHtml, /修复分支接口/);
  assert.match(recoveryHtml, /第 7 轮/);

  // 4. Gateway 节点开放例行任务 Play 按钮 + 圆桌挂图前置提示条
  const gatewayJobHtml = render(React.createElement(JobRow, {
    job: { id: "j1", name: "晨检", schedule: "0 9 * * *", prompt: "check", paused: false },
    native: true,
    canRun: true,
    confirming: false,
    onAction: noop,
    onDelete: noop,
  }));
  assert.match(gatewayJobHtml, /立即触发一次/);

  const composerRoundtableImg = render(React.createElement(Composer, {
    centered: false,
    draftKey: "k",
    draft: {
      text: "讨论一下",
      attachments: [{ id: "img1", kind: "image", name: "a.png", dataUrl: "data:image/png;base64,AA==" }],
      workingDir: null,
      reasoningEffort: null,
    },
    onDraftChange: noop,
    visible: true,
    isStreaming: false,
    canSteer: false,
    skills: [],
    isRoundtable: true,
    workingDir: null,
    compute: { provider: null, modelId: "m", label: "M", supportsReasoning: false, availableEfforts: [], reasoningEffort: null, hasSessionOverride: false, hasEffortOverride: false, inheritedSummary: "M" },
    onSend: noop,
    onSteer: async () => {},
    onCancel: noop,
    onNotify: noop,
    onOpenCommandPalette: noop,
    onOpenSkills: noop,
    focusVersion: 0,
    onOpenMemory: noop,
    onOpenRoutines: noop,
    onRollback: noop,
    onForkCurrentThread: noop,
    onSetWorkingDir: noop,
    onOpenCompute: noop,
    onChangeEffort: noop,
    onClearCompute: noop,
  }));
  assert.match(composerRoundtableImg, /data-roundtable-image-notice/);
  assert.match(composerRoundtableImg, /移除图片/);

  // 5. 分片库偶发降级恢复时按 updatedAt 合并较新镜像、补回磁盘图片且尊重已删除 ID
  const reconciled = reconcileThreadsAfterDegradedFallback({
    diskThreads: [
      { id: "kept", updatedAt: 10, messages: [{ id: "m1", content: "old", images: ["data:image/png;base64,AA=="] }] },
      { id: "deleted_while_degraded", updatedAt: 20, messages: [{ id: "m2", content: "gone" }] },
    ],
    mirrorThreads: [
      { id: "kept", updatedAt: 30, messages: [{ id: "m1", content: "old" }, { id: "m3", content: "newer text" }] },
      { id: "created_while_degraded", updatedAt: 40, messages: [{ id: "m4", content: "brand new" }] },
    ],
    pendingDeleteIds: new Set(["deleted_while_degraded"]),
    unsyncedIds: new Set(["kept", "created_while_degraded"]),
    degraded: true,
  });
  assert.deepEqual(reconciled.merged.map((t) => t.id), ["created_while_degraded", "kept"]);
  assert.deepEqual(reconciled.merged[1].messages[0].images, ["data:image/png;base64,AA=="]);
  assert.equal(reconciled.merged[1].messages[1].content, "newer text");

  // 6. Doc 19 架构门禁：src/App.tsx 总行数严格 < 750 行
  const appLines = fs.readFileSync(path.join(here, "..", "App.tsx"), "utf8").split("\n").length;
  assert.ok(appLines < 750, `Expected src/App.tsx < 750 lines, got ${appLines}`);
});

test("命令面板滚动定位使用未缩放布局坐标，不受 dialog 入场缩放影响", () => {
  const { CommandPalette, nextPaletteScrollTop } = components("CommandPalette.tsx");
  const noop = () => {};
  const html = render(React.createElement(CommandPalette, {
    open: true,
    onClose: noop,
    effectiveCompute: { provider: null, modelId: "m", label: "M", supportsReasoning: false, availableEfforts: [], reasoningEffort: null, hasSessionOverride: false, hasEffortOverride: false, inheritedSummary: "M" },
    scope: "s",
    onOpenCompute: noop,
    onChangeEffort: noop,
    profiles: [],
    activeProfileId: "local",
    connection: null,
    models: [],
    threads: [],
    sidebarPinned: false,
    canFork: false,
    jobsAvailable: false,
    currentWorkingDir: null,
    bots: [bots[0]],
    onNewChat: noop,
    onDefaultChat: noop,
    onOpenSkills: noop,
    onOpenRoutines: noop,
    onOpenMemory: noop,
    onOpenIdentity: noop,
    onOpenRoundtable: noop,
    onSelectBot: noop,
    onToggleSidebarPin: noop,
    onSelectProfile: noop,
    onApplyComputeOverride: noop,
    onSelectThread: noop,
    onForkCurrentThread: noop,
    onSetWorkingDir: noop,
    onRefreshHealth: noop,
    onOpenConfig: noop,
    onOpenSettings: noop,
    onCycleTheme: noop,
  }));
  assert.match(html, /class="relative max-h-72 overflow-y-auto overscroll-contain/);
  assert.equal(nextPaletteScrollTop({ scrollTop: 0, clientHeight: 288 }, { offsetTop: 722, offsetHeight: 38 }), 472);
  assert.equal(nextPaletteScrollTop({ scrollTop: 472, clientHeight: 288 }, { offsetTop: 6, offsetHeight: 38 }), 6);
  assert.equal(nextPaletteScrollTop({ scrollTop: 100, clientHeight: 288 }, { offsetTop: 150, offsetHeight: 38 }), 100);
});

test("统一双栏 SettingsModal 严格锁定 4 个 Tab 顺序、使用分组卡片原语并在 providers 页按 origin 渲染返回面包屑与单分身作用域收敛", () => {
  const { SettingsModal, settingsTabs } = components("SettingsModal.tsx");
  assert.deepEqual(settingsTabs, ["appearance", "interaction", "nodes", "providers"]);
  const noop = () => {};
  const baseProps = {
    onClose: noop,
    preferences: {
      theme: "system",
      surfaceStyle: "neutral",
      typographyMode: "sans",
      language: "system",
      fontScale: "default",
      sendKeyMode: "enter",
      autoExpandTrace: false,
      notifications: "all",
    },
    systemLocale: "zh-CN",
    onUpdatePreferences: noop,
    profiles: [{ id: "local", name: "Local", baseUrl: "http://127.0.0.1:8642", model: "test" }],
    activeProfileId: "local",
    connection: { ok: true, latencyMs: 4, activeModel: "test", activeTransport: "gateway" },
    checkingHealth: false,
    isStreaming: false,
    isLocalGateway: true,
    onSelectProfile: noop,
    onRefreshHealth: noop,
    onProfilesChanged: noop,
    onOpenConfigInEditor: noop,
  };
  const renderSettings = (extra = {}) =>
    render(React.createElement(SettingsModal, { ...baseProps, ...extra }));

  // 默认通用页：严格 4 个 role="tab" 顺序、780px 双栏容器、保留全部既有测试钩子
  const general = renderSettings();
  assert.match(general, /^<dialog[^>]+data-settings-modal/);
  assert.match(general, /max-w-\[780px\] h-\[min\(82vh,580px\)\]/);
  const tabMatches = [...general.matchAll(/data-settings-tab="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(tabMatches, ["appearance", "interaction", "nodes", "providers"]);
  assert.equal((general.match(/role="tab"/g) || []).length, 4);
  assert.match(general, /data-nodes-status-dot="online"/);
  assert.match(general, /id="dermes-lang-select"/);
  assert.match(general, /data-theme-option="system"/);
  assert.match(general, /data-surface-option="warm"/);
  assert.match(general, /data-typography-option="editorial"/);
  assert.match(general, /data-font-option="compact"/);

  // 对话与通知页：移除半屏静态快捷键表格，改为单行速查表跳转按钮
  const interaction = renderSettings({ initialTab: "interaction" });
  assert.match(interaction, /data-sendkey-option="mod_enter"/);
  assert.match(interaction, /data-open-shortcuts/);
  assert.match(interaction, /查看速查表 ⌘\//);

  // 连接节点页：在线健康态默认收起四步体检详情（不渲染 data-step）
  const nodes = renderSettings({ initialTab: "nodes" });
  assert.match(nodes, /data-doctor-toggle/);
  assert.doesNotMatch(nodes, /data-step=/);
  assert.match(nodes, /data-profile-row="local"/);

  // 渠道与模型页（direct + 单分身）：无返回源面板按钮，单分身自动隐藏作用域下拉框
  const directSingle = renderSettings({
    initialTab: "providers",
    initialScopeBotId: "default",
    origin: "direct",
    bots: [bots[0]],
  });
  assert.match(directSingle, /data-providers-pane/);
  assert.doesNotMatch(directSingle, /data-return-origin/);
  assert.doesNotMatch(directSingle, /<select[^>]+aria-label="作用域"/);

  // 多分身：自动显示作用域下拉框；从 compute / inspector 打开时渲染对应返回面包屑
  const fromCompute = renderSettings({
    initialTab: "providers",
    origin: "compute",
    bots,
    onReturnOrigin: noop,
  });
  assert.match(fromCompute, /data-return-origin="compute"/);
  assert.match(fromCompute, /← 返回算力透镜/);
  assert.match(fromCompute, /<select[^>]+aria-label="作用域"/);

  const fromInspector = renderSettings({
    initialTab: "providers",
    initialScopeBotId: "coder",
    origin: "inspector",
    bots,
    onReturnOrigin: noop,
  });
  assert.match(fromInspector, /data-return-origin="inspector"/);
  assert.match(fromInspector, /← 返回智能体档案台/);
});
