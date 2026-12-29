# Dermes 25：v1.0.1 正式版无死角收口（全量国际化清零 · 纯文本代码围栏免误染 · 发布签名权限门禁）详细设计与实施文档（GPT-6.3 Astra 专版）

[Google Docs 原文](https://docs.google.com/document/d/1jeUqHN6DRDTFo6PLxPIPNOv64yc4jI-KWABYCA15RAY/edit) · 基线 `8ae3829` · M32–M33

> 归档说明：原文末行截断于 `| gre`，末尾按 I6 补全两个 URL Scheme 的独立校验。菜单函数签名按 §2.2 实施。v1.0.0 已发布，保留原有发布记录。

## 文档定位与代码基线声明：

1. 本文档（Doc 25）基于已合入 Docs 18 ～ 24 全部功能特性的 hermes-lite-1.0.0 最新源码基线编写，对应 Milestone 32 ～ Milestone 33（目标版本 v1.0.1；若尚未推送公开 v1.0.0 Git Tag，亦可在保持 1.0.0 或升级 1.0.1 下直接完成正式封板）。
2. 核心使命：不新增任何界面按钮与业务复杂度，针对 1.0.0 全仓代码审计发现的 "次级路径硬编码中文残留、无语言代码块误按 tsx 语法乱染色、macOS 原生菜单漏翻项、CHANGELOG.md 未归档条目、以及发布流水线 Entitlements 签名强校验" 五处细节做一次外科手术式清零收口，达到中 / 英 / 日三语母语级一致性。

## 0. v1.0.1 专属八条防越界与防回归铁律（Guardrails I1 ～ I8）
gpt-6.3-astra 在实施本阶段时，必须无条件遵守以下 8 条铁律：

1. 铁律 I1（默认 zh-CN 文案字节级零改动兼容令）：
   * 抽离组件与 Hooks 中的硬编码中文进入 i18n 字典时，所有 zh-CN 键对应的中文字符串必须与当前 1.0.0 源码中的原文逐字、逐标点 100% 一致！
   * 尤其不得改动 src/lib/components.test.mjs 与 tests/*_browser.py（共 24 套测试）依赖的默认中文文本（例如 "复制" / "已复制"、"已允许一次" / "本会话已允许" / "已始终允许" / "已拒绝"、"随任务中断，未执行"、"正在执行 "、"正在与专家分身协作"、"在 Finder 中显示"、"新增" / "删除" / "修改" / "改名"、"切换至专家：" 等）。
2. 铁律 I2（无语言代码围栏纯文本零误染色令）：
   * 在 src/components/MarkdownRenderer.tsx 的 CodeBlock 中，当 Markdown 代码围栏未声明语言（language === ""）或声明为纯文本（text / plaintext / txt / raw / ascii / log）时，严禁再回退为 language || "tsx" 传给 prism-react-renderer！
   * 纯文本围栏必须直接渲染为无词法伪着色的干净等宽 `<pre className="p-3.5 overflow-x-auto chat-code-scale leading-relaxed font-mono m-0 text-zinc-200">`（彻底消除终端报错日志、目录树、ASCII 架构图里英文介词与数字花花绿绿的误高亮），同时完整保留 `<pre>` 上的 chat-code-scale 类名以兼容 tests/settings_browser.py L216 & L223 断言！
3. 铁律 I3（UI 组件与 Hooks 硬编码中文清零与 CI 静态扫描守卫令）：
   * 必须彻底清零 src/App.tsx、src/components/**/*.tsx 与 src/hooks/**/*.ts 中面向用户展示的硬编码中文字符串字面量，统一迁入 src/lib/strings/coreUi.ts 并汇入 src/lib/i18n.ts 的 ZH_CN / EN_US / JA_JP（利用 TypeScript Record<TranslationKey, string> 编译期强约束保证英/日零漏翻）。
   * 同步新增纯标准库静态门禁脚本 tests/test_i18n_coverage.py 并登记进 tests/run_all.py 的 SUITES 列表，自动剥离注释后扫描 src/App.tsx、src/components/、src/hooks/，除极少数显式白名单（如语言下拉框自称 "简体中文" / "日本語"、CommandPalette 跨语言搜索别名表 commandAliases、RollbackSheet 内部解析自 rollback.ts 的状态枚举键映射）外，一旦混入新的裸写中文 UI 文案即在 CI 直接报错拦截！
4. 铁律 I4（macOS 原生菜单三语 100% 同步令）：
   * 在 src-tauri/src/lib.rs 的 sync_native_preferences 匹配表中补齐 1.0.0 遗漏的 "dermes-shortcuts" 菜单项：
     `"dermes-shortcuts" => ["快捷键速查", "Keyboard Shortcuts", "ショートカット一覧"],`
   * 将菜单标签映射表提取为纯函数 localized_menu_label(id: &str, locale_index: usize) -> Option<&'static str>，并在 menu_action_tests 中编写单元测试强制校验 lib.rs 注册的所有自定义 dermes-* 菜单 ID 在中/英/日三语下 100% 均有非空译文！
5. 铁律 I5（CHANGELOG.md 正式归档与六处版本号原子对齐令）：
   * 清理 CHANGELOG.md 顶部滞留在 ## [Unreleased] 下的 Doc 23 / Doc 24 正式功能条目，删去 "Integrated the Doc 23 milestones into the 1.0.0 candidate..." 内部施工备注，规范归档至正式版本标题 ## 1.0.1 - 2026-12-29（并同步将 package.json、package-lock.json 两处、src-tauri/Cargo.toml、src-tauri/Cargo.lock、src-tauri/tauri.conf.json 推进至 1.0.1），确保 python3 tests/test_docs.py 全部 5 项测试一次通过。
6. 铁律 I6（release.yml 打包权限 Entitlements 与 Info.plist 强核验令）：
   * 移除 .github/workflows/release.yml L89 中冗余的 --config '{"bundle":{"macOS":{"signingIdentity":"-"}}}' 命令行覆盖（直接复用 src-tauri/tauri.conf.json 中已声明的 signingIdentity: "-" 与 entitlements: "Entitlements.plist"），并在 Verify and pack the bundles 步骤中新增 codesign -d --entitlements - --xml "$app" 与 plutil 校验，确保双架构 .app 产物 100% 签入了 com.apple.security.automation.apple-events 权限及 dermes / hermes URL Schemes。
7. 铁律 I7（run_all_selftest.py 僵尸进程状态跨环境稳健判定令）：
   * 在 tests/run_all_selftest.py 检测超时子进程树是否已被 os.killpg 终结时，若 os.kill(child_pid, 0) 未抛 ProcessLookupError，进一步检查 ps -o state= -p <pid>（或 /proc/<pid>/status）：若进程已处于 Z（Zombie 僵尸待回收态），视为已被成功杀死，消除容器或非 launchd 环境下的误报。
8. 铁律 I8（严格 CSP、零外部依赖与单一 main textarea 铁律延续）：
   * 不新增任何 NPM 或 Cargo 依赖；保持 tauri.conf.json 的 script-src 'self' 严格 CSP 与 `<main>` 内唯一 `<textarea>` 引用恒定。

## 第一部分：1.0.0 全仓国际化盲区清零清单与架构实现（Milestone 32）

### 1.1 源码审计定位的硬编码中文热点清单（按文件精确对齐）
| 模块分类 | 目标源码文件（基于 1.0.0 基线） | 需迁入 src/lib/strings/coreUi.ts 的核心文案范围 |
| --- | --- | --- |
| 顶层舞台与轻提示 | src/App.tsx (L301, L484, L487, L526, L558, L566, L571-582, L586-590, L695) | 导出 Toast "在 Finder 中显示"、远端骨架屏 "正在读取服务端会话..."、"服务端有更新，点击同步"、"已在原入口核实"、只读会话复制确认对话框文案、"其他会话正在生成，结束后可发送"、思考强度核实提示、"重试" |
| 消息气泡与代码块 | src/components/MarkdownRenderer.tsx (L41, L47)<br>src/components/MessageItem.tsx (L67, L125-128, L198-200, L211, L215, L224, L264, L272, L277) | 代码块顶栏 "复制" / "已复制"；插话状态 "追加指令" / "正在追加…" / "追加指令已接收" / "追加指令未确认送达" / "本轮未处理此插话" / "本轮插话摘要"；后台活动 "正在压缩上下文…" / "正在处理记忆…"；"本轮已中断"；"已达单轮最大步数上限 · 点击继续执行"；悬停按钮 title |
| 执行轨迹与子代理 | src/components/ExecutionTrace.tsx (L34-47, L178-187, L309, L322-324)<br>src/components/SubagentTree.tsx | 审批归档动词 "已允许一次" / "本会话已允许" / "已始终允许" / "已拒绝" / "随任务中断，未执行" / "任务已结束，未作决定"；工具摘要 "正在调用 delegate_task" / "正在与专家分身协作" / "正在执行 {name}"；Token 按钮 title 与 "（会话累计）"；子代理插话排队/拒绝/中止反馈 |
| 算力、输入与面板 | src/components/Composer.tsx<br>src/components/ComputeCapsule.tsx<br>src/components/CommandPalette.tsx<br>src/components/SkillPopover.tsx<br>src/components/RoundtableModal.tsx | 图片超限/补全错误提示、思考强度切换反馈；算力胶囊 "思考" / "循环切换思考强度" / "恢复默认继承"；命令面板 "切换至专家：{name} (@{id})"、"跳转对话：{title}"、"恢复默认工作目录"、"思考强度 · 跟随默认"、"无匹配命令"；技能浮层分组标题；圆桌发起弹窗标题与占位符 |
| 检查点与档案台 | src/components/RollbackSheet.tsx<br>src/components/AgentInspectorModal.tsx<br>src/components/inspector/{IdentityTab,MemoryTab,RoutinesTab,SkillsTab}.tsx<br>src/hooks/*.ts | 检查点截断告警、分页 "上一页 / 下一页 / 上一组 / 下一组"、底部状态提示；档案台无接口提示、保存冲突/创建成功轻提示、Cron 占位符、技能信任栏与只读提示；useSendMessage / useStreamController / useThreadActions / useCheckpointRollback / useRoundtableRunner 中的轻提示文案 |

关键防坑提醒：

1. WorkspaceSidebar.tsx L159–167 中内部状态变量 group 使用的枚举值 "全部" | "自动任务" | "归档" 仅作为内部逻辑分支键（渲染时已走 t("sidebar.filter.all") / t("sidebar.filter.auto") / labels.archived），可将其内部枚举值重构为英文 "all" | "auto" | "archived"，既消除中文残留又更清晰！
2. RollbackSheet.tsx L15–21 中的 fileStatus 映射键 "新增" | "删除" | "修改" | "改名" | "复制" 来自 src/lib/rollback.ts 的 FileDiff["status"]（src/lib/rollback.test.mjs 对 parseUnifiedDiff 返回的中文 status 有直接单测断言！），因此 rollback.ts 的 status 字段值保持不变，在 test_i18n_coverage.py 中对 RollbackSheet.tsx 的 fileStatus 键映射或将其移入 rollback.ts 导出即可完美兼顾单测与 UI 翻译！

### 1.2 新建三语核心 UI 词条包：src/lib/strings/coreUi.ts（架构示范与编译期接入）
沿用 1.0.0 已有的 src/lib/strings/*.ts 模块化拆分风格（如 agentic.ts、editorial.ts、keychain.ts），新建 src/lib/strings/coreUi.ts 并在 src/lib/i18n.ts 中通过 ...CORE_UI.zh / ...CORE_UI.en / ...CORE_UI.ja 展开合并：

```ts
export const CORE_UI = {
  zh: {
    // App & 通用状态
    "common.retry": "重试",
    "common.cancel": "取消",
    "common.confirmCreate": "确认创建",
    "common.revealInFinder": "在 Finder 中显示",
    "app.missingSpace": "当前节点未列出 @{bot}，草稿已保留，请刷新分身或切换至其他身份。",
    "app.readingRemote": "正在读取服务端会话...",
    "app.remoteUpdated": "服务端有更新，点击同步",
    "app.verifiedAtOrigin": "已在原入口核实",
    "app.otherStreaming": "其他会话正在生成，结束后可发送",
    "app.checkingEffort": "正在核实思考强度…",
    "app.effortUnavailable": "思考强度暂不可用，发送将跟随默认",
    "app.sessionUnreadable": "当前会话暂不可读",
    "app.readonlyNotice": "此会话只读，无法在原会话续聊。",
    "app.continueInNew": "在新会话继续",

    // MessageItem & 插话 & 活动
    "message.steerTag": "追加指令",
    "message.steerPendingLive": "正在追加…",
    "message.steerAcceptedLive": "追加指令已接收",
    "message.steerUnconfirmed": "追加指令未确认送达",
    "message.steerUndelivered": "本轮未处理此插话",
    "message.steerSummary": "本轮插话摘要",
    "message.cancelled": "本轮已中断",
    "message.incompleteContinue": "已达单轮最大步数上限 · 点击继续执行",
    "message.forkHint": "从此处派生新对话分支 (/branch)",
    "message.learnHint": "填入 /learn 草稿",
    "message.rollbackHint": "查看工作区检查点，不限定为本轮",
    "activity.compact": "正在压缩上下文…",
    "activity.memory": "正在处理记忆…",
    "activity.skill": "正在处理技能…",
    "activity.compactFailed": "上下文处理失败",
    "activity.memoryFailed": "记忆处理失败",
    "activity.skillFailed": "技能处理失败",

    // ExecutionTrace
    "trace.decision.once": "已允许一次",
    "trace.decision.session": "本会话已允许",
    "trace.decision.always": "已始终允许",
    "trace.decision.deny": "已拒绝",
    "trace.decision.cancelled": "随任务中断，未执行",
    "trace.decision.ended": "任务已结束，未作决定",
    "trace.decision.other": "审批已处理（{choice}）",
    "trace.delegateRunning": "正在调用 delegate_task…",
    "trace.delegateRunningArg": "正在调用 delegate_task · {arg}",
    "trace.handoffRunning": "正在与专家分身协作...",
    "trace.handoffRunningArg": "正在与专家分身协作 · {arg}",
    "trace.toolRunning": "正在执行 {name}...",
    "trace.toolRunningArg": "正在执行 {name} · {arg}",
    "trace.noDelegateSummary": "未提供结果摘要",
    "trace.contextTitle": "查看当前会话上下文构成",
    "trace.sessionTotal": "（会话累计）",

    // ComputeCapsule & CommandPalette 核心项
    "compute.switchHint": " · 切换模型 (⌘M)",
    "compute.thinking": "思考",
    "compute.cycleEffort": "循环切换思考强度",
    "compute.restoreInherited": "恢复默认继承（{summary}）",
    "palette.switchBot": "切换至专家：{name} (@{id})",
    "palette.jumpThread": "跳转对话：{title}",
    "palette.switchModel": "切换当前会话模型：{label}",
    "palette.switchProfile": "切换节点：{name}",
    "palette.noAnswerToFork": "当前对话还没有回答",
    "palette.resetCwd": "恢复默认工作目录",
    "palette.cwdIsDefault": "当前是默认",
    "palette.noEfforts": "未声明可用档位",
    "palette.effortFollowDefault": "跟随默认",
    "palette.effortItem": "思考强度 · {level}",
    "palette.empty": "无匹配命令",
  },
  en: {
    "common.retry": "Retry",
    "common.cancel": "Cancel",
    "common.confirmCreate": "Create Copy",
    "common.revealInFinder": "Show in Finder",
    "app.missingSpace": "@{bot} is not listed on this node. Your draft is safe; refresh agents or switch spaces.",
    "app.readingRemote": "Loading remote conversation...",
    "app.remoteUpdated": "Remote session updated · Click to sync",
    "app.verifiedAtOrigin": "Verified in original client",
    "app.otherStreaming": "Another conversation is streaming; wait for it to finish before sending",
    "app.checkingEffort": "Verifying reasoning effort…",
    "app.effortUnavailable": "Reasoning effort unavailable; sending with model default",
    "app.sessionUnreadable": "This conversation is currently unreadable",
    "app.readonlyNotice": "This conversation is read-only and cannot be continued in place.",
    "app.continueInNew": "Continue in New Chat",

    "message.steerTag": "Follow-up steer",
    "message.steerPendingLive": "Sending steer…",
    "message.steerAcceptedLive": "Steer received",
    "message.steerUnconfirmed": "Steer delivery unconfirmed",
    "message.steerUndelivered": "Steer was not processed in this turn",
    "message.steerSummary": "Steer notes for this turn",
    "message.cancelled": "Turn interrupted",
    "message.incompleteContinue": "Step limit reached · Click to continue",
    "message.forkHint": "Branch a new conversation from here (/branch)",
    "message.learnHint": "Insert /learn draft",
    "message.rollbackHint": "Inspect workspace checkpoints across turns",
    "activity.compact": "Compacting context…",
    "activity.memory": "Updating memory…",
    "activity.skill": "Updating skills…",
    "activity.compactFailed": "Context compaction failed",
    "activity.memoryFailed": "Memory update failed",
    "activity.skillFailed": "Skill update failed",

    "trace.decision.once": "Allowed once",
    "trace.decision.session": "Allowed for session",
    "trace.decision.always": "Always allowed",
    "trace.decision.deny": "Denied",
    "trace.decision.cancelled": "Aborted with turn, not executed",
    "trace.decision.ended": "Turn ended without decision",
    "trace.decision.other": "Approval handled ({choice})",
    "trace.delegateRunning": "Calling delegate_task…",
    "trace.delegateRunningArg": "Calling delegate_task · {arg}",
    "trace.handoffRunning": "Collaborating with specialist agent...",
    "trace.handoffRunningArg": "Collaborating with specialist agent · {arg}",
    "trace.toolRunning": "Running {name}...",
    "trace.toolRunningArg": "Running {name} · {arg}",
    "trace.noDelegateSummary": "No summary provided",
    "trace.contextTitle": "Inspect context token breakdown",
    "trace.sessionTotal": " (session cumulative)",

    "compute.switchHint": " · Switch Model (⌘M)",
    "compute.thinking": "Reasoning",
    "compute.cycleEffort": "Cycle reasoning effort",
    "compute.restoreInherited": "Reset to inherited ({summary})",
    "palette.switchBot": "Switch to Agent: {name} (@{id})",
    "palette.jumpThread": "Go to Chat: {title}",
    "palette.switchModel": "Switch Session Model: {label}",
    "palette.switchProfile": "Switch Node: {name}",
    "palette.noAnswerToFork": "No reply to branch yet",
    "palette.resetCwd": "Reset Working Directory to Default",
    "palette.cwdIsDefault": "Currently default",
    "palette.noEfforts": "No reasoning levels declared",
    "palette.effortFollowDefault": "Default",
    "palette.effortItem": "Reasoning Effort · {level}",
    "palette.empty": "No matching commands",
  },
  ja: {
    "common.retry": "再試行",
    "common.cancel": "キャンセル",
    "common.confirmCreate": "新規作成して続行",
    "common.revealInFinder": "Finder で表示",
    "app.missingSpace": "このノードに @{bot} が見つかりません。下書きは保持されています。更新するか別のスペースへ切り替えてください。",
    "app.readingRemote": "サーバーの会話を読み込み中...",
    "app.remoteUpdated": "サーバー側に更新があります · クリックして同期",
    "app.verifiedAtOrigin": "元のクライアントで確認済み",
    "app.otherStreaming": "他の会話で応答を生成中です。完了後に送信できます",
    "app.checkingEffort": "思考レベルを確認中…",
    "app.effortUnavailable": "思考レベルは現在利用できません。標準設定で送信します",
    "app.sessionUnreadable": "この会話は現在読み取れません",
    "app.readonlyNotice": "この会話は閲覧専用のため、このまま続行できません。",
    "app.continueInNew": "新しいチャットで続行",

    "message.steerTag": "追加指示",
    "message.steerPendingLive": "追加指示を送信中…",
    "message.steerAcceptedLive": "追加指示を受信しました",
    "message.steerUnconfirmed": "追加指示の到達が未確認です",
    "message.steerUndelivered": "このターンでは処理されませんでした",
    "message.steerSummary": "このターンの追加指示",
    "message.cancelled": "応答を中断しました",
    "message.incompleteContinue": "最大ステップ数に到達 · クリックして続行",
    "message.forkHint": "ここから新しい分岐チャットを作成 (/branch)",
    "message.learnHint": "/learn 下書きを挿入",
    "message.rollbackHint": "ワークスペースのチェックポイントを確認",
    "activity.compact": "コンテキストを圧縮中…",
    "activity.memory": "メモリを更新中…",
    "activity.skill": "スキルを更新中…",
    "activity.compactFailed": "コンテキスト処理に失敗しました",
    "activity.memoryFailed": "メモリ処理に失敗しました",
    "activity.skillFailed": "スキル処理に失敗しました",

    "trace.decision.once": "1回のみ許可",
    "trace.decision.session": "このセッションで許可",
    "trace.decision.always": "常に許可",
    "trace.decision.deny": "拒否",
    "trace.decision.cancelled": "中断により未実行",
    "trace.decision.ended": "未決定のまま終了",
    "trace.decision.other": "承認処理済み（{choice}）",
    "trace.delegateRunning": "delegate_task を呼び出し中…",
    "trace.delegateRunningArg": "delegate_task を呼び出し中 · {arg}",
    "trace.handoffRunning": "専門エージェントと連携中...",
    "trace.handoffRunningArg": "専門エージェントと連携中 · {arg}",
    "trace.toolRunning": "{name} を実行中...",
    "trace.toolRunningArg": "{name} を実行中 · {arg}",
    "trace.noDelegateSummary": "要約なし",
    "trace.contextTitle": "コンテキストの内訳を表示",
    "trace.sessionTotal": "（セッション累計）",

    "compute.switchHint": " · モデル切替 (⌘M)",
    "compute.thinking": "思考",
    "compute.cycleEffort": "思考レベルを切り替え",
    "compute.restoreInherited": "標準設定に戻す（{summary}）",
    "palette.switchBot": "エージェント切替：{name} (@{id})",
    "palette.jumpThread": "チャットへ移動：{title}",
    "palette.switchModel": "現在のモデルを切替：{label}",
    "palette.switchProfile": "ノード切替：{name}",
    "palette.noAnswerToFork": "まだ分岐できる応答がありません",
    "palette.resetCwd": "作業ディレクトリを標準に戻す",
    "palette.cwdIsDefault": "現在は標準",
    "palette.noEfforts": "利用可能な思考レベルなし",
    "palette.effortFollowDefault": "標準に従う",
    "palette.effortItem": "思考レベル · {level}",
    "palette.empty": "一致するコマンドがありません",
  },
} as const;
```

(实施时请按表 1.1 将 RollbackSheet、SubagentTree、RoundtableModal、AgentInspectorModal、inspector/* 及 hooks/* 剩余词条一并完整补入 CORE_UI)。

## 第二部分：纯文本代码围栏免误染、原生菜单补齐与 CI 守卫源码（Milestone 33）

### 2.1 新建代码围栏语言分类器：src/lib/codeFence.ts 与 MarkdownRenderer.tsx 升级
新建 src/lib/codeFence.ts，明确区分"无语言/纯文本日志"与"真正需要词法高亮的编程语言"，并对常见别名做规范化映射：

```ts
const PLAIN_TEXT_LANGS = new Set([
  "",
  "text",
  "txt",
  "plain",
  "plaintext",
  "raw",
  "log",
  "logs",
  "ascii",
  "tree",
  "output",
  "console",
]);

const ALIAS_MAP: Record<string, string> = {
  rs: "rust",
  py: "python",
  rb: "ruby",
  sh: "bash",
  shell: "bash",
  zsh: "bash",
  yml: "yaml",
  md: "markdown",
  js: "javascript",
  ts: "typescript",
  dockerfile: "docker",
  objc: "objectivec",
};

export interface FenceLanguageInfo {
  /** 顶栏展示标签，如 "text"、"rust"、"bash" */
  displayLabel: string;
  /** 传给 prism-react-renderer 的语言名；为 null 时必须跳过语法着色按纯文本渲染！ */
  highlightLanguage: string | null;
}

export function classifyCodeFenceLanguage(raw?: string | null): FenceLanguageInfo {
  const cleaned = (raw ?? "").trim().toLowerCase();
  if (PLAIN_TEXT_LANGS.has(cleaned)) {
    return {
      displayLabel: cleaned || "text",
      highlightLanguage: null,
    };
  }
  return {
    displayLabel: cleaned,
    highlightLanguage: ALIAS_MAP[cleaned] ?? cleaned,
  };
}
```

升级 src/components/MarkdownRenderer.tsx 中的 CodeBlock（同时接入 useI18n() 翻译右上角 "复制" / "已复制"）：

```tsx
const CodeBlock: React.FC<CodeBlockProps> = ({ language, code }) => {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const langInfo = classifyCodeFenceLanguage(language);
  const trimmedCode = code.replace(/\n$/, "");

  const handleCopy = async () => {
    await navigator.clipboard.writeText(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div
      data-code-block
      data-code-lang={langInfo.displayLabel}
      className="my-3 rounded-xl overflow-hidden border border-black/[0.08] dark:border-white/[0.09] bg-[#1c1c1e]"
    >
      <div className="flex items-center justify-between px-3.5 py-1.5 bg-white/[0.04] border-b border-white/[0.06] text-[11px] text-zinc-400 select-none">
        <span className="font-mono">{langInfo.displayLabel}</span>
        <button
          type="button"
          onClick={() => void handleCopy()}
          className="flex items-center gap-1 hover:text-zinc-100 transition-colors"
        >
          {copied ? (
            <>
              <Check className="w-3.5 h-3.5 text-emerald-400" />
              <span className="text-emerald-400">{t("message.copied")}</span>
            </>
          ) : (
            <>
              <Copy className="w-3.5 h-3.5" />
              <span>{t("message.copy")}</span>
            </>
          )}
        </button>
      </div>

      {langInfo.highlightLanguage === null ? (
        <pre
          data-plain-code="true"
          className="p-3.5 overflow-x-auto chat-code-scale leading-relaxed font-mono m-0 text-zinc-200 whitespace-pre"
        >
          <code>{trimmedCode}</code>
        </pre>
      ) : (
        <Highlight
          theme={themes.vsDark}
          code={trimmedCode}
          language={langInfo.highlightLanguage}
        >
          {({ style, tokens, getLineProps, getTokenProps }) => (
            <pre
              style={{ ...style, backgroundColor: "transparent" }}
              className="p-3.5 overflow-x-auto chat-code-scale leading-relaxed font-mono m-0"
            >
              {tokens.map((line, i) => (
                <div key={i} {...getLineProps({ line })}>
                  {line.map((token, key) => (
                    <span key={key} {...getTokenProps({ token })} />
                  ))}
                </div>
              ))}
            </pre>
          )}
        </Highlight>
      )}
    </div>
  );
};
```

### 2.2 src-tauri/src/lib.rs 原生菜单三语全覆盖补丁与单测
在 src-tauri/src/lib.rs 中将菜单标题查找提取为可测纯函数，补齐 "dermes-shortcuts"：

```rust
pub(crate) fn localized_menu_label(id: &str, locale: &str) -> Option<String> {
    let index = match locale {
        "ja" => 2,
        "en" => 1,
        _ => 0,
    };
    let fixed = match id {
        "dermes-settings" => Some(["偏好设置…", "Settings…", "環境設定…"]),
        "dermes-config" => Some(["编辑 config.toml…", "Edit config.toml…", "config.toml を編集…"]),
        "dermes-shortcuts" => Some(["快捷键速查", "Keyboard Shortcuts", "ショートカット一覧"]),
        "dermes-compute" => Some(["算力透镜", "Model & Reasoning", "モデルと推論"]),
        "dermes-minimize" => Some(["最小化", "Minimize", "最小化"]),
        "dermes-key-B" => Some(["切换侧栏", "Toggle Sidebar", "サイドバー切替"]),
        "dermes-key-I" => Some(["智能体档案台", "Agent Inspector", "エージェント管理台"]),
        "dermes-key-F" => Some(["查找…", "Find…", "検索…"]),
        "dermes-key-N" => Some(["新建对话", "New Chat", "新規チャット"]),
        "dermes-key-Shift+N" => Some(["新建默认 Hermes 对话", "New Hermes Chat", "新規 Hermes チャット"]),
        "dermes-key-Shift+E" => Some(["导出当前对话为 Markdown", "Export Markdown", "Markdown で書き出す"]),
        _ => None,
    };
    if let Some(labels) = fixed {
        return Some(labels[index].to_owned());
    }
    if let Some(n) = id.strip_prefix("dermes-key-") {
        if matches!(n, "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9") {
            return Some(format!("{} {n}", ["身份空间", "Space", "スペース"][index]));
        }
    }
    None
}
```

在 menu_action_tests 中新增测试断言上述全部 20 个菜单 ID（11 项固定菜单 + 9 个空间项）在 "zh-CN"、"en"、"ja" 下均返回 Some(...) 且英文下不含任何 CJK 汉字！

### 2.3 新建国际化静态门禁脚本：tests/test_i18n_coverage.py（完整源码）
新建 tests/test_i18n_coverage.py 并加入 tests/run_all.py 的 SUITES 顶部，永久杜绝 UI 层裸写中文回潮：

```python
#!/usr/bin/env python3
"""Static guardrail ensuring UI components and hooks contain no untranslated hardcoded CJK strings."""
from pathlib import Path
import re
import unittest

ROOT = Path(__file__).resolve().parents[1]

SCAN_TARGETS = [
    ROOT / "src/App.tsx",
    *sorted((ROOT / "src/components").rglob("*.tsx")),
    *sorted((ROOT / "src/components").rglob("*.ts")),
    *sorted((ROOT / "src/hooks").rglob("*.ts")),
]

# Explicit allowlist for intentional non-translatable literals:
# 1. Language selector autonyms in SettingsModal ("简体中文", "日本語")
# 2. Cross-language search keyword index `commandAliases` in CommandPalette
# 3. Internal Diff status enum keys returned by `parseUnifiedDiff` in RollbackSheet
ALLOWED_LINE_PATTERNS = (
    re.compile(r'languages\s*=\s*\{\s*"zh-CN":\s*"简体中文"'),
    re.compile(r'^\s*(?:compute|"[a-z-]+"):\s*"[a-z0-9 ]+.*[一-鿿]'),
    re.compile(r'^\s*"(?:新增|删除|修改|改名|复制)":\s*"rollback\.'),
)

BLOCK_COMMENT_RE = re.compile(r"/\*[\s\S]*?\*/")
LINE_COMMENT_RE = re.compile(r"//.*$", re.M)
STRING_LITERAL_RE = re.compile(
    r"""(?:"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)"""
)
CJK_RE = re.compile(r"[一-鿿]")

def strip_comments(source: str) -> str:
    no_block = BLOCK_COMMENT_RE.sub("", source)
    return LINE_COMMENT_RE.sub("", no_block)

class I18nCoverageTest(unittest.TestCase):
    def test_no_untranslated_cjk_literals_in_ui_and_hooks(self):
        offenders: list[str] = []
        for path in SCAN_TARGETS:
            rel = path.relative_to(ROOT).as_posix()
            cleaned = strip_comments(path.read_text(encoding="utf-8"))
            for lineno, line in enumerate(cleaned.splitlines(), 1):
                if any(p.search(line) for p in ALLOWED_LINE_PATTERNS):
                    continue
                for literal in STRING_LITERAL_RE.findall(line):
                    if CJK_RE.search(literal):
                        offenders.append(f"{rel}:{lineno}: {literal}")
        self.assertEqual(
            offenders,
            [],
            "Found hardcoded CJK UI literals outside src/lib/strings/*:\n"
            + "\n".join(offenders[:40]),
        )

if __name__ == "__main__":
    unittest.main()
```

### 2.4 .github/workflows/release.yml 签名与 Entitlements 强核验升级
1. 将 .github/workflows/release.yml 的 Build 步骤简化为直接读取 tauri.conf.json 的配置：

```yaml
      - name: Build
        env:
          TARGET: ${{ matrix.target }}
        run: npm run tauri build -- --target "$TARGET"
```

2. 在 Verify and pack the bundles 步骤的 codesign --verify --deep --strict "$app" 正下方追加两项原生包完整性硬核验：
```sh
codesign -d --entitlements - --xml "$app" | grep -q "com.apple.security.automation.apple-events"
schemes="$(plutil -extract CFBundleURLTypes.0.CFBundleURLSchemes xml1 -o - "$app/Contents/Info.plist")"
grep -Fq '<string>dermes</string>' <<< "$schemes"
grep -Fq '<string>hermes</string>' <<< "$schemes"
```
