"""Exercise the real stdin payload against a throwaway remote HOME and loopback server."""
import json
import os
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory

import yaml

SCRIPT = Path(__file__).resolve().parents[1] / "src-tauri/src/providers/ssh.py"
SECRET = "test-write-only-secret"
seen = []


class Models(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        seen.append((self.path, self.headers.get("Authorization"), self.headers.get("x-api-key"),
                     self.headers.get("anthropic-version")))
        if self.path.startswith("/redirect"):
            self.send_response(302)
            self.send_header("Location", "/v1/models")
            self.end_headers()
        elif SECRET in seen[-1][1:3] or seen[-1][1] == "Bearer " + SECRET:
            self.send_response(200)
            self.end_headers()
            self.wfile.write(json.dumps({"data": [{"id": f"m{i}", "max_model_len": 8192} for i in range(120)]
                                         + [{"id": "m1"}, {"id": SECRET}]}).encode())
        else:
            self.send_response(401)
            self.end_headers()
            self.wfile.write(SECRET.encode())


with TemporaryDirectory() as tmp, ThreadingHTTPServer(("127.0.0.1", 0), Models) as server:
    threading.Thread(target=server.serve_forever, daemon=True).start()
    root = Path(tmp).resolve()
    home = root / "profiles/coder"
    home.mkdir(parents=True)
    path, dot = home / "config.yaml", home / ".env"
    url = f"http://127.0.0.1:{server.server_port}"
    path.write_text("terminal: {keep: true}\ncustom_providers:\n- name: proxy\n  key_env: HERMES_CUSTOM_PROXY_API_KEY\n"
                    f"  base_url: {url}/v1\n  capabilities: {{a: true}}\n  extra_headers: {{x: v}}\n")
    dot.write_text("# keep\n\nAPI_SERVER_KEY=other\nHERMES_CUSTOM_PROXY_API_KEY=" + SECRET + "\n")

    def remote(action, error=None, bot="coder", **edit):
        argv = [sys.executable, "-I", "-B", str(SCRIPT)]
        request = dict(bot=bot, action=action, edit=edit, builtins=[
            dict(id="openai", name="OpenAI", keyEnv="OPENAI_API_KEY", optionalKey=False)])
        result = subprocess.run(argv, env=dict(os.environ, HOME=tmp, HERMES_HOME=str(root)),
                                input=json.dumps(request), capture_output=True, text=True, timeout=12, check=True)
        assert SECRET not in " ".join(result.args) + result.stdout and not result.stderr
        response = json.loads(result.stdout)
        assert response.get("error") == error, (action, response.get("error"))
        return response.get("result")

    assert remote("list")["customProviders"][0]["hasKey"]
    remote("list", "scope", bot="../")
    remote("set_builtin_key", id="openai", apiKey=SECRET)
    assert remote("list")["builtins"][0]["hasKey"] and dot.stat().st_mode & 0o777 == 0o600
    remote("set_builtin_key", "invalid", id="openai", apiKey="a\nBAD=x")
    remote("set_builtin_key", id="openai", apiKey="")
    assert dot.read_text().startswith("# keep\n\nAPI_SERVER_KEY=other\n") and "OPENAI_API_KEY" not in dot.read_text()
    edit = dict(id="proxy", editing=True, name="Proxy", apiMode="anthropic_messages", baseUrl=url + "/v1/messages")
    probed = remote("probe", **edit)
    assert isinstance(probed["latencyMs"], int) and probed["latencyMs"] >= 0 and len(probed["models"]) == 120
    assert seen[-1] == ("/v1/models", None, SECRET, "2023-06-01")
    edit.update(apiMode="codex_responses", baseUrl=url + "/v1/responses")
    remote("probe", **edit)
    assert seen[-1][1] == "Bearer " + SECRET
    remote("probe", "newRejected", **edit, apiKey="wrong")
    remote("probe", "missing", id="other", apiMode="chat_completions", baseUrl=url)
    remote("probe", "redirect", **{**edit, "baseUrl": url + "/redirect"})
    assert len(seen) == 5
    remote("probe", "origin", **{**edit, "baseUrl": "https://other.example"})
    models = [dict(id=i, contextLength=8192) for i in ("m1", "m2", "private")]
    remote("upsert_custom", **edit, models=models, defaultModel="private", setDefault=True)
    doc = yaml.safe_load(path.read_text())
    row = doc["providers"]["proxy"]
    assert "custom_providers" not in doc and row["key_env"] == "HERMES_CUSTOM_PROXY_API_KEY"
    assert row["extra_headers"] == {"x": "v"} and row["capabilities"]["a"] and doc["terminal"]["keep"]
    assert row["api_mode"] == "codex_responses" and row["base_url"] == url + "/v1"
    assert list(row["models"]) == ["m1", "m2", "private"] and not row["discover_models"]
    assert doc["model"]["default"] == "private" and path.stat().st_mode & 0o777 == 0o600
    remote("upsert_custom", id="test-new", name="New", apiKey=SECRET, models=models,
           baseUrl=url, apiMode="chat_completions")
    assert "PROVIDER_TEST_NEW_API_KEY=" + SECRET in dot.read_text() and SECRET not in path.read_text()
    remote("delete_custom", id="test-new", editing=True)
    assert "PROVIDER_TEST_NEW_API_KEY" not in dot.read_text()
    assert "HERMES_CUSTOM_PROXY_API_KEY=" + SECRET in dot.read_text()
    assert len(remote("list")["customProviders"]) == 1
    assert not (root / ".env").exists() and not (root / "config.yaml").exists()
    dot.unlink()
    dot.symlink_to(path)
    remote("list", "config")
    server.shutdown()
print("Provider SSH stdin, scoped writes, migration, probes and redirects passed")
