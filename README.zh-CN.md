<div align="center">

<img src="src-tauri/icons/128x128.png" width="72" alt="">

# Dermes

**为 [Hermes Agent](https://github.com/NousResearch/hermes-agent) 打造的 macOS 客户端**

在对话中切换分身、核对文件改动，随时给正在执行的任务补充指令。

[![CI](https://github.com/Arismemo/Dermes/actions/workflows/ci.yml/badge.svg?style=flat-square)](https://github.com/Arismemo/Dermes/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/Arismemo/Dermes?style=flat-square)](https://github.com/Arismemo/Dermes/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg?style=flat-square)](LICENSE)
[![Platform: macOS](https://img.shields.io/badge/Platform-macOS-lightgrey?style=flat-square)](https://github.com/Arismemo/Dermes/releases/latest)
[![Tauri: v2](https://img.shields.io/badge/Tauri-v2-24C8DB?logo=tauri&logoColor=white&style=flat-square)](https://v2.tauri.app/)

[下载 Mac 版](https://github.com/Arismemo/Dermes/releases/latest) · [首次配置](#首次配置) · [快捷键](#快捷键)

[English](README.md) · 简体中文 · [日本語](README.ja.md)

</div>

## 15 秒看懂 Dermes

在 Dermes 里发消息、看进度、审查改动。模型和工具由本机或服务器上的 [Hermes Agent](https://hermes-agent.nousresearch.com/) 运行。已有 Hermes 就直接连接，第一次使用可按下文安装。本指南面向 **1.0.0**，公开下载的版本及功能以发布页为准。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/screenshots/workspace-dark.jpg">
  <img width="100%" src="assets/screenshots/workspace-light.jpg" alt="Dermes 工作区，左侧为分身和会话列表，右侧为搜索性能对比报告">
</picture>

按 `⌘B` 打开侧栏，在左边选中分身，再从第二栏回到主对话，或按 `⌘N` 另开一个会话。每个空间会记住上次停留的位置。按 `⌘K` 可以搜会话、找命令，也能查看当前连接方式。

界面支持简体中文、英文和日文，默认跟随系统语言。以下截图使用 Dermes 英文界面、虚构骑行应用的示例数据和模拟的 macOS 窗框。点击下方图片可查看大图。

## 60 秒快速上手

**下载 DMG。** 从苹果菜单打开「关于本机」。Apple 芯片（如 M1–M4）选 `aarch64.dmg`，Intel 处理器选 `x86_64.dmg`。先按发布页校验文件，打开镜像后将 Dermes 拖入「应用程序」。应用采用 ad-hoc 签名，未经 Apple 公证。若首次打开受阻，确认文件可信后，在「系统设置 → 隐私与安全性」找到 Dermes，选择「仍要打开」。

**Homebrew 状态。** tap 暂不可用，请从[发布页](https://github.com/Arismemo/Dermes/releases/latest)下载。下方参考手册保留了将来 tap 上线后的命令。

**连接 Hermes。** 如有需要，先安装 [Hermes Agent](https://hermes-agent.nousresearch.com/) 并配置模型。首启未连接时，点「在终端启动本机网关」或手动执行 `hermes gateway`，保持终端打开。连通后卡片自动消失。连接服务器时按 `⌘,` 进入「节点与高级」，新增节点，点选 SSH 别名或填写 HTTP 地址和密钥，保存后选中节点，运行「四步连接体检」。

## 5 分钟体验五个常用工作流

1. 输入 `/` 浏览指令，试试 `/cw` 加 Tab，再填项目目录。
2. 用 `@` 引用文件，或请 Hermes 审查 `@diff`。发送前核对文件范围。
3. 用 `⌘M` 选模型。支持插话时，可以在生成中直接发送补充要求。
4. 用 `/ctx` 查看上下文，用 `/rollback` 预览网关检查点。确认恢复前先看影响范围。
5. 在可写本机节点打开 `/memory` 或 `/jobs` 填入示例，手动保存后才生效。按 `⌘/` 查看快捷键地图。

选中回答片段后按 `⌘'` 引用。可为已完成方案逐步添加批注，再一起发送。悬停在表格上可复制 TSV 或 Markdown。

## 截图

### 任务执行中也能补充要求

测试骑行应用时，突然想起还没检查「首次打开就断网」的情况。直接在输入框追加这条要求，插话会留在当时的回答位置。遇到需要授权的操作，可以在对话里先看清命令，再决定是否允许。

| 回答中途追加测试场景 | 在对话里审批终端命令 |
| --- | --- |
| [![追加的首次离线测试要求出现在更新后的测试结果之前](assets/screenshots/steering.jpg)](assets/screenshots/steering.jpg) | [![终端命令审批卡片提供允许一次、本会话允许和拒绝三个选项](assets/screenshots/approval.jpg)](assets/screenshots/approval.jpg) |

连接 Gateway 后，展开执行记录即可查看子代理最近 30 行输出。图中搜索索引已经检查完，离线缓存还在跑测试。可以单独给第二个子代理插话或请求中止，其他任务继续执行。已排队的插话可能赶不上最后一次工具调用。HTTP 连接只展示可用的委派输入和结果。

[![三个子代理并行工作，第二个展开显示测试日志、插话框和中止按钮](assets/screenshots/agents.jpg)](assets/screenshots/agents.jpg)

### 选择模型，查看上下文用量

按 `⌘M` 打开算力透镜，为当前会话选择渠道、模型和支持的思考强度。输入 `/ctx` 查看上下文中各部分的占比估算。可写的 Gateway 会话空闲时，还可以请求压缩。

| 算力透镜 · `⌘M` | 上下文构成 · `/ctx` |
| --- | --- |
| [![按渠道筛选模型，当前思考强度为高](assets/screenshots/lens.jpg)](assets/screenshots/lens.jpg) | [![系统与人设、记忆、技能、历史和工具的 Token 占比估算](assets/screenshots/context.jpg)](assets/screenshots/context.jpg) |

### 先看差异，再决定是否恢复

用 `/cwd <路径>` 绑定项目，输入 `@src/App.tsx` 引用文件、`@src/` 引用目录、`@diff` 引用相对 HEAD 的已跟踪改动。发送前请检查内容里是否有密钥。本机连接和 SSH Gateway 支持工作区引用，远端 HTTP 无法读取文件。识别出无法接收引用的托管会话时，Dermes 会保留草稿和附件。

在支持检查点的 Gateway 上输入 `/rollback` 可以逐个文件查看改动。**检查点按目录保存，可能涵盖多个会话。** 恢复需要两次确认，可能覆盖文件或移除最近的聊天记录，操作前请另存手动修改。

[![检查点列表与 TypeScript 文件的逐行增删预览](assets/screenshots/rollback.jpg)](assets/screenshots/rollback.jpg)

### 给每个分身配好工作环境

按 `⌘I` 打开智能体档案台。开发搭档可以每天早上检查构建结果，文案编辑可以记住自己的写作偏好。各自的模型、技能、记忆和例行任务都能在这里查看。

| 人设与算力 | 技能库 |
| --- | --- |
| [![开发搭档的模型、默认思考强度与项目常驻指令](assets/screenshots/inspector.jpg)](assets/screenshots/inspector.jpg) | [![分身技能列表，展示来源与启用状态](assets/screenshots/skills.jpg)](assets/screenshots/skills.jpg) |

<details>
<summary>展开查看长期记忆与例行任务</summary>

| 项目记忆 · `/memory` | 例行任务 · `/jobs` |
| --- | --- |
| [![记忆文件中的项目约定与性能目标](assets/screenshots/memory.jpg)](assets/screenshots/memory.jpg) | [![构建简报、数据同步和每周发布草稿](assets/screenshots/routines.jpg)](assets/screenshots/routines.jpg) |

编辑本机记忆时，保存前会检查文件是否已被其他进程修改。新快照请在新会话中使用。远端 Hermes 1.1.1 暂不提供分身的完整记忆快照。Gateway 支持安排、暂停、恢复和删除任务，立即运行需要 HTTP 任务接口。

</details>

<details>
<summary>极客参考手册 · 协议、校验、密钥与构建</summary>

## 特性

- **跨端历史**　按来源浏览本地和其他客户端的会话，从某条回答创建分支，或按 `⌘⇧N` 回到默认分身新建会话。
- **阅读和改写。** 输入 `/theme warm` 切换暖纸和衬线回答，或在偏好设置中分别调整。向上滚动即可暂停跟随回答。容量已知且占用达到 75% 时显示提示。编辑已完成的提问即可轮播比较不同版本。归档、恢复和本机删除作用于整组，显式 `/fork` 单独列出。
- **粘贴文本。** 达到 18 行或 1,200 字符时自动折叠为可编辑卡片。`⌘⇧V` 可直接粘贴。每段最多发送 200 KB，本机历史最多保留前 24,000 字符。需要完整内容请在退出前导出。
- **本机归档**　悬停在会话上可将它归档到本机，在「已归档」中可恢复。右键点击会话或按 `Shift+F10`，选择删除并确认后，只移除本机记录，服务端会话仍保留。服务端已归档的会话会单独标记。
- **圆桌讨论**　用 `@` 邀请另一位分身，或用 `/group` 选择 2 到 4 位分身轮流讨论，最多两轮、共 6 次发言。按 `Esc` 结束整场讨论。
- **粘贴与拖放**　直接粘贴截图，或把图片、文本和代码文件拖入窗口。图片最大 8 MB，文本文件最大 200 KB。Dermes 会跳过 `.env`、`*.pem` 和 `*.key` 等常见凭据文件。
- **页内查找**　按 `⌘F` 查找当前对话，高亮代码里的文字也能找到。`Enter` 或 `⌘G` 跳到下一处，`Shift`+`Enter` 或 `⌘⇧G` 跳到上一处。
- **本机文件快速预览**　本机直连时，已完成的回答会为提到的文件显示按钮。焦点在文件上时按空格用「快速查看」预览，也可以在 Finder 中定位。Dermes 会先核验路径，跳过凭据、可执行文件、文件夹和链接。
- **后台通知**　窗口在后台时，有命令等待审批，或 15 秒以上的任务结束，macOS 会发通知。文字只含分身、工具名和耗时。可在「对话与交互」中限制或关闭。
- **链接唤起**　`dermes://chat?space=coder&draft=你好` 打开对应空间并把文字加进草稿，`dermes://settings` 打开偏好设置，`hermes://skill/install?identifier=…` 预填技能安装。链接不会自己发送消息，也不会自己安装。
- **Markdown 导出**　按 `⌘⇧E` 将可见对话、引用标签和折叠的执行记录保存到「下载」。导出会省略工具原始输入输出、附件、审批与子代理日志。分享前请检查正文是否含有敏感信息。

## 管理技能

通过 `⌘K`、`/skills`、`@` 菜单底部或分身行的「管理技能」打开技能库。分身入口会锁定目标，补全只列已启用技能。`/skills install <标识>` 仅预填，确认后由 Hermes 官方安装器扫描。可用 GitHub 完整路径、`official/…`、无凭据的 HTTPS SKILL.md 地址或 Hermes 安装链接。

本机可新建、编辑、用 Finder 定位、拒收后续内置同步，以及显式信任 Git 项目的 `.hermes/skills` 与 `.agents/skills`。仅可删除已核实的 Hub 和 Dermes 自建技能。SSH Gateway 通过远端 Python 与 PyYAML 支持安装和启停，远端 HTTP 仅列已启用技能。输入 `/learn` 或悬停已完成回答可追加提炼草稿，手动确认后再发送。`/learn 材料` 和技能串联直通 Hermes。详见[协议与安全边界](docs/13-V05-INTEGRATION.md)。

## 工作原理

Dermes 是一个 Tauri 2 应用：React 界面由系统自带的 WebKit 渲染，后端是 Rust。界面自己不请求 Hermes，所有请求和事件流都经过 Rust 命令，API 密钥因此不会进入网页视图，也不需要配置 CORS。对话上下文以服务端为准，Dermes 只在本地保存一份对话内容的副本。

Gateway 通过本机或 SSH 运行 `hermes -p <bot> gateway attach --json`，按分身取得一次性票据，核对归属和实例后使用 `/api/ws`。日常探测不会启动或恢复守护进程。API 通过 `/p/<bot>/` 访问次级分身，默认沿用节点密钥，可显式指定分身密钥。Dermes 不从 Hermes 的 `.env` 查找密钥。鉴权或路由失败会在原分身提示，提交失败不会换通道或分身重发。

新建分身会拷贝 default 的技能目录，所以要等一会儿，占用的磁盘空间和那些技能一样大。

Gateway 和 Runs 支持真停止、插话和审批。Responses 下 Esc 只断开本地流。Gateway 可原地继续获准的 DESK/TUI 会话，打开历史可能触发旧记录绑定或服务端策略刷新，路由缺失或存储不可用仍会被拒。API 只读历史经确认可复制最近 20 轮已完成问答（每轮最多 8,000 字）到新本地会话，再手动发送。执行结果未知时，先核实原会话再解锁或决定是否重发。远端分叉、远端删除及立即运行定时任务需使用 API。

## 安装

### 磁盘镜像

从[最新发行版](https://github.com/Arismemo/Dermes/releases/latest)下载对应机型的构建：

| 机型 | 磁盘镜像 | 应用归档 |
| --- | --- | --- |
| Apple Silicon | `Dermes_<版本>_aarch64.dmg` | `Dermes_<版本>_aarch64.app.tar.gz` |
| Intel | `Dermes_<版本>_x86_64.dmg` | `Dermes_<版本>_x86_64.app.tar.gz` |

打开磁盘镜像，把 Dermes 拖进“应用程序”。应用归档里是同一个已签名的应用，只是不带磁盘镜像，适合用脚本安装。

Dermes 要求 macOS 11 或更高版本。发行版在 Apple Silicon 上构建和检查；Intel 版本是交叉编译的，没有在 Intel 机器上测试过。

### 首次启动

发行版采用 ad-hoc 签名，未经 Apple 公证。手动下载后，建议先校验文件再打开。若 macOS 阻止打开，确认下载来源可信后，在「系统设置 → 隐私与安全性」中找到 Dermes，选择「仍要打开」。

### 校验下载文件

每个发行版都附带 `SHA256SUMS.txt`。把它和下载的文件放在同一个目录，运行：

```sh
shasum -a 256 -c SHA256SUMS.txt --ignore-missing
```

### 更新

Dermes 不会自行联系 GitHub。可以在偏好设置底部点「检查更新」，或勾选那里的选项，每 7 天最多检查一次。检查时只向 `api.github.com` 查询最新版本。有新版本时，设置齿轮旁会出现一个小蓝点。Dermes 不会自己下载或替换。请从发布页下载新版 DMG。

### Homebrew 命令预览

仅在 tap 发布可验证的 Cask 后使用。

```sh
brew install --cask arismemo/tap/dermes
brew upgrade --cask arismemo/tap/dermes
```

## 首次配置

### 1. 选择连接方式

已有共享网关且本机或 SSH 远端可执行 CLI 时，选 `transport = "gateway"`，必填字段 `api_key` 可设为空字符串。纯 HTTP 反代、无 Shell 容器或旧服务选 `"api"`，配置 [API 服务](https://hermesagent.com/docs/user-guide/features/api-server) 和密钥。API 自动协商 Runs 或 Responses，也可用 `"runs"`、`"responses"` 锁定端点。

默认的 `"auto"` 在回环地址和 SSH 节点优先探测 Gateway。纯 HTTP 远端、缺少 CLI 或明确未运行网关时建连阶段选 API。票据被拒或身份不匹配则停止连接。显式指定通道后不会跨通道回退。

Dermes 目前是对照 Hermes Agent v1.1.1 测试的。

### 2. 填写配置文件

首次启动时 Dermes 会生成 `~/.config/dermes/config.toml`，密钥是占位值。按 `⌘⇧,` 用默认编辑器打开它，或者自己创建：

```toml
active_profile = "local"

[[profiles]]
id = "local"
name = "Local Hermes"
base_url = "http://127.0.0.1:8642"
api_key = "<你的 Hermes API 密钥>"
model = "hermes-agent"
transport = "auto"

[profiles.bot_keys]
# coder = "<API_SERVER_KEY for coder>"
```

这个文件以明文保存 API 密钥。Dermes 写入时权限是 `0600`，请保持这个权限，自己编辑时也一样：

```sh
chmod 600 ~/.config/dermes/config.toml
```

不想把密钥留在文件里，见[钥匙串存储](#4-把密钥存进-macos-钥匙串可选)。

节点连不上时，点顶栏的断连胶囊，偏好设置会直接显示可能的原因和下一步。

**回滚**。确认 API 地址和密钥可用，在目标节点的 `[profiles.bot_keys]` 上方只改 `transport = "api"`，保存并切回窗口，从 `⌘K` 确认 API。当前轮次仍由原连接处理，本地历史和草稿保留，附件仅在应用运行期间保存在内存。改回 `"auto"` 或 `"gateway"` 即可切回。切换耗时取决于 CLI 和网络。

### 3. 添加远程节点（可选）

节点里写了 `ssh_tunnel`，Dermes 就会在连接前先拉起端口转发。节点达到两个以上时，顶栏出现切换胶囊，`⌘K` 里也会列出所有节点。

```toml
active_profile = "local"

[[profiles]]
id = "local"
name = "Local Hermes"
base_url = "http://127.0.0.1:8642"
api_key = "<本地节点的 API 密钥>"
model = "hermes-agent"

[[profiles]]
id = "remote"
name = "Remote Workstation"
base_url = "http://127.0.0.1:18642"
api_key = "<远程节点的 API 密钥>"
model = "hermes-agent"
ssh_tunnel = "ssh -N -L 18642:127.0.0.1:8642 user@remote-host"
```

`ssh_tunnel` 的值不经过 shell，直接拆成 `ssh` 的参数。支持单引号和双引号，`~/` 会展开为家目录。隧道以 `BatchMode=yes` 运行，只能用密钥或 ssh-agent 认证，不能用密码。

> 从 HermesLite（v0.2）升级：`~/.config/dermes/config.toml` 还不存在时，Dermes 会在首次启动时原样复制 `~/.config/hermes-lite/config.toml`，旧文件保留不动。旧的对话记录不会带过来。

### 4. 把密钥存进 macOS 钥匙串（可选）

默认情况下密钥留在 `config.toml`，Dermes 完全不碰钥匙串。想把这个文件放进 dotfiles 仓库，就在「节点与高级」里编辑节点，把「凭据存储方式」改成「macOS 钥匙串」并保存。Dermes 会把节点密钥和全部分身密钥写进登录钥匙串，回读核对一致后，才从文件里删掉：

```toml
[[profiles]]
id = "workstation"
name = "Remote Workstation"
base_url = "http://127.0.0.1:18642"
api_key = ""
credential_store = "keychain"
keychain_bots = ["coder", "architect"]
model = "hermes-agent"
ssh_tunnel = "ssh -N -L 18642:127.0.0.1:8642 dev-box"
```

- 改回「配置文件 (0600)」并保存，密钥会写回文件，钥匙串里的条目随后删除。
- 换到另一台 Mac 时，节点能加载，但没有密钥。节点密钥在编辑表单里填写；分身密钥写进 `[profiles.bot_keys]` 再保存节点，就会移进钥匙串。
- SSH 命令仍留在文件里，分享前请检查。
- 曾经提交过的密钥仍在 Git 历史里，`~/.config/hermes-lite/config.toml` 也可能留有旧副本。请更换这些密钥。
- 发行版是 ad-hoc 签名，更新后 macOS 可能再次询问是否允许访问。如果点了拒绝，可在节点表单里点「重新读取」。
- 导出时会遮盖所有节点的密钥。有钥匙串密钥读不到时，导出会停止。

## 算力透镜与插话

用 `⌘M` 或在输入框输入 `/m 渠道/关键词` 并回车。Tab 和 Shift+Tab 切换渠道，上下键移动，空搜索时左右键选强度，有文字时用 ⌥ 或 Ctrl 加左右键。回车确认，或直接点行内档位。空白的 `⌘K` 只显示一个入口，输入模型名或“思考”可直接搜索。仅在 Dermes 里，最小化移至窗口菜单的 Minimize。

在 `⌘K` 中输入 `model` 或“模型”可打开同一入口。Gateway 会将明确选择的模型写入当前会话，读回确认后再更新胶囊。新草稿在首发时应用选择。清除模型覆盖会让该会话恢复分身默认模型。API 连接仍按请求指定模型。

草稿首次发送后，选择跟随该会话。临时选择优先，其次是专家分身绑定、节点配置、服务端运行时默认。输入框下的胶囊仅在覆盖时出现，点中段循环强度，点 × 恢复继承。`/bots` 可为本机专家分身设置或清空绑定。最近选择和模型偏好按节点与分身分别保存在本机。

下面的可选字段写在对应 `[[profiles]]` 内、`[profiles.bot_keys]` 前。目录未标注能力时，只有显式白名单才能开启档位。白名单按模型 ID 匹配，末尾 `*` 匹配前缀，明确不支持的模型仍不会发送强度。

```toml
provider = "openai"
model = "example-model"
reasoning_effort = "high"
reasoning_models = ["example-model", "lab-*"]
```

运行中追加文字后，右侧气泡按提交时已收到的正文排列。若当时还在生成列表、代码或表格，气泡顺延到块末尾。未处理或未确认送达会单独提示。旧记录或正文不匹配时只显示本轮插话摘要。复制和分支仍以整条回答为单位。

## 偏好设置

点击侧栏左下角的齿轮、在 Dermes 菜单中选择「偏好设置」、按 `⌘,` 或输入 `/settings`、`/prefs` 即可打开。滑块按钮仍打开智能体档案台（`⌘I`）。在命令面板中搜索「设置」或 `settings`，偏好设置排在外部配置编辑器之前。

- **外观与语言**可跟随系统或指定浅色、深色。输入 `/theme` 后加空格可选五种主题预设。浅色、深色各有清透和暖纸两种画布，跟随系统保留当前画布。预设都保留回答字体，可在偏好设置（⌘,）中调整。直接输入 `/theme` 回车可循环切换明暗模式，也可指定 `system`、`auto`、`light`、`dark`。界面语言可跟随系统或指定简体中文、英文、日文。阅读字号 13、14.5、16 px 三档只作用于消息正文、代码和输入框。
- **对话与交互**可改用 ⌘+Enter 或 Ctrl+Enter 发送和插话，此时 Enter 换行，有补全时仍选择候选项。也可以默认展开新消息的执行轨迹，并选择何时发后台通知。界面偏好保存在本机 `dermes_ui_prefs_v1`，不会写入模型提示词。
- **节点与高级**显示当前引擎和延迟。空闲时可刷新、切换、新增、编辑或二次确认删除非当前节点。按一次 Esc 退出编辑或删除确认，再按一次关闭面板。本机直连时可用 Finder 打开 Hermes 家目录。

节点配置以 `0600` 权限原子写入 `~/.config/dermes/config.toml`。已有密钥和 SSH 原文只保留在 Rust 侧，密码框留空保留原值，重填可覆盖，也可勾选清除。HTTP(S) 地址不应包含凭据、查询参数或片段。更改地址或隧道时请清空或更换密钥，并明确确认隧道设置。使用分身密钥时请为新地址单建节点。`bot_keys`、`reasoning_models` 等高级字段由外部编辑器维护，保存节点时会保留其值，TOML 排版和注释可能变化。

## 快捷键

| 按键 | 作用 |
| --- | --- |
| `Enter` | 默认发送消息 |
| `Shift`+`Enter` | 换行 |
| `Esc` | 关闭最上层的浮层；没有浮层时停止正在运行的任务 |
| `⌘/` / `⌘?` | 快捷键地图 |
| `⌘K` 或输入 `/` 后回车 | 打开命令面板 |
| `↑` `↓`、`Enter` | 在面板里移动并执行选中的操作 |
| `⌘F` | 查找当前对话 |
| `⌘G` / `⌘⇧G` | 查找条打开时跳到下一处 / 上一处 |
| `⌘N` / `⌘⇧N` | 在当前空间 / 默认 Hermes 中新建 |
| `⌘1`–`⌘9` | 默认身份和前八位具名分身 |
| `⌘I` | 智能体档案台 |
| `⌘B` | 固定或收起侧栏 |
| `⌘M` | 算力透镜 |
| `⌘⇧E` | 把当前对话导出为 Markdown |
| `⌘,` | 偏好设置：主题、语言、字号、发送键和节点 |
| `⌘⇧,` | 用默认编辑器打开 `config.toml` |
| 焦点在文件按钮上时按空格 | 快速查看 |
| `@` | 选择分身或服务端已安装的技能：`↑` `↓` 移动，`Enter` 或 `Tab` 插入 |
| 任务运行中按发送快捷键 | 把输入的文字作为插话发送 |
| `Y`、`S`、`N` | 审批卡片上：允许一次、本会话允许、拒绝 |

在命令面板里输入的命令：

| 命令 | 作用 |
| --- | --- |
| `/plan`, `⌘⇧P`, `/fast` | 切换先出方案提示，不改变工具权限。`/fast` 退出。带参数的 `/plan <任务>` 原样发给 Hermes。 |
| `/cwd <路径>` | 把当前对话绑定到指定的工作目录 |
| `⌘M`、`/m`、`/model` | 打开算力透镜，命令可带搜索词 |
| `/e`、`/effort` | 定位当前模型。带 `min/l/m/h/xh` 或完整档位名直接改档，`default/off/reset` 恢复默认 |
| `/skills` | 技能库 |
| `/jobs`、`/cron` | 例行任务 |
| `/bots`、`/soul` | 人设与算力 |
| `/memory` | 长期记忆 |
| `/group` | 选 2 到 4 位分身发起圆桌讨论 |
| `/fork` | 从当前对话的最后一条回答派生分支 |
| `/ctx`、`/context` | 查看上下文构成。可写且空闲的 Gateway 会话可压缩并刷新。 |
| `/export`、`⌘⇧E` | 在下载目录保存带日期的 Markdown，重名自动加序号。可从轻提示在 Finder 中显示。 |
| `/rollback` | 预览 Gateway 会话工作目录下的共享检查点。两次确认后可能覆盖或删除磁盘文件，并移除最近一轮聊天。截断预览和总览只读。 |
| `/new`、`/reset`、`/compact` | 普通会话中前两项新建对话。在永久主对话中三者都请求 Gateway 的 `session.mutate`（`compress`），API 会提示不可用，不发送命令文本。 |

## 从源码构建

需要装好 Xcode Command Line Tools 的 macOS、Node.js 22.12+ 和稳定版 Rust 工具链。

```sh
git clone https://github.com/Arismemo/Dermes.git
cd Dermes
npm ci
npm run tauri dev
```

提 PR 之前把检查都跑一遍：

```sh
npx tsc --noEmit
npm test
npm run build    # Rust 构建会嵌入 dist/，所以要先构建前端
cd src-tauri
cargo check --all-targets
cargo test
cd ..
python3 -m pip install playwright pyyaml
python3 tests/run_all.py    # SSH 与浏览器测试，每套都用临时家目录
```

`npm run tauri build` 会把发行包生成到 `src-tauri/target/release/bundle/`。本地构建会在生成磁盘镜像前为整个应用做临时签名。可用以下命令验证。

```sh
codesign --verify --deep --strict src-tauri/target/release/bundle/macos/Dermes.app
```

## 文档

[设计与实现记录](docs/)中，01–08 对应 v0.2 至 v0.4，09–14 对应 v0.5。v0.6 见[设计文档](docs/15-V06-DESIGN.md)和[实施指南](docs/16-V06-IMPLEMENTATION.md)。[v0.7](docs/19-V070-ARCHITECTURE-CI.md)、[v0.8](docs/20-V080-NATIVE-EXPERIENCE.md) 和 [v1.0](docs/21-V100-KEYCHAIN-RELEASE.md) 的规格书另附[与代码的差异说明](docs/21-V100-INTEGRATION.md)。

[CONTRIBUTING.md](CONTRIBUTING.md) 说明了开发环境、CI 跑的检查和提交流程，[CHANGELOG.md](CHANGELOG.md) 记录每个版本的改动。这两份文档是英文的。

</details>

## 许可证

Dermes 基于 [MIT 许可证](LICENSE)发布。

## 致谢

Dermes 是 Nous Research 的 [Hermes Agent](https://github.com/NousResearch/hermes-agent) 的客户端。本项目独立维护，与 Nous Research 没有关联，也未获其背书。
