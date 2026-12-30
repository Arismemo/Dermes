/**
 * Everything the demo shows lives here: a fictional cycling app called Trailhead and the
 * five agents that work on it. Names, numbers, paths and URLs are made up. Hosts end in
 * `.invalid` or `.example`, which never resolve, so nothing in the demo can reach a real
 * service even by accident.
 */
import type {
  BotSummary, CronJobItem, ManagedSkillItem, ModelOption, ProfilePublic, RemoteMessageItem,
} from "../src/types.ts";
import type { ConfiguredModel, CustomProvider, ProviderStatus } from "../src/lib/providerStudio.ts";

export const PROFILE_ID = "trailhead";
export const PROJECT_DIR = "/Projects/trailhead";
/** One agent's history has a second page to load, which is 51 sessions or more */
const WEEKLY_REPORTS = 54;

export const node: ProfilePublic = {
  id: PROFILE_ID,
  name: "Trailhead Studio",
  baseUrl: "http://dermes-demo.invalid:8642",
  model: "gpt-5.4",
  provider: "openai",
  transportMode: "auto",
  hasSshTunnel: false,
  hasApiKey: true,
};

export const bots: BotSummary[] = [
  { id: "default", name: "Hermes", description: "Coordinates the Trailhead team and answers general questions",
    isDefault: true, hasSoul: true, busy: false, model: "gpt-5.4", provider: "openai" },
  { id: "coder", name: "Developer", description: "Builds and tests the Trailhead cycling app",
    isDefault: false, hasSoul: true, busy: false, model: "gpt-5.4", provider: "openai", reasoningEffort: "high" },
  { id: "writer", name: "Editor", description: "Reviews plans and writes docs and release notes",
    isDefault: false, hasSoul: true, busy: false, model: "claude-sonnet-4-6", provider: "anthropic" },
  { id: "design", name: "Designer", description: "Owns the route map and the mobile layout",
    isDefault: false, hasSoul: true, busy: false, model: "gpt-5.4", provider: "openai" },
  { id: "research", name: "Researcher", description: "Runs benchmarks and rider interviews",
    isDefault: false, hasSoul: true, busy: false, model: "gemini-3.1-pro-preview", provider: "google" },
];

export const models: ModelOption[] = [
  ["openai", "gpt-5.4", "GPT-5.4"],
  ["openai", "gpt-5.4-mini", "GPT-5.4 mini"],
  ["openai", "gpt-5.3-codex", "GPT-5.3 Codex"],
  ["anthropic", "claude-opus-4-6", "Claude Opus 4.6"],
  ["anthropic", "claude-sonnet-4-6", "Claude Sonnet 4.6"],
  ["google", "gemini-3.1-pro-preview", "Gemini 3.1 Pro"],
  ["deepseek", "deepseek-reasoner", "DeepSeek Reasoner"],
].map(([provider, id, label]) => ({
  provider, id, label, supportsReasoning: true, reasoningEfforts: ["low", "medium", "high", "xhigh"],
}));

export const souls: Record<string, string> = {
  default: "You are the coordinator for Trailhead, a cycling app. Break work into small steps, name the owner of each, and flag risks early.\n\nPrefer short answers with a clear next action.",
  coder: "You are the developer for Trailhead, a cycling app. Keep changes small and explain the trade-offs.\n\nCompare performance on the same routes and devices. Include test results and any risks in your summary.",
  writer: "You are the editor for Trailhead, a cycling app. Review plans for gaps a new rider would hit, and write in plain English.\n\nKeep release notes under 200 words. Lead with what changed for the rider.",
  design: "You are the product designer for Trailhead, a cycling app. Think in terms of the map first: riders glance at it for a second while pedalling.\n\nCheck contrast, touch targets and one-hand use on a 5.8 inch phone before proposing a layout.",
  research: "You are the researcher for Trailhead, a cycling app. Answer with measurements, not opinions.\n\nState the sample size, the device and the confidence level for every number you report.",
};

/** Per-agent notes shown in the Memory tab. `agent` is MEMORY.md, `user` is USER.md */
export const memory: Record<string, string> = {
  "default:agent": "# Trailhead\n\n- The team ships every other Tuesday. Release notes are due the day before.\n- Route data arrives from the map vendor at 03:00 UTC.\n",
  "default:user": "# Working preferences\n\n- Wants a one-paragraph summary before any long plan.\n- Prefers tables when comparing options.\n",
  "coder:agent": "# Trailhead\n\n- Use TypeScript and React with Tailwind CSS.\n- Show distances in kilometers and elevation in meters.\n- Test maps on slow connections and offline.\n\n# Performance targets\n\n- Load the route list in under 1.5 seconds on mobile.\n- Return search results within 300 ms at the 95th percentile.",
  "coder:user": "# Code review taste\n\n- Small pull requests, one concern each.\n- Wants failing tests written before the fix.\n",
  "writer:agent": "# Trailhead voice\n\n- Call people riders, never users.\n- Use sentence case in headings and interface labels.\n- Avoid the word seamless.\n",
  "writer:user": "# Review habits\n\n- Reads the diff before the description.\n- Asks for the rider impact first.\n",
  "design:agent": "# Trailhead design system\n\n- Four accent colors, one per ride type: road, gravel, mountain, indoor.\n- Map controls sit in the bottom third of the screen for thumb reach.\n- Minimum body text is 15 pt on mobile.\n",
  "design:user": "# Feedback style\n\n- Wants two options with a recommendation, never three.\n- Judges layouts on a real phone, outdoors.\n",
  "research:agent": "# Trailhead research\n\n- A finding needs at least 30 riders before it goes in a release note.\n- Segment by device class: phones older than four years behave differently.\n",
  "research:user": "# Reporting\n\n- Likes a table of numbers followed by one sentence of interpretation.\n",
};

const skillRows: [string, string, boolean, ManagedSkillItem["sourceKind"]][] = [
  ["code-review", "Check changes for regressions and performance issues.", true, "custom"],
  ["frontend-design", "Build responsive pages from the design system.", true, "bundled"],
  ["github", "Find issues, pull requests and release notes.", true, "hub"],
  ["map-preview", "Compare map layers along a sample route.", false, "custom"],
  ["playwright", "Test key user flows in the browser.", true, "hub"],
  ["release-notes", "Draft a changelog from merged pull requests.", true, "custom"],
  ["web-search", "Look up documentation and current library versions.", true, "bundled"],
  ["writer", "Rewrite text in the Trailhead voice.", true, "bundled"],
];

export const skills: ManagedSkillItem[] = skillRows.map(([name, description, enabled, sourceKind], index) => ({
  name, description, enabled, sourceKind, category: "development", tags: [], revision: String(index + 1),
  relativePath: `development/${name}/SKILL.md`,
}));

export const skillDocs: Record<string, string> = {
  "code-review": "# Code review\n\nReview a change before it merges.\n\n1. Read the diff without the description.\n2. List regressions, then performance risks, then style.\n3. End with one verdict: approve, request changes, or blocked.",
  "release-notes": "# Release notes\n\nDraft notes for a Trailhead release.\n\n- Group changes by what the rider notices.\n- Keep the total under 200 words.\n- Link each group to its pull request.",
  "map-preview": "# Map preview\n\nRender the same route on every map layer and compare contrast, label density and tile seams.\n\nUse the fixed sample route around Miller Pond so results are comparable week to week.",
};

const routine = (id: string, owner: string, name: string, schedule: string, prompt: string, paused = false): CronJobItem => ({
  id, botId: owner, name: `[bot:${owner}] ${name}`, schedule, prompt, paused,
  state: paused ? "paused" : "active", enabled: !paused, deliver: "session", timezone: "UTC",
});

export const routines: CronJobItem[] = [
  routine("job-1", "coder", "Morning build report", "0 9 * * 1-5", "List failed tests and the commits that introduced them."),
  routine("job-2", "default", "Sync route data", "0 3 * * *", "Refresh the search index with yesterday's route updates."),
  // This one fails every Monday: the routine monitor refuses its request until the proxy range is allowed
  { ...routine("job-3", "design", "Check page speed", "0 8 * * 1", "Compare mobile load times against our performance budget."),
    lastStatus: "error", lastError: "monitor_blocked" },
  routine("job-4", "writer", "Draft release notes", "30 17 * * 1", "Group this week's changes by feature and draft a changelog."),
  routine("job-5", "research", "Weekly ride stats", "0 6 * * 1", "Summarize rides logged last week by segment and device class."),
  routine("job-6", "coder", "Nightly test run", "0 2 * * *", "Run the full test suite on a mid-range phone emulator and report failures."),
];

const MINUTE = 60_000;
/** A week of minutes: enough to find any fire of a daily or weekly schedule, or none */
const WEEK = 7 * 24 * 60;

/** The numbers a cron field names: a number, `*`, a range or a list of either, each with an optional step */
function cronField(spec: string, low: number, high: number): number[] | null {
  const values = new Set<number>();
  for (const part of spec.split(",")) {
    const [range, step] = part.split("/");
    const bounds = range === "*" ? [low, high] : range.split("-").map(Number);
    const from = bounds[0];
    const to = bounds.length === 2 ? bounds[1] : from;
    const stride = Number(step ?? 1);
    if (![from, to, stride].every(Number.isInteger) || stride < 1 || from < low || to > high || from > to) return null;
    for (let value = from; value <= to; value += stride) values.add(value);
  }
  return [...values];
}

/** The minutes, hours and weekdays a five-field cron schedule fires on */
function cronParts(schedule: string): { minutes: number[]; hours: number[]; days: number[] } | null {
  const [minute, hour, , , weekday] = schedule.trim().split(/\s+/);
  if (!minute || !hour || !weekday) return null;
  const minutes = cronField(minute, 0, 59);
  const hours = cronField(hour, 0, 23);
  // Cron counts Sunday twice, as 0 and as 7
  const days = cronField(weekday, 0, 7)?.map(day => day % 7);
  return minutes?.length && hours?.length && days?.length ? { minutes, hours, days } : null;
}

const fires = (parts: NonNullable<ReturnType<typeof cronParts>>, at: Date): boolean =>
  parts.days.includes(at.getUTCDay()) && parts.hours.includes(at.getUTCHours()) && parts.minutes.includes(at.getUTCMinutes());

/**
 * When a routine fires next after `from`. It covers the five-field cron schedules a routine
 * uses (minute, hour, any day of month, any month, day of week) and answers in UTC
 */
export function nextRun(schedule: string, from: Date): string | null {
  const parts = cronParts(schedule);
  if (!parts) return null;
  const start = Math.ceil((from.getTime() + 1) / MINUTE) * MINUTE;
  for (let slot = 0; slot < WEEK; slot++) {
    const at = new Date(start + slot * MINUTE);
    if (fires(parts, at)) return at.toISOString();
  }
  return null;
}

/** When a routine last fired at or before `from` */
function previousRun(schedule: string, from: Date): string | null {
  const parts = cronParts(schedule);
  if (!parts) return null;
  const start = Math.floor(from.getTime() / MINUTE) * MINUTE;
  for (let slot = 0; slot < WEEK; slot++) {
    const at = new Date(start - slot * MINUTE);
    if (fires(parts, at)) return at.toISOString();
  }
  return null;
}

/** Last and next run of a seeded routine, the way a node reports them */
export function runTimes(job: CronJobItem, now: number): Pick<CronJobItem, "lastRunAt" | "lastStatus" | "nextRunAt"> {
  return {
    lastRunAt: job.lastRunAt ?? previousRun(job.schedule, new Date(now)),
    lastStatus: job.lastStatus ?? "ok",
    nextRunAt: nextRun(job.schedule, new Date(now)),
  };
}

/** Files of the fictional project, for `@` mentions and path completion */
export const projectFiles: Record<string, string> = {
  "README.md": "# Trailhead\n\nA route planner and ride log for road, gravel and mountain riders.\n\n## Development\n\nnpm install\nnpm run dev\nnpm test\n",
  "package.json": "{\n  \"name\": \"trailhead\",\n  \"private\": true,\n  \"scripts\": {\n    \"dev\": \"vite\",\n    \"test\": \"vitest run\",\n    \"test:search\": \"vitest run search\"\n  }\n}\n",
  "src/search/index.ts": "import { buildIndex } from \"./build\";\nimport { Route } from \"../routes/types\";\n\nlet index: RouteIndex | null = null;\n\nexport function search(query: string): Route[] {\n  const term = query.trim();\n  if (!term) return [];\n  return index?.find(term) ?? [];\n}\n\nexport function warm(routes: Route[]): void {\n  index = buildIndex(routes);\n}\n",
  "src/search/filter.ts": "import { Route } from \"../routes/types\";\n\nexport type Filters = { surface: string[]; maxKm: number | null };\n\nexport function applyFilters(routes: Route[], filters: Filters): Route[] {\n  return routes.filter(route =>\n    (filters.surface.length === 0 || filters.surface.includes(route.surface)) &&\n    (filters.maxKm === null || route.km <= filters.maxKm));\n}\n",
  "src/search/offline.ts": "import { openCache } from \"../lib/storage\";\n\nconst TTL_MS = 7 * 24 * 60 * 60 * 1000;\n\nexport async function cachedIndex(region: string): Promise<Blob | null> {\n  const cache = await openCache(\"search-index\");\n  const hit = await cache.match(region);\n  if (!hit) return null;\n  return Date.now() - Number(hit.headers.get(\"x-saved-at\")) < TTL_MS ? hit.blob() : null;\n}\n",
  "src/maps/tiles.ts": "const TILE_URL = \"https://tiles.trailhead.example/v3/{z}/{x}/{y}.png\";\n\nexport function tileUrl(z: number, x: number, y: number): string {\n  return TILE_URL.replace(\"{z}\", String(z)).replace(\"{x}\", String(x)).replace(\"{y}\", String(y));\n}\n",
  "src/maps/layers.ts": "export const layers = [\"road\", \"gravel\", \"terrain\", \"night\"] as const;\nexport type Layer = (typeof layers)[number];\n\nexport function isNight(layer: Layer): boolean {\n  return layer === \"night\";\n}\n",
  "src/routes/list.tsx": "import { RouteCard } from \"../components/RouteCard\";\nimport { useRoutes } from \"./useRoutes\";\n\nexport function RouteList() {\n  const routes = useRoutes();\n  return <ul>{routes.map(route => <RouteCard key={route.id} route={route} />)}</ul>;\n}\n",
  "src/components/RouteCard.tsx": "import type { Route } from \"../routes/types\";\n\nexport function RouteCard({ route }: { route: Route }) {\n  return <article>\n    <h3>{route.name}</h3>\n    <p>{route.km.toFixed(1)} km · {route.elevation} m</p>\n  </article>;\n}\n",
  "src/components/SearchBar.tsx": "import { useState } from \"react\";\n\nexport function SearchBar({ onQuery }: { onQuery: (query: string) => void }) {\n  const [value, setValue] = useState(\"\");\n  return <input aria-label=\"Search routes\" placeholder=\"Search routes\" value={value}\n    onChange={event => { setValue(event.target.value); onQuery(event.target.value); }} />;\n}\n",
  "src/lib/storage.ts": "export async function openCache(name: string): Promise<Cache> {\n  return caches.open(`trailhead-${name}`);\n}\n",
  "tests/search/index.test.ts": "import { search, warm } from \"../../src/search\";\n\ndescribe(\"search\", () => {\n  it(\"ignores empty queries\", () => {\n    expect(search(\" \")).toEqual([]);\n  });\n});\n",
  "tests/search/offline.test.ts": "test(\"serves the cached index when offline\", async () => {\n  const blob = await cachedIndex(\"Miller Pond\");\n  expect(blob).not.toBeNull();\n});\n",
  "docs/offline-search.md": "# Offline search\n\nThe search index is cached per map region for seven days. On a cache miss the rider sees the last result with a notice instead of a spinner.\n",
};

/** Files a seeded answer points at. `probe_local_artifacts` only confirms these */
export const artifacts = ["~/Projects/trailhead/docs/reports/route-search-benchmark.md",
  "~/Projects/trailhead/docs/reports/gps-accuracy.md"];

/** The change `@diff` refers to in the demo */
export const gitDiff = [
  "diff --git a/src/search/index.ts b/src/search/index.ts",
  "index 822825a..15240ee 100644",
  "--- a/src/search/index.ts",
  "+++ b/src/search/index.ts",
  "@@ -10,5 +10,7 @@",
  "+const index = buildIndex(routes);",
  "+",
  " export function search(query: string) {",
  "-  const index = buildIndex(routes);",
  "-  return index.find(query);",
  "+  const term = query.trim();",
  "+  return term ? index.find(term) : [];",
  " }",
  " ",
  "diff --git a/tests/search/index.test.ts b/tests/search/index.test.ts",
  "--- a/tests/search/index.test.ts",
  "+++ b/tests/search/index.test.ts",
  "@@ -4,1 +4,5 @@",
  " describe(\"search\", () => {",
  "+  it(\"ignores empty queries\", () => {",
  "+    expect(search(\" \")).toEqual([]);",
  "+  });",
  "+",
].join("\n");

export const checkpointDiff = [
  "diff --git a/src/search/offline.ts b/src/search/offline.ts",
  "--- a/src/search/offline.ts",
  "+++ b/src/search/offline.ts",
  "@@ -4,3 +4,6 @@",
  " const TTL_MS = 7 * 24 * 60 * 60 * 1000;",
  "+const REGIONS = 12;",
  "+",
  "+export function regionCount(): number {",
  "+  return REGIONS;",
  "+ }",
  " ",
  " export async function cachedIndex(region: string): Promise<Blob | null> {",
].join("\n");

export const checkpoints = [
  ["ab258ffd", "Reuse the route index", "14:35"],
  ["95cf1abe", "Add offline search tests", "14:20"],
  ["7c0eaf62", "Load maps on demand", "13:42"],
].map(([id, message, time]) => ({ hash: id.repeat(5), message, timestamp: `2026-11-18T${time}:00Z` }));

export const providers: {
  route: string; activeProvider: string | null; activeModel: string | null;
  builtins: ProviderStatus[]; custom: CustomProvider[]; client: ConfiguredModel[];
} = {
  route: "/p/coder/v1",
  activeProvider: "openai",
  activeModel: "gpt-5.4",
  builtins: [
    { id: "openai", name: "OpenAI", keyEnv: "OPENAI_API_KEY", hasKey: true },
    { id: "anthropic", name: "Anthropic", keyEnv: "ANTHROPIC_API_KEY", hasKey: true },
    { id: "deepseek", name: "DeepSeek", keyEnv: "DEEPSEEK_API_KEY", hasKey: false },
    { id: "google", name: "Google AI", keyEnv: "GEMINI_API_KEY", hasKey: false },
    { id: "ollama", name: "Ollama", keyEnv: "OLLAMA_API_KEY", hasKey: false, optionalKey: true },
  ],
  custom: [{
    id: "team-gateway", name: "Team gateway", keyEnv: "TEAM_GATEWAY_KEY", hasKey: true, apiMode: "chat_completions",
    baseUrl: "https://gateway.trailhead.example/v1", discoverModels: true, defaultModel: "gpt-5.4-mini",
    models: [{ id: "gpt-5.4", contextLength: 256000, supportsReasoning: true },
      { id: "gpt-5.4-mini", contextLength: 128000, supportsReasoning: true }],
  }],
  client: [],
};

type Line = readonly ["user" | "assistant", string];

/** One seeded conversation. Times are minutes before the moment the demo was seeded */
export interface Seed {
  id: string; botId: string; title: string; source: string; minutesAgo: number; lines: Line[];
  /** Context usage beyond what the transcript itself explains */
  context?: DemoSession["context"];
}

const U = (...lines: string[]) => lines.join("\n");

const seeds: Seed[] = [
  {
    id: "offline-map-downloads", botId: "coder", title: "Offline map downloads", source: "api_server", minutesAgo: 95,
    lines: [
      ["user", "Riders lose their maps in dead zones. What would it take to download a region for offline use?"],
      ["assistant", U(
        "Three pieces, in this order:",
        "",
        "1. **Region picker.** Snap the viewport to the vendor's tile grid and store the chosen bounds.",
        "2. **Download queue.** Fetch tiles per zoom level, lowest first, so a partial download is still usable.",
        "3. **Expiry.** Tiles older than 30 days are dropped the next time the rider is online.",
        "",
        "The first step is small. The queue is where the risk is: a 40 km ride at zoom 14 is about 18,000 tiles.")],
      ["user", "Start with the storage layer."],
      ["assistant", U(
        "Added `src/search/offline.ts` with a seven-day cache per region and `openCache` in `src/lib/storage.ts`.",
        "",
        "| Region | Tiles | Download on 3G |",
        "| :--- | ---: | ---: |",
        "| Miller Pond | 2,140 | 41 s |",
        "| Ridge Line | 5,930 | 1 m 58 s |",
        "",
        "Tests cover cache hits and expired entries. Deleting stale tiles is left for the queue step.")],
    ],
  },
  {
    id: "route-search-on-mobile", botId: "coder", title: "Route search on mobile", source: "api_server", minutesAgo: 280,
    // The benchmark runs behind this answer left a lot of tool output in the context
    context: { history: 21400, tools: 26800 },
    lines: [
      ["user", "How much faster is route search on mobile now?"],
      ["assistant", U(
        "## Mobile route search",
        "",
        "The route list loads **0.8 seconds faster**, and searches take **56% less time** at the 95th percentile. I replayed 50 queries against the same 1,200 routes on both builds.",
        "",
        "| Metric | Before | After | Change |",
        "| :--- | ---: | ---: | ---: |",
        "| First load | 2.1 s | 1.3 s | −38% |",
        "| Search latency (p95) | 480 ms | 210 ms | −56% |",
        "| Initial download | 860 KB | 516 KB | −40% |",
        "",
        "### What changed",
        "",
        "- **Load maps on demand.** Riders see the list before opening the map.",
        "- **Reuse the index.** Typing a new query no longer rebuilds the route index.",
        "",
        "I’d roll this out to 10% of riders first and track load times on slow connections.",
        "",
        `The full write-up is saved to ${artifacts[0]}.`)],
      ["user", "Any risk with the index reuse?"],
      ["assistant", U(
        "One. If a route is renamed while the index is warm, search shows the old name until the next sync.",
        "",
        "I added a test for it and a one-line fix: drop the index when the sync job reports more than zero changes. The cost is a rebuild about once a day.")],
    ],
  },
  {
    id: "fix-flaky-tile-expiry", botId: "coder", title: "Fix flaky tile expiry test", source: "api_server", minutesAgo: 1500,
    lines: [
      ["user", "The tile expiry test failed twice on CI this week but passes locally."],
      ["assistant", U(
        "The test reads the clock twice and the second read can land in the next second.",
        "",
        "`tests/maps/tiles.test.ts` compares `Date.now()` before and after the expiry call. On a slow runner the two reads straddle a second boundary and the age differs by one.",
        "",
        "Fix: inject the clock, as `offline.ts` already does. I can make the change if you want it.")],
    ],
  },
  {
    id: "gpx-export-bug", botId: "coder", title: "GPX export bug", source: "cli", minutesAgo: 3100,
    lines: [
      ["user", "Exported GPX files open in the wrong place on my GPS unit."],
      ["assistant", U(
        "The export writes coordinates as longitude, latitude but labels the node `<latlon>`. Most apps guess from the order; GPS units trust the label.",
        "",
        "Swapping the attributes in `src/lib/gpx.ts` fixes it. A unit test with a known route guards against a repeat.")],
    ],
  },
  {
    id: "react-19-upgrade", botId: "coder", title: "Upgrade to React 19.3", source: "cli", minutesAgo: 4400,
    lines: [
      ["user", "What breaks if we move to React 19.3?"],
      ["assistant", U(
        "Nothing blocking. Two things to check:",
        "",
        "- `SearchBar` sets state during render through the `onChange` chain. Move the query into the URL.",
        "- The map wrapper uses the legacy `ref` callback signature. It still works but logs a warning.",
        "",
        "Both are under 30 lines. The test suite passes on the release candidate.")],
    ],
  },
  {
    id: "nightly-test-run", botId: "coder", title: "Nightly test run", source: "cron", minutesAgo: 390,
    lines: [
      ["assistant", U(
        "## Nightly test run",
        "",
        "48 files, 312 tests, 2 failed. Emulator: mid-range phone, Android 14.",
        "",
        "- `tests/maps/tiles.test.ts`: expiry test off by one second, second night in a row.",
        "- `tests/search/offline.test.ts`: timeout at 5 s on the cached-index test.",
        "",
        "Both pass on retry. The tile test needs an injected clock.")],
    ],
  },
  {
    id: "plan-release-2-4", botId: "default", title: "Plan the 2.4 release", source: "api_server", minutesAgo: 50,
    lines: [
      ["user", "Plan the 2.4 release. Offline maps have to be in it."],
      ["assistant", U(
        "Offline maps are the headline, so the rest has to stay small. Here is a plan for the next three weeks.",
        "",
        "| Week | Focus | Owner |",
        "| :--- | :--- | :--- |",
        "| 1 | Region picker and download queue | Developer |",
        "| 2 | Beta with 50 riders, fix the top five issues | Developer, Researcher |",
        "| 3 | Release notes and store submission | Editor |",
        "",
        "One risk: the tile vendor contract renews in week 2. If the download volume cap changes, the beta needs a smaller region.")],
      ["user", "What can slip without hurting the release?"],
      ["assistant", U(
        "The search filters and the new ride type icons. Neither is promised anywhere, and both are self-contained.",
        "",
        "I would keep the night map layer in, since riders asked for it in every interview since September.")],
    ],
  },
  {
    id: "rider-feedback-summary", botId: "default", title: "Summarize this week's rider feedback", source: "api_server", minutesAgo: 1300,
    lines: [
      ["user", "Summarize this week's rider feedback."],
      ["assistant", U(
        "83 reports this week, down from 112.",
        "",
        "- **Offline maps** are asked for in 29 reports, mostly from riders in the mountains.",
        "- **Search is slow** appears in 14 reports, all on phones older than four years. The index change should cover most of these.",
        "- **Battery use on long rides** appears in 9 reports. We have no measurement for this yet.",
        "",
        "The offline map count is the one to act on. It has tripled since the first cold weekend.")],
    ],
  },
  {
    id: "trail-conditions-source", botId: "default", title: "Trail conditions source", source: "cli", minutesAgo: 2600,
    lines: [
      ["user", "Where could we get trail condition data for the gravel routes?"],
      ["assistant", U(
        "Two realistic sources, and one to avoid.",
        "",
        "| Source | Coverage | Cost |",
        "| :--- | :--- | :--- |",
        "| Park service feeds | National and state parks | Free |",
        "| Rider reports | Where our riders already ride | In-app effort |",
        "| Vendor weather layer | Everywhere | Wrong answer: weather is not a trail condition |",
        "",
        "Rider reports fit best. They need a two-tap control on the route page and a way to expire stale reports after 48 hours.")],
    ],
  },
  {
    id: "sync-design-explainer", botId: "default", title: "Explain the sync design", source: "cli", minutesAgo: 5200,
    lines: [
      ["user", "Explain how route sync works to a new engineer."],
      ["assistant", U(
        "Every night at 03:00 the map vendor publishes a delta file. The sync job applies it in three steps: download, validate against the previous index, swap.",
        "",
        "The swap is the only step a rider can notice. It takes under four seconds and leaves the old index in place if validation fails, so a bad delta never reaches the app.")],
    ],
  },
  {
    id: "release-notes-2-3-1", botId: "writer", title: "Release notes draft 2.3.1", source: "api_server", minutesAgo: 210,
    lines: [
      ["user", "Draft the 2.3.1 release notes from the merged pull requests."],
      ["assistant", U(
        "## Trailhead 2.3.1",
        "",
        "**Search is faster.** Results on phones arrive in less than half the time, and the route list opens sooner on slow connections.",
        "",
        "**Exported routes open in the right place.** GPX files now carry the correct coordinate order, so GPS units show the start point where it is.",
        "",
        "**Night map fixes.** Labels stay readable on the night layer at high zoom.",
        "",
        "Full changes: 14 pull requests. Two of them are internal and not listed here.")],
      ["user", "Cut it to under 80 words and lead with search."],
      ["assistant", U(
        "## Trailhead 2.3.1",
        "",
        "**Faster search.** Results arrive in less than half the time on phones.",
        "",
        "**Correct GPX export.** Routes open at their real start point on GPS units.",
        "",
        "**Night map fixes.** Labels stay readable at high zoom.")],
    ],
  },
  {
    id: "review-offline-search-rfc", botId: "writer", title: "Review: offline search RFC", source: "api_server", minutesAgo: 2000,
    lines: [
      ["user", "Review the offline search RFC before it goes to the team."],
      ["assistant", U(
        "The design is clear. Two gaps a new rider would hit:",
        "",
        "1. **No empty state.** On a fresh install with no connection, the search box does nothing. Add the line \"Connect to load routes\".",
        "2. **Expiry is silent.** A rider with an expired region sees results disappear between rides. Say so on the region screen.",
        "",
        "Smaller: the section \"Cache layout\" uses three names for the same thing. Pick \"region\".")],
    ],
  },
  {
    id: "onboarding-copy", botId: "writer", title: "Tone pass for onboarding copy", source: "cli", minutesAgo: 3300,
    lines: [
      ["user", "Can you do a tone pass on the onboarding copy?"],
      ["assistant", U(
        "Three changes:",
        "",
        "- \"Authenticate to proceed\" becomes \"Sign in\". The long form adds no information.",
        "- \"Unfortunately, an error occurred\" becomes \"That didn’t work. Try again.\" Name what to do, not what went wrong in general.",
        "- \"Users\" becomes \"riders\" in two places, to match the rest of the app.")],
    ],
  },
  {
    id: "route-card-layout", botId: "design", title: "Route card layout", source: "api_server", minutesAgo: 380,
    lines: [
      ["user", "The route cards feel crowded on small phones. Any ideas?"],
      ["assistant", U(
        "The card tries to show five facts at once. On a 5.8 inch screen only three fit at 15 pt.",
        "",
        "Keep name, distance and elevation. Move surface and climb to a second line that only appears when the card is expanded. That gives the map 40 pixels more height on the list screen.",
        "",
        "I can mock both versions for comparison.")],
    ],
  },
  {
    id: "color-contrast-audit", botId: "design", title: "Color contrast audit", source: "api_server", minutesAgo: 1750,
    lines: [
      ["user", "Check the accent colors against the contrast target."],
      ["assistant", U(
        "Measured on the light and dark maps at 100% zoom.",
        "",
        "| Accent | Light map | Night map | Verdict |",
        "| :--- | :--- | :--- | :--- |",
        "| Road | 4.8:1 | 6.2:1 | Pass |",
        "| Gravel | 3.1:1 | 4.9:1 | Darken on light |",
        "| Mountain | 5.4:1 | 3.2:1 | Lighten on night |",
        "| Indoor | 7.0:1 | 8.1:1 | Pass |",
        "",
        "Two one-step adjustments fix both failures.")],
    ],
  },
  {
    id: "night-mode-for-maps", botId: "design", title: "Night mode for maps", source: "api_server", minutesAgo: 2900,
    lines: [
      ["user", "Should night mode follow the system setting or get its own toggle?"],
      ["assistant", U(
        "Follow the system setting, with a temporary override on the map.",
        "",
        "Riders who mount the phone on the handlebar switch system dark mode at dusk anyway. A separate toggle would be forgotten and leave the map bright in a tunnel.",
        "",
        "The override should reset when the app restarts.")],
    ],
  },
  {
    id: "gps-accuracy-study", botId: "research", title: "GPS accuracy study", source: "api_server", minutesAgo: 620,
    lines: [
      ["user", "How accurate is the recorded track on older phones?"],
      ["assistant", U(
        "42 riders, 310 rides, three device classes. Confidence level 95%.",
        "",
        "| Device class | Rides | Median error | Rides over 10 m |",
        "| :--- | ---: | ---: | ---: |",
        "| Under two years | 128 | 3.4 m | 2 |",
        "| Two to four years | 104 | 5.1 m | 9 |",
        "| Over four years | 78 | 8.9 m | 23 |",
        "",
        "On the oldest class nearly a third of rides show a visible offset under trees. Smoothing the track below 15 km/h would hide most of it without changing the distance by more than 0.4%.",
        "",
        `The full write-up is saved to ${artifacts[1]}.`)],
    ],
  },
  {
    id: "cache-expiry-experiment", botId: "research", title: "Cache expiry experiment", source: "api_server", minutesAgo: 2400,
    lines: [
      ["user", "What did the cache expiry experiment show?"],
      ["assistant", U(
        "Seven-day expiry is the better trade. 1,206 riders over four weeks.",
        "",
        "| Expiry | Stale routes reported | Extra downloads per rider |",
        "| :--- | ---: | ---: |",
        "| 3 days | 0.2% | 38 MB |",
        "| 7 days | 0.7% | 14 MB |",
        "| 30 days | 4.1% | 3 MB |",
        "",
        "The jump in stale routes between 7 and 30 days is the deciding number. Below 0.7% nobody wrote in about it.")],
    ],
  },
];

/** The Researcher's weekly routine wrote one report a week for the past year */
function weeklyReports(now: number): Seed[] {
  const dayLabel = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  return Array.from({ length: WEEKLY_REPORTS }, (_, week): Seed => {
    const ageDays = week * 7 + 4;
    const riders = 1180 + ((week * 137) % 240) - week * 3;
    const rides = riders * 3 + ((week * 71) % 190);
    const gravel = 21 + ((week * 5) % 9);
    const road = Math.round(rides * 0.52);
    const mountain = Math.round(rides * 0.18);
    const gravelRides = Math.round(rides * gravel / 100);
    return {
      id: `ride-stats-${week}`, botId: "research", title: `Ride stats · week ending ${dayLabel.format(new Date(now - ageDays * 86_400_000))}`,
      source: "cron", minutesAgo: ageDays * 1440 + 378,
      lines: [["assistant", U(
        `## Ride stats, week ending ${dayLabel.format(new Date(now - ageDays * 86_400_000))}`,
        "",
        `${rides.toLocaleString("en-US")} rides from ${riders.toLocaleString("en-US")} riders. Device split and ride types come from the release build only.`,
        "",
        "| Segment | Rides | Share |",
        "| :--- | ---: | ---: |",
        `| Road | ${road.toLocaleString("en-US")} | 52% |`,
        `| Gravel | ${gravelRides.toLocaleString("en-US")} | ${gravel}% |`,
        `| Mountain | ${mountain.toLocaleString("en-US")} | 18% |`,
        `| Indoor | ${(rides - road - mountain - gravelRides).toLocaleString("en-US")} | rest |`,
        "",
        `Phones over four years logged ${9 + ((week * 3) % 7)}% of rides, up half a point on the week before.`)]],
    };
  });
}

/** Deterministic short id, so a session keeps the same id until the demo is reset */
export function sessionId(seedId: string): string {
  let hash = 2166136261;
  for (const char of seedId) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return (hash >>> 0).toString(16).padStart(8, "0") + "5f3a9c2e";
}

/** A conversation as the node would store it */
export interface DemoSession {
  id: string;
  botId: string;
  title: string;
  source: string;
  /** Last turn finished at this time, in epoch milliseconds */
  updatedAtMs: number;
  model: string | null;
  /** Node the conversation belongs to. Missing means the demo's own node */
  profileId?: string;
  messages: RemoteMessageItem[];
  /** Roundtable turns and other conversations that should not appear in a sidebar */
  hidden?: boolean;
  /** Context usage the transcript alone would not explain, such as retained tool output */
  context?: Partial<Record<"system" | "memory" | "skills" | "history" | "tools", number>>;
}

const NINE_MINUTES = 9 * 60_000;

/** Turns a seed into a stored conversation. Each turn in a seed is nine minutes apart */
export function materialize(seed: Pick<Seed, "id" | "botId" | "title" | "source" | "minutesAgo" | "lines" | "context">,
  now: number): DemoSession {
  const end = now - seed.minutesAgo * 60_000;
  return {
    id: sessionId(seed.id), botId: seed.botId, title: seed.title, source: seed.source, updatedAtMs: end,
    model: bots.find(bot => bot.id === seed.botId)?.model ?? null,
    ...(seed.context ? { context: seed.context } : {}),
    messages: seed.lines.map(([role, content], index) => ({
      id: `msg_${seed.id}_${index + 1}`, role, createdAtMs: end - (seed.lines.length - 1 - index) * NINE_MINUTES, content,
    })) as RemoteMessageItem[],
  };
}

export function seedSessions(now: number): DemoSession[] {
  return [...seeds, ...weeklyReports(now)].map(seed => materialize(seed, now));
}
