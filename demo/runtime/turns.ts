/**
 * Scripted agent turns. Nothing here calls a model: each scenario is a fixed sequence of
 * stream events, paced so the interface passes through the same states as a real turn.
 */
import type { StreamEvent, SubagentItem } from "../../src/types.ts";
import { artifacts, gitDiff, projectFiles } from "../world.ts";

/** Thrown inside a turn when the user stops it. Nothing reaches the app afterwards. */
export class TurnStopped extends Error {
  constructor() {
    super("turn stopped");
    this.name = "TurnStopped";
  }
}

/** Milliseconds between events. Tests pass zeroes; the page uses NATURAL_PACE */
export interface Pace {
  think: number;
  step: number;
  tick: number;
}

export const NATURAL_PACE: Readonly<Pace> = Object.freeze({ think: 1100, step: 700, tick: 14 });

/** The same pacing, sped up or slowed down as a whole. Tests run with a small factor */
export function scaledPace(factor: number, base: Readonly<Pace> = NATURAL_PACE): Pace {
  const scale = Number.isFinite(factor) ? Math.min(10, Math.max(0, factor)) : 1;
  return { think: Math.round(base.think * scale), step: Math.round(base.step * scale), tick: Math.round(base.tick * scale) };
}

export interface ApprovalRequest {
  approvalId: string;
  toolName: string;
  commandPreview: string;
  detail: string;
}

export interface ClarifyRequest {
  promptId: string;
  question: string;
  choices?: string[];
  multiSelect?: boolean;
}

/** What a scenario may do with the turn it belongs to. The backend implements it */
export interface LiveTurn {
  readonly runId: string;
  /** `default` for the main agent */
  readonly botId: string;
  readonly prompt: string;
  /** Notes the user sent while this answer was streaming, oldest first */
  readonly steers: readonly string[];
  /** Waits about `ms`. Rejects with TurnStopped if the user cancels meanwhile */
  pause(ms: number): Promise<void>;
  send(event: StreamEvent): void;
  /** Blocks until the user answers the approval card or cancels the turn */
  approve(request: ApprovalRequest): Promise<string>;
  /** Blocks until the user answers the clarification card or cancels the turn */
  clarify(request: ClarifyRequest): Promise<string>;
  /** Updates a subagent and tells the app about it */
  child(index: number, patch: Partial<SubagentItem>): void;
  /** Appends a line to a subagent's live output */
  log(index: number, line: string): void;
  /** Status of a subagent as the app last heard it, which includes the user stopping it */
  statusOf(index: number): SubagentItem["status"];
}

export type Scenario = "roundtable" | "skill" | "approval" | "delegate" | "clarify" | "reset" | "answer";

export interface ScenarioInfo {
  kind: Scenario;
  skill?: string;
  /** The request in a few words, for answers to refer to */
  topic: string;
}

/** Picks the scenario from the wording of the request */
export function scenarioOf(prompt: string, skillNames: readonly string[]): ScenarioInfo {
  const topic = topicOf(prompt);
  const text = prompt.trim();
  if (text.startsWith("[Roundtable Context]")) return { kind: "roundtable", topic };
  if (/^\/(new|reset)\s*$/i.test(text)) return { kind: "reset", topic };
  const skill = /^\/([a-z0-9_-]+)(?:\s|$)/i.exec(text)?.[1].toLowerCase();
  if (skill && skillNames.includes(skill)) return { kind: "skill", skill, topic };
  if (/\b(run|test|tests|deploy|install|build|migrate)\b/i.test(text.split(/[.?!\n]/)[0])) return { kind: "approval", topic };
  if (/\b(parallel|delegate|subagents?|split (?:up|the work)|in the meantime)\b/i.test(text)) return { kind: "delegate", topic };
  // A question that offers alternatives cannot be answered without picking one
  if (/\?\s*$/.test(text) && /\b(or|either)\b/i.test(text)) return { kind: "clarify", topic };
  return { kind: "answer", topic };
}

const BLOCKS = /\n\n<(?:context_ref|dermes_feedback|pasted_text|attached_file|planning_mode_constraint|quoted_excerpt|inline_plan_annotations)\b[\s\S]*$/;

/** The request with its appended context blocks and skill names removed */
export function topicOf(prompt: string): string {
  const first = prompt.replace(BLOCKS, "").trim().split("\n")[0].replace(/^\/[a-z0-9_-]+\s+/i, "").trim();
  const clean = first.replace(/[*_`#>]/g, "").replace(/\s+/g, " ").trim();
  const points = Array.from(clean);
  if (points.length <= 72) return clean;
  const cut = points.slice(0, 72).join("");
  const space = cut.lastIndexOf(" ");
  return (space > 40 ? cut.slice(0, space) : cut) + "…";
}

/** Runs one turn to its end and returns the final answer */
export async function playTurn(turn: LiveTurn, pace: Pace, skillNames: readonly string[]): Promise<string> {
  const scenario = scenarioOf(turn.prompt, skillNames);
  switch (scenario.kind) {
    case "roundtable": return roundtable(turn, pace);
    case "skill": return skill(turn, pace, scenario.skill ?? "", scenario.topic);
    case "approval": return approval(turn, pace);
    case "delegate": return delegate(turn, pace, scenario.topic);
    case "clarify": return clarify(turn, pace, scenario.topic);
    case "reset": return say(turn, pace, RESET_NOTICE);
    default: return answer(turn, pace, scenario.topic);
  }
}

const RESET_NOTICE = "Started a new topic. What should we work on?";

function chunks(text: string, size = 4): string[] {
  const points = Array.from(text);
  const out: string[] = [];
  for (let at = 0; at < points.length; at += size) out.push(points.slice(at, at + size).join(""));
  return out;
}

/** Streams `text` the way a model would, a few characters at a time */
async function say(turn: LiveTurn, pace: Pace, text: string): Promise<string> {
  for (const chunk of chunks(text)) {
    await turn.pause(pace.tick);
    turn.send({ type: "text_delta", delta: chunk });
  }
  return text;
}

/** Reasoning with a bold headline on the first line; the app shows that line as the status */
async function think(turn: LiveTurn, pace: Pace, headline: string, body: string): Promise<void> {
  for (const chunk of chunks(`**${headline}**\n${body}`, 7)) {
    await turn.pause(pace.tick);
    turn.send({ type: "reasoning_delta", delta: chunk });
  }
  await turn.pause(pace.think);
}

async function call(turn: LiveTurn, pace: Pace, callId: string, name: string, args: object,
  output: string, error = false): Promise<void> {
  turn.send({ type: "tool_call_started", callId, name, arguments: JSON.stringify(args) });
  await turn.pause(pace.step);
  turn.send({ type: "tool_call_finished", callId, output, ...(error ? { isError: true } : {}) });
}

/** Answers to notes the user sent while the answer was streaming. The text is scripted,
 *  so the honest reply is to confirm the note rather than pretend the answer used it */
function repliesTo(notes: readonly string[]): string {
  if (!notes.length) return "";
  const quoted = notes.map(note => `“${note}”`).join(" ");
  return `\n\n**Your note while I was answering.** ${quoted} — received mid-answer. The text above was already written by then, so ask again if you want it redone with that in mind.`;
}

/** Streams the end of an answer and then, if a note arrived meanwhile, the reply to it */
async function close(turn: LiveTurn, pace: Pace, body: string): Promise<string> {
  let full = body;
  let streamed = 0;
  let noted = 0;
  while (streamed < full.length || noted < turn.steers.length) {
    full += repliesTo(turn.steers.slice(noted));
    noted = turn.steers.length;
    await say(turn, pace, full.slice(streamed));
    streamed = full.length;
  }
  return full;
}

const VOICES: Record<string, (topic: string) => string> = {
  default: topic => [
    `Here is where **${topic}** stands.`,
    "",
    "- **What is known:** the team discussed it this week and nobody owns it yet.",
    "- **What is missing:** a measurement on phones older than four years.",
    "- **Next step:** one small change with a test, reviewed before Tuesday.",
    "",
    "I can hand this to Developer for the change or to Researcher for the measurement.",
  ].join("\n"),
  coder: topic => [
    `For **${topic}**, the smallest useful change is one function and one test.`,
    "",
    "```ts",
    "export function regionsFor(bounds: Bounds): string[] {",
    "  return tiles.covering(bounds).map(tile => tile.region);",
    "}",
    "```",
    "",
    "I would add a failing test first and keep the diff under 40 lines.",
  ].join("\n"),
  writer: topic => [
    `On **${topic}**: the plan is sound, and one thing is missing for a new rider.`,
    "",
    "1. Say what happens when the rider is offline for the first time.",
    "2. Name the screen where the result shows up.",
    "",
    "Both are one sentence each. With them the notes write themselves.",
  ].join("\n"),
  design: topic => [
    `For **${topic}**, start from the map rather than the list.`,
    "",
    "- Keep the control in the bottom third of the screen for thumb reach.",
    "- Check the label against the night layer before adding a color.",
    "",
    "I can put two layouts side by side on a real phone.",
  ].join("\n"),
  research: topic => [
    `On **${topic}**, here is what the last study measured. 42 riders, 310 rides, 95% confidence.`,
    "",
    "| Segment | Rides | Median |",
    "| :--- | ---: | ---: |",
    "| Under two years | 128 | 3.4 |",
    "| Two to four years | 104 | 5.1 |",
    "| Over four years | 78 | 8.9 |",
    "",
    "The oldest group is the one to design for.",
  ].join("\n"),
};

async function answer(turn: LiveTurn, pace: Pace, topic: string): Promise<string> {
  await think(turn, pace, "Checking the project notes", `The request is about ${topic}. Read the notes file before answering so the numbers match earlier work.`);
  await call(turn, pace, "c1", "read_file", { path: "docs/offline-search.md" }, projectFiles["docs/offline-search.md"]);
  const report = /\b(report|write-up|benchmark|study)\b/i.test(turn.prompt);
  return close(turn, pace, (VOICES[turn.botId] ?? VOICES.default)(topic) +
    (report ? `\n\nThe full write-up is saved to \`${artifacts[0]}\`.` : ""));
}

const TEST_COMMAND = "npm run test:search -- --run";

const TEST_OUTPUT = [
  "$ npm run test:search -- --run",
  " ✓ search/index.test.ts    18 passed (0.4s)",
  " ✓ search/filter.test.ts    12 passed (0.3s)",
  " ✓ search/offline.test.ts   12 passed (1.1s)",
  "",
  " Test Files  3 passed (3)",
  "      Tests  42 passed (42)",
  "   Duration  2.14s",
].join("\n");

/** Asks to run the test suite and waits for the approval card */
async function approval(turn: LiveTurn, pace: Pace): Promise<string> {
  await think(turn, pace, "Choosing the command", "The request mentions running something. package.json lists the test scripts. Read it, then ask before running anything in the terminal.");
  await call(turn, pace, "c1", "read_file", { path: "package.json" }, projectFiles["package.json"]);
  turn.send({ type: "tool_call_started", callId: "c2", name: "terminal", arguments: JSON.stringify({ command: TEST_COMMAND }) });
  await turn.pause(pace.step);
  const approvalId = "apr_" + turn.runId.slice(-6);
  const choice = await turn.approve({
    approvalId, toolName: "terminal", commandPreview: TEST_COMMAND,
    detail: "Runs the search suite in /Projects/trailhead. Takes about two seconds and writes nothing outside the test cache.",
  });
  turn.send({ type: "approval_resolved", approvalId, choice });
  if (choice === "deny") {
    turn.send({ type: "tool_call_finished", callId: "c2", output: "Denied by the user", isError: true });
    return close(turn, pace, [
      "Understood, I did not run anything.",
      "",
      "When you want the numbers, run it yourself:",
      "",
      "```sh",
      TEST_COMMAND,
      "```",
      "",
      "The offline tests are the ones to watch after the index change.",
    ].join("\n"));
  }
  turn.send({ type: "tool_call_finished", callId: "c2", output: TEST_OUTPUT });
  await turn.pause(pace.step);
  return close(turn, pace, [
    "**42 tests passed** in 2.1 s. Nothing in the search suite is affected by the index change.",
    "",
    "- `search/index.test.ts` covers the empty-query case added on this branch.",
    "- `search/offline.test.ts` passes against the cached index.",
    "",
    choice === "session" ? "Terminal commands stay allowed for this conversation." : "I will ask again before the next command.",
    "",
    "Next I would run the full suite once before opening the pull request.",
  ].join("\n"));
}

const SUBAGENT_TITLES = ["Review the search index", "Test the offline cache", "Check map loading"];
const SUBAGENT_FILES = ["index", "offline", "tiles"];
const SUBAGENT_TOOLS = [null, "terminal", "read_file"];
const SUBAGENT_RESULTS = ["Index reuse verified", "Cached index served every query", "Tiles load after the list"];
const SUBAGENT_SECONDS = [2.1, 4.8, 1.7];

/**
 * Delegates to three subagents that work at the same time. They stay running long enough to
 * read a live log, send a note or stop one, and the closing answer says what became of each.
 */
async function delegate(turn: LiveTurn, pace: Pace, topic: string): Promise<string> {
  await think(turn, pace, "Splitting the work", `The request (${topic}) has three independent parts. Delegate them so they run at the same time.`);
  turn.send({ type: "tool_call_started", callId: "d1", name: "delegate_task",
    arguments: JSON.stringify({ task: topic, subagents: 3 }) });
  SUBAGENT_TITLES.forEach((title, index) => turn.child(index, {
    key: `id:#${index + 1}`, subagentId: `#${index + 1}`, title, status: "queued", depth: 1,
  }));
  for (let index = 0; index < SUBAGENT_TITLES.length; index++) {
    await turn.pause(pace.step);
    turn.child(index, { status: "running", activeTool: SUBAGENT_TOOLS[index], acceptingSteer: true });
    turn.log(index, `$ npx playwright test search/${SUBAGENT_FILES[index]}.spec.ts`);
  }
  // Output keeps arriving while all three run, then they finish one after another
  const output: readonly (readonly [number, string])[] = [
    [0, "› 6 passed (0.9s)"],
    [2, "› Tiles served from the on-device cache"],
    [1, "› Airplane mode on, index loaded from disk"],
    [0, "› Checking the empty-query case"],
    [2, "› 11 routes drawn, no network calls"],
    [1, "› Running in a mid-range phone profile"],
    [0, "✓ 18 passed (2.1s)"],
    [2, "✓ 11 passed (1.7s)"],
    [1, "✓ 12 passed (4.8s)"],
  ];
  for (const [index, line] of output) {
    await turn.pause(pace.step);
    // A subagent the user stopped produces nothing more
    if (turn.statusOf(index) === "interrupted") continue;
    turn.log(index, line);
    if (line.startsWith("✓")) {
      turn.child(index, { status: "completed", summary: SUBAGENT_RESULTS[index], durationMs: SUBAGENT_SECONDS[index] * 1000 });
    }
  }
  const rows = SUBAGENT_TITLES.map((title, index) => ({
    title, status: turn.statusOf(index), summary: SUBAGENT_RESULTS[index],
  }));
  turn.send({ type: "tool_call_finished", callId: "d1", output: JSON.stringify(rows) });
  const stopped = rows.filter(row => row.status !== "completed").length;
  return close(turn, pace, [
    `I split **${topic}** across three subagents. ${
      stopped ? `${rows.length - stopped} finished and you stopped ${stopped}.` : "All three finished."}`,
    "",
    "| Subagent | Result |",
    "| :--- | :--- |",
    ...rows.map(row => `| ${row.title} | ${row.status === "completed" ? row.summary : "Stopped by you"} |`),
    "",
    "Expand a subagent in the trace above to read its output.",
  ].join("\n"));
}

/** Asks which of three options the user meant and waits for the answer */
async function clarify(turn: LiveTurn, pace: Pace, topic: string): Promise<string> {
  await think(turn, pace, "Checking the request", `The request (${topic}) offers alternatives. Ask which one is meant instead of guessing.`);
  await say(turn, pace, "Before I change anything, one thing is unclear.\n\n");
  const promptId = "clr_" + turn.runId.slice(-6);
  const answer = await turn.clarify({
    promptId, question: `Should “${topic}” change the saved routes, the search results, or both?`,
    choices: ["Saved routes only", "Search results only", "Both"], multiSelect: false,
  });
  turn.send({ type: "clarify_resolved", promptId, status: "answered" });
  await turn.pause(pace.step);
  const larger = answer.toLowerCase().startsWith("both");
  return close(turn, pace, [
    `Going with **${answer.toLowerCase()}**.`,
    "",
    larger ? "That is the larger change, so I would ship it in two steps with a test for each." :
      "That keeps the change small. The other half can follow once riders have used this for a week.",
  ].join("\n"));
}

const SKILL_ANSWERS: Record<string, (topic: string) => string> = {
  "code-review": () => [
    "## Review of the working-tree diff",
    "",
    "- **Regression risk: low.** The index is built once and reused. The empty-query guard is new behavior and has a test.",
    "- **Performance:** a rebuild now happens per sync instead of per keystroke.",
    "- **Style:** `term` could be `query`. Not worth a round trip.",
    "",
    "Verdict: **approve**.",
  ].join("\n"),
  "release-notes": () => [
    "## Trailhead 2.4.0",
    "",
    "**Offline maps.** Download a region before a ride and keep the map without a connection.",
    "**Faster search.** Results arrive in less than half the time on phones.",
    "**Correct GPX export.** Routes open at their real start point.",
  ].join("\n"),
  playwright: topic => [
    `## Browser test for ${topic}`,
    "",
    "```ts",
    "test(\"serves the cached index offline\", async ({ page, context }) => {",
    "  await page.goto(\"/routes\");",
    "  await context.setOffline(true);",
    "  await expect(page.getByPlaceholder(\"Search routes\")).toBeVisible();",
    "});",
    "```",
    "",
    "Run it with `npx playwright test`.",
  ].join("\n"),
  writer: topic => [
    "## In the Trailhead voice",
    "",
    topic.replace(/\busers\b/g, "riders"),
    "",
    "Sentence case, no jargon, under 30 words.",
  ].join("\n"),
};

async function skill(turn: LiveTurn, pace: Pace, name: string, topic: string): Promise<string> {
  await think(turn, pace, `Using the ${name} skill`, `The request starts with /${name}. Follow the steps of that skill for ${topic}.`);
  if (name === "code-review") await call(turn, pace, "c1", "read_file", { path: "git diff" }, gitDiff);
  return close(turn, pace, (SKILL_ANSWERS[name] ?? (subject => [
    `Using the **${name}** skill on ${subject}.`,
    "",
    "1. Read what exists.",
    "2. Make one change.",
    "3. Show the result before going further.",
  ].join("\n")))(topic));
}

const ROUND_SPEAKER = /专家分身 @([a-z0-9_-]+)/;
const ROUND_PEERS = /正在与 (.+?) 进行多专家圆桌协作/;

/** Each agent's opening position, its hand-over to a peer, and its closing remark */
const SEATS: Record<string, { first: string; handover: string; again: string }> = {
  default: {
    first: "Framing it as one deliverable: riders download a region before leaving home and the map still works with no signal. The picker is the part everyone will see.",
    handover: "does the timeline hold from where you sit?",
    again: "Agreed with the estimates. I will put the picker in week one and the beta in week two.",
  },
  coder: {
    first: "Feasible in three weeks. The picker is two days, the queue is the real work, and expiry is a background job we already have a pattern for.",
    handover: "does that leave any gap on the rider-facing side?",
    again: "That matches the support reports. I will start with the top three regions.",
  },
  writer: {
    first: "Two gaps for a new rider: nothing explains what gets deleted after 30 days, and the download button needs a label a rider understands at a glance.",
    handover: "where should the control for this live?",
    again: "The bottom sheet works. I will write its two lines of copy this week.",
  },
  design: {
    first: "The control belongs on the region screen, in the bottom third for thumb reach. Progress is a thin bar on the card, not a separate screen.",
    handover: "is that cheap enough to build in week one?",
    again: "A percentage on the card is enough. No new screen.",
  },
  research: {
    first: "From the 83 reports this month, 29 are about dead zones, and most name the same three mountain regions. Start with those.",
    handover: "does this need a line in the release notes?",
    again: "Good. Riders will notice disappearing maps far more than the download itself.",
  },
};

/**
 * One speaker's turn in a roundtable. On its first turn a speaker hands over to a peer who
 * has not spoken yet, and to the first peer once everyone has, which starts a closing round.
 */
async function roundtable(turn: LiveTurn, pace: Pace): Promise<string> {
  const prompt = turn.prompt;
  const speaker = ROUND_SPEAKER.exec(prompt)?.[1] ?? "default";
  const peers = (ROUND_PEERS.exec(prompt)?.[1] ?? "").split(", ")
    .map(peer => /@([a-z0-9_-]+)/.exec(peer)?.[1] ?? "").filter(Boolean);
  const record = prompt.split("--- 最近讨论记录 ---\n")[1] ?? "";
  const question = /\[User\]: ([^\n]+)/.exec(record)?.[1] ?? record;
  const spoken = new Set(Array.from(record.matchAll(/^\[@([a-z0-9_-]+) /gm)).map(match => match[1]));
  const seat = SEATS[speaker] ?? SEATS.default;
  if (spoken.has(speaker)) return say(turn, pace, seat.again);
  const next = peers.find(peer => !spoken.has(peer)) ?? peers[0];
  await think(turn, pace, "Preparing a position", `The roundtable question is about ${topicOf(question)}. Answer from my own role and hand over to the next speaker.`);
  return say(turn, pace, [seat.first, next ? `@${next} ${seat.handover}` : ""].filter(Boolean).join("\n\n"));
}
