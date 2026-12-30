# 29-V130-PROVIDER-MODEL-STUDIO - Dermes v1.3.0 可视化渠道与模型管理台（借鉴 Hermes 生态与避坑重构·内置与自定义渠道·探测勾选防刷屏·本机与 SSH 双模同步）详细设计与实施文档（GPT-6.3 Astra 专版）

Dermes 29：v1.3.0 可视化渠道与模型管理台（借鉴 Hermes 前端生态与避坑重构 · 内置与自定义渠道 · 探测勾选防刷屏 · 本机与 SSH 双模同步）详细设计与实施文档（GPT-6.3 Astra 专版）

文档定位与前置基线声明：

本文档（Doc 29）补齐 Dermes 在算力上游配置层的最后一块核心拼图——可视化添加与管理 AI 渠道（Providers）和模型（Models），编号为 Milestone 40 ～ Milestone 42（目标版本 v1.3.0）。
设计方法论（拒绝闭门造车）：在设计本模块前，系统梳理并对比了 NousResearch 官方 Hermes Desktop（apps/desktop）、官方 Hermes Dashboard（hermes dashboard :9119 / web_routers/config_env.py）、hermes_cli/config_providers.py 最新 v12+ 配置规范，以及 Open WebUI / Cherry Studio / OneAPI 聚合路由器的成熟交互范式；既做到与上游 ~/.hermes/config.yaml + ~/.hermes/.env 存储协议 100% 原生互通，又从架构上一次性规避了官方桌面端近期暴露的 6 个高频痛点与缺陷。
设计原则延续：严格遵守 Dermes「Day-0 首屏与主顶栏 0 新增常驻按钮 · 渐进式按需浮现 · 单向只写零明文密钥回显 · 本机与 SSH 网关同权 · 纯 HTTP 节点诚实降级」的核心铁律。

## 第一部分：现有 Hermes 前端生态深度调研与 Dermes 重构取舍

### 1.1 上游 Hermes Agent 真实配置契约（杜绝自造私有格式）

在 Hermes Agent（v1.1.1 及 2026 主干 v12+ 配置规范）中，渠道与模型的持久化严格遵循**"密钥进 .env、路由与白名单进 config.yaml、按分身家目录隔离"**三大准则：

分身目录边界：
主智能体（default）对应 ~/.hermes/config.yaml 与 ~/.hermes/.env；
具名专家分身（<bot_id>）对应 ~/.hermes/profiles/<bot_id>/config.yaml 与 ~/.hermes/profiles/<bot_id>/.env。
内置官方渠道（Built-in Providers）：
无需写 providers: 字典，只需在对应 .env 中写入标准 UPPER_SNAKE 环境变量（例如 OPENROUTER_API_KEY、ANTHROPIC_API_KEY、OPENAI_API_KEY、DEEPSEEK_API_KEY、GEMINI_API_KEY、XAI_API_KEY、GLM_API_KEY、MOONSHOT_API_KEY、FIREWORKS_API_KEY、MINIMAX_API_KEY），Hermes 即可自动解锁该渠道下的官方模型目录；LM Studio（provider: lmstudio，默认 http://127.0.0.1:1234/v1）则支持免密或带密直连。
自定义第三方 / 聚合 / 本地渠道（Modern providers: Map，替代旧版 custom_providers: 列表）：
现代规范在 config.yaml 顶层 providers: 字典下以稳定的 slug（如 oneapi-main、ollama-local）登记端点元数据，密钥则以独立变量名存入 .env 并通过 key_env 引用（绝不把明文 api_key 写进 config.yaml）：

```yaml
providers:
  ai-router:
    name: "AI Router"
    base_url: "https://api.example.xyz/v1"
    key_env: "PROVIDER_AI_ROUTER_API_KEY"
    api_mode: "chat_completions"        # chat_completions | codex_responses | anthropic_messages
    model: "gpt-6.3-astra"              # 该渠道的默认首选模型
    discover_models: false              # 勾选白名单时设为 false 防百模刷屏；全量动态发现时设为 true
    models:
      gpt-6.3-astra:
        context_length: 200000
      glm-5.4:
        context_length: 131072

```

### 1.2 借鉴官方 Hermes Desktop / Dashboard 与社区前端的 6 大避坑重构表

| 真实场景与上游痛点 | 官方 Hermes Desktop / Dashboard 现状与历史缺陷 | Dermes v1.3.0 的借鉴与重构方案 |
| --- | --- | --- |
| 1. 聚合网关拉取上百个模型导致 ⌘M 刷屏 (Upstream Issue #101764) | 点击 Test 拉取 /v1/models 返回 100+ 模型后，点击 Save 会把全部 100+ 模型强行写入 providers.<id>.models，瞬间淹没模型选择器，只能靠 CLI 手动 unset 清理。 | 「探测 -> 搜索多选勾选 + 手动补录」两步走：拉取到远端模型列表后，展示带搜索框的紧凑勾选清单（默认仅勾选前 5 个或用户点选的模型，支持 [全选 / 清空] 与 [+ 手动添加模型 ID]），精选白名单自动写 discover_models: false，真正让 ⌘M 只出现你常用的精锐模型！ |
| 2. 协议模式缺失导致 Responses / Claude 反代 404 (Upstream Issues #93622, #8181) | 早期表单默认所有自定义端点都是 chat_completions，对仅支持 /v1/responses（codex_responses）或 Anthropic /v1/messages（anthropic_messages）的渠道保存后请求全报 404；切换渠道时还会漏更顶层 api_mode。 | 显式三态协议选择器 + 实时路径预览：表单内置 OpenAI Chat Completions、OpenAI Responses、Anthropic Messages 三选一，并在 Base URL 下方实时灰字预览最终请求端点（如 预览请求端点: https://.../v1/responses，自动防 /v1/v1 重复拼接）。 |
| 3. 保存后再点「测试连接」因密码框留空误报 401 (Upstream Issue #108785) | 编辑已保存渠道时密码框为空（提示留空保持原密钥），但点 Test 时校验接口只读表单字段不读磁盘 .env，发出无鉴权请求当场误报 401 Rejected API Key。 | 后端内存态凭据水合探针：前端坚持单向只写零回显；当编辑已有渠道且 apiKey 输入为空时，Rust / SSH 探针自动在后端从 .env 解析该渠道已保存的 key_env 发起实测，并精准区分 未配置密钥 / 已保存密钥被拒 / 新输入密钥被拒 三种 401 文案。 |
| 4. 编辑旧版 custom_providers: 列表导致丢密钥与丢字段 (Upstream Issues #126589, #126467) | 旧配置中的 custom_providers: 列表项被 UI 编辑保存为 providers: 字典时，官方曾丢失 key_env 引用与 capabilities / extra_headers 等高级字段，并残留旧列表项造成双份冲突。 | 无损升级与未知字段全保留：后端 YAML 读写器同时识别 providers: 与旧版 custom_providers:；编辑旧项时完整继承原 key_env、capabilities、extra_headers、max_output_tokens、request_timeout_seconds 等全部未知键并清理同名旧列表残留。 |
| 5. HERMES_CUSTOM_* 变量名被 Codex 子进程过滤剥离 (Upstream Issue #161821) | 官方合成的 HERMES_CUSTOM_<ID>_API_KEY 命中内部机密前缀清洗规则，在 codex_app_server 子进程中被强制剥离导致报错 Missing environment variable。 | 采用中性规范变量名并双向兼容：新建自定义渠道默认生成 PROVIDER_<SLUG>_API_KEY 存入 .env（既不污染通用 OPENAI_API_KEY，又不会被子进程清洗器误杀）；读取已有渠道时对原有的 HERMES_CUSTOM_* 100% 原样保留兼容。 |
| 6. 上下文小于 64K 启动拒载 & 网关冻结快照感知 (Hermes 64K 规则 & Issues #139740, #141063) | 本地 Ollama / LM Studio 默认 4K/8K 上下文会导致 Hermes 工具链报错；运行中网关对旧会话有冻结路由策略，改完配置在旧会话切模型偶发 model_resolution_failed。 | 64K 阈值温和预警 + 目录即时热刷：填写 context_length < 64000 时行内琥珀色温和提示 "Hermes 工具调用建议上下文 >= 64,000"；保存后立即刷新 fetch_workspace_catalog，并在底部如实提示已打开的旧会话何时需新建对话或重载网关生效。 |

## 0. v1.3.0 专属八条防越界与防回归铁律（Guardrails M1 ～ M8）

gpt-6.3-astra 在实施本模块时，必须无条件遵守以下 8 条铁律：

- **铁律 M1**（主舞台零常驻按钮与既有模态 Tab 计数冻结令）：
TitleBar.tsx、WorkspaceSidebar.tsx、<Composer> 默认空态下不得新增任何常驻按钮（保护 tests/workspace_browser.py Day-0 0 按钮与收起态顶栏 1 按钮断言）。
严禁往 AgentInspectorModal.tsx 增加第 5 个 role="tab"（保护 src/lib/components.test.mjs L437 role="tab" 数量恒为 4 的断言）！也严禁往 SettingsModal.tsx 增加第 4 个顶层 Tab（保护 tests/settings_browser.py nth(0/1/2) 断言）！
渠道与模型管理台必须实现为独立轻量的原生 <dialog data-provider-studio> 组件 ProviderStudioModal.tsx（通过 Portal 挂载在 <main> 之外，保证 document.querySelectorAll("main textarea").length === 1 恒成立），并在 4 个自然上下文锚点 按需唤出：
⌘M 算力透镜（CommandPalette compute 模式）底栏：[+ 添加 / 管理渠道与模型]；
⌘I 智能体档案台 -> 人设与算力 (IdentityTab) 默认模型行旁：[管理渠道与模型]；
⌘, 偏好设置 -> 节点与高级 当前活跃节点下方：[管理服务端渠道与模型]；
斜杠命令 /providers（及 /provider）与 ⌘K 全局命令搜索（搜索 "provider" / "渠道" / "添加模型"）。

- **铁律 M2**（密钥绝对零回显与 .env 0600 物理隔离令）：
无论是本机 ~/.hermes/.env 还是 SSH 远端 .env，任何明文 API Key 或脱敏前缀绝不允许传回前端 WebView！前端只接收布尔值 hasKey: boolean 与变量名 keyEnv: string（如 "OPENROUTER_API_KEY" 或 "PROVIDER_ONEAPI_API_KEY"）。
写入任何密钥时，严禁将明文 api_key 写进 config.yaml！一律以 0600 权限（O_NOFOLLOW 防软链穿越）原子更新对应分身目录下的 .env，并在 config.yaml 的 providers.<slug>.key_env 中只写环境变量名。

- **铁律 M3**（节点连接拓扑诚实分级与纯 HTTP 节点本地增强令）：
本机直连节点（isLocalGateway）：Rust 直接原子读写本机 ~/.hermes/（或 ~/.hermes/profiles/<bot>/）下的 config.yaml 与 .env，完整开放「内置渠道密钥 · 自定义渠道 CRUD · 在线探测拉取模型」。
SSH 远端网关节点（hasSshTunnel && activeTransport === "gateway"）：复用 skills/ssh.py 同款零依赖标准库 + PyYAML 单文件远端通道（src-tauri/src/providers/ssh.py），通过 TunnelManager::gateway_ssh 在远端服务器安全读写远端 config.yaml 与 .env 并在远端发起模型探测（自动适配远端内网 127.0.0.1:11434 Ollama/vLLM 端点！）。
纯 HTTP API 节点（无本机/SSH 文件系统权限）：诚实隐藏服务端 .env / config.yaml 写入入口，自动切换为 「客户端自定义模型登记簿」——允许可视化向本机 ~/.config/dermes/config.toml 当前节点的 custom_models 与 reasoning_models 增删模型 ID，使其立刻出现在 ⌘M 算力透镜中并支持调节思考强度！

- **铁律 M4**（探针 SSRF 防护与重定向熔断令）：
执行 [探测并拉取模型] 请求目标渠道 Base URL 时：禁止跟随任何 HTTP 3xx 重定向（防凭证跨站泄露），强制校验 http:// 或 https:// 协议，超时严格限制在 8 秒、响应体上限 2 MB，且错误消息必须经过脱敏（剔除请求头和回显密钥）后再返回前端。

- **铁律 M5**（非破坏式 YAML / .env 合并令）：
修改 .env 时必须逐行保留原有的注释行、空行、其他环境变量（如 API_SERVER_KEY、TELEGRAM_*、DISCORD_*）及其顺序，仅原地替换或追加目标 KEY=value（对含空格、#、引号的值安全加引号转义，拒绝包含换行符 \r / \n 或 \0 的非法输入防 .env 行注入）。
修改 config.yaml 时只更新 providers:（及用户勾选"设为默认模型"时的 model: 块），100% 保留 terminal:、skills:、compression:、approvals: 等其余全部顶层与嵌套配置。

- **铁律 M6**（分层 Esc 与未保存编辑防误关守卫令）：
在 ProviderStudioModal 中：若正处于"新增/编辑自定义渠道子表单"或"确认删除渠道"，按第一次 Esc 仅退回渠道列表；在列表态按 Esc 才关闭模态框，全程不穿透触发 cancel_stream。

- **铁律 M7**（中 / 英 / 日三语 100% 覆盖令）：
本模块所有 UI 标签、预设名称、诊断提示全部写入 src/lib/strings/providers.ts 并汇入 src/lib/i18n.ts，确保 python3 tests/test_i18n_coverage.py（若已合入 Doc 25）与 npm test 零错误通过。

- **铁律 M8**（零新增重型依赖令）：
Rust 侧直接复用现有的 serde_yaml_ng、reqwest、url、toml；前端复用现有 Lucide 图标与 Tailwind v4 样式，零新增 NPM 或 Cargo 依赖。

## 第二部分：交互架构与视觉体验设计（Progressive Minimalist UI）

### 2.1 四处零噪音自然唤出锚点

常态聊天界面保持 0 新增像素；仅在用户真正关心"换模型 / 配算力"的四个场景中顺手可达：

按 ⌘M 打开算力透镜时：列表底部静默附带一行工具栏 [+ 添加 / 管理渠道与模型 (/providers)]（当新装 Hermes 尚未配任何渠道、models 为空时，空状态直接居中展示 [配置第一个 AI 渠道与模型 →] 引导按钮！）。
按 ⌘I 打开智能体档案台 -> 人设与算力 时：在"默认绑定模型"下拉框右上角提供紧凑按钮 [管理渠道]，并自动带入当前正在检视的分身作用域（default 或 @coder）。
按 ⌘, 打开偏好设置 -> 节点与高级 时：在当前活跃节点卡片底部操作栏提供 [渠道与模型目录]。
输入框敲 /providers（出现在 SlashPopover 菜单）或按 ⌘K 搜 "渠道" / "provider"。

### 2.2 ProviderStudioModal 双轨极简布局线框图

打开后呈现与 SettingsModal 一脉相承的毛玻璃居中卡片（max-w-2xl），顶部右侧带有清晰的作用域胶囊（多智能体下可切换 全局默认 (~/.hermes) 或 当前分身 (@coder)），下方分为 「自定义与本地渠道」 与 「内置官方渠道」 两个清晰分区，一屏尽览、零多层迷宫嵌套：

```text
╭──────────────────────────────────────────────────────────────────────────────╮
│  渠道与模型管理 (Providers & Models)        作用域: [全局默认 ~/.hermes ▾] [✕]│
├──────────────────────────────────────────────────────────────────────────────┤
│  自定义与聚合渠道 (OpenAI / Responses / Anthropic 兼容 · 本地 Ollama / vLLM) │
│                                                           [+ 添加自定义渠道] │
│  ┌────────────────────────────────────────────────────────────────────────┐  │
│  │ ● AI Router (ai-router) · Chat Completions · 3 个精选模型   [编辑][🗑] │  │
│  │   https://api.example.xyz/v1 · 密钥已存入 .env (PROVIDER_AI_ROUTER_*) │  │
│  ├────────────────────────────────────────────────────────────────────────┤  │
│  │ ● Local Ollama (ollama-local) · Chat Completions · 2 个模型 [编辑][🗑] │  │
│  │   http://127.0.0.1:11434/v1 · 免密钥本地端点                           │  │
│  └────────────────────────────────────────────────────────────────────────┘  │
│                                                                              │
│  内置官方渠道 (填入 API Key 即可解锁官方模型目录 · 密钥仅存于 0600 .env)     │
│  [🔍 筛选内置渠道: OpenRouter, Anthropic, OpenAI, DeepSeek, GLM, Kimi...]    │
│  ┌────────────────────────────────────────────────────────────────────────┐  │
│  │ ● OpenRouter      OPENROUTER_API_KEY       [已配置密钥]   [更新密钥]   │  │
│  │ ● Anthropic       ANTHROPIC_API_KEY        [已配置密钥]   [更新密钥]   │  │
│  │ ○ DeepSeek        DEEPSEEK_API_KEY         未配置         [填写密钥]   │  │
│  │ ○ Z.ai / GLM      GLM_API_KEY              未配置         [填写密钥]   │  │
│  │ ○ Kimi / Moonshot MOONSHOT_API_KEY         未配置         [填写密钥]   │  │
│  └────────────────────────────────────────────────────────────────────────┘  │
╰──────────────────────────────────────────────────────────────────────────────╯

```

### 2.3 「添加 / 编辑自定义渠道」一键预设 + 探测勾选防刷屏表单

点击 [+ 添加自定义渠道] 后平滑切入内联编辑视图（按 Esc 退回列表）：

```text
╭──────────────────────────────────────────────────────────────────────────────╮
│  ← 返回渠道列表                  添加自定义渠道                              │
├──────────────────────────────────────────────────────────────────────────────┤
│  快速预设: [OneAPI / NewAPI] [Ollama :11434] [LM Studio :1234] [vLLM :8000]  │
│            [OpenAI Responses 网关] [Anthropic Claude 兼容反代]               │
│                                                                              │
│  渠道显示名称                          渠道代号 (Slug · 留空按域名自动生成)  │
│  [ AI Router                        ]  [ ai-router                        ]  │
│                                                                              │
│  接口地址 (Base URL)                   协议模式 (API Mode)                   │
│  [ https://api.example.xyz/v1       ]  [ OpenAI Chat Completions        ▾ ]  │
│  → 实际请求路径预览: https://api.example.xyz/v1/chat/completions             │
│                                                                              │
│  API 密钥 (单向只写存入 .env · 本地 Ollama 等免密服务可留空)                 │
│  [ •••••••••••••••••••••••••••••••• ]               [🩺 探测连接并拉取模型]  │
│                                                                              │
│  ── 模型列表（已选 3 / 探测到 128 个 · 仅勾选的模型会进入 ⌘M 算力透镜） ──   │
│  [🔍 搜索探测到的模型...                  ] [+ 手动添加模型 ID] [全选][清空] │
│  ┌────────────────────────────────────────────────────────────────────────┐  │
│  │ [✓] gpt-6.3-astra            上下文: [200000]  [✓ 支持思考强度]  ★默认 │  │
│  │ [✓] glm-5.4                  上下文: [131072]  [✓ 支持思考强度] [设默认]│  │
│  │ [✓] claude-4-5-sonnet        上下文: [200000]  [✓ 支持思考强度] [设默认]│  │
│  │ [ ] text-embedding-3-small                                             │  │
│  └────────────────────────────────────────────────────────────────────────┘  │
│  [ ] 运行时动态拉取该渠道全部模型 (discover_models: true，不启用上方白名单)  │
│  [ ] 同时将 ★默认模型 设为当前分身全局主模型                                │
│                                                        [取消]  [保存渠道]    │
╰──────────────────────────────────────────────────────────────────────────────╯

```

四大体验巧思：

一行预设芯片：点一下 [Ollama :11434] 自动填好 http://127.0.0.1:11434/v1 + chat_completions；点 [Anthropic Claude 兼容反代] 自动切到 anthropic_messages，小白也不用查协议文档。
智能 URL 归一化与实时端点预览：无论用户粘贴的是 https://api.foo.com、https://api.foo.com/v1/ 还是误把完整的 https://api.foo.com/v1/chat/completions 贴进来，前端自动清洗掉末尾具体路径并实时显示最终请求 URL，从根源消灭 /v1/v1 报错。
探测勾选 + 手动补录双保险：
支持 /v1/models 的聚合渠道点一次 [🩺 探测连接并拉取模型] 即可在列表里搜索勾选自己常跑的 3～5 个模型；
某些不开放 /v1/models 枚举接口的私有反代（或尚未发布的灰测模型号），直接在 [+ 手动添加模型 ID] 输入模型名回车即可加入白名单！
64K 上下文护栏与思考能力同步：当某模型填写的 context_length > 0 && context_length < 64000 时，下方自动出现温和提醒 "Hermes 工具链建议上下文窗口 >= 64,000（如 Ollama 需设 OLLAMA_CONTEXT_LENGTH=64000）"；勾选 [✓ 支持思考强度] 的自定义模型同时自动同步至本机 config.toml 当前节点的 reasoning_models 白名单，使得 ⌘M 算力透镜当场即可为该自定义模型调节 low / medium / high 思考档位！

## 第三部分：Rust 后端与 SSH 远端非破坏配置引擎详细设计

### 3.1 内置官方渠道注册表与数据契约（src-tauri/src/providers.rs）

定义编译期常量表 BUILTIN_PROVIDERS，涵盖 Hermes 官方核心内置渠道（仅暴露元数据与环境变量名，零密钥出境）：

```rust
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
pub struct BuiltinProviderSpec {
    pub id: &'static str,
    pub name: &'static str,
    pub key_env: &'static str,
    pub default_base_url: Option<&'static str>,
    pub optional_key: bool,
}
pub const BUILTIN_PROVIDERS: &[BuiltinProviderSpec] = &[
    BuiltinProviderSpec { id: "openrouter", name: "OpenRouter", key_env: "OPENROUTER_API_KEY", default_base_url: Some("https://openrouter.ai/api/v1"), optional_key: false },
    BuiltinProviderSpec { id: "anthropic", name: "Anthropic", key_env: "ANTHROPIC_API_KEY", default_base_url: Some("https://api.anthropic.com"), optional_key: false },
    BuiltinProviderSpec { id: "openai", name: "OpenAI", key_env: "OPENAI_API_KEY", default_base_url: Some("https://api.openai.com/v1"), optional_key: false },
    BuiltinProviderSpec { id: "deepseek", name: "DeepSeek", key_env: "DEEPSEEK_API_KEY", default_base_url: Some("https://api.deepseek.com/v1"), optional_key: false },
    BuiltinProviderSpec { id: "gemini", name: "Google Gemini", key_env: "GEMINI_API_KEY", default_base_url: None, optional_key: false },
    BuiltinProviderSpec { id: "xai", name: "xAI (Grok)", key_env: "XAI_API_KEY", default_base_url: Some("https://api.x.ai/v1"), optional_key: false },
    BuiltinProviderSpec { id: "zai", name: "Z.ai / GLM", key_env: "GLM_API_KEY", default_base_url: None, optional_key: false },
    BuiltinProviderSpec { id: "kimi-coding", name: "Kimi / Moonshot", key_env: "MOONSHOT_API_KEY", default_base_url: None, optional_key: false },
    BuiltinProviderSpec { id: "fireworks", name: "Fireworks AI", key_env: "FIREWORKS_API_KEY", default_base_url: Some("https://api.fireworks.ai/inference/v1"), optional_key: false },
    BuiltinProviderSpec { id: "minimax", name: "MiniMax", key_env: "MINIMAX_API_KEY", default_base_url: None, optional_key: false },
    BuiltinProviderSpec { id: "lmstudio", name: "LM Studio (Local)", key_env: "LMSTUDIO_API_KEY", default_base_url: Some("http://127.0.0.1:1234/v1"), optional_key: true },
];
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfiguredModelEntry {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub context_length: Option<u64>,
    #[serde(default)]
    pub supports_reasoning: bool,
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BuiltinProviderStatus {
    pub id: String,
    pub name: String,
    pub key_env: String,
    pub has_key: bool,
    pub optional_key: bool,
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomProviderPublic {
    pub id: String,
    pub name: String,
    pub base_url: String,
    pub api_mode: String, // "chat_completions" | "codex_responses" | "anthropic_messages"
    pub key_env: String,
    pub has_key: bool,
    pub default_model: Option<String>,
    pub discover_models: bool,
    pub models: Vec<ConfiguredModelEntry>,
    pub legacy_source: bool,
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProvidersWorkspaceState {
    /// "local" (本机读写) | "ssh" (SSH 远端网关读写) | "http_client_only" (纯 HTTP 仅登记客户端模型目录)
    pub capability: &'static str,
    pub bot_id: String,
    pub active_provider: Option<String>,
    pub active_model: Option<String>,
    pub builtins: Vec<BuiltinProviderStatus>,
    pub custom_providers: Vec<CustomProviderPublic>,
    /// 纯 HTTP 节点或补充登记在 ~/.config/dermes/config.toml 里的客户端模型目录与思考白名单
    pub client_custom_models: Vec<ConfiguredModelEntry>,
}

```

### 3.2 .env 行级非破坏原子读写器与 config.yaml 无损合并器（src-tauri/src/providers.rs 核心实现）

```rust
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::Path;
/// 严格校验环境变量名：仅允许大写字母开头，包含 [A-Z0-9_]，长度 3..=64
pub fn validate_env_key_name(raw: &str) -> Result<String, String> {
    let key = raw.trim();
    let mut bytes = key.bytes();
    let Some(first) = bytes.next() else {
        return Err("环境变量名不能为空".into());
    };
    if !first.is_ascii_uppercase()
        || key.len() < 3
        || key.len() > 64
        || !bytes.all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_')
    {
        return Err("无效的环境变量名".into());
    }
    Ok(key.to_owned())
}
/// 由渠道代号生成干净且不被 codex_app_server 内部清洗规则误剥离的密钥变量名（修复上游 Issue #161821）
pub fn default_key_env_for_slug(slug: &str) -> String {
    let upper: String = slug
        .bytes()
        .map(|b| {
            if b.is_ascii_alphanumeric() {
                (b as char).to_ascii_uppercase()
            } else {
                '_'
            }
        })
        .collect();
    let trimmed = upper.trim_matches('_');
    format!("PROVIDER_{}_API_KEY", if trimmed.is_empty() { "CUSTOM" } else { trimmed })
}
/// 解析 `.env` 为键值表（仅在后端内存中使用，绝不序列化给前端）
pub fn parse_dotenv_map(content: &str) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    for raw_line in content.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let line = line.strip_prefix("export ").map(str::trim_start).unwrap_or(line);
        let Some((k, v)) = line.split_once('=') else { continue };
        let key = k.trim();
        if key.is_empty() {
            continue;
        }
        let val = unquote_dotenv_value(v.trim());
        if !val.is_empty() {
            map.insert(key.to_owned(), val);
        }
    }
    map
}
fn unquote_dotenv_value(v: &str) -> String {
    if v.len() >= 2 && ((v.starts_with('"') && v.ends_with('"')) || (v.starts_with('\'') && v.ends_with('\''))) {
        let quote = v.as_bytes()[0];
        let inner = &v[1..v.len() - 1];
        if quote == b'"' {
            return inner.replace("\\\"", "\"").replace("\\\\", "\\");
        }
        return inner.to_owned();
    }
    // 未加引号时剥离行尾注释 ` # ...`
    v.split(" #").next().unwrap_or(v).trim().to_owned()
}
fn format_dotenv_value(secret: &str) -> Result<String, String> {
    if secret.chars().any(|c| c == '\n' || c == '\r' || c == '\0') {
        return Err("密钥不能包含换行符或控制字符".into());
    }
    let needs_quotes = secret.contains([' ', '\t', '#', '"', '\'', '$', '\\']);
    if !needs_quotes {
        return Ok(secret.to_owned());
    }
    let escaped = secret.replace('\\', "\\\\").replace('"', "\\\"");
    Ok(format!("\"{escaped}\""))
}
/// 行级非破坏更新 `.env`：保留所有注释、空行与其他键顺序；`new_value == None` 时移除该键。
pub fn apply_dotenv_patch(existing: &str, target_key: &str, new_value: Option<&str>) -> Result<String, String> {
    let key = validate_env_key_name(target_key)?;
    let formatted = match new_value.map(str::trim).filter(|s| !s.is_empty()) {
        Some(secret) => Some(format!("{key}={}", format_dotenv_value(secret)?)),
        None => None,
    };
    let mut out_lines: Vec<String> = Vec::new();
    let mut replaced = false;
    for raw_line in existing.lines() {
        let trimmed = raw_line.trim_start();
        let probe = trimmed.strip_prefix("export ").map(str::trim_start).unwrap_or(trimmed);
        let is_match = probe
            .split_once('=')
            .is_some_and(|(k, _)| k.trim() == key);
        if is_match {
            if !replaced {
                if let Some(ref line) = formatted {
                    out_lines.push(line.clone());
                }
                replaced = true;
            }
            // 若原文件存在重复同名键，顺手去重
        } else {
            out_lines.push(raw_line.to_owned());
        }
    }
    if !replaced {
        if let Some(line) = formatted {
            if !out_lines.is_empty() && !out_lines.last().unwrap().is_empty() {
                // 紧接末尾追加
            }
            out_lines.push(line);
        }
    }
    let mut joined = out_lines.join("\n");
    if !joined.is_empty() {
        joined.push('\n');
    }
    Ok(joined)
}
/// 以 0600 权限 + O_NOFOLLOW 原子落盘配置文件（若目标是合法软链如 Dotfiles，解析到真实目标后在其同目录原子替换）
pub fn atomic_write_secret_file(path: &Path, content: &str) -> Result<(), String> {
    let target = if fs::symlink_metadata(path).is_ok_and(|m| m.file_type().is_symlink()) {
        fs::canonicalize(path).map_err(|e| format!("无法解析配置文件软链接: {e}"))?
    } else {
        path.to_path_buf()
    };
    let parent = target.parent().ok_or("无效的配置文件目录")?;
    fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {e}"))?;
    let tmp = parent.join(format!(
        ".dermes-tmp-{}-{}",
        std::process::id(),
        target.file_name().and_then(|n| n.to_str()).unwrap_or("cfg")
    ));
    {
        let mut f = OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW)
            .open(&tmp)
            .map_err(|e| format!("写入临时文件失败: {e}"))?;
        f.write_all(content.as_bytes())
            .and_then(|_| f.sync_all())
            .map_err(|e| format!("刷新磁盘缓存失败: {e}"))?;
    }
    let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
    fs::rename(&tmp, &target).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("原子替换配置文件失败: {e}")
    })
}

```

config.yaml 无损读写核心规则（基于 serde_yaml_ng::Mapping）：

读取时兼容双形态：
先读顶层 providers Mapping；再读旧版 custom_providers Sequence（通过 slug 归并，标记 legacy_source: true）。
对每个条目的 key_env（或旧版内联 api_key / ${VAR} 引用），在内存里的 .env 表中核验是否真实存在非空值，计算准确的 has_key: bool（解决上游 #108785 假阳性问题）。
写入 upsert_custom_provider 时保留未知字段（解决上游 #126589 & #126467）：
若 providers.<id> 已存在（或由旧版 custom_providers 同名项升级而来），克隆其原始 serde_yaml_ng::Mapping 作为底座（从而 100% 保留 capabilities、extra_headers、request_timeout_seconds、max_output_tokens 等高级字段！），仅覆盖更新 name、base_url、api_mode、key_env、model、discover_models 与 models；同时若原条目来自旧版 custom_providers: 列表，将该单项从旧列表弹出避免双份冲突（若旧列表因此变空则移除空键）。
若该条目原本含历史遗留的明文 api_key，自动将其迁入 .env 的 key_env 并从 YAML Mapping 中 remove("api_key") 净化！
在线探针 probe_provider_endpoint（解决上游 #108785 与 #93622）：
当表单提交了新输入的 apiKey 时用新密钥探测；当编辑已有渠道且 apiKey 留空时，自动从该分身 .env 读取已保存的 key_env 值装入请求头：
api_mode == "anthropic_messages" 时附带 x-api-key: <key> 与 anthropic-version: 2023-06-01 请求 {base_url}/v1/models（自动识别 base_url 是否已含 /v1）；
其余模式附带 Authorization: Bearer <key> 请求 {normalized_base_url}/models；
解析返回的 data[] 数组，提取完整结构化信息（id、context_length / max_model_len、以及是否包含 reasoning / supported_reasoning_levels 元数据），按字母序去重返回给前端勾选清单！

### 3.3 SSH 远端网关同步脚本（src-tauri/src/providers/ssh.py）

与现有经过验证的 src-tauri/src/skills/ssh.py 采用完全一致的安全调用模型：

通过 TunnelManager::gateway_ssh 启动远端 Python（复用 skills/cli.rs 的 Shebang 解释器探测与 -E -B 隔离标志），所有参数通过 stdin JSON 单次传入（绝不把 API Key 放进远端 SSH 命令行参数 argv，彻底杜绝远端服务器上其他用户通过 ps aux 窥探密钥！）。
支持 list、set_builtin_key、upsert_custom、delete_custom、probe 五个原子动作，在远端 ~/.hermes（或 ~/.hermes/profiles/<bot>）上以 0o600 权限和同目录临时文件 os.replace 完成配置更新，并在远端本机直接发起 /models 探活（完美支持连接远端服务器内网 127.0.0.1:8000 上的 vLLM / SGLang / Ollama 模型服务！）。

## 第四部分：前端核心纯逻辑与组件完整可编译源码

### 4.1 新建渠道 URL 归一化、预设与 Slug 推导纯逻辑库：src/lib/providerStudio.ts（完整源码）

```ts
export type ProviderApiMode =
  | "chat_completions"
  | "codex_responses"
  | "anthropic_messages";
export interface CustomEndpointPreset {
  id: string;
  labelKey: string;
  defaultName: string;
  defaultSlug: string;
  baseUrl: string;
  apiMode: ProviderApiMode;
  optionalKey: boolean;
}
export const ENDPOINT_PRESETS: readonly CustomEndpointPreset[] = [
  {
    id: "oneapi",
    labelKey: "providers.preset.oneapi",
    defaultName: "OneAPI / NewAPI",
    defaultSlug: "oneapi",
    baseUrl: "https://api.example.com/v1",
    apiMode: "chat_completions",
    optionalKey: false,
  },
  {
    id: "ollama",
    labelKey: "providers.preset.ollama",
    defaultName: "Ollama (Local)",
    defaultSlug: "ollama-local",
    baseUrl: "http://127.0.0.1:11434/v1",
    apiMode: "chat_completions",
    optionalKey: true,
  },
  {
    id: "lmstudio",
    labelKey: "providers.preset.lmstudio",
    defaultName: "LM Studio",
    defaultSlug: "lmstudio-local",
    baseUrl: "http://127.0.0.1:1234/v1",
    apiMode: "chat_completions",
    optionalKey: true,
  },
  {
    id: "vllm",
    labelKey: "providers.preset.vllm",
    defaultName: "vLLM / SGLang",
    defaultSlug: "vllm-server",
    baseUrl: "http://127.0.0.1:8000/v1",
    apiMode: "chat_completions",
    optionalKey: true,
  },
  {
    id: "responses",
    labelKey: "providers.preset.responses",
    defaultName: "Responses Gateway",
    defaultSlug: "responses-gw",
    baseUrl: "https://api.openai.com/v1",
    apiMode: "codex_responses",
    optionalKey: false,
  },
  {
    id: "anthropic-proxy",
    labelKey: "providers.preset.anthropic",
    defaultName: "Claude Compatible Proxy",
    defaultSlug: "claude-proxy",
    baseUrl: "https://api.anthropic.com",
    apiMode: "anthropic_messages",
    optionalKey: false,
  },
] as const;
const RESERVED_PROVIDER_IDS = new Set([
  "auto",
  "default",
  "openrouter",
  "anthropic",
  "openai",
  "deepseek",
  "gemini",
  "xai",
  "zai",
  "kimi-coding",
  "fireworks",
  "minimax",
  "lmstudio",
  "nous",
  "portal",
]);
/**
 * 清洗用户粘贴的 Base URL：
 * - 去除首尾空白和多余尾斜杠；
 * - 若用户误将完整接口路径（如 `.../v1/chat/completions`、`.../v1/responses`、`.../v1/messages`、`.../v1/models`）贴入，自动剥离尾部动作段，防止出现 `/v1/chat/completions/chat/completions`！
 */
export function normalizeProviderBaseUrl(raw: string): string {
  let cleaned = raw.trim().replace(/\/+$/, "");
  for (const suffix of [
    "/chat/completions",
    "/responses",
    "/messages",
    "/models",
  ]) {
    if (cleaned.toLowerCase().endsWith(suffix)) {
      cleaned = cleaned.slice(0, -suffix.length).replace(/\/+$/, "");
      break;
    }
  }
  return cleaned;
}
/**
 * 生成实时请求路径预览，帮助用户一眼发现是否漏写或多写了 `/v1`
 */
export function previewResolvedEndpoint(
  rawBaseUrl: string,
  apiMode: ProviderApiMode
): string {
  const base = normalizeProviderBaseUrl(rawBaseUrl);
  if (!base) return "";
  if (apiMode === "anthropic_messages") {
    return base.endsWith("/v1") ? `${base}/messages` : `${base}/v1/messages`;
  }
  const route = apiMode === "codex_responses" ? "responses" : "chat/completions";
  if (/\/v\d+(?:beta\d*)?$/i.test(base)) {
    return `${base}/${route}`;
  }
  return `${base}/v1/${route}`;
}
/**
 * 当用户未手动填渠道代号时，从显示名称或 Base URL 域名自动推导合法的 `providers.<slug>` 代号（借鉴上游 #38975）
 */
export function deriveProviderSlug(name: string, baseUrl: string): string {
  const fromName = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  let candidate = fromName;
  if (!candidate || candidate.length < 2) {
    try {
      const url = new URL(baseUrl.trim());
      const host = url.hostname
        .toLowerCase()
        .replace(/^api\./, "")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
      candidate = url.port ? `${host}-${url.port}` : host;
    } catch {
      candidate = "custom-endpoint";
    }
  }
  candidate = candidate.slice(0, 40).replace(/-+$/g, "") || "custom-endpoint";
  if (RESERVED_PROVIDER_IDS.has(candidate)) {
    candidate = `${candidate}-custom`;
  }
  return candidate;
}
export function validateProviderSlug(raw: string): string | null {
  const s = raw.trim();
  if (!/^[a-z0-9][a-z0-9_-]{1,47}$/.test(s)) {
    return "providers.error.invalidSlug";
  }
  if (RESERVED_PROVIDER_IDS.has(s)) {
    return "providers.error.reservedSlug";
  }
  return null;
}
/** Hermes 工具调用要求上下文窗口至少 64,000 tokens，低于此值时给出非阻断式琥珀色温和预警 */
export function isBelowRecommendedContextLength(
  contextLength?: number | null
): boolean {
  return (
    typeof contextLength === "number" &&
    Number.isFinite(contextLength) &&
    contextLength > 0 &&
    contextLength < 64_000
  );
}

```

### 4.2 ProviderStudioModal.tsx 组件与现有模块接入点清单
新建 src/components/ProviderStudioModal.tsx：
使用原生 <dialog ref={dialogRef} data-provider-studio aria-label={t("providers.title")}> + createPortal(..., document.body) 挂载在 <main> 外层（严格保护 main textarea 唯一性！）。
打开时调用 invoke<ProvidersWorkspaceState>("fetch_providers_workspace", { profileId, botId })：
若 capability === "local" || capability === "ssh"：完整渲染 「自定义与聚合渠道」（支持新增、编辑、两步确认删除、一键预设、在线探测勾选防刷屏、手动添加模型 ID、设为默认模型）与 「内置官方渠道」（搜索过滤、单向只写更新/清除 .env API Key）。
若 capability === "http_client_only"：渲染清晰的 「节点自定义模型目录」（增删模型 ID 与"支持思考强度"开关，调用 upsert_client_custom_models 写入本机 config.toml，无需重启立刻合并进 App.tsx 的 models 列表供 ⌘M 选择！）。
每次渠道或模型保存成功后，自动触发父组件传入的 onCatalogInvalidated()（重新拉取 fetch_workspace_catalog 并刷新 models），⌘M 算力透镜当场即可看到刚添加的新渠道与精选模型！
四处微创唤出接入（全部零常驻主界面像素）：
src/components/CommandPalette.tsx：
新增可选回调 onOpenProviders?: () => void。
在 mode === "compute"（⌘M 算力透镜）列表底部固定一行低调入口：+ {t("providers.manageEntry")}（提示 /providers），点击即关闭面板并打开 ProviderStudioModal；当 models.length === 0 时，空状态直接展示该引导按钮。
在 mode === "root"（⌘K）命令列表中新增 id: "open-providers"（搜索别名含 "provider providers add model custom endpoint api key 渠道 模型 供应商 添加模型 自定义渠道"）。
src/components/inspector/IdentityTab.tsx：
在"默认模型（Model）"标签右侧加入轻量文字链按钮 {t("providers.manageShort")}，点击打开 ProviderStudioModal 并默认锁定当前正在编辑的 bot.id 作用域。
src/components/SettingsModal.tsx：
在 tab === "nodes" 底部操作栏（打开 config.toml 旁）加入 [渠道与模型管理] 按钮，直达 ProviderStudioModal。
src/lib/composerInput.ts & src/lib/slashCatalog.ts：
parseSlashCommand 新增裸 /providers 与裸 /provider -> { kind: "providers" }，同步加入句首 / 实时菜单 SlashPopover 的"常用对话控制"分组。
src-tauri/src/config.rs 轻量扩展（支持客户端补充模型与思考白名单可视化同步）：
ProfileConfig 新增向后兼容的可选字段：

```rust
#[serde(default, skip_serializing_if = "Vec::is_empty")]
pub custom_models: Vec<crate::providers::ConfiguredModelEntry>,

```

前端计算 models = uniqueModels([...(catalog?.models ?? []), ...clientModels])：无论是纯 HTTP 反代节点没有开放 /v1/models，还是刚添加的自定义渠道模型需要显式开启 supportsReasoning 思考强度调节，都能在 ⌘M 算力透镜中无缝生效！

## 第五部分：串行里程碑与 12 项验收标准（AC-P01 ～ AC-P12）

### 5.1 里程碑切分（M40 ～ M42）
Milestone 40（Rust 本机 .env / config.yaml 非破坏渠道引擎 + 在线模型探针）：
新建 src-tauri/src/providers.rs（含内置渠道注册表、.env 0600 行级非破坏更新器、config.yaml providers: 与旧版 custom_providers: 无损升级读写器、防 SSRF/无重定向在线 /models 探针，以及 config.toml custom_models / reasoning_models 同步命令），补齐完备的 Rust 单元测试。
Milestone 41（SSH 远端网关渠道同步通道 providers/ssh.py）：
新建 src-tauri/src/providers/ssh.py（通过 stdin JSON 传参杜绝远端 argv 密钥泄露，支持远端 .env 与 config.yaml 原子更新及远端内网模型探测），新增隔离集成测试 tests/providers_ssh.py 并登记入 tests/run_all.py。
Milestone 42（前端 ProviderStudioModal、四处上下文锚点与 Playwright 全链路回归）：
新建 src/lib/providerStudio.ts、src/lib/strings/providers.ts 与 src/components/ProviderStudioModal.tsx；接入 ⌘M 算力透镜底栏、⌘I IdentityTab、⌘, SettingsModal 节点页、/providers 斜杠菜单与 ⌘K 命令搜索；新增 src/lib/providerStudio.test.mjs 与 tests/providers_browser.py（登记入 tests/run_all.py），推进版本号至 1.3.0。

### 5.2 验收标准清单（AC-PM01 ～ AC-PM12）

- **AC-PM01**（主舞台零常驻膨胀与既有 Tab 计数 100% 零回归）：Day-0 首屏 nav,main header button:visible 仍为 0；AgentInspectorModal 的 role="tab" 数量仍严格为 4（components.test.mjs L437 绿灯）；SettingsModal 顶层 Tab 仍为 3；打开 ProviderStudioModal 期间 document.querySelectorAll("main textarea").length === 1 恒成立。

- **AC-PM02**（密钥零回显与 .env 0600 物理隔离）：保存内置渠道（如 OPENROUTER_API_KEY）或自定义渠道密钥后，断言明文密钥只出现在 0600 .env 文件中，config.yaml 仅包含 key_env: PROVIDER_<SLUG>_API_KEY 绝无明文 api_key，且 .env 原有的 API_SERVER_KEY、注释与空行毫发无损；IPC 返回前端的 JSON 中不含任何密钥字符。

- **AC-PM03**（探测已保存渠道留空不误报 401 —— 验证修复 #108785）：对已保存密钥的自定义渠道重新点开编辑，在不重填密码框（留空）的情况下直接点击 [🩺 探测连接并拉取模型]，断言后端自动携带 .env 中已保存的密钥成功拉取模型列表，绝不误报 401。

- **AC-PM04**（百模探测勾选白名单防刷屏 —— 验证修复 #101764）：Mock 远端 /v1/models 返回 120 个模型，用户在勾选清单中搜索并只勾选 2 个模型 + 手动补录 1 个私有模型 ID 后保存，断言 config.yaml 中 discover_models: false 且 models: 字典精确只写入这 3 个模型，⌘M 算力透镜不被其余 118 个无关模型刷屏。

- **AC-PM05**（三态 api_mode 协议持久化与 URL 归一化 —— 验证修复 #93622）：粘贴 https://proxy.example.com/v1/responses 并选 OpenAI Responses，自动归一化 Base URL 为 https://proxy.example.com/v1、持久化 api_mode: codex_responses；选 Anthropic Messages 时探针自动使用 x-api-key + anthropic-version 请求头。

- **AC-PM06**（旧版 custom_providers: 列表无损升级 —— 验证修复 #126589 & #126467）：在测试 config.yaml 预置一条带 key_env、capabilities: { openai_native_compaction: true } 与 extra_headers 的旧版 custom_providers: 列表项；在 UI 修改其默认模型并保存后，断言升级为 providers.<slug>: 且原 key_env、capabilities、extra_headers 100% 保留、旧列表不留重复项。

- **AC-PM07**（64K 上下文阈值预警与思考能力联动）：将某模型 context_length 填为 8192 时立即显示 64K 琥珀色建议提示（不强制阻断保存）；勾选某自定义模型的 [✓ 支持思考强度] 保存后，在 ⌘M 选中该模型即可直接切换 low / medium / high 思考强度。

- **AC-PM08**（分身作用域精确隔离）：在作用域下拉框切换至 @coder 保存渠道与密钥，断言读写落入 ~/.hermes/profiles/coder/config.yaml 与 .env，不污染默认主分身的 ~/.hermes/。

- **AC-PM09**（SSH 远端网关 stdin 安全读写与远端本机探测）：tests/providers_ssh.py 验证在隔离沙箱远端目录中增删渠道、更新 .env 与探测模型全程零 argv 密钥暴露、权限严格保持 0600。

- **AC-PM10**（纯 HTTP 节点诚实降级与客户端模型登记簿）：连接纯 HTTP API 节点时，模态框不显示服务端 .env 表单，允许增删客户端自定义模型 ID 并立即在 ⌘M 算力透镜中可选。

- **AC-PM11**（四处入口与分层 Esc 守卫）：从 ⌘M 底栏、⌘I 人设页、⌘, 节点页、/providers 斜杠菜单均可顺畅打开；子表单按第一次 Esc 退回渠道列表，第二次 Esc 关面板，不误停后台流。

- **AC-PM12**（三语静态扫描与全量 26+ 套回归门禁全绿）：中/英/日切换无任何裸写中文残留（test_i18n_coverage.py 通过），cargo test、npm test、npx tsc --noEmit && npm run build、python3 tests/run_all.py 全数绿灯。

## 第六部分：直接复制给 GPT-6.3 Astra 的实施提示词

将本文档导出保存为仓库内的 docs/29-V130-PROVIDER-MODEL-STUDIO.md 后，直接复制以下指令发给 gpt-6.3-astra 执行：请完整阅读 docs/29-V130-PROVIDER-MODEL-STUDIO.md，无条件遵守第 0 节

> 导出原文在此处结束。
