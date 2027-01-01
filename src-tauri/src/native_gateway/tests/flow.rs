mod context;
mod subagents;
use super::*;
use crate::hermes::{SendMessagePayload, StreamEvent};
use tauri::ipc::{Channel, InvokeResponseBody};

fn channel() -> (Channel<StreamEvent>, mpsc::UnboundedReceiver<Value>) {
    let (tx, rx) = mpsc::unbounded_channel();
    (
        Channel::new(move |body| {
            let InvokeResponseBody::Json(body) = body else {
                panic!("expected JSON")
            };
            tx.send(serde_json::from_str(&body).unwrap()).unwrap();
            Ok(())
        }),
        rx,
    )
}

fn payload(session: Option<&str>) -> SendMessagePayload {
    serde_json::from_value(json!({"requestId":"req_test","prompt":"hello","sessionKey":"key","botId":"coder","sessionId":session})).unwrap()
}

fn snapshot() -> Value {
    json!({"session_id":"desk","stored_session_id":"desk","revision":4,"execution_generation":11,"running":false,
        "pending":[],"prompts":[],"info":{"source":"desktop","model":"test","provider":"p"}})
}

fn receipt(profile: &Value, status: &str) -> Value {
    json!({"ref":{"profile_id":profile,"session_id":"desk"},"admission_id":"a-1","status":status,"execution_generation":12})
}

fn event(kind: &str, body: Value) -> Value {
    json!({"jsonrpc":"2.0","method":"event","params":{"type":kind,"session_id":"desk",
        "execution_generation":12,"admission_id":"a-1","payload":body}})
}

async fn reply(ws: &mut MockSocket, method: &str, value: Value) -> Value {
    let request = read(ws).await;
    assert_eq!(request["method"], method);
    result(ws, &request, value).await;
    request["params"].clone()
}

async fn silent(ws: &mut MockSocket) {
    assert!(
        timeout(Duration::from_millis(50), ws.next()).await.is_err(),
        "unexpected replay or duplicate control"
    );
}

async fn next(rx: &mut mpsc::UnboundedReceiver<Value>, kind: &str) -> Value {
    let ev = timeout(Duration::from_secs(2), rx.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(ev["type"], kind, "{ev}");
    ev
}

#[tokio::test]
async fn hover_only_reads_the_requested_transcript() {
    let f = Fixture::new().await;
    let (native, mut ws, _) = f.pair("coder").await;
    let route = BackendTransport::Gateway(native);
    let (result, params) = tokio::join!(
        route.preview_messages("desk"),
        reply(&mut ws, "session.transcript", json!({
            "session_id":"desk", "rows":[{"role":"assistant","text":"preview"}], "next_cursor":null
        }))
    );
    assert_eq!(params["session_id"], "desk");
    let detail = result.unwrap();
    assert_eq!(detail.messages[0].content, "preview");
    assert!(detail.session_id.is_none() && detail.approvals.is_empty());
    let (wrong, _) = tokio::join!(
        route.preview_messages("desk"),
        reply(&mut ws, "session.transcript", json!({"session_id":"other","rows":[]}))
    );
    assert!(wrong.is_err());
}

#[tokio::test]
async fn gate6_authorized_bot_desk_admission_approval_steer_esc_and_explicit_unlock() {
    let mut f = Fixture::new().await;
    let profile = f.profile.clone();
    Arc::get_mut(&mut f.app).unwrap().config_loader = Arc::new(move || {
        Ok(AppConfig {
            active_profile: profile.id.clone(),
            profiles: vec![profile.clone()],
        })
    });
    let (native, mut ws, _) = f.pair("coder").await;
    let profile = native.connection.runtime_meta.get().unwrap()["profile_id"].clone();
    let route = BackendTransport::Gateway(native);
    let (page, params) = tokio::join!(route.sessions(50, 0, None), async {
        let page = reply(&mut ws, "session.list", json!({
                "scope":"stored","sessions":[{"id":"internal","source":"subagent"}],"next_cursor":"opaque"
            })).await;
        let params = reply(
            &mut ws,
            "profiles.list",
            json!({"profiles":[
                {"name":"default","canonical_session":{"id":"wrong"}},
                {"name":"coder","canonical_session":{"id":"hidden-main"}}
            ]}),
        )
        .await;
        assert_eq!(params, json!({"include_sessions":true}));
        page
    });
    assert_eq!(params, json!({"scope":"stored","limit":50,"picker":true}));
    let page = page.unwrap();
    assert!(page.sessions.is_empty() && page.has_more);
    assert_eq!(page.canonical_session_id.as_deref(), Some("hidden-main"));
    let (second, params) = tokio::join!(
        route.sessions(50, page.next_offset, page.next_cursor.as_deref()),
        reply(
            &mut ws,
            "session.list",
            json!({"scope":"stored","sessions":[{"id":"desk","source":"desktop","message_count":2}],"next_cursor":null})
        )
    );
    assert_eq!(params["cursor"], "opaque");
    assert_eq!(second.unwrap().sessions[0].source, "desktop");
    let (detail, ()) = tokio::join!(route.messages("desk"), async {
        assert_eq!(
            reply(&mut ws, "session.resume", snapshot()).await,
            json!({"session_id":"desk","omit_messages":true})
        );
        let first=reply(&mut ws,"session.transcript",json!({"session_id":"desk","rows":[{"role":"assistant","text":"two","row_id":2}],"next_cursor":"older","reset":true})).await;
        assert_eq!(first["order"], "latest");
        let second=reply(&mut ws,"session.transcript",json!({"session_id":"desk","rows":[{"role":"user","text":"one","row_id":1}],"next_cursor":null,"reset":false})).await;
        assert_eq!(second["cursor"], "older");
    });
    let detail = detail.unwrap();
    assert_eq!(detail.read_only, Some(false));
    assert_eq!(
        detail
            .messages
            .iter()
            .map(|m| m.content.as_str())
            .collect::<Vec<_>>(),
        ["one", "two"]
    );

    let (tx, mut rx) = channel();
    let task = tokio::spawn(crate::send_turn(
        f.app.clone(),
        "local".into(),
        payload(Some("desk")),
        tx,
        Some("gateway".into()),
    ));
    assert_eq!(
        reply(&mut ws, "session.resume", snapshot()).await["session_id"],
        "desk"
    );
    let req = read(&mut ws).await;
    assert_eq!(req["method"], "prompt.submit");
    assert_eq!(
        req["params"],
        json!({"text":"hello","session_id":"desk","submission_id":"req_test"})
    );
    let mut wrong = event("message.complete", json!({"text":"wrong"}));
    wrong["params"]["admission_id"] = json!("other");
    send(&mut ws, wrong).await;
    send(&mut ws, event("message.start", json!({}))).await;
    send(&mut ws, event("message.delta", json!({"text":"early"}))).await;
    let mut queued = receipt(&profile, "queued");
    queued["execution_generation"] = Value::Null;
    result(&mut ws, &req, queued).await;
    assert_eq!(next(&mut rx, "started").await["runId"], "a-1");
    assert_eq!(next(&mut rx, "queue_state").await["queued"], true);
    assert_eq!(next(&mut rx, "queue_state").await["queued"], false);
    assert_eq!(next(&mut rx, "text_delta").await["delta"], "early");
    let (active, run) = crate::active_turn(&f.app, "req_test").await.unwrap();
    assert_eq!(run, "a-1");
    send(&mut ws,json!({"jsonrpc":"2.0","method":"approval","id":"srq-7","params":{"session_id":"desk","request_id":"req-7","command":"mock","choices":["once","deny"]}})).await;
    send(
        &mut ws,
        event(
            "approval.request",
            json!({"prompt_id":"req-7","execution_generation":12,"choices":["once","deny"]}),
        ),
    )
    .await;
    assert_eq!(
        next(&mut rx, "approval_requested").await["approvalId"],
        "req-7"
    );
    assert!(active
        .approve(&f.app, &run, Some("req-7"), "always", None)
        .await
        .is_err());
    active
        .approve(&f.app, &run, Some("req-7"), "once", None)
        .await
        .unwrap();
    assert_eq!(
        read(&mut ws).await,
        json!({"jsonrpc":"2.0","id":"srq-7","result":{"choice":"once"}})
    );
    assert!(active
        .approve(&f.app, &run, Some("req-7"), "once", None)
        .await
        .is_err());
    send(
        &mut ws,
        event(
            "approval.request",
            json!({"prompt_id":"q","execution_generation":12,"choices":["once","deny"]}),
        ),
    )
    .await;
    assert_eq!(next(&mut rx, "approval_requested").await["approvalId"], "q");
    let (answer, params) = tokio::join!(
        active.approve(&f.app, &run, Some("q"), "deny", None),
        reply(
            &mut ws,
            "approval.respond",
            json!({"status":"resolved","prompt_id":"q"})
        )
    );
    answer.unwrap();
    assert_eq!(
        params,
        json!({"session_id":"desk","execution_generation":12,"prompt_id":"q","choice":"deny"})
    );
    let (steer, params) = tokio::join!(
        active.steer(&run, "adjust"),
        reply(
            &mut ws,
            "session.steer",
            json!({"status":"queued","execution_generation":12})
        )
    );
    steer.unwrap();
    assert_eq!(
        params,
        json!({"session_id":"desk","execution_generation":12,"text":"adjust"})
    );
    let (esc, params) = tokio::join!(
        crate::cancel_turn(&f.app, "req_test"),
        reply(&mut ws, "prompt.cancel", receipt(&profile, "terminal"))
    );
    esc.unwrap();
    assert_eq!(params, json!({"session_id":"desk","admission_id":"a-1"}));
    task.await.unwrap().unwrap();
    crate::cancel_turn(&f.app, "req_test").await.unwrap();

    let mut lost = snapshot();
    lost["pending"] = json!([receipt(&profile, "unknown")]);
    lost["execution_generation"] = json!(12);
    let (detail, ()) = tokio::join!(route.messages("desk"), async {
        reply(&mut ws, "session.resume", lost.clone()).await;
        reply(
            &mut ws,
            "session.transcript",
            json!({"session_id":"desk","rows":[],"next_cursor":null}),
        )
        .await;
    });
    let paused = detail.unwrap().paused_unknown.unwrap();
    assert_eq!(paused.execution_generation, 12);
    let (tx, mut rx) = channel();
    let (refused, _) = tokio::join!(
        route.execute(payload(Some("desk")), Default::default(), tx),
        reply(&mut ws, "session.resume", lost.clone())
    );
    assert_eq!(
        refused.unwrap_err().code.as_deref(),
        Some("unknown_execution")
    );
    assert_eq!(
        next(&mut rx, "paused_unknown").await["admission"]["admissionId"],
        "a-1"
    );
    silent(&mut ws).await;
    let (stale, _) = tokio::join!(
        route.resolve_unknown("desk", "a-1", 11),
        reply(&mut ws, "session.resume", lost.clone())
    );
    assert!(stale.is_err());
    let (unlock, ()) = tokio::join!(
        route.resolve_unknown(
            &paused.session_id,
            &paused.admission_id,
            paused.execution_generation
        ),
        async {
            reply(&mut ws, "session.resume", lost).await;
            let params = reply(
                &mut ws,
                "prompt.resolve_unknown",
                receipt(&profile, "terminal"),
            )
            .await;
            assert_eq!(
                params,
                json!({"session_id":"desk","admission_id":"a-1","execution_generation":12})
            );
        }
    );
    unlock.unwrap();
    silent(&mut ws).await;
    assert_eq!(f.calls(), "-p coder gateway attach --json\n");
}

#[tokio::test]
async fn empty_session_model_uses_runtime_default_for_reasoning() {
    let f = Fixture::new().await;
    let (mut native, mut ws, _) = f.pair("coder").await;
    Arc::get_mut(&mut native.profile).unwrap().model = "hermes-agent".into();
    let profile = native.connection.runtime_meta.get().unwrap()["profile_id"].clone();
    let mut p = payload(None);
    p.reasoning_effort = Some("high".into());
    let (tx, _rx) = channel();
    let (outcome, ()) = tokio::join!(native.execute(p, Default::default(), tx), async {
        let mut empty = snapshot();
        empty["info"] = json!({"profile_id":profile,"source":"desktop"});
        reply(&mut ws, "session.create", empty).await;
        reply(&mut ws, "model.options", json!({"model":"gpt-6.3-astra","provider":"openai"})).await;
        let prompt = reply(&mut ws, "prompt.submit", receipt(&profile, "started")).await;
        assert_eq!(prompt["model_override"], json!({"model":"gpt-6.3-astra","provider":"openai","reasoning":"high"}));
        send(&mut ws, event("message.complete", json!({"text":"done"}))).await;
    });
    outcome.unwrap();
}

#[tokio::test]
async fn new_image_turn_uses_one_turn_model_metadata_and_projects_only_matching_events() {
    let f = Fixture::new().await;
    let (native, mut ws, _) = f.pair("coder").await;
    let profile = native.connection.runtime_meta.get().unwrap()["profile_id"].clone();
    let route = BackendTransport::Gateway(native);
    let (tx, mut rx) = channel();
    let mut p = payload(None);
    p.working_dir = Some("/tmp".into());
    p.model_override = Some("m".into());
    p.provider_override = Some("provider".into());
    p.reasoning_effort = Some("high".into());
    p.images = vec![hermes_image()];
    let (outcome, ()) = tokio::join!(route.execute(p, Default::default(), tx), async {
        let create = reply(&mut ws, "session.create", snapshot()).await;
        assert_eq!(
            create,
            json!({"source":"tui","client":{"name":"dermes","version":env!("CARGO_PKG_VERSION")},"request_id":"req_test","cwd":"/tmp"})
        );
        let image = reply(
            &mut ws,
            "image.attach_bytes",
            json!({"attached":true,"path":"server-path","mime":"image/png"}),
        )
        .await;
        assert_eq!(
            image,
            json!({"session_id":"desk","filename":"test.png","content_base64":"AQID"})
        );
        let prompt = reply(&mut ws, "prompt.submit", receipt(&profile, "started")).await;
        assert_eq!(
            prompt["attachments"],
            json!([{"path":"server-path","mime":"image/png"}])
        );
        assert_eq!(
            prompt["model_override"],
            json!({"model":"m","provider":"provider","reasoning":"high"})
        );
        for field in ["model", "provider", "reasoning_effort", "model_options"] {
            assert!(prompt.get(field).is_none());
        }
        let mut stale = event("message.complete", json!({"text":"not ours"}));
        stale["params"]["execution_generation"] = json!(11);
        send(&mut ws, stale).await;
        for (kind, body) in [
            ("reasoning.delta", json!({"text":"thinking"})),
            ("message.delta", json!({"text":"hello"})),
            (
                "tool.start",
                json!({"tool_id":"one","name":"memory","args":{"operations":[{"action":"add"}]},"preview":"secret"}),
            ),
            (
                "tool.complete",
                json!({"tool_id":"one","name":"memory","result":{"success":true,"text":"secret"}}),
            ),
            (
                "tool.start",
                json!({"tool_id":"two","name":"shell","args":{"test":1}}),
            ),
            (
                "tool.complete",
                json!({"tool_id":"two","name":"shell","result_text":"done"}),
            ),
            ("status.update", json!({"kind":"compacting"})),
            ("status.update", json!({"kind":"compacted"})),
            (
                "message.complete",
                json!({"text":"hello!","status":"complete","usage":{"input":6,"output":2,"total":8}}),
            ),
        ] {
            send(&mut ws, event(kind, body)).await;
        }
    });
    outcome.unwrap();
    next(&mut rx, "started").await;
    assert_eq!(next(&mut rx, "reasoning_delta").await["delta"], "thinking");
    assert_eq!(next(&mut rx, "text_delta").await["delta"], "hello");
    for running in [true, false] {
        assert_eq!(
            next(&mut rx, "activity").await,
            json!({"type":"activity","running":running,"name":"memory","failed":false})
        );
    }
    assert_eq!(next(&mut rx, "tool_call_started").await["callId"], "two");
    assert_eq!(next(&mut rx, "tool_call_finished").await["output"], "done");
    for running in [true, false] {
        assert_eq!(next(&mut rx, "activity").await["running"], running);
    }
    assert_eq!(next(&mut rx, "text_delta").await["delta"], "!");
    assert_eq!(next(&mut rx, "session_usage").await["totalTokens"], 8);
    assert_eq!(next(&mut rx, "completed").await["sessionId"], "desk");
}

fn hermes_image() -> crate::hermes::ImageAttachmentInput {
    crate::hermes::ImageAttachmentInput {
        name: "test.png".into(),
        data_url: "data:image/png;base64,AQID".into(),
    }
}

#[tokio::test]
async fn roster_main_chat_model_recovery_and_fenced_compression() {
    let f = Fixture::new().await;
    let (g, mut ws, _) = f.pair("coder").await;
    let route = BackendTransport::Gateway(g);
    let (workspace, params) = tokio::join!(
        route.bots(&[]),
        reply(
            &mut ws,
            "profiles.list",
            json!({"profiles":[
        {"name":"coder","display_name":"Coder","ui_meta":{"hermes-bots":{"title":"写手"}},"canonical_session":{"id":"desk"}},{"name":"not_served"}]})
        )
    );
    assert_eq!(params, json!({"include_sessions":true}));
    let workspace = workspace.unwrap();
    assert_eq!(workspace.bots[0].name, "写手");
    assert_eq!(workspace.canonical_sessions["coder"], "desk");
    assert!(f.open("not_served").await.is_err());
    let (id, params) = tokio::join!(
        route.ensure_chat(),
        reply(
            &mut ws,
            "session.list",
            json!({"sessions":[{"session_id":"desk","title":"Bot Chat"}]})
        )
    );
    assert_eq!(id.unwrap(), "desk");
    assert_eq!(params, json!({"title":"Bot Chat"}));
    let options = json!({"model":"m","provider":"p","providers":[{"slug":"p","models":["m"],"capabilities":{"m":{"reasoning":true,"reasoning_efforts":["high","low"]}}},
        {"slug":"q","models":["m"],"capabilities":{"m":{"reasoning":false}}}]});
    let (catalog, params) = tokio::join!(
        route.catalog(false),
        reply(&mut ws, "model.options", options)
    );
    assert_eq!(params, json!({}));
    let catalog = catalog.unwrap();
    assert_eq!(catalog.runtime_provider.as_deref(), Some("p"));
    assert_eq!(catalog.runtime_model.as_deref(), Some("m"));
    let models = catalog.models;
    assert_eq!(
        models[0].reasoning_efforts.as_ref().unwrap(),
        &["low", "high"]
    );
    assert_eq!(models[1].supports_reasoning, Some(false));
    let mut live = snapshot();
    live["prompts"] = json!([{"kind":"approval","prompt_id":"pending","execution_generation":11,"command":"mock","choices":["once","deny"]}]);
    let pending = json!({"approvals":[{"request_id":"pending"}]});
    let (detail, ()) = tokio::join!(route.messages("desk"), async {
        reply(&mut ws, "session.resume", live.clone()).await;
        reply(&mut ws, "approval.pending", pending.clone()).await;
        reply(
            &mut ws,
            "session.transcript",
            json!({"session_id":"desk","rows":[],"next_cursor":null}),
        )
        .await;
    });
    assert_eq!(detail.unwrap().approvals.len(), 1);
    let (answer, ()) = tokio::join!(
        route.recover_approval("desk", "pending", 11, "once", None),
        async {
            reply(&mut ws, "session.resume", live).await;
            reply(&mut ws, "approval.pending", pending).await;
            let p = reply(
                &mut ws,
                "approval.respond",
                json!({"status":"resolved","prompt_id":"pending"}),
            )
            .await;
            assert_eq!(
                p,
                json!({"session_id":"desk","prompt_id":"pending","execution_generation":11,"choice":"once"})
            );
        }
    );
    answer.unwrap();
    let mut idle = snapshot();
    idle["authority_epoch"] = json!(4);
    idle["info"]["profile_id"] = json!(f.home.join("profiles/coder"));
    for (response, success) in [
        (
            json!({"operation":"compress","session_id":"desk","revision":5,"execution_generation":12,"target_session_id":"tip"}),
            true,
        ),
        (
            json!({"operation":"compress","session_id":"desk","status":"failed"}),
            false,
        ),
    ] {
        let (outcome, ()) = tokio::join!(route.compact("desk", "compact-test", || true), async {
            reply(&mut ws, "session.resume", idle.clone()).await;
            let p = reply(&mut ws, "session.mutate", response).await;
            assert_eq!(
                p,
                json!({"session_id":"desk","operation":"compress","payload":{},"expected_generation":11,"expected_revision":4,"request_id":"compact-test"})
            );
        });
        assert_eq!(outcome.is_ok(), success);
    }
    silent(&mut ws).await;
}

#[tokio::test]
async fn refusal_or_lost_submit_is_not_replayed_after_reconnect() {
    let f = Fixture::new().await;
    let (g, mut ws, ticket) = f.pair("coder").await;
    let route = BackendTransport::Gateway(g);
    for denied in [true, false] {
        let (tx, _rx) = channel();
        let (outcome, ()) = tokio::join!(
            route.execute(payload(Some("desk")), Default::default(), tx),
            async {
                reply(&mut ws, "session.resume", snapshot()).await;
                let request = read(&mut ws).await;
                assert_eq!(request["method"], "prompt.submit");
                if denied {
                    send(&mut ws,json!({"jsonrpc":"2.0","id":request["id"],"error":{"code":4001,"message":"Denied","data":{"reason":"session_read_only"}}})).await;
                } else {
                    ws.close(None).await.unwrap();
                }
            }
        );
        let failure = outcome.unwrap_err();
        if denied {
            assert_eq!(failure.code.as_deref(), Some("session_read_only"));
            silent(&mut ws).await;
        } else {
            assert!(failure.message.contains("未自动重发"));
        }
    }
    let (_new, mut ws, new_ticket) = f.pair("coder").await;
    assert_ne!(ticket, new_ticket);
    silent(&mut ws).await;
    assert_eq!(f.calls().lines().count(), 2);
}

#[tokio::test]
async fn history_only_mount_does_not_admit_upload_submit_or_mutation() {
    let f = Fixture::new().await;
    let (native, mut ws, _) = f.pair("coder").await;
    let route = BackendTransport::Gateway(native);
    assert!(route.require_engine(Some("api")).is_err());
    let mut history = snapshot();
    history["info"] = json!({"desktop_protocol":"hermes-gateway-v1"});
    let (detail, ()) = tokio::join!(route.messages("desk"), async {
        reply(&mut ws, "session.resume", history.clone()).await;
        reply(
            &mut ws,
            "session.transcript",
            json!({"session_id":"desk","rows":[],"next_cursor":null}),
        )
        .await;
    });
    assert_eq!(detail.unwrap().read_only, Some(true));
    let (tx, _rx) = channel();
    let mut draft = payload(Some("desk"));
    draft.images = vec![hermes_image()];
    let (sent, _) = tokio::join!(
        route.execute(draft, Default::default(), tx),
        reply(&mut ws, "session.resume", history.clone())
    );
    assert_eq!(sent.unwrap_err().code.as_deref(), Some("session_read_only"));
    let (compact, _) = tokio::join!(
        route.compact("desk", "compact-test", || true),
        reply(&mut ws, "session.resume", history)
    );
    assert!(compact.is_err());
    silent(&mut ws).await;
}

#[tokio::test]
async fn queued_admission_never_steers_the_preceding_generation() {
    let f = Fixture::new().await;
    let (native, mut ws, _) = f.pair("coder").await;
    let profile = native.connection.runtime_meta.get().unwrap()["profile_id"].clone();
    let route = BackendTransport::Gateway(native);
    let (tx, mut rx) = channel();
    let mut queued = receipt(&profile, "queued");
    queued["execution_generation"] = Value::Null;
    let (result, ()) = tokio::join!(
        route.execute(payload(Some("desk")), Default::default(), tx),
        async {
            reply(&mut ws, "session.resume", snapshot()).await;
            reply(&mut ws, "prompt.submit", queued).await;
            next(&mut rx, "started").await;
            next(&mut rx, "queue_state").await;
            assert!(route.steer("a-1", "note").await.is_err());
            silent(&mut ws).await;
            send(&mut ws, event("message.start", json!({}))).await;
            next(&mut rx, "queue_state").await;
            let (steer, params) = tokio::join!(
                route.steer("a-1", "note"),
                reply(
                    &mut ws,
                    "session.steer",
                    json!({"execution_generation":13,"status":"queued"})
                )
            );
            assert_eq!(params["execution_generation"], 12);
            assert!(steer.is_err());
            send(
                &mut ws,
                event(
                    "message.complete",
                    json!({"status":"complete","text":"done"}),
                ),
            )
            .await;
        }
    );
    result.unwrap();
    silent(&mut ws).await;
}

#[tokio::test]
async fn native_transcript_keeps_display_identity_across_pages_and_bounded_rows() {
    let f = Fixture::new().await;
    let (native, mut ws, _) = f.pair("coder").await;
    let route = BackendTransport::Gateway(native);
    let (result, ()) = tokio::join!(route.messages("desk"), async {
        reply(&mut ws, "session.resume", snapshot()).await;
        reply(&mut ws, "session.transcript", json!({
            "session_id":"desk","next_cursor":"older","rows":[
                {"role":"user","row_id":81,"text":"bounded","truncated":true,
                    "display_kind":"internal_notification"},
                {"role":"user","row_id":82,"text":"secret","display_kind":"hidden"}
            ]
        })).await;
        let request = reply(&mut ws, "session.transcript", json!({
            "session_id":"desk","next_cursor":null,"rows":[
                {"role":"user","row_id":80,"text":"diagnostic","display_kind":"internal_notification",
                    "display_metadata":{"presentation":"notice","notification_category":"diagnostic",
                    "completion_note":["[\"cron\",\"secret\"]"],"gateway_input_owner":"secret"}}
            ]
        })).await;
        assert_eq!(request["cursor"], "older");
    });
    let rows = serde_json::to_value(result.unwrap().messages).unwrap();
    assert_eq!(rows.as_array().unwrap().len(), 2);
    assert_eq!(rows[0]["remoteRowId"], "80");
    assert_eq!(rows[0]["producer"], "cron");
    assert_eq!(rows[0]["notificationCategory"], "diagnostic");
    assert_eq!(rows[1]["presentation"], "notice");
    assert_eq!(rows[1]["displayKind"], "internal_notification");
    assert!(rows[1].get("producer").is_none());
    assert!(!rows.to_string().contains("secret"));
}

#[tokio::test]
async fn storage_and_legacy_refusals_stay_on_the_original_bot_without_replay() {
    let f = Fixture::new().await;
    let (native, mut ws, _) = f.pair("coder").await;
    let route = BackendTransport::Gateway(native);
    for (method, reason, label) in [
        ("session.transcript", "storage_unavailable", "会话存储"),
        ("session.resume", "not_found", "未找到可访问"),
    ] {
        let (detail, ()) = tokio::join!(route.messages("desk"), async {
            if method == "session.transcript" {
                reply(&mut ws, "session.resume", snapshot()).await;
            }
            let req = read(&mut ws).await;
            assert_eq!(req["method"], method);
            assert_eq!(req["params"]["session_id"], "desk");
            send(&mut ws, json!({"jsonrpc":"2.0","id":req["id"],"error":{
                "code":4001,"message":"private detail","data":{"reason":reason,"detail":"private path"}
            }})).await;
        });
        let refusal = detail.err().expect("must not return empty history");
        let fields = serde_json::to_value(&refusal).unwrap();
        assert_eq!(fields["operation"], method);
        assert_eq!(fields["profileId"], "local");
        assert_eq!(fields["botId"], "coder");
        assert_eq!(fields["reason"], reason);
        assert_eq!(fields["code"], 4001);
        let error = refusal.to_string();
        assert!(error.contains(reason) && error.contains(label), "{error}");
        assert!(!error.contains("private"));
        silent(&mut ws).await;
    }
    assert_eq!(f.calls(), "-p coder gateway attach --json\n");
}

#[tokio::test]
async fn skills_profile_scoped_catalog_and_one_reload_after_each_durable_change() {
    use crate::skills::tests::gateway;
    let mut f = Fixture::new().await;
    let profile = f.profile.clone();
    Arc::get_mut(&mut f.app).unwrap().config_loader = Arc::new(move || {
        Ok(AppConfig {
            active_profile: profile.id.clone(),
            profiles: vec![profile.clone()],
        })
    });
    let (_native, mut ws, _) = f.pair("coder").await;
    let home = f.home.join("profiles/coder");
    fs::write(home.join("profile.yaml"), "name: mock").unwrap();
    script(
        &f.home.join("hermes"),
        r#"
[ "$*" = "-p coder skills install owner/repo/demo --yes" ] || exit 1
touch "$HERMES_HOME/profiles/coder/installed"
"#,
    );
    for action in ["save", "install", "disable", "enable"] {
        let start = Instant::now();
        let (change, ()) = tokio::join!(gateway(&f.app, action), async {
            let frame = read(&mut ws).await;
            assert_eq!(frame["method"], "skills.reload");
            assert_eq!(
                frame["params"],
                json!({"profile":"coder","session_id":"desk"})
            );
            assert!(home.join("skills/vehicle/sample/SKILL.md").is_file());
            if action == "install" {
                assert!(home.join("installed").is_file());
            }
            if matches!(action, "disable" | "enable") {
                let raw = fs::read_to_string(home.join("config.yaml")).unwrap();
                assert_eq!(raw.contains("sample"), action == "disable");
            }
            if action == "enable" {
                send(&mut ws,json!({"id":frame["id"],"jsonrpc":"2.0","error":{"code":5025,"message":"private"}})).await;
            } else {
                result(&mut ws, &frame, json!({"result":{"total":1}})).await;
            }
        });
        assert!(start.elapsed() < Duration::from_secs(1));
        assert_eq!(change["warning"].is_string(), action == "enable");
        assert!(!change.to_string().contains("private"));
        let (workspace, params) = tokio::join!(
            gateway(&f.app, "list"),
            reply(
                &mut ws,
                "skills.manage",
                json!({"skills":{"tools":["sample"]}})
            )
        );
        assert_eq!(params, json!({"profile":"coder","action":"list"}));
        assert_eq!(workspace["skills"][0]["enabled"], action != "disable");
        assert_eq!(workspace["canEditFiles"], true);
    }
    silent(&mut ws).await;
    assert!(!f.home.join("config.yaml").exists());
}

#[tokio::test]
async fn skills_ssh_gateway_disabled_rows_and_cli_never_use_local_disk() {
    use crate::skills::tests::gateway;
    let mut f = Fixture::new().await;
    f.profile.ssh_tunnel = Some("ssh user@mock".into());
    let profile = f.profile.clone();
    let app = Arc::get_mut(&mut f.app).unwrap();
    app.gateway.mock_cli = None;
    app.config_loader = Arc::new(move || {
        Ok(AppConfig {
            active_profile: profile.id.clone(),
            profiles: vec![profile.clone()],
        })
    });
    let addr = f.listener.local_addr().unwrap();
    script(
        &f.home.join("mock-ssh"),
        &format!(
            r#"
export HERMES_HOME='{}'
export PATH="$HERMES_HOME:/usr/bin:/bin"
while [ "$#" -gt 0 ]; do
  if [ "$1" = -W ]; then
    [ "$2" = "{addr}" ] || exit 1
    exec /usr/bin/nc 127.0.0.1 {}
  fi
  if [ "$1" = user@mock ]; then
    case "$2" in
      *'gateway attach'*) exec /bin/sh -c "$2";;
      *'python3'*) request=$(cat)
        case "$request" in *'"bot":"coder"'*) ;; *) exit 1;; esac
        case "$request" in
          *'"install":"owner/repo/demo"'*) touch "$HERMES_HOME/mock-install";;
          *'"toggle":"sample"'*) touch "$HERMES_HOME/mock-toggle"; echo '{{}}';;
          *) echo '{{"items":[{{"name":"sample"}}],"disabled":["sample"],"platform":[]}}';;
        esac
        exit 0;;
    esac
  fi
  shift
done
exit 1"#,
            f.home.display(),
            addr.port()
        ),
    );
    let (_native, mut ws, _) = f.pair("coder").await;
    let (workspace, params) = tokio::join!(
        gateway(&f.app, "list"),
        reply(&mut ws, "skills.manage", json!({"skills":{"dev":["live"]}}))
    );
    assert_eq!(params["profile"], "coder");
    assert_eq!(workspace["canToggle"], true);
    assert_eq!(workspace["canCliInstall"], true);
    assert_eq!(workspace["canEditFiles"], false);
    assert_eq!(workspace["canRevealInFinder"], false);
    assert_eq!(workspace["skills"][1]["enabled"], false);
    for (action, marker) in [("enable", "mock-toggle"), ("install", "mock-install")] {
        let (change, params) = tokio::join!(
            gateway(&f.app, action),
            reply(&mut ws, "skills.reload", json!({"result":{}}))
        );
        assert_eq!(params["profile"], "coder");
        assert!(change["warning"].is_null());
        assert!(f.home.join(marker).is_file());
    }
    assert!(!f.home.join("profiles/coder/config.yaml").exists());
}

#[tokio::test]
async fn workspace_completion_and_single_literal_expansion_on_bot_socket() {
    let f = Fixture::new().await;
    let (native, mut ws, _) = f.pair("coder").await;
    let route = BackendTransport::Gateway(native);
    let root = f.home.join("app");
    fs::create_dir_all(root.join("src/components")).unwrap();
    fs::write(root.join("src/App.tsx"), "@diff @file:.env fixture").unwrap();
    fs::write(root.join("src/.env"), "ENV_SENTINEL").unwrap();
    let dir = root.to_str().unwrap();
    let info = json!({"terminal_backend":"local","cwd":dir});
    let (items, ()) = tokio::join!(
        route.complete_workspace(Some("desk"), dir, "src/".into()),
        async {
            assert_eq!(
                reply(&mut ws, "session.info", info.clone()).await,
                json!({"session_id":"desk"})
            );
            let params=reply(&mut ws,"complete.path",json!({"items":[
            {"text":"@folder:src/components/","meta":"dir","display":"components/"},
            {"text":"@file:src/App.tsx","display":"App.tsx"},
            {"text":"@file:src/.env"},{"text":"@file:../secret"},{"text":"@coder"},{"text":"@diff"}
        ]})).await;
            assert_eq!(
                params,
                json!({"session_id":"desk","word":"@src/","cwd":dir})
            );
        }
    );
    assert_eq!(
        serde_json::to_value(items.unwrap()).unwrap(),
        json!([
        {"relativePath":"src/components/","isDir":true},{"relativePath":"src/App.tsx","isDir":false}])
    );
    let (items, ()) = tokio::join!(
        route.complete_workspace(Some("desk"), dir, "src/App".into()),
        async {
            reply(&mut ws, "session.info", info).await;
            let req = read(&mut ws).await;
            assert_eq!(req["method"], "complete.path");
            send(
                &mut ws,
                json!({"jsonrpc":"2.0","id":req["id"],"error":{"code":-32601,"message":"missing"}}),
            )
            .await;
        }
    );
    assert_eq!(items.unwrap().len(), 1);
    for backend in ["local", "ssh"] {
        let (items, _) = tokio::join!(
            route.complete_workspace(Some("desk"), dir, "src/App".into()),
            reply(
                &mut ws,
                "session.info",
                json!({"cwd":f.home,"terminal_backend":backend})
            )
        );
        assert_eq!(items.is_ok(), backend == "local");
        silent(&mut ws).await;
    }
    let block =
        crate::workspace_refs::expand_workspace_references(root, vec!["src/App.tsx".into()], false)
            .await
            .unwrap();
    let mut p = payload(Some("desk"));
    p.prompt = "read @src/App.tsx @diff".into();
    p.working_dir = Some(f.home.join("app").to_string_lossy().into());
    p.workspace_context = Some(
        serde_json::to_value(block).unwrap()["appendedMarkdown"]
            .as_str()
            .unwrap()
            .into(),
    );
    let (tx, _) = channel();
    let (outcome, ()) = tokio::join!(route.execute(p, Default::default(), tx), async {
        let mut snap = snapshot();
        snap["info"]["tool_count"] = json!(0);
        snap["info"]["launch_request"] = json!({"provider":"custom","base_url":"https://mock.invalid","safe_mode":false,"toolsets":[]});
        snap["info"]["terminal_backend"] = json!("local");
        reply(&mut ws, "session.resume", snap).await;
        let req = read(&mut ws).await;
        assert_eq!(req["method"], "prompt.submit");
        let params = &req["params"];
        assert_eq!(params["session_id"], "desk");
        assert_eq!(
            params["text"].as_str().unwrap().replace("@\u{2060}", "@"),
            "read @src/App.tsx @diff"
        );
        assert_eq!(
            params["api_text"]
                .as_str()
                .unwrap()
                .matches("fixture")
                .count(),
            1
        );
        for forbidden in ["@diff", "@file:", "ENV_SENTINEL"] {
            assert!(!params.to_string().contains(forbidden));
        }
        ws.close(None).await.unwrap();
    });
    assert!(outcome.is_err());
}

#[tokio::test]
async fn ssh_workspace_bound_host_only_from_completion_to_submit() {
    use std::os::unix::fs::symlink;
    let mut f = Fixture::new().await;
    let files = Fixture::new().await;
    let client = files.home.join("client");
    let server = files.home.join("server");
    for root in [&client, &server] {
        fs::create_dir_all(root.join("src")).unwrap();
    }
    fs::write(client.join("src/a.ts"), "CLIENT_SENTINEL").unwrap();
    fs::write(client.join("client.ts"), "CLIENT_ONLY").unwrap();
    fs::write(server.join("src/a.ts"), "before").unwrap();
    fs::write(server.join("src/.env"), "ENV_SENTINEL").unwrap();
    fs::write(server.join("id_rsa"), "KEY_SENTINEL").unwrap();
    fs::write(server.join("secret.pem"), "PEM_SENTINEL").unwrap();
    fs::write(files.home.join("outside"), "OUTSIDE_SENTINEL").unwrap();
    let git = |args: &[&str]| {
        assert!(std::process::Command::new("git")
            .env_clear()
            .env("PATH", "/usr/bin:/bin")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .current_dir(&files.home)
            .args([
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.invalid"
            ])
            .args(args)
            .status()
            .unwrap()
            .success());
    };
    git(&["init", "-q"]);
    git(&["add", "server", "outside"]);
    git(&["commit", "-qm", "mock"]);
    fs::write(
        server.join("src/a.ts"),
        "REMOTE_SENTINEL @diff @file:src/.env",
    )
    .unwrap();
    git(&["add", "server/src/a.ts"]);
    git(&["mv", "server/secret.pem", "server/public.txt"]);
    git(&["rm", "-q", "server/id_rsa"]);
    fs::write(server.join("src/.env"), "ENV_CHANGED").unwrap();
    fs::write(files.home.join("outside"), "OUTSIDE_CHANGED").unwrap();
    symlink("../outside", server.join("alias")).unwrap();
    symlink("src/.env", server.join("linked")).unwrap();
    symlink("../client", server.join("escape")).unwrap();
    fs::write(server.join("large"), "x".repeat(120 * 1024 + 1)).unwrap();
    fs::create_dir(server.join("build")).unwrap();
    fs::write(server.join("build/heavy"), "heavy").unwrap();
    for name in ["one", "two", "three"] {
        fs::write(server.join(name), "界".repeat(34000)).unwrap();
    }

    f.profile.ssh_tunnel = Some("ssh -N -L 18642:127.0.0.1:8642 user@mock".into());
    let profile = f.profile.clone();
    let target = profile.workspace_ssh_target().unwrap();
    let app = Arc::get_mut(&mut f.app).unwrap();
    app.gateway.mock_cli = None;
    app.config_loader = Arc::new(move || {
        Ok(AppConfig {
            active_profile: profile.id.clone(),
            profiles: vec![profile.clone()],
        })
    });
    let addr = f.listener.local_addr().unwrap();
    // Two host namespaces with the same absolute path. Translate only at
    // the simulated SSH boundary. Execute the production helper unchanged.
    script(
        &f.home.join("mock-ssh"),
        &format!(
            r#"
export HERMES_HOME='{}'
export PATH="$HERMES_HOME:/usr/bin:/bin"
while [ "$#" -gt 0 ]; do
  if [ "$1" = -W ]; then
    [ "$2" = "{addr}" ] && [ "$3" = user@mock ] || exit 1
    exec /usr/bin/nc 127.0.0.1 {}
  fi
  if [ "$1" = user@mock ]; then
    case "$2" in
      *'gateway attach'*) exec /bin/sh -c "$2";;
      *'src/a.ts'*|*'CLIENT_SENTINEL'*) exit 2;;
      *'python3'*)
        [ ! -e "$HERMES_HOME/deny" ] || exit 11
        exec /bin/bash -o pipefail -c 'sed "s|{client}|{server}|g" | /bin/sh -c "$1" | sed "s|{server}|{client}|g"' _ "$2";;
    esac
  fi
  shift
done
exit 1"#,
            f.home.display(),
            addr.port(),
            client = client.display(),
            server = server.display()
        ),
    );
    let (native, mut ws, _) = f.pair("coder").await;
    let profile = native.meta()["profile_id"].clone();
    let dir = client.to_str().unwrap();
    let info =
        json!({"terminal_backend":"local","cwd":dir,"profile_id":profile,"source":"desktop"});
    let route = crate::workspace_backend(&f.app, "local", Some("coder"), "gateway", Some(&target))
        .await
        .unwrap();
    assert!(
        crate::workspace_backend(&f.app, "local", Some("coder"), "gateway", None)
            .await
            .is_err()
    );
    let (items, ()) =
        tokio::join!(
            route.complete_workspace(Some("desk"), dir, "src/".into()),
            async {
                assert_eq!(
                    reply(&mut ws, "session.info", info.clone()).await,
                    json!({"session_id":"desk"})
                );
                let params=reply(&mut ws,"complete.path",json!({"items":[
            {"text":"@file:src/a.ts"},{"text":"@file:src/.env"},{"text":"@file:../outside"},
            {"text":"@file:alias"},{"text":"@file:linked"},{"text":"@file:escape/src/a.ts"},
            {"text":"@file:client.ts"},{"text":"@file:build/heavy"},{"text":"@file:large"}
        ]})).await;
                assert_eq!(
                    params,
                    json!({"session_id":"desk","word":"@src/","cwd":dir})
                );
            }
        );
    assert_eq!(
        serde_json::to_value(items.unwrap()).unwrap(),
        json!([{"relativePath":"src/a.ts","isDir":false}])
    );
    let (items, ()) = tokio::join!(
        route.complete_workspace(Some("desk"), dir, "src/".into()),
        async {
            reply(&mut ws, "session.info", info.clone()).await;
            let req = read(&mut ws).await;
            assert_eq!(req["method"], "complete.path");
            send(
                &mut ws,
                json!({"jsonrpc":"2.0","id":req["id"],"error":{"code":-32601,"message":"missing"}}),
            )
            .await;
        }
    );
    assert_eq!(items.unwrap().len(), 1);
    assert!(route
        .complete_workspace(None, dir, "client".into())
        .await
        .unwrap()
        .is_empty());
    assert!(route
        .complete_workspace(None, dir, "escape/".into())
        .await
        .is_err());
    for (field, value) in [
        ("profile_id", "other"),
        ("terminal_backend", "ssh"),
        ("terminal_backend", "docker"),
        ("cwd", "/another"),
    ] {
        let mut bad = info.clone();
        bad[field] = json!(value);
        let (items, _) = tokio::join!(
            route.complete_workspace(Some("desk"), dir, "src/".into()),
            reply(&mut ws, "session.info", bad)
        );
        assert!(items.is_err());
        silent(&mut ws).await;
    }
    fs::write(f.home.join("deny"), "").unwrap();
    assert!(route
        .complete_workspace(None, dir, "client".into())
        .await
        .is_err());
    fs::remove_file(f.home.join("deny")).unwrap();
    let (rejected, ()) = tokio::join!(
        route.complete_workspace(Some("desk"), dir, "src/".into()),
        async {
            reply(&mut ws, "session.info", info.clone()).await;
            let req = read(&mut ws).await;
            assert_eq!(req["method"], "complete.path");
            send(
                &mut ws,
                json!({"jsonrpc":"2.0","id":req["id"],"error":{"code":403,"message":"denied"}}),
            )
            .await;
        }
    );
    assert!(rejected.is_err());
    let (verified, _) = tokio::join!(
        native.verify_remote_dir(Some("desk"), dir, ""),
        reply(&mut ws, "session.info", info.clone())
    );
    assert_eq!(verified.unwrap(), dir);
    let make = |session: Option<&str>| -> SendMessagePayload {
        serde_json::from_value(json!({
        "requestId":"req_test","sessionKey":"key","botId":"coder","sessionId":session,
        "prompt":"review @src/a.ts @diff","workingDir":dir,
        "sshRefs":{"target":target,"includeGitDiff":true,
            "filePaths":["src/a.ts","alias","linked","escape/src/a.ts","client.ts","../outside","src/.env","large","build/heavy","one","two","three"]}
    })).unwrap()
    };
    let mut p = make(Some("desk"));
    p.ssh_refs.as_mut().unwrap().target = "stale".into();
    let (tx, _rx) = channel();
    assert!(
        crate::send_turn(f.app.clone(), "local".into(), p, tx, Some("gateway".into()))
            .await
            .is_err()
    );
    silent(&mut ws).await;
    let mut snap = snapshot();
    snap["info"] = info;
    let mut managed = snap.clone();
    managed["info"]["launch_request"] = json!({"ignore_user_config":true});
    let (preflight, _) = tokio::join!(
        native.verify_remote_dir(Some("desk"), dir, ""),
        reply(&mut ws, "session.info", managed["info"].clone())
    );
    assert!(preflight.unwrap_err().contains("托管会话"));
    for session in [Some("desk"), None] {
        let method = if session.is_some() { "session.resume" } else { "session.create" };
        let (tx, mut rx) = channel();
        let (result, _) = tokio::join!(
            crate::send_turn(f.app.clone(), "local".into(), make(session), tx, Some("gateway".into())),
            reply(&mut ws, method, managed.clone())
        );
        assert!(result.unwrap_err().message.contains("托管会话"));
        assert!(rx.try_recv().is_err());
        silent(&mut ws).await;
    }
    for field in ["session_id", "cwd", "terminal_backend"] {
        let mut bad = snap.clone();
        if field == "session_id" {
            bad[field] = json!("other");
        } else {
            bad["info"][field] = json!("other");
        }
        let (tx, _rx) = channel();
        let (outcome, _) = tokio::join!(
            crate::send_turn(
                f.app.clone(),
                "local".into(),
                make(Some("desk")),
                tx,
                Some("gateway".into())
            ),
            reply(&mut ws, "session.resume", bad)
        );
        assert!(outcome.is_err());
        silent(&mut ws).await;
    }
    fs::write(f.home.join("deny"), "").unwrap();
    let (tx, _rx) = channel();
    let (outcome, _) = tokio::join!(
        crate::send_turn(
            f.app.clone(),
            "local".into(),
            make(Some("desk")),
            tx,
            Some("gateway".into())
        ),
        reply(&mut ws, "session.resume", snap.clone())
    );
    assert!(outcome.is_err());
    silent(&mut ws).await;
    fs::remove_file(f.home.join("deny")).unwrap();
    for session in [Some("desk"), None] {
        let (tx, mut rx) = channel();
        let (outcome, ()) = tokio::join!(
            crate::send_turn(
                f.app.clone(),
                "local".into(),
                make(session),
                tx,
                Some("gateway".into())
            ),
            async {
                let method = if session.is_some() {
                    "session.resume"
                } else {
                    "session.create"
                };
                let params = reply(&mut ws, method, snap.clone()).await;
                if session.is_none() {
                    assert_eq!(params["cwd"], dir);
                }
                let prompt = reply(&mut ws, "prompt.submit", receipt(&profile, "started")).await;
                assert_eq!(prompt["session_id"], "desk");
                let api = prompt["api_text"].as_str().unwrap();
                assert!(
                    api.contains("+REMOTE_SENTINEL") && api.matches("REMOTE_SENTINEL").count() == 2
                );
                assert!(api.len() < 240 * 1024);
                assert!(!prompt["text"].as_str().unwrap().contains("SENTINEL"));
                for bad in [
                    "@diff",
                    "@file:",
                    "CLIENT_",
                    "ENV_",
                    "KEY_",
                    "PEM_",
                    "OUTSIDE_",
                    "public.txt",
                    "heavy",
                    "secret.pem",
                ] {
                    assert!(!api.contains(bad), "unexpected {bad}");
                }
                send(
                    &mut ws,
                    event("message.complete", json!({"text":"ok","status":"complete"})),
                )
                .await;
            }
        );
        outcome.unwrap();
        next(&mut rx, "started").await;
        let result = next(&mut rx, "workspace_resolved").await;
        assert_eq!(result["labels"], json!(["diff", "src/a.ts", "one", "two"]));
        assert!(result["notice"].is_string());
        next(&mut rx, "text_delta").await;
        next(&mut rx, "completed").await;
    }
    f.app.gateway.shutdown().await;
}

#[tokio::test]
async fn managed_workspace_rejected_before_upload_or_submit_then_plain_turn_works() {
    let f = Fixture::new().await;
    let (native, mut ws, _) = f.pair("coder").await;
    let profile = native.meta()["profile_id"].clone();
    let mut snap = snapshot();
    snap["info"]["terminal_backend"] = json!("local");
    for launch in [
        json!({"source":"kanban"}),
        json!({"ignore_user_config":true}),
        json!({"safe_mode":true}),
    ] {
        snap["info"]["launch_request"] = launch;
        let (preflight, _) = tokio::join!(
            native.workspace_cwd("desk"),
            reply(&mut ws, "session.info", snap["info"].clone())
        );
        assert!(preflight.unwrap_err().contains("托管会话"));
        for session in [None, Some("desk")] {
            let method = if session.is_some() { "session.resume" } else { "session.create" };
            let mut p = payload(session);
            p.workspace_context = Some("private".into());
            p.images = vec![hermes_image()];
            let (tx, mut rx) = channel();
            let (outcome, _) = tokio::join!(
                native.execute(p, Default::default(), tx),
                reply(&mut ws, method, snap.clone())
            );
            assert!(outcome.unwrap_err().message.contains("草稿和附件已保留"));
            assert!(rx.try_recv().is_err());
            silent(&mut ws).await;
        }
    }
    let (tx, mut rx) = channel();
    let (outcome, ()) = tokio::join!(
        native.execute(payload(Some("desk")), Default::default(), tx),
        async {
            reply(&mut ws, "session.resume", snap).await;
            let params = reply(&mut ws, "prompt.submit", receipt(&profile, "started")).await;
            assert_eq!(params["text"], "hello");
            send(&mut ws, event("message.complete", json!({"text":"ok"}))).await;
        }
    );
    outcome.unwrap();
    next(&mut rx, "started").await;
    next(&mut rx, "text_delta").await;
    next(&mut rx, "completed").await;
}

#[tokio::test]
async fn zero_tool_rewrite_requires_an_empty_toolset_before_admission() {
    let f = Fixture::new().await;
    let (native, mut ws, _) = f.pair("coder").await;
    let mut p = payload(None);
    p.no_tools = true;
    let (tx, _rx) = channel();
    let (outcome, ()) = tokio::join!(native.execute(p, Default::default(), tx), async {
        let mut changed = snapshot();
        changed["info"]["tool_count"] = json!(1);
        let create = reply(&mut ws, "session.create", changed).await;
        assert_eq!(create["toolsets"], json!([]));
        silent(&mut ws).await;
    });
    assert!(outcome.unwrap_err().message.contains("禁用工具"));
}

#[tokio::test]
async fn cross_source_resume_enables_session_reasoning_and_handles_protocol_lifecycle() {
    let f = Fixture::new().await;
    let (native, mut ws, _) = f.pair("coder").await;
    let profile = native.meta()["profile_id"].clone();
    let route = BackendTransport::Gateway(native);
    let mut cli_snap = snapshot();
    cli_snap["info"]["source"] = json!("cli");

    let (tx, mut rx) = channel();
    let (outcome, ()) = tokio::join!(
        route.execute(payload(Some("desk")), Default::default(), tx),
        async {
            reply(&mut ws, "session.resume", cli_snap).await;
            let cfg_req = read(&mut ws).await;
            assert_eq!(cfg_req["method"], "config.set");
            assert_eq!(
                cfg_req["params"],
                json!({"session_id":"desk","key":"reasoning","value":"show","scope":"session"})
            );
            // 即使服务端策略拒绝 config.set，也不阻塞后续发消息
            send(&mut ws, json!({"jsonrpc":"2.0","id":cfg_req["id"],"error":{"code":4003,"message":"policy"}})).await;
            reply(&mut ws, "prompt.submit", receipt(&profile, "started")).await;

            let started = next(&mut rx, "started").await;
            assert_eq!(started["runId"], "a-1");

            send(&mut ws, event("thinking.delta", json!({"delta":"(・ω・)"}))).await;
            assert_eq!(next(&mut rx, "thinking_status").await["text"], "(・ω・)");

            send(&mut ws, event("tool.generating", json!({"name":"patch"}))).await;
            assert_eq!(next(&mut rx, "tool_generating").await["name"], "patch");

            send(&mut ws, event("tool.start", json!({"tool_id":"c_err","name":"patch","args_text":"{}"}))).await;
            assert_eq!(next(&mut rx, "tool_call_started").await["callId"], "c_err");

            send(&mut ws, event("tool.complete", json!({"tool_id":"c_err","name":"patch","result_text":"bad hunk","is_error":true}))).await;
            let finished = next(&mut rx, "tool_call_finished").await;
            assert_eq!(finished["callId"], "c_err");
            assert_eq!(finished["isError"], json!(true));

            send(&mut ws, event("approval.request", json!({
                "prompt_id":"ap_jobs",
                "tool_name":"cronjob",
                "description":"批量创建定时任务",
                "choices":["once","deny"],
                "jobs":[
                    {"index":1,"name":"晨报","schedule":"0 9 * * *","prompt":"汇总"},
                    {"index":2,"name":"晚报","schedule":"0 18 * * *","prompt":"复盘"}
                ]
            }))).await;
            let ap_ev = next(&mut rx, "approval_requested").await;
            assert_eq!(ap_ev["approvalId"], "ap_jobs");
            assert_eq!(ap_ev["jobs"][0]["name"], "晨报");

            let (ack, ap_params) = tokio::join!(
                route.approve(&f.app, "a-1", Some("ap_jobs"), "once", Some(&[1])),
                reply(&mut ws, "approval.respond", json!({"prompt_id":"ap_jobs","status":"already_resolved"}))
            );
            assert!(ack.unwrap().already_resolved);
            assert_eq!(
                ap_params,
                json!({"session_id":"desk","execution_generation":12,"prompt_id":"ap_jobs","choice":"once","include":[1]})
            );

            send(&mut ws, event("clarify.request", json!({
                "prompt_id":"cl_1",
                "question":"输出哪种格式？",
                "choices":["JSON","YAML"]
            }))).await;
            let cl_ev = next(&mut rx, "clarify_requested").await;
            assert_eq!(cl_ev["promptId"], "cl_1");
            assert_eq!(cl_ev["question"], "输出哪种格式？");

            let (cl_res, cl_params) = tokio::join!(
                route.clarify(&f.app, "a-1", "cl_1", "JSON"),
                reply(&mut ws, "clarify.respond", json!({"prompt_id":"cl_1","status":"resolved"}))
            );
            cl_res.unwrap();
            assert_eq!(
                cl_params,
                json!({"session_id":"desk","execution_generation":12,"prompt_id":"cl_1","answer":"JSON"})
            );

            // 另一端已处理的待澄清请求通过 clarify.settled 主动收起
            send(&mut ws, event("clarify.request", json!({
                "prompt_id":"cl_ext",
                "question":"外部终端回答的问题"
            }))).await;
            assert_eq!(next(&mut rx, "clarify_requested").await["promptId"], "cl_ext");
            send(&mut ws, event("clarify.settled", json!({"prompt_id":"cl_ext","status":"answered"}))).await;
            assert_eq!(next(&mut rx, "clarify_resolved").await["status"], "answered");

            send(&mut ws, event("message.delta", json!({"delta":"草稿输出"}))).await;
            assert_eq!(next(&mut rx, "text_delta").await["delta"], "草稿输出");

            send(&mut ws, event("message.complete", json!({
                "status":"complete",
                "text":"转换后的最终文本",
                "response_transformed":true,
                "unsaved":true,
                "warning":"disk quota warning at /Users/test/private.db"
            }))).await;
        }
    );
    outcome.unwrap();

    assert_eq!(next(&mut rx, "text_replace").await["content"], "转换后的最终文本");
    let completed = next(&mut rx, "completed").await;
    assert_eq!(completed["unsaved"], json!(true));
    assert!(completed["warning"].is_string());
    assert!(!completed["warning"].as_str().unwrap().contains("/Users/test"), "warning 必须经过路径脱敏");
}

#[tokio::test]
async fn managed_session_rejects_implicit_history_skill_or_cwd_before_submit() {
    let f = Fixture::new().await;
    let (native, mut ws, _) = f.pair("coder").await;
    let mut snap = snapshot();
    snap["info"]["launch_request"] = json!({"safe_mode":true});

    let mut with_history = payload(None);
    with_history.conversation_history = vec![
        crate::hermes::ConversationTurn { role: "user".into(), content: "hi".into() },
        crate::hermes::ConversationTurn { role: "assistant".into(), content: "hello".into() },
    ];
    let mut with_skill = payload(Some("desk"));
    with_skill.skill_hint = Some("audit".into());
    let mut with_cwd = payload(Some("desk"));
    with_cwd.working_dir = Some("/tmp".into());

    for (method, draft) in [
        ("session.create", with_history),
        ("session.resume", with_skill),
        ("session.resume", with_cwd),
    ] {
        let (tx, mut rx) = channel();
        let (res, _) = tokio::join!(
            native.execute(draft, Default::default(), tx),
            reply(&mut ws, method, snap.clone())
        );
        let err = res.unwrap_err();
        assert_eq!(err.code.as_deref(), Some("managed_context_unsupported"));
        assert!(err.message.contains("托管会话") && err.message.contains("原草稿已保留"), "{}", err.message);
        assert!(rx.try_recv().is_err());
        silent(&mut ws).await;
    }
}

#[tokio::test]
async fn gateway_fork_supports_session_branch_mutate_and_unsupported_fallback() {
    let f = Fixture::new().await;
    let (native, mut ws, _) = f.pair("coder").await;
    let route = BackendTransport::Gateway(native);

    // 1. 支持 session.branch 时优先解析 stored_session_id
    let (forked, ()) = tokio::join!(route.fork("desk", Some("Branch A")), async {
        assert_eq!(
            reply(&mut ws, "session.resume", snapshot()).await,
            json!({"session_id":"desk","omit_messages":true})
        );
        let frame = read(&mut ws).await;
        assert_eq!(frame["method"], "session.branch");
        assert_eq!(frame["params"]["session_id"], "desk");
        assert_eq!(frame["params"]["name"], "Branch A");
        assert!(frame["params"]["idempotency_key"].as_str().is_some_and(|s| s.starts_with("dermes_fork_")));
        result(
            &mut ws,
            &frame,
            json!({"session_id":"live_child","stored_session_id":"stored_child_1"}),
        )
        .await;
    });
    assert_eq!(forked.unwrap().as_deref(), Some("stored_child_1"));

    // 2. 权威共享网关对 session.branch 返回 -32601 时无缝走 session.mutate(operation="branch")
    let mut auth_snap = snapshot();
    auth_snap["revision"] = json!(7);
    let (forked_auth, ()) = tokio::join!(route.fork("desk", Some("Branch B")), async {
        reply(&mut ws, "session.resume", auth_snap).await;
        let branch_req = read(&mut ws).await;
        assert_eq!(branch_req["method"], "session.branch");
        send(
            &mut ws,
            json!({"id":branch_req["id"],"jsonrpc":"2.0","error":{"code":-32601,"message":"Method not found"}}),
        )
        .await;
        let mutate_req = read(&mut ws).await;
        assert_eq!(mutate_req["method"], "session.mutate");
        assert_eq!(mutate_req["params"]["operation"], "branch");
        assert_eq!(mutate_req["params"]["expected_revision"], 7);
        assert_eq!(mutate_req["params"]["payload"], json!({"title":"Branch B"}));
        result(
            &mut ws,
            &mutate_req,
            json!({"branched_session_id":"auth_child_2","copied_messages":4}),
        )
        .await;
    });
    assert_eq!(forked_auth.unwrap().as_deref(), Some("auth_child_2"));

    // 3. 远端网关均返回 -32601 不支持时返回 Ok(None) 平滑回退本地补种
    let (unsupported, ()) = tokio::join!(route.fork("desk", None), async {
        reply(&mut ws, "session.resume", snapshot()).await;
        let branch_req = read(&mut ws).await;
        assert_eq!(branch_req["method"], "session.branch");
        send(
            &mut ws,
            json!({"id":branch_req["id"],"jsonrpc":"2.0","error":{"code":-32601,"message":"Method not found"}}),
        )
        .await;
        let mutate_req = read(&mut ws).await;
        assert_eq!(mutate_req["method"], "session.mutate");
        send(
            &mut ws,
            json!({"id":mutate_req["id"],"jsonrpc":"2.0","error":{"code":-32601,"message":"Method not found"}}),
        )
        .await;
    });
    assert_eq!(unsupported.unwrap(), None);
    silent(&mut ws).await;
}

#[tokio::test]
async fn skills_reload_skips_unbound_or_unloaded_session_without_false_warning() {
    use crate::skills::{tests::gateway_with_session, Change};
    let mut f = Fixture::new().await;
    let profile = f.profile.clone();
    let app = Arc::get_mut(&mut f.app).unwrap();
    app.config_loader = Arc::new(move || {
        Ok(AppConfig {
            active_profile: profile.id.clone(),
            profiles: vec![profile.clone()],
        })
    });
    let (_native, mut ws, _) = f.pair("coder").await;
    let home = f.home.join("profiles/coder");
    fs::write(home.join("profile.yaml"), "name: mock").unwrap();

    // 1. session_id 为 None（如 Stage-0 空首屏或跨分身管理技能）：不发 skills.reload，零黄条警告
    let change_empty: Change = serde_json::from_value(gateway_with_session(&f.app, None).await).unwrap();
    assert!(change_empty.warning_text().is_none());
    silent(&mut ws).await;

    // 2. session_id 非空但尚未加载进运行态会话（网关返回 not_found）：静默放行无假黄条警告
    let (val, ()) = tokio::join!(gateway_with_session(&f.app, Some("cold_hist")), async {
        let frame = read(&mut ws).await;
        assert_eq!(frame["method"], "skills.reload");
        assert_eq!(frame["params"], json!({"profile":"coder","session_id":"cold_hist"}));
        send(
            &mut ws,
            json!({
                "id": frame["id"],
                "jsonrpc": "2.0",
                "error": {"code": 4004, "message": "not_found", "data": {"reason": "not_found"}}
            }),
        )
        .await;
    });
    assert!(val["warning"].is_null(), "{val}");
}

#[tokio::test]
async fn gateway_cron_run_triggers_scoped_cli_and_rejects_foreign_job() {
    let f = Fixture::new().await;
    let (native, mut ws, _) = f.pair("coder").await;
    let route = BackendTransport::Gateway(native);
    let marker = f.home.join("profiles/coder/cron-triggered");
    script(
        &f.home.join("hermes"),
        r#"
[ "$*" = "-p coder cron run job_daily" ] || exit 1
printf '%s' "$*" > "$HERMES_HOME/profiles/coder/cron-triggered"
"#,
    );
    let jobs_reply = json!({
        "success": true,
        "scoped": "coder",
        "jobs": [{"id": "job_daily", "name": "Daily", "schedule": "0 9 * * *", "prompt": "check", "enabled": true}]
    });

    // 归属本分身的任务允许立即触发
    let (ok, params) = tokio::join!(
        route.control_job("job_daily", "run"),
        reply(&mut ws, "cron.manage", jobs_reply.clone())
    );
    ok.unwrap();
    assert_eq!(params["profile"], "coder");
    assert_eq!(fs::read_to_string(&marker).unwrap(), "-p coder cron run job_daily");

    // 不在当前分身任务表中的任务拒绝执行 CLI
    let (err, _) = tokio::join!(
        route.control_job("foreign_job", "run"),
        reply(&mut ws, "cron.manage", jobs_reply)
    );
    assert!(err.unwrap_err().contains("missing"));
}

#[tokio::test]
async fn paused_unknown_extracts_visible_summary_and_hides_model_only_rows() {
    let f = Fixture::new().await;
    let (native, _ws, _) = f.pair("coder").await;
    let pid = native.meta()["profile_id"].clone();

    let visible_snap = json!({
        "session_id": "desk",
        "pending": [{
            "status": "unknown",
            "admission_id": "adm_1",
            "execution_generation": 5,
            "text": "帮我检查部署脚本\n\n<context_ref>secret</context_ref>",
            "detached_hold": {"first_detected_at": 1700000000.5},
            "ref": {"profile_id": pid, "session_id": "desk"}
        }]
    });
    let paused = native.paused(&visible_snap).unwrap().unwrap();
    assert_eq!(paused.text.as_deref(), Some("帮我检查部署脚本"));
    assert_eq!(paused.detected_at_ms, Some(1_700_000_000_500));

    let hidden_snap = json!({
        "session_id": "desk",
        "pending": [{
            "status": "unknown",
            "admission_id": "adm_2",
            "execution_generation": 6,
            "text": "internal prompt",
            "display_kind": "hidden",
            "ref": {"profile_id": native.meta()["profile_id"], "session_id": "desk"}
        }]
    });
    let hidden_paused = native.paused(&hidden_snap).unwrap().unwrap();
    assert_eq!(hidden_paused.text, None);
}
