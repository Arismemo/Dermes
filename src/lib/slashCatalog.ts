import { translate, type Translator } from "./i18n.ts";
import { parseSlashCommand } from "./composerInput.ts";

export interface SlashCatalogItem {
  command: string;
  aliases: string[];
  group: "control" | "workspace" | "agents";
  title: string;
  shortcut?: string;
  argPlaceholder?: string;
  disabledReason?: string;
}

export function extractLeadingSlashQuery(text: string, caret: number) {
  if (caret !== text.length) return null;
  return /^\/([A-Za-z0-9_-]*)$/.exec(text)?.[1].toLowerCase() ?? null;
}

export function buildSlashCatalog({isGateway, botCount, isCanonicalBotChat}: {
  isGateway: boolean; botCount: number; isCanonicalBotChat: boolean;
}, t: Translator = key => translate("zh-CN", key)): SlashCatalogItem[] {
  const disabledReason = isGateway ? undefined : t("slash.gateway");
  return [
    { command: "/m", group: "control", aliases: ["model", "compute"], title: t("slash.m"), shortcut: "⌘M" },
    { command: "/cwd", group: "control", aliases: ["dir", "folder", "workspace"], title: t("slash.cwd"), argPlaceholder: t("slash.path") },
    { command: "/plan", group: "control", aliases: [], title: t("slash.plan"), shortcut: "⌘⇧P" },
    { command: "/fast", group: "control", aliases: [], title: t("slash.fast") },
    { command: "/new", group: "control", aliases: ["reset"], title: t(isCanonicalBotChat ? "slash.reset" : "slash.new"),
      shortcut: isCanonicalBotChat ? undefined : "⌘N" },
    { command: "/settings", group: "control", aliases: ["prefs"], title: t("slash.settings"), shortcut: "⌘," },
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
}

export function filterSlashCatalog(items: SlashCatalogItem[], query: string) {
  const needle = query.trim().toLowerCase();
  const direct = items.filter(item => item.command.startsWith("/" + needle));
  return direct.concat(items.filter(item => !direct.includes(item) && item.aliases.some(a => a.startsWith(needle))));
}

// Only complete command prefixes automatically. An alias match alone is insufficient to
// intercept ordinary text (e.g. a directory). Exact commands retain submit's semantics.
export function completeOnEnter(text: string, selected: SlashCatalogItem, navigated: boolean) {
  const lower = text.toLowerCase();
  return navigated || (!parseSlashCommand(text) && lower !== "/compact" && lower !== selected.command &&
    selected.command.startsWith(lower));
}
