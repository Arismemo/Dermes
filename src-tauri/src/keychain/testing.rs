//! 内存里的假钥匙串，能计数，也能让任意一次调用失败。测试一律用它，不碰真实的钥匙串。
use super::{CredentialVault, KeychainManager};
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Fault {
    /// 只有这一次调用失败，什么也没发生
    Once,
    /// 从这一次起全部失败，相当于用户一路点拒绝
    Forever,
    /// 写入或删除已经生效，却报告失败
    AfterEffect,
    /// 写入报告成功，存下的却是别的内容
    Corrupt,
}

type Hook = Box<dyn Fn() + Send>;

#[derive(Default)]
struct Inner {
    entries: BTreeMap<String, String>,
    calls: Vec<String>,
    fault: Option<(usize, Fault)>,
    hook: Option<Hook>,
}

#[derive(Clone, Default)]
pub(crate) struct FakeVault(Arc<Mutex<Inner>>);

impl FakeVault {
    pub fn manager(&self) -> KeychainManager {
        KeychainManager::with_vault(Box::new(self.clone()))
    }
    pub fn entries(&self) -> BTreeMap<String, String> {
        self.0.lock().unwrap().entries.clone()
    }
    pub fn insert(&self, account: &str, secret: &str) {
        self.0.lock().unwrap().entries.insert(account.into(), secret.into());
    }
    /// 取走到目前为止的调用记录，形如 `get profile:a:api_key`
    pub fn take_calls(&self) -> Vec<String> {
        std::mem::take(&mut self.0.lock().unwrap().calls)
    }
    /// 从现在起数，第 `index` 次调用（从 0 开始）出错
    pub fn fail_at(&self, index: usize, fault: Fault) {
        let mut inner = self.0.lock().unwrap();
        let start = inner.calls.len();
        inner.fault = Some((start + index, fault));
    }
    pub fn heal(&self) {
        let mut inner = self.0.lock().unwrap();
        inner.fault = None;
        inner.hook = None;
    }
    /// 每次调用时先做一件事，用来模拟等待授权期间文件被改动
    pub fn on_call(&self, hook: impl Fn() + Send + 'static) {
        self.0.lock().unwrap().hook = Some(Box::new(hook));
    }

    fn call(&self, op: &str, account: &str, effect: impl Fn(&mut Inner, bool)) -> Result<(), String> {
        let mut inner = self.0.lock().unwrap();
        if let Some(hook) = &inner.hook {
            hook();
        }
        let index = inner.calls.len();
        inner.calls.push(format!("{op} {account}"));
        let fault = match inner.fault {
            Some((at, Fault::Forever)) if index >= at => Some(Fault::Forever),
            Some((at, fault)) if index == at => Some(fault),
            _ => None,
        };
        let denied = Err(format!("模拟的{op}失败"));
        match fault {
            None => effect(&mut inner, false),
            Some(Fault::Corrupt) if op == "set" => effect(&mut inner, true),
            Some(Fault::AfterEffect) => {
                effect(&mut inner, false);
                return denied;
            }
            Some(_) => return denied,
        }
        Ok(())
    }
}

impl CredentialVault for FakeVault {
    fn get(&self, account: &str) -> Result<Option<String>, String> {
        self.call("get", account, |_, _| {})?;
        Ok(self.0.lock().unwrap().entries.get(account).cloned())
    }
    fn set(&self, account: &str, secret: &str) -> Result<(), String> {
        self.call("set", account, |inner, corrupt| {
            let stored = if corrupt { "damaged" } else { secret };
            inner.entries.insert(account.into(), stored.into());
        })
    }
    fn delete(&self, account: &str) -> Result<(), String> {
        self.call("delete", account, |inner, _| {
            inner.entries.remove(account);
        })
    }
}
