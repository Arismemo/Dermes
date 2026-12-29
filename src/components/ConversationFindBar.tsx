import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Search, X } from "lucide-react";
import { useI18n } from "../lib/i18n";
import { findInChunks } from "../lib/findText";

const ALL = "dermes-find";
const ACTIVE = "dermes-find-active";
const MAX_MATCHES = 2000;
/** 命中离消息区上下边缘不足这么多就滚动，上边缘还要让出查找条的高度 */
const MARGIN = 52;

/** 这些标签不打断一行文字，命中可以跨过它们；其余标签都算段落边界 */
const INLINE = new Set(["SPAN", "A", "CODE", "EM", "STRONG", "DEL", "B", "I", "S", "U", "SUB", "SUP", "KBD", "MARK", "SMALL"]);

/** 消息区里可选中的文字，按"连续的一段"分组。按钮和不可选的标签（代码块标题栏）不参与查找 */
function textRuns(list: HTMLElement): Text[][] {
  const runs: Text[][] = [];
  let run: Text[] = [];
  const cut = () => {
    if (run.length) runs.push(run);
    run = [];
  };
  const visit = (node: Node, selectable: boolean) => {
    if (node instanceof Text) {
      if (selectable && node.data) run.push(node);
      return;
    }
    if (!(node instanceof HTMLElement)) return;
    const inline = INLINE.has(node.tagName);
    if (!inline) cut();
    if (node.tagName !== "BUTTON" && !node.classList.contains("select-none")) {
      const inside = selectable || node.classList.contains("selectable-text");
      node.childNodes.forEach((child) => visit(child, inside));
    }
    if (!inline) cut();
  };
  visit(list, false);
  cut();
  return runs;
}

function findRanges(list: HTMLElement, query: string): Range[] {
  const ranges: Range[] = [];
  for (const run of textRuns(list)) {
    for (const { start, end } of findInChunks(run.map((node) => node.data), query, MAX_MATCHES - ranges.length)) {
      const range = document.createRange();
      range.setStart(run[start.chunk], start.offset);
      range.setEnd(run[end.chunk], end.offset);
      ranges.push(range);
    }
    if (ranges.length >= MAX_MATCHES) break;
  }
  return ranges;
}

const canHighlight = () =>
  typeof CSS !== "undefined" && "highlights" in CSS && typeof Highlight === "function";

function clearHighlights() {
  if (!canHighlight()) return;
  CSS.highlights.delete(ALL);
  CSS.highlights.delete(ACTIVE);
}

function highlight(ranges: Range[], index: number) {
  clearHighlights();
  if (!ranges.length || !canHighlight()) return;
  CSS.highlights.set(ALL, new Highlight(...ranges));
  const active = new Highlight(ranges[index]);
  active.priority = 1;
  CSS.highlights.set(ACTIVE, active);
}

/** 把命中移到看得见的地方：先动里层可滚动的代码块、工具输出，再动消息区 */
function reveal(list: HTMLElement, range: Range, center = false) {
  const card = range.startContainer.parentElement?.closest<HTMLDetailsElement>("details[data-pasted]");
  if (card) card.open = true;
  for (let el = range.startContainer.parentElement; el && el !== list; el = el.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(el);
    if (!/auto|scroll/.test(overflowX + overflowY)) continue;
    const hit = range.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    if (hit.left < box.left || hit.right > box.right) el.scrollLeft += hit.left - box.left - box.width / 2;
    const header = el.hasAttribute("data-code-scroll") ? el.firstElementChild?.clientHeight ?? 0 : 0;
    if (hit.top < box.top + header || hit.bottom > box.bottom) el.scrollTop += hit.top - box.top - box.height / 2;
  }
  const hit = range.getBoundingClientRect();
  const box = list.getBoundingClientRect();
  if (!hit.height || (!center && hit.top >= box.top + MARGIN && hit.bottom <= box.bottom - MARGIN)) return;
  // 直接跳过去，不用平滑滚动：WebKit 在页面随后有更新时会丢掉动画，
  // 消息区也会在滚动经过底部附近时自动贴底，两者都让命中停在视野外
  list.scrollTo({ top: list.scrollTop + hit.top - box.top - (box.height - hit.height) / 2, behavior: "auto" });
  // 生成中消息区会跟着新文字滚到底。scroll 事件要到下一帧才派发，等不到它就可能被拉回去，
  // 所以立刻通知消息区：用户已经往上看了
  list.dispatchEvent(new Event("scroll"));
}

/** 给全局快捷键用的入口 */
export interface FindHandle {
  isOpen: () => boolean;
  /** 已经打开时重新聚焦输入框并全选 */
  open: () => void;
  openWithQuery: (initialQuery: string, options?: { stealFocus?: boolean; targetMessageId?: string }) => void;
  close: () => void;
  step: (delta: 1 | -1) => void;
}

interface Props {
  handleRef: React.RefObject<FindHandle | null>;
  /** 消息区的滚动容器。换会话时 MessageList 会重建，里面的元素随之更换 */
  listRef: React.RefObject<HTMLElement | null>;
  /** 有没有可查的消息。变成没有时查找条自己关掉 */
  available: boolean;
}

/**
 * 开关状态留在这里而不放进 App：App 每次渲染都会重建消息里的 Markdown 节点，
 * 按一下 ⌘F 不该动到它们。
 */
export const ConversationFindBar: React.FC<Props> = ({ handleRef, listRef, available }) => {
  // 0 是关着，每按一次 ⌘F 加一
  const [focusSeq, setFocusSeq] = useState(0);
  const [preset, setPreset] = useState<{ query: string; stealFocus: boolean; targetMessageId?: string }>();
  const stepRef = useRef<FindHandle["step"] | null>(null);
  const open = available && focusSeq > 0;
  const close = () => { setPreset(undefined); setFocusSeq(0); };
  useLayoutEffect(() => {
    handleRef.current = {
      isOpen: () => open,
      open: () => {
        if (!available) return;
        setPreset(undefined);
        setFocusSeq(n => n + 1);
      },
      openWithQuery: (query, options) => {
        if (!available) return;
        setPreset({ query, stealFocus: options?.stealFocus !== false, targetMessageId: options?.targetMessageId });
        setFocusSeq(n => n + 1);
      },
      close,
      step: (delta) => stepRef.current?.(delta),
    };
    return () => { handleRef.current = null; };
  });
  useEffect(() => { if (!available) close(); }, [available]);
  return open ? <FindBar preset={preset} listRef={listRef} stepRef={stepRef} focusSeq={focusSeq} onClose={close} /> : null;
};

interface BarProps {
  listRef: React.RefObject<HTMLElement | null>;
  stepRef: React.RefObject<FindHandle["step"] | null>;
  focusSeq: number;
  preset?: { query: string; stealFocus: boolean; targetMessageId?: string };
  onClose: () => void;
}

/**
 * 页内查找条。只在 Range 上着色，从不改动消息的 DOM，否则 React 更新时会找不到自己的节点。
 * Esc 由 useGlobalShortcuts 统一处理，焦点不在查找条里也能先关掉它。
 */
const FindBar: React.FC<BarProps> = ({ listRef, stepRef, focusSeq, preset, onClose }) => {
  const { t } = useI18n();
  const barRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  // 选词期间输入框里是拼音，等上屏了再查
  const [query, setQuery] = useState("");
  const [list, setList] = useState<HTMLElement | null>(null);
  const [total, setTotal] = useState(0);
  const [index, setIndex] = useState(0);
  const found = useRef<{ ranges: Range[]; index: number }>({ ranges: [], index: 0 });
  const revealedQuery = useRef("");
  // 没有 Highlight API 时用选区代替。选区离开输入框后光标位置要记下来，继续打字前放回去
  const caret = useRef<[number, number] | null>(null);
  const ownSelection = useRef(false);

  // 消息区可能晚于查找条挂载，或随会话更换，每次渲染后核对一次
  useEffect(() => setList(listRef.current));

  useLayoutEffect(() => {
    const prior = document.activeElement;
    const bar = barRef.current;
    return () => {
      if (ownSelection.current) window.getSelection()?.removeAllRanges();
      // 焦点已经被用户移到别处就不抢回来
      if (bar?.contains(document.activeElement) && prior instanceof HTMLElement && prior.isConnected) {
        prior.focus({ preventScroll: true });
      }
    };
  }, []);
  useLayoutEffect(() => {
    if (preset) {
      setText(preset.query);
      setQuery(preset.query);
      revealedQuery.current = "";
      if (!preset.stealFocus) return;
    }
    inputRef.current?.focus({ preventScroll: true });
    inputRef.current?.select();
  }, [focusSeq]);

  const restoreCaret = () => {
    if (caret.current) inputRef.current?.setSelectionRange(...caret.current);
    caret.current = null;
  };
  const selectInstead = (range: Range) => {
    const input = inputRef.current;
    const selection = window.getSelection();
    if (canHighlight() || !selection) return;
    const typing = !!input && document.activeElement === input;
    if (typing) caret.current ??= [input.selectionStart ?? 0, input.selectionEnd ?? 0];
    selection.removeAllRanges();
    selection.addRange(range);
    ownSelection.current = true;
    if (typing && document.activeElement !== input) input.focus({ preventScroll: true });
  };

  const show = (ranges: Range[], next: number) => {
    found.current = { ranges, index: next };
    highlight(ranges, next);
    setTotal(ranges.length);
    setIndex(next);
  };
  const goTo = (next: number, center = false) => {
    const { ranges } = found.current;
    show(ranges, next);
    selectInstead(ranges[next]);
    if (list) reveal(list, ranges[next], center);
  };

  useLayoutEffect(() => {
    if (!list || list !== listRef.current || !query) {
      revealedQuery.current = "";
      show([], 0);
      return;
    }
    const ranges = findRanges(list, query);
    let initialIndex = 0;
    if (preset?.query === query && preset.targetMessageId && ranges.length) {
      const targetIdx = ranges.findIndex(
        (range) =>
          range.startContainer.parentElement
            ?.closest("[data-message-id]")
            ?.getAttribute("data-message-id") === preset.targetMessageId
      );
      if (targetIdx >= 0) initialIndex = targetIdx;
    }
    show(ranges, initialIndex);
    // 只有换了关键词或指定了目标消息才跳过去；换会话或内容更新不动用户的阅读位置
    if (revealedQuery.current !== query && found.current.ranges.length) goTo(initialIndex, preset?.query === query);
    revealedQuery.current = query;

    // React 改写文本节点时，落在上面的 Range 会塌掉。观察器的回调在绘制之前执行，在这里补上才不会闪。
    // 流式文字本来就按帧合并，所以每帧最多重算一次
    const observer = new MutationObserver(() => {
      const { ranges: before, index: at } = found.current;
      const current = before[at];
      const ranges = findRanges(list, query);
      const same = current ? ranges.findIndex((range) =>
        range.startContainer === current.startContainer && range.startOffset === current.startOffset) : -1;
      show(ranges, same !== -1 ? same : Math.max(0, Math.min(at, ranges.length - 1)));
    });
    observer.observe(list, { subtree: true, childList: true, characterData: true });
    return () => {
      observer.disconnect();
      clearHighlights();
    };
  }, [list, query, preset]);

  const step = (delta: 1 | -1) => {
    const { ranges, index: at } = found.current;
    if (ranges.length) goTo((at + delta + ranges.length) % ranges.length);
  };
  useLayoutEffect(() => {
    stepRef.current = step;
    return () => { stepRef.current = null; };
  });

  const button = "p-1 rounded-md text-zinc-500 dark:text-zinc-400 hover:bg-black/[0.05] dark:hover:bg-white/[0.08] disabled:opacity-30";
  return (
    <div className="relative z-30 h-0 shrink-0">
      <div
        ref={barRef}
        role="search"
        aria-label={t("shortcut.find")}
        data-find-bar
        className="absolute right-4 top-1 flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-white/95 dark:bg-zinc-900/95 backdrop-blur-xl shadow-lg border border-black/[0.08] dark:border-white/[0.12] text-xs select-none"
      >
        <Search className="w-3.5 h-3.5 text-zinc-400 shrink-0" aria-hidden />
        <input
          ref={inputRef}
          type="text"
          value={text}
          aria-label={t("shortcut.find")}
          placeholder={t("find.placeholder")}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => {
            setText(e.target.value);
            if (!(e.nativeEvent as InputEvent).isComposing) setQuery(e.target.value);
          }}
          onCompositionEnd={(e) => setQuery(e.currentTarget.value)}
          onMouseDown={() => { caret.current = null; }}
          onKeyDown={(e) => {
            if (!["Enter", "Shift", "Meta", "Control", "Alt"].includes(e.key)) restoreCaret();
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "Enter") {
              e.preventDefault();
              step(e.shiftKey ? -1 : 1);
            }
          }}
          className="w-40 bg-transparent text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none selectable-text"
        />
        <span role="status" className="font-mono text-[11px] text-zinc-500 dark:text-zinc-400 min-w-[2.5rem] text-right shrink-0">
          {query && `${total ? index + 1 : 0}/${total}${total === MAX_MATCHES ? "+" : ""}`}
        </span>
        {/* 按住鼠标不让焦点离开输入框，点完还能接着打字 */}
        <span className="flex" onMouseDown={(e) => e.preventDefault()}>
          <button type="button" disabled={!total} onClick={() => step(-1)} title={t("find.previous")} className={button}>
            <ChevronUp className="w-3.5 h-3.5" />
          </button>
          <button type="button" disabled={!total} onClick={() => step(1)} title={t("find.next")} className={button}>
            <ChevronDown className="w-3.5 h-3.5" />
          </button>
          <button type="button" onClick={onClose} title={t("find.close")} className={button}>
            <X className="w-3.5 h-3.5" />
          </button>
        </span>
      </div>
    </div>
  );
};
