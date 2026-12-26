# Dermes

Dermes 是 Hermes Agent 的 macOS 桌面客户端。界面上只有一个窗口和一个输入框，其余能力在用到的时候才出现。

仓库：https://github.com/Arismemo/Dermes

## 能做什么

- 对话走 Hermes API Server 的 `/v1/runs`：`Esc` 让服务端真正停掉任务，运行中可以插话，受保护操作会在回答下方滑出审批卡片。旧版节点自动回退到 `/v1/responses`
- 直接粘贴或拖入图片、代码和文本文件；输入 `@` 呼出服务端已安装的 Skills
- `/cwd <路径>` 指定当前对话的工作目录；`⌘K` 里可以只给当前对话换模型
- 侧栏把本地对话和 CLI、Telegram、Cron 等平台上的服务端会话合成一份列表，点开可以接着聊，悬停回答可以派生分支
- `⌘K` 里的定时任务面板可以查看、新建、暂停和立即触发 Cron 任务

## 配置

配置文件在 `~/.config/dermes/config.toml`，权限是 `0600`，按 `⌘,` 可以直接打开编辑：

```toml
active_profile = "local"

[[profiles]]
id = "local"
name = "Local Hermes"
base_url = "http://127.0.0.1:8642"
api_key = "<你的 API Key>"
model = "hermes-agent"
```

节点在前，密钥只留在本机。远程节点可以加一行 `ssh_tunnel = "ssh -N -L 8642:127.0.0.1:8642 user@host"`，应用会在连接前把隧道拉起来。

从 HermesLite 升级过来时，第一次启动会把 `~/.config/hermes-lite/config.toml` 原样复制到新位置，旧文件保留不动。

## 开发

需要 Rust、Node.js 22 和 Xcode Command Line Tools。

```bash
npm install
npm run tauri dev      # 开发调试
npm run tauri build    # 打包，产物在 src-tauri/target/release/bundle/
```

提交前跑一遍检查：

```bash
cd src-tauri && cargo test   # Rust 侧
npm test                     # 前端的纯逻辑
npx tsc --noEmit && npm run build
```

设计文档在 `docs/` 目录下。
