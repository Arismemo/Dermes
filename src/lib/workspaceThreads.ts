import type { ChatThread } from "../types.ts";
import { ensureCanonicalBotThread, isRoundtableThread } from "./bots.ts";
import { defaultTranslator, type Translator } from "./i18n.ts";
import { accessDenied, type Directory } from "./sessionDirectory.ts";
import { historyRows, scopeKey } from "./sessionHistory.ts";

// One scoped join for the sidebar, restoration and search. Two bots may share a server id.
export function workspaceThreads(profile: string, bots: string[], local: ChatThread[],
  directories: Record<string, Directory>, bindings: Record<string, string> | undefined,
  hidden: string[], reserved: Map<string, string>, native: boolean, remembered: ChatThread[],
  defaultMain: boolean, t: Translator = defaultTranslator) {
  const home = local.filter(t => t.profileId === profile);
  const all = home.filter(isRoundtableThread);
  for (const bot of new Set(["default", ...bots])) {
    const scope = scopeKey(profile, bot, "");
    const entry = directories[scope];
    const denied = accessDenied(entry);
    const own = home.filter(t => !isRoundtableThread(t) && (t.botId ?? "default") === bot);
    const canonical = ensureCanonicalBotThread(own, profile, { id: bot }, 0).thread;
    const remote = denied ? [] : (entry?.rows ?? []).filter(r => r.id !== reserved.get(scope));
    const bound = bindings && Object.prototype.hasOwnProperty.call(bindings, bot) ? bindings[bot] : null;
    const mainId = canonical.remoteSessionId || (!denied && (entry?.canonicalSessionId ||
      bound || remote.find(r => r.title === "Bot Chat")?.id)) || null;
    const rows = historyRows(profile, bot, remote, own, hidden, native, t);
    const match = mainId && rows.find(t => t.remoteSessionId === mainId);
    if (bot !== "default" || defaultMain || mainId || own.includes(canonical)) {
      all.push({ ...canonical, remoteSessionId: mainId, readOnly: match ? match.readOnly : canonical.readOnly });
    }
    const ids = new Set<string>();
    const servers = new Set<string>();
    for (const t of [...rows, ...own, ...(!denied ? remembered : [])]) {
      if (isRoundtableThread(t) || t.profileId !== profile || (t.botId ?? "default") !== bot || t.isCanonicalBotChat || ids.has(t.id)) continue;
      const sid = t.remoteSessionId;
      if (sid && (sid === mainId || servers.has(sid) || hidden.includes(sid) || hidden.includes(scopeKey(profile, bot, sid)))) continue;
      ids.add(t.id);
      if (sid) servers.add(sid);
      all.push(t);
    }
  }
  return all.sort((a, b) => b.updatedAt - a.updatedAt);
}
