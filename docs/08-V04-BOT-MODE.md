# **Dermes 08：v0.4 极简专家分身（Bot Mode）详细设计与实施文档（GLM-5.4 专版）**

**给执行模型（GLM-5.4）的最高执行准则**：

1. **前置基线**：必须先按《Dermes 07》完成 `v0.3.1` 全部 9 项缺陷修复并通过 `cargo test` \+ `npm test` \+ `npm run build`，再开始本文档的 `v0.4.0` 开发。  
2. **零新增 npm / Cargo 外部重依赖**：完全复用现有 `Cargo.toml` 与 `package.json` 中的依赖（不引入 YAML 重库，使用极简行级解析/生成即可读写 `profile.yaml` 与 `SOUL.md`）。  
3. **坚守渐进式极简哲学**：当节点上仅有 1 个 `default` 主 Agent 时，**首屏、顶栏、侧边栏必须保持 0 新增按钮与 0 额外面板**！只有当用户通过 `⌘K` / `/bots` 创建了第 2 个专家分身（或连接的多路复用网关本身已有 `>= 2` 个 Profile）时，分身花名册、`@bot` 补全与圆桌讨论才自然显影。

# **第一部分：Bot Mode 底层机制拆解与红蓝对抗设计**

## **1.1 核心模型隔离：节点连接（Connection） vs 专家分身（Bot）**

实现前必须彻底理清两层正交概念，严禁混用：

* **第一层：机器连接节点（`ProfileConfig` in `~/.config/dermes/config.toml`）**  
  代表物理或远程网关连接（如 `Local Hermes` 或 `Remote Workstation`），负责管理 `base_url`、`api_key` 与 `ssh_tunnel`。  
* **第二层：专家分身（`BotSummary` in Hermes `~/.hermes/profiles/<bot_id>/`）**  
  活在某一台机器连接上的独立 Hermes Home（包含默认主控 `default` 以及用户创建的 `coder`、`researcher`、`reviewer` 等分身）。每个分身拥有独立的 `SOUL.md`（人格与常驻准则）、独立绑定模型、独立记忆与 `state.db`，**全部共享所属机器连接的同一个端口与同一条 SSH 隧道**，通过网关多路复用路径 `/p/<bot_id>/...` 精准路由！

## **1.2 红蓝对抗裁决：如何把官方 Bot Mode 做得极简、克制且更强？**

| 功能维度 | 官方 Hermes Desktop 沉重做法 | 红方批判（拒绝花哨臃肿） | 蓝方防守（不可妥协的核心体验） | Dermes v0.4 渐进式裁决方案 |
| :---- | :---- | :---- | :---- | :---- |
| **首屏与单 Agent 状态** | 即使没有建任何分身，左侧仍常驻 Agents 导航栏、New Agent 大按钮与空卡片。 | 90% 新用户刚装好只想立刻发消息，摆一堆空团队管理入口纯属干扰。 | 用户需要知道有"建专家分身"这个能力，且建完第 1 个分身后必须一键可达。 | **单分身彻底隐形**：仅 `default` 时首屏与侧栏 **0 变化**；`⌘K` 命令面板（及 `/bots`）提供 `专家分身管理 (Bots)...`。一旦 `bots.length >= 2`，侧栏顶部自动解锁紧凑 **专家分身栏**。 |
| **分身头像与在线状态** | 复杂捏脸器、AI 生成肖像、甚至旁边蹦跳的像素宠物（PetDex）。 | 生产力工具搞像素电子宠物完全背离 Linear / Raycast 审美。 | 多分身同屏或圆桌讨论时，必须一眼区分是谁在说话、谁正在后台忙碌。 | **确定性几何色点（Deterministic Accent Dot）**：根据 `bot_id` 哈希映射 8 组克制的高级莫兰迪/苹果系统色点 \+ 首字母微标；分身运行中时色点外圈浮现柔和呼吸环。 |
| **永久主对话（Canonical Bot Chat）** | 点击分身进入永久 `"Bot Chat"`，普通会话藏在右键二级菜单里。 | 不能让用户搞不清"永久对话"和"临时草稿对话"的区别。 | `"Bot Chat"` 标题是触发 Hermes 服务端自动注入队友花名册与 `message_agent` 工具的协议锚点，且不能被 `/new` 误删关系。 | **置顶主对话 \+ `/new` 自动转 `/compact`**：点击专家直接打开其专属永久 `"Bot Chat"`（顶栏显示 `● 专家名` 胶囊）；在其中输入 `/new` 或 `/reset` 自动改发 `/compact` 压缩上下文而不丢记忆；按 `⌘N` 则在该专家名下开普通临时会话。 |
| **`@bot` 跨分身委派协作** | 单独做一套联络面板与复杂的跨机中继配置。 | 不要增加任何新输入框按钮！ | 在对话里随手敲 `@researcher 查一下...` 让分身之间互相配合是核心爽点。 | **与 `@skill` 浮层无感合流**：升级 `SkillPopover`——敲 `@` 时若有其他分身，顶部先列 `专家分身 (@bot)`，下方列 `技能 (@skill)`；`ExecutionTrace` 识别 `message_agent` 工具调用并渲染 `🤖 协作委派` 专属轨迹。 |
| **分身例行任务（Routines）** | 在聊天右侧常驻停靠一块 Routines 面板挤压正文宽度。 | 绝不允许任何常驻右侧栏挤压阅读区！ | 需要给特定分身挂定时巡检（如每天早上由 `@researcher` 汇总进展）。 | **复用 `JobsSheet` 顶部过滤胶囊 \+ `[bot:<id>]` 标准前缀**：当 `bots.length >= 2` 时，`JobsSheet` 顶部浮现分身过滤条；选中某分身新建 Cron 时自动冠以 `[bot:<id>]`  前缀，与官方 CLI `hermes cron` 100% 兼容。 |
| **多专家圆桌讨论（Group Chat）** | 复杂的群组目录树、拖拽分组、数据库同步。 | 砍掉繁琐的群组文件夹管理！ | 挑 2～4 个不同视角的分身（如架构师 \+ 红方挑刺员）围坐讨论同一方案极具价值。 | **`⌘K` / `/group` 一键发起圆桌会话**：选 2～4 个分身即建一条带 `participantBotIds` 的圆桌对话；客户端串行调度（最多 2 轮 / 6 条发言），无补充的成员回 `[PASS]` 自动静默消隐，`Esc` 一键叫停全场。 |

## **1.3 给 GLM-5.4 的 Bot Mode 专属防错铁律（第 15～20 条）**

15. **严禁混淆 `profileId`（机器连接 ID）与 `botId`（专家分身 ID）**：`ChatThread.profileId` 永远指向 `config.toml` 里的节点（如 `"local"`），新增 `ChatThread.botId?: string`（缺省视为 `"default"`）指向该节点上的专家分身。  
16. **严禁在 `/p/<bot_id>` 返回 HTTP 404 时静默回退到无前缀的 `default` 分身**：若网关未开启 `gateway.multiplex_profiles: true`，向 `/p/coder/v1/runs` 请求会返回 `404`。此时若静默改发 `/v1/runs`，会把发给 `coder` 的代码任务写进 `default` 的记忆库造成严重串台！必须直接向用户报错提示开启 `gateway.multiplex_profiles: true`（本机节点可在 `BotsSheet` 一键开启）。  
17. **严禁把未经白名单校验的 `bot_id` 拼入文件路径或命令参数**：所有新建/编辑/删除/路由的 `bot_id` 必须在 Rust 侧强制通过正则等价校验：`1..=32` 字节，首字符为 `[a-z0-9]`，其余仅允许 `[a-z0-9_-]`，且严禁删除 `"default"`，彻底杜绝 `../` 路径穿越与 SSH 命令注入。  
18. **严禁破坏 Canonical `"Bot Chat"` 的标题与会话键**：每个分身的置顶永久主对话在发往服务端时，其会话键固定为 `botchat-{bot_id}`，在 `isCanonicalBotChat` 为真时输入 `/new` 或 `/reset` 必须作为普通文本消息 `"/compact"` 发送给服务端压缩上下文，不得清空本地消息流或切换新 `threadId`。  
19. **严禁在 `bots.length <= 1` 时展示任何分身侧栏区块或过滤条**：只有当 `bots.length >= 2` 时，`Sidebar` 顶部的分身列表、`JobsSheet` 的分身过滤条以及 `CommandPalette` 的"发起多专家圆桌"入口才允许渲染。  
20. **严禁多专家圆桌讨论无限死循环**：圆桌单次用户提问最多执行 **2 轮（`MAX_ROUNDTABLE_ROUNDS = 2`）**、总计最多 **6 次分身发言（`MAX_ROUNDTABLE_TURNS = 6`）**；若某分身仅回复 `[PASS]`、`[SILENT]`、`NO_REPLY` 或空白，必须从消息列表中移除该占空气泡，且整轮无有效发言或无新 `@点名` 时立即收轮。

# **第二部分：v0.4 串行任务规划（5 个 Milestone 与验收门禁）**

* **Milestone 1：确认 `v0.3.1` 缺陷清零基线**  
  * 完成《Dermes 07》全部 9 项修复，`cargo test`、`npm test`、`npm run build` 全绿。  
* **Milestone 2：Rust 分身发现、创建/编辑 `SOUL.md` 与 `/p/<bot_id>` 作用域路由**  
  * 新建 `src-tauri/src/bots.rs`：实现 `BotSummary`、`CreateBotInput`、`UpdateBotInput`；实现双通道 `list_bots`（网关 `GET /api/profiles` \+ 本机 `~/.hermes/profiles/` 扫描合并）、`get_bot_soul`、`create_bot`、`update_bot`、`delete_bot`、`enable_local_multiplex`。  
  * 升级 `config.rs`：为 `ProfileConfig` 增加 `pub fn scoped_to_bot(&self, bot_id: Option<&str>) -> ProfileConfig`。  
  * 升级 `hermes.rs` 与 `lib.rs`：`SendMessagePayload` 增加 `bot_id: Option<String>`；`send_message`、`fetch_jobs`、`create_cron_job` 等支持可选 `bot_id` 作用域路由；针对非 `default` 分身的 `404` 给出明确的多路复用开启提示。  
  * **门禁（Gate 2）**：在 `bots.rs` 编写 ID 合法性校验、本地临时目录 Profile 扫描/创建/`SOUL.md` 读写与 `/p/<bot_id>` URL 拼接单元测试，`cd src-tauri && cargo test` 100% 通过。  
* **Milestone 3：前端分身纯逻辑库与单测落地**  
  * 更新 `src/types.ts`。  
  * 新建 `src/lib/bots.ts` 与 `src/lib/bots.test.mjs`（确定性色点、Canonical Bot Chat ID、`[bot:<id>]` Cron 标签解析、圆桌 `[PASS]` 哨兵判定与发言队列规划）。  
  * 升级 `src/lib/composerInput.ts` 与 `src/lib/composerInput.test.mjs`（支持 `@bot` \+ `@skill` 联合检索、`/bots`、`/group`、以及 `/new` / `/reset` 识别）。  
  * **门禁（Gate 3）**：运行 `npm test` 与 `npx tsc --noEmit` 0 Error。  
* **Milestone 4：前端渐进式分身组件落地**  
  * 新建 `src/components/BotsSheet.tsx`（分身列表、秒建分身、编辑 `SOUL.md` 与模型绑定、本机一键开启网关多路复用）。  
  * 新建 `src/components/RoundtableModal.tsx`（勾选 2–4 个分身发起圆桌会话）。  
  * 升级 `SkillPopover.tsx`、`Sidebar.tsx`、`TitleBar.tsx`、`ExecutionTrace.tsx`、`MessageItem.tsx`、`JobsSheet.tsx`、`CommandPalette.tsx`、`Composer.tsx`。  
  * **门禁（Gate 4）**：`npx tsc --noEmit` 0 Error。  
* **Milestone 5：`App.tsx` 分身状态与圆桌调度器总装及全量终验**  
  * 升级 `src/App.tsx`：接入 `bots` 目录同步、`activeBotId` 切换、Canonical `"Bot Chat"` 自动就位、`/new -> /compact` 保护，以及可随时被 `Esc` 打断的 `runRoundtableTurn` 串行圆桌调度器。  
  * **门禁（Gate 5）**：`cd src-tauri && cargo test`、`npm test`、`npm run build` 三项全绿。

# **第三部分：Rust 后端详细实施规范（精确到结构体与核心代码）**

## **3.1 `src-tauri/src/config.rs` 新增分身路由派生方法**

在 `impl ProfileConfig` 中新增 `scoped_to_bot`，供所有支持分身隔离的请求复用：

```
impl ProfileConfig {
    /// 生成指向特定专家分身（`/p/<bot_id>`）的派生连接配置。
    /// - 当 `bot_id` 为空、`"default"`，或 `base_url` 本身已固定在某个 `/p/<name>` 下时，原样克隆；
    /// - 否则将 `base_url` 派生为 `{base_url}/p/{bot_id}`，共享同一套 API Key 与 SSH 隧道。
    pub fn scoped_to_bot(&self, bot_id: Option<&str>) -> ProfileConfig {
        let Some(bot) = bot_id.map(str::trim).filter(|id| !id.is_empty() && *id != "default") else {
            return self.clone();
        };
        if self.base_url.contains("/p/") {
            return self.clone();
        }
        let mut derived = self.clone();
        derived.base_url = format!("{}/p/{}", self.base_url, crate::hermes::encode_path(bot));
        derived
    }
}
```

## **3.2 新建 `src-tauri/src/bots.rs`（完整模块架构与实现规范）**

新建 `src-tauri/src/bots.rs`，严格按以下数据结构与函数实现：

```
//! Hermes 专家分身（Bot Mode / Profiles）的发现、创建、`SOUL.md` 读写与网关多路复用配置。
use crate::config::ProfileConfig;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::process::Command;
use url::Url;

const BOT_API_TIMEOUT: Duration = Duration::from_secs(4);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotSummary {
    pub id: String,
    pub name: String,
    pub description: String,
    pub model: Option<String>,
    pub is_default: bool,
    pub has_soul: bool,
    pub busy: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateBotInput {
    pub id: String,
    pub name: String,
    pub description: String,
    pub model: Option<String>,
    pub soul: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateBotInput {
    pub id: String,
    pub name: String,
    pub description: String,
    pub model: Option<String>,
    pub soul: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BotsWorkspaceState {
    pub bots: Vec<BotSummary>,
    pub is_local_gateway: bool,
    pub multiplex_enabled: bool,
}

/// 铁律 17：严格校验分身 ID，杜绝路径穿越与 Shell/SSH 注入。
pub fn validate_bot_id(raw: &str) -> Result<String, String> {
    let id = raw.trim();
    if id.is_empty() || id.len() > 32 {
        return Err("分身代号长度需在 1 到 32 个字符之间".to_string());
    }
    let mut chars = id.chars();
    let first = chars.next().unwrap();
    if !first.is_ascii_lowercase() && !first.is_ascii_digit() {
        return Err("分身代号必须以小写字母或数字开头".to_string());
    }
    if !chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_') {
        return Err("分身代号只能包含小写字母、数字、连字符(-)或下划线(_)".to_string());
    }
    Ok(id.to_string())
}

/// 判断该连接是否直连本机（无 ssh_tunnel 且 host 为 127.0.0.1 / localhost / ::1）。
pub fn is_direct_local_profile(profile: &ProfileConfig) -> bool {
    if profile
        .ssh_tunnel
        .as_ref()
        .is_some_and(|s| !s.trim().is_empty())
    {
        return false;
    }
    match Url::parse(&profile.base_url) {
        Ok(u) => matches!(
            u.host_str(),
            Some("127.0.0.1") | Some("localhost") | Some("::1") | Some("[::1]")
        ),
        Err(_) => false,
    }
}

pub fn hermes_home_dir() -> PathBuf {
    if let Ok(custom) = std::env::var("HERMES_HOME") {
        let trimmed = custom.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".hermes")
}

pub fn bot_dir_in(hermes_home: &Path, bot_id: &str) -> PathBuf {
    if bot_id == "default" {
        hermes_home.to_path_buf()
    } else {
        hermes_home.join("profiles").join(bot_id)
    }
}

// 极简 YAML 单行键值读取：从 profile.yaml / config.yaml 中提取顶层 `title:`、`description:`、`model:`（去首尾引号）
fn read_simple_yaml_key(content: &str, key: &str) -> Option<String> {
    let prefix = format!("{key}:");
    for line in content.lines() {
        // 只看顶层（无前导空格）键值
        if let Some(rest) = line.strip_prefix(&prefix) {
            let val = rest.trim().trim_matches('"').trim_matches('\'').trim();
            if !val.is_empty() && val != "null" && val != "~" {
                return Some(val.to_string());
            }
        }
    }
    None
}

/// 检查本机 `~/.hermes/config.yaml` 是否已开启 `multiplex_profiles: true`。
pub fn check_local_multiplex_in(hermes_home: &Path) -> bool {
    let cfg_path = hermes_home.join("config.yaml");
    let Ok(raw) = fs::read_to_string(cfg_path) else {
        return false;
    };
    raw.lines().any(|line| {
        let t = line.trim();
        !t.starts_with('#') && t.starts_with("multiplex_profiles:") && t.contains("true")
    })
}

/// 在本机 `~/.hermes/config.yaml` 一键确保开启 `multiplex_profiles: true` 与 `bot_mode_protocol: true`。
pub fn enable_local_multiplex_in(hermes_home: &Path) -> Result<(), String> {
    fs::create_dir_all(hermes_home)
        .map_err(|e| format!("无法创建 ~/.hermes 目录: {e}"))?;
    let cfg_path = hermes_home.join("config.yaml");
    let mut raw = fs::read_to_string(&cfg_path).unwrap_or_default();

    if !check_local_multiplex_in(hermes_home) {
        if raw.contains("\ngateway:") || raw.starts_with("gateway:") {
            raw = raw.replacen("gateway:", "gateway:\n  multiplex_profiles: true", 1);
        } else {
            if !raw.ends_with('\n') && !raw.is_empty() {
                raw.push('\n');
            }
            raw.push_str("\ngateway:\n  multiplex_profiles: true\n");
        }
    }

    let has_bot_proto = raw.lines().any(|l| {
        let t = l.trim();
        !t.starts_with('#') && t.starts_with("bot_mode_protocol:") && t.contains("true")
    });
    if !has_bot_proto {
        if raw.contains("\nagent:") || raw.starts_with("agent:") {
            raw = raw.replacen("agent:", "agent:\n  bot_mode_protocol: true", 1);
        } else {
            if !raw.ends_with('\n') && !raw.is_empty() {
                raw.push('\n');
            }
            raw.push_str("\nagent:\n  bot_mode_protocol: true\n");
        }
    }

    fs::write(&cfg_path, raw)
        .map_err(|e| format!("写入 {} 失败: {e}", cfg_path.display()))
}

/// 扫描本机 `~/.hermes` 与 `~/.hermes/profiles/*` 构建分身表。
pub fn scan_local_bots_in(hermes_home: &Path, fallback_model: &str) -> Vec<BotSummary> {
    let mut map = BTreeMap::new();

    // 1. default 主分身始终存在
    let default_soul = hermes_home.join("SOUL.md");
    let default_cfg = fs::read_to_string(hermes_home.join("config.yaml")).unwrap_or_default();
    map.insert(
        "default".to_string(),
        BotSummary {
            id: "default".to_string(),
            name: "Hermes".to_string(),
            description: "默认主控 Agent".to_string(),
            model: read_simple_yaml_key(&default_cfg, "model")
                .or_else(|| Some(fallback_model.to_string())),
            is_default: true,
            has_soul: default_soul.is_file(),
            busy: false,
        },
    );

    // 2. profiles 子目录
    let profiles_dir = hermes_home.join("profiles");
    if let Ok(entries) = fs::read_dir(profiles_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let Some(folder_name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            let Ok(id) = validate_bot_id(folder_name) else {
                continue;
            };
            if id == "default" {
                continue;
            }
            let profile_yaml = fs::read_to_string(path.join("profile.yaml")).unwrap_or_default();
            let config_yaml = fs::read_to_string(path.join("config.yaml")).unwrap_or_default();
            let soul_text = fs::read_to_string(path.join("SOUL.md")).unwrap_or_default();

            let name = read_simple_yaml_key(&profile_yaml, "title")
                .or_else(|| read_simple_yaml_key(&profile_yaml, "display_name"))
                .or_else(|| read_simple_yaml_key(&profile_yaml, "name"))
                .unwrap_or_else(|| id.clone());
            let description = read_simple_yaml_key(&profile_yaml, "description")
                .or_else(|| {
                    soul_text
                        .lines()
                        .map(str::trim)
                        .find(|l| !l.is_empty() && !l.starts_with('#'))
                        .map(|l| l.chars().take(48).collect())
                })
                .unwrap_or_default();
            let model = read_simple_yaml_key(&config_yaml) // model
                .or_else(|| read_simple_yaml_key(&profile_yaml, "model"));
            // 修正上一行：明确读取 config_yaml 与 profile_yaml 的 "model" 键
            let resolved_model = read_simple_yaml_key(&config_yaml, "model")
                .or_else(|| read_simple_yaml_key(&profile_yaml, "model"))
                .or(model);

            map.insert(
                id.clone(),
                BotSummary {
                    id,
                    name,
                    description,
                    model: resolved_model,
                    is_default: false,
                    has_soul: !soul_text.trim().is_empty(),
                    busy: false,
                },
            );
        }
    }

    // default 排第一，其余按字母序
    let mut out = Vec::with_capacity(map.len());
    if let Some(def) = map.remove("default") {
        out.push(def);
    }
    out.extend(map.into_values());
    out
}

/// 尝试从网关 HTTP `GET /api/profiles` 读取远端或运行态分身目录。
pub async fn fetch_gateway_bots(client: &Client, profile: &ProfileConfig) -> Option<Vec<BotSummary>> {
    let resp = client
        .get(format!("{}/api/profiles", profile.base_url))
        .bearer_auth(&profile.api_key)
        .timeout(BOT_API_TIMEOUT)
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let val = resp.json::<Value>().await.ok()?;
    let arr = val
        .as_array()
        .or_else(|| val["profiles"].as_array())
        .or_else(|| val["data"].as_array())?;

    let mut list = Vec::new();
    for item in arr {
        let raw_id = item["id"]
            .as_str()
            .or_else(|| item["name"].as_str())
            .or_else(|| item["profile"].as_str())
            .unwrap_or("");
        let Ok(id) = validate_bot_id(raw_id) else {
            continue;
        };
        let is_default = id == "default" || item["is_default"].as_bool() == Some(true);
        let name = item["title"]
            .as_str()
            .or_else(|| item["display_name"].as_str())
            .or_else(|| item["name"].as_str())
            .filter(|s| !s.is_empty())
            .unwrap_or(if is_default { "Hermes" } else { &id })
            .to_string();
        let description = item["description"].as_str().unwrap_or("").to_string();
        let model = item["model"].as_str().filter(|s| !s.is_empty()).map(str::to_string);
        let busy = item["busy"].as_bool() == Some(true) || item["active"].as_bool() == Some(true);
        list.push(BotSummary {
            id,
            name,
            description,
            model,
            is_default,
            has_soul: true,
            busy,
        });
    }
    (!list.is_empty()).then_some(list)
}

/// 聚合获取当前节点的专家分身工作区状态（HTTP 优先 + 本机目录合并兜底）。
pub async fn list_bots_workspace(client: &Client, profile: &ProfileConfig) -> BotsWorkspaceState {
    let is_local = is_direct_local_profile(profile);
    let home = hermes_home_dir();
    let gateway_bots = fetch_gateway_bots(client, profile).await;

    let bots = if is_local {
        let mut local_list = scan_local_bots_in(&home, &profile.model);
        // 若网关也返回了在线忙碌态或额外元数据，合并 busy 与 model
        if let Some(gw_list) = &gateway_bots {
            for gw in gw_list {
                if let Some(existing) = local_list.iter_mut().find(|b| b.id == gw.id) {
                    existing.busy = gw.busy;
                    if existing.model.is_none() {
                        existing.model = gw.model.clone();
                    }
                } else {
                    local_list.push(gw.clone());
                }
            }
        }
        local_list
    } else {
        gateway_bots.unwrap_or_else(|| {
            vec![BotSummary {
                id: "default".to_string(),
                name: profile.name.clone(),
                description: "默认主控 Agent".to_string(),
                model: Some(profile.model.clone()),
                is_default: true,
                has_soul: true,
                busy: false,
            }]
        })
    };

    let multiplex_enabled = if is_local {
        check_local_multiplex_in(&home) || gateway_bots.is_some()
    } else {
        gateway_bots.is_some() || bots.len() >= 2
    };

    BotsWorkspaceState {
        bots,
        is_local_gateway: is_local,
        multiplex_enabled,
    }
}

/// 读取某个分身的详细 `SOUL.md`（本机直接读磁盘）。
pub fn read_local_bot_soul_in(hermes_home: &Path, bot_id: &str) -> Result<String, String> {
    let id = validate_bot_id(bot_id)?;
    let soul_path = bot_dir_in(hermes_home, &id).join("SOUL.md");
    if !soul_path.exists() {
        return Ok(String::new());
    }
    fs::read_to_string(&soul_path).map_err(|e| format!("读取 SOUL.md 失败: {e}"))
}

/// 创建新专家分身（本机：优先调 `hermes profile create` 克隆凭证与基础配置，再写入 `profile.yaml`、`SOUL.md` 与可选 `model`）。
pub async fn create_local_bot_in(
    hermes_home: &Path,
    input: CreateBotInput,
) -> Result<BotSummary, String> {
    let id = validate_bot_id(&input.id)?;
    if id == "default" {
        return Err("default 是内置主分身，请换一个代号".to_string());
    }
    let target_dir = bot_dir_in(hermes_home, &id);
    if target_dir.exists() {
        return Err(format!("分身 @{id} 已存在"));
    }

    // 尝试调用本机 hermes CLI 克隆基础鉴权凭证（不阻塞失败：CLI 不在 PATH 时直接创建干净目录并软链/复制 .env）
    let enriched_path = format!(
        "/opt/homebrew/bin:/usr/local/bin:{}/.local/bin:/usr/bin:/bin:{}",
        dirs::home_dir().unwrap_or_default().display(),
        std::env::var("PATH").unwrap_or_default()
    );
    let _ = Command::new("hermes")
        .args(["profile", "create", &id, "--clone-from", "default"])
        .env("HERMES_HOME", hermes_home)
        .env("PATH", enriched_path)
        .output()
        .await;

    fs::create_dir_all(&target_dir)
        .map_err(|e| format!("创建分身目录失败: {e}"))?;

    // 若 CLI 未自动复制 .env，从主目录复制静态密钥文件（0o600）确保新分身立即可调用模型
    let root_env = hermes_home.join(".env");
    let bot_env = target_dir.join(".env");
    if root_env.is_file() && !bot_env.exists() {
        let _ = fs::copy(&root_env, &bot_env);
    }

    write_bot_files_in(
        hermes_home,
        &UpdateBotInput {
            id: id.clone(),
            name: input.name,
            description: input.description,
            model: input.model,
            soul: input.soul,
        },
    )
}

/// 更新分身的 `profile.yaml`（含 `ui_meta.hermes-bots` 标记）、`SOUL.md` 与绑定模型。
pub fn write_bot_files_in(
    hermes_home: &Path,
    input: &UpdateBotInput,
) -> Result<BotSummary, String> {
    let id = validate_bot_id(&input.id)?;
    let target_dir = bot_dir_in(hermes_home, &id);
    if !target_dir.exists() {
        return Err(format!("分身 @{id} 不存在"));
    }

    let clean_name = if input.name.trim().is_empty() {
        id.clone()
    } else {
        input.name.trim().replace('"', "'")
    };
    let clean_desc = input.description.trim().replace('"', "'");
    let clean_model = input
        .model
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    if id != "default" {
        let mut profile_yaml = format!(
            "title: \"{clean_name}\"\ndescription: \"{clean_desc}\"\n"
        );
        if let Some(m) = &clean_model {
            profile_yaml.push_str(&format!("model: \"{m}\"\n"));
        }
        // 官方 Bot Mode 互通元数据标记，让 Hermes 核心与官方桌面端也能识别该分身
        profile_yaml.push_str("ui_meta:\n  hermes-bots: {}\n");
        fs::write(target_dir.join("profile.yaml"), profile_yaml)
            .map_err(|e| format!("写入 profile.yaml 失败: {e}"))?;

        if let Some(m) = &clean_model {
            let cfg_path = target_dir.join("config.yaml");
            let existing = fs::read_to_string(&cfg_path).unwrap_or_default();
            if existing.trim().is_empty() {
                let _ = fs::write(&cfg_path, format!("model: \"{m}\"\n"));
            }
        }
    }

    let soul_body = if input.soul.trim().is_empty() && id != "default" {
        format!(
            "# {clean_name} (@{id})\n\n你是团队中的专家分身 **{clean_name}**。\n职责定位：{clean_desc}\n\n回答保持克制、准确、直击本质；当收到来自其他分身（`Message from 🤖 ...`）的协作请求时，直接给出你的专业结论。\n"
        )
    } else {
        input.soul.clone()
    };
    fs::write(target_dir.join("SOUL.md"), &soul_body)
        .map_err(|e| format!("写入 SOUL.md 失败: {e}"))?;

    Ok(BotSummary {
        id: id.clone(),
        name: clean_name,
        description: clean_desc,
        model: clean_model,
        is_default: id == "default",
        has_soul: !soul_body.trim().is_empty(),
        busy: false,
    })
}

/// 删除本机非 default 分身目录。
pub fn delete_local_bot_in(hermes_home: &Path, bot_id: &str) -> Result<(), String> {
    let id = validate_bot_id(bot_id)?;
    if id == "default" {
        return Err("默认主分身不能删除".to_string());
    }
    let target_dir = hermes_home.join("profiles").join(&id);
    if target_dir.exists() {
        fs::remove_dir_all(&target_dir)
            .map_err(|e| format!("删除分身 @{id} 失败: {e}"))?;
    }
    Ok(())
}
```

## **3.3 `src-tauri/src/hermes.rs` 与 `src-tauri/src/lib.rs` 挂载规范**

1. **`hermes.rs` 变更点**：  
   * `SendMessagePayload` 新增字段：

```
#[serde(default)]
pub bot_id: Option<String>,
```

   * 在 `execute_agent_turn_with` 入口首行派生路由：

```
let is_secondary_bot = payload
    .bot_id
    .as_deref()
    .is_some_and(|id| !id.trim().is_empty() && id.trim() != "default");
let profile = profile.scoped_to_bot(payload.bot_id.as_deref());
```

   * **铁律 16 落地**：当 `is_secondary_bot == true` 时，如果 `POST /v1/runs` 返回 `404` 且紧接着回退到 `POST /v1/responses` **依然返回 `404`**，拦截默认错误消息，改发清晰指引：  
     `"网关未启用多路复用（/p/<bot> 返回 404）。请打开专家分身面板一键开启，或在 ~/.hermes/config.yaml 设置 gateway.multiplex_profiles: true 后重启 hermes gateway"`！  
2. **`lib.rs` 新增与升级 Commands（注册进 `tauri::generate_handler!`）**：  
   * `pub mod bots;`  
   * `fetch_bots_workspace(state) -> Result<bots::BotsWorkspaceState, String>`：调用 `tunneled_profile` 后执行 `bots::list_bots_workspace(&state.http_client, &profile).await`。  
   * `get_bot_soul(bot_id: String, state) -> Result<String, String>`：本机节点调 `bots::read_local_bot_soul_in(&bots::hermes_home_dir(), &bot_id)`；远端节点若不支持直接编辑则返回空串并提示在远端编辑。  
   * `create_bot(input: bots::CreateBotInput, state) -> Result<bots::BotSummary, String>`：校验 `is_direct_local_profile`，调用 `bots::create_local_bot_in` 并顺手确保 `enable_local_multiplex_in`（若为远端节点且未开放 HTTP 创建则明确提示在远端服务器运行 `hermes profile create <id>`）。  
   * `update_bot(input: bots::UpdateBotInput, state) -> Result<bots::BotSummary, String>`：调用 `bots::write_bot_files_in`。  
   * `delete_bot(bot_id: String, state) -> Result<(), String>`：调用 `bots::delete_local_bot_in`。  
   * `enable_multiplex_config() -> Result<(), String>`：调用 `bots::enable_local_multiplex_in(&bots::hermes_home_dir())`。  
   * 在 `send_message` 中记录 `ActiveStreamEntry.profile = profile.scoped_to_bot(payload.bot_id.as_deref())`，这样用户按 `Esc`（`cancel_stream`）或实时插话（`steer_stream`）时，`/stop` 与 `/steer` 请求也会自动打到 `/p/<bot_id>/v1/runs/{run_id}/...`！  
   * `respond_approval` 增加可选参数 `bot_id: Option<String>`，调用 `tunneled_profile(&state).await?.scoped_to_bot(bot_id.as_deref())`。

# **第四部分：UI 前端完整生产源代码（GLM-5.4 直接逐字落盘）**

## **4.1 `src/types.ts`（覆盖：包含 v0.3.1 补丁字段与 v0.4 Bot Mode 全套类型）**

```
export interface ProfilePublic {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  hasSshTunnel: boolean;
}

export interface BootstrapState {
  profiles: ProfilePublic[];
  activeProfileId: string;
  configPath: string;
}

export interface NodeCapabilities {
  supportsRuns: boolean;
  supportsApprovals: boolean;
  supportsSteer: boolean;
  supportsSessionsApi: boolean;
  supportsJobsApi: boolean;
}

export interface ConnectionStatus {
  ok: boolean;
  latencyMs: number | null;
  activeModel: string;
  error: string | null;
  capabilities?: NodeCapabilities;
}

export interface BotSummary {
  id: string;
  name: string;
  description: string;
  model?: string | null;
  isDefault: boolean;
  hasSoul: boolean;
  busy: boolean;
}

export interface BotsWorkspaceState {
  bots: BotSummary[];
  isLocalGateway: boolean;
  multiplexEnabled: boolean;
}

export interface CreateBotInput {
  id: string;
  name: string;
  description: string;
  model: string | null;
  soul: string;
}

export interface UpdateBotInput {
  id: string;
  name: string;
  description: string;
  model: string | null;
  soul: string;
}

export interface SkillSummary {
  name: string;
  description: string;
  category: string;
}

export interface MentionCandidate {
  kind: "bot" | "skill";
  name: string;
  label: string;
  description: string;
  accentHex?: string;
}

export interface ModelOption {
  id: string;
  label: string;
  provider?: string | null;
}

export interface RemoteSessionSummary {
  id: string;
  title: string;
  source: string;
  model?: string | null;
  messageCount: number;
  updatedAtMs: number;
}

export interface RemoteMessageItem {
  id: string;
  role: string;
  content: string;
  createdAtMs: number;
}

export interface WorkspaceCatalog {
  skills: SkillSummary[];
  models: ModelOption[];
  remoteSessions: RemoteSessionSummary[];
}

export interface CronJobItem {
  id: string;
  name: string;
  schedule: string;
  prompt: string;
  paused: boolean;
  lastRunAt?: string | null;
}

export interface ComposerAttachment {
  id: string;
  kind: "image" | "text";
  name: string;
  dataUrl?: string;
  textContent?: string;
}

export interface PendingApproval {
  runId: string;
  approvalId: string;
  toolName: string;
  commandPreview: string;
  detail: string;
  resolvedChoice?: string;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export type StreamEvent =
  | {
      type: "started";
      responseId: string;
      runId?: string | null;
      sessionId?: string | null;
    }
  | { type: "reasoning_delta"; delta: string }
  | { type: "text_delta"; delta: string }
  | {
      type: "tool_call_started";
      callId: string;
      name: string;
      arguments: string;
    }
  | { type: "tool_call_args_delta"; callId: string; delta: string }
  | { type: "tool_call_finished"; callId: string; output: string }
  | {
      type: "approval_requested";
      runId: string;
      approvalId: string;
      toolName: string;
      commandPreview: string;
      detail: string;
    }
  | { type: "approval_resolved"; approvalId: string; choice: string }
  | {
      type: "usage";
      inputTokens: number;
      outputTokens: number;
      totalTokens: number;
    }
  | {
      type: "completed";
      responseId: string;
      runId?: string | null;
      sessionId?: string | null;
      incomplete: boolean;
      cancelled?: boolean;
    }
  | { type: "error"; message: string };

export interface ToolCallItem {
  callId: string;
  name: string;
  arguments: string;
  output?: string;
  status: "running" | "done";
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  /** 多专家圆桌或分身会话中标识该条回答出自哪位专家分身 */
  authorBotId?: string;
  authorBotName?: string;
  images?: string[];
  attachedFiles?: string[];
  steeredNotes?: string[];
  reasoning?: string;
  toolCalls?: ToolCallItem[];
  pendingApproval?: PendingApproval;
  approvalHistory?: PendingApproval[];
  usage?: TokenUsage;
  responseId?: string;
  runId?: string;
  status: "streaming" | "done" | "incomplete" | "error" | "cancelled";
  errorMessage?: string;
  createdAt: number;
}

export interface ChatThread {
  id: string;
  title: string;
  profileId: string;
  /** 该对话归属的专家分身 ID（缺省为 "default"） */
  botId?: string;
  /** 是否为该专家分身唯一的置顶永久对话（Canonical "Bot Chat"） */
  isCanonicalBotChat?: boolean;
  /** 若为多专家圆桌讨论室，记录参与讨论的 2~4 个分身 ID */
  participantBotIds?: string[];
  sessionKey: string;
  remoteSessionId?: string | null;
  seedHistoryOnce?: boolean;
  source?: string;
  workingDir?: string | null;
  modelOverride?: string | null;
  lastResponseId: string | null;
  messages: ChatMessage[];
  updatedAt: number;
}
```

## **4.2 `src/lib/bots.ts`（新建：确定性几何色盘、Canonical Bot Chat、Routines 前缀与圆桌纯逻辑）**

```
import type { BotSummary, ChatMessage, ChatThread, CronJobItem } from "../types.ts";

/** 克制的 8 色几何色盘（深浅色背景下均有良好可读性） */
const BOT_PALETTE = [
  "#6366f1", // Indigo
  "#10b981", // Emerald
  "#f59e0b", // Amber
  "#ec4899", // Pink
  "#0ea5e9", // Sky
  "#8b5cf6", // Violet
  "#14b8a6", // Teal
  "#f97316", // Orange
];

export const MAX_ROUNDTABLE_ROUNDS = 2;
export const MAX_ROUNDTABLE_TURNS = 6;

const SILENT_SENTINELS = new Set([
  "[pass]",
  "[silent]",
  "no_reply",
  "[no_reply]",
  "[静默]",
  "pass",
]);

/** 根据 botId 计算永恒不变的身份色值 */
export function botAccentHex(botId?: string | null): string {
  const id = (botId || "default").trim().toLowerCase();
  if (id === "default") return "#71717a"; // Zinc-500
  let hash = 2166136261;
  for (let i = 0; i < id.length; i += 1) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return BOT_PALETTE[Math.abs(hash) % BOT_PALETTE.length];
}

export function canonicalThreadId(profileId: string, botId: string): string {
  return `botchat:${profileId}:${botId}`;
}

export function canonicalSessionKey(botId: string): string {
  return `botchat-${botId}`;
}

export function ensureCanonicalBotThread(
  threads: ChatThread[],
  profileId: string,
  bot: BotSummary,
  now = Date.now()
): { thread: ChatThread; nextThreads: ChatThread[] } {
  const id = canonicalThreadId(profileId, bot.id);
  const existing = threads.find((t) => t.id === id);
  if (existing) {
    return { thread: existing, nextThreads: threads };
  }
  const created: ChatThread = {
    id,
    // 铁律 18：标题保持 "Bot Chat" 以激活 Hermes 核心的队友协议与 message_agent
    title: "Bot Chat",
    profileId,
    botId: bot.id,
    isCanonicalBotChat: true,
    sessionKey: canonicalSessionKey(bot.id),
    lastResponseId: null,
    messages: [],
    updatedAt: now,
  };
  return { thread: created, nextThreads: [created, ...threads] };
}

/** 解析 Cron 任务名中的 `[bot:<id>]` 官方命名空间前缀 */
export function parseJobBotTag(name: string): {
  botId: string | null;
  cleanName: string;
} {
  const match = /^\[bot:([a-z0-9_-]+)\]\s*(.*)$/i.exec(name.trim());
  if (!match) return { botId: null, cleanName: name };
  return {
    botId: match[1].toLowerCase(),
    cleanName: match[2].trim() || name,
  };
}

export function formatBotJobName(botId: string | null, rawName: string): string {
  const clean = rawName.trim().slice(0, 28);
  if (!botId || botId === "all" || botId === "default") return clean;
  return `[bot:${botId}] ${clean}`;
}

export function filterJobsByBot(
  jobs: CronJobItem[],
  botFilter: string
): CronJobItem[] {
  if (!botFilter || botFilter === "all") return jobs;
  return jobs.filter((job) => {
    const { botId } = parseJobBotTag(job.name);
    if (botFilter === "default") return botId === null || botId === "default";
    return botId === botFilter;
  });
}

/** 判断圆桌成员的回复是否属于"无新观点静默跳过" */
export function isRoundtablePass(text: string): boolean {
  const norm = text.trim().toLowerCase();
  if (!norm) return true;
  return SILENT_SENTINELS.has(norm);
}

/** 从一段发言中提取被 @点名的房间内分身 ID 列表 */
export function mentionedRoomBots(
  text: string,
  participantIds: string[],
  excludeBotId?: string
): string[] {
  const allowed = new Set(participantIds.map((id) => id.toLowerCase()));
  const found: string[] = [];
  const regex = /(?:^|\s)@([a-z0-9_-]+)/gi;
  for (const m of text.matchAll(regex)) {
    const id = m[1].toLowerCase();
    if (allowed.has(id) && id !== excludeBotId && !found.includes(id)) {
      found.push(id);
    }
  }
  return found;
}

/** 为圆桌中的某位分身构造带署名上下文的本轮提示词 */
export function buildRoundtablePrompt(
  bot: BotSummary,
  peers: BotSummary[],
  recentMessages: ChatMessage[]
): string {
  const peerDesc = peers
    .filter((p) => p.id !== bot.id)
    .map((p) => `@${p.id} (${p.name})`)
    .join(", ");

  const transcript = recentMessages
    .slice(-10)
    .filter((m) => m.content.trim().length > 0)
    .map((m) => {
      if (m.role === "user") return `[User]: ${m.content}`;
      const tag = m.authorBotId ? `@${m.authorBotId} (${m.authorBotName || m.authorBotId})` : "Assistant";
      return `[${tag}]: ${m.content}`;
    })
    .join("\n\n");

  return [
    `[Roundtable Context] 你现在是专家分身 @${bot.id} (${bot.name})，正在与 ${peerDesc || "其他专家"} 进行多专家圆桌协作。`,
    `规则：1) 只从你的专业职责（${bot.description || bot.name}）出发补充高价值增量观点或指出漏洞，不要重复他人已说过的客套话；2) 如需某位同伴接力验证，可在回复中 @对方代号；3) 如果前面的发言已经完整准确、你无需补充，请只回复 [PASS] 四个字母。`,
    `--- 最近讨论记录 ---\n${transcript}`,
    `请给出 @${bot.id} 的本轮发言（或回复 [PASS]）：`,
  ].join("\n\n");
}
```

## **4.3 `src/lib/composerInput.ts`（覆盖：支持 `@bot` \+ `@skill` 二合一匹配与 Bot Chat `/new -> /compact`）**

```
import type { BotSummary, MentionCandidate, SkillSummary } from "../types.ts";
import { botAccentHex } from "./bots.ts";

export interface SkillToken {
  start: number;
  query: string;
}

const NAME_CHARS = "[A-Za-z0-9_.:-]";
const SKILL_TOKEN = new RegExp(`(^|\\s)@(${NAME_CHARS}*)$`);
const SKILL_MENTION = new RegExp(`(^|\\s)@(${NAME_CHARS}+)`, "g");

export function skillTokenBefore(text: string, caret: number): SkillToken | null {
  const before = text.slice(0, caret);
  const match = SKILL_TOKEN.exec(before);
  if (!match) return null;
  return { start: before.length - match[2].length - 1, query: match[2] };
}

export function matchSkills(
  skills: SkillSummary[],
  query: string,
  limit = 8
): SkillSummary[] {
  const needle = query.toLowerCase();
  const prefixed: SkillSummary[] = [];
  const mentioned: SkillSummary[] = [];
  for (const skill of skills) {
    const name = skill.name.toLowerCase();
    if (name.startsWith(needle)) {
      prefixed.push(skill);
    } else if (
      needle &&
      (name.includes(needle) || skill.description.toLowerCase().includes(needle))
    ) {
      mentioned.push(skill);
    }
  }
  return [...prefixed, ...mentioned].slice(0, limit);
}

/** 联合匹配专家分身（排前面）与技能（排后面）。仅当总分身 >= 2 时才列出分身候选项。 */
export function matchMentions(
  bots: BotSummary[],
  activeBotId: string,
  skills: SkillSummary[],
  query: string,
  limit = 9
): MentionCandidate[] {
  const needle = query.toLowerCase();
  const botCandidates: MentionCandidate[] = [];

  if (bots.length >= 2) {
    for (const bot of bots) {
      if (bot.id === activeBotId) continue;
      const idMatch = bot.id.toLowerCase().includes(needle);
      const nameMatch = bot.name.toLowerCase().includes(needle);
      const descMatch = needle.length > 0 && bot.description.toLowerCase().includes(needle);
      if (!needle || idMatch || nameMatch || descMatch) {
        botCandidates.push({
          kind: "bot",
          name: bot.id,
          label: bot.name,
          description: bot.description || (bot.isDefault ? "默认主控 Agent" : "专家分身"),
          accentHex: botAccentHex(bot.id),
        });
      }
    }
  }

  const remaining = Math.max(3, limit - botCandidates.length);
  const skillCandidates: MentionCandidate[] = matchSkills(skills, query, remaining).map(
    (sk) => ({
      kind: "skill",
      name: sk.name,
      label: sk.name,
      description: sk.description,
    })
  );

  return [...botCandidates.slice(0, 5), ...skillCandidates].slice(0, limit);
}

export function completeSkill(
  text: string,
  caret: number,
  name: string
): { text: string; caret: number } {
  const token = skillTokenBefore(text, caret);
  if (!token) return { text, caret };
  const inserted = `@${name} `;
  return {
    text: text.slice(0, token.start) + inserted + text.slice(caret),
    caret: token.start + inserted.length,
  };
}

export function skillHintOf(
  text: string,
  skills: SkillSummary[]
): string | null {
  const known = new Set(skills.map((skill) => skill.name.toLowerCase()));
  const hits = new Set<string>();
  for (const match of text.matchAll(SKILL_MENTION)) {
    const name = match[2].replace(/[.,:;!?]+$/, "");
    if (known.has(name.toLowerCase())) hits.add(name);
  }
  return hits.size > 0 ? [...hits].join(" ") : null;
}

export type SlashCommand =
  | { kind: "cwd"; path: string }
  | { kind: "clear-cwd" }
  | { kind: "jobs" }
  | { kind: "bots" }
  | { kind: "group" }
  | { kind: "model" }
  | { kind: "fork" }
  | { kind: "new-or-reset" }
  | { kind: "palette" };

export function parseSlashCommand(text: string): SlashCommand | null {
  const trimmed = text.trim();
  if (trimmed === "/") return { kind: "palette" };
  const [head, ...rest] = trimmed.split(/\s+/);
  const command = head.toLowerCase();
  if (command === "/jobs") return { kind: "jobs" };
  if (command === "/bots" || command === "/agents" || command === "/bot") {
    return { kind: "bots" };
  }
  if (command === "/group" || command === "/roundtable") {
    return { kind: "group" };
  }
  if (command === "/model") return { kind: "model" };
  if (command === "/fork" || command === "/branch") return { kind: "fork" };
  if (command === "/new" || command === "/reset") return { kind: "new-or-reset" };
  if (command === "/cwd") {
    const path = rest.join(" ").trim();
    return path ? { kind: "cwd", path } : { kind: "clear-cwd" };
  }
  return null;
}
```

## **4.4 `src/components/SkillPopover.tsx`（覆盖：支持专家分身与技能同框分组补全）**

```
import React from "react";
import { Sparkles } from "lucide-react";
import { MentionCandidate } from "../types";

interface SkillPopoverProps {
  candidates: MentionCandidate[];
  selectedIndex: number;
  onSelect: (candidate: MentionCandidate) => void;
}

export const SkillPopover: React.FC<SkillPopoverProps> = ({
  candidates,
  selectedIndex,
  onSelect,
}) => {
  if (candidates.length === 0) return null;

  const hasBots = candidates.some((c) => c.kind === "bot");
  const hasSkills = candidates.some((c) => c.kind === "skill");

  return (
    <div className="absolute bottom-full left-0 mb-2 w-80 max-h-60 overflow-y-auto rounded-xl bg-white/95 dark:bg-zinc-900/95 backdrop-blur-xl shadow-xl border border-black/[0.08] dark:border-white/[0.1] p-1 z-30 select-none">
      {candidates.map((item, idx) => {
        const active = idx === selectedIndex;
        const prev = idx > 0 ? candidates[idx - 1] : null;
        const showBotHeader = item.kind === "bot" && idx === 0;
        const showSkillHeader =
          item.kind === "skill" && (!prev || prev.kind !== "skill");

        return (
          <React.Fragment key={`${item.kind}:${item.name}`}>
            {showBotHeader && (
              <div className="px-2.5 py-1 text-[10px] uppercase tracking-wider text-zinc-400">
                专家分身 (Bots)
              </div>
            )}
            {showSkillHeader && (
              <div
                className={`px-2.5 py-1 text-[10px] uppercase tracking-wider text-zinc-400 ${
                  hasBots && hasSkills
                    ? "mt-1 pt-1.5 border-t border-black/[0.05] dark:border-white/[0.07]"
                    : ""
                }`}
              >
                技能 (Skills)
              </div>
            )}
            <button
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                onSelect(item);
              }}
              className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs flex items-start gap-2 transition-colors ${
                active
                  ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                  : "text-zinc-700 dark:text-zinc-300 hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
              }`}
            >
              {item.kind === "bot" ? (
                <span
                  style={{ backgroundColor: item.accentHex || "#6366f1" }}
                  className="w-2.5 h-2.5 rounded-full mt-1 shrink-0"
                />
              ) : (
                <Sparkles className="w-3.5 h-3.5 mt-0.5 shrink-0 opacity-75" />
              )}
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="font-mono font-medium truncate">
                    @{item.name}
                  </span>
                  {item.kind === "bot" && item.label !== item.name && (
                    <span
                      className={`text-[11px] truncate ${
                        active
                          ? "text-zinc-300 dark:text-zinc-600"
                          : "text-zinc-500 dark:text-zinc-400"
                      }`}
                    >
                      · {item.label}
                    </span>
                  )}
                </div>
                {item.description && (
                  <div
                    className={`text-[11px] truncate ${
                      active
                        ? "text-zinc-300 dark:text-zinc-600"
                        : "text-zinc-400 dark:text-zinc-500"
                    }`}
                  >
                    {item.description}
                  </div>
                )}
              </div>
            </button>
          </React.Fragment>
        );
      })}
    </div>
  );
};
```

## **4.5 `src/components/BotsSheet.tsx`（新建：极简专家分身创建、`SOUL.md` 编辑与多路复用开启抽屉）**

```
import React, { useState, useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Bot,
  Plus,
  Pencil,
  Trash2,
  X,
  Check,
  AlertTriangle,
  MessageSquare,
} from "lucide-react";
import { BotSummary, ModelOption } from "../types";
import { botAccentHex } from "../lib/bots";

interface BotsSheetProps {
  open: boolean;
  onClose: () => void;
  bots: BotSummary[];
  activeBotId: string;
  isLocalGateway: boolean;
  multiplexEnabled: boolean;
  models: ModelOption[];
  onSelectBot: (botId: string) => void;
  onRefreshBots: () => Promise<void>;
  onNotify: (msg: string) => void;
}

export const BotsSheet: React.FC<BotsSheetProps> = ({
  open,
  onClose,
  bots,
  activeBotId,
  isLocalGateway,
  multiplexEnabled,
  models,
  onSelectBot,
  onRefreshBots,
  onNotify,
}) => {
  const [editingId, setEditingId] = useState<string | null>(null); // "NEW" or existing bot.id
  const [idInput, setIdInput] = useState("");
  const [nameInput, setNameInput] = useState("");
  const [descInput, setDescInput] = useState("");
  const [modelInput, setModelInput] = useState("");
  const [soulInput, setSoulInput] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setEditingId(null);
      setError(null);
      setConfirmDeleteId(null);
    }
  }, [open]);

  if (!open) return null;

  const startCreate = () => {
    setEditingId("NEW");
    setIdInput("");
    setNameInput("");
    setDescInput("");
    setModelInput("");
    setSoulInput("");
    setError(null);
  };

  const startEdit = async (bot: BotSummary) => {
    setEditingId(bot.id);
    setIdInput(bot.id);
    setNameInput(bot.name);
    setDescInput(bot.description);
    setModelInput(bot.model || "");
    setError(null);
    try {
      const soul = await invoke<string>("get_bot_soul", { botId: bot.id });
      setSoulInput(soul);
    } catch {
      setSoulInput("");
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      if (editingId === "NEW") {
        const created = await invoke<BotSummary>("create_bot", {
          input: {
            id: idInput.trim().toLowerCase(),
            name: nameInput.trim() || idInput.trim(),
            description: descInput.trim(),
            model: modelInput.trim() || null,
            soul: soulInput,
          },
        });
        await onRefreshBots();
        setEditingId(null);
        onNotify(`已创建专家分身 @${created.id}`);
        onSelectBot(created.id);
        onClose();
      } else if (editingId) {
        await invoke<BotSummary>("update_bot", {
          input: {
            id: editingId,
            name: nameInput.trim() || editingId,
            description: descInput.trim(),
            model: modelInput.trim() || null,
            soul: soulInput,
          },
        });
        await onRefreshBots();
        setEditingId(null);
        onNotify(`已更新 @${editingId} 配置与 SOUL.md`);
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (botId: string) => {
    if (confirmDeleteId !== botId) {
      setConfirmDeleteId(botId);
      return;
    }
    setConfirmDeleteId(null);
    try {
      await invoke("delete_bot", { botId });
      await onRefreshBots();
      if (activeBotId === botId) {
        onSelectBot("default");
      }
      onNotify(`已删除分身 @${botId}`);
    } catch (err) {
      setError(String(err));
    }
  };

  const handleEnableMultiplex = async () => {
    try {
      await invoke("enable_multiplex_config");
      await onRefreshBots();
      onNotify("已写入 multiplex_profiles: true，请重启一次 hermes gateway 生效");
    } catch (err) {
      setError(String(err));
    }
  };

  return (
    <div
      onClick={onClose}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          if (editingId) setEditingId(null);
          else onClose();
        }
      }}
      className="fixed inset-0 z-50 bg-black/25 dark:bg-black/50 backdrop-blur-[2px] flex items-start justify-center pt-[12vh] px-4 select-none"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg rounded-2xl bg-white/95 dark:bg-zinc-900/95 backdrop-blur-2xl shadow-2xl border border-black/[0.08] dark:border-white/[0.1] overflow-hidden"
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-black/[0.06] dark:border-white/[0.08]">
          <div className="flex items-center gap-2 text-sm font-medium text-zinc-800 dark:text-zinc-100">
            <Bot className="w-4 h-4 text-zinc-400" />
            <span>
              {editingId === "NEW"
                ? "新建专家分身"
                : editingId
                  ? `编辑分身 @${editingId}`
                  : "专家分身团队 (Hermes Bots)"}
            </span>
          </div>
          <div className="flex items-center gap-1">
            {!editingId && isLocalGateway && (
              <button
                type="button"
                onClick={startCreate}
                title="新建专家分身"
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900 hover:opacity-90"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>新建分身</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* 网关多路复用引导条：仅在已有多个分身但本机尚未开启 multiplex_profiles 时提示 */}
        {!editingId && isLocalGateway && bots.length >= 2 && !multiplexEnabled && (
          <div className="px-4 py-2.5 bg-amber-500/10 border-b border-amber-500/20 flex items-center justify-between gap-2 text-xs text-amber-700 dark:text-amber-300">
            <div className="flex items-center gap-1.5 min-w-0">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">
                需开启网关多路复用才能通过单端口路由各分身
              </span>
            </div>
            <button
              type="button"
              onClick={handleEnableMultiplex}
              className="px-2.5 py-1 rounded-md bg-amber-500 text-white font-medium shrink-0 hover:bg-amber-600"
            >
              一键写入配置
            </button>
          </div>
        )}

        {error && (
          <div className="px-4 py-2 text-xs text-rose-500 bg-rose-500/10">
            {error}
          </div>
        )}

        {editingId ? (
          <form onSubmit={handleSave} className="p-4 space-y-3 text-xs">
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="block text-[11px] text-zinc-500 mb-1">
                  代号 (@handle，小写字母/数字)
                </label>
                <input
                  type="text"
                  required
                  disabled={editingId !== "NEW"}
                  value={idInput}
                  onChange={(e) => setIdInput(e.target.value)}
                  placeholder="如 coder、researcher"
                  className="w-full px-2.5 py-1.5 rounded-lg border border-black/[0.1] dark:border-white/[0.12] bg-white dark:bg-zinc-900 font-mono disabled:opacity-50 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-[11px] text-zinc-500 mb-1">
                  显示名称
                </label>
                <input
                  type="text"
                  value={nameInput}
                  onChange={(e) => setNameInput(e.target.value)}
                  placeholder="如 Rust 架构师"
                  className="w-full px-2.5 py-1.5 rounded-lg border border-black/[0.1] dark:border-white/[0.12] bg-white dark:bg-zinc-900 focus:outline-none"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="block text-[11px] text-zinc-500 mb-1">
                  一句话职责简介
                </label>
                <input
                  type="text"
                  value={descInput}
                  onChange={(e) => setDescInput(e.target.value)}
                  placeholder="负责并发安全审计与性能优化"
                  className="w-full px-2.5 py-1.5 rounded-lg border border-black/[0.1] dark:border-white/[0.12] bg-white dark:bg-zinc-900 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-[11px] text-zinc-500 mb-1">
                  专属绑定模型（留空则继承节点默认）
                </label>
                <input
                  type="text"
                  list="dermes-bot-models"
                  value={modelInput}
                  onChange={(e) => setModelInput(e.target.value)}
                  placeholder="默认继承"
                  className="w-full px-2.5 py-1.5 rounded-lg border border-black/[0.1] dark:border-white/[0.12] bg-white dark:bg-zinc-900 font-mono focus:outline-none"
                />
                <datalist id="dermes-bot-models">
                  {models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </datalist>
              </div>
            </div>

            <div>
              <label className="block text-[11px] text-zinc-500 mb-1">
                人格与常驻指令 (SOUL.md，留空自动生成模板)
              </label>
              <textarea
                rows={6}
                value={soulInput}
                onChange={(e) => setSoulInput(e.target.value)}
                placeholder="定义这位专家的行事准则、代码风格要求与输出偏好..."
                className="w-full p-2.5 rounded-xl border border-black/[0.1] dark:border-white/[0.12] bg-white dark:bg-zinc-900 font-mono text-[11.5px] leading-relaxed resize-none focus:outline-none selectable-text"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setEditingId(null)}
                className="px-3 py-1.5 rounded-lg text-zinc-500 hover:bg-black/[0.05] dark:hover:bg-white/[0.07]"
              >
                返回
              </button>
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-lg bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900 font-medium disabled:opacity-40"
              >
                <Check className="w-3.5 h-3.5" />
                <span>{saving ? "保存中..." : "保存分身"}</span>
              </button>
            </div>
          </form>
        ) : (
          <div className="max-h-80 overflow-y-auto p-2 space-y-1">
            {bots.map((bot) => {
              const active = bot.id === activeBotId;
              return (
                <div
                  key={bot.id}
                  className={`flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl text-xs transition-colors ${
                    active
                      ? "bg-black/[0.05] dark:bg-white/[0.08]"
                      : "hover:bg-black/[0.03] dark:hover:bg-white/[0.04]"
                  }`}
                >
                  <div
                    onClick={() => {
                      onSelectBot(bot.id);
                      onClose();
                    }}
                    className="flex items-center gap-2.5 min-w-0 flex-1 cursor-pointer"
                  >
                    <span
                      style={{ backgroundColor: botAccentHex(bot.id) }}
                      className="w-2.5 h-2.5 rounded-full shrink-0"
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="font-medium text-zinc-900 dark:text-zinc-100 truncate">
                          {bot.name}
                        </span>
                        <span className="font-mono text-[11px] text-zinc-400">
                          @{bot.id}
                        </span>
                        {bot.model && (
                          <span className="font-mono text-[10px] px-1.5 py-0.2 rounded bg-black/[0.04] dark:bg-white/[0.07] text-zinc-500 truncate max-w-[130px]">
                            {bot.model}
                          </span>
                        )}
                      </div>
                      {bot.description && (
                        <div className="text-[11px] text-zinc-400 truncate mt-0.5">
                          {bot.description}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        onSelectBot(bot.id);
                        onClose();
                      }}
                      title="进入永久 Bot Chat"
                      className="p-1.5 rounded-md text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
                    >
                      <MessageSquare className="w-3.5 h-3.5" />
                    </button>
                    {isLocalGateway && (
                      <button
                        type="button"
                        onClick={() => void startEdit(bot)}
                        title="编辑 SOUL.md 与模型"
                        className="p-1.5 rounded-md text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {isLocalGateway && !bot.isDefault && (
                      <button
                        type="button"
                        onClick={() => void handleDelete(bot.id)}
                        title={
                          confirmDeleteId === bot.id
                            ? "再点一次永久删除该分身"
                            : "删除分身"
                        }
                        className={`p-1.5 rounded-md transition-colors ${
                          confirmDeleteId === bot.id
                            ? "text-rose-600 bg-rose-500/10"
                            : "text-zinc-400 hover:text-rose-500 hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
                        }`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
```

## **4.6 `src/components/RoundtableModal.tsx`（新建：2～4 位专家分身圆桌讨论发起器）**

```
import React, { useState, useEffect } from "react";
import { Users, Check, X } from "lucide-react";
import { BotSummary } from "../types";
import { botAccentHex } from "../lib/bots";

interface RoundtableModalProps {
  open: boolean;
  onClose: () => void;
  bots: BotSummary[];
  onStartRoundtable: (title: string, participantBotIds: string[]) => void;
}

export const RoundtableModal: React.FC<RoundtableModalProps> = ({
  open,
  onClose,
  bots,
  onStartRoundtable,
}) => {
  const [selected, setSelected] = useState<string[]>([]);
  const [title, setTitle] = useState("");

  useEffect(() => {
    if (open) {
      setSelected(bots.slice(0, Math.min(3, bots.length)).map((b) => b.id));
      setTitle("");
    }
  }, [open, bots]);

  if (!open) return null;

  const toggle = (id: string) => {
    setSelected((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= 4) return prev;
      return [...prev, id];
    });
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (selected.length < 2) return;
    const defaultTitle = `圆桌：${selected.map((id) => `@${id}`).join(" · ")}`;
    onStartRoundtable(title.trim() || defaultTitle, selected);
    onClose();
  };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 bg-black/25 dark:bg-black/50 backdrop-blur-[2px] flex items-start justify-center pt-[16vh] px-4 select-none"
    >
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={handleSubmit}
        className="w-full max-w-md rounded-2xl bg-white/95 dark:bg-zinc-900/95 backdrop-blur-2xl shadow-2xl border border-black/[0.08] dark:border-white/[0.1] overflow-hidden text-xs"
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-black/[0.06] dark:border-white/[0.08]">
          <div className="flex items-center gap-2 text-sm font-medium text-zinc-800 dark:text-zinc-100">
            <Users className="w-4 h-4 text-zinc-400" />
            <span>发起多专家圆桌讨论 (2–4 位)</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg text-zinc-400 hover:text-zinc-700"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-3">
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="讨论议题名称（可选，如：架构评审红蓝对抗）"
            className="w-full px-3 py-1.5 rounded-lg border border-black/[0.1] dark:border-white/[0.12] bg-white dark:bg-zinc-900 focus:outline-none"
          />

          <div className="space-y-1 max-h-56 overflow-y-auto">
            {bots.map((bot) => {
              const checked = selected.includes(bot.id);
              return (
                <button
                  key={bot.id}
                  type="button"
                  onClick={() => toggle(bot.id)}
                  className={`w-full flex items-center justify-between px-3 py-2 rounded-xl text-left transition-colors ${
                    checked
                      ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                      : "text-zinc-700 dark:text-zinc-300 hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      style={{ backgroundColor: botAccentHex(bot.id) }}
                      className="w-2.5 h-2.5 rounded-full shrink-0"
                    />
                    <span className="font-medium truncate">{bot.name}</span>
                    <span className="font-mono opacity-60">@{bot.id}</span>
                  </div>
                  {checked && <Check className="w-3.5 h-3.5 shrink-0" />}
                </button>
              );
            })}
          </div>

          <div className="flex items-center justify-between pt-1">
            <span className="text-[11px] text-zinc-400">
              已选 {selected.length} / 4 位专家（无补充观点者自动静默跳过）
            </span>
            <button
              type="submit"
              disabled={selected.length < 2}
              className="px-3.5 py-1.5 rounded-lg bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900 font-medium disabled:opacity-30"
            >
              进入圆桌
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};
```

## **4.7 `src/components/Sidebar.tsx`（覆盖：当 `bots.length >= 2` 时顶部渐进浮现紧凑专家分身槽）**

x  
import React from "react";  
import { Trash2, Pin, PinOff, Settings2, Users } from "lucide-react";  
import { BotSummary, ChatThread } from "../types";  
import { botAccentHex } from "../lib/bots";

interface SidebarProps {  
mode: "pinned" \| "floating";  
bots: BotSummary\[\];  
activeBotId: string;  
streamingBotId: string \| null;  
threads: ChatThread\[\];  
activeThreadId: string \| null;  
onSelectBot: (botId: string) \=\> void;  
onOpenBotsSheet: () \=\> void;  
onSelectThread: (id: string) \=\> void;  
onDeleteThread: (id: string) \=\> void;  
onTogglePin: () \=\> void;  
onMouseLeaveFloating?: () \=\> void;  
}

export const Sidebar: React.FC \= ({  
mode,  
bots,  
activeBotId,  
streamingBotId,  
threads,  
activeThreadId,  
onSelectBot,  
onOpenBotsSheet,  
onSelectThread,  
onDeleteThread,  
onTogglePin,  
onMouseLeaveFloating,  
}) \=\> {  
const isFloating \= mode \=== "floating";  
const showBotRoster \= bots.length \>= 2;  
// 排除置顶的 Canonical Bot Chat（它们已由上方专家分身行直接代表，避免重复占行）  
const regularThreads \= showBotRoster  
? threads.filter((t) \=\> \!t.isCanonicalBotChat)  
: threads;

const containerClass \= isFloating  
? "fixed left-2.5 top-12 bottom-3 w-60 rounded-2xl bg-white/90 dark:bg-zinc-900/90 backdrop-blur-2xl shadow-2xl border border-black/\[0.08\] dark:border-white/\[0.1\] flex flex-col select-none z-40"  
: "w-56 shrink-0 h-full flex flex-col border-r border-black/\[0.06\] dark:border-white/\[0.07\] bg-transparent select-none";

return (  
\<aside  
onMouseLeave={isFloating ? onMouseLeaveFloating : undefined}  
className={containerClass}  
\>  
\<div  
data-tauri-drag-region={\!isFloating ? true : undefined}  
className={`flex items-center justify-between px-3 ${ isFloating ? "h-9 pt-1" : "h-11 pl-[76px]" } shrink-0`}  
\>

{showBotRoster ? "工作区" : "历史对话"}

\<button  
type="button"  
onClick={onTogglePin}  
title={isFloating ? "固定侧边栏 (⌘B)" : "收起侧边栏 (⌘B)"}  
className="p-1 rounded-md text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 hover:bg-black/\[0.05\] dark:hover:bg-white/\[0.07\] transition-colors"  
\>  
{isFloating ? (

) : (

)}

```
  {/* 渐进式专家分身花名册：铁律 19，仅当 bots.length >= 2 时渲染 */}
  {showBotRoster && (
    <div className="px-2 pb-2 mb-1 border-b border-black/[0.05] dark:border-white/[0.07]">
      <div className="flex items-center justify-between px-2 py-1 text-[10.5px] font-medium text-zinc-400 dark:text-zinc-500">
        <span>专家分身</span>
        <button
          type="button"
          onClick={onOpenBotsSheet}
          title="管理专家分身"
          className="p-0.5 rounded hover:text-zinc-700 dark:hover:text-zinc-200"
        >
          <Settings2 className="w-3 h-3" />
        </button>
      </div>
      <div className="space-y-0.5">
        {bots.map((bot) => {
          const isSelected =
            activeBotId === bot.id &&
            (activeThreadId === null ||
              activeThreadId.startsWith("botchat:"));
          const isWorking = bot.busy || streamingBotId === bot.id;

          return (
            <button
              key={bot.id}
              type="button"
              onClick={() => onSelectBot(bot.id)}
              className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-[13px] transition-colors ${
                isSelected
                  ? "bg-black/[0.07] dark:bg-white/[0.11] text-zinc-900 dark:text-zinc-100 font-medium"
                  : "text-zinc-600 dark:text-zinc-400 hover:bg-black/[0.04] dark:hover:bg-white/[0.05]"
              }`}
            >
              <div className="flex items-center gap-2 min-w-0">
                <span
                  style={{ backgroundColor: botAccentHex(bot.id) }}
                  className={`w-2 h-2 rounded-full shrink-0 ${
                    isWorking ? "animate-ping" : ""
                  }`}
                />
                <span className="truncate">{bot.name}</span>
              </div>
              <span className="font-mono text-[10px] text-zinc-400 shrink-0">
                @{bot.id}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  )}

  <div className="flex-1 overflow-y-auto px-2 py-1 space-y-0.5">
    {showBotRoster && regularThreads.length > 0 && (
      <div className="px-2 py-1 text-[10.5px] font-medium text-zinc-400 dark:text-zinc-500">
        会话与圆桌
      </div>
    )}
    {regularThreads.map((thread) => {
      const active = thread.id === activeThreadId;
      const isRoundtable =
        thread.participantBotIds && thread.participantBotIds.length >= 2;
      const badge =
        thread.source &&
        thread.source !== "local" &&
        thread.source !== "api"
          ? thread.source.toUpperCase().slice(0, 4)
          : thread.botId && thread.botId !== "default" && showBotRoster
            ? `@${thread.botId}`
            : null;

      retur
```

n (  
\<div  
key={thread.id}  
onClick={() \=\> onSelectThread(thread.id)}  
className={`group flex items-center justify-between px-2.5 py-1.5 rounded-lg text-[13px] cursor-pointer transition-colors ${ active ? "bg-black/[0.07] dark:bg-white/[0.11] text-zinc-900 dark:text-zinc-100 font-medium" : "text-zinc-600 dark:text-zinc-400 hover:bg-black/[0.04] dark:hover:bg-white/[0.05]" }`}  
\>

{isRoundtable && (

)}  
{thread.title \|\| "新对话"}  
{badge && (

{badge}

)}

\<button  
type="button"  
onClick={(e) \=\> {  
e.stopPropagation();  
onDeleteThread(thread.id);  
}}  
title="删除"  
className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-black/\[0.07\] dark:hover:bg-white/\[0.1\] text-zinc-400 hover:text-rose-500 transition-all shrink-0"  
\>

);  
})}

);  
};

````

### 4.8 其余现有组件的精确挂载点（供 GLM-5.4 逐项合入）

1. **`TitleBar.tsx`**：新增可选 Props `activeBot?: BotSummary` 与 `totalBotsCount?: number`、`onOpenBotsSheet?: () => void`。当 `(totalBotsCount ?? 0) >= 2 && activeBot` 时，在顶栏左侧连接胶囊旁显示一枚极简身份胶囊：`<button onClick={onOpenBotsSheet}> <span style={{backgroundColor: botAccentHex(activeBot.id)}} className="w-2 h-2 rounded-full" /> <span>{activeBot.name}</span> </button>`；当 `totalBotsCount <= 1` 时不渲染任何多余元素。
2. **`ExecutionTrace.tsx`**：在渲染 `tools.map` 时，识别 `const isBotHandoff = tool.name === "message_agent" || tool.name === "delegate_task";`，若为真则使用 `<Users className="w-3 h-3 text-indigo-500 shrink-0" />` 替代默认 `<Terminal />`，并在 L1 摘要显示 `正在与专家分身协作 · ${argPreview}`。
3. **`MessageItem.tsx`**：当 `message.role === "assistant" && message.authorBotName`（用于多专家圆桌讨论）时，在消息顶部渲染一行紧凑发言人署名：
   ```tsx
   {message.authorBotName && (
     <div className="flex items-center gap-1.5 mb-1 text-xs font-medium text-zinc-600 dark:text-zinc-300 select-none">
       <span
         style={{ backgroundColor: botAccentHex(message.authorBotId) }}
         className="w-2 h-2 rounded-full"
       />
       <span>{message.authorBotName}</span>
       {message.authorBotId && (
         <span className="font-mono text-[10.5px] text-zinc-400">
           @{message.authorBotId}
         </span>
       )}
     </div>
   )}
````

1. **`JobsSheet.tsx`**：新增可选 Props `bots: BotSummary[]` 与 `defaultBotId: string`。当 `bots.length >= 2` 时，在列表上方增加一行分身过滤胶囊（`全部` \+ 各 `bot.name`）；调用 `create_cron_job` 时通过 `formatBotJobName(selectedBotFilter, prompt)` 自动为非 `default` 分身写入 `[bot:<id>]`  标准前缀，列表中用 `parseJobBotTag(job.name)` 展示干净标题与 `@bot` 微标。  
2. **`CommandPalette.tsx`**：新增 `onOpenBotsSheet: () => void` 与 `onOpenRoundtable: () => void`、`bots: BotSummary[]`。  
   * 常驻加入 `专家分身管理 (Hermes Bots)...`（快捷键提示 `/bots`）；  
   * 当 `bots.length >= 2` 时，自动加入 `发起多专家圆桌讨论 (Roundtable)...`（快捷键提示 `/group`），以及各分身的快速跳转项 `切换至专家：${bot.name} (@${bot.id})`。  
3. **`Composer.tsx`**：  
   * 新增 Props `bots: BotSummary[]`、`activeBotId: string`、`isCanonicalBotChat: boolean`、`onOpenBotsSheet: () => void`、`onOpenRoundtable: () => void`。  
   * 将 `matchSkills` 替换为 `matchMentions(bots, activeBotId, skills, skillToken.query)` 传给 `<SkillPopover candidates={matchedCandidates} ... />`。  
   * 在 `runCommand` 中处理新增的斜杠命令：  
     * `case "bots": onOpenBotsSheet(); break;`  
     * `case "group": onOpenRoundtable(); break;`  
     * `case "new-or-reset":` **铁律 18**——若 `isCanonicalBotChat` 为真，自动调用 `onSend("/compact", [], null)` 并触发 `onNotify("已在永久 Bot Chat 中转为 /compact 压缩上下文，长期合作记忆保留")`；若为普通会话则正常开启新对话！  
4. **`App.tsx` 总装与多专家圆桌串行调度器（`runRoundtableTurn`）**：  
   * 新增状态 `botsWorkspace: BotsWorkspaceState` 与 `activeBotId: string`（默认 `"default"`），在 `refreshCatalog` 时并行调用 `invoke<BotsWorkspaceState>("fetch_bots_workspace")` 更新。  
   * 点击分身 `handleSelectBot(botId)`：置 `setActiveBotId(botId)`，调用 `ensureCanonicalBotThread(threadsRef.current, activeProfileId, bot)` 定位或创建该分身的 `"Bot Chat"` 并置为 `activeThreadId`！  
   * Stage-0 空状态标题：若当前 `activeBotId !== "default"`，居中展示带身份色点的 `activeBot.name` 及一行极淡的 `activeBot.description`；默认主分身仍保持纯粹的 `Hermes`。  
   * 圆桌调度：当 `currentThread?.participantBotIds && currentThread.participantBotIds.length >= 2` 时，`handleSend` 进入 `runRoundtableTurn` 循环（最多 `MAX_ROUNDTABLE_ROUNDS = 2` 轮、总计不超过 `MAX_ROUNDTABLE_TURNS = 6` 次调用）：  
     4. 第 1 轮队列：若用户消息中显式 `@点名` 了房间内的分身（`mentionedRoomBots` 非空），被点名的分身优先发言；否则全体 `participantBotIds` 依次串行发言。  
     5. 每一棒使用带 `botId: speaker.id`、`authorBotId: speaker.id`、`authorBotName: speaker.name`、`sessionKey: "group-" + thread.id + "-" + speaker.id`、`prompt: buildRoundtablePrompt(speaker, participantBots, latestThreadMessages)` 发起单轮流式 `send_message` 请求并 `await` 完成。  
     6. 每一棒结束后检查：若用户已按 `Esc`（`cancelledReqIdRef` 命中），立即 `break` 终止整场圆桌；若该分身输出命中 `isRoundtablePass(outputText)`（如 `[PASS]`），自动将该条静默气泡从 `thread.messages` 中剔除；若该分身在发言中 `@点名` 了房间内其他同伴，将其加入下一轮追问队列；若整轮无追问则提前优雅收轮！

