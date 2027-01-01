export interface NavVisitEntry {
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

export function visitOf(nav: import("./workspaceNav.ts").WorkspaceNavState): NavVisitEntry {
  return { profileId: nav.activeProfileId, spaceId: nav.activeSpaceId, threadId: nav.activeThreadId };
}

// A provisional landing (opening a space to pick a session) and the selected
// session form one visit. A first send similarly promotes the empty draft.
export function replaceNavVisit(stack: NavHistoryStack, visit: NavVisitEntry) {
  return pushNavVisit({ entries: stack.entries.slice(0, stack.cursor), cursor: stack.cursor - 1 }, visit);
}
