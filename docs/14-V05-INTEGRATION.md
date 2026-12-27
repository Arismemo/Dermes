# Dermes 0.5.0 统一工作区整合说明

以 [文档 14](14-V05-UNIFIED-WORKSPACE.md) 第 0–5 节为准，保留 09–11 的传输与恢复、[12 的算力与插话](12-V05-INTEGRATION.md)、[13 的技能能力](13-V05-INTEGRATION.md)。底本为 6a2f1bb，纳入 5677a4e，共同祖先 51053c9。导出仅规范 LF，末尾止于「继续串行执」。第 6 节早期搭建示例不改变已有版本和双引擎。

## 使用与协议差异

- 最终补充要求覆盖默认空间胶囊。主舞台顶栏不渲染默认身份的文字、灰点或按钮。欢迎标题、真正的节点异常、具名身份和圆桌提示保留。宽窗 152 + 220，中窗 52 + 208，单身份 224，低于 760 互斥。拖宽使用 v2 键，不导入旧布局的默认宽度。
- 只有用户选择会话、切换空间、输入新建、删除及首发受理等操作能改变落点。每节点各空间记住 null 或会话，草稿、附件和算力沿用独立槽，附件仅驻内存。具名空间首次访问落在 Bot Chat。⌘K 搜索涵盖本地和已读取目录。切换档案台身份只改变管理目标，跨身份技能不能插入后台聊天。
- 默认身份显式设置使用根 profile.yaml 的 ui_meta.dermes，保留节点 config.yaml。具名分身继续使用原绑定与移除算法。身份创建与删除、技能目录编辑仍限本机直连。安装沿用 13 官方扫描。Esc 先处理确认、编辑与创建，再关闭档案台。
- 只读校准本机 Hermes 1.1.1 的 tools/memory_tool.py、memory_tool_store.py、tui_gateway/contracts/tools_commands.py、methods_tools.py 及 dashboard ops 路由。slash.exec 需要 session_id，/memory 是写入审批。learning.detail 只有单条截取，统计也不能还原完整文件。因此远端显示不可用，不取票、不创会话、不接管、不回读本机。HTTP 同样只做提示。本机按页读取选中分身 memories 下两种白名单文件，4 MiB 上限，拒绝链接、不可读或无效文本。保存匹配 Hermes 同名 .md.lock 的排他锁，对比含存在标志的快照，0600 同目录临时文件原子改名。旧会话可能保留已冻结的记忆。
- 技能接口核对 hermes_cli/subcommands/skills.py、skills_config.py、skills_hub.py 与 tools_mcp_plugins.py。例行任务按身份访问 cron.manage，列表校验 scoped，写入前要求原身份列表可用。全局视图逐表展示，操作跟随实际来源，名称标签只用于展示。立即运行仅 HTTP。Gateway 不支持的操作不退回其他通道。

## 验收索引

以下是可复核的隔离测试范围。浏览器脚本使用模拟 IPC，Rust 以临时目录、模拟 CLI、回环 HTTP 和 WebSocket 验证。实机范围与安装证据另列交付报告。S、C、W 浏览器分别指 tests/skills_browser.py、compute_browser.py、workspace_browser.py，会话指 tests/session_browser.py。

| 项 | 验证与边界 |
| --- | --- |
| AC-01 | 会话 navigation 覆盖 +、⌘N、面板、/new，依 14 改为当前空间。⌘⇧N 和默认命令验证默认首发。 |
| AC-02 | navigation 校验具名独立 sessionId、botId、主稿、附件与创建请求次数。 |
| AC-03 | navigation 乱序刷新和换空间，check 切换慢历史，workspaceNav.test 验请求序号。 |
| AC-04 | 会话 720 和 W 的 680、759、760 窄窗互斥与 textarea 同一引用，860 阈值已替换。 |
| AC-05 | native_gateway 模拟分身票据、profile 路由，gateway_regression 核对发送，无真实业务分身投递。 |
| AC-06 | check 与 api_regression 验 401/403 后仅本地缓存、停止自动重试、手动重试。 |
| AC-07 | 会话 DESK 双引擎、确认续聊、截断及手工发送，Rust 模拟 session.resume。 |
| AC-08 | gateway_regression 验未决恢复，api_regression 验未知结果防重复。 |
| AC-09 | check 验默认与具名独立分页、失败重试、跨页隐藏，Rust 覆盖内部记录过滤。 |
| AC-10 | C 和会话覆盖尾帧退稿、重开与无标志追加拼合，保留 6a2f1bb 回归。 |
| AC-11 | 会话审批重试、组件多条记录与原生反向 RPC -32601。 |
| AC-12 | 会话取消、终态晚到、下轮隔离，Rust 核对 admission 与 API 停止。 |
| AC-13 | 会话验证 Bot Chat 压缩与失败保稿，1.1.1 使用 session.mutate compress，API 诚实降级。 |
| AC-14 | C、computeLens 和 Rust 验 provider、model、reasoning。 |
| AC-15 | Rust SSE 终态补尾，check 验活动状态清除，无记忆写入成功推断。 |
| AC-16 | Rust 路由与会话模拟切换，原请求保留原通道；未改真实节点计时，不承诺一秒。 |
| AC-C01 | computeLens 与 C 验四层继承、无覆盖无胶囊。 |
| AC-C02 | C 同名跨渠道显示与请求体。 |
| AC-C03 | C 和 computeLens 校验切模型清除不支持强度。 |
| AC-C04 | Rust 目录未知能力、显式禁止与白名单。 |
| AC-C05 | Rust 大目录，C 检索与 DOM 60 上限。 |
| AC-C06 | C 验 ⌘M、方向键、Tab、IME，原生菜单另验。 |
| AC-C07 | C 验胶囊切档与 /e 不发消息。 |
| AC-C08 | bots.rs 临时 YAML 回读、清空绑定、默认身份保留节点，C 断言空值。 |
| AC-S01 | skills.test 与 S 验 slash 精确拦截、带参透传。 |
| AC-S02 | S、Rust、skills.test 验 deep link、ClawHub 拒绝和模拟扫描失败。 |
| AC-S03 | skills/tests.rs 临时目录越界与链接拒绝。 |
| AC-S04 | S 验停用、补全消失、重启用。 |
| AC-S05 | S 和 Rust 验 Frontmatter、61 字提示、原子更新。 |
| AC-S06 | S 快速切身份，Rust 独立目录与内置同步标记。 |
| AC-S07 | S 验提炼保留附件和旧稿，无自动发送。 |
| AC-S08 | S、skills_ssh.py 与 Rust 验模拟 HTTP 只读、SSH、Gateway 热刷新与项目授权隔离。 |
| AC-W01 | W landing 验首屏、占位符、无 L1 和 224 单列。 |
| AC-W02 | W geometry 验三身份、圆桌、恒宽与一体抽屉，组件测试无重复身份或会话。 |
| AC-W03 | W、会话与 workspaceNav.test 验跨空间恢复、搜索、附件、节点与 null 稿。 |
| AC-W04 | navigation 核对默认与具名路由、圆桌另验发起和串行。 |
| AC-W05 | W 遍历 1200、960、959、840、760、759、680，检查 76 × 44 热区、返回与主题。会话另验拖宽记忆和减少动效。 |
| AC-W06 | W、S、C 验四标签、斜杠、未保存保护、创建删除和任务表归属。 |
| AC-W07 | memories.rs 临时文件权限、越界、锁、版本冲突与失败，W 验懒读、两份草稿与旧响应隔离。 |
| AC-W08 | 组件与浏览器验证一个外壳和一条身份栏。旧侧栏及管理外壳已删除，续聊确认保留在主舞台内部。 |
