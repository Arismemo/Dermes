// 首帧主题初始化。必须是独立文件：CSP 的 script-src 只放行 'self'，内联脚本会被拦截。
// index.html 用不带 defer / async / type=module 的 <script> 同步加载它，首次绘制前主题已经就位。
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
    if (prefs.fontScale === "compact" || prefs.fontScale === "comfortable") {
      root.dataset.fontScale = prefs.fontScale;
    }
  } catch (_) {}
})();
