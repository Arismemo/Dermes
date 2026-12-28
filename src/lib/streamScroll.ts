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
    return true;
  }
  if (currentlyDetached) {
    return current.scrollTop <= prevScrollTop || dist > REENGAGE_BOTTOM_PX;
  }
  // 未曾主动上滚时，容忍单帧流式新段落撑高导致的短暂差值，不误弹"回到底部"按钮
  return false;
}

export function shouldDisengageOnWheel(deltaY: number): boolean {
  return Number.isFinite(deltaY) && deltaY < UPWARD_WHEEL_THRESHOLD;
}
