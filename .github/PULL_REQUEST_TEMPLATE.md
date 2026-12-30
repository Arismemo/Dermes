<!-- Describe the change below. Remove the comments and the lines that do not apply. CONTRIBUTING.md explains each point. -->

## What changed and why

<!-- What this pull request does and why it is needed. Keep it to one change. -->

<!-- Link the issue: "Closes #123" when this pull request resolves it, "Part of #123" when it does not. A correction of a typo or a broken link can go without an issue. -->

## How it was verified

<!-- Tick the type of the change, then the commands you ran. Leave the rest unticked: CI runs everything on every pull request. Paste what the commands printed where it helps a reviewer. -->

Change type:

- [ ] Markdown or templates only
- [ ] Interface text
- [ ] Frontend logic
- [ ] Components, hooks or styles
- [ ] The browser demo (`demo/`)
- [ ] Rust backend
- [ ] Build, CI configuration, config format or dependencies

Commands run locally:

- [ ] `python3 tests/test_docs.py`
- [ ] `npx tsc --noEmit`
- [ ] `npm test`
- [ ] `npm run build`
- [ ] `cargo check --all-targets` in `src-tauri`
- [ ] `cargo test` in `src-tauri`
- [ ] `python3 tests/run_all.py` with the suites of the area
- [ ] `python3 tests/run_all.py`, everything

<!-- For an interface change, attach screenshots in light and dark mode, before and after. -->

## Checklist

- [ ] The change does what the linked issue asks for, and nothing more.
- [ ] Each commit does one thing, and its subject is a short English sentence in the imperative; a `type:` prefix is optional.
- [ ] I ran the commands I ticked above, and I can explain every part of this change.
- [ ] A bug fix comes with a test that fails without it.
- [ ] User-visible changes have an entry under `Unreleased` in `CHANGELOG.md`.
- [ ] A new command for the interface has a method of the same name in `demo/runtime/backend.ts`.
- [ ] Documents that the change made stale are updated here: the three READMEs together, `ARCHITECTURE.md`, `DESIGN.md`, and the notes in `docs/` and `docs/development/`.
- [ ] The change contains no API key, token, or private conversation content, in code, test data or screenshots.

<!-- If you care how you are named when a release credits your work, or do not want to be named, say so here or in a comment. GOVERNANCE.md has the rule. -->
