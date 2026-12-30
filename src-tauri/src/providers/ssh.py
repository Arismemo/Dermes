"""Fixed remote provider operations. Only typed public results leave this process."""
import sys
sys.path[:] = [p for p in sys.path if p not in ("", ".")]
import json
import os
import re
import signal
import stat
import tempfile
import time
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import build_opener, HTTPRedirectHandler, Request

LIMIT = 2 * 1024 * 1024


class Error(Exception):
    pass


def require(ok, code="config"):
    if not ok:
        raise Error(code)


def check(path):
    require(path.is_absolute() and ".." not in path.parts and path.resolve() == path)
    require(not path.is_symlink() and not any(p.is_symlink() for p in path.parents))
    return path


def read(path):
    if not check(path).exists():
        return None
    require(path.is_file())
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW), "rb") as f:
        info = os.fstat(f.fileno())
        require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_size <= LIMIT)
        return f.read(LIMIT + 1).decode()


def write(path, old, text):
    require(len(text.encode()) <= LIMIT)
    check(path)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=".dermes-")
    try:
        with os.fdopen(fd, "wb") as f:
            os.fchmod(fd, 0o600)
            f.write(text.encode())
            f.flush()
            os.fsync(fd)
        require(read(path) == old, "conflict")
        if old is None:
            os.link(tmp, path)
        else:
            require(path.stat().st_uid == os.geteuid() and path.stat().st_mode & 0o200)
            os.replace(tmp, path)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


ENV = re.compile(r"[A-Z][A-Z0-9_]{2,64}")
ASSIGN = re.compile(r"^\s*(?:export\s+)?([A-Z][A-Z0-9_]{2,64})\s*=\s*(.*)")


def decode(raw):
    raw = raw.strip()
    if raw[:1] in ("'", '"'):
        q = raw[0]
        value = ""
        chars = iter(raw[1:])
        for c in chars:
            if c == q:
                return value
            if c == "\\":
                n = next(chars)
                c = n if n in (q, "\\") else c + n
            value += c
        return ""
    return raw.partition(" #")[0].rstrip()


def patch(raw, key, value):
    require(ENV.fullmatch(key) and not re.search(r"[\r\n\0]", value), "invalid")
    if re.search(r"""[\s#'"\\$]""", value):
        value = "'" + value.replace("\\", "\\\\").replace("'", "\\'") + "'"
    new = key + "=" + value if value else ""
    out = []
    for line in (raw or "").splitlines(True):
        match = ASSIGN.match(line)
        if match and match[1] == key:
            if new:
                out.append(new + ("\r\n" if line.endswith("\r\n") else "\n"))
                new = ""
        else:
            out.append(line)
    if new:
        if out and not out[-1].endswith("\n"):
            out.append("\n")
        out.append(new + "\n")
    return "".join(out)


def credential(slug, row, env):
    raw = row.get("api_key") or ""
    ref = re.fullmatch(r"\$\{([^}]+)\}", raw)
    suffix = slug.upper().replace("-", "_") + "_API_KEY"
    legacy = "HERMES_CUSTOM_" + suffix
    key = row.get("key_env") or (ref[1] if ref else legacy if legacy in env else "PROVIDER_" + suffix)
    require(ENV.fullmatch(key))
    return key, raw if raw and not ref else env.get(key, "")


def base(raw):
    raw = raw.strip().rstrip("/")
    require(raw.startswith(("http://", "https://")) and not re.search(r"[\\\s?#]", raw), "url")
    u = urlsplit(raw)
    require(u.hostname and u.username is None and u.password is None, "url")
    return re.sub(r"/(?:chat/completions|responses|messages|models)$", "", raw, flags=re.I).rstrip("/")


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        raise Error("redirect")


def valid_id(s):
    return isinstance(s, str) and 0 < len(s.encode()) <= 512 and not re.search(r"[\s\x00-\x1f*]", s)


def probe(url, mode, key, fresh):
    headers = {}
    if mode == "anthropic_messages":
        headers["anthropic-version"] = "2023-06-01"
        if key:
            headers["x-api-key"] = key
    elif key:
        headers["Authorization"] = "Bearer " + key
    if not re.search(r"/v\d+(?:beta\d*)?$", url, re.I):
        url += "/v1"

    def timeout(*_):
        raise Error("network")
    signal.signal(signal.SIGALRM, timeout)
    signal.alarm(8)
    started = time.monotonic()
    try:
        req = Request(url + "/models", headers=headers)
        with build_opener(NoRedirect()).open(req, timeout=8) as res:
            data = res.read(LIMIT + 1)
        latency_ms = int((time.monotonic() - started) * 1000)
    except HTTPError as exc:
        if exc.code in (401, 403):
            raise Error("missing" if not key else "newRejected" if fresh else "savedRejected")
        raise Error("redirect" if 300 <= exc.code < 400 else "network")
    except Error:
        raise
    except Exception:
        raise Error("network")
    finally:
        signal.alarm(0)
    require(len(data) <= LIMIT, "tooLarge")
    try:
        rows = json.loads(data)["data"]
        require(isinstance(rows, list), "response")
    except Exception:
        raise Error("response")
    found = {}
    for item in rows:
        mid = item.get("id") if isinstance(item, dict) else None
        if not valid_id(mid) or (key and (key in mid or (len(mid) >= 6 and key.startswith(mid)))):
            continue
        n = item.get("context_length") or item.get("max_model_len")
        found.setdefault(mid, dict(id=mid, contextLength=n if type(n) is int and n > 0 else None,
                                   supportsReasoning=bool(item.get("reasoning") or item.get("supports_reasoning")
                                                          or item.get("supported_reasoning_levels"))))
    return dict(latencyMs=latency_ms, models=[found[k] for k in sorted(found)])


def slug_of(row):
    return (row.get("id") or row.get("slug") or row.get("name", "")).strip().lower().replace(" ", "-")


def public(slug, row, legacy, env):
    key, secret = credential(slug, row, env)
    try:
        url = base(row.get("base_url", ""))
    except Exception:
        url = ""
    models = row.get("models") or {}
    if isinstance(models, list):
        models = {m if isinstance(m, str) else m["id"]: m if isinstance(m, dict) else {} for m in models}
    items = [dict(id=k, contextLength=(v or {}).get("context_length")) for k, v in models.items()]
    if row.get("model") and row["model"] not in models:
        items.append(dict(id=row["model"]))
    return dict(id=slug, name=row.get("name") or slug, keyEnv=key, hasKey=bool(secret), baseUrl=url,
                apiMode=row.get("api_mode") or "chat_completions", defaultModel=row.get("model"),
                discoverModels=row.get("discover_models", not items), models=items, legacySource=legacy)


def merge_yaml(yaml, raw, cfg, set_default):
    keys = ["providers", "custom_providers"]
    if set_default:
        keys.append("model")
    keep, skip = [], False
    for line in raw.splitlines(True):
        if not line[0].isspace() and line[0] not in "#-":
            skip = line.partition(":")[0].strip().strip("\'\"") in keys
        if not skip or line.startswith("#"):
            keep.append(line)
    text = "".join(keep)
    if text and not text.endswith("\n"):
        text += "\n"
    text += yaml.safe_dump({k: cfg[k] for k in keys if k in cfg}, sort_keys=False, allow_unicode=True)
    try:
        if yaml.safe_load(text) == cfg:
            return text
    except yaml.YAMLError:
        pass
    text = yaml.safe_dump(cfg, sort_keys=False, allow_unicode=True)
    require(yaml.safe_load(text) == cfg)
    return text


def main(req):
    import yaml
    bot, action, e = req["bot"], req["action"], req.get("edit") or {}
    require(re.fullmatch("[a-z0-9][a-z0-9_-]{0,63}", bot), "scope")
    root = check(Path(os.environ.get("HERMES_HOME") or Path.home() / ".hermes"))
    if root.parent.name == "profiles":
        root = check(root.parent.parent)
    home = check(root if bot == "default" else root / "profiles" / bot)
    require(home.is_dir() and (bot == "default" or
            (not check(root / "profiles/.deleted" / bot).exists() and
             any(check(home / k).is_file() for k in ("config.yaml", "SOUL.md", "profile.yaml")))), "scope")
    path, dot = home / "config.yaml", home / ".env"
    raw, original = read(path), read(dot)
    cfg = yaml.safe_load(raw or "")
    if cfg is None:
        cfg = {}
    require(isinstance(cfg, dict))
    env = {m[1]: decode(m[2]) for m in map(ASSIGN.match, (original or "").splitlines()) if m}
    builtins = {b["id"]: b for b in req["builtins"]}
    legacy = cfg.get("custom_providers") or []
    modern = cfg.get("providers") or {}
    require(isinstance(legacy, list) and isinstance(modern, dict))
    rows = {slug_of(v): v for v in legacy}
    for slug, v in modern.items():
        rows[slug] = {**rows.get(slug, {}), **v}
    reserved = set(builtins) | {"auto", "default", "nous", "portal"}

    def allowed(s):
        return re.fullmatch("[a-z0-9][a-z0-9_-]{1,47}", s) and s not in reserved

    previous = [public(s, v, s not in modern, env) for s, v in rows.items() if allowed(s)]
    if action == "list":
        model = cfg.get("model") if isinstance(cfg.get("model"), dict) else {}
        return dict(capability="ssh", botId=bot, activeProvider=model.get("provider"), activeModel=model.get("default"),
                    customProviders=previous, clientCustomModels=[],
                    builtins=[dict(id=s, name=b["name"], keyEnv=b["keyEnv"], optionalKey=b["optionalKey"],
                                   hasKey=bool(env.get(b["keyEnv"]))) for s, b in builtins.items()])
    slug, fresh = e["id"], e.get("apiKey", "")
    require(not re.search(r"[\r\n\0]", fresh), "invalid")
    if action == "set_builtin_key":
        write(dot, original, patch(original, builtins[slug]["keyEnv"], fresh))
        return []
    require(allowed(slug), "invalid")
    editing = e.get("editing", False)
    require(editing == (slug in rows), "conflict")
    row = dict(rows.get(slug, {}))
    pending = None
    if action in ("probe", "upsert_custom"):
        url, mode = base(e["baseUrl"]), e["apiMode"]
        require(mode in ("chat_completions", "codex_responses", "anthropic_messages"), "invalid")
        key, saved = credential(slug, row, env if editing else {})
        if not editing:
            require(all(credential(s, v, env)[0] != key for s, v in rows.items()), "conflict")
            require(action == "probe" or key not in env or fresh, "conflict")
        if saved and not fresh:
            require(urlsplit(base(row["base_url"]))[:2] == urlsplit(url)[:2], "origin")
        if action == "probe":
            return probe(url, mode, fresh or saved, fresh)
        if fresh or (row.get("api_key") and saved):
            pending = patch(original, key, fresh or saved)
        row.pop("api_key", None)
        models = {}
        old = row.get("models") or {}
        if isinstance(old, list):
            old = {m["id"]: m for m in old if isinstance(m, dict)}
        for m in e["models"]:
            mid = m["id"]
            require(valid_id(mid) and mid not in models, "invalid")
            meta = dict(old.get(mid) or {})
            meta.pop("context_length", None)
            if m.get("contextLength"):
                meta["context_length"] = m["contextLength"]
            models[mid] = meta
        default = e.get("defaultModel")
        require((models or e.get("discoverModels")) and (not default or default in models), "invalid")
        row.update(name=e["name"], base_url=url, key_env=key, api_mode=mode, models=models,
                   discover_models=bool(e.get("discoverModels")))
        row.pop("model", None)
        if default:
            row["model"] = default
        modern[slug] = row
        cfg["providers"] = modern
        if e.get("setDefault"):
            require(default, "invalid")
            if not isinstance(cfg.get("model"), dict):
                cfg["model"] = {}
            cfg["model"].update(default=default, provider=slug, api_mode=mode, base_url=url)
    else:
        require(action == "delete_custom" and editing, "invalid")
        dedicated_key = "PROVIDER_" + slug.upper().replace("-", "_") + "_API_KEY"
        current_key = credential(slug, row, env)[0]
        other_rows = {s: v for s, v in rows.items() if s != slug}
        if (current_key == dedicated_key
                and dedicated_key in env
                and all(b["keyEnv"] != dedicated_key for b in builtins.values())
                and all(credential(s, v, env)[0] != dedicated_key for s, v in other_rows.items())):
            pending = patch(original, dedicated_key, "")
        modern.pop(slug, None)
    if legacy:
        cfg["custom_providers"] = [v for v in legacy if slug_of(v) != slug]
        if not cfg["custom_providers"]:
            del cfg["custom_providers"]
    text = merge_yaml(yaml, raw or "", cfg, e.get("setDefault"))
    if pending is not None:
        write(dot, original, pending)
    try:
        write(path, raw, text)
    except Exception:
        raise Error("partial" if pending is not None else "config")
    return previous


try:
    print(json.dumps({"result": main(json.load(sys.stdin))}))
except Error as exc:
    print(json.dumps({"error": str(exc)}))
except Exception:
    print('{"error":"config"}')
