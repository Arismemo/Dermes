import type { Addition, ChatThread } from "../types.ts";
import { validAnchor } from "./additions.ts";
import { isSecretRelativePath } from "./contextRefs.ts";
import { active, statusLabel } from "./subagents.ts";

// Project display fields only. Even reopened transcripts can contain a partial input wrapper.
function visible(text: string) {
  return text.split(/<(?:context_(?:ref|file|folder|git_diff)|attached_file|pasted_text)\b/i, 1)[0];
}

const secret = /(?:authorization|cookie|passwd|password|api[_-]?key|secret|access[_-]?key|token|private[_-]?key|missed_steer|output_tail|tool_trace|live_transcript)["'\s]*[:=]|bearer\s+|sk-[\w-]{6,}|gh[pousr]_|github_pat_|AKIA[A-Z0-9]{16}|:\/\/[^/\s]+:[^/\s]+@|steer\s+did\s+not\s+land|data:[^\s,]*;base64,/i;
function cleanAt(text: string, offset = 0) {
  // Map a UTF-16 boundary through each pass. Inside a replacement, follow its label.
  function replace(pattern: RegExp, replacement: string, sensitiveOnly = false) {
    const original = offset;
    text = text.replace(pattern, (match, start: number) => {
      if (sensitiveOnly && !secret.test(match)) return match;
      if (start < original) offset += replacement.length - Math.min(match.length, original - start);
      return replacement;
    });
  }
  replace(/-----BEGIN [^-\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-\n]*PRIVATE KEY-----|$)/gi, "[已隐藏私钥]");
  replace(/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, "");
  replace(/[^\n]+/g, "[已隐藏敏感内容]", true);
  return { text, offset };
}

function clean(text: string) {
  return cleanAt(visible(text)).text;
}

export function archiveTitle(text: string) {
  return clean(text).replace(/\s+/g, " ").trim() || "Dermes 对话记录";
}

function label(text: string) {
  return clean(text).replace(/\s+/g, " ").replace(/[\\`*_{}[\]()<>!~|#]/g, "\\$&");
}

// Untrusted HTML, images and arbitrary (including unfinished) fences cannot escape the block.
function body(text: string) {
  const value = clean(text);
  if (!/[<]|!\[|`{3}|~{3}/.test(value)) return value;
  let width = 3;
  for (const match of value.matchAll(/`+/g)) width = Math.max(width, match[0].length + 1);
  const fence = "`".repeat(width);
  return [fence, value, fence].join("\n");
}

export function serializeThreadToMarkdown(thread: ChatThread, exportedAt = new Date(), space = "当前节点") {
  const bot = thread.participantBotIds?.map(id => "@" + id).join(" · ") || "@" + (thread.botId || "default");
  const out = ["# " + label(archiveTitle(thread.title)), "- 导出时间：" + exportedAt.toISOString() +
    "\n- 空间：" + label(space) + "\n- 分身：" + label(bot), "---"];
  for (const m of thread.messages) {
    if (m.role === "user") {
      out.push(m.steer ? "### 用户 · 追加指令" : "### 用户");
      const refs = m.contextRefs?.filter(r => !isSecretRelativePath(r));
      if (refs?.length) out.push("> 引用：" + refs.map(r => "`@" + clean(r) + "`").join(" · "));
      const files = (m.images?.length ?? 0) + (m.attachedFiles?.length ?? 0);
      if (files) out.push("> 附件 " + files + " 份（正文及图片未导出）");
      for (const snippet of m.pastedSnippets ?? []) {
        out.push("<details><summary>粘贴片段 · " + Number(snippet.lineCount) + " 行</summary>",
          body(snippet.content), ...(snippet.truncated ? ["（本机仅保留前 24,000 字符）"] : []), "</details>");
      }
      out.push(body(m.content), "---");
      continue;
    }
    if (m.role !== "assistant") continue;
    out.push("### " + label(m.authorBotName || "Hermes") + " · " + label(m.authorBotId ? "@" + m.authorBotId : bot));
    const trace: string[] = [];
    if (m.reasoning?.trim()) trace.push("#### 思考过程", body(m.reasoning));
    for (const t of m.toolCalls ?? []) trace.push("- 工具 " + label(t.name) + (t.status === "done" ? " · 已结束" : " · 未确认结束"));
    m.subagents?.forEach((s, i) => trace.push("- 子代理 #" + (i + 1) + " · " + label(s.title) + " · " +
      (active(s) && m.status !== "streaming" ? "已停止跟踪" : statusLabel[s.status])));
    if (m.usage) trace.push("Tokens · " + m.usage.inputTokens + " in · " + m.usage.outputTokens + " out" + (m.usage.sessionTotal ? "（会话累计）" : ""));
    if (trace.length) out.push("<details><summary>执行轨迹</summary>", ...trace, "</details>");
    const notes: Addition[] = m.additions ?? m.steeredNotes?.map(text => ({ id: "", status: "accepted" as const, text })) ?? [];
    // Redact before splitting. An addition can land halfway through a private key.
    const raw = visible(m.content);
    const content = clean(raw);
    let cursor = 0, previous = 0;
    const summary: Addition[] = [];
    const append = (n: Addition) => out.push("#### 用户追加 · " + ({
      accepted: "已接收", pending: "未确认", failed: "未送达", undelivered: "本轮未处理",
    })[n.status], body(n.text));
    for (const note of notes) {
      if (!note.anchor || !validAnchor(raw, note) || note.anchor.offset < previous) {
        summary.push(note);
        continue;
      }
      const offset = raw === content ? note.anchor.offset : cleanAt(raw, note.anchor.offset).offset;
      out.push(body(content.slice(cursor, offset)));
      append(note);
      previous = note.anchor.offset;
      cursor = Math.max(cursor, offset);
    }
    out.push(body(content.slice(cursor)));
    if (summary.length) out.push("#### 本轮追加（位置未知）");
    summary.forEach(append);
    if (m.status !== "done") out.push("> " + ({ error: "回答出错", cancelled: "已停止", incomplete: "未完成", streaming: "导出时仍在生成" })[m.status]);
    out.push("---");
  }
  return out.filter(Boolean).join("\n\n") + "\n";
}
