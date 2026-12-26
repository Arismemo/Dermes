import type { SkillSummary } from "../types.ts";

/** 输入框里光标前面那个还没写完的 `@技能名`。start 是 @ 所在的位置 */
export interface SkillToken {
  start: number;
  query: string;
}

/** 技能名允许的字符：字母、数字、连字符、下划线、点、冒号 */
const NAME_CHARS = "[A-Za-z0-9_.:-]";
const SKILL_TOKEN = new RegExp(`(^|\\s)@(${NAME_CHARS}*)$`);
const SKILL_MENTION = new RegExp(`(^|\\s)@(${NAME_CHARS}+)`, "g");

/**
 * 光标前紧挨着一个 `@词` 时返回它。@ 必须在行首或空白之后，
 * 邮箱、代码里的 a@b 之类不会触发补全。
 */
export function skillTokenBefore(text: string, caret: number): SkillToken | null {
  const before = text.slice(0, caret);
  const match = SKILL_TOKEN.exec(before);
  if (!match) return null;
  return { start: before.length - match[2].length - 1, query: match[2] };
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

/** 把光标前的 `@词` 替换成完整的技能名，后面补一个空格 */
export function completeSkill(
  text: string,
  caret: number,
  name: string
): { text: string; caret: number } {
  const token = skillTokenBefore(text, caret);
  if (!token) return { text, caret };
  const inserted = `@${name} `;
  return {
    text: text.slice(0, token.start) + inserted + text.slice(caret),
    caret: token.start + inserted.length,
  };
}

/** 消息里点到、而且服务端确实装了的技能名，去重后用空格连起来 */
export function skillHintOf(
  text: string,
  skills: SkillSummary[]
): string | null {
  const known = new Set(skills.map((skill) => skill.name.toLowerCase()));
  const hits = new Set<string>();
  for (const match of text.matchAll(SKILL_MENTION)) {
    // 句末的标点不是名字的一部分："帮我 @pdf。" 点的是 pdf
    const name = match[2].replace(/[.,:;!?]+$/, "");
    if (known.has(name.toLowerCase())) hits.add(name);
  }
  return hits.size > 0 ? [...hits].join(" ") : null;
}

export type SlashCommand =
  | { kind: "cwd"; path: string }
  | { kind: "clear-cwd" }
  | { kind: "jobs" }
  | { kind: "model" }
  | { kind: "fork" }
  | { kind: "palette" };

/**
 * 输入框与命令面板共用的斜杠命令。只认这几个，
 * 其余以 / 开头的内容（路径、正则）原样当消息发出去。
 */
export function parseSlashCommand(text: string): SlashCommand | null {
  const trimmed = text.trim();
  if (trimmed === "/") return { kind: "palette" };
  const [head, ...rest] = trimmed.split(/\s+/);
  const command = head.toLowerCase();
  if (command === "/jobs") return { kind: "jobs" };
  if (command === "/model") return { kind: "model" };
  if (command === "/fork" || command === "/branch") return { kind: "fork" };
  if (command === "/cwd") {
    const path = rest.join(" ").trim();
    return path ? { kind: "cwd", path } : { kind: "clear-cwd" };
  }
  return null;
}
