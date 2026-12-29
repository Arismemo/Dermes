import type { ChatThread } from "../types.ts";

export interface ThreadContentHit {
  thread: ChatThread;
  messageId?: string;
  snippet: string;
  matchedQuery: string;
}

// Everything after the first internal attachment is envelope data. Pasted
// cards have their own visible copy, so never index the serialized envelope.
const envelope = /<(?:context_|attached_file\b|pasted_text\b|quoted_excerpt\b|inline_plan_annotations\b|planning_mode_constraint\b)/i;
const chunkSize = 16_384;

/**
 * 将 Markdown 原文投影为与渲染后 DOM 一致的可见文本，使 ⌘K 与 ⌘F 跨格式词组命中一致。
 * 保留代码标识符中的下划线（如 foo_bar_baz），剥离 **、*、`、~~、[text](url) 及代码围栏行。
 */
export function projectVisibleMarkdownText(raw: string): string {
  if (!raw) return "";
  let text = raw
    // 围栏代码块起止标记行（仅剥离 ```lang 围栏行，保留代码块内部代码）
    .replace(/^ {0,3}(?:`{3,}|~{3,})[^\n]*$/gm, "")
    // 内联图片与超链接：保留可见 alt / 锚文本
    .replace(/!?\[([^\]]*)\]\([^)\n]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\[[^\]]*\]/g, "$1")
    // 行内代码反引号
    .replace(/`([^`\n]+)`/g, "$1")
    // 删除线
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, "$1")
    // 标题与引用块行首符号
    .replace(/^ {0,3}#{1,6}\s+/gm, "")
    .replace(/^ {0,3}>\s?/gm, "");

  // 嵌套粗斜体：先剥离 ** / __，再剥离 * 与非标识符内部的 _
  for (let pass = 0; pass < 2; pass++) {
    const prev = text;
    text = text
      .replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, "$1")
      .replace(/(?<![A-Za-z0-9])__(?=\S)([\s\S]*?\S)__(?![A-Za-z0-9])/g, "$1")
      .replace(/(?<!\*)\*(?=\S)([^\n*]*?\S)\*(?!\*)/g, "$1")
      .replace(/(?<![A-Za-z0-9_])_(?=\S)([^\n_]*?\S)_(?![A-Za-z0-9_])/g, "$1");
    if (text === prev) break;
  }
  return text;
}

export function searchThreadBodies({ threads, rawQuery, excludeThreadIds, limit = 10,
  maxScannedChars = 1_500_000 }: {
  threads: ChatThread[];
  rawQuery: string;
  excludeThreadIds: ReadonlySet<string>;
  limit?: number;
  maxScannedChars?: number;
}): ThreadContentHit[] {
  const deadline = performance.now() + 10;
  const query = rawQuery.trim();
  const hits: ThreadContentHit[] = [];
  if (query.length > 4096 || !/^../us.test(query) || query.startsWith("/") || limit <= 0) return hits;
  const needle = query.toLowerCase();
  let remaining = maxScannedChars;
  const exhausted = () => remaining <= 0 || performance.now() >= deadline;

  function excerpt(raw: string, stripMarkdown: boolean) {
    // Overlap both the search term and the longest envelope marker. Even a
    // single huge message must yield to the time and character budgets.
    const length = Math.min(remaining, raw.length);
    const overlap = needle.length + 128;
    for (let offset = 0; offset < length && !exhausted(); offset += chunkSize) {
      const text = raw.slice(offset, Math.min(length, offset + chunkSize + overlap));
      const boundary = text.search(envelope);
      const rawVisible = boundary < 0 ? text : text.slice(0, boundary);
      const visible = stripMarkdown ? projectVisibleMarkdownText(rawVisible) : rawVisible;
      const final = boundary >= 0 || offset + text.length >= length;
      remaining -= final ? text.length : chunkSize;
      const at = visible.toLowerCase().indexOf(needle);
      if (at >= 0 && (final || at < visible.length)) {
        const start = Math.max(0, at - 34);
        const end = Math.min(visible.length, at + needle.length + 34);
        return (offset || start ? "…" : "") + visible.slice(start, end).replace(/\s+/g, " ").trim()
          + (end < visible.length || (boundary < 0 && offset + text.length < raw.length) ? "…" : "");
      }
      if (final) break;
    }
    return null;
  }

  for (const thread of threads) {
    if (exhausted() || hits.length >= Math.min(limit, 10)) break;
    if (excludeThreadIds.has(thread.id)) continue;
    for (let i = thread.messages.length - 1; i >= 0 && !exhausted(); i--) {
      const message = thread.messages[i];
      let snippet = excerpt(message.content || "", true);
      for (const paste of message.pastedSnippets ?? []) {
        if (snippet || exhausted()) break;
        snippet = excerpt(paste.content, false);
      }
      if (snippet) {
        hits.push({
          thread,
          ...(message.id ? { messageId: message.id } : {}),
          snippet,
          matchedQuery: query,
        });
        break;
      }
    }
  }
  return hits;
}
