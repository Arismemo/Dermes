Dermes 21：v1.0.0 正式版封板（可选 macOS 钥匙串凭据托管 · 隐私优先更新检查 · Homebrew Cask 自动分发与三语文档体系）详细设计与实施文档（GPT-6.3 Astra 专版）

阶段定位与前置基线声明：

本文档（Doc 21）是 Dermes 迈向 v1.0.0 正式版的收官规格书，承接：
Doc 18（v0.6.2 / Milestone 13）：全局偏好设置（SettingsModal）、零白闪主题联动与中/英/日三语界面；
Doc 19（v0.7.0 / Milestone 14 ～ 16）：三大巨石文件解耦、严格 WebView CSP 与 GitHub Actions 全量浏览器 CI；
Doc 20（v0.8.0 / Milestone 17 ～ 19）：后台失焦脱敏通知、⌘F 无损页内查找、本地产物 Quick Look 预览与 dermes:// 协议唤醒。
前置门禁硬要求：执行模型（gpt-6.3-astra）必须按 v0.6.2 → v0.7.0 → v0.8.0 顺序全部通过门禁后，再进入本文档定义的 v1.0.0（Milestone 20 ～ Milestone 22） 终版封板施工。
0. v1.0.0 正式版八条防越界与安全铁律（Guardrails R1 ～ R8）

gpt-6.3-astra 在实施本阶段时，必须严格遵守以下 8 条铁律：

铁律 R1（钥匙串自愿开启与无弹窗风暴令）：
config.toml 中节点的 credential_store 默认保持为 "file"（即沿用 0600 文件存储），严禁在启动时未经用户点击迁移就擅自改写 config.toml 或扫描系统钥匙串（避免 Ad-hoc 签名应用升级重编译 CDHash 变化后触发 macOS 钥匙串授权弹窗打扰用户）。
仅当用户在 SettingsModal -> 节点与高级 显式将该节点切换为 macOS 钥匙串 (Keychain)（或 config.toml 中显式配置了 credential_store = "keychain"）时，才读写 macOS 登录钥匙串。
铁律 R2（钥匙串零 argv 泄露与内存会话缓存令）：
读写 macOS Keychain 必须通过 Apple 原生 Security.framework（Rust security-framework crate 的 get_generic_password / set_generic_password / delete_generic_password），严禁通过子进程命令行参数（如 security add-generic-password -w <secret>）传递明文密钥（防止在 ps 进程列表中瞬时暴露）！
单元测试（#[cfg(test)]）必须注入纯内存 MemoryCredentialVault 桩实现，绝不允许在 cargo test 或 GitHub Actions 无头 CI 中触碰宿主机真实的 macOS Keychain。
铁律 R3（钥匙串模式下的导出脱敏闭环令）：
当某节点开启 credential_store = "keychain" 后，config.toml 磁盘文件中的 api_key 会被清空为 ""、bot_keys 清空为空表（以便用户安全地将 config.toml 纳入 Git Dotfiles 跨机器同步）。
但 active_profile() 与 archive.rs（/export Markdown 导出脱敏）、delegation.rs、artifacts.rs 在运行期做密钥脱敏（ProfileConfig::redact）时，必须先将钥匙串中的真实密钥注入内存态 ProfileConfig，确保导出 Markdown 或错误日志中依然 100% 将真实密钥替换为 [redacted]！
铁律 R4（零遥测默认静默更新检查令）：
默认情况下，Dermes 启动与运行全程不得向 GitHub 或任何第三方域名发起自动后台联网请求（零遥测、零静默上报）。
仅当用户在 SettingsModal 主动点击 [检查更新]，或用户本人显式打开了 自动检查更新（每 7 天最多一次） 开关时，才允许由 Rust 后端请求 https://api.github.com/repos/Arismemo/Dermes/releases/latest；且即使发现新版本，也严禁弹出阻断式启动弹窗，仅在设置面板内与侧栏左下角设置齿轮旁以一枚 6px 静态蓝点温和提示。
铁律 R5（更新链接域名强校验与禁止静默自替换二进制令）：
解析 GitHub Release API 响应时，html_url 必须严格校验前缀为 https://github.com/Arismemo/Dermes/releases/，拒绝一切外部重定向域名；Ad-hoc 签名形态下不执行后台静默覆盖 /Applications/Dermes.app，而是提供一键复制 brew upgrade --cask dermes 与打开官方 Release 页面校验 SHA256SUMS.txt 的透明路径。
铁律 R6（Homebrew Cask 产物校验与无 Secret 容错发布令）：
scripts/render_homebrew_cask.py 必须强校验 aarch64 与 x86_64 两个 .dmg 的 SHA-256 均为合法的 64 位小写十六进制字符串且互不相同。
.github/workflows/release.yml 必须始终将生成的 dermes.rb 作为 Release 资产一并上传；跨仓推送至 Arismemo/homebrew-tap 的步骤必须检测 HOMEBREW_TAP_TOKEN 是否非空——未配置该 Secret 时优雅跳过并打印手动同步指引，绝不导致主 Release 构建失败。
铁律 R7（中 / 英 / 日三语文档与界面对齐令）：
v1.0.0 必须同步交付 README.md（英文主文档）、README.zh-CN.md（简体中文）与新增的 README.ja.md（日本語），三份文档顶部互链，快捷键表、安装方式（Homebrew Tap + DMG + SHA256SUMS.txt）、⌘, 设置面板与 Keychain Dotfiles 模式说明完全一致。
铁律 R8（1.0.0 版本号四处原子对齐令）：
package.json、package-lock.json（根版本）、src-tauri/Cargo.toml、src-tauri/tauri.conf.json 与 CHANGELOG.md 必须同步对齐为 1.0.0，满足 release.yml 的 v1.0.0 标签一致性硬校验。
第一部分：可选 macOS Keychain 凭据托管架构与完整代码（Milestone 20）
1.1 用户体验与 Dotfiles 同步工作流

在 SettingsModal -> 节点与高级 的节点编辑卡片（以及节点行快捷状态徽标）中，新增 凭据存储方式（Credential Storage）：

配置文件 (0600)（默认）：密钥保存在 ~/.config/dermes/config.toml（权限 0600），与现有版本完全一致，零系统钥匙串交互。
macOS 钥匙串 (Keychain · 适合 Dotfiles)：
切换至该模式并保存时，Rust 后端先将节点的 api_key 与所有 bot_keys 写入 macOS 登录钥匙串（Service 固定为 "xyz.dermes.desktop"），立即回读校验字节一致后，再将磁盘 config.toml 中该节点的 credential_store 写为 "keychain"、keychain_bots 记录已托管的分身名列表，并将磁盘上的 api_key 置为 ""、bot_keys 清空！
用户随时可一键切回 迁回配置文件 (0600)：Rust 从钥匙串读回全部密钥写回 0600 config.toml，随后清理钥匙串中的对应条目。

此时用户的 ~/.config/dermes/config.toml 呈现为可安全放进公开或私有 Dotfiles 仓库的纯净形态：

active_profile = "workstation"

[[profiles]]

id = "workstation"

name = "Remote Workstation"

base_url = "http://127.0.0.1:18642"

api_key = ""

credential_store = "keychain"

keychain_bots = ["coder", "architect"]

model = "hermes-agent"

ssh_tunnel = "ssh -N -L 18642:127.0.0.1:8642 dev-box"

transport = "auto"

1.2 新建钥匙串保险库模块：src-tauri/src/keychain.rs（完整可编译源码）

在 src-tauri/Cargo.toml 中按目标平台条件引入 security-framework（仅 macOS 编译，零跨平台污染）：

[target.'cfg(target_os = "macos")'.dependencies]

security-framework = "3"



新建 src-tauri/src/keychain.rs：t
//! macOS Keychain 凭据托管抽象与会话内存缓存。
//! - 生产环境（macOS）：直接调用 Apple Security.framework，零子进程 argv 暴露；
//! - 单元测试（#[cfg(test)]）：使用隔离的 MemoryVault，绝不触碰宿主机真实登录钥匙串。
use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex};

pub const KEYCHAIN_SERVICE: &str = "xyz.dermes.desktop";

pub trait CredentialVault: Send + Sync {
fn get_secret(&self, account: &str) -> Result<Option, String>;
fn set_secret(&self, account: &str, secret: &str) -> Result<(), String>;
fn delete_secret(&self, account: &str) -> Result<(), String>;
}

fn node_account(profile_id: &str) -> String {
format!("profile:{profile_id}:api_key")
}

fn bot_account(profile_id: &str, bot_id: &str) -> String {
format!("profile:{profile_id}:bot:{bot_id}")
}

#[cfg(target_os = "macos")]
pub struct MacOsKeychainVault;

#[cfg(target_os = "macos")]
impl CredentialVault for MacOsKeychainVault {
fn get_secret(&self, account: &str) -> Result<Option, String> {
use security_framework::passwords::get_generic_password;
match get_generic_password(KEYCHAIN_SERVICE, account) {
Ok(bytes) => String::from_utf8(bytes)
.map(Some)

            .ma

p_err(|_| "钥匙串中的凭据不是有效的 UTF-8 文本".to_string()),
|---|// errSecItemNotFound = -25300
Err(err) if err.code() == -25300 => Ok(None),
Err(err) => Err(format!("读取 macOS 钥匙串失败 (code {})", err.code())),
}
}

fn set_secret(&self, account: &str, secret: &str) -> Result<(), String> {

    use security_framework::passwords::set_generic_password;

    set_generic_password(KEYCHAIN_SERVICE, account, secret.as_bytes())

        .map_err(|err| format!("写入 macOS 钥匙串失败 (code {})", err.code()))

}

fn delete_secret(&self, account: &str) -> Result<(), String> {

    use security_framework::passwords::delete_generic_password;

    match delete_generic_password(KEYCHAIN_SERVICE, account) {

        Ok(()) => Ok(()),

        Err(err) if err.code() == -25300 => Ok(()),

        Err(err) => Err(format!("清理 macOS 钥匙串条目失败 (code {})", err.code()))

,
}
}
}

#[derive(Default)]
pub struct MemoryVault {
entries: Mutex<HashMap<String, String>>,
}

impl CredentialVault for MemoryVault {
fn get_secret(&self, account: &str) -> Result<Option, String> {
Ok(self.entries.lock().unwrap().get(account).cloned())
}

fn set_secret(&self, account: &str, secret: &str) -> Result<(), String> {

    self.entries

        .lock()

        .unwrap()

        .insert(account.to_owned(), secret.to_owned());

    Ok(())

}

fn delete_secret(&self, account: &str) -> Result<(), String> {

    self.entries.lock().unwrap().remove(account);

    Ok(())

}



}

/// 带进程内缓存的凭据管理器：避免每次 IPC 读取 config.toml 时高频穿透查询 Security.framework
pub struct KeychainManager {
vault: Arc,
cache: Mutex<HashMap<String, Option>>,
}

impl Default for KeychainManager {
fn default() -> Self {
#[cfg(all(target_os = "macos", not(test)))]
{
Self::with_vault(Arc::new(MacOsKeychainVault))
}
#[cfg(any(not(target_os = "macos"), test))]
{
Self::with_vault(Arc::new(MemoryVault::default()))
}
}
}

impl KeychainManager {
pub fn with_vault(vault: Arc) -> Self {
Self {
vault,
cache: Mutex::new(HashMap::new()),
}
}

fn read_cached(&self, account: &str) -> Result<Option<String>, String> {

    if let Some(hit) = self.cache.lock().unwrap().get(account) {

        return Ok(hit.clone());

    }

    let fetched = self.vault.get_secret(account)?;

    self.cache

        .lock()

        .unwrap()

        .insert(account.to_owned(), fetched.clone());

    Ok(fetched)

}

pub fn write_node_credentials(

    &self,

    profile_id: &str,

    api_key: &str,

    bot_keys: &BTreeMap<String, String>,

) -> Result<Vec<String>, String> {

    let primary_acc = node_account(profile_id);

    let clean_primary = api_key.trim();

    if clean_primary.is_empty() {

        self.vault.delete_secret(&primary_acc)?;

        self.cache.lock().unwrap().insert(primary_acc, None);

    } else {

        self.vault.set_secret(&primary_acc, clean_primary)?;

        // 写后立即回读核验，确认落盘无误后才允许擦除 config.toml 明文

        if self.vault.get_secret(&primary_acc)?.as_deref() != Some(clean_primary) {

            return Err("钥匙串写后回读校验不一致，原配置文件未修改".into());

        }

        self.cache

            .lock()

            .unwrap()

            .insert(primary_acc, Some(clean_primary.to_owned()));

    }

    let mut stored_bots = Vec::new();

    for (bot, key) in bot_keys {

        let clean = key.trim();

        let acc = bot_account(profile_id, bot);

        if clean.is_empty() {

            self.vault.delete_secret(&acc)?;

            self.cache.lock().unwrap().insert(acc, None);

        } else {

            self.vault.set_secret(&acc, clean)?;

            self.cache

                .lock()

                .unwrap()

                .insert(acc, Some(clean.to_owned()));

            stored_bots.push(bot.clone());

        }

    }

    stored_bots.sort();

    Ok(stored_bots)

}

/// 为启用了 `credential_store == "keychain"` 的节点水合填充内存态 api_key 与 bot_keys

pub fn hydrate_profile(&self, profile: &mut crate::config::ProfileConfig) -> Result<(), String> {

    if !profile.uses_keychain() {

        return Ok(());

    }

    if profile.api_key.trim().is_empty() {

        if let Some(secret) = self.read_cached(&node_account(&profile.id))? {

            profile.api_key = secret;

        }

    }

    for bot in &profile.keychain_bots {

        if !profile.bot_keys.contains_key(bot) {

            if let Some(secret) = self.read_cached(&bot_account(&profile.id, bot))? {

                profile.bot_keys.insert(bot.clone(), secret);

            }

        }

    }

    Ok(())

}

pub fn purg

e_profile(&self, profile_id: &str, known_bots: &[String]) -> Result<(), String> {
let mut accounts = vec![node_account(profile_id)];
for bot in known_bots {
accounts.push(bot_account(profile_id, bot));
}
for acc in accounts {
self.vault.delete_secret(&acc)?;
self.cache.lock().unwrap().remove(&acc);
}
Ok(())
}
}



**与 `config.rs`、`lib.rs`、`archive.rs` 的衔接规范**：

* `ProfileConfig` 新增可选字段：

```rust

#[serde(default, skip_serializing_if = "Option::is_none")]

pub credential_store: Option<String>, // None / Some("file") | Some("keychain")

#[serde(default, skip_serializing_if = "Vec::is_empty")]

pub keychain_bots: Vec<String>,



AppState 持有 keychain: keychain::KeychainManager；在 active_profile() 与 archive::export_thread_markdown 加载 AppConfig 后，对每个 profile.uses_keychain() 调用 state.keychain.hydrate_profile(&mut profile)，从而保证请求鉴权与导出 Markdown 密钥脱敏无缝拿到真实密钥，而磁盘 config.toml 保持零明文！
第二部分：隐私优先更新检查与 Homebrew Cask 自动发布流水线（Milestone 21）
2.1 新建零遥测按需更新检查模块：src-tauri/src/updater.rs（完整源码）

t
//! 隐私优先的 GitHub Release 版本检查器：仅在用户点击「检查更新」或显式开启低频检查时调用。
use serde::Serialize;
use std::sync::Arc;
use std::time::Duration;
use tauri::State;

use crate::AppState;

const LATEST_RELEASE_API: &str = "https://api.github.com/repos/Arismemo/Dermes/releases/latest";
const ALLOWED_HTML_PREFIX: &str = "https://github.com/Arismemo/Dermes/releases/";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseCheckResult {
pub current_version: String,
pub latest_version: String,
pub has_update: bool,
pub release_url: String,
pub published_at: Option,
pub brew_upgrade_cmd: &'static str,
}

/// 严格解析 vX.Y.Z 或 X.Y.Z（预发布后缀如 -rc.1 视为低于同号正式版）
pub fn parse_semver(raw: &str) -> Option<(u64, u64, u64, bool)> {
let trimmed = raw.trim().trim_start_matches('v').trim_start_matches('V');
let (core, prerelease) = match trimmed.split_once('-') {
Some((c, pre)) => (c, !pre.trim().is_empty()),
None => (trimmed, false),
};
let mut parts = core.split('.');
let major = parts.next()?.parse().ok()?;
let minor = parts.next()?.parse().ok()?;
let patch = parts.next()?.parse().ok()?;
if parts.next().is_some() {
return None;
}
// 元组第 4 位：正式版 true > 预发布版 false
Some((major, minor, patch, !prerelease))
}

pub fn is_newer_version(current: &str, candidate: &str) -> bool {
match (parse_semver(current), parse_semver(candidate)) {
(Some(cur), Some(cand)) => cand > cur,
_ => false,
}
}

#[tauri::command]
pub(crate) async fn check_app_update(
state: State<', Arc>,
) -> Result<ReleaseCheckResult, String> {
let current = env!("CARGO_PKG_VERSION").to_string();
let resp = state
.http_client
.get(LATEST_RELEASE_API)
.header("Accept", "application/vnd.github+json")
.header("User-Agent", format!("Dermes/{current}"))
.timeout(Duration::from_secs(6))
.send()
.await
.map_err(|| "无法连接 GitHub Release 接口，请检查网络".to_string())?;

if !resp.status().is_success() {

    return Err(format!("GitHub 版本查询返回 HTTP {}", resp.status().as_u16()));

}

let body: serde_json::Value = resp

    .json()

    .await

    .map_err(|_| "解析版本信息失败".to_string())?;

let tag = body["tag_name"]

    .as_str()

    .map(str::trim)

    .filter(|s| !s.is_empty())

    .ok_or_else(|| "未找到有效的发布版本号".to_string())?;

let html_url = body["html_url"]

    .as_str()

    .map(str::trim)

    .filter(|u| u.starts_with(ALLOWED_HTML_PREFIX))

    .ok_or_else(|| "发布链接未通过官方仓库域名校验".to_string())?;

let latest_clean = tag.trim_start_matches(['v', 'V']).to_string();

let has_update = is_newer_version(&current, &latest_clean);

Ok(ReleaseCheckResult {

    current_version: current,

    latest_version: latest_clean,

    has_update,

    release_url: html_url.to_string(),

    publishe

d_at: body["published_at"].as_str().map(str::to_owned),
brew_upgrade_cmd: "brew upgrade --cask arismemo/tap/dermes",
})
}



### 2.2 新建 Homebrew Cask 渲染与校验脚本：`scripts/render_homebrew_cask.py`（完整源码）

```python

#!/usr/bin/env python3

"""Render and validate Homebrew Cask `dermes.rb` from release version and SHA256SUMS.txt."""

from pathlib import Path

import re

import sys

SHA_RE = re.compile(r"^[0-9a-f]{64}$")

VER_RE = re.compile(r"^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$")

def parse_sums(sums_text: str, version: str) -> tuple[str, str]:

    arm_name = f"Dermes_{version}_aarch64.dmg"

    intel_name = f"Dermes_{version}_x86_64.dmg"

    by_file: dict[str, str] = {}

    for raw in sums_text.splitlines():

        parts = raw.strip().split()

        if len(parts) == 2:

            digest, fname = parts[0].lower(), Path(parts[1].lstrip("*")).name

            by_file[fname] = digest

    arm_sha = by_file.get(arm_name, "")

    intel_sha = by_file.get(intel_name, "")

    if not SHA_RE.fullmatch(arm_sha) or not SHA_RE.fullmatch(intel_sha):

        raise ValueError(f"Missing or invalid SHA256 for {arm_name} or {intel_name}")

    if arm_sha == intel_sha:

        raise ValueError("ARM64 and x86_64 DMG digests must not be identical")

    return arm_sha, intel_sha

def render_cask(version: str, arm_sha: str, intel_sha: str) -> str:

    if not VER_RE.fullmatch(version):

        raise ValueError(f"Invalid version: {version}")

    return f'''cask "dermes" do

  arch arm: "aarch64", intel: "x86_64"

  version "{version}"

  sha256 arm:   "{arm_sha}",

         intel: "{intel_sha}"

  url "https://github.com/Arismemo/Dermes/releases/download/v#{{version}}/Dermes_#{{version}}_#{{arch}}.dmg"

  name "Dermes"

  desc "Progressive minimalist macOS desktop client for Hermes Agent"

  homepage "https://github.com/Arismemo/Dermes"

  depends_on macos: ">= :big_sur"

  app "Dermes.app"

  postflight do

    system_command "/usr/bin/xattr",

                   args: ["-dr", "com.apple.quarantine", "#{{appdir}}/Dermes.app"],

                   must_succeed: false

  end

  zap trash: [

    "~/.config/dermes",

  ]

end

'''

def main() -> int:

    if len(sys.argv) != 4:

        print("Usage: render_homebrew_cask.py <version> <SHA256SUMS.txt> <out/dermes.rb>", file=sys.stderr)

        return 2

    version, sums_path, out_path = sys.argv[1], Path(sys.argv[2]), Path(sys.argv[3])

    arm_sha, intel_sha = parse_sums(sums_path.read_text(encoding="utf-8"), version)

    cask_rb = render_cask(version, arm_sha, intel_sha)

    out_path.parent.mkdir(parents=True, exist_ok=True)

    out_path.write_text(cask_rb, encoding="utf-8")

    print(f"Generated {out_path} for Dermes v{version}")

    return 0

if __name__ == "__main__":

    raise SystemExit(main())

2.3 .github/workflows/release.yml 升级规范（自动产出 Cask 并可选推送 homebrew-tap）

在现有 .github/workflows/release.yml 的 release Job 中：

在 Write checksums 之后执行：

      - name: Check out release scripts

        uses: actions/checkout@v7

        with:

          sparse-checkout: scripts

          sparse-checkout-cone-mode: true

      - name: Render Homebrew Cask formula

        env:

          VERSION: ${{ needs.build.outputs.version }}

        run: python3 scripts/render_homebrew_cask.py "$VERSION" out/SHA256SUMS.txt out/dermes.rb



在 Publish 步骤的 files: 列表中加入 out/dermes.rb，并在 notes.md 顶部补充一行 Homebrew 安装方式：

brew install --cask arismemo/tap/dermes



在 Publish 之后新增条件同步步骤（无 Secret 时安全跳过不报错）：

      - name: Sync Cask to Arismemo/homebrew-tap (if configured)

        env:

          TAP_TOKEN: ${{ secrets.HOMEBREW_TAP_TOKEN }}

          VERSION: ${{ needs.build.outputs.version }}

        run: |

          if [ -z "$TAP_TOKEN" ]; then

            echo "HOMEBREW_TAP_TOKEN not configured; skipping tap push (dermes.rb is attached to the release)."

            exit 0

          fi

          git clone "https://x-access-token:${TAP_TOKEN}@github.com/Arismemo/homebrew-tap.git" tap-repo

          mkdir -p tap-repo/Casks

          cp out/dermes.rb tap-repo/Casks/dermes.rb

          cd tap-repo

          git config user.name "github-actions[bot]"

          git config user.email "41898282+github-actions[bot]@users.noreply.github.com"

          if git diff --quiet; then

            echo "Tap already up to date."

          else

            git add Casks/dermes.rb

            git commit -m "dermes ${VERSION}"

            git push origin HEAD

          fi

第三部分：v1.0.0 三语文档对齐与正式版封板审查（Milestone 22）
三语 README 体系（README.md · README.zh-CN.md · README.ja.md）：
顶部统一加入三语切换栏：English · 简体中文 · 日本語。
更新安装章节：将 brew install --cask arismemo/tap/dermes 列为推荐安装方式（自动清除 Quarantine 免首次拦截），保留 Apple Silicon / Intel .dmg 下载与 shasum -a 256 -c SHA256SUMS.txt 校验指南。
更新快捷键与特性导览：完整收录 ⌘,（偏好设置：主题 · 中/英/日 · 字号 · 发送键 · 节点管理）、⌘⇧,（直接打开 config.toml）、⌘F（无损页内查找）、Quick Look 产物空格预览、后台失焦审批通知以及 Keychain Dotfiles 无密钥配置模式。
SettingsModal 底部版本与更新栏集成：
在 SettingsModal 底部展示 Dermes v1.0.0 · MIT、[检查更新] 按钮与可选的 每 7 天静默检查一次更新 复选框（默认关闭，上次检查结果缓存在 localStorage 的 dermes_update_check_v1）。
第四部分：v1.0.0 正式版 10 项终验标准（AC-V10-01 ～ AC-V10-10）
AC-V10-01（默认零钥匙串打扰）：未开启 credential_store = "keychain" 的现有节点启动、收发消息、探活与切换分身全程对 CredentialVault 调用次数为 0。
AC-V10-02（钥匙串双向无损迁移与 Dotfiles 净化）：对含 api_key 与 2 个 bot_keys 的节点执行"迁入钥匙串"，断言磁盘 config.toml 中 api_key == ""、bot_keys 消失、credential_store == "keychain"；再执行"迁回配置文件"，断言磁盘 0600 config.toml 完整恢复全部密钥且 MemoryVault 条目已清理。
AC-V10-03（钥匙串模式下的 Markdown 导出脱敏）：节点处于 credential_store = "keychain"（磁盘 config.toml 无明文密钥）时执行 /export，对话正文与标题中出现的真实 api_key 与 bot_keys（含 Markdown 转义形式）依然 100% 被替换为 [redacted]。
AC-V10-04（默认零后台更新联网）：未点击 [检查更新] 且未开启自动检查开关时，启动应用并正常聊天全程不发起任何对 api.github.com 的请求。
AC-V10-05（SemVer 比较与非官方链接拦截）：is_newer_version("1.0.0", "1.0.1") == true、is_newer_version("1.0.0", "1.0.0-rc.2") == false；Mock GitHub API 若返回非 https://github.com/Arismemo/Dermes/releases/ 开头的 html_url 被后端直接拒绝报错。
AC-V10-06（Homebrew Cask 生成与篡改拦截）：对模拟 SHA256SUMS.txt 运行 scripts/render_homebrew_cask.py 准确生成含双架构 sha256、postflight xattr 与 zap 的 dermes.rb；喂入残缺哈希或相同双架构哈希时以非 0 退出码拒绝。
AC-V10-07（三语 README 链接与锚点完整性）：README.md、README.zh-CN.md、README.ja.md 均存在且互链路径、图片引用路径 100% 真实存在无死链。
AC-V10-08（四处版本号 1.0.0 严格一致）：package.json、src-tauri/Cargo.toml、src-tauri/tauri.conf.json 与 CHANGELOG.md 顶栏发布条目全部对齐为 1.0.0。
AC-V10-09（全量自动化测试大满贯）：cargo check --all-targets、cargo test、npm test、npx tsc --noEmit && npm run build、python3 tests/run_all.py 全部一次全绿通过。
AC-V10-10（正式版双架构打包与严格签名验证）：npm run tauri build 产出的 Dermes_1.0.0 .app 与 .dmg 通过 codesign --verify --deep --strict 与 hdiutil verify。
第五部分：直接复制给 GPT-6.3 Astra 的 v1.0.0 封板启动提示词

将本文档导出保存为仓库内的 docs/21-V100-KEYCHAIN-RELEASE.md 后，在 v0.8.0 完成后直接复制以下指令发给 gpt-6.3-astra：v0.8.0 macOS 原生体感精修已验收通过。现在请完整阅读 docs/21-V100-KEYCHAIN-RELEASE.md，严格遵守第 0 节的 8 条正式版铁律（R1 ～ R8），串行执行 Milestone 20 → Milestone 21 → Milestone 22 完成 Dermes v1.0.0 正式版封板：

M20（可选 macOS 钥匙串凭据托管）：在 Cargo.toml 按 cfg(target_os = "macos") 引入 security-framework = "3"，新建 src-tauri/src/keychain.rs（实现 MacOsKeychainVault + 单元测试隔离的 MemoryVault + 进程内缓存 KeychainManager），支持在 SettingsModal -> 节点与高级 将节点凭据在 配置文件 (0600) 与 macOS 钥匙串 (适合 Dotfiles) 之间双向原子迁移，并确保钥匙串模式下 archive.rs 导出脱敏依然 100% 生效；
M21（隐私优先更新检查与 Homebrew Cask 流水线）：新建 src-tauri/src/updater.rs（默认零联网，仅在 SettingsModal 手动点击或用户显式开启每 7 天检查时查询官方 GitHub Release API 并强校验域名），编写 scripts/render_homebrew_cask.py 并升级 .github/workflows/release.yml 自动产出 dermes.rb 及可选同步 Arismemo/homebrew-tap；
M22（三语文档体系与 v1.0.0 终验封板）：同步更新 README.md、README.zh-CN.md 并新增 README.ja.md，将 package.json、src-tauri/Cargo.toml、src-tauri/tauri.conf.json 与 CHANGELOG.md 统一推进至 1.0.0。

补齐 keychain.rs、updater.rs、render_homebrew_cask.py 单测与 SettingsModal 浏览器回归断言，完整跑通 cargo check --all-targets、cargo test、npm test、npx tsc --noEmit && npm run build、python3 tests/run_all.py 与 npm run tauri build，逐项核验 AC-V10-01 ～ AC-V10-10 全部通过后提交最终 v1.0.0 交付报告。