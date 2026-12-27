# Dermes 0.6.0 整版隔离验收与安装版复核

M11 基线为 `93dee751510c3c7696c79b4b5a68b75b7df53a67`。沿用 M8、M9、M10 集成说明中的权限、路径与生命周期限制。协议核对只读本机 Hermes Agent 源码标签 v1.1.1，执行文档 16 第 0 节的检索，未连接运行中的 Hermes。

## 上下文

在输入框中用 `/ctx` 或 `/context`，展开回答轨迹点击 Token 行，或在 ⌘K 搜索上下文、context。即使从旧回答打开，显示的也是当前会话的快照。流中只允许查看。圆桌没有单一远端上下文。无会话或数据不足时显示未知或暂无分类。

共享网关通过当前节点与分身绑定的 `/api/ws` 连接执行。对照 `tui_gateway/contracts/{sessions,tools_commands,canonical}.py` 与 `gateway/session_{controls,tui_ops,tui_reads,commands,discovery}.py`。侧车的私有会话表、`session.compress` 和错误码不适用于共享连接。M8 到 M10 的方法族、事件和字段见各自集成说明。

- `session.context_breakdown` 仅传 `session_id`。按 `agent/context_breakdown.py` 的八类把 system_prompt 与 rules 合并，把 tool_definitions、mcp、subagent_definitions 合并，memory、skills、conversation 分列。conversation 已含工具结果。网关略去为零的可选项，构建前可返回空表。拒绝重复或未知项、缺少 conversation、分类合计与 estimated_total 不符等数据。分类比例按分类合计计算。context_used 与 context_max 单列，仅当 context_estimated 为假且 context_source 为 provider_usage 时标作服务商用量。文件清单、缓存诊断和模型路由不传入前端。
- 仅遇 -32601 才查询同会话 `commands.catalog`。依据 `tui_gateway/command_discovery.py`，canon 必须把 /context 映射到自身，commands 中对应的 slash_exec 必须为 true。`gateway/session_commands.py` 将其列为只读。只发 `slash.exec({session_id,command:"/context"})`，从 output 读取稳定图符、千分位数值，忽略空闲容量，不执行 send 等指令。缺表、解析失败或无权限只显示本地估算或无数据。API 不发这些 RPC。估算按可见文本约四个 UTF-16 单元一个 Token，最近一轮输入量单列，不推算不可见的人设或记忆。
- 卡片复用 /compact。核对 `gateway/session_mutations.py`、`gateway/session_mutation_compress.py`、`persistence/sqlite/authority/_mutation_publish.py`。压缩与本机提交和恢复互斥。写前校验原节点配置、分身、authority_epoch、逻辑会话、空闲及未决状态。按 session.resume 结果传 expected_revision 和 expected_generation，`session.mutate` 用 operation=compress、空 payload 和唯一 request_id。noop 表示无须压缩。成功提交要求修订和代次前进且 target_session_id 有效。物理历史段可轮换，仍按原逻辑会话刷新历史与构成。断线、超时或错误回执可能发生在服务端提交后，请核对原会话。没有自动重试、改投或把命令发给模型。

## 归档

两种引擎均用 /export、⌘⇧E 或 ⌘K 导出当前可见快照。流中会注明尚未完成。使用会话标题、时间、节点显示名、分身、正文、主轮追加与引用标识。追加按已验证锚点插入，位置未知的列在本轮末尾。思考、工具名称与状态、子代理序号与目标状态、用量折叠在 details 内。含 HTML 或围栏的片段用更长的围栏保护。轨迹是否可用取决于当前显示记录。

`gateway/session_tui_ops.py` 的 session.export 接受 format、redact，默认 JSON 且不脱敏，返回 format、filename、content。客户端不用它或 session.save。附件只记数量。排除引用展开、工具参数与结果、回滚留痕、审批、原始错误、子代理日志与控制文字。客户端过滤常见敏感模式，Rust 另过滤当前配置中的节点和分身密钥。正文中任意业务秘密、模型复述或已变形的凭据仍可能存在，分享前请复核。

仅写本机 ~/Downloads。净化标题、追加本地日期，重名加 -(2) 等后缀。固定目录描述符，拒绝链接目录，独占创建 0600 文件并同步。Finder 操作限最近一次成功导出的文件，复核设备及 inode。测试仅使用临时目录和模拟 IPC。

## 验收映射

| AC-V6 | 隔离证据 |
| --- | --- |
| 01 | components.test.mjs、workspace_browser.py 检查首屏、顶栏、侧栏与输入框。compute、skills、session 脚本回归原入口。 |
| 02 | workspace_refs.rs 临时文件、越界、密钥、软硬链接与字节预算。 |
| 03 | contextRefs.test.mjs、context_refs_browser.py、模拟 SSH 与本地 Git 的 HEAD 补丁和连续目录补全。 |
| 04 | scan_budget_and_ignored_tree 构造一万文件，断言跳过依赖目录且低于 150 ms，普通目录至多检查 5000 项。 |
| 05 | rollback.test.mjs 与 Rust rollback 测试验证多文件计数、UTF-8 和 200 KiB 上限。 |
| 06 | checkpoints.rs 与 rollback_browser.py 串联验证预览、两次确认、Esc、流中互斥及失效许可。 |
| 07 | flow/subagents.rs 三子代理乱序事件与名单，subagents_browser.py 核对两运行一完成。 |
| 08 | subagents.test.mjs 与 subagents_browser.py 跟踪展开、收起、失焦、切换、终态与在途读取。 |
| 09 | three_children_only_second_controlled_sibling_and_parent_finish 校验仅第二名收到控制，父轮和第三名结束。 |
| 10 | flow/context.rs 模拟读取、一次压缩、刷新、8 批各 32 路逆序回执、拒绝、代次及断线。context_browser.py 覆盖入口、双主题、草稿、附件与迟到读取。 |
| 11 | exportMarkdown.test.mjs 覆盖追加、隐私及围栏。archive.rs 验证同名序号、链接、权限和 32 个并发创建。context_browser.py 模拟保存和 Finder。 |
| 12 | context_refs、rollback、subagents、context 浏览器脚本覆盖本机和远端 HTTP。skills_ssh.py 与 Rust ssh 测试使用模拟主机。 |

复现时将 HOME、HERMES_HOME、XDG_CONFIG_HOME 指向隔离目录。TMPDIR 使用工作树内新建的私有临时目录，路径不含 target 或 fixture。单独提供 Cargo 依赖缓存、Chrome、Playwright 和 PyYAML。依次运行 cargo check --all-targets、cargo test、npm test、npx tsc --noEmit、npm run build、tests 下全部浏览器脚本、skills_ssh.py、模拟网关与差异检查。DERMES_SCREENSHOTS 指向独立目录。按仓库发布工作流传入临时 ad-hoc 签名参数生成本地 app 与 dmg。

安装版另行核对版本、签名提示、真实节点和分身切换、授权续聊、压缩前后代次、下载授权及 Finder。真实收发与回滚只在另行授权的测试会话和可丢弃工作区进行。隔离测试不证明真实网络、模型、远端主机、持续帧率或安装后权限。

### 安装版联调补充

Hermes 1.1.1 共享网关的 `message.complete.usage` 可直接给出 `input/output/total`，零工具会话未必另发 `session.usage`。这是会话累计计数，轨迹和 Markdown 均标注范围。若同轮先收到单独的用量帧，则仅在完成帧缺少有效计数时采用它。累计值不充当本地估算中的最近输入或当前上下文占用。API 继续使用原有的逐轮用量。
