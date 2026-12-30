use super::*;
use std::{
    fs,
    io::{Read, Write},
    net::TcpListener,
    os::unix::fs::{symlink, PermissionsExt},
};
struct Sandbox(PathBuf);
impl Sandbox {
    fn new() -> Self {
        let dir = std::env::temp_dir().canonicalize().unwrap().join(format!(
            "dermes-pm-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let dir = dir.with_extension(format!("{:?}", std::thread::current().id()));
        fs::create_dir(&dir).unwrap();
        Self(dir)
    }
    fn load(&self) -> Store {
        Store::load(&self.0).unwrap()
    }
    fn put(&self, file: &str, body: &str) {
        fs::write(self.0.join(file), body).unwrap()
    }
    fn get(&self, file: &str) -> String {
        fs::read_to_string(self.0.join(file)).unwrap()
    }
}
impl Drop for Sandbox {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap()
    }
}
fn model(id: &str) -> ConfiguredModelEntry {
    ConfiguredModelEntry {
        id: id.into(),
        context_length: Some(8192),
        supports_reasoning: true,
    }
}
fn edit() -> Edit {
    Edit {
        action: "upsert_custom".into(),
        id: "ai-router".into(),
        name: "AI Router".into(),
        api_mode: "codex_responses".into(),
        base_url: "https://example.com/v1/responses".into(),
        models: vec![model("m1"), model("m2"), model("m3")],
        default_model: Some("m1".into()),
        ..Default::default()
    }
}
#[test]
fn dotenv_preserves_order_quotes_private_modes_and_rejects_links() {
    let d = Sandbox::new();
    d.put(".env","# other\r\n\r\nAPI_SERVER_KEY=other\nexport OPENAI_API_KEY=before\nOPENAI_API_KEY=dup\nB=2\n");
    let mut e = Edit {
        action: "set_builtin_key".into(),
        id: "openai".into(),
        api_key: "a b # ' \" \\ end".into(),
        ..Default::default()
    };
    d.load().change(&e).unwrap();
    let s = d.load();
    assert_eq!(s.env["OPENAI_API_KEY"], e.api_key);
    assert_eq!(
        fs::metadata(d.0.join(".env")).unwrap().permissions().mode() & 0o777,
        0o600
    );
    assert_eq!(s.list("default").builtins.len(), 11);
    assert!(!serde_json::to_string(&s.list("default"))
        .unwrap()
        .contains("a b #"));
    e.api_key.clear();
    d.load().change(&e).unwrap();
    assert_eq!(d.get(".env"), "# other\r\n\r\nAPI_SERVER_KEY=other\nB=2\n");
    for bad in ["\n", "\r", "\0"] {
        assert!(patch_env("", "GOOD", bad).is_err())
    }
    symlink(".env", d.0.join("config.yaml")).unwrap();
    assert!(Store::load(&d.0).is_err());
}
#[test]
fn legacy_upgrade_keeps_nested_metadata_and_migrates_plaintext() {
    let d = Sandbox::new();
    d.put("config.yaml","terminal: {nested: [a,b]}\ncustom_providers:\n- name: ai-router\n  base_url: https://example.com/v1\n  key_env: HERMES_CUSTOM_AI_ROUTER_API_KEY\n  api_key: old-value\n  extra_headers: {x: special}\n  capabilities: {openai_native_compaction: true}\n  request_timeout_seconds: 8\n  models: {m1: {max_output_tokens: 32}}\n");
    let mut e = edit();
    e.editing = true;
    e.set_default = true;
    d.load().change(&e).unwrap();
    let s = d.load();
    let r = &s.doc["providers"]["ai-router"];
    assert_eq!(s.env["HERMES_CUSTOM_AI_ROUTER_API_KEY"], "old-value");
    assert_eq!(s.doc["terminal"]["nested"][1], "b");
    assert_eq!(s.doc["model"]["api_mode"], "codex_responses");
    assert!(s.doc.get("custom_providers").is_none());
    assert_eq!(r["extra_headers"]["x"], "special");
    assert_eq!(r["models"]["m1"]["max_output_tokens"], 32);
    assert_eq!(r["capabilities"]["openai_native_compaction"], true);
    assert_eq!(r["request_timeout_seconds"], 8);
    assert!(!d.get("config.yaml").contains("old-value"));
    assert!(r.get("api_key").is_none());
    assert_eq!(r["models"].as_mapping().unwrap().len(), 3);
    assert_eq!(r["discover_models"], false);
    e.action = "delete_custom".into();
    d.load().change(&e).unwrap();
    assert!(d.load().list("default").custom_providers.is_empty());
}
#[test]
fn bot_files_and_catalog_are_isolated() {
    let root = Sandbox::new();
    let home = root.0.join("profiles/coder");
    fs::create_dir_all(&home).unwrap();
    fs::write(home.join("config.yaml"), "skills: {}").unwrap();
    let (_, path) = files::profile(&root.0, "coder").unwrap();
    let mut e = edit();
    e.api_key = "test-value".into();
    Store::load(&path).unwrap().change(&e).unwrap();
    assert!(!root.0.join(".env").exists());
    assert_eq!(
        root.get("profiles/coder/.env"),
        "PROVIDER_AI_ROUTER_API_KEY=test-value\n"
    );
    let s = Store::load(&home).unwrap();
    assert!(!serde_json::to_string(&s.list("coder"))
        .unwrap()
        .contains("test-value"));
    assert_eq!(
        s.doc["providers"]["ai-router"]["base_url"],
        "https://example.com/v1"
    );
    assert!(s.doc.get("model").is_none());
    assert!(files::profile(&root.0, "../").is_err());
    assert_eq!(s.list("coder").custom_providers[0].models.len(), 3);
}
#[test]
fn client_registry_preserves_unrelated_whitelist_and_toml() {
    let d = Sandbox::new();
    let path = d.0.join("config.toml");
    d.put("config.toml","active_profile='a'\n[[profiles]]\nid='a'\nname='A'\nbase_url='https://example.org'\napi_key=''\nadvanced=true\nreasoning_models=['keep*']\n");
    let load = || config::load_config_at(&path).unwrap().profiles.remove(0);
    sync_models(&path, &load(), &[], &[model("test")], true).unwrap();
    let p = load();
    assert_eq!(p.reasoning_models, ["keep*", "test"]);
    let mut cat = WorkspaceCatalog::default();
    merge_catalog(&mut cat, &p, "default");
    assert_eq!(
        cat.models[0].reasoning_efforts.as_ref().unwrap(),
        &["low", "medium", "high"]
    );
    sync_models(&path, &p, &p.custom_models, &[], true).unwrap();
    assert_eq!(load().reasoning_models, ["keep*"]);
    assert!(d.get("config.toml").contains("advanced = true"));
}
fn server(status: u16, body: String, header: &'static str) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let mut buf = [0; 4096];
        let n = stream.read(&mut buf).unwrap();
        let text = String::from_utf8_lossy(&buf[..n]).to_ascii_lowercase();
        assert!(text.starts_with("get /v1/models "));
        assert!(text.contains(header));
        if header.starts_with("x-api-key") {
            assert!(text.contains("anthropic-version: 2023-06-01"))
        }
        let _=write!(stream,"HTTP/1.1 {status} test\r\nContent-Length: {}\r\nLocation: http://127.0.0.1:2/\r\nConnection: close\r\n\r\n{body}",body.len());
    });
    url
}
#[tokio::test]
async fn probe_hydrates_saved_secret_and_rejects_redirects_bad_auth_and_limits() {
    let d = Sandbox::new();
    let mut e = edit();
    e.action = "probe".into();
    e.api_mode = "anthropic_messages".into();
    e.base_url=server(200,r#"{"data":[{"id":"z"},{"id":"a","max_model_len":8192,"reasoning":true},{"id":"z"},{"id":"private-test"}]}"#.into(),"x-api-key: private-test");
    d.put(".env", "OLD_KEY=private-test");
    d.put(
        "config.yaml",
        &format!(
            "providers:\n  ai-router: {{base_url: '{}', api_key: '${{OLD_KEY}}'}}",
            e.base_url
        ),
    );
    e.editing = true;
    let result = probe::run(&d.load(), &e).await.unwrap();
    assert_eq!(result.models.len(), 2);
    assert_eq!(result.models[0], model("a"));
    assert!(result.latency_ms < 8_000);
    e.base_url = "https://other.example".into();
    assert_eq!(probe::run(&d.load(), &e).await.unwrap_err(), "origin");
    e.api_mode = "chat_completions".into();
    for (status, key, expected) in [
        (401, "", "savedRejected"),
        (403, "new", "newRejected"),
        (302, "new", "redirect"),
        (200, "new", "tooLarge"),
    ] {
        e.api_key = key.into();
        e.base_url = server(
            status,
            "x".repeat(if status == 200 { 2097153 } else { 3 }),
            "authorization: bearer",
        );
        d.put(
            "config.yaml",
            &format!(
                "providers:\n  ai-router: {{base_url: '{}', key_env: OLD_KEY}}",
                e.base_url
            ),
        );
        assert_eq!(probe::run(&d.load(), &e).await.unwrap_err(), expected)
    }
    e.editing = false;
    e.api_key.clear();
    e.base_url = server(401, String::new(), "host:");
    assert_eq!(probe::run(&d.load(), &e).await.unwrap_err(), "missing");
    for bad in [
        "file:///etc",
        "https://user:pwd@x",
        "http://x?secret=1",
        "ftp://x",
    ] {
        assert!(probe::base(bad).is_err())
    }
}

#[test]
fn curated_catalog_filters_stale_gateway_models_without_touching_other_providers() {
    let d = Sandbox::new();
    d.put("config.toml","active_profile='a'\n[[profiles]]\nid='a'\nname='A'\nbase_url='https://example.org'\napi_key=''\nreasoning_models=['m1']\n");
    let p = config::load_config_at(&d.0.join("config.toml"))
        .unwrap()
        .profiles
        .remove(0);
    d.load().change(&edit()).unwrap();
    let mut catalog = crate::management::model_catalog(
        &serde_json::json!({"providers":[
            {"id":"ai-router","models": (0..120).map(|n|format!("m{n}")).collect::<Vec<_>>()},
            {"id":"other","models":["m99"]}
        ]}),
        &[],
    );
    merge_models(&mut catalog, &p, d.load().list("default").custom_providers);
    assert_eq!(catalog.models.len(), 4);
    assert_eq!(catalog.models[0].supports_reasoning, Some(true));
    assert_eq!(catalog.models[3].provider.as_deref(), Some("other"));
}

#[test]
fn new_slug_never_inherits_orphaned_credentials_or_clobbers_unrelated_yaml() {
    let d = Sandbox::new();
    let original = "# user settings\nterminal: { cwd: '/tmp' } # keep\nmodel: original\n";
    d.put("config.yaml", original);
    d.put(".env", "HERMES_CUSTOM_AI_ROUTER_API_KEY=unrelated\n");
    d.load().change(&edit()).unwrap();
    assert!(d.get("config.yaml").starts_with(original));
    assert!(!d.load().list("default").custom_providers[0].has_key);
    let mut e = edit();
    e.id = "ai_router".into();
    assert_eq!(d.load().change(&e), Err("conflict"));
    e.id = "openrouter".into();
    assert_eq!(d.load().change(&e), Err(INVALID));
    d.put("config.yaml", original);
    d.put(".env", "PROVIDER_AI_ROUTER_API_KEY=orphan\n");
    assert_eq!(d.load().change(&edit()), Err("conflict"));
    assert_eq!(d.get("config.yaml"), original);
}

#[test]
fn delete_custom_cleans_unshared_dedicated_key_and_preserves_shared_key() {
    let d = Sandbox::new();
    d.put(".env", "# header\nKEEP_OTHER=1\n");
    let mut e1 = edit();
    e1.id = "solo-gw".into();
    e1.name = "Solo".into();
    e1.api_key = "solo-secret".into();
    d.load().change(&e1).unwrap();
    assert!(d.get(".env").contains("PROVIDER_SOLO_GW_API_KEY=solo-secret\n"));

    let mut del_solo = Edit {
        action: "delete_custom".into(),
        id: "solo-gw".into(),
        editing: true,
        ..Default::default()
    };
    d.load().change(&del_solo).unwrap();
    assert_eq!(d.get(".env"), "# header\nKEEP_OTHER=1\n");
    assert!(d.load().list("default").custom_providers.is_empty());

    // Shared key_env across two custom providers must NOT be removed when deleting one of them.
    d.put(
        "config.yaml",
        "providers:\n  gw-a:\n    name: A\n    base_url: https://example.com/v1\n    key_env: PROVIDER_GW_A_API_KEY\n    models: {m1: {}}\n  gw-b:\n    name: B\n    base_url: https://example.com/v1\n    key_env: PROVIDER_GW_A_API_KEY\n    models: {m2: {}}\n",
    );
    d.put(".env", "PROVIDER_GW_A_API_KEY=shared-val\n");
    del_solo.id = "gw-a".into();
    d.load().change(&del_solo).unwrap();
    assert_eq!(d.get(".env"), "PROVIDER_GW_A_API_KEY=shared-val\n");
    del_solo.id = "gw-b".into();
    d.load().change(&del_solo).unwrap();
    // gw-b's dedicated key would be PROVIDER_GW_B_API_KEY, so PROVIDER_GW_A_API_KEY is treated as custom/shared and kept.
    assert_eq!(d.get(".env"), "PROVIDER_GW_A_API_KEY=shared-val\n");
}

#[test]
fn fake_ip_update_is_scoped_private_idempotent_and_preserves_other_settings() {
    use super::fake_ip::allow_in;
    let d = Sandbox::new();
    fs::create_dir_all(d.0.join("profiles/coder")).unwrap();
    let file = "profiles/coder/config.yaml";
    d.put(file, "# keep\nunknown: {list: [1, two]}\nsecurity:\n  other: false\n  fake_ip_ranges: [198.19.0.0/16]\n");
    let first = allow_in(&d.0, "coder").unwrap();
    assert!(first.changed && !first.already_configured);
    let stored = d.get(file);
    assert!(stored.starts_with("# keep\nunknown: {list: [1, two]}"));
    assert!(!stored.contains("allow_private_urls"));
    let parsed: Y = serde_yaml_ng::from_str(&stored).unwrap();
    assert_eq!(parsed["security"]["other"].as_bool(), Some(false));
    assert_eq!(parsed["security"]["fake_ip_ranges"][0].as_str(), Some("198.19.0.0/16"));
    assert_eq!(parsed["security"]["fake_ip_ranges"][1].as_str(), Some("198.18.0.0/16"));
    assert_eq!(fs::metadata(d.0.join(file)).unwrap().permissions().mode() & 0o777, 0o600);
    let again = allow_in(&d.0, "coder").unwrap();
    assert!(!again.changed && again.already_configured);
    assert_eq!(d.get(file), stored);
    assert!(!d.0.join("config.yaml").exists());
    d.put("config.yaml", "security: {fake_ip_ranges: 198.18.0.0/15}\n");
    assert!(!allow_in(&d.0, "default").unwrap().changed);
    d.put("config.yaml", "security: {allow_private_urls: false}\n");
    assert!(allow_in(&d.0, "default").unwrap().changed);
    assert!(d.get("config.yaml").contains("allow_private_urls: false"));
}

#[test]
fn fake_ip_update_rejects_invalid_paths_links_and_broken_yaml() {
    use super::fake_ip::allow_in;
    let d = Sandbox::new();
    for bot in ["..", "../default", "a/b", " default", ""] {
        assert!(allow_in(&d.0, bot).is_err());
    }
    for raw in ["bad: [", "security: true", "security: {fake_ip_ranges: 1}"] {
        d.put("config.yaml", raw);
        assert!(allow_in(&d.0, "default").is_err());
        assert_eq!(d.get("config.yaml"), raw);
    }
    fs::remove_file(d.0.join("config.yaml")).unwrap();
    d.put("other", "security: {}");
    symlink("other", d.0.join("config.yaml")).unwrap();
    assert!(allow_in(&d.0, "default").is_err());
    assert_eq!(d.get("other"), "security: {}");
}
