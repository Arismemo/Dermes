import type { ChatThread } from "../types.ts";

export interface ThreadContentHit {
  thread: ChatThread;
  snippet: string;
  matchedQuery: string;
}

// Everything after the first internal attachment is envelope data. Pasted
// cards have their own visible copy, so never index the serialized envelope.
const envelope = /<(?:context_|attached_file\b|pasted_text\b|quoted_excerpt\b|inline_plan_annotations\b|planning_mode_constraint\b)/i;
const chunkSize = 16_384;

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

  function excerpt(raw: string) {
    // Overlap both the search term and the longest envelope marker. Even a
    // single huge message must yield to the time and character budgets.
    const length = Math.min(remaining, raw.length);
    const overlap = needle.length + 64;
    for (let offset = 0; offset < length && !exhausted(); offset += chunkSize) {
      const text = raw.slice(offset, Math.min(length, offset + chunkSize + overlap));
      const boundary = text.search(envelope);
      const visible = boundary < 0 ? text : text.slice(0, boundary);
      const final = boundary >= 0 || offset + text.length >= length;
      remaining -= final ? text.length : chunkSize;
      const at = visible.toLowerCase().indexOf(needle);
      if (at >= 0 && (final || at < chunkSize)) {
        const start = Math.max(0, at - 34);
        const end = Math.min(visible.length, at + needle.length + 34);
        return (offset || start ? "…" : "") + visible.slice(start, end).replace(/\s+/g, " ").trim()
          + (end < visible.length || (boundary < 0 && offset + end < raw.length) ? "…" : "");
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
      let snippet = excerpt(message.content || "");
      for (const paste of message.pastedSnippets ?? []) {
        if (snippet || exhausted()) break;
        snippet = excerpt(paste.content);
      }
      if (snippet) {
        hits.push({ thread, snippet, matchedQuery: query });
        break;
      }
    }
  }
  return hits;
}
