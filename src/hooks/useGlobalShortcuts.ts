import { useEffect, type RefObject } from "react";
import { listen } from "@tauri-apps/api/event";
import type { PendingApproval } from "../types";
import type { ApprovalChoice } from "../lib/threads";
import type { FindHandle } from "../components/ConversationFindBar";
import { MENU_ACTION_EVENT, subscribeMenuActions, type MenuAction } from "./menuAction";

/** 焦点在一个有内容的输入框里时，字母键是在打字，不能当成审批快捷键 */
function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  // 查找条或待澄清输入框即使还空着，敲的第一个字母也是输入内容
  if (target.closest("[data-find-bar], [data-pending-clarify]")) return true;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement) {
    return target.value.length > 0;
  }
  return false;
}

// 审批快捷键。始终允许影响面太大，不绑快捷键，只能点卡片上的按钮
function approvalChoiceForKey(key: string): ApprovalChoice | null {
  const lower = key.toLowerCase();
  if (lower === "y") return "once";
  if (lower === "s" || lower === "a") return "session";
  if (lower === "n") return "deny";
  return null;
}

export interface VisibleApprovalTarget {
  approval: PendingApproval;
  recoveredGeneration?: number;
}

/** 快捷键要调用的动作。都从 ref 里现取，监听器只注册一次 */
export interface ShortcutActions {
  stepHistory: (delta: -1 | 1) => void;
  toggleShortcuts: () => void;
  cancel: () => void;
  newChat: () => void;
  defaultChat: () => void;
  openIdentity: () => void;
  selectNumber: (n: number) => void;
  toggleSidebar: () => void;
  togglePlan: () => void;
  openSettings: () => void;
  openConfig: () => void;
  openPalette: (query?: string, mode?: "root" | "compute") => void;
  exportChat: () => void;
  decide: (target: VisibleApprovalTarget, choice: ApprovalChoice) => void;
  closePalette: () => void;
  closeRoundtable: () => void;
  closeConfirmCopy: () => void;
  closeSidebarPeek: () => void;
}

/** 当前开着哪些浮层。只看真假，命令面板另外要知道在哪一页 */
export interface OverlayState {
  shortcutsOpen: boolean;
  settingsOpen: boolean;
  inspector: unknown;
  confirmCopy: unknown;
  contextOpen: boolean;
  rollbackOpen: boolean;
  paletteOpen: boolean;
  paletteMode: "root" | "compute";
  roundtableOpen: boolean;
  sidebarPeekOpen: boolean;
}

interface Args {
  overlaysRef: RefObject<OverlayState>;
  keysRef: RefObject<ShortcutActions>;
  findRef: RefObject<FindHandle | null>;
  canCancelRef: RefObject<boolean>;
  visibleApprovalRef: RefObject<VisibleApprovalTarget | null>;
}

// 全局快捷键：⌘K 命令面板、⌘F 查找当前对话、⌘B 切换侧边栏、⌘N 新对话、⌘, 偏好设置、⌘⇧, 编辑配置、
// Esc 停止生成/取消准备，以及当前可见会话队首审批卡上的 Y / S / A / N
// 原生菜单走 dermes://menu-action；同名的 window 事件留作兜底
export function useGlobalShortcuts({ overlaysRef, keysRef, findRef, canCancelRef, visibleApprovalRef }: Args) {
  useEffect(() => {
    const togglePalette = (mode: "compute" | "root") => {
      if (overlaysRef.current.settingsOpen || overlaysRef.current.contextOpen || overlaysRef.current.rollbackOpen || overlaysRef.current.confirmCopy || overlaysRef.current.inspector || overlaysRef.current.roundtableOpen) return;
      if (overlaysRef.current.paletteOpen && overlaysRef.current.paletteMode === mode) {
        keysRef.current.closePalette();
      } else {
        keysRef.current.openPalette("", mode);
      }
    };
    const nativeSettings = () => keysRef.current.openSettings();
    const nativeConfig = () => {
      const o = overlaysRef.current;
      if (!o.inspector && !o.contextOpen && !o.rollbackOpen && !o.confirmCopy && !o.roundtableOpen) {
        keysRef.current.closePalette();
        keysRef.current.openConfig();
      }
    };
    const nativeCompute = () => {
      if (!document.activeElement?.closest("[data-subagents]")) togglePalette("compute");
    };
    // 查找条的按键在捕获阶段处理：焦点在 @ 补全或子代理输入框里时，它们会拦下 Esc，
    // 但查找条开着就该先关它。盖在上面的浮层仍然优先
    const onFindKey = (e: KeyboardEvent) => {
      const find = findRef.current;
      if (document.querySelector("dialog[open]") || !find || e.isComposing || e.keyCode === 229) return;
      const o = overlaysRef.current;
      if (o.settingsOpen || o.inspector || o.confirmCopy || o.contextOpen || o.rollbackOpen || o.paletteOpen || o.roundtableOpen) return;
      const key = e.key.toLowerCase();
      const command = e.metaKey && !e.ctrlKey && !e.altKey;
      let action: (() => void) | undefined;
      if (command && key === "f" && !e.shiftKey) action = find.open;
      else if (find.isOpen() && command && key === "g") action = () => find.step(e.shiftKey ? -1 : 1);
      else if (find.isOpen() && key === "escape" && !e.metaKey && !e.ctrlKey && !e.altKey) action = find.close;
      if (!action) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!e.repeat || key === "g") action();
    };
    // AppKit normally consumes the accelerator. Some WebKit versions also
    // deliver a keydown. Pair only opposite sources, never two rapid presses.
    let last: { delta: number; native: boolean; at: number } | undefined;
    const history = (delta: -1 | 1, native?: boolean) => {
      const o = overlaysRef.current;
      if (o.shortcutsOpen || o.settingsOpen || o.inspector || o.confirmCopy || o.contextOpen ||
          o.rollbackOpen || o.paletteOpen || o.roundtableOpen ||
          document.querySelector('dialog[open], [aria-modal="true"]:not(dialog), [role="alertdialog"]')) return;
      if (native !== undefined) {
        const at = performance.now();
        if (last && last.native !== native && last.delta === delta && at - last.at < 100) {
          last = undefined;
          return;
        }
        last = { delta, native, at };
      }
      keysRef.current.stepHistory(delta);
    };
    const sideButton = (e: MouseEvent) => {
      if (e.button !== 3 && e.button !== 4) return;
      e.preventDefault();
      if (e.type === "mouseup") history(e.button === 3 ? -1 : 1);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229 || e.defaultPrevented) return;
      const layers = overlaysRef.current;
      if (e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey &&
          (e.key === "[" || e.key === "]" || e.code === "BracketLeft" || e.code === "BracketRight")) {
        e.preventDefault();
        if (!e.repeat) history(e.key === "[" || e.code === "BracketLeft" ? -1 : 1, false);
        return;
      }
      if (e.metaKey && !e.altKey && !e.ctrlKey && (e.key === "/" || e.key === "?" || e.code === "Slash")) {
        e.preventDefault();
        if (!e.repeat && (layers.shortcutsOpen || (!layers.settingsOpen && !layers.inspector && !layers.contextOpen &&
          !layers.rollbackOpen && !layers.paletteOpen && !layers.confirmCopy && !layers.roundtableOpen &&
          !document.querySelector("dialog[open]")))) keysRef.current.toggleShortcuts();
        return;
      }
      if (layers.shortcutsOpen) {
        if (e.key === "Escape" && !e.repeat) { e.preventDefault(); keysRef.current.toggleShortcuts(); }
        return;
      }
      if (document.querySelector("dialog[open]:not([data-command-palette])")) return;
      if (e.metaKey && !e.altKey && !e.ctrlKey && (e.code === "Comma" || e.key === "," || (e.shiftKey && e.key === "<"))) {
        e.preventDefault();
        if (!e.repeat) e.shiftKey ? nativeConfig() : nativeSettings();
        return;
      }
      if (overlaysRef.current.settingsOpen || overlaysRef.current.contextOpen || overlaysRef.current.rollbackOpen || overlaysRef.current.inspector) return;
      if (overlaysRef.current.roundtableOpen) {
        if (e.key === "Escape") keysRef.current.closeRoundtable();
        return;
      }
      if (overlaysRef.current.confirmCopy) { if (e.key === "Escape") keysRef.current.closeConfirmCopy(); return; }
      if (e.metaKey || e.ctrlKey) {
        const key = e.key.toLowerCase();
        if (e.metaKey && e.shiftKey && !e.altKey && !e.ctrlKey && key === "p") {
          e.preventDefault();
          if (!e.repeat && !overlaysRef.current.paletteOpen && !document.activeElement?.closest("[data-subagents]")) keysRef.current.togglePlan();
        } else if (e.metaKey && e.shiftKey && !e.altKey && !e.ctrlKey && key === "e") {
          e.preventDefault();
          if (!e.repeat && !overlaysRef.current.paletteOpen && !document.activeElement?.closest("[data-subagents]")) keysRef.current.exportChat();
        } else if (e.metaKey && !e.altKey && !e.shiftKey && (key === "k" || key === "m")) {
          e.preventDefault();
          togglePalette(key === "m" ? "compute" : "root");
        } else if (e.metaKey && !e.altKey && (key === "n" || !e.shiftKey && /^[bi1-9]$/.test(key))) {
          e.preventDefault();
          keysRef.current.closePalette();
          if (key === "n") e.shiftKey ? keysRef.current.defaultChat() : keysRef.current.newChat();
          else if (key === "b") keysRef.current.toggleSidebar();
          else if (key === "i") keysRef.current.openIdentity();
          else keysRef.current.selectNumber(Number(key));
        }
        return;
      }
      if (e.altKey) return;

      if (e.key === "Escape") {
        // 命令面板自己处理 Esc；其余的浮层从上往下，一下关一层
        if (overlaysRef.current.paletteOpen) return;
        // 按住不放的 Esc 刚关掉一层，不能接着把生成也停了
        if (e.repeat) return;
        if (canCancelRef.current) {
          e.preventDefault();
          keysRef.current.cancel();
        } else if (overlaysRef.current.sidebarPeekOpen) {
          keysRef.current.closeSidebarPeek();
        }
        return;
      }

      if (e.repeat) return;
      // 审批快捷键：严格仅对当前可见活动会话队首未决卡生效；输入法选词或输入框打字时不响应
      const target = visibleApprovalRef.current;
      const choice = target ? approvalChoiceForKey(e.key) : null;
      if (!target || !choice) return;
      if (target.approval.sending) return;
      if (target.approval.choices && !target.approval.choices.includes(choice)) return;
      if (target.approval.jobs?.length && choice !== "deny") return;
      if (e.isComposing || e.keyCode === 229 || isTyping(e.target)) return;
      e.preventDefault();
      keysRef.current.decide(target, choice);
    };
    const onMenuAction = ({ kind, key, shift }: MenuAction) => {
      if (document.querySelector("dialog[open]:not([data-command-palette])") && !(overlaysRef.current.shortcutsOpen && key === "/")) return;
      if (kind === "shortcut" && !shift && (key === "[" || key === "]")) history(key === "[" ? -1 : 1, true);
      else if (kind === "settings") nativeSettings();
      else if (kind === "config") nativeConfig();
      else if (kind === "compute") nativeCompute();
      // 和真的按键走同一条路，档案台等浮层自己的按键处理也照样先看到它
      else if (kind === "shortcut" && key) {
        window.dispatchEvent(new KeyboardEvent("keydown", { key, metaKey: true, shiftKey: shift }));
      }
    };
    window.addEventListener("keydown", onFindKey, true);
    for (const type of ["mousedown", "mouseup", "auxclick"] as const) window.addEventListener(type, sideButton, true);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("dermes-compute", nativeCompute);
    window.addEventListener("dermes-settings", nativeSettings);
    window.addEventListener("dermes-config", nativeConfig);
    // 浏览器里没有 Tauri 的事件通道，只留上面的 window 事件
    const internals = (window as { __TAURI_INTERNALS__?: { transformCallback?: unknown } }).__TAURI_INTERNALS__;
    const stopMenuActions = typeof internals?.transformCallback === "function"
      ? subscribeMenuActions(handler => listen<MenuAction>(MENU_ACTION_EVENT, handler), onMenuAction)
      : undefined;
    return () => {
      window.removeEventListener("keydown", onFindKey, true);
      for (const type of ["mousedown", "mouseup", "auxclick"] as const) window.removeEventListener(type, sideButton, true);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("dermes-compute", nativeCompute);
      window.removeEventListener("dermes-settings", nativeSettings);
      window.removeEventListener("dermes-config", nativeConfig);
      stopMenuActions?.();
    };
  }, [keysRef, overlaysRef, findRef, canCancelRef, visibleApprovalRef]);
}
