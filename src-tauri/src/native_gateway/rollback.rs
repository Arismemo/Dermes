//! Shared owner (gateway/session_tui_ops.py), never the sidecar or a local Git command.
use super::business::{read_only, required};
use super::{GatewayPool, NativeGatewayTransport};
use crate::hermes::ApiFailure;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::ipc::Channel;

const LIMIT: usize = 200 * 1024;
const STALE: &str = "连接、会话或工作区已变化，请重新打开检查点";
const INVALID: &str = "无法核实检查点数据，未执行恢复";
const BUSY: &str = "会话正在运行或有未决操作，不能恢复";

fn serial() -> u64 {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    NEXT.fetch_add(1, Ordering::Relaxed)
}

// One review per physical socket. Never carry a permit across eviction or a new ticket.
#[derive(Default)]
pub(super) struct Review {
    scope: Option<Scope>,
    change: u64,
    permit: Option<(String, Preview)>,
    disconnect: Option<Channel<()>>,
}

impl Drop for Review {
    fn drop(&mut self) {
        if let Some(channel) = self.disconnect.take() {
            let _ = channel.send(());
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Scope {
    pub(crate) session_id: String,
    cwd: String,
    revision: u64,
    generation: u64,
    review_id: u64,
}

#[derive(Serialize, Deserialize)]
pub(crate) struct Checkpoint {
    hash: String,
    timestamp: String,
    message: String,
}

#[derive(Serialize, Deserialize)]
pub(crate) struct Listing {
    enabled: bool,
    #[serde(default)]
    checkpoints: Vec<Checkpoint>,
    #[serde(skip_deserializing)]
    pub(crate) scope: Option<Scope>,
}

#[derive(Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Preview {
    stat: String,
    diff: String,
    truncated: bool,
    pub(crate) permit: Option<u64>,
}

fn clipped(text: &str, limit: usize) -> &str {
    let mut end = limit.min(text.len());
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}

fn preview(data: &Value, total: bool) -> Result<Preview, String> {
    if data["enabled"] == false {
        return Err("网关未启用检查点".into());
    }
    if !data["error"].is_null()
        || data["success"] == false
        || (total && (data["enabled"] != true || data["success"] != true))
    {
        return Err("网关未能生成差异".into());
    }
    let diff = data["diff"].as_str().ok_or(INVALID)?;
    let stat = data["stat"].as_str().ok_or(INVALID)?;
    let cut = if total {
        data["diff_lines"].as_u64().ok_or(INVALID)? > diff.lines().count() as u64
    } else {
        // 1.1.1 silently slices by Unicode code point. Equality is ambiguous.
        diff.chars().take(4000).count() == 4000
    };
    let cut = cut
        || stat.lines().filter(|s| s.contains(" | ")).count()
            != diff
                .lines()
                .filter(|s| s.starts_with("diff --git "))
                .count();
    let shown = clipped(diff, LIMIT);
    let summary = clipped(stat, LIMIT - shown.len());
    Ok(Preview {
        truncated: cut || shown != diff || summary != stat || data["truncated"] == true,
        stat: summary.into(),
        diff: shown.into(),
        permit: None,
    })
}

impl Preview {
    // A manager error may be projected as two empty strings by rollback.diff.
    fn complete(&self) -> bool {
        !self.truncated
            && self.diff.starts_with("diff --git ")
            && self.diff.split("\ndiff --git ").all(|file| {
                file.lines().skip(1).any(|line| {
                    [
                        "@@ -",
                        "Binary files ",
                        "GIT binary patch",
                        "new file mode ",
                        "deleted file mode ",
                        "rename to ",
                        "copy to ",
                        "new mode ",
                    ]
                    .iter()
                    .any(|prefix| line.starts_with(prefix))
                })
            })
    }
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Outcome {
    status: &'static str,
    detail: String,
    restored_files: Option<usize>,
    skipped_user_edits: usize,
    skipped_oversize: usize,
    failed_deletes: usize,
    history_removed: Option<u64>,
}

fn unknown(reason: &str) -> Outcome {
    Outcome {
        status: "unknown",
        detail: reason.into(),
        ..Default::default()
    }
}

fn outcome(data: Value, hash: &str, cwd: &str) -> Outcome {
    if data["success"] == false || data["enabled"] == false {
        return Outcome {
            status: "failed",
            detail: "网关报告恢复失败，请核对磁盘和历史".into(),
            ..Default::default()
        };
    }
    let invalid = || unknown("网关回执不完整或与目标不符，请核对磁盘和历史");
    if data["success"] != true
        || !data["error"].is_null()
        || (data["restored_to"] != hash && data["restored_to"] != &hash[..8])
        || data["directory"] != cwd
        || !data["file"].is_null()
    {
        return invalid();
    }
    let count = |name: &str| -> Option<usize> {
        let rows = data[name].as_array()?;
        rows.iter().all(Value::is_string).then_some(rows.len())
    };
    let mut result = Outcome {
        status: "success",
        history_removed: data["history_removed"].as_u64(),
        restored_files: count("restored_files"),
        ..Default::default()
    };
    for (key, field) in [
        ("skipped_user_edits", &mut result.skipped_user_edits),
        ("skipped_oversize", &mut result.skipped_oversize),
        ("failed_deletes", &mut result.failed_deletes),
    ] {
        if !data[key].is_null() {
            let Some(n) = count(key) else {
                return invalid();
            };
            *field = n;
            if n > 0 {
                result.status = "partial";
            }
        }
    }
    if result.history_removed.is_none()
        || (!data["restored_files"].is_null() && result.restored_files.is_none())
    {
        result.status = "unknown";
        result.detail = "文件或聊天历史回执不完整，请核对".into();
    } else if result.restored_files.is_none() {
        // No write ledger: the manager can fall back to classic whole-tree restore.
        result.detail = "网关未提供逐文件报告，请核对手改".into();
    }
    result
}

impl GatewayPool {
    // Local cancellation must never mint a ticket or revoke a later review.
    pub(crate) async fn dismiss(&self, bot: &str, scope: &Scope) {
        let slot = self.slots.lock().unwrap().get(bot).cloned();
        if let Some(slot) = slot {
            if let Some(conn) = slot.lock().await.as_ref() {
                let mut review = conn.review.lock().unwrap();
                if review.scope.as_ref() == Some(scope) {
                    *review = Review::default();
                }
            }
        }
    }
}

impl NativeGatewayTransport {
    async fn scope(&self, id: &str, review_id: u64) -> Result<(Scope, bool), String> {
        let snap = self.resume(id).await?;
        let info = &snap["info"];
        if snap["session_id"] != id
            || snap["authority_epoch"] != self.meta()["authority_epoch"]
            || info["profile_id"] != self.meta()["profile_id"]
            || read_only(&snap)
            || info["terminal_backend"] != "local"
        {
            return Err("未确认原分身、可写会话及宿主机终端，不能回滚".into());
        }
        let cwd = required(info, "cwd")?;
        if !cwd.starts_with('/')
            || cwd.len() <= 1
            || cwd.chars().any(char::is_control)
            || cwd.split('/').skip(1).any(|s| matches!(s, "" | "." | ".."))
        {
            return Err("无法核实工作区范围".into());
        }
        let idle = snap["running"] == false
            && snap["pending"] == json!([])
            && snap["prompts"] == json!([])
            && snap["queue_held"] != true
            && (snap["open_requests"].is_null() || snap["open_requests"] == json!([]));
        Ok((
            Scope {
                session_id: id.into(),
                cwd: cwd.into(),
                revision: snap["revision"].as_u64().ok_or(STALE)?,
                generation: snap["execution_generation"].as_u64().ok_or(STALE)?,
                review_id,
            },
            idle,
        ))
    }

    async fn list(&self, sid: &str) -> Result<Listing, String> {
        let data = self.rpc("rollback.list", json!({"session_id":sid})).await?;
        if !data["error"].is_null() || data["success"] == false {
            return Err(INVALID.into());
        }
        let listing: Listing = serde_json::from_value(data).map_err(|_| INVALID)?;
        if listing.checkpoints.iter().any(|c| {
            !matches!(c.hash.len(), 40 | 64) || !c.hash.bytes().all(|b| b.is_ascii_hexdigit())
        }) {
            return Err(INVALID.into());
        }
        Ok(listing)
    }

    pub(crate) async fn checkpoints(
        &self,
        id: &str,
        watch: Option<Channel<()>>,
    ) -> Result<Listing, String> {
        // The eligibility probe cannot displace an open review.
        let Some(channel) = watch else {
            return self.list(id).await;
        };
        let review_id = serial();
        *self.connection.review.lock().unwrap() = Review {
            change: review_id,
            disconnect: Some(channel),
            scope: None,
            permit: None,
        };
        let loaded = async {
            let (scope, _) = self.scope(id, review_id).await?;
            let mut result = self.list(id).await?;
            if result.enabled {
                result.scope = Some(scope);
            }
            Ok::<_, String>(result)
        }
        .await;
        let mut review = self.connection.review.lock().unwrap();
        if review.change != review_id {
            return Err(STALE.into());
        }
        review.scope = loaded.as_ref().ok().and_then(|v| v.scope.clone());
        if review.scope.is_none() {
            // Dropping the channel closes it without signalling a disconnect.
            review.disconnect.take();
        }
        loaded
    }

    async fn checked_diff(&self, scope: &Scope, hash: &str) -> Result<Preview, String> {
        let sid = &scope.session_id;
        let list = self.list(sid).await?;
        if !list.enabled || !list.checkpoints.iter().any(|cp| cp.hash == hash) {
            return Err("检查点已不可用，请重新加载".into());
        }
        let reply = self
            .rpc("rollback.diff", json!({"session_id":sid,"hash":hash}))
            .await?;
        preview(&reply, false)
    }

    pub(crate) async fn checkpoint_diff(
        &self,
        scope: Scope,
        hash: Option<String>,
    ) -> Result<Preview, String> {
        let change = serial();
        {
            let mut review = self.connection.review.lock().unwrap();
            if review.scope.as_ref() != Some(&scope) {
                return Err(STALE.into());
            }
            review.permit = None;
            review.change = change;
        }
        let (current, idle) = self.scope(&scope.session_id, scope.review_id).await?;
        if current != scope {
            return Err(STALE.into());
        }
        let Some(hash) = hash else {
            let reply = self
                .rpc(
                    "rollback.session_diff",
                    json!({"session_id":scope.session_id}),
                )
                .await?;
            return preview(&reply, true);
        };
        let mut result = self.checked_diff(&scope, &hash).await?;
        let mut review = self.connection.review.lock().unwrap();
        if review.change != change {
            return Err(STALE.into());
        }
        if result.complete() && idle {
            review.permit = Some((hash, result.clone()));
            result.permit = Some(change);
        }
        Ok(result)
    }

    pub(crate) async fn restore_checkpoint(
        &self,
        scope: Scope,
        hash: String,
        permit: u64,
        check_profile: impl FnOnce() -> bool + Send,
    ) -> Result<Outcome, String> {
        let original = {
            let mut review = self.connection.review.lock().unwrap();
            if review.scope.as_ref() != Some(&scope) || review.change != permit {
                return Err(STALE.into());
            }
            let (target, original) = review.permit.take().ok_or(STALE)?;
            if target != hash {
                return Err(STALE.into());
            }
            original
        };
        let sid = &scope.session_id;
        let (current, idle) = self.scope(sid, scope.review_id).await?;
        if !idle {
            return Err(BUSY.into());
        }
        if current != scope {
            return Err(STALE.into());
        }
        if self.checked_diff(&scope, &hash).await? != original {
            return Err("差异已变化，未恢复。请重新预览".into());
        }
        let (current, idle) = self.scope(sid, scope.review_id).await?;
        if !idle {
            return Err(BUSY.into());
        }
        if current != scope
            || !self.connection.live()
            || !check_profile()
            || self.connection.review.lock().unwrap().change != permit
        {
            return Err(STALE.into());
        }
        // No all, file_path, fallback or retry. Even session_busy may follow a
        // successful disk write if the subsequent transcript rewind failed.
        Ok(
            match self
                .connection
                .call("rollback.restore", json!({"session_id":sid,"hash":hash}))
                .await
            {
                Ok(data) => outcome(data, &hash, &scope.cwd),
                Err(error) => {
                    let failure = ApiFailure::from(error);
                    match failure.code.as_deref() {
                        Some(
                            "permission_denied" | "profile_mismatch" | "invalid_params"
                            | "session_read_only",
                        ) => Outcome {
                            status: "failed",
                            detail: failure.message,
                            ..Default::default()
                        },
                        _ => unknown(&failure.message),
                    }
                }
            },
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rollback_clips_codepoints_and_bytes_and_rejects_ambiguous_body() {
        let v = json!({"stat":"a | 1 +", "diff":"😀".repeat(4000)});
        assert!(preview(&v, false).unwrap().truncated);
        for data in [
            json!({"enabled":false}),
            json!({"stat":"", "diff":"", "success":false}),
            json!({"error":"bad"}),
        ] {
            assert!(preview(&data, false).is_err());
        }
        assert!(!preview(&json!({"stat":"","diff":""}), false)
            .unwrap()
            .complete());
        let mut total =
            json!({"enabled":true,"success":true,"diff_lines":2,"stat":"a","diff":"一行"});
        assert!(preview(&total, true).unwrap().truncated);
        total["diff"] = json!("字".repeat(LIMIT));
        let p = preview(&total, true).unwrap();
        assert!(p.truncated && p.diff.len() + p.stat.len() <= LIMIT && p.diff.ends_with('字'));
    }

    #[test]
    fn rollback_requires_explicit_success_and_discloses_skips_and_history() {
        let hash = "abcdef01".repeat(5);
        let base = json!({"success":true, "directory":"/tmp/mock","restored_to":"abcdef01","history_removed":3});
        let parse = |v| outcome(v, &hash, "/tmp/mock");
        let full = parse(base.clone());
        assert_eq!(full.status, "success");
        assert!(full.restored_files.is_none() && !full.detail.is_empty());
        assert_eq!(
            parse(json!({"success":false,"error":"private diagnostic"})).status,
            "failed"
        );
        for (key, val) in [
            ("history_removed", Value::Null),
            ("success", json!(1)),
            ("directory", json!("/other")),
            ("restored_to", json!("abcdef")),
            ("error", json!("private")),
            ("failed_deletes", json!(2)),
        ] {
            let mut data = base.clone();
            data[key] = val;
            assert_eq!(parse(data).status, "unknown", "{key}");
        }
        let mut data = base;
        data["restored_files"] = json!([]);
        for key in ["skipped_user_edits", "skipped_oversize", "failed_deletes"] {
            data[key] = json!(["file"]);
            assert_eq!(parse(data.clone()).status, "partial");
        }
        let partial = parse(data);
        assert_eq!(partial.restored_files, Some(0));
        assert_eq!(partial.history_removed, Some(3));
        assert_eq!(
            (
                partial.skipped_user_edits,
                partial.skipped_oversize,
                partial.failed_deletes
            ),
            (1, 1, 1)
        );
    }
}
