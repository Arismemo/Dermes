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
}
