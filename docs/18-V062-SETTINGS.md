Dermes 18：v0.6.2 全局偏好设置（外观主题 · 多语言 · 交互与节点配置）详细设计与实施文档（GPT-6.3 Astra 专版）
文档定位与代码基线声明：


1. 本文档（Doc 18）基于已合入全部收口补丁的 Dermes v0.6.1 最新源码基线编写，对应 Milestone 13（目标版本 v0.6.2）。
2. 核心目标：在不破坏 Day-0 首屏零按钮纯净感、不改变主顶栏（TitleBar）与侧栏几何宽度的前提下，归还齿轮图标语义，在侧栏左下角与 macOS 原生 ⌘, 建立符合直觉的全局设置入口，落地 SettingsModal（外观与语言 · 对话与交互 · 节点与高级），并保证现有 Rust 单测、组件单测与全部 10 套 Playwright 浏览器回归脚本 100% 零回归通过。
0. 全局偏好设置八条防越界与防回归铁律（Guardrails P1 ～ P8）
gpt-6.3-astra 在实施本模块时，除遵守前序 Docs 09 ～ 17 的全部安全与架构铁律外，必须严格执行以下 8 条硬约束：


1. 铁律 P1（Day-0 首屏与主顶栏 TitleBar 零新增按钮令）：
   * src/components/TitleBar.tsx 严禁新增任何常驻设置按钮或图标！
   * 必须确保 tests/workspace_browser.py 中的 landing（expect(page.locator("nav,main header button:visible")).to_have_count(0)）以及 geometry / rollback_browser.py / subagents_browser.py（expect(main.locator("header button")).to_have_count(1)）无需修改断言即可 100% 通过。
2. 铁律 P2（齿轮图标语义归位与侧栏左下角单一锚点令）：
   * 将 WorkspaceSidebar.tsx 中 L2 会话列顶栏原有的「智能体档案台 (⌘I)」按钮图标从 <Settings size={15}/> 更换为 <SlidersHorizontal size={15}/>（保留其 title="智能体档案台 (⌘I)" 与 onInspector 行为不变），彻底解除"点齿轮却进 Bot 人设面板"的语义混淆。
   * 将归位后的 <Settings size={15}/>（偏好设置 ⌘,） 放置在 WorkspaceSidebar 的左下角底栏：
      * 多智能体双栏态（spaces > 0）：置于 L1 Spaces（<nav data-level="spaces">）底部工具行——本机直连存在 onCreateBot 时，左侧为 [+ 新建分身]、右侧并排 [⚙]（在 52px compact 窄轨下垂直居中叠放 [+] 与 [⚙]）；远端节点无 onCreateBot 时，渲染整行 [⚙ 设置]。
      * 单智能体单栏态（spaces === 0）或窄屏单栏处于 threads 页（narrow && pane === "threads"）：置于 L2 Threads（<nav data-level="threads">）底栏左侧，与右侧原有的 ↻ 刷新会话 按钮同行左右对称（flex items-center justify-between）。
      * 严禁新增 <nav> 标签（保护 src/lib/components.test.mjs 中的 html.split("</nav>") 双栏结构测试）；在左边缘悬停浮动抽屉态（mode === "floating"）点击 [⚙] 时，立即打开 SettingsModal 并自动收起浮动抽屉（setSidebarPeekOpen(false)）。
3. 铁律 P3（Tailwind v4 + .sidebar-resizer + macOS window-vibrancy 三位一体零白闪主题联动令）：
   * src/index.css 必须声明 @custom-variant dark (&:where(.dark, .dark *));，并将 v0.6.1 新增的 @media (prefers-color-scheme: dark) { .sidebar-resizer::after { background: white; } } 替换为 .dark .sidebar-resizer::after { background: white; }！
   * index.html 的 <head> 中必须内联同步初始化脚本，在首帧渲染前读取 localStorage.getItem("dermes_ui_prefs_v1") 并设置 <html> 的 .dark 类与 style.colorScheme，彻底消除深色模式冷启动白屏闪烁（FOUC）。
   * 当 theme === "system"（默认值）时，前端必须实时监听 window.matchMedia("(prefers-color-scheme: dark)") 的 change 事件并同步切换 <html> 的 .dark 类——既保证用户手动选 浅色 / 深色 时强制覆盖系统外观，又保证 tests/workspace_browser.py（含 v0.6.1 新增的 dividers 用例）调用 page.emulate_media(color_scheme="dark" | "light") 时毫秒级同步变色通过！
   * 同时通过 Rust 命令 sync_native_preferences 在后端调用 WebviewWindow::set_theme(Some(Theme::Light | Theme::Dark) | None)，驱动 macOS 原生 NSVisualEffectView 毛玻璃基底同步切换深浅色（不在 capabilities/default.json 暴露多余前端窗口写权限）。
|---|4. 铁律 P4（零第三方依赖强类型 i18n 与现有测试 100% 兼容令）：
   * 严禁引入 i18next、react-intl 等外部依赖；新建 src/lib/i18n.ts 使用 TypeScript 编译期强类型字典支持 跟随系统 (system) | 简体中文 (zh-CN) | English (en) | 日本語 (ja)。
   * 自动化测试防回归规则：当 language === "system" 时，优先采用 Rust get_bootstrap_state 返回的操作系统原生语言（systemLocale）；在无 Tauri 后端的纯前端 SSR 单测（npm test）或 Playwright 模拟 IPC 环境（navigator.webdriver === true 且 systemLocale 未提供）中，"system" 默认回退至 "zh-CN"，确保现有全部中文断言测试零改动全绿！
   * 严禁污染模型提示词：界面语言只控制客户端 UI 文本与本地提示，严禁改动发往 Hermes 后端的任何提示词、斜杠命令或协议载荷。
   4. 铁律 P5（阅读字号局部作用域隔离令）：
   * 阅读字号三档 紧凑 (compact) | 标准 (default) | 舒适 (comfortable) 只能通过根级 CSS 变量缩放**消息阅读区（MessageItem、MarkdownRenderer）与输入框（Composer textarea）**的正文与代码块字号；侧栏、顶栏、胶囊与模态框壳体必须维持原有字号与像素宽度，严禁破坏任何布局几何不变量。
   5. 铁律 P6（节点凭据与 SSH 命令单向只写零回显令）：
   * 严格继承 src-tauri/src/config.rs 的安全红线：明文 api_key、bot_keys 以及原始 ssh_tunnel 命令字符串绝不允许通过任何 IPC 接口回传给前端 WebView！
   * 在设置面板 Tab 3 编辑已有节点时，API Key 与 SSH 隧道输入框一律采用单向只写（Write-Only）模式（占位提示"已配置 · 留空保持不变"，提供显式"清除"复选框或重填覆盖）；Rust 保存已有节点时必须完整保留该节点原有的 bot_keys、provider、reasoning_effort、reasoning_models、model 等高级字段，且当 active_streams 非空（有回答正在生成）时拒绝修改或删除当前活跃节点。
   6. 铁律 P7（macOS 原生菜单 ⌘, 归位与 CommandPalette 搜索别名兼容令）：
   * 在 macOS 顶部系统菜单第 0 项（Dermes 应用菜单）注入原生 偏好设置… / Settings… (Cmd+,)，并将全局 ⌘, 绑定至打开 SettingsModal；原有的"外部编辑器打开 config.toml"绑定至 ⌘⇧,。
   * 在 CommandPalette.tsx 中新增 id: "open-settings"（偏好设置（主题 · 语言 · 交互 · 节点）...，提示 ⌘,），同时保留原有 id: "open-config"（编辑 config.toml 节点与密钥配置，提示更新为 ⌘⇧,，且其 commandAliases 继续保留 "settings preferences ... 设置 偏好设置"），确保 tests/model_switch_browser.py 第 48 行搜索 "settings" / "设置" 时既能把 "偏好设置..." 排在首位，又能匹配到唯一的 "编辑 config.toml" 条目！
   7. 铁律 P8（单一浮层互斥与分层 Esc 退出令）：
   * settingsOpen 必须接入 App.tsx 的 overlaysRef 全局键盘互斥链；当 Tab 3 处于"新增/编辑节点表单"或"二次确认删除节点"时，按第一次 Esc 仅退回节点列表态，按第二次 Esc 才关闭 SettingsModal，绝不穿透触发 cancel_stream。
第一部分：配置分层秩序与交互视觉设计
1.1 Dermes 三层配置正交边界（杜绝功能重叠）
配置层级
	唤出入口与快捷键
	图标语义
	持久化位置
	管辖范围
	L1 会话瞬态层
	⌘M / /m / /e / /cwd
	⚡ 算力胶囊
	会话/草稿内存与会话记录
	当前单条对话的临时渠道、模型、思考强度与工作目录覆盖
	L2 智能体资产层
	⌘I / L2 顶栏 [🎚] / /soul /skills /memory /jobs
	SlidersHorizontal（调音滑块）
	~/.hermes/（各分身独立家目录）
	某个智能体（Hermes 或 @bot）的人设默认算力、技能库、长期记忆与例行任务
	L3 客户端全局层
	⌘, / 侧栏左下角 [⚙] / 系统菜单 Dermes -> 设置… / /settings
	Settings（齿轮归位）
	UI 偏好存 localStorage (dermes_ui_prefs_v1)；节点存 ~/.config/dermes/config.toml (0600)
	Dermes 桌面端本身的外观主题、界面语言、阅读字号、发送快捷键、轨迹展开偏好与物理连接节点
	1.2 侧栏左下角设置按钮的四态精确落位
主舞台顶栏 TitleBar 与 <Composer> 维持 0 改动；设置按钮安静锚定在 WorkspaceSidebar 左下角：


1. 多智能体展开态 (宽 >= 960px, L1=152px)     2. 中屏窄轨态 (760..959px, L1=52px)     3. 单智能体单栏态 (仅 L2=224px)
╭───────────────────┬───────────────────╮    ╭────────┬─────────────────────╮       ╭──────────────────────────╮
│  🔴 🟡 🟢    [◧]  │ 代码实现  [🎚] [+]│    │        │ [◧] 代码实现 [🎚][+]│       │  🔴 🟡 🟢        [🎚] [+]│
├───────────────────┼───────────────────┤    ├────────┼─────────────────────┤       ├──────────────────────────┤
│ ● Hermes       ⌘1 │ 📌 主对话·Bot Chat│    │   H    │ 📌 主对话·Bot Chat  │       │   修复 Tauri 拖拽事件    │
│ ───────────────── │   修复拖拽事件    │    │ ────── │   修复拖拽事件      │       │   排查 VLAN 丢包     CLI │
│ ● 架构评审     ⌘2 │   排查丢包    CLI │    │   架   │   排查丢包      CLI │       │   异步死锁复盘           │
│ ● 代码实现  ●  ⌘3 │                   │    │   代   │                     │       │                          │
├───────────────────┼───────────────────┤    ├────────┼─────────────────────┤       ├──────────────────────────┤
│ [+ 新建分身]  [⚙] │               [↻] │    │  [+]   │                 [↻] │       │ [⚙ 设置]             [↻] │
╰───────────────────┴───────────────────╯    │  [⚙]   │                     │       ╰──────────────────────────╯
  L1 底栏：左建分身，右置设置齿轮              ╰────────┴─────────────────────╯         L2 底栏：左置设置，右置刷新
1.3 SettingsModal 三栏轻量抽屉规格（点选即生效，零"保存"按钮负担）
采用与 AgentInspectorModal 同源的居中毛玻璃模态卡片（max-w-lg，内容区固定最小高度 min-h-[300px] 防止切 Tab 跳动）：


╭────────────────────────────────────────────────────────────────────────╮
│  偏好设置 (Preferences)                                          [✕]   │
│  外观与语言               对话与交互               节点与高级          │
├────────────────────────────────────────────────────────────────────────┤
│                                                                        │
│  外观模式                                                              │
│  ┌──────────────────┬──────────────────┬──────────────────┐            │
│  │   ● 跟随系统     │     ☀ 浅色       │     ☾ 深色       │            │
│  └──────────────────┴──────────────────┴──────────────────┘            │
│                                                                        │
│  界面语言                                                              │
│  ┌────────────────────────────────────────────────────────┐            │
│  │ 跟随系统 (简体中文)                                  ▾ │            │
│  └────────────────────────────────────────────────────────┘            │
│  支持 简体中文 · English · 日本語（仅切换客户端界面，不影响对话提示词）│
│                                                                        │
│  阅读字号                                                              │
│  ┌──────────────────┬──────────────────┬──────────────────┐            │
│  │    紧凑 13px     │  ● 标准 14.5px   │    舒适 16px     │            │
│  └──────────────────┴──────────────────┴──────────────────┘            │
│  仅缩放对话正文、代码块与输入框字号，保持侧栏与顶栏精密布局            │
│                                                                        │
╰────────────────────────────────────────────────────────────────────────╯
三个 Tab 的完整功能清单：
   1. Tab 1：外观与语言（Appearance & Language）
   * 外观模式（Theme）：system（跟随系统） | light（浅色） | dark（深色）；附快捷斜杠命令 /theme（无参循环切换，或 /theme light | dark | system）。
   * 界面语言（Language）：system（跟随系统） | zh-CN（简体中文） | en（English） | ja（日本語）。
   * 阅读字号（Font Scale）：compact（紧凑 13px / 代码 11.5px） | default（标准 14.5px / 代码 12.5px） | comfortable（舒适 16px / 代码 13.5px）。
   2. Tab 2：对话与交互（Chat & Interaction）
   * 发送快捷键（Send Shortcut）：
   * enter（默认）：Enter 发送，Shift + Enter 换行
   * mod_enter：⌘ + Enter 发送，Enter 换行（适合长段多行 Prompt 编写与语音转文字防误触发送；注意：当 @ 补全浮层 SkillPopover 打开时，Enter 仍照常执行补全选词）。
   * 执行轨迹默认状态（Execution Trace）：
   * collapsed（默认）：默认折叠为单行实时摘要（推荐）
   * expanded：新消息自动展开思考与工具调用详情
   * 核心快捷键速查表（Keyboard Reference）：底部内嵌双列紧凑只读速查卡（⌘K、⌘M、⌘I、⌘B、⌘N / ⌘⇧N、⌘1–9、⌘⇧E、⌘, / ⌘⇧,）。
   3. Tab 3：节点与高级（Nodes & Advanced）
   * 节点列表与一键切换：展示 profiles 列表，当前活跃节点显示实时连接状态徽标（● Gateway · 8ms / ● API · 24ms / ● 未连接），支持一键切换活跃节点、刷新探活、[+ 新增节点] 与 [编辑]。
   * 安全只写节点编辑器（内联展开，遵循铁律 P6）：
   * 字段：节点名称、节点代号 ID（新建可填，编辑锁定）、地址 Base URL、引擎策略 (auto | gateway | api | runs | responses)、API Key（密码框，编辑态留空不改，可勾选"清空密钥"）、SSH 隧道命令（编辑态留空不改，可勾选"移除 SSH 隧道"）。
   * 非活跃节点且总数 >= 2 时支持两步确认删除。
   * 极客直达底栏：
   * [在外部编辑器中打开 config.toml (⌘⇧,)]（编辑 [profiles.bot_keys] 与 reasoning_models 等高级 TOML 字段）；
   * 本机直连节点额外显示 [在 Finder 中打开 ~/.hermes]。
第二部分：前端详细实施规范与核心源码
2.1 首帧零白闪脚本（index.html）与 Tailwind v4 主题/字号样式（src/index.css）
(1) 更新 index.html
在 <head> 内加入同步主题与字号恢复脚本（严格无外部请求、无异常抛出）：


<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Dermes</title>
    <script>
      (function () {
        try {
          var raw = localStorage.getItem("dermes_ui_prefs_v1");
          var prefs = raw ? JSON.parse(raw) : {};
          var theme = prefs.theme === "light" || prefs.theme === "dark" ? prefs.theme : "system";
          var dark = theme === "dark" || (theme === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
          var root = document.documentElement;
          root.classList.toggle("dark", dark);
          root.style.colorScheme = dark ? "dark" : "light";
          if (prefs.fontScale === "compact" || prefs.fontScale === "comfortable") {
            root.dataset.fontScale = prefs.fontScale;
          }
        } catch (_) {}
      })();
    </script>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
(2) 更新 src/index.css
   1. 在 @source "../index.html"; 正下方声明类驱动深色变体：


@custom-variant dark (&:where(.dark, .dark *));

   2. 将 v0.6.1 中的 @media (prefers-color-scheme: dark) { .sidebar-resizer::after { background: white; } } 替换为：


.dark .sidebar-resizer::after {
  background: white;
}

   3. 新增局部阅读字号 CSS 变量与工具类（仅挂载于用户消息气泡、MarkdownRenderer 容器/代码块与 Composer 的 textarea）：


:root {
  --dermes-chat-text: 14.5px;
  --dermes-chat-leading: 1.72;
  --dermes-code-text: 12.5px;
}
:root[data-font-scale="compact"] {
  --dermes-chat-text: 13px;
  --dermes-chat-leading: 1.62;
  --dermes-code-text: 11.5px;
}
:root[data-font-scale="comfortable"] {
  --dermes-chat-text: 16px;
  --dermes-chat-leading: 1.78;
  --dermes-code-text: 13.5px;
}
.chat-prose-scale {
  font-size: var(--dermes-chat-text);
  line-height: var(--dermes-chat-leading);
}
.chat-code-scale {
  font-size: var(--dermes-code-text);
}
2.2 新建偏好状态与原生窗口同步模块：src/lib/preferences.ts（完整可编译源码）
import { invoke } from "@tauri-apps/api/core";


export const UI_PREFS_STORAGE_KEY = "dermes_ui_prefs_v1";


export type ThemePreference = "system" | "light" | "dark";
export type LanguagePreference = "system" | "zh-CN" | "en" | "ja";
export type ResolvedLocale = "zh-CN" | "en" | "ja";
export type FontScalePreference = "compact" | "default" | "comfortable";
export type SendKeyMode = "enter" | "mod_enter";


export interface UiPreferences {
  theme: ThemePreference;
  language: LanguagePreference;
  fontScale: FontScalePreference;
  sendKeyMode: SendKeyMode;
  autoExpandTrace: boolean;
}


export const DEFAULT_UI_PREFERENCES: UiPreferences = {
  theme: "system",
  language: "system",
  fontScale: "default",
  sendKeyMode: "enter",
  autoExpandTrace: false,
};


export function sanitizePreferences(raw: unknown): UiPreferences {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_UI_PREFERENCES };
  const obj = raw as Record<string, unknown>;
  return {
    theme:
      obj.theme === "light" || obj.theme === "dark" || obj.theme === "system"
        ? obj.theme
        : "system",
    language:
      obj.language === "zh-CN" ||
      obj.language === "en" ||
      obj.language === "ja" ||
      obj.language === "system"
        ? obj.language
        : "system",
    fontScale:
      obj.fontScale === "compact" ||
      obj.fontScale === "comfortable" ||
      obj.fontScale === "default"
        ? obj.fontScale
        : "default",
    sendKeyMode: obj.sendKeyMode === "mod_enter" ? "mod_enter" : "enter",
    autoExpandTrace: Boolean(obj.autoExpandTrace),
  };
}


export function loadUiPreferences(
  storage: Pick<Storage, "getItem"> | undefined = typeof localStorage !== "undefined"
    ? localStorage
    : undefined
): UiPreferences {
  if (!storage) return { ...DEFAULT_UI_PREFERENCES };
  try {
    const raw = storage.getItem(UI_PREFS_STORAGE_KEY);
    return raw ? sanitizePreferences(JSON.parse(raw)) : { ...DEFAULT_UI_PREFERENCES };
  } catch {
    return { ...DEFAULT_UI_PREFERENCES };
  }
}


export function saveUiPreferences(
  prefs: UiPreferences,
  storage: Pick<Storage, "setItem"> | undefined = typeof localStorage !== "undefined"
    ? localStorage
    : undefined
): void {
  if (!storage) return;
  try {
    storage.setItem(UI_PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // 忽略隐私模式或配额异常
  }
}


export function resolveIsDark(
  theme: ThemePreference,
  systemPrefersDark: boolean
): boolean {
  if (theme === "dark") return true;
  if (theme === "light") return false;
  return systemPrefersDark;
}


export function cycleThemePreference(current: ThemePreference): ThemePreference {
  if (current === "system") return "dark";
  if (current === "dark") return "light";
  return "system";
}


/**
 * 解析最终界面语言（严守铁律 P4）：
 * - 用户显式选择了 zh-CN / en / ja 时严格遵循；
 * - 选 "system" 时：若后端 get_bootstrap_state 提供了操作系统原生 systemLocale 则按前缀匹配；
 * - 在无后端 systemLocale 且处于 WebDriver 自动化回归环境或 SSR 单测时，固定回退 "zh-CN" 保证既有测试 100% 稳定。
 */
export function resolveUiLocale(
  preference: LanguagePreference,
  systemLocale?: string | null
): ResolvedLocale {
  if (preference !== "system") return preference;
  const candidate =
    systemLocale?.trim() ||
    (typeof navigator !== "undefined" && !navigator.webdriver
      ? navigator.language
      : "");
  const low = candidate.toLowerCase();
  if (!low) return "zh-CN";
  if (low.startsWith("ja")) return "ja";
  if (low.startsWith("en")) return "en";
  if (low.startsWith("zh")) return "zh-CN";
  return "en";
}


/** 同步将外观、语言与阅读字号应用到 DOM 根节点 */
export function applyPreferencesToDom(
  prefs: UiPreferences,
  locale: ResolvedLocale,
  systemPrefersDark: boolean
): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const dark = resolveIsDark(prefs.theme, systemPrefersDark);
  root.classList.toggle("dark", dark);
  root.style.colorScheme = dark ? "dark" : "light";
  root.lang = locale;
  if (prefs.fontScale === "default") {
    delete root.dataset.fontScale;
  } else {
    root.dataset.fontScale = prefs.fontScale;
  }
}


/** 通知 Tauri 原生窗口同步 NSVisualEffectView 毛玻璃明暗与 macOS 顶部系统菜单语言 */
export function syncNativePreferences(
  theme: ThemePreference,
  locale: ResolvedLocale
): void {
  if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return;
  void invoke("sync_native_preferences", {
    theme: theme === "system" ? null : theme,
    locale,
  }).catch(() => {});
}
2.3 新建零依赖强类型多语言字典：src/lib/i18n.ts（核心架构与词条规范）
import React, { createContext, useContext } from "react";
import type { ResolvedLocale } from "./preferences.ts";


/**
 * 以 zh-CN 为基准字典类型，TypeScript 编译期强制要求 en 与 ja 覆盖 100% 相同键集合，漏翻直接报错。
 */
export const ZH_CN = {
  // 全局与侧栏
  "app.settings": "偏好设置",
  "app.settings.short": "设置",
  "app.settings.hint": "偏好设置 (⌘,)",
  "sidebar.toggle": "切换侧栏 (⌘B)",
  "sidebar.collapse": "收起侧栏 (⌘B)",
  "sidebar.backToChat": "返回聊天 (⌘B)",
  "sidebar.backToSessions": "返回会话",
  "sidebar.backToSpaces": "返回身份空间",
  "sidebar.spaces": "身份空间",
  "sidebar.roundtables": "圆桌讨论",
  "sidebar.newBot": "新建分身",
  "sidebar.inspector": "智能体档案台 (⌘I)",
  "sidebar.newChat": "新建对话 (⌘N)",
  "sidebar.newRoundtable": "发起圆桌 (⌘N)",
  "sidebar.botChat": "主对话 · Bot Chat",
  "sidebar.untitled": "新对话",
  "sidebar.empty": "暂无会话",
  "sidebar.refresh": "刷新会话",
  "sidebar.filter.all": "全部",
  "sidebar.filter.auto": "自动任务",
  "sidebar.filter.archived": "归档",
  "sidebar.readOnly": "只读",
  "sidebar.cachedOnly": "仅本地缓存",


  // 输入框与顶栏
  "title.disconnected": "未连接 Hermes · 点击排查",
  "title.switchNode": "切换节点 (⌘K)",
  "composer.placeholder.default": "发消息给 Hermes...",
  "composer.placeholder.bot": "发消息给 {name}...",
  "composer.placeholder.steer": "正在生成 · 输入补充指令回车即可插话...",
  "composer.placeholder.readOnly": "当前会话为只读历史记录",
  "composer.send.hint.enter": "发送 (Enter)",
  "composer.send.hint.modEnter": "发送 (⌘↵)",
  "composer.stop": "停止生成 (Esc)",


  // 设置面板：顶栏与三个 Tab
  "settings.title": "偏好设置",
  "settings.tab.appearance": "外观与语言",
  "settings.tab.interaction": "对话与交互",
  "settings.tab.nodes": "节点与高级",


  // 设置 Tab 1：外观与语言
  "settings.theme.label": "外观模式",
  "settings.theme.system": "跟随系统",
  "settings.theme.light": "浅色",
  "settings.theme.dark": "深色",
  "settings.lang.label": "界面语言",
  "settings.lang.system": "跟随系统",
  "settings.lang.desc": "仅切换客户端界面文案，绝不改动发往 Hermes 的对话提示词。",
  "settings.font.label": "阅读字号",
  "settings.font.compact": "紧凑 13px",
  "settings.font.default": "标准 14.5px",
  "settings.font.comfortable": "舒适 16px",
  "settings.font.desc": "仅缩放对话正文、代码块与输入框字号，保持侧栏与顶栏布局恒定。",


  // 设置 Tab 2：对话与交互
  "settings.sendKey.label": "发送消息快捷键",
  "settings.sendKey.enter": "Enter 发送（Shift + Enter 换行）",
  "settings.sendKey.modEnter": "⌘ + Enter 发送（Enter 换行）",
  "settings.sendKey.desc": "编写多行代码提示词或使用语音输入时，推荐 ⌘ + Enter 防止半截误发。",
  "settings.trace.label": "执行轨迹展现",
  "settings.trace.collapsed": "默认折叠为单行进度（推荐）",
  "settings.trace.expanded": "自动展开思考过程与工具详情",
  "settings.shortcuts.title": "全局快捷键速查",


  // 设置 Tab 3：节点与高级
  "settings.nodes.title": "Hermes 连接节点",
  "settings.nodes.add": "新增节点",
  "settings.nodes.edit": "编辑",
  "settings.nodes.delete": "删除",
  "settings.nodes.confirmDelete": "确认删除",
  "settings.nodes.active": "当前使用",
  "settings.nodes.name": "节点名称",
  "settings.nodes.id": "节点代号 (ID)",
  "settings.nodes.baseUrl": "服务地址 (Base URL)",
  "settings.nodes.transport": "传输引擎策略",
  "settings.nodes.apiKey": "API 密钥 (API Key)",
  "settings.nodes.apiKeyKeep": "已配置密钥 · 留空保持不变",
  "settings.nodes.apiKeyEmpty": "未配置（本地 Gateway 模式可留空）",
  "settings.nodes.clearKey": "清空已有密钥",
  "settings.nodes.ssh": "SSH 隧道命令（可选）",
  "settings.nodes.sshKeep": "已配置 SSH 隧道 · 留空保持原命令不变",
  "settings.nodes.clearSsh": "移除已有 SSH 隧道",
  "settings.nodes.save": "保存节点",
  "settings.nodes.cancel": "取消",
  "settings.advanced.openToml": "在编辑器中打开 config.toml (⌘⇧,)",
  "settings.advanced.openHermesHome": "在 Finder 中打开 ~/.hermes",


  // 命令面板核心项
  "palette.openSettings": "偏好设置（主题 · 语言 · 交互 · 节点）...",
  "palette.openConfig": "编辑 config.toml 节点与密钥配置",
} as const;


export type TranslationKey = keyof typeof ZH_CN;
type Dictionary = Record<TranslationKey, string>;


export const EN_US: Dictionary = {
  "app.settings": "Preferences",
  "app.settings.short": "Settings",
  "app.settings.hint": "Preferences (⌘,)",
  "sidebar.toggle": "Toggle Sidebar (⌘B)",
  "sidebar.collapse": "Collapse Sidebar (⌘B)",
  "sidebar.backToChat": "Back to Chat (⌘B)",
  "sidebar.backToSessions": "Back to Conversations",
  "sidebar.backToSpaces": "Back to Spaces",
  "sidebar.spaces": "Spaces",
  "sidebar.roundtables": "Roundtables",
  "sidebar.newBot": "New Agent",
  "sidebar.inspector": "Agent Inspector (⌘I)",
  "sidebar.newChat": "New Chat (⌘N)",
  "sidebar.newRoundtable": "Start Roundtable (⌘N)",
  "sidebar.botChat": "Main · Bot Chat",
  "sidebar.untitled": "New Chat",
  "sidebar.empty": "No conversations yet",
  "sidebar.refresh": "Refresh Conversations",
  "sidebar.filter.all": "All",
  "sidebar.filter.auto": "Automated",
  "sidebar.filter.archived": "Archived",
  "sidebar.readOnly": "Read-only",
  "sidebar.cachedOnly": "Cached locally",


  "title.disconnected": "Hermes Disconnected · Troubleshoot",
  "title.switchNode": "Switch Node (⌘K)",
  "composer.placeholder.default": "Message Hermes...",
  "composer.placeholder.bot": "Message {name}...",
  "composer.placeholder.steer": "Generating · Type to steer in real time...",
  "composer.placeholder.readOnly": "This conversation is read-only history",
  "composer.send.hint.enter": "Send (Enter)",
  "composer.send.hint.modEnter": "Send (⌘↵)",
  "composer.stop": "Stop (Esc)",


  "settings.title": "Preferences",
  "settings.tab.appearance": "Appearance",
  "settings.tab.interaction": "Interaction",
  "settings.tab.nodes": "Nodes & Advanced",


  "settings.theme.label": "Appearance",
  "settings.theme.system": "System",
  "settings.theme.light": "Light",
  "settings.theme.dark": "Dark",
  "settings.lang.label": "Interface Language",
  "settings.lang.system": "Follow System",
  "settings.lang.desc": "Changes client UI text only; prompts sent to Hermes are never altered.",
  "settings.font.label": "Reading Font Size",
  "settings.font.compact": "Compact 13px",
  "settings.font.default": "Default 14.5px",
  "settings.font.comfortable": "Comfortable 16px",
  "settings.font.desc": "Scales chat prose, code blocks, and composer input without shifting sidebar geometry.",


  "settings.sendKey.label": "Send Shortcut",
  "settings.sendKey.enter": "Enter to send (Shift + Enter for newline)",
  "settings.sendKey.modEnter": "⌘ + Enter to send (Enter for newline)",
  "settings.sendKey.desc": "Recommended for multiline prompts and voice dictation to prevent accidental sends.",
  "settings.trace.label": "Execution Trace",
  "settings.trace.collapsed": "Collapsed as single-line status (Recommended)",
  "settings.trace.expanded": "Auto-expand reasoning & tool calls",
  "settings.shortcuts.title": "Keyboard Shortcuts",


  "settings.nodes.title": "Hermes Connection Nodes",
  "settings.nodes.add": "Add Node",
  "settings.nodes.edit": "Edit",
  "settings.nodes.delete": "Delete",
  "settings.nodes.confirmDelete": "Confirm",
  "settings.nodes.active": "Active",
  "settings.nodes.name": "Display Name",
  "settings.nodes.id": "Node ID",
  "settings.nodes.baseUrl": "Base URL",
  "settings.nodes.transport": "Transport Engine",
  "settings.nodes.apiKey": "API Key",
  "settings.nodes.apiKeyKeep": "Configured · Leave blank to keep existing key",
  "settings.nodes.apiKeyEmpty": "Empty (optional for local Gateway)",
  "settings.nodes.clearKey": "Clear existing API key",
  "settings.nodes.ssh": "SSH Tunnel Command (Optional)",
  "settings.nodes.sshKeep": "Configured · Leave blank to keep existing tunnel",
  "settings.nodes.clearSsh": "Remove existing SSH tunnel",
  "settings.nodes.save": "Save Node",
  "settings.nodes.cancel": "Cancel",
  "settings.advanced.openToml": "Edit config.toml in External Editor (⌘⇧,)",
  "settings.advanced.openHermesHome": "Reveal ~/.hermes in Finder",


  "palette.openSettings": "Preferences (Theme · Language · Shortcuts · Nodes)...",
  "palette.openConfig": "Edit config.toml Node & Key Configuration",
};


export const JA_JP: Dictionary = {
  "app.settings": "環境設定",
  "app.settings.short": "設定",
  "app.settings.hint": "環境設定 (⌘,)",
  "sidebar.toggle": "サイドバー切替 (⌘B)",
  "sidebar.collapse": "サイドバーを閉じる (⌘B)",
  "sidebar.backToChat": "チャットに戻る (⌘B)",
  "sidebar.backToSessions": "会話一覧に戻る",
  "sidebar.backToSpaces": "スペース一覧に戻る",
  "sidebar.spaces": "スペース",
  "sidebar.roundtables": "ラウンドテーブル",
  "sidebar.newBot": "新規エージェント",
  "sidebar.inspector": "エージェント管理台 (⌘I)",
  "sidebar.newChat": "新規チャット (⌘N)",
  "sidebar.newRoundtable": "グループ討論を開始 (⌘N)",
  "sidebar.botChat": "メイン対話 · Bot Chat",
  "sidebar.untitled": "新規チャット",
  "sidebar.empty": "会話履歴はありません",
  "sidebar.refresh": "履歴を更新",
  "sidebar.filter.all": "すべて",
  "sidebar.filter.auto": "自動タスク",
  "sidebar.filter.archived": "アーカイブ",
  "sidebar.readOnly": "閲覧専用",
  "sidebar.cachedOnly": "ローカルキャッシュ",


  "title.disconnected": "Hermes 未接続 · 接続を確認",
  "title.switchNode": "ノード切替 (⌘K)",
  "composer.placeholder.default": "Hermes にメッセージを送信...",
  "composer.placeholder.bot": "{name} にメッセージを送信...",
  "composer.placeholder.steer": "生成中 · 追加指示を入力して Enter で割り込み送信...",
  "composer.placeholder.readOnly": "この会話は閲覧専用の履歴です",
  "composer.send.hint.enter": "送信 (Enter)",
  "composer.send.hint.modEnter": "送信 (⌘↵)",
  "composer.stop": "停止 (Esc)",


  "settings.title": "環境設定",
  "settings.tab.appearance": "外観と言語",
  "settings.tab.interaction": "対話と操作",
  "settings.tab.nodes": "ノードと詳細",


  "settings.theme.label": "外観モード",
  "settings.theme.system": "システムに合わせる",
  "settings.theme.light": "ライト",
  "settings.theme.dark": "ダーク",
  "settings.lang.label": "表示言語",
  "settings.lang.system": "システム設定に従う",
  "settings.lang.desc": "アプリの UI 表示のみを切り替えます。Hermes へ送信するプロンプトには影響しません。",
  "settings.font.label": "文字サイズ",
  "settings.font.compact": "コンパクト 13px",
  "settings.font.default": "標準 14.5px",
  "settings.font.comfortable": "ゆったり 16px",
  "settings.font.desc": "会話本文・コード・入力欄の文字サイズのみを調整し、サイドバーの幅は維持します。",


  "settings.sendKey.label": "メッセージ送信キー",
  "settings.sendKey.enter": "Enter で送信（Shift + Enter で改行）",
  "settings.sendKey.modEnter": "⌘ + Enter で送信（Enter で改行）",
  "settings.sendKey.desc": "複数行のコード入力や音声入力時の誤送信防止には ⌘ + Enter が便利です。",
  "settings.trace.label": "実行トレースの表示",
  "settings.trace.collapsed": "1行の進行状況に折りたたむ（推奨）",
  "settings.trace.expanded": "思考プロセスとツール詳細を自動展開",
  "settings.shortcuts.title": "ショートカット一覧",


  "settings.nodes.title": "Hermes 接続ノード",
  "settings.nodes.add": "ノードを追加",
  "settings.nodes.edit": "編集",
  "settings.nodes.delete": "削除",
  "settings.nodes.confirmDelete": "削除を確認",
  "settings.nodes.active": "接続中",
  "settings.nodes.name": "表示名",
  "settings.nodes.id": "ノード ID",
  "settings.nodes.baseUrl": "接続先 URL (Base URL)",
  "settings.nodes.transport": "通信エンジン",
  "settings.nodes.apiKey": "API キー",
  "settings.nodes.apiKeyKeep": "設定済み · 空欄のままなら変更しません",
  "settings.nodes.apiKeyEmpty": "未設定（ローカル Gateway は空欄可）",
  "settings.nodes.clearKey": "既存の API キーを消去",
  "settings.nodes.ssh": "SSH トンネルコマンド（任意）",
  "settings.nodes.sshKeep": "設定済み · 空欄のままなら既存のトンネルを維持",
  "settings.nodes.clearSsh": "既存の SSH トンネルを削除",
  "settings.nodes.save": "保存",
  "settings.nodes.cancel": "キャンセル",
  "settings.advanced.openToml": "外部エディタで config.toml を開く (⌘⇧,)",
  "settings.advanced.openHermesHome": "Finder で ~/.hermes を開く",


  "palette.openSettings": "環境設定（テーマ · 言語 · 操作 · ノード）...",
  "palette.openConfig": "config.toml のノード・APIキー設定を編集",
};


const DICTS: Record<ResolvedLocale, Dictionary> = {
  "zh-CN": ZH_CN,
  en: EN_US,
  ja: JA_JP,
};


export function translate(
  locale: ResolvedLocale,
  key: TranslationKey,
  vars?: Record<string, string | number>
): string {
  let template = DICTS[locale]?.[key] ?? ZH_CN[key];
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      template = template.replace(`{${k}}`, String(v));
    }
  }
  return template;
}


export const I18nContext = createContext<{
  locale: ResolvedLocale;
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string;
}>({
  locale: "zh-CN",
  t: (key, vars) => translate("zh-CN", key, vars),
});


export function useI18n() {
  return useContext(I18nContext);
}

实施扩展要求：实施时可在 ZH_CN / EN_US / JA_JP 中补充 AgentInspectorModal、CommandPalette、ExecutionTrace、ContextBreakdownModal、RollbackSheet 常用表头词条；所有组件的无 Context 默认回退必须指向 ZH_CN，确保 src/lib/components.test.mjs 直接单组件 renderToStaticMarkup 时无需包裹 Provider 也 100% 输出原有中文文案！
2.4 新建三栏偏好设置模态组件：src/components/SettingsModal.tsx（完整可编译源码）
import React, { useState, useEffect, useRef, useLayoutEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Monitor,
  Sun,
  Moon,
  Plus,
  Pencil,
  Trash2,
  RefreshCw,
  ExternalLink,
  FolderOpen,
  X,
  Check,
} from "lucide-react";
import type { BootstrapState, ConnectionStatus, ProfilePublic } from "../types";
import type {
  FontScalePreference,
  LanguagePreference,
  ThemePreference,
  UiPreferences,
} from "../lib/preferences";
import { useI18n } from "../lib/i18n";


export type SettingsTab = "appearance" | "interaction" | "nodes";


interface NodeFormState {
  isNew: boolean;
  id: string;
  name: string;
  baseUrl: string;
  transport: string;
  apiKey: string;
  clearApiKey: boolean;
  hasExistingKey: boolean;
  sshTunnel: string;
  clearSshTunnel: boolean;
  hasExistingSsh: boolean;
}


export interface SettingsModalProps {
  open: boolean;
  initialTab?: SettingsTab;
  onClose: () => void;
  preferences: UiPreferences;
  onUpdatePreferences: (patch: Partial<UiPreferences>) => void;
  profiles: ProfilePublic[];
  activeProfileId: string;
  connection: ConnectionStatus | null;
  checkingHealth: boolean;
  isStreaming: boolean;
  isLocalGateway: boolean;
  onSelectProfile: (profileId: string) => void;
  onRefreshHealth: () => void;
  onProfilesChanged: (next: BootstrapState) => void;
  onOpenConfigInEditor: () => void;
  onNotify: (msg: string) => void;
}


const SHORTCUT_ROWS: [string, string, string, string][] = [
  ["⌘K", "命令面板与全局搜索", "⌘M", "算力透镜（渠道·模型·强度）"],
  ["⌘I", "智能体档案台", "⌘B", "显示 / 隐藏侧栏"],
  ["⌘N", "当前空间新建对话", "⌘⇧N", "默认 Hermes 新建对话"],
  ["⌘1–9", "切换身份空间", "⌘⇧E", "导出当前对话为 Markdown"],
  ["⌘,", "打开偏好设置", "⌘⇧,", "外部编辑器打开 config.toml"],
];


export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  initialTab = "appearance",
  onClose,
  preferences,
  onUpdatePreferences,
  profiles,
  activeProfileId,
  connection,
  checkingHealth,
  isStreaming,
  isLocalGateway,
  onSelectProfile,
  onRefreshHealth,
  onProfilesChanged,
  onOpenConfigInEditor,
  onNotify,
}) => {
  const { t, locale } = useI18n();
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [editingNode, setEditingNode] = useState<NodeFormState | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [savingNode, setSavingNode] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);


  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
    setEditingNode(null);
    setConfirmDeleteId(null);
    setError(null);
  }, [open, initialTab]);


  // 分层 Esc 与焦点捕获（严守铁律 P8）
  useLayoutEffect(() => {
    if (!open) return;
    const prior = document.activeElement;
    dialogRef.current?.focus();


    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (confirmDeleteId) {
          setConfirmDeleteId(null);
        } else if (editingNode) {
          setEditingNode(null);
          setError(null);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      if (prior instanceof HTMLElement && prior.isConnected) prior.focus();
    };
  }, [open, confirmDeleteId, editingNode, onClose]);


  if (!open) return null;


  const startAddNode = () => {
    setError(null);
    setConfirmDeleteId(null);
    setEditingNode({
      isNew: true,
      id: "",
      name: "",
      baseUrl: "http://127.0.0.1:8642",
      transport: "auto",
      apiKey: "",
      clearApiKey: false,
      hasExistingKey: false,
      sshTunnel: "",
      clearSshTunnel: false,
      hasExistingSsh: false,
    });
  };


  const startEditNode = (p: ProfilePublic) => {
    setError(null);
    setConfirmDeleteId(null);
    setEditingNode({
      isNew: false,
      id: p.id,
      name: p.name,
      baseUrl: p.baseUrl,
      transport: p.transportMode || "auto",
      apiKey: "",
      clearApiKey: false,
      hasExistingKey: Boolean(p.hasApiKey),
      sshTunnel: "",
      clearSshTunnel: false,
      hasExistingSsh: Boolean(p.hasSshTunnel),
    });
  };


  const handleSaveNode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingNode) return;
    setSavingNode(true);
    setError(null);
    try {
      const next = await invoke<BootstrapState>("upsert_profile_config", {
        input: {
          isNew: editingNode.isNew,
          id: editingNode.id.trim(),
          name: editingNode.name.trim(),
          baseUrl: editingNode.baseUrl.trim(),
          transport:
            editingNode.transport === "auto" ? null : editingNode.transport,
          apiKey: editingNode.apiKey.trim() || null,
          clearApiKey: editingNode.clearApiKey,
          sshTunnel: editingNode.sshTunnel.trim() || null,
          clearSshTunnel: editingNode.clearSshTunnel,
        },
      });
      onProfilesChanged(next);
      setEditingNode(null);
      onNotify(
        locale === "en"
          ? "Node configuration saved"
          : locale === "ja"
            ? "ノード設定を保存しました"
            : "已保存节点配置"
      );
    } catch (err) {
      setError(String(err));
    } finally {
      setSavingNode(false);
    }
  };


  const handleDeleteNode = async (profileId: string) => {
    if (confirmDeleteId !== profileId) {
      setConfirmDeleteId(profileId);
      return;
    }
    setConfirmDeleteId(null);
    setError(null);
    try {
      const next = await invoke<BootstrapState>("delete_profile_config", {
        profileId,
      });
      onProfilesChanged(next);
    } catch (err) {
      setError(String(err));
    }
  };


  const segBtn = (active: boolean) =>
    `flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-xs font-medium transition-colors ${
      active
        ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900 shadow-sm"
        : "bg-black/[0.04] dark:bg-white/[0.06] text-zinc-600 dark:text-zinc-300 hover:bg-black/[0.07] dark:hover:bg-white/[0.1]"
    }`;


  return (
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 bg-black/25 dark:bg-black/50 backdrop-blur-[2px] grid place-items-center px-4 select-none"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={t("settings.title")}
        tabIndex={-1}
        className="w-full max-w-lg rounded-2xl border border-black/[0.08] dark:border-white/[0.1] bg-white/95 dark:bg-zinc-900/95 backdrop-blur-2xl shadow-2xl text-xs overflow-hidden outline-none flex flex-col"
      >
        {/* 顶栏 */}
        <div className="flex items-center justify-between px-4 pt-3.5 pb-2">
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            {t("settings.title")}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>


        {/* 三枚极简下划线 Tab */}
        <div
          role="tablist"
          className="flex items-center gap-5 px-4 border-b border-black/[0.06] dark:border-white/[0.08]"
        >
          {(
            [
              ["appearance", t("settings.tab.appearance")],
              ["interaction", t("settings.tab.interaction")],
              ["nodes", t("settings.tab.nodes")],
            ] as [SettingsTab, string][]
          ).map(([key, label]) => {
            const active = tab === key;
            return (
              <button
                key={key}
                role="tab"
                type="button"
                aria-selected={active}
                onClick={() => {
                  setTab(key);
                  setError(null);
                }}
                className={`py-2.5 border-b-2 font-medium transition-colors ${
                  active
                    ? "border-zinc-900 dark:border-zinc-100 text-zinc-900 dark:text-zinc-100"
                    : "border-transparent text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200"
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>


        {error && (
          <div
            role="alert"
            className="px-4 py-2 bg-rose-500/10 text-rose-600 dark:text-rose-400 break-words selectable-text"
          >
            {error}
          </div>
        )}


        {/* 主体区：固定最小高度防止切 Tab 跳动 */}
        <div className="p-4 min-h-[310px] max-h-[66vh] overflow-y-auto space-y-4">
          {tab === "appearance" && (
            <>
              {/* 外观模式 */}
              <div className="space-y-1.5">
                <div className="font-medium text-zinc-700 dark:text-zinc-200">
                  {t("settings.theme.label")}
                </div>
                <div className="flex gap-2">
                  {(
                    [
                      ["system", t("settings.theme.system"), <Monitor key="s" className="w-3.5 h-3.5" />],
                      ["light", t("settings.theme.light"), <Sun key="l" className="w-3.5 h-3.5" />],
                      ["dark", t("settings.theme.dark"), <Moon key="d" className="w-3.5 h-3.5" />],
                    ] as [ThemePreference, string, React.ReactNode][]
                  ).map(([val, label, iconEl]) => (
                    <button
                      key={val}
                      type="button"
                      data-theme-option={val}
                      aria-pressed={preferences.theme === val}
                      onClick={() => onUpdatePreferences({ theme: val })}
                      className={segBtn(preferences.theme === val)}
                    >
                      {iconEl}
                      <span>{label}</span>
                    </button>
                  ))}
                </div>
              </div>


              {/* 界面语言 */}
              <div className="space-y-1.5">
                <label
                  htmlFor="dermes-lang-select"
                  className="block font-medium text-zinc-700 dark:text-zinc-200"
                >
                  {t("settings.lang.label")}
                </label>
                <select
                  id="dermes-lang-select"
                  value={preferences.language}
                  onChange={(e) =>
                    onUpdatePreferences({
                      language: e.target.value as LanguagePreference,
                    })
                  }
                  className="w-full px-3 py-2 rounded-xl border border-black/[0.1] dark:border-white/[0.12] bg-white dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 focus:outline-none"
                >
                  <option value="system">{t("settings.lang.system")}</option>
                  <option value="zh-CN">简体中文</option>
                  <option value="en">English</option>
                  <option value="ja">日本語</option>
                </select>
                <p className="text-[11px] text-zinc-400 leading-relaxed">
                  {t("settings.lang.desc")}
                </p>
              </div>


              {/* 阅读字号 */}
              <div className="space-y-1.5">
                <div className="font-medium text-zinc-700 dark:text-zinc-200">
                  {t("settings.font.label")}
                </div>
                <div className="flex gap-2">
                  {(
                    [
                      ["compact", t("settings.font.compact")],
                      ["default", t("settings.font.default")],
                      ["comfortable", t("settings.font.comfortable")],
                    ] as [FontScalePreference, string][]
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      data-font-option={val}
                      aria-pressed={preferences.fontScale === val}
                      onClick={() => onUpdatePreferences({ fontScale: val })}
                      className={segBtn(preferences.fontScale === val)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <p className="text-[11px] text-zinc-400 leading-relaxed">
                  {t("settings.font.desc")}
                </p>
              </div>
            </>
          )}


          {tab === "interaction" && (
            <>
              {/* 发送快捷键 */}
              <div className="space-y-1.5">
                <div className="font-medium text-zinc-700 dark:text-zinc-200">
                  {t("settings.sendKey.label")}
                </div>
                <div className="grid grid-cols-1 gap-1.5">
                  {(
                    [
                      ["enter", t("settings.sendKey.enter")],
                      ["mod_enter", t("settings.sendKey.modEnter")],
                    ] as const
                  ).map(([mode, label]) => {
                    const active = preferences.sendKeyMode === mode;
                    return (
                      <button
                        key={mode}
                        type="button"
                        data-sendkey-option={mode}
                        aria-pressed={active}
                        onClick={() => onUpdatePreferences({ sendKeyMode: mode })}
                        className={`flex items-center justify-between px-3 py-2 rounded-xl border text-left transition-colors ${
                          active
                            ? "border-zinc-900 dark:border-zinc-100 bg-black/[0.03] dark:bg-white/[0.06] font-medium text-zinc-900 dark:text-zinc-100"
                            : "border-black/[0.08] dark:border-white/[0.08] text-zinc-600 dark:text-zinc-300 hover:bg-black/[0.03]"
                        }`}
                      >
                        <span>{label}</span>
                        {active && <Check className="w-3.5 h-3.5 shrink-0" />}
                      </button>
                    );
                  })}
                </div>
                <p className="text-[11px] text-zinc-400 leading-relaxed">
                  {t("settings.sendKey.desc")}
                </p>
              </div>


              {/* 执行轨迹默认展开 */}
              <div className="space-y-1.5">
                <div className="font-medium text-zinc-700 dark:text-zinc-200">
                  {t("settings.trace.label")}
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    aria-pressed={!preferences.autoExpandTrace}
                    onClick={() => onUpdatePreferences({ autoExpandTrace: false })}
                    className={segBtn(!preferences.autoExpandTrace)}
                  >
                    {t("settings.trace.collapsed")}
                  </button>
                  <button
                    type="button"
                    aria-pressed={preferences.autoExpandTrace}
                    onClick={() => onUpdatePreferences({ autoExpandTrace: true })}
                    className={segBtn(preferences.autoExpandTrace)}
                  >
                    {t("settings.trace.expanded")}
                  </button>
                </div>
              </div>


              {/* 核心快捷键双列速查 */}
              <div className="pt-2 border-t border-black/[0.06] dark:border-white/[0.08] space-y-2">
                <div className="font-medium text-zinc-600 dark:text-zinc-300">
                  {t("settings.shortcuts.title")}
                </div>
                <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                  {SHORTCUT_ROWS.map(([k1, d1, k2, d2]) => (
                    <React.Fragment key={k1}>
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate">{d1}</span>
                        <kbd className="font-mono text-[10.5px] px-1.5 py-0.5 rounded bg-black/[0.05] dark:bg-white/[0.08] shrink-0">
                          {k1}
                        </kbd>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate">{d2}</span>
                        <kbd className="font-mono text-[10.5px] px-1.5 py-0.5 rounded bg-black/[0.05] dark:bg-white/[0.08] shrink-0">
                          {k2}
                        </kbd>
                      </div>
                    </React.Fragment>
                  ))}
                </div>
              </div>
            </>
          )}


          {tab === "nodes" && (
            <>
              {editingNode ? (
                <form onSubmit={handleSaveNode} className="space-y-2.5">
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-[11px] text-zinc-500 mb-1">
                        {t("settings.nodes.name")}
                      </label>
                      <input
                        type="text"
                        required
                        value={editingNode.name}
                        onChange={(e) =>
                          setEditingNode({ ...editingNode, name: e.target.value })
                        }
                        placeholder="Local Hermes"
                        className="w-full px-2.5 py-1.5 rounded-lg border border-black/[0.1] dark:border-white/[0.12] bg-white dark:bg-zinc-950 focus:outline-none selectable-text"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-zinc-500 mb-1">
                        {t("settings.nodes.id")}
                      </label>
                      <input
                        type="text"
                        required
                        disabled={!editingNode.isNew}
                        value={editingNode.id}
                        onChange={(e) =>
                          setEditingNode({ ...editingNode, id: e.target.value })
                        }
                        placeholder="local / remote-dev"
                        className="w-full px-2.5 py-1.5 rounded-lg border border-black/[0.1] dark:border-white/[0.12] bg-white dark:bg-zinc-950 font-mono disabled:opacity-55 focus:outline-none selectable-text"
                      />
                    </div>
                  </div>


                  <div className="grid grid-cols-3 gap-2">
                    <div className="col-span-2">
                      <label className="block text-[11px] text-zinc-500 mb-1">
                        {t("settings.nodes.baseUrl")}
                      </label>
                      <input
                        type="text"
                        required
                        value={editingNode.baseUrl}
                        onChange={(e) =>
                          setEditingNode({
                            ...editingNode,
                            baseUrl: e.target.value,
                          })
                        }
                        placeholder="http://127.0.0.1:8642"
                        className="w-full px-2.5 py-1.5 rounded-lg border border-black/[0.1] dark:border-white/[0.12] bg-white dark:bg-zinc-950 font-mono focus:outline-none selectable-text"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-zinc-500 mb-1">
                        {t("settings.nodes.transport")}
                      </label>
                      <select
                        value={editingNode.transport}
                        onChange={(e) =>
                          setEditingNode({
                            ...editingNode,
                            transport: e.target.value,
                          })
                        }
                        className="w-full px-2 py-1.5 rounded-lg border border-black/[0.1] dark:border-white/[0.12] bg-white dark:bg-zinc-950 font-mono focus:outline-none"
                      >
                        <option value="auto">auto</option>
                        <option value="gateway">gateway</option>
                        <option value="api">api</option>
                        <option value="runs">runs</option>
                        <option value="responses">responses</option>
                      </select>
                    </div>
                  </div>


                  {/* 单向只写 API Key（绝不回显旧明文） */}
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="text-[11px] text-zinc-500">
                        {t("settings.nodes.apiKey")}
                      </label>
                      {!editingNode.isNew && editingNode.hasExistingKey && (
                        <label className="inline-flex items-center gap-1 text-[11px] text-zinc-500 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={editingNode.clearApiKey}
                            onChange={(e) =>
                              setEditingNode({
                                ...editingNode,
                                clearApiKey: e.target.checked,
                                apiKey: e.target.checked ? "" : editingNode.apiKey,
                              })
                            }
                          />
                          <span>{t("settings.nodes.clearKey")}</span>
                        </label>
                      )}
                    </div>
                    <input
                      type="password"
                      disabled={editingNode.clearApiKey}
                      value={editingNode.apiKey}
                      onChange={(e) =>
                        setEditingNode({ ...editingNode, apiKey: e.target.value })
                      }
                      placeholder={
                        !editingNode.isNew && editingNode.hasExistingKey
                          ? t("settings.nodes.apiKeyKeep")
                          : t("settings.nodes.apiKeyEmpty")
                      }
                      className="w-full px-2.5 py-1.5 rounded-lg border border-black/[0.1] dark:border-white/[0.12] bg-white dark:bg-zinc-950 font-mono disabled:opacity-50 focus:outline-none selectable-text"
                    />
                  </div>


                  {/* 单向只写 SSH 隧道命令（绝不回显旧参数） */}
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="text-[11px] text-zinc-500">
                        {t("settings.nodes.ssh")}
                      </label>
                      {!editingNode.isNew && editingNode.hasExistingSsh && (
                        <label className="inline-flex items-center gap-1 text-[11px] text-zinc-500 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={editingNode.clearSshTunnel}
                            onChange={(e) =>
                              setEditingNode({
                                ...editingNode,
                                clearSshTunnel: e.target.checked,
                                sshTunnel: e.target.checked
                                  ? ""
                                  : editingNode.sshTunnel,
                              })
                            }
                          />
                          <span>{t("settings.nodes.clearSsh")}</span>
                        </label>
                      )}
                    </div>
                    <input
                      type="text"
                      disabled={editingNode.clearSshTunnel}
                      value={editingNode.sshTunnel}
                      onChange={(e) =>
                        setEditingNode({
                          ...editingNode,
                          sshTunnel: e.target.value,
                        })
                      }
                      placeholder={
                        !editingNode.isNew && editingNode.hasExistingSsh
                          ? t("settings.nodes.sshKeep")
                          : "ssh -N -L 18642:127.0.0.1:8642 user@remote-host"
                      }
                      className="w-full px-2.5 py-1.5 rounded-lg border border-black/[0.1] dark:border-white/[0.12] bg-white dark:bg-zinc-950 font-mono disabled:opacity-50 focus:outline-none selectable-text"
                    />
                  </div>


                  <div className="flex items-center justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingNode(null);
                        setError(null);
                      }}
                      className="px-3 py-1.5 rounded-lg text-zinc-500 hover:bg-black/[0.05] dark:hover:bg-white/[0.07]"
                    >
                      {t("settings.nodes.cancel")}
                    </button>
                    <button
                      type="submit"
                      disabled={savingNode || isStreaming}
                      className="px-3.5 py-1.5 rounded-lg bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900 font-medium disabled:opacity-40"
                    >
                      {t("settings.nodes.save")}
                    </button>
                  </div>
                </form>
              ) : (
                <>
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-zinc-700 dark:text-zinc-200">
                      {t("settings.nodes.title")}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={onRefreshHealth}
                        title="刷新节点健康度"
                        className="p-1.5 rounded-lg text-zinc-500 hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
                      >
                        <RefreshCw
                          className={`w-3.5 h-3.5 ${checkingHealth ? "animate-spin" : ""}`}
                        />
                      </button>
                      <button
                        type="button"
                        disabled={isStreaming}
                        onClick={startAddNode}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900 font-medium disabled:opacity-40"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>{t("settings.nodes.add")}</span>
                      </button>
                    </div>
                  </div>


                  <div className="space-y-1.5">
                    {profiles.map((p) => {
                      const isActive = p.id === activeProfileId;
                      const canDelete = !isActive && profiles.length >= 2 && !isStreaming;
                      const confirming = confirmDeleteId === p.id;
                      return (
                        <div
                          key={p.id}
                          data-profile-row={p.id}
                          className={`flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl border transition-colors ${
                            isActive
                              ? "border-zinc-900/20 dark:border-white/20 bg-black/[0.03] dark:bg-white/[0.05]"
                              : "border-black/[0.06] dark:border-white/[0.07] hover:bg-black/[0.02]"
                          }`}
                        >
                          <button
                            type="button"
                            disabled={isActive || isStreaming}
                            onClick={() => onSelectProfile(p.id)}
                            className="flex-1 min-w-0 text-left disabled:cursor-default"
                          >
                            <div className="flex items-center gap-1.5">
                              <span
                                className={`w-2 h-2 rounded-full shrink-0 ${
                                  !isActive
                                    ? "bg-zinc-300 dark:bg-zinc-600"
                                    : connection?.ok
                                      ? "bg-emerald-500"
                                      : "bg-rose-500"
                                }`}
                              />
                              <span className="font-medium text-zinc-900 dark:text-zinc-100 truncate">
                                {p.name}
                              </span>
                              <span className="font-mono text-[10.5px] text-zinc-400">
                                ({p.id})
                              </span>
                              {p.hasSshTunnel && (
                                <span className="text-[10px] px-1.5 rounded bg-black/[0.05] dark:bg-white/[0.08] font-mono text-zinc-500">
                                  SSH
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] font-mono text-zinc-400 truncate mt-0.5">
                              {p.baseUrl}
                              {isActive && connection?.ok && connection.activeTransport
                                ? ` · ${connection.activeTransport.toUpperCase()}${
                                    connection.latencyMs != null
                                      ? ` (${connection.latencyMs}ms)`
                                      : ""
                                  }`
                                : ""}
                            </div>
                          </button>


                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              disabled={isStreaming}
                              onClick={() => startEditNode(p)}
                              title={t("settings.nodes.edit")}
                              className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-black/[0.05] dark:hover:bg-white/[0.08] disabled:opacity-35"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                            {canDelete && (
                              <button
                                type="button"
                                onClick={() => void handleDeleteNode(p.id)}
                                className={`p-1.5 rounded-lg flex items-center gap-1 transition-colors ${
                                  confirming
                                    ? "bg-rose-500/10 text-rose-600"
                                    : "text-zinc-400 hover:text-rose-500 hover:bg-black/[0.05]"
                                }`}
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                                {confirming && (
                                  <span className="text-[10.5px]">
                                    {t("settings.nodes.confirmDelete")}
                                  </span>
                                )}
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>


                  {/* 底部高级直达动作栏 */}
                  <div className="pt-3 border-t border-black/[0.06] dark:border-white/[0.08] flex flex-wrap items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={onOpenConfigInEditor}
                      className="inline-flex items-center gap-1.5 text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>{t("settings.advanced.openToml")}</span>
                    </button>


                    {isLocalGateway && (
                      <button
                        type="button"
                        onClick={() =>
                          void invoke("reveal_hermes_home_in_finder").catch(
                            (err) => setError(String(err))
                          )
                        }
                        className="inline-flex items-center gap-1.5 text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
                      >
                        <FolderOpen className="w-3.5 h-3.5" />
                        <span>{t("settings.advanced.openHermesHome")}</span>
                      </button>
                    )}
                  </div>
                </>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
2.5 现有 5 个前端组件的精确微创接入规范（基于 v0.6.1 行号核对）
   1. src/components/WorkspaceSidebar.tsx：
   * Props 新增可选回调 onOpenSettings?: () => void。
   * L2 Threads 顶栏第 137 行的档案台按钮图标由 <Settings size={15}/> 改为 <SlidersHorizontal size={15}/>（保留 title={t("sidebar.inspector")}）。
   * L1 Spaces 底部（原第 93-95 行）：将单一 onCreateBot 按钮升级为底部同行容器：


{(onCreateBot || onOpenSettings) && (
  <div className={"mb-2 flex items-center gap-1 " + (compact ? "flex-col" : "")}>
    {onCreateBot && (
      <button className={item + (compact ? " justify-center py-1.5" : " flex-1 px-2.5 py-2") + " text-zinc-600 dark:text-zinc-300"} title={t("sidebar.newBot")} onClick={onCreateBot}>
        <Plus size={15}/>{!compact && t("sidebar.newBot")}
      </button>
    )}
    {onOpenSettings && (
      <button
        type="button"
        data-action="open-settings"
        title={t("app.settings.hint")}
        onClick={onOpenSettings}
        className={onCreateBot && !compact ? icon : item + (compact ? " justify-center py-1.5" : " px-2.5 py-2") + " text-zinc-600 dark:text-zinc-300"}
      >
        <Settings size={15}/>{!onCreateBot && !compact && t("app.settings.short")}
      </button>
    )}
  </div>
)}

   * L2 Threads 底部（原第 153-155 行）：当 !spaces || narrow（单智能体无 L1 列，或 < 760px 窄窗单列处于 threads 视图）时，在底栏左侧显示设置按钮，右侧保留原有的 刷新会话：


{((!spaces || narrow) && onOpenSettings || (entry && !denied)) && (
  <div className="flex items-center justify-between mb-1">
    {(!spaces || narrow) && onOpenSettings ? (
      <button type="button" data-action="open-settings" className={icon + " inline-flex items-center gap-1.5 text-xs px-2"} title={t("app.settings.hint")} onClick={onOpenSettings}>
        <Settings size={14}/><span>{t("app.settings.short")}</span>
      </button>
    ) : <span />}
    {entry && !denied && (
      <button className={icon} title={t("sidebar.refresh")} onClick={onRefresh}>
        <RefreshCw size={13} className={entry.loading ? "animate-spin" : ""}/>
      </button>
    )}
  </div>
)}

   2. src/lib/composerInput.ts & src/components/Composer.tsx：
   * SlashCommand 新增 | { kind: "settings" } | { kind: "theme"; mode?: "system" | "light" | "dark" }：
   * /settings 或 /prefs（无后续参数）→ { kind: "settings" }；
   * /theme（后接可选 light | dark | system | auto）→ { kind: "theme", mode }。
   * ComposerProps 新增 sendKeyMode?: SendKeyMode（默认 "enter"）与 onOpenSettings?: () => void、onCycleTheme?: (explicit?: ThemePreference) => void：
   * 在 textarea 的 onKeyDown 中（当 @ 补全浮层 mention 未打开且非输入法 isComposing 时）：
   * 若 sendKeyMode === "enter"：维持原有 Enter && !e.shiftKey 发送；
   * 若 sendKeyMode === "mod_enter"：仅当 Enter && (e.metaKey || e.ctrlKey) 时触发发送/插话，裸按 Enter 正常插入换行！
   * 为 textarea 附加 .chat-prose-scale 类（同步阅读字号缩放）。
   3. src/components/MessageItem.tsx、MarkdownRenderer.tsx & ExecutionTrace.tsx：
   * MessageItem 用户气泡（原 text-[14.5px]）与 MarkdownRenderer 根容器（原 text-[14.5px] leading-7）切换为 chat-prose-scale，代码块 <pre>（原 text-[12.5px]）切换为 chat-code-scale。
   * ExecutionTrace 新增可选 Prop defaultExpanded?: boolean，将 useState(false) 改为 useState(Boolean(defaultExpanded))。
   4. src/components/CommandPalette.tsx：
   * 新增 Prop onOpenSettings?: () => void。
   * 在根列表加入 id: "open-settings"（label: t("palette.openSettings")，hint: "⌘,"），并将原有 id: "open-config" 的 hint 从 "⌘," 更新为 "⌘⇧,"（保留 commandAliases["open-config"] 原有别名兼容 tests/model_switch_browser.py！）。
   5. src/App.tsx：
   * 维护 preferences（由 loadUiPreferences() 同步初始化）与 settingsOpen 状态，监听 window.matchMedia("(prefers-color-scheme: dark)") 并调用 applyPreferencesToDom + syncNativePreferences。
   * 用 <I18nContext.Provider value={{ locale, t }}> 包裹根节点。
   * 全局键盘监听（原 L1118-1121）：
   * e.metaKey && !e.altKey && e.key === ","：若 e.shiftKey 为真则调用 handleOpenConfig()（打开外部 config.toml），否则切换打开 SettingsModal！
   * 监听原生菜单派发的 window.addEventListener("dermes-settings", ...) 打开 SettingsModal。
第三部分：Rust 后端安全节点持久化与原生菜单联动
3.1 src-tauri/src/config.rs：单向只写节点 CRUD 与脱敏状态扩展
   1. ProfilePublic 与 BootstrapState 扩展（严守铁律 P6，绝不暴露密钥或 SSH 原文）：


#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfilePublic {
    pub id: String,
    pub name: String,
    pub base_url: String,
    pub model: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reasoning_effort: Option<String>,
    pub has_api_key: bool,
    pub has_ssh_tunnel: bool,
    pub transport_mode: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workspace_ssh_target: Option<String>,
}

其中 has_api_key 为 !self.api_key.trim().is_empty() && self.api_key.trim() != "change-me-local-dev"；BootstrapState 新增 #[serde(skip_serializing_if = "Option::is_none")] pub system_locale: Option<String>（macOS 下读取 LANG / LC_ALL 或 defaults read -g AppleLanguages 首项供 "system" 语言初始化）。


   2. 新增保留高级字段的原子节点更新与删除函数：


#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertProfileInput {
    pub is_new: bool,
    pub id: String,
    pub name: String,
    pub base_url: String,
    pub transport: Option<String>,
    pub api_key: Option<String>,
    #[serde(default)]
    pub clear_api_key: bool,
    pub ssh_tunnel: Option<String>,
    #[serde(default)]
    pub clear_ssh_tunnel: bool,
}


pub fn validate_profile_id(raw: &str) -> Result<String, String> {
    let id = raw.trim();
    if id.is_empty() || id.len() > 48
        || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err("节点代号只能包含字母、数字、连字符(-)或下划线(_)".into());
    }
    Ok(id.to_owned())
}


pub fn upsert_profile_at(path: &Path, input: UpsertProfileInput) -> Result<AppConfig, String> {
    let id = validate_profile_id(&input.id)?;
    let name = input.name.trim();
    if name.is_empty() {
        return Err("节点名称不能为空".into());
    }
    let base_url = normalize_base_url(&input.base_url);
    let parsed = url::Url::parse(&base_url).map_err(|_| "服务地址必须是合法的 http:// 或 https:// URL")?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("服务地址仅支持 http:// 或 https://".into());
    }
    let transport = match input.transport.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        None | Some("auto") => None,
        Some(m @ ("gateway" | "api" | "runs" | "responses")) => Some(m.to_owned()),
        Some(_) => return Err("无效的传输引擎策略".into()),
    };


    let mut cfg = load_config_at(path)?;
    let pos = cfg.profiles.iter().position(|p| p.id == id);
    if input.is_new && pos.is_some() {
        return Err(format!("节点代号 \"{id}\" 已存在"));
    }
    if !input.is_new && pos.is_none() {
        return Err(format!("找不到代号为 \"{id}\" 的节点"));
    }


    match pos {
        Some(idx) => {
            // 编辑已有节点：完整保留原有的 bot_keys, model, provider, reasoning_effort, reasoning_models
            let existing = &mut cfg.profiles[idx];
            existing.name = name.to_owned();
            existing.base_url = base_url;
            existing.transport = transport;
            if input.clear_api_key {
                existing.api_key.clear();
            } else if let Some(new_key) = input.api_key.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                existing.api_key = new_key.to_owned();
            }
            if input.clear_ssh_tunnel {
                existing.ssh_tunnel = None;
            } else if let Some(new_ssh) = input.ssh_tunnel.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                existing.ssh_tunnel = Some(new_ssh.to_owned());
            }
        }
        None => {
            cfg.profiles.push(ProfileConfig {
                id,
                name: name.to_owned(),
                base_url,
                api_key: input.api_key.unwrap_or_default().trim().to_owned(),
                bot_keys: BTreeMap::new(),
                model: default_model(),
                provider: None,
                reasoning_effort: None,
                reasoning_models: Vec::new(),
                ssh_tunnel: input.ssh_tunnel.map(|s| s.trim().to_owned()).filter(|s| !s.is_empty()),
                transport,
            });
        }
    }
    write_config(path, &cfg)?;
    Ok(cfg)
}


pub fn delete_profile_at(path: &Path, profile_id: &str) -> Result<AppConfig, String> {
    let mut cfg = load_config_at(path)?;
    if cfg.profiles.len() <= 1 {
        return Err("至少需要保留一个连接节点".into());
    }
    let before = cfg.profiles.len();
    cfg.profiles.retain(|p| p.id != profile_id);
    if cfg.profiles.len() == before {
        return Err("目标节点不存在".into());
    }
    if cfg.active_profile == profile_id {
        cfg.active_profile = cfg.profiles[0].id.clone();
    }
    write_config(path, &cfg)?;
    Ok(cfg)
}
3.2 src-tauri/src/lib.rs：新增 Tauri Commands 与 macOS 原生菜单 ⌘, 注入
   1. 注册 4 个新命令：
   * upsert_profile_config(input: config::UpsertProfileInput, state)：若 !state.active_streams.lock().await.is_empty() 返回 Err("请等待当前对话流结束后再修改节点配置")；保存后清理失效 capabilities 缓存并返回最新 BootstrapState。
   * delete_profile_config(profile_id: String, state)：校验无活跃流且非当前正在跑的节点后执行 config::delete_profile_at 并返回最新 BootstrapState。
   * reveal_hermes_home_in_finder(state)：校验 bots::is_direct_local_profile(&active_profile(&state).await?) 为真后执行 open ~/.hermes（远端节点严格拒绝）。
   * sync_native_preferences(app: tauri::AppHandle, theme: Option<String>, locale: String)：
   * 调用 app.get_webview_window("main") 的 window.set_theme(match theme.as_deref() { Some("dark") => Some(tauri::Theme::Dark), Some("light") => Some(tauri::Theme::Light), _ => None }) 驱动 macOS 原生 window-vibrancy 毛玻璃材质明暗切换；
   * 按 locale（"zh-CN" | "en" | "ja"）刷新 macOS 应用菜单对应项标题。
   2. macOS 原生菜单首项注入 Settings… / 偏好设置… (Cmd+,)：
   * 在 lib.rs 的 #[cfg(target_os = "macos")] builder.menu(|app| ...) 中，获取第 0 个应用子菜单（Dermes 菜单），在第 1 项分隔线后插入 MenuItem::with_id(app, "dermes-settings", "偏好设置…", true, Some("Cmd+,"))；
   * 在 on_menu_event 中捕获 event.id() == "dermes-settings"，向主窗口派发 window.dispatchEvent(new Event('dermes-settings'))。
第四部分：专项自动化测试与 10 项验收标准（AC-P01 ～ AC-P10）
编号
	验收场景
	通过判定标准
	测试文件
	AC-P01
	Day-0 首屏与顶栏零膨胀
	Day-0 空首屏 nav,main header button:visible 计数仍为 0；有会话且收起侧栏时 main header button 计数仍为 1。
	tests/workspace_browser.py
	AC-P02
	图标归位与侧栏左下角四态可达
	L2 顶栏档案台图标更新为 SlidersHorizontal（⌘I 功能不变）；在单栏 224px、双栏 152+220、窄轨 52+208、窄屏 <760px 及左边缘浮动抽屉下，侧栏左下角均有且仅有一枚可点击的设置齿轮按钮。
	tests/settings_browser.py + components.test.mjs
	AC-P03
	主题三态实时切换与零白闪恢复
	切换 浅色 / 深色 / 跟随系统 时，<html> 的 .dark、color-scheme 与 .sidebar-resizer::after 颜色即时同步；刷新页面首帧即保持所选深色态；system 模式下 emulate_media(color_scheme) 实时响应（dividers 用例 100% 通过）。
	tests/settings_browser.py + tests/workspace_browser.py
	AC-P04
	中 / 英 / 日三语编译期完整切换
	在设置中切换 简体中文、English、日本語，设置面板、侧栏、输入框占位符与 <html lang> 即时热切换，且发往 send_message 的 payload.prompt 不受任何污染。
	src/lib/preferences.test.mjs + tests/settings_browser.py
	AC-P05
	阅读字号局部缩放零几何抖动
	切换 紧凑 / 标准 / 舒适 字号，对话正文与输入框字号按 13px / 14.5px / 16px 准确变化，而 WorkspaceSidebar 的 224px / 152+220 / 52+208 像素宽度保持 100% 不变。
	tests/settings_browser.py
	AC-P06
	发送快捷键双模防误触
	设为 ⌘ + Enter 发送 后，在输入框裸按 Enter 仅插入换行符且 send_message 调用次数为 0；按 Meta+Enter 正常发出消息；@ 补全弹窗打开时裸按 Enter 仍正常上屏补全项。
	tests/settings_browser.py
	AC-P07
	执行轨迹默认展开偏好生效
	开启 自动展开思考与工具详情 后，新渲染的带轨迹回答无需手工点击即默认展开详情列表。
	tests/settings_browser.py
	AC-P08
	节点单向只写编辑保留高级 TOML 字段
	config.toml 中某节点含 [profiles.bot_keys] 与 reasoning_models；通过 upsert_profile_config 修改该节点的 name 与 transport（api_key 留空），断言原密钥、bot_keys、reasoning_models 毫发无损且文件权限保持 0600。
	src-tauri/src/config.rs 单测
	AC-P09
	⌘, / ⌘⇧, / /settings / /theme 与分层 Esc
	⌘, 与 /settings 打开设置面板；⌘⇧, 调用 open_config_in_editor；/theme dark 直接切深色且不发消息；节点编辑子表单中按第一次 Esc 仅退回列表，第二次 Esc 才关面板。
	tests/settings_browser.py
	AC-P10
	既有 10 套浏览器套件与 Rust 全量门禁零回归
	cargo test、npm test、npx tsc --noEmit && npm run build、原有全部 10 个 tests/*.py 以及新增的 tests/settings_browser.py 一次全绿通过。
	全量 CI 门禁
	第五部分：直接复制给 GPT-6.3 Astra 的实施提示词
将本文档导出保存为仓库内的 docs/18-V062-SETTINGS.md 后，直接把下面这段提示词发给 gpt-6.3-astra 执行：请完整阅读 docs/18-V062-SETTINGS.md，在当前 v0.6.1 代码基线上执
