import { translate, type Translator } from "./i18n.ts";
import { THEME_PRESETS } from "./preferences.ts";
import { parseSlashCommand } from "./composerInput.ts";

export interface SlashThemeState {
  theme?: "system" | "light" | "dark";
  surfaceStyle?: "neutral" | "warm";
}

export interface SlashSkillCandidate {
  name: string;
  description?: string;
  category?: string;
  enabled?: boolean;
}

export interface SlashCatalogItem {
  command: string;
  aliases: string[];
  group: "control" | "workspace" | "agents" | "skill" | "themeOptions";
  title: string;
  shortcut?: string;
  argPlaceholder?: string;
  disabledReason?: string;
  active?: boolean;
  completeOnly?: boolean;
}

export const THEME_ARG_PLACEHOLDER = [...Object.keys(THEME_PRESETS), "system"].join(" | ");

export function extractLeadingSlashQuery(text: string, caret: number) {
  if (caret !== text.length) return null;
  return /^\/([A-Za-z0-9_-]*)$/.exec(text)?.[1].toLowerCase() ?? null;
}

export function extractThemeSubQuery(text: string, caret: number) {
  if (caret !== text.length) return null;
  return /^\/theme[ \t]+([A-Za-z0-9_-]*)$/i.exec(text)?.[1].toLowerCase() ?? null;
}

export function buildThemeOptionsCatalog(
  state: SlashThemeState = {},
  t: Translator = key => translate("zh-CN", key),
): SlashCatalogItem[] {
  const currentTheme = state.theme ?? "system";
  const currentSurface = state.surfaceStyle ?? "neutral";
  const presets = Object.entries(THEME_PRESETS).map(([mode, { theme, surfaceStyle }]): SlashCatalogItem => ({
    command: `/theme ${mode}`,
    aliases: [mode, surfaceStyle, ...(surfaceStyle === "warm" ? ["paper"] : [])],
    group: "themeOptions",
    title: `${t(`settings.theme.${theme}`)} · ${t(`slash.${surfaceStyle}`)}`,
    active: currentTheme === theme && currentSurface === surfaceStyle,
  }));
  return [...presets, {
    command: "/theme system", aliases: ["system", "auto"], group: "themeOptions",
    title: t("settings.theme.system"), active: currentTheme === "system",
  }];
}

// Rank matches first without hiding the current preset while typing.
export function rankThemeOptions(items: SlashCatalogItem[], subQuery: string) {
  const needle = subQuery.trim().toLowerCase();
  if (!needle) return items;
  const matches = items.filter(item => item.aliases.some(a => a.startsWith(needle)));
  return matches.length ? [...matches, ...items.filter(item => !matches.includes(item))] : [];
}

export function buildSlashCatalog({ isGateway, botCount, isCanonicalBotChat, skills = [] }: {
  isGateway: boolean;
  botCount: number;
  isCanonicalBotChat: boolean;
  skills?: ReadonlyArray<SlashSkillCandidate>;
}, t: Translator = key => translate("zh-CN", key)): SlashCatalogItem[] {
  const disabledReason = isGateway ? undefined : t("slash.gateway");
  const builtins: SlashCatalogItem[] = [
    { command: "/m", group: "control", aliases: ["model", "compute"], title: t("slash.m"), shortcut: "⌘M" },
    { command: "/cwd", group: "control", aliases: ["dir", "folder", "workspace"], title: t("slash.cwd"), argPlaceholder: t("slash.path") },
    { command: "/plan", group: "control", aliases: [], title: t("slash.plan"), shortcut: "⌘⇧P" },
    { command: "/fast", group: "control", aliases: [], title: t("slash.fast") },
    { command: "/new", group: "control", aliases: ["reset"], title: t(isCanonicalBotChat ? "slash.reset" : "slash.new"),
      shortcut: isCanonicalBotChat ? undefined : "⌘N" },
    { command: "/settings", group: "control", aliases: ["prefs"], title: t("slash.settings"), shortcut: "⌘," },
    { command: "/providers", group: "control", aliases: ["provider"], title: t("providers.title") },
    { command: "/theme", group: "control", aliases: ["appearance"], title: t("slash.theme"), argPlaceholder: THEME_ARG_PLACEHOLDER },
    { command: "/rollback", group: "workspace", aliases: ["checkpoint", "restore", "undo"], title: t("slash.rollback"), disabledReason },
    { command: "/ctx", group: "workspace", aliases: ["context", "tokens"], title: t("slash.ctx") },
    { command: "/compact", group: "workspace", aliases: [], title: t("slash.compact"), disabledReason },
    { command: "/export", group: "workspace", aliases: ["markdown", "save"], title: t("slash.export"), shortcut: "⌘⇧E" },
    { command: "/fork", group: "workspace", aliases: ["branch"], title: t("slash.fork") },
    { command: "/bots", group: "agents", aliases: ["soul", "agents", "identity"], title: t("slash.bots"), shortcut: "⌘I" },
    { command: "/skills", group: "agents", aliases: [], title: t("slash.skills") },
    { command: "/memory", group: "agents", aliases: [], title: t("slash.memory") },
    { command: "/jobs", group: "agents", aliases: ["cron", "routines"], title: t("slash.jobs") },
    { command: "/group", group: "agents", aliases: ["roundtable"], title: t(botCount > 1 ? "slash.group" : "slash.more") },
  ];
  const seen = new Set(builtins.map(item => item.command.toLowerCase()));
  const skillItems: SlashCatalogItem[] = [];
  for (const skill of skills) {
    if (!skill?.name || skill.enabled === false) continue;
    const name = skill.name.trim();
    if (!/^[A-Za-z0-9_-]+$/.test(name)) continue;
    const command = "/" + name;
    const key = command.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    skillItems.push({
      command,
      aliases: [],
      group: "skill",
      title: skill.description || skill.category || "",
      completeOnly: true,
    });
  }
  return builtins.concat(skillItems);
}

export function filterSlashCatalog(items: SlashCatalogItem[], query: string) {
  const needle = query.trim().toLowerCase();
  const builtins = items.filter(item => item.group !== "skill");
  const skills = items.filter(item => item.group === "skill");
  const direct = builtins.filter(item => item.command.toLowerCase().startsWith("/" + needle));
  const aliased = builtins.filter(item => !direct.includes(item) && item.aliases.some(a => a.toLowerCase().startsWith(needle)));
  const matchedSkills = skills.filter(item => item.command.toLowerCase().startsWith("/" + needle));
  return [...direct, ...aliased, ...matchedSkills];
}

// Only complete command prefixes automatically. An alias match alone is insufficient to
// intercept ordinary text (e.g. a directory). Exact commands retain submit's semantics.
export function completeOnEnter(text: string, selected: SlashCatalogItem, navigated: boolean) {
  if (selected.group === "themeOptions") {
    const query = extractThemeSubQuery(text, text.length);
    return navigated || query === "" || (query !== null && !parseSlashCommand(text));
  }
  const lower = text.toLowerCase();
  const cmdLower = selected.command.toLowerCase();
  return navigated || (!parseSlashCommand(text) && lower !== "/compact" && lower !== cmdLower &&
    cmdLower.startsWith(lower));
}
