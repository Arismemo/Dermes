//! Hermes 1.1.1 tui_gateway/methods_tools.py, cron.manage. This is independent of
//! the prompt admission queue. Never emulate "run" by submitting a chat message.
use super::NativeGatewayTransport;
use crate::management::{checked_jobs, cron_error, CronJobItem};
use serde_json::{json, Value};

fn run_outcome(success: bool, stdout: &[u8]) -> &'static str {
    // Hermes 1.1.1 prints the verdict last. Never forward stdout or infer success from exit 0.
    let text = String::from_utf8_lossy(stdout);
    match text.lines().last().map(str::trim).unwrap_or_default() {
        "Ran now: cancelled." | "Already being fired by the scheduler; not run again." => "skipped",
        "Ran now: failed." => "failed",
        _ if !success => "failed",
        "Ran now: succeeded." => "completed",
        "It will run on the next scheduler tick." => "scheduled",
        line if line.starts_with("Running in background") => "running",
        _ => "accepted",
    }
}

fn check_job(value: &Value, action: &str, expected: Option<&str>) -> Result<(), String> {
    let row = &value[if action == "remove" {
        "removed_job"
    } else {
        "job"
    }];
    let id = row["job_id"]
        .as_str()
        .or_else(|| row["id"].as_str())
        .filter(|s| !s.trim().is_empty())
        .ok_or("invalid_jobs")?;
    if expected.is_some_and(|e| e != id)
        || [&value["job_id"], &row["id"], &row["job_id"]]
            .iter()
            .any(|v| !v.is_null() && v.as_str() != Some(id))
    {
        return Err("invalid_jobs".into());
    }
    Ok(())
}

impl NativeGatewayTransport {
    pub(crate) async fn inbox(&self) -> Result<Option<Vec<Value>>, String> {
        let result = match self
            .connection
            .call("inbox.list", json!({"limit":200}))
            .await
        {
            Ok(result) => result,
            Err(super::RpcError::Refused { code: -32601, .. }) => return Ok(None),
            Err(_) => return Err("inbox_unavailable".into()),
        };
        let mut rows = Vec::new();
        for row in result["items"].as_array().ok_or("invalid_inbox")? {
            let sid = super::business::required(row, "session_id")?;
            rows.push(json!({
                "sessionId":sid, "jobId":row["job_id"].as_str(),
                "executionId":row["execution_id"].as_str(),
                "deliveredAt":row["delivered_at"].as_f64(),
                "running":row["running"] == true, "unread":row["unread"] == true,
            }));
        }
        Ok(Some(rows))
    }

    pub(crate) async fn read_inbox(&self, id: &str) -> Result<bool, String> {
        let result = self
            .connection
            .call("inbox.read", json!({"session_id":id,"read":true}))
            .await;
        Ok(matches!(result, Ok(v) if v["session_id"] == id && v["unread"] == false))
    }

    async fn cron(&self, mut params: Value) -> Result<Value, String> {
        params["profile"] = json!(self.bot);
        let value = self
            .connection
            .call("cron.manage", params)
            .await
            .map_err(|e| match e {
                super::RpcError::Disconnected | super::RpcError::Timeout => "unknown",
                super::RpcError::Refused { .. } => "failed",
            })?;
        if !value["scoped"].is_null() && value["scoped"] != self.bot {
            return Err("invalid_jobs".into());
        }
        if value["success"] != true || !value["error"].is_null() {
            return Err(cron_error(&value["error"]).unwrap_or_else(|| "failed".into()));
        }
        Ok(value)
    }

    pub(crate) async fn jobs(&self) -> Result<Vec<CronJobItem>, String> {
        let result = self
            .cron(json!({"action":"list","include_disabled":true}))
            .await?;
        if result["scoped"] != self.bot || !result["jobs"].is_array() {
            return Err("无法确认任务表归属，未开放该分身的例行任务".into());
        }
        checked_jobs(&result)
    }

    pub(crate) async fn create_job(
        &self,
        name: String,
        schedule: String,
        prompt: String,
        deliver: Option<&str>,
    ) -> Result<(), String> {
        if [name.trim(), schedule.trim(), prompt.trim()].contains(&"") {
            return Err("名称、时间与任务指令不能为空".into());
        }
        // Older gateways ignore profile; require a scoped result on this very connection.
        self.jobs().await?;
        let value = self
            .cron(json!({"action":"add","name":name,"schedule":schedule,
            "prompt":prompt,"deliver":deliver}))
            .await?;
        check_job(&value, "add", None)
    }

    pub(crate) async fn control_job(&self, id: &str, action: &str) -> Result<&'static str, String> {
        let action = match action {
            "delete" => "remove",
            "pause" | "resume" | "run" => action,
            _ => return Err("failed".into()),
        };
        let job = self
            .jobs()
            .await?
            .into_iter()
            .find(|job| job.id == id)
            .ok_or("missing")?;
        if action != "remove" && job.state == "completed" {
            return Err("completed".into());
        }
        if action == "run" {
            return self.run_job_via_cli(id).await;
        }
        let reply = self.cron(json!({"action":action,"name":id})).await?;
        check_job(&reply, action, Some(id))?;
        Ok("accepted")
    }

    async fn run_job_via_cli(&self, id: &str) -> Result<&'static str, String> {
        use std::process::Stdio;
        use std::time::Duration;
        use tokio::{io::AsyncWriteExt, process::Command, time::timeout};

        if id.is_empty()
            || id.len() > 128
            || id.starts_with('-')
            || !id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_.:-".contains(&b))
        {
            return Err("无效的例行任务标识".into());
        }
        if crate::bots::validate_bot_id(&self.bot).as_deref().ok() != Some(self.bot.as_str()) {
            return Err("无效的分身标识".into());
        }

        if let Some((cli, home)) = &self.local_cli {
            let (root, _) =
                super::local_target(home, &self.bot).map_err(super::ConnectError::message)?;
            let mut cmd = Command::new(cli);
            cmd.env("HERMES_HOME", &root)
                .env("NO_COLOR", "1")
                .current_dir(&root)
                .args(["-p", &self.bot, "cron", "run", id])
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .kill_on_drop(true);
            let output = timeout(Duration::from_secs(25), cmd.output())
                .await
                .map_err(|_| "unknown")?
                .map_err(|_| "无法执行本机 Hermes CLI")?;
            return Ok(run_outcome(output.status.success(), &output.stdout));
        }

        if let Some(ssh) = &self.ssh {
            let bot = &self.bot;
            let script = format!(
                r#"root=${{HERMES_HOME:-"$HOME/.hermes"}}
case "$root" in /*) ;; *) exit 1 ;; esac
case "$root" in */profiles/*) if [ "${{root%/*}}" = "${{root%/profiles/*}}/profiles" ]; then root=${{root%/profiles/*}}; fi ;; esac
export PATH="$PATH:$HOME/.local/bin:$root/hermes-agent/venv/bin:$root/hermes-agent/.venv/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
command -v hermes >/dev/null 2>&1 || exit 127
root=$(CDPATH= cd -P "$root" && pwd -P) || exit 1
target="$root"
if [ '{bot}' != default ]; then target="$root/profiles/{bot}"; fi
[ "$(CDPATH= cd -P "$target" && pwd -P)" = "$target" ] || exit 1
IFS= read -r job_id || exit 1
case "$job_id" in ''|-*|*[!A-Za-z0-9_.:-]*) exit 1 ;; esac
export HERMES_HOME="$root"
export NO_COLOR=1
exec hermes -p {bot} cron run "$job_id""#
            );
            let mut cmd = ssh.remote(&script);
            cmd.kill_on_drop(true)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped());
            let payload = format!("{id}\n");
            let output = timeout(Duration::from_secs(25), async {
                let mut child = cmd.spawn()?;
                if let Some(mut stdin) = child.stdin.take() {
                    stdin.write_all(payload.as_bytes()).await?;
                }
                child.wait_with_output().await
            })
            .await
            .map_err(|_| "unknown")?
            .map_err(|_| "无法通过 SSH 执行远端 Hermes CLI")?;
            return Ok(run_outcome(output.status.success(), &output.stdout));
        }

        Err("当前网关节点未配置本机 CLI 或 SSH 通道，无法触发立即运行".into())
    }
}

#[cfg(test)]
#[test]
fn cli_verdict_never_exposes_stdout_or_assumes_completion() {
    assert_eq!(run_outcome(true, b"secret"), "accepted");
    assert_eq!(run_outcome(true, b"  Ran now: succeeded.\n"), "completed");
    assert_eq!(run_outcome(true, b"Running in background."), "running");
    assert_eq!(
        run_outcome(
            true,
            b"Already being fired by the scheduler; not run again."
        ),
        "skipped"
    );
    assert_eq!(run_outcome(false, b"private"), "failed");
}
