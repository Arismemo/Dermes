import type { ComposerAttachment } from "../types.ts";
import { MAX_TEXT_BYTES } from "./attachments.ts";

export const PASTE_COLLAPSE_MIN_LINES = 18;
export const PASTE_COLLAPSE_MIN_CHARS = 1200;
export const MAX_PASTED_SNIPPETS_PER_TURN = 8;
export const MAX_STORED_SNIPPET_CHARS = 24_000;

const PEM_PRIVATE_KEY_RE = /-----BEGIN [^-\n]*PRIVATE KEY-----/i;

export interface PastedSnippetMeta {
  id: string;
  preview: string;
  lineCount: number;
  byteLength: number;
  content: string;
  truncated?: boolean;
}

export type PasteDecision =
  | { kind: "inline" }
  | { kind: "blocked"; reason: "paste.private" | "paste.limit" | "paste.count" }
  | { kind: "collapse"; attachment: ComposerAttachment };

export function countLines(text: string): number {
  if (!text) return 0;
  let count = 1;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) count += 1;
  }
  return count;
}

export function summarizeFirstLine(text: string, maxLen = 44): string {
  const firstNonEmpty =
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0) || "PASTED";
  return firstNonEmpty.length > maxLen
    ? `${firstNonEmpty.slice(0, maxLen)}...`
    : firstNonEmpty;
}

export function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

export function validatePaste(text: string) {
  if (PEM_PRIVATE_KEY_RE.test(text)) return "paste.private" as const;
  if (new TextEncoder().encode(text).length > MAX_TEXT_BYTES) return "paste.limit" as const;
}

export function makeSnippet(textContent: string, id: string = crypto.randomUUID()): ComposerAttachment {
  return { id, kind: "pasted", textContent, name: summarizeFirstLine(textContent),
    lineCount: countLines(textContent), byteLength: new TextEncoder().encode(textContent).length };
}

export function evaluatePlainTextPaste(rawText: string, existingCount: number, forceInline = false): PasteDecision {
  const reason = validatePaste(rawText);
  if (reason) return { kind: "blocked", reason };
  const text = rawText.replace(/\r\n?/g, "\n");
  if (forceInline || !text.trim() || /^\/\S+[^\n]*$/.test(text.trim()) ||
      (countLines(text) < PASTE_COLLAPSE_MIN_LINES && text.length < PASTE_COLLAPSE_MIN_CHARS)) return { kind: "inline" };
  if (existingCount >= MAX_PASTED_SNIPPETS_PER_TURN) return { kind: "blocked", reason: "paste.count" };
  return { kind: "collapse", attachment: makeSnippet(text) };
}

/** Keep the whole text in memory for the current chat and export. Bound each local copy at serialization. */
export function pastedSnippets(attachments: ComposerAttachment[]): PastedSnippetMeta[] | undefined {
  const snippets = attachments.filter(a => a.kind === "pasted" && typeof a.textContent === "string");
  return snippets.length ? snippets.map(a => {
    const content = a.textContent!;
    return { id: a.id, preview: summarizeFirstLine(content), content,
      lineCount: countLines(content), byteLength: new TextEncoder().encode(content).length };
  }) : undefined;
}

export function storedSnippet(s: PastedSnippetMeta): PastedSnippetMeta {
  if (s.content.length <= MAX_STORED_SNIPPET_CHARS) return s;
  const content = s.content.slice(0, MAX_STORED_SNIPPET_CHARS).replace(/[\uD800-\uDBFF]$/, "");
  return { ...s, content, preview: summarizeFirstLine(content), truncated: true };
}

export function toStoredPastedSnippets(attachments: ComposerAttachment[]) {
  return pastedSnippets(attachments)?.map(storedSnippet);
}
