/**
 * A stand-in for the Rust backend that runs inside the page. It answers the same IPC
 * commands with fictional data, keeps everything in the browser and never touches the
 * network, the file system or a model.
 *
 * One public method per IPC command; everything else is private. `handledCommands` reads
 * the method names, which is what keeps the command coverage test honest.
 */
import type { ChatThread, CronJobItem, ProfilePublic, StreamEvent, SubagentItem } from "../../src/types.ts";
import type { CustomProvider } from "../../src/lib/providerStudio.ts";
import { artifacts, checkpointDiff, gitDiff, models, nextRun, node, PROFILE_ID, PROJECT_DIR, projectFiles } from "../world.ts";
import type { DemoSession } from "../world.ts";
import { clearAppStorage, loadState, saveState, seedState, type DemoState } from "./store.ts";
import { NATURAL_PACE, playTurn, scenarioOf, topicOf, TurnStopped, type Pace } from "./turns.ts";

export type Args = Record<string, unknown>;

/** What the control panel can make happen, as the native runtime would */
export type Signal = "routine-finished" | "deep-link" | "menu-action" | "gateway-down" | "gateway-up";

export const SIGNALS: readonly { kind: Signal; label: string; hint: string }[] = [
  { kind: "routine-finished", label: "Routine finished", hint: "A scheduled job delivers its result to the inbox" },
  { kind: "deep-link", label: "Deep link", hint: "Another app opens a dermes:// link with a draft" },
  { kind: "menu-action", label: "Menu action", hint: "The native menu opens Settings" },
  { kind: "gateway-down", label: "Node offline", hint: "The connection drops" },
  { kind: "gateway-up", label: "Node back online", hint: "The connection recovers" },
];

/** What a scenario may do with the turn it belongs to; implemented by Turn below */
export interface BackendOptions {
  storage: Storage;
  /** Version of the app being demonstrated, for the update check */
  version: string;
  pace?: Pace;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Milliseconds before a routine started by hand reports back */
  deliveryDelayMs?: number;
  /** The app should look at the node again, as it does when its window regains focus */
  onReturn?: () => void;
}

type ContextPart = "system" | "memory" | "skills" | "history" | "tools";
type Pending = { kind: "approval" | "clarify"; id: string; settle: (value: string) => void };

const sleep: (ms: number) => Promise<void> = ms => new Promise(resolve => setTimeout(resolve, ms));
const text = (value: unknown, fallback = ""): string => (typeof value === "string" ? value : fallback);
const optional = (value: unknown): string | null => (typeof value === "string" && value ? value : null);
const newId = (prefix: string) => prefix + crypto.randomUUID().replace(/-/g, "").slice(0, 12);
const ownerOf = (value: unknown) => text(value, "default") || "default";
const CAPABILITIES = { supportsRuns: true, supportsApprovals: true, supportsSteer: true, supportsSessionsApi: true, supportsJobsApi: true };
/** Method names on the backend that are not commands */
const API = new Set(["constructor", "invoke", "transformCallback", "unregisterCallback", "emit", "unlisten", "push", "reset", "snapshot", "subscribe", "log", "modelOf"]);
/** How many of the latest commands `log()` keeps. Enough to see what a click led to */
export const LOG_SIZE = 40;

const SECRET_FIELD = /^(api_?key|token|secret|password|authorization)$/i;

/** The arguments with any key that was typed in replaced by a marker. The command log is
 *  there to explain what a click led to, and a key is nobody's business */
function withoutSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutSecrets);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value as Args).map(([key, item]) => [
    key, SECRET_FIELD.test(key) && text(item) ? "<entered>" : withoutSecrets(item),
  ]));
}

/** Orders completion hits the way the Rust side does: prefix matches first, then the shortest path */
const order = (a: [boolean, number, string], b: [boolean, number, string]): number =>
  Number(a[0]) - Number(b[0]) || a[1] - b[1] || (a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0);

/** The fictional project as a list of entries: every folder and file, with its kind */
const PROJECT_TREE: [path: string, isDir: boolean][] = (() => {
  const entries = new Map<string, boolean>(Object.keys(projectFiles).map(path => [path, false] as const));
  for (const path of Object.keys(projectFiles)) {
    const parts = path.split("/");
    for (let at = 1; at < parts.length; at++) entries.set(parts.slice(0, at).join("/"), true);
  }
  return [...entries];
})();
// Lookups by lower-case name: the file system a Mac user sees does not care about case either
const PROJECT_DIRS = new Set(PROJECT_TREE.filter(([, isDir]) => isDir).map(([path]) => path.toLowerCase()));
const PROJECT_TEXT: Record<string, string> = Object.fromEntries(
  Object.entries(projectFiles).map(([path, content]) => [path.toLowerCase(), content]));
/** Folder and file names the real backend refuses to read, wherever they are in the path */
const PROTECTED_NAME = /^(?:\.git|\.svn|\.hg|node_modules|target|dist|build|\.next|\.?venv|__pycache__|\.idea|\.vscode|\.ssh|\.gnupg|\.aws|\.kube|\.hermes|id_rsa|id_ed25519|id_dsa|id_ecdsa|authorized_keys|known_hosts|\.netrc|\.npmrc|\.pypirc|\.git-credentials|credentials\.json|\.env(?:\.(?!example$|sample$|template$).+)?)$/i;

/** Why a path cannot be referenced. The Rust side gives the same two answers */
function referenceProblem(path: string): string {
  const invalid = path.length > 1024 || path === "" || path.includes("..") || path.split("/").some(name =>
    !/^[\p{L}\p{N}_.-]+$/u.test(name) || name === "." || PROTECTED_NAME.test(name) || /\.(?:pem|key|p12|pfx|keystore)$/i.test(name));
  return invalid ? "Protected path or invalid format" : "Protected or missing path";
}

const firstLine = (content: string, max = 48): string => {
  const points = Array.from(content.replace(/^#+\s*/, "").split("\n")[0].replace(/[*_`]/g, "").trim());
  return points.length > max ? points.slice(0, max - 1).join("") + "…" : points.join("");
};

/** A channel is how Rust streams events to the page: the page registers a callback and
 * passes its id along with the arguments. Messages carry an index so the page can order them. */
class Channel {
  #index = 0;
  readonly id: number;
  readonly deliver: (raw: unknown) => void;
  constructor(id: number, deliver: (raw: unknown) => void) {
    this.id = id;
    this.deliver = deliver;
  }

  send(message: unknown): void { this.deliver({ index: this.#index++, message }); }
  /** Rust drops the channel when the turn ends, which unregisters the callback */
  end(): void { this.deliver({ index: this.#index, end: true }); }
}

/** One streaming turn. Owns the channel and everything that can interrupt the script */
class Turn {
  readonly runId = "run_" + crypto.randomUUID().replace(/-/g, "").slice(0, 16);
  readonly responseId = "resp_" + crypto.randomUUID().replace(/-/g, "").slice(0, 16);
  readonly steers: string[] = [];
  readonly startedAt: number;
  /** Everything streamed so far */
  text = "";
  cancelled = false;
  pending: Pending | null = null;
  readonly backend: DemoBackend;
  readonly requestId: string;
  readonly botId: string;
  readonly prompt: string;
  readonly channel: Channel;
  #children: SubagentItem[] = [];
  readonly logs = new Map<number, string[]>();
  #wake: (() => void) | null = null;

  constructor(backend: DemoBackend, requestId: string, botId: string, prompt: string, channel: Channel) {
    this.backend = backend;
    this.requestId = requestId;
    this.botId = botId;
    this.prompt = prompt;
    this.channel = channel;
    this.startedAt = backend.now();
  }

  cancel(): void {
    this.cancelled = true;
    this.#wake?.();
    if (this.pending) {
      const settle = this.pending.settle;
      this.pending = null;
      settle("__cancelled__");
    }
  }

  send(event: StreamEvent): void {
    if (event.type === "text_delta") this.text += event.delta;
    this.channel.send(event);
  }

  async pause(ms: number): Promise<void> {
    if (this.cancelled) throw new TurnStopped();
    let wake = () => {};
    try {
      await Promise.race([
        this.backend.sleep(ms),
        new Promise<never>((_, reject) => {
          wake = () => reject(new TurnStopped());
          this.#wake = wake;
        }),
      ]);
    } finally {
      if (this.#wake === wake) this.#wake = null;
    }
    if (this.cancelled) throw new TurnStopped();
  }

  #hold(kind: Pending["kind"], id: string, announce: () => void): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      this.pending = { kind, id, settle: value => (value === "__cancelled__" ? reject(new TurnStopped()) : resolve(value)) };
      announce();
    });
  }

  approve(request: { approvalId: string; toolName: string; commandPreview: string; detail: string }): Promise<string> {
    return this.#hold("approval", request.approvalId, () => this.send({
      type: "approval_requested", runId: this.runId, choices: ["once", "session", "deny"], ...request,
    }));
  }

  clarify(request: { promptId: string; question: string; choices?: string[]; multiSelect?: boolean }): Promise<string> {
    return this.#hold("clarify", request.promptId, () => this.send({ type: "clarify_requested", runId: this.runId, ...request }));
  }

  /** The user answered the card on screen. False when nothing was waiting */
  resolve(kind: Pending["kind"], id: string, value: string): boolean {
    if (this.pending?.kind !== kind || this.pending.id !== id) return false;
    const settle = this.pending.settle;
    this.pending = null;
    settle(value);
    return true;
  }

  child(index: number, patch: Partial<SubagentItem>): void {
    // The first update creates the row; later ones only change what the scenario mentions
    const fresh: SubagentItem = {
      key: `id:#${index + 1}`, subagentId: `#${index + 1}`, title: "", model: this.backend.modelOf(this.botId),
      activeTool: null, status: "queued", summary: null, durationMs: null, depth: 1, verified: true,
      acceptingSteer: false, missedSteer: false,
    };
    const current = this.#children[index];
    // A subagent the user stopped stays stopped. The app ignores a later status anyway.
    const stopped: SubagentItem["status"] = "interrupted";
    const next = current?.status === "interrupted" ? { ...current, ...patch, status: stopped } : { ...(current ?? fresh), ...patch };
    this.#children[index] = next;
    this.send({ type: "subagent_updated", subagent: next });
  }

  statusOf(index: number): SubagentItem["status"] {
    return this.#children[index]?.status ?? "queued";
  }

  log(index: number, line: string): void {
    this.logs.set(index, [...(this.logs.get(index) ?? []), line]);
  }

  /** The subagent a tail, steer or interrupt call refers to, if it belongs to this turn */
  subagent(target: Args): { index: number; child: SubagentItem } | null {
    const index = this.#children.findIndex(child => child.subagentId === text(target.subagentId));
    return index < 0 ? null : { index, child: this.#children[index] };
  }
}

export class DemoBackend {
  state: DemoState;
  readonly version: string;
  readonly pace: Pace;
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
  readonly #storage: Storage;
  readonly #deliveryDelayMs: number;
  readonly #onReturn?: () => void;
  readonly #subscribers = new Set<(state: Readonly<DemoState>) => void>();
  readonly #callbacks = new Map<number, (raw: unknown) => void>();
  readonly #listeners = new Map<number, { event: string; handler: number }>();
  readonly #reviews = new Map<number, Channel>();
  readonly #turns = new Map<string, Turn>();
  #nextId = 1;
  #generation = 3;
  /** The agent whose inbox and routines the app last asked about */
  #watchedBot = "default";
  readonly #log: { cmd: string; args: Args }[] = [];

  constructor(options: BackendOptions) {
    this.#storage = options.storage;
    this.version = options.version;
    this.pace = options.pace ?? NATURAL_PACE;
    this.now = options.now ?? (() => Date.now());
    this.sleep = options.sleep ?? sleep;
    this.#deliveryDelayMs = options.deliveryDelayMs ?? 1500;
    this.#onReturn = options.onReturn;
    this.state = loadState(options.storage, this.now());
  }

  /** Every command this backend answers */
  static handled(): string[] {
    return Object.getOwnPropertyNames(DemoBackend.prototype).filter(name => !API.has(name));
  }

  snapshot(): Readonly<DemoState> { return this.state; }

  /** The latest commands with their arguments, as the page sent them */
  log(): readonly { cmd: string; args: Args }[] { return this.#log; }

  async invoke(cmd: string, args: unknown = {}): Promise<unknown> {
    // Tauri serializes arguments before they reach Rust. Channels become their id string.
    const clean = JSON.parse(JSON.stringify(args ?? {})) as Args;
    this.#log.push({ cmd, args: withoutSecrets(clean) as Args });
    if (this.#log.length > LOG_SIZE) this.#log.shift();
    if (cmd.startsWith("plugin:event|")) return this.#eventPlugin(cmd, clean);
    if (API.has(cmd) || !/^[a-z_]+$/.test(cmd)) throw new Error(`Unsupported in the demo: ${cmd}`);
    const handler = (this as unknown as Record<string, (args: Args) => Promise<unknown> | unknown>)[cmd];
    if (typeof handler !== "function") throw new Error(`Unsupported in the demo: ${cmd}`);
    const result = await handler.call(this, clean);
    return result === undefined ? undefined : JSON.parse(JSON.stringify(result));
  }

  transformCallback(callback: (raw: unknown) => void): number {
    const id = this.#nextId++;
    this.#callbacks.set(id, callback);
    return id;
  }

  unregisterCallback(id: number): void {
    this.#callbacks.delete(id);
  }

  /** Delivers an event the way the Tauri event plugin does */
  emit(event: string, payload: unknown): void {
    for (const listener of [...this.#listeners.values()]) {
      if (listener.event === event) this.#callbacks.get(listener.handler)?.({ event, id: listener, payload });
    }
  }

  /** Signals the event plugin's unlisten helper would send */
  unlisten(event: string, eventId: number): void {
    if (this.#listeners.get(eventId)?.event === event) this.#listeners.delete(eventId);
  }

  #eventPlugin(cmd: string, args: Args): unknown {
    if (cmd === "plugin:event|listen") {
      const id = this.#nextId++;
      this.#listeners.set(id, { event: text(args.event), handler: Number(args.handler) });
      return id;
    }
    if (cmd === "plugin:event|unlisten") this.unlisten(text(args.event), Number(args.eventId));
    return undefined;
  }

  #channel(value: unknown): Channel {
    const marker = "__CHANNEL__:";
    const id = typeof value === "string" && value.startsWith(marker) ? Number(value.slice(marker.length)) : NaN;
    return new Channel(id, raw => this.#callbacks.get(id)?.(raw));
  }

  #save(): void {
    saveState(this.#storage, this.state);
    this.#subscribers.forEach(listener => listener(this.state));
  }

  /** Called whenever stored state changes. Returns the function that stops it */
  subscribe(listener: (state: Readonly<DemoState>) => void): () => void {
    this.#subscribers.add(listener);
    return () => { this.#subscribers.delete(listener); };
  }

  /** Something the native app does outside the web view */
  #action(label: string, detail = ""): void {
    this.state.actions = [...this.state.actions, { label, detail, at: this.now() }].slice(-12);
    this.#save();
  }

  #bot(botId: unknown) {
    const id = ownerOf(botId);
    return this.state.bots.find(bot => bot.id === id) ?? this.state.bots.find(bot => bot.isDefault) ?? this.state.bots[0];
  }

  modelOf(botId: string): string | null {
    return this.#bot(botId).model ?? null;
  }

  #bootstrap() {
    return { activeProfileId: this.state.activeProfileId, profiles: this.state.profiles, configPath: "/demo/dermes/config.toml", systemLocale: "en-US" };
  }

  #health() {
    return this.state.health === "down"
      ? { ok: false, latencyMs: null, activeModel: "hermes-agent", error: `connect ECONNREFUSED ${node.baseUrl.replace("http://", "")}` }
      : { ok: true, activeTransport: "gateway", latencyMs: 4, activeModel: node.model, capabilities: CAPABILITIES };
  }

  #profile(args: Args): string {
    return text(args.profileId, this.state.activeProfileId) || PROFILE_ID;
  }

  #sessions(botId: string, profileId: string): DemoSession[] {
    return this.state.sessions.filter(session => session.botId === botId && !session.hidden &&
      (session.profileId ?? PROFILE_ID) === profileId);
  }

  #findSession(sessionId: unknown, botId?: unknown): DemoSession | undefined {
    const id = text(sessionId);
    return this.state.sessions.find(session => session.id === id && (botId === undefined || session.botId === ownerOf(botId)));
  }

  #addSession(botId: string, title: string, source: string, extra: Partial<DemoSession> = {}): DemoSession {
    const session: DemoSession = { id: newId("s_"), botId, title, source, updatedAtMs: this.now(), model: this.modelOf(botId), messages: [], ...extra };
    this.state.sessions.push(session);
    return session;
  }

  #append(session: DemoSession, role: "user" | "assistant", content: string, at: number): void {
    session.messages.push({ id: newId("msg_"), role, content, createdAtMs: at });
    session.updatedAtMs = at;
  }

  #skills() {
    return this.state.skills;
  }

  // ---- node and connection ----------------------------------------------------------------------------

  get_bootstrap_state() { return this.#bootstrap(); }

  check_health() { return this.#health(); }

  switch_profile(args: Args) {
    const profileId = text(args.profileId);
    if (!this.state.profiles.some(profile => profile.id === profileId)) throw new Error(`unknown_node: ${profileId}`);
    this.state.activeProfileId = profileId;
    this.#save();
    return this.#health();
  }

  sync_native_preferences() { return undefined; }

  run_connection_doctor() {
    const down = this.state.health === "down";
    const status = down ? "skipped" : "pass";
    return {
      kind: down ? "local_gateway_stopped" : "healthy", localCliFound: true, isLocalProfile: true, multiplexMissing: false,
      latencyMs: down ? null : 4, modelCount: down ? null : models.length, engine: down ? null : "hermes-gateway-v1",
      recommendedCommand: down ? "hermes gateway" : null,
      steps: [{ id: "reachability", status: down ? "fail" : "pass" }, { id: "engine", status },
        { id: "auth", status }, { id: "catalog", status }],
    };
  }

  diagnose_active_node() {
    return this.state.health === "down" ? { kind: "local_gateway_stopped", command: "hermes gateway" } : { kind: "unknown" };
  }

  list_ssh_config_hosts() { return []; }

  launch_local_gateway_in_terminal() {
    this.#action("Started the gateway in Terminal");
    this.state.health = "ok";
    this.#save();
    this.#onReturn?.();
    return undefined;
  }

  upsert_profile_config(args: Args) {
    const input = (args.input ?? {}) as Args;
    const id = text(input.id);
    if (!/^[a-zA-Z0-9_-]{1,48}$/.test(id) || !text(input.baseUrl)) throw new Error("invalid_node");
    const existing = this.state.profiles.find(profile => profile.id === id);
    // The demo notes that a key was entered. It never keeps the key.
    const hasApiKey = existing
      ? (input.clearApiKey === true ? false : input.apiKey ? true : existing.hasApiKey)
      : Boolean(input.apiKey);
    const modes = ["auto", "gateway", "api", "runs", "responses"];
    const transportMode = text(input.transport, existing?.transportMode ?? "auto");
    const profile: ProfilePublic = {
      id, name: text(input.name, id), baseUrl: text(input.baseUrl), model: existing?.model ?? "hermes-agent",
      provider: existing?.provider ?? null, transportMode: modes.includes(transportMode) ? transportMode as ProfilePublic["transportMode"] : "auto",
      hasSshTunnel: existing?.hasSshTunnel ?? false, hasApiKey: Boolean(hasApiKey),
    };
    this.state.profiles = existing ? this.state.profiles.map(row => row.id === id ? profile : row) : [...this.state.profiles, profile];
    this.#save();
    return this.#bootstrap();
  }

  delete_profile_config(args: Args) {
    const profileId = text(args.profileId);
    if (profileId === PROFILE_ID || !this.state.profiles.some(profile => profile.id === profileId)) {
      throw new Error("unsafe delete: only nodes added in this demo can be removed");
    }
    this.state.profiles = this.state.profiles.filter(profile => profile.id !== profileId);
    if (this.state.activeProfileId === profileId) this.state.activeProfileId = PROFILE_ID;
    this.#save();
    return this.#bootstrap();
  }

  check_app_update() {
    return { latestVersion: this.version, releaseUrl: "https://github.com/Arismemo/Dermes/releases/tag/v" + this.version, checkedAt: this.now() };
  }

  notify_background_event(args: Args) {
    this.state.notices = [...this.state.notices, {
      title: text(args.title, "Notice"), body: text(args.body), urgent: args.urgent === true, at: this.now(),
    }].slice(-12);
    this.#save();
    return true;
  }

  take_pending_deep_links() {
    const links = this.state.deepLinks;
    this.state.deepLinks = [];
    return links;
  }

  open_external_url(args: Args) {
    this.#action("Opened a link in the browser", text(args.url));
    return undefined;
  }

  open_config_in_editor() {
    this.#action("Opened the config file in an editor", "/demo/dermes/config.toml");
    return undefined;
  }

  reveal_hermes_home_in_finder() {
    this.#action("Revealed the Hermes home folder", "~/.hermes");
    return undefined;
  }

  // ---- agents -----------------------------------------------------------------------------------------

  fetch_bots_workspace(args: Args) {
    if (this.#profile(args) !== PROFILE_ID) {
      return { bots: [this.state.bots.find(bot => bot.isDefault) ?? this.state.bots[0]], multiplexEnabled: false, isLocalGateway: false };
    }
    return { bots: this.state.bots, multiplexEnabled: true, isLocalGateway: true };
  }

  fetch_workspace_catalog(args: Args) {
    const bot = this.#bot(args.botId);
    return {
      runtimeModel: bot.model ?? node.model, runtimeProvider: bot.provider ?? node.provider, models,
      skills: this.#skills().filter(skill => skill.enabled).map(({ name, description, category }) => ({ name, description, category })),
      remoteSessions: [],
    };
  }

  get_bot_soul(args: Args) { return this.state.souls[this.#bot(args.botId).id] ?? ""; }

  create_bot(args: Args) {
    const input = (args.input ?? {}) as Args;
    const id = text(input.id).toLowerCase();
    if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id)) throw new Error("invalid_id");
    if (this.state.bots.some(bot => bot.id === id)) throw new Error(`id_taken: ${id} is already on the team`);
    const bot = {
      id, name: text(input.name, id), description: text(input.description), isDefault: false, hasSoul: true, busy: false,
      model: optional(input.model) ?? node.model, provider: optional(input.provider) ?? node.provider,
      reasoningEffort: optional(input.reasoningEffort),
    };
    this.state.bots.push(bot);
    this.state.souls[id] = text(input.soul);
    this.#addSession(id, "Bot Chat", "api_server");
    this.state.canonical[id] = this.state.sessions[this.state.sessions.length - 1].id;
    this.#save();
    return bot;
  }

  update_bot(args: Args) {
    const input = (args.input ?? {}) as Args;
    const bot = this.state.bots.find(row => row.id === text(input.id));
    if (!bot) throw new Error("unknown_bot");
    Object.assign(bot, {
      name: text(input.name, bot.name), description: text(input.description, bot.description),
      ...(input.model !== undefined ? { model: optional(input.model) } : {}),
      ...(input.provider !== undefined ? { provider: optional(input.provider) } : {}),
      ...(input.reasoningEffort !== undefined ? { reasoningEffort: optional(input.reasoningEffort) } : {}),
    });
    this.state.souls[bot.id] = text(input.soul);
    this.#save();
    return bot;
  }

  delete_bot(args: Args) {
    const id = text(args.botId);
    if (id === "default") throw new Error("cannot_delete_default");
    if (!this.state.bots.some(bot => bot.id === id)) throw new Error("unknown_bot");
    this.state.bots = this.state.bots.filter(bot => bot.id !== id);
    this.state.sessions = this.state.sessions.filter(session => session.botId !== id);
    this.state.jobs = this.state.jobs.filter(job => (job.botId ?? "default") !== id);
    delete this.state.souls[id];
    delete this.state.canonical[id];
    this.#save();
    return undefined;
  }

  enable_multiplex_config() { return false; }

  fetch_agent_memory(args: Args) {
    const botId = this.#bot(args.botId).id;
    const file = this.state.memory[`${botId}:${text(args.kind, "agent")}`];
    return { botId, canEdit: true, file: file ? { ...file } : { revision: "v1", content: "", exists: false } };
  }

  save_agent_memory(args: Args) {
    const botId = this.#bot(args.botId).id;
    const key = `${botId}:${text(args.kind, "agent")}`;
    const current = this.state.memory[key];
    if ((current?.revision ?? "v1") !== text(args.expectedRevision, "v1")) {
      throw new Error("This file changed elsewhere. Reopen it before saving.");
    }
    const next = { revision: "v" + (Number(String(current?.revision ?? "v1").slice(1)) + 1), content: text(args.content), exists: true };
    this.state.memory[key] = next;
    this.#save();
    return { ...next };
  }

  // ---- sessions ---------------------------------------------------------------------------------------

  fetch_sessions_page(args: Args) {
    const botId = ownerOf(args.botId);
    const all = this.#sessions(botId, this.#profile(args)).sort((a, b) => b.updatedAtMs - a.updatedAtMs);
    const offset = Math.max(0, Number(args.offset) || 0);
    const limit = Math.max(1, Number(args.limit) || 50);
    const page = all.slice(offset, offset + limit);
    const canonical = this.state.canonical[botId];
    return {
      status: "ok", hasMore: all.length > offset + page.length, nextOffset: offset + page.length,
      sessions: page.map(session => ({
        id: session.id, source: session.source, title: session.title, messageCount: session.messages.length,
        updatedAtMs: session.updatedAtMs, ...(session.model ? { model: session.model } : {}),
      })),
      ...(offset === 0 && canonical ? { canonicalSessionId: canonical } : {}),
    };
  }

  create_bot_session(args: Args) {
    const session = this.#addSession(ownerOf(args.botId), "New conversation", "api_server", { profileId: this.#profile(args) });
    this.#save();
    return session.id;
  }

  ensure_bot_chat(args: Args) {
    const botId = ownerOf(args.botId);
    const existing = this.state.canonical[botId];
    if (existing && this.#findSession(existing)) return existing;
    const session = this.#addSession(botId, "Bot Chat", "api_server");
    this.state.canonical[botId] = session.id;
    this.#save();
    return session.id;
  }

  load_remote_session(args: Args) {
    const session = this.#findSession(args.sessionId, args.botId);
    if (!session) throw new Error(`session_not_found: ${text(args.sessionId)}`);
    return {
      sessionId: session.id, readOnly: false, model: session.model, provider: this.#bot(session.botId).provider ?? null,
      pausedUnknown: null, approvals: [], clarifies: [],
      messages: session.messages.slice(this.state.compacted[session.id] ?? 0).map(message => ({ ...message })),
    };
  }

  fork_session(args: Args) {
    const source = this.#findSession(args.sessionId);
    if (!source) throw new Error(`session_not_found: ${text(args.sessionId)}`);
    // A fork gets what the conversation still has. Messages a compaction dropped are gone
    const fork = this.#addSession(ownerOf(args.botId), text(args.title, source.title), "api_server", {
      profileId: source.profileId ?? PROFILE_ID, model: source.model,
      messages: source.messages.slice(this.state.compacted[source.id] ?? 0).map(message => ({ ...message })),
    });
    this.#save();
    return fork.id;
  }

  #breakdown(session: DemoSession) {
    const chars = session.messages.reduce((total, message) => total + message.content.length, 0);
    const parts: Record<ContextPart, number> = {
      system: 5200, memory: 700, skills: 1900, history: Math.ceil(chars / 4), tools: Math.round(chars / 4 * 0.3),
      ...session.context,
    };
    const counts = [parts.system, parts.memory, parts.skills, parts.history, parts.tools];
    return { counts, used: counts.reduce((total, value) => total + value, 0), measured: true, limit: 64_000 };
  }

  fetch_context_breakdown(args: Args) {
    const session = this.#findSession(args.sessionId, args.botId);
    return session ? this.#breakdown(session) : null;
  }

  compact_bot_session(args: Args) {
    const session = this.#findSession(args.sessionId, args.botId);
    if (!session) throw new Error(`session_not_found: ${text(args.sessionId)}`);
    const keepFrom = Math.max(this.state.compacted[session.id] ?? 0, Math.floor(session.messages.length * 0.6));
    this.state.compacted[session.id] = keepFrom;
    // Compaction replaces the dropped turns with a short summary
    session.context = { history: 1400, tools: 900 };
    this.#save();
    return `Compacted ${keepFrom} earlier messages · context now about ${(this.#breakdown(session).used ?? 0).toLocaleString("en-US")} tokens`;
  }

  switch_session_model(args: Args) {
    const session = this.#findSession(args.sessionId, args.botId);
    if (!session) throw new Error(`session_not_found: ${text(args.sessionId)}`);
    const bot = this.#bot(args.botId);
    const model = optional(args.model) ?? bot.model ?? node.model;
    session.model = model;
    this.#save();
    return { model, provider: optional(args.provider) ?? bot.provider ?? null };
  }

  // ---- streaming turns --------------------------------------------------------------------------------

  async send_message(args: Args) {
    const payload = (args.payload ?? {}) as Args;
    const turn = new Turn(this, text(payload.requestId, newId("req_")), ownerOf(payload.botId),
      text(payload.prompt), this.#channel(args.onEvent));
    this.#turns.set(turn.requestId, turn);
    const roundtable = text(payload.sessionKey).startsWith("group-");
    let session = this.#findSession(payload.sessionId, turn.botId);
    try {
      await turn.pause(this.pace.step / 2);
      const reset = scenarioOf(turn.prompt, []).kind === "reset";
      session ??= this.#addSession(turn.botId, reset ? "New conversation" : topicOf(turn.prompt), "api_server",
        roundtable ? { hidden: true, source: "bot_room", profileId: this.#profile(args) } : { profileId: this.#profile(args) });
      turn.send({ type: "started", responseId: turn.responseId, runId: turn.runId, sessionId: session.id, supportsSteer: true });
      if (reset) this.state.compacted[session.id] = session.messages.length;
      const answer = await playTurn(turn, this.pace, this.#skills().map(skill => skill.name));
      this.#commit(turn, session, answer, text(payload.workspaceContext));
      const input = this.#breakdown(session).used ?? 0;
      turn.send({ type: "session_usage", inputTokens: input, outputTokens: Math.ceil(Array.from(answer).length / 4), totalTokens: input });
      turn.send({ type: "completed", responseId: turn.responseId, runId: turn.runId, sessionId: session.id, incomplete: false });
    } catch (error) {
      // A stopped turn keeps what was said so far. Anything else is a bug in the demo.
      if (!(error instanceof TurnStopped)) throw error;
      if (turn.text && session) this.#commit(turn, session, turn.text, text(payload.workspaceContext));
    } finally {
      turn.channel.end();
      this.#turns.delete(turn.requestId);
      this.#save();
    }
    return undefined;
  }

  /** Stores a finished turn the way the node would: the full input, then the answer */
  #commit(turn: Turn, session: DemoSession, answer: string, context: string): void {
    this.#append(session, "user", context ? `${turn.prompt}\n\n${context}` : turn.prompt, turn.startedAt);
    this.#append(session, "assistant", answer, this.now());
    // The conversation is as old as its last request. A later time here would make the app
    // offer to sync changes that this very turn made.
    session.updatedAtMs = turn.startedAt;
    delete this.state.compacted[session.id];
  }

  cancel_stream(args: Args) {
    this.#turns.get(text(args.requestId))?.cancel();
    return undefined;
  }

  steer_stream(args: Args) {
    const turn = this.#turns.get(text(args.requestId));
    if (!turn || turn.cancelled) throw { status: 409, code: "run_not_accepting_steer", message: "This run is not taking notes" };
    turn.steers.push(text(args.text).trim());
    return undefined;
  }

  respond_approval(args: Args) {
    return { alreadyResolved: !this.#turns.get(text(args.requestId))?.resolve("approval", text(args.approvalId), text(args.choice)) };
  }

  respond_clarify(args: Args) {
    return { alreadyResolved: !this.#turns.get(text(args.requestId))?.resolve("clarify", text(args.promptId), text(args.answer)) };
  }

  // Recovery only applies to turns interrupted by a restart, which the demo never has
  resolve_unknown_session_turn() { return undefined; }
  respond_pending_approval() { return undefined; }
  respond_pending_clarify() { return undefined; }

  #subagentTurn(args: Args): { turn: Turn; index: number; child: SubagentItem } | null {
    const target = (args.target ?? {}) as Args;
    const turn = this.#turns.get(text(target.requestId));
    const found = turn?.subagent(target);
    return turn && found ? { turn, index: found.index, child: found.child } : null;
  }

  tail_subagent(args: Args) {
    const found = this.#subagentTurn(args);
    if (!found) return { available: false, truncated: false, text: "" };
    const lines = found.turn.logs.get(found.index) ?? [];
    return { available: true, truncated: false, text: lines.join("\n") + (found.child.status === "running" ? "\n› still running\n" : "\n") };
  }

  steer_subagent(args: Args) {
    const found = this.#subagentTurn(args);
    if (!found || found.child.status !== "running") return "missed";
    if (!found.child.acceptingSteer) return "rejected";
    found.turn.log(found.index, `› note from you: ${text(args.text)}`);
    found.turn.child(found.index, { missedSteer: false });
    return "queued";
  }

  interrupt_subagent(args: Args) {
    const found = this.#subagentTurn(args);
    if (!found) return "not_found";
    if (found.child.status === "running") found.turn.child(found.index, { status: "interrupted", acceptingSteer: false, activeTool: null });
    return "requested";
  }

  // ---- checkpoints ------------------------------------------------------------------------------------

  #checkpoints(session: DemoSession) {
    const answers = session.messages.flatMap((message, index) => message.role === "assistant" ? [{ message, index }] : []);
    return answers.slice(-3).reverse().map(({ message, index }) => ({
      hash: (session.id.slice(0, 12) + String(index).padStart(2, "0")).padEnd(40, "f"),
      label: firstLine(message.content) || "Answer", index, at: message.createdAtMs,
    }));
  }

  list_session_checkpoints(args: Args) {
    const session = this.#findSession(args.sessionId, args.botId);
    const reviewId = this.#nextId++;
    if (args.onDisconnect) this.#reviews.set(reviewId, this.#channel(args.onDisconnect));
    const list = session ? this.#checkpoints(session) : [];
    return {
      enabled: true, scope: { sessionId: text(args.sessionId), reviewId, revision: 1, generation: this.#generation, cwd: PROJECT_DIR },
      checkpoints: list.map(item => ({ hash: item.hash, message: item.label, timestamp: new Date(item.at).toISOString() })),
    };
  }

  fetch_checkpoint_diff(args: Args) {
    const session = this.#findSession(args.sessionId, args.botId);
    const list = session ? this.#checkpoints(session) : [];
    const at = list.findIndex(item => item.hash === text(args.hash));
    if (at < 0) throw new Error("checkpoint_not_found");
    // The newest checkpoint is the present state, so there is nothing to restore from it
    return at === 0 ? { diff: "", stat: "", truncated: false, permit: null }
      : { diff: checkpointDiff, stat: "src/search/offline.ts | 5 +++", truncated: false, permit: 4710 + at };
  }

  fetch_session_total_diff() {
    return { diff: gitDiff, stat: "src/search/index.ts      | 7 ++++---\ntests/search/index.test.ts | 4 +++", truncated: false, permit: null };
  }

  restore_session_checkpoint(args: Args) {
    const scope = (args.scope ?? {}) as Args;
    const session = this.#findSession(scope.sessionId ?? args.sessionId, args.botId);
    const list = session ? this.#checkpoints(session) : [];
    const at = list.findIndex(item => item.hash === text(args.hash));
    if (!session || at < 1 || Number(args.permit) !== 4710 + at || !scope.reviewId) throw new Error("rollback_permit_expired");
    const review = this.#reviews.get(Number(scope.reviewId));
    review?.end();
    this.#reviews.delete(Number(scope.reviewId));
    const removed = session.messages.length - list[at].index - 1;
    session.messages = session.messages.slice(0, list[at].index + 1);
    delete this.state.compacted[session.id];
    this.#save();
    return { status: "success", detail: "", restoredFiles: 2, skippedUserEdits: 0, skippedOversize: 0, failedDeletes: 0, historyRemoved: removed };
  }

  dismiss_checkpoint_review(args: Args) {
    const reviewId = Number((args.scope as Args | undefined)?.reviewId);
    this.#reviews.get(reviewId)?.end();
    this.#reviews.delete(reviewId);
    return undefined;
  }

  // ---- workspace --------------------------------------------------------------------------------------

  complete_workspace_path(args: Args) {
    const root = text(args.workingDir).replace(/\/+$/, "").toLowerCase();
    const project = PROJECT_DIR.toLowerCase();
    // Only the fictional project and the folders inside it exist
    if (root !== project && !root.startsWith(project + "/")) return [];
    const base = root === project ? "" : root.slice(project.length + 1) + "/";
    const query = text(args.query).toLowerCase();
    // A query with a slash is completed inside the folder it names
    const from = query.includes("/") ? query.slice(0, query.lastIndexOf("/")) : "";
    // The same rule as the real completion: every entry whose path contains the query, the
    // ones that start with it first, then the shortest, eight at the most
    const hits: { key: [boolean, number, string]; path: string; isDir: boolean }[] = [];
    for (const [path, isDir] of PROJECT_TREE) {
      const low = path.toLowerCase();
      if (!low.startsWith(base)) continue;
      const relative = low.slice(base.length);
      if ((from && !relative.startsWith(from + "/")) || !relative.includes(query)) continue;
      const key: [boolean, number, string] = [!relative.startsWith(query), relative.length, relative];
      if (hits.length === 8 && order(hits[7].key, key) <= 0) continue;
      const at = hits.findIndex(hit => order(hit.key, key) > 0);
      hits.splice(at < 0 ? hits.length : at, 0, { key, path: path.slice(base.length), isDir });
      if (hits.length > 8) hits.pop();
    }
    return hits.map(hit => ({ relativePath: hit.path + (hit.isDir ? "/" : ""), isDir: hit.isDir }));
  }

  expand_local_context_refs(args: Args) {
    const blocks: string[] = [];
    const labels: string[] = [];
    const skipped: string[] = [];
    if (args.includeGitDiff === true) {
      blocks.push(`<context_git_diff>\n${gitDiff}\n</context_git_diff>`);
      labels.push("diff");
    }
    const requested = (Array.isArray(args.filePaths) ? args.filePaths : []).map(String);
    if (requested.length > 32) skipped.push("At most 32 paths are read in one turn");
    // The same output as the Rust side: a folder lists its entries, a file gives its text
    const seen = new Set<string>();
    for (const label of requested.slice(0, 32)) {
      const relative = label.replace(/\/+$/, "");
      const low = relative.toLowerCase();
      if (seen.has(low)) continue;
      seen.add(low);
      if (PROJECT_DIRS.has(low)) {
        const entries = this.complete_workspace_path({ workingDir: PROJECT_DIR, query: relative + "/" }).map(row => row.relativePath);
        blocks.push(`<context_folder path="${relative}/">\n${entries.join("\n")}\n</context_folder>`);
        labels.push(label);
      } else if (PROJECT_TEXT[low] !== undefined) {
        blocks.push(`<context_file path="${relative}">\n${PROJECT_TEXT[low]}\n</context_file>`);
        labels.push(label);
      } else skipped.push(referenceProblem(relative));
    }
    if (!labels.length) return { appendedMarkdown: "", resolvedLabels: [], skippedNotices: skipped };
    return {
      appendedMarkdown: `<context_ref dermes="${labels.join(" ")}">\n${blocks.join("\n\n")}\n</context_ref>`,
      resolvedLabels: labels, skippedNotices: skipped,
    };
  }

  prepare_ssh_workspace() {
    throw new Error("not_available_in_demo: the demo has no SSH nodes");
  }

  probe_local_artifacts(args: Args) {
    const candidates = Array.isArray(args.candidates) ? args.candidates.map(String) : [];
    return candidates.filter(path => artifacts.includes(path)).map(path => ({
      path, fileName: path.split("/").pop() ?? path, sizeBytes: 1200 + path.length * 37,
    }));
  }

  preview_local_artifact(args: Args) {
    this.#action(args.revealInFinder === true ? "Revealed a file in Finder" : "Previewed a file", text(args.path));
    return undefined;
  }

  export_thread_markdown(args: Args) {
    const slug = text(args.title, "conversation").toLowerCase().replace(/[^a-z0-9.-]+/g, "-").replace(/^-+|-+$/g, "") || "conversation";
    this.#action("Exported a Markdown file",
      `${slug}.md · ${text(args.content).length.toLocaleString("en-US")} characters. The demo does not write files.`);
    return `/demo/exports/${slug}.md`;
  }

  reveal_thread_markdown() { return undefined; }

  // ---- routines ---------------------------------------------------------------------------------------

  fetch_jobs(args: Args) {
    const owner = this.#watched(args.botId);
    return this.state.jobs.filter(job => (job.botId ?? "default") === owner);
  }

  create_cron_job(args: Args) {
    const owner = ownerOf(args.botId);
    const prompt = text(args.prompt).trim();
    const schedule = text(args.schedule).trim();
    if (!prompt || !schedule) throw new Error("invalid_job");
    this.state.jobs.push({
      id: `job-${Math.max(0, ...this.state.jobs.map(job => Number(job.id.replace(/\D/g, "")) || 0)) + 1}`,
      botId: owner, name: `[bot:${owner}] ${Array.from(prompt).slice(0, 28).join("")}`, schedule, prompt,
      paused: false, state: "active", enabled: true, deliver: optional(args.deliver), timezone: "UTC",
      lastRunAt: null, lastStatus: null, nextRunAt: nextRun(schedule, new Date(this.now())),
    });
    this.#save();
    return undefined;
  }

  control_cron_job(args: Args) {
    const action = text(args.action);
    const job = this.state.jobs.find(row => row.id === text(args.jobId) && (row.botId ?? "default") === ownerOf(args.botId));
    if (!job || !["run", "pause", "resume", "delete"].includes(action)) throw new Error("unknown");
    if (action === "delete") this.state.jobs = this.state.jobs.filter(row => row !== job);
    if (action === "pause") Object.assign(job, { paused: true, enabled: false, state: "paused", nextRunAt: null });
    if (action === "resume") {
      Object.assign(job, { paused: false, enabled: true, state: "active", nextRunAt: nextRun(job.schedule, new Date(this.now())) });
    }
    this.#save();
    // The node accepts the run first and reports the result a moment later
    if (action === "run") setTimeout(() => this.#deliver(job), this.#deliveryDelayMs);
    return action === "run" ? "accepted" : undefined;
  }

  #watched(botId: unknown): string {
    this.#watchedBot = ownerOf(botId);
    return this.#watchedBot;
  }

  /** A routine finishes: its report becomes a conversation and lands unread in the inbox */
  #deliver(job: CronJobItem, at = this.now()): DemoSession | null {
    if (!this.state.jobs.includes(job)) return null;
    const owner = job.botId ?? "default";
    const name = job.name.replace(/^\[bot:[a-z0-9_-]+\]\s*/i, "");
    const session = this.#addSession(owner, name, "cron");
    this.#append(session, "assistant", [
      `## ${name}`, "", `Ran at ${new Date(at).toISOString().replace("T", " ").slice(0, 16)} UTC.`, "",
      `- ${job.prompt}`, "- Finished without errors. Nothing needs a decision.",
    ].join("\n"), at);
    job.lastRunAt = new Date(at).toISOString();
    job.lastStatus = "ok";
    job.lastError = null;
    job.nextRunAt = nextRun(job.schedule, new Date(at));
    this.state.inbox.push({ sessionId: session.id, executionId: newId("run_"), jobId: job.id,
      deliveredAt: Math.floor(at / 1000), unread: true, running: false, botId: owner });
    this.#save();
    this.emit("gateway-changed", { profileId: this.state.activeProfileId, botId: owner, generation: ++this.#generation, cron: true, sessions: true });
    return session;
  }

  fetch_inbox(args: Args) {
    const owner = this.#watched(args.botId);
    return this.state.inbox.filter(item => item.botId === owner).map(({ botId: _botId, ...item }) => item);
  }

  read_inbox(args: Args) {
    let read = false;
    for (const item of this.state.inbox) {
      if (item.sessionId === text(args.sessionId) && item.unread) { item.unread = false; read = true; }
    }
    this.#save();
    return read;
  }

  can_configure_profile_proxy() { return true; }

  allow_profile_fake_ip_range() {
    const already = this.state.proxyConfigured;
    this.state.proxyConfigured = true;
    for (const job of this.state.jobs) if (job.lastError === "monitor_blocked") job.lastError = null;
    this.#save();
    return { changed: !already, alreadyConfigured: already };
  }

  // ---- skills -----------------------------------------------------------------------------------------

  fetch_skills_workspace(args: Args) {
    const scope = (args.scope ?? {}) as Args;
    return {
      botId: ownerOf(scope.botId), skills: this.#skills(), canToggle: true, canCliInstall: false, canEditFiles: true,
      canRevealInFinder: false, bundledOptedOut: this.state.bundledOptedOut,
    };
  }

  #skillFile(args: Args) {
    const name = text(args.relativePath).split("/").slice(-2, -1)[0] ?? "";
    const skill = this.#skills().find(row => row.name === name);
    if (!skill) throw new Error(`skill_not_found: ${text(args.relativePath)}`);
    return skill;
  }

  read_skill_markdown(args: Args) {
    const skill = this.#skillFile(args);
    return this.state.skillDocs[skill.name] ?? `# ${skill.name}\n\n${skill.description}\n`;
  }

  save_skill_markdown(args: Args) {
    const input = (args.input ?? {}) as Args;
    const content = text(input.content);
    const name = text(input.name);
    const previous = this.#skills().find(skill => skill.name === name);
    if (previous && (this.state.skillDocs[previous.name] ?? "") !== text(input.original)) {
      throw new Error("This skill changed elsewhere. Reopen it before saving.");
    }
    const description = /^description:\s*(.+)$/m.exec(content)?.[1] ?? firstLine(content.split("\n").find(line => line.trim() && !line.startsWith("#")) ?? name, 80);
    const skill = {
      name, description, category: text(input.category, "development"), tags: [], revision: String(Number(previous?.revision ?? 0) + 1),
      enabled: previous?.enabled ?? true, sourceKind: previous?.sourceKind ?? ("custom" as const),
      relativePath: `${text(input.category, "development")}/${name}/SKILL.md`,
    };
    this.state.skills = previous ? this.#skills().map(row => row.name === name ? skill : row) : [...this.#skills(), skill];
    this.state.skillDocs[name] = content;
    this.#save();
    return {};
  }

  toggle_skill_enabled(args: Args) {
    const skill = this.#skills().find(row => row.name === text(args.skillName));
    if (!skill) throw new Error("skill_not_found");
    skill.enabled = args.enabled === true;
    this.#save();
    return {};
  }

  install_external_skill(args: Args) {
    if (args.confirmed !== true) throw new Error("no user confirmation");
    const name = text(args.identifier).split("/").pop() ?? "";
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(name)) throw new Error("invalid identifier");
    if (this.#skills().some(skill => skill.name === name)) return { warning: `${name} is already installed` };
    this.state.skills.push({
      name, description: `Installed from ${text(args.identifier)}`, category: "development", tags: [], revision: "1",
      enabled: true, sourceKind: "external", readOnly: true,
    });
    this.#save();
    return {};
  }

  delete_custom_skill(args: Args) {
    if (args.confirmed !== true) throw new Error("no user confirmation");
    this.state.skills = this.#skills().filter(skill => skill.name !== text(args.skillName));
    this.#save();
    return {};
  }

  set_bot_bundled_opt_out(args: Args) {
    this.state.bundledOptedOut = args.optOut === true;
    this.#save();
    return {};
  }

  reveal_skill_in_finder(args: Args) {
    this.#action("Revealed a skill file", text(args.relativePath));
    return undefined;
  }

  probe_cwd_skills(args: Args) {
    // The fictional project ships no skills of its own, so there is nothing to ask trust for
    const workingDir = text((args.scope as Args | undefined)?.workingDir);
    return { workingDir, root: workingDir, skillNames: [], needsTrust: false };
  }

  trust_cwd_skills() { return {}; }

  // ---- providers --------------------------------------------------------------------------------------

  fetch_providers_workspace(args: Args) {
    const { route, activeProvider, activeModel, builtins, custom, client } = this.state.providers;
    return {
      capability: "local", botId: ownerOf(args.botId), route, activeProvider, activeModel,
      builtins: builtins.map(row => ({ ...row })), customProviders: custom.map(row => ({ ...row, models: row.models.map(model => ({ ...model })) })),
      clientCustomModels: client.map(model => ({ ...model })),
    };
  }

  update_provider(args: Args) {
    const edit = (args.edit ?? {}) as Args;
    const providers = this.state.providers;
    const action = text(edit.action);
    if (action === "set_builtin_key") {
      const row = providers.builtins.find(item => item.id === text(edit.id));
      if (!row) throw new Error("unknown provider");
      row.hasKey = Boolean(text(edit.apiKey));
    } else if (action === "upsert_custom") {
      const at = providers.custom.findIndex(row => row.id === text(edit.id));
      const next: CustomProvider = {
        id: text(edit.id), name: text(edit.name, text(edit.id)), keyEnv: "",
        // Editing keeps the stored key unless a new one is typed. The key itself is never kept.
        hasKey: Boolean(text(edit.apiKey)) || (edit.editing === true && (providers.custom[at]?.hasKey ?? false)),
        apiMode: text(edit.apiMode, "chat_completions") as CustomProvider["apiMode"], baseUrl: text(edit.baseUrl),
        discoverModels: edit.discoverModels === true,
        defaultModel: optional(edit.defaultModel) ?? undefined,
        models: (Array.isArray(edit.models) ? edit.models : []).map(model => ({ id: text((model as Args).id) })),
      };
      if (at >= 0) providers.custom[at] = next;
      else providers.custom.push(next);
      if (edit.setDefault === true) {
        providers.activeProvider = next.id;
        providers.activeModel = next.defaultModel ?? next.models[0]?.id ?? null;
      }
    } else if (action === "delete_custom") {
      providers.custom = providers.custom.filter(row => row.id !== text(edit.id));
      if (providers.activeProvider === text(edit.id)) { providers.activeProvider = "openai"; providers.activeModel = node.model; }
    } else throw new Error("invalid");
    this.#save();
    return undefined;
  }

  upsert_client_custom_models(args: Args) {
    this.state.providers.client = (Array.isArray(args.models) ? args.models : []).map(model => ({ id: text((model as Args).id) }));
    this.#save();
    return undefined;
  }

  probe_provider_endpoint(args: Args) {
    // No request leaves the page. A few well-known hosts answer with a fixed model list.
    const edit = (args.edit ?? {}) as Args;
    const host = /^https?:\/\/([^/:]+)/.exec(text(edit.baseUrl))?.[1] ?? "";
    const known: Record<string, string[]> = {
      "gateway.trailhead.example": ["gpt-5.4", "gpt-5.4-mini"],
      "api.openai.com": ["gpt-5.4", "gpt-5.4-mini", "gpt-5.3-codex"],
      "api.anthropic.com": ["claude-opus-4-6", "claude-sonnet-4-6"],
      "127.0.0.1": ["llama-3.3-70b", "qwen-3-32b"],
    };
    return { latencyMs: 24 + host.length * 3, models: (known[host] ?? []).map(id => ({ id, supportsReasoning: true })) };
  }

  // ---- conversation store -----------------------------------------------------------------------------

  load_thread_store() { return Object.values(this.state.shards); }

  save_thread_shards(args: Args) {
    for (const thread of (Array.isArray(args.threads) ? args.threads : []) as ChatThread[]) {
      if (thread && typeof thread.id === "string") this.state.shards[thread.id] = thread;
    }
    this.#save();
    return undefined;
  }

  import_legacy_threads(args: Args) { return this.save_thread_shards(args); }

  delete_thread_shards(args: Args) {
    for (const id of (Array.isArray(args.ids) ? args.ids : []).map(String)) delete this.state.shards[id];
    this.#save();
    return undefined;
  }

  // ---- control panel ----------------------------------------------------------------------------------

  /** Runs a signal, as the control panel in another tab triggers it */
  push(kind: Signal): void {
    const state = this.state;
    if (kind === "routine-finished") {
      // The agent the app is looking at gets the result, so the inbox and the notice are in view
      const running = state.jobs.filter(row => !row.paused);
      const own = running.filter(row => (row.botId ?? "default") === this.#watchedBot);
      const job = own.find(row => row.lastRunAt) ?? own[0] ?? running[0];
      if (job) this.#deliver(job);
    } else if (kind === "deep-link") {
      state.deepLinks.push("dermes://chat?space=coder&draft=Explain%20how%20the%20offline%20cache%20expires");
      this.#save();
      this.emit("dermes://deep-link", null);
    } else if (kind === "menu-action") {
      this.emit("dermes://menu-action", { kind: "settings", key: null, shift: false });
    } else if (kind === "gateway-down" || kind === "gateway-up") {
      state.health = kind === "gateway-down" ? "down" : "ok";
      this.#save();
      this.#onReturn?.();
    }
  }

  /** Restores the seed data and removes everything the app stored on this origin */
  async reset(): Promise<void> {
    await clearAppStorage(this.#storage, this.#storage, typeof indexedDB === "undefined" ? undefined : () => indexedDB.databases());
    this.state = seedState(this.now());
    this.#turns.forEach(turn => turn.cancel());
    this.#turns.clear();
    this.#save();
  }
}
