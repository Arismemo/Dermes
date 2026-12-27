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
        g.create_job("[bot:coder] test".into(), "every 5m".into(), "task".into())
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
            "remove", "failure",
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
                    json!({"success":true})
                }
            };
            result(&mut ws, &req, answer).await;
        }
    };
    tokio::join!(client, server);
}
