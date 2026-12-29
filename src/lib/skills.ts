import { parse } from "yaml";
import type { ManagedSkillItem, SkillSummary } from "../types.ts";
import { defaultTranslator, type Translator } from "./i18n.ts";

/** Hermes 模型技能索引的默认单条简介长度建议上限 */
export const SKILL_DESC_RECOMMENDED_LIMIT = 60;

const VALID_SKILL_SLUG = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export type SkillListFilter = "all" | "enabled" | "custom" | "disabled";

/** 从全量管理态技能列表中提取供输入框 `@` 补全使用的已启用列表（严守铁律 S6） */
export function activeSkillsForCompletion(items: ManagedSkillItem[]): SkillSummary[] {
  return items
    .filter((item) => item.enabled)
    .map((item) => ({
      name: item.name,
      description: item.description,
      category: item.category,
    }));
}

export interface SkillScope {
  profileId: string;
  botId: string;
  transport: "gateway" | "api";
  sessionId?: string | null;
  workingDir?: string | null;
}

export interface SkillEntry {
  installTarget?: string;
  learn?: boolean;
  mentionCaret?: number;
}

export function normalizeSkillInstallTarget(
  raw: string,
  t: Translator = defaultTranslator,
): { ok: true; identifier: string } | { ok: false; error: string } {
  let id = raw.trim();
  if (/^hermes:/i.test(id)) {
    try {
      const link = new URL(id);
      if (
        link.host !== "skill" ||
        link.pathname !== "/install" ||
        link.username ||
        link.password ||
        link.hash ||
        link.searchParams.getAll("identifier").length !== 1
      )
        throw Error();
      id = link.searchParams.get("identifier")!.trim();
    } catch {
      return { ok: false, error: t("skills.err.invalidInstallLink") };
    }
  }
  if (/^clawhub\//i.test(id)) return { ok: false, error: t("skills.err.clawhubDeprecated") };
  const url = id.startsWith("https://");
  const parts = (url ? id.slice(8) : id).split("/");
  if (
    id.length > 320 ||
    parts.length < (url ? 2 : 3) ||
    parts.some((part) => !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(part) || part.includes("..")) ||
    (url && !id.endsWith("/SKILL.md"))
  ) {
    return {
      ok: false,
      error: t("skills.err.invalidIdentifier"),
    };
  }
  return { ok: true, identifier: id };
}

/** 生成符合 agentskills.io 与 Hermes 规范的新建 SKILL.md 模板 */
export function buildDefaultSkillMarkdown(
  rawName = "my-workflow",
  category = "general",
  description?: string,
  t: Translator = defaultTranslator,
): string {
  const resolvedDesc = description ?? t("skills.tpl.description");
  const slug =
    rawName
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "my-workflow";
  const cat =
    category
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-") || "general";

  return [
    "---",
    `name: ${slug}`,
    `description: "${resolvedDesc.replace(/"/g, "'")}"`,
    "version: 1.0.0",
    "metadata:",
    "  hermes:",
    `    category: ${cat}`,
    "    tags: []",
    "---",
    "",
    `# ${slug}`,
    "",
    "## When to Use",
    t("skills.tpl.whenToUse"),
    "",
    "## Procedure",
    t("skills.tpl.step1"),
    t("skills.tpl.step2"),
    "",
    "## Pitfalls",
    t("skills.tpl.pitfalls"),
    "",
    "## Verification",
    t("skills.tpl.verification"),
    "",
  ].join("\n");
}

export function inspectSkillFrontmatter(markdown: string, t: Translator = defaultTranslator) {
  const header = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(markdown);
  let data;
  try {
    if (header) data = parse(header[1], { maxAliasCount: 0 });
  } catch {
    /* 正在输入 YAML */
  }
  const name = typeof data?.name === "string" ? data.name : "";
  const description = typeof data?.description === "string" ? data.description.trim() : "";
  const category = data?.metadata?.hermes?.category ?? data?.category ?? "general";
  const error = !data
    ? t("skills.err.frontmatterMissing")
    : !VALID_SKILL_SLUG.test(name)
      ? t("skills.err.invalidName")
      : !description
        ? t("skills.err.emptyDescription")
        : typeof category !== "string" || !VALID_SKILL_SLUG.test(category)
          ? t("skills.err.invalidCategory")
          : undefined;
  return { valid: !error, name, description, category, error };
}

export function appendSkillDraft<T extends { text: string; textVersion?: number }>(draft: T, text: string) {
  return {
    ...draft,
    text: draft.text ? draft.text + "\n" + text : text,
    textVersion: (draft.textVersion ?? 0) + 1,
  };
}

/** 排序与过滤：已启用优先、自建/Hub 优先于内置，已停用排末尾 */
export function filterManagedSkills(
  skills: ManagedSkillItem[],
  query: string,
  filter: SkillListFilter,
): ManagedSkillItem[] {
  const q = query.trim().toLowerCase();
  const sourceRank: Record<string, number> = {
    custom: 0,
    hub: 1,
    external: 2,
    bundled: 3,
    remote: 4,
    unknown: 5,
  };

  return skills
    .filter((sk) => {
      if (filter === "enabled" && !sk.enabled) return false;
      if (filter === "disabled" && sk.enabled) return false;
      if (filter === "custom" && sk.sourceKind !== "custom" && sk.sourceKind !== "hub") {
        return false;
      }
      if (!q) return true;
      return (
        sk.name.toLowerCase().includes(q) ||
        sk.category.toLowerCase().includes(q) ||
        sk.description.toLowerCase().includes(q) ||
        sk.tags.some((t) => t.toLowerCase().includes(q))
      );
    })
    .sort((a, b) => {
      if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
      const ra = sourceRank[a.sourceKind] ?? 9;
      const rb = sourceRank[b.sourceKind] ?? 9;
      if (ra !== rb) return ra - rb;
      return a.name.localeCompare(b.name);
    });
}

/** 组装交给当前会话输入框的 `/learn` 提炼草稿文本 */
export function composeLearnDraft(sourceInput?: string, t: Translator = defaultTranslator): string {
  const clean = (sourceInput || "").trim();
  if (!clean) {
    return t("skills.learnDraftPrompt");
  }
  return `/learn ${clean}`;
}
