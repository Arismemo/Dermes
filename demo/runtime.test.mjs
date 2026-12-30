import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildRoundtablePrompt, runRoundtable } from "../src/lib/bots.ts";
import { DemoBackend, LOG_SIZE } from "./runtime/backend.ts";
import { clearAppStorage, isAppKey, SIGNAL_KEY, STATE_KEY } from "./runtime/keys.ts";
import { seedState } from "./runtime/store.ts";
import { NATURAL_PACE, scenarioOf, scaledPace, topicOf } from "./runtime/turns.ts";
import { bots, memory, models, nextRun, node, projectFiles, providers, routines, runTimes, sessionId, skills, souls } from "./world.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "..");
const read = (name) => fs.readFileSync(path.join(root, name), "utf8");

function memoryStorage() {
  const map = new Map();
  return {
    map,
    storage: {
      get length() { return map.size; },
      key: (index) => [...map.keys()][index] ?? null,
      getItem: (key) => map.get(key) ?? null,
      setItem: (key, value) => void map.set(key, String(value)),
      removeItem: (key) => void map.delete(key),
    },
  };
}

const INSTANT = { think: 0, step: 0, tick: 0 };
const create = (storage, extra = {}) => new DemoBackend({
  storage, version: "1.3.1", pace: INSTANT, sleep: () => Promise.resolve(), deliveryDelayMs: 0, ...extra,
});

/** Lets the scheduler run until `ready`, a few timers at the most */
async function until(ready) {
  for (let round = 0; round < 400; round++) {
    if (ready()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.ok(ready(), "the backend never got there");
}

/** A sleep stub that stops the script at the first pause after `hit` was told to, until the test lets go */
function gate() {
  const waiting = [];
  let armed = false;
  return {
    sleep: () => {
      if (!armed) return Promise.resolve();
      armed = false;
      return new Promise(resolve => { waiting.push(resolve); });
    },
    hit: () => { armed = true; },
    release: () => { waiting.shift()?.(); },
    paused: () => waiting.length > 0,
  };
}

async function settled(stops) {
  for (let round = 0; round < 400 && !stops.paused(); round++) await new Promise(resolve => setImmediate(resolve));
  assert.ok(stops.paused(), "the script never stopped where the test expected");
}

/** Starts a turn and collects what the page would receive */
function start(backend, payload = {}, args = {}, onEvent = () => {}) {
  const events = [];
  const id = backend.transformCallback((raw) => { events.push(raw); onEvent(raw); });
  const requestId = payload.requestId ?? `req-${Math.random()}`;
  const done = backend.invoke("send_message", {
    profileId: "trailhead", expectedTransport: "gateway", ...args,
    payload: { requestId, sessionKey: "session-1", sessionId: null, botId: "default", ...payload },
    onEvent: { toJSON: () => `__CHANNEL__:${id}` },
  });
  return {
    done, events, requestId,
    messages: () => events.filter((event) => !event.end).map((event) => event.message),
    types: () => events.map((event) => event.end ? "end" : event.message.type),
    text: () => events.filter((event) => event.message?.type === "text_delta").map((event) => event.message.delta).join(""),
    of: (type) => events.filter((event) => event.message?.type === type).map((event) => event.message),
  };
}

test("the demo answers every command the web view can call, and nothing else", () => {
  const registry = read("src-tauri/src/lib.rs").split("generate_handler![")[1].split("]")[0]
    .replace(/\/\/[^\n]*/g, "").split(",").map((item) => item.trim().split("::").pop()).filter(Boolean);
  assert.equal(new Set(registry).size, 83, "every Tauri command is registered once");
  const literals = new Set();
  const walk = (directory) => {
    for (const entry of fs.readdirSync(path.join(root, directory), { withFileTypes: true })) {
      const name = `${directory}/${entry.name}`;
      if (entry.isDirectory()) walk(name);
      else if (/\.(ts|tsx)$/.test(name)) {
        for (const [, literal] of read(name).matchAll(/["'`]([a-z_0-9]+)["'`]/g)) literals.add(literal);
      }
    }
  };
  walk("src");
  const used = registry.filter((command) => literals.has(command)).sort();
  assert.ok(used.length > 70, `only ${used.length} commands found in src/`);
  const handled = DemoBackend.handled().sort();
  assert.deepEqual(
    used.filter((command) => !handled.includes(command)),
    [], "these commands have no demo handler in demo/runtime/backend.ts",
  );
  assert.deepEqual(
    handled.filter((command) => !used.includes(command)),
    [], "the demo still answers commands the web view no longer calls",
  );
  // An unknown command fails loudly, so a gap shows up in the interface instead of hanging
  assert.equal(DemoBackend.handled().length, new Set(handled).size);
});

test("the request decides which scenario plays", () => {
  const names = skills.map((skill) => skill.name);
  const kind = (prompt) => scenarioOf(prompt, names).kind;
  assert.equal(kind("Run the search tests"), "approval");
  assert.equal(kind("Can you deploy the beta tonight?"), "approval");
  assert.equal(kind("Check the index and the cache in parallel"), "delegate");
  assert.equal(kind("Should night mode follow the system setting or get its own toggle?"), "clarify");
  assert.equal(kind("/code-review @diff"), "skill");
  assert.equal(kind("/new"), "reset");
  assert.equal(kind("Plan the 2.4 release. Offline maps have to be in it."), "answer");
  assert.equal(scenarioOf("Running late on the plan", names).kind, "answer", "a word that only contains a verb is not a command to run");
  assert.equal(scenarioOf("Run the tests?", names).kind, "approval", "a question can still ask for a command");
  assert.equal(scenarioOf(buildRoundtablePrompt(bots[1], bots.slice(0, 3), []), names).kind, "roundtable");
  assert.equal(topicOf("Plan the 2.4 release.\n\n<context_ref dermes=\"diff\">\nsecret\n</context_ref>"), "Plan the 2.4 release.");
  assert.equal(topicOf("/code-review @diff"), "@diff");
  assert.ok(Array.from(topicOf("x".repeat(200))).length <= 73);
  assert.deepEqual(scaledPace(0.1), { think: 110, step: 70, tick: 1 });
  assert.deepEqual(scaledPace(-4), { think: 0, step: 0, tick: 0 });
  assert.deepEqual(scaledPace(1), NATURAL_PACE);
});

test("a command that needs approval waits for the card and then reports the result", async () => {
  const { storage } = memoryStorage();
  const backend = create(storage);
  const turn = start(backend, { botId: "coder", prompt: "Run the search tests" });
  await until(() => turn.of("approval_requested").length === 1);
  const [request] = turn.of("approval_requested");
  assert.deepEqual([request.toolName, request.commandPreview, request.choices],
    ["terminal", "npm run test:search -- --run", ["once", "session", "deny"]]);
  const before = turn.types().slice(1, turn.types().indexOf("approval_requested"));
  assert.deepEqual([...new Set(before)].slice(0, 2), ["reasoning_delta", "tool_call_started"], "thinking, then reading a file, before the question");
  assert.equal(before.filter(type => type === "tool_call_started").length, 2, "reading package.json, then the terminal call that needs approval");
  assert.equal(before.filter(type => type === "tool_call_finished").length, 1, "the terminal call is still open while the card is up");
  assert.ok(turn.events.every((event, index) => event.index === index), "messages arrive numbered, as the Rust channel sends them");
  assert.deepEqual(await backend.invoke("respond_approval", { requestId: turn.requestId, approvalId: request.approvalId, choice: "once" }),
    { alreadyResolved: false });
  await turn.done;
  const text = turn.text();
  assert.match(text, /\*\*42 tests passed\*\*/);
  assert.match(turn.of("tool_call_finished")[1].output, /42 passed/);
  assert.deepEqual(turn.types().slice(-3), ["session_usage", "completed", "end"], "usage, then completion, then the channel closes");
  assert.deepEqual(await backend.invoke("respond_approval", { requestId: turn.requestId, approvalId: request.approvalId, choice: "deny" }),
    { alreadyResolved: true }, "a second answer to the same card changes nothing");

  // The node now lists the conversation, with exactly what was said
  const page = await backend.invoke("fetch_sessions_page", { botId: "coder", offset: 0, limit: 50 });
  const stored = page.sessions.find((session) => session.title === "Run the search tests");
  assert.ok(stored, "the new conversation is at the top of the list");
  const detail = await backend.invoke("load_remote_session", { botId: "coder", sessionId: stored.id });
  assert.deepEqual(detail.messages.map((message) => message.role), ["user", "assistant"]);
  assert.equal(detail.messages[1].content, text);
  // ...and it keeps the time of its request, so the app does not offer to sync its own turn
  assert.equal(stored.updatedAtMs, detail.messages[0].createdAtMs);
});

test("denying the command is respected and nothing pretends to have run", async () => {
  const backend = create(memoryStorage().storage);
  const turn = start(backend, { botId: "coder", prompt: "Please run the tests before the release" });
  await until(() => turn.of("approval_requested").length === 1);
  await backend.invoke("respond_approval", { requestId: turn.requestId, approvalId: turn.of("approval_requested")[0].approvalId, choice: "deny" });
  await turn.done;
  assert.match(turn.text(), /I did not run anything/);
  assert.doesNotMatch(turn.text(), /42 tests passed/);
  const denied = turn.of("tool_call_finished").at(-1);
  assert.deepEqual([denied.isError, denied.output], [true, "Denied by the user"]);
  assert.equal(turn.of("approval_resolved")[0].choice, "deny");
});

test("a note sent while the answer streams is accepted once and shows up in the answer", async () => {
  let release = null;
  let pauses = 0;
  const backend = create(memoryStorage().storage, {
    sleep: () => (++pauses === 30 ? new Promise((resolve) => { release = resolve; }) : Promise.resolve()),
  });
  const turn = start(backend, { botId: "writer", prompt: "Summarize the open questions" });
  while (!release) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(turn.of("text_delta").length > 0, true, "the answer is already streaming");
  await backend.invoke("steer_stream", { requestId: turn.requestId, text: "  keep it under 80 words " });
  release();
  await turn.done;
  const answer = turn.text();
  assert.match(answer, /Both are one sentence each\. With them the notes write themselves\./, "the answer itself is unchanged");
  const noteAt = answer.indexOf("**Your note while I was answering.** “keep it under 80 words” — received mid-answer.");
  assert.ok(noteAt > answer.indexOf("the notes write themselves"), "the reply to the note follows the whole answer");
  assert.equal(turn.of("steer_accepted").length, 0, "notes are not stream events; the app adds them to the thread itself");
  await assert.rejects(backend.invoke("steer_stream", { requestId: turn.requestId, text: "late" }),
    { status: 409, code: "run_not_accepting_steer" });
});

test("stopping a turn ends it at once and keeps what was said so far", async () => {
  let release = null;
  let pauses = 0;
  const { storage } = memoryStorage();
  const backend = create(storage, {
    sleep: () => (++pauses === 60 ? new Promise((resolve) => { release = resolve; }) : Promise.resolve()),
  });
  const turn = start(backend, { botId: "default", prompt: "Where do we stand on offline maps?" });
  while (!release) await new Promise((resolve) => setImmediate(resolve));
  const sessionId = turn.of("started")[0].sessionId;
  await backend.invoke("cancel_stream", { requestId: turn.requestId });
  release();
  await turn.done;
  assert.equal(turn.of("completed").length, 0, "a stopped turn never completes");
  assert.equal(turn.events.at(-1).end, true, "the channel is released, as Rust does when it drops it");
  const before = turn.events.length;
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(turn.events.length, before, "nothing arrives after the stop");
  const { messages } = await backend.invoke("load_remote_session", { botId: "default", sessionId });
  assert.equal(messages.length, 2);
  assert.ok(messages[1].content.length > 0 && messages[1].content.length < 300);
});

test("a clarifying question waits for the answer and goes with it", async () => {
  const backend = create(memoryStorage().storage);
  const turn = start(backend, { botId: "design", prompt: "Should night mode follow the system setting or get its own toggle?" });
  await until(() => turn.of("clarify_requested").length === 1);
  const [question] = turn.of("clarify_requested");
  assert.equal(question.choices.length, 3);
  assert.match(turn.text(), /one thing is unclear/);
  await backend.invoke("respond_clarify", { requestId: turn.requestId, promptId: question.promptId, answer: "Both" });
  await turn.done;
  assert.match(turn.text(), /Going with \*\*both\*\*/);
  assert.deepEqual(turn.of("clarify_resolved"), [{ type: "clarify_resolved", promptId: question.promptId, status: "answered" }]);
});

test("subagents can be read, steered and stopped while they run", async () => {
  const stops = gate();
  const backend = create(memoryStorage().storage, { sleep: stops.sleep });
  const update = (id, status) => event => event.message?.type === "subagent_updated" &&
    event.message.subagent.subagentId === id && event.message.subagent.status === status;
  const turn = start(backend, { botId: "coder", prompt: "Check the index, the cache and the tiles in parallel" }, {}, event => {
    if (update("#3", "running")(event) || update("#1", "completed")(event)) stops.hit();
  });

  // First stop: all three are running
  await settled(stops);
  const run = turn.of("started")[0];
  const target = { profileId: "trailhead", botId: "coder", sessionId: run.sessionId, requestId: turn.requestId, runId: run.runId };
  const latest = id => turn.of("subagent_updated").filter(message => message.subagent.subagentId === id).at(-1).subagent;
  const tail = async id => backend.invoke("tail_subagent", { target: { ...target, subagentId: id } });
  const steer = async id => backend.invoke("steer_subagent", { target: { ...target, subagentId: id }, text: "also try airplane mode" });
  const stop = async id => backend.invoke("interrupt_subagent", { target: { ...target, subagentId: id } });
  assert.deepEqual(["#1", "#2", "#3"].map(id => latest(id).status), ["running", "running", "running"], "all three work at the same time");
  assert.deepEqual([latest("#1").title, latest("#2").activeTool], ["Review the search index", "terminal"]);
  assert.equal((await tail("#2")).available, true);
  assert.match((await tail("#2")).text, /search\/offline\.spec\.ts\n› still running/);
  assert.equal(await steer("#2"), "queued");
  assert.match((await tail("#2")).text, /› note from you: also try airplane mode/);
  assert.equal(latest("#2").missedSteer, false);
  assert.equal(await stop("#3"), "requested");
  assert.equal(latest("#3").status, "interrupted");
  assert.equal(await steer("#3"), "missed", "a stopped subagent takes no notes");
  assert.equal(await stop("#9"), "not_found", "nor does one that never existed");
  assert.equal((await tail("#9")).available, false);
  const updates = turn.of("subagent_updated").length;
  stops.release();

  // Second stop: the first has finished, the second is still going, the third was stopped
  await settled(stops);
  assert.equal(await steer("#1"), "missed", "a finished subagent takes no notes");
  const ended = await tail("#1");
  assert.match(ended.text, /✓ 18 passed \(2\.1s\)\n$/);
  assert.doesNotMatch(ended.text, /still running/, "the log of a finished subagent says so by not saying it");
  assert.equal(await stop("#1"), "requested", "the real backend reports the request either way");
  assert.equal(latest("#1").status, "completed", "and a finished subagent stays finished");
  assert.equal(latest("#2").status, "running");
  stops.release();
  await turn.done;

  assert.equal(turn.of("subagent_updated").length, updates + 2, "only the two that were still running report an end");
  assert.equal((await tail("#3")).available, false, "the log of a finished turn is gone, as it is on a node");
  assert.match(turn.text(), /2 finished and you stopped 1\./);
  assert.match(turn.text(), /\| Check map loading \| Stopped by you \|/);
  assert.match(turn.of("tool_call_finished").at(-1).output, /"status":"interrupted"/);
  assert.equal(await steer("#2"), "missed");
  assert.equal(await stop("#2"), "not_found");
});


test("left alone, the three subagents all finish", async () => {
  const turn = start(create(memoryStorage().storage), { botId: "coder", prompt: "Check the index, the cache and the tiles in parallel" });
  await turn.done;
  assert.match(turn.text(), /All three finished\./);
  assert.doesNotMatch(turn.text(), /Stopped by you/);
});

test("a routine says when it last ran and when it runs next", () => {
  const friday = new Date("2026-07-03T10:00:00Z");
  assert.equal(nextRun("0 9 * * 1-5", friday), "2026-07-06T09:00:00.000Z", "nine on weekdays: after Friday morning comes Monday");
  assert.equal(nextRun("0 9 * * 1-5", new Date("2026-07-03T08:00:00Z")), "2026-07-03T09:00:00.000Z", "or later the same day");
  assert.equal(nextRun("30 17 * * 1", friday), "2026-07-06T17:30:00.000Z");
  assert.equal(nextRun("*/15 * * * *", friday), "2026-07-03T10:15:00.000Z");
  assert.equal(nextRun("0 3 * * *", new Date("2026-07-06T03:00:00Z")), "2026-07-07T03:00:00.000Z", "a run that is starting now is not the next one");
  assert.equal(nextRun("0 0 * * 7", friday), "2026-07-05T00:00:00.000Z", "Sunday is 0 and also 7");
  for (const schedule of ["61 * * * *", "0 25 * * *", "nope", "", "0 9 * *", "* * *", "5-1 * * * *", "*/0 * * * *", "1,61 * * * *"]) {
    assert.equal(nextRun(schedule, friday), null, schedule);
  }
  assert.deepEqual(runTimes(routines[0], friday.getTime()), { lastRunAt: "2026-07-03T09:00:00.000Z", lastStatus: "ok", nextRunAt: "2026-07-06T09:00:00.000Z" });
  assert.equal(runTimes(routines[3], friday.getTime()).lastRunAt, "2026-06-29T17:30:00.000Z", "the last Monday, not yesterday");
  const jobs = seedState(friday.getTime()).jobs;
  assert.equal(jobs.every(job => job.lastRunAt && job.nextRunAt && job.lastStatus), true, "every seeded routine has run before and runs again");
  const failing = jobs.find(job => job.id === "job-3");
  assert.deepEqual([failing.lastRunAt, failing.lastStatus, failing.lastError], ["2026-06-29T08:00:00.000Z", "error", "monitor_blocked"],
    "the one that failed last Monday morning");
});

test("the app's own roundtable scheduler gets two rounds out of the scripted agents and then stops", async () => {
  const backend = create(memoryStorage().storage);
  const participants = ["default", "coder", "writer"];
  const roster = participants.map((id) => bots.find((bot) => bot.id === id));
  const bound = {};
  const spoken = [];
  const transcript = [];
  const events = [];
  const speak = async (botId, prompt) => {
    const turn = start(backend, { botId, prompt, sessionKey: `group-th_1-${botId}`, sessionId: bound[botId] ?? null });
    await turn.done;
    const started = turn.of("started")[0];
    if (bound[botId]) assert.equal(started.sessionId, bound[botId], "a speaker keeps its conversation across turns");
    bound[botId] = started.sessionId;
    spoken.push(botId);
    transcript.push({ role: "assistant", authorBotId: botId, content: turn.text() });
    return turn.text();
  };
  const question = "How should we ship offline maps this quarter?";
  const reason = await runRoundtable({
    participants, userText: question, speak, cancelled: () => false, onEvent: () => {},
    promptFor: (botId) => buildRoundtablePrompt(roster.find((bot) => bot.id === botId), roster, [{ role: "user", content: question }, ...transcript]),
    onEvent: (event) => events.push(event),
  });
  assert.deepEqual(events.filter(event => event.type === "turn_started").map(event => [event.botId, event.round]),
    [["default", 1], ["coder", 1], ["writer", 1], ["default", 2]], "three seats in the first round, one follow-up in the second");
  assert.equal(reason, "settled");
  assert.deepEqual(spoken, ["default", "coder", "writer", "default"], "three opening positions, then one closing remark");
  assert.match(transcript[0].content, /@coder /);
  assert.match(transcript[1].content, /@writer /);
  assert.match(transcript[2].content, /@default /, "the last speaker hands back to the first, which starts the closing round");
  assert.doesNotMatch(transcript[3].content, /@\w+ /, "the closing remark names nobody, so the discussion ends");
  for (const botId of participants) {
    const session = backend.snapshot().sessions.find((row) => row.id === bound[botId]);
    assert.equal(session.hidden, true, "a speaker's own conversation stays out of the sidebar");
  }
  assert.deepEqual((await backend.invoke("fetch_sessions_page", { botId: "writer" })).sessions.some((row) => row.id === bound.writer), false);
});

test("history is paged the way the app asks and the pinned chat comes with the first page", async () => {
  const backend = create(memoryStorage().storage);
  const first = await backend.invoke("fetch_sessions_page", { botId: "research", limit: 50, offset: 0 });
  assert.equal(first.status, "ok");
  assert.equal(first.sessions.length, 50);
  assert.equal(first.hasMore, true);
  const rest = await backend.invoke("fetch_sessions_page", { botId: "research", limit: 50, offset: first.nextOffset });
  assert.equal(rest.hasMore, false);
  assert.ok(rest.sessions.length >= 4, "one agent has more history than one page holds");
  const every = [...first.sessions, ...rest.sessions];
  assert.equal(new Set(every.map((session) => session.id)).size, every.length, "no conversation is listed twice");
  assert.deepEqual(every.map((session) => session.updatedAtMs), [...every.map((session) => session.updatedAtMs)].sort((a, b) => b - a));
  const coder = await backend.invoke("fetch_sessions_page", { botId: "coder", limit: 50, offset: 0 });
  assert.equal(coder.canonicalSessionId, sessionId("bot-chat-coder"));
  assert.equal((await backend.invoke("fetch_sessions_page", { botId: "coder", limit: 50, offset: 50 })).canonicalSessionId, undefined);
  assert.equal((await backend.invoke("ensure_bot_chat", { botId: "coder" })), sessionId("bot-chat-coder"), "the pinned chat is reused, not recreated");
  assert.equal((await backend.invoke("fetch_sessions_page", { botId: "nobody" })).sessions.length, 0);
});

test("@mentions resolve against the fictional project and nothing outside it", async () => {
  const backend = create(memoryStorage().storage);
  const complete = (query, workingDir = "/Projects/trailhead") =>
    backend.invoke("complete_workspace_path", { workingDir, query }).then((rows) => rows.map((row) => row.relativePath));
  // The same rule as the Rust side: paths that contain the query, prefix matches first, then the shortest, at most eight
  assert.deepEqual(await complete("sea"), ["src/search/", "tests/search/", "src/search/index.ts", "src/search/filter.ts", "src/search/offline.ts",
    "docs/offline-search.md", "tests/search/index.test.ts", "src/components/SearchBar.tsx"]);
  assert.deepEqual(await complete("src/search/"), ["src/search/index.ts", "src/search/filter.ts", "src/search/offline.ts"]);
  assert.deepEqual(await complete(""), ["src/", "docs/", "tests/", "src/lib/", "src/maps/", "README.md", "src/routes/", "src/search/"]);
  assert.deepEqual(await complete("README"), ["README.md"], "a prefix match comes before anything longer");
  assert.deepEqual(await complete("ind", "/Projects/trailhead/src/search"), ["index.ts"], "a sub-folder completes with paths relative to itself");
  assert.deepEqual(await complete("sea", "/Projects/trailhead/src"), ["search/", "search/index.ts", "search/filter.ts", "search/offline.ts", "components/SearchBar.tsx"],
    "from inside the project, only entries below that folder are offered, with their own paths");
  assert.deepEqual(await complete("s", "/Users/someone/else"), [], "a folder outside the project has no completions");
  assert.deepEqual(await complete("s", null), []);
  assert.deepEqual(await complete("../"), [], "a query cannot leave the project");

  const diff = await backend.invoke("expand_local_context_refs", { workingDir: "/Projects/trailhead", includeGitDiff: true, filePaths: [] });
  assert.deepEqual([diff.resolvedLabels, diff.skippedNotices], [["diff"], []]);
  assert.match(diff.appendedMarkdown, /^<context_ref dermes="diff">\n<context_git_diff>\ndiff --git a\/src\/search\/index\.ts/);
  const files = await backend.invoke("expand_local_context_refs", {
    workingDir: "/Projects/trailhead", includeGitDiff: false,
    filePaths: ["package.json", "src/search", "src/search/", "docs/offline-search.md", "SRC/LIB/STORAGE.TS", ".env", "../.ssh/id_ed25519", "nope.ts"],
  });
  // A folder lists its entries and a file gives its text, which is what the Rust side sends too
  assert.deepEqual(files.resolvedLabels, ["package.json", "src/search", "docs/offline-search.md", "SRC/LIB/STORAGE.TS"], "a repeated folder is read once");
  assert.equal(files.appendedMarkdown.startsWith('<context_ref dermes="package.json src/search docs/offline-search.md SRC/LIB/STORAGE.TS">\n'), true);
  assert.match(files.appendedMarkdown,
    /<context_folder path="src\/search\/">\nsrc\/search\/index\.ts\nsrc\/search\/filter\.ts\nsrc\/search\/offline\.ts\n<\/context_folder>/);
  assert.equal(files.appendedMarkdown.match(/<context_file path="/g).length, 3);
  assert.match(files.appendedMarkdown, /<context_file path="package.json">\n\{\n  "name": "trailhead"/);
  assert.deepEqual(files.skippedNotices, ["Protected path or invalid format", "Protected path or invalid format", "Protected or missing path"]);
  assert.deepEqual(await backend.invoke("expand_local_context_refs", {
    workingDir: "/Projects/trailhead", includeGitDiff: false, filePaths: ["/etc/hosts", "src/../package.json"],
  }), { appendedMarkdown: "", resolvedLabels: [], skippedNotices: ["Protected path or invalid format", "Protected path or invalid format"] });
  const many = await backend.invoke("expand_local_context_refs", {
    workingDir: "/Projects/trailhead", includeGitDiff: false, filePaths: Array.from({ length: 33 }, (_, index) => `f${index}`),
  });
  assert.equal(many.skippedNotices.length, 33, "the limit is announced, and then 32 paths are read");

  const probes = await backend.invoke("probe_local_artifacts", {
    workingDir: "/Projects/trailhead", candidates: ["~/Projects/trailhead/docs/reports/route-search-benchmark.md", "~/Downloads/secret.key", "/etc/hosts"],
  });
  assert.deepEqual(probes.map((probe) => probe.fileName), ["route-search-benchmark.md"], "only files the demo created exist");
  await backend.invoke("preview_local_artifact", { profileId: "trailhead", path: probes[0].path, revealInFinder: true });
  assert.equal(backend.snapshot().actions.at(-1).label, "Revealed a file in Finder");
});

test("keys typed into the demo are noted and never kept", async () => {
  const { map, storage } = memoryStorage();
  const backend = create(storage);
  const secret = "sk-demo-0123456789abcdef";
  const boot = await backend.invoke("upsert_profile_config", {
    input: { isNew: true, id: "second", name: "Second node", baseUrl: "http://second.invalid:8642", apiKey: secret, transport: "gateway" },
  });
  assert.equal(boot.profiles.find((profile) => profile.id === "second").hasApiKey, true);
  await backend.invoke("update_provider", { botId: "coder", edit: { action: "set_builtin_key", id: "deepseek", apiKey: secret } });
  await backend.invoke("update_provider", { botId: "coder", edit: {
    action: "upsert_custom", id: "team", name: "Team", baseUrl: "https://gateway.trailhead.example/v1", apiMode: "chat_completions",
    apiKey: secret, models: [{ id: "gpt-5.4" }], discoverModels: true,
  } });
  const probe = await backend.invoke("probe_provider_endpoint", { botId: "coder", edit: { action: "probe", baseUrl: "https://gateway.trailhead.example/v1", apiMode: "chat_completions", apiKey: secret } });
  assert.deepEqual(probe.models.map((model) => model.id), ["gpt-5.4", "gpt-5.4-mini"]);
  assert.equal(JSON.stringify([...map.values()]).includes(secret), false, "the key is in none of what the demo stored");
  assert.equal(JSON.stringify(backend.log()).includes(secret), false, "the command log leaves the key out too");
  assert.equal(backend.log().find(entry => entry.cmd === "update_provider").args.edit.apiKey, "<entered>", "the log still shows that a key was typed");
  assert.deepEqual(backend.log().find(entry => entry.cmd === "upsert_profile_config").args.input,
    { isNew: true, id: "second", name: "Second node", baseUrl: "http://second.invalid:8642", apiKey: "<entered>", transport: "gateway" },
    "everything else in the arguments is kept as it was sent");
  const workspace = await backend.invoke("fetch_providers_workspace", { profileId: "trailhead", botId: "coder" });
  assert.equal(workspace.builtins.find((row) => row.id === "deepseek").hasKey, true);
  assert.equal(workspace.customProviders.find((row) => row.id === "team").hasKey, true);
  // Editing without typing a key again keeps that one, and removing a key clears it
  await backend.invoke("update_provider", { botId: "coder", edit: { action: "upsert_custom", id: "team", name: "Team", baseUrl: "https://gateway.trailhead.example/v1", editing: true, models: [] } });
  await backend.invoke("update_provider", { botId: "coder", edit: { action: "set_builtin_key", id: "deepseek", apiKey: "" } });
  const after = await backend.invoke("fetch_providers_workspace", { profileId: "trailhead", botId: "coder" });
  assert.deepEqual([after.customProviders[0].hasKey, after.builtins.find((row) => row.id === "deepseek").hasKey], [true, false]);
  await backend.invoke("update_provider", { botId: "coder", edit: { action: "delete_custom", id: "team" } });
  assert.deepEqual((await backend.invoke("fetch_providers_workspace", { botId: "coder" })).customProviders.map(row => row.id),
    providers.custom.map(row => row.id), "only the one added in this test is gone");
  await assert.rejects(backend.invoke("delete_profile_config", { profileId: "trailhead" }), /unsafe delete/);
  assert.equal((await backend.invoke("delete_profile_config", { profileId: "second" })).profiles.length, 1);
});

test("agents, skills, routines and notes change like they would on a node, and bad input is refused", async () => {
  const backend = create(memoryStorage().storage);
  await assert.rejects(backend.invoke("create_bot", { input: { id: "Bad Id", name: "x" } }), /invalid_id/);
  await assert.rejects(backend.invoke("create_bot", { input: { id: "coder", name: "Copy" } }), /id_taken/);
  const created = await backend.invoke("create_bot", { input: { id: "qa", name: "Tester", description: "Breaks things on purpose", soul: "You test.", model: "gpt-5.4-mini", provider: "openai" } });
  assert.deepEqual([created.isDefault, created.name], [false, "Tester"]);
  assert.equal((await backend.invoke("get_bot_soul", { botId: "qa" })), "You test.");
  assert.equal(await backend.invoke("ensure_bot_chat", { botId: "qa" }), backend.snapshot().canonical.qa);
  const updated = await backend.invoke("update_bot", { input: { id: "qa", name: "QA Lead", description: "Tests everything twice", soul: "You test twice." } });
  assert.equal(updated.name, "QA Lead");
  await assert.rejects(backend.invoke("delete_bot", { botId: "default" }), /cannot_delete_default/);
  await backend.invoke("delete_bot", { botId: "qa" });
  assert.equal(backend.snapshot().bots.length, bots.length);
  assert.equal(backend.snapshot().sessions.some((session) => session.botId === "qa"), false);
  assert.equal(await backend.invoke("enable_multiplex_config", { profileId: "trailhead" }), false, "routing is already on");

  await assert.rejects(backend.invoke("save_agent_memory", { botId: "coder", kind: "agent", content: "x", expectedRevision: "v9" }), /changed elsewhere/);
  const saved = await backend.invoke("save_agent_memory", { botId: "coder", kind: "agent", content: "# New notes", expectedRevision: "v1" });
  assert.deepEqual(saved, { revision: "v2", content: "# New notes", exists: true });
  assert.equal((await backend.invoke("fetch_agent_memory", { botId: "design", kind: "user" })).file.content, memory["design:user"]);
  assert.deepEqual((await backend.invoke("fetch_agent_memory", { botId: "default", kind: "agent" })).file.content, memory["default:agent"]);

  await assert.rejects(backend.invoke("toggle_skill_enabled", { skillName: "nope", enabled: true }), /skill_not_found/);
  await backend.invoke("toggle_skill_enabled", { skillName: "map-preview", enabled: true });
  assert.equal((await backend.invoke("fetch_workspace_catalog", { botId: "coder" })).skills.length, skills.length, "every skill is now offered");
  assert.match(await backend.invoke("read_skill_markdown", { scope: { botId: "coder" }, relativePath: "development/code-review/SKILL.md" }), /Verdict|^# Code review/);
  await assert.rejects(backend.invoke("save_skill_markdown", { scope: {}, input: { name: "code-review", category: "development", original: "stale", content: "# x" } }), /changed elsewhere/);
  await backend.invoke("save_skill_markdown", { scope: {}, input: { name: "deploy", category: "operations", content: "---\nname: deploy\ndescription: Ship a release safely\n---\n# Deploy" } });
  const added = backend.snapshot().skills.find((skill) => skill.name === "deploy");
  assert.deepEqual([added.description, added.sourceKind, added.relativePath], ["Ship a release safely", "custom", "operations/deploy/SKILL.md"]);
  await assert.rejects(backend.invoke("install_external_skill", { scope: {}, identifier: "hub/some-skill" }), /no user confirmation/);
  await backend.invoke("install_external_skill", { scope: {}, identifier: "hub/some-skill", confirmed: true });
  assert.equal(backend.snapshot().skills.find((skill) => skill.name === "some-skill").readOnly, true);
  await assert.rejects(backend.invoke("delete_custom_skill", { scope: {}, skillName: "deploy" }), /no user confirmation/);
  await backend.invoke("delete_custom_skill", { scope: {}, skillName: "deploy", confirmed: true });
  assert.deepEqual(await backend.invoke("set_bot_bundled_opt_out", { scope: {}, optOut: true }), {});
  assert.equal((await backend.invoke("fetch_skills_workspace", { scope: { botId: "coder" } })).bundledOptedOut, true);

  await assert.rejects(backend.invoke("create_cron_job", { botId: "coder", schedule: "", prompt: "x" }), /invalid_job/);
  await backend.invoke("create_cron_job", { botId: "design", schedule: "0 7 * * 1", prompt: "Count broken route links", deliver: "session" });
  const job = backend.snapshot().jobs.at(-1);
  assert.deepEqual([job.name, job.botId, job.state], ["[bot:design] Count broken route links", "design", "active"]);
  assert.match(job.nextRunAt, /^\d{4}-\d\d-\d\dT07:00:00\.000Z$/, "a new routine says when it runs next");
  assert.equal(new Date(job.nextRunAt).getUTCDay(), 1, "on a Monday, as its schedule says");
  assert.deepEqual([job.lastRunAt, job.lastStatus], [null, null], "and has not run yet");
  await backend.invoke("control_cron_job", { botId: "design", jobId: job.id, action: "pause" });
  assert.equal(backend.snapshot().jobs.at(-1).paused, true);
  assert.equal(backend.snapshot().jobs.at(-1).nextRunAt, null, "a paused routine runs at no time");
  await backend.invoke("control_cron_job", { botId: "design", jobId: job.id, action: "resume" });
  assert.match(backend.snapshot().jobs.at(-1).nextRunAt, /T07:00:00\.000Z$/);
  assert.equal(await backend.invoke("control_cron_job", { botId: "design", jobId: job.id, action: "run" }), "accepted");
  await until(() => backend.snapshot().inbox.some((item) => item.jobId === job.id));
  assert.deepEqual([backend.snapshot().jobs.at(-1).lastStatus, typeof backend.snapshot().jobs.at(-1).lastRunAt], ["ok", "string"]);
  const inbox = await backend.invoke("fetch_inbox", { botId: "design" });
  assert.equal(inbox.length, 1);
  assert.equal(inbox[0].unread, true);
  assert.equal(await backend.invoke("read_inbox", { botId: "design", sessionId: inbox[0].sessionId }), true);
  assert.equal((await backend.invoke("fetch_inbox", { botId: "design" }))[0].unread, false);
  await assert.rejects(backend.invoke("control_cron_job", { botId: "design", jobId: "job-404", action: "delete" }), /unknown/);
  await backend.invoke("control_cron_job", { botId: "design", jobId: job.id, action: "delete" });
  assert.equal(backend.snapshot().jobs.length, routines.length);
  assert.deepEqual(await backend.invoke("fetch_jobs", { botId: "default" }), backend.snapshot().jobs.filter((item) => item.botId === "default"));

  const allowed = await backend.invoke("allow_profile_fake_ip_range", { profileId: "trailhead", botId: "design" });
  assert.deepEqual(allowed, { changed: true, alreadyConfigured: false });
  assert.equal(backend.snapshot().jobs.some((item) => item.lastError === "monitor_blocked"), false, "the blocked routine is unblocked");
  assert.deepEqual(await backend.invoke("allow_profile_fake_ip_range", { profileId: "trailhead", botId: "design" }), { changed: false, alreadyConfigured: true });
});

test("checkpoints, compaction and model changes act on the open conversation", async () => {
  const backend = create(memoryStorage().storage);
  const routeSearch = sessionId("route-search-on-mobile");
  const list = await backend.invoke("list_session_checkpoints", { botId: "coder", sessionId: routeSearch });
  assert.equal(list.enabled, true);
  assert.equal(list.scope.cwd, "/Projects/trailhead");
  assert.deepEqual(list.checkpoints.map((item) => item.message), ["One. If a route is renamed while the index is w…", "Mobile route search"]);
  const newest = await backend.invoke("fetch_checkpoint_diff", { botId: "coder", sessionId: routeSearch, hash: list.checkpoints[0].hash });
  assert.deepEqual(newest, { diff: "", stat: "", truncated: false, permit: null }, "the newest checkpoint is the present, with nothing to undo");
  const older = await backend.invoke("fetch_checkpoint_diff", { botId: "coder", sessionId: routeSearch, hash: list.checkpoints[1].hash });
  assert.match(older.diff, /src\/search\/offline\.ts/);
  const restore = { profileId: "trailhead", botId: "coder", sessionId: routeSearch, hash: list.checkpoints[1].hash, permit: older.permit, scope: list.scope };
  await assert.rejects(backend.invoke("restore_session_checkpoint", { ...restore, permit: 1 }), /rollback_permit_expired/);
  await assert.rejects(backend.invoke("restore_session_checkpoint", { ...restore, hash: list.checkpoints[0].hash }), /rollback_permit_expired/);
  assert.deepEqual(await backend.invoke("restore_session_checkpoint", restore),
    { status: "success", detail: "", restoredFiles: 2, skippedUserEdits: 0, skippedOversize: 0, failedDeletes: 0, historyRemoved: 2 });
  assert.equal((await backend.invoke("load_remote_session", { botId: "coder", sessionId: routeSearch })).messages.length, 2);
  assert.deepEqual((await backend.invoke("fetch_session_total_diff", { botId: "coder", sessionId: routeSearch })).permit, null);

  const before = await backend.invoke("fetch_context_breakdown", { botId: "coder", sessionId: routeSearch });
  assert.equal(before.used, 56_000, "this conversation is close to its limit, which is why it is the one to compact");
  assert.equal(before.limit, 64_000);
  assert.equal(await backend.invoke("fetch_context_breakdown", { botId: "coder", sessionId: "missing" }), null);
  const notice = await backend.invoke("compact_bot_session", { profileId: "trailhead", botId: "coder", sessionId: routeSearch });
  assert.match(notice, /^Compacted \d+ earlier messages · context now about 10,100 tokens$/);
  assert.equal((await backend.invoke("fetch_context_breakdown", { botId: "coder", sessionId: routeSearch })).used, 10_100);
  assert.deepEqual(await backend.invoke("switch_session_model", { profileId: "trailhead", botId: "coder", sessionId: routeSearch, model: "gpt-5.4-mini", provider: "openai" }),
    { model: "gpt-5.4-mini", provider: "openai" });
  assert.equal((await backend.invoke("load_remote_session", { botId: "coder", sessionId: routeSearch })).model, "gpt-5.4-mini");
  assert.equal((await backend.invoke("switch_session_model", { botId: "coder", sessionId: routeSearch, model: null, provider: null })).model, "gpt-5.4");

  assert.equal((await backend.invoke("load_remote_session", { botId: "coder", sessionId: routeSearch })).messages.length, 1, "two messages were left and compaction dropped the first");
  const fork = await backend.invoke("fork_session", { profileId: "trailhead", sessionId: routeSearch, title: "Branch", botId: "coder" });
  const forked = await backend.invoke("load_remote_session", { botId: "coder", sessionId: fork });
  assert.equal(forked.messages.length, 1, "a fork gets what the conversation still has, not what a compaction dropped");
  assert.equal(forked.model, "gpt-5.4", "and the model the conversation uses at that moment");
  await backend.invoke("save_thread_shards", { threads: [{ id: "th_1", title: "Local", messages: [{ id: "u_1", role: "user", content: "hi", status: "done", createdAt: 1 }] }] });
  assert.deepEqual((await backend.invoke("load_thread_store")).map((thread) => thread.id), ["th_1"]);
  await backend.invoke("delete_thread_shards", { ids: ["th_1", "th_404"] });
  assert.deepEqual(await backend.invoke("load_thread_store"), []);
});

test("native actions are recorded in place of happening", async () => {
  const backend = create(memoryStorage().storage);
  await backend.invoke("export_thread_markdown", { title: "Mobile Route Search!", content: "# Notes\n\nText" });
  await backend.invoke("open_external_url", { url: "https://example.com/route" });
  await backend.invoke("reveal_hermes_home_in_finder");
  await backend.invoke("open_config_in_editor");
  await backend.invoke("reveal_thread_markdown", { path: "/demo/exports/mobile-route-search.md" });
  assert.deepEqual(backend.snapshot().actions.map((action) => action.label),
    ["Exported a Markdown file", "Opened a link in the browser", "Revealed the Hermes home folder", "Opened the config file in an editor"]);
  assert.match(backend.snapshot().actions[0].detail, /^mobile-route-search\.md · 13 characters\. The demo does not write files\.$/);
  assert.equal(await backend.invoke("notify_background_event", { title: "Approval needed", body: "@coder · terminal", urgent: true }), true);
  assert.equal(backend.snapshot().notices.at(-1).title, "Approval needed");
  assert.deepEqual(await backend.invoke("take_pending_deep_links"), []);
  assert.deepEqual(await backend.invoke("list_ssh_config_hosts"), []);
  assert.deepEqual((await backend.invoke("check_app_update")).latestVersion, "1.3.1");
  await assert.rejects(backend.invoke("prepare_ssh_workspace", {}), /no SSH nodes/);
  for (const command of ["resolve_unknown_session_turn", "respond_pending_approval", "respond_pending_clarify", "sync_native_preferences"]) {
    assert.equal(await backend.invoke(command, {}), undefined);
  }
  await assert.rejects(backend.invoke("load_remote_session", { sessionId: "nope" }), /session_not_found/);
});

test("an offline node reports what the real one would and comes back", async () => {
  const backend = create(memoryStorage().storage);
  let returns = 0;
  const wired = create(memoryStorage().storage, { onReturn: () => void returns++ });
  assert.equal((await backend.invoke("check_health")).activeTransport, "gateway");
  backend.push("gateway-down");
  const down = await backend.invoke("check_health");
  assert.deepEqual([down.ok, down.activeTransport, down.error], [false, undefined, "connect ECONNREFUSED dermes-demo.invalid:8642"]);
  assert.deepEqual((await backend.invoke("diagnose_active_node", { profileId: "trailhead" })), { kind: "local_gateway_stopped", command: "hermes gateway" });
  const doctor = await backend.invoke("run_connection_doctor", { profileId: "trailhead" });
  assert.deepEqual([doctor.kind, doctor.recommendedCommand, doctor.steps.map((step) => step.status)],
    ["local_gateway_stopped", "hermes gateway", ["fail", "skipped", "skipped", "skipped"]]);
  await backend.invoke("launch_local_gateway_in_terminal");
  assert.equal((await backend.invoke("check_health")).ok, true);
  assert.equal((await backend.invoke("run_connection_doctor")).steps.every((step) => step.status === "pass"), true);
  assert.equal((await backend.invoke("diagnose_active_node", { profileId: "trailhead" })).kind, "unknown");
  wired.push("gateway-down");
  wired.push("gateway-up");
  assert.equal(returns, 2, "the app is asked to look at the node again after each change");
});

test("control panel signals deliver a routine result, a deep link and a menu action", async () => {
  const backend = create(memoryStorage().storage);
  const events = [];
  const listener = backend.transformCallback((raw) => events.push(raw));
  const id = await backend.invoke("plugin:event|listen", { event: "gateway-changed", target: { kind: "Any" }, handler: listener });
  const count = backend.snapshot().sessions.length;
  const unread = backend.snapshot().inbox.length;
  backend.push("routine-finished");
  assert.equal(backend.snapshot().sessions.length, count + 1);
  assert.equal(backend.snapshot().inbox.length, unread + 1);
  assert.equal(backend.snapshot().inbox.at(-1).unread, true);
  assert.deepEqual(events.map((event) => [event.event, event.payload.cron, event.payload.sessions]), [["gateway-changed", true, true]]);
  // The agent the app last asked about gets the result, so it shows up where the user is looking
  assert.deepEqual([backend.snapshot().inbox.at(-1).botId, backend.snapshot().sessions.at(-1).botId], ["default", "default"]);
  await backend.invoke("fetch_inbox", { botId: "writer" });
  backend.push("routine-finished");
  assert.deepEqual([backend.snapshot().inbox.at(-1).botId, backend.snapshot().sessions.at(-1).title], ["writer", "Draft release notes"]);
  backend.unlisten("gateway-changed", id);
  backend.push("routine-finished");
  assert.equal(events.length, 2, "an unlistened event reaches nobody");
  await backend.invoke("plugin:event|unlisten", { event: "gateway-changed", eventId: id });

  backend.push("deep-link");
  assert.match((await backend.invoke("take_pending_deep_links"))[0], /^dermes:\/\/chat\?space=coder&draft=/);
  assert.deepEqual(await backend.invoke("take_pending_deep_links"), [], "a link is handed over once");
  backend.push("menu-action");
  backend.push("gateway-up");
});

test("state survives a reload, and a reset restores the seed without touching anything else", async () => {
  const { map, storage } = memoryStorage();
  storage.setItem("unrelated", "keep me");
  const backend = create(storage);
  const turn = await start(backend, { botId: "writer", prompt: "Does the copy need a pass?" }).done;
  const added = backend.snapshot().sessions.length - seedState(0).sessions.length;
  assert.equal(added, 1, "a request without a conversation starts one");
  await backend.invoke("save_thread_shards", { threads: [{ id: "th_1", title: "Local", messages: [] }] });
  storage.setItem("hermes_lite_threads_v1", "[{}]");
  const reloaded = create(storage);
  const sessionId = backend.snapshot().sessions.at(-1).id;
  assert.equal(reloaded.snapshot().sessions.length, backend.snapshot().sessions.length, "what was said is still there");
  assert.equal((await reloaded.invoke("load_remote_session", { botId: "writer", sessionId })).messages.length, 2);
  assert.equal(reloaded.snapshot().shards.th_1.title, "Local");
  assert.equal(await reloaded.invoke("get_bot_soul", { botId: "default" }), souls.default);

  await reloaded.reset();
  assert.equal(reloaded.snapshot().sessions.length, seedState(0).sessions.length);
  assert.equal(reloaded.snapshot().shards && Object.keys(reloaded.snapshot().shards).length, 0);
  assert.equal(map.get("unrelated"), "keep me", "keys that are not ours stay");
  assert.deepEqual([...map.keys()].filter(isAppKey), [STATE_KEY], "every key of the app is gone; the demo's own key holds the seed again");
  assert.equal(map.has(SIGNAL_KEY), false);
  assert.equal(create(storage).snapshot().sessions.length, seedState(0).sessions.length, "the seed is back on the next load");

  storage.setItem(STATE_KEY, "{not json");
  assert.equal(create(storage).snapshot().bots.length, bots.length, "unreadable state starts over from the seed");
  storage.setItem(STATE_KEY, JSON.stringify({ version: 0 }));
  assert.equal(create(storage).snapshot().bots.length, bots.length);
  await clearAppStorage(storage, storage);
  assert.equal(map.get("unrelated"), "keep me");
});

test("everything the demo shows is English and made up", async () => {
  const { storage } = memoryStorage();
  const backend = create(storage);
  assert.deepEqual([node.baseUrl, models[0].id], ["http://dermes-demo.invalid:8642", "gpt-5.4"]);
  const shown = [JSON.stringify(seedState(0)).replace(sessionId("nightly-test-run"), ""), JSON.stringify(projectFiles)];
  for (const [botId, prompt] of [
    ["default", "Where do we stand on offline maps?"], ["coder", "For the route card, what is the smallest change?"],
    ["writer", "Review the plan for gaps"], ["design", "Layout of the download button"], ["research", "Accuracy on old phones"],
    ["coder", "Run the tests"], ["coder", "Check three things in parallel"], ["design", "Should it be blue or green?"],
    ["coder", "/code-review @diff"], ["writer", "/release-notes"], ["coder", "/playwright the search box"], ["writer", "/writer Users love maps"],
    ["coder", "/map-preview the pond route"], ["coder", "/new"],
  ]) {
    const turn = start(backend, { botId, prompt });
    await until(() => turn.of("approval_requested").length + turn.of("clarify_requested").length > 0 || turn.events.at(-1)?.end);
    const waiting = turn.messages().at(-1);
    if (waiting.type === "approval_requested") await backend.invoke("respond_approval", { requestId: turn.requestId, approvalId: waiting.approvalId, choice: "deny" });
    if (waiting.type === "clarify_requested") await backend.invoke("respond_clarify", { requestId: turn.requestId, promptId: waiting.promptId, answer: "Both" });
    await turn.done;
    shown.push(turn.text(), JSON.stringify(turn.messages()));
  }
  const text = shown.join("\n");
  assert.equal(/[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/.test(text), false, "no CJK in what the demo shows");
  for (const url of text.match(/https?:\/\/[^\s"'\\<>)`,;]+/g) ?? []) {
    assert.match(new URL(url).hostname, /(\.invalid|\.example)$|^127\.0\.0\.1$|^localhost$|github\.com$/, url);
  }
  assert.equal(/\/Users\/[^/]+\/|sk-[A-Za-z0-9]{16,}|AKIA[A-Z0-9]{16}/.test(text), false, "no real-looking home paths or keys");
  assert.ok(LOG_SIZE >= 20);
});
