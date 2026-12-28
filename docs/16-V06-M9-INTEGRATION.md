# Dermes v0.6 M9 检查点预览与安全回滚

基线 `8f4d4ce60ec357491fea46cf9c1ef87f324837ef`。本阶段保留 0.5.0 版本号和 M8 双引擎、单输入框、分身与工作区策略。

## 操作与范围

在已挂载的可写 Gateway 会话中输入 `/rollback`。命令不会作为聊天或插话提交，参数也不能绕过确认。仅当本会话有权列出工作区检查点且列表非空时，⌘K 才显示入口。已完成且有文件操作类工具记录的回答在悬停区另有「↺ 回滚变更」。工具名称只能提示可能发生过文件操作。纯聊天、无工具记录的远端回答、圆桌、只读和纯 API 会话均无此悬停入口。

核对节点、分身、会话和目录，再从时间线选择检查点。默认预览目录中最新的一项。目录可由多个会话共享，不能据此推断回答与快照的对应关系。右侧展示从快照到当前磁盘的差异，恢复方向相反。文件名可切换补丁。总览只读，从目录最早保留的检查点算起，受其他会话和快照清理影响。

仅在差异已加载且完整时点击「恢复到此检查点」，核对整树覆盖或删除文件以及聊天历史风险，再点击琥珀色「确认覆盖磁盘并恢复」。Esc 可撤回确认。确认后请求一旦发出便不能撤销。默认尝试保护手改，缺少写入记录时上游可能回退到整树恢复。即使所有手改都跳过，也可能移除本会话最近一次提问及之后的聊天历史。恢复前请自行保留重要改动。

## 只读协议校准

在本机 `~/.hermes/hermes-agent` 以文档 16 第 0 节脚本查找契约。源码标签 `v1.1.1`。对照 `tui_gateway/contracts/{tools_commands,canonical,canonical_sessions}.py`，以 `gateway/session_controls.py`、`gateway/session_local.py`、`gateway/session_tui_ops.py` 和 `agent/checkpoints/manager.py` 为实际依据。共享连接由所属节点和分身的 attach 票据建立，使用 `/api/ws`。侧车 `tui_gateway/methods_tools.py` 的私有会话表和错误码不适用于此连接。

| 方法 | 共享网关约定 |
| --- | --- |
| `rollback.list` | `session_id`。返回 `enabled, checkpoints[{hash,timestamp,message}]`，最新在前。完整 Git hash 和 ISO 时间来自目录级日志，忽略可选 `undo_hint`。 |
| `rollback.diff` | `session_id, hash`。读取 `stat,diff`，忽略 ANSI `rendered`。共享处理器只返回前 4000 个 Unicode 字符，也可能把管理器失败投影成两个空串。达到边界、无有效补丁、stat 文件数不符时不发放恢复许可。 |
| `rollback.session_diff` | `session_id`。检查 `enabled,success,error`，读取 `stat,diff,diff_lines`。可返回 `empty`。服务端有 4 MiB JSON 帧预算，原始行数可用于识别截断。 |
| `rollback.restore` | 仅发 `session_id, hash`。没有确认参数，不传 `all` 和 `file_path`。核对 `success,error,restored_to`（管理器取前 8 位）、`directory,restored_files,skipped_user_edits,skipped_oversize,failed_deletes,history_removed`。不展示自由文本调试信息或原始文件列表。 |

前三项由网关校验 `session:read`，恢复另需 `session:control`。握手没有逐方法或当前用户控制权声明。读成功不代表可写。若权限、路由、节点或方法不可用，原地报错，不换分身、不走 HTTP 或侧车、不执行本地 Git。

## 安全边界

- Rust 以连接为单位保存审查状态。用 `session.resume(omit_messages=true)` 校验逻辑会话、profile、authority epoch、宿主终端和冻结的绝对 cwd。只接受清单中的完整 hash。显式 /cwd 与冻结目录字符串不一致时只允许查看，别名、波浪号和符号链接可能触发保守拒绝。SSH 目录仍在网关主机侧处理。
- 前后端均校验生成态。客户端以请求序号丢弃迟到结果，切换目标重新加载，失焦撤回确认，断线由 IPC 通道通知。关闭时只清理对应的本地审查状态。Rust 消费一次性许可，持有与提交、停止和压缩互斥的写锁，检查活跃流、running、未决请求、revision 和 execution_generation，重读清单、stat、diff、会话及节点配置。总览、过期连接、权限变化和失败的预览不能提交恢复。上游不提供原子「比较差异后再恢复」接口，最后一次检查到落盘之间仍可能有其他客户端或外部进程改动。
- 两种预览经 Rust 限制为合计 200 KiB UTF-8，前端再次限制补丁。分文件按每组 80 个和每页 300 行渲染。截断时显示警告及可用 stat，计数仅含可见补丁。二进制仅显示 Git 元数据。原始差异不写入聊天、本地缓存或日志。
- 返回成功且存在跳过或删除失败时显示部分恢复。无写入账本时可能没有逐文件报告。显式失败与无效回执分别报告。断线、超时或历史回退阶段的异常可能发生在磁盘已变更之后，须人工核对，绝不重发恢复。可能回退历史时先清空相应的旧消息缓存和续聊指针，再获取网关历史，连永久 Bot Chat 也不拼接旧尾部。刷新失败可重读，草稿与未发送附件保留。灰字留痕独立存储于 `dermes_rollback_audit_v1`，按节点、分身和会话隔离，保留最近 200 条，存储不足时仅本窗口有效。后续导出和模型上下文不得把它当作消息。

## 隔离验收

- AC-V6-05 见 `src/lib/rollback.test.mjs`、Rust `native_gateway::rollback::tests`。涵盖多文件、行首伪头、传统双文件头、改名、路径转义、二进制、空补丁、UTF-8 边界和超大单行。
- AC-V6-06 见 `src-tauri/src/native_gateway/tests/checkpoints.rs`。临时目录的模拟 CLI 与回环 WS 校验真实参数、单次写、拒绝、断线、并发、会话代次、跨分身和节点、失效预览、目录及清单变化。无真实磁盘回滚。
- AC-V6-01、06、12 的 M9 部分见 `tests/rollback_browser.py` 和 `src/lib/components.test.mjs`。生产前端使用合成 IPC，包含两步确认、Esc、过期响应、断线、撤权、流中预览、短历史、刷新失败、留痕、附件和两类 API。与 context_refs、workspace、session、compute、skills 浏览器脚本一并回归。运行 `npm run build` 后以 `DERMES_SCREENSHOTS="$(mktemp -d)" python3 -B tests/rollback_browser.py` 可生成浅深主题、截断与审计截图。
- 仅验证模拟环境。M10 子代理沿用对应父会话的独立授权和连接，单控不能调用父流取消。版本、生产打包、安装及真实环境验证留至 M11。
