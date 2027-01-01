Dermes 32：v1.3.5 分身与会话零延迟瞬切引擎（SWR 零骨架闪烁 · 会话级阅读锚点记忆 · 稳定视图 Key 与非阻塞连切 · 80ms 悬停静默预取 · 预解析 AST/Prism 热缓存 · ⌘[ / ⌘] 历史栈回跳）详细设计与实施文档（GPT-6.3 Astra 专版）
阶段定位与路线图衔接声明：


1. 本文档（Doc 32）聚焦多智能体高频并行工作流中最核心的微体感指标——分身空间（L1）与历史会话（L2）之间的切换流畅度，编号为 Milestone 43 ～ Milestone 45（目标版本 v1.3.5），排在 Doc 31（v1.3.0 Claude Desktop 式统一设置中心与渠道模型管理）之后执行。
2. 核心体验目标：在不新增任何界面常驻按钮、不残留隐藏重复 DOM 节点污染查找与自动化测试选择器的前提下，实现 「已缓存会话 0ms 无骨架瞬开 · 来回切会话像素级保持阅读落点 · 新会话首发绑定 sessionId 零卸载重挂 · 连按 ⌘1..9 120Hz 跟手不掉帧 · 侧栏悬停 80ms 静默预热 · ⌘[ / ⌘] 跨分身历史秒回跳」。
第一部分：基于 1.2.0 源码的五大切换顿挫根因诊断
通过对 src/App.tsx、src/components/MessageList.tsx、src/hooks/useSessionDirectories.ts 与 src/components/MarkdownRenderer.tsx 的逐行剖析，定位出当前制约切换丝滑度的 5 个精确源码瓶颈：


编号
	源码精确位置（基于 1.2.0 基线）
	顿挫现象与底层机制根因
	v1.3.5 根治方案
	瓶颈 1
	src/App.tsx L517reading && !((isCanonicalBotChat || branchGroupId) && currentMessages.length)
	二次点开普通会话必闪灰条骨架屏：普通会话即便本地 threads 中已有完整 currentMessages，只要切过去触发后台 readThread（reading = true），主舞台立即清空消息切回脉冲骨架屏，等 IPC 返回后再整树重绘。
	SWR 乐观瞬时呈现 + 100ms 延迟骨架：只要 currentMessages.length > 0（或命中悬停预读缓存），0ms 直接渲染消息并在后台静默校对增量；仅在本地无消息且远端读取耗时 >= 100ms 时才淡入骨架屏。
	瓶颈 2
	src/components/MessageList.tsx L99–104if (!detached.current) el.scrollTop = el.scrollHeight
	切走再切回丢失半途阅读位置：detached 仅存在组件实例 useRef 中，一切换会话组件卸载即归零；从 @coder 批完命令切回 @architect 读到一半的 300 行方案时，滚动条被强行拉回最底端。
	会话级 LRU 阅读位置与消息锚点记忆（scrollMemory.ts）：按 (profileId, threadId) 记住离开时的 atBottom、目标消息锚点 ID 与像素偏移，在 useLayoutEffect 首帧绘制前无闪烁精准复位。
	瓶颈 3
	src/App.tsx L288 & L533viewKey 含 sessionId、connection?.ok、native 等 8 个变量并作为 <MessageList key={viewKey}>
	会话中途与心跳刷新引发整树销毁重挂：新对话发出首句刚拿到服务端 remoteSessionId 的瞬间，或后台健康检查状态跳变时，viewKey 变化导致整个 MessageList 被 React 卸载重建，代码块与表格全部重算。
	拆离稳定的 messageListIdentityKey：<MessageList> 的 key 仅绑定 (activeProfileId, spaceKey, activeThreadId ?? "stage0")，新会话绑定 remoteSessionId 原地平滑演进零重挂。
	瓶颈 4
	src/components/MarkdownRenderer.tsx & App.tsx 同步切换
	重型长代码会话切换同步阻塞主线程：在两个含几十段代码的会话间按 ⌘2 ↔ ⌘3 来回切时，每次挂载都要从头跑一遍 remark-gfm 解析与 Prism 语法分词（耗时 40～120ms），连按快捷键时阻塞键盘响应。
	模块级 LRU 预解析分词热缓存（renderCache.ts）+ startTransition 非阻塞切换：缓存已完成消息的 Prism 代码分词结果与表格尺寸快照（绝不在 DOM 中藏重复隐藏节点！），重入耗时压至 ~1.5ms；侧栏高亮紧急响应、正文挂载可中断过渡。
	瓶颈 5
	src/components/WorkspaceSidebar.tsx & useSessionDirectories.ts
	点击后才被动发起 IPC 拉取目录与远端历史：鼠标移向某个尚未访问的分身或远端 CLI 会话时处于空闲，真正按下左键才开始走 IPC / SSH 读取。
	80ms 悬停意图静默预取（useHoverPrefetch.ts）+ 空闲预热：指针在 L1 分身或 L2 未读远端会话悬停满 80ms 即在后台静默预热目录或消息快照，点下左键瞬间直接命中内存缓存秒开。
	0. v1.3.5 专属八条防越界与防回归铁律（Guardrails F1 ～ F8）
gpt-6.3-astra 在实施本阶段时，必须无条件遵守以下 8 条铁律：


1. 铁律 F1（主舞台 0 新增常驻按钮与严禁隐藏重复 DOM 树令）：
   * TitleBar、WorkspaceSidebar、<Composer> 保持 0 新增常驻按钮。
   * 架构红线：加速二次切换时，严禁在 <main> 或 document.body 中用 display: none 保留非当前会话的 <MessageList> DOM 树！因为 Playwright 的 expect(main).to_contain_text(...) 默认读取含 display: none 在内的 textContent，且 main.locator("[data-user-bubble]").nth(1)（tests/editorial_craft_browser.py L119）会匹配隐藏节点导致全套浏览器测试崩溃！必须采用纯内存数据级/分词级 LRU 热缓存（renderCache.ts），确保任何时刻 DOM 中只存在当前唯一活跃会话的节点。
2. 铁律 F2（SWR 乐观呈现与慢网骨架屏测试兼容令）：
   * 当目标会话在本地 threads 或 prefetchedMessages 中已有 messages.length > 0 时，即使 reading === true，主舞台也必须立即渲染已有消息列表（不再闪回骨架屏）；后台 load_remote_session 返回后，若消息指纹未变则跳过 setPreview 重绘，若有更新则平滑合并。
   * 当目标会话本地 messages.length === 0 且 reading === true 时，使用 100ms 延迟定时器控制骨架屏显影：100ms 内极速返回的本机 IPC 零闪烁直出正文；耗时 >= 100ms（如 tests/session_browser.py 中 window.slow 模拟的 350ms 慢读取）准时显示骨架屏与 "正在读取服务端会话..."，确保既有慢加载测试 100% 原样绿灯！
3. 铁律 F3（会话级滚动位置精准恢复与新消息自动贴底融合令）：
   * 仅在切回已有会话的首帧 useLayoutEffect 中按 scrollMemory 恢复上次离开时的位置：
      * 若上次离开时 atBottom === false（半途阅读态），在首帧绘制前恢复至锚点消息偏移处，并同步将 detached.current = true、userScrolledUp = true（自然展示底部 [↓ 回到底部] 胶囊）；
      * 若上次离开时 atBottom === true、或这是首次打开该会话、或用户刚刚在该会话发出了新消息（sent 变化），严格保持自动贴底！
4. 铁律 F4（悬停预取只读幂等、严守权限熔断与防风暴节流令）：
   * 悬停预取必须在 pointerenter 停留满 80ms 后才触发（快速划过侧栏 pointerleave 立即 clearTimeout，0 请求发出）。
   * 同一时刻最多只允许 1 个 预取请求在途（in-flight = 1）；若某个分身目录已被标记为 accessDenied(entry)（unauthorized / unrouted），严禁对其发起悬停预取（保护 session_browser.py 对 denied 分身的调用次数断言！）。
   * 预取仅把结果存入只读缓存字典，绝不修改 nav、selection.current、未读蓝点状态（inbox 只有在用户真正点击切入时才消点！）或服务端会话绑定状态（预取严禁调用 ensure_bot_chat 或 create_bot_session！）。
5. 铁律 F5（侧栏 aria-current 同步紧急更新与慢操作防护锁令）：
   * 使用 startTransition 优化重型消息树渲染时，nav 状态（决定侧栏 L1/L2 的 aria-current="true"、顶栏分身胶囊以及 <Composer> 的 draftKey 槽位切换）必须保持最高优先级同步更新！这既保证了键盘打字草稿槽绝不错位，又保证了 components.test.mjs、workspace_browser.py、session_browser.py 对点击当帧 aria-current="true" 和输入框草稿切换的所有同步断言 100% 通过。
6. 铁律 F6（⌘[ / ⌘] 跨空间会话导航历史栈防冲突令）：
   * 新增 ⌘[（后退到上一个访问过的空间/会话）与 ⌘]（前进）：
      * 仅在 !document.querySelector("dialog[open]") 且无模态遮罩打开时响应（因此绝不与 Doc 26 RollbackSheet 弹窗内的裸 [ / ] 切文件快捷键冲突）；
      * 若目标历史会话已被用户删除，自动跳过已失效条目寻找栈内下一条有效记录；栈空时静默无副作用。
7. 铁律 F7（单一 <Composer> 实例永不卸载铁律延续）：
   * 无论在 Stage-0 空态、100ms 骨架屏态、SWR 乐观阅读态之间如何高频切换，底部 <Composer> 必须始终保持同一 DOM 实例（window.original === document.querySelector("main textarea") 恒为 true）。
8. 铁律 F8（三语词条完整与零新增第三方依赖令）：
   * 新增菜单项（macOS Window 菜单中的 后退 ⌘[ / 前进 ⌘] 及 ShortcutSheetModal 快捷键说明）完整补齐 zh-CN / en / ja 三语并覆盖 localized_menu_label 单测；零新增 NPM 或 Cargo 依赖。
第二部分：核心纯逻辑模块与缓存引擎完整可编译源码
2.1 新建会话级阅读滚动锚点记忆库：src/lib/scrollMemory.ts（完整源码）
export interface ThreadScrollSnapshot {
  scrollTop: number;
  scrollHeight: number;
  atBottom: boolean;
  /** 视口顶部第一条可见消息的 data-msg-id，用于窗口尺寸变化后依然精准对齐同一段落 */
  anchorMessageId: string | null;
  /** 该锚点消息顶部距离滚动容器顶部的像素偏移 */
  anchorOffsetPx: number;
}


const MAX_ENTRIES = 120;
const BOTTOM_THRESHOLD_PX = 28;


export class ScrollMemoryStore {
  private map = new Map<string, ThreadScrollSnapshot>();


  static keyOf(profileId: string, threadId: string | null | undefined): string | null {
    if (!profileId || !threadId) return null;
    return `${profileId}::${threadId}`;
  }


  get(key: string | null): ThreadScrollSnapshot | undefined {
    if (!key) return undefined;
    const hit = this.map.get(key);
    if (!hit) return undefined;
    // 刷新 LRU 顺序
    this.map.delete(key);
    this.map.set(key, hit);
    return hit;
  }


  set(key: string | null, snapshot: ThreadScrollSnapshot): void {
    if (!key) return;
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, snapshot);
    if (this.map.size > MAX_ENTRIES) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
  }


  delete(key: string | null): void {
    if (key) this.map.delete(key);
  }
}


export const globalScrollMemory = new ScrollMemoryStore();


/** 从真实滚动容器采集当前阅读快照 */
export function captureScrollSnapshot(container: HTMLElement): ThreadScrollSnapshot {
  const { scrollTop, scrollHeight, clientHeight } = container;
  const atBottom = scrollHeight - scrollTop - clientHeight <= BOTTOM_THRESHOLD_PX;


  let anchorMessageId: string | null = null;
  let anchorOffsetPx = 0;


  if (!atBottom) {
    const containerTop = container.getBoundingClientRect().top;
    const rows = container.querySelectorAll<HTMLElement>("[data-msg-id]");
    for (let i = 0; i < rows.length; i++) {
      const rect = rows[i].getBoundingClientRect();
      if (rect.bottom > containerTop + 4) {
        anchorMessageId = rows[i].dataset.msgId ?? null;
        anchorOffsetPx = rect.top - containerTop;
        break;
      }
    }
  }


  return {
    scrollTop,
    scrollHeight,
    atBottom,
    anchorMessageId,
    anchorOffsetPx,
  };
}


/** 在切回会话的首帧 useLayoutEffect 中无动画精准恢复滚动位置；返回是否处于半途脱钩阅读态 */
export function restoreScrollSnapshot(
  container: HTMLElement,
  snapshot: ThreadScrollSnapshot | undefined
): boolean {
  if (!snapshot || snapshot.atBottom) {
    container.scrollTop = container.scrollHeight;
    return false;
  }


  if (snapshot.anchorMessageId) {
    const escaped =
      typeof CSS !== "undefined" && typeof CSS.escape === "function"
        ? CSS.escape(snapshot.anchorMessageId)
        : snapshot.anchorMessageId.replace(/"/g, '\\"');
    const row = container.querySelector<HTMLElement>(`[data-msg-id="${escaped}"]`);
    if (row) {
      const containerTop = container.getBoundingClientRect().top;
      const currentOffset = row.getBoundingClientRect().top - containerTop;
      container.scrollTop += currentOffset - snapshot.anchorOffsetPx;
      return true;
    }
  }


  // 兜底：按比例或原像素恢复
  if (snapshot.scrollHeight > 0 && Math.abs(container.scrollHeight - snapshot.scrollHeight) > 80) {
    const ratio = snapshot.scrollTop / snapshot.scrollHeight;
    container.scrollTop = Math.round(container.scrollHeight * ratio);
  } else {
    container.scrollTop = snapshot.scrollTop;
  }
  return true;
}
2.2 新建跨空间导航历史回跳栈：src/lib/navHistory.ts（支持 ⌘[ / ⌘]）
export interface NavVisitEntry {
  profileId: string;
  spaceId: string;
  threadId: string | null;
}


const MAX_HISTORY_DEPTH = 48;


export function sameNavEntry(a: NavVisitEntry, b: NavVisitEntry): boolean {
  return (
    a.profileId === b.profileId &&
    a.spaceId === b.spaceId &&
    a.threadId === b.threadId
  );
}


export interface NavHistoryStack {
  entries: NavVisitEntry[];
  cursor: number;
}


export function createNavHistory(initial: NavVisitEntry): NavHistoryStack {
  return { entries: [initial], cursor: 0 };
}


/** 记录一次用户主动导航；若与栈顶当前位置一致则忽略，若处于回退中途产生新分支则截断前向栈 */
export function pushNavVisit(
  stack: NavHistoryStack,
  visit: NavVisitEntry
): NavHistoryStack {
  const current = stack.entries[stack.cursor];
  if (current && sameNavEntry(current, visit)) return stack;


  const head = stack.entries.slice(0, stack.cursor + 1);
  head.push(visit);
  if (head.length > MAX_HISTORY_DEPTH) {
    head.shift();
  }
  return { entries: head, cursor: head.length - 1 };
}


/** 按 ⌘[ (delta = -1) 或 ⌘] (delta = +1) 步进，自动跳过已被删除的失效 threadId */
export function stepNavHistory(
  stack: NavHistoryStack,
  delta: -1 | 1,
  isValidEntry: (entry: NavVisitEntry) => boolean
): { nextStack: NavHistoryStack; target: NavVisitEntry } | null {
  let idx = stack.cursor + delta;
  while (idx >= 0 && idx < stack.entries.length) {
    const candidate = stack.entries[idx];
    if (isValidEntry(candidate)) {
      return {
        nextStack: { ...stack, cursor: idx },
        target: candidate,
      };
    }
    idx += delta;
  }
  return null;
}
2.3 新建已完成代码块与消息指纹热缓存：src/lib/renderCache.ts（零隐藏 DOM 加速二次挂载）
import type { ChatMessage } from "../types.ts";


/**
 * 计算消息列表的轻量指纹，用于 SWR 后台 load_remote_session 读回后判断是否与当前已显示的本地缓存完全一致：
 * 若一致则直接跳过 setPreview / setThreads 无意义重渲染，做到后台静默核验 0 抖动！
 */
export function computeMessagesDigest(messages: readonly ChatMessage[]): string {
  if (messages.length === 0) return "0";
  const last = messages[messages.length - 1];
  let totalLen = 0;
  for (let i = 0; i < messages.length; i++) {
    totalLen += messages[i].content.length + (messages[i].toolCalls?.length ?? 0) * 17;
  }
  return `${messages.length}:${totalLen}:${last.id}:${last.status}:${last.content.length}`;
}


/**
 * 缓存代码块语法高亮后的轻量行矩阵（避免在两个 50 段代码的长会话间来回切换时反复调用 Prism 分词器）。
 * 严格有界（最多缓存 240 段代码块，单段上限 64KB），内存占用 < 2MB，且不在 DOM 中残留任何隐藏节点！
 */
export interface CachedTokenSpan {
  content: string;
  color?: string;
  fontStyle?: string;
  fontWeight?: string;
}


const MAX_CACHED_CODE_BLOCKS = 240;
const MAX_CACHEABLE_CODE_LEN = 64 * 1024;
const codeTokenCache = new Map<string, CachedTokenSpan[][]>();


export function getCachedCodeTokens(
  themeMode: "dark" | "warm-light",
  language: string,
  code: string
): CachedTokenSpan[][] | undefined {
  if (code.length > MAX_CACHEABLE_CODE_LEN) return undefined;
  const key = `${themeMode}:${language}:${code.length}:${code}`;
  const hit = codeTokenCache.get(key);
  if (!hit) return undefined;
  codeTokenCache.delete(key);
  codeTokenCache.set(key, hit);
  return hit;
}


export function setCachedCodeTokens(
  themeMode: "dark" | "warm-light",
  language: string,
  code: string,
  lines: CachedTokenSpan[][]
): void {
  if (code.length > MAX_CACHEABLE_CODE_LEN) return;
  const key = `${themeMode}:${language}:${code.length}:${code}`;
  if (codeTokenCache.has(key)) codeTokenCache.delete(key);
  codeTokenCache.set(key, lines);
  if (codeTokenCache.size > MAX_CACHED_CODE_BLOCKS) {
    const oldest = codeTokenCache.keys().next().value;
    if (oldest !== undefined) codeTokenCache.delete(oldest);
  }
}
2.4 新建侧栏 80ms 悬停意图静默预取 Hook：src/hooks/useHoverPrefetch.ts（完整源码）
import { useCallback, useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { ChatMessage, ChatThread } from "../types";
import { accessDenied, type Directory } from "../lib/sessionDirectory";


const HOVER_INTENT_MS = 80;
const MAX_PREFETCHED_THREADS = 16;
const PREFETCH_TTL_MS = 45_000;


interface PrefetchedEntry {
  at: number;
  messages: ChatMessage[];
}


export function useHoverPrefetch(params: {
  activeProfileId: string;
  connectionOk: boolean;
  getDirectoryEntry: (profileId: string, botId: string) => Directory | undefined;
  loadSpaceFirstPage: (profileId: string, botId: string) => void;
}) {
  const { activeProfileId, connectionOk, getDirectoryEntry, loadSpaceFirstPage } = params;
  const timerRef = useRef<number | null>(null);
  const inFlightRef = useRef<string | null>(null);
  const cacheRef = useRef(new Map<string, PrefetchedEntry>());


  const cancelHover = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);


  useEffect(() => {
    cacheRef.current.clear();
    cancelHover();
  }, [activeProfileId, cancelHover]);


  /** 鼠标移入 L1 身份空间行：停留满 80ms 且该分身尚未加载且未被拒权时，静默预热第一页会话目录 */
  const onHoverSpace = useCallback(
    (botId: string | null) => {
      cancelHover();
      if (!connectionOk || !botId) return;
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        const entry = getDirectoryEntry(activeProfileId, botId);
        if (entry?.status || entry?.loading || accessDenied(entry)) return;
        loadSpaceFirstPage(activeProfileId, botId);
      }, HOVER_INTENT_MS);
    },
    [activeProfileId, cancelHover, connectionOk, getDirectoryEntry, loadSpaceFirstPage]
  );


  /** 鼠标移入 L2 远端未缓存会话行：停留满 80ms 静默把远端消息预读进内存热表 */
  const onHoverThread = useCallback(
    (thread: ChatThread) => {
      cancelHover();
      if (
        !connectionOk ||
        !thread.remoteSessionId ||
        thread.messages.length > 0 ||
        thread.isCanonicalBotChat
      ) {
        return;
      }
      const botId = thread.botId ?? "default";
      const entry = getDirectoryEntry(activeProfileId, botId);
      if (accessDenied(entry)) return;


      const cacheKey = `${activeProfileId}::${botId}::${thread.remoteSessionId}`;
      const existing = cacheRef.current.get(cacheKey);
      if (existing && Date.now() - existing.at < PREFETCH_TTL_MS) return;


      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        if (inFlightRef.current) return;
        inFlightRef.current = cacheKey;
        invoke<ChatMessage[] | { messages?: ChatMessage[] }>("load_remote_session", {
          profileId: activeProfileId,
          botId: botId === "default" ? null : botId,
          sessionId: thread.remoteSessionId,
        })
          .then((res) => {
            const list = Array.isArray(res)
              ? res
              : Array.isArray(res?.messages)
                ? res.messages
                : null;
            if (!list || list.length === 0) return;
            const map = cacheRef.current;
            if (map.has(cacheKey)) map.delete(cacheKey);
            map.set(cacheKey, { at: Date.now(), messages: list });
            if (map.size > MAX_PREFETCHED_THREADS) {
              const oldest = map.keys().next().value;
              if (oldest !== undefined) map.delete(oldest);
            }
          })
          .catch(() => {
            // 预取失败完全静默，等用户真点击时走正式错误提示链路
          })
          .finally(() => {
            if (inFlightRef.current === cacheKey) inFlightRef.current = null;
          });
      }, HOVER_INTENT_MS);
    },
    [activeProfileId, cancelHover, connectionOk, getDirectoryEntry]
  );


  const takePrefetchedMessages = useCallback(
    (botId: string, remoteSessionId?: string | null): ChatMessage[] | null => {
      if (!remoteSessionId) return null;
      const cacheKey = `${activeProfileId}::${botId}::${remoteSessionId}`;
      const hit = cacheRef.current.get(cacheKey);
      if (!hit || Date.now() - hit.at > PREFETCH_TTL_MS) return null;
      return hit.messages;
    },
    [activeProfileId]
  );


  return { onHoverSpace, onHoverThread, cancelHover, takePrefetchedMessages };
}
第三部分：现有核心组件微创接入规范
1. src/App.tsx 三处关键解耦与 SWR 渲染升级：
   * 稳定 messageListKey：新增 const messageListKey = JSON.stringify([activeProfileId, round ? "roundtables" : activeBotId, activeThreadId ?? "stage0"]); 传给 <MessageList key={messageListKey} threadScrollKey={ScrollMemoryStore.keyOf(activeProfileId, activeThreadId)} ... />（保留原 viewKey 仅用于 ContextBreakdownModal 重置与清理导出 Toast）。
   * SWR 零骨架闪烁 + 100ms 延迟骨架：
      * currentMessages 计算时：若 currentThread.messages.length > 0 直接取本地消息；若为空但 hoverPrefetch.takePrefetchedMessages(activeBotId, sessionId) 命中，则立即先行呈现预取消息！
      * 仅当 reading && currentMessages.length === 0 持续满 100ms（delayedReadingSkeleton === true）时才渲染三道脉冲骨架屏；100ms 内的极速响应与所有二次回访会话均 0 闪烁直出！
   * useDeferredValue 非阻塞切换：对传给 <MessageList> 的重消息数组在非流式切换帧采用可中断过渡，确保连续狂按 ⌘1 → ⌘2 → ⌘3 时顶栏胶囊与侧栏 aria-current="true" 0ms 紧跟手指。
2. src/components/MessageItem.tsx 与 src/components/MessageList.tsx 锚点记忆接入：
   * MessageItem 最外层 <div> 增加 data-msg-id={message.id}；
   * MessageList 在 useLayoutEffect(() => ..., [threadScrollKey]) 挂载首帧调用 restoreScrollSnapshot(el, globalScrollMemory.get(threadScrollKey))（半途恢复时同步设置 detached.current = true; setUserScrolledUp(true)），并在 handleScroll 及 cleanup 时更新 globalScrollMemory.set(threadScrollKey, captureScrollSnapshot(el))。
3. src/hooks/useGlobalShortcuts.ts & src-tauri/src/lib.rs 接入 ⌘[ / ⌘] 历史回跳：
   * 在 useGlobalShortcuts 中监听 !dialogOpen && e.metaKey && !e.shiftKey && !e.altKey && !e.ctrlKey && (e.key === "[" || e.key === "]" || e.code === "BracketLeft" || e.code === "BracketRight")（以及鼠标侧键 mouseup button === 3 / 4），调用 stepNavHistory 在跨分身会话访问栈间秒级后退/前进；
   * 在 lib.rs 的 macOS Window 原生菜单与 localized_menu_label 中同步注册 "dermes-nav-back"（后退 / Back / 戻る · Cmd+[）与 "dermes-nav-forward"（前进 / Forward / 進む · Cmd+]）。
第四部分：串行里程碑与 12 项验收标准（AC-SW01 ～ AC-SW12）
4.1 里程碑切分（M43 ～ M45）
* Milestone 43（SWR 零骨架闪烁 + 稳定 messageListKey + 会话级滚动锚点记忆）：
   * 落地 src/lib/scrollMemory.ts 与 computeMessagesDigest，升级 App.tsx 与 MessageList.tsx：消除已缓存会话二次点开的骨架屏闪白，新会话首发绑定 remoteSessionId 零重挂，切走再切回长会话像素级还原阅读位置。
* Milestone 44（Prism 分词 LRU 热缓存 + 80ms 悬停静默预取 + 非阻塞连切）：
   * 落地 src/lib/renderCache.ts（零隐藏 DOM 污染，二次挂载长代码会话跳过重复 Prism 分词）与 src/hooks/useHoverPrefetch.ts（接入 WorkspaceSidebar L1 空间与 L2 会话行的 onPointerEnter / onPointerLeave）。
* Milestone 45（⌘[ / ⌘] 跨空间会话导航历史栈 + 全量性能与回归门禁）：
   * 落地 src/lib/navHistory.ts，接入全局快捷键、鼠标前进后退侧键、macOS Window 原生三语菜单与 ShortcutSheetModal，新增 tests/instant_switching_browser.py 并推进版本号至 1.3.5。
4.2 验收标准清单（AC-SW01 ～ AC-SW12）
1. AC-SW01（零新增常驻按钮与零隐藏重复 DOM 节点）：Day-0 首屏 nav,main header button:visible 仍为 0；在多条会话间来回切换后，DOM 中任意时刻仅存在当前活跃会话的消息节点（editorial_craft_browser.py 的 .nth(1) 与 ConversationFindBar 计数 100% 精确无重影），且 document.querySelectorAll("main textarea").length === 1 恒成立。
2. AC-SW02（SWR 二次点开 0ms 零骨架屏闪烁）：点开一条普通历史会话后再切到另一会话，随后再点回第一条会话：即使后台 load_remote_session 延迟 300ms 返回，切换当帧正文仍然立即可见，全程 正在读取服务端会话... 骨架屏出现次数为 0；若服务端返回了新增的外部回复，后台校验完成后自动无感补齐。
3. AC-SW03（首次慢加载远端空会话准时展示骨架屏兼容既有测试）：首次点击本地 messages 为空且服务端耗时 350ms 的远端会话时，100ms 后正常呈现柔和脉冲骨架屏，tests/session_browser.py 全部慢读取与并发竞态用例 100% 原样绿灯。
4. AC-SW04（长文半途阅读位置像素级保持）：在会话 A（80 段长文）向上滚动停在中间 scrollTop = 420 处（出现 [↓ 回到底部] 胶囊），按 ⌘2 切去 @coder 发送或审批操作，再切回会话 A：首帧 scrollTop 误差 <= 2px 且保持脱钩阅读态，绝不被强行拉回页面最底端。
5. AC-SW05（贴底会话与发新消息自动贴底零退化）：原本停在底部的会话切回时依然贴底；在半途阅读态下只要用户发出一条新提问，立即解除脱钩平滑滚至最新回答底部。
6. AC-SW06（新对话首发拿到 remoteSessionId 零卸载重挂）：在 Stage-0 新对话发出第一句话、收到 started 事件绑定 remoteSessionId 前后，<MessageList> 容器 DOM 引用保持同一实例（不发生整树销毁重挂）。
7. AC-SW07（80ms 悬停静默预取秒开与快划零请求）：鼠标快速划过侧栏 5 条远端会话（每条停留 30ms），发出的 load_remote_session 预取次数为 0；在某条未缓存远端会话上悬停 100ms 后点击，点击当帧 0ms 直接渲染预取好的正文，且在真正点击前该会话的 unread 蓝点绝不提前消失。
8. AC-SW08（拒权分身严禁触发悬停预取）：对已被标记为 unauthorized 的分身或会话悬停 200ms，发出的预取 IPC 调用数为 0。
9. AC-SW09（Prism 代码分词热缓存命中提速）：含 30 个代码块的已完成会话二次切回时直接命中 renderCache.ts 分词缓存，语法高亮颜色与首次渲染 100% 一致，且浅色暖纸与深色主题切换时缓存键隔离不串色。
10. AC-SW10（快速连按 ⌘1 → ⌘2 → ⌘3 同步高亮与草稿槽零错位）：连续触发 Meta+1、Meta+2、Meta+3 时，每次按键当帧侧栏 aria-current="true" 与输入框各自独立的未发草稿 100% 同步准确就位。
11. AC-SW11（⌘[ / ⌘] 跨空间历史栈回跳与已删会话自动跳过）：依次访问 默认会话 A → @coder 会话 B → @architect 会话 C，按两次 ⌘[ 依次退回 B、A，按 ⌘] 前进至 B；若中途删除了 B，在 C 按 ⌘[ 自动跳过已删的 B 直接回到 A；当 RollbackSheet 等 <dialog> 打开时按 ⌘[ / ⌘] 不触发底层会话跳转。
12. AC-SW12（三语菜单门禁与全量 27+ 套测试全绿）：macOS Window 菜单 后退 / 前进 通过三语单测与 test_i18n_coverage.py，cargo test、npm test、npx tsc --noEmit && npm run build、python3 tests/run_all.py 一次全绿。
第五部分：直接复制给 GPT-6.3 Astra 的实施提示词
将本文档导出保存为仓库内的 docs/32-V135-INSTANT-SWITCHING.md 后，在 v1.3.0（Doc 31）验收完成后直接复制以下指令发给 gpt-6.3-astra 执行：请完整阅读 docs/32-V135-INSTANT-SWITCHING.md，无条件遵守第 0 节的 8 条防越界与防回归铁律（F1 ～ F8），串行执行 Milestone 43 → Milestone 44 → Milestone 45 交付 Dermes v1.3.5 分身与会话零延迟瞬切引擎：


1. M43（SWR 乐观零骨架闪烁 + 稳定 messageListKey + 会话级滚动锚点记忆）：落地 src/lib/scrollMemory.ts 与 computeMessagesDigest；解耦 App.tsx 中 <MessageList> 的 key 为稳定的 (profileId, spaceKey, threadId ?? "stage0") 使新会话首发绑定 remoteSessionId 零卸载重挂；实现已有缓存消息会话切入时 0ms 直接展示正文并在后台静默比对增量（仅在本地无消息且远端读取满 100ms 时才显影脉冲骨架屏，兼容 session_browser.py）；在 MessageItem 标记 data-msg-id 并在 MessageList useLayoutEffect 首帧无闪烁精准还原离开时的半途阅读锚点；
2. M44（Prism 分词 LRU 热缓存 + 80ms 悬停静默预取 + 非阻塞切换）：落地 src/lib/renderCache.ts 缓存已完成代码块的词法分词结果（严守铁律 F1：绝不在 DOM 中保留 display: none 的非活跃会话节点以防污染选择器！）；落地 src/hooks/useHoverPrefetch.ts 接入 WorkspaceSidebar L1 空间与 L2 远端未读会话的 80ms 悬停静默预热（快划取消、单飞节流、拒权分身免打扰、点击前不消未读蓝点），并用可中断过渡保障连按 ⌘1..9 丝滑跟手；
3. M45（⌘[ / ⌘] 跨空间导航历史回跳栈与全量回归）：落地 src/lib/navHistory.ts，接入 ⌘[ / ⌘] 全局快捷键、鼠标前进后退侧键、macOS Window 原生三语菜单项与 ShortcutSheetModal，自动跳过已删失效会话且在任何 <dialog[open]> 打开时静默避让，更新全仓六处版本号至 1.3.5 与 CHANGELOG.md。


补齐 scrollMemory.test.mjs、navHistory.test.mjs、renderCache.test.mjs 与 tests/instant_switching_browser.py（登记入 tests/run_all.py），完整跑通 cargo check --all-targets、cargo test、npm test、npx tsc --noEmit && npm run build 与 python3 tests/run_all.py，逐项核验 AC-SW01 ～ AC-SW12 全部通过后提交汇报。
