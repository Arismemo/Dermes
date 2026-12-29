"""The runner must isolate a suite, and report a timeout, a failure and a missing file without stopping."""
from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path
from tempfile import TemporaryDirectory
import json
import os
import subprocess
import time

import run_all

ISOLATED = ("HOME", "HERMES_HOME", "XDG_CONFIG_HOME", "TMPDIR")

with TemporaryDirectory() as folder:
    folder = Path(folder)

    def suite(name, body):
        path = folder / name
        path.write_text(body, encoding="utf-8")
        return path

    env_file, child_file = folder / "env.json", folder / "child"
    # Leaves a child of its own behind, the way a suite leaves a browser driver
    hang = suite("hang.py", f"""
import subprocess, sys, time
child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
open({str(child_file)!r}, "w").write(str(child.pid))
print("before the hang")
time.sleep(60)
""")
    broken = suite("broken.py", "raise SystemExit(3)")
    passing = suite("passing.py", f"import json, os; json.dump(dict(os.environ), open({str(env_file)!r}, 'w'))")

    output = StringIO()
    start = time.monotonic()
    with redirect_stdout(output):
        failures = run_all.run_all([hang, broken, folder / "absent.py", passing], limit=2)
    assert time.monotonic() - start < 30
    assert failures == {"hang.py": "timed out after 2s", "broken.py": "exit code 3",
                        "absent.py": "file is missing"}, failures
    assert "before the hang" in output.getvalue() and "PASS: passing.py" in output.getvalue()

    child_pid = int(child_file.read_text())
    try:
        os.kill(child_pid, 0)
    except ProcessLookupError:
        pass
    else:
        # A terminated child may still be waiting for its new parent to reap it.
        state = subprocess.run(["ps", "-o", "state=", "-p", str(child_pid)], capture_output=True, text=True)
        if not state.stdout.strip().startswith("Z"):
            try:
                os.kill(child_pid, 0)  # It may have disappeared between kill and ps.
            except ProcessLookupError:
                pass
            else:
                raise AssertionError(f"child {child_pid} of timed out suite is still running: {state.stdout!r}")

    env = json.loads(env_file.read_text())
    homes = {name: env[name] for name in ISOLATED}
    for name, value in homes.items():
        assert value != os.environ.get(name) and "dermes-" in value, (name, value)
        assert not Path(value).exists(), f"{name} was left behind"
    assert env["PLAYWRIGHT_BROWSERS_PATH"] == run_all.browsers_path()
    assert not env["PLAYWRIGHT_BROWSERS_PATH"].startswith(env["HOME"])

print("Isolation, timeout, failure and missing file are reported, and later suites still run")
