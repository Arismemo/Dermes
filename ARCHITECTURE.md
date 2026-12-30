# Dermes architecture

Dermes is a desktop client for the Hermes agent, built as a Tauri application: a React interface in a web view, and a Rust backend that does all the work outside the page. This document explains how the two halves fit together, which rules keep them apart, and where to look before changing something. The documents in `docs/` numbered `01` to `31` record how individual versions were designed. They are notes in Chinese, not a specification. Where one disagrees with the code, the code is right. [DESIGN.md](DESIGN.md) states the rules of the interface, [CONTRIBUTING.md](CONTRIBUTING.md) the workflow, and the notes in [docs/development/](docs/development/README.md) cover the demo, the checks and working in parallel.

## The shape of the system

```
+-------------------------------------------------------------+
|  Web view (React, TypeScript)                src/            |
|  App.tsx wires hooks and components. No HTTP, no file access.|
+-------------------------+-----------------------------------+
                          | Tauri IPC
                          | 83 commands, called with invoke()
                          | streams and events arrive on channels
+-------------------------+-----------------------------------+
|  Rust backend                                src-tauri/src/  |
|  Sessions, streams, approvals, checkpoints, routines,        |
|  skills, providers, config, keychain, notifications          |
+-----+------------------+-------------------+----------------+
      |                  |                   |
      v                  v                   v
 Hermes gateway      Hermes API server    This Mac
 local or over SSH   (HTTP)               config.toml, ~/.hermes,
                                          conversation store, Keychain
```

## Rules that hold the design together

- **The web view never calls Hermes.** Every request to a gateway or an API server is made in Rust. The content security policy in `src-tauri/tauri.conf.json` allows scripts from the app itself and connections to the IPC bridge only, so a page cannot reach the network even by mistake.
- **The API key stays on the Rust side.** The interface receives nodes (connection profiles) without keys. A key is entered once, stored in `config.toml` or in the macOS Keychain, and read only by the backend.
- **A request for an agent carries its `botId` and is routed to that agent in Rust.** The web view never builds an agent's URL. If the gateway does not know the agent, the request fails; it is never sent to the default agent instead.
- **The working folder is bound per turn.** `@file` mentions and `@diff` read files only after `/cwd <folder>` names a folder for the conversation. Nothing is inferred from the node, a session or the process directory.
- **The first-run interface is empty.** A control that is not needed to send a message lives in the command palette or appears in reaction to an event. [DESIGN.md](DESIGN.md) states the rule; `docs/01-DESIGN.md` and `docs/04-REVIEW-AND-DESIGN.md` explain why.
- **Interface text exists in three languages.** Simplified Chinese, English and Japanese are kept in `src/lib/i18n.ts` and the tables under `src/lib/strings/`. The type check fails when a language is missing, and `tests/test_i18n_coverage.py` fails on interface text that was written straight into a component instead.

## The web view

| Path | Contents |
| --- | --- |
| `src/main.tsx`, `src/App.tsx` | The entry point and the assembly. `App.tsx` is about 720 lines that decide which space and conversation are open and connect the hooks to the overlays. |
| `src/hooks/` | State that lives across components: session directories and history paging, conversation storage, streaming turns, sending, roundtables, inbox, background notices, deep links, shortcuts, settings preferences. |
| `src/components/` | Views: composer, message list, command palette, sidebar, execution trace with subagents, settings, agent inspector, dialogs. |
| `src/lib/` | Pure logic with no React: stream folding, threads, session recovery, context references, routines, providers, slash commands, path safety. Each file has its tests next to it in `*.test.mjs`. |
| `src/types.ts` | The shapes that cross the IPC boundary, and the shared types of the interface. It is the contract between the two halves. |
| `src/lib/i18n.ts`, `src/lib/strings/` | Interface text in the three languages. |

The interface keeps its own state in the browser's `localStorage` under keys that start with `dermes_`: the conversation list, drafts, preferences, sidebar state. The conversations themselves are stored through Rust.

## The IPC surface

The web view calls the backend with `invoke("<command>", args)` from `@tauri-apps/api`. All 83 commands are registered in one list in `src-tauri/src/lib.rs`, and 81 of them are called by name from the interface. They fall into these groups:

| Group | Examples |
| --- | --- |
| Node and connection | `get_bootstrap_state`, `check_health`, `switch_profile`, `run_connection_doctor`, `upsert_profile_config` |
| Agents | `fetch_bots_workspace`, `create_bot`, `update_bot`, `get_bot_soul`, `fetch_agent_memory` |
| Conversations | `fetch_sessions_page`, `load_remote_session`, `fork_session`, `fetch_context_breakdown`, `compact_bot_session` |
| Turns | `send_message`, `cancel_stream`, `steer_stream`, `respond_approval`, `respond_clarify`, `tail_subagent`, `steer_subagent`, `interrupt_subagent` |
| Checkpoints | `list_session_checkpoints`, `fetch_checkpoint_diff`, `restore_session_checkpoint` |
| Working folder | `complete_workspace_path`, `expand_local_context_refs`, `probe_local_artifacts` |
| Routines and inbox | `fetch_jobs`, `create_cron_job`, `control_cron_job`, `fetch_inbox`, `read_inbox` |
| Skills | `fetch_skills_workspace`, `read_skill_markdown`, `toggle_skill_enabled`, `install_external_skill` |
| Providers and models | `fetch_providers_workspace`, `update_provider`, `probe_provider_endpoint` |
| Native actions and storage | `notify_background_event`, `take_pending_deep_links`, `open_external_url`, `save_thread_shards`, `check_app_update` |

A turn does not return its answer from `send_message`. The page passes a channel along with the request, and Rust streams events onto it: reasoning, text, tool calls, approval and clarification requests, subagent updates, completion. Rust also emits events to the page when something happens outside it: the gateway state changes, a routine delivers a result, the native menu is used, another app opens a `dermes://` link.

### Adding a command

1. Define it in the Rust module that owns the feature, and add it to the registration list in `lib.rs`.
2. Describe its arguments and result in `src/types.ts`.
3. Add a method with the same name to `DemoBackend` in `demo/runtime/backend.ts`. The demo answers every command the interface can call, and `npm test` fails while one is missing.
4. Put the decisions that can be made without React into `src/lib/`, with a test next to it.

## The Rust backend

| Module | Responsibility |
| --- | --- |
| `lib.rs` | Registers the commands, tracks the active streams, and holds the shared `AppState`. |
| `transport.rs`, `native_gateway/`, `hermes/` | Choose and speak to a node: the native gateway (local or through an SSH tunnel) and the HTTP API server, including the `/v1/runs` and `/v1/responses` stream state machines. |
| `management.rs` | The session, skill, model and routine endpoints. |
| `bots/` | Finds the expert agents of a node and reads and writes their files. |
| `config.rs`, `keychain.rs` | Reads and writes nodes, and optionally keeps their keys in the Keychain. |
| `thread_store.rs`, `rollback.rs`, `archive.rs` | The local history of conversations, checkpoints of the working folder, and Markdown export. |
| `workspace_refs/` | Safe reads of files in the bound working folder and of the Git change. |
| `skills/`, `memories.rs`, `onboarding.rs`, `providers.rs` | Skills, agent memory, first-run setup, providers and models. |
| `artifacts.rs`, `native_events.rs`, `diagnostics.rs`, `updater.rs`, `tunnel.rs`, `window_state.rs` | File previews, notifications and links, connection diagnosis, the update check, SSH port forwards, window geometry. |

Most platform-specific code is macOS-only today: the Keychain, Finder, Terminal and Notification Center calls sit behind `cfg` attributes, and a few modules import Unix-only file APIs. The backend is not yet built anywhere except macOS.

## Where data lives

| Data | Place | Written by |
| --- | --- | --- |
| Nodes and their settings | `~/.config/dermes/config.toml`, keys optionally in the Keychain | Rust |
| Agents, skills, agent memory | `~/.hermes` on the node | Rust |
| Conversations | The node, plus a local store for fast reopening | Rust |
| Conversation list, drafts, preferences | `localStorage` of the web view, keys starting with `dermes_` | The web view |

## Checking a change

The checks are arranged in tiers so that a change can be verified in seconds first, and in a minute or two when it touches more. They all run without Hermes, without an API key and without a network connection, on macOS:

| Tier | Command | What it needs | What it shows |
| --- | --- | --- | --- |
| 1 | `npm run check` | Node.js 22.18 or later | The type check and the logic tests of the interface and of the demo, in about two seconds |
| 2 | `npm run build` and `python3 tests/run_all.py` | Node.js 22.18 or later, Python 3.10 or later, Chrome | The interface in a real browser against isolated stand-ins for the backend |
| 3 | `cargo check --all-targets` and `cargo test` in `src-tauri/` | A Rust toolchain and `dist/` from the build | The backend against mock servers |
| 4 | `npm run tauri dev` | Hermes on this Mac | The app against a real agent |

CI runs the type check, the logic tests and the build first, then the Rust checks, then the browser suites, on every pull request and on every push to `main`. To see the interface working without any of this, `npm run demo` opens the real app in a browser with a scripted stand-in for the backend. [docs/development/](docs/development/README.md) describes each tier, [the demo](docs/development/demo.md), and how the code base is divided for parallel work.
