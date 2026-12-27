// Synthetic authority only. Never access an installed CLI or restore a real path.
use super::*;
use crate::native_gateway::rollback::Scope;
use crate::rollback::restore;
use tauri::ipc::Channel;

const HASH: &str = "abc123de456789abcdefabc123de456789abcdef";

async fn setup() -> (Fixture, NativeGatewayTransport, MockSocket, Value) {
    let mut f = Fixture::new().await;
    let profile = f.profile.clone();
    Arc::get_mut(&mut f.app).unwrap().config_loader = Arc::new(move || {
        Ok(AppConfig {
            active_profile: profile.id.clone(),
            profiles: vec![profile.clone()],
        })
    });
    let (native, ws, _) = f.pair("coder").await;
    let snapshot = json!({"session_id":"desk","authority_epoch":4,"revision":4,"execution_generation":11,
        "running":false,"pending":[],"prompts":[],"info":{"source":"desktop","profile_id":native.meta()["profile_id"],
        "cwd":f.home,"terminal_backend":"local"}});
    (f, native, ws, snapshot)
}

fn diff() -> Value {
    json!({"stat":"demo | 1 +\n 1 file changed", "diff":"diff --git a/demo b/demo\n--- a/demo\n+++ b/demo\n@@ -0,0 +1 @@\n+new"})
}

async fn answer(ws: &mut MockSocket, method: &str, data: Value) {
    let req = read(ws).await;
    assert_eq!(req["method"], method);
    let params = match method {
        "session.resume" => json!({"session_id":"desk","omit_messages":true}),
        "rollback.diff" | "rollback.restore" => json!({"session_id":"desk","hash":HASH}),
        _ => json!({"session_id":"desk"}),
    };
    assert_eq!(req["params"], params);
    result(ws, &req, data).await;
}

async fn listed(ws: &mut MockSocket) {
    answer(
        ws,
        "rollback.list",
        json!({"enabled":true,"checkpoints":[
        {"hash":HASH,"timestamp":"2026-12-20T10:00:00+08:00","message":"edit"}]}),
    )
    .await;
}

async fn preview(
    ws: &mut MockSocket,
    native: &NativeGatewayTransport,
    snap: &Value,
) -> (Scope, u64) {
    let (listing, ()) = tokio::join!(
        native.checkpoints("desk", Some(Channel::new(|_| Ok(())))),
        async {
            answer(ws, "session.resume", snap.clone()).await;
            listed(ws).await;
        }
    );
    let scope = listing.unwrap().scope.unwrap();
    assert!(native
        .restore_checkpoint(scope.clone(), HASH.into(), 1, || true)
        .await
        .is_err());
    let (preview, ()) = tokio::join!(
        native.checkpoint_diff(scope.clone(), Some(HASH.into())),
        async {
            answer(ws, "session.resume", snap.clone()).await;
            listed(ws).await;
            answer(ws, "rollback.diff", diff()).await;
        }
    );
    (scope, preview.unwrap().permit.unwrap())
}

async fn verify(ws: &mut MockSocket, snap: &Value) {
    answer(ws, "session.resume", snap.clone()).await;
    listed(ws).await;
    answer(ws, "rollback.diff", diff()).await;
    answer(ws, "session.resume", snap.clone()).await;
}

async fn silent(ws: &mut MockSocket) {
    assert!(timeout(Duration::from_millis(35), ws.next()).await.is_err());
}

#[tokio::test]
async fn rollback_scoped_safe_once_excludes_live_turns_and_concurrent_writers() {
    let (f, native, mut ws, snap) = setup().await;
    let (scope, permit) = preview(&mut ws, &native, &snap).await;
    let go = || restore(&f.app, "local", "coder", scope.clone(), HASH.into(), permit);
    let stream = f.app.gateway.turns.read().await;
    assert!(go().await.is_err());
    drop(stream);
    let (out, ()) = tokio::join!(go(), async {
        verify(&mut ws, &snap).await;
        assert!(f.app.gateway.turns.try_read().is_err());
        assert!(go().await.is_err());
        answer(
            &mut ws,
            "rollback.restore",
            json!({"success":true,"restored_to":"abc123de",
            "directory":f.home,"reason":"edit","restored_files":["demo"],"skipped_user_edits":[],
            "skipped_oversize":[],"history_removed":2}),
        )
        .await;
    });
    let result = serde_json::to_value(out.unwrap()).unwrap();
    assert_eq!(result["status"], "success");
    assert_eq!(result["historyRemoved"], 2);
    assert!(go().await.is_err());
    silent(&mut ws).await;
    assert_eq!(f.calls(), "-p coder gateway attach --json\n");
}

#[tokio::test]
async fn rollback_total_revokes_permit_and_cannot_retarget_other_node_bot_or_session() {
    let (f, native, mut ws, snap) = setup().await;
    let (scope, permit) = preview(&mut ws, &native, &snap).await;
    let mut forged = scope.clone();
    forged.session_id = "other".into();
    assert!(native
        .restore_checkpoint(forged, HASH.into(), permit, || true)
        .await
        .is_err());
    assert!(
        restore(&f.app, "other", "coder", scope.clone(), HASH.into(), permit)
            .await
            .is_err()
    );
    let (other, mut second, _) = f.pair("default").await;
    assert!(other
        .restore_checkpoint(scope.clone(), HASH.into(), permit, || true)
        .await
        .is_err());
    silent(&mut second).await;
    let (total, ()) = tokio::join!(native.checkpoint_diff(scope.clone(), None), async {
        answer(&mut ws, "session.resume", snap.clone()).await;
        answer(
            &mut ws,
            "rollback.session_diff",
            json!({"enabled":true,"success":true,"stat":"","diff":"","empty":true,"diff_lines":0}),
        )
        .await;
    });
    assert!(total.unwrap().permit.is_none());
    assert!(native
        .restore_checkpoint(scope, HASH.into(), permit, || true)
        .await
        .is_err());
    silent(&mut ws).await;
    let mut api = f.profile.clone();
    api.transport = Some("api".into());
    assert!(TransportRouter(&f.app)
        .checkpoint_gateway(&api, "coder")
        .await
        .is_err());
}

#[tokio::test]
async fn rollback_rechecks_scope_idle_membership_and_preview() {
    let (_f, native, mut ws, snap) = setup().await;
    for (pointer, val) in [
        ("/session_id", json!("alias")),
        ("/revision", json!(5)),
        ("/authority_epoch", json!(9)),
        ("/execution_generation", json!(12)),
        ("/running", json!(true)),
        ("/pending", json!([{"status":"unknown"}])),
        ("/prompts", json!([{}])),
        ("/info/profile_id", json!("another")),
        ("/info/terminal_backend", json!("docker")),
        ("/info/cwd", json!("/tmp/other")),
        ("/info/cwd", json!("/")),
        ("/info/source", Value::Null),
    ] {
        let (scope, permit) = preview(&mut ws, &native, &snap).await;
        let mut changed = snap.clone();
        *changed.pointer_mut(pointer).unwrap() = val;
        let (got, ()) = tokio::join!(
            native.restore_checkpoint(scope, HASH.into(), permit, || true),
            answer(&mut ws, "session.resume", changed)
        );
        assert!(got.is_err(), "{pointer}");
    }
    for mode in ["pruned", "disabled", "changed", "profile", "busy"] {
        let (scope, permit) = preview(&mut ws, &native, &snap).await;
        let (got, ()) = tokio::join!(
            native.restore_checkpoint(scope, HASH.into(), permit, || mode != "profile"),
            async {
                answer(&mut ws, "session.resume", snap.clone()).await;
                if matches!(mode, "pruned" | "disabled") {
                    answer(
                        &mut ws,
                        "rollback.list",
                        json!({"enabled":mode!="disabled","checkpoints":[]}),
                    )
                    .await;
                    return;
                }
                listed(&mut ws).await;
                let mut patch = diff();
                if mode == "changed" {
                    patch["diff"] = json!("different");
                }
                answer(&mut ws, "rollback.diff", patch).await;
                if mode != "changed" {
                    let mut last = snap.clone();
                    last["running"] = json!(mode == "busy");
                    answer(&mut ws, "session.resume", last).await;
                }
            }
        );
        assert!(got.is_err(), "{mode}");
    }
    silent(&mut ws).await;
}

#[tokio::test]
async fn rollback_disconnect_after_write_is_unknown_never_replayed() {
    let (f, native, mut ws, snap) = setup().await;
    let (scope, permit) = preview(&mut ws, &native, &snap).await;
    let (got, ()) = tokio::join!(
        restore(&f.app, "local", "coder", scope.clone(), HASH.into(), permit),
        async {
            verify(&mut ws, &snap).await;
            let req = read(&mut ws).await;
            assert_eq!(req["method"], "rollback.restore");
            ws.close(None).await.unwrap();
        }
    );
    assert_eq!(
        serde_json::to_value(got.unwrap()).unwrap()["status"],
        "unknown"
    );
    assert_eq!(f.calls(), "-p coder gateway attach --json\n");
    let (fresh, mut socket, _) = f.pair("coder").await;
    assert!(fresh
        .restore_checkpoint(scope, HASH.into(), permit, || true)
        .await
        .is_err());
    silent(&mut socket).await;
}

#[tokio::test]
async fn rollback_dismissal_is_local_and_permission_denial_is_not_retried() {
    let (f, native, mut ws, snap) = setup().await;
    let (old, first) = preview(&mut ws, &native, &snap).await;
    TransportRouter(&f.app)
        .dismiss_review("local", "coder", &old)
        .await;
    assert!(native
        .restore_checkpoint(old.clone(), HASH.into(), first, || true)
        .await
        .is_err());
    silent(&mut ws).await;
    let (scope, permit) = preview(&mut ws, &native, &snap).await;
    TransportRouter(&f.app)
        .dismiss_review("local", "coder", &old)
        .await;
    let (got, ()) =
        tokio::join!(
            restore(&f.app, "local", "coder", scope, HASH.into(), permit),
            async {
                verify(&mut ws, &snap).await;
                let req = read(&mut ws).await;
                assert_eq!(req["method"], "rollback.restore");
                send(&mut ws, json!({"jsonrpc":"2.0","id":req["id"],"error":{
                "code":4001,"message":"private diagnostic","data":{"reason":"permission_denied"}
            }})).await;
            }
        );
    let result = serde_json::to_value(got.unwrap()).unwrap();
    assert_eq!(result["status"], "failed");
    assert!(!result.to_string().contains("private diagnostic"));
    silent(&mut ws).await;
    assert_eq!(f.calls(), "-p coder gateway attach --json\n");
}
