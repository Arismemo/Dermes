use super::*;

#[tokio::test]
async fn cron_is_scoped_includes_paused_and_never_falls_back_to_default() {
    let f = Fixture::new().await;
    let (g, mut ws, _) = f.pair("coder").await;
    let client = async {
        assert!(g.jobs().await.is_err());
        let jobs = g.jobs().await.unwrap();
        assert_eq!(jobs[0].prompt, "task");
        assert!(jobs[0].paused);
        g.create_job(
            "[bot:coder] test".into(),
            "every 5m".into(),
            "task".into(),
            Some("local"),
        )
        .await
        .unwrap();
        assert!(g.control_job("other", "delete").await.is_err());
        for action in ["resume", "pause", "delete"] {
            g.control_job("job", action).await.unwrap();
        }
        assert!(g.control_job("job", "run").await.is_err());
        assert!(g.jobs().await.is_err());
    };
    let server = async {
        for step in [
            "wrong", "list", "list", "add", "list", "list", "resume", "list", "pause", "list",
            "remove", "failure", "failure",
        ] {
            let req = read(&mut ws).await;
            assert_eq!(req["method"], "cron.manage");
            let p = &req["params"];
            assert_eq!(p["profile"], "coder");
            let answer = match step {
                "wrong" => json!({"success":true,"scoped":"default","jobs":[]}),
                "failure" => json!({"success":false,"error":"error"}),
                "list" => {
                    assert_eq!(p["action"], "list");
                    assert_eq!(p["include_disabled"], true);
                    json!({"success":true,"scoped":"coder","jobs":[{"job_id":"job","name":"test",
                        "prompt_preview":"task","enabled":false,"schedule":"every 5m"}]})
                }
                _ => {
                    assert_eq!(p["action"], step);
                    assert_eq!(
                        p["name"],
                        if step == "add" {
                            "[bot:coder] test"
                        } else {
                            "job"
                        }
                    );
                    match step {
                        "remove" => json!({"success":true,"removed_job":{"id":"job"}}),
                        "add" => {
                            assert_eq!(p["deliver"], "local");
                            json!({"success":true,"job":{"job_id":"new"}})
                        }
                        _ => json!({"success":true,"job":{"job_id":"job"}}),
                    }
                }
            };
            result(&mut ws, &req, answer).await;
        }
    };
    tokio::join!(client, server);
}

#[tokio::test]
async fn global_changes_are_scoped_coalesced_and_retired_with_the_socket() {
    let f = Fixture::new().await;
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    assert!(f
        .app
        .gateway
        .changes
        .set(Arc::new(move |event| {
            let _ = tx.send(event);
        }))
        .is_ok());
    let (g, _ws, _) = f.pair("coder").await;
    let event = |kind: &str, sid: &str| {
        json!({"method":"event","params":{
        "type":kind,"session_id":sid,"payload":{"secret":"private"}}})
    };
    g.connection.receive(event("sessions.changed", "desk"));
    for _ in 0..4 {
        g.connection.receive(event("cron.changed", ""));
    }
    let first = timeout(Duration::from_secs(2), rx.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(first["profileId"], "local");
    assert_eq!(first["botId"], "coder");
    assert_eq!(first["cron"], true);
    assert_eq!(first["sessions"], false);
    assert!(!first.to_string().contains("private"));
    let mut scoped = event("sessions.changed", "");
    scoped["params"]["payload"] = json!({"profiles":["coder"],"broadcast_id":"x:1"});
    g.connection.receive(scoped.clone());
    let second = timeout(Duration::from_secs(2), rx.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(second["sessions"], true);
    assert_eq!(second["cron"], false);
    assert_eq!(second["generation"], first["generation"]);
    g.connection.receive(scoped.clone());
    scoped["params"]["payload"] = json!({"profiles":["default"],"broadcast_id":"x:2"});
    g.connection.receive(scoped);
    sleep(Duration::from_millis(400)).await;
    assert!(rx.try_recv().is_err());
    g.connection.receive(event("cron.changed", ""));
    f.app.capabilities.lock().await.clear();
    sleep(Duration::from_millis(400)).await;
    assert!(rx.try_recv().is_err());
}

#[tokio::test]
async fn inbox_uses_bound_socket_and_projects_identifiers_only() {
    let f = Fixture::new().await;
    let (g, mut ws, _) = f.pair("coder").await;
    let server = async {
        let req = read(&mut ws).await;
        assert_eq!(req["method"], "inbox.list");
        assert_eq!(req["params"]["limit"], 200);
        result(
            &mut ws,
            &req,
            json!({"items":[{"session_id":"run","job_id":"daily",
            "preview":"private","job_name":"private","unread":true,"delivered_at":10}]}),
        )
        .await;
        let req = read(&mut ws).await;
        assert_eq!(req["method"], "inbox.read");
        assert_eq!(req["params"], json!({"session_id":"run","read":true}));
        result(&mut ws, &req, json!({"session_id":"other","unread":false})).await;
        let req = read(&mut ws).await;
        send(&mut ws, json!({"id":req["id"],"error":{"code":-32601}})).await;
    };
    let client = async {
        let rows = g.inbox().await.unwrap().unwrap();
        assert_eq!(rows[0]["sessionId"], "run");
        assert!(!rows[0].to_string().contains("private"));
        assert!(!g.read_inbox("run").await.unwrap());
        assert!(g.inbox().await.unwrap().is_none());
    };
    tokio::join!(server, client);
}

#[tokio::test]
async fn malformed_mutation_receipts_and_terminal_runs_are_not_accepted() {
    let f = Fixture::new().await;
    let (g, mut ws, _) = f.pair("coder").await;
    let server = async {
        for state in ["completed", "scheduled", "scheduled"] {
            let req = read(&mut ws).await;
            assert_eq!(req["params"]["action"], "list");
            result(
                &mut ws,
                &req,
                json!({"success":true,"scoped":"coder","jobs":[{"job_id":"j","state":state}]}),
            )
            .await;
            if state != "completed" {
                let req = read(&mut ws).await;
                result(
                    &mut ws,
                    &req,
                    json!({"success":true,"job":{"job_id":"other"},"removed_job":{"id":"other"}}),
                )
                .await;
            }
        }
    };
    let client = async {
        for action in ["run", "pause", "delete"] {
            assert!(g.control_job("j", action).await.is_err());
        }
    };
    tokio::join!(server, client);
}
