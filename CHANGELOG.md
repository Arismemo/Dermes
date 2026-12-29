# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## 1.2.0 - 2026-12-29

### Added

- Search message text and pasted snippets with ⌘K. Choose a result to open the chat and highlight the first match in Find.
- Migrate local history to private per-chat files. Branches share a deduplicated image cache, and deleting a chat removes its file and unreferenced images.

### Changed

- Reuse completed Markdown blocks while long answers stream. Inline notes, reference links and finished answers retain a single document.
- Keep a text-only recovery copy in WebKit. The image cache limits each image to 4 MiB and evicts older images above 256 MiB without removing messages.

## 1.1.0 - 2026-12-29

### Added

- Inspect attached and inline images with zoom, pan and reset controls. Remote images still open as external links.
- Jump from a changed file to its checkpoint diff, compare old and new line numbers, and use `[` and `]` to switch files. Short paired changes highlight the edited words.
- Press ↑ in an empty composer to edit the last eligible question.
- Remember sidebar pinning in established workspaces and restore the window on a visible display after restart.

### Changed

- Warm paper now has translucent sidebars and a light linen code surface in light mode. Dialogs respect reduced motion.
- Long code blocks open in a compact scrollable view with a sticky header. Find still reaches every line.

## 1.0.1 - 2026-12-29

### Fixed

- Localized chat actions, activity and approval messages, command search, checkpoint previews, agent settings and notifications in English, Japanese and Simplified Chinese.
- Kept logs, directory trees and unlabeled Markdown code blocks in plain text. Code blocks retain the selected font size and copy the original content.
- Limited numbered macOS menu labels to the nine supported spaces and verified translations for all 20 custom menu items.

### Tests and packaging

- Added a check for untranslated UI text and made the test runner recognize terminated children awaiting cleanup.
- Required both `dermes://` and `hermes://` URL schemes alongside the Apple Events entitlement when verifying macOS release bundles.

## 1.0.0 - 2026-12-28

### Getting started and reviewing work

- Added a first-run connection card, a four-step read-only connection test, explicit foreground Gateway launch on macOS and SSH alias suggestions.
- Added a leading slash menu, first-turn hints, a shortcut map and local draft templates for empty memories and routines.
- Reorganized the English, Chinese and Japanese guides around installation, common workflows and a collapsible technical reference.
- Added per-agent and per-conversation indicators for pending decisions, active work and unread results. Session approval history is visible beside the composer.
- Added a plan-first instruction with bare `/plan`, `⌘⇧P` or the command palette. Use `/fast` to leave it. It changes no permissions and `/plan <task>` still goes to Hermes.
- Added live reasoning headings, a summary of recorded edits and verification results, TSV and Markdown table copy, and a wide table view.
- Added selection quotes and inline comments on completed plans. A single follow-up can include four excerpts and twelve comments without expanding file references inside them.

### Conversations and reading

- Added editable paste cards, context warnings, warm paper and serif options, streaming scroll controls, timed traces and isolated question variants.
- Added device-only conversation archiving and right-click deletion by group, an English screenshot tour and a fading session scrollbar.
- Replaced WebKit’s blue focus rings with theme-aware keyboard outlines. Informational dialogs initially focus the dialog itself.

### macOS, privacy and maintenance

- Stopped exports when redaction cannot be verified, retained node-key redaction for agent requests and signed local macOS app bundles before packaging.
- Added optional storage of node and agent keys in the macOS Keychain, so that `config.toml` can be kept in a dotfiles repository. The default stays the `0600` file, and Dermes never touches the Keychain unless a node uses it. Keys can be moved back at any time.
- Saving now follows a symlinked `config.toml` instead of replacing the link.
- Added an update check in the preferences. It contacts GitHub only when you click it or switch on the check every 7 days, and shows a small blue dot beside the settings gear when a newer version exists.
- Added Homebrew cask generation to the release workflow. Publishing a tap is a separate step.
- Added a Japanese README and brought all three README files to the same content.

### Search and native integrations

- Added find in the open conversation with `⌘F`, including matches inside highlighted code. `Esc` closes the find bar before it stops a reply.
- Added a read-only diagnosis for a node that cannot be reached. The disconnected pill now opens the node settings with the cause and the next step.
- Added Quick Look and Finder buttons below finished answers that mention existing local files. Only regular, non-sensitive files on a directly connected local node are offered.
- Added macOS notifications for waiting approvals and for tasks of 15 seconds or more, sent only while the window is in the background. They never contain commands or message text, and can be limited or turned off in the settings.
- Added `dermes://` and `hermes://` links that open the settings, prefill a draft or prepare a skill installation. A link never sends a message or installs anything by itself.

### Architecture and testing

- Enabled a strict content security policy for the web view. Scripts load only from the app itself, and the native menu now sends typed events instead of evaluating scripts.
- Stopped remote images in Markdown from loading on their own. They appear as a button with the image host that opens the browser. Pasted and embedded images still display.
- Split the Hermes client, the bot workspace and the main React component into smaller modules without changing their behaviour.
- Capped the approval generation cache at 512 entries, dropping the oldest first instead of clearing everything at 64.
- Added `tests/run_all.py`, which runs every SSH and browser suite in its own temporary home directory, and runs them in CI.

## 0.6.2 - 2026-12-28

- Added preferences via the sidebar gear, native application menu, `⌘,`, command search and `/settings` or `/prefs`. Moved the external TOML editor to `⌘⇧,`.
- Added system, light and dark appearance with native window sync, three interface languages, local reading sizes, configurable send and steer shortcuts, and expandable execution traces.
- Added connection management with write-only credentials, route-change checks, private atomic writes and protection for running conversations. Advanced profile values survive edits.

## 0.6.1 - 2026-12-28

- Refined both sidebar dividers with a thin neutral hover line and a stronger drag indicator, keeping the same grab area.
- Fixed Markdown exports where a steering note inside a redacted field could split the following paragraph.
- Fixed SSH Gateway and skill CLI discovery on non-login remote shells, including user-level Python packages and previous symlinked skills.
- Fixed reasoning-only submissions when a new Gateway session has no model yet.
- Redacted newly configured credentials immediately on export and added the native `⌘⇧E` menu shortcut.

## 0.6.0 - 2026-12-28

- Added on-demand context estimates via `/ctx`, `/context`, the token row and the command palette. Idle Gateway sessions can compress with revision and generation checks.
- Added local Markdown export via `/export`, `⌘⇧E` and the command palette, with private exclusive file creation in Downloads and Finder reveal.
- Added bounded workspace references and `@diff` for local API and eligible Gateway workspaces, including SSH.
- Blocked workspace references in known managed Gateway sessions before submission, preserving drafts and attachments.

- Added an inline Gateway subagent trace with on-demand logs, individual steering and interruption. HTTP connections show the available delegation tool input and output only.

- Added Gateway checkpoint review with `/rollback`, a directory timeline, bounded unified diffs, two-step restore and local audit notes. Restoring can affect disk files and the latest chat turn.

## 0.5.0

- Unified identity spaces and conversation history, including roundtables, responsive navigation, scoped drafts, and a clean default title bar. `⌘N` now stays in the current space. `⌘⇧N` starts a default conversation.
- Added one agent inspector (`⌘I`) for identity and compute, the skill library, local memory and routines. Local memory writes use a lock, snapshot checks and private atomic replacement. Native Gateway routines support scoped management except immediate execution.

- Added a bot-scoped skill library, official scanned installs, local editing and project trust, Gateway refresh, enabled-only completion and unsent `/learn` drafts.

- Added Compute Lens (`⌘M`, `/m`, `/e`) to the command palette. Draft and conversation overrides inherit bot, node and runtime settings. Provider-aware results search up to 2,000 models, with 60 rows displayed. The Window menu retains Minimize.
- Unified Gateway and HTTP model capability parsing, added opt-in model allowlists and reversible local bot bindings.
- Placed in-flight steers beside the corresponding reply segments. Saved anchors support reopening and history reconciliation. Older notes appear in a turn summary.

- Added native Hermes 1.1.1 Gateway over local or SSH CLI tickets, authorized DESK/TUI continuation, approvals, steering, cancellation by admission, explicit unknown-turn recovery and receipt-checked compression via `session.mutate`. Remote forks, remote deletion and jobs remain API features.
- Set `transport` per profile to `auto` (default), `gateway`, `api`, `runs` or `responses`. Auto can choose API during discovery when Gateway is absent. Authentication failures and in-flight errors never trigger cross-engine replay.
- To roll back, configure the API endpoint, `api_key` and optional `[profiles.bot_keys]`, set `transport = "api"`, save and refocus the window. Check `⌘K` for the engine. Active turns retain their connection and local drafts and history stay in place. Dermes no longer reads bot keys from Hermes `.env` files.
- Separated bot navigation from send targets and isolated drafts by node, bot and thread. Added paged history, confirmed read-only continuation, provider-aware model selection and reasoning effort. Restored rejected steer text and recovered missing SSE suffixes from complete output.

## [0.4.0] - 2026-12-27

Adds Bot Mode: the Hermes profiles of a node appear as expert bots. The nine defects from the v0.3 review, planned as 0.3.1, are part of this release; there is no separate 0.3.1 release.

### Added

- Expert bots. The Hermes profiles of a node appear as bots, each with its own `SOUL.md`, model, and memory. On a node with the default profile alone nothing changes, except that the bots panel is available from the command palette.
- Bot roster and scoped routing. From the second bot on, a compact roster sits at the top of the sidebar and the title bar shows which bot a conversation goes to. Requests for a bot are sent to `/p/<bot_id>/` on the same node, through the same SSH tunnel, and the gateway checks them against the bot's own `API_SERVER_KEY`.
- Permanent Bot Chat. Clicking a bot opens its permanent conversation, bound to the server session titled "Bot Chat" that Hermes gives the bot roster and the `message_agent` tool. `/new` and `/reset` inside it send `/compact`, so the context is compressed without starting over. `⌘N` opens a regular conversation under the same bot.
- Bots panel (`/bots`) to create, edit, and delete bots: id, name, one-line description, model, and `SOUL.md`. Creating and deleting need a local gateway and go through `hermes profile create <id> --clone-from default` and `hermes profile delete <id>`. Existing files are edited line by line, so the rest of a bot's `profile.yaml` and `config.yaml` is kept. When a local gateway does not route its bots, the panel can write `gateway.multiplex_profiles: true` into `~/.hermes/config.yaml`; the gateway has to be restarted to pick it up.
- `@` completion for bots. With two or more bots, `@` lists the other bots above the skills.
- Roundtable discussions (`/group`). Pick 2 to 4 bots to discuss one question. They speak one after another, for at most 2 rounds and 6 speeches in total. A bot with nothing to add answers `[PASS]` and leaves no bubble; a bot that mentions another bot with `@id` sends it back in the next round. `Esc` stops the whole discussion.
- Cron jobs per bot. With two or more bots, the cron panel gets a filter chip for each bot. Jobs are stored per bot, and a job created under a bot gets the `[bot:<id>]` name prefix, the same convention as the Hermes desktop app.
- `/new` and `/reset` in the input box start a new conversation.
- The design and implementation notes for v0.3.1 and v0.4 (`docs/07`, `docs/08`).

### Fixed

The nine defects from the v0.3 review:

- Earlier turns are sent as context only for the first turn of a fork made in Dermes, or while the server has no record of the conversation, so they no longer overwrite the tool memory the server keeps. A fork made in Dermes no longer writes into the conversation it was forked from.
- An approval card whose submission failed can be used again, several approvals in one turn each keep their record, and the card has an "always allow" button.
- A server session opened for the first time is highlighted in the sidebar right away, and the draft being typed is no longer cleared when its history arrives.
- Rich-text and screenshot pastes that used to be dropped are handled, and an SVG without width or height no longer breaks the image preview.
- An approval is sent after the SSH tunnel has been brought back, and a failed retry still carries its `execution_generation`.
- A stream that ends early, because the gateway crashed or the tunnel dropped, is reported as an error instead of a completed answer.
- A run cancelled elsewhere, for example from the CLI, is shown as cancelled instead of done.
- Paused jobs show a resume icon in the cron panel, and `Esc` closes the create form or the delete confirmation before it closes the panel.
- The session id that a queued run receives later is picked up from the event stream, so the conversation is matched to its server session.

Further fixes:

- The stylesheet no longer contains class names found in the Markdown files under `docs/`.

### Removed

- The pin button from the sidebar. The sidebar is shown and hidden from the title bar button and with `⌘B`.

## [0.3.0] - 2026-12-27

The client was renamed from HermesLite to Dermes (bundle identifier `xyz.dermes.desktop`). The fixes planned as 0.2.1 are part of this release; there is no separate 0.2.1 release.

### Added

- Capability discovery through `GET /v1/capabilities` and a dual-transport engine. Servers that provide the Runs API are driven through `POST /v1/runs` and its event stream; all others keep using `POST /v1/responses`. A profile can pin the transport with `transport = "runs"` or `transport = "responses"`.
- Inline approval cards for protected operations: allow once, allow for this session, or deny, with the mouse or with `Y`, `S`, `N`.
- Server-side stop (`POST /v1/runs/{id}/stop`) and steer messages during a run (`POST /v1/runs/{id}/steer`).
- Execution traces with reasoning summaries, tool steps and their input and output, steer notes, token usage, and a capsule to continue a run that stopped at the step limit.
- Attachments without buttons: pasted or dropped images (up to 8 MB) and text or code files (up to 200 KB). Files that look like credentials are skipped.
- Skill completion with `@`, a per-conversation working directory (`/cwd <path>`), and a per-conversation model override (`/model`).
- Server sessions in the sidebar with source tags, history loaded on demand, and fork (`/fork`).
- Cron job panel (`/jobs`) to list, create, run now, pause, resume, and delete jobs.
- Config migration: when `~/.config/dermes/config.toml` does not exist yet, Dermes copies `~/.config/hermes-lite/config.toml` and keeps the old file.
- Regression tests for the frontend logic, run with the `node --test` runner.
- MIT license, an English and a Chinese README, issue and pull request templates, a CI workflow, and a release workflow that builds Apple Silicon and Intel bundles.

### Fixed

The nine defects found in the v0.2 review:

- An interrupted or failed turn no longer leaves a response ID that breaks the next turn.
- Non-string tool output and arguments are shown instead of dropped, and a tool call is only marked finished when it is done.
- Streaming state left over from a crashed session is cleaned up on startup, and local history is no longer rewritten on every animation frame.
- Changes to `config.toml` are picked up when the window regains focus.
- `Esc` works while an SSH tunnel is still being established.
- `ssh_tunnel` arguments respect quotes and `~/`, and the tunnel finds `ssh` from Homebrew when the app is started from Finder.
- Links in answers open in the default browser.
- The command palette finds conversations beyond the most recent ones.
- Trailing slashes and `/v1` in `base_url` are normalized without touching route prefixes, and quitting no longer waits on the tunnel.

Further fixes:

- The cron panel reports a missing jobs API instead of showing an empty list.
- A forked conversation, or a new conversation whose first turn was interrupted, sends its earlier turns as context with the next message instead of continuing without them.
- History cleaned up on startup is written back to disk, and conversations stored under the HermesLite keys are migrated to the new key.

### Changed

- Removed hint texts that repeated the same shortcuts: the sidebar header, the input and palette placeholders, and the cron panel's empty state.
- Removed unused mobile icons and the leftover source icon from the repository.

## [0.2.0] - 2026-12-26

First release, published as HermesLite.

### Added

- Tauri 2 app with a React and Tailwind CSS 4 interface and a Rust backend, in a native macOS window with a transparent title bar.
- Progressive disclosure in three stages: a centered input box on first launch, a sidebar that unlocks with the second conversation, and a command palette (`⌘K` or `/`).
- Streaming conversations over `POST /v1/responses`, continued with `previous_response_id`.
- Profiles in `~/.config/hermes-lite/config.toml`, written with `0600` permissions, with optional SSH tunnels.
- An execution trace with three levels of detail, and GitHub-flavored Markdown rendering with code highlighting and copy buttons.
- Unit tests for the config, tunnel, and streaming modules, backed by local mock servers.

[Unreleased]: https://github.com/Arismemo/Dermes/compare/v0.4.0...HEAD
[0.4.0]: https://github.com/Arismemo/Dermes/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/Arismemo/Dermes/compare/42098698116247bbf19e4f36fe7d503f62b88d81...v0.3.0
[0.2.0]: https://github.com/Arismemo/Dermes/tree/42098698116247bbf19e4f36fe7d503f62b88d81
