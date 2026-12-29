use super::*;

// ---------- 能力探测 ----------

#[test]
fn parse_capabilities_reads_real_v1_1_1_shape() {
    let caps = parse_capabilities(&serde_json::from_str(REAL_CAPABILITIES).unwrap());
    assert_eq!(caps, all_runs());
}

#[test]
fn parse_capabilities_honours_explicit_false_and_falls_back_to_endpoints() {
    // 只有端点表，没有 features：从路径里认
    let endpoints_only = parse_capabilities(&json!({
        "endpoints": { "runs": {"path": "/v1/runs"}, "sessions": {"path": "/api/sessions"} }
    }));
    assert!(endpoints_only.supports_runs);
    assert!(endpoints_only.supports_approvals);
    assert!(endpoints_only.supports_sessions_api);
    // 端点表里没列 jobs，但支持 runs 的节点按同样方式推定支持
    assert!(endpoints_only.supports_jobs_api);

    // 不支持 runs、但端点表里写了管理接口的，各自独立成立
    let management_only = parse_capabilities(&json!({
        "endpoints": { "sessions": {"path": "/api/sessions"}, "jobs": {"path": "/api/jobs"} }
    }));
    assert_eq!(management_only, NodeCapabilities {
        supports_runs: false,
        supports_approvals: false,
        supports_steer: false,
        supports_sessions_api: true,
        supports_jobs_api: true,
    });

    // 显式写 false 的审批位要认，不能被 supports_runs 顶掉
    let no_approval = parse_capabilities(&json!({
        "features": { "approval_events": false, "run_approval_response": false, "run_submission": true }
    }));
    assert!(no_approval.supports_runs);
    assert!(!no_approval.supports_approvals);
    assert!(no_approval.supports_steer);

    // runs_idempotency.supported 也能说明支持 runs
    let by_idempotency = parse_capabilities(&json!({ "features": { "runs_idempotency": { "supported": true } } }));
    assert!(by_idempotency.supports_runs);
    assert!(by_idempotency.supports_jobs_api);

    // 什么都没有：按旧版处理
    assert_eq!(
        parse_capabilities(&json!({ "features": { "responses_api": true } })),
        NodeCapabilities::default()
    );
    assert_eq!(parse_capabilities(&Value::Null), NodeCapabilities::default());
}

#[tokio::test]
async fn health_check_fills_capabilities_without_affecting_online_verdict() {
    let (base_url, log) = spawn_mock(|head, _| {
        route_json(head, &[
            ("/health", 200, "{\"status\":\"ok\"}"),
            ("/v1/models", 200, "{\"data\":[{\"id\":\"gpt-test\"}]}"),
            ("/v1/capabilities", 200, REAL_CAPABILITIES),
        ])
    })
    .await;

    let status = check_node_health(&Client::new(), &profile(&base_url)).await;
    assert!(status.ok);
    assert_eq!(status.active_model, "gpt-test");
    assert_eq!(status.capabilities, all_runs());
    assert!(status.error.is_none());

    // /v1/capabilities 带 Bearer；节点不可达时根本不会去问能力位（见下面的用例）
    let seen = requests(&log);
    assert!(seen[2].0.starts_with("GET /v1/capabilities HTTP/1.1\r\n"), "{}", seen[2].0);
    assert!(has_header(&seen[2].0, "Authorization: Bearer test-key"));

    // 旧版或受限反代：404 / 405 / 500 / 非法 JSON，一律按"不支持 runs"处理，节点仍算在线
    for reply in [
        json_reply(404, "{\"error\":\"not found\"}"),
        json_reply(405, ""),
        json_reply(500, "boom"),
        json_reply(200, "not json"),
        json_reply(200, "{\"features\": \"garbage\"}"),
    ] {
        let label = format!("{reply:?}");
        let (base_url, _) = spawn_mock(move |head, _| match request_target(head).1.as_str() {
            "/health" => json_reply(200, "{}"),
            "/v1/models" => json_reply(200, "{\"data\":[]}"),
            "/v1/capabilities" => reply.clone(),
            _ => json_reply(404, "{}"),
        })
        .await;
        let status = check_node_health(&Client::new(), &profile(&base_url)).await;
        assert!(status.ok, "{label}");
        assert!(status.latency_ms.is_some());
        assert_eq!(status.capabilities, NodeCapabilities::default(), "{label}");
        assert_eq!(status.active_model, "hermes-agent");
    }
}

#[tokio::test]
async fn health_check_reports_auth_and_http_failures() {
    for (code, expected) in [(401, "API Key 认证失败 (401)"), (403, "API Key 认证失败 (403)")] {
        let (base_url, _) = spawn_mock(move |head, _| {
            route_json(head, &[
                ("/health", 200, "{}"),
                ("/v1/models", code, "{\"error\":{}}"),
            ])
        })
        .await;
        let status = check_node_health(&Client::new(), &profile(&base_url)).await;
        assert!(!status.ok);
        assert_eq!(status.latency_ms, None);
        assert_eq!(status.error.as_deref(), Some(expected));
        assert_eq!(status.capabilities, NodeCapabilities::default());
    }

    // /health 本身挂了
    let (base_url, _) = spawn_mock(|head, _| route_json(head, &[("/health", 503, "{\"detail\":\"starting\"}")])).await;
    let status = check_node_health(&Client::new(), &profile(&base_url)).await;
    assert!(!status.ok);
    assert_eq!(status.error.as_deref(), Some("/health 返回 HTTP 503"));

    // 没有服务在听
    let closed = closed_port();
    let status = check_node_health(&Client::new(), &profile(&format!("http://127.0.0.1:{closed}"))).await;
    assert!(!status.ok);
    let error = status.error.unwrap();
    assert!(error.starts_with("Hermes 不可达: 无法连接"), "{error}");
}

#[tokio::test]
async fn health_check_tolerates_missing_models_endpoint() {
    let (base_url, _) = spawn_mock(|head, _| route_json(head, &[("/health", 200, "{}")])).await;
    let status = check_node_health(&Client::new(), &profile(&base_url)).await;
    assert!(status.ok);
    assert_eq!(status.active_model, "hermes-agent");

    // 列表为空时同样回退到配置里的模型
    let (base_url, _) = spawn_mock(|head, _| {
        route_json(head, &[
            ("/health", 200, "{}"),
            ("/v1/models", 200, "{\"data\":[]}"),
        ])
    })
    .await;
    let status = check_node_health(&Client::new(), &profile(&base_url)).await;
    assert!(status.ok);
    assert_eq!(status.active_model, "hermes-agent");
}

#[test]
fn path_segments_are_percent_encoded() {
    assert_eq!(encode_path("run_abc-1.2~x"), "run_abc-1.2~x");
    assert_eq!(encode_path("sess/..?a=b c#d"), "sess%2F..%3Fa%3Db%20c%23d");
    assert_eq!(encode_path("会话"), "%E4%BC%9A%E8%AF%9D");
}

#[test]
fn header_values_are_sanitised() {
    // 控制字符会破坏请求头，长度也要有上限
    assert_eq!(header_safe(" sk_1\r\nX-Injected: 1 "), "sk_1X-Injected: 1");
    assert_eq!(header_safe(&"k".repeat(500)).chars().count(), HEADER_VALUE_LIMIT);
    // 会话键为空时退回请求 id，请求头里不会出现空值
    let mut p = payload("你好", None);
    p.session_key = "  ".to_string();
    assert_eq!(session_key_of(&p), "req_1");
    // 幂等键只留可见 ASCII
    assert_eq!(idempotency_key_of("req_1"), Some("req_1".to_string()));
    assert_eq!(idempotency_key_of("req\t1\n"), Some("req1".to_string()));
    assert_eq!(idempotency_key_of("  "), None);
    assert_eq!(idempotency_key_of(&"k".repeat(400)).map(|k| k.len()), Some(255));
}

fn history(turns: &[(&str, &str)]) -> Vec<ConversationTurn> {
    turns
        .iter()
        .map(|(role, content)| ConversationTurn {
            role: role.to_string(),
            content: content.to_string(),
        })
        .collect()
}

#[test]
fn local_branch_history_is_sent_only_when_nothing_else_carries_context() {
    let mut p = payload("继续", None);
    p.conversation_history = history(&[("user", "看看目录"), ("assistant", "两个文件")]);
    assert_eq!(
        conversation_history_of(&p),
        Some(json!([{ "role": "user", "content": "看看目录" }, { "role": "assistant", "content": "两个文件" }]))
    );

    // 有响应链、或有会话 id 可以续接时不带：服务端自己的记录才是准的
    let mut chained = payload("继续", Some("resp_prev"));
    chained.conversation_history = p.conversation_history.clone();
    assert_eq!(conversation_history_of(&chained), None);
    let mut empty_chain = payload("继续", Some(""));
    empty_chain.conversation_history = p.conversation_history.clone();
    assert_eq!(conversation_history_of(&empty_chain).is_some(), true);
    let mut resumed = payload("继续", None);
    resumed.session_id = Some("sess_1".into());
    resumed.conversation_history = p.conversation_history.clone();
    assert_eq!(conversation_history_of(&resumed), None);
    assert_eq!(conversation_history_of(&payload("继续", None)), None);

    // 只带最近 20 轮，每轮正文截到 8000 字
    let mut long = payload("继续", None);
    long.conversation_history = (1..=25).flat_map(|n|
        history(&[("user", &format!("q{n}")), ("assistant", "ok")])).collect();
    let turns = conversation_history_of(&long).unwrap();
    assert_eq!(turns.as_array().unwrap().len(), MAX_HISTORY_TURNS * 2);
    assert_eq!(turns[0]["content"], "q6");
    let mut huge = payload("继续", None);
    huge.conversation_history = history(&[("user", "😀"), ("assistant", &"长".repeat(9000))]);
    assert_eq!(conversation_history_of(&huge).unwrap()[1]["content"].as_str().unwrap().chars().count(),
        MAX_HISTORY_CHARS - 1);
    huge.conversation_history = history(&[("user", "孤立问题")]);
    assert_eq!(conversation_history_of(&huge), None);
}

#[tokio::test]
async fn local_branch_history_reaches_both_transports() {
    let runs = vec![run_frame(0, "run.completed", &run_event("run.completed", json!({ "completed": true, "output": "好" })))];
    let responses = vec![
        b"data: {\"type\":\"response.created\",\"response\":{\"id\":\"resp_h\"}}\n\n".to_vec(),
        format!("data: {}\n\n", json!({"type":"response.completed","response":{"id":"resp_h","status":"completed"}})).into_bytes(),
    ];
    let (base_url, log) = spawn_mock(move |head, _| match request_target(head) {
        (_, path) if path == "/v1/runs" => runs_node(runs.clone())(head, &[]),
        _ => sse_reply(responses.clone()),
    })
    .await;

    let mut p = payload("换个思路", None);
    p.conversation_history = history(&[("user", "原问题"), ("assistant", "原回答")]);
    let mut first = p.clone();
    first.request_id = "req_runs".into();

    let (result, _, _) = run_turn(&base_url, all_runs(), first).await;
    assert_eq!(result, Ok(()));
    let (result, emitted, _) = run_turn(&base_url, NodeCapabilities::default(), p).await;
    assert_eq!(result, Ok(()), "{emitted:?}");

    let posts = requests(&log)
        .into_iter()
        .filter(|(head, _)| request_target(head).0 == "POST")
        .collect::<Vec<_>>();
    assert_eq!(posts.len(), 2);
    let expected = json!([{ "role": "user", "content": "原问题" }, { "role": "assistant", "content": "原回答" }]);
    for request in &posts {
        let body = body_json(request);
        assert_eq!(body["conversation_history"], expected);
        // 铁律：带历史时不同时带 previous_response_id，也不带会话 id
        assert!(body.get("previous_response_id").is_none() && body.get("session_id").is_none());
    }
}

#[test]
fn extra_instructions_follow_working_dir_and_skill() {
    assert_eq!(build_extra_instructions(None, None), None);
    assert_eq!(build_extra_instructions(Some("  "), Some("  ")), None);

    let home = dirs::home_dir().unwrap_or_else(|| std::path::PathBuf::from("."));
    let dir = home.join("code/repo").to_string_lossy().to_string();
    assert_eq!(
        build_extra_instructions(Some("~/code/repo"), None),
        Some(format!(
            "Current workspace working directory: `{dir}`. Execute all terminal commands and relative file operations under `{dir}`."
        ))
    );
    assert_eq!(
        build_extra_instructions(None, Some("pdf-tools")),
        Some("Prefer invoking and following the installed Hermes skill `pdf-tools` for this task.".to_string())
    );
    assert_eq!(
        build_extra_instructions(None, Some("pdf-tools  docx")),
        Some("Prefer invoking and following the installed Hermes skills `pdf-tools`, `docx` for this task.".to_string())
    );
    let both = build_extra_instructions(Some("/srv/app"), Some("pdf-tools")).unwrap();
    assert_eq!(both.split("\n\n").count(), 2);
    // 远端机器上的路径原样保留，不展开
    assert_eq!(expand_tilde("~root/x"), "~root/x");
    assert_eq!(expand_tilde("/abs/~/x"), "/abs/~/x");
}

// ---------- 端到端：真实 HTTP + SSE，Responses ----------

#[tokio::test]
async fn streams_full_tool_flow_and_events_larger_than_128kb() {
    let big_output = "输出行\n".repeat(40_000);
    let text_event = format!(
        "event: response.output_text.delta\ndata: {}\n\n",
        json!({"type":"response.output_text.delta","delta":"你好"})
    )
    .into_bytes();
    // "你" 的三个字节被拆到两块里，检验跨块的 UTF-8 解码
    let split_at = text_event.windows(3).position(|w| w == "你".as_bytes()).unwrap() + 2;

    let chunks: Vec<Vec<u8>> = vec![
        sse("response.created", &json!({"type":"response.created","response":{"id":"resp_42"}})),
        b": keep-alive\n\n".to_vec(),
        format!("event: response.reasoning_summary_text.delta\ndata: {}\n\n", json!({"type":"response.reasoning_summary_text.delta","delta":"先看看"})).into_bytes(),
        text_event[..split_at].to_vec(),
        text_event[split_at..].to_vec(),
        sse("response.output_item.added", &json!({"type":"response.output_item.added","item":{"id":"item_0","type":"function_call","call_id":"call_a","name":"terminal","arguments":""}})),
        sse("response.function_call_arguments.delta", &json!({"type":"response.function_call_arguments.delta","item_id":"item_0","delta":"{\"cmd\":"})),
        // 只有 data: 行，事件名靠 JSON 里的 type
        format!("data: {}\n\n", json!({"type":"response.function_call_arguments.delta","item_id":"item_0","delta":"\"ls\"}"})).into_bytes(),
        sse("response.output_item.done", &json!({"type":"response.output_item.done","item":{"id":"item_0","type":"function_call","call_id":"call_a","name":"terminal","arguments":"{\"cmd\":\"ls\"}"}})),
        // 超过 128KB 的工具输出占满一个 SSE 行
        sse("response.output_item.done", &json!({"type":"response.output_item.done","item":{"id":"item_1","type":"function_call_output","call_id":"call_a","output":big_output}})),
        // 超过 128KB 的 response.completed
        sse("response.completed", &json!({"type":"response.completed","response":{"id":"resp_42","status":"completed","output":[{"type":"function_call_output","call_id":"call_a","output":big_output}]}})),
        b"data: [DONE]\n\n".to_vec(),
    ];
    // 工具输出事件与 response.completed 都必须真的超过 128KB，否则这条测试没有覆盖到大事件
    assert!(
        chunks[9].len() > 128 * 1024 && chunks[10].len() > 128 * 1024,
        "大事件尺寸不对: {} / {}",
        chunks[9].len(),
        chunks[10].len()
    );

    let (base_url, log) = spawn_mock(move |_, _| sse_reply(chunks.clone())).await;
    let (result, emitted) = run_stream(&base_url, Some("resp_prev")).await;
    assert_eq!(result, Ok(()));
    assert_eq!(
        emitted,
        vec![
            StreamEvent::Started { response_id: "resp_42".into(), run_id: None, session_id: None, supports_steer: None },
            StreamEvent::ReasoningDelta { delta: "先看看".into(), summary_only: false },
            StreamEvent::TextDelta { delta: "你好".into() },
            StreamEvent::ToolCallStarted { call_id: "call_a".into(), name: "terminal".into(), arguments: String::new() },
            StreamEvent::ToolCallArgsDelta { call_id: "call_a".into(), delta: "{\"cmd\":".into() },
            StreamEvent::ToolCallArgsDelta { call_id: "call_a".into(), delta: "\"ls\"}".into() },
            StreamEvent::ToolCallStarted { call_id: "call_a".into(), name: "terminal".into(), arguments: "{\"cmd\":\"ls\"}".into() },
            StreamEvent::ToolCallFinished { call_id: "call_a".into(), output: big_output.clone(), is_error: false },
            StreamEvent::Completed { response_id: "resp_42".into(), run_id: None, session_id: None, incomplete: false, cancelled: false, warning: None, unsaved: false },
        ]
    );

    // 请求形态：只带 previous_response_id，没有 conversation_history
    let mut seen = requests(&log);
    assert_eq!(seen.len(), 1);
    let (head, body) = seen.remove(0);
    assert!(head.starts_with("POST /v1/responses HTTP/1.1\r\n"), "{head}");
    assert!(has_header(&head, "Authorization: Bearer test-key"));
    assert!(has_header(&head, "Accept: text/event-stream"));
    assert!(has_header(&head, "X-Hermes-Session-Key: sk_test"));
    assert!(!has_header(&head, "X-Hermes-Session-Id"));
    assert_eq!(
        serde_json::from_slice::<Value>(&body).unwrap(),
        json!({"model":"hermes-agent","input":"你好","stream":true,"store":true,"previous_response_id":"resp_prev"})
    );
}

#[tokio::test]
async fn responses_done_marker_commits_but_bare_eof_does_not() {
    let chunks = vec![
        b"data: {\"type\":\"response.created\",\"response\":{\"id\":\"resp_7\"}}\n\n".to_vec(),
        format!("data: {}\n\n", json!({"type":"response.output_text.delta","delta":"部分回答"})).into_bytes(),
    ];
    let partial = chunks.clone();
    let (url, _) = spawn_mock(move |_, _| sse_reply(partial.clone())).await;
    let (result, events) = run_stream(&url, None).await;
    assert!(result.is_err());
    assert!(matches!(events.last(), Some(StreamEvent::Error { .. })));
    assert!(!events.iter().any(|e| matches!(e, StreamEvent::Completed { .. })));
    let mut chunks = chunks;
    chunks.push(b"data: [DONE]\n\n".to_vec());
    let (base_url, log) = spawn_mock(move |_, _| sse_reply(chunks.clone())).await;

    let (result, emitted) = run_stream(&base_url, None).await;
    assert_eq!(result, Ok(()));
    assert_eq!(
        emitted,
        vec![
            StreamEvent::Started { response_id: "resp_7".into(), run_id: None, session_id: None, supports_steer: None },
            StreamEvent::TextDelta { delta: "部分回答".into() },
            StreamEvent::Completed { response_id: "resp_7".into(), run_id: None, session_id: None, incomplete: false, cancelled: false, warning: None, unsaved: false },
        ]
    );
    let body = body_json(&requests(&log)[0]);
    assert_eq!(body, json!({"model":"hermes-agent","input":"你好","stream":true,"store":true}));
    assert!(body.get("previous_response_id").is_none());

    // 空字符串的 previous_response_id 同样不传
    let (result, _) = run_stream(&base_url, Some("")).await;
    assert_eq!(result, Ok(()));
    let body = body_json(&requests(&log)[1]);
    assert!(body.get("previous_response_id").is_none());
}

#[tokio::test]
async fn responses_request_carries_images_instructions_model_and_session() {
    let chunks = vec![
        b"data: {\"type\":\"response.created\",\"response\":{\"id\":\"resp_img\"}}\n\n".to_vec(),
        // 终态带用量
        format!("data: {}\n\n", json!({"type":"response.completed","response":{"id":"resp_img","status":"completed","usage":{"input_tokens":11,"output_tokens":4,"total_tokens":15}}})).into_bytes(),
    ];
    let (base_url, log) = spawn_mock(move |_, _| {
        (
            200,
            vec![
                ("content-type", "text/event-stream".to_string()),
                ("x-hermes-session-id", "sess_img".to_string()),
            ],
            chunks.clone(),
        )
    })
    .await;

    let mut p = payload("这张图里是什么？", None);
    p.images = vec![
        ImageAttachmentInput { name: "shot.png".into(), data_url: PNG.to_string() },
        // 非图片的 data URL、文件引用一律不能发给 Hermes（它会对这些回 400）
        ImageAttachmentInput { name: "note.txt".into(), data_url: "data:text/plain;base64,aGVsbG8=".to_string() },
        ImageAttachmentInput { name: "a.pdf".into(), data_url: "file:///tmp/a.pdf".to_string() },
    ];
    p.working_dir = Some("~/code/repo".to_string());
    p.skill_hint = Some("pdf-tools".to_string());
    p.model_override = Some("gpt-test".to_string());
    p.session_id = Some("sess_img".to_string());

    let (result, emitted) = run_responses(&base_url, p).await;
    assert_eq!(result, Ok(()));
    assert_eq!(
        emitted,
        vec![
            StreamEvent::Started { response_id: "resp_img".into(), run_id: None, session_id: Some("sess_img".into()), supports_steer: None },
            StreamEvent::Usage { input_tokens: 11, output_tokens: 4, total_tokens: 15 },
            StreamEvent::Completed { response_id: "resp_img".into(), run_id: None, session_id: Some("sess_img".into()), incomplete: false, cancelled: false, warning: None, unsaved: false },
        ]
    );

    let home = dirs::home_dir().unwrap_or_else(|| std::path::PathBuf::from("."));
    let dir = home.join("code/repo").to_string_lossy().to_string();
    let seen = requests(&log);
    let (head, body) = &seen[0];
    assert!(has_header(head, "X-Hermes-Session-Key: sk_test"));
    assert!(has_header(head, "X-Hermes-Session-Id: sess_img"));
    let body = serde_json::from_slice::<Value>(body).unwrap();
    assert_eq!(body["model"], "gpt-test");
    assert_eq!(
        body["input"],
        json!([{ "role": "user", "content": [
            { "type": "input_text", "text": "这张图里是什么？" },
            { "type": "input_image", "image_url": PNG }
        ] }])
    );
    assert_eq!(
        body["instructions"],
        json!(format!(
            "Current workspace working directory: `{dir}`. Execute all terminal commands and relative file operations under `{dir}`.\n\nPrefer invoking and following the installed Hermes skill `pdf-tools` for this task."
        ))
    );
    // 铁律：不传 conversation_history、不传 input_file / file_id
    assert!(body.get("conversation_history").is_none());
    assert!(!body.to_string().contains("input_file") && !body.to_string().contains("file_id"));
    assert!(!body.to_string().contains("data:text/plain") && !body.to_string().contains("file://"));
}

#[tokio::test]
async fn http_and_stream_failures_are_reported_as_error_events() {
    // 鉴权失败
    let (base_url, _) = spawn_mock(|_, _| json_reply(401, "{\"error\":{\"message\":\"Invalid API key\",\"type\":\"auth\"}}")).await;
    let (result, emitted) = run_stream(&base_url, None).await;
    assert_eq!(result, Err("API Key 认证失败 (401)".to_string()));
    assert_eq!(emitted, vec![StreamEvent::Error { message: "API Key 认证失败 (401)".into(), status: Some(401), code: None }]);

    // 非 JSON 的错误正文
    let (base_url, _) = spawn_mock(|_, _| json_reply(500, "internal boom")).await;
    let (result, emitted) = run_stream(&base_url, None).await;
    assert_eq!(result, Err("Hermes 返回 HTTP 500: internal boom".to_string()));
    assert_eq!(emitted, vec![StreamEvent::Error { message: "Hermes 返回 HTTP 500: internal boom".into(), status: Some(500), code: None }]);

    // 流中途服务端报错
    let chunks = vec![
        b"data: {\"type\":\"response.created\",\"response\":{\"id\":\"resp_5\"}}\n\n".to_vec(),
        format!("data: {}\n\n", json!({"type":"response.failed","response":{"error":{"code":"server_error","message":"模型调用超时"}}})).into_bytes(),
    ];
    let (base_url, _) = spawn_mock(move |_, _| sse_reply(chunks.clone())).await;
    let (result, emitted) = run_stream(&base_url, None).await;
    assert_eq!(result, Err("模型调用超时".to_string()));
    assert_eq!(
        emitted,
        vec![
            StreamEvent::Started { response_id: "resp_5".into(), run_id: None, session_id: None, supports_steer: None },
            StreamEvent::Error { message: "模型调用超时".into(), status: None, code: Some("server_error".into()) },
        ]
    );

    // 没有服务在听
    let closed = closed_port();
    let (result, emitted) = run_stream(&format!("http://127.0.0.1:{closed}"), None).await;
    let message = result.unwrap_err();
    assert!(message.starts_with("请求 /v1/responses 失败: 无法连接"), "{message}");
    assert_eq!(emitted, vec![StreamEvent::Error { message, status: None, code: None }]);
}

// ---------- 端到端：真实 HTTP + SSE，Runs ----------

/// 一轮完整的 Runs 事件流：工具、审批、思考、评注、正文、终态
fn full_runs_stream() -> Vec<Vec<u8>> {
    vec![
        b": open\n\n".to_vec(),
        run_frame(0, "tool.started", &run_event("tool.started", json!({
            "tool": "terminal", "preview": "ls -la", "tool_call_id": "call_1"
        }))),
        b": keepalive\n\n".to_vec(),
        run_frame(1, "tool.completed", &run_event("tool.completed", json!({
            "tool": "terminal", "duration": 0.12, "error": false, "tool_call_id": "call_1", "preview": "a.txt"
        }))),
        run_frame(2, "approval.request", &run_event("approval.request", json!({
            "kind": "approval", "prompt_id": "ap_1", "execution_generation": 3,
            "command": "rm -rf build", "description": "清理构建产物", "choices": ["once", "session", "always", "deny"]
        }))),
        run_frame(3, "approval.responded", &run_event("approval.responded", json!({
            "choice": "once", "request_id": "ap_1", "resolved": 1
        }))),
        run_frame(4, "run.steered", &run_event("run.steered", json!({ "accepted": true }))),
        run_frame(5, "reasoning.available", &run_event("reasoning.available", json!({ "text": "先想一下" }))),
        run_frame(6, "message.interim", &run_event("message.interim", json!({
            "text": "我先清理构建产物。", "already_streamed": false
        }))),
        run_frame(7, "message.delta", &run_event("message.delta", json!({ "delta": "清理完" }))),
        run_frame(8, "message.delta", &run_event("message.delta", json!({ "delta": "了。" }))),
        run_frame(9, "run.completed", &run_event("run.completed", json!({
            "completed": true, "partial": false, "interrupted": false, "output": "清理完了。",
            "usage": { "input_tokens": 120, "output_tokens": 34, "total_tokens": 154 }
        }))),
        b": stream closed\n\n".to_vec(),
    ]
}

#[tokio::test]
async fn runs_turn_streams_tools_approval_text_and_usage() {
    let (base_url, log) = spawn_mock(runs_node(full_runs_stream())).await;

    let mut p = payload("清理构建产物", None);
    p.working_dir = Some("~/code/repo".to_string());
    p.session_id = Some("sess_1".to_string());
    let (result, emitted, run_id) = run_turn(&base_url, all_runs(), p).await;

    assert_eq!(result, Ok(()));
    // run_id 在订阅事件之前就写进了 slot，Esc 才停得掉远端任务
    assert_eq!(run_id.as_deref(), Some("run_abc"));
    let home = dirs::home_dir().unwrap_or_else(|| std::path::PathBuf::from("."));
    let dir = home.join("code/repo").to_string_lossy().to_string();
    assert_eq!(
        emitted,
        vec![
            StreamEvent::Started { response_id: String::new(), run_id: Some("run_abc".into()), session_id: Some("sess_9".into()), supports_steer: None },
            StreamEvent::ToolCallStarted { call_id: "call_1".into(), name: "terminal".into(), arguments: "ls -la".into() },
            StreamEvent::ToolCallFinished { call_id: "call_1".into(), output: "a.txt".into(), is_error: false },
            StreamEvent::ApprovalRequested {
                choices: Some(vec!["once".into(), "session".into(), "always".into(), "deny".into()]),
                jobs: None,
                jobs_unsupported: false,
                run_id: "run_abc".into(),
                approval_id: "ap_1".into(),
                tool_name: "terminal".into(),
                command_preview: "rm -rf build".into(),
                detail: pretty(&run_event("approval.request", json!({
                    "kind": "approval", "prompt_id": "ap_1", "execution_generation": 3,
                    "command": "rm -rf build", "description": "清理构建产物", "choices": ["once", "session", "always", "deny"]
                }))),
            },
            StreamEvent::ApprovalResolved { approval_id: "ap_1".into(), choice: "once".into() },
            StreamEvent::ReasoningDelta { delta: "先想一下".into(), summary_only: true },
            StreamEvent::TextDelta { delta: "我先清理构建产物。\n\n".into() },
            StreamEvent::TextDelta { delta: "清理完".into() },
            StreamEvent::TextDelta { delta: "了。".into() },
            StreamEvent::Usage { input_tokens: 120, output_tokens: 34, total_tokens: 154 },
            StreamEvent::Completed { response_id: String::new(), run_id: Some("run_abc".into()), session_id: Some("sess_9".into()), incomplete: false, cancelled: false, warning: None, unsaved: false },
        ]
    );

    // 请求形态
    let seen = requests(&log);
    let mut targets: Vec<(String, String)> = seen.iter().map(|(head, _)| request_target(head)).collect();
    assert_eq!(&targets[..3], &[
        ("POST".to_string(), "/v1/runs".to_string()),
        ("GET".to_string(), "/v1/runs/run_abc".to_string()),
        ("GET".to_string(), "/v1/runs/run_abc/events".to_string()),
    ]);
    targets.clear();
    let (create, _) = &seen[0];
    assert!(has_header(create, "Authorization: Bearer test-key"));
    assert!(has_header(create, "X-Hermes-Session-Key: sk_test"));
    assert!(has_header(create, "Idempotency-Key: req_1"));
    let body = body_json(&seen[0]);
    assert_eq!(
        body,
        json!({
            "model": "hermes-agent",
            "input": "清理构建产物",
            "instructions": format!(
                "Current workspace working directory: `{dir}`. Execute all terminal commands and relative file operations under `{dir}`."
            ),
            "session_id": "sess_1"
        })
    );
    let (status, _) = &seen[1];
    assert!(has_header(status, "Authorization: Bearer test-key"));
    let (events, _) = &seen[2];
    assert!(has_header(events, "Accept: text/event-stream"));
    assert!(has_header(events, "Authorization: Bearer test-key"));
}

#[tokio::test]
async fn runs_turn_sends_images_as_multimodal_content() {
    let (base_url, log) = spawn_mock(runs_node(vec![run_frame(0, "run.completed", &run_event("run.completed", json!({
        "completed": true, "output": "图里是一只猫。"
    })))]))
    .await;

    let mut p = payload("这是什么？", None);
    p.images = vec![
        ImageAttachmentInput { name: "a.png".into(), data_url: PNG.to_string() },
        ImageAttachmentInput { name: "b.jpg".into(), data_url: "data:image/jpeg;base64,/9j/".to_string() },
        // 非图片的不发
        ImageAttachmentInput { name: "c.txt".into(), data_url: "data:text/plain;base64,aGk=".to_string() },
    ];
    let (result, emitted, _) = run_turn(&base_url, all_runs(), p).await;

    assert_eq!(result, Ok(()));
    assert_eq!(
        emitted,
        vec![
            StreamEvent::Started { response_id: String::new(), run_id: Some("run_abc".into()), session_id: Some("sess_9".into()), supports_steer: None },
            StreamEvent::TextDelta { delta: "图里是一只猫。".into() },
            StreamEvent::Completed { response_id: String::new(), run_id: Some("run_abc".into()), session_id: Some("sess_9".into()), incomplete: false, cancelled: false, warning: None, unsaved: false },
        ]
    );
    let body = body_json(&requests(&log)[0]);
    assert_eq!(
        body["input"],
        json!([{ "role": "user", "content": [
            { "type": "text", "text": "这是什么？" },
            { "type": "image_url", "image_url": { "url": PNG } },
            { "type": "image_url", "image_url": { "url": "data:image/jpeg;base64,/9j/" } }
        ] }])
    );
    let text = body.to_string();
    assert!(!text.contains("data:text/plain") && !text.contains("input_file") && !text.contains("file_id"));
}

#[tokio::test]
async fn runs_without_session_id_in_create_response_reports_it_from_run_status() {
    let (base_url, _) = spawn_mock(runs_node(vec![run_frame(0, "run.cancelled", &run_event("run.cancelled", json!({
        "completed": false, "interrupted": true
    })))]))
    .await;
    let (result, emitted, run_id) = run_turn(&base_url, all_runs(), payload("你好", None)).await;
    assert_eq!(result, Ok(()));
    assert_eq!(run_id.as_deref(), Some("run_abc"));
    assert_eq!(
        emitted,
        vec![
            StreamEvent::Started { response_id: String::new(), run_id: Some("run_abc".into()), session_id: Some("sess_9".into()), supports_steer: None },
            StreamEvent::Completed { response_id: String::new(), run_id: Some("run_abc".into()), session_id: Some("sess_9".into()), incomplete: false, cancelled: true, warning: None, unsaved: false },
        ]
    );
}

#[tokio::test]
async fn runs_transport_is_chosen_by_capabilities_config_and_chain() {
    let responses = vec![
        b"data: {\"type\":\"response.created\",\"response\":{\"id\":\"resp_r\"}}\n\n".to_vec(),
        format!("data: {}\n\n", json!({"type":"response.completed","response":{"id":"resp_r","status":"completed"}})).into_bytes(),
    ];
    // 两种端点都在：看谁被调用
    let (base_url, log) = spawn_mock(move |head, _| match request_target(head) {
        (method, path) if method == "POST" && path == "/v1/runs" => {
            json_reply(202, r#"{"run_id":"run_abc"}"#)
        }
        (method, path) if method == "POST" && path == "/v1/responses" => sse_reply(responses.clone()),
        _ => runs_node(vec![b": stream closed\n\n".to_vec()])(head, &[]),
    })
    .await;

    let posted = |log: &RequestLog| {
        requests(log)
            .iter()
            .filter(|(head, _)| head.starts_with("POST /v1/runs "))
            .count()
    };

    // 能力位说不支持 runs：直接走 Responses
    let (_, emitted, run_id) = run_turn(&base_url, NodeCapabilities::default(), payload("你好", None)).await;
    assert_eq!(run_id, None);
    assert_eq!(emitted[0], StreamEvent::Started { response_id: "resp_r".into(), run_id: None, session_id: None, supports_steer: None });
    assert_eq!(posted(&log), 0);

    // 支持 runs：走 Runs
    let (result, _, run_id) = run_turn(&base_url, all_runs(), payload("你好", None)).await;
    assert_eq!(run_id.as_deref(), Some("run_abc"));
    assert_eq!(posted(&log), 1, "{result:?}");

    // 支持 runs，但这条会话带着 previous_response_id：留在 Responses 链上
    let (_, emitted, run_id) = run_turn(&base_url, all_runs(), payload("你好", Some("resp_prev"))).await;
    assert_eq!(run_id, None);
    assert_eq!(emitted[0], StreamEvent::Started { response_id: "resp_r".into(), run_id: None, session_id: None, supports_steer: None });
    assert_eq!(posted(&log), 1);
}

#[test]
fn transport_setting_overrides_capabilities() {
    let mut p = profile("http://127.0.0.1:8642");
    assert_eq!(transport_of(&p), Transport::Auto);
    p.transport = Some("runs".to_string());
    assert_eq!(transport_of(&p), Transport::Runs);
    p.transport = Some(" responses ".to_string());
    assert_eq!(transport_of(&p), Transport::Responses);
    p.transport = Some("nonsense".to_string());
    assert_eq!(transport_of(&p), Transport::Auto);
}

#[tokio::test]
async fn production_client_does_not_forward_submissions_to_redirect_targets() {
    let (base, log) = spawn_mock(|_, _| (307, vec![("location", "/other".into())], vec![])).await;
    let error = execute_agent_turn_with(crate::new_http_client(), profile(&base), all_runs(),
        bot_payload("coder"), Arc::new(Mutex::new(None)), &|_| {}).await.unwrap_err();
    assert_eq!(error.status, Some(307));
    assert_eq!(paths_of(&log), ["/p/coder/v1/runs"]);
}

#[tokio::test]
async fn bot_errors_redact_node_and_bot_keys_in_both_return_and_channel() {
    use crate::config::AppConfig;
    use crate::keychain::testing::FakeVault;

    for (transport, streamed) in [("runs", false), ("responses", false), ("responses", true)] {
        let (base, log) = spawn_mock(move |_, _| {
            let error = json!({"message": "sample*root alpha_key beta#key", "code": "server_error"});
            if streamed {
                sse_reply(vec![sse("response.failed", &json!({"response": {"error": error}}))])
            } else {
                json_reply(500, &json!({"error": error}).to_string())
            }
        }).await;
        let vault = FakeVault::default();
        vault.insert("profile:local:api_key", "sample*root");
        vault.insert("profile:local:bot:coder", "alpha_key");
        vault.insert("profile:local:bot:review", "beta#key");
        let mut node = profile(&base);
        node.api_key.clear();
        node.transport = Some(transport.into());
        node.credential_store = Some("keychain".into());
        node.keychain_bots = vec!["coder".into(), "review".into()];
        let config = vault.manager().fill(AppConfig {
            active_profile: node.id.clone(), profiles: vec![node],
        }, None);
        let (result, events) = run_turn_on(&config.profiles[0], bot_payload("coder")).await;
        let safe = "[redacted] [redacted] [redacted]";
        let message = if streamed { safe.to_owned() } else { format!("Hermes 返回 HTTP 500: {safe}") };
        assert_eq!(result.unwrap_err(), message);
        assert_eq!(events, [StreamEvent::Error {
            message, status: (!streamed).then_some(500), code: Some("server_error".into()),
        }]);
        assert_eq!(paths_of(&log), [format!("/p/coder/v1/{transport}")]);
        assert!(has_header(&requests(&log)[0].0, "Authorization: Bearer alpha_key"));
    }
}

#[tokio::test]
async fn submitted_turn_never_switches_endpoint_and_preserves_failure_metadata() {
    for (status, code) in [
        (404, "profile_unknown"), (405, "not_allowed"), (401, "unauthorized"),
        (403, "forbidden"), (409, "permission_denied"), (409, "unknown_execution"),
        (409, "admission_conflict"), (409, "idempotency_key_conflict"), (409, "session_busy"),
        (503, "admission_queued"),
    ] {
        for runs in [true, false] {
            let body = if runs { json!({"error":{"message":"opaque","code":code}}) }
                else { json!({"message":"opaque","code":code}) };
            let (base, log) = spawn_mock(move |_, _| json_reply(status, &body.to_string())).await;
            let events = StdMutex::new(Vec::new());
            let caps = if runs { all_runs() } else { NodeCapabilities::default() };
            let error = execute_agent_turn_with(Client::new(), profile(&base), caps, bot_payload("coder"),
                Arc::new(Mutex::new(None)), &|event| events.lock().unwrap().push(event)).await.unwrap_err();
            assert_eq!(error.status, Some(status));
            assert_eq!(error.code.as_deref(), Some(code));
            assert_eq!(events.into_inner().unwrap(), [error.event()]);
            let ipc = serde_json::to_value(error.event()).unwrap();
            assert_eq!(ipc["status"], status);
            assert_eq!(ipc["code"], code);
            assert_eq!(paths_of(&log), [if runs { "/p/coder/v1/runs" } else { "/p/coder/v1/responses" }]);
        }
    }
}

#[tokio::test]
async fn runs_http_failures_are_reported_without_touching_responses() {
    for (code, body, expected) in [
        (401u16, "{\"error\":{\"message\":\"Invalid API key\"}}", "API Key 认证失败 (401)"),
        (400u16, "{\"error\":{\"message\":\"Unknown session\"}}", "Hermes 返回 HTTP 400: Unknown session"),
        (429u16, "{\"error\":{\"message\":\"Too many concurrent requests\"}}", "Hermes 返回 HTTP 429: Too many concurrent requests"),
        (500u16, "boom", "Hermes 返回 HTTP 500: boom"),
    ] {
        let (base_url, log) = spawn_mock(move |_, _| json_reply(code, body)).await;
        let (result, emitted, run_id) = run_turn(&base_url, all_runs(), payload("你好", None)).await;
        assert_eq!(result, Err(expected.to_string()), "{code}");
        assert_eq!(emitted, vec![StreamEvent::Error { message: expected.to_string(), status: Some(code), code: None }], "{code}");
        assert_eq!(run_id, None, "{code}");
        // 只试了 /v1/runs 一次，没有换 Responses 再发一遍
        assert_eq!(requests(&log).len(), 1, "{code}");
    }

    // 没有服务在听
    let closed = closed_port();
    let (result, emitted, _) = run_turn(&format!("http://127.0.0.1:{closed}"), all_runs(), payload("你好", None)).await;
    let message = result.unwrap_err();
    assert!(message.starts_with("请求 /v1/runs 失败: 无法连接"), "{message}");
    assert_eq!(emitted, vec![StreamEvent::Error { message, status: None, code: None }]);
}

#[tokio::test]
async fn runs_create_response_without_run_id_is_an_error() {
    let (base_url, log) = spawn_mock(|_, _| json_reply(200, "{\"status\":\"started\"}")).await;
    let (result, emitted, run_id) = run_turn(&base_url, all_runs(), payload("你好", None)).await;
    assert_eq!(result, Err("Hermes 没有返回 run_id".to_string()));
    assert_eq!(emitted, vec![StreamEvent::Error { message: "Hermes 没有返回 run_id".to_string(), status: None, code: None }]);
    assert_eq!(run_id, None);
    assert_eq!(requests(&log).len(), 1);
}

#[tokio::test]
async fn runs_event_stream_failure_stops_the_orphaned_run() {
    for code in [404u16, 409, 500] {
        let stopped = Arc::new(AtomicUsize::new(0));
        let counter = stopped.clone();
        let (base_url, _) = spawn_mock(move |head, _| match request_target(head) {
            (method, path) if method == "POST" && path == "/v1/runs" => {
                json_reply(202, r#"{"run_id":"run_abc"}"#)
            }
            (method, path) if method == "POST" && path.ends_with("/stop") => {
                counter.fetch_add(1, Ordering::Relaxed);
                json_reply(200, "{\"run_id\":\"run_abc\",\"status\":\"stopping\"}")
            }
            (method, path) if method == "GET" && path.ends_with("/events") => {
                json_reply(code, "{\"error\":{\"message\":\"no such stream\"}}")
            }
            _ => json_reply(200, "{\"run_id\":\"run_abc\"}"),
        })
        .await;
        let (result, emitted, run_id) = run_turn(&base_url, all_runs(), payload("你好", None)).await;
        assert!(result.is_err(), "{code} {emitted:?}");
        assert_eq!(run_id.as_deref(), Some("run_abc"));
        assert_eq!(emitted[0].type_name(), "started");
        assert_eq!(emitted.last().unwrap().type_name(), "error");
        // run 已经在服务端起来了，订阅不上就得停掉
        assert_eq!(stopped.load(Ordering::Relaxed), 1, "{code}");
    }
}

#[tokio::test]
async fn runs_stream_breaking_midway_reports_error_and_leaves_the_run_alive() {
    let stopped = Arc::new(AtomicUsize::new(0));
    let counter = stopped.clone();
    // 先正常下发一帧，随后是非法的 UTF-8 字节，流在半路断掉
    let stream = vec![
        run_frame(0, "message.delta", &run_event("message.delta", json!({ "delta": "写到一半" }))),
        b"data: \xff\xfe\xfd\n\n".to_vec(),
    ];
    let (base_url, _) = spawn_mock(move |head, _| match request_target(head) {
        (method, path) if method == "POST" && path.ends_with("/stop") => {
            counter.fetch_add(1, Ordering::Relaxed);
            json_reply(200, "{}")
        }
        _ => runs_node(stream.clone())(head, &[]),
    })
    .await;
    let (result, emitted, _) = run_turn(&base_url, all_runs(), payload("你好", None)).await;
    let message = result.unwrap_err();
    assert!(message.starts_with("SSE 流中断: 响应不是合法的 UTF-8"), "{message}");
    assert_eq!(emitted[1], StreamEvent::TextDelta { delta: "写到一半".into() });
    assert_eq!(emitted.last().unwrap().type_name(), "error");
    // 任务可能还在服务端正常推进：不因为传输抖动把它掐掉
    assert_eq!(stopped.load(Ordering::Relaxed), 0);
}

#[tokio::test]
async fn runs_budget_exhaustion_completes_as_incomplete() {
    let stream = vec![
        run_frame(0, "message.delta", &run_event("message.delta", json!({ "delta": "做了三步。" }))),
        run_frame(1, "run.failed", &run_event("run.failed", json!({
            "completed": false, "partial": true, "interrupted": false,
            "turn_exit_reason": "max_iterations_reached(25/25)", "output": "做了三步。",
            "usage": { "input_tokens": 900, "output_tokens": 400, "total_tokens": 1300 }
        }))),
    ];
    let (base_url, _) = spawn_mock(runs_node(stream)).await;
    let (result, emitted, _) = run_turn(&base_url, all_runs(), payload("继续做", None)).await;
    assert_eq!(result, Ok(()));
    assert_eq!(
        emitted,
        vec![
            StreamEvent::Started { response_id: String::new(), run_id: Some("run_abc".into()), session_id: Some("sess_9".into()), supports_steer: None },
            StreamEvent::TextDelta { delta: "做了三步。".into() },
            StreamEvent::Usage { input_tokens: 900, output_tokens: 400, total_tokens: 1300 },
            StreamEvent::Completed { response_id: String::new(), run_id: Some("run_abc".into()), session_id: Some("sess_9".into()), incomplete: true, cancelled: false, warning: None, unsaved: false },
        ]
    );
}

#[tokio::test]
async fn runs_failure_mid_stream_reports_error() {
    let stream = vec![
        run_frame(0, "message.delta", &run_event("message.delta", json!({ "delta": "写到一半" }))),
        run_frame(1, "run.failed", &run_event("run.failed", json!({
            "completed": false, "partial": false, "interrupted": false, "error": "model provider timeout"
        }))),
    ];
    let (base_url, _) = spawn_mock(runs_node(stream)).await;
    let (result, emitted, _) = run_turn(&base_url, all_runs(), payload("你好", None)).await;
    assert_eq!(result, Err("model provider timeout".to_string()));
    assert_eq!(emitted.last().unwrap(), &StreamEvent::Error { message: "model provider timeout".into(), status: None, code: None });
    assert_eq!(emitted.len(), 3);
}

/// 和 runs_node 相同，只是 run 状态由调用方给
fn runs_node_with_status(events: Vec<Vec<u8>>, status: Reply) -> impl Fn(&str, &[u8]) -> Reply {
    move |head, _| match request_target(head) {
        (method, path) if method == "POST" && path == "/v1/runs" => {
            json_reply(202, r#"{"run_id":"run_abc","status":"started","replayed":false}"#)
        }
        (method, path) if method == "GET" && path == "/v1/runs/run_abc" => status.clone(),
        (method, path) if method == "GET" && path == "/v1/runs/run_abc/events" => {
            sse_reply(events.clone())
        }
        _ => json_reply(404, "{\"error\":{\"message\":\"not found\"}}"),
    }
}

#[tokio::test]
async fn runs_stream_ending_before_the_terminal_event_completes_only_if_the_run_did() {
    // 事件流在终态之前断了，但任务其实在服务端跑完了：按状态收尾，正文和用量从状态里补齐
    let events = vec![b": stream closed\n\n".to_vec()];
    let status = r#"{"run_id":"run_abc","status":"completed","session_id":"sess_9","completed":true,"output":"完整回答。","usage":{"input_tokens":12,"output_tokens":5}}"#;
    let (base_url, log) = spawn_mock(runs_node_with_status(events, json_reply(200, status))).await;

    let (result, emitted, _) = run_turn(&base_url, all_runs(), payload("你好", None)).await;
    assert_eq!(result, Ok(()));
    assert_eq!(
        emitted,
        vec![
            StreamEvent::Started { response_id: String::new(), run_id: Some("run_abc".into()), session_id: Some("sess_9".into()), supports_steer: None },
            StreamEvent::TextDelta { delta: "完整回答。".into() },
            StreamEvent::Usage { input_tokens: 12, output_tokens: 5, total_tokens: 17 },
            StreamEvent::Completed { response_id: String::new(), run_id: Some("run_abc".into()), session_id: Some("sess_9".into()), incomplete: false, cancelled: false, warning: None, unsaved: false },
        ]
    );
    // 断流之后回头查了一次任务状态
    let targets = requests(&log).iter().map(|(head, _)| request_target(head)).collect::<Vec<_>>();
    assert_eq!(
        targets,
        vec![
            ("POST".to_string(), "/v1/runs".to_string()),
            ("GET".to_string(), "/v1/runs/run_abc".to_string()),
            ("GET".to_string(), "/v1/runs/run_abc/events".to_string()),
            ("GET".to_string(), "/v1/runs/run_abc".to_string()),
        ]
    );

    // 正文已经下发了一部分：状态里的完整回答不再重复下发
    let events = vec![run_frame(0, "message.delta", &run_event("message.delta", json!({ "delta": "前半句" })))];
    let status = r#"{"run_id":"run_abc","status":"completed","output":"前半句，后半句。"}"#;
    let (base_url, _) = spawn_mock(runs_node_with_status(events, json_reply(200, status))).await;
    let (result, emitted, _) = run_turn(&base_url, all_runs(), payload("你好", None)).await;
    assert_eq!(result, Ok(()));
    assert_eq!(
        emitted,
        vec![
            StreamEvent::Started { response_id: String::new(), run_id: Some("run_abc".into()), session_id: None, supports_steer: None },
            StreamEvent::TextDelta { delta: "前半句".into() },
            StreamEvent::TextDelta { delta: "，后半句。".into() },
            StreamEvent::Completed { response_id: String::new(), run_id: Some("run_abc".into()), session_id: None, incomplete: false, cancelled: false, warning: None, unsaved: false },
        ]
    );
}

#[tokio::test]
async fn early_eof_requires_exact_unicode_prefix_and_success_without_replaying_interim() {
    for (kind, output, expected) in [
        ("completed", "早\n\n中😀。", "早\n\n中😀。"),
        ("completed", "早\n\n中😀", "早\n\n中😀"),
        ("completed", "早\n\n中", "早\n\n中😀"),
        ("completed", "中😀。", "早\n\n中😀。"),
        ("completed", "晚😀。", "早\n\n中😀"),
        ("completed", "早\n\n中😃。", "早\n\n中😀"),
        ("cancelled", "早\n\n中😀。", "早\n\n中😀"),
        ("failed", "早\n\n中😀。", "早\n\n中😀"),
        ("incomplete", "早\n\n中😀。", "早\n\n中😀"),
    ] {
        let frames = vec![
            run_frame(0, "message.interim", &json!({"text":"早"})),
            run_frame(1, "message.interim", &json!({"text":"早"})),
            run_frame(2, "message.delta", &json!({"delta":"中"})),
            run_frame(3, "message.delta", &json!({"delta":"😀"})),
            run_frame(4, "message.interim", &json!({"text":"中😀","already_streamed":true})),
        ];
        let status = json!({"run_id":"run_abc","status":kind,"output":output});
        let (url, log) = spawn_mock(runs_node_with_status(frames, json_reply(200, &status.to_string()))).await;
        let (result, emitted, _) = run_turn(&url, all_runs(), payload("x", None)).await;
        let joined = emitted.iter().filter_map(|e| match e {
            StreamEvent::TextDelta { delta } => Some(delta.as_str()), _ => None,
        }).collect::<String>();
        assert_eq!(joined, expected);
        assert_eq!(result.is_err(), kind == "failed");
        assert_eq!(requests(&log).iter().filter(|(h,_)| h.starts_with("POST ")).count(), 1);
    }
}

#[tokio::test]
async fn early_eof_preserves_lookup_denials_and_nonterminal_admissions() {
    for (http, body, status, code) in [
        (200, r#"{"status":"unknown"}"#, None, Some("unknown_execution")),
        (200, r#"{"status":"queued"}"#, None, Some("admission_queued")),
        (409, r#"{"error":{"code":"unknown_execution"}}"#, Some(409), Some("unknown_execution")),
        (503, r#"{"code":"admission_queued"}"#, Some(503), Some("admission_queued")),
        (401, "denied", Some(401), None),
        (404, "missing", Some(404), None),
        (500, "boom", Some(500), None),
    ] {
        let (url, log) = spawn_mock(runs_node_with_status(vec![], json_reply(http, body))).await;
        let (result, events, _) = run_turn(&url, all_runs(), payload("x", None)).await;
        let error = StreamEvent::Error {
            message: result.unwrap_err(), status, code: code.map(str::to_string),
        };
        assert_eq!(events.last(), Some(&error));
        assert_eq!(requests(&log).iter().filter(|(h, _)| h.starts_with("POST ")).count(), 1);
    }
}

#[tokio::test]
async fn runs_stream_ending_while_the_run_is_still_going_reports_an_error() {
    // 以前这里会发一枚 completed：跑到一半断网的残缺回答被标成 done，续聊时还拿它当上下文
    for status in [
        json_reply(200, r#"{"run_id":"run_abc","status":"running"}"#),
        json_reply(200, r#"{"run_id":"run_abc","status":"waiting_for_approval"}"#),
        json_reply(200, r#"{"run_id":"run_abc","status":"stopping"}"#),
        // 没见过的状态也按没跑完处理，宁可不认
        json_reply(200, r#"{"run_id":"run_abc","status":"paused"}"#),
        // 状态查不到：接口没有、出错、回了不是 JSON 的东西
        json_reply(200, r#"{"run_id":"another","status":"completed","output":"写到一半。"}"#),
        json_reply(200, "not json"),
    ] {
        let label = format!("{status:?}");
        let events = vec![run_frame(0, "message.delta", &run_event("message.delta", json!({ "delta": "写到一半" })))];
        let (base_url, _) = spawn_mock(runs_node_with_status(events, status)).await;
        let (result, emitted, _) = run_turn(&base_url, all_runs(), payload("你好", None)).await;
        let message = "事件流在任务结束前意外断开".to_string();
        assert_eq!(result, Err(message.clone()), "{label}");
        assert_eq!(emitted.last(), Some(&StreamEvent::Error { message, status: None, code: None }), "{label}");
        assert!(!emitted.iter().any(|event| matches!(event, StreamEvent::Completed { .. })), "{label} {emitted:?}");
    }
}

#[tokio::test]
async fn runs_stream_ending_after_the_run_stopped_reports_its_real_outcome() {
    let events = vec![b": stream closed\n\n".to_vec()];
    let turn = |status: &'static str| {
        let events = events.clone();
        async move {
            let (base_url, _) = spawn_mock(runs_node_with_status(events, json_reply(200, status))).await;
            run_turn(&base_url, all_runs(), payload("你好", None)).await
        }
    };

    // 在 CLI 或别处被取消：和收到 run.cancelled 事件一样，带上 cancelled 标记
    let (result, emitted, _) = turn(r#"{"run_id":"run_abc","status":"cancelled","session_id":"sess_9"}"#).await;
    assert_eq!(result, Ok(()));
    assert_eq!(
        emitted.last(),
        Some(&StreamEvent::Completed { response_id: String::new(), run_id: Some("run_abc".into()), session_id: Some("sess_9".into()), incomplete: false, cancelled: true, warning: None, unsaved: false })
    );

    // 任务失败了：报服务端记下的原因，不套断流的文案
    let (result, emitted, _) = turn(r#"{"run_id":"run_abc","status":"failed","error":"model provider timeout"}"#).await;
    assert_eq!(result, Err("model provider timeout".to_string()));
    assert_eq!(emitted.last(), Some(&StreamEvent::Error { message: "model provider timeout".into(), status: None, code: None }));

    // 失败了但没记原因：退回断流的文案
    let (result, _, _) = turn(r#"{"run_id":"run_abc","status":"failed"}"#).await;
    assert_eq!(result, Err("事件流在任务结束前意外断开".to_string()));

    // 撞上步数上限：保留已发正文，不能从失败状态补发 output
    let status = r#"{"run_id":"run_abc","status":"failed","partial":true,"turn_exit_reason":"max_iterations_reached(25/25)","output":"已完成前三步。","usage":{"input_tokens":900,"output_tokens":400}}"#;
    let (result, emitted, _) = turn(status).await;
    assert_eq!(result, Ok(()));
    assert_eq!(
        emitted,
        vec![
            StreamEvent::Started { response_id: String::new(), run_id: Some("run_abc".into()), session_id: None, supports_steer: None },
            StreamEvent::Usage { input_tokens: 900, output_tokens: 400, total_tokens: 1300 },
            StreamEvent::Completed { response_id: String::new(), run_id: Some("run_abc".into()), session_id: None, incomplete: true, cancelled: false, warning: None, unsaved: false },
        ]
    );
}

#[tokio::test]
async fn runs_turn_reports_a_late_session_id_on_completed() {
    // 任务刚入队时，创建响应和状态里都还没有会话 id，started 之后才分配：
    // 这一会儿前端拿不到，收尾时从 completed 事件上补回来
    let events = vec![
        run_frame(0, "run.started", &run_event("run.started", json!({ "session_id": "sess_late" }))),
        run_frame(1, "message.delta", &run_event("message.delta", json!({ "delta": "答完了" }))),
        run_frame(2, "run.completed", &run_event("run.completed", json!({ "session_id": "sess_late", "completed": true }))),
    ];
    let (base_url, _) = spawn_mock(move |head, _| match request_target(head) {
        (method, path) if method == "POST" && path == "/v1/runs" => {
            json_reply(202, r#"{"run_id":"run_abc","status":"queued"}"#)
        }
        (method, path) if method == "GET" && path == "/v1/runs/run_abc" => {
            json_reply(200, r#"{"run_id":"run_abc","status":"queued"}"#)
        }
        (method, path) if method == "GET" && path == "/v1/runs/run_abc/events" => {
            sse_reply(events.clone())
        }
        _ => json_reply(404, "{}"),
    })
    .await;

    let (result, emitted, _) = run_turn(&base_url, all_runs(), payload("你好", None)).await;
    assert_eq!(result, Ok(()));
    assert_eq!(
        emitted,
        vec![
            StreamEvent::Started { response_id: String::new(), run_id: Some("run_abc".into()), session_id: None, supports_steer: None },
            StreamEvent::QueueState { queued: true },
            StreamEvent::QueueState { queued: false },
            StreamEvent::TextDelta { delta: "答完了".into() },
            StreamEvent::Completed { response_id: String::new(), run_id: Some("run_abc".into()), session_id: Some("sess_late".into()), incomplete: false, cancelled: false, warning: None, unsaved: false },
        ]
    );
}

#[tokio::test]
async fn reasoning_effort_is_turn_local_on_both_transports() {
    for (runs, provider, enabled) in [
        (true, "a", true), (true, "b", true), (false, "a", true), (false, "b", true),
        (true, "a", false), (false, "b", false),
    ] {
        let (url, log) = spawn_mock(|_, _| json_reply(400, "{}")).await;
        let mut request = payload("test", None);
        request.model_override = Some("same".into());
        request.provider_override = Some(provider.into());
        request.reasoning_effort = enabled.then(|| "high".into());
        let caps = if runs { all_runs() } else { NodeCapabilities::default() };
        let _ = run_turn(&url, caps, request).await;
        let calls = log.lock().unwrap();
        assert_eq!(calls.len(), 1);
        assert!(has_header(&calls[0].0, "Idempotency-Key: req_1"));
        assert_eq!(request_target(&calls[0].0).1, if runs { "/v1/runs" } else { "/v1/responses" });
        assert_eq!(body_json(&calls[0])["model"], "same");
        assert_eq!(body_json(&calls[0])["provider"], provider);
        if enabled {
            assert_eq!(body_json(&calls[0])["model_options"], json!({"reasoning":{"effort":"high"}}));
        } else {
            assert!(body_json(&calls[0]).get("model_options").is_none());
        }
    }
    let mut body = json!({});
    apply_model_options(&mut body, &payload("test", None));
    assert!(body.get("model_options").is_none());
}

#[test]
fn permissions_alone_do_not_suggest_migration() {
    let code = reqwest::StatusCode::CONFLICT;
    assert!(!describe_http_failure(code, r#"{"error":{"code":"permission_denied"}}"#).contains("新建会话"));
    assert_eq!(describe_http_failure(code, r#"{"error":{"message":"busy"}}"#), "Hermes 返回 HTTP 409: busy");
}

#[tokio::test]
async fn a_terminal_pending_steer_is_reported_before_completion() {
    let events = vec![run_frame(0, "run.completed", &run_event("run.completed",
        json!({"pending_steer":"later", "completed":true})))];
    let (url, _) = spawn_mock(runs_node(events)).await;
    let (_, emitted, _) = run_turn(&url, all_runs(), payload("test", None)).await;
    assert!(matches!(emitted.last(), Some(StreamEvent::Completed { .. })));
    assert!(emitted.contains(&StreamEvent::PendingSteer { text: "later".into() }));
}

#[tokio::test]
async fn responses_stream_ending_with_nothing_received_is_an_error() {
    // 只有 [DONE] 或心跳，正文和响应 id 都没有：按断线报，不发 completed
    for chunks in [
        vec![b"data: [DONE]\n\n".to_vec()],
        vec![b": keep-alive\n\n".to_vec()],
        // 只想过、没答：同样不算有内容
        vec![format!("data: {}\n\n", json!({"type":"response.reasoning.delta","delta":"只想了想"})).into_bytes()],
        Vec::new(),
    ] {
        let label = format!("{chunks:?}");
        let (base_url, _) = spawn_mock(move |_, _| sse_reply(chunks.clone())).await;
        let (result, emitted) = run_stream(&base_url, None).await;
        let message = "响应流意外断开，未收到任何内容".to_string();
        assert_eq!(result, Err(message.clone()), "{label}");
        assert_eq!(emitted.last(), Some(&StreamEvent::Error { message, status: None, code: None }), "{label}");
        assert!(!emitted.iter().any(|event| matches!(event, StreamEvent::Completed { .. })), "{label}");
    }

    // 响应 id 与明确的 [DONE] 结束标记可以提交
    let chunks = vec![b"data: {\"type\":\"response.created\",\"response\":{\"id\":\"resp_only\"}}\n\ndata: [DONE]\n\n".to_vec()];
    let (base_url, _) = spawn_mock(move |_, _| sse_reply(chunks.clone())).await;
    let (result, emitted) = run_stream(&base_url, None).await;
    assert_eq!(result, Ok(()));
    assert_eq!(
        emitted.last(),
        Some(&StreamEvent::Completed { response_id: "resp_only".into(), run_id: None, session_id: None, incomplete: false, cancelled: false, warning: None, unsaved: false })
    );
}
