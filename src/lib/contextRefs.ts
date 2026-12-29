import { splitFeedback } from "./structuredFeedback.ts";
import { makeSnippet, toStoredPastedSnippets, validatePaste } from "./pastedSnippets.ts";
import { isSecretFile } from "./attachments.ts";
import { defaultTranslator, type Translator } from "./i18n.ts";
import type { MentionCandidate, WorkspacePathCandidate } from "../types.ts";

export interface WorkspaceScope {
  sshTarget?: string;
  profileId: string;
  botId: string;
  expectedTransport: "api" | "gateway";
  sessionId: string | null;
  workingDir: string;
}
export interface ExpandedRefsBlock {
  appendedMarkdown: string;
  resolvedLabels: string[];
  skippedNotices: string[];
}

const reserved = /^(?:\.git|\.hg|\.svn|node_modules|target|dist|build|\.next|\.?venv|__pycache__|\.idea|\.vscode|\.ssh|\.gnupg|\.aws|\.kube|\.hermes|id_rsa|id_ed25519|id_dsa|id_ecdsa|authorized_keys|known_hosts|\.netrc|\.npmrc|\.pypirc|\.git-credentials|credentials\.json)$/i;

export function isSecretRelativePath(path: string) {
  return path.includes("..") || path.replace(/\/$/, "").split("/").some(part =>
    !/^[\p{L}\p{N}_.-]+$/u.test(part) || part === "." || reserved.test(part) ||
    /^\.(pem|key|p12|pfx|keystore)$/i.test(part) || isSecretFile({ name: part.toLowerCase() } as File));
}

export function mentionTokenBeforeCaret(text: string, caret: number) {
  const match = /(?:^|\s)@([\p{L}\p{N}_./:-]*)$/u.exec(text.slice(0, caret));
  if (!match || match[1].includes("..") || match[1].startsWith("/")) return null;
  const query = match[1];
  return { start: caret - query.length - 1, query, isPathQuery: query.includes("/") };
}

export function completeMentionToken(text: string, caret: number, name: string, isDir = false) {
  const token = mentionTokenBeforeCaret(text, caret);
  if (!token) return { text, caret };
  const insert = "@" + (isDir ? name.replace(/\/?$/, "/") : name + " ");
  return { text: text.slice(0, token.start) + insert + text.slice(caret), caret: token.start + insert.length };
}

export function extractWorkspaceRefTokens(text: string, bots: Set<string>, skills: Set<string>) {
  const files = new Set<string>();
  let includeGitDiff = false;
  for (const match of text.matchAll(/(?:^|\s)@([^\s，。！？、；：,;!?）)\]】]+)/gu)) {
    const path = match[1].replace(/[.:]+$/, "");
    const key = path.toLowerCase();
    if (!path || bots.has(key) || skills.has(key)) continue;
    if (key === "diff" || key === "git-diff") includeGitDiff = true;
    else if (!isSecretRelativePath(path)) files.add(path);
  }
  return { includeGitDiff, filePaths: [...files] };
}

export function mergeMentions(
  primary: MentionCandidate[],
  query: string,
  paths: WorkspacePathCandidate[],
  known: Set<string>,
  t: Translator = defaultTranslator,
) {
  const workspace: MentionCandidate[] = [];
  if ("diff".startsWith(query.toLowerCase()) && !known.has("diff")) {
    workspace.push({ kind: "diff", name: "diff", label: "Git", description: t("mention.gitDiff") });
  }
  for (const { relativePath: name, isDir } of paths) {
    if (!isSecretRelativePath(name) && !known.has(name.toLowerCase()) && !/^(git-)?diff$/i.test(name)) {
      workspace.push({ kind: "file", name, label: name, description: "", isDir });
    }
  }
  return [...primary.slice(0, 10 - Math.min(3, workspace.length)), ...workspace].slice(0, 10);
}

// The API persists its input. Strip even a partially returned tail before
// building local history, a fork, a copied message, or a restored draft.
export function visibleUserMessage(input: string) {
  const { text, feedback } = splitFeedback(input);
  const message = visibleBody(text);
  return feedback ? { ...message, feedback } : message;
}

function visibleBody(input: string) {
  const content = input.replaceAll("@\u2060", "@");
  const start = content.indexOf("\n\n<context_ref dermes=");
  const visible = start < 0 ? content : content.slice(0, start);
  const marker = visible.search(/\n\n<pasted_text\b/);
  if (marker >= 0) {
    const cards = [];
    for (const match of visible.slice(marker).matchAll(/<pasted_text index="\d+" lines="\d+">\n([\s\S]*?)\n<\/pasted_text>/g)) {
      if (!validatePaste(match[1])) cards.push(makeSnippet(match[1], "remote-" + match.index));
      if (cards.length >= 8) break;
    }
    return { ...visibleUserMessageWithoutPaste(visible.slice(0, marker) + (start < 0 ? "" : content.slice(start))),
      pastedSnippets: toStoredPastedSnippets(cards) };
  }
  return visibleUserMessageWithoutPaste(content);
}

function visibleUserMessageWithoutPaste(content: string) {
  const start = content.indexOf("\n\n<context_ref dermes=");
  if (start < 0) return { content };
  const labels = /^\n\n<context_ref dermes="([^"]*)">/.exec(content.slice(start))?.[1];
  return { content: content.slice(0, start), contextRefs: labels?.split(" ").filter(v => !isSecretRelativePath(v)) };
}
