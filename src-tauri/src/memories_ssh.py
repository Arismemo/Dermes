"""Fixed SSH memory helper. Request is JSON on stdin; no shell interpolation."""
import sys
sys.path[:] = [p for p in sys.path if p not in ("", ".")]
import fcntl
import hashlib
import json
import os
import re
import stat
from pathlib import Path

LIMIT = 4 * 1024 * 1024
FILES = {"agent": "MEMORY.md", "user": "USER.md"}
NOFOLLOW = getattr(os, "O_NOFOLLOW", 0)
CLOEXEC = getattr(os, "O_CLOEXEC", 0)
DIRECTORY = getattr(os, "O_DIRECTORY", 0)


def check_path(path: Path) -> Path:
    if not path.is_absolute() or ".." in path.parts or path.resolve() != path:
        raise ValueError("invalid_path")
    if path.is_symlink() or any(p.is_symlink() for p in path.parents):
        raise ValueError("invalid_path")
    if path.exists() and not (path.is_dir() or path.is_file()):
        raise ValueError("invalid_path")
    return path


def open_dir(parent_fd: int | None, name: str) -> int:
    flags = os.O_RDONLY | DIRECTORY | NOFOLLOW | CLOEXEC
    return os.open(name, flags, dir_fd=parent_fd)


def compute_revision(bot: str, filename: str, body: str | None) -> str:
    exists = body is not None
    content = body or ""
    h = hashlib.sha256()
    h.update(bot.encode("utf-8"))
    h.update(b"\x00")
    h.update(filename.encode("utf-8"))
    h.update(bytes([1 if exists else 0]))
    h.update(content.encode("utf-8"))
    return h.hexdigest()


def resolve_memories_dir(bot: str, create: bool) -> tuple[int | None, bool]:
    raw_root = Path(os.environ.get("HERMES_HOME") or (Path.home() / ".hermes"))
    if raw_root.parent.name == "profiles":
        raw_root = raw_root.parent.parent
    root = check_path(raw_root)
    if not root.is_dir():
        raise ValueError("invalid_path")
    if bot != "default":
        deleted = root / "profiles" / ".deleted" / bot
        if deleted.is_symlink() or deleted.exists():
            raise ValueError("invalid_path")
        bot_home = check_path(root / "profiles" / bot)
        if not bot_home.is_dir():
            raise ValueError("invalid_path")
        if not any(
            not (bot_home / marker).is_symlink() and (bot_home / marker).is_file()
            for marker in ("config.yaml", "SOUL.md", "profile.yaml")
        ):
            raise ValueError("invalid_path")

    root_fd = open_dir(None, str(root))
    home_fd = root_fd
    try:
        if bot != "default":
            profiles_fd = open_dir(root_fd, "profiles")
            try:
                home_fd = open_dir(profiles_fd, bot)
            finally:
                os.close(profiles_fd)
            os.close(root_fd)

        home_writable = os.access(".", os.W_OK, dir_fd=home_fd)
        try:
            mem_fd = open_dir(home_fd, "memories")
            mem_writable = os.access(".", os.W_OK, dir_fd=mem_fd)
            os.close(home_fd)
            return mem_fd, mem_writable
        except FileNotFoundError:
            if not create:
                os.close(home_fd)
                return None, home_writable
            try:
                os.mkdir("memories", 0o700, dir_fd=home_fd)
            except FileExistsError:
                pass
            mem_fd = open_dir(home_fd, "memories")
            mem_writable = os.access(".", os.W_OK, dir_fd=mem_fd)
            os.close(home_fd)
            return mem_fd, mem_writable
    except Exception:
        try:
            os.close(home_fd)
        except OSError:
            pass
        raise


def read_file_in(mem_fd: int, bot: str, filename: str) -> tuple[str | None, bool]:
    try:
        fd = os.open(filename, os.O_RDONLY | NOFOLLOW | CLOEXEC, dir_fd=mem_fd)
    except FileNotFoundError:
        return None, True
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode) or st.st_nlink != 1:
            raise ValueError("invalid_path")
        if st.st_size > LIMIT:
            raise ValueError("too_large")
        with os.fdopen(fd, "rb", closefd=False) as f:
            raw = f.read(LIMIT + 1)
        if len(raw) > LIMIT:
            raise ValueError("too_large")
        text = raw.decode("utf-8")
        writable = st.st_uid == os.geteuid() and bool(st.st_mode & 0o200)
        return text, writable
    finally:
        try:
            os.close(fd)
        except OSError:
            pass


def run() -> dict:
    req = json.load(sys.stdin)
    bot = req.get("bot")
    kind = req.get("kind")
    action = req.get("action")
    if not isinstance(bot, str) or not re.fullmatch(r"[a-z0-9][a-z0-9_-]*", bot):
        raise ValueError("invalid_bot")
    if kind not in FILES or action not in ("read", "write"):
        raise ValueError("invalid_request")
    filename = FILES[kind]

    if action == "read":
        mem_fd, dir_writable = resolve_memories_dir(bot, create=False)
        if mem_fd is None:
            return {
                "exists": False,
                "content": "",
                "revision": compute_revision(bot, filename, None),
                "can_edit": bool(dir_writable),
            }
        try:
            body, file_writable = read_file_in(mem_fd, bot, filename)
            return {
                "exists": body is not None,
                "content": body or "",
                "revision": compute_revision(bot, filename, body),
                "can_edit": bool(dir_writable and file_writable),
            }
        finally:
            os.close(mem_fd)

    content = req.get("content")
    expected = req.get("expected_revision")
    if not isinstance(content, str) or not isinstance(expected, str):
        raise ValueError("invalid_request")
    encoded = content.encode("utf-8")
    if len(encoded) > LIMIT:
        raise ValueError("too_large")

    mem_fd, dir_writable = resolve_memories_dir(bot, create=True)
    assert mem_fd is not None
    lock_fd = None
    tmp_name = f".{filename}.{os.getpid()}.dermes-partial"
    try:
        if not dir_writable:
            raise ValueError("read_only")
        lock_fd = os.open(
            f"{filename}.lock",
            os.O_RDWR | os.O_CREAT | NOFOLLOW | CLOEXEC,
            0o600,
            dir_fd=mem_fd,
        )
        lock_st = os.fstat(lock_fd)
        if not stat.S_ISREG(lock_st.st_mode) or lock_st.st_nlink != 1:
            raise ValueError("invalid_path")
        try:
            fcntl.flock(lock_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as exc:
            raise ValueError("locked") from exc

        current_body, file_writable = read_file_in(mem_fd, bot, filename)
        if not file_writable:
            raise ValueError("read_only")
        if compute_revision(bot, filename, current_body) != expected:
            raise ValueError("revision_conflict")

        try:
            os.unlink(tmp_name, dir_fd=mem_fd)
        except FileNotFoundError:
            pass
        out_fd = os.open(
            tmp_name,
            os.O_CREAT | os.O_EXCL | os.O_WRONLY | NOFOLLOW | CLOEXEC,
            0o600,
            dir_fd=mem_fd,
        )
        try:
            os.fchmod(out_fd, 0o600)
            view = memoryview(encoded)
            written = 0
            while written < len(view):
                written += os.write(out_fd, view[written:])
            os.fsync(out_fd)
        finally:
            os.close(out_fd)
        os.replace(tmp_name, filename, src_dir_fd=mem_fd, dst_dir_fd=mem_fd)
        return {
            "exists": True,
            "content": content,
            "revision": compute_revision(bot, filename, content),
            "can_edit": True,
        }
    except Exception:
        try:
            os.unlink(tmp_name, dir_fd=mem_fd)
        except OSError:
            pass
        raise
    finally:
        if lock_fd is not None:
            try:
                os.close(lock_fd)
            except OSError:
                pass
        os.close(mem_fd)


try:
    print(json.dumps({"ok": True, "data": run()}))
except ValueError as err:
    code = str(err) or "failed"
    print(json.dumps({"ok": False, "code": code}))
    sys.exit(0)
except Exception:
    print(json.dumps({"ok": False, "code": "failed"}))
    sys.exit(2)
