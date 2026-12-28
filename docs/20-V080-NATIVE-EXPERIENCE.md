Dermes 20：v0.8.0 macOS 原生体感精修（失焦系统通知 · 对话页内查找 ⌘F · 产物 Quick Look 预览 · 协议唤醒与首启断连诊断）详细设计与实施文档（GPT-6.3 Astra 专版）

阶段定位与前置基线声明：

本文档（Doc 20）承接《Dermes 19：v0.7.0 架构解耦瘦身、全量浏览器 CI 门禁与 CSP 纵深防御》（Milestone 14 ～ 16），定义 Dermes v0.8.0（Milestone 17 ～ Milestone 19） 的 macOS 原生桌面体感打磨规范。
前置门禁硬要求：必须在 v0.7.0 已完成三大巨石文件解耦（src/hooks/ 与 src-tauri/src/hermes/、bots/）、严格 CSP 生效且 python3 tests/run_all.py 全套回归绿灯的基础上启动本阶段。
产品哲学："借力 macOS 系统原生组件，坚决不造内置重型预览轨"。常态下保持 0 新增常驻像素，仅在后台失焦等待审批/长任务完成、用户按下 ⌘F、回答产出可核验本地文件、外部点击 dermes:// 链接或首次连接失败五个精确时刻原位浮现系统级丝滑反馈。
0. v0.8.0 专属八条防越界与安全铁律（Guardrails N1 ～ N8）

gpt-6.3-astra 在实施本阶段时，必须严格遵守以下 8 条铁律：

铁律 N1（零常驻按钮与首屏冻结令）：
v0.8.0 交付的所有能力严禁在 TitleBar、WorkspaceSidebar、<Composer> 默认空态下新增任何常驻图标（搜索按钮也不得常驻顶栏，⌘F 查找条仅在按键或菜单唤起时于右上角浮现）。
铁律 N2（前台绝对静默与通知防泄露脱敏令）：
系统通知与 Dock 图标提醒（RequestUserAttention）仅当窗口处于后台失焦或最小化/隐藏态（!document.hasFocus() || document.hidden）且用户在 SettingsModal -> 对话与交互 开启了后台通知（默认开启）时才允许触发；用户正盯着 Dermes 窗口时严禁弹出重复的系统横幅噪音！
|---|通知副标题与正文严禁携带原始终端命令行参数、工具输出或模型正文内容（可能包含密钥或敏感代码），只允许显示结构化脱敏摘要（如 "@coder 等待命令审批 · terminal" 或 "对话已完成（耗时 42s）"）。
铁律 N3（⌘F 页内查找零 DOM 污染令）：
对话流包含 ReactMarkdown、prism-react-renderer 代码块及流式插话锚点。实现 ⌘F 页内文本高亮时，严禁通过拆分或包裹 <mark> 标签直接篡改真实 DOM 树（否则会导致 React 协调崩溃 NotFoundError: Failed to execute 'removeChild'）！
必须优先使用现代 WebKit 原生支持的 CSS Custom Highlight API（CSS.highlights + ::highlight(dermes-find) / ::highlight(dermes-find-active)） 在纯 Range 层无损着色；在极旧系统不支持 CSS.highlights 时自动降级为原生选区定位（Selection.addRange + scrollIntoView）。
铁律 N4（本地产物 Quick Look 严格只读与沙箱边界令）：
消息流底部的本地产物胶囊（ArtifactBar）**仅在本机直连节点（isLocalGateway === true）**下启用。
Rust 探测与调起 Quick Look（/usr/bin/qlmanage -p）或 Finder（/usr/bin/open -R）前，必须通过 symlink_metadata 校验目标为普通存在文件（拒绝目录、软链接、设备文件）、拒绝一切命中 workspace_refs::is_secret_path 的敏感凭据文件（.env、*.pem、*.key、config.toml、~/.ssh/*），且严禁对 .app、.command、.pkg、.dmg、.sh 等可执行包调用通用 open 执行——预览一律走只读的 qlmanage -p！
铁律 N5（URL Scheme 深度链接零自动执行防注入令）：
外部网页或第三方应用唤起 dermes://... 或 hermes://... 时，绝不允许自动发出任何聊天消息、绝不允许绕过用户确认直接运行技能安装（防御 One-Click Prompt Injection / RCE）！
dermes://skill/install?identifier=... 与 hermes://skill/install?identifier=... 只能聚焦主窗口并打开 AgentInspectorModal（SkillsTab）预填安装确认栏，必须由用户亲手点击 [扫描并安装] 才触发官方安全扫描安装。
dermes://chat?space=<bot>&draft=<text> 只能聚焦窗口、切换到对应身份空间并将 <text>（上限 4,000 字符，去除控制字符，绝不自动展开 @file/@diff）安全填入草稿槽（若原草稿非空则换行追加），等待用户人工审阅后按回车。
铁律 N6（首启断连引导精准分类、零私自拉起守护进程令）：
点击顶栏 "未连接 Hermes · 点击排查" 胶囊直接打开 SettingsModal 的 节点与高级 Tab 并置顶诊断引导卡；诊断探针只能只读检查（如检测 api_key == "change-me-local-dev"、检测本机 hermes CLI 路径、检测 127.0.0.1:8642 或共享网关 attach 状态），严禁在后台静默替用户启动常驻 hermes gateway 守护进程，只提供一键复制标准启动命令按钮。
铁律 N7（分层 Esc 优先级兼容令）：
当 ⌘F 查找条处于打开状态时，按 Esc 的第一优先级是关闭查找条并清除高亮，不得穿透中止后台正在生成的对话流（cancel_stream）；第二次按 Esc 才中止流。
铁律 N8（严格 CSP 持续合规令）：
新增的 ::highlight(...) 样式全部写在 src/index.css 静态样式表中，绝不引入任何违反 Doc 19 script-src 'self' 策略的动态脚本或外部资源。
第一部分：四大原生体验特性详细交互设计
1.1 失焦态原生通知与一键回跳（Background-Only Notifications）
触发矩阵：
待审批阻塞（高优）：收到 StreamEvent::ApprovalRequested，且当前窗口 !document.hasFocus() || document.hidden → 立即发送 macOS 原生通知（标题：Dermes · 等待命令审批，正文：@{botId} 请求执行 {toolName}，请返回确认）并请求一次 Dock 图标弹跳提醒（UserAttentionType::Informational）。
长耗时任务结束（常规）：单轮流式任务（或整场圆桌讨论）从提交到结束耗时 ≥ 15 秒，且结束瞬间窗口处于后台失焦态 → 发送通知（成功：@{botId} 已完成回答；失败：@{botId} 执行中断，请查看详情）。15 秒内的短问答即使切走窗口也不发通知，杜绝碎片打扰。
设置开关与回跳：
在 SettingsModal -> 对话与交互 新增单行分段开关 后台通知提醒：关闭 | 仅待审批时 | 审批与长任务完成（默认）。
当窗口重新获得焦点（window focus 事件）时，若存在刚触发通知的目标 (profileId, spaceId, threadId) 且当前未在编辑其他模态框，顶栏旁或底部 Toast 提供一键 [跳转至待处理对话]（若本就在同一节点且未敲新草稿则直接定位过去）。
1.2 对话页内无损查找条（⌘F / ConversationFindBar）

╭──────────────────────────────────────────────────────────────────────────╮

│  TitleBar                                                                │

│                                      ╭─────────────────────────────────╮ │

│  MessageList                         │ 🔍 查找当前对话...  2/9 [↑][↓][✕]│ │

│                                      ╰─────────────────────────────────╯ │

│    在排查 `native_gateway.rs` 时，发现...                                │

╰──────────────────────────────────────────────────────────────────────────╯



唤出与快捷键：
在非空会话中按 ⌘F（同步注册到 macOS 原生 Edit / Window 菜单 查找… (Cmd+F)）：主舞台右上角浮出紧凑毛玻璃胶囊（w-76，绝对定位悬浮，零正文高度挤压）。
输入框内按 Enter 跳至下一处匹配（⌘G 同效），按 Shift + Enter 跳至上一处匹配（⌘⇧G 同效），按 Esc 关闭查找条并清除全部 CSS.highlights 高亮。
与折叠轨迹协同：默认扫描当前会话消息区内所有可见的 .selectable-text 文本节点，自动将当前激活匹配项平滑滚入视口中央（range.getBoundingClientRect() -> 容器 scrollTo）。
1.3 本地生成产物识别与 macOS Quick Look 一键空格预览（ArtifactBar）

当本机直连 Agent 在回答中生成了图表、架构草图、导出报表或 .hermes/plans/*.md 计划文件时，在对应回答气泡底部（悬停操作栏上方）按需渲染极简产物胶囊行：

  ╭───────────────────────────────╮  ╭───────────────────────────────╮

  │ 🖼 vlan-topology.png  [预览][↗]│  │ 📄 refactor-plan.md  [预览][↗]│

  ╰───────────────────────────────╯  ╰───────────────────────────────╯



精确识别时机：仅在回答进入 done 终态（status === "done"）且 isLocalGateway === true 时，从回答正文与已完成工具结果中提取候选绝对路径（如 /Users/.../xxx.png）或相对 workingDir 的 .hermes/plans/... 路径（上限最多提取 4 个去重路径），经一次批量 Rust 只读校验 probe_local_artifacts 返回真实存在且非敏感的普通文件列表后才渲染，流式生成期间 0 IPC 开销、文件不存在时 0 误渲染！
双微动作：
点击文件名或 [预览]（Eye 图标）：Rust 调用 /usr/bin/qlmanage -p <path> 弹出 macOS 原生 Quick Look 悬浮预览窗；
点击 [↗]（FolderOpen 图标）：Rust 调用 /usr/bin/open -R <path> 在 Finder 中高亮定位该文件。
1.4 dermes:// / hermes:// 系统级协议唤醒与首启断连直达诊断
系统级 URL Scheme 唤醒：
打包进 Dermes.app/Contents/Info.plist 注册 dermes:// 与 hermes:// 协议。
在浏览器浏览 Hermes Marketplace 点击 Install in Hermes（hermes://skill/install?identifier=official%2Fresearch%2Farxiv），或通过 Raycast / Alfred 脚本调用 dermes://new?space=coder，自动唤醒已运行的 Dermes（或冷启动后消费排队 URL）直达确认界面。
首启断连胶囊直达诊断引导：
将 TitleBar.tsx 中玫瑰色胶囊 "未连接 Hermes · 点击排查" 的 onClick 从 onOpenCommandPalette 升级为 onOpenNodeDiagnostics（直接打开 SettingsModal 的 节点与高级 Tab）。
当当前活跃节点 !connection?.ok 时，SettingsModal 的 节点与高级 Tab 顶部自动展开一张琥珀/玫瑰色精准诊断卡，按后端返回的实测原因给出一步到位的排障指引：
场景 A（占位密钥未改）：检测到 HTTP 401 且 has_placeholder_key == true → 提示 "当前仍为初始占位密钥，请填入 Hermes API_SERVER_KEY，或将传输引擎切换为 gateway 免密钥直连"；
场景 B（本机网关未启动）：检测到本机已安装 hermes CLI 但共享网关未运行且 :8642 未监听 → 提供一键复制命令 hermes gateway；
场景 C（SSH 隧道鉴权/端口失败）：检测到 hasSshTunnel == true 且隧道退出 → 提示检查 SSH 免密公钥（BatchMode=yes）与本地转发端口占用。
第二部分：前端核心源码实现规范
2.1 新建零 DOM 污染页内查找组件：src/components/ConversationFindBar.tsx（完整可编译源码）

在 src/index.css 末尾追加 8 行原生 Highlight 伪元素样式：

::highlight(dermes-find) {

  background-color: rgba(250, 204, 21, 0.35);

  color: inherit;

}

::highlight(dermes-find-active) {

  background-color: rgba(245, 158, 11, 0.78);

  color: #18181b;

}

新建 src/components/ConversationFindBar.tsx：

import React, { useState, useEffect, useRef, useCallback } from "react";

import { Search, ChevronUp, ChevronDown, X } from "lucide-react";

interface ConversationFindBarProps {

  open: boolean;

  onClose: () => void;

  /** 指向 MessageList 滚动容器的 ref，仅检索其中的 .selectable-text 节点 */

  containerRef: React.RefObject<HTMLElement | null>;

  /** 会话切换或消息流增长时传入版本号以平滑重算匹配区间 */

  contentRevision: string | number;

}

const HIGHLIGHT_ALL = "dermes-find";

const HIGHLIGHT_ACTIVE = "dermes-find-active";

function clearCustomHighlights(): void {

  if (typeof CSS !== "undefined" && "highlights" in CSS) {

    const reg = (CSS as unknown as { highlights: Map<string, unknown> }).highlights;

    reg.delete(HIGHLIGHT_ALL);

    reg.delete(HIGHLIGHT_ACTIVE);

  }

}

export function collectTextMatches(

  root: HTMLElement,

  rawNeedle: string,

  maxMatches = 500

): Range[] {

  const needle = rawNeedle.toLowerCase();

  if (!needle) return [];

  const ranges: Range[] = [];

  const blocks = root.querySelectorAll(".selectable-text");

  for (const block of Array.from(blocks)) {

    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);

    let node = walker.nextNode() as Text | null;

    while (node) {

      const val = node.nodeValue || "";

      const low = val.toLowerCase();

      let from = 0;

      while (from <= low.length - needle.length) {

        const hit = low.indexOf(needle, from);

        if (hit === -1) break;

        const range = document.createRange();

        range.setStart(node, hit);

        range.setEnd(node, hit + needle.length);

        ranges.push(range);

        if (ranges.length >= maxMatches) return ranges;

        from = hit + needle.length;

      }

      node = walker.nextNode() as Text | null;

    }

  }

  return ranges;

}

export const ConversationFindBar: React.FC<ConversationFindBarProps> = ({

  open,

  onClose,

  containerRef,

  contentRevision,

}) => {

  const [query, setQuery] = useState("");

  const [activeIndex, setActiveIndex] = useState(0);

  const [total, setTotal] = useState(0);

  const matchesRef = useRef<Range[]>([]);

  const inputRef = useRef<HTMLInputElement>(null);

  const paintAndScroll = useCallback(

    (ranges: Range[], idx: number, shouldScroll: boolean) => {

      clearCustomHighlights();

      if (ranges.length === 0) return;

      const clamped = ((idx % ranges.length) + ranges.length) % ranges.length;

      const current = ranges[clamped];

      if (

        typeof CSS !== "undefined" &&

        "highlights" in CSS &&

        typeof (window as unknown as { Highlight?: unknown }).Highlight === "function"

      ) {

        const HighlightCtor = (window as unknown as {

          Highlight: new (...r: Range[]) => unknown;

        }).Highlight;

        const reg = (CSS as unknown as { highlights: Map<string, unknown> }).highlights;

        reg.set(HIGHLIGHT_ALL, new HighlightCtor(...ranges));

        reg.set(HIGHLIGHT_ACTIVE, new HighlightCtor(current));

      } else if (typeof window.getSelection === "function") {

        const sel = window.getSelection();

        sel?.removeAllRanges();

        sel?.addRange(current);

      }

      if (shouldScroll && containerRef.current) {

        const container = containerRef.current;

        const rect = current.getBoundingClientRect();

        const box = container.getBoundingClientRect();

        if (rect.top < box.top + 36 || rect.bottom > box.bottom - 36) {

          const targetTop =

            container.scrollTop + (rect.top - box.top) - box.height / 2 + rect.height / 2;

          container.scrollTo({ top: Math.max(0, targetTop), behavior: "smooth" });

        }

      }

    },

    [containerRef]

  );

  useEffect(() => {

    if (!open) {

      clearCustomHighlights();

      matchesRef.current = [];

      return;

    }

    inputRef.current?.focus();

    inputRef.current?.select();

  }, [open]);

  const prevQueryRef = useRef("");

  useEffect(() => {

    if (!open || !containerRef.current || !query) {

      clearCustomHighlights();

      matchesRef.current = [];

      setTotal(0);

      setActiveIndex(0);

      prevQueryRef.current = query;

      return;

    }

    const ranges = collectTextMatches(containerRef.current, query);

    matchesRef.current = ranges;

    setTotal(ranges.length);

    const queryChanged = prevQueryRef.current !== query;

    prevQueryRef.current = query;

    const nextIdx = queryChanged

      ? 0

      : ranges.length > 0

        ? Math.min(activeIndex, ranges.length - 1)

        : 0;

    setActiveIndex(nextIdx);

    paintAndScroll(ranges, nextIdx, queryChanged);

    return () => clearCustomHighlights();

  }, [open, query, contentRevision, containerRef, paintAndScroll]);

  const step = (delta: -1 | 1) => {

    const ranges = matchesRef.current;

    if (ranges.length === 0) return;

    const next = (activeIndex + delta + ranges.length) % ranges.length;

    setActiveIndex(next);

    paintAndScroll(ranges, next, true);

  };

  if (!open) return null;

  return (

    <div

      role="search"

      aria-label="查找对话内容"

      data-find-bar="true"

      className="absolute right-4 top-12 z-30 flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-white/95 dark:bg-zinc-900/95 backdrop-blur-xl shadow-lg border border-black/[0.08] dark:border-white/[0.12] text-xs select-none"

    >

      <Search className="w-3.5 h-3.5 text-zinc-400 shrink-0" />

      <input

        ref={inputRef}

        type="text"

        value={query}

        onChange={(e) => setQuery(e.target.value)}

        onKeyDown={(e) => {

          if (e.nativeEvent.isComposing || e.keyCode === 229) return;

          if (e.key === "Escape") {

            e.preventDefault();

            e.stopPropagation();

            onClose();

          } else if (e.key === "Enter") {

            e.preventDefault();

            step(e.shiftKey ? -1 : 1);

          }

        }}

        placeholder="查找当前对话..."

        className="w-40 bg-transparent text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none"

      />

      <span className="font-mono text-[11px] text-zinc-400 min-w-[2.5rem] text-right shrink-0">

        {query ? `${total === 0 ? 0 : activeIndex + 1}/${total}` : ""}

      </span>

      <button

        type="button"

        disabled={total === 0}

        onClick={() => step(-1)}

        title="上一处 (Shift+Enter)"

        className="p-1 rounded-md text-zinc-500 hover:bg-black/[0.05] dark:hover:bg-white/[0.08] disabled:opacity-30"

      >

        <ChevronUp className="w-3.5 h-3.5" />

      </button>

      <button

        type="button"

        disabled={total === 0}

        onClick={() => step(1)}

        title="下一处 (Enter)"

        className="p-1 rounded-md text-zinc-500 hover:bg-black/[0.05] dark:hover:bg-white/[0.08] disabled:opacity-30"

      >

        <ChevronDown className="w-3.5 h-3.5" />

      </button>

      <button

        type="button"

        onClick={onClose}

        title="关闭查找 (Esc)"

        className="p-1 rounded-md text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200"

      >

        <X className="w-3.5 h-3.5" />

      </button>

    </div>

  );

};



2.2 新建本地产物路径提取与协议深度链接解析纯逻辑库：src/lib/nativeBridge.ts（完整源码）

import type { ToolCallItem } from "../types.ts";

import { isSecretRelativePath } from "./contextRefs.ts";

const ABS_PATH_RE =

  /(?:^|[\s`"'(\[])((?:\/Users\/|\/tmp\/|\/var\/folders\/|~\/)[^\s`"')\]<>:*?|]+\.[A-Za-z0-9]{1,10})(?=$|[\s`"')\].,;!?])/g;

const PLAN_REL_RE =

  /(?:^|[\s`"'(\[])(\.hermes\/plans\/[A-Za-z0-9_./-]+\.md)(?=$|[\s`"')\].,;!?])/g;

const BLOCKED_EXTENSIONS = new Set([

  "app",

  "command",

  "pkg",

  "dmg",

  "sh",

  "bash",

  "zsh",

  "pem",

  "key",

  "p12",

  "pfx",

  "env",

]);

function stripControlChars(input: string): string {

  return Array.from(input)

    .filter((ch) => {

      const code = ch.charCodeAt(0);

      return (code >= 32 && code !== 127) || code === 9 || code === 10;

    })

    .join("");

}

/** 从已完成回答的正文与工具输出中提取最多 4 个候选本地产物路径供后端沙箱核验 */

export function extractCandidateArtifactPaths(

  content: string,

  toolCalls?: ToolCallItem[]

): string[] {

  const corpus = [

    content,

    ...(toolCalls || []).map((t) => `${t.arguments}\n${t.output || ""}`),

  ].join("\n");

  const found: string[] = [];

  const push = (raw: string) => {

    const clean = raw.trim().replace(/[.,;:]+$/, "");

    if (!clean || clean.includes("..") || found.includes(clean)) return;

    const ext = (clean.split(".").pop() || "").toLowerCase();

    if (!ext || BLOCKED_EXTENSIONS.has(ext)) return;

    if (isSecretRelativePath(clean)) return;

    found.push(clean);

  };

  for (const m of corpus.matchAll(ABS_PATH_RE)) {

    push(m[1]);

    if (found.length >= 4) return found;

  }

  for (const m of corpus.matchAll(PLAN_REL_RE)) {

    push(m[1]);

    if (found.length >= 4) return found;

  }

  return found;

}

export type DeepLinkIntent =

  | { kind: "install-skill"; identifier: string }

  | { kind: "open-chat"; spaceId: string; draft?: string }

  | { kind: "open-settings" };

/** 安全解析 dermes:// 与 hermes:// 唤醒链接（严守铁律 N5：绝不产生自动执行指令） */

export function parseDermesDeepLink(rawUrl: string): DeepLinkIntent | null {

  const trimmed = rawUrl.trim();

  if (!trimmed) return null;

  let parsed: URL;

  try {

    parsed = new URL(trimmed);

  } catch {

    return null;

  }

  const proto = parsed.protocol.toLowerCase();

  if (proto !== "dermes:" && proto !== "hermes:") return null;

  const host = parsed.hostname.toLowerCase();

  const path = parsed.pathname.replace(/\/+$/, "").toLowerCase();

  // hermes://skill/install?identifier=... 或 dermes://skill/install?identifier=...

  if (host === "skill" && path === "/install") {

    const id = (parsed.searchParams.get("identifier") || "").trim();

    if (!id || id.toLowerCase().startsWith("clawhub/") || id.length > 320) {

      return null;

    }

    return { kind: "install-skill", identifier: id };

  }

  if (proto === "dermes:" && (host === "settings" || host === "preferences")) {

    return { kind: "open-settings" };

  }

  if (proto === "dermes:" && (host === "new" || host === "chat")) {

    const rawSpace = (parsed.searchParams.get("space") || "default").trim();

    const spaceId = /^[a-z0-9][a-z0-9_-]{0,63}$/.test(rawSpace)

      ? rawSpace

      : "default";

    const rawDraft = parsed.searchParams.get("draft");

    const draft = rawDraft

      ? stripControlChars(rawDraft).slice(0, 4000)

      : undefined;

    return { kind: "open-chat", spaceId, draft };

  }

  return null;

}



第三部分：Rust 后端产物只读沙箱、原生通知、协议唤醒与断连诊断实现规范
3.1 新建本地产物核验与 Quick Look 只读预览模块：src-tauri/src/artifacts.rs（完整源码）

//! 本地生成产物的只读存在性核验、macOS 原生 Quick Look (`qlmanage -p`) 预览与 Finder 定位。

//! 严格限制在本机直连节点，拒绝符号链接、多硬链接、目录、可执行包与一切敏感凭据文件。

use serde::Serialize;

use std::fs;

use std::os::unix::fs::MetadataExt;

use std::path::{Component, Path, PathBuf};

use std::process::Stdio;

use std::sync::Arc;

use tauri::State;

use crate::{active_profile, bots, hermes, workspace_refs, AppState};

const MAX_ARTIFACTS_PER_MESSAGE: usize = 4;

const BLOCKED_EXTS: &[&str] = &[

    "app", "command", "pkg", "dmg", "sh", "bash", "zsh", "pem", "key", "p12", "pfx", "keystore",

];

#[derive(Debug, Clone, Serialize)]

#[serde(rename_all = "camelCase")]

pub struct VerifiedArtifact {

    pub path: String,

    pub file_name: String,

    pub size_bytes: u64,

}

fn validate_safe_artifact_path(

    raw: &str,

    working_dir: Option<&str>,

    hermes_home: &Path,

) -> Option<VerifiedArtifact> {

    let trimmed = raw.trim();

    if trimmed.is_empty() || trimmed.len() > 1024 {

        return None;

    }

    let resolved = if trimmed.starts_with('/') || trimmed.starts_with("~/") {

        PathBuf::from(hermes::expand_tilde(trimmed))

    } else if let Some(cwd) = working_dir.filter(|s| !s.trim().is_empty()) {

        PathBuf::from(hermes::expand_tilde(cwd)).join(trimmed)

    } else {

        return None;

    };

    if resolved

        .components()

        .any(|c| matches!(c, Component::ParentDir))

    {

        return None;

    }

    // 禁止触碰 ~/.config/dermes (含 config.toml 密钥)、~/.ssh 以及 ~/.hermes 下的 config.yaml/.env

    if let Some(user_home) = dirs::home_dir() {

        let dermes_cfg = user_home.join(".config/dermes");

        let ssh_dir = user_home.join(".ssh");

        if resolved.starts_with(&dermes_cfg) || resolved.starts_with(&ssh_dir) {

            return None;

        }

    }

    if resolved.starts_with(hermes_home) {

        let rel = resolved.strip_prefix(hermes_home).ok()?;

        let rel_s = rel.to_string_lossy();

        // ~/.hermes 下仅允许预览 cache/ 下的导出产物，禁止预览 config.yaml / memories / .env

        if !(rel_s.starts_with("cache/") || rel_s.contains("/cache/")) {

            return None;

        }

    }

    let path_str = resolved.to_string_lossy();

    if workspace_refs::is_secret_path(&path_str) {

        return None;

    }

    let ext = resolved

        .extension()

        .and_then(|e| e.to_str())

        .map(|e| e.to_ascii_lowercase())?;

    if BLOCKED_EXTS.contains(&ext.as_str()) {

        return None;

    }

    let meta = fs::symlink_metadata(&resolved).ok()?;

    if meta.file_type().is_symlink() || !meta.is_file() || meta.nlink() != 1 {

        return None;

    }

    let canon = fs::canonicalize(&resolved).ok()?;

    if canon != resolved {

        return None;

    }

    let file_name = resolved.file_name()?.to_str()?.to_owned();

    Some(VerifiedArtifact {

        path: resolved.to_string_lossy().into_owned(),

        file_name,

        size_bytes: meta.len(),

    })

}

#[tauri::command]

pub(crate) async fn probe_local_artifacts(

    state: State<'_, Arc<AppState>>,

    profile_id: String,

    working_dir: Option<String>,

    candidates: Vec<String>,

) -> Result<Vec<VerifiedArtifact>, String> {

    let profile = active_profile(&state).await?;

    if profile.id != profile_id || !bots::is_direct_local_profile(&profile) {

        return Ok(Vec::new());

    }

    let hermes_home = bots::hermes_home_dir();

    let mut out = Vec::new();

    for raw in candidates.into_iter().take(MAX_ARTIFACTS_PER_MESSAGE) {

        if let Some(v) = validate_safe_artifact_path(&raw, working_dir.as_deref(), &hermes_home) {

            if !out.iter().any(|x: &VerifiedArtifact| x.path == v.path) {

                out.push(v);

            }

        }

    }

    Ok(out)

}

#[tauri::command]

pub(crate) async fn preview_local_artifact(

    state: State<'_, Arc<AppState>>,

    profile_id: String,

    working_dir: Option<String>,

    path: String,

    reveal_in_finder: bool,

) -> Result<(), String> {

    let profile = active_profile(&state).await?;

    if profile.id != profile_id || !bots::is_direct_local_profile(&profile) {

        return Err("仅本机直连节点支持预览本地文件".into());

    }

    let verified =

        validate_safe_artifact_path(&path, working_dir.as_deref(), &bots::hermes_home_dir())

            .ok_or_else(|| "文件不存在、已变更或受安全策略保护".to_string())?;

    if reveal_in_finder {

        tokio::process::Command::new("/usr/bin/open")

            .arg("-R")

            .arg(&verified.path)

            .stdin(Stdio::null())

            .stdout(Stdio::null())

            .stderr(Stdio::null())

            .spawn()

            .map_err(|_| "无法打开 Finder".to_string())?;

    } else {

        // 铁律 N4：一律走只读 Quick Look，绝不直接调用 open 执行未知文件关联程序

        tokio::process::Command::new("/usr/bin/qlmanage")

            .arg("-p")

            .arg(&verified.path)

            .stdin(Stdio::null())

            .stdout(Stdio::null())

            .stderr(Stdio::null())

            .spawn()

            .map_err(|_| "无法启动 macOS Quick Look 预览".to_string())?;

    }

    Ok(())

}



3.2 macOS 后台通知、Dock 提醒与 Info.plist URL Scheme 接入（Cargo.toml & lib.rs）
轻量原生通知与 Dock 提醒命令：
在 src-tauri/Cargo.toml 引入官方 tauri-plugin-notification = "2"，并在 lib.rs 注册受控 Rust 命令 notify_background_event(app: tauri::AppHandle, state: State<'_, Arc<AppState>>, title: String, body: String, urgent: bool)：
Rust 侧首先复核 window.is_focused().unwrap_or(false)：若主窗口当前已聚焦，直接返回 Ok(false)（双保险落实铁律 N2 前台绝对静默！）；
对 title（<= 64 字）与 body（<= 140 字）过滤控制字符并调用 active_profile.redact(...) 脱敏；
若 urgent == true（待审批阻塞），调用 window.request_user_attention(Some(tauri::UserAttentionType::Informational)) 让 Dock 图标轻轻弹跳一次；同时通过 app.notification().builder().title(title).body(body).show() 发出原生 macOS 通知横幅。
注册 dermes:// 与 hermes:// 系统协议唤醒：
新建 src-tauri/Info.plist（Tauri v2 构建 macOS .app 时自动深度合并进主 Contents/Info.plist）：

<?xml version="1.0" encoding="UTF-8"?>

<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">

<plist version="1.0">

<dict>

  <key>CFBundleURLTypes</key>

  <array>

    <dict>

      <key>CFBundleURLName</key>

      <string>xyz.dermes.desktop</string>

      <key>CFBundleURLSchemes</key>

      <array>

        <string>dermes</string>

        <string>hermes</string>

      </array>

    </dict>

  </array>

</dict>

</plist>

在 src-tauri/src/lib.rs 的 .run(|app, event| { ... }) 中新增 #[cfg(target_os = "macos")] RunEvent::Opened { urls } 分支：
将合法的 dermes:// 或 hermes:// URL 存入 AppState.pending_deep_links: StdMutex<Vec<String>>（供冷启动前端挂载完成后通过 take_pending_deep_links 一次性拉取），同时对已打开的主窗口调用 let _ = window.unminimize(); let _ = window.set_focus(); let _ = window.emit("dermes://deep-link", url_str);。
首启断连精准只读诊断命令 diagnose_active_node：
返回结构化诊断枚举 NodeDiagnosticKind：
"placeholder_api_key"（api_key == "change-me-local-dev" 且网关未就绪）
"local_cli_missing"（回环节点既连不上 :8642 也未检测到 hermes CLI）
"local_gateway_stopped"（本机检测到 hermes CLI，但共享网关与 API 均未运行，附推荐命令 "hermes gateway"）
"ssh_tunnel_failed"（配置了 ssh_tunnel 且连接失败）
"auth_rejected"（HTTP 401/403 或网关票据拒绝）

第四部分：串行里程碑与 10 项验收标准（AC-V8-01 ～ AC-V8-10）
4.1 里程碑切分
Milestone 17（⌘F 无损页内查找条 + 首启断连直达诊断）：落地 ConversationFindBar.tsx（CSS.highlights 无损高亮、分层 Esc、菜单 Cmd+F）、diagnose_active_node 及 TitleBar 断连胶囊直达 SettingsModal -> 节点与高级 诊断卡。
Milestone 18（本地产物只读沙箱与 Quick Look 预览）：落地 src-tauri/src/artifacts.rs、extractCandidateArtifactPaths 与回答气泡底部按需显影的 ArtifactBar（qlmanage -p & open -R）。
Milestone 19（失焦系统通知 + dermes:// 协议唤醒 + 全量浏览器回归）：集成 tauri-plugin-notification 后台失焦通知与 SettingsModal 通知偏好开关、挂载 src-tauri/Info.plist 与 RunEvent::Opened 深度链接队列、新增 tests/native_experience_browser.py 并更新版本号至 0.8.0。
4.2 验收标准清单（AC-V8-01 ～ AC-V8-10）
AC-V8-01（常态零像素打扰）：不按 ⌘F、回答不含有效本地产物文件且连接健康时，主界面 DOM 与 v0.7.0 完全一致（workspace_browser.py 首屏与顶栏断言 100% 原样通过）。
AC-V8-02（⌘F 查找零 DOM 破坏与代码块跨节点匹配）：在含 Markdown 列表、代码高亮块与流式插话气泡的长会话中打开 ⌘F 搜索关键词，断言 .selectable-text 内部子节点数量与结构在搜索前后 100% 不变，计数 k/N、Enter / Shift+Enter 跳转准确。
AC-V8-03（⌘F 分层 Esc 不误杀运行流）：流式回答正在生成时打开 ⌘F，按第一次 Esc 仅关闭查找条且 cancel_stream 调用次数为 0；再按第二次 Esc 才触发 cancel_stream。
AC-V8-04（前台静默与后台脱敏通知）：窗口聚焦时收到 ApprovalRequested 绝不调用 notify_background_event；模拟 document.hidden = true 时收到审批或耗时 >= 15s 完成时准确触发一次通知，且通知文本不含任何原始命令行或配置密钥。
AC-V8-05（本地产物沙箱拦截与符号链接拒绝）：在 Rust 单测中向 probe_local_artifacts 传入 ~/.config/dermes/config.toml、.env、id_rsa、script.sh、App.app、不存在的文件及指向外部文件的软链，断言返回列表 100% 为空；仅真实普通文件（如 chart.png、.hermes/plans/p1.md）通过核验。
AC-V8-06（远端节点零本机文件探测）：当节点为远端 HTTP 或带 ssh_tunnel 的节点时，前端不发起本地产物探测、probe_local_artifacts 返回空数组，绝不把远端路径当成本机路径误开预览。
AC-V8-07（深度链接防注入与确认门禁）：触发 hermes://skill/install?identifier=official%2Fresearch%2Farxiv 唤醒事件，断言自动打开档案台技能页并填入确认框，但在用户未点击确认按钮前 install_external_skill 调用次数必为 0；触发 clawhub/foo 链接直接被静默丢弃。
AC-V8-08（dermes://chat 草稿防丢保护）：当前槽位已有草稿 "第一行" 时收到 dermes://chat?space=default&draft=补充内容，断言草稿安全合并为 "第一行\n补充内容" 且 send_message 调用次数为 0。
AC-V8-09（断连胶囊直达节点诊断引导）：模拟 connection.ok = false 且 diagnose_active_node 返回 "local_gateway_stopped"，点击顶栏 "未连接 Hermes · 点击排查" 直接打开 SettingsModal 节点页并展示一键复制 hermes gateway 引导卡。
AC-V8-10（全套 CI 门禁与 .app Info.plist 验证）：python3 tests/run_all.py（含新增 native_experience_browser.py）与 cargo test 全绿；npm run tauri build 生成的 Dermes.app/Contents/Info.plist 包含 CFBundleURLSchemes (dermes, hermes) 且通过 codesign --verify --deep --strict。

第五部分：直接复制给 GPT-6.3 Astra 的启动提示词

将本文档导出保存为仓库内的 docs/20-V080-NATIVE-EXPERIENCE.md 后，在 v0.7.0 验收通过后直接复制以下指令发给 gpt-6.3-astra：

v0.7.0 模块化重构与严格 CSP / CI 门禁已验收通过。现在请完整阅读 docs/20-V080-NATIVE-EXPERIENCE.md，严格遵守第 0 节的 8 条铁律（N1 ～ N8），串行执行 Milestone 17 → Milestone 18 → Milestone 19 交付 Dermes v0.8.0：
M17（⌘F 无损查找与断连直达诊断）：落地基于 CSS.highlights 零 DOM 篡改的 ConversationFindBar.tsx（接入 ⌘F、原生菜单与分层 Esc 守卫），实现只读 diagnose_active_node 并将顶栏断连排查胶囊直连至 SettingsModal -> 节点与高级 精准诊断引导卡；
M18（本地产物沙箱核验与 Quick Look 预览）：新建 src-tauri/src/artifacts.rs 与 src/lib/nativeBridge.ts，仅在本机直连节点已完成回答中按需核验非敏感普通文件，渲染极简产物胶囊并对接只读 /usr/bin/qlmanage -p 空格预览与 /usr/bin/open -R Finder 定位；
M19（后台失焦通知与 dermes:// 协议唤醒）：引入 tauri-plugin-notification 实现仅窗口失焦时触发的待审批/长任务（>=15s）脱敏系统通知与 Dock 提醒（在 SettingsModal -> 对话与交互 增加通知偏好开关），挂载 src-tauri/Info.plist 与 RunEvent::Opened 深度链接队列（严禁自动发送消息或绕过确认安装技能），更新版本号至 0.8.0 与 CHANGELOG.md。

补齐 artifacts.rs 沙箱单测、nativeBridge.test.mjs 以及 tests/native_experience_browser.py（加入 tests/run_all.py），完整跑通 cargo check --all-targets、cargo test、npm test、npx tsc --noEmit && npm run build、python3 tests/run_all.py 并核验 AC-V8-01 ～ AC-V8-10 全部通过后提交汇报。