[English](README.md) · [简体中文](README.zh-CN.md)

# Dermes

[![CI](https://github.com/Arismemo/Dermes/actions/workflows/ci.yml/badge.svg?style=flat-square)](https://github.com/Arismemo/Dermes/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/Arismemo/Dermes?style=flat-square)](https://github.com/Arismemo/Dermes/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg?style=flat-square)](LICENSE)
[![Platform: macOS](https://img.shields.io/badge/Platform-macOS-lightgrey?style=flat-square)](https://github.com/Arismemo/Dermes/releases/latest)
[![Tauri: v2](https://img.shields.io/badge/Tauri-v2-24C8DB?logo=tauri&logoColor=white&style=flat-square)](https://v2.tauri.app/)

Dermes is a lightweight, native macOS desktop client for [Hermes Agent](https://github.com/NousResearch/hermes-agent), built with Tauri 2. It follows a progressive-minimalist design: a new window holds nothing but a title and an input box, and everything else appears only when it is needed.

> [!NOTE]
> The interface text is in Chinese only. Release builds are ad-hoc signed and not notarized, so macOS asks for confirmation on first launch (see [Install](#install)).

## Screenshots

The screenshots were taken against a mock API server; all content in them is synthetic.

**Day 0.** A new window is a title and an input box.

<img src="assets/screenshots/day-0.png" alt="Dermes on first launch: a dark window with only a centered title and an input box" width="720">

| Inline approval | Execution trace |
| --- | --- |
| <img src="assets/screenshots/inline-approval.png" alt="An approval card under a running answer, asking to allow a terminal command, with buttons to allow once, allow for this session, or deny"> | <img src="assets/screenshots/execution-trace.png" alt="An expanded execution trace listing two tool calls and token usage, followed by the answer and a code block"> |

**Scheduled jobs in an earlier version.** Use the Routines tab in the inspector today.

<img src="assets/screenshots/cron-jobs.png" alt="The cron jobs panel listing one scheduled job with actions to run, pause, and delete">

## Features

- **Workspace references.** Bind a folder with `/cwd`, then use `@src/`, `@src/App.tsx` or `@diff` to include a bounded listing, file or tracked changes against HEAD. Local API and local or SSH Gateway support this on eligible workspaces. Remote HTTP has no file access. For detected safe-mode, config-bypass and Kanban sessions, remove workspace references or use a regular session. Dermes keeps the draft and attachments. Review source for embedded secrets before sending.
- **Context and archives.** Click the token row in an expanded trace or search `⌘K` for context or export. Gateway categories are estimates. Local estimates cover visible messages and tools, with the latest input usage shown separately. Markdown archives include visible exchanges, references and a folded trace. Raw tool payloads, attachments, child logs and approvals stay out. Review the resulting text for secrets before sharing.

- **One window, three stages.** Stage 0 is a centered input box and nothing else. Stage 1 begins with the first message: the input docks to the bottom, tool activity runs as a single live line, and once there is a conversation or another bot the sidebar entry appears (hover the left edge to peek, press `⌘B` to pin). Stage 2 keeps the rest out of sight until it is asked for: the command palette (`⌘K` or `/`) holds sessions, nodes, model, working directory, fork, and scheduled jobs, and the title bar shows a node switcher only with two or more profiles.
- **Two engines in v0.6.0.** Use the native Gateway locally or over SSH, or connect to an HTTP API server. Check the active engine at the bottom of `⌘K`.
- **Inline approvals.** When Hermes wants to run a protected operation, an approval card slides in under the running answer, naming the tool and the command. Allow once, allow for this session, or deny, with the mouse or with `Y`, `S`, `N`.
- **Steer and real stop.** While a task runs, the input box stays available: text you enter is sent as a steer message and injected at the next tool boundary. `Esc` asks the server to stop the run instead of only closing the stream.
- **Readable execution traces.** Reasoning summaries, tool calls with expandable input and output, steer counts, and token usage live in a three-level trace: one line by default, the step list on click, raw details on a second click.
- **Delegated tasks.** In a Gateway execution trace, expand a running child to see its latest 30 log lines. Use its own **插话** or **中止** button to steer or interrupt that child. A queued instruction can miss the final tool boundary. HTTP shows the available `delegate_task` input and result only.
- **Attachments without buttons.** Paste a screenshot (`⌘V`) or drop images and text or code files onto the window. Thumbnails and file chips appear only while something is attached. Images go in as image data (up to 8 MB, downscaled when large) and text files up to 200 KB are inlined as context. Files that look like credentials (`.env`, `*.pem`, `*.key`) are skipped.
- **Skills, working directory, and model per conversation.** `@` opens a completion list of the skills installed on the server. `/cwd <path>` binds the conversation to a working directory and `/model` overrides the model for that conversation only; each shows as a chip under the input that clears with one click.
- **Spaces and conversations.** Press `⌘B` or hover the left edge. A single agent gets one conversation list. Adding a second agent or starting a roundtable reveals the identity rail. Each space remembers your last conversation or new draft for the current node. The default space keeps the title bar clear.
- **Bot Chat.** A named agent first opens its permanent Bot Chat. Click + or press `⌘N` for a separate conversation in the same space. Use `⌘⇧N` for the default agent. In a roundtable, `⌘N` opens the participant picker.
- **Agent inspector.** Use `⌘I` or the conversation list settings to manage identity and compute, skills, memory, and routines. On a direct local connection, `/bots` and `/soul` open identity settings for local profile creation, editing, and deletion. The default agent keeps explicit overrides under `ui_meta.dermes` in its profile YAML so other agents retain the node defaults.
- **Memory.** Open `/memory` to inspect the selected local agent’s `memories/MEMORY.md` or `USER.md`. Save checks for concurrent changes. Start a new session for the current snapshot. Remote Hermes 1.1.1 Gateway and HTTP do not expose a complete, identity-scoped snapshot.
- **`@` a bot.** With two or more bots, `@` lists the other bots above the skills, so a bot can be called into any conversation.
- **Roundtable.** `/group` picks 2 to 4 bots to discuss one question. They speak one after another, for at most 2 rounds and 6 speeches in total. A bot with nothing to add answers `[PASS]` and leaves no bubble; a bot that mentions another bot with `@id` sends it back in the next round. `Esc` stops the whole discussion. On a node with one bot, `/group` opens the bots panel instead.
- **Sessions across platforms.** The sidebar merges local conversations with sessions started elsewhere (CLI, Telegram, Slack, cron) and tags each with its source. Opening one loads its history, and Fork on an answer branches the conversation from that point.
- **Routines.** `/jobs` and `/cron` open the selected identity’s task list. Switch to the global view to inspect all available stores. Creation uses the selected store and a `[bot:<id>]` prefix. Gateway supports listing, scheduling, pausing, resuming and deletion. Run now requires the HTTP jobs API.
- **Multiple nodes and SSH tunnels.** Profiles live in one TOML file, and a profile can open an SSH port forward before connecting. The node switcher appears only with two or more profiles; a status capsule appears only when the connection fails.

## Manage skills

Open the library from `⌘K`, `/skills`, the bottom of the `@` menu or a bot's **管理技能** action. The bot shortcut locks the target. Only enabled skills appear in completion. `/skills install <identifier>` prefills a confirmation, and the official Hermes installer runs its security scan. Use a full GitHub path, `official/…`, an HTTPS SKILL.md URL without credentials or a Hermes install link.

Local connections support editing, creating, Finder, opt-out from future bundled sync and explicit Git project trust for both `.hermes/skills` and `.agents/skills`. Only verified Hub and Dermes-created skills can be deleted. SSH Gateway supports installation and toggling with remote Python and PyYAML. Remote HTTP lists enabled skills only. Use `/learn` or hover over a completed reply to append an unsent draft. `/learn <material>`, `/plan` and chained skills go to Hermes. See [protocol and safety notes](docs/13-V05-INTEGRATION.md).

## How it works

Dermes is a Tauri 2 app: a React interface rendered by the system WebKit view, with a Rust backend. The interface never calls Hermes itself. Every request and event stream goes through a Rust command, which keeps the API key out of the web view and needs no CORS configuration. The server stays the source of truth for the conversation context; Dermes only keeps a local copy of what was said.

Gateway uses a fresh, profile-scoped ticket from `hermes -p <bot> gateway attach --json` over the local CLI or SSH. Dermes checks the profile and instance before using `/api/ws`. Routine probes never start or recover a daemon. API requests for a secondary bot use `/p/<bot>/` and the node key unless you specify a bot key. Dermes never looks up keys in Hermes `.env` files. Authorization or routing errors stay with that bot. A failed submission is never replayed on a different engine or bot.

Creating a bot copies the skills of the default profile, which takes a moment and uses as much disk space as those skills.

Gateway and Runs support stop, steer and approvals. With Responses, Esc only closes the local stream. Gateway can resume authorized DESK/TUI sessions in place. Opening history may bind legacy records or refresh server policy. A missing route or unavailable store can still block access. For API read-only history, confirm to copy up to 20 completed exchanges (8,000 characters each) into a new local conversation and send manually. If execution is unknown, check the original session before unlocking or sending again. Remote fork, remote deletion and running a scheduled job immediately require the API.

## Install

Download the build for your Mac from the [latest release](https://github.com/Arismemo/Dermes/releases/latest):

| Mac | Disk image | App archive |
| --- | --- | --- |
| Apple Silicon | `Dermes_<version>_aarch64.dmg` | `Dermes_<version>_aarch64.app.tar.gz` |
| Intel | `Dermes_<version>_x86_64.dmg` | `Dermes_<version>_x86_64.app.tar.gz` |

Open the disk image and drag Dermes into Applications. The app archive holds the same signed app without the disk image, for scripted installs.

Dermes requires macOS 11 or later. Builds are produced and checked on Apple Silicon; the Intel build is cross-compiled and has not been tested on Intel hardware.

### First launch

Release builds are ad-hoc signed and not notarized, so Gatekeeper refuses to open them until you approve. Either:

1. In Finder, Control-click Dermes in Applications and choose Open, then confirm in the dialog. If the dialog offers no way to open the app, approve it under System Settings, Privacy & Security, Open Anyway.
2. Or clear the quarantine flag in Terminal:

   ```sh
   xattr -dr com.apple.quarantine /Applications/Dermes.app
   ```

### Verify a download

Each release ships a `SHA256SUMS.txt`. Put it in the same folder as the downloaded files and run:

```sh
shasum -a 256 -c SHA256SUMS.txt --ignore-missing
```

## First-time setup

### 1. Choose a connection

Use `transport = "gateway"` for a running shared gateway with CLI access on this Mac or via SSH. The required `api_key` field may be empty here. For HTTP proxies, containers without a shell or older servers, choose `"api"` and configure the [API server](https://hermesagent.com/docs/user-guide/features/api-server) and key. API negotiates Runs or Responses. Set `"runs"` or `"responses"` to pin the endpoint.

The default `"auto"` probes Gateway on loopback and SSH nodes. It selects API at connection time for HTTP-only hosts or when the CLI or gateway is absent. A rejected ticket or identity mismatch stops the connection. Explicit modes stay locked.

Dermes is tested against Hermes Agent v1.1.1.

### 2. Fill in the config file

On first launch Dermes creates `~/.config/dermes/config.toml` with a placeholder key. Press `⌘,` to open it in your default editor, or create it yourself:

```toml
active_profile = "local"

[[profiles]]
id = "local"
name = "Local Hermes"
base_url = "http://127.0.0.1:8642"
api_key = "<API key of your Hermes API server>"
model = "hermes-agent"
transport = "auto"

[profiles.bot_keys]
# coder = "<API_SERVER_KEY for coder>"
```

The file stores the API key in plain text. Dermes writes it with `0600` permissions; keep it that way, especially if you edit the file yourself:

```sh
chmod 600 ~/.config/dermes/config.toml
```

**Rollback.** Change only the target profile’s `transport` to `"api"` above `[profiles.bot_keys]`, save, and return to Dermes. Confirm API in `⌘K`. This requires a working API endpoint and explicit credentials. Existing turns keep their original connection. Local history and drafts stay in place, with attachments held in memory until quit. Set `"auto"` or `"gateway"` to switch back. Connection time depends on the CLI and network.

### 3. Add a remote node (optional)

A profile with an `ssh_tunnel` line makes Dermes open the port forward before it connects. With two or more profiles, a node switcher appears in the title bar and `⌘K` lists every node.

```toml
active_profile = "local"

[[profiles]]
id = "local"
name = "Local Hermes"
base_url = "http://127.0.0.1:8642"
api_key = "<local API key>"
model = "hermes-agent"

[[profiles]]
id = "remote"
name = "Remote Workstation"
base_url = "http://127.0.0.1:18642"
api_key = "<remote API key>"
model = "hermes-agent"
ssh_tunnel = "ssh -N -L 18642:127.0.0.1:8642 user@remote-host"
```

The `ssh_tunnel` line is split into arguments for `ssh` without a shell. Single and double quotes are honored and `~/` expands to your home directory. The tunnel runs with `BatchMode=yes`, so it has to authenticate with a key or an agent rather than a password.

> Upgrading from HermesLite (v0.2): if `~/.config/dermes/config.toml` does not exist yet, Dermes copies `~/.config/hermes-lite/config.toml` on first launch and leaves the old file in place. Conversation history is not carried over.

## Compute Lens and steering

Press `⌘M` or enter `/m provider/keyword` in the composer. Tab and Shift+Tab cycle providers. Use ↑↓ to select a model and ←→ to adjust effort. With a query, use Option or Control plus ←→. Confirm with Enter or click a level. Search models directly in `⌘K`. In Dermes, use Window → Minimize to minimize the window.

Your draft choice moves to the conversation on first send. The conversation overrides the expert bot, then the node, then the runtime default. Click the chip to change models, its middle segment to cycle effort, or × to restore inheritance. Manage local bot bindings with `/bots`. Recent choices and preferences are local to each node and bot.

Optional fields inside a `[[profiles]]` entry, before `[profiles.bot_keys]`, include `provider = "openai"`, `reasoning_effort = "high"` and `reasoning_models = ["example-model", "lab-*"]`. Set `model` to a model served by that provider. The allowlist enables effort for IDs with missing metadata and supports a trailing prefix wildcard. Explicit negative capability flags take precedence.

Steers appear on the right at the point reached when you submitted them, after any list, code block or table in progress. Unprocessed and unconfirmed instructions stay labeled. Older notes with no reliable position appear in a turn summary. Copy and fork still operate on the full reply.

## Keyboard shortcuts

| Keys | Action |
| --- | --- |
| `Enter` | Send the message |
| `Shift`+`Enter` | Insert a new line |
| `Esc` | Close the top overlay; otherwise stop the running task |
| `⌘K`, or `/` followed by Enter | Open the command palette |
| `↑` `↓`, `Enter` | Move through the palette and run the selected action |
| `⌘N` / `⌘⇧N` | New conversation here / with default Hermes |
| `⌘1`–`⌘9` | Default agent / up to eight named agents |
| `⌘I` | Agent inspector |
| `⌘B` | Show or hide the sidebar |
| `⌘,` | Open `config.toml` in the default editor |
| `@` | Pick a bot or a skill installed on the server: `↑` `↓` to move, `Enter` or `Tab` to insert |
| `Enter` while a task is running | Send the text as a steer message |
| `Y`, `S`, `N` | On an approval card: allow once, allow for this session, deny |

Commands typed into the composer

| Command | Action |
| --- | --- |
| `/cwd <path>` | Bind the current conversation to a working directory |
| `⌘M`, `/m`, `/model` | Open Compute Lens with an optional search query |
| `/e`, `/effort` | Focus the current model or pass a level, `min/l/m/h/xh`, or `default/off/reset` |
| `/jobs`, `/cron` | Routines |
| `/bots`, `/soul` | Identity and compute |
| `/memory` | Long-term memory |
| `/group` | Start a roundtable with 2 to 4 bots |
| `/fork` | Branch the current conversation from its latest answer |
| `/ctx`, `/context` | Inspect context composition. A writable, idle Gateway session can request compression and refresh the breakdown. |
| `/export`, `⌘⇧E` | Save the visible conversation to a unique dated Markdown file in Downloads. Use the toast to reveal it in Finder. |
| `/rollback` | Preview checkpoints shared by the Gateway session’s working directory. A two-step restore can overwrite or delete files and remove the latest chat turn. Truncated previews and the cumulative view are read-only. |
| `/new`, `/reset`, `/compact` | The first two start a new chat outside Bot Chat. In Bot Chat all three request Gateway compression via `session.mutate` (`compress`). API reports it unavailable and sends no command text. |

## Build from source

You need macOS with the Xcode Command Line Tools, Node.js 22.12+, and a stable Rust toolchain.

```sh
git clone https://github.com/Arismemo/Dermes.git
cd Dermes
npm ci
npm run tauri dev
```

Run all checks before opening a pull request:

```sh
npx tsc --noEmit
npm test
npm run build    # The Rust build embeds dist/, so build the frontend first
cd src-tauri
cargo check --all-targets
cargo test
```

`npm run tauri build` produces a release bundle in `src-tauri/target/release/bundle/`. A plain local build carries only the linker's signature on the executable; to seal the bundle the same way the releases do:

```sh
codesign --force --deep --sign - src-tauri/target/release/bundle/macos/Dermes.app
```

## Documentation

Design and implementation notes are in [`docs/`](docs): files `01` to `03` cover v0.2, files `04` to `06` cover v0.3, and files `07` and `08` cover v0.3.1 and v0.4, and `09` to `11` cover v0.5. They are written in Chinese.

[CONTRIBUTING.md](CONTRIBUTING.md) describes the development setup, the checks that CI runs, and the pull request flow. [CHANGELOG.md](CHANGELOG.md) lists what changed in each release.

## License

Dermes is released under the [MIT License](LICENSE).

## Acknowledgements

Dermes is a client for [Hermes Agent](https://github.com/NousResearch/hermes-agent) by Nous Research. It is an independent project and is not affiliated with or endorsed by Nous Research.
