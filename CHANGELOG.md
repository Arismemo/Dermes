# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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

[Unreleased]: https://github.com/Arismemo/Dermes/compare/v0.3.0...HEAD
[0.3.0]: https://github.com/Arismemo/Dermes/compare/42098698116247bbf19e4f36fe7d503f62b88d81...v0.3.0
[0.2.0]: https://github.com/Arismemo/Dermes/tree/42098698116247bbf19e4f36fe7d503f62b88d81
