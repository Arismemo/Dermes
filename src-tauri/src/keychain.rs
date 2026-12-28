//! 把节点密钥存进 macOS 登录钥匙串（可选，默认不用）。
//!
//! 只有 `credential_store = "keychain"` 的节点会走到这里，其余节点从启动到对话都不碰钥匙串。
//! 发布包是临时签名的，每次升级后系统都可能重新询问授权，所以：
//! - 读到的结果按条目缓存到退出，拒绝授权也算结果，不会反复弹窗；
//! - 只读当前节点的条目，别的节点等到真正需要时再读。
use crate::config::{AppConfig, CredentialIssue, ProfileConfig};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::{Mutex, MutexGuard};

pub const KEYCHAIN_SERVICE: &str = "xyz.dermes.desktop";

/// 错误文字会显示在界面上，实现不能把密钥写进去。
pub trait CredentialVault: Send + Sync {
    fn get(&self, account: &str) -> Result<Option<String>, String>;
    fn set(&self, account: &str, secret: &str) -> Result<(), String>;
    /// 条目本来就不存在也算成功
    fn delete(&self, account: &str) -> Result<(), String>;
}

/// 直接调用 Security.framework。不经过 `security` 命令，密钥不会出现在进程参数里。
#[cfg(all(target_os = "macos", not(test)))]
struct SystemVault;

#[cfg(all(target_os = "macos", not(test)))]
mod system {
    use super::{CredentialVault, SystemVault, KEYCHAIN_SERVICE};
    use security_framework::{base::Error, passwords};

    const NOT_FOUND: i32 = -25300;

    fn describe(action: &str, error: Error) -> String {
        match error.code() {
            // errSecUserCanceled、errSecAuthFailed、errSecInteractionNotAllowed
            -128 | -25293 | -25308 => format!("{action} macOS 钥匙串失败：访问被拒绝或取消"),
            code => format!("{action} macOS 钥匙串失败（错误码 {code}）"),
        }
    }

    impl CredentialVault for SystemVault {
        fn get(&self, account: &str) -> Result<Option<String>, String> {
            match passwords::get_generic_password(KEYCHAIN_SERVICE, account) {
                Ok(bytes) => String::from_utf8(bytes).map(Some).map_err(|_| {
                    format!("钥匙串条目 {account} 不是有效的文本，请在“钥匙串访问”中删除它")
                }),
                Err(error) if error.code() == NOT_FOUND => Ok(None),
                Err(error) => Err(describe("读取", error)),
            }
        }

        fn set(&self, account: &str, secret: &str) -> Result<(), String> {
            passwords::set_generic_password(KEYCHAIN_SERVICE, account, secret.as_bytes())
                .map_err(|error| describe("写入", error))
        }

        fn delete(&self, account: &str) -> Result<(), String> {
            match passwords::delete_generic_password(KEYCHAIN_SERVICE, account) {
                Err(error) if error.code() != NOT_FOUND => Err(describe("清理", error)),
                _ => Ok(()),
            }
        }
    }
}

/// 没有钥匙串的系统。读作"没有密钥"，写入直接拒绝，不假装存住了。
#[cfg(any(not(target_os = "macos"), test))]
struct SystemVault;

#[cfg(any(not(target_os = "macos"), test))]
impl CredentialVault for SystemVault {
    fn get(&self, _: &str) -> Result<Option<String>, String> {
        Ok(None)
    }
    fn set(&self, _: &str, _: &str) -> Result<(), String> {
        Err("只有 macOS 支持把密钥存进钥匙串，请改用配置文件".into())
    }
    fn delete(&self, _: &str) -> Result<(), String> {
        Ok(())
    }
}

pub fn node_account(id: &str) -> String {
    format!("profile:{id}:api_key")
}

pub fn bot_account(id: &str, bot: &str) -> String {
    format!("profile:{id}:bot:{bot}")
}

/// 一个条目在本次运行里已知的状态
enum Slot {
    Known(Option<String>),
    Failed(String),
}

/// 某个节点此刻在钥匙串里的内容
pub struct StoredKeys {
    pub primary: Option<String>,
    pub bots: BTreeMap<String, Option<String>>,
}

pub struct KeychainManager {
    vault: Box<dyn CredentialVault>,
    cache: Mutex<HashMap<String, Slot>>,
    /// 同一时刻只做一件钥匙串操作，两处同时要同一条目时只弹一次窗
    gate: Mutex<()>,
    /// 按节点记下没删掉的条目，下次保存或删除该节点时再试
    leftovers: Mutex<HashMap<String, BTreeSet<String>>>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// 系统授权窗口可能停留很久。在异步线程上时先让出位置，不拖住正在进行的对话流。
fn blocking<T>(work: impl FnOnce() -> T) -> T {
    use tokio::runtime::{Handle, RuntimeFlavor};
    match Handle::try_current() {
        Ok(handle) if handle.runtime_flavor() == RuntimeFlavor::MultiThread => {
            tokio::task::block_in_place(work)
        }
        _ => work(),
    }
}

impl KeychainManager {
    pub fn system() -> Self {
        Self::with_vault(Box::new(SystemVault))
    }

    pub fn with_vault(vault: Box<dyn CredentialVault>) -> Self {
        Self {
            vault,
            cache: Default::default(),
            gate: Default::default(),
            leftovers: Default::default(),
        }
    }

    fn cached(&self, account: &str) -> Option<Result<Option<String>, String>> {
        lock(&self.cache).get(account).map(|slot| match slot {
            Slot::Known(secret) => Ok(secret.clone()),
            Slot::Failed(reason) => Err(reason.clone()),
        })
    }

    fn remember(&self, account: &str, slot: Slot) {
        lock(&self.cache).insert(account.to_owned(), slot);
    }

    fn read(&self, account: &str) -> Result<Option<String>, String> {
        if let Some(hit) = self.cached(account) {
            return hit;
        }
        blocking(|| {
            let _gate = lock(&self.gate);
            // 等待期间别处可能已经读过
            if let Some(hit) = self.cached(account) {
                return hit;
            }
            let result = self.vault.get(account);
            self.remember(
                account,
                match &result {
                    Ok(secret) => Slot::Known(secret.clone()),
                    Err(reason) => Slot::Failed(reason.clone()),
                },
            );
            result
        })
    }

    /// 绕过缓存读一个节点的全部条目，修改前用。读不到就返回错误，已经缓存的好值不受影响。
    pub fn read_node<'a>(
        &self,
        id: &str,
        bots: impl IntoIterator<Item = &'a String>,
    ) -> Result<StoredKeys, String> {
        let fresh = |account: String| {
            blocking(|| {
                let _gate = lock(&self.gate);
                let secret = self.vault.get(&account)?;
                self.remember(&account, Slot::Known(secret.clone()));
                Ok::<_, String>(secret.filter(|s| !s.trim().is_empty()))
            })
        };
        Ok(StoredKeys {
            primary: fresh(node_account(id))?,
            bots: bots
                .into_iter()
                .map(|bot| Ok((bot.clone(), fresh(bot_account(id, bot))?)))
                .collect::<Result<_, String>>()?,
        })
    }

    /// 用户主动操作某个节点时，忘掉它之前被拒绝或没找到的结果，允许再读一次。
    pub fn retry(&self, id: &str) {
        let prefix = format!("profile:{id}:");
        lock(&self.cache).retain(|account, slot| {
            !account.starts_with(&prefix) || matches!(slot, Slot::Known(Some(_)))
        });
    }

    /// 把当前节点（以及 `also`）的密钥填进内存里的配置。其余节点只用已经读过的结果。
    pub fn fill(&self, mut config: AppConfig, also: Option<&str>) -> AppConfig {
        for profile in &mut config.profiles {
            let wanted = profile.id == config.active_profile || also == Some(&profile.id);
            self.fill_profile(profile, wanted);
        }
        config
    }

    /// 导出前要拿到每个节点的密钥才能脱敏。有一个读不到就不能保证，返回错误。
    pub fn fill_for_redaction(&self, profiles: &mut [ProfileConfig]) -> Result<(), String> {
        for profile in profiles {
            self.fill_profile(profile, true);
            // 登录时允许免密节点。导出时无法区分免密与迁移到新机器后缺失的条目。
            if profile.uses_keychain() && profile.credential_state.issue != CredentialIssue::None {
                return Err(format!("没有导出：节点“{}”的凭据不完整，无法确认内容已脱敏", profile.name));
            }
        }
        Ok(())
    }

    fn fill_profile(&self, profile: &mut ProfileConfig, may_ask: bool) {
        if !profile.uses_keychain() {
            return;
        }
        // 有人直接往文件里写了明文：以文件为准，下次保存该节点时再移进钥匙串
        let plaintext = profile.has_plaintext_keys();
        let (mut denied, mut unread) = (None, false);
        let mut fetch = |account: String| {
            // 已经被拒绝过一次，就不再为同一节点的其它条目弹窗
            let result = if may_ask && denied.is_none() {
                Some(self.read(&account))
            } else {
                self.cached(&account)
            };
            match result {
                Some(Ok(secret)) => return Some(secret.filter(|s| !s.trim().is_empty())),
                Some(Err(reason)) => {
                    denied.get_or_insert(reason);
                }
                None => unread = true,
            }
            None
        };
        let (mut primary_missing, mut bots_missing) = (false, Vec::new());
        if profile.api_key.trim().is_empty() {
            match fetch(node_account(&profile.id)) {
                Some(Some(secret)) => profile.api_key = secret,
                Some(None) => primary_missing = true,
                None => {}
            }
        }
        for bot in &profile.keychain_bots {
            if profile.bot_keys.get(bot).is_some_and(|key| !key.trim().is_empty()) {
                continue;
            }
            match fetch(bot_account(&profile.id, bot)) {
                Some(Some(secret)) => {
                    profile.bot_keys.insert(bot.clone(), secret);
                }
                Some(None) => bots_missing.push(bot.clone()),
                None => {}
            }
        }
        let issue = if let Some(reason) = denied {
            CredentialIssue::Denied(format!(
                "{reason}。请在“设置 → 节点与高级”中编辑该节点，点击“重新读取”"
            ))
        } else if unread {
            CredentialIssue::Unread
        } else if primary_missing || !bots_missing.is_empty() {
            CredentialIssue::Missing { primary: primary_missing, bots: bots_missing }
        } else {
            CredentialIssue::None
        };
        profile.credential_state.issue = issue;
        profile.credential_state.plaintext = plaintext;
    }

    pub fn begin(&self) -> Change<'_> {
        Change { manager: self, undo: Vec::new() }
    }

    fn store(&self, account: &str, secret: &str) -> Result<(), String> {
        blocking(|| {
            let _gate = lock(&self.gate);
            self.vault.set(account, secret)?;
            // 回读一致才算写成功，之后才允许清掉另一处的明文
            if self.vault.get(account)?.as_deref() != Some(secret) {
                return Err("写入钥匙串后回读不一致".into());
            }
            self.remember(account, Slot::Known(Some(secret.to_owned())));
            Ok(())
        })
    }

    fn erase(&self, account: &str) -> Result<(), String> {
        blocking(|| {
            let _gate = lock(&self.gate);
            self.vault.delete(account)?;
            self.remember(account, Slot::Known(None));
            Ok(())
        })
    }

    pub fn has_leftovers(&self, id: &str) -> bool {
        lock(&self.leftovers).contains_key(id)
    }

    /// 清掉 `accounts` 和上次没删掉的条目，`in_use` 里的除外。没删掉的继续记着。
    pub fn purge(
        &self,
        id: &str,
        accounts: impl IntoIterator<Item = String>,
        in_use: &BTreeSet<String>,
    ) -> Result<(), String> {
        let mut pending = lock(&self.leftovers).remove(id).unwrap_or_default();
        pending.extend(accounts);
        let mut failure = None;
        pending.retain(|account| {
            if in_use.contains(account) {
                return false;
            }
            match self.erase(account) {
                Ok(()) => false,
                Err(reason) => {
                    failure = Some(reason);
                    true
                }
            }
        });
        if !pending.is_empty() {
            lock(&self.leftovers).insert(id.to_owned(), pending);
        }
        failure.map_or(Ok(()), Err)
    }
}

/// 一次修改里动过的条目。`config.toml` 没写成时用 `rollback` 恢复原样。
pub struct Change<'a> {
    manager: &'a KeychainManager,
    undo: Vec<(String, Option<String>)>,
}

impl Change<'_> {
    /// 写入一个条目并回读核对。`previous` 是原来的内容，回滚时恢复。
    pub fn put(
        &mut self,
        account: String,
        secret: &str,
        previous: Option<String>,
    ) -> Result<(), String> {
        if previous.as_deref() == Some(secret) {
            return Ok(());
        }
        self.undo.push((account, previous));
        self.manager.store(&self.undo[self.undo.len() - 1].0, secret)
    }

    pub fn remove(&mut self, account: String, previous: Option<String>) -> Result<(), String> {
        if previous.is_none() {
            return Ok(());
        }
        self.undo.push((account, previous));
        self.manager.erase(&self.undo[self.undo.len() - 1].0)
    }

    /// 恢复每个动过的条目，返回给用户看的错误。恢复不了的如实说明。
    pub fn rollback(self, id: &str, error: String) -> String {
        let (mut stray, mut lost) = (BTreeSet::new(), false);
        for (account, previous) in self.undo.into_iter().rev() {
            match previous {
                Some(secret) => {
                    // 写入被拒绝时原值还在，先看一眼，省得再要一次写权限
                    let intact = blocking(|| {
                        let _gate = lock(&self.manager.gate);
                        self.manager.vault.get(&account)
                    });
                    if intact.is_ok_and(|now| now.as_deref() == Some(&secret)) {
                        self.manager.remember(&account, Slot::Known(Some(secret)));
                    } else if let Err(reason) = self.manager.store(&account, &secret) {
                        // 条目内容已经不确定，本次运行不再拿它发请求
                        self.manager.remember(&account, Slot::Failed(reason));
                        lost = true;
                    }
                }
                None => {
                    if self.manager.erase(&account).is_err() {
                        self.manager.remember(&account, Slot::Known(None));
                        stray.insert(account);
                    }
                }
            }
        }
        let mut message = error;
        if !stray.is_empty() {
            message.push_str("。钥匙串里留下了未使用的条目，再次保存该节点时会清理");
            lock(&self.manager.leftovers).entry(id.to_owned()).or_default().extend(stray);
        }
        if lost {
            message.push_str("。钥匙串里的原密钥没能恢复，请重新填写该节点的密钥");
        }
        message
    }
}

#[cfg(test)]
pub(crate) mod testing;
#[cfg(test)]
mod tests;
