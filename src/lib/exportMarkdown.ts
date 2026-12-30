import type { Addition, ChatThread } from "../types.ts";
import { validAnchor } from "./additions.ts";
import { isSecretRelativePath } from "./contextRefs.ts";
import { translate, type TranslationKey } from "./i18n.ts";
import type { ResolvedLocale } from "./preferences.ts";
import { active } from "./subagents.ts";

// Project display fields only. Even reopened transcripts can contain a partial input wrapper.
function visible(text: string) {
  return text.split(/<(?:context_(?:ref|file|folder|git_diff)|attached_file|pasted_text)\b/i, 1)[0];
}

const secret = /(?:authorization|cookie|passwd|password|api[_-]?key|secret|access[_-]?key|token|private[_-]?key|missed_steer|output_tail|tool_trace|live_transcript)["'\s]*[:=]|bearer\s+|sk-[\w-]{6,}|gh[pousr]_|github_pat_|AKIA[A-Z0-9]{16}|:\/\/[^/\s]+:[^/\s]+@|steer\s+did\s+not\s+land|data:[^\s,]*;base64,/i;
function cleanAt(text: string, offset = 0, locale: ResolvedLocale = "zh-CN") {
  // Map a UTF-16 boundary through each pass. Inside a replacement, follow its label.
  function replace(pattern: RegExp, replacement: string, sensitiveOnly = false) {
    const original = offset;
    text = text.replace(pattern, (match, start: number) => {
      if (sensitiveOnly && !secret.test(match)) return match;
      if (start < original) offset += replacement.length - Math.min(match.length, original - start);
      return replacement;
    });
  }
  replace(
    /-----BEGIN [^-\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-\n]*PRIVATE KEY-----|$)/gi,
    translate(locale, "export.redactedPrivateKey"),
  );
  replace(/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, "");
  replace(/[^\n]+/g, translate(locale, "export.redactedSecret"), true);
  return { text, offset };
}

function clean(text: string, locale: ResolvedLocale = "zh-CN") {
  return cleanAt(visible(text), 0, locale).text;
}

export function archiveTitle(text: string, locale: ResolvedLocale = "zh-CN") {
  return clean(text, locale).replace(/\s+/g, " ").trim() || translate(locale, "export.defaultTitle");
}

function label(text: string, locale: ResolvedLocale = "zh-CN") {
  return clean(text, locale).replace(/\s+/g, " ").replace(/[\\`*_{}[\]()<>!~|#]/g, "\\$&");
}

// Untrusted HTML, images and arbitrary (including unfinished) fences cannot escape the block.
function body(text: string, locale: ResolvedLocale = "zh-CN") {
  const value = clean(text, locale);
  if (!/[<]|!\[|`{3}|~{3}/.test(value)) return value;
  let width = 3;
  for (const match of value.matchAll(/`+/g)) width = Math.max(width, match[0].length + 1);
  const fence = "`".repeat(width);
  return [fence, value, fence].join("\n");
}

export function serializeThreadToMarkdown(
  thread: ChatThread,
  exportedAt = new Date(),
  space?: string,
  locale: ResolvedLocale = "zh-CN",
) {
  const t = (key: TranslationKey, vars?: Record<string, string | number>) => translate(locale, key, vars);
  const resolvedSpace = space ?? t("export.defaultSpace");
  const bot = thread.participantBotIds?.map(id => "@" + id).join(" · ") || "@" + (thread.botId || "default");
  const out = [
    "# " + label(archiveTitle(thread.title, locale), locale),
    t("export.metaHeader", {
      time: exportedAt.toISOString(),
      space: label(resolvedSpace, locale),
      bot: label(bot, locale),
    }),
    "---",
  ];
  for (const m of thread.messages) {
    if (m.presentation === "notice") {
      out.push("### " + t(m.producer === "cron" ? "cron.source" : "cron.system"), body(m.content, locale), "---");
      continue;
    }
    if (m.role === "user") {
      out.push(m.steer ? t("export.userSteerHeading") : t("export.userHeading"));
      const refs = m.contextRefs?.filter(r => !isSecretRelativePath(r));
      if (refs?.length) {
        out.push(t("export.refsLine", { refs: refs.map(r => "`@" + clean(r, locale) + "`").join(" · ") }));
      }
      const files = (m.images?.length ?? 0) + (m.attachedFiles?.length ?? 0);
      if (files) out.push(t("export.attachmentsLine", { n: files }));
      for (const snippet of m.pastedSnippets ?? []) {
        out.push(
          "<details><summary>" + t("export.pastedSummary", { n: Number(snippet.lineCount) }) + "</summary>",
          body(snippet.content, locale),
          ...(snippet.truncated ? [t("export.pastedTruncated")] : []),
          "</details>",
        );
      }
      out.push(body(m.content, locale), "---");
      continue;
    }
    if (m.role !== "assistant") continue;
    out.push("### " + label(m.authorBotName || "Hermes", locale) + " · " + label(m.authorBotId ? "@" + m.authorBotId : bot, locale));
    const trace: string[] = [];
    if (m.reasoning?.trim()) trace.push(t("export.reasoningHeading"), body(m.reasoning, locale));
    for (const tool of m.toolCalls ?? []) {
      trace.push(t(tool.status === "done" ? "export.toolDone" : "export.toolUnconfirmed", {
        name: label(tool.name, locale),
      }));
    }
    m.subagents?.forEach((s, i) => trace.push(t("export.subagentLine", {
      n: i + 1,
      title: label(s.title, locale),
      status: active(s) && m.status !== "streaming" ? t("agents.stopped") : t(`agents.${s.status}` as TranslationKey),
    })));
    if (m.usage) {
      trace.push(
        "Tokens · " + m.usage.inputTokens + " in · " + m.usage.outputTokens + " out" +
        (m.usage.sessionTotal ? t("export.sessionTotalSuffix") : ""),
      );
    }
    if (trace.length) out.push("<details><summary>" + t("export.traceSummary") + "</summary>", ...trace, "</details>");
    const notes: Addition[] = m.additions ?? m.steeredNotes?.map(text => ({ id: "", status: "accepted" as const, text })) ?? [];
    // Redact before splitting. An addition can land halfway through a private key.
    const raw = visible(m.content);
    const content = clean(raw, locale);
    let cursor = 0, previous = 0;
    const summary: Addition[] = [];
    const append = (n: Addition) => out.push(
      t("export.additionHeading", {
        status: ({
          accepted: t("export.additionAccepted"),
          pending: t("export.additionPending"),
          failed: t("export.additionFailed"),
          undelivered: t("export.additionUndelivered"),
        })[n.status],
      }),
      body(n.text, locale),
    );
    for (const note of notes) {
      if (!note.anchor || !validAnchor(raw, note) || note.anchor.offset < previous) {
        summary.push(note);
        continue;
      }
      const offset = raw === content ? note.anchor.offset : cleanAt(raw, note.anchor.offset, locale).offset;
      out.push(body(content.slice(cursor, offset), locale));
      append(note);
      previous = note.anchor.offset;
      cursor = Math.max(cursor, offset);
    }
    out.push(body(content.slice(cursor), locale));
    if (summary.length) out.push(t("export.additionSummaryHeading"));
    summary.forEach(append);
    if (m.status !== "done") {
      out.push("> " + ({
        error: t("export.statusError"),
        cancelled: t("export.statusCancelled"),
        incomplete: t("export.statusIncomplete"),
        streaming: t("export.statusStreaming"),
      })[m.status]);
    }
    out.push("---");
  }
  return out.filter(Boolean).join("\n\n") + "\n";
}
