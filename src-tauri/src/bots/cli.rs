//! 分身的新建、改写与删除：优先交给 hermes CLI，没有 CLI 时退回手工方式。
use super::workspace::{default_bot, named_bot};
use super::yaml_edit::{
    check_model_section, remove_yaml_leaf, upsert_yaml_scalar, write_file_atomically,
    yaml_for_edit, yaml_scalar,
};
use super::{
    bot_dir_in, validate_bot_id, validate_new_bot_id, BotSummary, CreateBotInput, UpdateBotInput,
};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::process::Command;

/// `hermes profile create` 要拷技能，慢的时候得等一会儿
const CLI_TIMEOUT: Duration = Duration::from_secs(120);

/// 从 Finder、Dock 启动的应用 PATH 很短，用户装在 `~/.local/bin`、Homebrew 目录下的 hermes 找不到。
fn cli_search_path() -> Vec<PathBuf> {
    let mut entries = vec![
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
        dirs::home_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join(".local/bin"),
    ];
    if let Some(current) = std::env::var_os("PATH") {
        entries.extend(std::env::split_paths(&current));
    }
    entries
}

/// 在给定目录里找可执行的 `name`。
pub(super) fn find_executable_in(dirs: impl IntoIterator<Item = PathBuf>, name: &str) -> Option<PathBuf> {
    dirs.into_iter().find_map(|dir| {
        let candidate = dir.join(name);
        let metadata = fs::metadata(&candidate).ok()?;
        let mut executable = metadata.is_file();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            executable &= metadata.permissions().mode() & 0o111 != 0;
        }
        executable.then_some(candidate)
    })
}

/// 用户机器上的 `hermes` 命令。找不到返回 `None`，调用方退回手工方式。
pub fn resolve_hermes_cli() -> Option<PathBuf> {
    find_executable_in(cli_search_path(), "hermes")
}

/// 跑一次 hermes CLI。返回 `None` 表示机器上没有这个命令；其余情况带着它的退出结果。
pub(super) async fn run_hermes_cli(
    program: Option<&Path>,
    hermes_home: &Path,
    args: &[&str],
) -> Option<Result<(), String>> {
    let program = program?;
    let output = tokio::time::timeout(
        CLI_TIMEOUT,
        Command::new(program)
            .args(args)
            .env("HERMES_HOME", hermes_home)
            .kill_on_drop(true)
            .output(),
    )
    .await;
    Some(match output {
        Ok(Ok(output)) if output.status.success() => Ok(()),
        Ok(Ok(output)) => Err(format!(
            "hermes {} 失败: {}",
            args[..args.len().min(2)].join(" "),
            cli_failure(&output)
        )),
        Ok(Err(err)) if err.kind() == std::io::ErrorKind::NotFound => return None,
        Ok(Err(err)) => Err(format!("无法运行 hermes CLI: {err}")),
        Err(_) => Err("hermes CLI 超时未返回".to_string()),
    })
}

/// CLI 失败时最有信息量的一行：优先取标准错误里的最后一行。
fn cli_failure(output: &std::process::Output) -> String {
    let stderr = String::from_utf8_lossy(&output.stderr);
    let text = match stderr.trim().is_empty() {
        true => String::from_utf8_lossy(&output.stdout),
        false => stderr,
    };
    let line = text.trim().lines().last().unwrap_or("");
    let lower = line.to_ascii_lowercase();
    if ["api_key", "api_server_key", "authorization:", "bearer ", "token=", "password="]
        .iter().any(|marker| lower.contains(marker)) {
        return format!("{}（敏感输出已隐藏）", output.status);
    }
    if line.is_empty() {
        return output.status.to_string();
    }
    line.chars().take(300).collect()
}

fn default_soul_template(id: &str, name: &str, description: &str) -> String {
    format!(
        "# {name} (@{id})\n\n你是团队中的专家分身 **{name}**。\n职责定位：{description}\n\n回答保持克制、准确、直击本质；当收到来自其他分身（`Message from 🤖 ...`）的协作请求时，直接给出你的专业结论。\n"
    )
}

/// 更新分身的 `profile.yaml`（显示名、简介、官方 Bot Mode 的标题标记）、绑定模型与 `SOUL.md`。
///
/// 几个文件都是按行改用得着的键，其余内容不动：官方桌面端写在 `profile.yaml` 里的头像、分组，
/// 以及 `config.yaml` 里成千行的配置都得留着。
/// default 只改 `SOUL.md`，它的显示名、简介、模型来自自己的配置。
pub fn write_bot_files_in(hermes_home: &Path, input: &UpdateBotInput) -> Result<BotSummary, String> {
    let id = validate_bot_id(&input.id)?;
    let target_dir = bot_dir_in(hermes_home, &id)?;
    if !target_dir.is_dir() {
        return Err(format!("分身 @{id} 不存在"));
    }

    let soul = input.soul.trim().to_string();
    if id == "default" {
        // 清空主分身的人格多半是误操作（比如内容没加载出来），不替用户删这个文件
        if soul.is_empty() {
            return Err("default 的 SOUL.md 不能清空；想停用它请直接编辑 ~/.hermes/SOUL.md".to_string());
        }
        fs::write(target_dir.join("SOUL.md"), &input.soul)
            .map_err(|e| format!("写入 SOUL.md 失败: {e}"))?;
        let mut summary = default_bot(hermes_home, "");
        summary.has_soul = true;
        return Ok(summary);
    }

    let clean_name = match input.name.trim() {
        "" => id.clone(),
        name => name.to_string(),
    };
    let clean_desc = input.description.trim().to_string();
    let profile_path = target_dir.join("profile.yaml");
    let existing = yaml_for_edit(&profile_path)?;
    let mut updated = upsert_yaml_scalar(&existing, &["display_name"], &clean_name);
    // 官方 Bot Mode 读的是 ui_meta.hermes-bots.title，两处写成一样，两边的花名册才显示同一个名字
    updated = upsert_yaml_scalar(&updated, &["ui_meta", "hermes-bots", "title"], &clean_name);
    updated = upsert_yaml_scalar(&updated, &["description"], &clean_desc);
    // 简介由用户改过，就不再是自动生成的了
    if yaml_scalar(&updated, &["description_auto"]).is_some() {
        updated = upsert_yaml_scalar(&updated, &["description_auto"], "false");
    }
    let cfg_path = target_dir.join("config.yaml");
    let original = yaml_for_edit(&cfg_path)?;
    let mut config = original.clone();
    for (key, field) in [("default", &input.model), ("provider", &input.provider), ("reasoning_effort", &input.reasoning_effort)] {
        let Some(value) = field else { continue; };
        // 旧客户端在只编辑人格时也可能发 model: null。
        if key == "default" && value.as_deref().unwrap_or_default().trim().is_empty()
            && input.provider.is_none() && input.reasoning_effort.is_none() {
            continue;
        }
        check_model_section(&original, false)?;
        check_model_section(&existing, true)?;
        let path = ["model", key];
        let target = value.as_deref().map(str::trim).filter(|s| !s.is_empty());
        if let Some(value) = target {
            config = upsert_yaml_scalar(&config, &path, value);
        } else {
            config = remove_yaml_leaf(&config, &path);
            updated = remove_yaml_leaf(&updated, &path);
            updated = remove_yaml_leaf(&updated, &[if key == "default" { "model" } else { key }]);
        }
        if yaml_scalar(&config, &path).as_deref() != target {
            return Err("分身 model 配置不是普通键值写法，未修改文件".into());
        }
    }
    if config != original { write_file_atomically(&cfg_path, &config)?; }
    if updated != existing { write_file_atomically(&profile_path, &updated)?; }

    let soul_body = match soul.is_empty() {
        true => default_soul_template(&id, &clean_name, &clean_desc),
        false => input.soul.clone(),
    };
    fs::write(target_dir.join("SOUL.md"), &soul_body)
        .map_err(|e| format!("写入 SOUL.md 失败: {e}"))?;

    Ok(named_bot(&target_dir, &id))
}

/// 新建专家分身。
///
/// 优先交给本机的 `hermes profile create`：目录布局、技能、身份文件、通知运行中的网关接管，
/// 都由它按官方规矩办。机器上没有这个命令时，退回手工建一份最小可用的目录。
pub async fn create_local_bot_in(
    hermes_home: &Path,
    cli: Option<&Path>,
    input: CreateBotInput,
) -> Result<BotSummary, String> {
    let id = validate_new_bot_id(&input.id)?;
    let target_dir = bot_dir_in(hermes_home, &id)?;
    match fs::symlink_metadata(&target_dir) {
        Ok(_) => return Err(format!("分身 @{id} 已存在")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(format!("无法检查分身目录: {e}")),
    }
    if let Some(program) = cli {
        let args = ["profile", "create", &id, "--clone-from", "default", "--no-alias"];
        let run = |count| run_hermes_cli(Some(program), hermes_home, &args[..count]);
        let mut result = run(args.len()).await;
        // 仅旧 CLI 不认识 --no-alias 时兼容重试，其他失败不能再次执行有副作用的创建。
        if matches!(&result, Some(Err(e)) if e.contains("--no-alias")) && !target_dir.exists() {
            result = run(args.len() - 1).await;
        }
        if let Err(err) = result.unwrap_or_else(|| Err("无法运行 hermes CLI".into())) {
            // remove_dir 只会删除空目录，保留 CLI 写入的任何文件。
            let _ = fs::remove_dir(&target_dir);
            return Err(err);
        }
        if !fs::symlink_metadata(&target_dir).is_ok_and(|m| m.is_dir()) {
            return Err("hermes CLI 未创建分身目录".into());
        }
    } else {
        fs::create_dir_all(&target_dir).map_err(|e| format!("创建分身目录失败: {e}"))?;
    }

    write_bot_files_in(hermes_home, &UpdateBotInput {
        id, name: input.name, description: input.description, soul: input.soul,
        model: Some(input.model), provider: input.provider, reasoning_effort: Some(input.reasoning_effort),
    })
}

pub async fn create_local_bot(
    hermes_home: &Path,
    input: CreateBotInput,
) -> Result<BotSummary, String> {
    create_local_bot_in(hermes_home, resolve_hermes_cli().as_deref(), input).await
}

/// 删除本机的非 default 分身。
///
/// 有 hermes CLI 就听它的：分身正被网关占用、身份还没清算完，这些只有它知道，不能绕过去直接删目录。
/// CLI 执行失败时把原因带回去，目录原样留着。
pub async fn delete_local_bot_in(
    hermes_home: &Path,
    cli: Option<&Path>,
    bot_id: &str,
) -> Result<(), String> {
    let id = validate_bot_id(bot_id)?;
    if id == "default" {
        return Err("默认主分身不能删除".to_string());
    }
    if let Some(result) =
        run_hermes_cli(cli, hermes_home, &["profile", "delete", &id, "--yes"]).await
    {
        return result;
    }
    let target_dir = hermes_home.join("profiles").join(&id);
    if target_dir.exists() {
        fs::remove_dir_all(&target_dir).map_err(|e| format!("删除分身 @{id} 失败: {e}"))?;
    }
    Ok(())
}

pub async fn delete_local_bot(hermes_home: &Path, bot_id: &str) -> Result<(), String> {
    delete_local_bot_in(hermes_home, resolve_hermes_cli().as_deref(), bot_id).await
}
