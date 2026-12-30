use super::*;
use regex::Regex;
use std::path::Path;
use std::process::Stdio;
use tokio::{io::AsyncWriteExt, process::Command, time::timeout};

pub(super) fn identifier(raw: &str) -> Result<String> {
    let mut id = raw.trim().to_owned();
    if id.to_lowercase().starts_with("hermes:") {
        let url = url::Url::parse(&id).map_err(|_| "无法解析安装链接")?;
        let params: Vec<_> = url
            .query_pairs()
            .filter(|(k, _)| k == "identifier")
            .collect();
        if url.host_str() != Some("skill")
            || url.path() != "/install"
            || !url.username().is_empty()
            || url.password().is_some()
            || url.port().is_some()
            || url.fragment().is_some()
            || params.len() != 1
        {
            return Err("无效的安装链接".into());
        }
        id = params[0].1.trim().into();
    }
    if id.to_ascii_lowercase().starts_with("clawhub/") {
        return Err("ClawHub 来源已停用，请改用 GitHub owner/repo/skill".into());
    }
    let url = id.strip_prefix("https://");
    let parts = url.unwrap_or(&id).split('/');
    if id.len() > 320
        || parts.clone().count() < (if url.is_some() { 2 } else { 3 })
        || (url.is_some() && !id.ends_with("/SKILL.md"))
        || parts.into_iter().any(|s| {
            s.is_empty()
                || s.starts_with(['-', '.'])
                || s.contains("..")
                || !s
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
        })
    {
        return Err("请输入完整的 official、GitHub 或无凭据 HTTPS SKILL.md 标识".into());
    }
    Ok(id)
}

pub(super) fn diagnostics(raw: &str) -> String {
    let clean = Regex::new(r"\x1b\[[0-9;]*[a-zA-Z]")
        .unwrap()
        .replace_all(raw, "");
    let sensitive = Regex::new(concat!(
        r"(?i)(authorization|bearer\s|password|secret|token|api[_-]?key|cookie|credential|private.key|",
        r"sk-[a-z0-9]|gh[pousr]_|AKIA|://[^/\s]*@|[?&][^\s=]+=|/Users/|/home/|\.env\b|[A-Za-z0-9_+-]{40,})"
    )).unwrap();
    clean
        .lines()
        .take(1000)
        .map(|line| {
            if sensitive.is_match(line) {
                "[已隐藏敏感行]".into()
            } else {
                line.chars()
                    .filter(|c| !c.is_control())
                    .take(2000)
                    .collect::<String>()
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
}

async fn run(mut cmd: Command, input: Option<Value>, install: bool) -> Result<Vec<u8>> {
    cmd.kill_on_drop(true)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .stdin(if input.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        });
    let output = timeout(Duration::from_secs(if install { 90 } else { 25 }), async {
        let mut child = cmd.spawn()?;
        if let Some(input) = input {
            child
                .stdin
                .take()
                .unwrap()
                .write_all(input.to_string().as_bytes())
                .await?;
        }
        child.wait_with_output().await
    })
    .await
    .map_err(|_| "命令超时，结果未确认，请重新扫描后核实")?
    .map_err(|_| "无法执行 Hermes 命令")?;
    if !output.status.success() {
        if install {
            let detail = diagnostics(&format!(
                "{}\n{}",
                String::from_utf8_lossy(&output.stdout),
                String::from_utf8_lossy(&output.stderr)
            ));
            return Err(format!("Hermes 安装未完成，请核对扫描报告和目录\n{detail}"));
        }
        return Err("Hermes 操作失败，请检查分身、权限及配置格式".into());
    }
    Ok(output.stdout)
}

pub(super) async fn local(cli: &Path, root: &Path, bot: &str, args: &[&str]) -> Result<()> {
    let mut cmd = Command::new(cli);
    cmd.env("HERMES_HOME", root)
        .env("NO_COLOR", "1")
        .current_dir(root)
        .args(["-p", bot, "skills"])
        .args(args);
    run(cmd, None, args.first() == Some(&"install")).await?;
    Ok(())
}

// Do not let Hermes' save_config(load_config()) normalize unrelated fields, comments
// or env references. Run the official trust operation in a clean profile, verify its
// resulting grant, then publish only that grant to the original profile via CAS.
pub(super) async fn trust(cli: &Path, home: &Path, bot: &str, root: &str) -> Result<()> {
    use std::os::unix::fs::DirBuilderExt;
    let tmp = files::temporary(home);
    std::fs::DirBuilder::new()
        .mode(0o700)
        .create(&tmp)
        .map_err(|_| "无法创建隔离配置")?;
    let outcome = async {
        let target = bots::bot_dir_in(&tmp, bot)?;
        if bot != "default" {
            std::fs::create_dir_all(&target).map_err(|_| "无法创建隔离分身")?;
        }
        files::atomic(&target.join("config.yaml"), None, "# Dermes\n")?;
        local(cli, &tmp, bot, &["trust", root]).await?;
        let cfg = files::Settings::load(&target, "tui")?;
        if !cfg.trusted()?.iter().any(|s| s == root) {
            return Err("Hermes 未确认该项目授权，原配置未变".into());
        }
        Ok(())
    }
    .await;
    if files::directory(&tmp).is_ok() {
        let _ = std::fs::remove_dir_all(tmp);
    }
    outcome
}

pub(super) async fn ssh(ssh: &GatewaySsh, bot: &str, mut request: Value) -> Result<Value> {
    request["bot"] = json!(bot);
    let install = request["install"].is_string();
    let bytes = remote_python(ssh, include_str!("ssh.py"), request, install).await?;
    if install {
        return Ok(Value::Null);
    }
    serde_json::from_slice(&bytes).map_err(|_| "无法核实远端技能配置".into())
}

pub(crate) async fn remote_python(
    ssh: &GatewaySsh,
    program: &str,
    request: Value,
    install: bool,
) -> Result<Vec<u8>> {
    // Only the constant program crosses the shell boundary. Values go through stdin.
    let script = format!(
        r#"root=${{HERMES_HOME:-"$HOME/.hermes"}}
case "$root" in */profiles/*) root=${{root%/profiles/*}} ;; esac
case "$root" in /*) ;; *) exit 1 ;; esac
[ "$(CDPATH= cd -P "$root" && pwd -P)" = "$root" ] || exit 1
export PATH="$PATH:$HOME/.local/bin:$root/hermes-agent/venv/bin:$root/hermes-agent/.venv/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
py=""
hbin=$(command -v hermes 2>/dev/null || true)
if [ -n "$hbin" ] && [ -f "$hbin" ]; then
  IFS= read -r first_line < "$hbin" || true
  case "$first_line" in
    '#!'*)
      interp=${{first_line#\#!}}
      interp=${{interp%% *}}
      case "$interp" in
        /usr/bin/python*|/usr/local/bin/python*|/opt/homebrew/bin/python*) ;;
        /*python*) [ -x "$interp" ] && py="$interp" ;;
      esac
      ;;
  esac
fi
if [ -z "$py" ]; then
  for p in "$root/hermes-agent/venv/bin/python" "$root/hermes-agent/.venv/bin/python" \
    "$HOME/.hermes/hermes-agent/venv/bin/python" "$HOME/.local/share/uv/tools/hermes-agent/bin/python" \
    "$HOME/.local/pipx/venvs/hermes-agent/bin/python"; do
    if [ -x "$p" ]; then py="$p"; break; fi
  done
fi
if [ -n "$py" ]; then
  exec "$py" -I -B -c '{}'
else
  exec python3 -E -B -c '{}'
fi"#,
        program.replace('\'', "'\"'\"'"),
        program.replace('\'', "'\"'\"'")
    );
    run(ssh.remote(&script), Some(request), install).await
}
