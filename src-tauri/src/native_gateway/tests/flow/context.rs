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
