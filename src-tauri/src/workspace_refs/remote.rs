//! The only filesystem for an SSH route is the host of its authenticated
//! Gateway. Neither an RPC failure nor an empty listing permits a local read.
use super::*;
use crate::native_gateway::{NativeGatewayTransport, RpcError};
use serde::Deserialize;
use serde_json::{json, Value};
use std::process::Stdio;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshRefs {
    pub target: String,
    pub file_paths: Vec<String>,
    pub include_git_diff: bool,
}

#[derive(Deserialize)]
struct Contents {
    label: String,
    folder: bool,
    text: String,
}

#[derive(Deserialize)]
struct Expansion {
    blocks: Vec<Contents>,
    diff: String,
    skipped: usize,
}

const FAILED: &str = "远端工作区不可访问，请核对绝对路径、SSH 权限及 Python 3";
const MISMATCH: &str = "远端会话目录与 /cwd 不一致，请绑定该会话实际工作目录";
const LIMIT: u64 = 2 * 1024 * 1024;

impl NativeGatewayTransport {
    pub(crate) fn check_host(&self, info: &Value) -> Result<String, String> {
        Self::check_workspace_input(info)?;
        if self.ssh.is_none()
            || info["profile_id"] != self.meta()["profile_id"]
            || info["terminal_backend"] != "local"
            || info["read_only"] == true
            || info["archived"] == true
        {
            return Err("远端会话未确认使用当前分身的宿主机终端，不能引用文件".into());
        }
        info["cwd"]
            .as_str()
            .filter(|s| s.starts_with('/') && s.len() > 1)
            .map(str::to_owned)
            .ok_or_else(|| MISMATCH.into())
    }

    async fn host_read<T: serde::de::DeserializeOwned>(
        &self,
        mut args: Value,
    ) -> Result<T, String> {
        let ssh = self.ssh.as_ref().ok_or(FAILED)?;
        args["profile"] = self.meta()["profile_id"].clone();
        args["bot"] = json!(self.bot);
        args["ignored"] = json!([IGNORED_DIRS, SECRET_NAMES].concat());
        args["single"] = json!(SINGLE);
        args["total"] = json!(TOTAL);
        // Only this constant helper appears in argv. Requests and results stay
        // on pipes, and arbitrary SSH / Python diagnostics never reach logs.
        let script = format!(
            "exec python3 -I -B -S -X utf8 -c '{}'",
            include_str!("ssh.py").replace('\'', "'\"'\"'")
        );
        let mut cmd = ssh.remote(&script);
        let input = serde_json::to_vec(&args).map_err(|_| FAILED)?;
        if input.len() > 128 * 1024 {
            return Err("远端引用请求过大".into());
        }
        tokio::time::timeout(Duration::from_secs(8), async {
            let mut child = cmd
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .spawn()
                .map_err(|_| FAILED)?;
            child
                .stdin
                .take()
                .ok_or(FAILED)?
                .write_all(&input)
                .await
                .map_err(|_| FAILED)?;
            let mut output = vec![];
            child
                .stdout
                .take()
                .ok_or(FAILED)?
                .take(LIMIT + 1)
                .read_to_end(&mut output)
                .await
                .map_err(|_| FAILED)?;
            if output.len() > LIMIT as usize {
                return Err(FAILED.to_owned());
            }
            let status = child.wait().await.map_err(|_| FAILED)?;
            if !status.success() {
                return Err(if status.code() == Some(3) {
                    MISMATCH
                } else {
                    FAILED
                }
                .to_owned());
            }
            serde_json::from_slice(&output).map_err(|_| FAILED.to_owned())
        })
        .await
        .map_err(|_| "远端工作区读取超时，未切换到本机".to_string())?
    }

    pub(crate) async fn verify_remote_dir(
        &self,
        session: Option<&str>,
        dir: &str,
        query: &str,
    ) -> Result<String, String> {
        if !query.is_empty() && !valid(query.strip_suffix('/').unwrap_or(query)) {
            return Err("路径受保护或格式无效".into());
        }
        let cwd = if let Some(id) = session {
            if id.trim().is_empty() {
                return Err(MISMATCH.into());
            }
            let info = self.rpc("session.info", json!({"session_id":id})).await?;
            Some(self.check_host(&info)?)
        } else {
            None
        };
        let root: String = self
            .host_read(json!({"op":"verify","dir":dir,"cwd":cwd,"query":query}))
            .await?;
        if !root.starts_with('/') || root.len() < 2 || cwd.is_some_and(|c| c != root) {
            return Err(MISMATCH.into());
        }
        Ok(root)
    }

    pub(crate) async fn remote_paths(
        &self,
        session: Option<&str>,
        dir: &str,
        query: &str,
    ) -> Result<Vec<WorkspacePathCandidate>, String> {
        // A slow link must not accumulate one SSH subprocess per keypress.
        static LOOKUPS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);
        let _permit = LOOKUPS
            .try_acquire()
            .map_err(|_| "远端补全繁忙，请稍后重试")?;
        let root = self.verify_remote_dir(session, dir, query).await?;
        let mut paths = None;
        if let Some(id) = session {
            let word = if query.is_empty() {
                "@./".into()
            } else {
                format!("@{query}")
            };
            match self
                .connection
                .call(
                    "complete.path",
                    json!({"session_id":id,"word":word,"cwd":root}),
                )
                .await
            {
                Ok(result) => {
                    let items = result["items"].as_array().ok_or("网关补全格式不受支持")?;
                    paths = Some(
                        items
                            .iter()
                            .take(30)
                            .filter_map(|item| {
                                let token = item["text"].as_str()?;
                                let path = token
                                    .strip_prefix("@folder:")
                                    .or_else(|| token.strip_prefix("@file:"))
                                    .unwrap_or(token);
                                let rel = path.strip_suffix('/').unwrap_or(path);
                                valid(rel).then(|| rel.to_owned())
                            })
                            .collect::<Vec<_>>(),
                    );
                }
                Err(RpcError::Refused { code: -32601, .. }) => (),
                Err(_) => return Err("远端网关拒绝路径补全，未读取本机".into()),
            }
        }
        let items: Vec<WorkspacePathCandidate> = self
            .host_read(json!({"op":"list","dir":root,"query":query,"paths":paths}))
            .await?;
        let mut seen = HashSet::new();
        Ok(items
            .into_iter()
            .filter(|v| {
                let name = v.relative_path.trim_end_matches('/');
                valid(name) && *v == candidate(name, v.is_dir) && seen.insert(name.to_owned())
            })
            .take(8)
            .collect())
    }

    pub(crate) async fn expand_remote(
        &self,
        dir: &str,
        refs: &SshRefs,
    ) -> Result<ExpandedRefsBlock, String> {
        let mut seen = HashSet::new();
        let files: Vec<_> = refs
            .file_paths
            .iter()
            .take(32)
            .filter(|label| {
                let rel = label.strip_suffix('/').unwrap_or(label);
                valid(rel) && seen.insert(rel)
            })
            .collect();
        let data: Expansion = self
            .host_read(json!({
                "op":"expand", "dir":dir, "cwd":dir,
                "files":files, "diff":refs.include_git_diff,
            }))
            .await?;
        let mut out = ExpandedRefsBlock::default();
        if data.skipped > 0 || files.len() != refs.file_paths.len() {
            out.skipped_notices
                .push("部分远端引用不可读取、受保护、超限或没有可用变更".into());
        }
        if refs.include_git_diff && !data.diff.is_empty() && data.diff.len() <= SINGLE {
            out.push(
                "diff".into(),
                format!("<context_git_diff>\n{}\n</context_git_diff>", data.diff),
            );
        }
        for item in data.blocks {
            let rel = item.label.trim_end_matches('/');
            if !seen.remove(rel)
                || !files.iter().any(|label| **label == item.label)
                || item.text.len() > SINGLE
                || item.text.contains('\0')
            {
                return Err(FAILED.into());
            }
            let block = if item.folder {
                format!(
                    "<context_folder path=\"{rel}/\">\n{}\n</context_folder>",
                    item.text
                )
            } else {
                format!(
                    "<context_file path=\"{rel}\">\n{}\n</context_file>",
                    item.text
                )
            };
            out.push(item.label, block);
        }
        if out.resolved_labels.is_empty() {
            return Err("没有可安全引用的远端文件或 Git 变更，未发送".into());
        }
        Ok(out.finish())
    }
}
