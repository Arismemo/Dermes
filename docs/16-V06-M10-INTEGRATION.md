# Dermes v0.6 M10 子代理观测与单独控制

基线 `Arismemo/v06-m8-m11` 的 `6acfd850a0f85030b0da2b81338a8c1a93ef8fcc`。沿用版本号 0.5.0。本阶段只读查阅本机 Hermes v1.1.1 源码，测试使用临时目录、模拟 CLI、回环 WS 和合成 IPC。

## 操作

回答出现委派后，展开执行轨迹即可查看各子代理的目标、工具和状态。编号按该回答观察到的先后顺序固定，重名也分行。再次点一行可查看目标、模型、完成摘要和时长。当前轮次已确认的运行中子代理还可查看最近输出。一次展开一名。

在行内输入文字，点击「插话」。按回车、Esc、审批快捷键或输入法选词不会发送指令或取消主回答。子代理文字不会触发工作区引用。点击该行「中止」只请求中止这一名，网关可能连带停止其下属任务。收到请求回执后仍需等待实际终态。主输入框、主轮插话和停止逻辑独立。

收起面板、滚出可见区域、切换分身或会话、窗口失焦或页面隐藏时停表。重新查看时读新快照。父轮完成、取消、报错或断线后停止跟踪，即使后台子代理仍在工作。看不到终态的条目标明已停止跟踪。离开或关闭客户端不会替用户取消子代理。

## 只读协议校准

按文档 16 第 0 节检索 `tui_gateway`。对照 `contracts/{common,events,profiles_vault_complete_foreign_subagents,billing_delegation_pets}.py`、`tool_progress.py` 与 `agent/subagents/{progress,registry,spawn,child_run,batch,live_log}.py`。共享连接实际走 `gateway/session_ancillary.py`、`local_viewer_events.py` 和 `run_turn_progress.py`。侧车 `tui_gateway/methods_subagents.py` 的私有 transport / owner 关系不能代替共享 authority 的会话和路由校验。

| 共享方法 | 入参和回执 |
| --- | --- |
| `subagent.list` | `session_id`。读 `subagents[]` 中的 `subagent_id, delegation_id, task_index, child_session_id, parent_id, depth, goal, model, status, tool_count, last_tool, accepting_steer`。可选 `delegations` 与 `outcomes` 属于会话历史，只按已知委派和任务序号匹配终态。 |
| `subagent.tail` | `session_id, subagent_id`。回执 `subagent_id, available, text, truncated`。没有行数、游标或增量字段。服务端取文件末尾 16384 字节并忽略残缺 UTF-8。缺文件时可为 `available=false`。 |
| `subagent.steer` | `session_id, subagent_id, text`。校验子 ID、`status=queued` 以及回显文字。排队不保证送达。`rejected` 保留输入。完成摘要可能含 `[steer did not land…]`，或委派结果的任务项含 `missed_steer`。短摘要可能截断，失败时该字段也可能晚于完成事件，只在有证据时标记未送达。 |
| `subagent.interrupt` | `session_id, subagent_id`。核对回显 ID 和 `found`。`false` 表示网关未确认找到可中止的子代理。不能据此宣告已停止。 |

- `subagent.spawn_requested` 表示排队，`start`、`tool`、`progress`、`thinking` 更新同一名子代理。`tool_name` 是工具名，`progress.text` 只是批量展示文字。共享父流通常丢弃 `subagent.text`，客户端也不把子回复或思考拼入父回答。`complete` 读取 `status, summary, duration_seconds`，包括 completed、failed、error、timeout、interrupted 和启动前取消。缺失终态值时仅标记已结束。
- 既有订阅在提交前建立，按逻辑父会话、admission 和执行代次筛帧。后台委派在父轮结束后可继续产生无执行标识的事件，这些帧不能借用新轮次。名单可能包括压缩前的会话或先前后台任务。只接受本轮观察到的 ID 或同一 `delegation_id` 的行。仅有名单、缺 ID、未核实运行状态时仅供查看。旧帧可按委派与序号补齐，若两者均缺失无法可靠拆分，绝不按同名目标推断控制地址。
- Rust 在已有的单轮连接上合并生命周期和名单。委派工具边界、子任务出现或启动时触发名单查询，40 ms 内的并发启动合并，同一时刻只保留一个自动查询。无委派时没有观察定时器或请求。名单不能把已结束的任务改回运行中，旧的工具计数不能覆盖新工具。状态变化通过 `StreamEvent::SubagentUpdated` 更新当前回答。
- 控制命令须带本地 request、原 admission、节点、分身、逻辑父会话和真实子 ID。Rust 从活动轮次取回原连接，复查当前配置、订阅和本轮记录，写前重查名单、目标身份和状态，插话还要求 `accepting_steer=true`。名单查询后再核对活动句柄。服务端以 `session:read` / `session:control` 分权，控制动作还要通过当前路由和常驻父代理归属检查。名单可读不代表可写。托管 worker 可拒绝该投影。最终检查和网关写操作之间仍有竞态，协议没有原子代次条件写。无权限、方法缺失、断线或错配均不改用 HTTP、其他分身、侧车、`session.steer` 或 `prompt.cancel`，不会自动重发。
- 只有展开且可见、聚焦的运行中详情会读日志。首次立即读取，回执后间隔 1500 ms 再读。切回同一目标先等旧读结束，丢弃旧结果。按快照覆盖，截断时保守丢弃可能不完整的首行，最多保留末 30 行。无日志时额外检查名单，确认仍在运行才继续。出错暂停。日志只存在当前详情，输入和排队文字仅驻留当前窗口的对应消息，方便找回。日志、思考预览、工具尾部、微控文字均不写入客户端历史或续聊种子。Hermes 可另行保存服务端执行记录。过滤已知配置密钥、敏感模式、日志 user / think 行和委派私有字段，无法保证识别任意业务正文中的秘密。
- HTTP Runs 的 `tool.started/completed` 主要给出 `tool, tool_call_id, preview`，结果预览上限 500 字符，也可为空。Responses 根据实际 function call 和 output 展示。即使 HTTP 收到部分生命周期通知也不构造可控树。

## 隔离回归与后续

- AC-V6-07、09 见 `src-tauri/src/native_gateway/tests/flow/subagents.rs`。用同一轮模拟三名子代理、重名、早到通知、旧工具、乱序名单、未知 ID、跨目标、迟到、拒绝、认领失败及断线。精确检查 #2 的两个写请求，#3 和父回答随后正常结束。另有 16 KiB 快照脱敏、关闭父轮时仍在进行的操作、旧版无 ID、名单补行与委派未送达测试。
- AC-V6-08 见 `src/lib/subagents.test.mjs` 和 `tests/subagents_browser.py`。生产前端的隔离浏览器测试记录 1500 ms 定时器数和所有子操作。覆盖收起、滚动、失焦、隐藏、卸载、切换、迟到、断线、父子结束、输入法、草稿和浅深主题。可在构建后用 `DERMES_SCREENSHOTS="$(mktemp -d)" python3 -B tests/subagents_browser.py` 生成脱敏截图。
- AC-V6-01、12 另见组件测试、Rust `api_delegates_only_project_observed_tools_and_filter_private_output` 和浏览器的本机与远端 API 场景。配合 workspace、session、compute、skills、context_refs、rollback 脚本回归。模拟 WS 与浏览器按 IPC 契约分层验证，未验证真实 Hermes、远程主机或安装版。
- M11 仅从可见回答和脱敏轨迹选择需要归档的字段。子代理只取展示编号、目标和已知状态，父轮已结束时不要把最后一次观察到的运行状态写成仍在运行。不要读取实时日志、微控草稿或排队副本，也不要把回滚留痕、挂载审批和引用展开块混入模型历史。本阶段未实现上下文透视和导出，未打包、安装或发布。
