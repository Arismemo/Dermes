//! 后台通知与 `dermes://` 深度链接。
//!
//! 链接来自网页或别的应用，这里只排队，不解析也不执行。队列是唯一的来源：
//! 事件只告诉前端"有新链接了"，不带内容，所以同一条链接不会处理两次，冷启动时也不会丢。
use std::sync::{Arc, Mutex, PoisonError};

use tauri::{AppHandle, Manager, State, UserAttentionType};
use tauri_plugin_notification::NotificationExt;

use crate::AppState;

const MAX_TITLE_CHARS: usize = 64;
const MAX_BODY_CHARS: usize = 140;
const MAX_PENDING_LINKS: usize = 8;
/// 4,000 个表情经过百分号编码约 48 KB
#[cfg(any(target_os = "macos", test))]
const MAX_LINK_BYTES: usize = 64 * 1024;

static PENDING_LINKS: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// 把能识别的链接排进队列，返回是否收下了至少一条。队列满了不再收，先到的不会被挤掉。
#[cfg(any(target_os = "macos", test))]
fn enqueue(queue: &mut Vec<String>, urls: &[url::Url]) -> bool {
    let before = queue.len();
    let known = urls.iter().filter(|url| {
        matches!(url.scheme(), "dermes" | "hermes") && url.as_str().len() <= MAX_LINK_BYTES
    });
    queue.extend(known.take(MAX_PENDING_LINKS.saturating_sub(before)).map(|url| url.to_string()));
    queue.len() > before
}

/// 系统用 `dermes://` 或 `hermes://` 链接唤起应用时调用。
#[cfg(target_os = "macos")]
pub(crate) fn opened(app: &AppHandle, urls: Vec<url::Url>) {
    use tauri::Emitter;
    let queued = enqueue(&mut PENDING_LINKS.lock().unwrap_or_else(PoisonError::into_inner), &urls);
    // 冷启动时窗口可能还没建好，前端挂载后会自己来取
    let Some(window) = app.get_webview_window("main").filter(|_| queued) else { return };
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
    let _ = window.emit("dermes://deep-link", ());
}

/// 取走全部排队的链接。取过就没有了。
#[tauri::command]
pub(crate) fn take_pending_deep_links() -> Vec<String> {
    std::mem::take(&mut *PENDING_LINKS.lock().unwrap_or_else(PoisonError::into_inner))
}

/// 看不见、或能改变显示顺序的字符，会让通知显示的内容和实际的不一样
fn is_hidden(c: char) -> bool {
    c.is_control()
        || matches!(c, '\u{ad}' | '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}')
}

/// 先去掉隐藏字符，再脱敏，最后截断。顺序不能换：
/// 夹着控制字符的密钥认不出来，截成半截的密钥也认不出来。
fn notification_text(raw: &str, limit: usize, redact: impl Fn(&str) -> String) -> String {
    let visible: String = raw.chars().filter(|c| !is_hidden(*c)).collect();
    let safe = redact(&visible);
    let safe = safe.trim();
    if safe.chars().count() <= limit {
        return safe.to_owned();
    }
    let mut short: String = safe.chars().take(limit - 1).collect();
    short.push('…');
    short
}

/// 窗口在后台时发一条系统通知，返回是否真的发了。前端已经判断过一次焦点，这里再核对一遍。
#[tauri::command]
pub(crate) async fn notify_background_event(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    title: String,
    body: String,
    urgent: bool,
) -> Result<bool, String> {
    let window = app.get_webview_window("main").ok_or("主窗口不存在")?;
    if window.is_focused().unwrap_or(false) {
        return Ok(false);
    }
    // 顺带刷新配置。读不出来就用内存里的上一份，等待审批的通知不能因此丢掉
    let _ = crate::active_profile(&state).await;
    let profiles = state.config.lock().await.profiles.clone();
    let redact = |text: &str| profiles.iter().fold(text.to_owned(), |text, profile| profile.redact(&text));
    let title = notification_text(&title, MAX_TITLE_CHARS, redact);
    let body = notification_text(&body, MAX_BODY_CHARS, redact);
    // 读配置期间用户可能已经切回来了
    if window.is_focused().unwrap_or(false) {
        return Ok(false);
    }
    if urgent {
        let _ = window.request_user_attention(Some(UserAttentionType::Informational));
    }
    app.notification()
        .builder()
        .title(title)
        .body(body)
        .show()
        .map_err(|err| format!("通知没有发出：{err}"))?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn urls(raw: &[&str]) -> Vec<url::Url> {
        raw.iter().map(|raw| url::Url::parse(raw).unwrap()).collect()
    }

    #[test]
    fn only_the_two_schemes_are_queued_in_order() {
        let mut queue = Vec::new();
        assert!(!enqueue(&mut queue, &urls(&["https://example.com", "file:///etc/hosts", "dermesx://new"])));
        assert!(queue.is_empty());
        assert!(enqueue(&mut queue, &urls(&[
            "dermes://chat?space=coder&draft=%E4%BD%A0",
            "https://example.com",
            "HERMES://skill/install?identifier=official%2Fresearch%2Farxiv",
        ])));
        assert_eq!(queue, [
            "dermes://chat?space=coder&draft=%E4%BD%A0",
            "hermes://skill/install?identifier=official%2Fresearch%2Farxiv",
        ]);
    }

    #[test]
    fn the_queue_is_bounded_and_keeps_the_first_links() {
        let mut queue = Vec::new();
        let flood: Vec<_> = (0..50).map(|n| url::Url::parse(&format!("dermes://chat?draft={n}")).unwrap()).collect();
        assert!(enqueue(&mut queue, &flood));
        assert_eq!(queue.len(), MAX_PENDING_LINKS);
        assert_eq!(queue[0], "dermes://chat?draft=0");
        assert!(!enqueue(&mut queue, &flood));
        assert_eq!(queue.len(), MAX_PENDING_LINKS);

        let mut queue = Vec::new();
        let longest = format!("dermes://chat?draft={}", "%F0%9F%98%80".repeat(4000));
        let oversized = format!("dermes://chat?draft={}", "a".repeat(MAX_LINK_BYTES));
        assert!(enqueue(&mut queue, &urls(&[&oversized, &longest])));
        assert_eq!(queue, [longest]);
    }

    #[test]
    fn links_are_handed_out_once() {
        enqueue(&mut PENDING_LINKS.lock().unwrap(), &urls(&["dermes://settings"]));
        assert_eq!(take_pending_deep_links(), ["dermes://settings"]);
        assert!(take_pending_deep_links().is_empty());
    }

    #[test]
    fn notification_text_is_stripped_redacted_then_cut() {
        let redact = |text: &str| text.replace("sk-secret", "[redacted]");
        assert_eq!(notification_text(" @coder\n\u{1b}[31m\u{202e}ok\u{0} ", 64, redact), "@coder[31mok");
        // 控制字符夹在密钥中间也认得出来
        assert_eq!(notification_text("key sk-\u{7}sec\u{200b}ret", 64, redact), "key [redacted]");
        // 密钥跨过截断位置时不会留下半截
        let text = notification_text(&format!("{}sk-secret", "x".repeat(60)), 64, redact);
        assert_eq!(text, format!("{}[re…", "x".repeat(60)));
        assert_eq!(text.chars().count(), 64);
        assert_eq!(notification_text(&"字".repeat(140), MAX_BODY_CHARS, redact), "字".repeat(140));
        assert_eq!(notification_text(&"字".repeat(141), MAX_BODY_CHARS, redact).chars().count(), 140);
    }
}
