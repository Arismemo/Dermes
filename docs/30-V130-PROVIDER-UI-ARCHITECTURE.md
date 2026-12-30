# 30-V130-PROVIDER-UI-ARCHITECTURE - Dermes v1.3.0 全应用算力页面统筹与可视化渠道模型管理台（单画布三态渐进披露·已启用优先·无叠罗汉流转）详细设计与实施文档（GPT-6.3 Astra 专版）

Dermes 30：v1.3.0 全应用页面秩序统筹与可视化渠道模型管理台（单画布三态渐进披露 · 已启用优先 · 零弹窗叠罗汉流转）详细设计与实施文档（GPT-6.3 Astra 专版）

文档定位声明：

- 本文档（Doc 30）是对上一篇 Doc 29 的整体页面体系与交互架构升级定稿版（可直接取代 Doc 29 作为 Milestone 40 ～ Milestone 42 / v1.3.0 的唯一执行规格书）。
- 为什么重新做整体页面统筹：随着 Dermes 陆续具备了 `⌘,`（偏好设置）、`⌘I`（智能体档案台）、`⌘M`（算力透镜）与新增的渠道/模型管理能力，如果不从全应用高度厘清每一张页面的边界与跳转拓扑，极易退化成传统管理后台那种"同一件事在三处重复配置、弹窗上面叠弹窗、一打开就是十几个灰扑扑未配置输入框"的臃肿形态。
- 四大统筹设计原则：① 全应用单一职责四层版图（零功能重叠） · ② 单层平滑接力（零模态框叠罗汉） · ③ 首屏"已启用优先"（零未配置列表墙） · ④ 表单按时间线两段式展开（零高级参数糊脸）。

## 第一部分：全应用页面版图与职责正交总纲（The 4-Surface Map）

### 1.1 Dermes 全局界面"主舞台 + 四张正交配置表面"分工表

首先锁死全应用的页面空间秩序：主聊天舞台（`TitleBar` + `WorkspaceSidebar` + `MessageList` + `Composer`）保持 0 新增常驻按钮；所有低频配置与高频选择各归其位，绝不互相侵入：

| 层级与页面名称 | 唤出方式与使用频率 | 唯一核心问题（Single Question） | 视觉形态与宽度基准 | 与「渠道与模型管理台」的衔接方式 |
| --- | --- | --- | --- | --- |
| L0 客户端与物理节点层 `SettingsModal` | `⌘,` / 侧栏左下角 `[⚙]`（极低频：装机或换机器时用） | "Dermes 界面长什么样？连哪台机器上的 Hermes？"（主题 · 语言 · 字号 · 发送键 · Local/SSH 物理节点） | 居中模态 `<dialog>` `max-w-lg` (512px) 固定 3 个下划线 Tab | 在 `节点与高级` Tab 当前活跃节点行下方，提供一枚轻量钻取入口：`[管理该节点的 AI 渠道与模型 →]` |
| L1 算力供给层（新增）`ProviderStudioModal` | `/providers` / `⌘K` 搜索 / 从 L0·L2·L3 钻取（低频：配 Key 或加新模型时用） | "这台 Hermes 接入了哪些 AI 供应商密钥与精选模型白名单？"（读写 `0600 .env` 与 `config.yaml providers:`） | 居中模态 `<dialog>` `max-w-xl` (576px) 0 顶层 Tab · 单画布三态 | 核心枢纽：配好后即时刷新全局 `WorkspaceCatalog`，将干净的模型列表向上供给 L2 与 L3 |
| L2 智能体资产与默认层 `AgentInspectorModal` | `⌘I` / L2 侧栏顶栏 `[🎚]`（中频：调人设、装技能、定巡检） | "这位专家分身 (`@coder`) 的长期人设、默认绑定算力、技能、记忆与定时任务是什么？" | 居中模态卡片 `max-w-2xl` (672px) 固定 4 个下划线 Tab | 在 `人设与算力` Tab 的"默认模型"标签右侧提供文字链 `[管理渠道 →]`，点击自动锁定当前分身作用域切入 L1 |
| L3 会话瞬态操控层 `CommandPalette (Compute)` | `⌘M` / `/m` / 点击底部算力胶囊（高频：每天对话中按数十次） | "当前这一条对话，我临时想切哪个模型、开哪档思考强度？" | 顶部悬浮面板 `max-w-xl` (576px) 纯键盘瞬时列表 | 列表保持 100% 纯粹秒选；仅在面板最底栏固定一行微字：`+ 添加 / 管理渠道与模型 (/providers)`（目录为空时居中引导） |

### 1.2 "单层平滑接力 + 左上角原路返回"导航机制（严禁弹窗套娃）

传统客户端最粗糙的体验，是在 `设置弹窗` 里点一个按钮又弹出第二层 `渠道弹窗`，再点探测又弹第三层 `模型选择弹窗`，背后压着两三层半透明黑幕，按 `Esc` 都不知道关的是哪一层。

Dermes 严格执行 **「屏幕上任何时刻最多只存在 1 张模态卡片」** 的单层接力法则：

```text
  [⌘M 算力透镜] ──点击底栏"管理渠道"──▶ (收起算力透镜，同位置平滑展开 ProviderStudioModal)
                                         顶栏左上角自动出现：[← 返回算力透镜]
                                         配完新渠道保存 ──点"← 返回算力透镜"──▶ 立即看到并选中新模型！

  [⌘I 档案台 @coder] ──点击"管理渠道"─▶ (暂存档案台状态，平滑切换为 ProviderStudioModal，自动切到 @coder 作用域)
                                         顶栏左上角自动出现：[← 返回智能体档案台]
```

键盘 `Esc` 行为完全可预期：

- 在 `ProviderStudioModal` 内部子视图（添加选择器 / 自定义渠道编辑表单）按 `Esc` → 退回 `ProviderStudioModal` 首页概览；
- 在 `ProviderStudioModal` 首页概览按 `Esc` → 若由 `⌘I` 或 `⌘,` 钻取而来则直接退回源面板（若由 `⌘M` 或 `/providers` 直接唤起则直接关闭回到聊天输入框），全程 0 穿透误停后台对话流。

## 第二部分：`ProviderStudioModal` 单画布三态渐进页面详细编排

摒弃在模态框里再切 Tab 页签的做法，整个 `ProviderStudioModal` 在统一的 `max-w-xl`（576px 宽，固定稳定高度容器）毛玻璃画布内，按用户意图由浅入深分为 **Stage A（概览）→ Stage B（添加选择与内置配置）→ Stage C（自定义端点两段式工作台）**。

### 2.1 Stage A：默认首屏 —— "已启用优先"的纯净概览页

核心重构：官方 Dashboard 与多数开源客户端一打开就把十几个内置渠道全列出来，其中大多数标着灰色的"未配置"，造成视觉干扰。Dermes 首屏 **只展示已经配好、实际生效的活跃渠道**。

#### 形态 A1：日常已配置态

```text
╭──────────────────────────────────────────────────────────────────────────╮
│  ← 返回算力透镜   渠道与模型                      作用域: [全局默认 ▾] [✕] │
├──────────────────────────────────────────────────────────────────────────┤
│                                                                          │
│  已启用渠道 (3)                                             [+ 添加渠道]  │
│                                                                          │
│  ┌────────────────────────────────────────────────────────────────────┐  │
│  │ ● OpenRouter                                      内置官方 · 已配密钥 │  │
│  │   OPENROUTER_API_KEY                             [更换密钥]  [移除]  │  │
│  ├────────────────────────────────────────────────────────────────────┤  │
│  │ ● AI Router (ai-router)                   Chat Completions · 3 模型 │  │
│  │   https://api.example.xyz/v1 · ★ gpt-6.3-astra      [编辑]  [移除]  │  │
│  ├────────────────────────────────────────────────────────────────────┤  │
│  │ ● Local Ollama (ollama-local)             Chat Completions · 2 模型 │  │
│  │   http://127.0.0.1:11434/v1 · 免密本地端点           [编辑]  [移除]  │  │
│  └────────────────────────────────────────────────────────────────────┘  │
│                                                                          │
├──────────────────────────────────────────────────────────────────────────┤
│  当前默认主模型: ai-router / gpt-6.3-astra          对话中按 ⌘M 快速切换  │
╰──────────────────────────────────────────────────────────────────────────╯
```

三处克制细节：

1. **单分身隐藏"作用域"选择器**：当节点只有默认 `Hermes` 一位智能体（`bots.length <= 1`）时，顶栏右上角的 `作用域: [全局默认 ▾]` 完全不渲染，避免给单智能体用户制造多余概念；创建了 `@coder` 等多分身后才自动显影。
2. **内置渠道原地换 Key**：点击已启用内置渠道右侧的 `[更换密钥]`，不跳转页面，直接在该卡片内部滑出单行密码框：`[ 输入新的 OPENROUTER_API_KEY... ] [保存] [取消]`，贴入回车即收起。
3. **两步防误删**：点击 `[移除]` 原地变为玫瑰色 `[确认移除]`（按 `Esc` 取消），确认后才从 `.env` 擦除该变量或从 `providers:` 移除该条目。

#### 形态 A2：Day-0 零渠道起步空状态

当新装的 Hermes 尚未配置任何渠道密钥时，首屏直接转化为双轨引导卡：

```text
╭──────────────────────────────────────────────────────────────────────────╮
│  渠道与模型                                                         [✕]  │
├──────────────────────────────────────────────────────────────────────────┤
│                                                                          │
│                    连接你的第一个 AI 模型渠道                             │
│        填入任一官方 API Key，或接入聚合网关与本地 Ollama 即可开始对话      │
│                                                                          │
│  常用官方渠道（点击即填密钥，以 0600 权限存入本机 .env）                  │
│  ┌──────────────┐ ┌──────────────┐ ┌──────────────┐ ┌──────────────────┐ │
│  │  OpenRouter  │ │  Anthropic   │ │    OpenAI    │ │  DeepSeek / 更多  │ │
│  └──────────────┘ └──────────────┘ └──────────────┘ └──────────────────┘ │
│                                                                          │
│  自定义与本地模型服务                                                    │
│  ┌─────────────────────────────────┐ ┌─────────────────────────────────┐ │
│  │ 第三方聚合 / 企业反代           │ │ 本地推理引擎 (免密钥)           │ │
│  │ OneAPI · NewAPI · Responses     │ │ Ollama · LM Studio · vLLM       │ │
│  └─────────────────────────────────┘ └─────────────────────────────────┘ │
│                                                                          │
╰──────────────────────────────────────────────────────────────────────────╯
```

### 2.2 Stage B：点击 `[+ 添加渠道]` 后的分类目录与行内配置页

点击 Stage A 右上角的 `[+ 添加渠道]` 后，画布切换为添加目录：

- **上半区（双卡片入口）**：`[接入第三方聚合 / 企业反代]` 与 `[接入本地 Ollama / LM Studio / vLLM]`（点击直接带对应预设进入 Stage C）。
- **下半区（未配置的内置官方渠道清单）**：带即时搜索框，紧凑列出尚未配 Key 的官方内置渠道（DeepSeek、Z.ai/GLM、Kimi/Moonshot、Google Gemini、xAI、Fireworks、MiniMax 等）。
- 点击任意一行（例如 `Z.ai / GLM`），就在当前行下方原地展开单行密码框：

```text
┌────────────────────────────────────────────────────────────────────┐
│  Z.ai / GLM                                            GLM_API_KEY │
│  [ •••••••••••••••••••••••••••••••••••••••••• ]    [取消]  [启用]   │
└────────────────────────────────────────────────────────────────────┘
```

点击 `[启用]` 写入 `.env` 后，自动切回 Stage A，刚启用的 `Z.ai / GLM` 已排在活跃渠道列表中。

### 2.3 Stage C：自定义与本地渠道"两段式渐进工作台"

针对第三方中转站（OneAPI / NewAPI）、OpenAI Responses 专有端点、Anthropic 兼容反代以及本地推理服务，按 **「先连接 → 再选模型 → 低频参数收进折叠区」** 编排视觉动线：

#### 第一态：刚点进来尚未探测时（只有连接四要素，无大表格干扰）

```text
╭──────────────────────────────────────────────────────────────────────────╮
│  ← 返回                       配置自定义渠道                        [✕]  │
├──────────────────────────────────────────────────────────────────────────┤
│  快捷预设: [OneAPI/NewAPI] [Responses] [Claude] [Ollama] [LM Studio] [vLLM]│
│                                                                          │
│  渠道名称                              协议兼容模式                       │
│  [ AI Router                        ]  [ Chat Completions | Responses | Anthropic ]│
│                                                                          │
│  接口地址 (Base URL)                                                     │
│  [ https://api.example.xyz/v1                                         ]  │
│  ↳ 请求端点预览: https://api.example.xyz/v1/chat/completions             │
│                                                                          │
│  API 密钥 (单向只写存入 .env · 本地免密服务可留空)                        │
│  [ •••••••••••••••••••••••••••••••• ]         [探测连接并获取模型]        │
│                                                                          │
│  ┌─ 模型清单 ──────────────────────────────────────────────────────────┐ │
│  │  点击上方「探测连接并获取模型」自动拉取列表，或 [+ 手动输入模型 ID]  │ │
│  └─────────────────────────────────────────────────────────────────────┘ │
│                                                                          │
│  ▸ 高级选项 (自定义代号 ai-router · 上下文窗口覆盖 · 动态全量发现)        │
├──────────────────────────────────────────────────────────────────────────┤
│                                               [取消]   [ 保存渠道配置 ]   │
╰──────────────────────────────────────────────────────────────────────────╯
```

#### 第二态：点击 `[探测连接并获取模型]` 成功后（原地展开精选搜索勾选区）

```text
│  ── 精选模型白名单 (已勾选 3 / 探测到 128 个 · 仅勾选模型进入 ⌘M) ─────   │
│  [ 搜索模型 ID (如 astra, claude, glm)... ]   [+ 手动补录]   [清空已选]   │
│  ┌────────────────────────────────────────────────────────────────────┐  │
│  │ [✓] gpt-6.3-astra                              [思考 ✓]   ★ 首选    │  │
│  │ [✓] glm-5.4                                    [思考 ✓]  [设首选]   │  │
│  │ [✓] claude-4-5-sonnet                          [思考 ✓]  [设首选]   │  │
│  │ [ ] deepseek-v3                                                    │  │
│  │ [ ] text-embedding-3-small                                         │  │
│  └────────────────────────────────────────────────────────────────────┘  │
│                                                                          │
│  ▾ 高级选项                                                               │
│    渠道代号 (Slug): [ ai-router          ]  密钥变量: PROVIDER_AI_ROUTER_API_KEY│
│    默认上下文窗口 : [ 131072             ]  (留空使用服务端返回值)        │
│    [ ] 运行时动态加载该渠道全部模型 (discover_models: true，停用白名单)   │
│    [✓] 保存后将该渠道 ★首选模型 设为当前分身默认主模型                    │
├──────────────────────────────────────────────────────────────────────────┤
│  ✓ 探测成功 · 138ms                           [取消]   [ 保存渠道配置 ]   │
╰──────────────────────────────────────────────────────────────────────────╯
```

### 2.4 纯 HTTP API 节点的单页降级视图

当节点为纯远程 HTTP 接口（既非本机直连、也无 SSH 网关通道，无法操作远端服务器上的 `.env` 与 `config.yaml`）时，不显示禁用表单，直接呈现 **「补充模型目录」**（写入本机 `~/.config/dermes/config.toml` 当前节点的 `custom_models` 与 `reasoning_models`）：

```text
╭──────────────────────────────────────────────────────────────────────────╮
│  ← 返回算力透镜   补充模型目录 (纯 HTTP 节点: Production API)       [✕]  │
├──────────────────────────────────────────────────────────────────────────┤
│  当前节点通过纯 HTTP 连接，服务端渠道密钥请在服务器上管理。              │
│  你可在此补充登记服务端可用模型 ID，使其立即出现在本机 ⌘M 算力透镜中：   │
│                                                                          │
│  [ 输入模型 ID，如 gpt-6.3-astra...              ] [思考 ✓] [+ 添加模型] │
│                                                                          │
│  ┌────────────────────────────────────────────────────────────────────┐  │
│  │  gpt-6.3-astra                           [思考强度 ✓]      [移除]  │  │
│  │  glm-5.4                                 [思考强度 ✓]      [移除]  │  │
│  └────────────────────────────────────────────────────────────────────┘  │
╰──────────────────────────────────────────────────────────────────────────╯
```

### 2.5 视觉令牌、几何尺寸与排版规范

| 视觉维度 | 精确 Tailwind v4 / CSS 规范 | 设计意图 |
| --- | --- | --- |
| 模态框外壳 | `<dialog class="m-auto h-[min(600px,84vh)] w-[calc(100%-2rem)] max-w-xl rounded-2xl border border-zinc-500/15 bg-white/95 dark:bg-zinc-900/95 backdrop-blur-2xl shadow-2xl text-xs outline-none backdrop:bg-black/30 backdrop:backdrop-blur-[2px]">` | 与 `SettingsModal` 共享一致的毛玻璃质感、暖纸主题响应与 `130ms @starting-style` 过渡，固定高度不跳动 |
| 三段固定结构 | 顶栏 `px-4 py-3 border-b`（固定不滚） + 中部画布 `flex-1 min-h-0 overflow-y-auto p-4`（接入渐隐滚动条） + 底栏 `px-4 py-2.5 border-t bg-white/90 dark:bg-zinc-900/90`（黏性操作区） | 无论探测出 5 个还是 200 个模型，弹窗外框高度恒定不跳动，操作按钮固定在右下角 |
| 协议三态切换器 | 紧凑分段胶囊 `Chat Completions` \| `Responses` \| `Anthropic`，选中态 `bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900` | 比传统 `<select>` 少一次点击，直观呈现当前端点协议类型 |
| 模型白名单滚动盒 | `max-h-48 overflow-y-auto rounded-xl border border-zinc-500/15 divide-y divide-zinc-500/10`，已勾选模型自动置顶排序 | 二次打开编辑时，已勾选的模型排在顶部立即可见 |

## 第三部分：防越界规范与上游 Hermes 6 类缺陷规避核对

### 3.1 八条防越界与防回归准则（Guardrails M1 ～ M8）

- **准则 M1（主舞台 0 新增按钮与既有 Tab 计数冻结）**：`TitleBar`、`WorkspaceSidebar`、`<Composer>` 零新增常驻图标；`AgentInspectorModal` 保持严格 `4` 个 `role="tab"`（保护 `components.test.mjs`）；`SettingsModal` 保持严格 `3` 个顶层 Tab（保护 `settings_browser.py`）；`ProviderStudioModal` 通过 Portal 挂载于 `document.body`，确保 `document.querySelectorAll("main textarea").length === 1` 恒成立。
- **准则 M2（单层模态接力与分层 `Esc`）**：从 `⌘M` / `⌘I` / `⌘,` 跳入 `ProviderStudioModal` 时必须收起原浮层并记录 `origin` 面包屑，严禁双层模态叠加；按 `Esc` 先退子视图（Stage B/C → Stage A），再退回源浮层或关闭，不穿透触发 `cancel_stream`。
- **准则 M3（密钥零回显与 `0600 .env` 物理隔离）**：不向前端回传任何明文密钥或前缀掩码（仅传 `hasKey: boolean` 与 `keyEnv: string`）；不把明文 `api_key` 写进 `config.yaml`；新建自定义渠道默认使用 `PROVIDER_<SLUG>_API_KEY`（规避 `HERMES_CUSTOM_*` 被 `codex_app_server` 子进程清洗剥离的上游 `#161821` 缺陷），同时兼容已有 `key_env`。
- **准则 M4（后端凭据水合探测与未知 YAML 字段保留）**：编辑已有渠道且密码框留空点 `[探测连接并获取模型]` 时，Rust / SSH 后端自动从 `.env` 读取已保存的 `key_env` 实测（规避上游 `#108785` 空框误报 401）；保存自定义渠道时克隆原 YAML Mapping 保留 `capabilities`、`extra_headers`、`max_output_tokens` 等全部未知字段，并移除旧版 `custom_providers:` 同名列表残留（规避上游 `#126589` & `#126467`）。
- **准则 M5（探针无重定向与防 SSRF）**：探测请求禁用 HTTP `3xx` 重定向（`Policy::none()`），仅允许 `http://` 与 `https://`，超时 8s、响应上限 2MB，错误文本脱敏后回传。
- **准则 M6（`.env` 行级非破坏更新）**：更新 `.env` 保留全部原有注释、空行与其他环境变量（如 `API_SERVER_KEY`、`TELEGRAM_*`）顺序，拒绝含 `\r` / `\n` / `\0` 的输入防环境变量注入，以 `0600` + `O_NOFOLLOW` 同目录临时文件原子替换。移除自定义渠道时，若其 `key_env` 是专属 `PROVIDER_<SLUG>_API_KEY` 且未被其他渠道共享引用，则安全清理 `.env` 中的该变量。
- **准则 M7（SSH 远端 `stdin` 零 `argv` 泄密）**：SSH 远端网关节点通过 `src-tauri/src/providers/ssh.py` 管理远端分身配置时，所有 JSON 参数与密钥一律走 `stdin` 管道，不出现在远端 `ps aux` 进程参数中。
- **准则 M8（中 / 英 / 日三语全覆盖与零新依赖）**：全部文案写入 `src/lib/strings/providers.ts` 并汇入 `i18n.ts`（通过 `test_i18n_coverage.py`）；复用现有 `serde_yaml_ng`、`reqwest`、`toml`，零新增 NPM 或 Cargo 依赖。

## 第四部分：前后端核心代码与接口契约规范

### 4.1 Rust 后端模块：`src-tauri/src/providers.rs` & `src-tauri/src/providers/ssh.py`

提供以下核心能力（自动根据当前活跃节点路由至本机文件引擎、SSH 远端脚本或纯 HTTP 本地配置）：

1. `fetch_providers_workspace`：返回 `capability: "local" | "ssh" | "http_client_only"`、当前分身 `activeProvider` / `activeModel`、`builtins`（11 个官方内置渠道的 `id` / `name` / `keyEnv` / `hasKey` / `optionalKey`）、`customProviders`（归并 `providers:` 与旧版 `custom_providers:`）以及 `clientCustomModels`。
2. `update_provider`（含 `set_builtin_key`、`upsert_custom`、`delete_custom`）：
   - `set_builtin_key`：校验 `id` 属于 `BUILTIN_PROVIDERS`，以行级非破坏方式在对应分身 `.env` 中写入或移除对应的 `key_env`。
   - `upsert_custom`：原子更新 `.env` 与 `config.yaml`（保留未知字段、清理旧 `custom_providers` 同名项），并将勾选了 `supportsReasoning: true` 的模型同步记入本机 `config.toml` 当前节点的 `reasoning_models` 白名单。
   - `delete_custom`：从 `config.yaml` 移除目标自定义渠道，并在其 `key_env` 为未被其他渠道共享引用的专属 `PROVIDER_<SLUG>_API_KEY` 时安全清理 `.env` 中的该变量。
3. `probe_provider_endpoint`：
   - 若 `apiKey` 非空则使用新密钥；若为空且处于编辑已有渠道态，从对应分身 `.env` 中读取该渠道已保存的 `key_env`；
   - 按 `apiMode`（`anthropic_messages` 用 `x-api-key` + `anthropic-version: 2023-06-01`，其余用 `Bearer`）发起无重定向请求，返回 `{ latencyMs, models: [{ id, contextLength, supportsReasoning }] }`。
4. `upsert_client_custom_models`：供纯 HTTP 节点更新本机 `config.toml` 的 `custom_models` 与 `reasoning_models`。

### 4.2 前端核心纯逻辑库：`src/lib/providerStudio.ts`

```ts
export type ProviderApiMode =
  | "chat_completions"
  | "codex_responses"
  | "anthropic_messages";

export type StudioOrigin = "direct" | "compute" | "inspector" | "settings";

export interface CustomEndpointPreset {
  id: string;
  labelKey: TranslationKey;
  category: "gateway" | "local";
  defaultName: string;
  defaultSlug: string;
  baseUrl: string;
  apiMode: ProviderApiMode;
  optionalKey: boolean;
}

export function sortCandidateModels<T extends { id: string }>(
  items: readonly T[],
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
```

## 第五部分：串行里程碑与 12 项验收标准（AC-PM01 ～ AC-PM12）

### 5.1 里程碑切分（M40 ～ M42）

- **Milestone 40（Rust 本机 `.env` / `config.yaml` 非破坏渠道引擎 + 在线模型探针）**：`src-tauri/src/providers.rs`，实现内置渠道扫描、`0600` + `O_NOFOLLOW` `.env` 行级非破坏更新器、`config.yaml providers:` 与旧版 `custom_providers:` 无损升级读写器（保留未知高级字段）、支持已存密钥内存水合且返回 `latencyMs` 的无重定向 `/models` 探针，以及纯 HTTP 节点的本机 `config.toml` `custom_models` / `reasoning_models` 同步命令。
- **Milestone 41（SSH 远端网关渠道同步通道 `providers/ssh.py`）**：`src-tauri/src/providers/ssh.py`（全走 `stdin` JSON 零 `argv` 泄密，支持远端分身 `.env` / `config.yaml` 同权管理与远端本机端点探测），`tests/providers_ssh.py` 登记入 `tests/run_all.py`。
- **Milestone 42（前端单画布三态 `ProviderStudioModal` 与零叠罗汉四层流转）**：`src/lib/providerStudio.ts`、`src/lib/strings/providers.ts`、`src/hooks/useProviderStudioRelay.ts` 与 `src/components/ProviderStudioModal.tsx`（实现 Stage A 已启用优先概览 + Day-0 空态起步卡 / Stage B 分类目录与内置渠道行内配置 / Stage C 两段式连接探测 + 置顶勾选白名单 + 默认折叠 `▸ 高级选项`）；实现与 `⌘M`、`⌘I`、`⌘,` 的单层替换 + 左上角 `← 返回` 面包屑接力，并接入 `/providers` 斜杠菜单与 `⌘K` 全局命令检索，版本保持 `1.3.0`。

### 5.2 验收标准清单（AC-PM01 ～ AC-PM12）

- **AC-PM01（主舞台零膨胀、零弹窗叠罗汉与既有 Tab 计数零回归）**：Day-0 首屏 `nav,main header button:visible` 仍为 0；`AgentInspectorModal` 的 `role="tab"` 数量恒为 4；`SettingsModal` 顶层 Tab 恒为 3；从 `⌘M` / `⌘I` / `⌘,` 点入 `ProviderStudioModal` 时页面上打开的模态框（`dialog[open]`）严格只有 1 个，点击左上角 `← 返回` 准确回到源面板，且 `document.querySelectorAll("main textarea").length === 1` 恒成立。
- **AC-PM02（Stage A "已启用优先"首屏纯净度与 Day-0 起步卡）**：零已配渠道时展示简洁起步引导卡；当已启用 `OpenRouter` 与 1 个自定义渠道时，Stage A 首屏仅渲染这 2 张卡片（其余未配置内置渠道不在首屏平铺刷屏），且支持在 `OpenRouter` 行内直接滑出密码框原地更新密钥。
- **AC-PM03（Stage B 内置渠道行内配置即启用）**：点击 `[+ 添加渠道]` 进入 Stage B，点击未配置的内置渠道原地展开单行密码框填入保存后，自动回到 Stage A 且该渠道变为已启用状态。
- **AC-PM04（Stage C 两段式减负与默认折叠高级区）**：刚打开新建自定义渠道页时，Slug 输入框、上下文覆盖与空白模型大表格均处于隐藏/收起状态；探测成功或点击 `[+ 手动输入模型 ID]` 后才展开精选勾选区，且二次编辑时已勾选模型自动置顶排列。
- **AC-PM05（密钥零回显与 `.env 0600` 物理隔离）**：所有明文密钥仅写入 `0600 .env`，`config.yaml` 仅含 `key_env: PROVIDER_<SLUG>_API_KEY` 无明文 `api_key`，`.env` 原有注释与其他键顺序保留，IPC 返回前端 JSON 零密钥字符。
- **AC-PM06（已保存渠道空框探测不误报 401 —— 修复 `#108785`）**：编辑已有自定义渠道且密码框留空直接点 `[探测连接并获取模型]`，后端自动水合 `.env` 已存密钥成功拉取模型列表并返回 `latencyMs`。
- **AC-PM07（百模探测勾选白名单防 `⌘M` 刷屏 —— 修复 `#101764`）**：Mock `/v1/models` 返回 120 个模型，勾选 2 个 + 手动补录 1 个保存后，`config.yaml` 写入 `discover_models: false` 与这 3 个模型，`⌘M` 算力透镜只出现精选模型。
- **AC-PM08（三态 `api_mode` 与 URL 自动清洗 —— 修复 `#93622`）**：粘贴 `https://proxy.example.com/v1/responses` 并选 `Responses`，自动归一化为 `https://proxy.example.com/v1` 并持久化 `api_mode: codex_responses`；选 `Anthropic` 时探针自动发 `x-api-key` + `anthropic-version`。
- **AC-PM09（旧版 `custom_providers:` 未知高级字段无损升级 —— 修复 `#126589` & `#126467`）**：编辑含 `key_env`、`capabilities`、`extra_headers` 的旧版 `custom_providers:` 条目并保存后，无损升级为 `providers.<slug>:` 且未知高级字段保留、旧列表无重复残留。
- **AC-PM10（分身作用域按需显影与隔离 + 思考能力联动）**：单分身时隐藏顶部作用域下拉框；多分身切至 `@coder` 保存时精准写入 `~/.hermes/profiles/coder/`；勾选模型 `[思考 ✓]` 后在 `⌘M` 立即可调思考档位。
- **AC-PM11（SSH 远端网关同权管理与纯 HTTP 节点降级）**：`tests/providers_ssh.py` 验证远端 `stdin` 零 `argv` 泄密读写与探测通过；纯 HTTP 节点自动展示单页「补充模型目录」并即时同步 `⌘M`。
- **AC-PM12（分层 `Esc`、三语静态门禁与全套 CI 通过）**：Stage B/C 按 `Esc` 先退回 Stage A 再退源面板（或关闭），不误停后台流；中/英/日三语通过 `test_i18n_coverage.py`；`cargo test`、`npm test`、`npx tsc --noEmit && npm run build`、`python3 tests/run_all.py` 全数通过。
