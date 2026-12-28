"""Run the fixed SSH payload inside an isolated mock remote profile with PyYAML."""
from pathlib import Path
from tempfile import TemporaryDirectory
import subprocess
import os
import sys
import json

script = Path(__file__).resolve().parents[1] / "src-tauri/src/skills/ssh.py"
with TemporaryDirectory() as tmp:
    home = Path(tmp).resolve()
    coder = home / "profiles/coder"
    skill = coder / "skills/general/test"
    skill.mkdir(parents=True)
    (skill / "SKILL.md").write_text("---\nname: test\ndescription: Example\n---\n")
    config = coder / "config.yaml"
    config.write_text("# keep\nmodel: sample\nskills:\n  disabled:\n  - old\n  platform_disabled:\n    desktop: [test]\n")
    def remote(ok=True, **data):
        cmd = [sys.executable, "-I", "-B", str(script)]
        p = subprocess.run(cmd, env=dict(os.environ, HOME=tmp, HERMES_HOME=str(home)),
                           input=json.dumps(dict(bot="coder", **data)), text=True, capture_output=True)
        assert (p.returncode == 0) == ok, p.returncode
        assert not p.stderr and "model" not in p.stdout and str(home) not in p.stdout
        return json.loads(p.stdout) if ok else None
    assert remote()["items"][0]["name"] == "test"
    remote(toggle="test",enabled=False)
    assert remote()["disabled"] == ["old","test"]
    assert config.read_text().startswith("# keep\nmodel: sample\n")
    remote(toggle="test",enabled=True)
    assert remote()["disabled"] == ["old"]
    remote(False,toggle="hermes-agent",enabled=False)
    remote(False,toggle="missing",enabled=False)
    assert not (home/"config.yaml").exists()
    config.unlink()
    config.symlink_to(skill/"SKILL.md")
    remote(False,toggle="test",enabled=False)
    config.unlink()
    config.write_text("# keep\n")
    (coder / "skills/general/old").symlink_to(skill, target_is_directory=True)
    bin_dir = home / ".local/bin"
    bin_dir.mkdir(parents=True)
    hermes = bin_dir / "hermes"
    hermes.write_text("#!/bin/sh\nprintf '%s\n' \"$*\" > \"$HERMES_HOME/install-call\"\n")
    hermes.chmod(0o700)
    cmd = [sys.executable, "-I", "-B", str(script)]
    installed = subprocess.run(cmd, env=dict(os.environ, HOME=tmp, HERMES_HOME=str(home),
                             PATH=str(bin_dir) + os.pathsep + os.environ["PATH"]),
                             input=json.dumps(dict(bot="coder", install="owner/repo/demo")),
                             text=True, capture_output=True)
    assert installed.returncode == 0, (installed.returncode, installed.stderr)
    assert (home / "install-call").read_text().strip() == "-p coder skills install owner/repo/demo --yes"
    assert "Example" in (skill/"SKILL.md").read_text()
    print("SSH catalog, disable, enable, preservation and symlink refusal passed")
