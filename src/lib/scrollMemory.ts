import { distanceFromBottomOf, REENGAGE_BOTTOM_PX } from "./streamScroll.ts";

export interface ThreadScrollSnapshot {
  scrollTop: number;
  scrollHeight: number;
  atBottom: boolean;
  anchorMessageId: string | null;
  anchorOffsetPx: number;
}

export class ScrollMemoryStore {
  private map = new Map<string, ThreadScrollSnapshot>();

  static keyOf(profileId: string, threadId?: string | null, spaceId = "default") {
    return profileId && threadId ? JSON.stringify([profileId, spaceId, threadId]) : null;
  }

  get(key: string | null) {
    if (!key) return;
    const hit = this.map.get(key);
    if (hit) this.set(key, hit);
    return hit;
  }

  set(key: string | null, snapshot: ThreadScrollSnapshot) {
    if (!key) return;
    this.map.delete(key);
    this.map.set(key, snapshot);
    if (this.map.size > 120) this.map.delete(this.map.keys().next().value!);
  }

  delete(key: string | null) {
    if (key) this.map.delete(key);
  }
}

export const globalScrollMemory = new ScrollMemoryStore();

// Audit notes are siblings of message rows. Keep the live DOM anchor for reflow
// separate from the serializable snapshot, which never retains an element.
export function firstVisibleRow(el: HTMLElement) {
  const rows = el.firstElementChild?.children;
  if (!rows?.length) return null;
  const top = el.getBoundingClientRect().top;
  let lo = 0, hi = rows.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (rows[mid].getBoundingClientRect().bottom <= top) lo = mid + 1;
    else hi = mid;
  }
  return { row: rows[lo], offset: rows[lo].getBoundingClientRect().top - top };
}

export function captureScrollSnapshot(el: HTMLElement, anchor = firstVisibleRow(el)): ThreadScrollSnapshot {
  const atBottom = distanceFromBottomOf(el) <= REENGAGE_BOTTOM_PX;
  return {
    scrollTop: el.scrollTop, scrollHeight: el.scrollHeight, atBottom,
    anchorMessageId: atBottom ? null : anchor?.row.getAttribute("data-msg-id") ?? null,
    anchorOffsetPx: atBottom ? 0 : anchor?.offset ?? 0,
  };
}

export function restoreScrollSnapshot(el: HTMLElement, saved?: ThreadScrollSnapshot) {
  if (!saved || saved.atBottom) {
    el.scrollTop = el.scrollHeight;
    return false;
  }
  const row = saved.anchorMessageId && el.querySelector(`[data-msg-id="${CSS.escape(saved.anchorMessageId)}"]`);
  if (row) {
    el.scrollTop += row.getBoundingClientRect().top - el.getBoundingClientRect().top - saved.anchorOffsetPx;
  } else {
    el.scrollTop = saved.scrollHeight && Math.abs(el.scrollHeight - saved.scrollHeight) > 80
      ? Math.round(saved.scrollTop * el.scrollHeight / saved.scrollHeight) : saved.scrollTop;
  }
  return true;
}
