import { isThemePreset } from "./preferences.ts";
import type { BotSummary, MentionCandidate, SkillSummary } from "../types.ts";
import { completeMentionToken, mentionTokenBeforeCaret } from "./contextRefs.ts";
import { botAccentHex } from "./bots.ts";
import { defaultTranslator, type Translator } from "./i18n.ts";

/** 输入框里光标前面那个还没写完的 `@技能名`。start 是 @ 所在的位置 */
export interface SkillToken {
  start: number;
  query: string;
}

/** 技能名允许的字符：字母、数字、连字符、下划线、点、冒号 */
const NAME_CHARS = "[A-Za-z0-9_.:-]";
const SKILL_MENTION = new RegExp(`(^|\\s)@(${NAME_CHARS}+)`, "g");

/**
 * 光标前紧挨着一个 `@词` 时返回它。@ 必须在行首或空白之后，
 * 邮箱、代码里的 a@b 之类不会触发补全。
 */
export function skillTokenBefore(text: string, caret: number): SkillToken | null {
  const token = mentionTokenBeforeCaret(text, caret);
  return token && { start: token.start, query: token.query };
}

/** 名字以输入开头的排前面，其余按名字或简介里是否包含输入来配 */
export function matchSkills(
  skills: SkillSummary[],
  query: string,
  limit = 8
): SkillSummary[] {
  const needle = query.toLowerCase();
  const prefixed: SkillSummary[] = [];
  const mentioned: SkillSummary[] = [];
  for (const skill of skills) {
    const name = skill.name.toLowerCase();
    if (name.startsWith(needle)) {
      prefixed.push(skill);
    } else if (
      needle &&
      (name.includes(needle) || skill.description.toLowerCase().includes(needle))
    ) {
      mentioned.push(skill);
    }
  }
  return [...prefixed, ...mentioned].slice(0, limit);
}

/**
 * 联合匹配专家分身（排前面）与技能（排后面）。
 * 节点上至少有两个分身时才列分身，当前所在的那个不列（给自己发消息没有意义）。
 */
export function matchMentions(
  bots: BotSummary[],
  activeBotId: string,
  skills: SkillSummary[],
  query: string,
  limit = 9,
  t: Translator = defaultTranslator,
): MentionCandidate[] {
  const needle = query.toLowerCase();
  const botCandidates: MentionCandidate[] = [];

  for (const bot of bots) {
    if (bots.length < 2 || bot.id === activeBotId) continue;
    const idMatch = bot.id.toLowerCase().includes(needle);
    const nameMatch = bot.name.toLowerCase().includes(needle);
    const descMatch = needle.length > 0 && bot.description.toLowerCase().includes(needle);
    if (!needle || idMatch || nameMatch || descMatch) {
      botCandidates.push({
        kind: "bot",
        name: bot.id,
        label: bot.name,
        description: bot.description || (bot.isDefault ? t("mention.defaultAgent") : t("mention.expertBot")),
        accentHex: botAccentHex(bot.id),
      });
    }
  }

  // 分身再多也要给技能留出位置
  const remaining = Math.max(3, limit - botCandidates.length);
  const skillCandidates: MentionCandidate[] = matchSkills(skills, query, remaining).map(
    (sk) => ({
      kind: "skill",
      name: sk.name,
      label: sk.name,
      description: sk.description,
    })
  );

  return [...botCandidates.slice(0, 5), ...skillCandidates].slice(0, limit);
}

/** 把光标前的 `@词` 替换成完整的技能名，后面补一个空格 */
export function completeSkill(
  text: string,
  caret: number,
  name: string
): { text: string; caret: number } {
  return completeMentionToken(text, caret, name);
}

/** 消息里点到、而且服务端确实装了的技能名，去重后用空格连起来 */
export function skillHintOf(
  text: string,
  skills: SkillSummary[]
): string | null {
  const known = new Set(skills.map((skill) => skill.name.toLowerCase()));
  const hits = new Set<string>();
  for (const match of text.matchAll(SKILL_MENTION)) {
    if (text[match.index + match[0].length] === "/") continue;
    // 句末的标点不是名字的一部分："帮我 @pdf。" 点的是 pdf
    const name = match[2].replace(/[.,:;!?]+$/, "");
    if (known.has(name.toLowerCase())) hits.add(name);
  }
  return hits.size > 0 ? [...hits].join(" ") : null;
}

export type SlashCommand =
  | { kind: "plan-toggle" | "plan-off" }
  | { kind: "providers" }
  | { kind: "settings" }
  | { kind: "theme"; mode?: import("./preferences.ts").ThemeCommandMode }
  | { kind: "cwd"; path: string }
  | { kind: "clear-cwd" }
  | { kind: "skills"; installTarget?: string }
  | { kind: "learn-sheet" }
  | { kind: "memory" }
  | { kind: "jobs" }
  | { kind: "bots" }
  | { kind: "group" }
  | { kind: "compute"; query: string }
  | { kind: "effort"; rawLevel: string }
  | { kind: "context" }
  | { kind: "export" }
  | { kind: "rollback" }
  | { kind: "fork" }
  | { kind: "new-or-reset" }
  | { kind: "palette" };

/**
 * 输入框与命令面板共用的斜杠命令。只认这几个，
 * 其余以 / 开头的内容（路径、正则）原样当消息发出去。
 *
 * `/new` 和 `/reset` 归成同一种：普通对话里是开新对话，
 * 在分身的永久 Bot Chat 里改发 `/compact` 压缩上下文（铁律 18，由调用方决定）。
 * 后面还跟着别的内容时不算命令，比如 `/new-api 的用法`。
 */
export function parseSlashCommand(text: string): SlashCommand | null {
  const trimmed = text.trim();
  if (trimmed === "/") return { kind: "palette" };
  const [head, ...rest] = trimmed.split(/\s+/);
  const command = head.toLowerCase();
  if (!rest.length && command === "/plan") return { kind: "plan-toggle" };
  if (!rest.length && command === "/fast") return { kind: "plan-off" };
  if (!rest.length && (command === "/settings" || command === "/prefs")) return { kind: "settings" };
  if (!rest.length && (command === "/provider" || command === "/providers")) return { kind: "providers" };
  if (command === "/theme") {
    if (!rest.length) return { kind: "theme" };
    const mode = rest[0].toLowerCase();
    if (rest.length === 1 && (isThemePreset(mode) || mode === "warm" || mode === "neutral" || mode === "serif" || mode === "sans")) {
      return { kind: "theme", mode };
    }
    if (rest.length === 1 && mode === "editorial") {
      return { kind: "theme", mode: "serif" };
    }
    if (rest.length === 1 && (mode === "light" || mode === "dark" || mode === "system" || mode === "auto")) {
      return { kind: "theme", mode: mode === "auto" ? "system" : mode };
    }
    return null;
  }
  if (!rest.length && (command === "/ctx" || command === "/context")) return { kind: "context" };
  if (!rest.length && command === "/export") return { kind: "export" };
  if (!rest.length && command === "/rollback") return { kind: "rollback" };
  if (command === "/learn" && !rest.length) return { kind: "learn-sheet" };
  if (command === "/skills") {
    if (!rest.length || (rest.length === 1 && rest[0] === "manage")) return { kind: "skills" };
    if (rest[0] === "install" && rest[1]) return { kind: "skills", installTarget: rest.slice(1).join(" ") };
    return null;
  }
  if (!rest.length && command === "/memory") return { kind: "memory" };
  if (!rest.length && command === "/soul") return { kind: "bots" };
  if (!rest.length && (command === "/jobs" || command === "/cron")) return { kind: "jobs" };
  if (!rest.length && (command === "/bots" || command === "/agents" || command === "/bot")) {
    return { kind: "bots" };
  }
  if (!rest.length && (command === "/group" || command === "/roundtable")) return { kind: "group" };
  if ((command === "/new" || command === "/reset") && rest.length === 0) {
    return { kind: "new-or-reset" };
  }
  if (command === "/model" || command === "/m") return { kind: "compute", query: rest.join(" ") };
  if (command === "/effort" || command === "/e") return rest.length
    ? { kind: "effort", rawLevel: rest.join(" ") } : { kind: "compute", query: "" };
  if (!rest.length && (command === "/fork" || command === "/branch")) return { kind: "fork" };
  if (command === "/cwd") {
    const path = rest.join(" ").trim();
    return path ? { kind: "cwd", path } : { kind: "clear-cwd" };
  }
  return null;
}
