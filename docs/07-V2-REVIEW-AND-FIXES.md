# **Dermes 07：2.0 (v0.3.0) 代码评审报告与 v0.3.1 修复实施文档（GLM-5.4 专版）**

**给执行模型（GLM-5.4）的执行准则**：

1. 本文档针对当前 `Dermes v0.3.0`（2.0 仓库代码）进行逐行审计与缺陷清零，目标版本为 `v0.3.1`（作为后续 `v0.4.0` Bot Mode 的稳定基线）。  
2. **严禁推倒重写现有模块**！必须在保留现有全部 Rust 单元测试与 `src/lib/*.test.mjs` 前端测试的前提下，按本文档第三部分给出的精确补丁逐项修改并补充回归测试。  
3. 完成全部修改后，必须依次通过：`cd src-tauri && cargo test`、`npm test`、`npm run build` 三道编译与测试门禁。

# **第一部分：Dermes 2.0 (v0.3.0) 整体代码质量评审**

对 `hermes-lite-v2`（现已统一品牌为 `Dermes v0.3.0`）全仓 71 个条目进行深度审查后，**整体架构质量与工程规范度相比 1.0 有质的飞跃**，值得肯定的工程亮点包括：

* **平滑无损的配置与存储迁移**：`config.rs` 自动将旧版 `~/.config/hermes-lite/config.toml` 原样迁移至 `~/.config/dermes/config.toml`，并采用同目录 `.toml.partial` 临时文件 \+ `fs::rename` 原子替换 \+ `0o600` 权限落盘，彻底杜绝了写盘中断损坏配置或泄露明文 `api_key` 的风险；前端 `App.tsx` 同样实现了 `localStorage` 旧键自动迁移与配额溢出时剥离 Base64 图片保文字的降级策略。  
* **Tauri v2 原生细节处理到位**：`tauri.conf.json` 显式设置了 `"dragDropEnabled": false`，避开了 Tauri v2 原生拖拽拦截导致 WebView 内 HTML5 `onDrop` 失效的经典大坑。  
* **双模协议与会话权限代次兼容**：`hermes.rs` 实现了 `/v1/runs` 与 `/v1/responses` 自动协商与 `404/405` 无损回退，并针对开启会话权限管理（Session Authority）的网关专门处理了 `execution_generation` 缓存与 `invalid_params` 自动查状态重发逻辑。  
* **纯逻辑抽离与双端单测完备**：前端拆出了 `src/lib/{threads,attachments,composerInput,search}.ts` 并配备 `node --test` 单测（含 Canvas 缩图压测与 `.env`/`.pem`/`.key` 密钥文件自动拒收）；后端三大核心模块均具备独立异步 Mock 测试。

# **第二部分：深度审计发现的 9 项缺陷与隐患清单（BUG-201 \~ BUG-209）**

在模拟真实多轮工具调用、网络抖动、连续审批与跨端会话交互时，定位出 **2 个 P0 级（上下文抹除 / 审批按钮死锁）**、**4 个 P1 级（输入框草稿丢失 / 贴图兼容与 SVG 异常 / 隧道断连审批失败 / 异常断流误判完成）** 以及 **3 个 P2 级边界缺陷**：

| 级别 | 编号 | 所在文件与行号 | 缺陷现象与根因深度剖析 | 修复方案摘要 |
| :---- | :---- | :---- | :---- | :---- |
| **P0** | **BUG-201** | `src/lib/threads.ts` (L139-142, L151-178), `src/App.tsx` (L485-507, L621-624) | **Runs 模式下每轮误传 `conversation_history` 抹除服务端工具记忆 \+ 本地 Fork 串台污染原会话**：① Runs 模式下 `lastResponseId` 恒为 `null`；若首轮 `POST /v1/runs` 处于排队态导致 `Started` 未立刻拿到 `session_id`，`thread.remoteSessionId` 亦为 `null`。此时第 2 轮起 `needsHistorySeed(existing)` **每轮都返回 `true`** 并上传纯文本 `conversation_history`。根据 Hermes 官方协议，非空 `conversation_history` 具有最高覆盖优先级，会每轮冲掉服务端保存的隐藏 `function_call_output` 与 Skills 上下文！② 在会话末尾点击"分支 (Fork)"且服务端不支持 `/fork`（返回 `None` 或报错）时，`forked.remoteSessionId` 未清空，仍指向原会话 ID，导致在分支里发消息直接写进并污染原对话！ | ① 在 `ChatThread` 上引入显式布尔位 `seedHistoryOnce?: boolean`（且 `hasServerTurn` 检测已有完成轮次的 `runId`），**仅在"本地无服务端 ID 的派生分支首轮"或"首轮未完成即中断的重试"时带一次 `conversation_history`**，一旦任一轮 `completed` 立即置 `seedHistoryOnce = false`；② `handleForkFromHere` 在服务端未返回新 `forkedSessionId` 时，强制将 `forked.remoteSessionId = null` 并置 `forked.seedHistoryOnce = true`。 |
| **P0** | **BUG-202** | `src/components/ApprovalBanner.tsx` (L16-26, L69-94), `src/App.tsx` (L450-480, L796-824) | **审批提交失败回退后按钮永久锁死 \+ 单轮多次审批记录被覆盖 \+ 缺少"始终允许"按钮**：① `App.tsx` 提交审批前乐观写入 `resolvedChoice`，`ApprovalBanner` 内部 `if (approval.resolvedChoice) return null` 但组件实例并未卸载；当网络报错回退 `resolvedChoice = undefined` 重新渲染卡片时，`ApprovalBanner` 内部 `submitting` 状态仍停留在 `true`，导致所有按钮永久 `disabled` 死锁！② 单轮 Agent 连续触发第 2 次受保护命令时，单一 `pendingApproval` 字段直接覆盖第 1 次审批记录；③ 后端支持 `"always"` 且注释写明"始终允许只能点按钮"，但卡片漏渲染了"始终允许"按钮。 | ① `ApprovalBanner` 增加 `useEffect` 监听 `approval.approvalId` 与 `approval.resolvedChoice` 重置 `setSubmitting(false)`，并补齐低调的"始终允许"按钮；② `ChatMessage` 新增 `approvalHistory?: PendingApproval[]`，每次审批完成后归档进历史数组并在 `ExecutionTrace` 完整展示。 |
| **P1** | **BUG-203** | `src/App.tsx` (L916-925, L967, L984, L989-1012) | **点开未缓存的服务端会话时侧栏不高亮，且历史加载完成瞬间清空正在输入的草稿**：加载期间 `currentThread` 在 `localThreads` 中找不到为 `null`，导致侧栏传入 `activeThreadId={null}` 丢失选中态；且主区先挂载 `centered={true}` 的 Stage-0 `<Composer>`，几百毫秒后历史返回切换分支，原 `<Composer>` 被卸载重建，用户刚敲的字或贴的图瞬间蒸发。 | ① `Sidebar` 的 `activeThreadId` 直接传状态 `activeThreadId`；② 当 `isReadingRemoteThread` 为真时直接进入非 Stage-0 布局（顶部展示柔和加载骨架，底部保持同一个 `centered={false}` 的 `<Composer>` 实例不卸载）。 |
| **P1** | **BUG-204** | `src/components/Composer.tsx` (L169-174), `src/lib/attachments.ts` (L49-52, L98-103) | **部分富文本/截图粘贴失效 \+ 无宽高 SVG 触发 `NaN` 画布异常**：① `handlePaste` 只读 `clipboardData.files`，在 macOS 浏览器或富文本混合复制图片时文件常位于 `clipboardData.items`；② `attachments.ts` 将 `image/svg+xml` 当位图解码，若 SVG 无显式像素宽高则 `width = 0`，`IMAGE_MAX_SIDE / 0 = Infinity`，`0 * Infinity = NaN`，而 JS 中 `Math.max(1, NaN)` 结果仍是 `NaN`，导致 Canvas 崩溃。 | ① `handlePaste` 在 `clipboardData.files` 为空时回退遍历 `clipboardData.items`（`kind === "file"` \-\> `getAsFile()`）；② 将 `.svg` / `image/svg+xml` 划入 `isTextFile` 直接作为 XML 代码文本读取（大模型读 SVG 源码比位图更准），并在 `shrinkImage` 增加 \`if (\!width |
| **P1** | **BUG-205** | `src-tauri/src/lib.rs` (L306-324), `src-tauri/src/hermes.rs` (L783-788, L886) | **审批等待期间 SSH 隧道闪断导致审批必败 \+ 失败重试丢失 `execution_generation`**：① `lib.rs` 的 `respond_approval` 只调了 `active_profile` 而未调 `tunneled_profile`（也没优先复用 `active_streams` 里的节点快照），人工思考 1 分钟后若 SSH 隧道断开不会自动重连；② `hermes.rs` 的 `take_approval_generation` 在发 HTTP 请求**之前**就执行了 `.remove()`，一旦首次网络超时，第二次点击重试就会因缓存已被删而发错请求体。 | ① `respond_approval` 改为调用 `tunneled_profile(&state)` 确保隧道存活；② 将 `take_approval_generation` 拆为发送前 `peek_approval_generation`（只读 `.get().copied()`），仅在 HTTP `is_success()` 成功后才调用 `clear_approval_generation` 移除。 |
| **P1** | **BUG-206** | `src-tauri/src/hermes.rs` (L493-525) | **网关崩溃或 SSH 隧道中途断流（EOF）被静默伪装成"回答成功完成 (`done`)"**：`consume_sse` 在 `stream.next().await` 自然结束（未收到 `run.completed` / `response.completed` 等任何终态帧）时，无条件执行 `emit(tracker.completed(..., false))`，导致跑了一半断网的残缺消息被标为 `done` 并错误提交 `lastResponseId`。 | 在 `ResponseTracker` 记录 `saw_terminal: bool`；若循环结束时 `!tracker.saw_terminal`：Runs 模式下反查一次 `fetch_run_status` 核实真状态（若确已 `completed`/`incomplete` 则补齐，否则发 `StreamEvent::Error`）；Responses 模式下若既无终态帧也无正文/响应 ID 则发 `StreamEvent::Error("连接在响应完成前意外断开")`。 |
| **P2** | **BUG-207** | `src-tauri/src/hermes.rs` (L625-647), `src/types.ts`, `src/App.tsx` | **服务端外部取消（`run.cancelled` / `response.cancelled`）在桌面端被误标为 `done`**：当任务在 CLI 或因策略被服务端取消时，桌面端未区分 `cancelled` 终态，将其当作正常完成处理。 | 在 `StreamEvent::Completed` 中增加布尔字段 `cancelled: bool`；当匹配 `*.cancelled` / `*.canceled` 时置 `cancelled: true`，前端将其状态置为 `"cancelled"` 且不覆盖 `lastResponseId`。 |
| **P2** | **BUG-208** | `src/components/JobsSheet.tsx` (L114-120, L255-263) | **定时任务已暂停时仍显示"暂停 (`Pause`)"图标 \+ `Esc` 体验粗糙**：暂停与运行共用同一个 `Pause` 图标极易误解；新建表单展开时按 `Esc` 直接关掉整个弹窗而非先收起新建栏。 | 已暂停任务改用 `RotateCcw`（或琥珀色恢复图标）区分；在 `JobsSheet` 内拦截 `Escape`，若 `creating` 或 `confirmDeleteId` 激活则优先收起子状态。 |
| **P2** | **BUG-209** | `src-tauri/src/hermes.rs` (L407-418, L550-565) | **排队任务延迟分配的 `session_id` 未从 SSE 事件流中补采**：`POST /v1/runs` 刚入队时可能尚无 `session_id`，后续 `run.started` 或终态事件才带出 `session_id`，当前状态机未做二次提取。 | 在 `ResponseTracker::handle` 任意事件中若 `self.session_id.is_none()` 且检测到 `parsed["session_id"]` 非空，自动记录并在 `StreamEvent::Completed` 中附带 `session_id: Option<String>` 回填给前端 `thread.remoteSessionId`。 |

# **第三部分：v0.3.1 逐文件精确修复代码与实施规范**

## **3.1 Rust 后端修复 1：`src-tauri/src/hermes.rs`**

请严格按以下 4 处补丁修改 `src-tauri/src/hermes.rs`：

### **(1) `StreamEvent::Completed` 增加 `cancelled` 与 `session_id` 字段**

```
    #[serde(rename_all = "camelCase")]
    Completed {
        response_id: String,
        run_id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        session_id: Option<String>,
        incomplete: bool,
        cancelled: bool,
    },
```

### **(2) `ResponseTracker` 补采 `session_id`、区分 `cancelled` 并标记 `saw_terminal`**

```
// 在 ResponseTracker 结构体新增字段：
//   saw_terminal: bool,

// 在 ResponseTracker::completed 方法更新签名：
fn completed(&self, response_id: String, incomplete: bool, cancelled: bool) -> StreamEvent {
    StreamEvent::Completed {
        response_id,
        run_id: self.run_id.clone(),
        session_id: self.session_id.clone(),
        incomplete,
        cancelled,
    }
}

// 在 ResponseTracker::handle 解析出 parsed JSON 后立即补采 session_id：
if self.session_id.is_none() {
    if let Some(sid) = first_str(&parsed, &["session_id"]).or_else(|| non_empty(&parsed["run"]["session_id"])) {
        self.session_id = Some(sid.to_string());
    }
}

// 在终态分支（L625-647）精确区分 cancelled、incomplete 与 failure：
"response.completed"
| "response.incomplete"
| "run.completed"
| "run.incomplete"
| "run.cancelled"
| "run.canceled"
| "response.cancelled"
| "run.failed"
| "response.failed"
| "error"
| "run.error"
| "run.timeout"
| "run.interrupted" => {
    self.saw_terminal = true;
    let cancelled = matches!(
        event_type,
        "run.cancelled" | "run.canceled" | "response.cancelled"
    ) || matches!(
        first_str(&parsed, &["status"]).or_else(|| non_empty(&parsed["run"]["status"])),
        Some("cancelled") | Some("canceled")
    );
    if cancelled {
        return Step::Complete(vec![self.completed(String::new(), false, true)]);
    }
    let incomplete = is_incomplete(event_type, &parsed);
    if !incomplete && is_failure(event_type) {
        let message = error_message_of(&parsed);
        return Step::Fail(
            vec![StreamEvent::Error {
                message: message.clone(),
            }],
            message,
        );
    }
    return Step::Complete(self.terminal_events(&parsed, incomplete));
}
```

（对应地，`terminal_events` 最后一行调用 `self.completed(self.last_response_id.clone(), incomplete, false)`）。

### **(3) 修复 `consume_sse` 异常 EOF 伪装完成问题（修复 BUG-206）**

将 `consume_sse` 签名增加可选反查参数（或在 `stream_via_runs_api` / `stream_via_responses_api` 收尾处判断 `tracker.saw_terminal`）：

```
async fn consume_sse(
    client: &Client,
    profile: &ProfileConfig,
    response: reqwest::Response,
    tracker: &mut ResponseTracker,
    emit: &(dyn Fn(StreamEvent) + Sync),
) -> Result<(), String> {
    let mut stream = response.bytes_stream().eventsource();
    while let Some(item) = stream.next().await {
        let event = match item {
            Ok(event) => event,
            Err(err) => {
                let message = format!("SSE 流中断: {}", concise_stream_error(err));
                emit(StreamEvent::Error {
                    message: message.clone(),
                });
                return Err(message);
            }
        };
        match tracker.handle(&event.event, &event.data) {
            Step::Continue(events) => events.into_iter().for_each(emit),
            Step::Complete(events) => {
                events.into_iter().for_each(emit);
                return Ok(());
            }
            Step::Fail(events, message) => {
                events.into_iter().for_each(emit);
                return Err(message);
            }
        }
    }

    // 未收到任何终态事件就遇到 EOF：核实真实状态，绝不盲目伪装成功
    if let Some(run_id) = tracker.run_id.clone() {
        if let Some(status_json) = fetch_run_status(client, profile, &run_id).await {
            if tracker.session_id.is_none() {
                tracker.session_id = non_empty(&status_json["session_id"]).map(str::to_string);
            }
            match status_json["status"].as_str().unwrap_or("") {
                "completed" => {
                    tracker.terminal_events(&status_json, false).into_iter().for_each(emit);
                    return Ok(());
                }
                "incomplete" => {
                    tracker.terminal_events(&status_json, true).into_iter().for_each(emit);
                    return Ok(());
                }
                "cancelled" | "canceled" => {
                    emit(tracker.completed(String::new(), false, true));
                    return Ok(());
                }
                _ => {}
            }
        }
        let message = "事件流在任务结束前意外断开".to_string();
        emit(StreamEvent::Error { message: message.clone() });
        return Err(message);
    }

    // Responses 模式：如果已经流式收到过正文或 response_id（部分兼容反代只发 [DONE] 不发 response.completed），允许收尾；否则报错
    if tracker.has_emitted_text_delta || !tracker.last_response_id.is_empty() {
        emit(tracker.completed(tracker.last_response_id.clone(), false, false));
        Ok(())
    } else {
        let message = "响应流意外断开，未收到任何内容".to_string();
        emit(StreamEvent::Error { message: message.clone() });
        Err(message)
    }
}
```

### **(4) 修复 `approval_generations` 提前删除导致重试失忆（修复 BUG-205b）**

将 `take_approval_generation` 拆分为 `peek_approval_generation` 与 `clear_approval_generation`：

```
fn peek_approval_generation(run_id: &str, approval_id: &str) -> Option<i64> {
    approval_generations()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&approval_cache_key(run_id, approval_id))
        .copied()
}

fn clear_approval_generation(run_id: &str, approval_id: &str) {
    approval_generations()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&approval_cache_key(run_id, approval_id));
}
```

在 `respond_run_approval` 中使用 `peek_approval_generation(run_id, id)` 组装请求体，仅当 `response.status().is_success()` 返回 `Ok(())` 前再调用 `clear_approval_generation(run_id, id)`！

## **3.2 Rust 后端修复 2：`src-tauri/src/lib.rs`（修复 BUG-205a）**

在 `src-tauri/src/lib.rs` 的 `respond_approval` 命令中，将 `let profile = active_profile(&state).await?;` 改为优先使用当前运行流的节点配置并确保 SSH 隧道存活：

```
#[tauri::command]
async fn respond_approval(
    run_id: String,
    approval_id: Option<String>,
    choice: String,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    if !matches!(choice.as_str(), "once" | "session" | "always" | "deny") {
        return Err(format!("无效的审批决定: {choice}"));
    }
    let profile = tunneled_profile(&state).await?;
    hermes::respond_run_approval(
        &state.http_client,
        &profile,
        run_id.trim(),
        approval_id.as_deref(),
        &choice,
    )
    .await
}
```

## **3.3 前端修复 1：`src/types.ts` 与 `src/lib/threads.ts`（修复 BUG-201 & BUG-202 & BUG-207）**

### **(1) `src/types.ts` 变更点**

* `StreamEvent` 的 `completed` 变体更新为：

```
| {
    type: "completed";
    responseId: string;
    runId?: string | null;
    sessionId?: string | null;
    incomplete: boolean;
    cancelled?: boolean;
  }
```

* `ChatMessage` 新增 `approvalHistory?: PendingApproval[];`（保存同一轮已处理的历史审批）。  
* `ChatThread` 新增 `seedHistoryOnce?: boolean;`（显式标记本地分支首轮是否需要种子历史）。

### **(2) `src/lib/threads.ts` 完整替换 `hasCommittedServerTurn`、`needsHistorySeed` 与 `forkThreadAt`**

```
/** 该会话是否已经在服务端成功跑完过至少一轮（含 Runs 模式的 runId 或 Responses 模式的 responseId） */
export function hasCommittedServerTurn(thread: ChatThread): boolean {
  if (thread.remoteSessionId || thread.lastResponseId) return true;
  return thread.messages.some(
    (m) =>
      m.role === "assistant" &&
      (m.status === "done" || m.status === "incomplete") &&
      Boolean(m.runId || m.responseId)
  );
}

/**
 * 仅在以下两种情况才随请求附带 conversation_history：
 * 1. 本地派生分支后的第一轮发言（thread.seedHistoryOnce === true）；
 * 2. 新对话此前所有尝试均在中途报错/取消，服务端从未成功落库过任何一轮（!hasCommittedServerTurn(thread)）。
 * 严禁在已成功建立服务端会话的后续轮次重复发送 conversation_history，否则会覆盖服务端隐藏的工具上下文！
 */
export function needsHistorySeed(thread: ChatThread): boolean {
  if (thread.seedHistoryOnce) {
    return historyTurnsOf(thread.messages).length > 0;
  }
  if (hasCommittedServerTurn(thread)) return false;
  return historyTurnsOf(thread.messages).length > 0;
}

export function forkThreadAt(
  thread: ChatThread,
  messageId: string,
  newId: string,
  now: number
): ChatThread {
  const index = thread.messages.findIndex((message) => message.id === messageId);
  const cut = index >= 0 ? index + 1 : thread.messages.length;
  const atThreadEnd = cut === thread.messages.length;
  const anchor = index >= 0 ? thread.messages[index] : undefined;
  const inheritedResponseId = atThreadEnd
    ? thread.lastResponseId
    : thread.remoteSessionId
      ? null
      : anchor?.responseId || null;

  // 注意：本地刚 fork 出来时默认不继承原会话的 remoteSessionId（防止服务端不支持 /fork 时串台污染原对话）！
  // 只有当 App.tsx 调用服务端 fork_session 成功拿到全新的 forkedSessionId 后，才填入 remoteSessionId 并关掉 seedHistoryOnce。
  return {
    id: newId,
    title: `${thread.title || "新对话"}（分支）`,
    profileId: thread.profileId,
    sessionKey: sessionKeyOf(newId),
    remoteSessionId: null,
    seedHistoryOnce: !inheritedResponseId,
    workingDir: thread.workingDir ?? null,
    modelOverride: thread.modelOverride ?? null,
    lastResponseId: inheritedResponseId,
    messages: thread.messages.slice(0, cut),
    updatedAt: now,
  };
}
```

并在 `App.tsx` 的 `handleForkFromHere` 中：当 `forkedSessionId` 返回非空新 ID 时，设置 forked.remoteSessionId \= forkedSessionId; forked.seedHistoryOnce \= false; forked.lastResponseId \= null;；当 completed 事件（且 `!ev.cancelled`）到达时，将 `thread.seedHistoryOnce` 置为 `false`，并用 ev.sessionId \|\| thread.remoteSessionId 回填！

## **3.4 前端修复 2：`src/lib/attachments.ts` 与 `src/components/Composer.tsx`（修复 BUG-204）**

* **`src/lib/attachments.ts`**：  
  * 在 `TEXT_EXTENSIONS` 集合中加入 `"svg"`。  
  * 在 `fileToAttachment(file)` 开头判断：`const isSvg = file.type === "image/svg+xml" || extensionOf(file.name) === "svg";` —— 当 `!isSvg && file.type.startsWith("image/")` 时才走位图缩放，SVG 走下方的 `isTextFile` 读取源码！  
  * 在 `shrinkImage(file)` 解码后立即增加宽高校验：

```
const { width, height } = decoded;
if (!width || !height || !Number.isFinite(width) || !Number.isFinite(height)) {
  throw new Error("无效的图片尺寸");
}
```

* **`src/components/Composer.tsx`**：  
  * 升级 `handlePaste` 同时兼容 `clipboardData.files` 与 `clipboardData.items`：

```
const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
  let files = Array.from(e.clipboardData?.files ?? []);
  if (files.length === 0 && e.clipboardData?.items) {
    files = Array.from(e.clipboardData.items)
      .filter((item) => item.kind === "file")
      .map((item) => item.getAsFile())
      .filter((f): f is File => f !== null);
  }
  if (files.length === 0) return;
  e.preventDefault();
  void addFiles(files);
};
```

## **3.5 前端修复 3：`src/components/ApprovalBanner.tsx`、`ExecutionTrace.tsx`、`JobsSheet.tsx` 与 `App.tsx`（修复 BUG-202 / 203 / 207 / 208）**

* **`src/components/ApprovalBanner.tsx`（彻底解除错误回退后的按钮死锁 \+ 补齐"始终允许"）**：

```
useEffect(() => {
  setSubmitting(false);
}, [approval.approvalId, approval.resolvedChoice]);
```

并在"本会话允许 (`session`)"按钮右侧增加"始终允许 (`always`)"次级按钮：

```
<button
  type="button"
  disabled={submitting}
  onClick={() => choose("always")}
  className="px-2.5 py-1 rounded-lg text-zinc-500 dark:text-zinc-400 hover:bg-black/[0.05] dark:hover:bg-white/[0.08] disabled:opacity-40 transition-colors"
>
  始终允许
</button>
```

* **单轮多审批历史归档（`App.tsx` & `ExecutionTrace.tsx`）**：  
  * 在 `App.tsx` 收到 `approval_requested` 时，若当前消息已有 `message.pendingApproval` 且带有 `resolvedChoice`，先将其推入 `approvalHistory: [...(message.approvalHistory || []), message.pendingApproval]`，再挂载新的 `pendingApproval`！  
  * 在 `ExecutionTrace.tsx` 中新增 `approvalHistory?: PendingApproval[]` Prop，将 `[...(approvalHistory || []), ...(approval?.resolvedChoice ? [approval] : [])]` 遍历渲染每一条审批记录，确保单轮多次审批一条不丢。  
* **点击远程会话不卸载输入框（`App.tsx` 修复 BUG-203）**：  
  * `Sidebar` 的 `activeThreadId` 改为传 `activeThreadId`（而不是 `currentThread?.id || null`），点击瞬间立即高亮。  
  * 将主舞台分支条件改为 `isStageZeroEmpty && !isReadingRemoteThread` 才走 Stage-0；当 `isReadingRemoteThread` 为真时，在 Stage-1 分支上方显示轻量居中提示 `"正在读取服务端会话..."`，底部保持同一个 `centered={false}` 的 `<Composer>` 实例挂载，用户边加载边打字绝不丢失！  
* **`JobsSheet.tsx` 暂停/恢复图标语义修正（修复 BUG-208）**：  
  * 从 `lucide-react` 导入 `RotateCcw`，当 `job.paused` 为 `true` 时渲染 `<RotateCcw className="w-3.5 h-3.5 text-amber-500" />`，运行中才渲染 `<Pause className="w-3.5 h-3.5" />`；并在顶层 `onKeyDown` 拦截 `Escape`：若 `confirmDeleteId` 或 `creating` 非空，先收起它们并 `e.stopPropagation()`。

