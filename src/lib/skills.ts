import { parse } from "yaml";
import type { ManagedSkillItem, SkillSummary } from "../types.ts";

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
  lockedBot?: string;
  installTarget?: string;
  learn?: boolean;
  mentionCaret?: number;
}

export function normalizeSkillInstallTarget(
  raw: string,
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
      return { ok: false, error: "无法解析安装链接，请检查 identifier" };
    }
  }
  if (/^clawhub\//i.test(id)) return { ok: false, error: "ClawHub 来源已停用，请改用 GitHub owner/repo/skill" };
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
      error: "请输入 official/分类/名、GitHub owner/repo/skill 或不带凭据的 https://…/SKILL.md",
    };
  }
  return { ok: true, identifier: id };
}

/** 生成符合 agentskills.io 与 Hermes 规范的新建 SKILL.md 模板 */
export function buildDefaultSkillMarkdown(
  rawName = "my-workflow",
  category = "general",
  description = "简述这项技能解决什么任务（建议 60 字以内）",
): string {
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
    `description: "${description.replace(/"/g, "'")}"`,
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
    "说明触发并加载该技能的具体任务场景或前置信号。",
    "",
    "## Procedure",
    "1. 第一步检查与收集上下文",
    "2. 第二步执行核心命令或工具调用",
    "",
    "## Pitfalls",
    "- 记录已知的易错点与规避办法",
    "",
    "## Verification",
    "说明如何验证执行结果已达成预期。",
    "",
  ].join("\n");
}

export function inspectSkillFrontmatter(markdown: string) {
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
    ? "请用两行 --- 包裹有效的 YAML Frontmatter"
    : !VALID_SKILL_SLUG.test(name)
      ? "name 需为 1–64 位小写字母、数字、连字符或下划线，以字母或数字开头"
      : !description
        ? "description 不能为空"
        : typeof category !== "string" || !VALID_SKILL_SLUG.test(category)
          ? "分类格式有误"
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
export function composeLearnDraft(sourceInput?: string): string {
  const clean = (sourceInput || "").trim();
  if (!clean) {
    return "/learn 请将我们刚才在本次对话中验证通过的操作流程、关键命令与避坑要点，按标准规范提炼保存为一个可复用的 Skill：";
  }
  return `/learn ${clean}`;
}
