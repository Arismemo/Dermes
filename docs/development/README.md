# Developing Dermes

| Document | Read it to |
| --- | --- |
| [demo.md](demo.md) | See the interface working without Hermes, without Rust and without an API key |
| [testing.md](testing.md) | Know which check to run for a change, and how to verify a fork that has no private credentials |
| [collaboration-audit.md](collaboration-audit.md) | Know where changes made in parallel collide, with the evidence and what to do about it |

[ARCHITECTURE.md](../../ARCHITECTURE.md) explains how the web view and the Rust backend fit together. [CONTRIBUTING.md](../../CONTRIBUTING.md) covers the development setup, the conventions and the pull request flow, [GOVERNANCE.md](../../GOVERNANCE.md) who decides and how contributions are credited, and [DESIGN.md](../../DESIGN.md) the rules of the interface. The numbered documents in `docs/` record how each version was designed and built.

## Three ways in

| You want to | Run | You need | Time |
| --- | --- | --- | --- |
| Click through the app | `npm ci` and `npm run demo`, then open http://127.0.0.1:1430 | Node.js 22.18 or later and a browser | Under a minute |
| Check a change to the interface or its logic | `npm ci` and `npm run check` | Node.js 22.18 or later | About 3 seconds |
| Run the app against a real agent | `npm ci` and `npm run tauri dev` | macOS, a Rust toolchain and Hermes | A few minutes for the first build |

The demo is the shortest path for anyone who wants to look at the code and see what it does. It starts the real interface with a scripted stand-in for the backend, so it needs nothing that is private to this machine: no API key, no Hermes installation, no network access. Everything it shows is made up and can be reset from the page.
