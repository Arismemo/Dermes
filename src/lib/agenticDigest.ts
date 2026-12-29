import type { ChatMessage } from "../types.ts";
import { approvalRecordsOf } from "./threads.ts";

export function extractSessionGrantedTools(messages: ChatMessage[], threadId?: string, sessionId?: string | null): string[] {
  const granted = new Set<string>();
  for (const msg of messages) {
    if (msg.role !== "assistant") continue;
    for (const record of approvalRecordsOf(msg.approvalHistory, msg.pendingApproval)) {
      if (record.resolvedChoice !== "session" || record.sending || !record.toolName?.trim()) continue;
      if (threadId && record.grantThreadId !== threadId) continue;
      if (threadId && (record.grantSessionId ?? null) !== (sessionId ?? null)) continue;
      granted.add(record.toolName.trim());
    }
  }
  return [...granted];
}

const WINDOW = 1200;

// Track the fence while ingesting deltas. Its opening line may already have
// fallen out of the window by the time the model emits a heading in code.
export function thinkingWindow() {
  let fence = "", line = "", tail = "", overflow = false;
  return (chunk: string) => {
    const pieces = chunk.split("\n");
    for (let i = 0; i < pieces.length; i++) {
      if (i) {
        const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
        if (!fence && marker) fence = marker;
        else if (fence && marker?.startsWith(fence) && !overflow && line.trim() === marker) fence = "";
        tail = (tail + "\n").slice(-WINDOW);
        line = "";
        overflow = false;
      }
      const piece = pieces[i];
      overflow ||= line.length + piece.length > WINDOW;
      line = (line + piece).slice(0, WINDOW);
      const visible = fence || /^\s*(`{3,}|~{3,})/.test(line) ? " ".repeat(Math.min(WINDOW, piece.length)) : piece;
      tail = (tail + visible).slice(-WINDOW);
    }
    return tail;
  };
}

export function extractLatestThinkingHeadline(reasoning?: string): string | null {
  if (!reasoning) return null;
  let latest = "", fence = "";
  for (const raw of reasoning.slice(-WINDOW).split("\n")) {
    const line = raw.trim();
    const marker = /^(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (marker?.startsWith(fence) && line === marker) fence = "";
      continue;
    }
    if (marker) { fence = marker; continue; }
    const match = /^#{1,4}\s+(.+)$/.exec(line) ?? /^(?:(?:[-*+]|\d+[.)])\s*)?\*\*([^*]+)\*\*/.exec(line);
    if (!match) continue;
    const title = match[1].replace(/[`*_~[\]()]/g, "").replace(/[:：.。…]+$/, "").replace(/\s+/g, " ").trim();
    if (title.length >= 2) latest = title;
  }
  const chars = Array.from(latest);
  return chars.length > 38 ? chars.slice(0, 37).join("") + "…" : latest || null;
}

export interface VerificationRunSummary {
  commandLabel: string;
  verdict: "passed" | "issue" | "ran";
}
export interface WalkthroughDigest {
  mutatedFiles: string[];
  latestVerification: VerificationRunSummary | null;
}

const mutations = new Set(["write_file", "edit_file", "patch", "apply_patch", "create_file",
  "delete_file", "replace_in_file", "str_replace_editor", "multi_edit"]);
const shells = new Set(["terminal", "bash", "sh", "execute_command", "run_command"]);
const verify = /^(cargo\s+(?:test|check|clippy)|npm\s+(?:test|run\s+build)|(?:pnpm|yarn)\s+(?:test|build)|npx\s+tsc|node\s+--test|pytest|python3?\s+-m\s+(?:pytest|unittest)|go\s+test|vitest|jest)(?=\s|$)/i;
const failure = /\b(?:fail(?:ed|ures?)?|panicked|AssertionError)\b|\bERR!|\berror(?:\s*:|\[E\d+\])|\b(?:exit(?:ed)?(?:[ _-]*(?:with[ _-]*)?(?:code|status))?|return[ _-]*code)["']?\s*[:=]?\s*["']?-?[1-9]\d*|"success"\s*:\s*false|"error"\s*:\s*"[^"]+/i;
const passed = /\btest result:\s*ok\b|\b[1-9]\d*\s+(?:tests?\s+)?passed\b|^\s*(?:PASS(?:ED)?|# pass [1-9]\d*|BUILD SUCCESSFUL)\s*$/im;

function verdict(output: string, command: string): VerificationRunSummary["verdict"] {
  const text = output.replace(/\x1b\[[0-9;]*m/g, "")
    .replace(/\b0 (?:failed|failures?)\b|^# fail 0\s*$/gim, "");
  if (failure.test(text)) return "issue";
  if (/\btruncat(?:ed|ion)\b(?!["']?\s*:\s*false)|截断|省略|…|\.\.\.\s*$/i.test(text)) return "ran";
  // Cargo prints "Finished" before the first test starts.
  const checked = /^cargo\s+(check|clippy)$/i.test(command) && /\bFinished\s+\x60?(?:dev|test|release)\b/i.test(text);
  return checked || passed.test(text) ? "passed" : "ran";
}

function field(args: Record<string, unknown>, ...keys: string[]) {
  for (const key of keys) {
    const value = args[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
}

function extractV4aPaths(patchBody: string, requireCompleteEnvelope = false): string[] {
  const trimmed = patchBody.trim();
  if (!trimmed) return [];
  const hasBegin = /^\*\*\*\s*Begin\s+Patch\s*$/m.test(trimmed);
  const hasEnd = /^\*\*\*\s*End\s+Patch\s*$/m.test(trimmed);
  // 非 JSON 参数（如 HTTP Runs 截断 preview）必须包含完整的 Begin/End Patch 包络，避免从半截预览猜测文件名
  if (requireCompleteEnvelope && (!hasBegin || !hasEnd)) {
    return [];
  }
  if ((hasBegin && !hasEnd) || trimmed.endsWith("...") || trimmed.endsWith("…")) {
    if (!hasEnd) return [];
  }
  const isCleanPath = (p: string) => Boolean(p) && !/[\r\n\0]/.test(p) && !p.endsWith("...") && !p.endsWith("…");
  const extracted: string[] = [];
  let lastOpIndex = -1;
  for (const rawLine of trimmed.split(/\r?\n/)) {
    const line = rawLine.trim();
    const movePair = /^\*\*\*\s*Move\s+File:\s*(.+?)\s*->\s*(.+)$/.exec(line);
    if (movePair) {
      const dst = movePair[2].trim();
      if (isCleanPath(dst)) {
        extracted.push(dst);
        lastOpIndex = extracted.length - 1;
      }
      continue;
    }
    const moveTo = /^\*\*\*\s*Move\s+to:\s*(.+)$/i.exec(line);
    if (moveTo) {
      const dst = moveTo[1].trim();
      if (isCleanPath(dst)) {
        if (lastOpIndex >= 0) extracted[lastOpIndex] = dst;
        else extracted.push(dst);
      }
      continue;
    }
    const op = /^\*\*\*\s*(?:Add|Update|Delete)\s+File:\s*(.+)$/.exec(line);
    if (op) {
      const target = op[1].trim();
      if (isCleanPath(target)) {
        extracted.push(target);
        lastOpIndex = extracted.length - 1;
      }
    }
  }
  return extracted;
}

export function extractWalkthroughDigest(message: ChatMessage): WalkthroughDigest | null {
  if (message.role !== "assistant" || message.status !== "done") return null;
  const files = new Set<string>();
  let latestVerification: VerificationRunSummary | null = null;
  for (const tool of message.toolCalls ?? []) {
    if (tool?.status !== "done" || tool.unconfirmed || typeof tool.name !== "string") continue;
    const name = tool.name.toLowerCase();
    if (!mutations.has(name) && !shells.has(name)) continue;
    let args: Record<string, unknown> | null = null;
    let parsedJson = false;
    try {
      const candidate = JSON.parse(tool.arguments);
      if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
        args = candidate as Record<string, unknown>;
        parsedJson = true;
      }
    } catch {
      args = null;
    }
    const output = typeof tool.output === "string" ? tool.output : "";
    if (mutations.has(name)) {
      if (tool.isError || failure.test(output) || /\b(?:denied|no changes|not found|unchanged)\b/i.test(output)) {
        continue;
      }
      if (parsedJson && args) {
        if (args.command === "view" || args.dry_run) continue;
        const path = field(args, "path", "file_path", "filePath", "target_file", "filename");
        if (path && !/[\r\n\0]/.test(path)) {
          files.add(path);
        } else {
          const patchBody = field(args, "patch", "diff", "content");
          if (patchBody) {
            for (const p of extractV4aPaths(patchBody)) files.add(p);
          }
        }
      } else if (typeof tool.arguments === "string" && /^\*\*\*\s*Begin\s+Patch\s*$/m.test(tool.arguments)) {
        // 原生未包装的完整 V4A Patch 文本可提取操作头；仅含截断 preview 字符串的调用绝不猜测路径
        for (const p of extractV4aPaths(tool.arguments, true)) files.add(p);
      }
    } else {
      const rawCommand = parsedJson && args ? field(args, "command", "cmd", "script") : tool.arguments?.trim();
      const command = rawCommand || undefined;
      const match = command && verify.exec(command);
      if (!match || !command || /[;&|`\n]|\$\(|--(?:help|version|dry-run|list)\b/.test(command)) continue;
      const truncatedArgs = !parsedJson && (command.endsWith("...") || command.endsWith("…"));
      const runVerdict: VerificationRunSummary["verdict"] = tool.isError
        ? "issue"
        : truncatedArgs
          ? (failure.test(output) ? "issue" : "ran")
          : verdict(output, match[1]);
      latestVerification = { commandLabel: match[1].replace(/\s+/g, " "), verdict: runVerdict };
    }
  }
  return files.size || latestVerification ? { mutatedFiles: [...files], latestVerification } : null;
}
