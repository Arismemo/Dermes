//! 隐私优先的版本检查。只在用户点了"检查更新"，或自己打开了低频检查时由前端调用。
//! 只查询版本号，不下载也不替换应用。
//!
//! 出错时返回固定的代号，由界面翻译成三种语言，不带服务端的任何文字：
//! `network`、`no_release`、`rate_limited`、`http_<状态码>`、`invalid_response`。
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::sync::{Arc, LazyLock};
use std::time::Duration;
use tauri::State;

use crate::AppState;

const LATEST_RELEASE_API: &str = "https://api.github.com/repos/Arismemo/Dermes/releases/latest";
const RELEASE_PAGE: &str = "https://github.com/Arismemo/Dermes/releases/tag/";
const BREW_UPGRADE: &str = "brew upgrade --cask arismemo/tap/dermes";
const TIMEOUT: Duration = Duration::from_secs(6);
/// 发布说明最长约 125 KB，加上附件列表也远小于这个数
const MAX_BODY_BYTES: usize = 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReleaseCheckResult {
    pub current_version: String,
    pub latest_version: String,
    pub has_update: bool,
    pub release_url: String,
    pub published_at: Option<String>,
    pub brew_upgrade_cmd: &'static str,
}

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    html_url: String,
    published_at: Option<String>,
}

/// `X.Y.Z` 或 `vX.Y.Z`，可带预发布后缀。末位 `true` 是正式版，排在同号的预发布版之后。
/// 与 `src/lib/updateCheck.ts` 的 `parseVersion` 保持一致。
fn parse_version(raw: &str) -> Option<(u32, u32, u32, bool)> {
    static VERSION: LazyLock<Regex> = LazyLock::new(|| {
        let number = "(0|[1-9][0-9]{0,8})";
        Regex::new(&format!(r"^v?{number}\.{number}\.{number}(-[0-9A-Za-z.-]{{1,32}})?$")).unwrap()
    });
    let parts = VERSION.captures(raw)?;
    let number = |index: usize| parts[index].parse().ok();
    Some((number(1)?, number(2)?, number(3)?, parts.get(4).is_none()))
}

fn is_newer_version(current: &str, candidate: &str) -> bool {
    matches!((parse_version(current), parse_version(candidate)), (Some(old), Some(new)) if new > old)
}

/// 链接必须正好是这个标签在官方仓库的发布页。解析后再整体比较，
/// 协议、主机、端口、账号、`..` 和查询参数就都在比较之内，不必逐项检查。
fn official_release_url(raw: &str, tag: &str) -> Option<String> {
    let expected = format!("{RELEASE_PAGE}{tag}");
    (url::Url::parse(raw).ok()?.as_str() == expected).then_some(expected)
}

async fn check_release(
    client: &reqwest::Client,
    api: &str,
    current: &str,
) -> Result<ReleaseCheckResult, String> {
    let network = |_: reqwest::Error| "network".to_string();
    let mut response = client
        .get(api)
        .header("Accept", "application/vnd.github+json")
        .header("User-Agent", format!("Dermes/{current}"))
        .timeout(TIMEOUT)
        .send()
        .await
        .map_err(network)?;
    // 共用的客户端不跟随重定向，3xx 在这里按失败处理，请求不会转去别的主机
    match response.status().as_u16() {
        200 => {}
        404 => return Err("no_release".into()),
        403 | 429 => return Err("rate_limited".into()),
        status => return Err(format!("http_{status}")),
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(network)? {
        if body.len() + chunk.len() > MAX_BODY_BYTES {
            return Err("invalid_response".into());
        }
        body.extend_from_slice(&chunk);
    }
    read_release(&body, current).ok_or_else(|| "invalid_response".into())
}

fn read_release(body: &[u8], current: &str) -> Option<ReleaseCheckResult> {
    let release: Release = serde_json::from_slice(body).ok()?;
    let tag = release.tag_name.as_str();
    parse_version(tag)?;
    Some(ReleaseCheckResult {
        current_version: current.to_owned(),
        latest_version: tag.strip_prefix('v').unwrap_or(tag).to_owned(),
        has_update: is_newer_version(current, tag),
        release_url: official_release_url(&release.html_url, tag)?,
        published_at: release.published_at.filter(|time| time.len() <= 40),
        brew_upgrade_cmd: BREW_UPGRADE,
    })
}

#[tauri::command]
pub(crate) async fn check_app_update(
    state: State<'_, Arc<AppState>>,
) -> Result<ReleaseCheckResult, String> {
    check_release(&state.http_client, LATEST_RELEASE_API, env!("CARGO_PKG_VERSION")).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::Mutex;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    type Log = Arc<Mutex<Vec<String>>>;

    /// 本机端口上的假 GitHub：每个请求都回同一份响应，并记下请求头
    async fn mock(head: &str, body: Vec<u8>) -> (String, Log) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://{}/latest", listener.local_addr().unwrap());
        let response = [format!("HTTP/1.1 {head}\r\nconnection: close\r\n\r\n").into_bytes(), body].concat();
        let log = Log::default();
        let seen = log.clone();
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                let mut request = Vec::new();
                let mut buf = [0u8; 4096];
                while !request.ends_with(b"\r\n\r\n") {
                    match socket.read(&mut buf).await {
                        Ok(n) if n > 0 => request.extend_from_slice(&buf[..n]),
                        _ => break,
                    }
                }
                seen.lock().unwrap().push(String::from_utf8(request).unwrap());
                let _ = socket.write_all(&response).await;
            }
        });
        (address, log)
    }

    async fn check(head: &str, body: impl Into<Vec<u8>>) -> Result<ReleaseCheckResult, String> {
        let (address, log) = mock(head, body.into()).await;
        let result = check_release(&crate::new_http_client(), &address, "1.0.0").await;
        assert_eq!(log.lock().unwrap().len(), 1, "每次检查只发一个请求");
        result
    }

    fn release(tag: &str, url: &str) -> Vec<u8> {
        json!({"tag_name": tag, "html_url": url, "published_at": "2027-01-02T03:04:05Z", "body": "notes"})
            .to_string()
            .into_bytes()
    }

    fn official(tag: &str) -> Vec<u8> {
        release(tag, &format!("{RELEASE_PAGE}{tag}"))
    }

    #[test]
    fn only_a_higher_well_formed_version_is_newer() {
        for (current, candidate) in [
            ("1.0.0", "1.0.1"), ("1.0.0", "v1.0.1"), ("1.9.0", "1.10.0"), ("0.9.9", "1.0.0"),
            ("1.0.0-rc.2", "1.0.0"), ("1.0.0", "1.1.0-rc.1"),
        ] {
            assert!(is_newer_version(current, candidate), "{current} -> {candidate}");
            assert!(!is_newer_version(candidate, current), "{candidate} -> {current}");
        }
        for candidate in [
            "1.0.0", "1.0.0-rc.2", "", "v", "2", "2.0", "2.0.0.0", "vv2.0.0", "V2.0.0", " 2.0.0", "2.0.0\n",
            "+2.0.0", "-2.0.0", "02.0.0", "2.0.x", "2.0.0-", "2.0.0 beta", "2.0.0-a/../b", "２.0.0", "9999999999.0.0",
        ] {
            assert!(!is_newer_version("1.0.0", candidate), "{candidate:?}");
        }
        assert!(!is_newer_version("unknown", "2.0.0"));
    }

    #[tokio::test]
    async fn reports_the_latest_release_and_sends_nothing_personal() {
        let (address, log) = mock("200 OK", official("v1.0.1")).await;
        let result = check_release(&crate::new_http_client(), &address, "1.0.0").await.unwrap();
        assert_eq!(serde_json::to_value(result).unwrap(), json!({
            "currentVersion": "1.0.0", "latestVersion": "1.0.1", "hasUpdate": true,
            "releaseUrl": "https://github.com/Arismemo/Dermes/releases/tag/v1.0.1",
            "publishedAt": "2027-01-02T03:04:05Z",
            "brewUpgradeCmd": "brew upgrade --cask arismemo/tap/dermes",
        }));
        let requests = log.lock().unwrap();
        let mut headers: Vec<_> = requests[0].trim_end().split("\r\n").map(str::to_lowercase).collect();
        assert_eq!(headers.remove(0), "get /latest http/1.1");
        headers.retain(|line| !line.starts_with("host: "));
        headers.sort();
        assert_eq!(headers, ["accept: application/vnd.github+json", "user-agent: dermes/1.0.0"]);
    }

    #[tokio::test]
    async fn same_or_older_release_is_not_an_update() {
        for tag in ["v1.0.0", "1.0.0", "v0.9.0", "v1.0.0-rc.2"] {
            assert!(!check("200 OK", official(tag)).await.unwrap().has_update, "{tag}");
        }
    }

    #[tokio::test]
    async fn links_outside_the_official_release_page_are_rejected() {
        for url in [
            "https://evil.example/Arismemo/Dermes/releases/tag/v1.0.1",
            "https://github.com.evil.example/Arismemo/Dermes/releases/tag/v1.0.1",
            "https://github.com@evil.example/Arismemo/Dermes/releases/tag/v1.0.1",
            "https://user:pass@github.com/Arismemo/Dermes/releases/tag/v1.0.1",
            "https://user@github.com/Arismemo/Dermes/releases/tag/v1.0.1",
            "https://github.com:8443/Arismemo/Dermes/releases/tag/v1.0.1",
            "http://github.com/Arismemo/Dermes/releases/tag/v1.0.1",
            "javascript:alert(1)//github.com/Arismemo/Dermes/releases/tag/v1.0.1",
            "https://github.com/Arismemo/Dermes/releases/../../../other",
            "https://github.com/Arismemo/Dermes/releases/tag/../../../../other",
            "https://github.com/Arismemo/Dermes/releases/tag/%2e%2e/%2e%2e/%2e%2e/%2e%2e/other",
            "https://github.com/Arismemo/Dermes/releases/tag\\..\\..\\..\\..\\other",
            "https://github.com/Arismemo/Dermes/releases/tag/..%2f..%2f..%2fother",
            "https://github.com/Arismemo/Dermes/releases/download/v1.0.1/Dermes.dmg",
            "https://github.com/Arismemo/Dermes/releases/tag/v1.0.2",
            "https://github.com/Arismemo/Dermes/releases/tag/v1.0.1?next=https://evil.example",
            "https://github.com/Arismemo/Dermes/releases/tag/v1.0.1#x",
            "https://github.com/Other/Dermes/releases/tag/v1.0.1",
            "/Arismemo/Dermes/releases/tag/v1.0.1",
            "",
        ] {
            assert_eq!(check("200 OK", release("v1.0.1", url)).await, Err("invalid_response".into()), "{url}");
        }
        // 写法不同但解析后就是官方页面的可以接受，返回的是规范写法
        let found = check("200 OK", release("v1.0.1", "https://GitHub.com:443/Arismemo/Dermes/releases/x/../tag/v1.0.1")).await;
        assert_eq!(found.unwrap().release_url, "https://github.com/Arismemo/Dermes/releases/tag/v1.0.1");
    }

    #[tokio::test]
    async fn redirects_are_never_followed() {
        let (target, reached) = mock("200 OK", official("v9.0.0")).await;
        for status in [301, 302, 303, 307, 308] {
            let result = check(&format!("{status} Moved\r\nlocation: {target}"), "").await;
            assert_eq!(result, Err(format!("http_{status}")));
        }
        assert!(reached.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn oversized_bodies_are_dropped_with_or_without_a_declared_length() {
        let mut body = official("v1.0.1");
        body.resize(MAX_BODY_BYTES, b' ');
        assert!(check("200 OK", body.clone()).await.is_ok(), "正好到上限的可以读");
        body.push(b' ');
        let declared = format!("200 OK\r\ncontent-length: {}", body.len());
        for head in ["200 OK", &declared] {
            assert_eq!(check(head, body.clone()).await, Err("invalid_response".into()));
        }
    }

    #[tokio::test]
    async fn malformed_bodies_are_reported_without_their_text() {
        for body in ["", "<html>secret</html>", "[]", "null", "{}", r#"{"tag_name":"v1.0.1"}"#,
            r#"{"tag_name":7,"html_url":"https://github.com/Arismemo/Dermes/releases/tag/v1.0.1"}"#] {
            assert_eq!(check("200 OK", body).await, Err("invalid_response".into()), "{body}");
        }
        for tag in ["", "nightly", "v1.0", "v1.0.1/../../x"] {
            assert_eq!(check("200 OK", official(tag)).await, Err("invalid_response".into()), "{tag}");
        }
        // 声明的长度没有收全，是连接中断，不是内容有问题
        assert_eq!(check("200 OK\r\ncontent-length: 999", "{").await, Err("network".into()));
    }

    #[tokio::test]
    async fn http_failures_become_short_codes() {
        for (status, code) in [
            (404, "no_release"), (403, "rate_limited"), (429, "rate_limited"),
            (500, "http_500"), (503, "http_503"), (204, "http_204"),
        ] {
            let body = if status == 204 { "" } else { "secret response text" };
            assert_eq!(check(&format!("{status} X"), body).await, Err(code.into()));
        }
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://{}/", listener.local_addr().unwrap());
        drop(listener);
        assert_eq!(check_release(&crate::new_http_client(), &address, "1.0.0").await, Err("network".into()));
    }

    #[tokio::test]
    async fn a_silent_server_times_out() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://{}/", listener.local_addr().unwrap());
        let started = std::time::Instant::now();
        assert_eq!(check_release(&crate::new_http_client(), &address, "1.0.0").await, Err("network".into()));
        assert!((5..9).contains(&started.elapsed().as_secs()), "{:?}", started.elapsed());
    }
}
