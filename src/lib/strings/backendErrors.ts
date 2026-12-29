import type { ResolvedLocale } from "../preferences.ts";

type TranslationPair = { en: string; ja: string };

const EXACT_ERRORS: Record<string, TranslationPair> = {
  // Native Gateway & HTTP transport connection / auth
  "未找到 Hermes CLI 或共享网关未运行": {
    en: "Hermes CLI not found or shared Gateway is not running",
    ja: "Hermes CLI が見つからないか、共有 Gateway が起動していません",
  },
  "网关 attach 返回了无效票据或端点": {
    en: "Gateway attach returned an invalid ticket or endpoint",
    ja: "Gateway attach が無効なチケットまたはエンドポイントを返しました",
  },
  "网关拒绝授权或未能签发分身票据": {
    en: "Gateway denied authorization or failed to issue an agent ticket",
    ja: "Gateway が認証を拒否したか、エージェントチケットを発行できませんでした",
  },
  "无法确认网关分身或实例身份，已拒绝连接": {
    en: "Could not verify Gateway agent or instance identity; connection refused",
    ja: "Gateway のエージェントまたはインスタンス識別を確認できないため接続を拒否しました",
  },
  "网关连接已断开，执行结果可能未知，未自动重发": {
    en: "Gateway disconnected; execution outcome may be unknown (not resent automatically)",
    ja: "Gateway との接続が切断されました。実行結果が不明なため自動再送していません",
  },
  "网关未响应心跳": {
    en: "Gateway did not respond to heartbeat",
    ja: "Gateway がハートビートに応答しませんでした",
  },
  "当前版本已接入网关，但尚不支持此业务操作，未向 API 转发请求": {
    en: "This operation is not supported over Gateway and was not forwarded to HTTP API",
    ja: "この操作は現在の Gateway 接続では未対応のため、API へ転送されませんでした",
  },
  "此操作需要启用 Native Gateway 连接": {
    en: "This operation requires a Native Gateway connection",
    ja: "この操作には Native Gateway 接続が必要です",
  },
  "单独操作子代理需要本轮的 Native Gateway 连接": {
    en: "Controlling an individual subagent requires this turn's Native Gateway connection",
    ja: "サブエージェントの個別操作にはこのターンの Native Gateway 接続が必要です",
  },
  "请求超时": {
    en: "Request timed out",
    ja: "リクエストがタイムアウトしました",
  },
  "请求超时，执行结果尚未确认，未自动重发": {
    en: "Request timed out; execution outcome is unconfirmed (not resent automatically)",
    ja: "リクエストがタイムアウトしました。実行結果が未確認のため自動再送していません",
  },
  "Hermes 返回了错误事件": {
    en: "Hermes returned an error event",
    ja: "Hermes がエラーイベントを返しました",
  },
  "Hermes 没有返回 run_id": {
    en: "Hermes did not return a run_id",
    ja: "Hermes から run_id が返されませんでした",
  },
  "事件流在任务结束前意外断开": {
    en: "Event stream disconnected unexpectedly before the run finished",
    ja: "タスク完了前にイベントストリームが予期せず切断されました",
  },
  "响应流在终态前断开，执行结果尚未确认": {
    en: "Response stream disconnected before completion; outcome unconfirmed",
    ja: "応答ストリームが完了前に切断されました。実行結果は未確認です",
  },
  "响应流意外断开，未收到任何内容": {
    en: "Response stream disconnected unexpectedly before any output arrived",
    ja: "応答を受信する前にストリームが予期せず切断されました",
  },
  "工具执行出错": {
    en: "Tool execution failed",
    ja: "ツールの実行中にエラーが発生しました",
  },
  "节点已切换，请重新检测": {
    en: "Node changed. Run the check again.",
    ja: "ノードが切り替わりました。再度診断してください。",
  },

  // Session permissions, admission, stop, steer, approval, clarify
  "此会话只读，不能在原会话提交": {
    en: "This conversation is read-only and cannot accept new messages",
    ja: "この会話は閲覧専用のため送信できません",
  },
  "只读会话无法续聊": {
    en: "Cannot continue in a read-only conversation",
    ja: "閲覧専用の会話では続行できません",
  },
  "只读会话无法解锁": {
    en: "Read-only conversations cannot be unlocked",
    ja: "閲覧専用の会話はロック解除できません",
  },
  "只读会话无法压缩": {
    en: "Read-only conversations cannot be compacted",
    ja: "閲覧専用の会話は圧縮できません",
  },
  "只读会话无法在服务端派生分支": {
    en: "Read-only conversations cannot be branched on the server",
    ja: "閲覧専用の会話はサーバー側で分岐できません",
  },
  "没有权限执行此操作": {
    en: "Permission denied for this operation",
    ja: "この操作を実行する権限がありません",
  },
  "服务端不支持此操作": {
    en: "The server does not support this operation",
    ja: "サーバーはこの操作に対応していません",
  },
  "服务端拒绝了请求": {
    en: "The server rejected the request",
    ja: "サーバーがリクエストを拒否しました",
  },
  "网关无法访问会话存储，请在原节点核实": {
    en: "Gateway cannot access session storage. Check the original node.",
    ja: "Gateway がセッション保存先にアクセスできません。元のノードで確認してください。",
  },
  "网关未找到可访问的目标，请核实原分身和会话": {
    en: "Target session or agent was not found on the Gateway",
    ja: "対象のエージェントまたはセッションが Gateway で見つかりませんでした",
  },
  "上次执行结果未知，请重新打开会话核实": {
    en: "Previous turn outcome is unknown. Reopen the conversation to verify.",
    ja: "前回の実行結果が不明です。会話を再度開いて確認してください。",
  },
  "上次执行结果未知，未发送新消息": {
    en: "Previous turn outcome is unknown; message was not sent",
    ja: "前回の実行結果が不明なためメッセージを送信しませんでした",
  },
  "该轮执行结果未知": {
    en: "Execution outcome for this turn is unknown",
    ja: "このターンの実行結果は不明です",
  },
  "存在结果未知的轮次，请先核实": {
    en: "A turn has an unknown outcome. Verify it before continuing.",
    ja: "結果不明のターンがあります。先に確認してください。",
  },
  "轮次结果未知，未自动重发": {
    en: "Turn outcome is unknown (not resent automatically)",
    ja: "ターンの結果が不明なため自動再送していません",
  },
  "会话正在运行，请稍后操作": {
    en: "Conversation is currently running. Try again after it finishes.",
    ja: "会話が実行中です。完了後に操作してください。",
  },
  "会话已变化，请重新打开后核实": {
    en: "Conversation state changed. Reopen it to verify.",
    ja: "会話の状態が変化しました。開き直して確認してください。",
  },
  "会话状态已变化": {
    en: "Conversation state changed",
    ja: "会話の状態が変化しました",
  },
  "会话标识为空": {
    en: "Session ID is empty",
    ja: "セッション ID が空です",
  },
  "目标渠道需要重新认证，请先在 Hermes 中登录或选择其他渠道": {
    en: "Provider requires re-authentication. Sign in via Hermes or choose another provider.",
    ja: "プロバイダーの再認証が必要です。Hermes でログインするか別のプロバイダーを選択してください。",
  },
  "无法使用所选渠道或模型，请核对渠道和模型名称": {
    en: "Selected provider or model is unavailable. Check the provider and model name.",
    ja: "選択したプロバイダーまたはモデルを使用できません。名前を確認してください。",
  },
  "当前没有正在运行的任务": {
    en: "No active task is currently running",
    ja: "現在実行中のタスクはありません",
  },
  "正在恢复，不能中止": {
    en: "Restore in progress; cannot stop now",
    ja: "復元処理中のため停止できません",
  },
  "正在恢复，未发送消息": {
    en: "Restore in progress; message was not sent",
    ja: "復元処理中のためメッセージを送信しませんでした",
  },
  "该请求正在执行": {
    en: "This request is already running",
    ja: "このリクエストはすでに実行中です",
  },
  "任务尚未建立插话通道": {
    en: "Steering channel is not ready for this task yet",
    ja: "このタスクはまだ追加指示を受け付けられません",
  },
  "任务尚未建连": {
    en: "Task connection is not established yet",
    ja: "タスク接続がまだ確立されていません",
  },
  "服务端未确认接收插话": {
    en: "Server did not confirm the follow-up instruction",
    ja: "サーバーが追加指示の受信を確認しませんでした",
  },
  "有插话未送达": {
    en: "A follow-up instruction was not delivered",
    ja: "送信されなかった追加指示があります",
  },
  "本轮尚在排队，插话已退回草稿": {
    en: "Turn is still queued; follow-up was returned to your draft",
    ja: "このターンは待機中のため、追加指示を下書きに戻しました",
  },
  "本轮未确认插话，文字已退回草稿": {
    en: "Follow-up was not confirmed; text was returned to your draft",
    ja: "追加指示が確認されなかったため、テキストを下書きに戻しました",
  },
  "上次关闭时未确认送达": {
    en: "Delivery unconfirmed before previous close",
    ja: "前回の終了時に送信結果を確認できませんでした",
  },
  "轮次标识不匹配": {
    en: "Turn identifier mismatch",
    ja: "ターン識別子が一致しません",
  },
  "停止回执与当前轮次不匹配": {
    en: "Stop receipt did not match the active turn",
    ja: "停止応答が現在のターンと一致しません",
  },
  "审批与当前任务不匹配": {
    en: "Approval request does not match the active task",
    ja: "承認リクエストが現在のタスクと一致しません",
  },
  "澄清请求与当前任务不匹配": {
    en: "Clarification request does not match the active task",
    ja: "確認リクエストが現在のタスクと一致しません",
  },
  "审批已失效": {
    en: "Approval request has expired",
    ja: "承認リクエストの有効期限が切れました",
  },
  "审批已失效或已在其他端处理": {
    en: "Approval expired or was already handled elsewhere",
    ja: "承認の期限が切れたか、別の端末で処理済みです",
  },
  "审批已处理或已失效": {
    en: "Approval was already handled or expired",
    ja: "承認は処理済みか期限切れです",
  },
  "此审批不允许该选项": {
    en: "This option is not permitted for this approval request",
    ja: "この承認リクエストではその選択肢を使用できません",
  },
  "请至少勾选一项要批准的定时任务": {
    en: "Select at least one scheduled task to allow",
    ja: "許可する定期タスクを少なくとも 1 件選択してください",
  },
  "勾选的定时任务索引无效": {
    en: "Invalid scheduled task selection index",
    ja: "選択された定期タスクのインデックスが無効です",
  },
  "澄清请求已失效": {
    en: "Clarification request has expired",
    ja: "確認リクエストの有効期限が切れました",
  },
  "澄清请求已失效或已在其他端处理": {
    en: "Clarification expired or was already handled elsewhere",
    ja: "確認リクエストの期限が切れたか、別の端末で処理済みです",
  },
  "澄清请求已处理或已失效": {
    en: "Clarification was already handled or expired",
    ja: "確認リクエストは処理済みか期限切れです",
  },
  "当前 HTTP 节点不支持在线回答澄清请求，请停止本轮后补充说明": {
    en: "This HTTP endpoint cannot answer clarification prompts inline. Stop the turn and send a follow-up.",
    ja: "この HTTP ノードでは確認質問に直接回答できません。停止してから補足を送ってください。",
  },
  "本次最多可上传 10 张图片": {
    en: "Up to 10 images can be uploaded per turn",
    ja: "1 回に送信できる画像は最大 10 枚です",
  },
  "图片数据无效": {
    en: "Invalid image data",
    ja: "画像データが無効です",
  },
  "服务端未确认图片上传": {
    en: "Server did not confirm image upload",
    ja: "サーバーが画像のアップロードを確認しませんでした",
  },
  "当前会话尚未确定具体模型，请先在算力透镜 (⌘M) 选择模型后再调节思考强度": {
    en: "Select a model in Compute Lens (⌘M) before adjusting reasoning effort for this session",
    ja: "このセッションの思考強度を変更する前に、モデル選択 (⌘M) でモデルを指定してください",
  },
  "会话事件已中断，请重新打开会话核实结果，未重发": {
    en: "Session events interrupted. Reopen the conversation to verify (not resent).",
    ja: "セッションイベントが中断されました。会話を再度開いて確認してください（未再送）。",
  },
  "正文流出现缺口，请重新打开会话核实": {
    en: "Detected a gap in the response stream. Reopen the conversation to verify.",
    ja: "応答ストリームに欠落が発生しました。会話を再度開いて確認してください。",
  },
  "会话执行失败": {
    en: "Session execution failed",
    ja: "セッションの実行に失敗しました",
  },
  "此轮执行失败": {
    en: "Turn execution failed",
    ja: "このターンの実行に失敗しました",
  },
  "节点已切换，请重新打开会话": {
    en: "Node changed. Reopen the conversation.",
    ja: "ノードが切り替わりました。会話を再度開いてください。",
  },
  "节点已切换，消息没有发出": {
    en: "Node changed; message was not sent",
    ja: "ノードが切り替わったためメッセージを送信しませんでした",
  },
  "节点或分身已变化": {
    en: "Node or agent changed",
    ja: "ノードまたはエージェントが変更されました",
  },
  "请等待当前操作结束": {
    en: "Wait for the current operation to finish",
    ja: "現在の操作が完了するまでお待ちください",
  },
  "请等待当前回答结束": {
    en: "Wait for the current reply to finish",
    ja: "現在の応答が完了するまでお待ちください",
  },
  "当前连接不支持会话模型切换": {
    en: "This connection does not support per-session model switching",
    ja: "現在の接続はセッション単位のモデル切り替えに対応していません",
  },
  "正在处理其他操作，不能压缩": {
    en: "Another operation is in progress; cannot compact now",
    ja: "他の操作を処理中のため圧縮できません",
  },
  "上下文无需压缩": {
    en: "Context does not need compaction",
    ja: "コンテキストの圧縮は不要です",
  },
  "已压缩当前会话的上下文": {
    en: "Compacted conversation context",
    ja: "現在の会話コンテキストを圧縮しました",
  },
  "服务端未确认压缩完成，请检查原会话": {
    en: "Server did not confirm compaction. Check the conversation.",
    ja: "サーバーで圧縮完了を確認できませんでした。会話を確認してください。",
  },

  // Skills, Memory, Routines, Agents & Subagents
  "变更已保存，网关热刷新未确认，请核对运行态技能目录": {
    en: "Changes saved, but Gateway live reload was not confirmed. Check active skills.",
    ja: "変更を保存しましたが、Gateway の再読み込みを確認できませんでした。スキル一覧を確認してください。",
  },
  "当前连接不支持此技能操作": {
    en: "This connection does not support this skill operation",
    ja: "現在の接続はこのスキル操作に対応していません",
  },
  "节点已变化，请重新打开技能库": {
    en: "Node changed. Reopen the skill library.",
    ja: "ノードが変更されました。スキルライブラリを開き直してください。",
  },
  "节点配置已变化，请重新打开技能库": {
    en: "Node configuration changed. Reopen the skill library.",
    ja: "ノード設定が変更されました。スキルライブラリを開き直してください。",
  },
  "无法连接技能目录": {
    en: "Could not connect to the skill catalog",
    ja: "スキル一覧に接続できませんでした",
  },
  "技能目录格式错误": {
    en: "Invalid skill catalog format",
    ja: "スキル一覧の形式が不正です",
  },
  "读取远端技能目录超时": {
    en: "Timed out loading remote skills",
    ja: "リモートスキルの読み込みがタイムアウトしました",
  },
  "未找到 Hermes CLI": {
    en: "Hermes CLI not found",
    ja: "Hermes CLI が見つかりません",
  },
  "无法执行 Hermes 命令": {
    en: "Could not execute Hermes CLI command",
    ja: "Hermes コマンドを実行できませんでした",
  },
  "命令超时，结果未确认，请重新扫描后核实": {
    en: "Command timed out; outcome unconfirmed. Rescan to verify.",
    ja: "コマンドがタイムアウトしました。再スキャンして結果を確認してください。",
  },
  "ClawHub 来源已停用，请改用 GitHub owner/repo/skill": {
    en: "ClawHub is deprecated. Use GitHub owner/repo/skill instead.",
    ja: "ClawHub は廃止されました。GitHub の owner/repo/skill を使用してください。",
  },
  "文件已变化，请重新读取后再操作": {
    en: "File changed on disk. Reload it before saving.",
    ja: "ファイルが変更されています。再読み込みしてから操作してください。",
  },
  "文件超过 2 MiB": {
    en: "File exceeds 2 MiB",
    ja: "ファイルサイズが 2 MiB を超えています",
  },
  "Hermes 必需技能": {
    en: "Required by Hermes",
    ja: "Hermes の必須スキルです",
  },
  "只可删除来源和路径均已确认的自建或 Hub 技能": {
    en: "Only verified custom or Hub skills can be deleted",
    ja: "削除できるのは保存先が確認されたカスタムまたは Hub スキルのみです",
  },
  "编辑时不能改变技能代号": {
    en: "Skill name cannot be changed while editing",
    ja: "編集時にスキル識別子は変更できません",
  },
  "技能已存在或名称保留": {
    en: "Skill already exists or name is reserved",
    ja: "同名のスキルが存在するか予約済みの名前です",
  },
  "节点已变化，请重新打开档案台": {
    en: "Node changed. Reopen the Agent Inspector.",
    ja: "ノードが変更されました。エージェント管理台を開き直してください。",
  },
  "节点 SSH 配置已变化，请重新打开档案台": {
    en: "Node SSH settings changed. Reopen the Agent Inspector.",
    ja: "ノードの SSH 設定が変更されました。管理台を開き直してください。",
  },
  "仅允许本机直连或已配置 SSH 的节点管理记忆，请重新打开档案台": {
    en: "Memory management requires a direct local node or an SSH-configured node. Reopen the Inspector.",
    ja: "長期記憶の管理にはローカル直結または SSH 設定済みノードが必要です。管理台を開き直してください。",
  },
  "远端 API 模式暂不支持直读磁盘记忆文件，可在对话中直接要求 Hermes 更新或忘掉某条记忆。": {
    en: "Remote HTTP API mode cannot read memory files on disk directly. Ask Hermes in chat to update or forget memories.",
    ja: "リモート HTTP API モードではディスク上の記憶ファイルを直接読み込めません。チャットで記憶の更新を指示してください。",
  },
  "记忆文件正在使用或无法加锁，请稍后重试": {
    en: "Memory file is busy or locked. Try again shortly.",
    ja: "記憶ファイルが使用中かロックできません。しばらくしてから再試行してください。",
  },
  "记忆路径不可用，请检查分身、权限和文件链接": {
    en: "Memory file path is unavailable. Check agent paths, permissions, and symlinks.",
    ja: "記憶ファイルのパスを利用できません。権限とシンボリックリンクを確認してください。",
  },
  "读取或保存远端记忆超时，结果尚未确认": {
    en: "Remote memory operation timed out; outcome unconfirmed",
    ja: "リモート記憶ファイルの読み書きがタイムアウトしました",
  },
  "远端节点未能安全访问记忆目录，请检查 SSH 连接与分身路径": {
    en: "Could not access remote memory directory over SSH. Check SSH access and agent path.",
    ja: "SSH 経由でリモートの記憶ディレクトリにアクセスできませんでした。接続とパスを確認してください。",
  },
  "只有本机直连的网关支持管理本机的专家分身，远端节点请在服务器上用 hermes profile 管理": {
    en: "Managing agents requires a local Gateway connection. On remote nodes, run `hermes profile` on the server.",
    ja: "エージェントの作成・編集はローカル Gateway のみ対応しています。リモートではサーバー上で `hermes profile` を実行してください。",
  },
  "默认主分身不能删除": {
    en: "The default primary agent cannot be deleted",
    ja: "デフォルトのメインエージェントは削除できません",
  },
  "default 的 SOUL.md 不能清空": {
    en: "The default agent's SOUL.md cannot be emptied",
    ja: "default エージェントの SOUL.md は空にできません",
  },
  "default 的 SOUL.md 不能清空；想停用它请直接编辑 ~/.hermes/SOUL.md": {
    en: "The default agent's SOUL.md cannot be cleared here; edit ~/.hermes/SOUL.md directly if needed",
    ja: "default の SOUL.md は空にできません。無効化する場合は ~/.hermes/SOUL.md を直接編集してください",
  },
  "网关未确认任务操作，请刷新原分身的任务表核实": {
    en: "Gateway did not confirm the routine change. Refresh the task list to verify.",
    ja: "Gateway で定期タスクの操作を確認できませんでした。一覧を更新して確認してください。",
  },
  "目标分身的任务表中没有此任务，请刷新后重试": {
    en: "Routine was not found under this agent. Refresh and try again.",
    ja: "対象エージェントの一覧にこのタスクが見つかりません。更新して再試行してください。",
  },
  "该网关不支持此任务操作": {
    en: "This Gateway does not support this routine operation",
    ja: "この Gateway はこのタスク操作に対応していません",
  },
  "名称、时间与任务指令不能为空": {
    en: "Name, schedule, and prompt cannot be empty",
    ja: "名前、スケジュール、指示内容は空にできません",
  },
  "当前网关节点未配置本机 CLI 或 SSH 通道，无法触发立即运行": {
    en: "Immediate execution requires local Hermes CLI or an SSH tunnel on this Gateway node",
    ja: "今すぐ実行するにはローカル Hermes CLI または SSH トンネル設定が必要です",
  },
  "触发例行任务超时，请刷新任务表核实": {
    en: "Routine trigger timed out. Refresh the list to check status.",
    ja: "定期タスクの実行要求がタイムアウトしました。一覧を更新して確認してください。",
  },
  "远端触发例行任务超时，请刷新任务表核实": {
    en: "Remote routine trigger timed out. Refresh the list to check status.",
    ja: "リモートの定期タスク実行要求がタイムアウトしました。一覧を更新して確認してください。",
  },
  "当前服务端版本不支持管理定时任务": {
    en: "This server version does not support scheduled routines",
    ja: "このサーバーバージョンは定期タスク管理に対応していません",
  },
  "当前节点没有启用定时任务接口": {
    en: "Scheduled routines API is not enabled on this node",
    ja: "このノードでは定期タスク API が有効になっていません",
  },
  "子代理或父轮次状态已变化，未发送": {
    en: "Subagent or parent turn state changed; not sent",
    ja: "サブエージェントまたは親ターンの状態が変化したため送信しませんでした",
  },
  "操作结果不明，请核实子代理状态，未自动重发": {
    en: "Subagent action outcome unknown; check status (not resent)",
    ja: "操作結果が不明です。サブエージェントの状態を確認してください（未再送）",
  },
  "暂时无法读取子代理日志": {
    en: "Subagent log is currently unavailable",
    ja: "現在サブエージェントのログを読み込めません",
  },
  "插话不能为空或超过 8 KiB": {
    en: "Follow-up cannot be empty or exceed 8 KiB",
    ja: "追加指示は空欄または 8 KiB 超にはできません",
  },
  "请等待上一次操作的回执": {
    en: "Wait for the previous operation to complete",
    ja: "前回の操作の完了をお待ちください",
  },
  "网关拒绝了子代理操作": {
    en: "Gateway rejected the subagent operation",
    ja: "Gateway がサブエージェント操作を拒否しました",
  },

  // Workspace references, Checkpoints, Config, Keychain & Local artifacts
  "请用 /cwd 显式绑定允许访问的绝对工作目录": {
    en: "Bind an explicit absolute working directory with /cwd first",
    ja: "/cwd でアクセスを許可する絶対パスの作業ディレクトリを指定してください",
  },
  "工作目录不可访问": {
    en: "Working directory is not accessible",
    ja: "作業ディレクトリにアクセスできません",
  },
  "工作目录不可访问或受保护": {
    en: "Working directory is inaccessible or protected",
    ja: "作業ディレクトリにアクセスできないか保護されています",
  },
  "路径受保护或格式无效": {
    en: "Path is protected or invalid",
    ja: "パスが保護されているか形式が無効です",
  },
  "受保护或不存在的路径": {
    en: "Path is protected or does not exist",
    ja: "保護されているか存在しないパスです",
  },
  "文件超过 120KB": {
    en: "Referenced file exceeds 120 KB",
    ja: "参照ファイルが 120KB を超えています",
  },
  "引用总量超过 240KB，已跳过部分内容": {
    en: "Total references exceeded 240 KB; some files were skipped",
    ja: "参照の合計が 240KB を超えたため一部をスキップしました",
  },
  "没有可引用的 Git 变更": {
    en: "No uncommitted Git changes to reference",
    ja: "参照できる Git の変更がありません",
  },
  "远端工作区不可访问，请核对绝对路径、SSH 权限及 Python 3": {
    en: "Remote workspace is inaccessible. Check the absolute path, SSH access, and Python 3.",
    ja: "リモート作業領域にアクセスできません。絶対パス、SSH 権限、Python 3 を確認してください。",
  },
  "远端会话目录与 /cwd 不一致，请绑定该会话实际工作目录": {
    en: "Remote session directory differs from /cwd. Bind the session's actual working directory.",
    ja: "リモートセッションのディレクトリが /cwd と一致しません。実際の作業ディレクトリを指定してください。",
  },
  "远端会话未确认使用当前分身的宿主机终端，不能引用文件": {
    en: "Remote session is not confirmed on the host terminal; workspace references are blocked",
    ja: "リモートセッションのホスト端末を確認できないためファイルを参照できません",
  },
  "会话未确认使用本机终端，未发送工作区引用": {
    en: "Session is not using the local host terminal; workspace references were blocked",
    ja: "ローカル端末の使用を確認できないためワークスペース参照を送信しませんでした",
  },
  "当前节点不能安全接收本机工作区引用": {
    en: "This node cannot safely receive local workspace references",
    ja: "現在のノードにはローカルのワークスペース参照を安全に送信できません",
  },
  "SSH 工作区或节点已变化，消息没有发出": {
    en: "SSH workspace or node changed; message was not sent",
    ja: "SSH ワークスペースまたはノードが変更されたため送信しませんでした",
  },
  "没有可安全引用的远端文件或 Git 变更，未发送": {
    en: "No readable remote files or Git changes could be referenced; message was not sent",
    ja: "参照可能なリモートファイルまたは Git 変更がないため送信しませんでした",
  },
  "网关未启用检查点": {
    en: "Checkpoints are not enabled on the Gateway",
    ja: "Gateway でチェックポイントが有効になっていません",
  },
  "网关未能生成差异": {
    en: "Gateway could not generate a diff",
    ja: "Gateway が差分を生成できませんでした",
  },
  "检查点已不可用，请重新加载": {
    en: "Checkpoint is no longer available. Reload checkpoints.",
    ja: "チェックポイントが利用できなくなりました。再読み込みしてください。",
  },
  "差异已变化，未恢复。请重新预览": {
    en: "Diff changed since preview; restore aborted. Preview again.",
    ja: "差分が変化したため復元しませんでした。再度プレビューしてください。",
  },
  "连接、会话或工作区已变化，请重新打开检查点": {
    en: "Connection, session, or workspace changed. Reopen checkpoints.",
    ja: "接続・セッション・作業領域が変化しました。チェックポイントを開き直してください。",
  },
  "会话正在运行或有未决操作，不能恢复": {
    en: "Cannot restore while the conversation is running or has pending actions",
    ja: "会話の実行中または保留中の操作があるため復元できません",
  },
  "正在生成，不能恢复": {
    en: "Cannot restore while generating a reply",
    ja: "応答の生成中は復元できません",
  },
  "正在生成、压缩或恢复，请稍后重试": {
    en: "Conversation is generating, compacting, or restoring. Try again shortly.",
    ja: "生成・圧縮・復元の処理中です。しばらくしてから再試行してください。",
  },
  "请等待当前对话结束后再修改节点": {
    en: "Wait for the active conversation to finish before editing nodes",
    ja: "ノードを変更する前に現在の応答が完了するまでお待ちください",
  },
  "请等待当前对话流结束后再修改节点配置": {
    en: "Wait for the active stream to finish before modifying node settings",
    ja: "ノード設定を変更する前に現在のストリーム完了をお待ちください",
  },
  "服务地址必须是合法的 HTTP(S) URL": {
    en: "Base URL must be a valid HTTP(S) URL",
    ja: "接続先 URL は有効な HTTP(S) URL である必要があります",
  },
  "请使用不含凭据、查询参数或片段的 HTTP(S) 服务地址": {
    en: "Use an HTTP(S) URL without embedded credentials, query parameters, or fragments",
    ja: "認証情報、クエリパラメータ、フラグメントを含まない HTTP(S) URL を指定してください",
  },
  "节点代号只允许 1–48 位字母、数字、连字符或下划线": {
    en: "Node ID must be 1–48 letters, digits, hyphens, or underscores",
    ja: "ノード ID は 1〜48 文字の英数字・ハイフン・アンダースコアのみ使用できます",
  },
  "节点名称不能为空": {
    en: "Node display name cannot be empty",
    ja: "ノードの表示名は空にできません",
  },
  "节点代号已存在": {
    en: "A node with this ID already exists",
    ja: "このノード ID はすでに存在します",
  },
  "不能删除当前节点或最后一个节点": {
    en: "Cannot delete the active node or the last remaining node",
    ja: "接続中のノードまたは最後のノードは削除できません",
  },
  "更改地址或隧道时请清空密钥或提供新密钥": {
    en: "Clear the existing API key or enter a new key when changing URL or SSH tunnel",
    ja: "URL または SSH トンネルを変更する場合は、既存のキーを消去するか新しいキーを入力してください",
  },
  "仅本机直连节点支持预览本地文件": {
    en: "Local file preview is only available on direct local nodes",
    ja: "ローカルファイルのプレビューはローカル直結ノードのみ対応しています",
  },
  "文件不存在、已变更或受保护": {
    en: "File does not exist, changed, or is protected",
    ja: "ファイルが存在しないか、変更または保護されています",
  },
  "无法启动 macOS 预览或 Finder": {
    en: "Could not launch macOS Quick Look or Finder",
    ja: "macOS クイックルックまたは Finder を起動できませんでした",
  },
  "无法写入下载目录，请检查权限和可用空间": {
    en: "Could not write to Downloads. Check permissions and disk space.",
    ja: "ダウンロードフォルダに書き込めません。権限と空き容量を確認してください。",
  },
  "请在下载目录中查看导出文件": {
    en: "Look for the exported file in Downloads.",
    ja: "書き出したファイルは「ダウンロード」でご確認ください。",
  },
};

type PatternRule = {
  pattern: RegExp;
  en: (...groups: string[]) => string;
  ja: (...groups: string[]) => string;
};

const PATTERN_RULES: PatternRule[] = [
  {
    pattern: /^API Key 认证失败 \(([^)]+)\)$/,
    en: (code) => `API key authentication failed (${code})`,
    ja: (code) => `API キー認証に失敗しました (${code})`,
  },
  {
    pattern: /^\/health 返回 HTTP (\d+)$/,
    en: (code) => `/health returned HTTP ${code}`,
    ja: (code) => `/health が HTTP ${code} を返しました`,
  },
  {
    pattern: /^Hermes 不可达: (.+)$/,
    en: (detail) => `Hermes unreachable: ${translateSubReason(detail, "en")}`,
    ja: (detail) => `Hermes に到達できません: ${translateSubReason(detail, "ja")}`,
  },
  {
    pattern: /^无法连接 \((.+)\)$/,
    en: (root) => `Connection failed (${root})`,
    ja: (root) => `接続できません (${root})`,
  },
  {
    pattern: /^请求失败 \((.+)\)$/,
    en: (root) => `Request failed (${root})`,
    ja: (root) => `リクエストに失敗しました (${root})`,
  },
  {
    pattern: /^Hermes 返回 HTTP (\d+)(?:: ([\s\S]+))?$/,
    en: (code, detail) => (detail ? `Hermes returned HTTP ${code}: ${detail}` : `Hermes returned HTTP ${code}`),
    ja: (code, detail) => (detail ? `Hermes が HTTP ${code} を返しました: ${detail}` : `Hermes が HTTP ${code} を返しました`),
  },
  {
    pattern: /^请求 (\S+) 失败: (.+)$/,
    en: (path, err) => `Request to ${path} failed: ${translateSubReason(err, "en")}`,
    ja: (path, err) => `${path} へのリクエストに失敗しました: ${translateSubReason(err, "ja")}`,
  },
  {
    pattern: /^订阅 (\S+) 失败: (.+)$/,
    en: (path, err) => `Subscribing to ${path} failed: ${translateSubReason(err, "en")}`,
    ja: (path, err) => `${path} の購読に失敗しました: ${translateSubReason(err, "ja")}`,
  },
  {
    pattern: /^SSE 流中断: (.+)$/,
    en: (err) => `SSE stream interrupted: ${translateSubReason(err, "en")}`,
    ja: (err) => `SSE ストリームが中断されました: ${translateSubReason(err, "ja")}`,
  },
  {
    pattern: /^停止远端任务失败: (.+)$/,
    en: (err) => `Failed to stop remote task: ${translateSubReason(err, "en")}`,
    ja: (err) => `リモートタスクの停止に失敗しました: ${translateSubReason(err, "ja")}`,
  },
  {
    pattern: /^提交审批结果失败: (.+)$/,
    en: (err) => `Failed to submit approval: ${translateSubReason(err, "en")}`,
    ja: (err) => `承認結果の送信に失敗しました: ${translateSubReason(err, "ja")}`,
  },
  {
    pattern: /^提交澄清回答失败: (.+)$/,
    en: (err) => `Failed to submit clarification answer: ${translateSubReason(err, "en")}`,
    ja: (err) => `確認回答の送信に失敗しました: ${translateSubReason(err, "ja")}`,
  },
  {
    pattern: /^插话失败: (.+)$/,
    en: (err) => `Failed to send follow-up: ${translateSubReason(err, "en")}`,
    ja: (err) => `追加指示の送信に失敗しました: ${translateSubReason(err, "ja")}`,
  },
  {
    pattern: /^网关未启用多路复用（\/p\/(\S+) 返回 404）[\s\S]*$/,
    en: (bot) =>
      `Gateway multiplex is off (/p/${bot} returned 404). Enable multiplex_profiles in the Agents panel or ~/.hermes/config.yaml and restart hermes gateway.`,
    ja: (bot) =>
      `Gateway のマルチプレクスが無効です（/p/${bot} が 404）。エージェント管理台または ~/.hermes/config.yaml で gateway.multiplex_profiles: true を設定し、再起動してください。`,
  },
  {
    pattern: /^分身 @(\S+) 拒绝了这把 API Key[\s\S]*HTTP (\d+)$/,
    en: (bot, code) =>
      `Agent @${bot} rejected this API key (HTTP ${code}). Check [profiles.bot_keys] in config.toml.`,
    ja: (bot, code) =>
      `エージェント @${bot} がこの API キーを拒否しました (HTTP ${code})。config.toml の [profiles.bot_keys] を確認してください。`,
  },
  {
    pattern: /^分身 @(\S+) (不存在|已存在)$/,
    en: (bot, state) => (state === "已存在" ? `Agent @${bot} already exists` : `Agent @${bot} does not exist`),
    ja: (bot, state) => (state === "已存在" ? `エージェント @${bot} はすでに存在します` : `エージェント @${bot} は存在しません`),
  },
  {
    pattern: /^技能目录不可用 · HTTP (\d+)$/,
    en: (code) => `Skill catalog unavailable · HTTP ${code}`,
    ja: (code) => `スキル一覧を利用できません · HTTP ${code}`,
  },
  {
    pattern: /^获取会话失败 \(HTTP (\d+)\)$/,
    en: (code) => `Failed to fetch sessions (HTTP ${code})`,
    ja: (code) => `セッションの取得に失敗しました (HTTP ${code})`,
  },
  {
    pattern: /^([^\n]+) 已被更新。请保留你的修改，重新读取后再合并。$/,
    en: (name) => `${name} was updated externally. Copy your changes, reload, and merge.`,
    ja: (name) => `${name} が外部で更新されました。変更を控えてから再読み込みしてマージしてください。`,
  },
  {
    pattern: /^(读取|写入|清理) macOS 钥匙串失败：访问被拒绝或取消$/,
    en: (op) => `macOS Keychain ${op === "读取" ? "read" : op === "写入" ? "write" : "cleanup"} failed: access denied or cancelled`,
    ja: (op) => `macOS キーチェーンの${op === "读取" ? "読み取り" : op === "写入" ? "書き込み" : "削除"}に失敗しました：アクセスが拒否またはキャンセルされました`,
  },
];

function translateSubReason(text: string, locale: "en" | "ja"): string {
  const trimmed = text.trim();
  if (trimmed === "无法连接") return locale === "en" ? "connection refused" : "接続できません";
  const exact = EXACT_ERRORS[trimmed];
  if (exact) return exact[locale];
  for (const rule of PATTERN_RULES) {
    const m = rule.pattern.exec(trimmed);
    if (m) return rule[locale](...m.slice(1));
  }
  return text;
}

const CODE_FALLBACKS: Record<string, TranslationPair> = {
  unauthorized: {
    en: "Authentication failed. Check your API key or Gateway permissions.",
    ja: "認証に失敗しました。API キーまたは Gateway の権限を確認してください。",
  },
  session_read_only: {
    en: "This conversation is read-only.",
    ja: "この会話は閲覧専用です。",
  },
  read_only: {
    en: "This conversation is read-only.",
    ja: "この会話は閲覧専用です。",
  },
  session_busy: {
    en: "Conversation is currently running. Try again after it finishes.",
    ja: "会話が実行中です。完了後に操作してください。",
  },
  unknown_execution: {
    en: "Previous turn outcome is unknown. Reopen the conversation to verify.",
    ja: "前回の実行結果が不明です。会話を再度開いて確認してください。",
  },
};

const HAS_CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;

/**
 * Localize common Chinese backend error messages for English and Japanese UIs
 * while leaving zh-CN and unknown third-party / server diagnostic strings intact.
 */
export function localizeBackendError(
  rawMessage: string,
  locale: ResolvedLocale,
  code?: string | null,
): string {
  if (!rawMessage || locale === "zh-CN") return rawMessage;
  const trimmed = rawMessage.trim();
  const exact = EXACT_ERRORS[trimmed];
  if (exact) return exact[locale];
  for (const rule of PATTERN_RULES) {
    const match = rule.pattern.exec(trimmed);
    if (match) return rule[locale](...match.slice(1));
  }
  // Keychain suffix attachments (e.g. "...。本机钥匙串里没有该节点的密钥，请编辑节点并填写")
  const keychainMissingIdx = trimmed.indexOf("。本机钥匙串里没有该节点的密钥");
  if (keychainMissingIdx >= 0) {
    const prefix = localizeBackendError(trimmed.slice(0, keychainMissingIdx), locale);
    return locale === "en"
      ? `${prefix}. No API key found in macOS Keychain for this node; edit the node to enter one.`
      : `${prefix}。キーチェーンにこのノードのキーがありません。ノードを編集して入力してください。`;
  }
  const normalizedCode = code?.trim().toLowerCase();
  if (normalizedCode && HAS_CJK.test(trimmed) && CODE_FALLBACKS[normalizedCode]) {
    return CODE_FALLBACKS[normalizedCode][locale];
  }
  return rawMessage;
}
