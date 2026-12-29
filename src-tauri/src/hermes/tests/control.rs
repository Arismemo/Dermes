use super::*;

// ---------- 控制面 ----------

#[tokio::test]
async fn stop_run_posts_to_the_stop_endpoint_and_tolerates_missing_runs() {
    for code in [200u16, 202, 404, 409] {
        let (base_url, log) = spawn_mock(move |head, _| {
            assert!(has_header(head, "Authorization: Bearer test-key"), "{head}");
            json_reply(code, "{\"run_id\":\"run_abc\",\"status\":\"stopping\"}")
        })
        .await;
        let result = stop_run(&Client::new(), &profile(&base_url), "run_abc").await;
        assert_eq!(result, Ok(()), "{code}");
        let seen = requests(&log);
        assert!(seen[0].0.starts_with("POST /v1/runs/run_abc/stop HTTP/1.1\r\n"), "{code}");
    }

    let closed = closed_port();
    let err = stop_run(&Client::new(), &profile(&format!("http://127.0.0.1:{closed}")), "run_abc")
        .await
        .unwrap_err();
    assert!(err.starts_with("停止远端任务失败: 无法连接"), "{err}");
}

#[tokio::test]
async fn steer_requires_acceptance_and_never_reposts() {
    for (status, body, code) in [
        (200, r#"{"accepted":true}"#, None),
        (200, r#"{"accepted":false}"#, None),
        (404, "{}", None), (405, "{}", None),
        (409, r#"{"error":{"code":"run_not_accepting_steer"}}"#, Some("run_not_accepting_steer")),
        (409, r#"{"code":"steer_not_accepted"}"#, Some("steer_not_accepted")),
    ] {
        let (url, log) = spawn_mock(move |_, _| json_reply(status, body)).await;
        let result = steer_run(&Client::new(), &profile(&url), "run_abc", "插话").await;
        assert_eq!(paths_of(&log), ["/v1/runs/run_abc/steer"]);
        assert_eq!(body_json(&requests(&log)[0]), json!({"text":"插话"}));
        if body.contains("true") {
            assert!(result.is_ok());
        } else {
            let error = result.unwrap_err();
            assert_eq!(error.code.as_deref(), code);
            if status != 200 { assert_eq!(error.status, Some(status)); }
        }
    }
}

#[tokio::test]
async fn approval_response_sends_choice_and_decision_together() {
    let (base_url, log) = spawn_mock(|_, _| {
        json_reply(200, "{\"object\":\"hermes.run.approval_response\",\"resolved\":1}")
    })
    .await;
    // 普通模式：没记过执行代次
    let result = respond_run_approval(&Client::new(), &profile(&base_url), "run_abc", Some("ap_2"), "deny").await;
    assert_eq!(result, Ok(()));
    let seen = requests(&log);
    assert!(seen[0].0.starts_with("POST /v1/runs/run_abc/approval HTTP/1.1\r\n"));
    assert!(has_header(&seen[0].0, "Authorization: Bearer test-key"));
    assert_eq!(
        body_json(&seen[0]),
        json!({ "choice": "deny", "decision": "deny", "approval_id": "ap_2", "request_id": "ap_2" })
    );

    // 事件里没有审批 id（只有 run 级别的兜底值）：不能拿 run_id 去指认某一条审批
    let client = Client::new();
    let node = profile(&base_url);
    assert_eq!(respond_run_approval(&client, &node, "run_abc", Some("run_abc"), "once").await, Ok(()));
    assert_eq!(respond_run_approval(&client, &node, "run_abc", Some("  "), "once").await, Ok(()));
    assert_eq!(respond_run_approval(&client, &node, "run_abc", None, "session").await, Ok(()));
    let seen = requests(&log);
    assert_eq!(body_json(&seen[1]), json!({ "choice": "once", "decision": "once", "approval_id": null }));
    assert_eq!(body_json(&seen[2]), json!({ "choice": "once", "decision": "once", "approval_id": null }));
    assert_eq!(body_json(&seen[3]), json!({ "choice": "session", "decision": "session", "approval_id": null }));
}

#[tokio::test]
async fn approval_response_uses_exact_field_set_when_generation_is_known() {
    let _table = APPROVAL_TABLE.lock().await;
    let (base_url, log) = spawn_mock(|_, _| json_reply(200, "{\"run_id\":\"run_abc\",\"resolved\":true}")).await;
    remember_approval_generation("run_abc", "ap_exact", 3);
    let result = respond_run_approval(&Client::new(), &profile(&base_url), "run_abc", Some("ap_exact"), "once").await;
    assert_eq!(result, Ok(()));
    // 会话权限管理模式：字段集必须恰好是这三个，多一个都会被拒
    assert_eq!(
        body_json(&requests(&log)[0]),
        json!({ "request_id": "ap_exact", "execution_generation": 3, "choice": "once" })
    );
    // 服务端收下了才清：再答一次会退回普通形态
    assert_eq!(peek_approval_generation("run_abc", "ap_exact"), None);
}

#[tokio::test]
async fn approval_generation_survives_a_failed_attempt() {
    let _table = APPROVAL_TABLE.lock().await;
    // 第一次没送到（网络抖动、隧道刚断）：以前发之前就把执行代次删了，第二次点只能退化成普通形态，
    // 网关要的恰好是会话权限管理那套字段，怎么点都过不去
    let attempts = Arc::new(AtomicUsize::new(0));
    let counter = attempts.clone();
    let (base_url, log) = spawn_mock(move |_, _| {
        if counter.fetch_add(1, Ordering::Relaxed) == 0 {
            // 第一次连响应都没回就把连接断了
            (0, Vec::new(), Vec::new())
        } else {
            json_reply(200, "{\"resolved\":true}")
        }
    })
    .await;

    remember_approval_generation("run_retry", "ap_retry", 4);
    let client = Client::new();
    let node = profile(&base_url);
    let first = respond_run_approval(&client, &node, "run_retry", Some("ap_retry"), "once").await;
    assert!(first.is_err(), "{first:?}");
    // 发失败了，执行代次还在
    assert_eq!(peek_approval_generation("run_retry", "ap_retry"), Some(4));

    assert_eq!(respond_run_approval(&client, &node, "run_retry", Some("ap_retry"), "once").await, Ok(()));
    let scoped = json!({ "request_id": "ap_retry", "execution_generation": 4, "choice": "once" });
    let seen = requests(&log);
    assert_eq!(seen.len(), 2);
    // 两次带的都是同一套字段和同一个执行代次
    assert_eq!(body_json(&seen[0]), scoped);
    assert_eq!(body_json(&seen[1]), scoped);
    // 服务端收下之后才清
    assert_eq!(peek_approval_generation("run_retry", "ap_retry"), None);
}

#[tokio::test]
async fn approval_generation_is_kept_when_the_server_rejects_the_answer() {
    let _table = APPROVAL_TABLE.lock().await;
    // 不是字段集的问题（比如这条审批已经被别处答复过）：执行代次留着，不影响之后重试
    let (base_url, _) = spawn_mock(|_, _| {
        json_reply(409, "{\"error\":{\"message\":\"Run has no pending approval\",\"code\":\"approval_not_pending\"}}")
    })
    .await;
    remember_approval_generation("run_reject", "ap_reject", 6);
    let result =
        respond_run_approval(&Client::new(), &profile(&base_url), "run_reject", Some("ap_reject"), "once").await;
    assert_eq!(result, Err("Hermes 返回 HTTP 409: Run has no pending approval".to_string()));
    assert_eq!(peek_approval_generation("run_reject", "ap_reject"), Some(6));
    clear_approval_generation("run_reject", "ap_reject");
}

#[tokio::test]
async fn approval_response_retries_in_managed_form_when_gateway_demands_it() {
    let attempts = Arc::new(AtomicUsize::new(0));
    let counter = attempts.clone();
    let (base_url, log) = spawn_mock(move |head, _| match request_target(head) {
        (method, path) if method == "POST" && path.ends_with("/approval") => {
            // 第一次按普通形态被拒；第二次带着执行代次才接受
            if counter.fetch_add(1, Ordering::Relaxed) == 0 {
                json_reply(409, "{\"error\":{\"message\":\"invalid_params\",\"type\":\"invalid_request_error\",\"code\":\"invalid_params\"}}")
            } else {
                json_reply(200, "{\"run_id\":\"run_abc\",\"resolved\":1}")
            }
        }
        (method, path) if method == "GET" && path == "/v1/runs/run_abc" => {
            json_reply(200, "{\"run_id\":\"run_abc\",\"status\":\"waiting_for_approval\",\"execution_generation\":7}")
        }
        _ => json_reply(404, "{}"),
    })
    .await;

    let result = respond_run_approval(&Client::new(), &profile(&base_url), "run_abc", Some("ap_5"), "session").await;
    assert_eq!(result, Ok(()));
    let seen = requests(&log);
    assert_eq!(seen.len(), 3);
    assert_eq!(
        body_json(&seen[0]),
        json!({ "choice": "session", "decision": "session", "approval_id": "ap_5", "request_id": "ap_5" })
    );
    assert!(seen[1].0.starts_with("GET /v1/runs/run_abc HTTP/1.1\r\n"));
    assert_eq!(
        body_json(&seen[2]),
        json!({ "request_id": "ap_5", "execution_generation": 7, "choice": "session" })
    );
}

#[tokio::test]
async fn approval_response_reports_rejections() {
    // 不是字段集的问题（比如这条审批已经被别处答复过）：不重试，原样报给前端
    let (base_url, log) = spawn_mock(|_, _| {
        json_reply(409, "{\"error\":{\"message\":\"Run has no pending approval: run_abc\",\"code\":\"approval_not_pending\"}}")
    })
    .await;
    let result = respond_run_approval(&Client::new(), &profile(&base_url), "run_abc", Some("ap_6"), "once").await;
    assert_eq!(
        result,
        Err("Hermes 返回 HTTP 409: Run has no pending approval: run_abc".to_string())
    );
    assert_eq!(requests(&log).len(), 1);

    // 要的是会话权限管理那套字段，但查不到执行代次
    let (base_url, _) = spawn_mock(|head, _| match request_target(head) {
        (method, path) if method == "GET" && path == "/v1/runs/run_abc" => json_reply(404, "{}"),
        _ => json_reply(409, "{\"error\":{\"message\":\"invalid_params\",\"code\":\"invalid_params\"}}"),
    })
    .await;
    assert_eq!(
        respond_run_approval(&Client::new(), &profile(&base_url), "run_abc", Some("ap_7"), "once").await,
        Err("Hermes 返回 HTTP 409: invalid_params".to_string())
    );

    // 鉴权失败
    let (base_url, _) = spawn_mock(|_, _| json_reply(401, "{}")).await;
    assert_eq!(
        respond_run_approval(&Client::new(), &profile(&base_url), "run_abc", Some("ap_8"), "once").await,
        Err("API Key 认证失败 (401)".to_string())
    );

    // 没有服务在听
    let closed = closed_port();
    let err = respond_run_approval(&Client::new(), &profile(&format!("http://127.0.0.1:{closed}")), "run_abc", Some("ap_9"), "once")
        .await
        .unwrap_err();
    assert!(err.starts_with("提交审批结果失败: 无法连接"), "{err}");
}

// ---------- 审批代次表的上限 ----------

#[test]
fn approval_generations_stay_within_the_cap() {
    let _table = APPROVAL_TABLE.blocking_lock();
    for n in 0..600 {
        remember_approval_generation("run_cap", &format!("ap_{n}"), n);
        let (entries, queued) = approval_generations().lock().unwrap().sizes();
        assert!(entries <= MAX_APPROVAL_GENERATIONS, "写到第 {n} 条时有 {entries} 条");
        assert_eq!(entries, queued);
    }
    assert_eq!(peek_approval_generation("run_cap", "ap_599"), Some(599));
    assert_eq!(peek_approval_generation("run_cap", "ap_0"), None);
}

#[test]
fn approval_generations_evict_oldest_first_without_duplicate_queue_entries() {
    let max = MAX_APPROVAL_GENERATIONS as i64;
    let mut table = ApprovalGenerations::default();
    for n in 0..600 {
        table.insert(format!("k{n}"), n);
    }
    assert_eq!(table.sizes(), (MAX_APPROVAL_GENERATIONS, MAX_APPROVAL_GENERATIONS));
    let first_kept = 600 - max;
    assert_eq!(table.get(&format!("k{}", first_kept - 1)), None);
    assert_eq!(table.get(&format!("k{first_kept}")), Some(first_kept));

    // 反复写同一个键只更新值：不多占队列，也不挤掉别的条目
    for generation in 1000..1600 {
        table.insert("k599".into(), generation);
    }
    assert_eq!(table.sizes(), (MAX_APPROVAL_GENERATIONS, MAX_APPROVAL_GENERATIONS));
    assert_eq!(table.get("k599"), Some(1599));
    assert_eq!(table.get(&format!("k{first_kept}")), Some(first_kept));

    // 用完删掉再写回来算新条目：队列里没有残留的旧位置，不会因此被提前淘汰
    let again = format!("k{first_kept}");
    table.remove(&again);
    assert_eq!(table.sizes(), (MAX_APPROVAL_GENERATIONS - 1, MAX_APPROVAL_GENERATIONS - 1));
    table.insert(again.clone(), 7);
    table.insert("fresh".into(), 8);
    assert_eq!(table.sizes(), (MAX_APPROVAL_GENERATIONS, MAX_APPROVAL_GENERATIONS));
    assert_eq!(table.get(&again), Some(7));
    assert_eq!(table.get(&format!("k{}", first_kept + 1)), None);
}

// ---------- 专家分身的作用域路由 ----------

/// 一个按真实 v1.1.1 形态应答的 Runs 节点，但只认 `/p/coder/` 前缀下的路径
fn coder_runs_node(events: Vec<Vec<u8>>) -> impl Fn(&str, &[u8]) -> Reply {
    move |head, _| match request_target(head) {
        (method, path) if method == "POST" && path == "/p/coder/v1/runs" => {
            json_reply(202, r#"{"run_id":"run_abc","status":"started","replayed":false}"#)
        }
        (method, path) if method == "GET" && path == "/p/coder/v1/runs/run_abc" => json_reply(
            200,
            r#"{"run_id":"run_abc","status":"running","session_id":"sess_9","execution_generation":3}"#,
        ),
        (method, path) if method == "GET" && path == "/p/coder/v1/runs/run_abc/events" => {
            sse_reply(events.clone())
        }
        _ => json_reply(404, "{\"error\":\"Unknown or unconfigured profile\",\"code\":\"profile_unknown\"}"),
    }
}

#[tokio::test]
async fn bot_scoped_turns_stay_under_the_profile_prefix() {
    let (base_url, log) = spawn_mock(coder_runs_node(vec![
        run_frame(0, "message.delta", &run_event("message.delta", json!({ "delta": "看完了。" }))),
        run_frame(1, "run.completed", &run_event("run.completed", json!({ "status": "completed" }))),
    ]))
    .await;

    let (result, emitted, run_id) = run_turn(&base_url, all_runs(), bot_payload(" coder ")).await;

    assert_eq!(result, Ok(()));
    assert_eq!(run_id.as_deref(), Some("run_abc"));
    assert!(emitted.iter().any(|event| matches!(event, StreamEvent::TextDelta { delta } if delta == "看完了。")), "{emitted:?}");
    // 创建、查状态、订阅事件三步都落在 /p/coder/ 下，没有任何一次请求发到节点的裸地址上
    assert_eq!(paths_of(&log), ["/p/coder/v1/runs", "/p/coder/v1/runs/run_abc", "/p/coder/v1/runs/run_abc/events"]);
}

#[tokio::test]
async fn unrouted_bot_reports_multiplex_guidance_and_never_falls_back_to_default() {
    // 网关没有多路复用：/p/coder/ 下的请求都回 404 profile_unknown（实测 v1.1.1 的应答）
    let (base_url, log) = spawn_mock(|_, _| {
        json_reply(404, "{\"error\":\"Unknown or unconfigured profile\",\"code\":\"profile_unknown\"}")
    })
    .await;

    let (result, emitted, run_id) = run_turn(&base_url, all_runs(), bot_payload("coder")).await;

    let message = result.unwrap_err();
    assert!(message.contains("网关未启用多路复用（/p/coder 返回 404）"), "{message}");
    assert!(message.contains("gateway.multiplex_profiles: true"), "{message}");
    assert_eq!(paths_of(&log), ["/p/coder/v1/runs"]);
    assert!(run_id.is_none());
    assert!(emitted.iter().any(|event| matches!(event, StreamEvent::Error { message, .. } if message.contains("网关未启用多路复用"))), "{emitted:?}");
}

#[tokio::test]
async fn bot_rejecting_the_key_explains_the_per_profile_gateway_key() {
    // 多路复用的网关按分身自己的 API_SERVER_KEY 校验 /p/<bot>/，密钥对不上回 401（实测 v1.1.1 的应答）
    let (base_url, _) = spawn_mock(|_, _| {
        json_reply(401, "{\"error\":{\"message\":\"Invalid gateway API key (API_SERVER_KEY)\",\"type\":\"gateway_auth_error\",\"code\":\"gateway_auth_failed\"}}")
    })
    .await;

    let (result, _, _) = run_turn(&base_url, all_runs(), bot_payload("coder")).await;

    let message = result.unwrap_err();
    assert!(message.contains("分身 @coder 拒绝了这把 API Key"), "{message}");
    assert!(message.contains("[profiles.bot_keys]"), "{message}");
}

#[tokio::test]
async fn responses_transport_keeps_the_profile_prefix() {
    let chunks = vec![
        sse("response.created", &json!({"type":"response.created","response":{"id":"resp_42"}})),
        sse("response.output_text.delta", &json!({"type":"response.output_text.delta","delta":"看完了"})),
        sse("response.completed", &json!({"type":"response.completed","response":{"id":"resp_42","status":"completed"}})),
    ];
    let (base_url, log) = spawn_mock(move |head, _| match request_target(head) {
        (method, path) if method == "POST" && path == "/p/coder/v1/responses" => sse_reply(chunks.clone()),
        _ => json_reply(404, "{}"),
    })
    .await;
    let mut node = profile(&base_url);
    node.transport = Some("responses".to_string());

    let (result, emitted) = run_turn_on(&node, bot_payload("coder")).await;

    assert_eq!(result, Ok(()));
    assert!(emitted.iter().any(|event| matches!(event, StreamEvent::TextDelta { delta } if delta == "看完了")), "{emitted:?}");
    assert_eq!(paths_of(&log), ["/p/coder/v1/responses"]);
}

#[tokio::test]
async fn invalid_bot_id_sends_nothing() {
    let (base_url, log) = spawn_mock(coder_runs_node(vec![])).await;

    for bad in ["../coder", "Coder", "a b"] {
        let (result, emitted, run_id) = run_turn(&base_url, all_runs(), bot_payload(bad)).await;
        let err = result.unwrap_err();
        assert!(err.starts_with("分身代号"), "{bad}: {err}");
        assert!(emitted.is_empty(), "{bad}: {emitted:?}");
        assert!(run_id.is_none());
    }
    assert!(requests(&log).is_empty(), "代号不合法时不该发出任何请求");
}

#[test]
fn secondary_bot_of_ignores_default_and_blank_ids() {
    assert_eq!(secondary_bot_of(None), None);
    assert_eq!(secondary_bot_of(Some("")), None);
    assert_eq!(secondary_bot_of(Some("  ")), None);
    assert_eq!(secondary_bot_of(Some(" default ")), None);
    assert_eq!(secondary_bot_of(Some(" coder ")), Some("coder"));
    // default 以外的请求失败时不换成指引，照常用原原因
    let status = reqwest::StatusCode::NOT_FOUND;
    assert_eq!(describe_request_failure(Some("default"), status, "{\"error\":\"gone\"}"), "Hermes 返回 HTTP 404: gone");
    assert_eq!(describe_request_failure(None, reqwest::StatusCode::UNAUTHORIZED, "{}"), "API Key 认证失败 (401)");
    // 具名分身的其他失败原因也照常报，不硬套路由指引
    assert_eq!(describe_request_failure(Some("coder"), reqwest::StatusCode::BAD_REQUEST, "{\"error\":\"bad\"}"), "Hermes 返回 HTTP 400: bad");
}

#[tokio::test]
async fn stop_run_distinguishes_terminal_idempotency_from_real_failures() {
    let client = Client::new();
    let (ok_url, _) = spawn_mock(|_, _| {
        json_reply(409, "{\"error\":{\"code\":\"already_completed\",\"message\":\"Run already completed\"}}")
    })
    .await;
    assert_eq!(stop_run(&client, &profile(&ok_url), "run_done").await, Ok(()));

    for (code, body) in [
        (409u16, "{\"error\":{\"code\":\"unknown_execution\",\"message\":\"Execution ownership lost\"}}"),
        (401u16, "{\"error\":{\"message\":\"unauthorized\"}}"),
        (500u16, "{\"error\":{\"message\":\"internal error\"}}"),
    ] {
        let (bad_url, _) = spawn_mock(move |_, _| json_reply(code, body)).await;
        let err = stop_run(&client, &profile(&bad_url), "run_bad").await;
        assert!(err.is_err(), "HTTP {code} ({body}) 必须报出停止失败，不能静默吞错");
    }
}

#[tokio::test]
async fn approval_ack_detects_already_resolved_and_clarify_posts_exact_body() {
    let _table = APPROVAL_TABLE.lock().await;
    let client = Client::new();

    let (stale_url, _) = spawn_mock(|_, _| {
        json_reply(200, "{\"run_id\":\"run_1\",\"already_resolved\":true,\"resolved\":0}")
    })
    .await;
    remember_approval_generation("run_1", "ap_stale", 5);
    let ack = respond_run_approval_with_ack(&client, &profile(&stale_url), "run_1", Some("ap_stale"), "session")
        .await
        .unwrap();
    assert!(ack.already_resolved, "已过期的回执应标记 already_resolved");

    let (clarify_url, log) = spawn_mock(|_, _| json_reply(200, "{\"resolved\":true}")).await;
    remember_approval_generation("run_2", "cl_1", 8);
    respond_run_clarify(&client, &profile(&clarify_url), "run_2", "cl_1", "UTF-8")
        .await
        .unwrap();
    let seen = requests(&log);
    assert!(seen[0].0.starts_with("POST /v1/runs/run_2/clarify HTTP/1.1\r\n"));
    assert_eq!(
        body_json(&seen[0]),
        json!({ "request_id": "cl_1", "execution_generation": 8, "answer": "UTF-8" })
    );
    assert_eq!(peek_approval_generation("run_2", "cl_1"), None);
}
