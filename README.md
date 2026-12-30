<div align="center">

<img src="src-tauri/icons/128x128.png" width="72" alt="">

# Dermes

**A macOS client for [Hermes Agent](https://github.com/NousResearch/hermes-agent)**

Switch agents, review changes and steer a running task from the conversation.

[![CI](https://github.com/Arismemo/Dermes/actions/workflows/ci.yml/badge.svg?style=flat-square)](https://github.com/Arismemo/Dermes/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/Arismemo/Dermes?style=flat-square)](https://github.com/Arismemo/Dermes/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg?style=flat-square)](LICENSE)
[![Platform: macOS](https://img.shields.io/badge/Platform-macOS-lightgrey?style=flat-square)](https://github.com/Arismemo/Dermes/releases/latest)
[![Tauri: v2](https://img.shields.io/badge/Tauri-v2-24C8DB?logo=tauri&logoColor=white&style=flat-square)](https://v2.tauri.app/)

[Download for Mac](https://github.com/Arismemo/Dermes/releases/latest) · [Setup](#first-time-setup) · [Shortcuts](#keyboard-shortcuts)

English · [简体中文](README.zh-CN.md) · [日本語](README.ja.md)

</div>

## 15 seconds to understand Dermes

Dermes is the conversation window. [Hermes Agent](https://hermes-agent.nousresearch.com/) runs the model and tools on your Mac or a server. Bring a running Hermes service or set one up below. This guide covers the **1.0.0**. Check the version on the release page before looking for these features.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/screenshots/workspace-dark.jpg">
  <img width="100%" src="assets/screenshots/workspace-light.jpg" alt="Dermes workspace with agents on the left, conversations in the middle and a search performance comparison in the chat">
</picture>

Press `⌘B` to open the sidebar. Pick an agent on the left, then reopen its main chat or press `⌘N` for a separate conversation. Each space remembers where you left off. Press `⌘K` to search conversations and commands or check the active connection.

The interface is available in English, Simplified Chinese and Japanese, and follows the system language by default. The screenshots show Dermes in English with sample data from a fictional cycling app and a simulated macOS window frame. Click a screenshot in the tour to enlarge it.

## 60-second quick start

**Download a DMG.** Check Apple menu → About This Mac. An Apple chip such as M1–M4 uses `aarch64.dmg`. An Intel processor uses `x86_64.dmg`. Verify the download against the release checksums before opening it. Drag Dermes to Applications. The app is ad-hoc signed and has no Apple notarization. If macOS blocks a verified download you trust, go to System Settings → Privacy & Security and choose Open Anyway for Dermes.

**Homebrew availability.** The tap is unavailable. Use the [release downloads](https://github.com/Arismemo/Dermes/releases/latest) above. The reference below lists commands for a future tap.

**Connect.** If needed, install [Hermes Agent](https://hermes-agent.nousresearch.com/) and configure a model. On the first offline screen, choose **Start gateway in Terminal** or run `hermes gateway` yourself. Keep the window open. The card closes when the gateway responds. For a server, open `⌘,` → Nodes, add a node and select an SSH alias or enter an HTTP address and key. Save, select the node and run **Test connection**.

## Five workflows in 5 minutes

1. Type `/` to browse commands. Try `/cw` and Tab, then add a project path.
2. Reference a file with `@` or ask about `@diff`. Check the resolved files before sending.
3. Use `⌘M` to choose a model. Send another instruction during a reply when steering is available.
4. Inspect context with `/ctx` and preview a Gateway checkpoint with `/rollback`. Review the affected files before confirming.
5. Open `/memory` or `/jobs` to try a sample draft on a writable local node. Only Save applies it. Press `⌘/` for the shortcut map.

Select text in an answer and press `⌘'` to quote it. Add comments to individual steps of a completed plan and send them together. Hover over a table to copy TSV or Markdown.

## Screenshots

### Follow a task as it runs

Suppose you’re testing a cycling app and remember one more case. Send it while Hermes works. The instruction stays beside the part of the reply where you added it. When a command needs approval, review it in the same conversation.

| Add a test case mid-reply | Review a terminal command |
| --- | --- |
| [![A request to test offline startup appears before the updated results](assets/screenshots/steering.jpg)](assets/screenshots/steering.jpg) | [![An inline approval offers one-time access, session access or denial](assets/screenshots/approval.jpg)](assets/screenshots/approval.jpg) |

On Gateway, expand a delegated task to see up to 30 recent log lines. Here the index check has finished and the offline cache tests are running. Send a follow-up to that worker or ask it to stop without interrupting the others. A queued instruction can miss the last tool call. HTTP shows only the available delegation input and result.

[![Three subagents with the offline test log and controls expanded](assets/screenshots/agents.jpg)](assets/screenshots/agents.jpg)

### Choose a model and check context

Open Compute Lens with `⌘M` to pick a provider, model and supported reasoning level for this conversation. Type `/ctx` to see what fills the context window. Category sizes are estimates. An idle, writable Gateway session can request compression.

| Compute Lens · `⌘M` | Context breakdown · `/ctx` |
| --- | --- |
| [![Model search with a provider filter and high reasoning selected](assets/screenshots/lens.jpg)](assets/screenshots/lens.jpg) | [![Token estimates for instructions, memory, skills, history and tools](assets/screenshots/context.jpg)](assets/screenshots/context.jpg) |

### Review file changes

Bind a project with `/cwd <path>`. Reference a file with `@src/App.tsx`, a directory with `@src/` or tracked changes against HEAD with `@diff`. Check for secrets before sending. Local connections and SSH Gateway support workspace references. Remote HTTP cannot read files. Dermes keeps the draft and attachments if it detects a managed session that cannot accept references.

On a supported Gateway, open `/rollback` to inspect the diff before restoring. **Checkpoints belong to the directory and can span conversations.** A restore requires two confirmations and can overwrite files or remove recent chat history. Save manual edits first.

[![The checkpoint browser compares two revisions of a TypeScript file](assets/screenshots/rollback.jpg)](assets/screenshots/rollback.jpg)

### Set up each agent

Press `⌘I` to give an agent its own instructions, model, skills, memory and schedule. A development agent can run morning build checks while a writing agent keeps its own editorial preferences.

| Identity and compute | Skills library |
| --- | --- |
| [![Agent profile with its model, reasoning level and project instructions](assets/screenshots/inspector.jpg)](assets/screenshots/inspector.jpg) | [![Installed skills with sources and enabled states](assets/screenshots/skills.jpg)](assets/screenshots/skills.jpg) |

<details>
<summary>See long-term memory and scheduled jobs</summary>

| Project memory · `/memory` | Scheduled jobs · `/jobs` |
| --- | --- |
| [![Project conventions and performance targets in MEMORY.md](assets/screenshots/memory.jpg)](assets/screenshots/memory.jpg) | [![Build reports, data sync and weekly release notes](assets/screenshots/routines.jpg)](assets/screenshots/routines.jpg) |

Local memory edits check for concurrent changes. Start a new session to use the saved snapshot. Remote Hermes 1.1.1 does not provide a complete memory snapshot for an agent. Gateway supports scheduling, pausing, resuming and deleting jobs. Running a job immediately requires the HTTP jobs API.

</details>

<details>
<summary>Advanced reference · protocols, verification, keys and build instructions</summary>

## Features

- **Conversation history.** Browse local chats and sessions from other clients by source. Branch from a reply, or use `⌘⇧N` for a fresh conversation with the default agent.
- **Reading and editing.** Use `/theme warm` for warm paper and serif replies, or change them separately in Preferences. Scroll up to pause following a reply. A context indicator appears at 75% when capacity is known. Edit a completed question to compare versions. Archive, restore and local deletion apply to the entire group. Explicit `/fork` creates a separate row.
- **Pasted text.** At 18 lines or 1,200 characters, text becomes an editable card. Use `⌘⇧V` to paste inline. Each card can send up to 200 KB. Local history retains the first 24,000 characters per card. Export before quitting for the full text.
- **Local archive.** Hover over a conversation to archive it on this Mac. Open **Archived** to restore it. Right-click a conversation or press `Shift+F10` to delete it after confirmation. This removes the local copy and leaves the server session intact. Sessions archived on the server are marked separately.
- **Roundtables.** Mention another agent with `@` or use `/group` to invite two to four agents to discuss a question. They take turns for up to two rounds and six replies. Press `Esc` to stop the discussion.
- **Attachments.** Paste a screenshot or drop images, text or source files into the window. Images support up to 8 MB and text files up to 200 KB. Dermes skips common credential filenames such as `.env`, `*.pem` and `*.key`.
- **Find in conversation.** Press `⌘F` to search the open conversation, including highlighted code. `Enter` or `⌘G` goes to the next match, `Shift`+`Enter` or `⌘⇧G` to the previous one.
- **Quick Look for local files.** On a direct local connection, a finished answer shows buttons for the files it mentions. Press `Space` on a focused file for Quick Look, or reveal it in Finder. Dermes checks each path first and skips credentials, executables, folders and links.
- **Background notifications.** While the window is in the background, macOS notifies you when a command needs approval or a task of 15 seconds or more ends. The text names only the agent, the tool and the duration. Limit or turn off notifications under **Interaction**.
- **Links.** `dermes://chat?space=coder&draft=Hello` opens a space and adds the text to its draft. `dermes://settings` opens the preferences, and `hermes://skill/install?identifier=…` prepares a skill installation. A link never sends a message or installs anything by itself.
- **Markdown export.** Press `⌘⇧E` to save the conversation to Downloads. The archive includes visible messages, reference labels and a folded trace. It omits raw tool payloads, attachments, approvals and child logs. Review the text for secrets before sharing.

## Manage skills

Open the library from `⌘K`, `/skills`, the bottom of the `@` menu or a bot's **Manage skills** action. The bot shortcut locks the target. Only enabled skills appear in completion. `/skills install <identifier>` prefills a confirmation, and the official Hermes installer runs its security scan. Use a full GitHub path, `official/…`, an HTTPS SKILL.md URL without credentials or a Hermes install link.

Local connections support editing, creating, Finder, opt-out from future bundled sync and explicit Git project trust for both `.hermes/skills` and `.agents/skills`. Only verified Hub and Dermes-created skills can be deleted. SSH Gateway supports installation and toggling with remote Python and PyYAML. Remote HTTP lists enabled skills only. Use `/learn` or hover over a completed reply to append an unsent draft. `/learn <material>` and chained skills go to Hermes. See [protocol and safety notes](docs/13-V05-INTEGRATION.md).

## How it works

Dermes is a Tauri 2 app: a React interface rendered by the system WebKit view, with a Rust backend. The interface never calls Hermes itself. Every request and event stream goes through a Rust command, which keeps the API key out of the web view and needs no CORS configuration. The server stays the source of truth for the conversation context; Dermes only keeps a local copy of what was said.

Gateway uses a fresh, profile-scoped ticket from `hermes -p <bot> gateway attach --json` over the local CLI or SSH. Dermes checks the profile and instance before using `/api/ws`. Routine probes never start or recover a daemon. API requests for a secondary bot use `/p/<bot>/` and the node key unless you specify a bot key. Dermes never looks up keys in Hermes `.env` files. Authorization or routing errors stay with that bot. A failed submission is never replayed on a different engine or bot.

Creating a bot copies the skills of the default profile, which takes a moment and uses as much disk space as those skills.

Gateway and Runs support stop, steer and approvals. With Responses, Esc only closes the local stream. Gateway can resume authorized DESK/TUI sessions in place. Opening history may bind legacy records or refresh server policy. A missing route or unavailable store can still block access. For API read-only history, confirm to copy up to 20 completed exchanges (8,000 characters each) into a new local conversation and send manually. If execution is unknown, check the original session before unlocking or sending again. Remote fork, remote deletion and running a scheduled job immediately require the API.

## Install

### Disk image

Download the build for your Mac from the [latest release](https://github.com/Arismemo/Dermes/releases/latest):

| Mac | Disk image | App archive |
| --- | --- | --- |
| Apple Silicon | `Dermes_<version>_aarch64.dmg` | `Dermes_<version>_aarch64.app.tar.gz` |
| Intel | `Dermes_<version>_x86_64.dmg` | `Dermes_<version>_x86_64.app.tar.gz` |

Open the disk image and drag Dermes into Applications. The app archive holds the same signed app without the disk image, for scripted installs.

Dermes requires macOS 11 or later. Builds are produced and checked on Apple Silicon; the Intel build is cross-compiled and has not been tested on Intel hardware.

### First launch

The apps are ad-hoc signed and have not been notarized by Apple. After a manual download, verify the file before opening it. If macOS blocks the first launch and you trust the source, find Dermes under **System Settings → Privacy & Security** and choose **Open Anyway**.

### Verify a download

Each release ships a `SHA256SUMS.txt`. Put it in the same folder as the downloaded files and run:

```sh
shasum -a 256 -c SHA256SUMS.txt --ignore-missing
```

### Updates

Dermes never contacts GitHub on its own. Use **Check for Updates** at the bottom of the preferences, or tick the box there to check at most once every 7 days. The check asks only `api.github.com` for the latest version. A newer version appears as a small blue dot beside the settings gear. Dermes does not download or replace itself. Download the new DMG when available.

### Homebrew commands for a future tap

Use only after the tap publishes a verified cask.

```sh
brew install --cask arismemo/tap/dermes
brew upgrade --cask arismemo/tap/dermes
```

## First-time setup

### 1. Choose a connection

Use `transport = "gateway"` for a running shared gateway with CLI access on this Mac or via SSH. The required `api_key` field may be empty here. For HTTP proxies, containers without a shell or older servers, choose `"api"` and configure the [API server](https://hermesagent.com/docs/user-guide/features/api-server) and key. API negotiates Runs or Responses. Set `"runs"` or `"responses"` to pin the endpoint.

The default `"auto"` probes Gateway on loopback and SSH nodes. It selects API at connection time for HTTP-only hosts or when the CLI or gateway is absent. A rejected ticket or identity mismatch stops the connection. Explicit modes stay locked.

Dermes is tested against Hermes Agent v1.1.1.

### 2. Fill in the config file

On first launch Dermes creates `~/.config/dermes/config.toml` with a placeholder key. Press `⌘⇧,` to open it in your default editor, or create it yourself:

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

To keep keys out of this file, see [Keychain storage](#4-keep-keys-in-the-macos-keychain-optional).

If the node cannot be reached, click the disconnected pill in the title bar. The preferences open with the likely cause and the next step.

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

### 4. Keep keys in the macOS Keychain (optional)

By default keys stay in `config.toml` and Dermes never touches the Keychain. To keep the file in a dotfiles repository, edit a node under **Nodes & Advanced**, set **Credential Storage** to **macOS Keychain** and save. Dermes writes the node key and all agent keys to your login Keychain, reads them back, and only then removes them from the file:

```toml
[[profiles]]
id = "workstation"
name = "Remote Workstation"
base_url = "http://127.0.0.1:18642"
api_key = ""
credential_store = "keychain"
keychain_bots = ["coder", "architect"]
model = "hermes-agent"
ssh_tunnel = "ssh -N -L 18642:127.0.0.1:8642 dev-box"
```

- Switch back to **Config file (0600)** and save to restore the keys to the file and delete the Keychain entries.
- On another Mac the node loads without its keys. Enter the node key in its form. Add agent keys to `[profiles.bot_keys]` and save the node, which moves them into the Keychain.
- The SSH command stays in the file. Check it before sharing.
- Keys that were ever committed remain in the Git history, and an old copy may exist in `~/.config/hermes-lite/config.toml`. Replace those keys.
- Releases are ad-hoc signed, so macOS may ask for access again after an update. If you deny it, use **Read Again** in the node form.
- Exports redact the keys of every node. If a Keychain key cannot be read, the export stops instead.

## Compute Lens and steering

Press `⌘M` or enter `/m provider/keyword` in the composer. Tab and Shift+Tab cycle providers. Use ↑↓ to select a model and ←→ to adjust effort. With a query, use Option or Control plus ←→. Confirm with Enter or click a level. Search models directly in `⌘K`. In Dermes, use Window → Minimize to minimize the window.

Search for `model` or `模型` in `⌘K` to open the same picker. On Gateway, an explicit model pick updates the current session. The chip changes after verification. New drafts apply the selection on first send. Clearing a model override resets that session to the profile default. API connections still specify the model per request.

Your draft choice moves to the conversation on first send. The conversation overrides the expert bot, then the node, then the runtime default. Click the chip to change models, its middle segment to cycle effort, or × to restore inheritance. Manage local bot bindings with `/bots`. Recent choices and preferences are local to each node and bot.

Optional fields inside a `[[profiles]]` entry, before `[profiles.bot_keys]`, include `provider = "openai"`, `reasoning_effort = "high"` and `reasoning_models = ["example-model", "lab-*"]`. Set `model` to a model served by that provider. The allowlist enables effort for IDs with missing metadata and supports a trailing prefix wildcard. Explicit negative capability flags take precedence.

Steers appear on the right at the point reached when you submitted them, after any list, code block or table in progress. Unprocessed and unconfirmed instructions stay labeled. Older notes with no reliable position appear in a turn summary. Copy and fork still operate on the full reply.

## Preferences

Use the gear at the bottom left of the sidebar, Dermes → Settings, `⌘,`, or `/settings` (`/prefs`). The sliders open the agent inspector (`⌘I`). The command palette finds both preferences and the external editor under `settings` or `设置`.

- **Appearance** follows macOS or uses light or dark mode. Type `/theme` followed by a space to choose one of five presets. The four light and dark presets set the canvas as well. System keeps your canvas. All five preserve reply typography, which you can change in Preferences (⌘,). Press Enter after `/theme` to cycle modes, or pass `system`, `auto`, `light` or `dark`. Choose system language, Simplified Chinese, English or Japanese. Reading sizes of 13, 14.5 and 16 px affect message text, code and the composer only.
- **Interaction** can require ⌘+Enter (also Ctrl+Enter) to send or steer. Enter then inserts a newline or accepts a visible completion. You can expand new execution traces by default and choose when to be notified in the background. These client settings stay in local storage under `dermes_ui_prefs_v1` and leave prompts unchanged.
- **Nodes & Advanced** shows the current transport and latency. Refresh, switch, add, edit or confirm removal of an inactive node when idle. Press Esc to leave the form or confirmation, then Esc to close preferences. Open the Hermes home folder in Finder on direct local connections.

Node settings are written atomically to `~/.config/dermes/config.toml` with mode `0600`. Stored keys and SSH commands stay in Rust. Leave the password fields empty to keep existing values, replace them, or check the removal boxes. Use a credential-free HTTP(S) URL without query or fragment. When changing the URL or SSH route, clear or replace the API key and explicitly review the tunnel. Create a separate node for a different destination with per-agent keys. Manage advanced fields such as `bot_keys` and `reasoning_models` in the external editor. Editing a node preserves these values but can reformat TOML and remove comments.

## Keyboard shortcuts

| Keys | Action |
| --- | --- |
| `Enter` | Send the message by default |
| `Shift`+`Enter` | Insert a new line |
| `Esc` | Close the top overlay; otherwise stop the running task |
| `⌘/` / `⌘?` | Shortcut map |
| `⌘K`, or `/` followed by Enter | Open the command palette |
| `↑` `↓`, `Enter` | Move through the palette and run the selected action |
| `⌘F` | Find in the open conversation |
| `⌘G` / `⌘⇧G` | Next / previous match while the find bar is open |
| `⌘N` / `⌘⇧N` | New conversation here / with default Hermes |
| `⌘1`–`⌘9` | Default agent / up to eight named agents |
| `⌘I` | Agent inspector |
| `⌘B` | Show or hide the sidebar |
| `⌘M` | Compute Lens |
| `⌘⇧E` | Export the conversation as Markdown |
| `⌘,` | Preferences: theme, language, text size, send key and nodes |
| `⌘⇧,` | Open `config.toml` in the default editor |
| `Space` on a file button | Quick Look |
| `@` | Pick a bot or a skill installed on the server: `↑` `↓` to move, `Enter` or `Tab` to insert |
| Send shortcut while a task is running | Send the text as a steer message |
| `Y`, `S`, `N` | On an approval card: allow once, allow for this session, deny |

Commands typed into the composer

| Command | Action |
| --- | --- |
| `/plan`, `⌘⇧P`, `/fast` | Toggle a plan-first instruction. It does not restrict tool permissions. Use `/fast` to turn it off. With arguments, `/plan <task>` goes directly to Hermes. |
| `/cwd <path>` | Bind the current conversation to a working directory |
| `⌘M`, `/m`, `/model` | Open Compute Lens with an optional search query |
| `/e`, `/effort` | Focus the current model or pass a level, `min/l/m/h/xh`, or `default/off/reset` |
| `/skills` | Skills library |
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
cd ..
python3 -m pip install playwright pyyaml
python3 tests/run_all.py    # SSH and browser suites, each in a temporary home folder
```

`npm run tauri build` produces a release bundle in `src-tauri/target/release/bundle/`. Local builds now ad-hoc sign the entire app before creating the disk image. Verify it with

```sh
codesign --verify --deep --strict src-tauri/target/release/bundle/macos/Dermes.app
```

## Documentation

The [design notes](docs/) are in Chinese. Documents 01–08 cover v0.2–v0.4 and 09–14 cover v0.5. For v0.6 see the [design](docs/15-V06-DESIGN.md) and [implementation guide](docs/16-V06-IMPLEMENTATION.md). The specifications for [v0.7](docs/19-V070-ARCHITECTURE-CI.md), [v0.8](docs/20-V080-NATIVE-EXPERIENCE.md) and [v1.0](docs/21-V100-KEYCHAIN-RELEASE.md) come with [notes on where the code differs](docs/21-V100-INTEGRATION.md).

[CONTRIBUTING.md](CONTRIBUTING.md) describes the development setup, the checks that CI runs, and the pull request flow. [CHANGELOG.md](CHANGELOG.md) lists what changed in each release.

</details>

## License

Dermes is released under the [MIT License](LICENSE).

## Acknowledgements

Dermes is a client for [Hermes Agent](https://github.com/NousResearch/hermes-agent) by Nous Research. It is an independent project and is not affiliated with or endorsed by Nous Research.
