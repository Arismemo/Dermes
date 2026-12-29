# Dermes 26：v1.1.0 视觉光影与工程走查微手感精修（半透明暖纸毛玻璃 · 自适应代码表面与长代码吸顶折叠 · 图片 Lightbox · 行内词级 Diff 直跳 · 空白按 ↑ 秒改上轮 · 多显示器窗口记忆）详细设计与实施文档（GPT-6.3 Astra 专版）

## 阶段定位与前置基线声明：

1. 本文档（Doc 26）承接《Dermes 25：v1.0.1 正式版无死角收口》，定义 Dermes v1.1.0（Milestone 34 ～ Milestone 36） 的视觉光影通透度、代码审阅精度与原生肌肉记忆打磨方案。
2. 前置门禁硬要求：必须在 v1.0.1（全量三语清零、test_i18n_coverage.py 静态门禁与 codeFence.ts 纯文本围栏分流均已绿灯）基础上启动施工。本阶段所有新增 UI 文案必须 100% 写入 src/lib/strings/ 三语字典，严禁出现任何裸写中文字符串。
3. 设计信条：保持 0 新增常驻顶栏/侧栏/输入框按钮，让每一次看代码、放大报错图、点开文件 Diff、按 ↑ 改上一句 Prompt、以及在双显示器上重启应用，都拥有一气呵成的 macOS 原生精品体感。

## 0. v1.1.0 专属八条防越界与防回归铁律（Guardrails V1 ～ V8）
gpt-6.3-astra 在实施本阶段时，必须无条件遵守以下 8 条铁律：

1. 铁律 V1（暖纸模式 main 精确色值保护与侧栏毛玻璃透光令）：
   * tests/editorial_craft_browser.py 第 104 行与第 109 行明确断言暖纸模式下 main 的背景色为 rgb(250, 249, 245)（#faf9f5）与深色 rgb(25, 24, 22)（#191816）！因此 :root[data-surface="warm"] main 与 :root.dark[data-surface="warm"] main 的背景色值严禁改动（保持主阅读纸面纯粹不花哨）。
   * 毛玻璃透光升级精确作用于固定侧栏 [data-sidebar-shell="pinned"]（浅色暖纸改为 rgba(243, 241, 234, 0.80)，深色暖纸改为 rgba(20, 19, 17, 0.85)）与浮动抽屉 [data-sidebar-shell="floating"]，让底层 window-vibrancy 的 NSVisualEffectMaterial::Sidebar 光影自然透出；同时通过 CSS @starting-style 统一全应用 `<dialog>` 模态框的 130ms 微缩放阻尼入场（prefers-reduced-motion: reduce 下归零）。
2. 铁律 V2（自适应代码表面、长代码粘性顶栏与 ⌘F 检索不遮蔽令）：
   * 浅色暖纸模式（:root:not(.dark)[data-surface="warm"]）下，CodeBlock 自动切换为柔和低眩光的暖亚麻代码表面（背景 #F3EFE6、顶栏 #EAE4D7、配合 themes.github 或高对比深墨色 token 主题），彻底消除暖白纸面上突兀的大黑块；默认 neutral 主题与全部深色模式保持经典深邃暗色代码面板不变。
   * 代码块顶栏启用 sticky top-0 z-10；对于超过 36 行 的超长代码块，仅采用 max-height 内部滚动或视觉渐隐提示，严禁把后半段代码从 DOM 中移除！这样既能让长回答保持紧凑，又能保证 ConversationFindBar（⌘F）的 textRuns 100% 搜到长代码块内部的每一行并通过 reveal() 自动滚入视野！
3. 铁律 V3（图片 Lightbox 严格内联源校验与分层 Esc 令）：
   * 点击用户气泡附图（img[alt="attachment"]）或回答内联图片（classifyMarkdownImage 判定为 "inline" 的 data:image/* / blob: 图片）时，通过 createPortal(..., document.body) 打开 `<dialog data-image-lightbox>` 原位大图检视器（支持 1x ～ 4x 缩放、双击复位与拖拽平移）。
   * 安全与兼容红线：绝不为外部 http(s):// 图片打开 Lightbox（继续走 Doc 19 的安全外链胶囊）；聊天流中原有的 `<img alt="attachment">` 元素属性与 DOM 结构保持 100% 不变（保护 tests/security_browser.py L157–159）；Lightbox 打开时按 Esc 仅关闭大图，绝不穿透触发 cancel_stream。
4. 铁律 V4（WalkthroughCard 文件点击深跳与行内词级 Diff 有界复杂度令）：
   * 点击 WalkthroughCard 中的任意变更文件名，直接打开 RollbackSheet 并自动选中对应的文件条目（支持路径后缀匹配，如 turn.rs 匹配 src-tauri/src/native_gateway/turn.rs）。
   * 升级 RollbackSheet Diff 视图支持旧/新双栏行号与行内词级差异高亮（Intra-line Word Diff），以及 [ / ] 键快速切换上/下一个变更文件；当单行长度超过 400 字符或相邻增删块超过 32 行时，自动跳过词级切分退回整行着色，确保 200KB 大 Diff 0 卡顿，且两步恢复许可 permit 校验逻辑一字不改！
5. 铁律 V5（空白输入框按 ↑ 秒改上一轮提问防误触令）：
   * 在 `<Composer>` 的 textarea 按下裸 ArrowUp（无修饰键、非 isComposing）触发"编辑上一轮用户提问"必须同时满足 6 个严苛前置条件：
① input === ""（输入框完全为空）；② attachments.length === 0 且无待发引用/批注芯片；③ @ 补全与句首 / 菜单均未打开；④ !isStreaming && !readOnly && !sendBlocked；⑤ 当前会话存在至少一条通过 editableTurn(thread, idx) 校验的用户提问；⑥ 当前无任何 `<dialog[open]>` 打开。
   * 触发后直接复用 TurnVariants 的 `<main>` 外层 `<dialog>` 编辑器（确保 document.querySelectorAll("main textarea").length === 1 恒成立）。
6. 铁律 V6（多显示器安全窗口几何恢复与 Day-0 首屏侧栏收起保护令）：
   * Rust 端持久化窗口坐标与尺寸至 ~/.config/dermes/window-state.json（0600），冷启动恢复前必须与当前 window.available_monitors() 做矩形交集校验：若标题栏区域没有至少 120 × 40 逻辑像素落在任一有效显示器内（例如用户拔掉了公司外接显示器回到家里单屏打开），立即丢弃旧坐标并在当前主显示器安全居中！
   * 前端记忆 sidebarPinned 状态时，仅当当前节点已存在历史会话或多专家分身（canUnlockHistoryNav / sidebarReachable 为真）时才生效；Day-0 空历史单分身状态下强制保持收起，确保 tests/workspace_browser.py 的 landing 首屏 0 按钮测试 100% 通过！
7. 铁律 V7（全量三语词条同步令）：
   * 新增的词条（如展开/折叠长代码、关闭大图、缩放复位、双栏行号提示等）必须同步写入 zh / en / ja 并通过 python3 tests/test_i18n_coverage.py。
8. 铁律 V8（零新增第三方依赖与严格 CSP 令）：
   * 词级 Diff、图片缩放平移与窗口几何持久化全部使用项目现有标准库与 Tauri v2 内置 Window API 实现，零新依赖、零内联脚本。

## 第一部分：视觉光影、自适应代码表面与图片 Lightbox 详细实现（Milestone 34）

### 1.1 半透明暖纸毛玻璃、模态框阻尼入场与暖亚麻代码表面（src/index.css）
在 src/index.css 中更新暖纸侧栏透光规则，并新增模态 `<dialog>` 统一 @starting-style 入场过渡：

```css
/* === 暖纸画布：main 保持精确 #faf9f5 / #191816 纯净阅读纸面，侧栏半透明透出 macOS 原生 Vibrancy === */
:root[data-surface="warm"] main {
  background-color: #faf9f5 !important;
}
:root[data-surface="warm"] [data-sidebar-shell="pinned"] {
  background-color: rgba(243, 241, 234, 0.80) !important;
}
:root[data-surface="warm"] [data-sidebar-shell="floating"] {
  background-color: rgba(248, 246, 240, 0.90) !important;
}

:root.dark[data-surface="warm"] main {
  background-color: #191816 !important;
}
:root.dark[data-surface="warm"] [data-sidebar-shell="pinned"] {
  background-color: rgba(20, 19, 17, 0.85) !important;
}
:root.dark[data-surface="warm"] [data-sidebar-shell="floating"] {
  background-color: rgba(28, 27, 24, 0.92) !important;
}

/* === 原生 <dialog> 模态框统一微阻尼入场动效 === */
dialog[open] {
  opacity: 1;
  transform: scale(1) translateY(0);
  transition: opacity 130ms ease-out, transform 150ms cubic-bezier(0.2, 0.8, 0.2, 1);
}
@starting-style {
  dialog[open] {
    opacity: 0;
    transform: scale(0.985) translateY(4px);
  }
}
@media (prefers-reduced-motion: reduce) {
  dialog[open] {
    transition: none !important;
  }
}
```

### 1.2 CodeBlock 浅色暖纸自适应主题与长代码折叠/吸顶（MarkdownRenderer.tsx）
   * 自适应配色感知：在 CodeBlock 中订阅根元素是否处于"浅色暖纸态"（!isDark && surfaceStyle === "warm"，可通过 Context 或 preferences 读取）：
   * 浅色暖纸态：外框采用 bg-[#f3efe6] border-black/[0.08] text-[#24221e]，顶栏 bg-[#eae4d7]/90 backdrop-blur-md border-black/[0.06] text-zinc-600，Highlight 选用 themes.github（纯文本围栏使用 text-[#24221e]）；
   * 其他模式：维持经典 bg-[#1c1c1e] 与 themes.vsDark。
   * 长代码粘性顶栏与 DOM 保活折叠：
   * 顶栏加上 sticky top-0 z-10；
   * 当代码行数 lineCount > 36 时，默认以 max-h-[360px] overflow-y-auto 收纳并在底栏提供一行紧凑开关 [展开全部 N 行] / [收起长代码]（保留完整 `<pre>` 全部行在 DOM 中，使得 ⌘F 页内查找 reveal() 可直接滚动里层容器命中任意隐藏行！）。

### 1.3 新建原位大图检视器：src/components/ImageLightboxModal.tsx（完整可编译源码）

```tsx
import React, { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ZoomIn, ZoomOut, RotateCcw, X } from "lucide-react";
import { useI18n } from "../lib/i18n";

interface ImageLightboxModalProps {
  src: string;
  alt?: string;
  onClose: () => void;
}

export const ImageLightboxModal: React.FC<ImageLightboxModalProps> = ({
  src,
  alt,
  onClose,
}) => {
  const { t } = useI18n();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);

  useLayoutEffect(() => {
    const el = dialogRef.current!;
    el.showModal();
    el.focus({ preventScroll: true });
    return () => el.close();
  }, []);

  const clampScale = (next: number) => Math.min(4, Math.max(0.5, Number(next.toFixed(2))));

  const zoom = (delta: number) => {
    setScale((prev) => {
      const next = clampScale(prev + delta);
      if (next <= 1) setOffset({ x: 0, y: 0 });
      return next;
    });
  };

  const reset = () => {
    setScale(1);
    setOffset({ x: 0, y: 0 });
  };

  return createPortal(
    <dialog
      ref={dialogRef}
      data-image-lightbox

      aria-label={alt || t("lightbox.title")}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        } else if (e.key === "+" || e.key === "=") {
          e.preventDefault();
          zoom(0.25);
        } else if (e.key === "-") {
          e.preventDefault();
          zoom(-0.25);
        } else if (e.key === "0") {
          e.preventDefault();
          reset();
        }
      }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="m-auto w-screen h-screen max-w-none max-h-none bg-transparent p-6 flex flex-col items-center justify-center outline-none backdrop:bg-black/75 backdrop:backdrop-blur-md select-none"
    >
      {/* 顶部悬浮控制胶囊 */}
      <div className="fixed top-5 right-6 z-10 flex items-center gap-1 px-2.5 py-1.5 rounded-full bg-zinc-900/85 text-zinc-100 border border-white/15 shadow-xl text-xs">
        <button
          type="button"
          onClick={() => zoom(-0.25)}
          title={t("lightbox.zoomOut")}
          className="p-1 rounded-full hover:bg-white/15"
        >
          <ZoomOut className="w-3.5 h-3.5" />
        </button>
        <span className="font-mono min-w-[3.2rem] text-center">
          {Math.round(scale * 100)}%
        </span>
        <button
          type="button"
          onClick={() => zoom(0.25)}
          title={t("lightbox.zoomIn")}
          className="p-1 rounded-full hover:bg-white/15"
        >
          <ZoomIn className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={reset}
          title={t("lightbox.reset")}
          className="p-1 rounded-full hover:bg-white/15"
        >
          <RotateCcw className="w-3.5 h-3.5" />
        </button>
        <div className="w-px h-3.5 bg-white/20 mx-0.5" />
        <button
          type="button"
          onClick={onClose}
          aria-label={t("close")}
          className="p-1 rounded-full hover:bg-white/15"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div
        onWheel={(e) => {
          e.preventDefault();
          zoom(e.deltaY < 0 ? 0.2 : -0.2);
        }}
        onDoubleClick={reset}
        onPointerDown={(e) => {
          if (scale <= 1) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          dragRef.current = {
            startX: e.clientX,
            startY: e.clientY,
            origX: offset.x,
            origY: offset.y,
          };
        }}
        onPointerMove={(e) => {
          if (!dragRef.current) return;
          setOffset({
            x: dragRef.current.origX + (e.clientX - dragRef.current.startX),
            y: dragRef.current.origY + (e.clientY - dragRef.current.startY),
          });
        }}
        onPointerUp={() => {
          dragRef.current = null;
        }}
        className={scale > 1 ? "cursor-grab active:cursor-grabbing" : "cursor-zoom-in"}
      >
        <img
          src={src}
          alt={alt || ""}
          draggable={false}
          style={{
            transform: `translate3d(${offset.x}px, ${offset.y}px, 0) scale(${scale})`,
          }}
          className="max-w-[90vw] max-h-[84vh] rounded-xl shadow-2xl object-contain transition-transform duration-75"
        />
      </div>
    </dialog>,
    document.body
  );
};
```

## 第二部分：双栏行号 + 行内词级 Diff 与走查深跳实现（Milestone 35）

### 2.1 新建有界行内词级差异与行号计算库：src/lib/wordDiff.ts（完整源码）

```ts
import type { DiffLine } from "./rollback.ts";

export interface DiffSegment {
  text: string;
  changed: boolean;
}

export interface NumberedDiffLine {
  kind: DiffLine["kind"];
  text: string;
  oldLine: number | null;
  newLine: number | null;
  /** 仅成对修改的 del / add 行带有词级高亮分段，其余行为 undefined 直接整行渲染 */
  segments?: DiffSegment[];
}

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;
const MAX_LINE_LEN_FOR_WORD_DIFF = 400;
const MAX_PAIR_BLOCK_SIZE = 32;

function tokenizeForDiff(body: string): string[] {
  return body.match(/[A-Za-z0-9_]+|\s+|[^\w\s]/g) ?? [body];
}

function mergeSegments(raw: DiffSegment[]): DiffSegment[] {
  const out: DiffSegment[] = [];
  for (const seg of raw) {
    if (!seg.text) continue;
    const prev = out[out.length - 1];
    if (prev && prev.changed === seg.changed) {
      prev.text += seg.text;
    } else {
      out.push({ ...seg });
    }
  }
  return out;
}

/**
 * 对一对相邻的旧行与新行（均不含首字符 '-' / '+'）提取公共前后缀与中间变更段。
 * 时间与空间复杂度严格 O(N)，绝不对超长压缩行做平方级 LCS。
 */
export function computeIntraLinePair(
  oldBody: string,
  newBody: string
): { oldSegments: DiffSegment[]; newSegments: DiffSegment[] } | null {
  if (
    !oldBody ||
    !newBody ||
    oldBody === newBody ||
    oldBody.length > MAX_LINE_LEN_FOR_WORD_DIFF ||
    newBody.length > MAX_LINE_LEN_FOR_WORD_DIFF
  ) {
    return null;
  }

  const a = tokenizeForDiff(oldBody);
  const b = tokenizeForDiff(newBody);

  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
    prefix++;
  }

  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }

  // 若两行完全没有任何公共锚点 token（例如整行彻底重写），不做词级加深以免视觉杂乱
  if (prefix === 0 && suffix === 0) return null;

  const build = (tokens: string[]): DiffSegment[] => {
    const midEnd = tokens.length - suffix;
    return mergeSegments([
      { text: tokens.slice(0, prefix).join(""), changed: false },
      { text: tokens.slice(prefix, midEnd).join(""), changed: true },
      { text: tokens.slice(midEnd).join(""), changed: false },
    ]);
  };

  return {
    oldSegments: build(a),
    newSegments: build(b),
  };
}

/**
 * 为 parseUnifiedDiff 产出的单文件 DiffLine[] 注入旧/新双栏行号与相邻成对词级高亮分段。
 */
export function enrichDiffLines(lines: DiffLine[]): NumberedDiffLine[] {
  let oldNo = 0;
  let newNo = 0;
  const out: NumberedDiffLine[] = lines.map((line) => {
    if (line.kind === "hunk") {
      const m = HUNK_HEADER_RE.exec(line.text);
      if (m) {
        oldNo = Number(m[1]);
        newNo = Number(m[2]);
      }
      return { ...line, oldLine: null, newLine: null };
    }
    if (line.kind === "del") {
      return { ...line, oldLine: oldNo++, newLine: null };
    }
    if (line.kind === "add") {
      return { ...line, oldLine: null, newLine: newNo++ };
    }
    if (line.kind === "context") {
      return { ...line, oldLine: oldNo++, newLine: newNo++ };
    }
    return { ...line, oldLine: null, newLine: null };
  });

  // 扫描连续的 del... 后紧跟等量或近量 add... 的块，按行配对计算词级高亮
  let i = 0;
  while (i < out.length) {
    if (out[i].kind !== "del") {
      i++;
      continue;
    }
    const delStart = i;
    while (i < out.length && out[i].kind === "del") i++;
    const delCount = i - delStart;

    const addStart = i;
    while (i < out.length && out[i].kind === "add") i++;
    const addCount = i - addStart;

    if (
      addCount > 0 &&
      delCount <= MAX_PAIR_BLOCK_SIZE &&
      addCount <= MAX_PAIR_BLOCK_SIZE &&
      delCount === addCount
    ) {
      for (let k = 0; k < delCount; k++) {
        const pair = computeIntraLinePair(
          out[delStart + k].text.slice(1),
          out[addStart + k].text.slice(1)
        );
        if (pair) {
          out[delStart + k].segments = pair.oldSegments;
          out[addStart + k].segments = pair.newSegments;
        }
      }
    }
  }

  return out;
}

/** 按候选文件路径（支持精确匹配或后缀路径匹配）在 Diff 文件列表中定位索引 */
export function matchDiffFileIndex(
  files: { path: string; from?: string }[],
  requestedPath?: string | null
): number {
  if (!requestedPath || files.length === 0) return 0;
  const clean = requestedPath.replace(/^\.?\//, "").trim();
  if (!clean) return 0;

  const exact = files.findIndex((f) => f.path === clean || f.from === clean);
  if (exact >= 0) return exact;

  const suffix = files.findIndex(
    (f) =>
      clean.endsWith("/" + f.path) ||
      f.path.endsWith("/" + clean) ||
      f.path.split("/").pop() === clean.split("/").pop()
  );
  return suffix >= 0 ? suffix : 0;
}
```

### 2.2 WalkthroughCard.tsx 与 RollbackSheet.tsx 深跳联动要点
1. onRollback 回调签名从 () => void 向后兼容升级为 (focusFilePath?: string) => void：
   * 在 WalkthroughCard.tsx 中，展开后的每个变更文件路径 `<li>` 渲染为可点击按钮（点击直接调用 onRollback(filePath)），即使未展开列表，点击单文件摘要或右侧 [审查变更差异] 也能直达对应文件！
2. RollbackSheet.tsx 新增可选 Prop initialFilePath?: string | null：
   * 初次加载 parsed.files 完成时自动通过 matchDiffFileIndex(parsed.files, initialFilePath) 定位目标文件；
   * 代码预览区渲染不可选中的 select-none tabular-nums opacity-45 双栏行号（oldLine / newLine），不影响用户鼠标拖拽仅复制纯净 Diff 代码文本；对含 segments 的字符区间叠加 bg-emerald-500/25 dark:bg-emerald-400/25 rounded-[2px]（新增词）与 bg-red-500/25 dark:bg-red-400/25 rounded-[2px]（删除词）；
   * 在 `<dialog>` 内按 [ / ] 键快速切换上/下一个变更文件。

## 第三部分：空白输入框按 ↑ 秒改上轮与多显示器安全窗口记忆（Milestone 36）

### 3.1 `<Composer>` 空白按 ↑ 秒调上一轮提问微调
1. TurnVariants.tsx 不仅渲染每条消息底部的悬停 ✎ 编辑 按钮，同时支持受控触发（由 App.tsx 维护 editingTurnIndex: number | null 或通过回调 onEditLastUserTurn 打开最后一条满足 editableTurn(currentThread, idx) 的 RewriteDialog）。
2. 在 src/components/Composer.tsx 的 handleKeyDown 中（位于 slash.handle 与 popoverOpen 分支之后）：

```tsx
if (
  e.key === "ArrowUp" &&
  !e.metaKey &&
  !e.ctrlKey &&
  !e.altKey &&
  !e.shiftKey &&
  input.length === 0 &&
  attachments.length === 0 &&
  !draft.quotes?.length &&
  !draft.planAnnotations?.length &&
  !isStreaming &&
  !readOnly &&
  !sendBlocked &&
  onEditLastTurn
) {
  if (onEditLastTurn()) {
    e.preventDefault();
    return;
  }
}
```

### 3.2 新建多显示器安全窗口几何持久化模块：src-tauri/src/window_state.rs（完整可编译源码）

```rust
//! 跨重启保存与恢复主窗口位置和尺寸，具备多显示器拔插防悬空自愈保护。
use serde::{Deserialize, Serialize};
use std::fs;
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};

const MIN_WIDTH: f64 = 680.0;
const MIN_HEIGHT: f64 = 460.0;
const MIN_VISIBLE_TITLEBAR_W: f64 = 120.0;
const MIN_VISIBLE_TITLEBAR_H: f64 = 40.0;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedWindowBounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Copy)]
pub struct MonitorRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

pub fn state_file_path() -> PathBuf {
    crate::config::config_file_path()
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join("window-state.json")
}

/// 校验保存的窗口矩形在当前可用显示器集合上是否安全可见：
/// - 宽高满足最小窗口约束；
/// - 窗口顶部 44px 标题栏拖拽区与至少一块显示器存在 >= 120x40 的交集（防止拔掉外接屏后窗口丢在屏幕外无法拖回）。
pub fn sanitize_bounds_for_monitors(
    saved: &SavedWindowBounds,
    monitors: &[MonitorRect],
) -> Option<SavedWindowBounds> {
    if !saved.x.is_finite()
        || !saved.y.is_finite()
        || !saved.width.is_finite()
        || !saved.height.is_finite()
        || saved.width < MIN_WIDTH
        || saved.height < MIN_HEIGHT
        || monitors.is_empty()
    {
        return None;
    }

    let title_left = saved.x;
    let title_right = saved.x + saved.width;
    let title_top = saved.y;
    let title_bottom = saved.y + 44.0;

    for m in monitors {
        let ix_left = title_left.max(m.x);
        let ix_right = title_right.min(m.x + m.width);
        let ix_top = title_top.max(m.y);
        let ix_bottom = title_bottom.min(m.y + m.height);

        if ix_right - ix_left >= MIN_VISIBLE_TITLEBAR_W
            && ix_bottom - ix_top >= MIN_VISIBLE_TITLEBAR_H
        {
            let clamped_w = saved.width.min(m.width).max(MIN_WIDTH);
            let clamped_h = saved.height.min(m.height).max(MIN_HEIGHT);
            return Some(SavedWindowBounds {
                x: saved.x,
                y: saved.y.max(m.y),
                width: clamped_w,
                height: clamped_h,
            });
        }
    }
    None
}

pub fn load_bounds_at(path: &Path) -> Option<SavedWindowBounds> {
    let meta = fs::symlink_metadata(path).ok()?;
    if meta.file_type().is_symlink() || !meta.is_file() || meta.len() > 4096 {
        return None;
    }
    let raw = fs::read_to_string(path).ok()?;
    serde_json::from_str(&raw).ok()
}

pub fn save_bounds_at(path: &Path, bounds: &SavedWindowBounds) -> Result<(), String> {
    let Some(parent) = path.parent() else {
        return Err("invalid path".into());
    };
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let tmp = parent.join(format!(".window-state.{}.tmp", std::process::id()));
    let json = serde_json::to_vec_pretty(bounds).map_err(|e| e.to_string())?;
    {
        use std::io::Write;
        let mut f = fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW)
            .open(&tmp)
            .map_err(|e| e.to_string())?;
        f.write_all(&json).and_then(|_| f.sync_all()).map_err(|e| e.to_string())?;
    }
    fs::rename(&tmp, path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        e.to_string()
    })
}
```

在 src-tauri/src/lib.rs 的 .setup(|app| ...) 中读取 window_state::state_file_path() 并结合 window.available_monitors() 校验通过后调用 window.set_size 与 window.set_position；在 WindowEvent::CloseRequested / RunEvent::Exit 时采集当前逻辑坐标并调用 save_bounds_at 落盘。

## 第四部分：12 项验收标准（AC-V110-01 ～ AC-V110-12）
1. AC-V110-01（暖纸主舞台色值零回归与侧栏半透明生效）：editorial_craft_browser.py 中 main 的 rgb(250, 249, 245) 与 rgb(25, 24, 22) 断言 100% 原样通过，同时 [data-sidebar-shell="pinned"] 在暖纸模式下具备 < 1 的 alpha 半透明通道。
2. AC-V110-02（浅色暖纸自适应代码表面）：切换到浅色 + 温润暖纸模式时，[data-code-block] 自动呈现浅暖亚麻底色（非 #1c1c1e 纯黑块），切回 neutral 或深色模式恢复深色代码底色。
3. AC-V110-03（长代码粘性顶栏与 ⌘F 穿透检索）：输出 60 行代码块时默认收纳在限高滚动区内且提供 [展开全部 60 行] 开关；未点击展开时按 ⌘F 搜索第 55 行的变量名，依然能准确命中 1/1 并自动把代码块内部滚动到第 55 行可见位置。
4. AC-V110-04（图片原位 Lightbox 放大缩放与分层 Esc）：点击用户气泡附图或内联 Base64 图片弹出 `<dialog data-image-lightbox>`，滚轮/+ 键可放大至 125%+，按 0 或双击复位 100%；后台流式输出期间按第一次 Esc 仅关闭 Lightbox，cancel_stream 调用次数为 0。
5. AC-V110-05（外部远程图片绝不进入 Lightbox）：点击回答中的 https://example.com/chart.png 外链图片胶囊仍调用 open_external_url，绝不加载进 ImageLightboxModal（security_browser.py 100% 通过）。
6. AC-V110-06（WalkthroughCard 点击文件名直跳 RollbackSheet 对应文件）：在本轮变更了 a.ts 与 src/b.rs 的回答上展开 WalkthroughCard 并点击 src/b.rs，RollbackSheet 打开后自动高亮选中第 2 个文件 src/b.rs，按 [ 键切回 a.ts。
7. AC-V110-07（双栏行号与有界行内词级 Diff）：RollbackSheet 准确展示旧/新行号列（且复制代码文本时不混入行号数字），单行修改 - const port = 8641; / + const port = 8642; 中仅 8641 与 8642 获得词级加深高亮；喂入 600 字符超长单行时自动跳过词级切分不卡顿。
8. AC-V110-08（空白输入框按 ↑ 秒调上一轮提问改写）：在已完成 1 轮问答的可写会话中，当 `<Composer>` 为空时按 ArrowUp，立即弹出最后一条用户提问的改写对话框，且 `<main>` 内 textarea 数量保持为 1；当输入框有文字或 @ / / 浮层打开时按 ArrowUp 保持原有光标/菜单移动行为绝不误触发。
9. AC-V110-09（多显示器窗口几何防悬空恢复）：window_state.rs 单测验证：当保存坐标位于 (2200, 120) 的外接副屏、而下次传入的显示器列表仅有 (0, 0, 1512, 982) 主屏时，sanitize_bounds_for_monitors 返回 None 安全放弃越界坐标；双屏仍在时精准恢复原坐标。
10. AC-V110-10（侧栏固定状态记忆且不污染 Day-0 空首屏）：有历史会话时固定侧栏并刷新页面，侧栏自动恢复固定展开态；但在 window.dayZero = true 空会话单分身首屏下仍保持收起，workspace_browser.py 的 landing 0 按钮断言 100% 通过。
11. AC-V110-11（全量三语门禁零违规）：python3 tests/test_i18n_coverage.py 与 python3 tests/test_docs.py（全仓六处版本号对齐 1.1.0）全部通过。
12. AC-V110-12（全套 Rust + 前端 + 25+ 浏览器套件大满贯）：新增 wordDiff.test.mjs、window_state.rs 单测与 tests/visual_diff_craft_browser.py（登记入 tests/run_all.py），全套 CI 门禁一次绿灯。

## 第五部分：直接复制给 GPT-6.3 Astra 的启动提示词
将本文档导出保存为仓库内的 docs/26-V110-VISUAL-DIFF-CRAFT.md 后，在 v1.0.1 验收完成后直接复制以下指令发给 gpt-6.3-astra：v1.0.1 收口补丁已验收通过。现在请完整阅读 docs/26-V110-VISUAL-DIFF-CRAFT.md，严格遵守第 0 节的 8 条铁律（V1 ～ V8），串行执行 Milestone 34 → Milestone 35 → Milestone 36 交付 Dermes v1.1.0 视觉光影与工程走查微手感精修：

1. M34（半透明暖纸毛玻璃 + 自适应代码表面 + 图片 Lightbox）：保持暖纸模式下 main 的 #faf9f5 / #191816 色值不变以兼容 editorial_craft_browser.py，将侧栏 [data-sidebar-shell] 升级为半透明暖亚麻透光涂层，并用 @starting-style 统一全应用 `<dialog>` 的 130ms 阻尼入场；升级 CodeBlock 在浅色暖纸下自适应切换为低眩光暖亚麻代码主题，支持粘性吸顶顶栏与 >36 行 DOM 保活限高展开（确保 ⌘F 穿透检索正常）；落地挂载于 `<main>` 外层的 ImageLightboxModal.tsx（仅服务用户气泡附图与安全内联图片，支持滚轮/按键缩放与分层 Esc）；
2. M35（WalkthroughCard 文件点击深跳 + 双栏行号与行内词级 Diff）：新建 src/lib/wordDiff.ts（enrichDiffLines 双栏行号、有界 O(N) 相邻成对行内词级高亮分段、matchDiffFileIndex 路径匹配）；升级 WalkthroughCard.tsx 支持点击具体变更文件名直接打开 RollbackSheet.tsx 并自动定位该文件，支持 [ / ] 键盘快速切文件（保持两步恢复 permit 契约完全不变）；
3. M36（空白输入框按 ↑ 秒改上轮 + 多显示器安全窗口几何记忆）：在 Composer.tsx 满足 6 项空态无冲突条件时按裸 ArrowUp 直接唤起最后一条可编辑提问的改写弹窗（保持 main textarea 唯一性）；新建 src-tauri/src/window_state.rs 实现带多显示器有效交集自愈校验的窗口位置尺寸持久化，并在非 Day-0 有会话态下记忆 sidebarPinned 状态，将全仓版本号推进至 1.1.0 并更新 CHANGELOG.md。

所有新增文案必须同步写入 zh / en / ja 三语字典并通过 test_i18n_coverage.py。补齐 wordDiff.test.mjs、window_state.rs 单测与 tests/visual_diff_craft_browser.py（加入 tests/run_all.py），完整跑通 cargo check --all-targets、cargo test、npm test、npx tsc --noEmit && npm run build 与 python3 tests/run_all.py，核验 AC-V110-01 ～ AC-V110-12 全部通过后提交汇报。
