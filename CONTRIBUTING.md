# Contributing to Dermes

Dermes is a macOS client for [Hermes Agent](https://github.com/NousResearch/hermes-agent). This document covers the setup, the rules a change follows, how to verify it, and how it gets merged. [GOVERNANCE.md](GOVERNANCE.md) explains who decides and how contributions are credited, [DESIGN.md](DESIGN.md) the rules of the interface, and [ARCHITECTURE.md](ARCHITECTURE.md) how the parts fit together. The notes in [docs/development/](docs/development/README.md) go further on the demo, on the checks and on working in parallel.

Security problems are not discussed in public issues. See [SECURITY.md](SECURITY.md) for how to report them. Everyone in issues and pull requests follows the [Code of Conduct](CODE_OF_CONDUCT.md). To report behavior against it, use **Report content** on the comment, issue or pull request; the Code of Conduct says which option to choose.

## Set up

You need:

- macOS with the Xcode Command Line Tools (`xcode-select --install`)
- Node.js 22.18 or later. `npm test` imports TypeScript files directly, which Node.js does from 22.18 on
- A stable Rust toolchain; `rustup` is the simplest way to install one
- Python 3.10 or later, for the browser suites. `tests/run_all.py` uses an argument that older versions do not have. Playwright and PyYAML go into a virtual environment outside the repository, as shown under "Verify your change"
- A running Hermes API server, only for testing against a real agent

```sh
git clone https://github.com/Arismemo/Dermes.git
cd Dermes
npm ci
npm run demo
```

`npm run demo` runs the interface in a browser with simulated data. It needs neither the Rust toolchain nor a Hermes installation, and it does not read your own configuration or conversation history. That is enough for working on the interface and for checking a change with your own eyes. [docs/development/demo.md](docs/development/demo.md) lists what to try and what the demo stands in for.

The quickest check of a change is `npm run check`: the type check, then `npm test`, the logic tests of the interface and of the demo. It needs Node.js alone and takes a few seconds.

To run the real application:

```sh
npm run tauri dev
```

`npm run tauri dev` starts the Vite dev server and opens the app with hot reload. A debug build is the real application. It reads the same `~/.config/dermes/config.toml` as an installed release, API key included, and talks to the node configured there. The automated suites do not: each one runs in a temporary home directory.

## Repository layout

| Path | Contents |
| --- | --- |
| `src/` | React interface. `App.tsx` assembles the state and the overlays, `components/` holds the views, `hooks/` the state that drives them, and `lib/` the pure logic together with its tests (`*.test.mjs`). `index.css` holds the theme rules. |
| `src/lib/i18n.ts`, `src/lib/strings/` | Interface text in Simplified Chinese, English and Japanese. |
| `src-tauri/src/` | Rust backend. `lib.rs` registers the Tauri commands and manages streams and tunnels, `transport.rs` chooses between the Gateway and HTTP transports (`native_gateway/`, `hermes/`), `config.rs` reads and writes profiles, `keychain.rs` optionally keeps their keys in the macOS Keychain, and `tunnel.rs` manages SSH port forwards. `bots/`, `skills/`, `providers/`, `memories.rs`, `rollback.rs` and `management.rs` cover the agent's files and management endpoints; `thread_store.rs` and `archive.rs` the local history and its export. |
| `src-tauri/tauri.conf.json`, `src-tauri/capabilities/` | Tauri configuration, the content security policy, and the permissions granted to the web view. |
| `demo/` | The browser demo behind `npm run demo`: a stand-in for the Rust backend with made-up data, the control panel and the reset page, and the tests that keep it apart from the app. Nothing under `src/` imports it, and a production build contains none of it. |
| `tests/` | Python checks and Playwright browser suites, against the built `dist/` with simulated data. `demo_browser.py` is the one suite that starts its own demo server. `run_all.py` runs all of them. |
| `docs/` | Design and implementation notes, written in Chinese. `docs/development/` holds the English notes on the demo, the checks and on working in parallel. |
| `site/` | The website: one static page each in English, Simplified Chinese and Japanese, with no build step. `site/README.md` explains the pages, the images and how to preview them. |
| `.github/` | Issue forms, the pull request template, the support page, and the workflows. |

[ARCHITECTURE.md](ARCHITECTURE.md) describes the modules and how a message travels through them. The numbered notes in `docs/` record how each version was designed. They are notes, not a specification: where one disagrees with the code, the code is right, and a change that makes a document stale updates it in the same pull request.

## Find work and claim it

- Start with the issues labeled `good first issue` or `help wanted`. Small changes are welcome: a fix in one of the three READMEs, a missing test, a wrong or unclear message.
- Accessibility, the interface languages, the documentation and compatibility checks are open to everyone, and most of that work needs no decision first. The [roadmap](ROADMAP.md#intended) lists what is wanted in each.
- Read [ROADMAP.md](ROADMAP.md) before proposing a feature. An idea on the "Not planned" list is declined for now. If you see a reason to change that, write it on an issue and wait for a maintainer's answer before you open a pull request.
- Search the open issues and pull requests, and the recently closed ones, before you start. If an issue already has an assignee or a linked pull request, that work is underway. Comment on the issue if you want to help instead of opening a second pull request.
- For an issue that nobody has taken, comment that you are working on it. A maintainer then assigns it to you.
- For a change that is more than a correction, open an issue first and wait for a maintainer to confirm the direction. A fix to a typo or a broken link can go straight to a pull request.
- Open a draft pull request as soon as you have something to show, and link the issue with `Closes #123`. A draft is the most visible sign that the work is taken.
- If you have to stop, say so on the issue so that someone else can continue. A claim that stays silent for a long time may be offered to others; a maintainer asks on the issue before that happens.

## Rules for changes

The interface:

- Keep the first-run interface empty. A control that is not needed to send a message belongs in the command palette or appears in reaction to an event. [DESIGN.md](DESIGN.md) explains the reasoning and the rest of the interface rules.
- The web view never calls Hermes. HTTP requests and event streams belong in Rust, and the API key stays on that side: the frontend receives profiles without keys.
- A request for an agent carries a `botId` and is routed to `/p/<bot_id>/` in Rust. The web view never builds such a URL. When the gateway answers `404` for an agent, report it; never send the message to the default agent instead.
- New interface text goes into `src/lib/i18n.ts` or a table in `src/lib/strings/`, in Simplified Chinese, English and Japanese. The type check fails if a language is missing, and `tests/test_i18n_coverage.py` flags interface text that is written directly into a component. Text that is sent to the model as a prompt is not translated.
- The web view runs under the content security policy in `src-tauri/tauri.conf.json`: no inline scripts, no `eval`, and no remote images. Rust never evaluates a script in the web view either; native menus and events are sent as typed messages.
- The browser demo stands in for the backend. A command that the interface calls gets a method of the same name in `demo/runtime/backend.ts`, and nothing under `src/` imports the demo. `npm test` fails on a missing method and on anything of the demo reaching a production build. [ARCHITECTURE.md](ARCHITECTURE.md#adding-a-command) lists the steps of adding a command.

The backend:

- Model output is untrusted. A file path or a link that it contains is checked in Rust before anything on this Mac is opened with it.
- Subprocesses start without a shell. A tool that ships with macOS is called by its absolute path; `ssh`, `git` and the `hermes` CLI are looked up on `PATH`. A secret never appears in a command line or in a log.
- `config.toml`, the files of the local history and every file that holds a key are created with `0600` permissions, and the folders of the local history with `0700`.
- Redaction fails closed: when it cannot be verified, the export stops.
- A failed submission is never replayed on another transport or bot. A management endpoint that answers `404`, `405` or `501` degrades to an empty list or one sentence; it never marks a node as offline.

Both sides:

- Fix a bug together with a test that fails without the fix, in the same commit.
- Dermes depends on eight npm packages at runtime and uses no test framework. A pull request that adds a dependency says in its description why the job cannot be done with what is there.
- For a user-visible change, add a line under `Unreleased` in `CHANGELOG.md`.
- The three README files describe the same features. `tests/test_docs.py` checks their links, shortcuts and version numbers, and compares their structure, so a README change goes into all three.

## Verify your change

The table says what to run before you push, so that you find problems close to where you made them. It does not replace CI: every pull request runs everything, and the full list is further down.

| You changed | Run |
| --- | --- |
| Markdown or templates only | `python3 tests/test_docs.py` |
| Interface text (`src/lib/i18n.ts`, `src/lib/strings/`) | `npx tsc --noEmit`, `npm test`, then what the next row lists |
| Frontend logic (`src/lib/*.ts`) | `npx tsc --noEmit`, `npm test`, and a unit test next to the module for a bug fix |
| The browser demo (`demo/`) | `npm test`, then `npm run build` and `python3 tests/run_all.py demo_browser.py` |
| Components, hooks or styles (`src/components/`, `src/hooks/`, `src/App.tsx`, `src/index.css`) | `npx tsc --noEmit`, `npm test`, `npm run build`, the suites for the area (next table), and a look at the result in the application or the demo |
| Rust backend (`src-tauri/`) | `npm run build`, then `cargo check --all-targets` and `cargo test` in `src-tauri`, and the suites for the area |
| Build, CI configuration, `tauri.conf.json`, `capabilities/`, the config format, dependencies | Everything in the full list |

| Area | Suites to pass to `tests/run_all.py` |
| --- | --- |
| Sidebar, sessions, spaces, inspector | `workspace_browser.py`, `session_browser.py` |
| Replies, approvals, steers, subagents, reading aids | `compute_browser.py`, `subagents_browser.py`, `agentic_ux_browser.py`, `editorial_craft_browser.py` |
| Models and providers | `compute_browser.py`, `model_switch_browser.py`, `providers_browser.py`, `providers_ssh.py` |
| Settings, nodes, credentials, first run | `settings_browser.py`, `keychain_browser.py`, `onboarding_browser.py`, `find_browser.py` |
| Skills, memory, scheduled jobs | `skills_browser.py`, `skills_ssh.py`, `cron_browser.py` |
| Checkpoints, diffs, workspace references | `rollback_browser.py`, `context_refs_browser.py`, `visual_diff_craft_browser.py` |
| Search, storage, export, context breakdown | `find_browser.py`, `perf_storage_search_browser.py`, `context_browser.py` |
| Notifications, links, Quick Look, update check | `native_experience_browser.py`, `artifacts_browser.py`, `updates_browser.py` |
| Content security policy, images in chat | `security_browser.py` |
| The browser demo and its isolation from the app | `demo_browser.py` |
| Focus and keyboard navigation | `focus_browser.py` |
| README screenshots | `showcase_browser.py` |

For example:

```sh
npm run build
python3 tests/run_all.py session_browser.py focus_browser.py
```

The full list is what CI runs on every pull request and on every push to `main`. Run it before you ask for a review. The Python packages go into a virtual environment outside the repository. It keeps the repository clean, and it is also the way to install them on a Python that refuses to install into itself, as the Python from Homebrew and from most Linux distributions does. Create it once and activate it in every terminal you run the checks from:

```sh
python3 -m venv ~/.venvs/dermes
source ~/.venvs/dermes/bin/activate
python -m pip install playwright pyyaml
```

With the environment active:

```sh
npm ci
npx tsc --noEmit
npm test
npm run build
cd src-tauri
cargo check --all-targets
cargo test
cd ..
python3 tests/run_all.py
```

- `npm test` runs the logic tests with the test runner built into Node.js. It finds tests in `src/lib/*.test.mjs` and in `demo/*.test.mjs`, so it also covers the demo and the tests that keep it out of the production build. `npm run check` runs `npx tsc --noEmit` and then `npm test`.
- `npm run build` has to come before cargo: the Rust build embeds `dist/` at compile time and fails without it. It also runs the type check.
- `cargo test` covers the Rust modules against mock HTTP servers and a fake Keychain that the tests provide. No Hermes installation is needed.
- `tests/run_all.py` runs the SSH and browser suites against `dist/`, each in a temporary home directory. `demo_browser.py` is the one suite that starts its own demo server instead. The runner needs Python 3.10 or later, and it refuses to start without `dist/` from `npm run build`, whatever suite is named. It uses installed Chrome, or Playwright's Chromium after `python3 -m playwright install chromium`. To run only some suites, pass their file names. A new `*_browser.py` suite must be added to `SUITES` in that file, or the runner stops.
- `npm run test:browser` is `python3 tests/run_all.py` with no suite named, so it runs the whole of `SUITES` and not only the browser suites: the Python checks, the SSH suites and the browser suites, each in a temporary home directory. It runs nothing else: neither the type check and `npm test`, nor the build or cargo. It needs `npm ci` and `npm run build` first, and it calls the `python3` on your `PATH`, so the virtual environment below has to be active. To run some suites, pass their file names after `--`: `npm run test:browser -- demo_browser.py`.
- CI pins the Python packages and uses Playwright's Chromium, so that an update of a browser cannot change a result. When a suite passes in CI but fails locally, compare your versions with `.github/workflows/ci.yml`.
- CI uses Node.js 22, Python 3.12 and the stable Rust toolchain.

## Pull requests

- Branch from `main` and keep to one change, or one closely related group of changes, per branch.
- Each commit does one thing, and its subject is a short English sentence in the imperative that says what the commit does, for example `Store a node's keys in the macOS Keychain on request`. A type prefix such as `fix:` or `docs:` may come first, for example `fix: Esc does nothing while an SSH tunnel connects`, but it is not required. Use the commit body to say why the change is needed. Dependency updates from Dependabot keep their `升级:` prefix, which `.github/dependabot.yml` sets.
- Keep the branch up to date with `main`. A pull request can only be merged when its latest commit passes CI on a branch that contains `main`.
- Fill in the pull request template: say what changed and why, link the issue, list the commands you ran and what they printed, and tick only what you did.
- For an interface change, attach screenshots in light and dark mode, before and after.
- Answer reviews in the pull request, push the fixes, and ask for a fresh review. An approval does not survive a new push.
- If you care how you are named when a release credits your work, or do not want to be named, say so on the pull request. [GOVERNANCE.md](GOVERNANCE.md#attribution-and-license) has the rule. A credit uses the name only; an email address or other contact detail appears only if the contributor asks for it.
- No one is obliged to answer within a set time. If nothing has happened on your pull request for a while, a short comment is fine.

## The merge gate

A pull request is merged when all of this holds. [GOVERNANCE.md](GOVERNANCE.md#merge-gate) is the authority on it.

1. The branch is up to date with `main`.
2. CI is green on the latest commit, which means every check in the full list above.
3. Every review conversation is resolved.
4. The change has the review it needs: an approval from a maintainer other than the author, or from an owner for the changes listed in [GOVERNANCE.md](GOVERNANCE.md#review).
5. The checklist in the pull request is true: the change was verified as described, a bug fix has a test that fails without it, a user-visible change has a changelog entry, and documents made stale by it are updated in the same pull request.
6. A maintainer merges it with a merge commit.

## AI-assisted contributions

You may use code-generating tools, and you are the author of what you submit. A pull request that was written with a tool meets the same bar as any other, and the person whose name is on it answers for all of it.

- Read every line before you commit it, and be able to say what each part does and why it is there.
- Run the checks yourself and paste what they printed. A tool's statement that something works is not a result.
- Check the names, paths and API calls that a tool produced. Generated code often refers to a function, a file or an option that does not exist in this repository.
- Keep the pull request to the change that was asked for. Reformatting, renamed files and improvements that nobody requested make a diff harder to review and are turned away.
- Never give a key, a token, a config file or conversation content to a tool. The next section explains what counts as private.
- When a reviewer asks whether a part was generated or what it does, answer plainly. A change whose author cannot explain it is not merged.

## Keep private data out

Dermes handles API keys, SSH commands and conversations. What goes into an issue, a pull request, a screenshot, a test or a commit is public, and it stays public.

- Replace API keys and tokens with a placeholder such as `<redacted>`, and the user name in a path with `me` or `user`.
- Crop or blur screenshots. The title bar, the sidebar with its conversation titles and the node list all show what someone works on.
- Rewrite an SSH alias, a host name or a tunnel command to `user@remote-host`. They can disclose the layout of a private network.
- Do not commit a real `config.toml`, a real session or real model output. Tests and screenshots use invented content, and the suites build their data inside the test, in a temporary home directory.
- A secret in a commit counts as published even after the commit is removed. Replace the secret first, then tell a maintainer.
- A security problem goes through [SECURITY.md](SECURITY.md), never through a public issue.

## Releases

`release.yml` builds and drafts a release when a `v*` tag is pushed. The tag has to match the version in `package.json` and `src-tauri/tauri.conf.json`. Only a person named by an owner pushes the tag; see [GOVERNANCE.md](GOVERNANCE.md#releases).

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
6. Add Chinese and English release notes, download links, verification instructions and the comparison with the previous release. Where the notes credit contributors, follow what each one asked for on the pull request. Publish a verified stable release as Latest.

To build a signed bundle on your own machine the way the workflow does:

```sh
npm run tauri build
```
