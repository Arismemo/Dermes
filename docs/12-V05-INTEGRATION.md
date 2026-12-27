# 文档 12 集成说明

[文档原文](12-V05-COMPUTE-LENS.md) 仅把导出的 CRLF 转为 LF，保留了 Google Docs 的代码区标记、表格断行及样例。实现沿用 09、10、11 的导航、草稿和传输层。以下说明记录与样例的差异。

## 选择与继承

- `App` 继续挂载同一个 Composer。当前草稿或会话、非默认分身、节点、当前会话或服务端运行时依次提供模型。换模型不沿用上一模型的强度。选回继承模型且没有强度差异时隐藏胶囊。只改强度时保留模型继承。
- 使用现有 `ModelOption`、`ComposerDraft` 和首发迁移逻辑。原有 `useEffort.ts` 只负责迁移旧偏好。模型目录按节点、目标分身和传输方式核对，旧请求迟到不能覆盖新目录。没有渠道时，只对唯一匹配或明确无渠道的条目采用其能力。
- `dermes_compute_mru_v1` 和 `dermes_compute_prefs_v1` 内按节点和分身分区，分区内按渠道和模型 ID 复合键区分。最近八个选择中显示仍可用的前四个。偏好仅初始化透镜的临时选择。先筛选最多 2000 条目录，再挂载最多 60 行，根面板查找最多八项。
- 斜杠指令按回车执行，单独输入 `/` 也要回车，避免提前弹窗打断输入。macOS 上 Tauri 2.13.1 的默认 Window 菜单首项使用 muda 0.22.3 的 Minimize，优先消费 ⌘M。仅在 Dermes 菜单内将 ⌘M 交给算力透镜，另留可点击的 Minimize，并保留 WebView 键盘处理。

## Hermes 1.1.1 对接

- 依据 `tui_gateway/methods_complete.py`、`hermes_cli/inventory.py` 和 `tui_gateway/contracts/config_free_tier_control.py`，在对应分身连接上请求 `model.options`，参数为 `{}`。读取根级 model、provider 和每个 providers 项的 slug、models、capabilities[id]。HTTP 优先请求 `/api/model/options`，目录为空时尝试 `/v1/models`。两侧共用能力解析，无需第二次请求档位。
- 支持显式能力、档位数组及 supported_parameters。明确否定优先。只对已宣告支持但未列档位或命中节点 `reasoning_models` 的模型补低、中、高。保留协议允许且服务端声明的附加档位和关闭能力。未知能力不发送强度。目录不可用时不根据模型名推测。
- 依据 `tui_gateway/contracts/canonical_sessions.py`，Gateway 的 `prompt.submit` 使用单轮 `model_override: {model, provider?, reasoning?}`，reasoning 为档位字符串。运行时默认无需发送虚拟入口 `hermes-agent` 作为覆盖。依据 `gateway/platforms/api_server_runs.py`、`api_server.py` 和 `api_server_request_options.py`，HTTP 的 `/v1/runs` 和 `/v1/responses` 使用顶层 model、可选 provider 和 `model_options.reasoning.effort`。沿用既有传输选择，不在提交后跨传输重发。
- 本机分身绑定写入 `config.yaml` 的 model.default、model.provider、model.reasoning_effort。强度由 Dermes 在发送时应用，不修改 agent.reasoning_effort。清空时移除这些叶子以及 `profile.yaml` 的对应旧字段。沿用仓库的普通 YAML 分行编辑器，遇到非空行内 model 映射、引用或锚点拒绝编辑。更新中省略的字段维持原值，旧版单独提交的 model 空值也保持不变。新版主动恢复默认时三个字段显式置空。

## 运行中追加

API 和 Gateway 的回执没有正文位置。提交时同步读取当轮累积文本，以 UTF-16 偏移和前缀指纹保存位置，按提交次序记录，按 ID 更新回执。正文仍存为一条消息。Markdown 全文解析后，在顶层块之间或可验证的普通段落字素边界插入展示气泡。列表、围栏、表格等顺延到块尾。旧记录和前缀失配的插话仅列入本轮摘要。

合并远端历史时按提问出现次数限定当轮，逐条消耗已知插话，保留独立远端插话和后续回答。只在已有正文为前缀时补全正文，旧快照不截短本地内容。远端只有同文插话而缺少共同 ID 时，无法确定提交来源，采用本轮内逐次匹配。

## 隔离回归

先运行 `npm test`、`npx tsc --noEmit` 和 `npm run build`，再用安装了 Playwright 和 Chrome 的 Python 环境运行 `python3 tests/compute_browser.py` 与 `python3 tests/session_browser.py`。浏览器脚本以回环地址提供 dist，模拟 Tauri IPC，使用临时浏览器上下文。可将 `DERMES_SCREENSHOTS` 指向已有目录以保存透镜、胶囊和插话截图。在 src-tauri 目录运行 `cargo check --all-targets` 和 `cargo test`，协议测试使用本机模拟服务，分身测试使用临时目录。

实机复核发现，Hermes 1.1.1 的 session.transcript 可能按 assistant、普通 user、assistant 返回已处理的追加，且省略 display_kind。此时只有本地插话文字、提交位置的前缀指纹和按段拼合的完整回复全部吻合，才将其视为同一轮。旧版已经附加的重复缓存还须逐条匹配远端序号、角色和正文。独立提问、不同回答或无可靠位置的记录不按同文删除。
