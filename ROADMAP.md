# Roadmap

Dermes does not publish a schedule. A release comes out when a change is ready, and nothing on this page is a promise of a date or of a feature. The roadmap sorts work into four states, so that a contributor can see what is worth picking up and what is not.

Dermes is built for macOS first, and versions for other systems have no schedule. Hermes can run on another machine and be reached from the Mac over SSH or HTTP.

| State | Meaning | For a contributor |
| --- | --- | --- |
| Shipped | Part of a release. | Read it as a summary of what exists. |
| Intended | The direction is decided. The work may not have started. | Good to pick up. Open an issue before you write code. |
| Open question | A known limit with more than one reasonable next step, and no decision yet. | Argue for one on an issue. Do not write the code first. |
| Not planned | Not being worked on, by a decision that stands for now. | A pull request for it is declined. An issue that shows what changed can reopen it. |

Status as of Dermes 1.3.1. The [changelog](CHANGELOG.md) has the detail of every release.

## Shipped

- Conversations. Streaming replies with stop and steer. Approvals and questions from the agent appear inline and in order. The execution trace shows reasoning, tool steps and delegated agents. A question can be edited to compare answers, and a conversation can be forked from a reply. Roundtables bring two to four agents into one discussion. Conversations can be archived, deleted and exported to Markdown with keys left out.
- Agents and compute. The Hermes profiles of a node appear as agents, each with its own identity, model, skills, memory and scheduled jobs in the inspector (`⌘I`). Compute Lens (`⌘M`) picks a provider, a model and a reasoning level. Provider and model management for Gateway agents sits in settings.
- Work on files. A conversation can be bound to a working directory, and `@file`, `@folder` and `@diff` bring project content into the message on a local or SSH Gateway connection; an HTTP node cannot read files. On a supported Gateway, `/rollback` reviews the checkpoints of the directory and restores one after a second confirmation. `/ctx` shows what fills the context window and can request compression.
- Reading and search. Find in the open conversation (`⌘F`) and full-text search from the palette. Light and dark appearance, a warm paper surface, an optional serif for replies and three reading sizes. Images open in a lightbox, and tables can be copied as TSV or Markdown.
- macOS. Optional storage of keys in the Keychain, SSH tunnels to remote nodes, Quick Look for local files, background notifications, `dermes://` and `hermes://` links, and an update check on request.
- Languages. The interface is complete in English, Simplified Chinese and Japanese, and the README exists in the same three.
- Delivery. Apple Silicon and Intel builds from one workflow, checksums, and a Homebrew cask that the workflow renders. CI runs the type check, the unit tests of both sides and the browser suites on every pull request.
- Contributors. The guides in this repository: how to [contribute](CONTRIBUTING.md), how decisions are made in [GOVERNANCE.md](GOVERNANCE.md), the [design rules](DESIGN.md) and the [architecture overview](ARCHITECTURE.md). A browser demo, `npm run demo`, shows the interface without a Hermes installation, and the notes in [docs/development/](docs/development/README.md) cover the demo, the checks and working in parallel.

## Intended

- Publish the Homebrew tap. The release workflow already renders the cask and syncs it to `Arismemo/homebrew-tap` when a stable release is published and the token is configured. The tap is not public yet, so the README shows the `brew` commands as a reference and points to the disk images for now.

That is the only feature the repository itself commits to. A proposal that is not on this page is welcome as an issue, and it becomes intended when a maintainer says so there and this page is updated.

Four directions beside the features are open to every contributor. None of them ends, and the first steps need no decision from a maintainer.

- Accessibility. The interface marks warnings and errors so that they are announced, shows a focus ring for keyboard use, returns the focus after a dialog closes, follows the system's reduced-motion setting, and sets the language of the document to the language of the interface. `focus_browser.py` covers the focus behavior and `settings_browser.py` the document language. Wanted: a pass over every surface with VoiceOver or another screen reader, reports of what is read wrongly or not at all, and fixes that come with them. One gap is known: the close button of the roundtable dialog has no label for assistive technology.
- Languages. The interface and the README exist in Simplified Chinese, English and Japanese. Wanted: corrections from people who use English or Japanese every day, one term for one thing across the interface, and a check of each surface in all three languages at the smallest window size, where an English or Japanese string can be longer than the Chinese one. A new language is a long commitment, because the type check fails when one string is missing in it. Open an issue before starting one.
- Documentation. Wanted: corrections to anything unclear or no longer true in the READMEs, the guides and the notes in [`docs/`](docs/); a paragraph for a problem that more than one person runs into; and screenshots of the current interface. The three READMEs change together, and `tests/test_docs.py` compares their structure.
- Compatibility checks. Dermes requires macOS 11 or later and is tested against Hermes Agent v1.1.1. CI runs the suites on one macOS version in Chromium, while the app itself uses the system WebKit. Wanted: results from other macOS versions, from an Intel Mac, from other Hermes versions and from nodes on other systems. Run the full list in [CONTRIBUTING.md](CONTRIBUTING.md#verify-your-change) or try a released build, then send the [compatibility report form](https://github.com/Arismemo/Dermes/issues/new?template=compatibility_report.yml) when all of it or most of it worked. A setup that works is as worth reporting as one that fails. When something breaks, the [bug report form](https://github.com/Arismemo/Dermes/issues/new?template=bug_report.yml) is the right one.

## Open questions

- Intel Macs. Both builds are produced on Apple Silicon. The Intel build is cross-compiled and has not been tested on Intel hardware, which the README says next to the download. Whether each release is verified on Intel hardware before it is published is not decided. Results from an Intel Mac are welcome meanwhile, under "Compatibility checks" above.
- Signing and notarization. Releases are ad-hoc signed and not notarized, so macOS asks for confirmation the first time the app opens. A Developer ID certificate and notarization would remove that step. They need a paid Apple developer identity and change the release process, and no decision has been made.
- The language of the design notes. The numbered notes in [`docs/`](docs/) record the design of every version and are written in Chinese. `ARCHITECTURE.md` and `DESIGN.md` give the English summary, and the newer notes in [`docs/development/`](docs/development/README.md) are written in English. Whether the numbered notes are translated, or stay as they were written, is open.

## Not planned

The seven items below were set aside in the design notes of v0.6 ([`docs/15-V06-DESIGN.md`](docs/15-V06-DESIGN.md)), and they still match the product at 1.3.1. They follow from the first principle in [DESIGN.md](DESIGN.md): the conversation is the product. Hermes works on files; Dermes lets you watch, review and undo that work.

- A file tree inside the window.
- A terminal emulator of its own.
- A side-by-side preview of web pages or office documents.
- A graphical client for committing and pushing.
- Forms for pairing Hermes with chat platforms such as Telegram or Discord.
- Desktop plugins and pixel pets.
- A predictor of the next question that spends tokens on every turn.

That is the position as it stands, not a permanent one. An item is reopened by an argument on an issue that a maintainer accepts, and this page is then updated before the work starts.

## How this list changes

An item moves between states when a maintainer says so on the issue that discussed it. The move is made on this page in the same pull request as the decision, or before the work starts.
