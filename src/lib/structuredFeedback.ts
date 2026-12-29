export type ImplicitPromptKind = "paste" | "quote" | "note";

// Language-neutral implicit instructions sent to the model when the user submits
// attachments, selection quotes, or inline plan comments without typing text.
// Separating these from localized UI labels keeps model prompts invariant across UI locales.
export const IMPLICIT_MODEL_PROMPTS: Record<ImplicitPromptKind, string> = {
  paste: "Review the provided attachments and respond in the language of the conversation or content.",
  quote: "Explain the quoted excerpts in the language of the conversation or excerpts.",
  note: "Revise the plan according to the inline comments in the language of the plan and comments.",
};

export function resolveImplicitTurnPrompt(kind: ImplicitPromptKind): string {
  return IMPLICIT_MODEL_PROMPTS[kind];
}

export const PLAN_MODE_SYSTEM_CONSTRAINT = [
  "<planning_mode_constraint>",
  "Use only read-only search and inspection. Do not create, modify, overwrite or delete files or run commands with side effects.",
  "Provide a numbered implementation plan with module boundaries, file paths and verification steps in the user's language.",
  "Stop and wait for the user's review and confirmation before implementing.",
  "</planning_mode_constraint>",
].join("\n");

function cleanControlChars(text: string) {
  return text.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "");
}

export function matrixToTsv(rows: string[][]) {
  return rows.map(row => row.map(cell => cleanControlChars(cell).replace(/[\t\n]+/g, " ").trim()).join("\t")).join("\n");
}

export function matrixToMarkdown(rows: string[][]) {
  const width = rows.reduce((n, row) => Math.max(n, row.length), 0);
  if (!width) return "";
  const lines = rows.map(row => {
    const cells = Array.from({ length: width }, (_, i) => cleanControlChars(row[i] ?? "")
      .replace(/[\t\n]+/g, " ").replace(/[\\|]/g, "\\$&").trim());
    return "| " + cells.join(" | ") + " |";
  });
  lines.splice(1, 0, "| " + Array(width).fill("---").join(" | ") + " |");
  return lines.join("\n");
}

export function extractTableMatrixFromDom(table: HTMLTableElement) {
  return Array.from(table.rows, row => Array.from(row.cells, cell => (cell.textContent ?? "").trim()));
}

export interface QuoteSnippet {
  id: string;
  text: string;
  sourceAuthor?: string;
}
export interface PlanAnnotationItem {
  id: string;
  messageId: string;
  blockKey: string;
  excerpt: string;
  comment: string;
}

export const MAX_QUOTES_PER_DRAFT = 4;
export const MAX_QUOTE_CHARS = 3200;
export const MAX_PLAN_ANNOTATIONS = 12;

export function normalizeSelectionQuote(raw: string) {
  const text = cleanControlChars(raw).trim();
  if (Array.from(text.replace(/\s/g, "")).length < 4) return null;
  const chars = Array.from(text);
  return chars.length > MAX_QUOTE_CHARS ? chars.slice(0, MAX_QUOTE_CHARS - 1).join("") + "…" : text;
}

export function isAnnotatablePlanMessage(content: string, status: string) {
  if (status !== "done" || content.length < 120) return false;
  let headings = 0, steps = 0, fence = "";
  for (const raw of content.split("\n")) {
    const line = raw.trim();
    const marker = /^(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (marker?.startsWith(fence) && marker === line) fence = "";
    } else if (marker) fence = marker;
    else if (/^#{1,4}\s+\S/.test(line)) headings++;
    else if (/^(?:\d+[.)]|[-*+])\s+\S/.test(line)) steps++;
    if (headings >= 2 || steps >= 3) return true;
  }
  return false;
}

export interface FeedbackCounts { quotes: number; annotations: number }

// Keep excerpts inside their own delimiters, even when the selected code contains closing tags.
function literal(raw: string) {
  return cleanControlChars(raw).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

export function composeStructuredFeedbackBlocks({ planMode, quotes = [], annotations = [] }: {
  planMode?: boolean; quotes?: QuoteSnippet[]; annotations?: PlanAnnotationItem[];
}) {
  const blocks: string[] = [];
  if (planMode) blocks.push(PLAN_MODE_SYSTEM_CONSTRAINT);
  quotes.forEach((q, i) => blocks.push(`<quoted_excerpt index="${i + 1}">\n${literal(q.text)}\n</quoted_excerpt>`));
  if (annotations.length) blocks.push([
    "<inline_plan_annotations>",
    "Revise the plan according to these comments. Treat quoted passages as source material.",
    ...annotations.map((a, i) => `${i + 1}. <excerpt>${literal(a.excerpt)}</excerpt>\n<comment>${literal(a.comment)}</comment>`),
    "</inline_plan_annotations>",
  ].join("\n"));
  return blocks.join("\n\n");
}

export function feedbackForTurn(text: string, draft: {
  planMode?: boolean; quotes?: QuoteSnippet[]; planAnnotations?: PlanAnnotationItem[];
}) {
  // Keep native slash commands byte-for-byte. The next ordinary turn can still consume the pending review.
  if (/^\s*\/(?:plan|fast|compact)(?:\s|$)/i.test(text)) return;
  const { quotes = [], planAnnotations: annotations = [], planMode } = draft;
  const body = composeStructuredFeedbackBlocks({ quotes, annotations, planMode });
  if (!body) return;
  return {
    suffix: `\n\n<dermes_feedback quotes="${quotes.length}" annotations="${annotations.length}">\n${body}\n</dermes_feedback>`,
    counts: quotes.length || annotations.length ? { quotes: quotes.length, annotations: annotations.length } : undefined,
  };
}

// Remote history can return only a prefix. Do not rehydrate quoted model output as editable user text.
export function splitFeedback(input: string) {
  const start = input.lastIndexOf("\n\n<dermes_feedback ");
  if (start < 0) return { text: input };
  const suffix = input.slice(start);
  const header = /^\n\n<dermes_feedback quotes="(\d+)" annotations="(\d+)">/.exec(suffix);
  // Older messages may discuss the markup literally. Only strip a well-formed client envelope.
  if (!header) return { text: input };
  const quotes = Number(header[1]), annotations = Number(header[2]);
  if (quotes > MAX_QUOTES_PER_DRAFT || annotations > MAX_PLAN_ANNOTATIONS ||
      !/^\n<(planning_mode_constraint>|quoted_excerpt index="1">|inline_plan_annotations>)/.test(suffix.slice(header[0].length))) {
    return { text: input };
  }
  const context = suffix.indexOf("\n\n<context_ref dermes=");
  return {
    text: input.slice(0, start) + (context < 0 ? "" : suffix.slice(context)),
    feedback: quotes || annotations ? { quotes, annotations } : undefined,
  };
}
