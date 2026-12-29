//! Hermes 1.1.1 tui_gateway/methods_tools.py, cron.manage. This is independent of
//! the prompt admission queue. Never emulate "run" by submitting a chat message.
use super::NativeGatewayTransport;
use crate::management::{parse_jobs, CronJobItem};
use serde_json::{json, Value};

impl NativeGatewayTransport {
    async fn cron(&self, mut params: Value) -> Result<Value, String> {
        params["profile"] = json!(self.bot);
        let value = self.rpc("cron.manage", params).await?;
        if value["success"] != true || !value["error"].is_null() {
            return Err("网关未确认任务操作，请刷新原分身的任务表核实".into());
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
        let jobs = parse_jobs(&result);
        if Some(jobs.len()) != result["jobs"].as_array().map(Vec::len) {
            return Err("任务列表缺少有效标识".into());
        }
        Ok(jobs)
    }

    pub(crate) async fn create_job(
        &self,
        name: String,
        schedule: String,
        prompt: String,
    ) -> Result<(), String> {
        if [name.trim(), schedule.trim(), prompt.trim()].contains(&"") {
            return Err("名称、时间与任务指令不能为空".into());
        }
        // Older gateways ignore profile; require a scoped result on this very connection.
        self.jobs().await?;
        self.cron(json!({"action":"add","name":name,"schedule":schedule,"prompt":prompt}))
            .await?;
        Ok(())
    }

    pub(crate) async fn control_job(&self, id: &str, action: &str) -> Result<(), String> {
        if action == "run" {
            if !self.jobs().await?.iter().any(|job| job.id == id) {
                return Err("目标分身的任务表中没有此任务，请刷新后重试".into());
            }
            return self.run_job_via_cli(id).await;
        }
        let action = match action {
            "delete" => "remove",
            "pause" | "resume" => action,
            _ => return Err("该网关不支持此任务操作".into()),
        };
        if !self.jobs().await?.iter().any(|job| job.id == id) {
            return Err("目标分身的任务表中没有此任务，请刷新后重试".into());
        }
        self.cron(json!({"action":action,"name":id})).await?;
        Ok(())
    }

    async fn run_job_via_cli(&self, id: &str) -> Result<(), String> {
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
            let (root, _) = super::local_target(home, &self.bot).map_err(super::ConnectError::message)?;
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
                .map_err(|_| "触发例行任务超时，请刷新任务表核实")?
                .map_err(|_| "无法执行本机 Hermes CLI")?;
            if !output.status.success() {
                return Err("Hermes 未能触发该例行任务，请检查任务状态后重试".into());
            }
            return Ok(());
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
            .map_err(|_| "远端触发例行任务超时，请刷新任务表核实")?
            .map_err(|_| "无法通过 SSH 执行远端 Hermes CLI")?;
            if !output.status.success() {
                return Err("远端 Hermes 未能触发该例行任务，请检查任务状态后重试".into());
            }
            return Ok(());
        }

        Err("当前网关节点未配置本机 CLI 或 SSH 通道，无法触发立即运行".into())
    }
}
