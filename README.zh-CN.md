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

定时任务面板，从命令面板打开。

<img src="assets/screenshots/cron-jobs.png" alt="定时任务面板，列出一条定时任务，带有立即运行、暂停、删除操作">

## 特性

- 一个窗口，三个阶段。Stage 0 只有一个居中的输入框。发出第一条消息后进入 Stage 1：输入框沉到底部，工具调用显示为一行滚动的状态，会话满两条后出现侧栏入口（鼠标移到窗口左边缘滑出预览，按 `⌘B` 固定）。Stage 2 把其余能力都收在用到才出现的地方：命令面板（`⌘K` 或 `/`）里是会话、节点、模型、工作目录、分支和定时任务，节点达到两个以上时顶栏才显示切换胶囊。
- 两种传输方式，自动协商。连接时 Dermes 读取 `GET /v1/capabilities`：节点支持 Runs API 就走 `POST /v1/runs`，否则回退到 `POST /v1/responses`，旧版本的 Hermes 也能继续用。
- 内联审批。Hermes 要执行受保护的操作时，审批卡片在正在生成的回答下方滑出，写明工具和命令。可以允许一次、本会话允许或拒绝，用鼠标点，或者按 `Y`、`S`、`N`。
- 运行中插话与真停止。任务运行期间输入框可以继续输入：输入的文字作为插话发送，在下一个工具边界注入。按 `Esc` 会请求服务端停止这次运行，而不只是断开本地的事件流。
- 可读的执行轨迹。思考摘要、工具调用（可以展开输入和输出）、插话记录和 token 用量放在一个三级的轨迹里：默认一行，点一下展开步骤列表，再点某一步看原始内容。
- 没有按钮的附件。粘贴截图（`⌘V`），或者把图片、文本和代码文件拖进窗口。只有带了附件时才出现缩略图和文件胶囊。图片以图片数据发送（最大 8 MB，过大会缩小），文本文件最大 200 KB，作为上下文内联在消息里。看起来像凭据的文件（`.env`、`*.pem`、`*.key`）不会被带入。
- 技能、工作目录和模型都可以按会话设置。输入 `@` 弹出服务端已安装技能的补全列表。`/cwd <路径>` 把当前对话绑定到一个工作目录，`/model` 只给当前对话换模型，两者都会在输入框下方显示一个可以一键清除的胶囊。
- 专家分身（Bot Mode）。节点上的 Hermes profile 会显示为分身，每位有自己的 `SOUL.md`、模型和记忆。节点上只有 default 一位时，界面没有任何变化。从第二位开始，侧栏顶部出现一栏紧凑的分身花名册，顶栏显示当前对话发给哪位分身。
- 永久 Bot Chat。在花名册里点一位分身，打开的是它的永久对话。这段对话绑定在服务端上标题为 "Bot Chat" 的会话上，Hermes 只对这类会话注入分身花名册和 `message_agent` 工具。在这里输入 `/new` 或 `/reset`，实际发送的是 `/compact`：压缩上下文，但不另起一段。`⌘N` 在同一位分身名下开一段普通对话。
- 分身面板。`/bots` 打开面板，可以新建、编辑和删除分身：代号、名称、一句话简介、模型和 `SOUL.md`。这些操作只在本机直连的网关上可用，因为 Dermes 要读写 `~/.hermes` 下的 profile 文件：建分身用 `hermes profile create <id> --clone-from default`，删除用 `hermes profile delete <id>`。其他节点上，面板只列出节点报出来的分身。
- `@` 分身。节点上有两位以上分身时，输入 `@` 先列出其他分身，再列技能，任何对话里都能把某位分身叫进来。
- 多专家圆桌。`/group` 选 2 到 4 位分身讨论同一个问题。它们依次发言，最多 2 轮、总共 6 次。没有要补充的分身回 `[PASS]`，不留气泡；发言里用 `@代号` 点到另一位，那位下一轮接着说。按 `Esc` 整场叫停。节点上只有一位分身时，`/group` 打开的是分身面板。
- 跨端会话。侧栏把本地对话和在别处发起的会话（CLI、Telegram、Slack、定时任务）合成一份列表，并标出每个会话的来源。点开会话会加载它的历史；把鼠标悬停在回答上点“分支”，可以从那条回答派生出新的对话。
- 定时任务。`/jobs` 打开定时任务面板，可以查看、新建、立即运行、暂停、恢复和删除任务。节点上有两位以上分身时，面板顶部多出每位分身的过滤项；在某个分身名下建的任务，存在它的任务表里。
- 多节点与 SSH 隧道。所有节点写在一个 TOML 文件里，节点可以配置成连接前先拉起 SSH 端口转发。节点达到两个以上才出现切换胶囊；只有连接出错时才出现状态胶囊。

## 工作原理

Dermes 是一个 Tauri 2 应用：React 界面由系统自带的 WebKit 渲染，后端是 Rust。界面自己不请求 Hermes，所有请求和事件流都经过 Rust 命令，API 密钥因此不会进入网页视图，也不需要配置 CORS。对话上下文以服务端为准，Dermes 只在本地保存一份对话内容的副本。

分身就是 `~/.hermes/profiles/` 下的一个 Hermes profile。发给分身的请求走同一节点上的 `/p/<分身代号>/`，沿用同一条 SSH 隧道，网关按这位分身自己的 `API_SERVER_KEY` 校验。从 Dermes 新建的分身，`.env` 里没有密钥时会补上节点的 API 密钥；profile 里没有密钥，或者密钥不一样，网关会拒绝，Dermes 把原因显示出来。网关完全没有路由这位分身时（`404`），Dermes 同样报出来，不会把消息改发给 default。本机直连的网关上，分身面板可以把 `gateway.multiplex_profiles: true` 写进 `~/.hermes/config.yaml`，重启 gateway 之后生效。

新建分身会拷贝 default 的技能目录，所以要等一会儿，占用的磁盘空间和那些技能一样大。

真停止、插话和审批依赖 Runs API。节点不支持时，`Esc` 只断开本地事件流，任务会在服务端继续运行；任务结束前输入框不可用；也没有审批。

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

### 1. 启动 Hermes API 服务

Dermes 本身不运行 Hermes Agent，它连接的是 Hermes Agent 安装里的 API 服务，默认监听 `http://127.0.0.1:8642`。按上游的 [API 服务文档](https://hermesagent.com/docs/user-guide/features/api-server)启用它并启动 gateway（`hermes gateway`），同时记下 API 密钥。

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
```

这个文件以明文保存 API 密钥。Dermes 写入时权限是 `0600`，请保持这个权限，自己编辑时也一样：

```sh
chmod 600 ~/.config/dermes/config.toml
```

窗口重新获得焦点时 Dermes 会重读这个文件，改动不用重启就生效。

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

## 快捷键

| 按键 | 作用 |
| --- | --- |
| `Enter` | 发送消息 |
| `Shift`+`Enter` | 换行 |
| `Esc` | 关闭最上层的浮层；没有浮层时停止正在运行的任务 |
| `⌘K`，或在空输入框里按 `/` | 打开命令面板 |
| `↑` `↓`、`Enter` | 在面板里移动并执行选中的操作 |
| `⌘N` | 新建对话 |
| `⌘B` | 固定或收起侧栏 |
| `⌘,` | 用默认编辑器打开 `config.toml` |
| `@` | 选择分身或服务端已安装的技能：`↑` `↓` 移动，`Enter` 或 `Tab` 插入 |
| 任务运行中按 `Enter` | 把输入的文字作为插话发送 |
| `Y`、`S`、`N` | 审批卡片上：允许一次、本会话允许、拒绝 |

在命令面板里输入的命令：

| 命令 | 作用 |
| --- | --- |
| `/cwd <路径>` | 把当前对话绑定到指定的工作目录 |
| `/model` | 只给当前对话换模型 |
| `/jobs` | 打开定时任务面板 |
| `/bots` | 打开分身面板 |
| `/group` | 选 2 到 4 位分身发起圆桌讨论 |
| `/fork` | 从当前对话的最后一条回答派生分支 |
| `/new`、`/reset` | 新建对话。在分身的永久 Bot Chat 里改为发送 `/compact` |

## 从源码构建

需要装好 Xcode Command Line Tools 的 macOS、Node.js 22 和稳定版 Rust 工具链。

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

设计和实现记录在 [`docs/`](docs)：`01` 到 `03` 对应 v0.2，`04` 到 `06` 对应 v0.3，`07` 和 `08` 对应 v0.3.1 和 v0.4。

[CONTRIBUTING.md](CONTRIBUTING.md) 说明了开发环境、CI 跑的检查和提交流程，[CHANGELOG.md](CHANGELOG.md) 记录每个版本的改动。这两份文档是英文的。

## 许可证

Dermes 基于 [MIT 许可证](LICENSE)发布。

## 致谢

Dermes 是 Nous Research 的 [Hermes Agent](https://github.com/NousResearch/hermes-agent) 的客户端。本项目独立维护，与 Nous Research 没有关联，也未获其背书。
