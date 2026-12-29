import type { ChatMessage, ChatThread } from "../types.ts";
import { defaultTranslator, type Translator } from "./i18n.ts";

export type Target = { profileId: string; botId: string; sessionId: string };
export type ReviewScope = { sessionId: string; cwd: string; generation: number; revision: number; reviewId: number };
export type CheckpointList = {
  enabled: boolean;
  scope: ReviewScope | null;
  checkpoints: { hash: string; timestamp: string; message: string }[];
};
export type Preview = { diff: string; stat: string; truncated: boolean; permit: number | null };
export type RestoreOutcome = {
  status: "success" | "partial" | "failed" | "unknown";
  detail: string;
  restoredFiles: number | null;
  skippedUserEdits: number;
  skippedOversize: number;
  failedDeletes: number;
  historyRemoved: number | null;
};

export const MAX_DIFF_BYTES = 200 * 1024;
export type DiffLine = { kind: "meta" | "hunk" | "add" | "del" | "context"; text: string };
type FileDiff = {
  path: string;
  from?: string;
  status: "新增" | "删除" | "修改" | "改名" | "复制";
  binary: boolean;
  additions: number;
  deletions: number;
  lines: DiffLine[];
};

// Git quotes non-ASCII bytes as octal escapes with core.quotePath on.
function gitPath(raw: string, prefix = false) {
  const path = raw.split("\t", 1)[0];
  const name = path.startsWith('"') && path.endsWith('"')
    ? path.slice(1, -1).replace(/(?:\\[0-7]{3})+|\\["\\tnr]/g, token =>
      token.length > 2 ? new TextDecoder().decode(Uint8Array.from(token.split("\\").slice(1), n => parseInt(n, 8)))
        : token === '\\"' || token === "\\\\" ? token[1] : token)
    : path;
  return prefix ? name.replace(/^[ab]\//, "") : name;
}

export function parseUnifiedDiff(raw: string, t: Translator = defaultTranslator) {
  const buffer = new Uint8Array(MAX_DIFF_BYTES);
  const { read } = new TextEncoder().encodeInto(raw.slice(0, MAX_DIFF_BYTES + 1), buffer);
  const lines = raw.slice(0, read).split(/\r?\n/);
  const files: FileDiff[] = [];
  let file: FileDiff | undefined;
  let totalAdditions = 0, totalDeletions = 0, old = 0, next = 0;
  let incomplete = false;
  function start(path: string): FileDiff {
    const entry: FileDiff = { path, status: "修改", binary: false, additions: 0, deletions: 0, lines: [] };
    files.push(entry);
    return entry;
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith("diff --git ")) {
      incomplete ||= old > 0 || next > 0;
      old = next = 0;
      const paths = line.slice(11);
      const split = paths.search(/ "?b\//);
      file = start(split >= 0 ? gitPath(paths.slice(split + 1), true) : paths);
      continue;
    }
    const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
    if (hunk) {
      incomplete ||= old > 0 || next > 0;
      old = Number(hunk[1] ?? 1);
      next = Number(hunk[2] ?? 1);
      file ??= start(t("rollback.workspaceFallback"));
      file.lines.push({ kind: "hunk", text: line });
    } else if (file && (old > 0 || next > 0) && !line.startsWith("\\")) {
      const kind = line.startsWith("+") ? "add" : line.startsWith("-") ? "del" : "context";
      if (kind !== "add") old--;
      if (kind !== "del") next--;
      if (kind === "add") { file.additions++; totalAdditions++; }
      if (kind === "del") { file.deletions++; totalDeletions++; }
      incomplete ||= old < 0 || next < 0 || (kind === "context" && !line.startsWith(" "));
      file.lines.push({ kind, text: line });
    } else if (line.startsWith("--- ") && lines[i + 1]?.startsWith("+++ ")) {
      const before = gitPath(line.slice(4), true);
      const after = gitPath(lines[++i].slice(4), true);
      const path = after === "/dev/null" ? before : after;
      if (!file || file.lines.some(l => l.kind === "hunk" || l.text.startsWith("--- "))) file = start(path);
      file.path = path;
      if (before === "/dev/null") file.status = "新增";
      if (after === "/dev/null") file.status = "删除";
      file.lines.push({ kind: "meta", text: line }, { kind: "meta", text: lines[i] });
    } else if (file && line) {
      if (line.startsWith("new file mode ")) file.status = "新增";
      if (line.startsWith("deleted file mode ")) file.status = "删除";
      if (/^(rename|copy) from /.test(line)) file.from = gitPath(line.slice(line.indexOf("from ") + 5));
      if (/^(rename|copy) to /.test(line)) {
        file.status = line.startsWith("rename") ? "改名" : "复制";
        file.path = gitPath(line.slice(line.indexOf("to ") + 3));
      }
      if (/^(Binary files |GIT binary patch)/.test(line)) file.binary = true;
      file.lines.push({ kind: "meta", text: line });
    }
  }
  return { files, totalAdditions, totalDeletions, truncated: read < raw.length || incomplete || old > 0 || next > 0 };
}

const tools = new Set(["write_file", "edit_file", "patch", "apply_patch", "terminal", "bash", "execute_code"]);
export function fileTurn(message: ChatMessage) {
  return message.role === "assistant" && message.status === "done" &&
    !!message.toolCalls?.some(call => call?.status === "done" && tools.has(call.name));
}

export function describeRestore(
  result: RestoreOutcome,
  hash: string,
  t: Translator = defaultTranslator,
) {
  const title = {
    success: t("rollback.restoreSuccess"),
    partial: t("rollback.restorePartial"),
    failed: t("rollback.restoreFailed"),
    unknown: t("rollback.restoreUnknown"),
  };
  return [
    (title[result.status] ?? title.unknown) + " " + hash.slice(0, 8),
    result.restoredFiles != null && t("rollback.restoredFiles", { n: result.restoredFiles }),
    result.skippedUserEdits > 0 && t("rollback.skippedUserEdits", { n: result.skippedUserEdits }),
    result.skippedOversize > 0 && t("rollback.skippedOversize", { n: result.skippedOversize }),
    result.failedDeletes > 0 && t("rollback.failedDeletes", { n: result.failedDeletes }),
    result.historyRemoved != null ? t("rollback.historyRemoved", { n: result.historyRemoved }) : t("rollback.historyPending"),
    result.detail,
  ].filter(Boolean).join(" · ");
}

// Rollback can shorten even canonical Bot Chat. Do not merge its old tail,
// seed a new conversation with it, or store an audit as a model message.
export function invalidateHistory(t: ChatThread): ChatThread {
  return { ...t, messages: [], lastResponseId: null, seedHistoryOnce: false,
    pausedUnknown: null, recoveredApprovals: [] };
}
