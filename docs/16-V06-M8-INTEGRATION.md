# v0.6 M8 工作区引用与协议核对

基线 `521e1191be9e9a1ea883eb434b85c60b40c54fe5`，独立分支 `Arismemo/v06-m8-m11`。设计与实施原件只将 CRLF 转为 LF。未改版本号，未运行安装、打包或真实业务请求。

## 只读协议核对

先在本机 Hermes 1.1.1 源码根目录运行文档 16 第 0 节的 Python 查找脚本。以下依据 `tui_gateway/contracts`、侧车处理函数及共享网关实际处理函数。共享连接按现有节点和分身取票，以下会话操作均带 `session_id`。同名侧车方法的能力不能直接套用到共享连接。

### M8 补全与提交

- `tui_gateway/methods_complete.py`、`gateway/session_complete_path.py`、`gateway/session_local.py`。请求字段为 `word`、`session_id`、可选 `cwd`，没有 `prefix` 或 `query`。裸 `@` 返回内置指令、分身与插件提示，因此根目录使用 `@./`，子目录使用 `@src/`。候选位于 `items[].text/display/meta`，`text` 可为 `@file:src/App.tsx`、`@folder:src/`，目录有尾斜杠与 `meta=dir`。`display` 可能仅含 basename。返回值仍需对照本地目录检查。
- 侧车有按终端后端列目录的分支。共享网关采用会话冻结的 policy.cwd，忽略请求中的 cwd，非宿主机工作区返回空。仅对显式绑定、宿主终端且目录一致的会话调用。已有会话检查 `session.info` 的 `terminal_backend` 和 `cwd`，匹配才请求网关。本机临时覆盖、无会话、方法不存在及本机 API 走 Rust。SSH Gateway 走下述远端校验。远端 HTTP（含经 SSH 转发的 HTTP）不提供文件引用。遇到权限拒绝不切换通道。
- `agent/context_references.py`、`gateway/session_context_refs.py`、`gateway/session_cli_turn.py`、`tui_gateway/prompt_turn.py`。Hermes 展开 `@file:`、`@folder:`、`@diff`、`@staged` 等，普通 `@src/App.tsx` 不会触发。原生 diff 为 `git diff`，缺失已暂存变更。普通共享会话优先展开 `api_text`，托管执行路径会看 `text`。客户端对两者中的网关指令在 @ 后插入 U+2060，包含附件、历史及文件内嵌指令，重开时还原。仅 `api_text` 附本轮引用。服务端会在该次 admission 内保留模型输入，不能视为网关无存储。HTTP 的输入附带标记块，重开先去块再构造消息，标题预览也截去尾块。后续导出应从清理过的显示记录生成。
- 引用只解析本轮用户主动发送的文字。圆桌、自动续跑、历史、附件正文、运行中插话不触发文件读取。IPC 返回的内容仅随本次发送传递，切换工作区、身份或会话会丢弃晚到结果。首发允许原槽从无远端 ID 变为已绑定的目标 ID。

### SSH Gateway 工作区

修正最初将 SSH Gateway 与远端 HTTP 一起禁用的判断。SSH 只说明客户端如何连接网关。网关会话的 `terminal_backend=local` 指网关所在机器。该字段为 ssh、docker 或缺失时，不能将网关宿主机文件当作会话工作区。

1. 仅当节点明确配置 SSH 且实际引擎为 Gateway 时，Composer 允许远端候选。启动信息只提供进程内目标标识，配置里的节点、地址或 SSH 命令变更会使旧标识失效。所有操作复用取票和 WS 转发的 `GatewaySsh` 目标解析及参数限制，SSH 命令和票据不传给前端。
2. 已有会话以当前分身连接调用 `session.info`，比对 `profile_id`、终端和 `cwd`。远端辅助程序先核对物理分身目录及显式工作目录，再检查待补全目录各级链接。正常走 `complete.path`，返回路径须在同一 SSH 主机复核后才显示。仅新建前无会话或明确返回 -32601 时使用远端限流扫描，权限拒绝不会降级。并行远端检索最多 4 个，远端扫描与本机同为 150 ms 或 5000 项。网络延迟与网关内部检索时间不在扫描计时内。
3. `prepare_ssh_workspace` 只将远端校验后的绝对目录交给 UI。Rust 提交时再与当前目标和 `session.create/resume` 的会话快照核对，原会话 ID、目录、分身或终端不符时停止。SSH 已有会话要求绑定其真实物理目录，临时指向其他目录会拒绝。新建时先将该目录传入会话创建，收到宿主终端确认后才读取正文。若此时失败，服务端可能已创建空会话，未提交提示词。
4. `gateway/session_complete_path.py` 只返回候选。`agent/context_references.py` 的 `_expand_git_reference` 执行普通 diff，`_read_file_reference` 以模型 token 预算限制读取，二者不能保证 M8 的 HEAD 范围、文件过滤和字节上限。因此通过固定的 `workspace_refs/ssh.py` 在原 SSH 目标读取，参数以 JSON 经 stdin 传递，禁用 Python 启动站点、环境导入和字节码写入。路径按目录描述符逐级打开，禁跟随链接，拒绝硬链接及非普通文件。Git 先筛索引名称和变更对象，再按安全路径生成 HEAD 补丁。Rust 再验标签和 UTF-8 大小，按本机相同规则组块及防重复展开。仅标签和跳过提示回传 UI，远端正文不经前端 IPC。
5. 远端需要 POSIX 文件系统、支持非交互命令的已配置 SSH、Python 3.7+ 和可选 Git。每次辅助调用上限 8 秒，Git 处理限 3 秒。目录支持绝对路径或远端 `~/子目录`，拒绝链接目录。无权限、命令不可用、身份无法确认或没有任何安全内容时明确报错，不改读客户端文件。仅部分引用可用时提交允许的部分并提示。未验证真实远端的 SSH 环境、时延及文件系统差异。

### M9 检查点注意事项

依据 `tui_gateway/contracts/{tools_commands,canonical}.py` 与 `gateway/session_tui_ops.py`。

- `rollback.list` 返回 `enabled, checkpoints[{hash,timestamp,message}]`，可选 `undo_hint`。列表按冻结目录查询，没有逐项文件数或可靠的轮次序号。不要把目录全部历史都归属到当前聊天。
- `rollback.diff` 传 `hash`，返回 `stat,diff,rendered?`，共享处理器只取原始 diff 前 **4000 字符**。文件清单须参考 stat，不能将截断内容当作完整预览。`rollback.session_diff` 从最早保留检查点算起，返回 `enabled,success,stat,diff,diff_lines,empty,error?`，服务端对 stat 与 diff 做帧大小限制。客户端仍需按 UTF-8 字节限制预览。
- `rollback.restore` 传 `hash`，可选 `file_path,all`，没有 confirm 字段。客户端必须预览、二次确认并检查运行态。不要默认传 `all:true`，整树默认保护手工编辑，且可能回退聊天历史。检查 `success,error,restored_to,reason,restored_files,skipped_user_edits,skipped_oversize,failed_deletes,history_removed`，恢复后重新核对会话。禁用检查点时可只有 `enabled:false`。

### M10 子代理注意事项

依据 `gateway/session_ancillary.py`、`tui_gateway/contracts/{events,common,billing_delegation_pets,profiles_vault_complete_foreign_subagents}.py` 与 `tui_gateway/tool_progress.py`。

- `subagent.list` 读 `subagents[]`，另有 `delegations,outcomes`。身份字段为 `subagent_id`，另有 `parent_id,child_session_id,delegation_id,task_index,goal,depth,model,started_at,status,tool_count,last_tool,accepting_steer`。事件包含 `subagent.spawn_requested/start/progress/tool/thinking/text/complete`，按父会话、轮次和子 ID 隔离，载荷可含 `tool_name,text,summary,duration_seconds,output_tail`。旧帧可能无 ID，不能据此开放控制。终态有 completed、failed、error、timeout、interrupted。
- `subagent.tail` 只加 `subagent_id`，无行数或游标，结果 `subagent_id,available,text,truncated` 为最近 16384 字节快照，展示时覆盖并取末 30 行。`subagent.steer` 加 `subagent_id,text`，结果 `status=queued|rejected,subagent_id,text`，排队不保证送达。`subagent.interrupt` 加 `subagent_id`，检查 `found,subagent_id`。不要调用父会话取消。

### M11 上下文与导出注意事项

依据 `gateway/session_tui_reads.py`、`agent/context_breakdown.py`、`tui_gateway/contracts/{sessions,canonical}.py` 和 `gateway/session_tui_ops.py`。

- `session.context_breakdown` 返回 `categories[{id,label,color,tokens}]`，类别有 system_prompt、tool_definitions、rules、skills、mcp、subagent_definitions、memory、conversation。分类为估计值，可能缺零值项，另有 `context_used,context_max,context_percent,estimated_total,context_estimated,context_source,model,context_files,prompt_cache?,prompt_cache_miss?`。区分分类估计与占用总数来源。沿用已验收的原生 `session.mutate` 压缩。
- `session.export` 支持 `format` 和 `redact`，默认 json 与 false，可请求 md，返回 `format,filename,content`，网关不落盘。`session.save` 是另一种写入网关所在机器的操作。

## M8 验收及边界

- AC-V6-01、03、12 的浏览器覆盖见 `tests/context_refs_browser.py` 和已有 workspace、session、skills、compute 四组脚本。包含本机 API、Gateway、远端 API、过期结果、目录连续补全、草稿切换、分身主会话绑定、单 Composer、默认顶栏、浅深主题与已有管理入口。Rust 的模拟 WS 检查真实字段、方法缺失回退、临时目录覆盖、SSH 终端拒绝、单次模型输入和断线不重发。回环 HTTP 检查具名路由与引用块。
- SSH 补验以 `tests/context_refs_browser.py` 模拟 IPC，检查 SSH Gateway 补全、目标标识、拒绝后保稿、切换后不发送、具名主会话和 SSH HTTP 隐藏。Rust `ssh_workspace_bound_host_only_from_completion_to_submit` 用模拟 SSH 在两个隔离目录间映射同一绝对路径，执行生产只读辅助程序及模拟 WS。验证 -32601 和权限拒绝的区别、非宿主终端、目录与身份偏差、SSH 失败、过期目标、新建和续聊、已暂存补丁、敏感删除与改名、目录外变更、软链、超限以及只向正确会话提交一次。浏览器与 Rust 测试分层运行，没有启动真实桌面网关。
- AC-V6-02、03 见 `workspace_refs.rs`。临时目录和独立 Git 仓库覆盖敏感路径、链接、越界、二进制、多字节限额、已暂存及未暂存、删除、跨保护边界改名和子目录。Git 先按名称和对象 ID 筛选，再按允许路径生成 HEAD 补丁。禁用外部 diff、textconv、全局配置、可选锁与钩子，发现仓库 clean/process 过滤器则拒绝。存在受保护或越界删除时可能保守跳过其他新增项。未跟踪文件不在 HEAD 补丁内。无 HEAD、超时、超限或无可用补丁给提示。
- AC-V6-04 运行 `cargo test workspace -- --nocapture`。一次实测跳过 10000 个 node_modules 文件，仅检查 3 项，用时 0.193 ms。同一批文件移至普通目录后检查 5000 项，用时 8.60 ms。150 ms 是本地迭代中的截止时间，不承诺阻塞系统调用、网关 RPC、Git 或端到端渲染耗时。输入防抖 80 ms，路径最多 8 个，合并最多 10 项。
- 路径支持字母、数字、点、下划线、连字符及目录分隔符，不支持带空格路径。每轮最多检查 32 个引用路径，目录仅提供有限列表，单文件与补丁各限 120 KiB，含标记的展开块合计限 240 KiB。文件名规则无法发现普通源码中硬编码的秘密。未验证真实账号、远端文件系统、模型、安装版、打包或持续帧率。

### 1.1.1 托管会话限制与实测

共享网关的 `gateway/session_local.py::local_session_info` 将冻结请求投影到 `info.launch_request`。`session_policy.py` 中 safe_mode 隐含 ignore_user_config，创建请求可能只带其中一个。两者任一明确为 true，或来源明确为 kanban（`session_kanban.py` 写入来源及独立上下文），均能确认使用 `session_managed_worker.py::policy_if_managed` 的独立执行路径。自定义 provider、base_url、空工具集、字段缺失均不能单独证明托管；未公开的 managed_workers 配置不做推断。此类未识别的托管路由仍可能忽略引用。

普通路径 `run_turn_runner.py` 采用 api_text。安全模式实测中，`session_context_refs.py::managed_turn_text` 只读取可见 text，模型未读到标记。现有协议没有同时保证隐藏正文、单次展开和 M8 沙箱的等效途径。不能将正文写入 text，也不能把路径交给服务端自行读取。

已有会话通过 session.info 在本机展开和 SSH 读取之前检查，session.resume 或 session.create 快照在上传图片、远端展开和 prompt.submit 前再检查。若新建后才可判定，可能已产生空会话，客户端不自动删除或改投。前端等待接收事件再追加带引用的网关轮次，拒绝时保留原槽草稿与附件。普通消息不受限制。

另建无工具的普通会话，以实际 prompt.submit 字段做直接协议实测，文件和 Git 补丁各包含独立随机标记。回复准确返回两者，可见用户历史与原始可见 text 完全一致。已核实并清除该测试会话与样本。此项未操作安装版窗口。模拟 WS 和浏览器覆盖首发、续聊、切换、本机、SSH、API 及拒绝后继续发送。
