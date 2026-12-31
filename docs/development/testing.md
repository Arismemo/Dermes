# Testing

The checks are arranged in tiers. Each tier needs more than the one before it and proves more. All of them run without Hermes, without an API key and without a network connection, so anyone with a fork of the repository can run them.

## The tiers

| Tier | Command | Needs | Proves | Time |
| --- | --- | --- | --- | --- |
| 0 | `npm run demo` | Node.js 22.18 or later, a browser | The interface works against a scripted backend | Starts in seconds |
| 1 | `npm run check` | Node.js 22.18 or later | The types are right, the logic of the interface is right, and the demo is isolated | About 3 seconds |
| 2 | `npm run build`, then `python3 tests/run_all.py` | Node.js 22.18 or later, Python 3.10 or later, Chrome or Playwright's Chromium | The interface behaves in a real browser | Each suite is limited to 90 seconds |
| 3 | `cargo check --all-targets` and `cargo test`, run in `src-tauri/` | A Rust toolchain, and `dist/` from the build | The backend behaves against mock servers | Depends on the toolchain cache |
| 4 | `npm run tauri dev` | macOS, a Rust toolchain, Hermes | The app works against a real agent | Minutes for the first build |

`npm run check` runs the type check and then `npm test`. `npm test` uses the test runner built into Node.js on the tests in `src/lib/` and in `demo/`. Node runs TypeScript files directly, which is why the tests import them without a build step.

Tier 2 serves the built app from `dist/` and puts a stand-in for the Tauri bridge in front of it, so the suites see the packaged page in a real browser. `npm run build` has to come before the Rust checks as well: the Rust build embeds `dist/` and fails without it.

`npm run test:browser` is `python3 tests/run_all.py` without a suite name. Despite the name, it runs every suite in `SUITES`: the Python checks, the SSH suites and the browser suites. It does not replace the rest of tier 2. `npm ci` and `npm run build` come first, and it runs neither the type check, `npm test` nor cargo. It calls the `python3` on the `PATH`, so the virtual environment from the next section has to be active: it has to be Python 3.10 or later with Playwright and PyYAML, and a browser as in the table. File names after `--` are passed on: `npm run test:browser -- demo_browser.py`.

CI runs the type check, the logic tests and the build first, then the Rust checks, then the browser suites. That is tiers 1 to 3, on every pull request and on every push to `main`. The table in [CONTRIBUTING.md](../../CONTRIBUTING.md#verify-your-change) names the suites to run for each area of the interface.

## Verifying a fork that has no private credentials

Nothing in the repository needs a token, a key or a machine of your own to be checked. The Python packages go into a virtual environment outside the repository, which also works where the system Python refuses to install packages into itself. Run the commands in order and stop at the first failure:

```sh
npm ci
npx tsc --noEmit
npm test
npm run build
python3 -m venv ~/.venvs/dermes   # outside the repository, once
source ~/.venvs/dermes/bin/activate
python -m pip install playwright pyyaml
python3 tests/run_all.py          # uses installed Chrome, or: python3 -m playwright install chromium
cd src-tauri
cargo check --all-targets
cargo test
```

| Step | A good run looks like |
| --- | --- |
| `npm ci` | Installs from `package-lock.json`. No login is needed. |
| `npx tsc --noEmit` | Prints nothing. |
| `npm test` | Ends with `# pass` and `# fail 0`. |
| `npm run build` | Writes `dist/`. One warning about a large chunk is expected. |
| The three Python lines | A virtual environment outside the repository, with Playwright and PyYAML installed into it. |
| `python3 tests/run_all.py` | Ends with `All N suites passed.` |
| `cargo check`, `cargo test` | Every test passes. The tests start their own mock HTTP servers and use a stand-in for the Keychain. |

The browser suites run each in a temporary home directory. They never read `~/.config/dermes`, `~/.hermes` or the Keychain of the account that runs them.

To look at the interface instead of only testing it, `npm run demo` needs nothing but Node.js (see [demo.md](demo.md)). It does not read those files either.

### What this does not prove

- That a real Hermes gateway or API server accepts what the app sends. The mock servers follow the documented protocol; the real one decides.
- That a model gives useful answers.
- That the packaged app starts, signs and updates correctly. That is checked by the release workflow and by installing a build.
- That the backend builds anywhere except macOS. It uses the macOS Keychain and Unix file interfaces today.

Tiers 0 and 1 work on any system that runs a recent Node.js. The browser suites need Chrome or Playwright's Chromium, and CI exercises them on macOS only.

## Where a test goes

| The change is | Put its test |
| --- | --- |
| Logic with no React, under `src/lib/` | Next to it, in `src/lib/<name>.test.mjs`, with `node:test` and `node:assert/strict` |
| A new command the interface calls | In the demo: `demo/runtime/backend.ts` gets a method of the same name, and `demo/runtime.test.mjs` fails until it has one |
| Behaviour in a dialogue, the command palette or the composer | In a browser suite under `tests/`, built on the stand-ins in `session_browser.py` and `compute_browser.py` |
| Something the demo answers or streams | In `demo/runtime.test.mjs`, or in `tests/demo_browser.py` when it is about what the page shows |
| A README, a link or a version number | In `tests/test_docs.py` |

Fix a bug together with a test that fails without the fix, in the same commit.

A new browser suite has to be added to `SUITES` in `tests/run_all.py`. The runner refuses to start while a `*_browser.py` file is missing from that list, so a suite cannot be forgotten. Every suite must finish within 90 seconds.

## When something does not run

- **`tests/run_all.py` needs Python 3.10 or later** and complains about `ignore_cleanup_errors` on an older one. It also needs `dist/index.html`, which `npm run build` writes.
- **The browser suites use installed Chrome.** Without it they use Playwright's Chromium, which `python3 -m playwright install chromium` downloads. `DERMES_BROWSER_CHANNEL` picks another browser.
- **Vite allows one dev server per project.** `npm run demo` is exempt from that rule, so it runs next to `npm run dev`. A second `npm run dev` is refused; stop the first one.
- **`npm run demo` prints a different port** when 1430 is taken. Open the address it prints.
- **A browser suite takes longer than expected on some machines.** Chrome there needs about 25 seconds to exit after it has been open for 20 seconds or more, with any page, not only the demo's. The suite still passes. The demo suite takes about 36 seconds in a fresh home directory on such a machine.
