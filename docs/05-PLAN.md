# **HermesLite 05：v0.2.1 纠错修复与 v0.3 核心功能任务规划文档**

**给执行模型（GLM-5.4）的强制执行纪律**：

1. 本规划在现有仓库（`Arismemo/Dermes` v0.2）代码基础上增量演进，**严禁推倒重写整个工程**，保留现有的全部单元测试并持续扩充。  
2. 必须严格按 **Milestone 1 → Milestone 7** 顺序串行推进！**先在 Milestone 1 把现存 9 个 Bug 100% 清零并通过测试，再开始 Milestone 2 的 v0.3 功能开发**。  
3. 每个 Milestone 结束时，必须执行对应的 **验收门禁（Gate Check）** 命令，确认 **0 Error、0 Failed Test** 后方可进入下一阶段。

# **Milestone 1：`v0.2.1` 现存九大缺陷清零与回归测试加固**

* **任务 1.1（修复 `config.rs` \- BUG-08）**：将 `normalize_base_url` 改为循环剥离末尾 `/` 与末尾 `/v1`，补充 `"http://127.0.0.1:8642//v1/"` 与多代理前缀 `"http://127.0.0.1:8642/p/coder/v1/"` 的单元测试。  
* **任务 1.2（修复 `tunnel.rs` \- BUG-05b）**：编写带单双引号感知与 `~/` 家目录展开的 `parse_ssh_tokens` 函数替掉裸 `split_whitespace`；在 `spawn_ssh` 中为子进程 `PATH` 前置追加 `/opt/homebrew/bin:/usr/local/bin`，补充引号路径与 `~/` 展开单测。  
* **任务 1.3（修复 `hermes.rs` \- BUG-02）**：  
  * 升级 `collect_text`：支持数组元素中的 `summary_text`，并对任意非空 JSON `Object` / `Array` / `Number` / `Bool` 调用 `serde_json::to_string_pretty` 兜底。  
  * 修复 `function_call` 的 `arguments` 提取（支持非字符串 JSON 对象 `.to_string()`）。  
  * 修复 `function_call_output`：仅在 `is_done`（或 `output` 非 Null）时发出 `ToolCallFinished`，并补齐 `item["call_id"] -> call_ids_by_item[item["id"]] -> resolve_call_id` 三级回退链；新增对应单元测试。  
* **任务 1.4（修复 `lib.rs` \- BUG-04 / BUG-05a / BUG-06 / BUG-09a）**：  
  * `active_profile()` 改为每次调用 `config::load_or_init_config()` 从磁盘热读最新配置并刷新内存锁。  
  * `send_message` 将 `ensure_tunnel` 移入 `tokio::spawn` 内部，spawn 后第一时间登记 `active_streams`，确保 4.5s 隧道握手期按 `Esc` 立即生效。  
  * `RunEvent::Exit` 先遍历 `active_streams` 全部 `abort()`，再执行 `tunnel.stop().await`。  
  * 新增 `open_external_url(url: String)` Command（校验 `http://` 或 `https://` 后调用系统 `open`）。  
* **任务 1.5（修复前端 \- BUG-01 / BUG-03 / BUG-06 / BUG-07）**：  
  * `App.tsx`：启动清洗残留 `streaming`/`running` 状态；`started` 事件不再提前覆盖 `thread.lastResponseId`（仅 `completed` 时提交）；`handleCancelStream` 增加 `cancelledReqIdRef` 与 `cancelAnimationFrame`；`localStorage` 改为流结束后写入 \+ 400ms 防抖；增加 `window` `focus` 自动重刷健康状态。  
  * `MarkdownRenderer.tsx`：拦截 `<a>` 点击并调用 `invoke("open_external_url", { url })`。  
  * `CommandPalette.tsx`：搜索词非空时先过滤全量 `threads` 再切片。  
* **验收门禁（Gate 1）**：  
  * `cd src-tauri && cargo test` 全部单元测试 100% 通过。  
  * 项目根目录 `npm run build` 0 Error。

# **Milestone 2：Rust 能力自动探测与 `/v1/runs` 双模控制面引擎**

* **任务 2.1（扩展 `hermes.rs` 能力探测）**：  
  * 新增 `NodeCapabilities` 结构体与 `probe_capabilities(client, profile)`：请求 `GET /v1/capabilities`（4s 超时，404 时平滑降级 `supports_runs: false`），将其合并进 `ConnectionStatus` 返回给前端。  
* **任务 2.2（实现 `/v1/runs` 流式执行、审批、插话与真停止）**：  
  * 在 `StreamEvent` 中新增变体：`RunCreated { run_id, session_id }`、`ApprovalRequested { run_id, approval_id, tool_name, command_preview, raw_detail }`、`ApprovalResolved { approval_id, choice }`、`UsageUpdated { input_tokens, output_tokens, total_tokens }`、`Incomplete { response_id, run_id, reason }`。  
  * 实现 `stream_hermes_run`：`POST /v1/runs`（带 `X-Hermes-Session-Key` 与 `Idempotency-Key`）拿到 `run_id` 后，立即推 `RunCreated` 并连接 `GET /v1/runs/{run_id}/events` 解析全量事件；当节点不支持 Runs 时自动调用原有的 `stream_hermes_response`（支持结构化图片数组与工作目录 `instructions`）。  
  * 实现 `stop_active_run(client, profile, run_id)`（`POST /v1/runs/{run_id}/stop`）、`steer_active_run(client, profile, run_id, text)`（`POST /v1/runs/{run_id}/steer`，404 时兼容尝试 `/messages`）、`submit_run_approval(client, profile, run_id, approval_id, choice)`（`POST /v1/runs/{run_id}/approval`，同时传 `choice` 与 `decision`）。  
* **任务 2.3（升级 `lib.rs` 活跃流跟踪表）**：  
  * 将 `active_streams` 的值从裸 `AbortHandle` 升级为 `ActiveStreamEntry { abort_handle, run_id: Arc<Mutex<Option<String>>>, profile: ProfileConfig }`。  
  * `cancel_stream` 若发现存在 `run_id`，先并发触发 `stop_active_run` 真正停止远端 Agent，再 `abort_handle.abort()`。  
  * 注册新 Commands：`steer_stream`、`respond_approval`。  
* **验收门禁（Gate 2）**：  
  * 为 `/v1/runs` 的创建、SSE 工具流、`approval.request` 审批往返、`steer` 与 `stop` 编写本地 Mock Server 单测。  
  * `cd src-tauri && cargo test` 全绿通过。

# **Milestone 3：Rust 服务端会话、Cron 定时任务、Skills 与模型管理模块**

* **任务 3.1（新建 `src-tauri/src/management.rs`）**：  
  * **服务端会话 REST**：封装 `list_remote_sessions` (`GET /api/sessions?limit=30`)、`get_remote_session_messages` (`GET /api/sessions/{id}/messages`)、`delete_remote_session` (`DELETE /api/sessions/{id}`)、`fork_remote_session` (`POST /api/sessions/{id}/fork`)。  
  * **Cron 定时任务 REST**：封装 `list_jobs` (`GET /api/jobs`)、`create_job` (`POST /api/jobs`)、`toggle_job_pause` (`POST /api/jobs/{id}/pause` 或 `/resume`)、`trigger_job_now` (`POST /api/jobs/{id}/run`)、`delete_job` (`DELETE /api/jobs/{id}`)。  
  * **技能与模型目录 REST**：封装 `list_skills_and_toolsets` (`GET /v1/skills` \+ `GET /v1/toolsets`)、`list_model_options` (`GET /api/model/options`，404 时回退 `GET /v1/models`)。  
  * **铁律保障**：以上所有接口若遇到 `404` 或未启用，统一返回空集合或友好提示，严禁 panic 或影响健康状态灯。  
* **任务 3.2（在 `lib.rs` 注册管理类 Commands）**：  
  * 注册 `fetch_workspace_catalog`（一次性并行拉取 skills \+ models \+ remote sessions 摘要）、`load_remote_session`、`fork_session`、`delete_session_remote`、`fetch_jobs`、`create_cron_job`、`control_cron_job`。  
* **验收门禁（Gate 3）**：  
  * 在 `management.rs` 编写 JSON 反序列化兼容测试（兼容字段缺失与不同返回包裹格式 `{"data": [...]}` vs `[...]`）。  
  * `cd src-tauri && cargo test` 0 Error、0 Warning。

# **Milestone 4：前端内联审批、运行中插话（Steer）、Token 轨迹与步数续跑**

* **任务 4.1**：按《06-详细实施文档》完整更新 `src/types.ts`。  
* **任务 4.2**：新建 `src/components/ApprovalBanner.tsx`——当消息存在 `pendingApproval` 时滑出琥珀色内联审批卡片，展示工具名与待执行命令预览，支持点击或键盘 `Y`（允许一次）、`S`（本会话允许）、`A`（始终允许）、`N`（拒绝）。  
* **任务 4.3**：升级 `src/components/ExecutionTrace.tsx` 与 `src/components/MessageItem.tsx`：  
  * L2 展开清单末尾增加极淡 Token 消耗统计（`input / output tokens`）与已完成审批记录。  
  * `MessageItem.tsx` 悬停操作栏新增 **分支（Fork）** 按钮；当 `message.status === "incomplete"` 时渲染 **已达单轮步数上限 · 点击继续执行** 续跑胶囊。  
* **验收门禁（Gate 4）**：  
  * `npx tsc --noEmit` 零类型错误。

# **Milestone 5：零按钮多模态输入（贴图/拖拽）、`@skill` 补全与工作目录胶囊**

* **任务 5.1**：新建 `src/components/SkillPopover.tsx`——当输入框光标前敲入 `@` 时，原位展示匹配的 Hermes Skills 浮层（支持上下键选择与 `Enter`/`Tab` 补全）。  
* **任务 5.2**：升级 `src/components/Composer.tsx`：  
  * **运行中插话模式**：`isStreaming` 为真时不再锁死文本框；空文本显示停止按钮（`Esc`），输入文本后按钮变为琥珀色插话发送钮，`Enter` 触发 `onSteer(text)`。  
  * **零按钮多模态**：监听 `onPaste`（提取剪贴板图片转 `data:image/...;base64`）与容器 `onDrop`（图片转 Base64 缩略图，代码/文本文件读取为文本附件胶囊）；无附件时附件栏 0 高度完全不可见。  
  * **上下文微胶囊**：仅当当前会话设置了 `workingDir`（`📁 目录名 ×`）或 `modelOverride`（`⚡ 模型名 ×`）时，在输入框底栏渲染可一键清除的微胶囊；支持输入 `/cwd <path>` 快捷绑定目录。  
* **验收门禁（Gate 5）**：  
  * `npx tsc --noEmit` 零类型错误。

# **Milestone 6：服务端会话融合、`JobsSheet` 定时任务抽屉与全局编排**

* **任务 6.1**：新建 `src/components/JobsSheet.tsx`——由 `⌘K` 或 `/jobs` 唤出的极简定时任务面板，支持查看任务状态、一键立即运行（`Run Now`）、暂停/恢复、删除以及顶部单行表单快速创建新 Cron 任务（如 `0 9 * * *` \+ 任务指令）。  
* **任务 6.2**：升级 `src/components/Sidebar.tsx`、`src/components/CommandPalette.tsx` 与 `src/App.tsx`：  
  * `Sidebar.tsx` 支持展示服务端同步会话的来源微标（`CLI` / `TG` / `SLACK` / `CRON`），点击未加载历史的服务端会话时自动调用 `load_remote_session` 拉取消息记录。  
  * `CommandPalette.tsx` 新增：`管理定时任务 (Cron Jobs)`、`切换当前会话模型...`（二级列表枚举 `/api/model/options`）、`设置当前会话工作目录 (cwd)...`、`复制会话分支 (Fork)`。  
  * `App.tsx` 完成全部新事件、审批回调、实时插话、附件组装与目录指令注入的总装。  
* **验收门禁（Gate 6）**：  
  * `npm run build`（`tsc && vite build`）前端编译 0 Error。

# **Milestone 7：仓库清理、文档收口与全能力渐进式终验**

* **任务 7.1**：删除无用的移动端图标目录 `src-tauri/icons/android/`、`src-tauri/icons/ios/` 及根目录多余的 `app-icon.png`；在根目录新增极简 `README.md`。  
* **任务 7.2**：运行 `npm run tauri dev` 完成 **v0.3 十项渐进式终验清单**：  
  - [ ] **1\. 首屏纯净度不退化**：清空缓存首次打开，界面依然只有红绿灯 \+ 居中 `Hermes` \+ 纯净输入框，**0 附件图标、0 模型下拉框、0 Cron 按钮**。  
  - [ ] **2\. 配置热更新生效**：打开 `config.toml` 修改后保存切回窗口，无需重启自动重刷连接状态。  
  - [ ] **3\. `Esc` 真中断与上下文保护**：生成中途按 `Esc`，服务端任务同步停止，且下一轮继续发消息不会报 `previous_response_id` 400/404 错误。  
  - [ ] **4\. 运行中实时插话（Steer）**：让 Hermes 执行多步任务，中途在输入框敲补充要求按 `Enter`，指令成功送达且不打断当前流。  
  - [ ] **5\. 高危命令内联审批**：触发受保护操作时，消息下方滑出琥珀色 `ApprovalBanner`，点"允许一次"后任务无缝继续，卡片收起。  
  - [ ] **6\. 零按钮贴图与拖文件**：截图后直接在输入框 `⌘V`，上方浮现图片缩略图并成功让 Hermes 识图回答；拖入 `.rs` 文件成功作为代码上下文分析。  
  - [ ] **7\. `@skill` 原位技能召唤**：输入框敲 `@` 弹出服务端已安装 Skills 列表，回车选中即可调用。  
  - [ ] **8\. 工作目录与模型按需覆盖**：输入 `/cwd ~/project` 或通过 `⌘K` 切换模型后，输入框浮现对应微胶囊，点 `×` 即可恢复默认。  
  - [ ] **9\. 跨端会话与分支（Fork）**：侧栏可看到 CLI/Telegram 产生的服务端历史会话并点开续聊；悬停回答点"分支"可派生独立新会话。  
  - [ ] **10\. Cron 定时任务管理**：按 `⌘K` 打开定时任务面板，可新建、暂停/恢复、立即触发后台任务。  
* **任务 7.3**：执行 `cd src-tauri && cargo test` 与 `npm run tauri build`，确认产出最终 Release 版 `.app`。

