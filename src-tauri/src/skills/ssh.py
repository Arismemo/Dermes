"""Fixed SSH helper. Never return config, paths or file contents. Request is data on stdin."""
import json
import os
import re
import stat
import sys
import tempfile
from pathlib import Path


def check(path):
    if not path.is_absolute() or ".." in path.parts or path.resolve() != path:
        raise ValueError()
    if path.is_symlink() or any(p.is_symlink() for p in path.parents):
        raise ValueError()
    if path.is_file() and path.stat().st_nlink != 1:
        raise ValueError()
    if path.exists() and not (path.is_dir() or path.is_file()):
        raise ValueError()
    return path


def read(path):
    check(path)
    if not path.exists():
        return ""
    if not path.is_file() or path.stat().st_size > 2097152:
        raise ValueError()
    with path.open(encoding="utf8", newline="") as f:
        return f.read()


def mapping(doc):
    if not isinstance(doc, dict) or not isinstance(doc.get("skills", {}), dict):
        raise ValueError()
    return doc.get("skills", {})


def names(value):
    if not isinstance(value, list) or not all(isinstance(v, str) for v in value):
        raise ValueError()
    return [v.strip() for v in value]


def patch(yaml, path, raw, cfg, disabled):
    # Only replace a plain block mapping's disabled list. Reject references and duplicates.
    if any(isinstance(tok, (yaml.tokens.AliasToken, yaml.tokens.AnchorToken)) for tok in yaml.scan(raw)):
        raise ValueError()
    root = yaml.compose(raw)
    if root and root.flow_style:
        raise ValueError()
    def child(node, name):
        found = [v for k, v in node.value if k.value == name]
        if len(found) > 1:
            raise ValueError()
        return found[0] if found else None
    body = child(root, "skills") if root else None
    value = json.dumps(disabled, ensure_ascii=False)
    nl = "\r\n" if "\r\n" in raw else "\n"
    if body is None:
        new = raw + nl + "skills:" + nl + "  disabled: " + value + nl
    elif body.flow_style:
        raise ValueError()
    else:
        old = child(body, "disabled")
        if old:
            if not isinstance(old, yaml.SequenceNode):
                raise ValueError()
            a = old.start_mark.index
            b = old.end_mark.index if old.flow_style else old.value[-1].end_mark.index
            if "#" in raw[a:b]:
                raise ValueError()
            if not old.flow_style:
                a = raw.rindex(":", 0, a) + 1
                if "#" in raw[a:b]:
                    raise ValueError()
                value = " " + value
            new = raw[:a] + value + raw[b:]
        else:
            i = body.start_mark.index
            new = raw[:i] + "disabled: " + value + nl + " " * body.start_mark.column + raw[i:]
    cfg.setdefault("skills", {})["disabled"] = disabled
    if yaml.safe_load(new) != cfg:
        raise ValueError()
    existed = path.exists()
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix=".dermes-partial-", delete=False) as tmp:
        try:
            if existed:
                meta = check(path).stat()
                if meta.st_uid != os.geteuid() or not meta.st_mode & 0o200:
                    raise ValueError()
                os.fchmod(tmp.fileno(), stat.S_IMODE(meta.st_mode) & 0o777)
            tmp.write(new.encode())
            tmp.flush()
            os.fsync(tmp.fileno())
            if read(path) != raw or path.exists() != existed:
                raise ValueError()
            if existed:
                os.replace(tmp.name, path)
            else:
                os.link(tmp.name, path)
        finally:
            Path(tmp.name).unlink(missing_ok=True)


def run():
    req = json.load(sys.stdin)
    bot = req["bot"]
    if not re.fullmatch("[a-z0-9][a-z0-9_-]*", bot):
        raise ValueError()
    root = check(Path(os.environ.get("HERMES_HOME") or Path.home() / ".hermes"))
    if root.parent.name == "profiles":
        root = check(root.parent.parent)
    home = check(root if bot == "default" else root / "profiles" / bot)
    if bot != "default" and (check(root / "profiles/.deleted" / bot).exists() or
            not any(check(home / f).is_file() for f in ("config.yaml", "SOUL.md", "profile.yaml"))):
        raise ValueError()
    if not home.is_dir():
        raise ValueError()
    path = check(home / "config.yaml")
    skills = check(home / "skills")
    def fail(_):
        raise ValueError()
    if req.get("install"):
        check(home / ".no-bundled-skills")
        for parent, dirs, files in os.walk(skills, onerror=fail) if skills.exists() else ():
            for name in dirs + files:
                check(Path(parent) / name)
        os.environ["HERMES_HOME"] = str(root)
        os.chdir(home)
        os.execvp("hermes", ["hermes", "-p", bot, "skills", "install", req["install"], "--yes"])
    import yaml
    raw = read(path)
    cfg = yaml.safe_load(raw) if any(line.strip() and not line.lstrip().startswith("#") for line in raw.splitlines()) else {}
    section = mapping(cfg)
    disabled = names(section.get("disabled", []))
    platform = names(section.get("platform_disabled", {}).get("tui", []))
    all_skills = {}
    for parent, dirs, files in os.walk(skills):
        dirs[:] = [d for d in dirs if not d.startswith(".") and not (Path(parent) / d).is_symlink()]
        if "SKILL.md" not in files or Path(parent) == skills:
            continue
        try:
            text = read(Path(parent) / "SKILL.md")
            match = re.match(r"^---\r?\n(.*?)\r?\n---(?:\r?\n|$)", text, re.S)
            data = yaml.safe_load(match[1]) if match else {}
            name = data.get("name") or Path(parent).name
            if not isinstance(name, str) or not re.fullmatch("[a-zA-Z0-9_.:-]{1,128}", name):
                continue
            category = Path(parent).relative_to(skills).parts
            all_skills[name] = {"name": name, "category": category[0] if len(category)>1 else "general",
                                "description": str(data.get("description", ""))[:1000]}
        except Exception:
            continue
    if req.get("toggle"):
        target = req["toggle"]
        if target == "hermes-agent" or target in platform or target not in all_skills:
            raise ValueError()
        updated = [n for n in disabled if n != target]
        if not req["enabled"]:
            updated.append(target)
        patch(yaml, path, raw, cfg, updated)
        return {}
    return {"items": list(all_skills.values()), "disabled": disabled, "platform": platform}


try:
    print(json.dumps(run()))
except Exception:
    sys.exit(2)
