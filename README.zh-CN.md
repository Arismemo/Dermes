[English](README.md) · [简体中文](README.zh-CN.md)

# Dermes

[![CI](https://github.com/Arismemo/Dermes/actions/workflows/ci.yml/badge.svg?style=flat-square)](https://github.com/Arismemo/Dermes/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/Arismemo/Dermes?style=flat-square)](https://github.com/Arismemo/Dermes/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg?style=flat-square)](LICENSE)
[![Platform: macOS](https://img.shields.io/badge/Platform-macOS-lightgrey?style=flat-square)](https://github.com/Arismemo/Dermes/releases/latest)
[![Tauri: v2](https://img.shields.io/badge/Tauri-v2-24C8DB?logo=tauri&logoColor=white&style=flat-square)](https://v2.tauri.app/)

Dermes 是 [Hermes Agent](https://github.com/NousResearch/hermes-agent) 的轻量级 macOS 原生桌面客户端，基于 Tauri 2 构建。它采用渐进式极简的设计：新窗口里只有一个标题和一个输入框，其余内容只在用到的时候出现。

> [!NOTE]
> 界面文字目前只有中文。发行版只做了 adhoc 签名，没有经过 Apple 公证，首次启动需要手动确认，见[安装](#安装)。

## 截图

截图连接的是模拟服务端，里面的内容都是构造的示例数据。

首次打开时，窗口里只有标题和输入框。

<img src="assets/screenshots/day-0.png" alt="Dermes 首次启动：一个深色窗口，只有居中的标题和一个输入框" width="720">

| 内联审批 | 执行轨迹 |
| --- | --- |
| <img src="assets/screenshots/inline-approval.png" alt="正在生成的回答下方出现审批卡片，请求执行一条终端命令，带有允许一次、本会话允许、拒绝三个按钮"> | <img src="assets/screenshots/execution-trace.png" alt="展开的执行轨迹，列出两次工具调用和 token 用量，下面是回答正文和一个代码块"> |

旧版定时任务界面。当前版本在档案台的「例行任务」中管理。

<img src="assets/screenshots/cron-jobs.png" alt="定时任务面板，列出一条定时任务，带有立即运行、暂停、删除操作">

## 特性

- **工作区引用**。先用 `/cwd` 绑定目录，再输入 `@src/`、`@src/App.tsx` 或 `@diff` 引用有限目录清单、文件或相对 HEAD 的已跟踪变更。支持本机 API 和符合条件的本机或 SSH Gateway 工作区。远端 HTTP 不读取文件。已识别的安全模式、忽略用户配置的会话和看板托管会话不支持工作区引用。请移除引用或换用普通会话，原草稿和附件会保留。发送前请检查源码中是否含有密钥。
- **上下文与归档**。点击展开轨迹底部的 Token 行，或在 `⌘K` 中搜索上下文、导出。网关分类为估算，本地只估算可见对话和工具文本，另列最近一轮输入用量。Markdown 包含可见问答、引用标识和折叠轨迹，省略工具原始载荷、附件正文、子代理日志和审批。分享前请检查正文中的敏感信息。

- 一个窗口，三个阶段。Stage 0 只有一个居中的输入框。发出第一条消息后进入 Stage 1：输入框沉到底部，工具调用显示为一行滚动的状态，有会话或第二位分身时出现侧栏入口（鼠标移到窗口左边缘滑出预览，按 `⌘B` 固定）。Stage 2 把其余能力都收在用到才出现的地方：命令面板（`⌘K` 或 `/`）里是会话、节点、模型、工作目录、分支和定时任务，节点达到两个以上时顶栏才显示切换胶囊。
- **v0.6.0 双引擎**。本机和 SSH 节点可用原生 Gateway，也可连接 HTTP API 服务。在 `⌘K` 底部查看生效通道。
- 内联审批。Hermes 要执行受保护的操作时，审批卡片在正在生成的回答下方滑出，写明工具和命令。可以允许一次、本会话允许或拒绝，用鼠标点，或者按 `Y`、`S`、`N`。
- 运行中插话与真停止。任务运行期间输入框可以继续输入：输入的文字作为插话发送，在下一个工具边界注入。按 `Esc` 会请求服务端停止这次运行，而不只是断开本地的事件流。
- 可读的执行轨迹。思考摘要、工具调用（可以展开输入和输出）和 token 用量放在一个三级的轨迹里：默认一行，点一下展开步骤列表，再点某一步看原始内容。
- **子代理协作**。展开 Gateway 回答的执行轨迹，再点一名运行中的子代理，查看最近 30 行日志。在它自己的输入框里写好指令并点击「插话」，或点「中止」只停止该子代理。排队后仍可能错过最后一次工具调用。HTTP 仅显示服务端提供的 `delegate_task` 参数和结果。
- 没有按钮的附件。粘贴截图（`⌘V`），或者把图片、文本和代码文件拖进窗口。只有带了附件时才出现缩略图和文件胶囊。图片以图片数据发送（最大 8 MB，过大会缩小），文本文件最大 200 KB，作为上下文内联在消息里。看起来像凭据的文件（`.env`、`*.pem`、`*.key`）不会被带入。
- 技能、工作目录和模型都可以按会话设置。输入 `@` 弹出服务端已安装技能的补全列表。`/cwd <路径>` 把当前对话绑定到一个工作目录，`/model` 只给当前对话换模型，两者都会在输入框下方显示一个可以一键清除的胶囊。
- **身份空间与会话**。单身份时只显示一列会话。有第二个身份或圆桌记录时，左侧多出身份栏。每个节点的各个空间分别记住上次的会话或新稿。默认空间顶栏省去重复的 Hermes 文字和灰点。
- **永久 Bot Chat**。具名分身首次进入主对话。点会话列的 + 或按 `⌘N` 在当前空间独立新建，`⌘⇧N` 回默认 Hermes 新建。圆桌中按 `⌘N` 打开参会人选择。
- **长期记忆**。进入 `/memory` 才读取选中的本机身份对应的 `memories/MEMORY.md` 或 `USER.md`，保存前检查并发更新。建议新开会话使用新快照。远端 Hermes 1.1.1 Gateway 与 HTTP 均无按身份获取完整快照的接口。
- **智能体档案台**。按 `⌘I` 或点会话列的设置按钮，统一管理人设与算力、技能库、长期记忆和例行任务。默认身份的显式绑定写入 profile.yaml 的 `ui_meta.dermes`，其他分身仍可继承节点默认。`/soul` 或 `/bots` 打开人设与算力- 分身面板。`/bots` 打开面板，可以新建、编辑和删除分身：代号、名称、一句话简介、模型和 `SOUL.md`。这些操作只在本机直连的网关上可用，因为 Dermes 要读写 `~/.hermes` 下的 profile 文件：建分身用 `hermes profile create <id> --clone-from default`，删除用 `hermes profile delete <id>`。其他节点上，面板只列出节点报出来的分身。
- `@` 分身。节点上有两位以上分身时，输入 `@` 先列出其他分身，再列技能，任何对话里都能把某位分身叫进来。
- 多专家圆桌。`/group` 选 2 到 4 位分身讨论同一个问题。它们依次发言，最多 2 轮、总共 6 次。没有要补充的分身回 `[PASS]`，不留气泡；发言里用 `@代号` 点到另一位，那位下一轮接着说。按 `Esc` 整场叫停。节点上只有一位分身时，`/group` 打开的是分身面板。
- 跨端会话。侧栏把本地对话和在别处发起的会话（CLI、Telegram、Slack、定时任务）合成一份列表，并标出每个会话的来源。点开会话会加载它的历史；把鼠标悬停在回答上点“分支”，可以从那条回答派生出新的对话。
- **例行任务**。`/jobs` 或 `/cron` 默认只列当前身份的任务，也可以切到全局视图。新建任务写入选中身份的任务表，名称带 `[bot:<id>]` 前缀。Gateway 可查看、新建、暂停、恢复和删除，立即运行需 HTTP 任务接口。
- 多节点与 SSH 隧道。所有节点写在一个 TOML 文件里，节点可以配置成连接前先拉起 SSH 端口转发。节点达到两个以上才出现切换胶囊；只有连接出错时才出现状态胶囊。

## 管理技能

通过 `⌘K`、`/skills`、`@` 菜单底部或分身行的「管理技能」打开技能库。分身入口会锁定目标，补全只列已启用技能。`/skills install <标识>` 仅预填，确认后由 Hermes 官方安装器扫描。可用 GitHub 完整路径、`official/…`、无凭据的 HTTPS SKILL.md 地址或 Hermes 安装链接。

本机可新建、编辑、用 Finder 定位、拒收后续内置同步，以及显式信任 Git 项目的 `.hermes/skills` 与 `.agents/skills`。仅可删除已核实的 Hub 和 Dermes 自建技能。SSH Gateway 通过远端 Python 与 PyYAML 支持安装和启停，远端 HTTP 仅列已启用技能。输入 `/learn` 或悬停已完成回答可追加提炼草稿，手动确认后再发送。`/learn 材料`、`/plan` 和技能串联直通 Hermes。详见[协议与安全边界](docs/13-V05-INTEGRATION.md)。

## 工作原理

Dermes 是一个 Tauri 2 应用：React 界面由系统自带的 WebKit 渲染，后端是 Rust。界面自己不请求 Hermes，所有请求和事件流都经过 Rust 命令，API 密钥因此不会进入网页视图，也不需要配置 CORS。对话上下文以服务端为准，Dermes 只在本地保存一份对话内容的副本。

Gateway 通过本机或 SSH 运行 `hermes -p <bot> gateway attach --json`，按分身取得一次性票据，核对归属和实例后使用 `/api/ws`。日常探测不会启动或恢复守护进程。API 通过 `/p/<bot>/` 访问次级分身，默认沿用节点密钥，可显式指定分身密钥。Dermes 不从 Hermes 的 `.env` 查找密钥。鉴权或路由失败会在原分身提示，提交失败不会换通道或分身重发。

新建分身会拷贝 default 的技能目录，所以要等一会儿，占用的磁盘空间和那些技能一样大。

Gateway 和 Runs 支持真停止、插话和审批。Responses 下 Esc 只断开本地流。Gateway 可原地继续获准的 DESK/TUI 会话，打开历史可能触发旧记录绑定或服务端策略刷新，路由缺失或存储不可用仍会被拒。API 只读历史经确认可复制最近 20 轮已完成问答（每轮最多 8,000 字）到新本地会话，再手动发送。执行结果未知时，先核实原会话再解锁或决定是否重发。远端分叉、远端删除及立即运行定时任务需使用 API。

## 安装

从[最新发行版](https://github.com/Arismemo/Dermes/releases/latest)下载对应机型的构建：

| 机型 | 磁盘镜像 | 应用归档 |
| --- | --- | --- |
| Apple Silicon | `Dermes_<版本>_aarch64.dmg` | `Dermes_<版本>_aarch64.app.tar.gz` |
| Intel | `Dermes_<版本>_x86_64.dmg` | `Dermes_<版本>_x86_64.app.tar.gz` |

打开磁盘镜像，把 Dermes 拖进“应用程序”。应用归档里是同一个已签名的应用，只是不带磁盘镜像，适合用脚本安装。

Dermes 要求 macOS 11 或更高版本。发行版在 Apple Silicon 上构建和检查；Intel 版本是交叉编译的，没有在 Intel 机器上测试过。

### 首次启动

发行版只做了 adhoc 签名，没有经过 Apple 公证，所以在你确认之前 Gatekeeper 会拒绝打开。两种办法任选其一：

1. 在“访达”里按住 Control 键点按（或右键点按）“应用程序”里的 Dermes，选择“打开”，然后在弹出的对话框里确认。如果对话框里没有打开的选项，到“系统设置”的“隐私与安全性”里点“仍要打开”。
2. 或者在终端里去掉隔离属性：

   ```sh
   xattr -dr com.apple.quarantine /Applications/Dermes.app
   ```

### 校验下载文件

每个发行版都附带 `SHA256SUMS.txt`。把它和下载的文件放在同一个目录，运行：

```sh
shasum -a 256 -c SHA256SUMS.txt --ignore-missing
```

## 首次配置

### 1. 选择连接方式

已有共享网关且本机或 SSH 远端可执行 CLI 时，选 `transport = "gateway"`，必填字段 `api_key` 可设为空字符串。纯 HTTP 反代、无 Shell 容器或旧服务选 `"api"`，配置 [API 服务](https://hermesagent.com/docs/user-guide/features/api-server) 和密钥。API 自动协商 Runs 或 Responses，也可用 `"runs"`、`"responses"` 锁定端点。

默认的 `"auto"` 在回环地址和 SSH 节点优先探测 Gateway。纯 HTTP 远端、缺少 CLI 或明确未运行网关时建连阶段选 API。票据被拒或身份不匹配则停止连接。显式指定通道后不会跨通道回退。

Dermes 目前是对照 Hermes Agent v1.1.1 测试的。

### 2. 填写配置文件

首次启动时 Dermes 会生成 `~/.config/dermes/config.toml`，密钥是占位值。按 `⌘,` 用默认编辑器打开它，或者自己创建：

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

## 算力透镜与插话

用 `⌘M` 或在输入框输入 `/m 渠道/关键词` 并回车。Tab 和 Shift+Tab 切换渠道，上下键移动，空搜索时左右键选强度，有文字时用 ⌥ 或 Ctrl 加左右键。回车确认，或直接点行内档位。空白的 `⌘K` 只显示一个入口，输入模型名或“思考”可直接搜索。仅在 Dermes 里，最小化移至窗口菜单的 Minimize。

草稿首次发送后，选择跟随该会话。临时选择优先，其次是专家分身绑定、节点配置、服务端运行时默认。输入框下的胶囊仅在覆盖时出现，点中段循环强度，点 × 恢复继承。`/bots` 可为本机专家分身设置或清空绑定。最近选择和模型偏好按节点与分身分别保存在本机。

下面的可选字段写在对应 `[[profiles]]` 内、`[profiles.bot_keys]` 前。目录未标注能力时，只有显式白名单才能开启档位。白名单按模型 ID 匹配，末尾 `*` 匹配前缀，明确不支持的模型仍不会发送强度。

```toml
provider = "openai"
model = "example-model"
reasoning_effort = "high"
reasoning_models = ["example-model", "lab-*"]
```

运行中追加文字后，右侧气泡按提交时已收到的正文排列。若当时还在生成列表、代码或表格，气泡顺延到块末尾。未处理或未确认送达会单独提示。旧记录或正文不匹配时只显示本轮插话摘要。复制和分支仍以整条回答为单位。

## 快捷键

| 按键 | 作用 |
| --- | --- |
| `Enter` | 发送消息 |
| `Shift`+`Enter` | 换行 |
| `Esc` | 关闭最上层的浮层；没有浮层时停止正在运行的任务 |
| `⌘K` 或输入 `/` 后回车 | 打开命令面板 |
| `↑` `↓`、`Enter` | 在面板里移动并执行选中的操作 |
| `⌘N` / `⌘⇧N` | 在当前空间 / 默认 Hermes 中新建 |
| `⌘1`–`⌘9` | 默认身份和前八位具名分身 |
| `⌘I` | 智能体档案台 |
| `⌘B` | 固定或收起侧栏 |
| `⌘,` | 用默认编辑器打开 `config.toml` |
| `@` | 选择分身或服务端已安装的技能：`↑` `↓` 移动，`Enter` 或 `Tab` 插入 |
| 任务运行中按 `Enter` | 把输入的文字作为插话发送 |
| `Y`、`S`、`N` | 审批卡片上：允许一次、本会话允许、拒绝 |

在命令面板里输入的命令：

| 命令 | 作用 |
| --- | --- |
| `/cwd <路径>` | 把当前对话绑定到指定的工作目录 |
| `⌘M`、`/m`、`/model` | 打开算力透镜，命令可带搜索词 |
| `/e`、`/effort` | 定位当前模型。带 `min/l/m/h/xh` 或完整档位名直接改档，`default/off/reset` 恢复默认 |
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
```

`npm run tauri build` 会把发行包生成到 `src-tauri/target/release/bundle/`。本地直接构建出来的包，只有可执行文件上由链接器自动加的签名；要像发行版一样给整个应用补上签名，运行：

```sh
codesign --force --deep --sign - src-tauri/target/release/bundle/macos/Dermes.app
```

## 文档

设计和实现记录在 [`docs/`](docs)：`01` 到 `03` 对应 v0.2，`04` 到 `06` 对应 v0.3，`07` 和 `08` 对应 v0.3.1 和 v0.4，`09` 到 `11` 对应 v0.5。

[CONTRIBUTING.md](CONTRIBUTING.md) 说明了开发环境、CI 跑的检查和提交流程，[CHANGELOG.md](CHANGELOG.md) 记录每个版本的改动。这两份文档是英文的。

## 许可证

Dermes 基于 [MIT 许可证](LICENSE)发布。

## 致谢

Dermes 是 Nous Research 的 [Hermes Agent](https://github.com/NousResearch/hermes-agent) 的客户端。本项目独立维护，与 Nous Research 没有关联，也未获其背书。
