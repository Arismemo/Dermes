import type { ChatMessage, ChatThread } from "../types.ts";

// An exact fingerprint on the IPC completion path. Equal lengths alone miss
// edits and changes to notice metadata. Never keep a second copy in the cache.
export function computeMessagesDigest(messages: readonly ChatMessage[]) {
  return JSON.stringify(messages);
}

export function reconcilePreview(before: ChatThread, after: ChatThread): ChatThread {
  if (before.messages !== after.messages &&
      computeMessagesDigest(before.messages) === computeMessagesDigest(after.messages)) {
    after = { ...after, messages: before.messages };
  }
  // A successful mount can change access, recovery or the logical session id
  // without changing a single character of the transcript.
  if (before.messages !== after.messages) return after;
  const metadata = ({ messages: _, ...rest }: ChatThread) => JSON.stringify({
    ...rest, recoveredApprovals: rest.recoveredApprovals ?? [], recoveredClarifies: rest.recoveredClarifies ?? [],
    pausedUnknown: rest.pausedUnknown ?? null, sessionProvider: rest.sessionProvider ?? null,
    readOnly: Boolean(rest.readOnly),
  });
  return metadata(before) === metadata(after) ? before : after;
}

// Only display data can be reused. Mount permissions and recovery actions
// always come from a foreground read. Hover results expire after 45 seconds.
export class TranscriptCache {
  private entries = new Map<string, { messages: ChatMessage[]; expires: number }>();

  get(key: string) {
    const hit = this.entries.get(key);
    if (!hit) return;
    this.entries.delete(key);
    if (hit.expires <= Date.now()) return;
    this.entries.set(key, hit);
    return hit.messages;
  }

  put(key: string, messages: ChatMessage[], speculative = false) {
    this.entries.delete(key);
    if (!messages.length) return;
    this.entries.set(key, { messages, expires: speculative ? Date.now() + 45_000 : Infinity });
    if (this.entries.size > 16) this.entries.delete(this.entries.keys().next().value!);
  }

  deleteScope(scope: string) {
    for (const key of this.entries.keys()) {
      const [profile, bot] = JSON.parse(key);
      if (JSON.stringify([profile, bot, ""]) === scope) this.entries.delete(key);
    }
  }

  clear() { this.entries.clear(); }
}

type CodeTheme = "dark" | "warm-light";
type TokenProps = import("prism-react-renderer").TokenOutputProps;
type LineProps = import("prism-react-renderer").LineOutputProps;
export type CachedCode = {
  style: import("react").CSSProperties;
  lines: { props: LineProps; spans: TokenProps[] }[];
};

// Count both source bytes and token structures. This is a retention budget,
// not an estimate of the JS engine's total heap or of the rendered DOM.
const codeCache = new Map<string, { value: CachedCode; cost: number }>();
let cost = 0;
function codeKey(theme: CodeTheme, language: string, code: string) {
  return `${theme}:${language.length}:${language}:${code}`;
}

export function getCachedCodeTokens(theme: CodeTheme, language: string, code: string) {
  if (code.length > 65536) return;
  const key = codeKey(theme, language, code);
  const hit = codeCache.get(key);
  if (!hit) return;
  codeCache.delete(key);
  codeCache.set(key, hit);
  return hit.value;
}

export function setCachedCodeTokens(theme: CodeTheme, language: string, code: string, value: CachedCode) {
  if (code.length > 65536 || new TextEncoder().encode(code).length > 65536) return;
  const key = codeKey(theme, language, code);
  const size = 2 * key.length + value.lines.reduce((n, line) => n + 128 + 192 * line.spans.length, 0);
  if (size > 2_000_000) return;
  cost -= codeCache.get(key)?.cost ?? 0;
  codeCache.delete(key);
  codeCache.set(key, { value, cost: size });
  cost += size;
  while (codeCache.size > 240 || cost > 2_000_000) {
    const oldest = codeCache.keys().next().value!;
    cost -= codeCache.get(oldest)!.cost;
    codeCache.delete(oldest);
  }
}

// Only immutable, finished prose without interleaved additions. Cache syntax,
// never React elements, callbacks, component state or a user's annotations.
type Root = import("hast").Root;
const trees = new Map<string, Root>();
let characters = 0;
export function cachedMarkdown(source: string) {
  const tree = trees.get(source);
  if (tree) {
    trees.delete(source);
    trees.set(source, tree);
  }
  return tree;
}

export function rememberMarkdown(source: string, tree: Root) {
  if (source.length > 65536 || trees.has(source)) return;
  characters += source.length;
  trees.set(source, tree);
  while (trees.size > 240 || characters > 256_000) {
    const first = trees.keys().next().value!;
    characters -= first.length;
    trees.delete(first);
  }
}
