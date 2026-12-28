Dermes 24：v0.9.5 零门槛首启引导与全人群渐进式上手（环境自检向导 · 句首斜杠菜单 · 四步连接体检 · SSH 别名直连 · 快捷键地图与三速文档漏斗）详细设计与实施文档（GPT-6.3 Astra 专版）
阶段定位与路线图衔接声明：


1. 本文档（Doc 24）专为打通 Dermes 从小白、一般技术人员到重度极客的全人群上手闭环而设计，彻底消除极简主义客户端常见的"架构认知断层、首启配置断层与隐藏功能发现断层"。
2. 前置依赖与里程碑编号：本阶段编号为 Milestone 29 ～ Milestone 31（目标版本 v0.9.5），建议置于 Doc 23（v0.9.0 智能体编排与结构化阅读）之后、Doc 21（v1.0.0 钥匙串与正式版封板）之前落地，让 v1.0.0 正式版发布即具备零摩擦的新人初见体验。
0. v0.9.5 专属八条防越界与防回归铁律（Guardrails O1 ～ O8）
gpt-6.3-astra 在实施本阶段时，必须无条件遵守以下 8 条铁律：


1. 铁律 O1（连接健康态首屏 0 按钮与单一 <Composer> 恒定令）：
   * 当节点连接正常（connection?.ok === true）时，TitleBar、WorkspaceSidebar 与主舞台 Stage-0 严禁新增任何常驻按钮！首会话未发言前的单行暗门微提示必须使用纯文本 <p> 标签（不含 <button> 或 <a>），确保 tests/workspace_browser.py 的 landing 用例（expect(page.locator("nav,main header button:visible")).to_have_count(0) 与 main h1 为 "Hermes"）100% 原样绿灯。
   * 当首次启动且连接失败（!checkingHealth && connection !== null && !connection.ok）展示 OnboardingSetupCard 时，<Composer> 必须继续保留在 <main> 原有 JSX 树位置不卸载，确保 document.querySelector("main textarea") 引用全程恒定不变！
2. 铁律 O2（严禁强制遮罩漫游与首屏样板 Prompt 墙令）：
   * 严禁实现黑屏聚光灯分步点击漫游（Spotlight Step-by-Step Tour），也严禁在首屏摆放"写周报 / 翻译邮件 / 写贪吃蛇"等样板 Prompt 卡片矩阵。所有引导必须遵循"阻塞时原位自愈、输入时随手浮现、学会后自动退隐"。
3. 铁律 O3（SlashPopover 句首精确触发与既有斜杠测试 100% 兼容令）：
   * 句首斜杠指令菜单 SlashPopover 仅在 !isStreaming && !readOnly 且输入框全文匹配 /^\/([A-Za-z0-9_-]*)$/（无空格、无第二个路径斜杠，绝不干扰 /usr/bin/... 路径输入）且光标位于末尾时展示。
   * 自动化回归核心规则：当用户（或现有 Playwright 脚本如 text.fill("/memory"); text.press("Enter")）输入了完整合法的无参斜杠命令或裸 /，且未曾按 ArrowDown / ArrowUp 移动浮层高亮（navigated === false）时，按下 Enter 必须直接调用原有 submit() 逻辑！只有当用户点击浮层行、按 Tab 补全、用上下键选中某行后按 Enter，或输入了不完整前缀（如 /ro、/cw）按 Enter 时，才由 SlashPopover 接管执行或补全前缀（如补全 "/cwd " 并保持焦点等待填路径）。
4. 铁律 O4（一键唤起终端零任意参数注入与零后台暗驻守护进程令）：
   * 后端命令 launch_local_gateway_in_terminal 严禁从前端 WebView 接收任何命令行字符串参数！
   * Rust 后端必须先校验当前活跃节点为本机直连（bots::is_direct_local_profile）且本机存在已核验的 hermes 可执行文件，随后仅以前台透明方式通过固定常量脚本唤起 macOS Terminal.app 执行 hermes gateway，让用户清楚看见终端窗口运行状态，严禁在后台静默孵化孤儿守护进程。
5. 铁律 O5（~/.ssh/config 别名解析只读脱敏令）：
   * Rust 命令 list_ssh_config_hosts 解析 ~/.ssh/config（及 ~/.ssh/ 目录下的直接非软链 Include 文件，总读取上限 64 KB，最多返回 80 个别名）时，只允许向前端返回纯 ASCII 安全的 Host 别名字符串数组（过滤 *、?、! 通配项与 Match 块），严禁把 HostName IP、User、Port、IdentityFile 私钥路径或 ProxyCommand 回传给前端 WebView！
6. 铁律 O6（SessionRecovery 与远端 AgentInspectorModal 既有 DOM 契约保护令）：
   * 优化 SessionRecovery.tsx 的白话文解释时，在 pausedUnknown 状态下必须保持有且仅有 1 个 <button>（保护 src/lib/components.test.mjs L509 assert.equal((paused.match(/<button/g) || []).length, 1)）。
|---|AgentInspectorModal（MemoryTab / RoutinesTab）添加空状态一键入门模板时，仅在可写本机模式（local === true && canEdit === true）下渲染，远端只读模式严禁渲染任何模板按钮或 <textarea>（保护 components.test.mjs L444）。
   7. 铁律 O7（四步连接体检只读幂等与限时熔断令）：
   * 四步连接体检命令 run_connection_doctor 每一步探测超时上限严格控制在 4 秒（总时长上限 12 秒），只做只读连通性、CLI 存在性、票据/鉴权与模型目录检查，绝不创建业务会话或修改用户配置，且所有错误回显必须经过 ProfileConfig::redact 脱敏。
   8. 铁律 O8（全局 ⌘/ 快捷键速查与分层 Esc 融合令）：
   * 按 ⌘/（或 ⌘?）切换打开/关闭 ShortcutSheetModal（挂载于 <main> 外层）；当 SlashPopover 或 ShortcutSheetModal 打开时，按 Esc 仅关闭当前最顶层浮层，绝不穿透触发 cancel_stream。
第一部分：面向三类人群的全链路渐进式上手设计
1.1 三层人群上手路径总表
阶段
	小白用户（零配置直觉流）
	一般技术人员（交互自发现流）
	极客 / 重度开发者（高密度键盘与远端流）
	下载与安装
	Release 页直白芯片对照说明（M1–M4 选 aarch64.dmg）+ 两步图形化隐私放行指引
	brew install --cask arismemo/tap/dermes 一行安装免首次拦截
	Cask / .app.tar.gz 脚本化部署 + SHA256SUMS.txt 校验
	0 -> 1 首次连通
	首启未连上时主舞台自动呈现 环境自检向导卡，点 [在终端启动本机 Hermes 网关]，网关就绪后卡片自动融化消失进入聊天
	在设置页点 [四步连接体检]，按绿/黄/红指示灯秒级定位端口、CLI、API Key 或多路复用卡点
	点选自动识别的 ~/.ssh/config Host 别名（如 dev-box），免配 -L 端口直接走 OpenSSH -W 原生网关直连
	5 分钟摸清功能
	首会话输入框下方一行温和提示 + 空档案台一键填入示例记忆/定时任务模板
	输入框句首敲 / 实时弹出分类斜杠菜单（带白话说明与快捷键徽标），敲 @ 引用项目文件与 @diff
	按 ⌘/ 一屏速览全套键盘流与隐藏手势（中途回车插话、左边缘滑入抽屉、⌘1..9 切空间、dermes:// 唤醒）
	1.2 核心设计一："连上即自动融化"的首启环境自检卡（OnboardingSetupCard）
当满足 !checkingHealth && connection !== null && !connection.ok && visibleThreads.length === 0 && !onboardingDismissed 时，在 Stage-0 <h1>Hermes</h1> 与 <Composer> 之间内联展示（一旦后台 2.5 秒温和轮询探活到 connection.ok === true，卡片自动淡出卸载，零点击直入纯净聊天态）：t
╭──────────────────────────────────────────────────────────────────────────╮
│  连接你的 Hermes Agent 引擎                                    [先随便看看]│
│  Dermes 是轻量原生驾驶舱，连接本机或远端服务器上的 Hermes 即可开始对话    │
├──────────────────────────────────────────────────────────────────────────┤
│  ● 本机环境检测：已找到 Hermes CLI（免配 API Key · 支持文件回滚与子代理）│
│  ○ 运行状态：本机共享网关尚未启动                                        │
│                                                                          │
│  ┌────────────────────────────────────────────────────────────────────┐  │
│  │ $ hermes gateway                                        [复制命令] │  │
│  └────────────────────────────────────────────────────────────────────┘  │
│                                                                          │
│  [ ▶ 在终端中打开并启动网关 ]     [ 连接远程 SSH / HTTP 服务器 (⌘,) → ]  │
│                                                                          │
│  ⟳ 正在自动等待网关就绪，启动后此卡片将自动消失...                       │
╰──────────────────────────────────────────────────────────────────────────╯



* **三种本机检测分支自适应**：
  1. **已装 `hermes` CLI 但未启动服务（最常见）**：高亮显示 **`[▶ 在终端中打开并启动网关]`** 主按钮 + 一键复制 `hermes gateway`；
  2. **本机尚未安装 `hermes` CLI**：显示官方一行安装命令复制框 + `[连接已有的远程服务器 →]`（直达 `SettingsModal -> 节点与高级`）；
  3. **已连上 `:8642` HTTP API 但报 401 占位密钥错误**：直接引导点击 `[前往填入 API Key 或切换为免密钥 Gateway 模式 →]`。


### 1.3 核心设计二：句首 `/` 实时斜杠指令探索浮层（`SlashPopover`）


与现有的 `@` 补全浮层 `SkillPopover` 共享完全一致的定位与毛玻璃视觉语言。当用户在空白输入框敲下 `/`（或 `/r`、`/m` 等前缀）时，输入框正上方即时浮现按认知心智分好组的指令菜单：


```text
╭──────────────────────────────────────────────────────────────────────────╮
│ 常用对话控制                                                             │
│ ● /m          切换当前对话的渠道、模型与思考强度                    ⌘M   │
│   /cwd <路径> 绑定项目工作目录（解锁 @file 与 @diff 代码引用）           │
│   /plan       开启「先出方案」只读规划模式，确认后再改文件          ⌘⇧P  │
│   /new        开启一段全新对话（主对话内为压缩上下文）              ⌘N   │
├──────────────────────────────────────────────────────────────────────────┤
│ 代码审查与上下文                                                         │
│   /rollback   预览本目录检查点差异并安全回滚磁盘文件                     │
│   /ctx        透视上下文 Token 占用构成并一键压缩瘦身                    │
│   /export     将当前对话归档导出为纯净 Markdown 到下载目录          ⌘⇧E  │
│   /fork       从最新一条回答派生独立对话分支                             │
├──────────────────────────────────────────────────────────────────────────┤
│ 多智能体与自动化                                                         │
│   /bots       打开智能体档案台（人设 · 默认算力 · 新建分身）        ⌘I   │
│   /skills     管理、创建与扫描安装分身技能库                             │
│   /memory     查看与编辑分身长期记忆 (MEMORY.md / USER.md)               │
│   /jobs       管理分身定时例行巡检任务 (Cron)                            │
│   /group      邀请 2–4 位专家分身开启圆桌讨论                            │
╰──────────────────────────────────────────────────────────────────────────╯

   * 能力诚实裁剪：在纯 HTTP API 模式下，/rollback 条目右侧自动置灰标注 需 Gateway，避免新人点进去才碰壁；仅单默认分身时 /group 描述自动提示 新建第 2 位分身后可开启圆桌。
1.4 核心设计三：四步可视化连接体检器（Connection Doctor）与 ~/.ssh/config 别名一键建节点
在 SettingsModal -> 节点与高级 中为技术和极客人群补齐两项利器：


   1. [🩺 测试连接] 四步可视化体检报告：


① 网络与隧道连通   ✓ 已连通 127.0.0.1:8642 (3ms)
② 引擎协议识别     ✓ 原生共享网关就绪 (hermes-gateway-v1)
③ 身份与凭据核验   ✓ 免密钥 CLI 票据签发通过
④ 模型与多路复用   ⚠ 可用模型 42 个 · 多分身路由未开启  [一键开启多路复用]

   2. ~/.ssh/config Host 别名快速导入芯片：
   * 在"新增/编辑节点"表单中，若本机 ~/.ssh/config 存在有效主机别名（如 dev-box、dmit-tyo、p520），直接在 SSH 栏上方展示快捷点选芯片：从 ~/.ssh/config 快速填入: [dev-box] [p520]；
   * 点击 [dev-box] 自动将 服务地址 设为 http://127.0.0.1:8642、传输引擎 设为 gateway（原生免配 API Key、走 OpenSSH -W 管道直连远端回环网关，彻底免去手算本地转发端口 -L 18642:...！）。
1.5 核心设计四：首会话退隐微提示、⌘/ 全局快捷键地图与术语白话降维
   1. 首会话自动退隐微提示（Disappearing Stage-0 Hint）：
   * 仅当 connection?.ok && visibleThreads.length === 0 && !hasCompletedFirstTurn 时，在居中 <Composer> 正下方 12px 处展示一行极淡的 11.5px 纯文本提示：
提示：输入 / 浏览指令 · 输入 @ 引用文件或分身 · 按 ⌘M 切换模型 · 按 ⌘/ 查看全部快捷键
   * 一旦用户发出第一条消息，localStorage.setItem("dermes_onboarded_v1", "1")，此提示永久退隐，把纯粹留白交还老用户。
      2. ⌘/ 一屏式快捷键与隐藏技巧地图（ShortcutSheetModal）：
      * 顶部置顶 3 个最容易错过的高频技巧卡片：
      * 运行中随时插话：无需点停止，模型回答途中直接打字回车即可追加要求；
      * 左边缘滑入抽屉：侧栏收起时，鼠标移至窗口最左边缘即可浮出空间与历史；
      * @ 与 / 双引擎：句首敲 / 调出控制菜单，句中敲 @ 引用专家、技能或 @diff 代码变更。
      * 下方按 「导航与空间 · 算力与对话 · 审查与全局」 三列整齐列出快捷键。
      3. 设置与报错术语白话化映射：
      * 将节点编辑器中原本裸露的英文协议枚举 auto | gateway | api | runs | responses 升级为带白话副标题的选项：
      * 自动选择 (推荐 · 本机与 SSH 优先走原生网关) (auto)
      * 原生网关 (免 API Key · 支持文件回滚与子代理单控) (gateway)
      * HTTP API 接口 (适合容器、反向代理与无 Shell 环境) (api)
      * 高级兼容锁定项（仅锁定 HTTP Runs / 仅锁定 HTTP Responses）收纳在 <optgroup label="高级协议锁定"> 中。
第二部分：前端核心模块完整可编译源码
2.1 新建句首斜杠指令目录与匹配逻辑库：src/lib/slashCatalog.ts（完整源码）
export interface SlashCatalogItem {
  /** 主命令，如 "/m"、"/cwd"、"/rollback" */
  command: string;
  /** 搜索别名，如 ["model", "模型", "算力"] */
  aliases: string[];
  /** 参数占位说明，如 "<路径>"；有此项且 requiresArg 为真时选中仅补全 "/cwd " 而不直接提交 */
  argPlaceholder?: string;
  requiresArg?: boolean;
  group: "control" | "workspace" | "agents";
  title: string;
  shortcut?: string;
  /** 当前传输模式下不可用时的温和说明（如纯 HTTP API 下的 /rollback） */
  disabledReason?: string;
}


const SLASH_PREFIX_RE = /^\/([A-Za-z0-9_-]*)$/;


/**
 * 判断当前输入框是否应当唤起句首斜杠菜单：
 * - 必须以 `/` 开头、不含空格、不含第二个路径斜杠（排除 `/usr/local/bin` 等路径）；
 * - 光标必须位于当前词末尾。
 */
export function extractLeadingSlashQuery(
  text: string,
  caret: number
): string | null {
  if (!text.startsWith("/") || caret !== text.length) return null;
  const match = SLASH_PREFIX_RE.exec(text);
  return match ? match[1].toLowerCase() : null;
}


export function buildSlashCatalog(params: {
  isGateway: boolean;
  botCount: number;
  isCanonicalBotChat: boolean;
}): SlashCatalogItem[] {
  const { isGateway, botCount, isCanonicalBotChat } = params;
  return [
    {
      command: "/m",
      aliases: ["model", "compute", "模型", "渠道", "算力"],
      group: "control",
      title: "切换渠道、模型与思考强度",
      shortcut: "⌘M",
    },
    {
      command: "/cwd",
      aliases: ["dir", "folder", "workspace", "目录", "工作区"],
      argPlaceholder: "<路径>",
      requiresArg: true,
      group: "control",
      title: "绑定项目工作目录（解锁 @file 与 @diff 引用）",
    },
    {
      command: "/plan",
      aliases: ["fast", "规划", "方案"],
      group: "control",
      title: "切换「先出方案」只读规划模式，确认后再改代码",
      shortcut: "⌘⇧P",
    },
    {
      command: "/new",
      aliases: ["reset", "新建", "重置"],
      group: "control",
      title: isCanonicalBotChat
        ? "在主对话内压缩上下文（保留长期合作记忆）"
        : "在当前空间开启一段全新对话",
      shortcut: "⌘N",
    },
    {
      command: "/rollback",
      aliases: ["checkpoint", "restore", "undo", "回滚", "检查点"],
      group: "workspace",
      title: "预览本工作区文件改动差异并两步安全回滚",
      disabledReason: isGateway ? undefined : "需启用原生 Gateway",
    },
    {
      command: "/ctx",
      aliases: ["context", "compact", "tokens", "上下文", "压缩"],
      group: "workspace",
      title: "查看上下文 Token 占用构成并按需压缩",
    },
    {
      command: "/export",
      aliases: ["markdown", "save", "导出", "保存"],
      group: "workspace",
      title: "将当前对话归档导出为纯净 Markdown 文件",
      shortcut: "⌘⇧E",
    },
    {
      command: "/fork",
      aliases: ["branch", "分支", "派生"],
      group: "workspace",
      title: "从最新一条回答派生独立的对话分支",
    },
    {
      command: "/bots",
      aliases: ["soul", "agent", "identity", "分身", "人设", "档案台"],
      group: "agents",
      title: "打开智能体档案台（人设 · 默认算力 · 新建分身）",
      shortcut: "⌘I",
    },
    {
      command: "/skills",
      aliases: ["learn", "技能", "安装"],
      group: "agents",
      title: "管理、创建或从官方仓库扫描安装分身技能",
    },
    {
      command: "/memory",
      aliases: ["user", "记忆", "画像"],
      group: "agents",
      title: "查看与编辑分身长期记忆 (MEMORY.md / USER.md)",
    },
    {
      command: "/jobs",
      aliases: ["cron", "routine", "定时", "例行"],
      group: "agents",
      title: "管理分身定时例行巡检任务",
    },
    {
      command: "/group",
      aliases: ["roundtable", "圆桌", "群聊"],
      group: "agents",
      title:
        botCount >= 2
          ? "邀请 2–4 位专家分身开启多轮圆桌讨论"
          : "多专家圆桌讨论（新建第 2 位分身后可用）",
    },
    {
      command: "/settings",
      aliases: ["prefs", "theme", "设置", "主题", "语言"],
      group: "control",
      title: "打开全局偏好设置（主题 · 语言 · 字号 · 节点）",
      shortcut: "⌘,",
    },
  ];
}


export function filterSlashCatalog(
  items: SlashCatalogItem[],
  query: string
): SlashCatalogItem[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return items;


  const cmdPrefix: SlashCatalogItem[] = [];
  const aliasHits: SlashCatalogItem[] = [];


  for (const item of items) {
    const bare = item.command.slice(1).toLowerCase();
    if (bare.startsWith(needle)) {
      cmdPrefix.push(item);
    } else if (
      bare.includes(needle) ||
      item.aliases.some((a) => a.toLowerCase().includes(needle)) ||
      item.title.toLowerCase().includes(needle)
    ) {
      aliasHits.push(item);
    }
  }
  return [...cmdPrefix, ...aliasHits];
}
2.2 新建句首斜杠菜单组件：src/components/SlashPopover.tsx（完整源码）
import React, { useEffect, useRef } from "react";
import type { SlashCatalogItem } from "../lib/slashCatalog";


interface SlashPopoverProps {
  items: SlashCatalogItem[];
  selectedIndex: number;
  onSelect: (item: SlashCatalogItem) => void;
}


const GROUP_LABELS: Record<SlashCatalogItem["group"], string> = {
  control: "常用对话控制",
  workspace: "代码审查与上下文",
  agents: "多智能体与自动化",
};


export const SlashPopover: React.FC<SlashPopoverProps> = ({
  items,
  selectedIndex,
  onSelect,
}) => {
  const activeRef = useRef<HTMLButtonElement>(null);


  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: "nearest" });
  }, [selectedIndex]);


  if (items.length === 0) return null;


  let lastGroup: SlashCatalogItem["group"] | null = null;


  return (
    <div
      role="listbox"
      aria-label="斜杠指令菜单"
      data-slash-popover="true"
      onMouseDown={(e) => e.preventDefault()}
      className="absolute left-0 right-0 bottom-full mb-2 z-40 rounded-2xl bg-white/95 dark:bg-zinc-900/95 backdrop-blur-2xl shadow-xl border border-black/[0.08] dark:border-white/[0.11] max-h-72 overflow-y-auto p-1.5 text-xs select-none"
    >
      {items.map((item, idx) => {
        const showHeader = item.group !== lastGroup;
        lastGroup = item.group;
        const active = idx === selectedIndex;


        return (
          <React.Fragment key={item.command}>
            {showHeader && (
              <div className="px-2.5 pt-1.5 pb-1 text-[10.5px] font-medium text-zinc-400 dark:text-zinc-500">
                {GROUP_LABELS[item.group]}
              </div>
            )}
            <button
              ref={active ? activeRef : undefined}
              type="button"
              role="option"
              aria-selected={active}
              onClick={() => onSelect(item)}
              className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl text-left transition-colors ${
                active
                  ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                  : "text-zinc-700 dark:text-zinc-300 hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
              }`}
            >
              <div className="flex items-center gap-2 min-w-0">
                <span className="font-mono font-medium shrink-0">
                  {item.command}
                  {item.argPlaceholder && (
                    <span className="opacity-60 font-normal ml-1">
                      {item.argPlaceholder}
                    </span>
                  )}
                </span>
                <span
                  className={`truncate ${
                    active
                      ? "text-zinc-200 dark:text-zinc-700"
                      : "text-zinc-500 dark:text-zinc-400"
                  }`}
                >
                  {item.title}
                </span>
              </div>


              {item.disabledReason ? (
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-600 dark:text-amber-300 shrink-0">
                  {item.disabledReason}
                </span>
              ) : item.shortcut ? (
                <kbd
                  className={`font-mono text-[10.5px] shrink-0 ${
                    active
                      ? "text-zinc-300 dark:text-zinc-600"
                      : "text-zinc-400 dark:text-zinc-500"
                  }`}
                >
                  {item.shortcut}
                </kbd>
              ) : null}
            </button>
          </React.Fragment>
        );
      })}
    </div>
  );
};
2.3 新建首启零门槛自检与连通向导卡：src/components/OnboardingSetupCard.tsx（完整源码）
import React, { useState, useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Terminal,
  Copy,
  Check,
  Server,
  RefreshCw,
  ArrowRight,
} from "lucide-react";


export interface DoctorStep {
  id: "reachability" | "engine" | "auth" | "catalog";
  label: string;
  status: "pass" | "warn" | "fail" | "skipped";
  detail: string;
}


export interface ConnectionDoctorReport {
  localCliFound: boolean;
  hasPlaceholderKey: boolean;
  isLocalProfile: boolean;
  multiplexMissing: boolean;
  headline: string;
  remedy: string;
  recommendedCommand?: string | null;
  steps: DoctorStep[];
}


interface OnboardingSetupCardProps {
  profileId: string;
  checkingHealth: boolean;
  onRetryHealth: () => void;
  onOpenNodeSettings: () => void;
  onDismiss: () => void;
  onNotify: (msg: string) => void;
}


export const OnboardingSetupCard: React.FC<OnboardingSetupCardProps> = ({
  profileId,
  checkingHealth,
  onRetryHealth,
  onOpenNodeSettings,
  onDismiss,
  onNotify,
}) => {
  const [report, setReport] = useState<ConnectionDoctorReport | null>(null);
  const [copied, setCopied] = useState(false);
  const [launching, setLaunching] = useState(false);


  useEffect(() => {
    let cancelled = false;
    invoke<ConnectionDoctorReport>("run_connection_doctor", { profileId })
      .then((res) => {
        if (!cancelled) setReport(res);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [profileId]);


  // 后台每 2.5s 温和探活一次：用户在终端一敲完 hermes gateway，卡片自动消失直入对话！
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (!document.hidden && !checkingHealth) {
        onRetryHealth();
      }
    }, 2500);
    return () => window.clearInterval(timer);
  }, [checkingHealth, onRetryHealth]);


  const cmd =
    report?.recommendedCommand ||
    (report?.localCliFound
      ? "hermes gateway"
      : "curl -fsSL https://hermesagent.com/install.sh | bash");


  const copyCommand = async () => {
    await navigator.clipboard.writeText(cmd);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };


  const launchInTerminal = async () => {
    setLaunching(true);
    try {
      await invoke("launch_local_gateway_in_terminal");
      onNotify("已唤起系统终端启动 Hermes 网关，就绪后将自动连接");
    } catch (err) {
      onNotify(String(err));
    } finally {
      setLaunching(false);
    }
  };


  return (
    <div
      data-onboarding-card="true"
      className="w-full max-w-xl mx-auto px-6 mb-4 select-none"
    >
      <div className="rounded-2xl border border-black/[0.08] dark:border-white/[0.11] bg-white/95 dark:bg-zinc-900/95 backdrop-blur-xl shadow-sm p-4 text-xs space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              {report?.headline || "连接你的 Hermes Agent 引擎"}
            </div>
            <p className="mt-0.5 text-zinc-500 dark:text-zinc-400 leading-relaxed">
              {report?.remedy ||
                "Dermes 是纯净的 macOS 原生驾驶舱。本机启动共享网关即可免配 API Key 直连。"}
            </p>
          </div>
          <button
            type="button"
            onClick={onDismiss}
            className="text-[11px] text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-200 shrink-0"
          >
            稍后配置
          </button>
        </div>


        {/* 推荐终端命令框 */}
        {(!report || report.isLocalProfile) && !report?.hasPlaceholderKey && (
          <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-zinc-950 text-zinc-100 font-mono text-[11.5px]">
            <span className="truncate selectable-text">$ {cmd}</span>
            <button
              type="button"
              onClick={() => void copyCommand()}
              className="inline-flex items-center gap-1 text-zinc-400 hover:text-white shrink-0"
            >
              {copied ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                  <span className="text-emerald-400">已复制</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  <span>复制</span>
                </>
              )}
            </button>
          </div>
        )}


        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
          <div className="flex flex-wrap items-center gap-2">
            {report?.isLocalProfile && report.localCliFound && (
              <button
                type="button"
                disabled={launching}
                onClick={() => void launchInTerminal()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900 font-medium hover:opacity-90 disabled:opacity-40"
              >
                <Terminal className="w-3.5 h-3.5" />
                <span>在终端中打开并启动网关</span>
              </button>
            )}


            <button
              type="button"
              onClick={onOpenNodeSettings}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-black/[0.05] dark:bg-white/[0.08] text-zinc-700 dark:text-zinc-200 hover:bg-black/[0.08] dark:hover:bg-white/[0.12]"
            >
              <Server className="w-3.5 h-3.5" />
              <span>
                {report?.hasPlaceholderKey
                  ? "填写 API Key 或切换连接方式"
                  : "连接远程 SSH / HTTP 服务器"}
              </span>
              <ArrowRight className="w-3 h-3 opacity-60" />
            </button>
          </div>


          <span className="inline-flex items-center gap-1 text-[11px] text-zinc-400">
            <RefreshCw
              className={`w-3 h-3 ${checkingHealth ? "animate-spin" : ""}`}
            />
            <span>等待就绪中</span>
          </span>
        </div>
      </div>
    </div>
  );
};
第三部分：Rust 后端四步体检、透明终端唤醒与 ~/.ssh/config 别名解析模块
3.1 新建 src-tauri/src/onboarding.rs（完整可编译源码）
//! 零门槛首启辅助：四步只读连接体检、前台透明唤起系统终端运行本机网关、只读解析 ~/.ssh/config 安全主机别名。
use serde::Serialize;
use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;
use tauri::State;


use crate::config::ProfileConfig;
use crate::{active_profile, bots, transport::TransportRouter, AppState};


const MAX_SSH_CONFIG_BYTES: u64 = 64 * 1024;
const MAX_SSH_HOSTS: usize = 80;


#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DoctorStep {
    pub id: &'static str,
    pub label: &'static str,
    pub status: &'static str, // "pass" | "warn" | "fail" | "skipped"
    pub detail: String,
}


#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionDoctorReport {
    pub local_cli_found: bool,
    pub has_placeholder_key: bool,
    pub is_local_profile: bool,
    pub multiplex_missing: bool,
    pub headline: String,
    pub remedy: String,
    pub recommended_command: Option<String>,
    pub steps: Vec<DoctorStep>,
}


fn is_safe_host_alias(token: &str) -> bool {
    !token.is_empty()
        && token.len() <= 64
        && !token.starts_with('-')
        && !token.contains(['*', '?', '!'])
        && token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
}


/// 只读提取 `~/.ssh/config`（及同目录非软链直接 Include 文件）中的纯 Host 别名，绝不读取密钥或 IP。
pub fn parse_ssh_host_aliases_in(ssh_dir: &Path) -> Vec<String> {
    let main_cfg = ssh_dir.join("config");
    let Ok(canon_dir) = fs::canonicalize(ssh_dir) else {
        return Vec::new();
    };
    let mut files = vec![main_cfg];
    let mut aliases = BTreeSet::new();
    let mut idx = 0usize;


    while idx < files.len() && files.len() <= 16 {
        let path = files[idx].clone();
        idx += 1;
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() || !meta.is_file() || meta.len() > MAX_SSH_CONFIG_BYTES {
            continue;
        }
        let Ok(canon_file) = fs::canonicalize(&path) else {
            continue;
        };
        if !canon_file.starts_with(&canon_dir) {
            continue;
        }
        let Ok(raw) = fs::read_to_string(&canon_file) else {
            continue;
        };


        for raw_line in raw.lines() {
            let line = raw_line.split('#').next().unwrap_or("").trim();
            if line.is_empty() {
                continue;
            }
            let mut parts = line.split_whitespace();
            let Some(keyword) = parts.next() else {
                continue;
            };
            if keyword.eq_ignore_ascii_case("Host") {
                for tok in parts {
                    if is_safe_host_alias(tok) && !tok.eq_ignore_ascii_case("localhost") {
                        aliases.insert(tok.to_owned());
                        if aliases.len() >= MAX_SSH_HOSTS {
                            return aliases.into_iter().collect();
                        }
                    }
                }
            } else if keyword.eq_ignore_ascii_case("Include") && files.len() < 16 {
                for pattern in parts {
                    if !pattern.contains(['*', '?', '/']) && !pattern.contains("..") {
                        files.push(canon_dir.join(pattern));
                    }
                }
            }
        }
    }
    aliases.into_iter().collect()
}


#[tauri::command]
pub(crate) fn list_ssh_config_hosts() -> Vec<String> {
    let Some(home) = dirs::home_dir() else {
        return Vec::new();
    };
    parse_ssh_host_aliases_in(&home.join(".ssh"))
}


/// 铁律 O4：零外部参数注入！仅在本机直连节点且检测到 hermes CLI 时，前台透明唤起 macOS Terminal 执行固定常量命令。
#[tauri::command]
pub(crate) async fn launch_local_gateway_in_terminal(
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    let profile = active_profile(&state).await?;
    if !bots::is_direct_local_profile(&profile) {
        return Err("当前活跃节点不是本机直连节点，请在设置中检查连接目标".into());
    }
    if bots::resolve_hermes_cli().is_none() {
        return Err("未在本机检测到 hermes 命令，请先完成 Hermes Agent 安装".into());
    }


    #[cfg(target_os = "macos")]
    {
        const APPLESCRIPT: &str = r#"tell application "Terminal"
    activate
    do script "export PATH=\"$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH\"; hermes gateway"
end tell"#;


        let status = tokio::time::timeout(
            Duration::from_secs(5),
            tokio::process::Command::new("/usr/bin/osascript")
                .arg("-e")
                .arg(APPLESCRIPT)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status(),
        )
        .await
        .map_err(|_| "唤起系统终端超时，请手动打开终端运行 hermes gateway".to_string())?
        .map_err(|_| "无法启动 macOS Terminal 应用".to_string())?;


        if !status.success() {
            return Err("系统拒绝自动化控制终端，请手动打开终端粘贴运行 hermes gateway".into());
        }
        Ok(())
    }


    #[cfg(not(target_os = "macos"))]
    {
        Err("仅 macOS 支持一键唤起 Terminal.app，请手动在终端运行 hermes gateway".into())
    }
}


/// 四步只读连接体检：网络连通 -> 引擎识别 -> 鉴权/票据 -> 模型目录与多路复用
#[tauri::command]
pub(crate) async fn run_connection_doctor(
    state: State<'_, Arc<AppState>>,
    profile_id: Option<String>,
) -> Result<ConnectionDoctorReport, String> {
    let profile: ProfileConfig = active_profile(&state).await?;
    if profile_id.as_deref().is_some_and(|id| id != profile.id) {
        return Err("节点已切换，请重新运行体检".into());
    }


    let is_local = bots::is_direct_local_profile(&profile);
    let local_cli_found = is_local && bots::resolve_hermes_cli().is_some();
    let has_placeholder_key = profile.api_key.trim() == "change-me-local-dev";
    let multiplex_missing =
        is_local && !bots::check_local_multiplex_in(&bots::hermes_home_dir());


    let health = TransportRouter(&state).health(&profile).await;
    let redact = |s: String| profile.redact(&s);


    if health.ok {
        let engine_label = match health.active_transport {
            Some(crate::transport::ResolvedEngine::Gateway) => {
                "原生共享网关 (Native Gateway /api/ws)"
            }
            _ => "HTTP API Server",
        };
        let catalog_count = TransportRouter(&state)
            .backend(&profile, None)
            .await
            .ok()
            .and_then(|b| futures_util::FutureExt::now_or_never(b.catalog(false)))
            .and_then(Result::ok)
            .map(|c| c.models.len());


        let fourth_status = if multiplex_missing { "warn" } else { "pass" };
        let fourth_detail = match (catalog_count, multiplex_missing) {
            (Some(n), true) => format!("模型目录正常 ({n} 项) · 尚未开启多分身路由 (multiplex)"),
            (Some(n), false) => format!("模型目录就绪 ({n} 项)"),
            (None, true) => "连接正常 · 建议开启多分身路由 (multiplex)".into(),
            (None, false) => "连接就绪".into(),
        };


        return Ok(ConnectionDoctorReport {
            local_cli_found,
            has_placeholder_key,
            is_local_profile: is_local,
            multiplex_missing,
            headline: "Hermes 连接健康".into(),
            remedy: "所有核心链路均已就绪，可以开始对话。".into(),
            recommended_command: None,
            steps: vec![
                DoctorStep {
                    id: "reachability",
                    label: "网络与隧道连通",
                    status: "pass",
                    detail: format!(
                        "已连通 {}",
                        health
                            .latency_ms
                            .map(|ms| format!("({ms}ms)"))
                            .unwrap_or_default()
                    ),
                },
                DoctorStep {
                    id: "engine",
                    label: "引擎协议识别",
                    status: "pass",
                    detail: engine_label.into(),
                },
                DoctorStep {
                    id: "auth",
                    label: "身份与凭据核验",
                    status: "pass",
                    detail: "鉴权通过".into(),
                },
                DoctorStep {
                    id: "catalog",
                    label: "模型与分身路由",
                    status: fourth_status,
                    detail: fourth_detail,
                },
            ],
        });
    }


    let err_msg = redact(
        health
            .error
            .unwrap_or_else(|| "无法建立到 Hermes 节点的连接".into()),
    );
    let auth_failed = err_msg.contains("401")
        || err_msg.contains("403")
        || err_msg.contains("密钥")
        || err_msg.contains("拒绝授权");


    let (headline, remedy, recommended_command, steps) = if is_local && !local_cli_found && !auth_failed {
        (
            "未在本机检测到 Hermes Agent".to_string(),
            "请先在本机安装并启动 Hermes Agent，或在设置中连接已有的远程服务器。".to_string(),
            Some("curl -fsSL https://hermesagent.com/install.sh | bash".to_string()),
            vec![
                DoctorStep { id: "reachability", label: "网络与隧道连通", status: "fail", detail: "本机回环端口未监听".into() },
                DoctorStep { id: "engine", label: "引擎协议识别", status: "fail", detail: "未找到本机 hermes 可执行文件".into() },
                DoctorStep { id: "auth", label: "身份与凭据核验", status: "skipped", detail: "等待引擎安装".into() },
                DoctorStep { id: "catalog", label: "模型与分身路由", status: "skipped", detail: "等待连接就绪".into() },
            ],
        )
    } else if is_local && local_cli_found && !auth_failed {
        (
            "本机 Hermes 共享网关尚未启动".to_string(),
            "已检测到本机 Hermes CLI。启动共享网关即可免填 API Key 直连，并支持文件检查点回滚与子代理控制。".to_string(),
            Some("hermes gateway".to_string()),
            vec![
                DoctorStep { id: "reachability", label: "网络与隧道连通", status: "warn", detail: "已找到本机 Hermes CLI".into() },
                DoctorStep { id: "engine", label: "引擎协议识别", status: "fail", detail: "共享网关与本地 API 均未运行".into() },
                DoctorStep { id: "auth", label: "身份与凭据核验", status: "skipped", detail: "网关启动后自动签发免密票据".into() },
                DoctorStep { id: "catalog", label: "模型与分身路由", status: "skipped", detail: "等待网关启动".into() },
            ],
        )
    } else if auth_failed {
        (
            "连接已达服务端，但凭据验证未通过".to_string(),
            if has_placeholder_key {
                "当前节点仍使用初始占位密钥，请在设置中填入真实 API_SERVER_KEY，或将传输方式切换为原生网关 (gateway)。".to_string()
            } else {
                err_msg.clone()
            },
            None,
            vec![
                DoctorStep { id: "reachability", label: "网络与隧道连通", status: "pass", detail: "端口可达".into() },
                DoctorStep { id: "engine", label: "引擎协议识别", status: "pass", detail: "已响应连接握手".into() },
                DoctorStep { id: "auth", label: "身份与凭据核验", status: "fail", detail: err_msg },
                DoctorStep { id: "catalog", label: "模型与分身路由", status: "skipped", detail: "等待鉴权通过".into() },
            ],
        )
    } else {
        (
            "无法连接到目标 Hermes 节点".to_string(),
            if profile.ssh_tunnel.as_deref().is_some_and(|s| !s.trim().is_empty()) {
                format!("{err_msg}（请确认 SSH 公钥免密登录正常且远端已运行 hermes gateway）")
            } else {
                err_msg.clone()
            },
            None,
            vec![
                DoctorStep { id: "reachability", label: "网络与隧道连通", status: "fail", detail: err_msg },
                DoctorStep { id: "engine", label: "引擎协议识别", status: "skipped", detail: "等待网络连通".into() },
                DoctorStep { id: "auth", label: "身份与凭据核验", status: "skipped", detail: "等待网络连通".into() },
                DoctorStep { id: "catalog", label: "模型与分身路由", status: "skipped", detail: "等待网络连通".into() },
            ],
        )
    };


    Ok(ConnectionDoctorReport {
        local_cli_found,
        has_placeholder_key,
        is_local_profile: is_local,
        multiplex_missing,
        headline,
        remedy,
        recommended_command,
        steps,
    })
}
第四部分：串行里程碑与 12 项验收标准（AC-O01 ～ AC-O12）
4.1 里程碑切分（M29 ～ M31）
      * Milestone 29（首启自愈向导卡 + 四步连接体检 + ~/.ssh/config 别名直连）：
      * 落地 src-tauri/src/onboarding.rs（注册 run_connection_doctor、launch_local_gateway_in_terminal、list_ssh_config_hosts）与前端 OnboardingSetupCard.tsx；
      * 在 SettingsModal -> 节点与高级 集成 [🩺 测试连接] 四步可视化体检列表、协议白话文下拉框、本机一键开启 multiplex 闭环按钮以及 ~/.ssh/config Host 别名快捷填入芯片。
      * Milestone 30（句首 / 实时斜杠探索浮层 + 首会话退隐微提示 + ⌘/ 快捷键地图）：
      * 落地 src/lib/slashCatalog.ts 与 src/components/SlashPopover.tsx 并接入 <Composer>（严格遵循铁律 O3，确保所有既有 fill("/...") + Enter 浏览器测试零改动通过）；
      * 落地首会话纯文本退隐式微提示、⌘/（及菜单 Window -> 快捷键速查）唤起的 ShortcutSheetModal.tsx，以及本机可写态下 MemoryTab / RoutinesTab 空状态一键预填模板。
      * Milestone 31（三速渐进式 README 漏斗重构与全套新人上手回归测试）：
      * 按 「15 秒看懂定位 -> 60 秒双轨极速跑通（Homebrew / 图形化 DMG 芯片对照） -> 5 分钟高频工作流导览 -> 折叠极客参考手册」 结构重构 README.zh-CN.md、README.md（及 README.ja.md），新增 tests/onboarding_browser.py 并推进版本号至 0.9.5。
4.2 验收标准清单（AC-O01 ～ AC-O12）
      1. AC-O01（连接健康态首屏 0 按钮与单一 main textarea 恒定）：当 health.ok === true 时，workspace_browser.py 的 landing 用例（nav,main header button:visible 计数为 0、main h1 为 "Hermes"）原样通过；当 health.ok === false 展示 OnboardingSetupCard 时，document.querySelectorAll("main textarea").length 依然恒等于 1。
      2. AC-O02（首启向导卡自动融化自愈）：模拟首次启动 check_health 返回 { ok: false }，主舞台展示 OnboardingSetupCard；随后将模拟 health.ok 切为 true，2.5 秒内向导卡自动消失、无缝露出纯净聊天首屏。
      3. AC-O03（透明唤起终端零参数注入）：launch_local_gateway_in_terminal IPC 签名不含任何字符串命令参数；当活跃节点为远端节点或带 ssh_tunnel 时调用该命令直接报错拒绝。
      4. AC-O04（~/.ssh/config 别名解析安全脱敏）：在临时 .ssh/config 中写入含 * 通配符、IdentityFile ~/.ssh/id_ed25519、HostName 10.0.0.8、User root 与两个合法别名 dev-box、gpu-node 的配置，断言 list_ssh_config_hosts 精确只返回 ["dev-box", "gpu-node"]，零私钥路径或 IP 泄露；点击芯片自动填入 transport = "gateway" 与 ssh dev-box。
      5. AC-O05（四步连接体检精准归因）：在模拟单测与浏览器测试中分别验证 未装 CLI、已装 CLI 未起网关、占位密钥 401 与 健康但未开 multiplex 四种状态下，run_connection_doctor 返回的四步状态灯与一键修复动作 100% 准确。
      6. AC-O06（句首 / 实时菜单弹出与路径防误触）：在空白输入框敲 / 立即弹出分类 SlashPopover，敲 /ro 过滤高亮 /rollback；敲 /usr/bin（含第二个 /）或 看看 /etc/hosts（不在句首）时 SlashPopover 绝不弹出。
      7. AC-O07（既有斜杠命令 Enter 行为 100% 零回归）：直接 fill("/memory")、fill("/roundtable")、fill("/new")、fill("/compact")、fill("/cwd /tmp/repo") 后立即按 Enter，全部原样执行，现有 10+ 套 Playwright 脚本无需修改任何一行即可全绿。
      8. AC-O08（带参指令补全与能力裁剪提示）：在 SlashPopover 点击 /cwd <路径> 或输入 /cw 按 Tab / Enter 时，输入框自动补全为 "/cwd " 并保持光标聚焦；纯 HTTP API 模式下 /rollback 行显示 需启用原生 Gateway 诚实标签。
      9. AC-O09（首会话微提示发完首轮永久退隐）：本地无会话且未完成过对话时，输入框下方可见单行微字提示；完成首轮发言后（以及刷新重开后）该提示自动隐藏不再出现。
      10. AC-O10（⌘/ 快捷键地图与分层 Esc）：按 ⌘/ 打开三列快捷键与隐藏技巧速查层；流式生成期间按第一次 Esc 仅关闭速查层或 SlashPopover，cancel_stream 调用次数为 0。
      11. AC-O11（本机档案台空状态一键预填模板且远端只读零污染）：本机模式下打开空的 RoutinesTab 或空 USER.md 可一键填入示例模板草稿（不自动提交保存）；远端节点模式下不渲染模板按钮且 textarea 计数仍为 0（components.test.mjs L444 与 L509 100% 通过）。
      12. AC-O12（三速 README 结构与全量 CI 门禁通过）：README.md 与 README.zh-CN.md 完成 15s/60s/5min/Geek 四层动线重构且无失效锚点；cargo test、npm test、npx tsc --noEmit && npm run build 与 python3 tests/run_all.py（含 onboarding_browser.py）一次全绿。
第五部分：直接复制给 GPT-6.3 Astra 的实施提示词
将本文档导出保存为仓库内的 docs/24-V095-ONBOARDING-DISCOVERY.md 后，直接复制以下指令发给 gpt-6.3-astra 执行：请完整阅读 docs/24-V095-ONBOARDING-DISCOVERY.md，严格遵守第 0 节的 8 条防越界与防回归铁律（O1 ～ O8），串行执行 Milestone 29 → Milestone 30 → Milestone 31 交付 Dermes v0.9.5 零门槛首启引导与全人群渐进式上手体系：


      1. M29（首启自愈向导卡 + 四步体检 + ~/.ssh/config 别名直连）：新建 src-tauri/src/onboarding.rs（实现只读 run_connection_doctor、零外部参数注入的前台终端唤醒 launch_local_gateway_in_terminal、以及只返回纯 Host 别名的 list_ssh_config_hosts）；落地 OnboardingSetupCard.tsx（仅在无历史且连接失败时于 <Composer> 上方展示，保持 main textarea 永不卸载，后台探活成功后自动融化消失）；在 SettingsModal -> 节点与高级 接入四步连接体检面板、~/.ssh/config 别名一键填入芯片与白话化传输引擎选项；
      2. M30（句首 / 斜杠探索菜单 + 首会话退隐微提示 + ⌘/ 快捷键地图）：落地 src/lib/slashCatalog.ts 与 src/components/SlashPopover.tsx（严守铁律 O3：未按方向键且已输入完整合法命令或裸 / 时按 Enter 直走原 submit()，确保既有全部 Playwright 脚本零回归；点击、按 Tab、方向键选行或输入前缀按 Enter 则执行或补全带参前缀 "/cwd "）；加入首轮对话后自动退隐的纯文本 Stage-0 微提示、⌘/ 全局快捷键与隐藏手势地图 ShortcutSheetModal.tsx，以及仅在本机可写态下显示的 MemoryTab / RoutinesTab 空状态预填模板（保护 SessionRecovery 单按钮与远端 Inspector 零 textarea 断言）；
      3. M31（三速渐进式 README 重构与全量回归）：将 README.md 与 README.zh-CN.md 重构为「15 秒看懂定位 -> 60 秒双轨极速上手（Homebrew 一行安装 + Apple Silicon/Intel DMG 直观指引） -> 5 分钟五大高频工作流 -> 折叠极客参考」漏斗结构，更新版本号至 0.9.5 与 CHANGELOG.md。


补齐 onboarding.rs 单测、slashCatalog.test.mjs 与 tests/onboarding_browser.py（加入 tests/run_all.py），完整跑通 cargo check --all-targets、cargo test、npm test、npx tsc --noEmit && npm run build 与 python3 tests/run_all.py，逐项核验 AC-O01 ～ AC-O12 全部通过后提交汇报。
