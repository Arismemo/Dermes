<!-- Describe the change below. Remove the sections that do not apply. -->

## What changed

<!-- What this pull request does and why it is needed. Link the issue it addresses. -->

## How it was verified

<!-- The commands you ran and what you observed, including any manual steps against a debug build or a real API server. Attach a screenshot for interface changes. -->

## Checklist

- [ ] Commit subjects follow the repo's format (`类型: 摘要`).
- [ ] `npx tsc --noEmit` passes
- [ ] `npm test` passes
- [ ] `npm run build` passes
- [ ] `cargo check --all-targets` passes in `src-tauri`
- [ ] `cargo test` passes in `src-tauri`
- [ ] A bug fix comes with a test that fails without it
- [ ] User-visible changes have an entry under `Unreleased` in `CHANGELOG.md`
- [ ] Design documents in `docs/` are updated where the change makes them stale
- [ ] The change contains no API key, token, or private conversation content
