use super::*;
use crate::config::AppConfig;
use crate::keychain::testing::FakeVault;
use serde_json::json;

fn config() -> AppConfig {
    serde_json::from_value(json!({
        "active_profile": "work",
        "profiles": [{
            "id": "work", "name": "Work", "base_url": "http://127.0.0.1:8642",
            "api_key": "", "credential_store": "keychain",
            "keychain_bots": ["builder", "review"]
        }]
    })).unwrap()
}

const ENTRIES: [(&str, &str); 3] = [
    ("profile:work:api_key", "sample*root"),
    ("profile:work:bot:builder", "alpha_key"),
    ("profile:work:bot:review", "beta#key"),
];

#[test]
fn missing_credentials_stop_export_before_creating_a_filename() {
    let dir = std::env::temp_dir().join(format!("dermes-missing-{}", std::process::id()));
    fs::create_dir(&dir).unwrap();
    let body = r"alpha_key alpha\_key beta#key beta\#key sample*root sample\*root";
    for (missing, (account, secret)) in ENTRIES.into_iter().enumerate() {
        let vault = FakeVault::default();
        for (index, (name, value)) in ENTRIES.into_iter().enumerate() {
            if index != missing {
                vault.insert(name, value);
            }
        }
        let manager = vault.manager();
        let load = || Ok(manager.fill(config(), None));
        for warm in [false, true] {
            let cached = if warm { manager.fill(config(), None).profiles } else { vec![] };
            let error = save_redacted(
                &dir, "2026-12-28", secret.into(), body.into(), cached, &load, &manager,
            ).unwrap_err();
            assert_eq!(error, REDACTION_UNAVAILABLE);
            assert_eq!(fs::read_dir(&dir).unwrap().count(), 0);
        }
        // 补齐后由用户主动重读，此时文件名和正文都应可安全写入。
        vault.insert(account, secret);
        manager.retry("work");
        let receipt = save_redacted(
            &dir, "2026-12-28", "alpha_key".into(), body.into(), vec![], &load, &manager,
        ).unwrap();
        assert!(receipt.0.ends_with("redacted-2026-12-28.md"));
        assert_eq!(fs::read_to_string(&receipt.0).unwrap(), ["[redacted]"; 6].join(" "));
        fs::remove_file(receipt.0).unwrap();
    }
    fs::remove_dir(dir).unwrap();
}

#[test]
fn keyless_file_profile_still_exports_without_vault_access() {
    let vault = FakeVault::default();
    let mut cfg = config();
    cfg.profiles[0].credential_store = None;
    cfg.profiles[0].keychain_bots.clear();
    let safe = redact_with_profiles(
        "title".into(), "body".into(), vec![], &|| Ok(cfg.clone()), &vault.manager(),
    ).unwrap();
    assert_eq!(safe, ("title".to_owned(), "body".to_owned()));
    assert!(vault.take_calls().is_empty());
}

#[test]
fn failed_or_empty_reload_cannot_fall_back_to_a_warm_profile() {
    let vault = FakeVault::default();
    for (account, secret) in ENTRIES {
        vault.insert(account, secret);
    }
    let manager = vault.manager();
    let warm = manager.fill(config(), None).profiles;
    for fresh in [
        Err("synthetic config error".to_owned()),
        Ok(AppConfig { active_profile: String::new(), profiles: vec![] }),
    ] {
        for cached in [vec![], warm.clone()] {
            let err = redact_with_profiles(
                "alpha_key".into(), "sample*root".into(), cached, &|| fresh.clone(), &manager,
            ).unwrap_err();
            assert_eq!(err, REDACTION_UNAVAILABLE);
        }
    }
}
