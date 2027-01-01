#!/usr/bin/env python3
"""Runs every Python and browser suite, each in its own throwaway home directory.

    npm run build
    python3 tests/run_all.py                          # everything
    python3 tests/run_all.py skills_ssh.py            # only the named suites

DERMES_BROWSER_CHANNEL picks the browser (see browser_support.launch).
DERMES_SCREENSHOTS names a folder for screenshots and one log per suite.
"""
from pathlib import Path
from tempfile import TemporaryDirectory
import os
import signal
import site
import subprocess
import sys
import time

TESTS = Path(__file__).resolve().parent
ROOT = TESTS.parent
LIMIT_SECONDS = 90

SUITES = [
    "test_i18n_coverage.py",
    "run_all_selftest.py",
    "test_docs.py",
    "test_render_homebrew_cask.py",
    "skills_ssh.py",
    "providers_ssh.py",
    "providers_browser.py",
    "security_browser.py",
    "workspace_browser.py",
    "session_browser.py",
    "instant_switching_browser.py",
    "compute_browser.py",
    "model_switch_browser.py",
    "cron_browser.py",
    "skills_browser.py",
    "context_refs_browser.py",
    "rollback_browser.py",
    "subagents_browser.py",
    "context_browser.py",
    "settings_browser.py",
    "find_browser.py",
    "artifacts_browser.py",
    "native_experience_browser.py",
    "keychain_browser.py",
    "updates_browser.py",
    "editorial_craft_browser.py",
    "visual_diff_craft_browser.py",
    "perf_storage_search_browser.py",
    "onboarding_browser.py",
    "focus_browser.py",
    "agentic_ux_browser.py",
    "showcase_browser.py",
    # Starts its own dev server instead of serving dist/
    "demo_browser.py",
]


def browsers_path():
    """Playwright looks for its browsers below HOME, which the suites do not share with the user."""
    configured = os.environ.get("PLAYWRIGHT_BROWSERS_PATH")
    if configured:
        # "0" means "inside the Playwright package", not a folder
        return configured if configured == "0" else str(Path(configured).resolve())
    if sys.platform == "darwin":
        cache = Path.home() / "Library/Caches"
    elif sys.platform == "win32":
        cache = Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData/Local")
    else:
        cache = Path(os.environ.get("XDG_CACHE_HOME") or Path.home() / ".cache")
    return str(cache / "ms-playwright")


def sandbox_env(sandbox):
    env = dict(os.environ)
    for name, folder in {
        "HOME": "home",
        "HERMES_HOME": "home/.hermes",
        "XDG_CONFIG_HOME": "home/.config",
        "XDG_CACHE_HOME": "home/.cache",
        "XDG_DATA_HOME": "home/.local/share",
        "XDG_STATE_HOME": "home/.local/state",
        "TMPDIR": "tmp",
    }.items():
        path = Path(sandbox) / folder
        path.mkdir(parents=True, exist_ok=True)
        env[name] = str(path)
    env["PLAYWRIGHT_BROWSERS_PATH"] = browsers_path()
    # Packages from `pip install --user` are also found through HOME
    env["PYTHONUSERBASE"] = site.getuserbase()
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    env["PYTHONUNBUFFERED"] = "1"
    return env


def stop(process):
    """Ends a suite together with the browser driver it started."""
    for sig in (signal.SIGTERM, signal.SIGKILL):
        try:
            os.killpg(process.pid, sig)
        except (ProcessLookupError, PermissionError):
            pass
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            continue
        # The driver gets a moment to close its browser before the second signal
        time.sleep(1)


def run_suite(script, limit=LIMIT_SECONDS, logs=None):
    """Returns None when the suite passes, otherwise the reason it failed."""
    if not script.is_file():
        return "file is missing"
    with TemporaryDirectory(prefix="dermes-", ignore_cleanup_errors=True) as sandbox:
        log = Path(logs or sandbox) / (script.stem + ".log")
        # Output goes to a file: a pipe would stay open as long as any stray child process lives
        with log.open("wb") as output:
            process = subprocess.Popen(
                [sys.executable, "-B", str(script)], cwd=ROOT, env=sandbox_env(sandbox),
                stdin=subprocess.DEVNULL, stdout=output, stderr=subprocess.STDOUT, start_new_session=True)
            try:
                code = process.wait(timeout=limit)
                reason = f"exit code {code}" if code else None
            except subprocess.TimeoutExpired:
                reason = f"timed out after {limit:g}s"
            finally:
                if process.poll() is None:
                    stop(process)
        print(log.read_text(encoding="utf-8", errors="replace"), end="", flush=True)
        return reason


def run_all(scripts, limit=LIMIT_SECONDS, logs=None):
    failures = {}
    for script in scripts:
        print(f"==> {script.name}", flush=True)
        start = time.monotonic()
        reason = run_suite(script, limit, logs)
        elapsed = time.monotonic() - start
        if reason:
            failures[script.name] = reason
        print(f"{'FAIL' if reason else 'PASS'}: {script.name} ({elapsed:.1f}s){' ' + reason if reason else ''}",
              flush=True)
    if failures:
        print(f"\nFailed {len(failures)} of {len(scripts)}:")
        for name, reason in failures.items():
            print(f"  {name}: {reason}")
    else:
        print(f"\nAll {len(scripts)} suites passed.")
    return failures


def main(names):
    unlisted = {path.name for path in TESTS.glob("*_browser.py")} - set(SUITES)
    if unlisted:
        print("Not listed in SUITES:", ", ".join(sorted(unlisted)), file=sys.stderr)
        return 1
    unknown = set(names) - set(SUITES)
    if unknown:
        print("Unknown suites:", ", ".join(sorted(unknown)), file=sys.stderr)
        return 1
    if not (ROOT / "dist/index.html").is_file():
        print("dist/index.html is missing. Run `npm run build` first.", file=sys.stderr)
        return 1
    logs = os.environ.get("DERMES_SCREENSHOTS")
    if logs:
        # Suites run from the repository root, so a relative path has to be settled here
        logs = os.environ["DERMES_SCREENSHOTS"] = str(Path(logs).resolve())
        Path(logs).mkdir(parents=True, exist_ok=True)
    scripts = [TESTS / name for name in SUITES if not names or name in names]
    return 1 if run_all(scripts, logs=logs) else 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
