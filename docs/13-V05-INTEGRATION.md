# 技能库接入说明

[文档 13](13-V05-SKILLS-MANAGEMENT.md) 保留导出的原文，只将 CRLF 归一为 LF。以 09–12 的单 Composer、会话草稿、双传输与算力透镜为基线，沿用项目版本。M0 只读查看本机 Hermes 源文件，Git 标签为 v1.1.1。未运行示例、连接真实服务或读取用户分身数据。

## 协议校准与样例差异

- `hermes_cli/subcommands/skills.py`、`skills_hub.py` 与 `main.py` 定义实际子命令和粘性分身。始终显式指定 `-p`，包括 default。点击确认才运行 `skills install <id> --yes`。`--yes` 仅替代交互确认，不传强制选项。限制为完整来源和无凭据、无查询串的 HTTPS 链接。只解析安装链接的 identifier，一次解码，前后端拒绝 ClawHub。失败显示去除敏感行的扫描输出，超时不自动重试。
- `tui_gateway/contracts/tools_mcp_plugins.py` 与 `methods_tools.py` 的 `skills.manage` 使用 profile 与 action。list 返回按分类分组的已启用名称，可能有缓存。install 使用 query，但失败仅返回末尾日志。为保留扫描详情，本机与 SSH 都用官方 CLI 安装。启停没有对应 RPC，`skills config` 只提供交互。依据 `agent/skill_utils.py` 与 `hermes_cli/skills_config.py` 仅修改全局 disabled，保留 platform_disabled，按 tui 或 api_server 叠加，保护 hermes-agent。平台单独禁用项须在官方配置中调整。配置形态无法安全替换时保留原文。
- 每次成功写入在同一连接调用一次 `skills.reload`，传 profile，有当前会话时同时传 session_id。未实现的方法按规范忽略，其他失败或等待超过 900 ms 时明确提示写入已完成、刷新未确认。随后重读管理与补全目录，网络和远端进程用时无法保证。纯 HTTP 按分身请求 `GET /v1/skills`，沿用 /p 路由，远端无写能力。SSH Gateway 的固定程序仅接收标准输入 JSON，使用远端 Python 3 和 PyYAML 核实禁用项及受限更新。缺少配置读取能力时展示网关可见项并提示限制。
- `tools/skills_sync.py` 定义按名称记录的 .bundled_manifest，兼容 name:hash 与旧版名称行。必需与内置优先。Hub 依据 `tools/skills_hub.py` 的 .hub/lock.json 核实安装路径与来源，经 CLI uninstall 同步锁。其他技能只有 Dermes 创建且分身独立记录 .dermes-created 中的路径、设备、目录编号和创建时间均匹配才允许删除。无证明、共享或内置技能不提供删除。拒收使用 opt-out，保留已有和必需技能，恢复使用 opt-in --sync。没有 CLI 时只改标记并提示同步限制。
- `agent/skill_utils.py` 按最近 Git 根和 project_discovery 探测两个项目技能目录。未授权只数文件，不把项目内容直接加入补全。授权前后复核根目录。鉴于 `hermes_cli/main_agent_cmds.py` 的 trust 会经 save_config 规范化整份 YAML，先用隔离的同名分身执行官方 trust，再核验结果并仅原子更新目标配置的 trusted_project_dirs。运行态以服务端扫描结果为准，Gateway 按会话查询 commands.catalog。新草稿未产生会话或服务端工作目录尚未切换时，等待该项目在服务端可见。
- 作用域与传输方式在每个命令重新核实。外部技能只用服务端返回的元数据，不打开共享目录。文件编辑需提交读取时的原文，拒绝覆盖并发更新。仅在当前聊天分身允许插入，避免把别的分身技能或提炼任务送入当前对话。按文档 2.4 兼容单独的 /skills manage。

## 隔离验证

运行 npm test、npx tsc --noEmit、npm run build，再在 src-tauri 运行 cargo check --all-targets 与 cargo test。浏览器脚本 tests/skills_browser.py、tests/compute_browser.py、tests/session_browser.py 需要 Python Playwright 和 Chrome，使用回环静态服务与模拟 IPC。`DERMES_SCREENSHOTS` 可指向已有截图目录。tests/skills_ssh.py 在带 PyYAML 的 Python 环境运行固定 SSH 脚本，使用临时 HOME，不建立真实 SSH。测试不影响现有安装。
