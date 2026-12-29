use super::*;
use crate::{
    config::{AppConfig, ProfileConfig},
    tunnel::TunnelManager,
};
use std::{
    fs,
    os::unix::fs::{symlink, PermissionsExt},
    sync::atomic::{AtomicU64, Ordering},
};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

struct Fixture(PathBuf);
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
fn script(path: &Path, body: &str) {
    fs::write(path, format!("#!/bin/sh\nset -eu\n{body}\n")).unwrap();
    fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
}

impl Fixture {
    fn new() -> Self {
        static SEQ: AtomicU64 = AtomicU64::new(0);
        let root = std::env::temp_dir().canonicalize().unwrap().join(format!(
            "dermes-skills-{}-{}",
            std::process::id(),
            SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&root).unwrap();
        for b in ["coder", "architect"] {
            fs::create_dir_all(root.join("profiles").join(b)).unwrap();
            fs::write(
                root.join("profiles").join(b).join("profile.yaml"),
                "name: mock",
            )
            .unwrap();
        }
        script(
            &root.join("hermes"),
            r#"
[ "$1" = -p ] && [ "$3" = skills ] || exit 1
target="$HERMES_HOME"
if [ "$2" != default ]; then target="$target/profiles/$2"; fi
echo "$*" >> "$target/calls"
case "$4" in
 install)
    [ "$#" = 6 ] && [ "$6" = --yes ] || exit 2
    if [ "$5" = owner/repo/blocked ]; then
      echo "scan rejected" ; echo "unsafe workflow" >&2
      echo "token=private-test" ; echo "mock-credential-value" ; exit 3
    fi ;;
 opt-out) [ "$#" = 4 ] && touch "$target/.no-bundled-skills" ;;
 opt-in) [ "$5" = --sync ] && rm "$target/.no-bundled-skills" ;;
 trust) printf 'skills:\n  trusted_project_dirs: ["%s"]\n' "$5" > "$target/config.yaml" ;;
 *) exit 1 ;;
esac"#,
        );
        Self(root)
    }
    fn home(&self) -> PathBuf {
        self.0.join("profiles/coder")
    }
    fn app(&self, base: &str, client: reqwest::Client) -> AppState {
        let profile:ProfileConfig=serde_json::from_value(json!({"id":"mock","name":"Mock","api_key":"mock-credential-value","base_url":base,"transport":"api"})).unwrap();
        let cfg = AppConfig {
            profiles: vec![profile],
            active_profile: "mock".into(),
        };
        let mut gateway = crate::native_gateway::GatewayRuntime::default();
        gateway.mock_cli = Some((self.0.join("hermes"), self.0.clone()));
        AppState {
            gateway,
            config: cfg.clone().into(),
            config_loader: Arc::new(move || Ok(cfg.clone())),
            http_client: client,
            tunnel: TunnelManager::with_ssh_program(self.0.join("ssh")).into(),
            active_streams: Default::default(),
            capabilities: Default::default(),
        }
    }
    async fn local(&self) -> Target {
        Target::bind(
            &self.app("http://127.0.0.1:0", crate::new_http_client()),
            scope(),
        )
        .await
        .unwrap()
    }
}
fn scope() -> Scope {
    Scope {
        profile_id: "mock".into(),
        bot_id: "coder".into(),
        session_id: None,
        transport: "api".into(),
        working_dir: None,
    }
}
fn input() -> Save {
    Save{category:"vehicle".into(),name:"sample".into(),content:format!("---\nname: sample\ndescription: '{}'\nmetadata:\n  hermes:\n    category: vehicle\n    tags: [demo]\n---\nbody","测".repeat(61)),relative_path:None,original:None}
}

#[test]
fn ac_s02_install_targets_and_explicit_consent() {
    assert_eq!(
        cli::identifier("hermes://skill/install?identifier=official%2Fsecurity%2F1password")
            .unwrap(),
        "official/security/1password"
    );
    for id in [
        "-rf",
        "-rf/a/b",
        "clawhub/foo/bar",
        "hermes://skill/install?identifier=ClawHub%2Fa%2Fb",
        "a/b/c;echo",
        "a/b/../c",
        "https://example.com/SKILL.md?key=foo",
        "/a/b",
        "hermes://skill/install?identifier=a%252Fb%252Fc",
    ] {
        assert!(cli::identifier(id).is_err(), "{id}");
    }
    assert!(confirm(false).is_err());
    assert!(cli::identifier("https://example.com/SKILL.md").is_ok());
}

#[tokio::test]
async fn ac_s03_links_parents_traversal_and_delete_fail_closed() {
    let f = Fixture::new();
    let home = f.home();
    let root = home.join("skills");
    let outside = f.0.join("outside");
    fs::create_dir(&outside).unwrap();
    let secret = outside.join("SKILL.md");
    fs::write(&secret, "unchanged").unwrap();
    fs::create_dir(&root).unwrap();
    symlink(&outside, root.join("vehicle")).unwrap();
    let target = f.local().await;
    for path in [
        "../../outside/SKILL.md",
        "vehicle/SKILL.md",
        "/outside/SKILL.md",
        "x/./SKILL.md",
        "vehicle/../x/SKILL.md",
        "vehicle/.hub/SKILL.md",
    ] {
        assert!(files::resolve_safe_skill_md(&home, path).is_err());
        assert!(target.remove(path, "sample", "bad").await.is_err());
    }
    assert!(files::save(&home, &target.settings().unwrap(), &input()).is_err());
    fs::remove_file(root.join("vehicle")).unwrap();
    fs::remove_dir(&root).unwrap();
    symlink(&outside, &root).unwrap();
    assert!(files::save(&home, &target.settings().unwrap(), &input()).is_err());
    assert!(target.install("owner/repo/a").await.is_err());
    symlink(&secret, home.join("config.yaml")).unwrap();
    assert!(target.settings().is_err());
    symlink(&secret, home.join(files::MARKER)).unwrap();
    assert!(target.opt_out(true).await.is_err());
    symlink(&outside, f.0.join("profiles/alias")).unwrap();
    assert!(files::profile(&f.0, "alias").is_err());
    assert_eq!(fs::read_to_string(secret).unwrap(), "unchanged");
    assert_eq!(fs::read_dir(outside).unwrap().count(), 1);
}

#[tokio::test]
async fn ac_s05_s06_save_edit_delete_manifest_and_bot_isolation() {
    let f = Fixture::new();
    let target = f.local().await;
    let home = f.home();
    let cfg = target.settings().unwrap();
    let mut data = input();
    let original = data.content.clone();
    for bad in [
        "---\nname: sample\ndescription: bad",
        "---\nname: ../bad\ndescription: yes\n---",
        "---\nname: sample\n---",
    ] {
        data.content = bad.into();
        assert!(files::save(&home, &cfg, &data).is_err());
    }
    data.content = original.clone();
    files::save(&home, &cfg, &data).unwrap();
    assert!(files::save(&home, &cfg, &data).is_err());
    let row = files::scan(&home, &cfg).unwrap().pop().unwrap();
    assert_eq!(row.name, "sample");
    assert_eq!(row.category, "vehicle");
    assert_eq!(row.description.chars().count(), 61);
    assert_eq!(row.source_kind, "custom");
    assert_eq!(row.tags, ["demo"]);
    let rel = row.relative_path.unwrap();
    data.relative_path = Some(rel.clone());
    data.original = Some(original);
    data.content.push_str(" edited");
    files::save(&home, &cfg, &data).unwrap();
    assert!(files::save(&home, &cfg, &data).is_err());
    let file = files::resolve_safe_skill_md(&home, &rel).unwrap();
    assert_eq!(files::read(&file).unwrap().unwrap(), data.content);
    assert!(target
        .remove(&rel, "sample", &row.revision.unwrap())
        .await
        .is_err());
    assert!(!fs::read_dir(file.parent().unwrap())
        .unwrap()
        .flatten()
        .any(|e| e
            .file_name()
            .to_string_lossy()
            .starts_with(".dermes-partial")));
    target.opt_out(true).await.unwrap();
    assert!(home.join(files::MARKER).is_file());
    target.opt_out(false).await.unwrap();
    assert!(!home.join(files::MARKER).exists());
    for dir in [&f.0, &f.0.join("profiles/architect")] {
        for p in ["skills", files::MARKER, "config.yaml", "calls"] {
            assert!(!dir.join(p).exists());
        }
    }
    let revision = files::scan(&home, &cfg)
        .unwrap()
        .pop()
        .unwrap()
        .revision
        .unwrap();
    let manifest = home.join("skills/.bundled_manifest");
    fs::write(&manifest, "sample:abcdef\n").unwrap();
    assert_eq!(files::scan(&home, &cfg).unwrap()[0].source_kind, "bundled");
    assert!(target.remove(&rel, "sample", &revision).await.is_err());
    fs::remove_file(manifest).unwrap();
    let marker = home.join(".dermes-created/sample");
    let original = fs::read(&marker).unwrap();
    fs::remove_file(&marker).unwrap();
    fs::write(file.parent().unwrap().join(".dermes-created"), &rel).unwrap();
    assert!(target.remove(&rel, "sample", &revision).await.is_err());
    fs::write(&marker, original).unwrap();
    let dir = file.parent().unwrap();
    let backup = home.join("held");
    fs::rename(dir, &backup).unwrap();
    fs::create_dir(dir).unwrap();
    fs::copy(backup.join("SKILL.md"), &file).unwrap();
    assert_eq!(files::scan(&home, &cfg).unwrap()[0].source_kind, "unknown");
    fs::remove_dir_all(dir).unwrap();
    fs::rename(&backup, dir).unwrap();
    target.remove(&rel, "sample", &revision).await.unwrap();
    assert!(!file.exists());
}

#[tokio::test]
async fn ac_s04_config_roundtrip_platform_and_failure_protection() {
    let f = Fixture::new();
    let home = f.home();
    let path = home.join("config.yaml");
    let t = f.local().await;
    let raw="# header\r\nmodel:\r\n  default: a # keep\r\nskills:\r\n  disabled:\r\n  - a # old\r\n  platform_disabled:\r\n    tui: [sample]\r\n    api_server: [other]\r\nrest: \"literal\"\r\n";
    fs::write(&path, raw).unwrap();
    files::save(&home, &t.settings().unwrap(), &input()).unwrap();
    t.toggle("sample", false).await.unwrap();
    let changed = fs::read_to_string(&path).unwrap();
    for keep in [
        "# header\r\nmodel:\r\n  default: a # keep\r\n",
        "# old",
        "platform_disabled:\r\n    tui: [sample]",
        "rest: \"literal\"",
    ] {
        assert!(changed.contains(keep));
    }
    assert!(!files::scan(&home, &t.settings().unwrap()).unwrap()[0].enabled);
    t.toggle("sample", true).await.unwrap();
    assert!(files::scan(&home, &t.settings().unwrap()).unwrap()[0].enabled);
    assert!(!files::scan(&home, &Settings::load(&home, "tui").unwrap()).unwrap()[0].enabled);
    assert!(t.toggle("hermes-agent", false).await.is_err());
    assert!(t.settings().unwrap().toggle(&home, "other", true).is_err());
    for bad in [
        "skills: {disabled: [a], extra: 3}\n",
        "skills: [bad",
        "skills:\n  disabled: &list [a]\ncopy: *list\n",
        "skills:\n  disabled: []\n  disabled: []\n",
    ] {
        fs::write(&path, bad).unwrap();
        assert!(t.toggle("sample", false).await.is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), bad);
    }
}

#[tokio::test]
async fn official_cli_no_force_scan_and_project_root_grant() {
    let f = Fixture::new();
    let mut target = f.local().await;
    let err = target.install("owner/repo/blocked").await.err().unwrap();
    assert!(err.contains("unsafe workflow") && err.contains("scan rejected"));
    assert!(!err.contains("private-test") && !err.contains("mock-credential-value"));
    target.install("owner/repo/demo").await.unwrap();
    let args = fs::read_to_string(f.home().join("calls")).unwrap();
    assert!(args.contains("-p coder skills install owner/repo/demo --yes"));
    assert!(!args.contains("--force"));
    let project = f.0.join("project");
    let root = project.to_str().unwrap();
    for s in [
        ".git",
        "sub",
        ".hermes/skills/first",
        ".agents/skills/second",
    ] {
        fs::create_dir_all(project.join(s)).unwrap();
    }
    for s in [".hermes/skills/first", ".agents/skills/second"] {
        fs::write(project.join(s).join("SKILL.md"), "not opened during probe").unwrap();
    }
    target.scope.working_dir = Some(format!("{root}/sub"));
    let probe = target.probe().unwrap();
    assert_eq!(probe.root, root);
    assert!(probe.needs_trust);
    assert_eq!(probe.skill_names.len(), 2);
    assert!(target.trust("/different").await.is_err());
    let path = f.home().join("config.yaml");
    assert!(!path.exists());
    fs::write(&path, "# preserve\nmodel: one\n").unwrap();
    target.trust(root).await.unwrap();
    assert!(!target.probe().unwrap().needs_trust);
    assert!(fs::read_to_string(path)
        .unwrap()
        .starts_with("# preserve\nmodel: one\n"));
    assert!(!f.0.join("config.yaml").exists());
    symlink(&f.home(), project.join(".agents/skills/escape")).unwrap();
    assert!(target.probe().is_err());
}

#[tokio::test]
async fn ac_s08_remote_http_is_scoped_and_read_only_even_if_ipc_is_forged() {
    let f = Fixture::new();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let mock = tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        let mut bytes = [0; 4096];
        let n = stream.read(&mut bytes).await.unwrap();
        assert!(String::from_utf8_lossy(&bytes[..n]).starts_with("GET /p/coder/v1/skills "));
        let body = r#"{"data":[{"name":"remote"},{"name":"off","enabled":false}]}"#;
        stream
            .write_all(
                format!(
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n{body}",
                    body.len()
                )
                .as_bytes(),
            )
            .await
            .unwrap();
    });
    let client = reqwest::Client::builder()
        .no_proxy()
        .resolve("mock.invalid", addr)
        .build()
        .unwrap();
    let app = f.app(&format!("http://mock.invalid:{}", addr.port()), client);
    let mut wrong = scope();
    wrong.profile_id = "stale".into();
    assert!(Target::bind(&app, wrong).await.is_err());
    let t = Target::bind(&app, scope()).await.unwrap();
    let ws = t.workspace().await.unwrap();
    mock.await.unwrap();
    assert_eq!(ws.skills.len(), 1);
    assert_eq!(ws.skills[0].name, "remote");
    assert!(
        !ws.can_edit_files && !ws.can_toggle && !ws.can_cli_install && !ws.can_reveal_in_finder
    );
    assert!(t.local().is_err());
    assert!(t.toggle("remote", false).await.is_err());
    assert!(t.install("owner/repo/skill").await.is_err());
    assert!(t.opt_out(true).await.is_err());
    assert!(t.probe().is_err());
    assert!(t.trust("/tmp").await.is_err());
    assert_eq!(fs::read_dir(f.home()).unwrap().count(), 1);
}

#[tokio::test]
async fn ssh_install_passes_only_data_to_fixed_helper() {
    let f = Fixture::new();
    script(
        &f.0.join("ssh"),
        &format!(
            r#"
export HERMES_HOME='{}'
export HOME="$HERMES_HOME"
export PATH="$HERMES_HOME:$PATH"
while [ "$1" != user@mock ]; do shift; done
[ "$#" = 2 ] && exec /bin/sh -c "$2"
"#,
            f.0.display()
        ),
    );
    let ssh = TunnelManager::with_ssh_program(f.0.join("ssh"))
        .gateway_ssh("ssh user@mock")
        .unwrap();
    cli::ssh(&ssh, "coder", json!({"install":"owner/repo/demo"}))
        .await
        .unwrap();
    assert_eq!(
        fs::read_to_string(f.home().join("calls")).unwrap(),
        "-p coder skills install owner/repo/demo --yes\n"
    );
    assert!(!f.0.join("calls").exists());
}

#[tokio::test]
async fn ssh_low_path_finds_user_cli_and_shebang_python() {
    let f = Fixture::new();
    let bin = f.0.join(".local/bin");
    fs::create_dir_all(&bin).unwrap();
    fs::rename(f.0.join("hermes"), bin.join("hermes")).unwrap();
    script(&f.0.join("ssh"), &format!(r#"
export HERMES_HOME='{}'
export HOME="$HERMES_HOME"
export PATH=/usr/bin:/bin
while [ "$1" != user@mock ]; do shift; done
[ "$#" = 2 ] && exec /bin/sh -c "$2"
"#, f.0.display()));
    let ssh = TunnelManager::with_ssh_program(f.0.join("ssh"))
        .gateway_ssh("ssh user@mock").unwrap();
    cli::ssh(&ssh, "coder", json!({"install":"owner/repo/demo"})).await.unwrap();
    assert!(f.home().join("calls").exists());

    let interpreter = f.0.join("custom/python");
    fs::create_dir_all(interpreter.parent().unwrap()).unwrap();
    script(&interpreter, &format!(r#"
printf '%s' "$1" > '{}/chosen-python'
printf '{{"items":[],"disabled":[],"platform":[]}}'
"#, f.0.display()));
    fs::write(bin.join("hermes"), format!("#!{}\n", interpreter.display())).unwrap();
    let result = cli::ssh(&ssh, "coder", json!({})).await.unwrap();
    assert_eq!(result["items"], json!([]));
    assert_eq!(fs::read_to_string(f.0.join("chosen-python")).unwrap(), "-I");
}

#[tokio::test]
async fn ssh_system_python_shebang_uses_user_site_fallback() {
    let f = Fixture::new();
    let bin = f.0.join(".local/bin");
    fs::create_dir_all(&bin).unwrap();
    fs::write(bin.join("hermes"), "#!/usr/bin/python3\n").unwrap();
    script(&f.0.join("python3"), &format!(r#"
printf '%s' "$1" > '{}/python-mode'
printf '{{"items":[],"disabled":[],"platform":[]}}'
"#, f.0.display()));
    script(&f.0.join("ssh"), &format!(r#"
export HERMES_HOME='{}'
export HOME="$HERMES_HOME"
export PATH="$HERMES_HOME:/usr/bin:/bin"
while [ "$1" != user@mock ]; do shift; done
[ "$#" = 2 ] && exec /bin/sh -c "$2"
"#, f.0.display()));
    let ssh = TunnelManager::with_ssh_program(f.0.join("ssh"))
        .gateway_ssh("ssh user@mock").unwrap();
    let result = cli::ssh(&ssh, "coder", json!({})).await.unwrap();
    assert_eq!(result["items"], json!([]));
    assert_eq!(fs::read_to_string(f.0.join("python-mode")).unwrap(), "-E");
}

// Called by the shared WebSocket fixture, with a mock CLI and mock node loader.
pub(crate) async fn gateway(app: &AppState, action: &str) -> Value {
    let target = Target::bind(
        app,
        Scope {
            profile_id: "local".into(),
            transport: "gateway".into(),
            session_id: Some("desk".into()),
            ..scope()
        },
    )
    .await
    .unwrap();
    let change = match action {
        "list" => return serde_json::to_value(target.workspace().await.unwrap()).unwrap(),
        "save" => {
            files::save(
                &target.local().unwrap().home,
                &target.settings().unwrap(),
                &input(),
            )
            .unwrap();
            target.changed().await
        }
        "install" => target.install("owner/repo/demo").await.unwrap(),
        "disable" => target.toggle("sample", false).await.unwrap(),
        "enable" => target.toggle("sample", true).await.unwrap(),
        _ => panic!(),
    };
    serde_json::to_value(change).unwrap()
}

pub(crate) async fn gateway_with_session(app: &AppState, session_id: Option<&str>) -> Value {
    let target = Target::bind(
        app,
        Scope {
            profile_id: "local".into(),
            transport: "gateway".into(),
            session_id: session_id.map(str::to_owned),
            ..scope()
        },
    )
    .await
    .unwrap();
    serde_json::to_value(target.changed().await).unwrap()
}

#[tokio::test]
async fn configured_shared_subtree_and_ghost_profile_are_protected() {
    let f = Fixture::new();
    let home = f.home();
    let target = f.local().await;
    fs::create_dir(f.0.join("profiles/missing")).unwrap();
    assert!(files::profile(&f.0, "missing").is_err());
    files::save(&home, &target.settings().unwrap(), &input()).unwrap();
    let rel = "vehicle/sample/SKILL.md";
    let original = fs::read(home.join("skills").join(rel)).unwrap();
    fs::write(
        home.join("config.yaml"),
        "skills:\n  external_dirs: [skills/vehicle]\n",
    )
    .unwrap();
    let settings = target.settings().unwrap();
    assert!(files::resolve_safe_skill_md(&home, rel).is_err());
    assert!(files::scan(&home, &settings).unwrap().is_empty());
    assert!(target.remove(rel, "sample", "").await.is_err());
    assert!(target.install("owner/repo/demo").await.is_err());
    assert_eq!(fs::read(home.join("skills").join(rel)).unwrap(), original);
}

#[tokio::test]
async fn hub_delete_requires_exact_install_path_and_no_nested_skill() {
    let f = Fixture::new();
    let home = f.home();
    let t = f.local().await;
    let cfg = t.settings().unwrap();
    let dir = home.join("skills/general/demo");
    fs::create_dir_all(&dir).unwrap();
    fs::write(
        dir.join("SKILL.md"),
        "---\nname: demo\ndescription: test\n---\n",
    )
    .unwrap();
    let hub = home.join("skills/.hub");
    fs::create_dir_all(&hub).unwrap();
    let write_lock = |path: &str| {
        fs::write(hub.join("lock.json"),json!({"installed":{"demo":{"source":"github","identifier":"owner/repo/demo","install_path":path}}}).to_string()).unwrap()
    };
    write_lock("../demo");
    assert_eq!(files::scan(&home, &cfg).unwrap()[0].source_kind, "unknown");
    write_lock("general/demo");
    let item = files::scan(&home, &cfg).unwrap().pop().unwrap();
    assert_eq!(item.source_kind, "hub");
    let rev = item.revision.unwrap();
    let rel = "general/demo/SKILL.md";
    assert!(files::deletion(&home, &cfg, rel, "demo", &rev).unwrap().1);
    fs::create_dir(dir.join("nested")).unwrap();
    fs::write(dir.join("nested/SKILL.md"), "another skill").unwrap();
    assert!(t.remove(rel, "demo", &rev).await.is_err());
    assert!(dir.join("nested/SKILL.md").is_file());
}
