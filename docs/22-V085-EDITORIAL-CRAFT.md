Dermes 22：v0.8.5 前端交互质感精修（超长粘贴胶囊 · 毫秒级流式滚动脱钩 · 暖纸画布排版 · 上下文临界微标 · 呼吸感轨迹动效 · 原位改写分支轮播）详细设计与实施文档（GPT-6.3 Astra 专版）
文档定位与路线图衔接声明：


1. 本文档（Doc 22）汲取 Claude Desktop 最受好评的**"编辑部静谧质感（Editorial Calm）"与高完成度前端微交互**，在严格坚守 Dermes「零新增常驻按钮 · 轻量原生 · 拒绝内置重型预览轨与跨应用全局浮窗」核心哲学的前提下，完整设计并落地 6 项纯前端交互质感升级。
2. 前置依赖与合入位置：本阶段编号为 Milestone 23 ～ Milestone 25（目标版本 v0.8.5），纯前端零新增第三方 NPM 依赖、零 Rust 破坏性变更：
   * 推荐在完成 Doc 18（v0.6.2 全局偏好设置）、Doc 19（v0.7.0 App.tsx Hooks 解耦与严格 CSP） 与 Doc 20（v0.8.0 macOS 原生体感） 之后、进入 Doc 21（v1.0.0 正式版封板） 之前执行，使 v1.0.0 正式版一次性囊括全部交互打磨成果（若在 v1.0.0 之后执行，则作为 v1.1.0 发布）。
0. v0.8.5 专属八条防越界与防回归铁律（Guardrails E1 ～ E8）
gpt-6.3-astra 在实施本阶段时，必须无条件遵守以下 8 条铁律：


1. 铁律 E1（零新增常驻按钮与首屏 0 像素打扰令）：
   * 本阶段所有 6 项升级在 Day-0 首屏、主顶栏 TitleBar、侧栏以及普通短文本输入态下不得增加哪怕 1 个常驻图标！
   * PASTED 胶囊仅在粘贴超阈值长文本时出现；上下文容量微标仅在占用率 >= 75% 时显影；提问 [编辑] 仅在悬停已完成的可写用户气泡时浮现；< 1 / 2 > 轮播器仅在该提问确实存在兄弟改写版本时渲染。
2. 铁律 E2（主舞台单一 <textarea> 选择器不变量保护令）：
   * 现有回归套件（tests/workspace_browser.py）强校验 document.querySelector('main textarea') === window.original 以及 page.locator('main textarea') 唯一命中 <Composer> 输入框！
   * 因此：① 点击 PASTED 胶囊弹出的全文预览/编辑框 PastedSnippetModal 必须挂载在 <main> 之外（与 SettingsModal / AgentInspectorModal 同级）；② 点击用户历史提问 [编辑] 时，弹出式或原位多行编辑器优先通过 Portal 锚定在 <main> 外层（或仅在用户主动点开编辑期间临时挂载，提交/按 Esc 取消后立即卸载），确保一切常规流转与窗口缩放下 <main> 内永远只有 <Composer> 那唯一一个 <textarea>！
3. 铁律 E3（超长粘贴安全过滤、配额有界与 /export 零丢失令）：
   * 粘贴长文本折叠为 PASTED 胶囊前，若检测到 PEM 私钥块（-----BEGIN ... PRIVATE KEY-----）必须拦截并弹出 Toast 提醒，防止误贴私钥；单次粘贴上限对齐 MAX_TEXT_BYTES（200 KB），同时支持 ⌘⇧V（带 Shift 粘贴） 强制原样直贴进文本框。
   * 存入 localStorage 的历史消息 pastedSnippets 单条最多持久化前 24,000 字符（发送给服务端模型的当轮请求携带完整 200 KB 文本），且在 /export（exportMarkdown.ts）中必须经 clean() 脱敏后折叠进 <details><summary>粘贴片段 · N 行</summary>...</details> 输出，绝不重蹈 Claude 官方导出丢失粘贴卡片内容的覆辙！
4. 铁律 E4（毫秒级上滚意图优先脱钩令）：
   * 流式输出期间，只要检测到用户产生任何主动向上滚动意图（wheel 事件 deltaY < -2、触控板上滑或滚动条拖拽导致 scrollTop 较上一帧减小超过 4px），必须在当帧（0ms）立即解除自动吸底锁定，哪怕此时距离底部只有 10px 也绝不允许下一个 text_delta 把视口硬拽回底部！
5. 铁律 E5（暖纸画布可选切换与既有颜色断言 100% 兼容令）：
   * 在 SettingsModal -> 外观与语言 新增 画布质感：清透原生 (neutral，默认) | 温润暖纸 (warm)，以及 回答排版：现代无衬线 (sans，默认) | 人文阅读衬线 (editorial)。
|---|components.test.mjs（如 bg-zinc-900 检查）与 workspace_browser.py（如深色侧栏 RGB 与分隔线伪元素断言）100% 零改动通过；切至 warm 时通过根元素 data-surface="warm" 激活全套浅色羊皮纸（#FAF9F5）与深色暖炭灰（#191816）色板。
   6. 铁律 E6（轨迹折叠态零隐藏重组件挂载令）：
   * 为 ExecutionTrace 增加平滑高度展开/收起过渡时，在初始未展开态（listOpen === false）以及收起动画结束后，内部子树（尤其是 <SubagentTree>）必须完全卸载（DOM 计数为 0），既保证 tests/subagents_browser.py 中折叠态 expect(tree).to_have_count(0) 断言 100% 通过，又彻底杜绝折叠态后台残留轮询；当系统开启 prefers-reduced-motion: reduce 时，过渡时长归零并同步卸载。
   7. 铁律 E7（原位改写零远端历史篡改与侧栏防刷屏令）：
   * 原位编辑某条历史用户提问并重新提交时，严禁覆写或破坏原会话的 ChatThread 与远端 remoteSessionId！底层必须复用经过验证的 forkThreadAt 分支隔离机制创建关联了同一 branchGroupId 的兄弟 ChatThread：
   * 在聊天流该提问气泡下方渲染 < m / N > 兄弟版本轮播器，左右点击即可无感切换各次改写分支对比回答；
   * 在 WorkspaceSidebar 会话列表中，同一 branchGroupId 的改写兄弟默认折叠聚合为单条会话行（始终指向该组最近查看/活跃的变体），彻底避免改写 3 次就把侧栏刷出 3 条同名"（分支）"会话；而用户显式点击回答底部的 [分支]（/fork）仍照常创建独立侧栏会话，100% 兼容现有 /fork 测试！
   8. 铁律 E8（零新第三方依赖与严格 CSP 合规令）：
   * 全部 6 项能力使用原生 TypeScript、React 18 与静态 CSS 变量实现，不引入任何动画库或富文本编辑器依赖，所有样式符合 Doc 19 的 script-src 'self' 严格 CSP。
第一部分：六大交互细节深度设计规格
1.1 细节一：超长粘贴自动折叠为 PASTED 胶囊（Smart Pasted Snippets）

```
╭──────────────────────────────────────────────────────────────────────────╮
│  ┌──────────────────────────────┐  ┌───────────────────┐                 │
│  │ [PASTED] cargo test 报错日志  │  │ 📄 config.rs   [x]│                 │
│  │ 64 行 · 4.2 KB           [x] │  └───────────────────┘                 │
│  └──────────────────────────────┘                                        │
│  帮我看下上面这段死锁堆栈出在哪个锁顺序上？                         [↑]  │
╰──────────────────────────────────────────────────────────────────────────╯

```

   * 折叠阈值与逃生键：
   * 当粘贴纯文本满足 行数 >= 18 行 或 字符数 >= 1,200（且无剪贴板图片/文件对象）时，自动拦截默认文本插入，生成一枚 kind: "pasted" 的草稿胶囊，输入框本身保持清爽的 1～2 行高度。
   * 若用户希望强制把长文本原样贴进输入框正文，按下 ⌘⇧V（macOS 粘贴并匹配样式 / 纯文本直贴手势）即可绕过胶囊折叠直接插入光标处。
   * 点击审阅与回退展开（PastedSnippetModal）：
   * 点击草稿栏中的 PASTED 卡片，弹出居中轻量审阅框：支持直接删改里面的日志内容、点击 [展开至输入框] 将卡片还原为普通文本，或点击右上角关闭。
   * 发送后气泡展示与 Markdown 归档：
   * 用户气泡上方以紧凑单行卡片 [PASTED] 首行摘要 · 64 行 展示，点击即可在气泡内原地展开/收起完整粘贴文本，聊天流不再被几百行报错日志刷屏；
   * /export 导出 Markdown 时自动将其脱敏包裹在 <details><summary>粘贴片段（64 行）</summary>...</details> 中，上下文完整归档不丢失。
1.2 细节二：毫秒级上滚脱钩与新提问留白锚定（Intent-Driven Auto-Scroll）
场景
	旧版 v0.6.1 行为痛点
	v0.8.5 Claude 级滚动状态机行为
	流式吐字时手指轻滑上滚 30px
	因距离底部 < 90px，下一帧 delta 到达时被 scrollToBottom("auto") 强行拽回最底下，与手指产生拉扯对抗
	onWheel (deltaY < -2) 或 scrollTop 逆向位移 > 4px 触发 detached = true 毫秒级瞬时脱钩，视口纹丝不动停在用户阅读行，底部浮现轻量 ↓ 回到底部 微钮
	脱钩后流式继续输出 / 工具折叠变化
	高度突变可能引起视口抖动
	维持 anchor 首条可见消息顶部相对偏移锁死，上方阅读行零跳动；回底微钮在有新增量流入时附带极细微呼吸点提示 ↓ 新内容
	重新恢复自动跟随
	滚到 < 90px 区域偶发误吸底
	仅当用户主动向下滚回距底 <= 24px、点击 ↓ 回到底部 微钮，或主动发出一轮全新提问（非运行中插话 steer）时才重新闭合 detached = false
	多轮对话发出新提问瞬间
	新气泡贴在视口最底端，前 5 行吐字时整屏高频向上顶推抖动
	新提问上屏时，为当轮流式末尾容器动态赋予适度底部留白垫层（min-h-[32vh]），将刚发出的用户提问平滑推至视口中上部舒适锚点，文字在下方安静流淌生长
	1.3 细节三：温润"暖纸画布（Warm Paper）"色板与角色排版反差
在 SettingsModal -> 外观与语言 新增两项一键即生效的编辑部美学开关：


   1. 画布质感（surfaceStyle）：清透原生 (neutral) | 温润暖纸 (warm)
   * 开启 温润暖纸 (warm) 后（支持浅色/深色自动适配）：
   * 浅色暖羊皮纸态：主舞台背景转为柔和低眩光的暖米白 #FAF9F5，侧栏为温润亚麻灰 #F3F1EA，输入框与浮层卡片为纯净暖白 #FFFFFF 配 rgba(31,30,27,0.09) 细描边；用户提问气泡从刺眼的纯黑块蜕变为温润的暖石色便签卡（背景 #EFECE4、深墨色文字 #1F1E1B），长时阅读视觉疲劳大幅下降。
   * 深色暖炭灰态：主舞台背景转为带微暖纸底的深炭灰 #191816（告别刺眼死黑），侧栏 #141311，输入框 #22211E，用户提问气泡 #2B2925 配暖白字 #F5F3EC。
   2. 回答排版（typographyMode）与最佳阅读行宽：现代无衬线 (sans) | 人文阅读衬线 (editorial)
   * 无论哪种字体模式，AI 回复的正文段落统一约束最佳阅读字宽（max-w-[68ch]，代码块与宽表格仍可撑满容器宽度 max-w-2xl 横向滚动）；
   * 开启 人文阅读衬线 时，仅 AI 回复的正文段落、列表与引用块切换为 macOS 原生出版级衬线字体栈（"New York", "Iowan Old Style", "Songti SC", "Hiragino Mincho ProN", Georgia, serif），而用户提问气泡、顶栏侧栏 UI、标题与代码块依然保持利落的无衬线与等宽字体，形成极具辨识度的角色对话呼吸感。
1.4 细节四：内聚输入框微反馈与临界才显影的上下文压力微标（ContextPressurePill）
   * 零噪音渐进披露原则：
   * 当会话上下文占用 < 75% 或尚无容量数据时，微标完全不渲染（0 像素）。
   * 当会话变长、上下文窗口占用率跨过阈值时，在 <Composer> 底部胶囊行右侧（与工作目录胶囊、ComputeCapsule 同行右对齐）温和浮现：
   * 75% ～ 89%：◐ 78%（琥珀色柔和胶囊，悬停提示 "当前上下文已占用约 78% · 点击查看构成或压缩"）；
   * >= 90%：◕ 93% · 建议压缩（珊瑚红预警胶囊）；
   * 点击该微标直接唤出 ContextBreakdownModal（/ctx），一键即可执行 /compact 压缩释放窗口！
1.5 细节五：思考与工具调用的"呼吸感折叠动效"与实时思考秒表
   * 实时思考秒表：
   * 在收到首帧 reasoning_delta 时记录 thinkingStartedAtMs，在首帧正文 text_delta、首个 tool_call_started 或轮次结束时定格 thinkingDurationMs；
   * 思考进行中显示柔和琥珀色呼吸圆点与实时秒数：正在思考 · 5s；思考结束后定格为内敛摘要：已思考 9s 或 已完成思考 (9s) 与 4 项操作。
   * 无跳动 CSS Grid 阻尼展开/收起：
   * 点开轨迹时通过 grid-template-rows: 0fr -> 1fr（180ms cubic-bezier(0.2, 0.75, 0.25, 1)）丝滑推开高度；收起时平滑合拢并在动画结束瞬间彻底卸载内部重节点（prefers-reduced-motion: reduce 下 0ms 瞬时同步切换）。
1.6 细节六：历史提问"原位微调重试"与无刷屏分支轮播（< 1 / 2 >）

```
                       ╭──────────────────────────────────────────────╮
                       │ 帮我用 Rust 写一个带超时熔断的目录扫描函数   │
                       ╰──────────────────────────────────────────────╯
                                           [✎ 编辑]   ◀  2 / 2  ▶

```

   * 交互全链路：
   1. 悬停显影 [✎ 编辑]：鼠标移入任意已完成轮次的用户提问气泡（非只读会话、非圆桌、当前无流正在运行），气泡下方右侧淡入低调的 ✎ 编辑 按钮。
   2. 编辑并重新提交：点击 ✎ 编辑 弹出紧凑锚定编辑卡（预填原提问文字与原 PASTED 片段，按 Esc 随时放弃），修改措辞后点 [重新提交 (⌘↵)]：
   * 原会话版本（版本 1/2）及其后续回答完好保留在本地与远端会话中；
   * 自动基于该提问前一轮的节点（若是首轮提问则直接新建同分身空起点；若是第 k 轮则调用 forkThreadAt(thread, messages[k-1].id, ...) 精准截断并补种前序上下文）创建共享同一 branchGroupId 的新变体会话（版本 2/2），原地无缝切换并流式生成新回答！
   3. 原位 < 1 / 2 > 左右轮播对比：
   * 凡在某条用户提问处存在 2 个及以上同源变体的位置，该用户气泡下方常驻极简的 ◀ 2 / 2 ▶ 轮播器，点击左右箭头即可在原地毫秒级来回切换不同 Prompt 措辞对应的完整后续回答树！
   4. 侧栏零刷屏聚合：
   * WorkspaceSidebar 对拥有相同 branchGroupId 的改写变体自动聚合为唯一一条侧栏会话记录（始终打开该组最后一次停留的活跃变体；删除该行时整组清理），侧栏永远干净整洁。
第二部分：核心纯逻辑模块与组件完整源码
2.1 新建超长粘贴折叠判定与封装纯逻辑库：src/lib/pastedSnippets.ts（完整可编译源码）

```
import type { ComposerAttachment } from "../types.ts";
import { MAX_TEXT_BYTES } from "./attachments.ts";


export const PASTE_COLLAPSE_MIN_LINES = 18;
export const PASTE_COLLAPSE_MIN_CHARS = 1200;
export const MAX_PASTED_SNIPPETS_PER_TURN = 8;
export const MAX_STORED_SNIPPET_CHARS = 24_000;


const PEM_PRIVATE_KEY_RE = /-----BEGIN [^-\n]*PRIVATE KEY-----/i;


export interface PastedSnippetMeta {
  id: string;
  preview: string;
  lineCount: number;
  byteLength: number;
  content: string;
  truncated?: boolean;
}


export type PasteDecision =
  | { kind: "inline" }
  | { kind: "blocked"; reason: string }
  | { kind: "collapse"; attachment: ComposerAttachment };


export function countLines(text: string): number {
  if (!text) return 0;
  let count = 1;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) count += 1;
  }
  return count;
}


export function summarizeFirstLine(text: string, maxLen = 44): string {
  const firstNonEmpty =
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0) || "粘贴文本片段";
  return firstNonEmpty.length > maxLen
    ? `${firstNonEmpty.slice(0, maxLen)}...`
    : firstNonEmpty;
}


export function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}


/**
 * 判定一次纯文本粘贴应当原样插入输入框，还是自动收拢为 PASTED 胶囊。
 * - forceInline 为真（例如用户按 ⌘⇧V）、或输入的是单行斜杠命令时始终 inline；
 * - 命中 PEM 私钥块或超出 200KB 时诚实阻断并提示。
 */
export function evaluatePlainTextPaste(
  rawText: string,
  existingCount: number,
  forceInline = false
): PasteDecision {
  if (!rawText || forceInline) return { kind: "inline" };
  const normalized = rawText.replace(/\r\n?/g, "\n");
  const trimmed = normalized.trim();
  if (!trimmed) return { kind: "inline" };


  const lineCount = countLines(normalized);
  if (
    lineCount < PASTE_COLLAPSE_MIN_LINES &&
    normalized.length < PASTE_COLLAPSE_MIN_CHARS
  ) {
    return { kind: "inline" };
  }


  if (PEM_PRIVATE_KEY_RE.test(normalized)) {
    return {
      kind: "blocked",
      reason: "检测到私钥内容，已阻止粘贴进对话以防泄露",
    };
  }


  const byteLength = new TextEncoder().encode(normalized).byteLength;
  if (byteLength > MAX_TEXT_BYTES) {
    return {
      kind: "blocked",
      reason: "粘贴文本超过 200KB 上限，请精简日志或保存为文件后按需引用",
    };
  }


  if (existingCount >= MAX_PASTED_SNIPPETS_PER_TURN) {
    return {
      kind: "blocked",
      reason: `单条消息最多折叠 ${MAX_PASTED_SNIPPETS_PER_TURN} 段长粘贴文本`,
    };
  }


  const preview = summarizeFirstLine(normalized);
  return {
    kind: "collapse",
    attachment: {
      id: `pst_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      kind: "pasted",
      name: preview,
      textContent: normalized,
      lineCount,
      byteLength,
    },
  };
}


/** 提取用于持久化在 ChatMessage 上的轻量粘贴片段副本（单段上限 24,000 字符防撑爆 localStorage） */
export function toStoredPastedSnippets(
  attachments: ComposerAttachment[]
): PastedSnippetMeta[] | undefined {
  const pasted = attachments.filter(
    (a) => a.kind === "pasted" && typeof a.textContent === "string"
  );
  if (pasted.length === 0) return undefined;
  return pasted.map((item) => {
    const raw = item.textContent || "";
    const truncated = raw.length > MAX_STORED_SNIPPET_CHARS;
    const lineCount = item.lineCount ?? countLines(raw);
    const byteLength =
      item.byteLength ?? new TextEncoder().encode(raw).byteLength;
    return {
      id: item.id,
      preview: summarizeFirstLine(raw),
      lineCount,
      byteLength,
      content: truncated ? raw.slice(0, MAX_STORED_SNIPPET_CHARS) : raw,
      ...(truncated ? { truncated: true } : {}),
    };
  });
}

```

并在 src/lib/attachments.ts 的 buildPrompt 中兼容 kind === "pasted"：


   * kind === "text" 继续生成 <attached_file name="...">...</attached_file>；
   * kind === "pasted" 生成 <pasted_text index="${idx + 1}" lines="${lineCount}">\n${textContent}\n</pasted_text>；
   * src/lib/exportMarkdown.ts 的 visible(text) 正则同步升级为 /<(?:context_(?:ref|file|folder|git_diff)|attached_file|pasted_text)\b/i，并在用户消息导出段输出 m.pastedSnippets 的 <details><summary>粘贴片段 · ${s.lineCount} 行</summary> 脱敏折叠块。
2.2 新建毫秒级流式滚动意图状态机：src/lib/streamScroll.ts（完整可编译源码）

```
export const REENGAGE_BOTTOM_PX = 24;
export const UPWARD_SCROLL_DELTA_PX = 4;
export const UPWARD_WHEEL_THRESHOLD = -2;


export interface ScrollGeometry {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}


export function distanceFromBottomOf(g: ScrollGeometry): number {
  return Math.max(0, g.scrollHeight - g.scrollTop - g.clientHeight);
}


/**
 * 根据滚动事件与上一帧记录判定是否处于"用户主动上滚脱钩态"：
 * 1. 用户滚轮/触控板出现向上分量 (wheelDeltaY < -2) -> 立即脱钩 (detached = true)；
 * 2. 在容器总高未缩小的情况下，scrollTop 较上一帧减小超过 4px -> 立即脱钩；
 * 3. 已处于脱钩态时，除非用户主动向下滑回距离底部 <= 24px，否则始终维持脱钩，绝不被流式新行拉回！
 */
export function nextDetachedOnUserScroll(params: {
  currentlyDetached: boolean;
  prevScrollTop: number;
  prevScrollHeight: number;
  current: ScrollGeometry;
}): boolean {
  const { currentlyDetached, prevScrollTop, prevScrollHeight, current } = params;
  const dist = distanceFromBottomOf(current);


  const heightShrank = current.scrollHeight < prevScrollHeight - 2;
  const movedUp =
    !heightShrank && current.scrollTop < prevScrollTop - UPWARD_SCROLL_DELTA_PX;


  if (movedUp) {
    return dist > 2;
  }
  if (currentlyDetached) {
    return dist > REENGAGE_BOTTOM_PX;
  }
  // 未曾主动上滚时，容忍单帧流式新段落撑高导致的短暂差值，不误弹"回到底部"按钮
  return false;
}


export function shouldDisengageOnWheel(deltaY: number): boolean {
  return Number.isFinite(deltaY) && deltaY <= UPWARD_WHEEL_THRESHOLD;
}

```
2.3 新建上下文临界压力判定库：src/lib/contextPressure.ts（完整可编译源码）

```
import type { ChatMessage } from "../types.ts";


export const CONTEXT_WARN_RATIO = 0.75;
export const CONTEXT_CRITICAL_RATIO = 0.90;


export interface ContextPressureState {
  level: "warn" | "critical";
  percent: number;
  usedTokens: number;
  limitTokens: number;
}


/**
 * 计算输入框右下角是否需要显影上下文容量预警微标：
 * - 平时 (< 75% 或无可靠上限参考) 严格返回 null（占 0 像素）；
 * - 75% ~ 89% 返回 "warn"，>= 90% 返回 "critical"。
 */
export function evaluateContextPressure(params: {
  measuredUsed?: number | null;
  measuredLimit?: number | null;
  messages: ChatMessage[];
  fallbackLimit?: number | null;
}): ContextPressureState | null {
  const limit =
    params.measuredLimit && params.measuredLimit > 0
      ? params.measuredLimit
      : params.fallbackLimit && params.fallbackLimit > 0
        ? params.fallbackLimit
        : null;
  if (!limit) return null;


  let used =
    params.measuredUsed && params.measuredUsed > 0 ? params.measuredUsed : null;


  if (!used) {
    for (let i = params.messages.length - 1; i >= 0; i--) {
      const u = params.messages[i].usage;
      if (u && !u.sessionTotal && u.inputTokens > 0) {
        used = u.inputTokens;
        break;
      }
    }
  }
  if (!used || used <= 0) return null;


  const ratio = used / limit;
  if (ratio < CONTEXT_WARN_RATIO) return null;


  const percent = Math.min(99, Math.round(ratio * 100));
  return {
    level: ratio >= CONTEXT_CRITICAL_RATIO ? "critical" : "warn",
    percent,
    usedTokens: used,
    limitTokens: limit,
  };
}

```
2.4 新建原位改写兄弟分支聚合与 < 1 / 2 > 轮播计算库：src/lib/turnVariants.ts（完整可编译源码）

```
import type { ChatMessage, ChatThread } from "../types.ts";
import { forkThreadAt, sessionKeyOf } from "./threads.ts";


export interface TurnVariantCarousel {
  /** 当前展示的是第几个变体（从 1 开始） */
  currentIndex: number;
  /** 该分叉点共有多少个兄弟变体（>= 2 时才显示轮播器） */
  total: number;
  prevThreadId: string | null;
  nextThreadId: string | null;
}


export function branchGroupOf(thread: ChatThread): string {
  return thread.branchGroupId || thread.id;
}


/** 判断两条会话在前 prefixCount 条消息上是否拥有相同的对话前缀 */
function sharesMessagePrefix(
  a: ChatMessage[],
  b: ChatMessage[],
  prefixCount: number
): boolean {
  if (a.length < prefixCount || b.length < prefixCount) return false;
  for (let i = 0; i < prefixCount; i++) {
    if (a[i].role !== b[i].role || a[i].content !== b[i].content) {
      return false;
    }
  }
  return true;
}


/**
 * 计算当前会话在 userMessageIndex 这条用户提问处是否存在原位改写兄弟分支。
 * 仅当存在 >= 2 个不同变体时返回 `< m / N >` 导航数据，否则返回 null（0 像素渲染）。
 */
export function getTurnVariantCarousel(
  allProfileThreads: ChatThread[],
  currentThread: ChatThread,
  userMessageIndex: number
): TurnVariantCarousel | null {
  const targetMsg = currentThread.messages[userMessageIndex];
  if (!targetMsg || targetMsg.role !== "user") return null;


  const group = branchGroupOf(currentThread);
  const siblings = allProfileThreads.filter(
    (t) =>
      branchGroupOf(t) === group &&
      !t.isCanonicalBotChat &&
      t.messages.length > userMessageIndex &&
      t.messages[userMessageIndex].role === "user" &&
      sharesMessagePrefix(currentThread.messages, t.messages, userMessageIndex)
  );


  if (siblings.length < 2) return null;


  // 按该分叉位置首次出现的先后顺序稳定排序（最早创建的原版为 1/N）
  const ordered: ChatThread[] = [];
  const seenPromptSignatures = new Map<string, ChatThread>();
  const sortedByCreation = [...siblings].sort((x, y) => {
    const tx = x.messages[userMessageIndex].createdAt || 0;
    const ty = y.messages[userMessageIndex].createdAt || 0;
    return tx - ty || x.id.localeCompare(y.id);
  });


  for (const t of sortedByCreation) {
    // 若在更深层再次产生孙分支，当前层每个不同的第 userMessageIndex 条消息只选最新活跃代表（若包含 currentThread 则优先选 currentThread）
    const msg = t.messages[userMessageIndex];
    const sig = `${msg.id}::${msg.content}`;
    const existing = seenPromptSignatures.get(sig);
    if (!existing) {
      seenPromptSignatures.set(sig, t);
      ordered.push(t);
    } else if (
      t.id === currentThread.id ||
      (existing.id !== currentThread.id && t.updatedAt > existing.updatedAt)
    ) {
      const idx = ordered.indexOf(existing);
      ordered[idx] = t;
      seenPromptSignatures.set(sig, t);
    }
  }


  if (ordered.length < 2) return null;
  const pos = ordered.findIndex((t) => t.id === currentThread.id);
  if (pos === -1) return null;


  return {
    currentIndex: pos + 1,
    total: ordered.length,
    prevThreadId: pos > 0 ? ordered[pos - 1].id : null,
    nextThreadId: pos < ordered.length - 1 ? ordered[pos + 1].id : null,
  };
}


/**
 * 侧栏防刷屏聚合：将同一 `branchGroupId` 的多个原位改写变体折叠为唯一一条侧栏会话行。
 * - 若当前正在查看该组中的某个变体（activeThreadId），直接以该变体作为侧栏代表行（保持侧栏选中高亮准确）；
 * - 否则选取该组中 `updatedAt` 最新的变体。
 */
export function collapseSiblingThreadsForSidebar(
  rows: ChatThread[],
  activeThreadId: string | null
): ChatThread[] {
  const byGroup = new Map<string, ChatThread[]>();
  const standalone: ChatThread[] = [];


  for (const row of rows) {
    if (!row.branchGroupId || row.isCanonicalBotChat) {
      standalone.push(row);
      continue;
    }
    const list = byGroup.get(row.branchGroupId) ?? [];
    list.push(row);
    byGroup.set(row.branchGroupId, list);
  }


  if (byGroup.size === 0) return rows;


  const representatives: ChatThread[] = [...standalone];
  for (const [, members] of byGroup) {
    const activeHit = members.find((m) => m.id === activeThreadId);
    if (activeHit) {
      representatives.push(activeHit);
    } else {
      const latest = [...members].sort((a, b) => b.updatedAt - a.updatedAt)[0];
      representatives.push(latest);
    }
  }


  return representatives.sort((a, b) => b.updatedAt - a.updatedAt);
}


/**
 * 基于原会话在 `userMessageIndex` 处的改写动作，构造干净隔离的兄弟会话基座（不含新的 userMessage，交由提交流程统一追加并流式请求）。
 */
export function buildSiblingBaseThread(
  sourceThread: ChatThread,
  userMessageIndex: number,
  newThreadId: string,
  now: number
): { updatedSource: ChatThread; siblingBase: ChatThread } {
  const groupId = branchGroupOf(sourceThread);
  const updatedSource: ChatThread = sourceThread.branchGroupId
    ? sourceThread
    : { ...sourceThread, branchGroupId: groupId };


  if (userMessageIndex <= 0) {
    const siblingBase: ChatThread = {
      id: newThreadId,
      title: sourceThread.title,
      profileId: sourceThread.profileId,
      ...(sourceThread.botId ? { botId: sourceThread.botId } : {}),
      branchGroupId: groupId,
      sessionKey: sessionKeyOf(newThreadId),
      remoteSessionId: null,
      seedHistoryOnce: false,
      workingDir: sourceThread.workingDir ?? null,
      modelOverride: sourceThread.modelOverride ?? null,
      lastResponseId: null,
      messages: [],
      updatedAt: now,
    };
    return { updatedSource, siblingBase };
  }


  const prevMsg = sourceThread.messages[userMessageIndex - 1];
  const forked = forkThreadAt(updatedSource, prevMsg.id, newThreadId, now);
  return {
    updatedSource,
    siblingBase: {
      ...forked,
      // 保持与原会话一致的干净标题，不在末尾叠叠乐追加"（分支）（分支）"
      title: sourceThread.title,
      branchGroupId: groupId,
    },
  };
}

```
2.5 暖纸画布、人文衬线排版与呼吸轨迹 CSS 规范（src/index.css 增量代码）
在 src/index.css 中追加以下零侵入样式变量与选择器（默认状态不改变任何既有配色与字族）：



```
/* === 1. 画布风格：温润暖纸 (Claude Editorial Warm Paper) === */
:root[data-surface="warm"] main {
  background-color: rgba(250, 249, 245, 0.96) !important;
}
:root[data-surface="warm"] [data-sidebar-shell="pinned"] {
  background-color: rgba(243, 241, 234, 0.88) !important;
}
:root[data-surface="warm"] [data-composer-card] {
  background-color: #ffffff;
  border-color: rgba(31, 30, 27, 0.11);
}
:root[data-surface="warm"] [data-user-bubble] {
  background-color: #efece4 !important;
  color: #1f1e1b !important;
  border: 1px solid rgba(31, 30, 27, 0.06);
}


:root.dark[data-surface="warm"] main {
  background-color: rgba(25, 24, 22, 0.96) !important;
}
:root.dark[data-surface="warm"] [data-sidebar-shell="pinned"] {
  background-color: rgba(20, 19, 17, 0.90) !important;
}
:root.dark[data-surface="warm"] [data-composer-card] {
  background-color: rgba(34, 33, 30, 0.96);
  border-color: rgba(255, 248, 235, 0.11);
}
:root.dark[data-surface="warm"] [data-user-bubble] {
  background-color: #2b2925 !important;
  color: #f5f3ec !important;
  border: 1px solid rgba(255, 248, 235, 0.08);
}


/* === 2. 回答角色排版：最佳阅读字宽 (68ch) 与可选人文衬线阅读体 === */
.assistant-prose > p,
.assistant-prose > ul,
.assistant-prose > ol,
.assistant-prose > blockquote {
  max-width: 68ch;
}


:root[data-typography="editorial"] .assistant-prose > p,
:root[data-typography="editorial"] .assistant-prose > ul,
:root[data-typography="editorial"] .assistant-prose > ol,
:root[data-typography="editorial"] .assistant-prose > blockquote {
  font-family: "New York", "Iowan Old Style", "Songti SC", "Source Han Serif SC",
    "Hiragino Mincho ProN", Georgia, serif;
  letter-spacing: 0.005em;
}


/* === 3. ExecutionTrace 呼吸感高度折叠过渡 === */
.trace-collapse-grid {
  display: grid;
  grid-template-rows: 0fr;
  opacity: 0;
  transition: grid-template-rows 180ms cubic-bezier(0.2, 0.75, 0.25, 1),
    opacity 150ms ease-out;
}
.trace-collapse-grid[data-expanded="true"] {
  grid-template-rows: 1fr;
  opacity: 1;
}
.trace-collapse-inner {
  overflow: hidden;
  min-height: 0;
}


@media (prefers-reduced-motion: reduce) {
  .trace-collapse-grid {
    transition: none !important;
  }
}

```
第三部分：串行里程碑与 12 项验收标准（AC-E01 ～ AC-E12）
3.1 里程碑切分（M23 ～ M25）
   * Milestone 23（超长粘贴 PASTED 胶囊 + 上下文临界压力微标）：
   * 扩展 ComposerAttachment 支持 kind: "pasted"，落地 src/lib/pastedSnippets.ts、PastedSnippetModal.tsx（挂载于 <main> 外层）、⌘⇧V 原样直贴逃生、用户气泡内折叠卡片与 exportMarkdown.ts 粘贴片段归档；
   * 落地 src/lib/contextPressure.ts 与 <Composer> 底栏右对齐的 ContextPressurePill（< 75% 零像素，>= 75% / >= 90% 两档显影并点击直达 /ctx）。
   * Milestone 24（毫秒级流式滚动脱钩 + 呼吸感轨迹秒表 + 暖纸画布排版）：
   * 升级 MessageList.tsx 接入 src/lib/streamScroll.ts（onWheel / 逆向 scrollTop 瞬时脱钩、24px 重吸附与新提问视口留白锚定）；
   * 升级 ExecutionTrace.tsx 接入实时思考秒表（thinkingStartedAtMs / thinkingDurationMs）与双阶段卸载的 .trace-collapse-grid 阻尼过渡；
   * 在 preferences.ts、public/theme-init.js 与 SettingsModal -> 外观与语言 接入 surfaceStyle（清透原生 / 温润暖纸）与 typographyMode（现代无衬线 / 人文阅读衬线），同时支持 /theme warm 快捷指令。
   * Milestone 25（历史提问原位改写重试与 < 1 / 2 > 无刷屏分支轮播）：
   * 扩展 ChatThread 支持可选 branchGroupId?: string，落地 src/lib/turnVariants.ts；
   * 在 MessageItem.tsx 用户气泡悬停区增加 ✎ 编辑（通过 <main> 外层模态/浮层编辑提交以严守铁律 E2），在存在同源兄弟分支的用户气泡下方渲染 ◀ m / N ▶ 轮播切换器，并在侧栏列表接入 collapseSiblingThreadsForSidebar 防刷屏聚合（删除聚合行时同步清理同组兄弟）。
3.2 验收标准清单（AC-E01 ～ AC-E12）
   1. AC-E01（常态零新增按钮与单一 <textarea> 恒定）：Day-0 首屏 nav,main header button:visible 仍为 0；无论打开 PastedSnippetModal 还是历史提问编辑框，document.querySelectorAll("main textarea").length 始终恒等于 1 且引用不变。
   2. AC-E02（超长粘贴自动折叠与短粘贴零干扰）：粘贴 3 行普通文字直接进入 textarea；粘贴 25 行报错日志自动生成 PASTED · 25 行 胶囊且 textarea 保持为空；按住 Shift（⌘⇧V）粘贴同样 25 行文字则原样直贴进 textarea。
   3. AC-E03（粘贴私钥拦截与 PastedSnippetModal 展开回退）：粘贴含 -----BEGIN RSA PRIVATE KEY----- 的长文本被拦截并提示；点击合法 PASTED 胶囊打开预览框后点击 [展开至输入框]，胶囊消失且正文完整回到 textarea。
   4. AC-E04（用户气泡折叠展示与 /export 完整脱敏导出）：带 PASTED 胶囊发送后，用户气泡上方渲染紧凑 [PASTED] 卡片可点击展开/收起；执行 /export 生成的 Markdown 包含 <details><summary>粘贴片段 折叠块且内部敏感字段已被 [已隐藏敏感内容] 脱敏。
   5. AC-E05（流式输出毫秒级上滚脱钩）：模拟高频流式 text_delta 连续注入期间，在 MessageList 派发一次 wheel（deltaY: -18，位移仅 ~20px，远小于旧版 90px），断言后续 10 帧 text_delta 注入期间 scrollTop 保持恒定不被拉回底部，且 回到底部 微钮立即可见。
   6. AC-E06（暖纸画布与人文衬线无刷新热切换）：在 SettingsModal 切换至 温润暖纸 与 人文阅读衬线（或输入 /theme warm），<html> 立即挂载 data-surface="warm" 与 data-typography="editorial"，浅色主舞台变为 #FAF9F5、深色主舞台变为 #191816，代码块仍保持等宽字体不受衬线影响；恢复默认 neutral 后所有既有视觉回归断言 100% 通过。
   7. AC-E07（上下文压力微标阈值显影）：上下文占用为 40% 时输入框底栏不渲染压力微标；占用达 78% 时浮现琥珀色 78% 微标，达 92% 时变为珊瑚红预警微标，点击直接打开 ContextBreakdownModal。
   8. AC-E08（思考秒表与折叠态零子节点残留）：流式 reasoning_delta 阶段轨迹标题实时显示思考秒数，完成后定格为 已思考 Ns；折叠态及收起动画完成后 [data-subagents] DOM 节点计数严格为 0。
   9. AC-E09（历史提问原位编辑创建隔离分支）：在已有 2 轮问答的会话中点击第 2 轮用户气泡的 ✎ 编辑 修改问题并提交，断言原会话第 2 轮回答毫发无损，新回答写入同 branchGroupId 的新兄弟会话并携带第 1 轮历史上下文。
   10. AC-E10（< 1 / 2 > 原位轮播切换）：改写完成后第 2 轮用户气泡下方出现 ◀ 2 / 2 ▶，点击 ◀ 立即切回 1 / 2 展示原提问与原回答，再点 ▶ 切回 2 / 2 新提问与新回答。
   11. AC-E11（侧栏兄弟会话防刷屏聚合与显式 /fork 区分）：原位改写 3 次后，左侧 WorkspaceSidebar 会话列表中该对话依然只占 1 行；而在回答底部点击 [分支]（/fork）仍照常在侧栏新增一条独立的 （分支） 会话行。
   12. AC-E12（全量 Rust + 前端单测 + 浏览器回归大满贯）：新增 pastedSnippets.test.mjs、streamScroll.test.mjs、contextPressure.test.mjs、turnVariants.test.mjs 与 tests/editorial_craft_browser.py（纳入 tests/run_all.py），全套 CI 门禁 100% 绿灯。
第四部分：直接复制给 GPT-6.3 Astra 的实施提示词
将本文档导出保存为仓库内的 docs/22-V085-EDITORIAL-CRAFT.md 后，直接复制以下指令发给 gpt-6.3-astra 执行：请完整阅读 docs/22-V085-EDITORIAL-CRAFT.md，无条件遵守第 0 节的 8 条防越界与防回归铁律（E1 ～ E8），串行执行 Milestone 23 → Milestone 24 → Milestone 25 交付 Dermes v0.8.5 前端交互质感精修：


   1. M23（超长粘贴 PASTED 胶囊 + 上下文临界压力微标）：落地 src/lib/pastedSnippets.ts 与挂载于 <main> 外层的 PastedSnippetModal.tsx（粘贴 >=18 行 或 >=1200 字 自动折叠为 PASTED 胶囊、拦截 PEM 私钥、支持 ⌘⇧V 原样直贴、用户气泡可展开卡片与 /export <details> 脱敏归档）；落地 src/lib/contextPressure.ts，仅在会话上下文占用 >=75% / >=90% 时于 <Composer> 底栏右侧浮现可点击直达 /ctx 的压力微标；
   2. M24（毫秒级流式滚动脱钩 + 呼吸轨迹秒表 + 暖纸画布排版）：升级 MessageList.tsx 接入 src/lib/streamScroll.ts（onWheel deltaY < -2 或逆向滚动 >4px 0ms 瞬时脱钩、<=24px 重吸附、新提问底部留白平滑锚定）；升级 ExecutionTrace.tsx 增加实时思考秒表与折叠后彻底卸载内部子树的 .trace-collapse-grid 阻尼过渡；在 SettingsModal -> 外观与语言 与 public/theme-init.js 接入可选的 温润暖纸 (warm) 色板（#FAF9F5 / #191816）与 人文阅读衬线 (editorial)（默认保持 neutral + sans 保证既有视觉回归 100% 兼容）；
   3. M25（历史提问原位改写重试与 < 1 / 2 > 无刷屏分支轮播）：落地 src/lib/turnVariants.ts，支持在可写已完成用户气泡悬停点 ✎ 编辑（编辑器挂载于 <main> 外层以保证 document.querySelectorAll('main textarea').length === 1 恒成立），复用 forkThreadAt 创建共享 branchGroupId 的隔离兄弟会话，在分叉用户气泡下方渲染 ◀ m / N ▶ 原位轮播器，并在侧栏列表通过 collapseSiblingThreadsForSidebar 聚合为单行防止刷屏（保留显式 /fork 行为不变）。


补齐 4 个前端纯逻辑单测文件与 tests/editorial_craft_browser.py（加入 tests/run_all.py），依次跑通 cargo check --all-targets、cargo test、npm test、npx tsc --noEmit && npm run build 与 python3 tests/run_all.py，逐项核验 AC-E01 ～ AC-E12 全部零错误通过后提交汇报。
