// 首帧主题与语言初始化。必须是独立文件：CSP 的 script-src 只放行 'self'，内联脚本会被拦截。
// index.html 用不带 defer / async / type=module 的 <script> 同步加载它，首次绘制前主题与 lang 已经就位。
(function () {
  try {
    var prefs = {};
    try { prefs = JSON.parse(localStorage.getItem("dermes_ui_prefs_v1")) || {}; } catch (_) {}
    var theme = prefs.theme === "light" || prefs.theme === "dark" ? prefs.theme : "system";
    var dark = theme === "dark" || (theme === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
    var root = document.documentElement;
    root.dataset.theme = theme;
    root.dataset.surface = prefs.surfaceStyle === "warm" ? "warm" : "neutral";
    root.dataset.typography = prefs.typographyMode === "editorial" ? "editorial" : "sans";
    root.classList.toggle("dark", dark);
    root.style.colorScheme = dark ? "dark" : "light";
    var lang = prefs.language;
    if (lang !== "zh-CN" && lang !== "en" && lang !== "ja") {
      var nav = (typeof navigator !== "undefined" && !navigator.webdriver && navigator.language || "").toLowerCase();
      lang = !nav ? "zh-CN" : nav.indexOf("ja") === 0 ? "ja" : nav.indexOf("en") === 0 ? "en" : nav.indexOf("zh") === 0 ? "zh-CN" : "en";
    }
    root.lang = lang;
    if (prefs.fontScale === "compact" || prefs.fontScale === "comfortable") {
      root.dataset.fontScale = prefs.fontScale;
    }
  } catch (_) {}
})();
