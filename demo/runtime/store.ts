/**
 * Where the demo keeps its state: one JSON document in the browser's localStorage, on the
 * origin the demo server runs on. The real app never uses that origin, so clearing it can
 * only ever remove demo data.
 */
import type {
  BotSummary, ChatThread, CronJobItem, InboxItem, ManagedSkillItem, ProfilePublic, RemoteMessageItem,
} from "../../src/types.ts";

import type { ConfiguredModel, CustomProvider, ProviderStatus } from "../../src/lib/providerStudio.ts";
import type { DemoSession } from "../world.ts";
import { clearAppStorage, STATE_KEY } from "./keys.ts";

export { clearAppStorage, isAppKey, SIGNAL_KEY, STATE_KEY } from "./keys.ts";
import { bots, memory, node, routines, runTimes, sessionId, seedSessions, skillDocs, skills, souls, providers } from "../world.ts";

export interface MemoryFile {
  revision: string;
  content: string;
  exists: boolean;
}

/** A system notification the app asked for while its window was in the background */
export interface DemoNotice {
  title: string;
  body: string;
  urgent: boolean;
  at: number;
}

/** Something the native app would have done outside the web view */
export interface DemoAction {
  label: string;
  detail: string;
  at: number;
}

/** An inbox entry remembers which agent's routine produced it */
export type DemoInboxItem = InboxItem & { botId: string };

export interface DemoState {
  version: 1;
  seededAt: number;
  profiles: ProfilePublic[];
  activeProfileId: string;
  bots: BotSummary[];
  souls: Record<string, string>;
  memory: Record<string, MemoryFile>;
  sessions: DemoSession[];
  /** Agent id to the id of its pinned "Bot Chat" */
  canonical: Record<string, string>;
  jobs: CronJobItem[];
  inbox: DemoInboxItem[];
  skills: ManagedSkillItem[];
  skillDocs: Record<string, string>;
  bundledOptedOut: boolean;
  proxyConfigured: boolean;
  providers: {
    route: string;
    activeProvider: string | null;
    activeModel: string | null;
    builtins: ProviderStatus[];
    custom: CustomProvider[];
    client: ConfiguredModel[];
  };
  /** The app's own conversation store, as the Rust shard store would hold it */
  shards: Record<string, ChatThread>;
  /** Session id to the number of leading messages a compaction dropped */
  compacted: Record<string, number>;
  health: "ok" | "down";
  notices: DemoNotice[];
  actions: DemoAction[];
  deepLinks: string[];
}

const memoryFiles = (): Record<string, MemoryFile> =>
  Object.fromEntries(Object.entries(memory).map(([key, content]) => [key, { revision: "v1", content, exists: true }]));

export function seedState(now: number): DemoState {
  return {
    version: 1,
    seededAt: now,
    profiles: [node],
    activeProfileId: node.id,
    bots: bots.map(bot => ({ ...bot })),
    souls: { ...souls },
    memory: memoryFiles(),
    sessions: [
      ...seedSessions(now),
      ...bots.filter(bot => bot.id !== "default").map(bot => ({
        id: sessionId("bot-chat-" + bot.id), botId: bot.id, title: "Bot Chat", source: "api_server",
        updatedAtMs: now - 7 * 86_400_000, model: bot.model ?? null,
        messages: [
          { id: `msg_chat_${bot.id}_1`, role: "user" as const, createdAtMs: now - 7 * 86_400_000 - 60_000,
            content: `@${bot.id} you are on the Trailhead team from today. Say hello.` },
          { id: `msg_chat_${bot.id}_2`, role: "assistant" as const, createdAtMs: now - 7 * 86_400_000,
            content: `@default understood. I cover ${bot.description.toLowerCase()}. Send me a task any time.` } as RemoteMessageItem,
        ],
      })),
    ],
    canonical: Object.fromEntries(bots.filter(bot => bot.id !== "default").map(bot => [bot.id, sessionId("bot-chat-" + bot.id)])),
    jobs: routines.map(job => ({ ...job, ...runTimes(job, now) })),
    inbox: [{ sessionId: sessionId("nightly-test-run"), executionId: "run-4102", jobId: "job-6", botId: "coder",
      deliveredAt: Math.floor((now - 390 * 60_000) / 1000), unread: true, running: false }],
    skills: skills.map(skill => ({ ...skill })),
    skillDocs: { ...skillDocs },
    bundledOptedOut: false,
    proxyConfigured: false,
    providers: { ...providers, builtins: providers.builtins.map(row => ({ ...row })),
      custom: providers.custom.map(row => ({ ...row, models: row.models.map(model => ({ ...model })) })), client: [] },
    shards: {},
    compacted: {},
    health: "ok",
    notices: [],
    actions: [],
    deepLinks: [],
  };
}

export function loadState(storage: Storage, now: number): DemoState {
  try {
    const raw = storage.getItem(STATE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as DemoState;
      const complete = parsed?.version === 1 && Array.isArray(parsed.sessions) && Array.isArray(parsed.bots) &&
        Array.isArray(parsed.jobs) && parsed.shards && typeof parsed.shards === "object";
      // State saved by an earlier build of the demo may lack a field that was added since
      if (complete) return { ...seedState(now), ...parsed };
    }
  } catch {
    // Unreadable state is the same as no state: start over from the seed
  }
  return seedState(now);
}

export function saveState(storage: Storage, state: DemoState): void {
  try {
    storage.setItem(STATE_KEY, JSON.stringify(state));
  } catch {
    // Out of quota: the demo keeps running on what it has in memory
  }
}
