use super::*;

// ---------- 序列化对齐前端类型 ----------

#[test]
fn stream_event_json_matches_frontend_types() {
    let cases = [
        (
            StreamEvent::Started {
                response_id: "resp_1".into(),
                run_id: None,
                session_id: None,
                supports_steer: None,
            },
            r#"{"type":"started","responseId":"resp_1","runId":null,"sessionId":null}"#,
        ),
        (
            StreamEvent::Started {
                response_id: String::new(),
                run_id: Some("run_abc".into()),
                session_id: Some("sess_9".into()),
                supports_steer: None,
            },
            r#"{"type":"started","responseId":"","runId":"run_abc","sessionId":"sess_9"}"#,
        ),
        (
            StreamEvent::ReasoningDelta { delta: "想一想".into(), summary_only: false },
            r#"{"type":"reasoning_delta","delta":"想一想"}"#,
        ),
        (
            StreamEvent::TextDelta { delta: "hi".into() },
            r#"{"type":"text_delta","delta":"hi"}"#,
        ),
        (
            StreamEvent::ToolCallStarted {
                call_id: "call_1".into(),
                name: "terminal".into(),
                arguments: "{}".into(),
            },
            r#"{"type":"tool_call_started","callId":"call_1","name":"terminal","arguments":"{}"}"#,
        ),
        (
            StreamEvent::ToolCallArgsDelta { call_id: "call_1".into(), delta: "{".into() },
            r#"{"type":"tool_call_args_delta","callId":"call_1","delta":"{"}"#,
        ),
        (
            StreamEvent::ToolCallFinished { call_id: "call_1".into(), output: "ok".into(), is_error: false },
            r#"{"type":"tool_call_finished","callId":"call_1","output":"ok"}"#,
        ),
        (
            StreamEvent::ApprovalRequested {
                choices: None,
                jobs: None,
                jobs_unsupported: false,
                run_id: "run_abc".into(),
                approval_id: "ap_1".into(),
                tool_name: "terminal".into(),
                command_preview: "rm -rf build".into(),
                detail: "{}".into(),
            },
            r#"{"type":"approval_requested","runId":"run_abc","approvalId":"ap_1","toolName":"terminal","commandPreview":"rm -rf build","detail":"{}"}"#,
        ),
        (
            StreamEvent::ApprovalResolved { approval_id: "ap_1".into(), choice: "once".into() },
            r#"{"type":"approval_resolved","approvalId":"ap_1","choice":"once"}"#,
        ),
        (
            StreamEvent::Usage { input_tokens: 12, output_tokens: 3, total_tokens: 15 },
            r#"{"type":"usage","inputTokens":12,"outputTokens":3,"totalTokens":15}"#,
        ),
        (
            StreamEvent::Completed { response_id: "resp_2".into(), run_id: None, session_id: None, incomplete: false, cancelled: false, warning: None, unsaved: false },
            r#"{"type":"completed","responseId":"resp_2","runId":null,"incomplete":false,"cancelled":false}"#,
        ),
        (
            StreamEvent::Completed {
                response_id: String::new(),
                run_id: Some("run_abc".into()),
                session_id: None,
                incomplete: true,
                cancelled: false,
                warning: None,
                unsaved: false,
            },
            r#"{"type":"completed","responseId":"","runId":"run_abc","incomplete":true,"cancelled":false}"#,
        ),
        // 没有会话 id 时不出 sessionId 字段；排队任务晚些才拿到的会话 id 和取消标记都要带到前端
        (
            StreamEvent::Completed {
                response_id: String::new(),
                run_id: Some("run_abc".into()),
                session_id: Some("sess_9".into()),
                incomplete: false,
                cancelled: true,
                warning: None,
                unsaved: false,
            },
            r#"{"type":"completed","responseId":"","runId":"run_abc","sessionId":"sess_9","incomplete":false,"cancelled":true}"#,
        ),
        (
            StreamEvent::Error { message: "出错了".into(), status: None, code: None },
            r#"{"type":"error","message":"出错了"}"#,
        ),
    ];
    for (event, expected) in cases {
        assert_eq!(serde_json::to_string(&event).unwrap(), expected);
    }
}

#[test]
fn connection_status_json_matches_frontend_type() {
    let healthy = ConnectionStatus {
        ok: true,
        latency_ms: Some(12),
        active_model: "hermes-agent".into(),
        error: None,
        capabilities: all_runs(),
    };
    assert_eq!(
        serde_json::to_string(&healthy).unwrap(),
        r#"{"ok":true,"latencyMs":12,"activeModel":"hermes-agent","error":null,"capabilities":{"supportsRuns":true,"supportsApprovals":true,"supportsSteer":true,"supportsSessionsApi":true,"supportsJobsApi":true}}"#
    );

    let down = node_down(
        &profile("http://127.0.0.1:8642"),
        "挂了".to_string(),
    );
    assert_eq!(
        serde_json::to_value(&down).unwrap(),
        json!({
            "ok": false, "latencyMs": null, "activeModel": "hermes-agent", "error": "挂了",
            "capabilities": {
                "supportsRuns": false, "supportsApprovals": false, "supportsSteer": false,
                "supportsSessionsApi": false, "supportsJobsApi": false
            }
        })
    );
}

#[test]
fn send_message_payload_accepts_images_and_optional_fields() {
    // 前端 invoke 传的是 camelCase
    let parsed: SendMessagePayload = serde_json::from_value(json!({
        "requestId": "req_1",
        "prompt": "你好",
        "images": [{ "name": "shot.png", "dataUrl": PNG }],
        "previousResponseId": null,
        "sessionKey": "sk_test",
        "workingDir": "~/repo",
        "modelOverride": "gpt-test",
        "providerOverride": "lab",
        "reasoningEffort": "high",
        "skillHint": "pdf-tools",
        "sessionId": "sess_1"
    }))
    .unwrap();
    assert_eq!(parsed.images[0].data_url, PNG);
    assert_eq!(parsed.session_id.as_deref(), Some("sess_1"));
    assert_eq!(parsed.model_override.as_deref(), Some("gpt-test"));
    assert_eq!(parsed.provider_override.as_deref(), Some("lab"));
    assert_eq!(parsed.reasoning_effort.as_deref(), Some("high"));

    // 这些可选字段缺省也能解析
    let minimal: SendMessagePayload =
        serde_json::from_value(json!({ "requestId": "req_2", "prompt": "你好", "sessionKey": "sk_test" }))
            .unwrap();
    assert!(minimal.images.is_empty());
    assert_eq!(minimal.session_id, None);
    assert_eq!(minimal.previous_response_id, None);
}

// ---------- 状态机：Responses ----------

#[test]
fn tracker_emits_started_once_and_completes_with_response_id() {
    let mut tracker = ResponseTracker::default();

    let events = continuing(&mut tracker, "", &json!({"type":"response.created","response":{"id":"resp_1"}}));
    assert_eq!(
        events,
        vec![StreamEvent::Started { response_id: "resp_1".into(), run_id: None, session_id: None, supports_steer: None }]
    );
    // 之后的状态事件不重复发 Started
    assert!(continuing(&mut tracker, "response.in_progress", &json!({"type":"response.in_progress","response":{"id":"resp_1"}})).is_empty());

    match handle(&mut tracker, "response.completed", &json!({"type":"response.completed","response":{"id":"resp_1","status":"completed"}})) {
        Step::Complete(events) => assert_eq!(
            events,
            vec![StreamEvent::Completed { response_id: "resp_1".into(), run_id: None, session_id: None, incomplete: false, cancelled: false, warning: None, unsaved: false }]
        ),
        step => panic!("应为 Complete，实际为 {step:?}"),
    }
}

#[test]
fn completed_carries_response_id_even_if_created_was_missed() {
    let mut tracker = ResponseTracker::default();
    match handle(&mut tracker, "", &json!({"id":"resp_late","type":"response.completed"})) {
        Step::Complete(events) => assert_eq!(
            events,
            vec![StreamEvent::Completed { response_id: "resp_late".into(), run_id: None, session_id: None, incomplete: false, cancelled: false, warning: None, unsaved: false }]
        ),
        step => panic!("应为 Complete，实际为 {step:?}"),
    }

    // 步数或输出上限用尽：incomplete = true，但仍是 completed，响应 id 照常交给前端续跑
    let mut tracker = ResponseTracker::default();
    match handle(&mut tracker, "response.incomplete", &json!({"type":"response.incomplete","response":{"id":"resp_cut","status":"incomplete"}})) {
        Step::Complete(events) => assert_eq!(
            events,
            vec![StreamEvent::Completed { response_id: "resp_cut".into(), run_id: None, session_id: None, incomplete: true, cancelled: false, warning: None, unsaved: false }]
        ),
        step => panic!("应为 Complete，实际为 {step:?}"),
    }

    // 事件名叫 completed 但状态是 incomplete 的，同样按没做完处理
    let mut tracker = ResponseTracker::default();
    match handle(&mut tracker, "response.completed", &json!({"type":"response.completed","response":{"id":"resp_cut2","status":"incomplete"}})) {
        Step::Complete(events) => assert_eq!(
            events,
            vec![StreamEvent::Completed { response_id: "resp_cut2".into(), run_id: None, session_id: None, incomplete: true, cancelled: false, warning: None, unsaved: false }]
        ),
        step => panic!("应为 Complete，实际为 {step:?}"),
    }
}

#[test]
fn tool_call_flow_maps_item_id_back_to_call_id() {
    let mut tracker = ResponseTracker::default();

    let added = json!({"type":"response.output_item.added","item":{"id":"item_0","type":"function_call","call_id":"call_a","name":"terminal","arguments":""}});
    assert_eq!(
        continuing(&mut tracker, "response.output_item.added", &added),
        vec![StreamEvent::ToolCallStarted { call_id: "call_a".into(), name: "terminal".into(), arguments: String::new() }]
    );
    // 参数增量只带 item_id，要换算成 call_id，前端才能对上工具条目
    let delta = json!({"type":"response.function_call_arguments.delta","item_id":"item_0","delta":"{\"cmd\":"});
    assert_eq!(
        continuing(&mut tracker, "", &delta),
        vec![StreamEvent::ToolCallArgsDelta { call_id: "call_a".into(), delta: "{\"cmd\":".into() }]
    );

    // 并行第二个工具：各自的增量互不串
    let added_b = json!({"type":"response.output_item.added","item":{"id":"item_1","type":"function_call","call_id":"call_b","name":"read_file","arguments":""}});
    continuing(&mut tracker, "response.output_item.added", &added_b);
    let delta_a = json!({"type":"response.function_call_arguments.delta","item_id":"item_0","delta":"\"ls\"}"});
    assert_eq!(
        continuing(&mut tracker, "", &delta_a),
        vec![StreamEvent::ToolCallArgsDelta { call_id: "call_a".into(), delta: "\"ls\"}".into() }]
    );
    // 既没有 call_id 也不认识 item_id 时退回当前工具
    let orphan = json!({"type":"response.function_call_arguments.delta","delta":"x"});
    assert_eq!(
        continuing(&mut tracker, "", &orphan),
        vec![StreamEvent::ToolCallArgsDelta { call_id: "call_b".into(), delta: "x".into() }]
    );
    // 事件名与 JSON type 不一致时以事件名为准（兼容另一种命名）
    let aliased = json!({"type":"response.function_call_arguments.delta","call_id":"call_z","delta":"y"});
    assert_eq!(
        continuing(&mut tracker, "response.function_call.arguments.delta", &aliased),
        vec![StreamEvent::ToolCallArgsDelta { call_id: "call_z".into(), delta: "y".into() }]
    );

    let done = json!({"type":"response.output_item.done","item":{"id":"item_0","type":"function_call","call_id":"call_a","name":"terminal","arguments":"{\"cmd\":\"ls\"}"}});
    assert_eq!(
        continuing(&mut tracker, "response.output_item.done", &done),
        vec![StreamEvent::ToolCallStarted { call_id: "call_a".into(), name: "terminal".into(), arguments: "{\"cmd\":\"ls\"}".into() }]
    );
    let output = json!({"type":"response.output_item.done","item":{"id":"item_9","type":"function_call_output","call_id":"call_a","output":[{"type":"output_text","text":"a.txt"}]}});
    assert_eq!(
        continuing(&mut tracker, "response.output_item.done", &output),
        vec![StreamEvent::ToolCallFinished { call_id: "call_a".into(), output: "a.txt".into(), is_error: false }]
    );
}

#[test]
fn done_items_fill_in_text_when_no_deltas_were_sent() {
    let mut tracker = ResponseTracker::default();

    let reasoning = json!({"type":"response.output_item.done","item":{"id":"item_0","type":"reasoning","summary":[{"type":"summary_text","text":"想一想"}]}});
    assert_eq!(
        continuing(&mut tracker, "response.output_item.done", &reasoning),
        vec![StreamEvent::ReasoningDelta { delta: "想一想".into(), summary_only: true }]
    );

    let message = json!({"type":"response.output_item.done","item":{"id":"item_1","type":"message","role":"assistant","content":[{"type":"output_text","text":"第一段"},{"type":"output_text","text":"第二段"}]}});
    assert_eq!(
        continuing(&mut tracker, "response.output_item.done", &message),
        vec![StreamEvent::TextDelta { delta: "第一段\n第二段".into() }]
    );

    // output_item.added 阶段的 message / reasoning 不补发
    let early = json!({"type":"response.output_item.added","item":{"id":"item_2","type":"message","content":[]}});
    assert!(continuing(&mut tracker, "response.output_item.added", &early).is_empty());
}

#[test]
fn done_items_do_not_duplicate_streamed_deltas() {
    let mut tracker = ResponseTracker::default();
    assert_eq!(
        continuing(&mut tracker, "response.output_text.delta", &json!({"type":"response.output_text.delta","delta":"你"})),
        vec![StreamEvent::TextDelta { delta: "你".into() }]
    );
    assert_eq!(
        continuing(&mut tracker, "response.reasoning_summary_text.delta", &json!({"type":"response.reasoning_summary_text.delta","delta":"嗯"})),
        vec![StreamEvent::ReasoningDelta { delta: "嗯".into(), summary_only: false }]
    );
    assert_eq!(
        continuing(&mut tracker, "response.reasoning.delta", &json!({"type":"response.reasoning.delta","delta":"哈"})),
        vec![StreamEvent::ReasoningDelta { delta: "哈".into(), summary_only: false }]
    );

    let message = json!({"type":"response.output_item.done","item":{"id":"item_1","type":"message","content":[{"type":"output_text","text":"你好"}]}});
    let reasoning = json!({"type":"response.output_item.done","item":{"id":"item_0","type":"reasoning","summary":[{"type":"summary_text","text":"嗯嗯"}]}});
    assert!(continuing(&mut tracker, "response.output_item.done", &message).is_empty());
    assert!(continuing(&mut tracker, "response.output_item.done", &reasoning).is_empty());
}

#[test]
fn collect_text_accepts_summary_text_and_any_json_shape() {
    assert_eq!(collect_text(&Value::Null), "");
    assert_eq!(collect_text(&json!([])), "");
    assert_eq!(collect_text(&json!("纯文本")), "纯文本");
    assert_eq!(collect_text(&json!([{"type":"summary_text","text":"想一想"}])), "想一想");
    assert_eq!(collect_text(&json!([{"type":"output_text","text":"a"},{"text":"b"}])), "a\nb");
    // 两种字段混排时都取得到
    assert_eq!(collect_text(&json!([{"type":"summary_text","text":"甲"},{"type":"text","text":"乙"}])), "甲\n乙");

    // 非字符串形态不再丢成空串
    assert_eq!(collect_text(&json!({"exit_code":0,"stdout":"ok"})), "{\n  \"exit_code\": 0,\n  \"stdout\": \"ok\"\n}");
    assert_eq!(collect_text(&json!(42)), "42");
    assert_eq!(collect_text(&json!(true)), "true");
    assert_eq!(collect_text(&json!([{"type":"output_text"}])), "[\n  {\n    \"type\": \"output_text\"\n  }\n]");
}

#[test]
fn function_call_output_only_completes_when_done_or_output_present() {
    let mut tracker = ResponseTracker::default();

    // added 阶段 output 还是 null：工具并没有结束，不能提前标成完成
    let pending = json!({"type":"response.output_item.added","item":{"id":"item_1","type":"function_call_output","call_id":"call_a","output":null,"status":"in_progress"}});
    assert!(continuing(&mut tracker, "response.output_item.added", &pending).is_empty());

    // added 阶段但 output 已经有内容：视为完成
    let early = json!({"type":"response.output_item.added","item":{"id":"item_2","type":"function_call_output","call_id":"call_b","output":[{"type":"output_text","text":"done early"}],"status":"completed"}});
    assert_eq!(
        continuing(&mut tracker, "response.output_item.added", &early),
        vec![StreamEvent::ToolCallFinished { call_id: "call_b".into(), output: "done early".into(), is_error: false }]
    );

    // done 事件即使 output 为 null 也算完成，输出是空串
    let done = json!({"type":"response.output_item.done","item":{"id":"item_3","type":"function_call_output","call_id":"call_c","output":null,"status":"completed"}});
    assert_eq!(
        continuing(&mut tracker, "response.output_item.done", &done),
        vec![StreamEvent::ToolCallFinished { call_id: "call_c".into(), output: String::new(), is_error: false }]
    );

    // output 是 JSON 对象时原样保留内容
    let object = json!({"type":"response.output_item.done","item":{"id":"item_4","type":"function_call_output","call_id":"call_d","output":{"rows":3}}});
    assert_eq!(
        continuing(&mut tracker, "response.output_item.done", &object),
        vec![StreamEvent::ToolCallFinished { call_id: "call_d".into(), output: "{\n  \"rows\": 3\n}".to_string(), is_error: false }]
    );
}

#[test]
fn function_call_output_call_id_falls_back_item_map_then_event() {
    let mut tracker = ResponseTracker::default();
    // 先登记一次工具调用：item_0 对应 call_a
    continuing(&mut tracker, "response.output_item.added", &json!({"item":{"id":"item_0","type":"function_call","call_id":"call_a","name":"terminal","arguments":""}}));

    // 结果条目没有 call_id，但它的 id 在映射表里
    let by_item = json!({"type":"response.output_item.done","item":{"id":"item_0","type":"function_call_output","output":"from map"}});
    assert_eq!(
        continuing(&mut tracker, "response.output_item.done", &by_item),
        vec![StreamEvent::ToolCallFinished { call_id: "call_a".into(), output: "from map".into(), is_error: false }]
    );

    // 条目既没有 call_id、id 也不认识：退回事件自带的 call_id
    let by_event = json!({"type":"response.output_item.done","call_id":"call_evt","item":{"id":"item_x","type":"function_call_output","output":"from event"}});
    assert_eq!(
        continuing(&mut tracker, "response.output_item.done", &by_event),
        vec![StreamEvent::ToolCallFinished { call_id: "call_evt".into(), output: "from event".into(), is_error: false }]
    );

    // 事件的 call_id 换成 item_id：再查一次映射表
    let by_event_item = json!({"type":"response.output_item.done","item_id":"item_0","item":{"id":"item_y","type":"function_call_output","output":"from event item"}});
    assert_eq!(
        continuing(&mut tracker, "response.output_item.done", &by_event_item),
        vec![StreamEvent::ToolCallFinished { call_id: "call_a".into(), output: "from event item".into(), is_error: false }]
    );

    // 什么都对不上：退回当前工具
    let by_current = json!({"type":"response.output_item.done","item":{"id":"item_z","type":"function_call_output","output":"from current"}});
    assert_eq!(
        continuing(&mut tracker, "response.output_item.done", &by_current),
        vec![StreamEvent::ToolCallFinished { call_id: "call_a".into(), output: "from current".into(), is_error: false }]
    );
}

#[test]
fn function_call_arguments_accept_json_objects() {
    let mut tracker = ResponseTracker::default();
    // 参数直接是 JSON 对象：转成紧凑字符串，前端照常追加参数增量或整体替换
    let object = json!({"type":"response.output_item.added","item":{"id":"item_0","type":"function_call","call_id":"call_a","name":"terminal","arguments":{"command":"ls -la","timeout":30}}});
    assert_eq!(
        continuing(&mut tracker, "response.output_item.added", &object),
        vec![StreamEvent::ToolCallStarted {
            call_id: "call_a".into(),
            name: "terminal".into(),
            arguments: r#"{"command":"ls -la","timeout":30}"#.to_string(),
        }]
    );

    // arguments 缺失或为 null 时是空串，不是字符串 "null"
    let missing = json!({"type":"response.output_item.added","item":{"id":"item_1","type":"function_call","call_id":"call_b","name":"read_file"}});
    assert_eq!(
        continuing(&mut tracker, "response.output_item.added", &missing),
        vec![StreamEvent::ToolCallStarted { call_id: "call_b".into(), name: "read_file".into(), arguments: String::new() }]
    );
}

#[test]
fn tracker_ignores_noise_and_unknown_events() {
    let mut tracker = ResponseTracker::default();
    for data in ["", "   \n", "[DONE]", "not json", "{\"type\":\"response.output_text.delta\",\"delta\":\"\"}"] {
        match tracker.handle("", data) {
            Step::Continue(events) => assert!(events.is_empty(), "{data:?}"),
            step => panic!("{data:?} 应为 Continue，实际为 {step:?}"),
        }
    }
    assert!(continuing(&mut tracker, "response.content_part.added", &json!({"type":"response.content_part.added","part":{"type":"output_text"}})).is_empty());
    // 没有事件名、JSON 里也没有 type / event 时无从识别
    assert!(continuing(&mut tracker, "", &json!({"delta":"x"})).is_empty());
}

#[test]
fn event_type_comes_from_sse_event_name_or_json_type() {
    let mut tracker = ResponseTracker::default();
    // event 名是缺省的 message 时看 JSON 的 type
    let events = continuing(&mut tracker, "message", &json!({"type":"response.output_text.delta","delta":"好"}));
    assert_eq!(events, vec![StreamEvent::TextDelta { delta: "好".into() }]);
    // event 名存在但 JSON 没写 type
    let events = continuing(&mut tracker, "response.output_text.delta", &json!({"delta":"的"}));
    assert_eq!(events, vec![StreamEvent::TextDelta { delta: "的".into() }]);
    // Runs 事件只有 data 行时看 JSON 里的 event
    let mut tracker = ResponseTracker::for_run("run_x".into());
    let events = continuing(&mut tracker, "", &json!({"event":"message.delta","delta":"咦"}));
    assert_eq!(events, vec![StreamEvent::TextDelta { delta: "咦".into() }]);
}

#[test]
fn failed_and_error_events_report_message() {
    let mut tracker = ResponseTracker::default();
    let failed = json!({"type":"response.failed","response":{"error":{"code":"server_error","message":"模型调用超时"}}});
    match handle(&mut tracker, "response.failed", &failed) {
        Step::Fail(events, message) => {
            assert_eq!(events, vec![StreamEvent::Error { message: "模型调用超时".into(), status: None, code: Some("server_error".into()) }]);
            assert_eq!(message.message, "模型调用超时");
        }
        step => panic!("应为 Fail，实际为 {step:?}"),
    }

    for (data, expected) in [
        (json!({"type":"error","error":{"message":"bad key"}}), "bad key"),
        (json!({"type":"error","message":"直接给的消息"}), "直接给的消息"),
        (json!({"type":"error","error":"纯文本错误"}), "纯文本错误"),
        (json!({"type":"error"}), "Hermes 返回了错误事件"),
    ] {
        match handle(&mut tracker, "error", &data) {
            Step::Fail(_, message) => assert_eq!(message.message, expected),
            step => panic!("{data} 应为 Fail，实际为 {step:?}"),
        }
    }
}

#[test]
fn long_error_details_are_truncated() {
    let long = "x".repeat(1000);
    assert_eq!(truncate(&long, 300).chars().count(), 301);
    assert_eq!(truncate("  短消息  ", 300), "短消息");
    assert_eq!(describe_http_failure(reqwest::StatusCode::INTERNAL_SERVER_ERROR, "internal boom"), "Hermes 返回 HTTP 500: internal boom");
    assert_eq!(describe_http_failure(reqwest::StatusCode::BAD_GATEWAY, ""), "Hermes 返回 HTTP 502");
}

// ---------- 状态机：Runs ----------

#[test]
fn runs_tracker_understands_documented_event_aliases() {
    let mut tracker = ResponseTracker::for_run("run_1".into());

    assert_eq!(
        continuing(&mut tracker, "assistant.delta", &json!({"delta":"甲"})),
        vec![StreamEvent::TextDelta { delta: "甲".into() }]
    );
    assert_eq!(
        continuing(&mut tracker, "run.output_text.delta", &json!({"text":"乙"})),
        vec![StreamEvent::TextDelta { delta: "乙".into() }]
    );
    assert_eq!(
        continuing(&mut tracker, "thinking.delta", &json!({"delta":"想"})),
        vec![StreamEvent::ThinkingStatus { text: "想".into() }]
    );
    assert_eq!(
        continuing(&mut tracker, "tool_call.started", &json!({"tool":"terminal","arguments":{"command":"ls"}})),
        vec![StreamEvent::ToolCallStarted {
            call_id: "run_tool_1".into(),
            name: "terminal".into(),
            arguments: r#"{"command":"ls"}"#.to_string(),
        }]
    );
    // 没带 id 的结束事件对应当前还没结束的那个工具
    assert_eq!(
        continuing(&mut tracker, "tool_call.completed", &json!({"tool":"terminal","result":"a.txt"})),
        vec![StreamEvent::ToolCallFinished { call_id: "run_tool_1".into(), output: "a.txt".into(), is_error: false }]
    );

    let detail = pretty(&json!({"tool":"terminal","command":"rm -rf build","approval_id":"ap_1"}));
    assert_eq!(
        continuing(&mut tracker, "run.waiting_for_approval", &json!({"tool":"terminal","command":"rm -rf build","approval_id":"ap_1"})),
        vec![StreamEvent::ApprovalRequested {
            choices: None,
            jobs: None,
            jobs_unsupported: false,
            run_id: "run_1".into(),
            approval_id: "ap_1".into(),
            tool_name: "terminal".into(),
            command_preview: "rm -rf build".into(),
            detail,
        }]
    );
    assert_eq!(
        continuing(&mut tracker, "approval.resolved", &json!({"approval_id":"ap_1","decision":"deny"})),
        vec![StreamEvent::ApprovalResolved { approval_id: "ap_1".into(), choice: "deny".into() }]
    );
    assert_eq!(
        continuing(&mut tracker, "run.steered", &json!({"accepted":true})),
        Vec::<StreamEvent>::new()
    );
    assert_eq!(
        continuing(&mut tracker, "subagent.start", &json!({})),
        Vec::<StreamEvent>::new()
    );
}

#[test]
fn api_delegates_only_project_observed_tools_and_filter_private_output() {
    let profile = profile("http://127.0.0.1:0");
    let mut tracker = ResponseTracker::for_run("mock".into());
    let mut delegates = crate::delegation::ApiDelegates::default();
    let mut project = |name: &str, data: Value| {
        let mut events = continuing(&mut tracker, name, &data);
        delegates.project(&profile, &mut events);
        events
    };
    let start = project("tool.started", json!({"tool":"delegate_task","tool_call_id":"d","preview":"检查构建"}));
    assert!(matches!(&start[..], [StreamEvent::ToolCallStarted{name,arguments,..}] if name=="delegate_task" && arguments=="检查构建"));
    for kind in ["subagent.start", "subagent.tool", "subagent.complete"] {
        assert!(project(kind,json!({"subagent_id":"#2","goal":"hidden"})).is_empty());
    }
    let summary = json!({"summary":"已核实","tool_trace":["hidden"],"missed_steer":"hidden","output_tail":"hidden"});
    let end = project("tool.completed", json!({"tool":"delegate_task","tool_call_id":"d","preview":summary.to_string()}));
    assert!(matches!(&end[..], [StreamEvent::ToolCallFinished{output,..}] if output.contains("已核实") && !output.contains("hidden")));
    project("response.output_item.added",json!({"item":{"type":"function_call","name":"delegate_task","call_id":"d2"}}));
    for delta in ["test-", "key"] {
        assert!(project("response.function_call_arguments.delta", json!({"call_id":"d2","delta":delta})).is_empty());
    }
    let end = project("response.output_item.done",json!({"item":{"type":"function_call_output","call_id":"d2","output":"ok"}}));
    assert!(matches!(&end[..], [StreamEvent::ToolCallStarted{arguments,..}, StreamEvent::ToolCallFinished{output,..}] if arguments=="[redacted]" && output=="ok"));
}

#[test]
fn runs_tracker_reads_real_v1_1_1_event_shape() {
    let mut tracker = ResponseTracker::for_run("run_abc".into());

    // 工具事件：tool + preview + tool_call_id
    assert_eq!(
        continuing(&mut tracker, "tool.started", &run_event("tool.started", json!({
            "tool": "terminal", "preview": "ls -la", "tool_call_id": "call_1"
        }))),
        vec![StreamEvent::ToolCallStarted {
            call_id: "call_1".into(),
            name: "terminal".into(),
            arguments: "ls -la".into(),
        }]
    );
    // 结束事件带的是结果摘要 preview；error 为 true 且没有摘要时给出提示
    assert_eq!(
        continuing(&mut tracker, "tool.completed", &run_event("tool.completed", json!({
            "tool": "terminal", "duration": 0.12, "error": false, "tool_call_id": "call_1", "preview": "a.txt"
        }))),
        vec![StreamEvent::ToolCallFinished { call_id: "call_1".into(), output: "a.txt".into(), is_error: false }]
    );
    assert_eq!(
        continuing(&mut tracker, "tool.completed", &run_event("tool.completed", json!({
            "tool": "terminal", "duration": 0.5, "error": true, "tool_call_id": "call_2", "preview": ""
        }))),
        vec![
            StreamEvent::ToolCallStarted { call_id: "call_2".into(), name: "terminal".into(), arguments: String::new() },
            StreamEvent::ToolCallFinished { call_id: "call_2".into(), output: "工具执行出错".into(), is_error: true },
        ]
    );

    // 思考摘要用的是 text 字段，作为事后摘要标记 summary_only
    assert_eq!(
        continuing(&mut tracker, "reasoning.available", &run_event("reasoning.available", json!({ "text": "先想一下" }))),
        vec![StreamEvent::ReasoningDelta { delta: "先想一下".into(), summary_only: true }]
    );

    // 中途评注只在没走过正文增量时补发，和后文之间空一行
    assert_eq!(
        continuing(&mut tracker, "message.interim", &run_event("message.interim", json!({
            "text": "我先清理构建产物。", "already_streamed": false
        }))),
        vec![StreamEvent::TextDelta { delta: "我先清理构建产物。\n\n".into() }]
    );
    assert!(continuing(&mut tracker, "message.interim", &run_event("message.interim", json!({
        "text": "同一段", "already_streamed": true
    }))).is_empty());
    assert!(continuing(&mut tracker, "message.interim", &run_event("message.interim", json!({
        "text": "   ", "already_streamed": false
    }))).is_empty());
}

#[test]
fn runs_approval_is_emitted_once_and_remembers_its_generation() {
    let _table = APPROVAL_TABLE.blocking_lock();
    let mut tracker = ResponseTracker::for_run("run_abc".into());
    let request = run_event("approval.request", json!({
        "kind": "approval", "prompt_id": "ap_1", "execution_generation": 3,
        "command": "rm -rf build", "description": "清理构建产物", "choices": ["once", "session", "always", "deny"]
    }));

    let events = continuing(&mut tracker, "approval.request", &request);
    assert_eq!(
        events,
        vec![StreamEvent::ApprovalRequested {
            choices: Some(vec!["once".into(), "session".into(), "always".into(), "deny".into()]),
            jobs: None,
            jobs_unsupported: false,
            run_id: "run_abc".into(),
            approval_id: "ap_1".into(),
            tool_name: "terminal".into(),
            command_preview: "rm -rf build".into(),
            detail: pretty(&request),
        }]
    );
    // 只读不删：发之前不会清掉，网络超时后重试还能拿到它
    assert_eq!(peek_approval_generation("run_abc", "ap_1"), Some(3));
    assert_eq!(peek_approval_generation("run_abc", "ap_1"), Some(3));
    // 服务端收下了才清。换一条记录验证，免得和并行的用例抢同一条
    remember_approval_generation("run_solo", "ap_solo", 5);
    clear_approval_generation("run_solo", "ap_solo");
    assert_eq!(peek_approval_generation("run_solo", "ap_solo"), None);

    // 重放同一条审批不再弹卡
    assert!(continuing(&mut tracker, "approval.request", &request).is_empty());

    // 普通模式的事件用 request_id 指认，没有执行代次，按 allow_session 推导 choices
    let legacy = run_event("approval.request", json!({
        "command": "git push --force", "pattern_key": "git push", "request_id": "req_77", "allow_session": true
    }));
    let events = continuing(&mut tracker, "approval.request", &legacy);
    assert_eq!(events[0].approval_id(), "req_77");
    assert_eq!(
        events[0],
        StreamEvent::ApprovalRequested {
            choices: Some(vec!["once".into(), "session".into(), "always".into(), "deny".into()]),
            jobs: None,
            jobs_unsupported: false,
            run_id: "run_abc".into(),
            approval_id: "req_77".into(),
            tool_name: "terminal".into(),
            command_preview: "git push --force".into(),
            detail: pretty(&legacy),
        }
    );
    assert_eq!(peek_approval_generation("run_abc", "req_77"), None);

    // 事件里没有审批 id 时只能落到 run 级别
    let bare = run_event("approval.request", json!({ "description": "执行受保护操作" }));
    let events = continuing(&mut tracker, "approval.request", &bare);
    assert_eq!(events[0].approval_id(), "run_abc");
    // 没有命令时拿 description 当预览
    assert_eq!(events[0].command_preview(), "执行受保护操作");

    // 会话权限管理模式的收尾事件叫 approval.settled
    assert_eq!(
        continuing(&mut tracker, "approval.settled", &run_event("approval.settled", json!({
            "prompt_id": "ap_1", "execution_generation": 3
        }))),
        vec![StreamEvent::ApprovalResolved { approval_id: "ap_1".into(), choice: "resolved".into() }]
    );
}

#[test]
fn runs_terminal_events_carry_usage_output_and_status() {
    // 正常完成：正文已经以增量下发过，终态里的 output 不再重复
    let mut tracker = ResponseTracker::for_run("run_abc".into());
    continuing(&mut tracker, "message.delta", &run_event("message.delta", json!({ "delta": "清理完了。" })));
    let completed = run_event("run.completed", json!({
        "completed": true, "partial": false, "interrupted": false, "output": "清理完了。",
        "usage": { "input_tokens": 120, "output_tokens": 34, "total_tokens": 154 }
    }));
    match handle(&mut tracker, "run.completed", &completed) {
        Step::Complete(events) => assert_eq!(
            events,
            vec![
                StreamEvent::Usage { input_tokens: 120, output_tokens: 34, total_tokens: 154 },
                StreamEvent::Completed { response_id: String::new(), run_id: Some("run_abc".into()), session_id: None, incomplete: false, cancelled: false, warning: None, unsaved: false },
            ]
        ),
        step => panic!("应为 Complete，实际为 {step:?}"),
    }

    // 正文没有走增量时（比如只剩步数用尽后的总结），终态里的 output 要补上
    let mut tracker = ResponseTracker::for_run("run_abc".into());
    let exhausted = run_event("run.failed", json!({
        "completed": false, "partial": true, "interrupted": false,
        "turn_exit_reason": "max_iterations_reached(25/25)", "output": "已完成前三步，剩余待续。",
        "usage": { "input_tokens": 900, "output_tokens": 400 }
    }));
    match handle(&mut tracker, "run.failed", &exhausted) {
        Step::Complete(events) => assert_eq!(
            events,
            vec![
                StreamEvent::TextDelta { delta: "已完成前三步，剩余待续。".into() },
                StreamEvent::Usage { input_tokens: 900, output_tokens: 400, total_tokens: 1300 },
                StreamEvent::Completed { response_id: String::new(), run_id: Some("run_abc".into()), session_id: None, incomplete: true, cancelled: false, warning: None, unsaved: false },
            ]
        ),
        step => panic!("应为 Complete，实际为 {step:?}"),
    }

    // 终态 output 和最后一条中途评注是同一段文字：不重复
    let mut tracker = ResponseTracker::for_run("run_abc".into());
    continuing(&mut tracker, "message.interim", &run_event("message.interim", json!({ "text": "答案如下。", "already_streamed": false })));
    match handle(&mut tracker, "run.completed", &run_event("run.completed", json!({ "completed": true, "output": "答案如下。" }))) {
        Step::Complete(events) => assert_eq!(
            events,
            vec![StreamEvent::Completed { response_id: String::new(), run_id: Some("run_abc".into()), session_id: None, incomplete: false, cancelled: false, warning: None, unsaved: false }]
        ),
        step => panic!("应为 Complete，实际为 {step:?}"),
    }

    // 用量字段是另一种写法（prompt/completion）时也能读出来；total 缺省时相加
    assert_eq!(
        usage_event(&json!({ "usage": { "prompt_tokens": 7, "completion_tokens": 2 } })),
        Some(StreamEvent::Usage { input_tokens: 7, output_tokens: 2, total_tokens: 9 })
    );
    assert_eq!(
        usage_event(&json!({ "response": { "usage": { "input_tokens": 7, "output_tokens": 2, "total_tokens": 9 } } })),
        Some(StreamEvent::Usage { input_tokens: 7, output_tokens: 2, total_tokens: 9 })
    );
    assert_eq!(usage_event(&json!({ "usage": { "input_tokens": 0, "output_tokens": 0 } })), None);
    assert_eq!(usage_event(&json!({ "usage": "n/a" })), None);
    assert_eq!(usage_event(&json!({})), None);
}

#[test]
fn runs_failures_report_the_server_message() {
    for (event, fields, expected) in [
        ("run.failed", json!({ "completed": false, "error": "model provider timeout" }), "model provider timeout"),
        ("run.failed", json!({ "error": { "message": "provider auth failed" } }), "provider auth failed"),
        ("run.error", json!({ "message": "工具执行异常" }), "工具执行异常"),
        ("run.interrupted", json!({ "error": "Gateway shutdown interrupted the run." }), "Gateway shutdown interrupted the run."),
        ("error", json!({ "error": "boom" }), "boom"),
    ] {
        let mut tracker = ResponseTracker::for_run("run_abc".into());
        match handle(&mut tracker, event, &run_event(event, fields)) {
            Step::Fail(events, message) => {
                assert_eq!(events, vec![StreamEvent::Error { message: expected.into(), status: None, code: None }], "{event}");
                assert_eq!(message.message, expected);
            }
            step => panic!("{event} 应为 Fail，实际为 {step:?}"),
        }
    }
}

#[test]
fn runs_cancelled_ends_the_turn_as_cancelled() {
    // 在 CLI 或别处被取消：这一轮没答完，completed 事件要带上 cancelled，前端才不会标成 done
    let mut tracker = ResponseTracker::for_run("run_abc".into());
    match handle(&mut tracker, "run.cancelled", &run_event("run.cancelled", json!({ "completed": false, "interrupted": true }))) {
        Step::Complete(events) => assert_eq!(
            events,
            vec![StreamEvent::Completed { response_id: String::new(), run_id: Some("run_abc".into()), session_id: None, incomplete: false, cancelled: true, warning: None, unsaved: false }]
        ),
        step => panic!("应为 Complete，实际为 {step:?}"),
    }
}

#[test]
fn cancelled_runs_are_recognised_by_event_name_or_status() {
    // 两种拼写、两套事件名都认；响应 id 留空，前端不会拿它去续聊
    for (event, fields) in [
        ("run.canceled", json!({ "completed": false, "interrupted": true })),
        ("response.cancelled", json!({ "response": { "id": "resp_cut", "status": "cancelled" } })),
        ("response.canceled", json!({ "response": { "id": "resp_cut" } })),
        // 事件名叫 completed、状态却是 cancelled 的，同样按取消处理
        ("run.completed", json!({ "completed": false, "status": "cancelled" })),
        ("run.completed", json!({ "run": { "status": "canceled" } })),
        ("response.completed", json!({ "response": { "id": "resp_cut", "status": "cancelled" } })),
    ] {
        let mut tracker = ResponseTracker::for_run("run_abc".into());
        match handle(&mut tracker, event, &fields) {
            Step::Complete(events) => assert_eq!(
                events,
                vec![StreamEvent::Completed { response_id: String::new(), run_id: Some("run_abc".into()), session_id: None, incomplete: false, cancelled: true, warning: None, unsaved: false }],
                "{event} {fields}"
            ),
            step => panic!("{event} {fields} 应为 Complete，实际为 {step:?}"),
        }
    }

    // 正常完成和没做完的仍然各归各位，不会被误判成取消
    let mut tracker = ResponseTracker::for_run("run_abc".into());
    assert_eq!(
        handle(&mut tracker, "run.completed", &run_event("run.completed", json!({ "completed": true, "status": "completed" }))).completed_of(),
        Some((false, false))
    );
    assert_eq!(
        handle(&mut tracker, "run.completed", &run_event("run.incomplete", json!({ "status": "incomplete" }))).completed_of(),
        Some((true, false))
    );
    // 失败终态还是报错
    match handle(&mut tracker, "run.failed", &run_event("run.failed", json!({ "error": "model provider timeout" }))) {
        Step::Fail(_, message) => assert_eq!(message.message, "model provider timeout"),
        step => panic!("应为 Fail，实际为 {step:?}"),
    }
}

/// Complete 这一步里那一枚 completed 事件的 (incomplete, cancelled)
trait CompletedOf {
    fn completed_of(self) -> Option<(bool, bool)>;
}

impl CompletedOf for Step {
    fn completed_of(self) -> Option<(bool, bool)> {
        match self {
            Step::Complete(events) => events.into_iter().find_map(|event| match event {
                StreamEvent::Completed { incomplete, cancelled, .. } => Some((incomplete, cancelled)),
                _ => None,
            }),
            step => panic!("应为 Complete，实际为 {step:?}"),
        }
    }
}

#[test]
fn private_activity_is_scoped_redacted_and_deduplicated() {
    let mut tracker = ResponseTracker::for_run("run".into());
    let activity = |name: &str, running, failed| vec![StreamEvent::Activity { name: name.into(), running, failed }];
    for id in ["a", "b"] {
        let started = json!({"tool":"memory","tool_call_id":id,"preview":"private"});
        assert_eq!(continuing(&mut tracker, "tool.started", &started), activity("memory", true, false));
        assert!(continuing(&mut tracker, "tool.started", &started).is_empty());
    }
    for (id, running) in [("a", true), ("b", false)] {
        let done = json!({"tool":"memory","tool_call_id":id,"error":running,"preview":"private"});
        assert_eq!(continuing(&mut tracker, "tool.completed", &done), activity("memory", running, running));
    }
    let mut tracker = ResponseTracker::default();
    let call = json!({"item":{"type":"function_call","name":"skill_manage","call_id":"c","id":"i","arguments":"private"}});
    assert_eq!(continuing(&mut tracker, "response.output_item.added", &call), activity("skill_manage", true, false));
    assert!(continuing(&mut tracker, "response.function_call_arguments.delta", &json!({"item_id":"i","delta":"secret"})).is_empty());
    assert_eq!(continuing(&mut tracker, "response.output_item.done", &call), activity("skill_manage", false, false));
    let output = json!({"item":{"type":"function_call_output","call_id":"c","output":"private"}});
    assert!(continuing(&mut tracker, "response.output_item.done", &output).is_empty());
    let start = json!({"kind":"lifecycle","text":"🗜️ Compacting context — summarizing"});
    assert!(continuing(&mut tracker, "hermes.status", &json!({"kind":"lifecycle","text":"waiting"})).is_empty());
    assert_eq!(continuing(&mut tracker, "hermes.status", &start), activity("compact", true, false));
    assert!(continuing(&mut tracker, "hermes.status", &start).is_empty());
    assert_eq!(continuing(&mut tracker, "hermes.status", &json!({"kind":"compacted"})), activity("compact", false, false));
}

#[test]
fn tracker_remembers_whether_a_terminal_event_arrived() {
    // saw_terminal 只在终态事件上置位：流在它之前断开时靠它判断这一轮算不算跑完
    let mut tracker = ResponseTracker::for_run("run_abc".into());
    for (event, fields) in [
        ("run.queued", json!({ "status": "queued" })),
        ("run.started", json!({ "session_id": "sess_9" })),
        ("message.delta", json!({ "delta": "写到一半" })),
    ] {
        continuing(&mut tracker, event, &run_event(event, fields));
        assert!(!tracker.saw_terminal, "{event}");
    }
    handle(&mut tracker, "run.completed", &run_event("run.completed", json!({ "completed": true })));
    assert!(tracker.saw_terminal);

    let mut tracker = ResponseTracker::default();
    continuing(&mut tracker, "", &json!({"type":"response.output_text.delta","delta":"答到一半"}));
    assert!(!tracker.saw_terminal);
    // 失败的终态也算收到了终态
    match handle(&mut tracker, "response.failed", &json!({"type":"response.failed","response":{"error":{"message":"boom"}}})) {
        Step::Fail(_, _) => {}
        step => panic!("应为 Fail，实际为 {step:?}"),
    }
    assert!(tracker.saw_terminal);
}

#[test]
fn tracker_picks_up_the_session_id_from_later_events() {
    // 创建响应里没有会话 id（任务刚入队），后面的事件才带出来：见到就记下，收尾时交给前端
    let mut tracker = ResponseTracker::for_run("run_abc".into());
    assert_eq!(tracker.session_id, None);
    continuing(&mut tracker, "run.started", &run_event("run.started", json!({ "session_id": "sess_9" })));
    assert_eq!(tracker.session_id.as_deref(), Some("sess_9"));

    // 嵌在 run 里的也认；空串不算；先到的为准，后面的不覆盖
    let mut tracker = ResponseTracker::for_run("run_abc".into());
    continuing(&mut tracker, "message.delta", &run_event("message.delta", json!({ "delta": "甲", "session_id": "" })));
    assert_eq!(tracker.session_id, None);
    continuing(&mut tracker, "message.delta", &run_event("message.delta", json!({ "delta": "乙", "run": { "session_id": "sess_first" } })));
    assert_eq!(tracker.session_id.as_deref(), Some("sess_first"));
    continuing(&mut tracker, "message.delta", &run_event("message.delta", json!({ "delta": "丙", "session_id": "sess_late" })));
    assert_eq!(tracker.session_id.as_deref(), Some("sess_first"));
}

#[test]
fn thinking_delta_becomes_transient_status_and_tool_generating_is_emitted() {
    let mut tracker = ResponseTracker::for_run("run_abc".into());
    assert_eq!(
        continuing(&mut tracker, "thinking.delta", &run_event("thinking.delta", json!({ "delta": "(ﾉ◕ヮ◕)ﾉ*:･ﾟ✧" }))),
        vec![StreamEvent::ThinkingStatus { text: "(ﾉ◕ヮ◕)ﾉ*:･ﾟ✧".into() }]
    );
    assert_eq!(
        continuing(&mut tracker, "thinking.delta", &run_event("thinking.delta", json!({ "delta": "   " }))),
        vec![StreamEvent::ThinkingStatus { text: String::new() }]
    );
    assert_eq!(
        continuing(&mut tracker, "tool.generating", &run_event("tool.generating", json!({ "tool": "patch" }))),
        vec![StreamEvent::ToolGenerating { name: "patch".into() }]
    );
    // thinking.delta 未标记为真实思考增量，因此终态带 reasoning 时仍能正常回填思考摘要
    match handle(&mut tracker, "run.completed", &run_event("run.completed", json!({ "completed": true, "reasoning": "总结" }))) {
        Step::Complete(events) => assert!(events.contains(&StreamEvent::ReasoningDelta { delta: "总结".into(), summary_only: true })),
        step => panic!("应为 Complete，实际为 {step:?}"),
    }
}

#[test]
fn replay_truncated_and_commentary_reconcile_cleanly_with_terminal_output_and_reasoning() {
    let mut tracker = ResponseTracker::for_run("run_abc".into());
    continuing(&mut tracker, "message.interim", &run_event("message.interim", json!({
        "text": "先看一眼日志。", "already_streamed": false
    })));
    continuing(&mut tracker, "message.delta", &run_event("message.delta", json!({ "delta": "半截最终" })));
    assert!(continuing(&mut tracker, "replay.truncated", &run_event("replay.truncated", json!({}))).is_empty());
    assert!(tracker.replay_truncated);

    let completed = run_event("run.completed", json!({
        "completed": true,
        "output": "完整最终回答。",
        "reasoning": "事后汇总的思考摘要"
    }));
    match handle(&mut tracker, "run.completed", &completed) {
        Step::Complete(events) => assert_eq!(
            events,
            vec![
                StreamEvent::ReasoningDelta { delta: "事后汇总的思考摘要".into(), summary_only: true },
                StreamEvent::TextReplace { content: "先看一眼日志。\n\n完整最终回答。".into() },
                StreamEvent::Completed {
                    response_id: String::new(),
                    run_id: Some("run_abc".into()),
                    session_id: None,
                    incomplete: false,
                    cancelled: false,
                    warning: None,
                    unsaved: false,
                },
            ]
        ),
        step => panic!("应为 Complete，实际为 {step:?}"),
    }
}

#[test]
fn private_tool_read_actions_stay_visible_while_mutations_become_activity() {
    let mut tracker = ResponseTracker::for_run("run_abc".into());
    let read_start = run_event("tool.started", json!({
        "tool": "skill_manage", "tool_call_id": "ro_1", "preview": "{\"action\":\"list\"}"
    }));
    assert_eq!(
        continuing(&mut tracker, "tool.started", &read_start),
        vec![StreamEvent::ToolCallStarted {
            call_id: "ro_1".into(),
            name: "skill_manage".into(),
            arguments: "{\"action\":\"list\"}".into(),
        }]
    );
    let read_done = run_event("tool.completed", json!({
        "tool": "skill_manage", "tool_call_id": "ro_1", "error": false, "preview": "2 skills"
    }));
    assert_eq!(
        continuing(&mut tracker, "tool.completed", &read_done),
        vec![StreamEvent::ToolCallFinished {
            call_id: "ro_1".into(),
            output: "2 skills".into(),
            is_error: false,
        }]
    );

    let write_start = run_event("tool.started", json!({
        "tool": "memory", "tool_call_id": "mut_1", "preview": "{\"action\":\"add\",\"content\":\"secret\"}"
    }));
    assert_eq!(
        continuing(&mut tracker, "tool.started", &write_start),
        vec![StreamEvent::Activity { name: "memory".into(), running: true, failed: false }]
    );
    let write_done = run_event("tool.completed", json!({
        "tool": "memory", "tool_call_id": "mut_1", "error": true, "preview": "failed"
    }));
    assert_eq!(
        continuing(&mut tracker, "tool.completed", &write_done),
        vec![StreamEvent::Activity { name: "memory".into(), running: false, failed: true }]
    );
}

#[test]
fn batch_job_approval_and_clarify_events_on_http_runs() {
    let _table = APPROVAL_TABLE.blocking_lock();
    let mut tracker = ResponseTracker::for_run("run_abc".into());
    let batch_req = run_event("approval.request", json!({
        "prompt_id": "ap_batch",
        "execution_generation": 9,
        "tool": "cronjob",
        "description": "创建 2 个定时任务",
        "choices": ["once", "deny"],
        "jobs": [
            { "index": 1, "name": "晨检", "schedule": "0 9 * * *", "prompt": "检查服务" },
            { "index": 2, "name": "晚报", "schedule": "0 18 * * *", "prompt": "汇总日志" }
        ]
    }));
    let events = continuing(&mut tracker, "approval.request", &batch_req);
    assert_eq!(events.len(), 1);
    match &events[0] {
        StreamEvent::ApprovalRequested { choices, jobs, jobs_unsupported, .. } => {
            assert_eq!(choices.as_deref(), Some(&["deny".to_string()][..]));
            assert!(jobs_unsupported);
            assert_eq!(jobs.as_ref().map(Vec::len), Some(2));
        }
        other => panic!("unexpected event: {other:?}"),
    }

    let clarify_req = run_event("clarify.request", json!({
        "prompt_id": "cl_9",
        "execution_generation": 9,
        "question": "使用哪种编码？",
        "choices": ["UTF-8", "GBK"]
    }));
    assert_eq!(
        continuing(&mut tracker, "clarify.request", &clarify_req),
        vec![StreamEvent::ClarifyRequested {
            run_id: "run_abc".into(),
            prompt_id: "cl_9".into(),
            question: "使用哪种编码？".into(),
            choices: vec!["UTF-8".into(), "GBK".into()],
            multi_select: false,
        }]
    );
    assert_eq!(
        continuing(&mut tracker, "clarify.settled", &run_event("clarify.settled", json!({
            "prompt_id": "cl_9", "status": "answered"
        }))),
        vec![StreamEvent::ClarifyResolved { prompt_id: "cl_9".into(), status: "answered".into() }]
    );
}
