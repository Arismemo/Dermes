# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## 1.3.5 - 2027-01-01

### Added

- Go back and forward across spaces and conversations with ⌘[ and ⌘], the mouse side buttons or the Window menu. Deleted conversations are skipped.
- Remember the reading position in each conversation. Sending a new message resumes automatic scrolling.

### Changed

- Show cached messages immediately while checking the server for changes. Empty conversations show a loading indicator only after 100 ms.
- Warm up a directory or transcript after 80 ms of hovering. Reuse completed Markdown and syntax highlighting in memory, with one active message list and one composer.

## 1.3.3 - 2026-12-31

### Fixed

- Show errors in the selected interface language when Dermes cannot list rollback checkpoints or reveal `~/.hermes` in Finder. Thanks to Saksham Tiwari ([#39](https://github.com/Arismemo/Dermes/pull/39)).
- Give the roundtable dialog’s close button a localized name so screen readers announce its purpose in English, Simplified Chinese and Japanese. Thanks to Mehedi Hasan Robiul ([#41](https://github.com/Arismemo/Dermes/pull/41)).

### Changed

- Update Tokio to 1.55.1, window-vibrancy to 0.9.0 and lucide-react to 1.96.0. The release workflow now uses softprops/action-gh-release v3.

## 1.3.2 - 2026-12-31

### Added

- Publish the trilingual official website in `site/` (English, Simplified Chinese and Japanese) with an interactive workspace preview, an on-demand 30-second walkthrough video and an in-page macOS installation and checksum verification guide.
- Add `npm run demo`, which opens the real interface in a browser with a scripted stand-in for the Rust backend. It needs no Rust toolchain, no Hermes installation and no API key, and a production build does not include it.
- Add `npm run check` for the type check and the logic tests, `npm run test:browser` for the Python, SSH and browser suites, the `demo_browser.py` browser suite, `ARCHITECTURE.md`, `GOVERNANCE.md`, `CODE_OF_CONDUCT.md`, `ROADMAP.md`, `DESIGN.md`, `.github/SUPPORT.md`, a compatibility report form and the development notes in `docs/development/`.

### Changed

- Adopt the dedicated Dermes capital `D` brand mark across the macOS application bundle, DMG installer, website icons and favicons, GitHub social cards and walkthrough video cards while preserving all Hermes Agent engine names, default agent avatars and `dermes://` / `hermes://` deep-link schemes.
- Update the English, Simplified Chinese and Japanese READMEs, `CONTRIBUTING.md`, `SECURITY.md` and issue/pull request templates with the multi-agent overview, browser demo quick start and verification guide.

## 1.3.1 - 2026-12-30

### Added

- Bring provider and model management into the fourth tab of the 780px two-column settings center (Doc 31). Open the same tab from existing provider shortcuts and commands.
- Show scheduled task notifications as cards. Separate schedules from run sessions in the sidebar and show the next run, status and failure details in the routines inspector.

### Changed

- Refresh sessions, routines and Inbox when background Gateway events arrive.
- Offer a second confirmation to allow the Fake-IP range `198.18.0.0/16` in a writable local profile only for blocked monitor links from trusted sources.

### Fixed

- Keep other sessions usable when a named profile reports storage error 4001. Show a read-only cached preview when available and explain how to preview a repair.
- Reset Gateway-reported session model overrides even when the client has no local override.

## 1.3.0 - 2026-12-30

### Added

- Add a single-canvas, three-stage Provider & Model Studio (`ProviderStudioModal`) for local and SSH Gateway agents, reachable via single-layer modal transitions (no stacked dialogs, with breadcrumb back navigation and layered `Esc`) from `⌘M`, `⌘I`, `⌘,`, `⌘K` and `/providers`.
- Prioritize enabled providers on the overview screen with a Day-0 quick-start guide, inline built-in key updates and activation, segmented protocol switching (`Chat Completions`, `Responses`, `Anthropic`), live endpoint previews, probe latency reporting, top-pinned model shortlists and collapsible advanced options.
- Provide a single-page supplemental client model catalog on HTTP-only nodes that updates local `config.toml` and refreshes `⌘M` immediately.

### Changed

- Store provider keys exclusively in `0600` `.env` files without echoing secrets, clean up unshared dedicated `PROVIDER_<SLUG>_API_KEY` entries when deleting custom providers, hydrate saved keys during empty-field connection probes and block HTTP redirects.
- Migrate edited legacy `custom_providers` entries to `providers` while preserving unknown YAML fields, warn when context length overrides are below 64,000 tokens, hide agent shortcut badges in the space rail and offer five exclusive `/theme` presets.

### Fixed

- Keep modal heights stable across stages and tabs, remove session source abbreviations, include theme presets and enabled skills in slash completion, and support reading symlinked skill directories.

## 1.2.0 - 2026-12-30

### Added

- Search conversations, commands and full message text or pasted snippets from `⌘K` with fuzzy title matching. Choosing a message match opens the conversation and highlights the first match in `⌘F`.
- Migrate local conversation history to private per-conversation files (`0700` directories and `0600` files) with a deduplicated media cache (4 MiB per image, 256 MiB cap with LRU eviction) and a lightweight WebKit text recovery copy.
- Support native Gateway server-side conversation branching (`/fork` via `session.branch`), immediate execution for scheduled routines on local or SSH Gateway nodes, and read-only or editable remote `MEMORY.md` / `USER.md` inspection over SSH.
- Add inline clarification prompts (`clarify.request` / `clarify.respond`), a FIFO queue for concurrent approvals and clarifications in a single turn, and batch routine selection checkboxes for scheduled task approvals.
- Inspect attached and inline images in a lightbox with zoom, pan and reset controls while keeping remote Markdown images as external browser links.
- Jump from a changed file in a walkthrough summary to its checkpoint diff, compare old and new line numbers side by side, switch files with `[` and `]`, and highlight edited words on short paired changes.
- Press `↑` in an empty composer to edit the last eligible question.
- Remember sidebar pinning in established workspaces and restore the main window onto a visible display after restart.

### Changed

- Provide continuous status feedback across the full reply lifecycle: pre-admission preparation and cancellation with `Esc`, multi-segment reasoning timers, live tool parameter preparation (`tool.generating`), post-tool continuation indicators, and entrance/sink transitions for user messages and the Stage-0 composer.
- Reuse completed Markdown blocks while long answers stream so closed paragraphs, code blocks and tables stay static while inline notes and reference links remain consistent.
- Add translucent sidebars and a light linen code surface in warm paper light mode, compact scrollable code views with sticky headers for long blocks, native `<dialog>` entrance transitions across all modal panels, and Tab-only keyboard focus rings without mouse-click outlines.

### Fixed

- Complete English, Japanese and Simplified Chinese localization across all UI components, hooks, `src/lib/` utilities, Markdown exports, locale-aware token formatting, first-paint `<html lang>`, and common backend error messages, while keeping implicit attachment, quote and plan-comment model prompts invariant across UI languages.
- Separate transient Gateway status phrases (`thinking.delta`) from persisted reasoning transcripts, enable session-scoped reasoning events when resuming non-TUI sessions over Native Gateway, preserve restricted approval choices and terminal reasoning fallbacks over HTTP Runs, and distinguish read-only memory or skill lookups from write activities.
- Keep logs, directory trees and unlabeled Markdown code fences in plain text, preserve selected reading font sizes inside code blocks, and cap numbered macOS space menu items to the nine supported spaces.
- Extract V4A multi-file patch paths for walkthrough cards, report failed tool statuses accurately, and avoid locking an agent's session directory when a single cross-source session returns a read-only `403`.

### Tests and packaging

- Extend `tests/test_i18n_coverage.py` to guard `src/App.tsx`, `src/components/`, `src/hooks/` and `src/lib/*.ts`, and recognize terminated child processes awaiting cleanup in `tests/run_all.py`.
- Require both `dermes://` and `hermes://` URL schemes alongside the Apple Events entitlement when verifying macOS release bundles, and wire Homebrew cask generation into the release workflow.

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

[Unreleased]: https://github.com/Arismemo/Dermes/compare/v1.3.3...HEAD
[1.3.3]: https://github.com/Arismemo/Dermes/compare/v1.3.2...v1.3.3
[1.3.2]: https://github.com/Arismemo/Dermes/compare/v1.3.1...v1.3.2
[1.3.1]: https://github.com/Arismemo/Dermes/compare/v1.3.0...v1.3.1
[1.3.0]: https://github.com/Arismemo/Dermes/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/Arismemo/Dermes/compare/v1.0.0...v1.2.0
[1.0.0]: https://github.com/Arismemo/Dermes/compare/v0.6.2...v1.0.0
[0.4.0]: https://github.com/Arismemo/Dermes/compare/v0.3.0...fc352fff0129176c2f6f251314b99dedd5c9db21
[0.3.0]: https://github.com/Arismemo/Dermes/compare/42098698116247bbf19e4f36fe7d503f62b88d81...v0.3.0
[0.2.0]: https://github.com/Arismemo/Dermes/tree/42098698116247bbf19e4f36fe7d503f62b88d81
