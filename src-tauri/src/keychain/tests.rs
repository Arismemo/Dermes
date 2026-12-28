use super::testing::{FakeVault, Fault};
use super::*;
use crate::config::{
    delete_profile_at, load_config_at, save_active_profile_at, upsert_profile_at, UpsertProfileInput,
};
use serde_json::{json, Value};
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

const SECRETS: [&str; 3] = ["node-secret-1", "coder-secret-2", "architect-secret-3"];
const HOME: &str = "http://127.0.0.1:8642";
const REMOTE: &str = "http://127.0.0.1:18642";

/// 一份临时的 config.toml，加一个假钥匙串
struct Case {
    dir: PathBuf,
    path: PathBuf,
    vault: FakeVault,
    keychain: KeychainManager,
}

impl Case {
    fn new(second_node: &str) -> Self {
        static SEQ: AtomicU64 = AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!(
            "dermes-keychain-{}-{}",
            std::process::id(),
            SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(&dir).unwrap();
        let vault = FakeVault::default();
        let case = Self { path: dir.join("config.toml"), dir, keychain: vault.manager(), vault };
        case.write(second_node);
        case
    }

    /// 明文节点，含两个分身密钥和一个本程序不认识的选项
    fn in_file() -> Self {
        Self::new(
            "api_key = \"node-secret-1\"\nfuture_option = 17\nssh_tunnel = \"ssh -N host\"\n\
             [profiles.bot_keys]\ncoder = \"coder-secret-2\"\narchitect = \"architect-secret-3\"\n",
        )
    }

    /// 同一个节点，密钥已经在钥匙串里
    fn in_keychain() -> Self {
        let case = Self::in_file();
        case.save(json!({"credentialStore": "keychain"})).unwrap();
        case.vault.take_calls();
        case
    }

    /// 没有分身的钥匙串节点，允许改地址
    fn plain_keychain() -> Self {
        let case = Self::new("api_key = \"\"\ncredential_store = \"keychain\"\n");
        case.vault.insert("profile:dev:api_key", SECRETS[0]);
        case
    }

    fn write(&self, second_node: &str) {
        fs::write(&self.path, format!(
            "active_profile = \"local\"\n[[profiles]]\nid = \"local\"\nname = \"Local\"\nbase_url = \"{HOME}\"\napi_key = \"local-key\"\n\
             [[profiles]]\nid = \"dev\"\nname = \"Dev\"\nbase_url = \"{REMOTE}\"\n{second_node}"
        )).unwrap();
    }

    fn input(&self, extra: Value) -> UpsertProfileInput {
        let mut input = json!({"isNew": false, "id": "dev", "name": "Dev", "baseUrl": REMOTE});
        input.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        serde_json::from_value(input).unwrap()
    }

    fn save(&self, extra: Value) -> Result<AppConfig, String> {
        upsert_profile_at(&self.path, self.input(extra), &self.keychain)
    }

    fn raw(&self) -> String {
        fs::read_to_string(&self.path).unwrap()
    }

    /// 文件里的样子，没有填充
    fn on_disk(&self) -> ProfileConfig {
        load_config_at(&self.path).unwrap().profiles.remove(1)
    }

    /// 换一个新进程来读：缓存是空的，且 dev 是当前节点
    fn after_restart(&self) -> ProfileConfig {
        let config = load_config_at(&self.path).unwrap();
        self.vault.manager().fill(config, Some("dev")).profiles.remove(1)
    }

    fn assert_no_secret(&self, text: &str) {
        for secret in SECRETS {
            assert!(!text.contains(secret), "泄露了密钥：{text}");
        }
    }

    /// 重启后仍能拿到全部密钥，且文件与钥匙串的状态对得上
    fn assert_complete(&self, context: &str) {
        self.vault.heal();
        let node = self.after_restart();
        assert_eq!(node.api_key, SECRETS[0], "{context}");
        assert_eq!(node.bot_keys.get("coder").map(String::as_str), Some(SECRETS[1]), "{context}");
        assert_eq!(node.bot_keys.get("architect").map(String::as_str), Some(SECRETS[2]), "{context}");
        assert!(node.credential_state.issue == CredentialIssue::None, "{context}");
        if self.on_disk().uses_keychain() {
            self.assert_no_secret(&self.raw());
        }
    }
}

impl Drop for Case {
    fn drop(&mut self) {
        let _ = fs::set_permissions(&self.dir, fs::Permissions::from_mode(0o700));
        let _ = fs::remove_dir_all(&self.dir);
    }
}

fn accounts() -> [String; 3] {
    [node_account("dev"), bot_account("dev", "architect"), bot_account("dev", "coder")]
}

#[test]
fn round_trip_moves_every_key_and_cleans_the_other_side() {
    let case = Case::in_file();
    case.save(json!({"credentialStore": "keychain"})).unwrap();

    let raw = case.raw();
    case.assert_no_secret(&raw);
    assert!(!raw.contains("[profiles.bot_keys]") && !raw.contains("bot_keys ="), "{raw}");
    assert!(raw.contains("future_option = 17") && raw.contains("ssh -N host"), "{raw}");
    let disk = case.on_disk();
    assert_eq!(disk.api_key, "");
    assert_eq!(disk.credential_store.as_deref(), Some("keychain"));
    assert_eq!(disk.keychain_bots, ["architect", "coder"]);
    assert_eq!(case.vault.entries().into_keys().collect::<Vec<_>>(), accounts());
    case.assert_complete("移入之后");

    case.save(json!({"credentialStore": "file"})).unwrap();
    assert!(case.vault.entries().is_empty());
    let disk = case.on_disk();
    assert_eq!(disk.api_key, SECRETS[0]);
    assert_eq!(disk.bot_keys.len(), 2);
    assert_eq!((disk.credential_store, disk.keychain_bots), (None, vec![]));
    assert!(case.raw().contains("future_option = 17"));
    assert_eq!(fs::metadata(&case.path).unwrap().permissions().mode() & 0o777, 0o600);
    case.assert_complete("移回之后");
}

/// 对成功流程里的每一次钥匙串调用，逐一注入每一种故障。
fn sweep(start: fn() -> Case, target: &str) {
    let probe = start();
    probe.save(json!({"credentialStore": target})).unwrap();
    let total = probe.vault.take_calls().len();
    assert!(total >= 6, "{total}");

    for at in 0..total {
        for fault in [Fault::Once, Fault::Forever, Fault::AfterEffect, Fault::Corrupt] {
            let case = start();
            let before = case.raw();
            case.vault.fail_at(at, fault);
            let result = case.save(json!({"credentialStore": target}));
            let context = format!("{target}，第 {at} 次调用，{fault:?}，{:?}", result.as_ref().err());
            case.vault.heal();
            if let Err(error) = &result {
                case.assert_no_secret(error);
                // 文件要么原样，要么已经是完整的新状态
                let moved = case.on_disk().uses_keychain() == (target == "keychain");
                assert!(moved || case.raw() == before, "{context}");
                assert!(!moved || error.starts_with("节点已保存"), "{context}");
            }
            assert!(fault == Fault::Corrupt || result.is_err(), "{context}");
            case.assert_complete(&context);

            // 故障消失后再保存一次就能完成，也不留下多余的条目
            case.save(json!({"credentialStore": target})).unwrap_or_else(|e| panic!("{context}：{e}"));
            case.assert_complete(&context);
            let expected = if target == "keychain" { accounts().to_vec() } else { vec![] };
            assert_eq!(case.vault.entries().into_keys().collect::<Vec<_>>(), expected, "{context}");
        }
    }
}

#[test]
fn moving_in_survives_a_failure_at_every_keychain_call() {
    sweep(Case::in_file, "keychain");
}

#[test]
fn moving_out_survives_a_failure_at_every_keychain_call() {
    sweep(Case::in_keychain, "file");
}

#[test]
fn unwritable_file_keeps_the_source_complete_in_both_directions() {
    for (start, target) in [(Case::in_file as fn() -> Case, "keychain"), (Case::in_keychain, "file")] {
        let case = start();
        let (before, entries) = (case.raw(), case.vault.entries());
        fs::set_permissions(&case.dir, fs::Permissions::from_mode(0o500)).unwrap();
        let error = case.save(json!({"credentialStore": target})).unwrap_err();
        fs::set_permissions(&case.dir, fs::Permissions::from_mode(0o700)).unwrap();
        case.assert_no_secret(&error);
        assert_eq!(case.raw(), before);
        assert_eq!(case.vault.entries(), entries);
        case.assert_complete(target);
    }
}

#[test]
fn file_edited_while_the_prompt_is_open_wins_and_nothing_is_lost() {
    for (start, target) in [(Case::in_file as fn() -> Case, "keychain"), (Case::in_keychain, "file")] {
        let case = start();
        let entries = case.vault.entries();
        let edited = format!("# edited\n{}", case.raw());
        let (path, content) = (case.path.clone(), edited.clone());
        case.vault.on_call(move || fs::write(&path, &content).unwrap());
        let error = case.save(json!({"credentialStore": target})).unwrap_err();
        assert!(error.contains("已变化"), "{error}");
        assert_eq!(case.raw(), edited);
        assert_eq!(case.vault.entries(), entries);
        case.assert_complete(target);
    }
}

#[test]
fn a_failed_key_change_puts_the_old_key_back() {
    let case = Case::in_keychain();
    let entries = case.vault.entries();
    fs::set_permissions(&case.dir, fs::Permissions::from_mode(0o500)).unwrap();
    for change in [json!({"apiKey": "rotated"}), json!({"clearApiKey": true})] {
        assert!(case.save(change).is_err());
        assert_eq!(case.vault.entries(), entries);
    }
    fs::set_permissions(&case.dir, fs::Permissions::from_mode(0o700)).unwrap();
    case.assert_complete("改密钥失败");
}

#[test]
fn an_old_key_that_cannot_be_restored_is_reported_and_not_used() {
    let case = Case::plain_keychain();
    // get、set 成功，回读失败，之后恢复也失败
    case.vault.fail_at(2, Fault::Forever);
    let error = case.save(json!({"apiKey": "rotated"})).unwrap_err();
    assert!(error.contains("请重新填写该节点的密钥"), "{error}");
    let config = case.keychain.fill(load_config_at(&case.path).unwrap(), Some("dev"));
    assert_eq!(config.profiles[1].api_key, "");
    assert!(config.profiles[1].credential_error().is_some());
}

#[test]
fn a_new_address_never_receives_a_key_kept_in_the_keychain() {
    let elsewhere = "https://other.invalid";
    let case = Case::plain_keychain();
    let before = case.raw();
    for change in [
        json!({"baseUrl": elsewhere}),
        json!({"baseUrl": elsewhere, "apiKey": SECRETS[0]}),
        json!({"sshTunnel": "ssh -N elsewhere"}),
        json!({"baseUrl": elsewhere, "credentialStore": "file"}),
    ] {
        let error = case.save(change).unwrap_err();
        assert!(error.contains("请清空密钥或提供新密钥"), "{error}");
        assert_eq!(case.raw(), before);
        assert_eq!(case.vault.entries()["profile:dev:api_key"], SECRETS[0]);
    }
    // 读不到旧密钥就没法核对，同样不放行
    case.vault.fail_at(0, Fault::Forever);
    assert!(case.save(json!({"baseUrl": elsewhere})).is_err());
    assert_eq!(case.raw(), before);
    case.vault.heal();
    case.save(json!({"baseUrl": elsewhere, "apiKey": "fresh"})).unwrap();
    assert_eq!(case.vault.entries()["profile:dev:api_key"], "fresh");
    assert!(!case.raw().contains("fresh"));

    // 分身密钥同理，就算本机钥匙串里没有它们
    let case = Case::in_keychain();
    let change = || json!({"baseUrl": elsewhere, "clearApiKey": true, "clearSshTunnel": true});
    assert!(case.save(change()).unwrap_err().contains("分身密钥"));
    let copied = Case::new("api_key = \"\"\ncredential_store = \"keychain\"\nkeychain_bots = [\"coder\"]\n");
    assert!(copied.save(change()).unwrap_err().contains("分身密钥"));
}

#[test]
fn editing_a_keychain_node_updates_the_keychain_only() {
    let case = Case::in_keychain();
    // 只改名字：不碰钥匙串
    case.save(json!({"name": "Renamed"})).unwrap();
    save_active_profile_at(&case.path, "dev").unwrap();
    save_active_profile_at(&case.path, "local").unwrap();
    assert!(case.vault.take_calls().is_empty());

    case.save(json!({"apiKey": "rotated"})).unwrap();
    assert_eq!(case.vault.entries()["profile:dev:api_key"], "rotated");
    assert!(!case.raw().contains("rotated"));
    assert_eq!(case.after_restart().api_key, "rotated");

    case.save(json!({"clearApiKey": true})).unwrap();
    assert_eq!(case.vault.entries().into_keys().collect::<Vec<_>>(), accounts()[1..]);
    assert!(case.on_disk().uses_keychain());
}

#[test]
fn deleting_a_node_deletes_its_entries_and_can_be_retried() {
    let case = Case::in_keychain();
    case.vault.insert("profile:dev2:api_key", "other-node");
    case.vault.fail_at(1, Fault::Forever);
    let error = delete_profile_at(&case.path, "dev", &case.keychain).unwrap_err();
    assert!(error.starts_with("节点已删除") && error.contains(KEYCHAIN_SERVICE), "{error}");
    assert_eq!(case.vault.entries().len(), 3);
    case.vault.heal();
    assert_eq!(delete_profile_at(&case.path, "dev", &case.keychain).unwrap().profiles.len(), 1);
    assert_eq!(case.vault.entries().into_keys().collect::<Vec<_>>(), ["profile:dev2:api_key"]);
    // 清理干净之后，再删就是普通的错误
    assert!(delete_profile_at(&case.path, "dev", &case.keychain).is_err());
}

#[test]
fn a_refused_prompt_is_remembered_until_the_user_retries() {
    let case = Case::in_keychain();
    let keychain = case.vault.manager();
    let load = || keychain.fill(load_config_at(&case.path).unwrap(), Some("dev")).profiles.remove(1);
    case.vault.fail_at(0, Fault::Forever);
    let first = load();
    for _ in 0..20 {
        assert!(load() == first);
    }
    // 一个条目被拒绝后，同一节点的分身条目也不再逐个弹窗
    assert_eq!(case.vault.take_calls(), ["get profile:dev:api_key"]);
    let public = serde_json::to_value(first.to_public()).unwrap();
    assert_eq!(public["keychain"]["status"], "denied");
    assert_eq!(public["hasApiKey"], true);
    assert!(first.credential_error().unwrap().contains("重新读取"));
    assert!(first.scoped_to_bot(Some("coder")).is_err());

    case.vault.heal();
    assert!(load() == first);
    assert!(case.vault.take_calls().is_empty());
    // "重新读取"就是保存一次
    upsert_profile_at(&case.path, case.input(json!({})), &keychain).unwrap();
    let node = load();
    assert_eq!(node.api_key, SECRETS[0]);
    assert_eq!(node.to_public().keychain.unwrap().status, "ready");
    assert_eq!(case.vault.take_calls().len(), 3);
}

#[test]
fn only_the_active_node_is_read_and_reads_happen_once() {
    let case = Case::in_keychain();
    let keychain = case.vault.manager();
    let load = || keychain.fill(load_config_at(&case.path).unwrap(), None);
    let idle = load().profiles.remove(1);
    assert!(case.vault.take_calls().is_empty());
    assert_eq!(idle.to_public().keychain.unwrap().status, "unread");
    assert!(idle.credential_error().is_some());

    save_active_profile_at(&case.path, "dev").unwrap();
    let active = load().profiles.remove(1);
    assert_eq!(case.vault.take_calls().len(), 3);
    assert_eq!(active.scoped_to_bot(Some("coder")).unwrap().api_key, SECRETS[1]);
    assert_eq!(active.redact(&SECRETS.join(" ")), "[redacted] [redacted] [redacted]");
    // 切走以后仍是同一份内容，连接缓存不会因此失效
    save_active_profile_at(&case.path, "local").unwrap();
    assert!(load().profiles.remove(1) == active);
    assert!(case.vault.take_calls().is_empty());
}

#[test]
fn bot_preview_redacts_the_original_node_without_changing_auth_or_serialization() {
    for case in [Case::in_file(), Case::in_keychain()] {
        let node = case.after_restart();
        let coder = node.scoped_to_bot(Some("coder")).unwrap();
        let architect = coder.scoped_to_bot(Some("architect")).unwrap();
        assert_eq!(node.api_key, SECRETS[0]);
        assert_eq!(coder.api_key, SECRETS[1]);
        assert_eq!(architect.api_key, SECRETS[2]);
        for scoped in [&coder, &architect] {
            assert_eq!(
                crate::delegation::tool_preview(scoped, &SECRETS.join(" ")),
                "[redacted] [redacted] [redacted]"
            );
            assert!(!serde_json::to_string(scoped).unwrap().contains(SECRETS[0]));
            case.assert_no_secret(&serde_json::to_string(&scoped.to_public()).unwrap());
            case.assert_no_secret(&format!("{scoped:?}"));
        }
    }
}

#[test]
fn a_key_typed_into_the_file_is_used_and_moved_in_on_the_next_save() {
    let case = Case::in_keychain();
    let raw = case.raw().replacen("api_key = \"\"", "api_key = \"typed\"", 1);
    fs::write(&case.path, raw + "\n[profiles.bot_keys]\ncoder = \"typed-coder\"\nnewbie = \"typed-new\"\n").unwrap();
    let node = case.after_restart();
    assert_eq!(node.api_key, "typed");
    assert_eq!(node.bot_keys["coder"], "typed-coder");
    assert_eq!(node.bot_keys["architect"], SECRETS[2]);
    assert!(node.to_public().keychain.unwrap().plaintext_in_file);
    // 读取不改文件
    assert!(case.raw().contains("typed-new"));

    case.save(json!({})).unwrap();
    assert!(!case.raw().contains("typed"));
    assert_eq!(case.on_disk().keychain_bots, ["architect", "coder", "newbie"]);
    let entries = case.vault.entries();
    assert_eq!(entries["profile:dev:api_key"], "typed");
    assert_eq!(entries["profile:dev:bot:newbie"], "typed-new");
    assert!(!case.after_restart().credential_state.plaintext);
}

#[test]
fn a_file_copied_to_another_mac_loads_and_accepts_new_keys() {
    let source = Case::in_keychain();
    let other = Case::new("");
    fs::write(&other.path, source.raw()).unwrap();
    let node = other.after_restart();
    let public = serde_json::to_value(node.to_public()).unwrap();
    assert_eq!(public["keychain"], json!({"status": "missing", "missingBots": ["architect", "coder"], "plaintextInFile": false}));
    assert_eq!(public["hasApiKey"], false);
    // 不拿节点密钥顶替分身自己的密钥
    assert!(node.scoped_to_bot(Some("coder")).unwrap_err().contains("@coder"));

    other.save(json!({"apiKey": "second-mac"})).unwrap();
    let node = other.after_restart();
    assert_eq!(node.api_key, "second-mac");
    // 分身密钥还缺着时不许迁回，否则名单会从共用的文件里消失
    let before = other.raw();
    assert!(other.save(json!({"credentialStore": "file"})).unwrap_err().contains("@architect"));
    assert_eq!(other.raw(), before);
}

#[test]
fn leftover_entries_of_the_same_id_are_neither_reused_nor_deleted() {
    for is_new in [true, false] {
        let case = Case::new("api_key = \"\"\n");
        let id = if is_new { "fresh" } else { "dev" };
        let account = node_account(id);
        case.vault.insert(&account, "from-an-older-node");
        let change = |key: &str| json!({"isNew": is_new, "id": id, "credentialStore": "keychain", "apiKey": key});
        let before = case.raw();
        assert!(case.save(change("")).unwrap_err().contains("旧密钥"));
        assert_eq!(case.raw(), before);
        assert_eq!(case.vault.entries()[&account], "from-an-older-node");
        case.save(change("mine")).unwrap();
        assert_eq!(case.vault.entries()[&account], "mine");
        assert!(!case.raw().contains("mine"));
    }
}

#[test]
fn unknown_store_values_are_rejected_clearly() {
    let case = Case::new("api_key = \"node-secret-1\"\ncredential_store = \"1password\"\n");
    let error = load_config_at(&case.path).unwrap_err();
    assert!(error.contains("dev") && error.contains("credential_store"), "{error}");
    case.assert_no_secret(&error);
    case.write("api_key = \"node-secret-1\"\ncredential_store = \"file\"\n");
    assert!(case.save(json!({"credentialStore": "iCloud"})).is_err());
    // 写明 file 与不写一样
    case.save(json!({"name": "Renamed"})).unwrap();
    assert_eq!(case.after_restart().api_key, SECRETS[0]);
    assert!(case.vault.take_calls().is_empty());
}

#[test]
fn systems_without_a_keychain_refuse_the_mode_and_keep_the_file() {
    let case = Case::in_file();
    let system = KeychainManager::system();
    let before = case.raw();
    let input = case.input(json!({"credentialStore": "keychain"}));
    let error = upsert_profile_at(&case.path, input, &system).unwrap_err();
    assert!(error.contains("只有 macOS"), "{error}");
    assert_eq!(case.raw(), before);
}

#[test]
fn a_linked_config_is_cleaned_where_it_really_lives() {
    let case = Case::in_file();
    let real = case.dir.join("dotfiles.toml");
    fs::rename(&case.path, &real).unwrap();
    std::os::unix::fs::symlink("dotfiles.toml", &case.path).unwrap();
    case.save(json!({"credentialStore": "keychain"})).unwrap();
    assert!(case.path.is_symlink());
    case.assert_no_secret(&fs::read_to_string(&real).unwrap());
    case.assert_complete("符号链接");
}

#[test]
fn filled_keys_stay_out_of_debug_and_ipc() {
    let case = Case::in_keychain();
    let node = case.after_restart();
    assert_eq!(node.api_key, SECRETS[0]);
    let public = node.to_public();
    let state = &node.credential_state.issue;
    assert!(*state == CredentialIssue::None);
    case.assert_no_secret(&format!("{node:?} {public:?}"));
    case.assert_no_secret(&serde_json::to_string(&public).unwrap());
}

/// 真实运行用的是多线程运行时，读取时要让出线程
#[tokio::test(flavor = "multi_thread")]
async fn concurrent_loads_ask_for_each_entry_once() {
    let case = Case::in_keychain();
    let keychain = std::sync::Arc::new(case.vault.manager());
    let tasks: Vec<_> = (0..16).map(|_| {
        let (keychain, path) = (keychain.clone(), case.path.clone());
        tokio::spawn(async move { keychain.fill(load_config_at(&path).unwrap(), Some("dev")).profiles.remove(1) })
    }).collect();
    for task in tasks {
        assert_eq!(task.await.unwrap().api_key, SECRETS[0]);
    }
    assert_eq!(case.vault.take_calls().len(), 3);
}
