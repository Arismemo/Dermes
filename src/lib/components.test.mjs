import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { approvalRecordsOf } from "./threads.ts";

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
