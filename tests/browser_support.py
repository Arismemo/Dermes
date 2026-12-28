"""Shared pieces of the browser suites: browser choice, static server and failure screenshots."""
from contextlib import contextmanager
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import json
import os
import re
import sys

from playwright.sync_api import Error

ROOT = Path(__file__).resolve().parents[1]
CSP = json.loads((ROOT / "src-tauri/tauri.conf.json").read_text(encoding="utf-8"))["app"]["security"]["csp"]


class Server(ThreadingHTTPServer):
    # A page opens about six connections at once. The default queue of 5 now and then resets one on a
    # busy machine, and the page then runs without its stylesheet or a script.
    request_queue_size = 128


class Quiet(SimpleHTTPRequestHandler):
    """Serves dist/ with the packaged app's policy. Playwright's wait_for_function needs eval in the page,
    so that one source is added here. security_browser.py runs under the exact policy."""

    policy = CSP.replace("script-src 'self'", "script-src 'self' 'unsafe-eval'")

    def end_headers(self):
        self.send_header("Content-Security-Policy", self.policy)
        super().end_headers()

    def log_message(self, *args):
        pass


def launch(pw):
    """DERMES_BROWSER_CHANNEL picks the browser: "chromium" is Playwright's own build, anything else is a
    channel name such as "chrome". Unset means installed Chrome, or Playwright's Chromium without it.
    A channel that was asked for by name never falls back, so a run cannot test another browser unnoticed."""
    channel = os.environ.get("DERMES_BROWSER_CHANNEL", "").strip()
    if channel == "chromium":
        return pw.chromium.launch(headless=True)
    try:
        return pw.chromium.launch(channel=channel or "chrome", headless=True)
    except Error as error:
        # Only a missing Chrome is a reason to switch. A crash on start has to stay visible.
        if channel or "is not found at" not in str(error):
            raise
        return pw.chromium.launch(headless=True)


@contextmanager
def open_browser(pw):
    browser = launch(pw)
    print("Browser:", browser.version, flush=True)
    try:
        yield browser
    except Exception:
        capture(browser)
        raise
    finally:
        browser.close()


def capture(browser):
    """Saves every page still open when a suite fails. Must not hide the failure itself."""
    root = os.environ.get("DERMES_SCREENSHOTS")
    if not root:
        return
    suite = re.sub(r"\W+", "-", Path(sys.argv[0]).stem)
    pages = [page for context in browser.contexts for page in context.pages]
    for index, page in enumerate(pages):
        try:
            page.screenshot(path=Path(root) / f"{suite}-failure-{index}.png", animations="disabled", timeout=5000)
        except Error as error:
            print("No failure screenshot:", str(error).splitlines()[0], file=sys.stderr)
