//! Per-profile skill management. Capabilities come from the pinned transport, never the webview.
mod cli;
pub(crate) use cli::remote_python;
pub(crate) mod files;
#[cfg(test)]
pub(crate) mod tests;

use crate::{
    active_profile, bots, management, native_gateway::RpcError, tunnel::GatewaySsh, AppState,
    BackendTransport, TransportRouter,
};
use files::Settings;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tauri::State;

type Result<T> = std::result::Result<T, String>;
const DENIED: &str = "当前连接不支持此技能操作";
const REFRESH: &str = "变更已保存，网关热刷新未确认，请核对运行态技能目录";
// Serialize writes through their reload, including profile config changes from separate windows.
static WRITE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Scope {
    profile_id: String,
    bot_id: String,
    transport: String,
    session_id: Option<String>,
    working_dir: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Save {
    category: String,
    name: String,
    content: String,
    original: Option<String>,
    relative_path: Option<String>,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Probe {
    working_dir: String,
    root: String,
    needs_trust: bool,
    skill_names: Vec<String>,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Item {
    name: String,
    category: String,
    description: String,
    tags: Vec<String>,
    source_kind: String,
    relative_path: Option<String>,
    has_support_files: bool,
    enabled: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    read_only: bool,
    toggle_block: Option<String>,
    revision: Option<String>,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Workspace {
    bot_id: String,
    skills: Vec<Item>,
    bundled_opted_out: bool,
    can_edit_files: bool,
    can_reveal_in_finder: bool,
    can_toggle: bool,
    can_cli_install: bool,
    warning: Option<String>,
}

#[derive(Default, Serialize, serde::Deserialize)]
pub(crate) struct Change {
    warning: Option<String>,
}

#[cfg(test)]
impl Change {
    pub(crate) fn warning_text(&self) -> Option<&str> {
        self.warning.as_deref()
    }
}

struct Local {
    root: PathBuf,
    home: PathBuf,
    cli: Option<PathBuf>,
}
impl Local {
    fn cli(&self) -> Result<&Path> {
        self.cli
            .as_deref()
            .ok_or_else(|| "未找到 Hermes CLI".into())
    }
    fn guard_cli(&self) -> Result<()> {
        files::directory(&self.home)?;
        Settings::load(&self.home, "tui")?.guard(&self.home.join("skills"))?;
        files::checked(&self.home.join(files::MARKER))?;
        files::guard_primary_skills_tree(&self.root, &self.home.join("skills"))
    }
}
enum Access {
    Local(Local),
    Ssh(GatewaySsh),
    Http,
}
struct Target {
    scope: Scope,
    access: Access,
    route: BackendTransport,
    profile: crate::config::ProfileConfig,
}

impl Target {
    async fn bind(app: &AppState, scope: Scope) -> Result<Self> {
        if bots::validate_bot_id(&scope.bot_id)? != scope.bot_id {
            return Err(DENIED.into());
        }
        let p = active_profile(app).await?;
        if p.id != scope.profile_id {
            return Err("节点已变化，请重新打开技能库".into());
        }
        let route = TransportRouter(app)
            .backend(&p, Some(&scope.bot_id))
            .await?;
        route.require_engine(Some(&scope.transport))?;
        if matches!(route, BackendTransport::Api(_)) && scope.bot_id == "default" {
            if let Ok(url) = url::Url::parse(&p.base_url) {
                if url
                    .path()
                    .trim_end_matches('/')
                    .rsplit_once("/p/")
                    .is_some_and(|(_, bot)| !bot.is_empty() && bot != "default")
                {
                    return Err("节点 URL 固定了其他分身，无法核实默认技能目录".into());
                }
            }
        }
        let access = if bots::is_direct_local_profile(&p) {
            #[cfg(test)]
            let (cli, base) = app
                .gateway
                .mock_cli
                .clone()
                .map(|(c, b)| (Some(c), b))
                .ok_or(DENIED)?;
            #[cfg(not(test))]
            let (cli, base) = (bots::resolve_hermes_cli(), bots::hermes_home_dir());
            let (root, home) = files::profile(&base, &scope.bot_id)?;
            Access::Local(Local { root, home, cli })
        } else if matches!(route, BackendTransport::Gateway(_)) {
            Access::Ssh(
                app.tunnel
                    .lock()
                    .await
                    .gateway_ssh(p.ssh_tunnel.as_deref().ok_or(DENIED)?)?,
            )
        } else {
            Access::Http
        };
        if active_profile(app).await? != p {
            return Err("节点配置已变化，请重新打开技能库".into());
        }
        Ok(Self {
            scope,
            access,
            route,
            profile: p,
        })
    }
    fn local(&self) -> Result<&Local> {
        if let Access::Local(local) = &self.access {
            Ok(local)
        } else {
            Err(DENIED.into())
        }
    }
    fn settings(&self) -> Result<Settings> {
        Settings::load(
            &self.local()?.home,
            if self.scope.transport == "gateway" {
                "tui"
            } else {
                "api_server"
            },
        )
    }
    fn binding(&self) -> Value {
        let mut params = json!({"profile":self.scope.bot_id});
        if let Some(id) = self.scope.session_id.as_ref().filter(|s| !s.is_empty()) {
            params["session_id"] = json!(id);
        }
        params
    }
    async fn changed(&self) -> Change {
        let mut change = Change::default();
        if let BackendTransport::Gateway(gw) = &self.route {
            let Some(session_id) = self
                .scope
                .session_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            else {
                // 无已绑定的运行态会话（Stage-0 空首屏或跨分身管理技能），下次 session.create / resume 自动扫描最新磁盘目录。
                return change;
            };
            match tokio::time::timeout(
                Duration::from_millis(900),
                gw.connection.call(
                    "skills.reload",
                    json!({"profile": self.scope.bot_id, "session_id": session_id}),
                ),
            )
            .await
            {
                Ok(Ok(reply)) if reply["result"].is_object() => (),
                Ok(Err(RpcError::Refused { code: -32601, .. })) => (),
                Ok(Err(RpcError::Refused { message, data, .. }))
                    if is_unloaded_skills_session(&message, data.as_ref()) => (),
                _ => change.warning = Some(REFRESH.into()),
            }
        }
        change
    }
    async fn published(&self) -> Result<Vec<management::SkillSummary>> {
        match &self.route {
            BackendTransport::Api(api) => api.published_skills().await,
            BackendTransport::Gateway(gw) => {
                let reply = gw
                    .connection
                    .call("skills.manage", json!({"profile":gw.bot,"action":"list"}))
                    .await
                    .map_err(|_| "网关未能提供当前分身的技能目录")?;
                let mut skills = vec![];
                for (cat, items) in reply["skills"].as_object().ok_or("网关技能目录格式错误")?
                {
                    for name in items
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(Value::as_str)
                    {
                        skills.push(management::SkillSummary {
                            name: name.into(),
                            category: cat.clone(),
                            description: String::new(),
                        });
                    }
                }
                Ok(skills)
            }
        }
    }
    async fn workspace(&self) -> Result<Workspace> {
        let bot = &self.scope.bot_id;
        let mut ws = Workspace {
            bot_id: bot.clone(),
            ..Default::default()
        };
        let published = if matches!(self.access, Access::Local(_)) {
            tokio::time::timeout(Duration::from_millis(750), self.published())
                .await
                .unwrap_or_else(|_| Err("读取远端技能目录超时".into()))
        } else {
            self.published().await
        };
        match &self.access {
            Access::Local(local) => {
                let cfg = self.settings()?;
                ws.bundled_opted_out = files::checked(&local.home.join(files::MARKER))?;
                ws.skills = files::scan(&local.home, &cfg)?;
                ws.can_edit_files = true;
                ws.can_reveal_in_finder = cfg!(target_os = "macos");
                ws.can_toggle = true;
                ws.can_cli_install = local.cli.is_some();
                // The banner behind skills.manage is cached. Avoid resurrecting deleted
                // primary files. Only supplement the disk index with other known sources.
                if published.is_err() {
                    ws.warning = Some("运行态目录不可用，仅显示本机主技能目录".into());
                }
                let mut extra = published.unwrap_or_default();
                let mut projects = Vec::new();
                if let Some(cwd) = &self.scope.working_dir {
                    if let Ok(probe) = files::probe(&local.home, &cfg, cwd) {
                        if !probe.needs_trust {
                            projects = probe.skill_names;
                        }
                    }
                }
                if !cfg.has_shared() {
                    extra.retain(|row| projects.contains(&row.name));
                }
                // Probe counts alone never activate project files. Require an official
                // scanner-backed listing for this session or the HTTP API profile.
                if let BackendTransport::Gateway(gw) = &self.route {
                    if !projects.is_empty() {
                        let catalog = gw.connection.call("commands.catalog", self.binding());
                        if let Ok(Ok(data)) =
                            tokio::time::timeout(Duration::from_millis(750), catalog).await
                        {
                            for cmd in data["skills"]
                                .as_object()
                                .into_iter()
                                .flat_map(|v| v.keys())
                            {
                                let name = cmd.trim_start_matches('/');
                                if projects.iter().any(|s| s == name) {
                                    extra.push(management::SkillSummary {
                                        name: name.into(),
                                        description: String::new(),
                                        category: "项目".into(),
                                    });
                                }
                            }
                        } else {
                            ws.warning = Some("无法确认当前会话的项目技能目录".into());
                        }
                    }
                }
                merge(&mut ws, &extra, "external");
                // Disabled external skills disappear upstream. Keep a reversible config-only row.
                for name in &cfg.disabled {
                    if files::valid_segment(name)
                        && name != "hermes-agent"
                        && !ws.skills.iter().any(|s| s.name == *name)
                    {
                        ws.skills.push(Item {
                            name: name.clone(),
                            category: "配置".into(),
                            source_kind: "external".into(),
                            ..Default::default()
                        });
                    }
                }
                for item in &mut ws.skills {
                    cfg.apply(item);
                    if item.relative_path.is_none() && item.enabled {
                        item.toggle_block = Some("共享或项目技能仅可引用".into());
                    }
                }
            }
            Access::Http => merge(&mut ws, &published?, "remote"),
            Access::Ssh(ssh) => {
                let rows = published?;
                merge(&mut ws, &rows, "remote");
                ws.can_cli_install = true;
                if let Ok(data) = cli::ssh(ssh, bot, json!({})).await {
                    let index = management::parse_skills(&data["items"]);
                    merge(&mut ws, &index, "remote");
                    ws.can_toggle = true;
                    let contains = |key: &str, name: &str| {
                        data[key]
                            .as_array()
                            .is_some_and(|v| v.iter().any(|s| s == name))
                    };
                    for item in &mut ws.skills {
                        let name = &item.name;
                        if let Some(row) = index.iter().find(|r| r.name == *name) {
                            item.description = row.description.clone();
                        } else {
                            item.toggle_block = Some("远端共享目录只读".into());
                        }
                        if name == "hermes-agent" || !files::valid_segment(name) {
                            item.toggle_block = Some("该技能不可停用".into());
                        } else if contains("platform", name) {
                            item.enabled = false;
                            item.toggle_block = Some("当前平台单独禁用".into());
                        } else {
                            item.enabled = !contains("disabled", name);
                        }
                    }
                } else {
                    ws.warning = Some(
                        "无法核对 SSH 分身配置，仅列出网关已启用技能，请检查远端 Python 和 PyYAML"
                            .into(),
                    );
                }
            }
        }
        Ok(ws)
    }

    async fn toggle(&self, name: &str, enabled: bool) -> Result<Change> {
        if !files::valid_segment(name) || name == "hermes-agent" {
            return Err("该技能不可启停".into());
        }
        match &self.access {
            Access::Local(local) => {
                let cfg = self.settings()?;
                if !(enabled && cfg.disabled.iter().any(|s| s == name))
                    && !files::scan(&local.home, &cfg)?
                        .iter()
                        .any(|row| row.name == name)
                {
                    return Err("找不到可操作的本机技能".into());
                }
                cfg.toggle(&local.home, name, enabled)?;
            }
            Access::Ssh(ssh) => {
                cli::ssh(
                    ssh,
                    &self.scope.bot_id,
                    json!({"toggle":name,"enabled":enabled}),
                )
                .await?;
            }
            Access::Http => return Err(DENIED.into()),
        }
        Ok(self.changed().await)
    }

    async fn install(&self, raw: &str) -> Result<Change> {
        let id = cli::identifier(raw)?;
        let bot = &self.scope.bot_id;
        match &self.access {
            Access::Local(local) => {
                local.guard_cli()?;
                cli::local(local.cli()?, &local.root, bot, &["install", &id, "--yes"])
                    .await
                    .map_err(|e| self.profile.redact(&e))?;
            }
            Access::Ssh(ssh) => {
                cli::ssh(ssh, bot, json!({"install":id}))
                    .await
                    .map_err(|e| self.profile.redact(&e))?;
            }
            Access::Http => return Err(DENIED.into()),
        }
        Ok(self.changed().await)
    }
    async fn opt_out(&self, opt_out: bool) -> Result<Change> {
        let local = self.local()?;
        let path = local.home.join(files::MARKER);
        let previous = files::read(&path)?;
        if previous.is_some() != opt_out {
            if let Some(cli) = &local.cli {
                local.guard_cli()?;
                let args: &[&str] = if opt_out {
                    &["opt-out"]
                } else {
                    &["opt-in", "--sync"]
                };
                cli::local(cli, &local.root, &self.scope.bot_id, args).await?;
            } else if opt_out {
                files::atomic(&path, None, "")?;
            } else {
                std::fs::remove_file(&path).map_err(|_| "无法恢复内置同步")?;
            }
        }
        if files::checked(&path)? != opt_out {
            return Err("内置同步标记未更新".into());
        }
        let mut change = self.changed().await;
        if !opt_out && local.cli.is_none() {
            change.warning = Some("已移除标记，未找到 CLI，需等下次 Hermes 更新同步".into());
        }
        Ok(change)
    }
    async fn remove(&self, rel: &str, name: &str, revision: &str) -> Result<Change> {
        let local = self.local()?;
        let (dir, hub) = files::deletion(&local.home, &self.settings()?, rel, name, revision)?;
        if hub {
            local.guard_cli()?;
            cli::local(
                local.cli()?,
                &local.root,
                &self.scope.bot_id,
                &["uninstall", name, "--yes"],
            )
            .await?;
            if files::checked(&dir)? {
                return Err("Hub 未移除该技能目录，请重新核对".into());
            }
        } else {
            files::remove_owned(&local.home, &dir, name, rel)?;
        }
        Ok(self.changed().await)
    }
    fn probe(&self) -> Result<Probe> {
        let local = self.local()?;
        files::probe(
            &local.home,
            &self.settings()?,
            self.scope.working_dir.as_deref().ok_or("未设置工作目录")?,
        )
    }
    async fn trust(&self, root: &str) -> Result<Change> {
        let local = self.local()?;
        let cfg = self.settings()?;
        let check = || {
            let probe = self.probe()?;
            if !probe.needs_trust || probe.root != root {
                return Err("项目根目录或信任状态已变化".to_owned());
            }
            Ok(())
        };
        check()?;
        cli::trust(local.cli()?, &local.home, &self.scope.bot_id, root).await?;
        check()?;
        cfg.trust(&local.home, root)?;
        Ok(self.changed().await)
    }
}

fn merge(ws: &mut Workspace, rows: &[management::SkillSummary], origin: &str) {
    for row in rows {
        if ws.skills.iter().any(|s| s.name == row.name)
            || row.name.is_empty()
            || row.name.chars().any(char::is_whitespace)
        {
            continue;
        }
        ws.skills.push(Item {
            name: row.name.clone(),
            description: row.description.clone(),
            category: row.category.clone(),
            source_kind: origin.into(),
            enabled: true,
            ..Default::default()
        });
    }
}

fn is_unloaded_skills_session(message: &str, data: Option<&Value>) -> bool {
    let reason = data.and_then(|d| d["reason"].as_str()).unwrap_or(message);
    reason == "not_found"
        || (reason == "invalid_params"
            && (message.contains("session_id")
                || data
                    .and_then(|d| d["field"].as_str())
                    .is_some_and(|f| f == "session_id")))
}

fn confirm(ok: bool) -> Result<()> {
    if ok {
        Ok(())
    } else {
        Err("请先确认该操作".into())
    }
}

#[tauri::command]
pub(crate) async fn fetch_skills_workspace(
    state: State<'_, Arc<AppState>>,
    scope: Scope,
) -> Result<Workspace> {
    Target::bind(&state, scope).await?.workspace().await
}

#[tauri::command]
pub(crate) async fn read_skill_markdown(
    state: State<'_, Arc<AppState>>,
    scope: Scope,
    relative_path: String,
) -> Result<String> {
    let target = Target::bind(&state, scope).await?;
    files::read_skill_md(&target.local()?.home, &relative_path)?
        .ok_or_else(|| "技能文件不存在".into())
}

#[tauri::command]
pub(crate) async fn save_skill_markdown(
    state: State<'_, Arc<AppState>>,
    scope: Scope,
    input: Save,
) -> Result<Change> {
    let _guard = WRITE.lock().await;
    let target = Target::bind(&state, scope).await?;
    files::save(&target.local()?.home, &target.settings()?, &input)?;
    Ok(target.changed().await)
}

#[tauri::command]
pub(crate) async fn toggle_skill_enabled(
    state: State<'_, Arc<AppState>>,
    scope: Scope,
    skill_name: String,
    enabled: bool,
) -> Result<Change> {
    let _guard = WRITE.lock().await;
    Target::bind(&state, scope)
        .await?
        .toggle(&skill_name, enabled)
        .await
}

#[tauri::command]
pub(crate) async fn install_external_skill(
    state: State<'_, Arc<AppState>>,
    scope: Scope,
    identifier: String,
    confirmed: bool,
) -> Result<Change> {
    confirm(confirmed)?;
    let _guard = WRITE.lock().await;
    Target::bind(&state, scope)
        .await?
        .install(&identifier)
        .await
}

#[tauri::command]
pub(crate) async fn delete_custom_skill(
    state: State<'_, Arc<AppState>>,
    scope: Scope,
    skill_name: String,
    relative_path: String,
    revision: String,
    confirmed: bool,
) -> Result<Change> {
    confirm(confirmed)?;
    let _guard = WRITE.lock().await;
    Target::bind(&state, scope)
        .await?
        .remove(&relative_path, &skill_name, &revision)
        .await
}

#[tauri::command]
pub(crate) async fn set_bot_bundled_opt_out(
    state: State<'_, Arc<AppState>>,
    scope: Scope,
    opt_out: bool,
) -> Result<Change> {
    let _guard = WRITE.lock().await;
    Target::bind(&state, scope).await?.opt_out(opt_out).await
}

#[tauri::command]
pub(crate) async fn reveal_skill_in_finder(
    state: State<'_, Arc<AppState>>,
    scope: Scope,
    relative_path: String,
) -> Result<()> {
    if !cfg!(target_os = "macos") {
        return Err(DENIED.into());
    }
    let target = Target::bind(&state, scope).await?;
    let path = files::resolve_readable_skill_md(&target.local()?.home, &relative_path)?;
    let out = tokio::process::Command::new("/usr/bin/open")
        .arg("-R")
        .arg(path)
        .output()
        .await;
    if out.is_ok_and(|o| o.status.success()) {
        Ok(())
    } else {
        Err("无法在 Finder 中定位".into())
    }
}

#[tauri::command]
pub(crate) async fn probe_cwd_skills(
    state: State<'_, Arc<AppState>>,
    scope: Scope,
) -> Result<Probe> {
    Target::bind(&state, scope).await?.probe()
}

#[tauri::command]
pub(crate) async fn trust_cwd_skills(
    state: State<'_, Arc<AppState>>,
    scope: Scope,
    root: String,
    confirmed: bool,
) -> Result<Change> {
    confirm(confirmed)?;
    let _guard = WRITE.lock().await;
    Target::bind(&state, scope).await?.trust(&root).await
}
