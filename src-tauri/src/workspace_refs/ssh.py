"""Read-only workspace helper. Fixed program, UTF-8 JSON stdin, no shell data interpolation."""
import contextlib
import json
import os
import stat
import signal
import subprocess
import sys
import time
from collections import deque

request = json.load(sys.stdin)
ignored = set(request["ignored"])
single = request["single"]
total = request["total"]
directory = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
home = os.path.realpath(os.environ.get("HERMES_HOME") or os.path.expanduser("~/.hermes"))
if os.path.basename(os.path.dirname(home)) == "profiles":
    home = os.path.dirname(os.path.dirname(home))
bot = request["bot"]
profile = home if bot == "default" else os.path.join(home, "profiles", bot)
if profile != request["profile"] or os.path.realpath(profile) != profile or not os.path.isdir(profile):
    sys.exit(2)


def protected(name):
    name = name.strip().lower()
    return (name in ignored or name == ".env" or
            (name.startswith(".env.") and name not in (".env.example", ".env.sample", ".env.template")) or
            name.endswith((".pem", ".key", ".p12", ".pfx", ".keystore")))


def valid(path):
    full = os.path.join(root, path)
    return (full != home and not full.startswith(home + "/") and
            len(path.encode()) <= 1024 and ".." not in path and
            all(part and part != "." and not protected(part) and
                all(ch.isalnum() or ch in "_.-" for ch in part) for part in path.split("/")))


def root_path(raw):
    if raw.startswith("~/"):
        raw = os.path.expanduser(raw)
    path = raw.rstrip("/")
    if (not path.startswith("/") or path.startswith("//") or
            any(part in ("", ".", "..") or protected(part) for part in path[1:].split("/")) or
            any(ord(c) < 32 for c in path) or os.path.realpath(path) != path or
            path == home or path.startswith(home + "/") or not os.path.isdir(path)):
        raise ValueError("root")
    return path


root = root_path(request["dir"])
if request.get("cwd") is not None and root != request["cwd"]:
    sys.exit(3)


@contextlib.contextmanager
def below(path):
    fd = os.dup(root_fd)
    try:
        if path:
            if not valid(path):
                raise ValueError("path")
            for part in path.split("/"):
                child = os.open(part, directory, dir_fd=fd)
                os.close(fd)
                fd = child
        yield fd
    finally:
        os.close(fd)


def inspect(path, read=False):
    if not valid(path):
        raise ValueError("path")
    parent, _, name = path.rpartition("/")
    with below(parent) as fd:
        meta = os.stat(name, dir_fd=fd, follow_symlinks=False)
        if stat.S_ISDIR(meta.st_mode):
            return True, None
        if not stat.S_ISREG(meta.st_mode) or meta.st_nlink != 1 or meta.st_size > single:
            raise ValueError("type")
        if not read:
            return False, None
        file_fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
        with os.fdopen(file_fd, "rb") as stream:
            opened = os.fstat(file_fd)
            if not os.path.samestat(meta, opened) or opened.st_nlink != 1:
                raise ValueError("changed")
            data = stream.read(single + 1)
        if len(data) > single or b"\0" in data:
            raise ValueError("binary")
        return False, data.decode()


def scan(query):
    pending = deque([query.rpartition("/")[0]])
    needle = query.lower()
    hits = []
    count = 0
    deadline = time.monotonic() + 0.15
    while pending and count < 5000 and time.monotonic() < deadline:
        current = pending.popleft()
        with contextlib.suppress(OSError, ValueError), below(current) as fd, os.scandir(fd) as entries:
            for entry in entries:
                if count >= 5000 or time.monotonic() >= deadline:
                    break
                count += 1
                path = os.path.join(current, entry.name)
                if not valid(path):
                    continue
                if entry.is_dir(follow_symlinks=False):
                    pending.append(path)
                if needle in path.lower():
                    key = (not path.lower().startswith(needle), len(path), path)
                    if len(hits) < 8 or key < hits[-1]:
                        with contextlib.suppress(OSError, ValueError):
                            inspect(path)
                            hits.append(key)
                            hits.sort()
                            del hits[8:]
    return [key[2] for key in hits]


def git(args, limit=4194304):
    env = dict(PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin", GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL="/dev/null",
               GIT_OPTIONAL_LOCKS="0", GIT_NO_LAZY_FETCH="1", GIT_TERMINAL_PROMPT="0")
    cmd = ["git", "--literal-pathspecs", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null"]
    with subprocess.Popen(cmd + args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, env=env) as proc:
        try:
            data = proc.stdout.read(limit + 1)
        except TimeoutError:
            proc.kill()
            raise
        if len(data) > limit:
            proc.kill()
            raise ValueError("size")
        if proc.wait() or b"\0" in data and "-z" not in args:
            raise ValueError("git")
        return data.decode()


def patch():
    # As on the client, inspect index metadata first. Never produce a
    # repository-wide patch, invoke a filter, or ask Git to detect renames.
    os.fchdir(root_fd)
    config = git(["config", "--name-only", "--list", "-z"])
    if any(k.startswith("filter.") and k.endswith((".clean", ".process", ".smudge")) for k in config.split("\0")):
        raise ValueError("filter")
    prefix = git(["rev-parse", "--show-prefix"], 4096).rstrip("\n")
    staged = git(["diff-index", "--cached", "--no-renames", "--raw", "--no-abbrev",
                  "--no-relative", "-z", "HEAD", "--"]).split("\0")
    unsafe_delete = False
    objects, changes = set(), {}
    for i in range(0, len(staged) - 1, 2):
        _, _, old, new, status = staged[i].split()
        path = staged[i+1]
        if path.startswith(prefix) and valid(path[len(prefix):]):
            changes[path[len(prefix):]] = old, new, status
        else:
            unsafe_delete |= status == "D"
            objects.update(oid for oid in (old, new) if oid.strip("0"))
    blocked = {p for p, (old, new, status) in changes.items()
               if old in objects or new in objects or (unsafe_delete and status == "A")}
    names = git(["ls-files", "--cached", "--with-tree=HEAD", "-z", "--", "."])
    paths = []
    for path in names.split("\0"):
        if path in blocked or not valid(path):
            continue
        try:
            if inspect(path)[0]:
                continue
        except FileNotFoundError:
            pass  # tracked deletion
        except (OSError, ValueError):
            continue
        paths.append(path)
    result = ""
    for start in range(0, len(paths), 128):
        result += git(["diff", "HEAD", "--relative", "--no-color", "--no-ext-diff", "--no-textconv",
                       "--no-renames", "--ignore-submodules=all", "--"] + paths[start:start+128],
                      single - len(result.encode()))
    return result


def expand():
    blocks, skipped, used = [], 0, 0
    diff = ""
    if request["diff"]:
        def timed_out(*_):
            raise TimeoutError()

        signal.signal(signal.SIGALRM, timed_out)
        signal.alarm(3)
        try:
            diff = patch()
        except (OSError, ValueError):
            pass
        finally:
            signal.alarm(0)
        if not diff:
            skipped += 1
        used += len(diff.encode())
    for label in request["files"][:32]:
        path = label[:-1] if label.endswith("/") else label
        try:
            folder, content = inspect(path, read=True)
            if folder:
                content = "\n".join(scan(path + "/"))
            size = len(content.encode())
            if size + used > total:
                raise ValueError("budget")
            blocks.append(dict(label=label, folder=folder, text=content))
            used += size
        except (OSError, ValueError):
            skipped += 1
    return dict(blocks=blocks, diff=diff, skipped=skipped)


def run():
    if request["op"] == "expand":
        return expand()
    query = request["query"]
    if query and not valid(query[:-1] if query.endswith("/") else query):
        raise ValueError("query")
    with below(query.rpartition("/")[0]):
        pass
    if request["op"] == "verify":
        return root
    paths = request.get("paths")
    if paths is None:
        paths = scan(query)
    items = []
    for path in paths[:30]:
        with contextlib.suppress(OSError, ValueError):
            folder, _ = inspect(path)
            items.append(dict(relativePath=path + ("/" if folder else ""), isDir=folder))
    return items[:8]


root_fd = os.open("/", directory)
for component in root[1:].split("/"):
    next_fd = os.open(component, directory, dir_fd=root_fd)
    os.close(root_fd)
    root_fd = next_fd
print(json.dumps(run(), ensure_ascii=False))
