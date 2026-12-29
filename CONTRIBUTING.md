# Contributing to Dermes

This document covers the development setup, the checks that CI runs, and the pull request flow. Security problems should not be discussed in public issues; see [SECURITY.md](SECURITY.md) for how to report them.

## Development setup

You need:

- macOS with the Xcode Command Line Tools (`xcode-select --install`)
- Node.js 22.12+
- A stable Rust toolchain; `rustup` is the simplest way to install one
- A running Hermes API server, only for testing against a real agent

```sh
git clone https://github.com/Arismemo/Dermes.git
cd Dermes
npm ci
npm run tauri dev
```

`npm run tauri dev` starts the Vite dev server and opens the app with hot reload. A debug build reads the same `~/.config/dermes/config.toml` as an installed release, API key included.

## Repository layout

| Path | Contents |
| --- | --- |
| `src/` | React interface. `App.tsx` assembles the state and the overlays, `hooks/` holds storage, session directories, streaming, roundtables and shortcuts, `components/` holds the views, and `lib/` holds pure logic together with its tests. |
| `src-tauri/src/` | Rust backend. `lib.rs` registers the Tauri commands and tracks active streams; `config.rs` reads and writes profiles; `keychain.rs` optionally keeps their keys in the macOS Keychain; `artifacts.rs`, `native_events.rs`, `diagnostics.rs` and `updater.rs` cover local file previews, notifications and links, connection diagnosis and the update check; `tunnel.rs` manages SSH port forwards; `hermes/` covers health checks, capability discovery, and the `/v1/runs` and `/v1/responses` stream state machines; `management.rs` talks to the session, skill, model, and cron job endpoints; `bots/` finds the expert bots of a node and reads and writes their files. |
| `src-tauri/tauri.conf.json`, `src-tauri/capabilities/` | Tauri configuration and the permissions granted to the web view. |
| `docs/` | Design and implementation notes, written in Chinese. Files `01` to `03` belong to v0.2, files `04` to `06` to v0.3, files `07` and `08` to v0.4. |
| `.github/workflows/` | `ci.yml` runs the checks, `release.yml` builds and drafts tagged releases. |

## Checks

CI runs the commands below on every push to `main` and on every pull request. Run them locally before you push; a pull request that fails any of them is not merged.

```sh
npm ci
npx tsc --noEmit
npm test
npm run build
cd src-tauri
cargo check --all-targets
cargo test
cd ..
python3 -m pip install playwright pyyaml
python3 tests/run_all.py
```

- `npm test` runs the frontend logic tests with the test runner built into Node.js. The project does not use a test framework.
- `cargo test` covers the Rust modules against mock HTTP servers that the tests start locally. No Hermes installation is needed.
- `npm run build` has to come before cargo: the Rust build embeds `dist/` at compile time and fails without it.
- `tests/run_all.py` runs the SSH and browser suites against `dist/`, each in a temporary home directory. It uses installed Chrome, or Playwright's Chromium after `python3 -m playwright install chromium`. Add a new suite to `SUITES` in that file.
- The web view runs under the content security policy in `src-tauri/tauri.conf.json`: no inline scripts, no `eval`, and no remote images.
- CI uses Node.js 22.12+ and the stable Rust toolchain.

## Conventions

- Keep the first-run interface empty. A control that is not needed to send a message belongs in the command palette or appears in reaction to an event. `docs/01-DESIGN.md` and `docs/04-REVIEW-AND-DESIGN.md` explain the reasoning.
- The web view never calls Hermes. HTTP requests and event streams belong in Rust, and the API key stays on that side: the frontend receives profiles without keys.
- A request for an expert bot carries a `botId` and is routed to `/p/<bot_id>/` in Rust. The web view never builds such a URL. When the gateway answers `404` for a bot, report it; never send the message to the default bot instead.
- Fix a bug together with a test that fails without the fix, in the same commit.
- New interface text goes into `src/lib/i18n.ts` or a table in `src/lib/strings/`, in Simplified Chinese, English and Japanese. The type check fails if a language is missing.
- The three README files describe the same features. `tests/test_docs.py` checks their links, shortcuts and version numbers.
- The documents in `docs/` are notes, not a specification. Where one disagrees with the code, the code is right; if a change makes a document stale, update it in the same pull request.

## Branches, commits, and pull requests

- Branch from `main` and keep to one change, or one closely related group of changes, per branch.
- Commit subjects follow the existing history: a type, a colon, and a short summary, for example `新增: 支持导出会话` or `修复: 隧道握手期间 Esc 无效`. The types in use are `新增` (add), `修复` (fix), `重构` (refactor), and `优化` (improve); dependency updates use `升级` (upgrade). Summaries may be written in Chinese or English.
- Reference the issue a change addresses in the pull request description.
- Fill in the pull request template: say what changed and why, describe how you verified it, and tick the checks you ran.
- For a user-visible change, add a line under `Unreleased` in `CHANGELOG.md`.

## Releases

`release.yml` builds and drafts a release when a `v*` tag is pushed. The tag has to match the version in `package.json` and `src-tauri/tauri.conf.json`.

1. Set the new version in `package.json`, `src-tauri/Cargo.toml`, and `src-tauri/tauri.conf.json`, then run `npm install` and `cargo check` in `src-tauri` so that both lockfiles record it.
2. Move the `Unreleased` entries in `CHANGELOG.md` under the new version and date.
3. Wait for CI to pass on the commit.
4. Tag it and push the tag:

   ```sh
   git tag -a vX.Y.Z -m 'Release vX.Y.Z'
   git push origin vX.Y.Z
   ```

The workflow builds and ad-hoc signs the Apple Silicon and Intel apps. It stages both DMGs, both app archives, `SHA256SUMS.txt` and `dermes.rb` in a draft. A separate workflow artifact previews the cask. Publishing a stable release triggers an optional sync to `Arismemo/homebrew-tap`. Sync skips if `HOMEBREW_TAP_TOKEN` is unset or the public tap is unavailable.

5. Download all five assets from the draft and run `shasum -a 256 -c SHA256SUMS.txt`. Verify the disk images, signatures, versions and architectures. Compare each mounted app with its archive.
6. Add Chinese and English release notes, download links, verification instructions and the comparison with the previous release. Publish a verified stable release as Latest.

To build a signed bundle on your own machine the way the workflow does:

```sh
npm run tauri build
```
