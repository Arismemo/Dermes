# Collaboration audit: where parallel changes collide

Several people changing Dermes at the same time meet in a few files. This note shows which ones, with numbers from the repository's own history, and suggests what to do about them. It changes nothing by itself. The suggestions at the end are for whoever plans the work.

## How the numbers were taken

Everything below is measured on the history up to release v1.3.1 (commit `895d395`): 138 commits that changed something, 20 merge commits and 4 authors.

- **Changes**: how many commits changed a file.
- **Changed together with**: how many commits changed two files at once. Two files that are always changed together are one piece of work that happens to live in two places.
- **Resolved by hand**: in how many merges a file differs from both of its parents. That happens when two branches changed the same lines and somebody combined them.

The line counts are from the release itself. The conclusions about why files change together come from reading the code.

## Findings

### 1. `src/App.tsx` is where the features meet

| | |
| --- | --- |
| Size | 724 lines |
| Changes | 54, the most of any file |
| Changed together with | `src-tauri/src/lib.rs` 31, `Composer.tsx` 27, `CommandPalette.tsx` 24, `MessageItem.tsx` 23, `src/types.ts` 22, `src/lib/i18n.ts` 11 |
| Resolved by hand | 2 merges |

`App.tsx` holds what is open (node, agent, conversation, overlay) and connects the hooks in `src/hooks/` to the overlays. A feature that changes what can be open, or adds an overlay, edits it. That is why almost everything else is changed with it.

### 2. `src-tauri/src/lib.rs` mirrors it

| | |
| --- | --- |
| Size | 1838 lines |
| Changes | 42 |
| Contents | 44 of the 83 commands, the registry of active streams, the shared `AppState` |
| Changed together with | `src/App.tsx` 31 |
| Resolved by hand | 2 merges |

A command is registered in one list in this file, whatever module defines it. The list grows at the end, and two branches that both add a command both append to it.

### 3. The three-language text tables

| File | Size | Changes |
| --- | --- | --- |
| `src/lib/i18n.ts` | 1187 lines | 13 |
| `src/lib/strings/` (11 files) | | 17, of which 12 also changed `App.tsx` and 8 `SettingsModal.tsx` |

Every feature has text, and the rule is that text exists in Chinese, English and Japanese. So every feature edits these tables, and an edit in the middle of a block conflicts with any other edit in the same block.

### 4. `src/index.css`

405 lines, changed in 14 commits. Most styling is Tailwind utilities written on the components. What is in this file is global: theme tokens, scrollbars, the prose styles of messages, animations. Two features that add a global rule at the same place conflict.

### 5. The gateway code in Rust is the busiest backend area

| File | Size | Changes | Resolved by hand |
| --- | --- | --- | --- |
| `native_gateway.rs` | 1747 lines | 20 | 4 merges, more than any other file |
| `native_gateway/` | 3505 lines | 18 | |
| `hermes.rs`, later `hermes/` | 2430 lines | 21 | |
| `transport.rs` | 1009 lines | 15 | |
| `management.rs` | 1902 lines, the largest file in the repository | 15 | |

The native gateway speaks the stream protocols for turns, subagents, approvals and checkpoints. Most backend work in the last versions landed here, and several streams were extended at the same time.

### 6. Storage and settings

| File | Size | Changes | Note |
| --- | --- | --- | --- |
| `src-tauri/src/config.rs` | 1374 lines | 14 | Reads and writes nodes |
| `src-tauri/src/thread_store.rs` | 556 lines | 3 | The local history of conversations |
| `src/hooks/useThreadStorage.ts` | 452 lines | 6 | Saves and reopens conversations in the page |
| `src/components/SettingsModal.tsx` | 703 lines | 12 | The unified settings dialog |
| `src/components/settings/` | 1837 lines in 5 files | 7, and 3 for the provider dialog that came before it | Providers and models. `ProvidersPane.tsx` has 1531 lines, the most of any file in the interface |
| `src/components/inspector/` | 1268 lines in 4 files | 8 | Identity, model, skills, memory and routines of an agent |
| `src/lib/providerStudio.ts` | 279 lines | 2 | The logic behind the provider settings, added in v1.3.0 |

The storage code itself changes rarely. Two things around it are fragile:

- **Where files live is decided in many places.** `bots::hermes_home_dir()` is used in 9 files and `config::config_file_path()` in 5, but 13 other places call `dirs::home_dir()` directly: `onboarding.rs`, `tunnel.rs`, `config.rs`, `artifacts.rs`, `archive.rs`, `bots/mod.rs`, `bots/cli.rs`, four places in `skills/files.rs` and two in `hermes/responses.rs`. Moving the data to another place, or pointing a test at a temporary home, has to find all of them.
- **The page keeps state in `localStorage`** under keys that start with `dermes_`: the conversation list, drafts, preferences, the pinned sidebar, the column widths, hidden conversations. Changing what a key holds needs a new suffix and a reader for the old one. `dermes_workspace_widths_v2` next to the other `_v1` keys is that pattern in use.

Settings and the agent inspector are newer than the rest of the interface and change more often. They reach `App.tsx` (they are overlays) and the text tables (they are full of text), so they meet findings 1 and 3.

### 7. Lockfiles and version numbers

| File | Resolved by hand |
| --- | --- |
| `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock` | 3 merges |
| `package.json`, `package-lock.json` | 2 merges |
| `README.md`, `README.zh-CN.md`, `CHANGELOG.md` | 2 merges |

Dependency updates made on two branches, and a line added under `Unreleased` by two features, land on the same lines. The three README files are checked for having the same structure, so a change to one has to be made to all three at once.

## What to do about it

Ordered by how much it helps against how much it costs.

| Priority | Suggestion | Cost | Why it helps |
| --- | --- | --- | --- |
| Now | Agree which line of work owns which files, and keep a branch inside its own area. Wiring in `App.tsx`, the command list in `lib.rs` and text tables are edited last, in a small commit of their own. | None | These are the three places where every line of work meets. Small final commits rebase cleanly. |
| Now | Keep the rule that a command the interface calls has an answer in the demo. `npm test` fails while one is missing. | In place | It keeps the list of commands visible in one file, and a command that is added without its counterpart is caught in three seconds. |
| Next | New text goes into a table of its own under `src/lib/strings/`, as the provider and agent features already do, rather than into `i18n.ts`. The keychain and provider features already work this way. | Small | Removes most of the conflicts in finding 3. |
| Next | A new command is defined in the module that owns the feature. `lib.rs` gets one line in its list. | None | Stops `lib.rs` from growing with every feature. |
| Next | Dependency updates in a branch of their own (commit type `升级`), merged before feature branches are rebased. Changelog lines are added last. | None | Findings 7. |
| When a file is next changed for another reason | Split `management.rs` and `native_gateway.rs` along the endpoints and streams they serve, in a commit that changes nothing else. | Medium | Finding 5. Large files conflict because unrelated changes are a few lines apart. |
| Later | Call the two path helpers everywhere instead of `dirs::home_dir()`. | Small, mechanical | Finding 6. It also lets the tests point the app at a temporary home with one setting. |
| Later | Decide whether the backend should build on systems other than macOS. Today 98 lines carry a `cfg` condition and 35 lines import system interfaces that exist only on Unix. | Large | It sets what outside contributors can check on their own machine. |

## A division that follows from the findings

| Line of work | Owns | Leaves to the others |
| --- | --- | --- |
| Conversations and turns | `src/hooks/` and `src/lib/` for streams, threads, sending; `native_gateway/`, `hermes/`, `transport.rs` | One line each in `App.tsx`, `lib.rs` and the text tables |
| Agents, skills, routines | `bots/`, `skills/`, `memories.rs`, the routines and skills hooks; the agent inspector | Same |
| Settings and providers | `SettingsModal.tsx`, `settings/`, `ProviderStudioModal.tsx`, `providerStudio.ts`, `config.rs`, `providers.rs`, `keychain.rs` | Same |
| Storage and workspace | `thread_store.rs`, `rollback.rs`, `archive.rs`, `workspace_refs/`, `useThreadStorage.ts` | Same |
| Documentation and release | The three README files, `CHANGELOG.md`, `docs/`, `tests/test_docs.py` | Changelog lines from the other lines arrive as text |

Two lines that both need to change `App.tsx` do not have to wait for each other. They only have to keep that change small and make it after everything else on their branch is done.
