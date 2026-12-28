use super::*;

fn idle(f: &Fixture) -> Value {
    let mut v = snapshot();
    v["authority_epoch"] = json!(4);
    v["info"]["profile_id"] = json!(f.home.join("profiles/coder"));
    v
}

fn breakdown(n: usize) -> Value {
    json!({"categories":[{"id":"system_prompt","tokens":9},{"id":"rules","tokens":1},
    {"id":"memory","tokens":3},{"id":"skills","tokens":2},{"id":"tool_definitions","tokens":4},
    {"id":"mcp","tokens":1},{"id":"subagent_definitions","tokens":1},{"id":"conversation","tokens":n}],
    "estimated_total":21+n,"context_used":19+n,"context_max":64000,"context_estimated":false,
    "context_source":"provider_usage","context_files":[{"path":"private"}]})
}

#[tokio::test]
async fn context_compress_refresh_and_concurrent_reads() {
    let f = Fixture::new().await;
    let (g, mut ws, _ticket) = f.pair("coder").await;
    let route = BackendTransport::Gateway(g);
    let ((), ()) = tokio::join!(
        async {
            let before = route.context("desk").await.unwrap().unwrap();
            assert_eq!(before.counts, [10, 3, 2, 900, 6]);
            let safe = serde_json::to_value(before).unwrap();
            assert_eq!(safe["used"], 919);
            assert_eq!(safe["measured"], true);
            assert!(!safe.to_string().contains("private"));
            route.compact("desk", "once", || true).await.unwrap();
            assert_eq!(route.context("desk").await.unwrap().unwrap().counts[3], 60);
            for batch in 0..8 {
                let ids: Vec<_> = (0..32).map(|i| format!("s{}", batch * 32 + i)).collect();
                let replies =
                    futures_util::future::join_all(ids.iter().map(|id| route.context(id))).await;
                for (i, r) in replies.into_iter().enumerate() {
                    assert_eq!(r.unwrap().unwrap().counts[3], (batch * 32 + i) as u64)
                }
            }
        },
        async {
            assert_eq!(
                reply(&mut ws, "session.context_breakdown", breakdown(900)).await,
                json!({"session_id":"desk"})
            );
            reply(&mut ws, "session.resume", idle(&f)).await;
            let params=reply(&mut ws,"session.mutate",json!({"operation":"compress","session_id":"desk","target_session_id":"tip","revision":5,"execution_generation":12})).await;
            assert_eq!(
                params,
                json!({"operation":"compress","payload":{},"expected_generation":11,"expected_revision":4,"session_id":"desk","request_id":"once"})
            );
            assert_eq!(
                reply(&mut ws, "session.context_breakdown", breakdown(60)).await,
                json!({"session_id":"desk"})
            );
            for _ in 0..8 {
                let mut reqs = Vec::new();
                for _ in 0..32 {
                    let req = read(&mut ws).await;
                    assert_eq!(req["method"], "session.context_breakdown");
                    reqs.push(req);
                }
                for req in reqs.iter().rev() {
                    let n = req["params"]["session_id"].as_str().unwrap()[1..]
                        .parse()
                        .unwrap();
                    result(&mut ws, req, breakdown(n)).await;
                }
            }
        }
    );
    silent(&mut ws).await;
}

#[tokio::test]
async fn context_only_advertised_read_no_replay() {
    let f = Fixture::new().await;
    let (g, mut ws, _ticket) = f.pair("coder").await;
    for (code, enabled) in [(403, false), (-32601, false), (-32601, true)] {
        let (r, ()) = tokio::join!(g.context("desk"), async {
            let req = read(&mut ws).await;
            assert_eq!(req["method"], "session.context_breakdown");
            send(
                &mut ws,
                json!({"jsonrpc":"2.0","id":req["id"],"error":{"code":code,"message":"denied"}}),
            )
            .await;
            if code == -32601 {
                let p=reply(&mut ws,"commands.catalog",json!({"canon":{"/context":"/context"},"commands":{"/context":{"slash_exec":enabled}}})).await;
                assert_eq!(p, json!({"session_id":"desk"}));
                if enabled {
                    let p=reply(&mut ws,"slash.exec",json!({"type":"exec","output":"■ System ~    2,000 tokens ~ 20.0%\n▨ 历史 ~       10 tokens ~  0.1%"})).await;
                    assert_eq!(p, json!({"session_id":"desk","command":"/context"}));
                }
            }
        });
        if code == 403 {
            assert!(r.is_err())
        } else if enabled {
            assert_eq!(r.unwrap().unwrap().counts, [2000, 0, 0, 10, 0])
        } else {
            assert!(r.unwrap().is_none())
        }
    }
    for key in ["running", "session_id", "queue_held", "open_requests"] {
        let mut snap = idle(&f);
        snap[key] = json!(true);
        let (r, _) = tokio::join!(
            g.compact("desk", "busy", || true),
            reply(&mut ws, "session.resume", snap)
        );
        assert!(r.is_err());
    }
    let (r, _) = tokio::join!(
        g.compact("desk", "switch", || false),
        reply(&mut ws, "session.resume", idle(&f))
    );
    assert!(r.is_err());
    for lost in [false, true] {
        let (r, ()) = tokio::join!(g.compact("desk", "stale", || true), async {
            reply(&mut ws, "session.resume", idle(&f)).await;
            let req = read(&mut ws).await;
            assert_eq!(req["method"], "session.mutate");
            if lost {
                ws.close(None).await.unwrap()
            } else {
                result(&mut ws,&req,json!({"session_id":"desk","target_session_id":"tip","operation":"compress","revision":5,"execution_generation":11})).await;
            }
        });
        assert!(r.is_err());
    }
}

#[tokio::test]
async fn model_pick_fences_and_verifies_the_provider_even_with_same_model_name() {
    let f = Fixture::new().await;
    let (g, mut ws, _ticket) = f.pair("coder").await;
    let mut picked = idle(&f);
    picked["revision"] = json!(5);
    picked["info"]["provider"] = json!("new");
    let receipt = json!({"session_id":"desk","operation":"model","model":"test",
                        "provider":"new","revision":5,"execution_generation":12});
    let ((), ()) = tokio::join!(async {
        let result = g.switch_model("desk","once",Some("test"),Some("new"),|| true).await.unwrap();
        assert_eq!(result, json!({"model":"test","provider":"new"}));
        assert!(g.switch_model("desk","same",Some("test"),Some("new"),|| true).await.is_ok());
        assert!(g.switch_model("desk","stale",Some("test"),Some("new"),|| true).await.is_err());
        assert!(g.switch_model("desk","reset",None,None,|| true).await.is_ok());
    }, async {
        reply(&mut ws, "session.resume", idle(&f)).await;
        let params = reply(&mut ws, "session.mutate", receipt.clone()).await;
        assert_eq!(params,json!({"session_id":"desk","request_id":"once","operation":"model",
            "payload":{"model":"test","provider":"new"},"expected_revision":4,"expected_generation":11}));
        reply(&mut ws, "session.resume", picked.clone()).await;
        reply(&mut ws, "session.resume", picked.clone()).await;
        reply(&mut ws, "session.resume", idle(&f)).await;
        reply(&mut ws, "session.mutate", receipt).await;
        reply(&mut ws, "session.resume", idle(&f)).await;
        reply(&mut ws, "session.resume", picked.clone()).await;
        let reset = reply(&mut ws, "session.mutate", json!({"status":"noop","model":"test"})).await;
        assert_eq!(reset["payload"], json!({"model":"reset"}));
        reply(&mut ws, "session.resume", picked).await;
    });
}

#[tokio::test]
async fn legacy_draft_switch_refused_before_submission_or_attachment_upload() {
    let f = Fixture::new().await;
    let (g, mut ws, _ticket) = f.pair("coder").await;
    let (tx, _rx) = channel();
    let mut p = payload(Some("desk"));
    p.images = vec![hermes_image()];
    p.model_override = Some("astra".into());
    p.provider_override = Some("codex".into());
    p.pin_session_model = true;
    let (outcome, ()) = tokio::join!(g.execute(p, Default::default(), tx), async {
        reply(&mut ws, "session.resume", idle(&f)).await;
        let req = reply(&mut ws, "session.mutate", json!({"status":"confirmation_required"})).await;
        assert_eq!(req["payload"], json!({"model":"astra","provider":"codex"}));
    });
    assert!(outcome.unwrap_err().message.contains("额外确认"));
    for field in ["running","queue_held"] {
        let mut busy = idle(&f);
        busy[field] = json!(true);
        assert!(g.select_model(busy,"desk","busy",Some("astra"),None,|| true).await.is_err());
    }
    assert!(g.select_model(idle(&f),"other","cross",Some("astra"),None,|| true).await.is_err());
    assert!(g.select_model(idle(&f),"desk","stale",Some("astra"),None,|| false).await.is_err());
}
