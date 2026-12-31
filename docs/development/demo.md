# The browser demo

`npm run demo` opens the real Dermes interface in an ordinary browser with a scripted stand-in for the Rust backend. It is the quickest way to see what the app does, and the only way to do that without a Mac toolchain, a Hermes installation or an API key.

```sh
npm ci
npm run demo
```

Then open the address it prints, which is http://127.0.0.1:1430 unless that port is taken. The demo can run next to `npm run tauri dev`: it has a port and a dependency cache of its own.

## What is real and what is not

| Part | In the demo |
| --- | --- |
| The interface | The real code from `src/`, unchanged, with hot reload. Every component, dialog and shortcut is the one that ships. |
| The backend | A stand-in inside the page answers the commands the interface calls, 81 of the 83 that Rust registers, with made-up data and scripted replies. |
| Exporting, opening a file, showing a folder in Finder, opening a link, system notifications | Recorded in the badge instead of happening. The badge's log says what would have been done. |
| Starting the gateway in Terminal | Switches the demo's node back online. No terminal is opened. |
| SSH nodes | Not available. The command that prepares an SSH folder refuses with a message. |
| The update check | Always reports that the app is current. |

Nothing in the demo is sent to a model. An answer is a fixed script chosen by the wording of the request, and it passes through the same states as a real turn: reasoning, tool calls, a wait for approval, subagents, completion.

## What to try

The badge in the top-left corner lists five of these prompts. Clicking one puts it in the composer.

| Type this | What happens |
| --- | --- |
| `Run the search tests` | The agent asks before running a command. Deny it, and nothing runs. Allow it, and the answer reports the test run. |
| `Check the index, the offline cache and map loading in parallel` | Three subagents run at once. Open the trace, open a subagent, and read its live output, send it a note or stop it. |
| `Should night mode follow the system setting or get its own toggle?` | A question with alternatives gets a clarification card with choices. |
| `/cwd /Projects/trailhead`, then `/code-review @diff` | The agent uses a skill and reads the change in the bound folder. |
| `How accurate is GPS on older phones? I need a report` | The answer points at a report, and a file bar appears below it. |
| `/group` | Start a roundtable. Pick the agents and ask a question; each answer hands the floor to another agent until nobody is addressed. |
| `@sea` after binding the folder | The mention list offers the files of the fictional project. A credentials file such as `@.env` is never offered. |
| `Layout of the download button`, then press Esc while it answers | The turn stops and keeps what was said so far. |
| A note while an answer streams | Typing during a turn and pressing ⌘↵ sends the note to the running agent. The reply confirms that it arrived. |
| `/new` | Starts a new topic. |

Two more pages belong to the demo:

- The **control panel** at `/__demo/control` has five buttons that make the native runtime do something: a routine finishes and lands in the inbox, another app opens a `dermes://` link with a draft, the native menu opens Preferences, the node goes offline, the node comes back. Keep the tab next to the app.
- The **badge** also has a log of the actions that were recorded instead of done, a log of the notifications that were sent while the window was in the background, and **Reset demo data**, which asks for a second click.

Addresses carry a `pace` parameter to change how fast the scripted agents work: `?pace=0.2` is five times faster, `?pace=2` twice as slow. `?demo=reset` does the same as the reset button.

## The made-up world

Everything the demo shows is English and invented. The project is **Trailhead**, a route planner for cyclists:

| | |
| --- | --- |
| Node | Trailhead Studio at `http://dermes-demo.invalid:8642`, reached through the gateway |
| Agents | Hermes (the default), Developer, Editor, Designer, Researcher |
| Conversations | 76, among them weekly research reports, a failed nightly test run and a conversation that is close to its context limit |
| Routines | 6, one of which failed last time and is fixed by allowing the proxy range in Settings |
| Skills | 8: custom, built-in and hub skills |
| Working folder | `/Projects/trailhead` with 14 files |
| Providers | OpenAI and Anthropic with a key saved, a custom provider, and a model picker |

The data lives in the browser's storage for the demo's own address and nowhere else. Reset removes every key of the app and the demo on that address, writes the seed again, and leaves alone anything that is not theirs.

A key typed into the demo is noted as present and never kept, not in storage and not in the badge's log.

## How it is built

```
npm run demo
  demo/vite.config.ts      starts from the app's own Vite configuration
  demo/devServer.ts        a plugin that exists only in the dev server:
                           loads the shim and serves the two small pages
  demo/shim.ts             runs first in the page and installs the IPC bridge
  demo/runtime/backend.ts  answers the commands with the scripted data
  demo/runtime/turns.ts    the scripted turns
  demo/runtime/world.ts    the made-up node, agents, conversations, skills, files
  src/                     the app, unmodified
```

The shim provides `window.__TAURI_INTERNALS__`, which is what the Tauri API calls underneath. The app cannot tell the difference: it calls `invoke` and receives arguments, channels and events in the same shapes Rust sends. The stand-in is why the demo stays honest. A command the interface calls but the stand-in does not answer fails visibly, and a test fails with it.

The demo is a dev-server mode. A production build never includes it: `demo/` is only loaded by the plugin, nothing under `src/` imports it, Tailwind scans only `src/` and `index.html`, and a build through the demo configuration is refused.

## What the tests hold in place

| Guarantee | Checked by |
| --- | --- |
| A production build contains nothing of the demo | `demo/isolation.test.mjs` builds the app into a temporary folder and searches the output |
| A build through the demo configuration is refused | `demo/isolation.test.mjs` |
| Nothing under `src/`, `index.html` or the app's Vite configuration refers to the demo | `demo/isolation.test.mjs` |
| `npm run dev`, `build`, `preview` and `tauri` do not involve the demo | `demo/isolation.test.mjs` |
| `npm run dev` serves the app without the shim | `demo/isolation.test.mjs` starts it and looks |
| The demo server listens on this machine only, forwards nothing and serves no file outside the project | `demo/isolation.test.mjs` |
| The page side has no network or browser-opening calls and imports no Node module. The server side only reads. | `demo/isolation.test.mjs` |
| Every command the interface calls is answered, and nothing else is | `demo/runtime.test.mjs`, against the command list in Rust and the calls in `src/` |
| Typed keys are never kept, a reset removes only what belongs to the app, the data is English and made up | `demo/runtime.test.mjs` |
| The app's own roundtable scheduler gets a full discussion out of the scripted agents | `demo/runtime.test.mjs` |
| In a real browser: no request leaves the demo server's address and no page reports an error | `tests/demo_browser.py`, which starts its own demo server and walks through the flows above |

All of these run in `npm run check`, except the last, which is part of `python3 tests/run_all.py`.

## Limits

- The replies are scripts. A note that arrives while an answer streams is confirmed, but the text above it is not rewritten, and the reply says so.
- The demo shows the interface, not the backend. Nothing it does says whether a Hermes gateway, the Rust code or a real model behaves the same way.
- Stand-in data is replaced only by resetting. A conversation started in the demo stays there until then.

## Changing the demo

| File | Holds |
| --- | --- |
| `demo/world.ts` | The seed: node, agents, conversations, skills, routines, files, the diff. |
| `demo/runtime/backend.ts` | One method per command, the stored state, and the control panel signals. |
| `demo/runtime/turns.ts` | How a request picks a scenario, and the text each scenario streams. |
| `demo/runtime/store.ts`, `demo/runtime/keys.ts` | The stored state, its key, and the rule for what a reset removes. |
| `demo/runtime/badge.ts` | The badge: prompts, logs, reset. |
| `demo/shim.ts`, `demo/runtime/control-page.ts`, `demo/runtime/reset-page.ts` | The bridge, the control panel and the reset page. |
| `demo/devServer.ts`, `demo/vite.config.ts` | The dev-server plugin and its configuration. |
| `demo/runtime.test.mjs`, `demo/isolation.test.mjs` | The logic tests and the isolation tests. |
| `tests/demo_browser.py` | The browser suite. |

To answer a new command, add a method of the same name to `DemoBackend`. `demo/runtime.test.mjs` names the commands that are missing.

To add a scenario, add a rule to `scenarioOf` in `demo/runtime/turns.ts` and a function that streams the turn with the helpers in that file. `close` ends an answer and answers any note that arrived meanwhile. Then add the prompts to the list in `demo/runtime.test.mjs` that checks every answer for English text and made-up addresses.
