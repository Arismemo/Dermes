use super::*;
use crate::native_gateway::subagents::Target;

fn child(i: usize) -> Value {
    json!({"subagent_id":format!("#{i}"),"delegation_id":"batch","task_index":i-1,
        "goal":"重复目标","status":"running","tool_count":0,"accepting_steer":true})
}

fn target() -> Value {
    json!({"profileId":"local","botId":"coder","sessionId":"desk","subagentId":"#2","requestId":"req_test","runId":"a-1"})
}

fn second() -> Target {
    serde_json::from_value(target()).unwrap()
}

async fn setup() -> (
    Fixture,
    MockSocket,
    mpsc::UnboundedReceiver<Value>,
    tokio::task::JoinHandle<Result<(), crate::ApiFailure>>,
) {
    let mut f = Fixture::new().await;
    let profile = f.profile.clone();
    Arc::get_mut(&mut f.app).unwrap().config_loader = Arc::new(move || {
        Ok(AppConfig {
            active_profile: profile.id.clone(),
            profiles: vec![profile.clone()],
        })
    });
    let (native, mut ws, _) = f.pair("coder").await;
    let (tx, rx) = channel();
    let task = tokio::spawn(crate::send_turn(
        f.app.clone(),
        "local".into(),
        payload(Some("desk")),
        tx,
        Some("gateway".into()),
    ));
    reply(&mut ws, "session.resume", snapshot()).await;
    let submit = read(&mut ws).await;
    assert_eq!(submit["method"], "prompt.submit");
    // Subscription starts before admission. Foreign and background frames cannot lend control.
    for key in ["admission_id", "session_id", "execution_generation"] {
        let mut wrong = event("subagent.start", child(7));
        wrong["params"][key] = if key == "execution_generation" {
            json!(11)
        } else {
            json!("other")
        };
        send(&mut ws, wrong).await;
    }
    send(&mut ws,json!({"jsonrpc":"2.0","method":"event","params":{"session_id":"desk","type":"subagent.start","payload":child(6)}})).await;
    send(&mut ws, event("message.start", json!({}))).await;
    result(
        &mut ws,
        &submit,
        receipt(&native.meta()["profile_id"], "started"),
    )
    .await;
    let mut rx = rx;
    next(&mut rx, "started").await;
    next(&mut rx, "queue_state").await;
    silent(&mut ws).await;
    (f, ws, rx, task)
}

async fn list(ws: &mut MockSocket, rows: Value) {
    assert_eq!(
        reply(
            ws,
            "subagent.list",
            json!({"subagents":rows,"outcomes":[],"delegations":[]})
        )
        .await,
        json!({"session_id":"desk"})
    );
}

async fn update(rx: &mut mpsc::UnboundedReceiver<Value>) -> Value {
    next(rx, "subagent_updated").await["subagent"].clone()
}

async fn one(ws: &mut MockSocket, rx: &mut mpsc::UnboundedReceiver<Value>) {
    send(ws, event("subagent.start", child(2))).await;
    assert_eq!(update(rx).await["verified"], false);
    list(ws, json!([child(2)])).await;
    assert_eq!(update(rx).await["verified"], true);
}

#[tokio::test]
async fn three_children_only_second_controlled_sibling_and_parent_finish() {
    let (f, mut ws, mut rx, task) = setup().await;
    let mut states = HashMap::new();
    for i in 1..=3 {
        let mut start = child(i);
        start.as_object_mut().unwrap().remove("status");
        send(&mut ws, event("subagent.start", start)).await;
        let row = update(&mut rx).await;
        assert_eq!(row["subagentId"], format!("#{i}"));
        states.insert(i, row);
    }
    let req = read(&mut ws).await;
    assert_eq!(req["method"], "subagent.list");
    assert_eq!(req["params"], json!({"session_id":"desk"}));
    for (n, tool) in [(1, "terminal"), (2, "read_file")] {
        send(&mut ws,event("subagent.tool",json!({"subagent_id":"#2","tool_name":tool,"tool_count":n,"text":"private preview"}))).await;
        let row = update(&mut rx).await;
        assert_eq!(row["activeTool"], tool);
        assert!(!row.to_string().contains("private"));
    }
    send(&mut ws,event("subagent.complete",json!({"subagent_id":"#1","status":"completed","duration_seconds":1.2,"summary":"已核对","output_tail":[{"preview":"private trace"}]}))).await;
    let row = update(&mut rx).await;
    assert_eq!(row["durationMs"], 1200);
    assert!(!row.to_string().contains("private"));
    states.insert(1, row);
    send(&mut ws, event("subagent.start", child(1))).await;
    let mut old = child(2);
    old["last_tool"] = json!("old");
    let mut foreign = child(9);
    foreign["delegation_id"] = json!("older");
    result(&mut ws,&req,json!({"subagents":[child(1),old,child(3),foreign],"outcomes":[{"delegation_id":"older","task_index":1,"status":"failed"}]})).await;
    for i in 2..=3 {
        let row = update(&mut rx).await;
        assert_eq!(row["subagentId"], format!("#{i}"));
        assert_eq!(row["verified"], true);
        states.insert(i, row);
    }
    assert_eq!(states[&2]["activeTool"], "read_file");
    assert_eq!(
        states.values().filter(|r| r["status"] == "running").count(),
        2
    );
    assert_eq!(states[&1]["status"], "completed");
    for (k, v) in [
        ("requestId", "other"),
        ("runId", "x"),
        ("profileId", "remote"),
        ("botId", "default"),
        ("sessionId", "other"),
        ("subagentId", "#1"),
        ("subagentId", "#9"),
        ("subagentId", ""),
        ("subagentId", "#7"),
    ] {
        let mut bad = target();
        bad[k] = json!(v);
        let invalid: Target = serde_json::from_value(bad).unwrap();
        assert!(invalid.control(&f.app, None).await.is_err());
        assert!(invalid.tail(&f.app).await.is_err());
    }
    silent(&mut ws).await;
    let target = second();
    let raw=(0..38).map(|n|format!("line {n}\n")).collect::<String>()+"12:30:00 think    | hidden\n12:30:01 user     | private context\nAuthorization: Bearer secret\n";
    let raw = "x".repeat(16_384 - raw.len()) + &raw;
    assert_eq!(raw.len(), 16_384);
    let (tail, params) = tokio::join!(
        target.tail(&f.app),
        reply(
            &mut ws,
            "subagent.tail",
            json!({"subagent_id":"#2","available":true,"text":raw,"truncated":true})
        )
    );
    let expected = json!({"session_id":"desk","subagent_id":"#2"});
    assert_eq!(params, expected);
    let tail = serde_json::to_value(tail.unwrap()).unwrap();
    assert_eq!(tail["text"].as_str().unwrap().lines().count(), 30);
    for key in ["private", "hidden", "secret", "line 10"] {
        assert!(!tail.to_string().contains(key));
    }
    let (ack, ()) = tokio::join!(target.control(&f.app, Some("仅检查")), async {
        list(&mut ws, json!([child(2), child(3)])).await;
        let p = reply(
            &mut ws,
            "subagent.steer",
            json!({"status":"queued","subagent_id":"#2","text":"仅检查"}),
        )
        .await;
        assert_eq!(
            p,
            json!({"session_id":"desk","subagent_id":"#2","text":"仅检查"})
        );
    });
    assert_eq!(ack.unwrap(), "queued");
    let (ack, ()) = tokio::join!(target.control(&f.app, None), async {
        list(&mut ws, json!([child(2), child(3)])).await;
        assert_eq!(
            reply(
                &mut ws,
                "subagent.interrupt",
                json!({"found":true,"subagent_id":"#2"})
            )
            .await,
            expected
        );
    });
    assert_eq!(ack.unwrap(), "requested");
    assert!(target.control(&f.app, None).await.is_err());
    assert!(crate::active_turn(&f.app, "req_test").await.is_ok());
    for (i, status) in [(2, "interrupted"), (3, "completed")] {
        send(
            &mut ws,
            event(
                "subagent.complete",
                json!({"subagent_id":format!("#{i}"),"status":status}),
            ),
        )
        .await;
        assert_eq!(update(&mut rx).await["status"], status);
    }
    send(
        &mut ws,
        event("message.complete", json!({"text":"汇总完成"})),
    )
    .await;
    assert_eq!(next(&mut rx, "text_delta").await["delta"], "汇总完成");
    next(&mut rx, "completed").await;
    task.await.unwrap().unwrap();
    assert!(target.control(&f.app, None).await.is_err());
    silent(&mut ws).await;
}

#[tokio::test]
async fn rechecks_roster_handles_rejections_unknown_and_missing_without_fallback() {
    let (f, mut ws, mut rx, task) = setup().await;
    one(&mut ws, &mut rx).await;
    let target = second();
    let mut closed = child(2);
    closed["accepting_steer"] = json!(false);
    let mut other = child(2);
    other["delegation_id"] = json!("different");
    for rows in [
        json!([]),
        json!([closed]),
        json!([other]),
        json!([child(2), child(2)]),
    ] {
        let (ack, ()) = tokio::join!(target.control(&f.app, Some("text")), list(&mut ws, rows));
        assert!(ack.is_err());
        silent(&mut ws).await;
    }
    for (response, expected) in [
        (
            json!({"status":"rejected","subagent_id":"#2"}),
            Some("rejected"),
        ),
        (
            json!({"status":"queued","subagent_id":"#2","text":"text","missed_steer":"text"}),
            Some("missed"),
        ),
        (
            json!({"status":"queued","subagent_id":"#1","text":"text"}),
            None,
        ),
        (
            json!({"status":"queued","subagent_id":"#2","text":"wrong"}),
            None,
        ),
    ] {
        let (ack, ()) = tokio::join!(target.control(&f.app, Some("text")), async {
            list(&mut ws, json!([child(2)])).await;
            reply(&mut ws, "subagent.steer", response).await;
        });
        assert_eq!(ack.ok(), expected);
    }
    let (ack, ()) = tokio::join!(target.control(&f.app, None), async {
        list(&mut ws, json!([child(2)])).await;
        reply(
            &mut ws,
            "subagent.interrupt",
            json!({"found":false,"subagent_id":"#2"}),
        )
        .await;
    });
    assert_eq!(ack.unwrap(), "not_found");
    send(&mut ws, event("message.complete", json!({}))).await;
    task.await.unwrap().unwrap();
    silent(&mut ws).await;
}

#[tokio::test]
async fn late_membership_after_child_finish_cannot_write() {
    let (f, mut ws, mut rx, task) = setup().await;
    one(&mut ws, &mut rx).await;
    let target = second();
    let (ack, ()) = tokio::join!(target.control(&f.app, None), async {
        let req = read(&mut ws).await;
        assert_eq!(req["method"], "subagent.list");
        send(
            &mut ws,
            event(
                "subagent.complete",
                json!({"subagent_id":"#2","status":"timeout"}),
            ),
        )
        .await;
        assert_eq!(update(&mut rx).await["status"], "timeout");
        result(&mut ws, &req, json!({"subagents":[child(2)]})).await;
    });
    assert!(ack.is_err());
    silent(&mut ws).await;
    send(&mut ws, event("message.complete", json!({}))).await;
    task.await.unwrap().unwrap();
}

#[tokio::test]
async fn disconnected_child_write_is_unknown_and_never_replayed() {
    let (f, mut ws, mut rx, task) = setup().await;
    one(&mut ws, &mut rx).await;
    let target = second();
    let (ack, ()) = tokio::join!(target.control(&f.app, Some("only once")), async {
        list(&mut ws, json!([child(2)])).await;
        let req = read(&mut ws).await;
        assert_eq!(req["method"], "subagent.steer");
        drop(ws);
    });
    assert!(ack.unwrap_err().contains("结果不明"));
    assert!(task.await.unwrap().is_err());
    assert!(target.tail(&f.app).await.is_err());
    assert_eq!(f.calls().lines().count(), 1);
}

#[tokio::test]
async fn list_only_and_legacy_rows_are_read_only_then_merge_without_duplication() {
    let (f, mut ws, mut rx, task) = setup().await;
    let start = json!({"name":"delegate_task","args":{"goal":"检查","context":"hidden prompt"},"tool_id":"call"});
    send(&mut ws, event("tool.start", start)).await;
    let args = next(&mut rx, "tool_call_started").await;
    assert!(args["arguments"].as_str().unwrap().contains("检查"));
    assert!(!args.to_string().contains("hidden"));
    send(&mut ws,event("subagent.spawn_requested",json!({"id":"#2","agent_id":"#2","goal":"检查","delegation_id":"batch","task_index":1,"status":"queued"}))).await;
    let queued = update(&mut rx).await;
    assert_eq!(queued["status"], "queued");
    assert!(queued["subagentId"].is_null());
    list(&mut ws, json!([child(2), child(3)])).await;
    let row = update(&mut rx).await;
    assert_eq!(row["key"], queued["key"]);
    assert_eq!(row["verified"], false);
    assert!(row["subagentId"].is_null());
    let sibling = update(&mut rx).await;
    assert_eq!(sibling["subagentId"], "#3");
    assert_eq!(sibling["verified"], false);
    assert!(second().control(&f.app, None).await.is_err());
    silent(&mut ws).await;
    // A tool may precede subagent.start. Counts cannot go backwards.
    let mut tool = child(2);
    tool["tool_name"] = json!("read_file");
    tool["tool_count"] = json!(3);
    send(&mut ws, event("subagent.tool", tool.clone())).await;
    let row = update(&mut rx).await;
    assert_eq!(row["key"], queued["key"]);
    assert_eq!(row["subagentId"], "#2");
    send(&mut ws, event("subagent.tool", tool)).await;
    list(&mut ws, json!([child(2), child(3)])).await;
    let verified = update(&mut rx).await;
    assert_eq!(verified["verified"], true);
    assert_eq!(verified["activeTool"], "read_file");
    send(
        &mut ws,
        event(
            "subagent.thinking",
            json!({"subagent_id":"#2","text":"hidden reasoning"}),
        ),
    )
    .await;
    let thinking = update(&mut rx).await;
    assert!(thinking["activeTool"].is_null());
    assert!(!thinking.to_string().contains("hidden"));
    let result_body = json!({"delegation_id":"batch","results":[{"task_index":1,"status":"completed","summary":"完成","missed_steer":"hidden steer","tool_trace":["hidden trace"]}]});
    send(
        &mut ws,
        event(
            "tool.complete",
            json!({"name":"delegate_task","tool_id":"call","result":result_body.to_string()}),
        ),
    )
    .await;
    let terminal = update(&mut rx).await;
    assert_eq!(terminal["missedSteer"], true);
    assert_eq!(terminal["status"], "completed");
    let done = next(&mut rx, "tool_call_finished").await;
    assert!(done["output"].as_str().unwrap().contains("完成"));
    assert!(!done.to_string().contains("hidden"));
    let list = read(&mut ws).await;
    assert_eq!(list["method"], "subagent.list");
    result(&mut ws,&list,json!({"subagents":[],"outcomes":[{"delegation_id":"batch","task_index":2,"status":"failed"}]})).await;
    assert_eq!(update(&mut rx).await["status"], "failed");
    send(&mut ws, event("message.complete", json!({}))).await;
    task.await.unwrap().unwrap();
    silent(&mut ws).await;
}

#[tokio::test]
async fn parent_end_while_tail_or_control_in_flight_disables_both() {
    let (f, mut ws, mut rx, task) = setup().await;
    one(&mut ws, &mut rx).await;
    let target = second();
    let (tail, write, ()) = tokio::join!(
        target.tail(&f.app),
        target.control(&f.app, None),
        async {
            let a = read(&mut ws).await;
            let b = read(&mut ws).await;
            send(&mut ws, event("message.complete", json!({}))).await;
            task.await.unwrap().unwrap();
            for request in [a, b] {
                match request["method"].as_str().unwrap(){
                "subagent.list"=>result(&mut ws,&request,json!({"subagents":[child(2)]})).await,
                "subagent.tail"=>result(&mut ws,&request,json!({"subagent_id":"#2","text":"late","available":true,"truncated":false})).await,
                _=>panic!("unexpected write")
            }
            }
        }
    );
    assert!(tail.is_err() && write.is_err());
    silent(&mut ws).await;
}
