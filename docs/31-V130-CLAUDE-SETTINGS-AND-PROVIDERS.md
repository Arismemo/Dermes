# 31-V130-CLAUDE-SETTINGS-AND-PROVIDERS - Dermes v1.3.0 参考 Claude Desktop 的统一设置中心重构与可视化渠道模型管理详细设计与实施文档（GPT-6.3 Astra 专版）

Dermes 31：v1.3.0 参考 Claude Desktop 的统一设置中心重构与可视化渠道模型管理详细设计与实施文档（GPT-6.3 Astra 专版）

文档定位与路线图替代声明：

本文档（Doc 31）为 Dermes v1.3.0（Milestone 40 ～ Milestone 42）的最终唯一执行规格书，直接合并并取代早先起草的 Doc 29 与 Doc 30。
核心重构决策：彻底取消再单独新建一个 ProviderStudioModal 第二个设置弹窗的方案；参考 Claude Desktop（以及 macOS System Settings） 清晰笃定的双栏设计语言，将现有的 SettingsModal（⌘,）从 512px 局促的顶部横排 Tab 小弹窗，全面升级为 780px 宽的「左侧分组垂直导航栏 + 右侧左文右控分组卡片（Inset Grouped Cards）」统一设置中心，并将**「渠道与模型（Providers & Models）」**原生融入成为左侧导航的一级页面。
与上游生态 100% 互通且避坑：底层读写严格遵循 NousResearch Hermes Agent 最新 v12+ 规范（密钥写入 0600 ~/.hermes/.env，自定义渠道写入 ~/.hermes/config.yaml providers: 字典），同时从交互与工程上一次性规避官方 Hermes Desktop / Dashboard 的百模刷屏、空框测活误报 401、旧配置升级丢字段、子进程剥离 HERMES_CUSTOM_* 变量等 6 大已知痛点。
0. v1.3.0 专属八条防越界与防回归铁律（Guardrails U1 ～ U8）

gpt-6.3-astra 在实施本阶段时，必须无条件遵守以下 8 条铁律：

铁律 U1（左栏双分组四页签顺序与既有 24 套测试 100% 零破坏令）：
主聊天舞台（TitleBar、WorkspaceSidebar、<Composer>）保持 0 新增常驻按钮；AgentInspectorModal（⌘I）保持严格 4 个 role="tab" 不变（保护 src/lib/components.test.mjs L437）。
统一设置中心 SettingsModal 左侧导航栏严格按**「客户端偏好」与「引擎与算力」**两个语义分组排列 4 个 role="tab"，其 DOM 顺序固定为：
nth(0) -> appearance（显示名升级为 通用 / General / 一般）
nth(1) -> interaction（显示名升级为 对话与通知 / Chat & Notices / 会話と通知）
nth(2) -> nodes（显示名升级为 连接节点 / Nodes / 接続ノード）
nth(3) -> providers（新增：渠道与模型 / Providers & Models / プロバイダとモデル）
为什么严格锁定此顺序：不仅在认知心智上完美实现"上半区管本地客户端界面，下半区管 Hermes 服务端与算力"的清晰分区，而且使既有 tests/settings_browser.py、tests/keychain_browser.py、tests/updates_browser.py、tests/native_experience_browser.py 中所有 dialog.get_by_role("tab").nth(1) / .nth(2) 以及 data-theme-option、data-surface-option、data-typography-option、data-font-option、data-sendkey-option、data-profile-row、data-update-footer 选择器 100% 零改动全绿通过！
窄视口响应式保护：在窗口宽度 < 720px（如 settings_browser.py 的 700px 视口测试）时，左栏自动收敛为紧凑顶部横栏或窄图标栏，确保对话框绝不发生水平溢出裁切。
铁律 U2（全应用唯一设置入口与 Claude 式「左文右控」卡片秩序令）：
全应用绝不出现第二个独立渠道设置弹窗！无论是按 ⌘,、点侧栏左下角齿轮、在输入框敲 /providers（或 /settings）、在 ⌘M 算力透镜点底栏 [+ 添加 / 管理渠道与模型]、还是在 ⌘I 智能体档案台 IdentityTab 点 [管理渠道]，全部统一打开 SettingsModal 并自动切到对应的 initialTab（如 "providers"，若从 ⌘I 点入则自动带入当前检视的 bot.id 作用域，关闭或点返回时可回到档案台）。
右侧内容画布全面废除原本控件忽左忽右的松散 <fieldset> 堆叠，统一采用 Claude Desktop 风格的 SettingsGroup（圆角微边框分组卡片）+ SettingsRow（左侧标题与灰字单行说明、右侧单一紧凑控件） 排版范式。
铁律 U3（渐进披露：首屏"已启用优先"、体检按需展开、子表单画布内推入令）：
渠道与模型 页：默认首屏只列出已配置密钥或已启用的活跃渠道！严禁把十余个灰色的"未配置"官方渠道平铺成一面列表墙；点击 [+ 添加渠道] 或 [编辑] 时，直接在右侧同一块画布内平滑推入子视图，左侧导航栏始终稳固在场。
连接节点 页：当节点连接健康（connection?.ok === true）时，顶部只显示一行清爽的绿点在线状态条与 [🩺 连接体检] 按钮，默认不摊开四步体检明细占满半屏；仅在连接异常或用户主动点击 [🩺 连接体检] 时才在原地展开诊断卡片。
对话与通知 页：移除原本占半屏、且与 ⌘/ 重复的静态双列快捷键大表格，精简为底部一行清爽的「键盘快捷键与隐藏手势」+ 右侧按钮 [查看速查表 ⌘/]。
铁律 U4（密钥绝对零回显与 .env 0600 物理隔离令）：
本机与 SSH 远端的 .env 密钥绝不允许向前端回传任何明文或前缀掩码（前端仅接收 hasKey: boolean 与 keyEnv: string）；严禁将明文 api_key 写进 config.yaml，一律以 0600 + O_NOFOLLOW 写入对应分身 .env，并在 config.yaml 中仅写 key_env: PROVIDER_<SLUG>_API_KEY（规避 HERMES_CUSTOM_* 被 codex_app_server 子进程清洗剥离的上游 #161821 缺陷，同时 100% 兼容已有 key_env）。
铁律 U5（上游 Hermes 生态避坑工程保护令）：
空框水合测活：编辑已保存渠道且密码框留空点 [🩺 探测连接] 时，后端自动在内存中读取 .env 已保存的 key_env 发起实测（修复上游 #108785 空框误报 401）。
勾选白名单防刷屏：探测 /models 返回上百个模型后，用户只勾选常用模型（或手动补录私有模型 ID），以 discover_models: false 写入 models: 白名单（修复上游 #101764 ⌘M 百模刷屏）。
未知 YAML 高级字段无损保留：编辑保存自定义渠道或升级旧版 custom_providers: 列表项时，克隆原 YAML Mapping 底座，100% 保留 capabilities、extra_headers、max_output_tokens、request_timeout_seconds 等未知字段并清理旧列表同名残留（修复上游 #126589 & #126467）。
铁律 U6（本机 · SSH 远端 stdin 安全通道 · 纯 HTTP 节点全拓扑覆盖令）：
本机直连走 Rust 原生原子读写；SSH 远端网关走 src-tauri/src/providers/ssh.py（所有 JSON 参数与密钥通过 stdin 传入，零远端 ps aux argv 泄露，并在远端本机直接探测内网 127.0.0.1 Ollama/vLLM）；纯 HTTP API 节点诚实隐藏服务端 .env 表单，呈现「客户端补充模型目录」（写入本机 config.toml custom_models 与 reasoning_models）。
铁律 U7（分层 Esc 导航与单一 main textarea 恒定令）：
SettingsModal 渲染在 <main> 外层（确保 document.querySelectorAll("main textarea").length === 1 恒成立）；在右侧画布处于"新增/编辑节点"、"添加/编辑渠道"或"确认删除"子状态时，按第一次 Esc 仅退回当前 Tab 的列表主态，再按 Esc 才关闭设置中心，全程绝不穿透触发 cancel_stream。
铁律 U8（中 / 英 / 日三语全覆盖与零新增依赖令）：
所有新增与调整文案同步写入 zh-CN / en / ja 三语词典（通过 tests/test_i18n_coverage.py 静态门禁）；探针请求禁止跟随 HTTP 3xx 重定向、限时 8s、限流 2MB；零新增 NPM 或 Cargo 依赖。
第一部分：参考 Claude Desktop 的全局秩序与双栏设置中心设计
1.1 全应用"两静一动"极简面板边界（彻底告别弹窗碎片化）

参考 Claude Desktop 将全局 Settings (⌘,) 与具体某个 Project 工作间 清晰分离的哲学，Dermes 全应用的面板收敛为直觉无比清晰的 3 个锚点：

⌘, 统一设置中心（静态全局与算力底座 · 本篇重构主角）：
一扇门管齐：通用外观与语言 · 对话与通知偏好 · 连接节点（连哪台机器） · 渠道与模型（配哪些 AI 密钥与模型库）。
⌘I 智能体档案台（具体 Agent 的业务工作间）：
只管某位分身（如 @coder）的日常业务资产：SOUL.md 人设指令、技能库 SKILL.md、长期记忆 MEMORY.md、定时例行巡检。当在人设页想添加新模型渠道时，点一下默认模型旁的 [管理渠道 →] 直接跳进 ⌘, 设置中心的「渠道与模型」页。
⌘M 算力透镜 & ⌘K 命令面板（高频瞬态键盘流）：
对话中途随呼随走的 Spotlight 级瞬态列表，1 秒切模型、调思考强度、搜历史对话；⌘M 底部仅留一行低调微字 + 添加 / 管理渠道与模型，点击直达 ⌘, 的「渠道与模型」页。
1.2 统一设置中心整体几何骨架（780px × 560px 双栏毛玻璃布局）
外框尺寸：w-[calc(100%-2rem)] max-w-[780px] h-[min(82vh,580px)]，圆角 rounded-2xl，毛玻璃背景与暖纸模式自适应。
左侧导航栏（宽 200px，柔和底色 bg-zinc-500/[0.04] dark:bg-white/[0.02]，右边框 border-r border-zinc-500/15）：
顶部标题 设置 (Settings)；
第一组微标题 客户端：通用 · 对话与通知；
第二组微标题 引擎与算力：连接节点（右侧带实时绿/红微点） · 渠道与模型（右侧带已启用渠道计数徽标）；
右侧主画布（flex-1 min-w-0 flex flex-col）：
顶部固定页眉（当前页标题 + 右上角 [✕] 关闭钮；若进入子表单则左侧变为 ← 返回列表 面包屑）；
中部独立滚动区（内边距 px-6 py-4，放置规整的 SettingsGroup 分组卡片）；
底部全局版本与更新条（<UpdateFooter />）：保持贴合对话框底边全宽展示，三语按钮从容舒展不折行。
1.3 四个导航页的逐页视觉线框图（Claude 式左文右控 + 渐进披露）
页签 1：通用（appearance —— 左文右控，一眼扫清）

```text
╭────────────────────┬─────────────────────────────────────────────────────────╮

│  设置              │  通用                                              [✕]  │

│                    ├─────────────────────────────────────────────────────────┤

│  客户端            │  外观与阅读                                             │

│  ● 通用            │  ┌───────────────────────────────────────────────────┐  │

│    对话与通知      │  │ 颜色主题                    [ 跟随系统 | 浅 | 深 ]│  │

|---|

│  引擎与算力        │  ├───────────────────────────────────────────────────┤  │

│    连接节点      ● │  │ 画布材质                      [ 原生通透 | 暖纸 ] │  │

│    渠道与模型    3 │  │ 暖纸模式采用低眩光纸张色温，适合长篇深度阅读      │  │

│                    │  ├───────────────────────────────────────────────────┤  │

│                    │  │ 回答排版字体                  [ 无衬线 | 衬线 ]   │  │

│                    │  │ 代码围栏与终端输出始终保持等宽字体                │  │

│                    │  ├───────────────────────────────────────────────────┤  │

│                    │  │ 阅读字号                      [ 紧凑 | 标准 | 舒展]│  │

│                    │  │ 仅缩放对话正文与代码块，侧栏与顶栏尺寸恒定        │  │

│                    │  └───────────────────────────────────────────────────┘  │

│                    │                                                         │

│                    │  语言与地区                                             │

│                    │  ┌───────────────────────────────────────────────────┐  │

│                    │  │ 界面显示语言                  [ 简体中文       ▾ ]│  │

│                    │  │ 立即切换菜单与界面文案，不影响 AI 回复语言        │  │

│                    │  └───────────────────────────────────────────────────┘  │

├────────────────────┴─────────────────────────────────────────────────────────┤

│  Dermes v1.3.0 · MIT                   [ ] 每 7 天自动检查    [ ⟳ 检查更新 ] │

╰──────────────────────────────────────────────────────────────────────────────╯

```
页签 2：对话与通知（interaction —— 删繁就简，告别半屏快捷键墙）

```text
╭────────────────────┬─────────────────────────────────────────────────────────╮

│  设置              │  对话与通知                                        [✕]  │

│                    ├─────────────────────────────────────────────────────────┤

│  客户端            │  输入与流式阅读                                         │

│    通用            │  ┌───────────────────────────────────────────────────┐  │

│  ● 对话与通知      │  │ 发送与插话按键              [ Enter | ⌘ + Enter ] │  │

│                    │  │ Enter 发送时用 Shift+Enter 换行；运行中同键插话   │  │

│  引擎与算力        │  ├───────────────────────────────────────────────────┤  │

│    连接节点      ● │  │ 思考与工具执行轨迹          [ 默认折叠 | 自动展开]│  │

│    渠道与模型    3 │  │ 折叠时仍会在单行标题实时透出思考耗时与阶段小标题  │  │

│                    │  └───────────────────────────────────────────────────┘  │

│                    │                                                         │

│                    │  macOS 后台通知                                         │

│                    │  ┌───────────────────────────────────────────────────┐  │

│                    │  │ 窗口失焦提醒          [ 审批与长任务 | 仅审批 | 关]│  │

│                    │  │ 通知横幅仅提示状态，绝不包含命令原文或对话隐私    │  │

│                    │  └───────────────────────────────────────────────────┘  │

│                    │                                                         │

│                    │  键盘效率                                               │

│                    │  ┌───────────────────────────────────────────────────┐  │

│                    │  │ 键盘快捷键与隐藏手势             [ 查看速查表 ⌘/ ]│  │

│                    │  │ 一屏速览中途插话、左边缘抽屉与全局键盘流          │  │

│                    │  └───────────────────────────────────────────────────┘  │

╰────────────────────┴─────────────────────────────────────────────────────────╯

```
页签 3：连接节点（nodes —— 状态置顶，体检按需展开，编辑原地推入）

```text
╭────────────────────┬─────────────────────────────────────────────────────────╮

│  设置              │  连接节点                           [+ 新增节点]   [✕]  │

│                    ├─────────────────────────────────────────────────────────┤

│  客户端            │  当前连接状态                                           │

│    通用            │  ┌───────────────────────────────────────────────────┐  │

│    对话与通知      │  │ ● Local Hermes · 原生共享网关 (3ms)  [⟳] [🩺 体检]│  │

│                    │  └───────────────────────────────────────────────────┘  │

│  引擎与算力        │  (注：连接健康时体检详情默认收起；断连或点击 [🩺 体检]  │

│  ● 连接节点      ● │   时原地滑出四步诊断灯与一键启动网关 / 开启多路复用)    │

│    渠道与模型    3 │                                                         │

│                    │  已保存节点                                             │

│                    │  ┌───────────────────────────────────────────────────┐  │

│                    │  │ ● Local Hermes (local)              正在使用 [✎]  │  │

│                    │  │   http://127.0.0.1:8642 · 配置文件 (0600)         │  │

│                    │  ├───────────────────────────────────────────────────┤  │

│                    │  │ ○ GPU Workstation (p520)       SSH · 钥匙串 [✎][🗑]│  │

│                    │  │   http://127.0.0.1:8642                           │  │

│                    │  └───────────────────────────────────────────────────┘  │

│                    │                                                         │

│                    │  高级文件定位                                           │

│                    │  [↗ 编辑 config.toml (⌘⇧,)]  [📁 打开 ~/.hermes 目录]   │

╰────────────────────┴─────────────────────────────────────────────────────────╯

```
页签 4：渠道与模型（providers —— 已启用优先 + 画布内渐进三态）

状态 4A：日常概览态（首屏只列已启用渠道，干净得像原生通讯录）

```text
╭────────────────────┬─────────────────────────────────────────────────────────╮

│  设置              │  渠道与模型        作用域:[全局默认 ▾] [+ 添加渠道] [✕] │

│                    ├─────────────────────────────────────────────────────────┤

│  客户端            │  已启用渠道 (3)                                         │

│    通用            │  ┌───────────────────────────────────────────────────┐  │

│    对话与通知      │  │ ● OpenRouter                     内置官方 · 已配密钥│ │

│                    │  │   OPENROUTER_API_KEY              [更换密钥] [移除]│  │

│  引擎与算力        │  ├───────────────────────────────────────────────────┤  │

│    连接节点      ● │  │ ● AI Router (ai-router)    Chat Completions · 3 模型│ │

│  ● 渠道与模型    3 │  │   https://api.example.xyz/v1 · ★ gpt-6.3-astra     │ │

│                    │  │                                       [编辑] [移除]│  │

│                    │  ├───────────────────────────────────────────────────┤  │

│                    │  │ ● Ollama (ollama-local)    Chat Completions · 2 模型│ │

│                    │  │   http://127.0.0.1:11434/v1 · 免密本地  [编辑][移除]│ │

│                    │  └───────────────────────────────────────────────────┘  │

│                    │  当前默认主模型：ai-router / gpt-6.3-astra (对话中按 ⌘M)│

╰────────────────────┴─────────────────────────────────────────────────────────╯

```

(注：单默认分身时自动隐藏顶栏 作用域:[全局默认 ▾]；点内置渠道 [更换密钥] 直接在该行滑出单行密码框 2 秒保存；若一个渠道都还没配，此处直接呈现简洁的「快速点亮主流官方渠道 / 接入聚合网关或本地 Ollama」双轨起步引导卡。)

状态 4B：点击 [+ 添加渠道] 后的右侧画布（内置渠道行内秒配，自定义渠道一键预设）

```text
│  ← 返回已启用列表     添加 AI 渠道                                      [✕]  │

├──────────────────────────────────────────────────────────────────────────────┤

│  自定义端点与本地推理                                                        │

│  ┌─────────────────────────────────┐  ┌───────────────────────────────────┐  │

│  │ ⚡ 第三方聚合 / 企业反代         │  │ 💻 本地推理引擎 (免密钥)          │  │

│  │ OneAPI · NewAPI · Responses     │  │ Ollama · LM Studio · vLLM         │  │

│  └─────────────────────────────────┘  └───────────────────────────────────┘  │

│                                                                              │

│  官方内置渠道（点击即在原行展开密码框，密钥仅以 0600 存入 .env）             │

│  ┌────────────────────────────────────────────────────────────────────────┐  │

│  │ DeepSeek                                              DEEPSEEK_API_KEY │  │

│  │ [ •••••••••••••••••••••••••••••••••••••••• ]          [取消]  [启用]   │  │

│  ├────────────────────────────────────────────────────────────────────────┤  │

│  │ Anthropic (Claude)                    ANTHROPIC_API_KEY      [+ 配置]  │  │

│  │ Z.ai / GLM                            GLM_API_KEY            [+ 配置]  │  │

│  │ Kimi / Moonshot                       MOONSHOT_API_KEY       [+ 配置]  │  │

│  │ Google Gemini · OpenAI · xAI · Fireworks · MiniMax ...       [+ 配置]  │  │

│  └────────────────────────────────────────────────────────────────────────┘  │

```

状态 4C：配置自定义/本地渠道画布（两段式：连接四要素 → 探测后展开精选白名单 + 折叠高级区）

```text
│  ← 返回               配置自定义渠道                                    [✕]  │

├──────────────────────────────────────────────────────────────────────────────┤

│  快捷预设: [OneAPI/NewAPI] [Ollama] [LM Studio] [vLLM] [Responses] [Claude]  │

│                                                                              │

│  ┌────────────────────────────────────────────────────────────────────────┐  │

│  │ 渠道名称                              [ AI Router                    ] │  │

│  ├────────────────────────────────────────────────────────────────────────┤  │

│  │ 协议模式                       [ Chat Completions | Responses | Claude]│  │

│  ├────────────────────────────────────────────────────────────────────────┤  │

│  │ 接口地址 (Base URL)                   [ https://api.example.xyz/v1   ] │  │

│  │ ↳ 实际请求预览: https://api.example.xyz/v1/chat/completions            │  │

│  ├────────────────────────────────────────────────────────────────────────┤  │

│  │ API 密钥 (本地免密可留空)     [ ••••••••••••••••••• ] [🩺 探测并拉模型]│  │

│  └────────────────────────────────────────────────────────────────────────┘  │

│                                                                              │

│  精选模型白名单 (已勾选 3 / 探测到 128 个 · 仅勾选模型进入 ⌘M 算力透镜)      │

│  [🔍 搜索模型 ID...                        ]  [+ 手动添加 ID]   [清空已选]   │

│  ┌────────────────────────────────────────────────────────────────────────┐  │

│  │ [✓] gpt-6.3-astra                                  [思考 ✓]    ★ 首选  │  │

│  │ [✓] glm-5.4                                        [思考 ✓]   [设首选] │  │

│  │ [✓] claude-4-5-sonnet                              [思考 ✓]   [设首选] │  │

│  │ [ ] deepseek-v3                                                        │  │

│  └────────────────────────────────────────────────────────────────────────┘  │

│  ▸ 高级选项 (渠道代号 ai-router · 上下文窗口覆盖 · 动态全量发现)             │

│                                                    [取消]  [ 保存渠道配置 ]  │

```

(注：纯远程 HTTP API 节点因无权读写服务器 .env，切到「渠道与模型」页时自动呈现清爽的「客户端补充模型目录」卡片，写入本机 config.toml 的 custom_models 与 reasoning_models，即刻同步 ⌘M。)

第二部分：前端 Claude 式设置原语与核心模块完整可编译源码
2.1 新建 Claude Desktop 风格左文右控分组卡片原语：src/components/settings/Primitives.tsx（完整源码）

```tsx
import React from "react";

import { ChevronLeft } from "lucide-react";

/** 分组小标题 + 圆角微边框内嵌卡片容器（Claude Desktop Inset Grouped Card） */

export function SettingsGroup({

  title,

  action,

  children,

}: {

  title?: React.ReactNode;

  action?: React.ReactNode;

  children: React.ReactNode;

}) {

  return (

    <section className="space-y-1.5">

      {(title || action) && (

        <div className="flex items-center justify-between px-1">

          {title && (

            <h3 className="text-[11.5px] font-medium text-zinc-500 dark:text-zinc-400">

              {title}

            </h3>

          )}

          {action}

        </div>

      )}

      <div className="rounded-xl border border-black/[0.07] dark:border-white/[0.09] bg-zinc-500/[0.025] dark:bg-white/[0.02] divide-y divide-black/[0.06] dark:divide-white/[0.07] overflow-hidden">

        {children}

      </div>

    </section>

  );

}

/** 标准「左文（标题 + 灰字副标题）+ 右控（分段按钮 / 下拉框 / 动作钮）」单行设置项 */

export function SettingsRow({

  label,

  description,

  htmlFor,

  control,

  children,

}: {

  label: React.ReactNode;

  description?: React.ReactNode;

  htmlFor?: string;

  control?: React.ReactNode;

  /** 可选的行内展开抽屉（如内置渠道原地滑出密码输入框） */

  children?: React.ReactNode;

}) {

  const LabelTag = htmlFor ? "label" : "div";

  return (

    <div className="px-3.5 py-2.5">

      <div className="flex flex-wrap items-center justify-between gap-3">

        <div className="min-w-0 flex-1">

          <LabelTag

            {...(htmlFor ? { htmlFor } : {})}

            className="block text-[12.5px] font-medium text-zinc-800 dark:text-zinc-100"

          >

            {label}

          </LabelTag>

          {description && (

            <p className="mt-0.5 text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">

              {description}

            </p>

          )}

        </div>

        {control && <div className="shrink-0 flex items-center gap-1.5">{control}</div>}

      </div>

      {children && <div className="mt-2.5 pt-2.5 border-t border-black/[0.05] dark:border-white/[0.06]">{children}</div>}

    </div>

  );

}

/** 右侧画布子表单推入时的返回顶栏 */

export function SubpageHeader({

  backLabel,

  title,

  onBack,

  disabled,

}: {

  backLabel: string;

  title: string;

  onBack: () => void;

  disabled?: boolean;

}) {

  return (

    <div className="flex items-center gap-2">

      <button

        type="button"

        disabled={disabled}

        onClick={onBack}

        className="inline-flex items-center gap-1 rounded-lg px-2 py-1 -ml-2 text-xs text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 hover:bg-zinc-500/10 disabled:opacity-40 transition-colors"

      >

        <ChevronLeft size={14} />

        <span>{backLabel}</span>

      </button>

      <span className="text-zinc-300 dark:text-zinc-700">/</span>

      <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 truncate">

        {title}

      </span>

    </div>

  );

}

```
2.2 SettingsModal.tsx 双栏骨架升级要点（100% 兼容既有测试钩子）
Tab 类型扩展与双分组左栏渲染：

```tsx
export const settingsTabs = ["appearance", "interaction", "nodes", "providers"] as const;

export type SettingsTab = typeof settingsTabs[number];

```

左栏使用 <div role="tablist" aria-orientation="vertical" className="w-full sm:w-[196px] shrink-0 border-b sm:border-b-0 sm:border-r border-zinc-500/15 bg-zinc-500/[0.035] dark:bg-white/[0.02] p-2.5 flex sm:flex-col gap-1 overflow-x-auto">：
桌面常规宽度（>= 640px）下呈现纯正的 Claude Desktop 左侧垂直导航栏（上方 客户端 分组含 appearance、interaction；下方 引擎与算力 分组含 nodes、providers，各配精致 15px 线性图标 Sliders / MessageSquareMore / Server / Boxes）；
超窄窗口下自动横向流式排列，保证 700px 窄屏下右侧表单依然舒展不挤压。
选中态样式：aria-selected:bg-black/[0.07] dark:aria-selected:bg-white/[0.11] aria-selected:text-zinc-950 dark:aria-selected:text-white aria-selected:font-medium rounded-xl px-3 py-2 text-left flex items-center gap-2.5。
保留全部既有 data-* 属性与无障碍契约：
appearance 页内原样保留 data-theme-option={theme}、#dermes-lang-select、data-surface-option、data-typography-option、data-font-option；
interaction 页内原样保留 data-sendkey-option={sendKeyMode} 与思考轨迹展开分段按钮文案，底部新增 [查看速查表 ⌘/] 按钮（点击关闭设置并打开 ShortcutSheetModal）；
nodes 页内原样保留 data-profile-row={p.id}，连接正常时将 <DoctorPanel /> 收纳在顶部状态条的 [🩺 连接体检] 展开开关内（断连时自动展开 <NodeDiagnosisCard />）；
providers 页由独立子组件 src/components/settings/ProvidersPane.tsx 承载（支持接收可选 initialScopeBotId?: string）。
2.3 新建渠道 URL 归一化、预设与排序纯逻辑库：src/lib/providerStudio.ts（完整可编译源码）

```tsx
export type ProviderApiMode =

  | "chat_completions"

  | "codex_responses"

  | "anthropic_messages";

export interface CustomEndpointPreset {

  id: string;

  labelKey: string;

  category: "gateway" | "local";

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

    category: "gateway",

    defaultName: "OneAPI / NewAPI",

    defaultSlug: "oneapi",

    baseUrl: "https://api.example.com/v1",

    apiMode: "chat_completions",

    optionalKey: false,

  },

  {

    id: "responses",

    labelKey: "providers.preset.responses",

    category: "gateway",

    defaultName: "Responses Gateway",

    defaultSlug: "responses-gw",

    baseUrl: "https://api.openai.com/v1",

    apiMode: "codex_responses",

    optionalKey: false,

  },

  {

    id: "anthropic-proxy",

    labelKey: "providers.preset.anthropic",

    category: "gateway",

    defaultName: "Claude Compatible Proxy",

    defaultSlug: "claude-proxy",

    baseUrl: "https://api.anthropic.com",

    apiMode: "anthropic_messages",

    optionalKey: false,

  },

  {

    id: "ollama",

    labelKey: "providers.preset.ollama",

    category: "local",

    defaultName: "Ollama",

    defaultSlug: "ollama-local",

    baseUrl: "http://127.0.0.1:11434/v1",

    apiMode: "chat_completions",

    optionalKey: true,

  },

  {

    id: "lmstudio",

    labelKey: "providers.preset.lmstudio",

    category: "local",

    defaultName: "LM Studio",

    defaultSlug: "lmstudio-local",

    baseUrl: "http://127.0.0.1:1234/v1",

    apiMode: "chat_completions",

    optionalKey: true,

  },

  {

    id: "vllm",

    labelKey: "providers.preset.vllm",

    category: "local",

    defaultName: "vLLM / SGLang",

    defaultSlug: "vllm-server",

    baseUrl: "http://127.0.0.1:8000/v1",

    apiMode: "chat_completions",

    optionalKey: true,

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

/** 自动剥离用户粘贴 Base URL 时误带的 /chat/completions、/responses、/messages、/models 尾部路径 */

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

/** 生成单行实时请求路径预览，直观暴露漏写或多写 /v1 的问题 */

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

/** 从渠道名称或 Base URL 域名自动推导合法的 providers.<slug> 代号，免去普通用户手填英文 ID */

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

/** 对探测与已选模型排序：首选模型第一，已勾选模型置顶，其余按字母序排列 */

export function sortCandidateModels<T extends { id: string }>(

  items: T[],

  selectedIds: ReadonlySet<string>,

  primaryId?: string | null

): T[] {

  return [...items].sort((a, b) => {

    const aPrimary = a.id === primaryId ? 1 : 0;

    const bPrimary = b.id === primaryId ? 1 : 0;

    if (aPrimary !== bPrimary) return bPrimary - aPrimary;

    const aSel = selectedIds.has(a.id) ? 1 : 0;

    const bSel = selectedIds.has(b.id) ? 1 : 0;

    if (aSel !== bSel) return bSel - aSel;

    return a.id.localeCompare(b.id);

  });

}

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
第三部分：Rust 本机与 SSH 远端非破坏渠道配置引擎实现规范
3.1 新建 src-tauri/src/providers.rs（数据契约与 .env / config.yaml 无损读写）

```rust
use serde::{Deserialize, Serialize};

use std::collections::BTreeMap;

use std::fs::{self, OpenOptions};

use std::io::Write;

use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};

use std::path::Path;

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

    pub api_mode: String,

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

    pub capability: &'static str, // "local" | "ssh" | "http_client_only"

    pub bot_id: String,

    pub active_provider: Option<String>,

    pub active_model: Option<String>,

    pub builtins: Vec<BuiltinProviderStatus>,

    pub custom_providers: Vec<CustomProviderPublic>,

    pub client_custom_models: Vec<ConfiguredModelEntry>,

}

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

pub fn default_key_env_for_slug(slug: &str) -> String {

    let upper: String = slug

        .bytes()

        .map(|b| if b.is_ascii_alphanumeric() { (b as char).to_ascii_uppercase() } else { '_' })

        .collect();

    let trimmed = upper.trim_matches('_');

    format!("PROVIDER_{}_API_KEY", if trimmed.is_empty() { "CUSTOM" } else { trimmed })

}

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

    v.split(" #").next().unwrap_or(v).trim().to_owned()

}

fn format_dotenv_value(secret: &str) -> Result<String, String> {

    if secret.chars().any(|c| c == '\n' || c == '\r' || c == '\0') {

        return Err("密钥不能包含换行符或控制字符".into());

    }

    if !secret.contains([' ', '\t', '#', '"', '\'', '$', '\\']) {

        return Ok(secret.to_owned());

    }

    let escaped = secret.replace('\\', "\\\\").replace('"', "\\\"");

    Ok(format!("\"{escaped}\""))

}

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

        let is_match = probe.split_once('=').is_some_and(|(k, _)| k.trim() == key);

        if is_match {

            if !replaced {

                if let Some(ref line) = formatted {

                    out_lines.push(line.clone());

                }

                replaced = true;

            }

        } else {

            out_lines.push(raw_line.to_owned());

        }

    }

    if !replaced {

        if let Some(line) = formatted {

            out_lines.push(line);

        }

    }

    let mut joined = out_lines.join("\n");

    if !joined.is_empty() {

        joined.push('\n');

    }

    Ok(joined)

}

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
3.2 注册的 5 个 Tauri Commands 与 SSH 远端脚本契约
fetch_providers_workspace(profile_id, bot_id)：扫描本机或 SSH 远端对应分身家目录（default 为 ~/.hermes，其余为 ~/.hermes/profiles/<bot>）的 config.yaml 与 .env，或返回纯 HTTP 节点的 http_client_only 本地模型目录。
set_builtin_provider_key(profile_id, bot_id, provider_id, api_key)：以 0600 行级非破坏方式写入或清除内置渠道环境变量。
probe_provider_endpoint(profile_id, bot_id, existing_id, base_url, api_mode, api_key)：若 api_key 为空且 existing_id 存在则从 .env 水合原密钥；适配 anthropic_messages（x-api-key + anthropic-version: 2023-06-01）与 OpenAI Bearer 请求 /models（SSH 节点直接在远端本机发起请求以支持远端 127.0.0.1 推理端口），返回 { latencyMs, models }。
upsert_custom_provider(profile_id, bot_id, input) & delete_custom_provider(profile_id, bot_id, provider_id)：克隆原 serde_yaml_ng::Mapping 无损更新 providers.<slug>:（清理旧版 custom_providers: 同名残留与历史内联 api_key），并将勾选了 [思考 ✓] 的模型同步写入本机 config.toml 当前节点的 reasoning_models。
save_client_custom_models(profile_id, models)：供纯 HTTP 节点在 config.toml 登记客户端补充模型与思考白名单。
src-tauri/src/providers/ssh.py：复用 TunnelManager::gateway_ssh，所有 JSON 参数与密钥仅经 stdin 单次流入，零远端 argv 暴露。
第四部分：串行里程碑与 12 项验收标准（AC-US01 ～ AC-US12）
4.1 里程碑切分（M40 ～ M42）
Milestone 40（Rust 本机 .env / config.yaml 非破坏渠道引擎 + 在线模型探针）：
新建 src-tauri/src/providers.rs 并扩展 config.rs 的 custom_models 支持，补齐 Rust 单测（覆盖 .env 注释保留、行注入拦截、旧版 custom_providers: 未知高级字段无损升级、空框水合测活与零密钥回显）。
Milestone 41（SSH 远端网关渠道同步通道 providers/ssh.py）：
新建 src-tauri/src/providers/ssh.py，新增隔离沙箱集成测试 tests/providers_ssh.py 并登记入 tests/run_all.py。
Milestone 42（Claude Desktop 式统一双栏 SettingsModal 重构与 ProvidersPane 落地）：
新建 src/components/settings/Primitives.tsx、src/components/settings/ProvidersPane.tsx、src/lib/providerStudio.ts 与 src/lib/strings/providers.ts；将 SettingsModal.tsx 升级为 780px 左栏双分组四页签（通用 · 对话与通知 · 连接节点 · 渠道与模型）+ 右侧左文右控分组卡片布局；将 ⌘M 底栏、⌘I 人设页、/providers 斜杠菜单与 ⌘K 命令搜索统一汇入 showSettings("providers")；新增 providerStudio.test.mjs 与 tests/providers_browser.py（登记入 tests/run_all.py），推进版本号至 1.3.0。
4.2 验收标准清单（AC-US01 ～ AC-US12）
AC-US01（既有设置与全局测试 100% 零破坏）：Day-0 首屏 nav,main header button:visible 仍为 0；AgentInspectorModal 仍为 4 个 role="tab"；SettingsModal 左栏前三个 role="tab" 依次保持 appearance (nth(0))、interaction (nth(1))、nodes (nth(2))，新增 providers 为 nth(3)，既有 settings_browser.py、keychain_browser.py、updates_browser.py、native_experience_browser.py 全部绿灯，且 document.querySelectorAll("main textarea").length === 1 恒成立。
AC-US02（Claude Desktop 式双栏分组卡片与窄屏响应式）：在常规桌面视口下呈现 196px 左栏 + 右侧左文右控圆角分组卡片布局；在 700px 窄视口下对话框无横向滚动条溢出、侧栏齿轮与各控件均可正常点击；对话与通知 页底部的 [查看速查表 ⌘/] 点击可平滑打开 ShortcutSheetModal。
AC-US03（全应用唯一设置窗口，零弹窗叠罗汉）：从 ⌘M 算力透镜底栏、⌘I 人设页 [管理渠道]、/providers 斜杠命令或 ⌘K 搜索 "渠道" 打开时，均统一打开 SettingsModal 并自动高亮左侧第 4 栏「渠道与模型」，页面上可见的模态框严格只有 1 个。
AC-US04（"已启用优先"首屏零噪音与内置行内秒配）：零渠道时展示简洁双轨起步卡；已启用 OpenRouter 与 1 个自定义渠道时首屏仅显示这 2 项（不平铺其余未配置官方渠道墙），点 OpenRouter 的 [更换密钥] 可直接在原行滑出密码框更新；点 [+ 添加渠道] 在右侧同一画布内展示未配官方渠道并支持原地填 Key 点亮。
AC-US05（连接节点页健康态减负）：当活跃节点在线健康时，连接节点 页顶部仅展示单行在线状态条与 [🩺 连接体检] 按钮，点击后才展开四步体检明细；节点断连时自动展开诊断建议卡。
AC-US06（密钥零回显与 .env 0600 物理隔离）：所有明文密钥仅写入 0600 .env，config.yaml 仅含 key_env: PROVIDER_<SLUG>_API_KEY 无明文 api_key，.env 原有注释与其他环境变量完整保留，IPC 返回前端 JSON 零密钥字符。
AC-US07（已保存渠道空框探测不误报 401 —— 修复 #108785）：编辑已有自定义渠道且密码框留空直接点 [🩺 探测并拉模型]，后端自动水合 .env 已存密钥成功拉取模型列表。
AC-US08（两段式减负表单与百模勾选防 ⌘M 刷屏 —— 修复 #101764）：新建自定义渠道初始收起 Slug、上下文覆盖（置于 ▸ 高级选项）与模型大表；Mock /v1/models 返回 120 个模型后展开勾选区，勾选 2 个 + 手动补录 1 个保存后，config.yaml 写入 discover_models: false 与这 3 个模型（二次编辑时已选模型自动置顶），⌘M 算力透镜不被其余 118 个模型刷屏。
AC-US09（三态 api_mode 与旧版 custom_providers: 无损升级 —— 修复 #93622 / #126589）：粘贴 https://proxy.example.com/v1/responses 并选 Responses 自动归一化 URL 并保存 api_mode: codex_responses；编辑含 capabilities / extra_headers 的旧版 custom_providers: 条目无损升级为 providers.<slug>: 且未知高级字段全保留。
AC-US10（分身作用域隔离与思考能力联动）：单默认分身时隐藏作用域下拉框；多分身切至 @coder 保存时精准落入 ~/.hermes/profiles/coder/；点亮模型 [思考 ✓] 保存后在 ⌘M 立即可调思考强度。
AC-US11（SSH 远端同权管理与纯 HTTP 节点诚实降级）：tests/providers_ssh.py 验证远端 stdin 零 argv 泄密读写与探测通过；纯 HTTP 节点在「渠道与模型」页自动展示「客户端补充模型目录」并即时同步 ⌘M。
AC-US12（分层 Esc、三语静态门禁与全套 CI 绿灯）：在节点编辑或渠道编辑子视图按第一次 Esc 仅退回该页列表主态、第二次 Esc 关设置中心，不误停后台流；中/英/日三语通过 test_i18n_coverage.py；cargo test、npm test、npx tsc --noEmit && npm run build、python3 tests/run_all.py 全数绿灯。
第五部分：直接复制给 GPT-6.3 Astra 的实施提示词

将本文档导出保存为仓库内的 docs/31-V130-CLAUDE-SETTINGS-AND-PROVIDERS.md（无需使用早先的 Doc 29 / Doc 30），直接复制以下指令发给 gpt-6.3-astra 执行：请完整阅读 docs/31-V130-CLAUDE-SETTINGS-AND-PROVIDERS.md（本篇为参考 Claude Desktop 重构统一设置中心并集成可视化渠道模型管理的 v1.3.0 最终定稿规范），无条件遵守第 0 节的 8 条铁律（U1 ～ U8），串行执行 Milestone 40 → Milestone 41 → Milestone 42 交付 Dermes v1.3.0：

M40（Rust 本机渠道与模型非破坏引擎）：新建 src-tauri/src/providers.rs 并扩展 config.rs 的 custom_models，实现内置官方渠道状态扫描、0600 + O_NOFOLLOW 的 .env 行级非破坏更新器（绝不把明文 api_key 写进 config.yaml，新建渠道使用 PROVIDER_<SLUG>_API_KEY，保留已有 key_env）、config.yaml providers: 与旧版 custom_providers: 无损升级合并器（完整保留 capabilities / extra_headers 等未知高级字段）、支持已存密钥内存水合的无重定向 /models 在线探针（适配 chat_completions / codex_responses / anthropic_messages），以及纯 HTTP 节点的本机 config.toml custom_models / reasoning_models 同步；
M41（SSH 远端网关渠道同步脚本）：新建 src-tauri/src/providers/ssh.py，复用 TunnelManager::gateway_ssh 与 stdin JSON 安全通道（零 argv 密钥暴露）实现远端分身 .env / config.yaml 同权管理与远端本机端点探测，补齐 tests/providers_ssh.py 并登记入 tests/run_all.py；
M42（Claude Desktop 式统一双栏 SettingsModal 重构与 ProvidersPane 集成）：
新建 src/components/settings/Primitives.tsx（SettingsGroup · SettingsRow · SubpageHeader 左文右控分组卡片原语），将 SettingsModal.tsx 从 512px 顶部横排 Tab 全面升级为 780px 宽的「左侧双分组垂直导航栏 + 右侧左文右控分组卡片」统一设置中心，左栏 role="tab" 严格保持 ["appearance", "interaction", "nodes", "providers"] 顺序与原有全部 data-* 属性以 100% 兼容既有测试（窄屏 <720px 自动响应式适配，在 interaction 页用单行 [查看速查表 ⌘/] 替代原半屏快捷键表，在 nodes 页在线健康态默认收起体检详情按需展开）；
新建 src/lib/providerStudio.ts、src/lib/strings/providers.ts 与 src/components/settings/ProvidersPane.tsx 作为第 4 栏「渠道与模型」内容（不新建第二个独立设置弹窗！）：实现"已启用渠道优先"概览与原地行内换密钥、未配内置渠道行内秒配、自定义渠道"连接四要素 -> 探测/手动补录后展开置顶勾选白名单 -> 默认折叠 ▸ 高级选项"两段式表单、以及纯 HTTP 节点客户端补充模型目录；将 ⌘M 算力透镜底栏、⌘I IdentityTab 默认模型旁、裸 /providers 斜杠菜单与 ⌘K 全局命令搜索统一接入打开 SettingsModal 的 "providers" 页。

更新全仓六处版本号至 1.3.0 与 CHANGELOG.md，补齐 providers.rs 单测、src/lib/providerStudio.test.mjs、tests/providers_ssh.py 与 tests/providers_browser.py（登记入 tests/run_all.py），完整跑通 cargo check --all-targets、cargo test、npm test、npx tsc --noEmit && npm run build 与 python3 tests/run_all.py，逐项核验 AC-US01 ～ AC-US12 全部通过后提交汇报。
