#!/usr/bin/env python3
"""Guard TypeScript strings, template literals and bare JSX text against untranslated Han characters."""
from pathlib import Path
import re
import unittest


ROOT = Path(__file__).resolve().parents[1]
SCAN_TARGETS = [
    ROOT / "src/App.tsx",
    *sorted((ROOT / "src/components").rglob("*.tsx")),
    *sorted((ROOT / "src/components").rglob("*.ts")),
    *sorted((ROOT / "src/hooks").rglob("*.ts")),
    *sorted(p for p in (ROOT / "src/lib").glob("*.ts") if p.name != "i18n.ts"),
]
HAN = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]")
# Match quoted strings, comments, and regex literals (which may contain quotes or backticks like /[*`~]/g)
# so regex literals never swallow following comments while their own CJK characters remain inspectable.
TOKENS = re.compile(
    r'''"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`'''
    r"|(?P<comment>//[^\n]*|/\*[\s\S]*?\*/)"
    r"|(?<=[(\[{=:,;!&|?+\-~*%^])\s*/(?![*/])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n])+/[dgimsuvy]*"
)


def strip_comments(source):
    def replace(match):
        if match.lastgroup == "comment":
            return "\n" * match[0].count("\n")
        return match[0]

    return TOKENS.sub(replace, source)


# Only these declarations may contain non-UI search terms, language names, protocol sentinels,
# model-facing prompts, or internal diff/error parser keys.
ALLOW = {
    "src/components/SettingsModal.tsx": [
        r'^const languages = \{ "zh-CN": "简体中文", en: "English", ja: "日本語" \};$',
    ],
    "src/components/CommandPalette.tsx": [
        r'^const commandAliases: Record<string, string> = \{\n(?:  (?:\w+|"[a-z-]+"): "[^"\n]+",\n)+\};$',
        r'^const effortAliases = \["[^"\n]+"(?:, "[^"\n]+")*\];$',
    ],
    "src/components/RollbackSheet.tsx": [
        r'^  "(?:新增|删除|修改|改名|复制)": "rollback\.(?:added|deleted|modified|renamed|copied)",$',
    ],
    # Non-UI CLI truncation marker detector in tool output parsing.
    "src/lib/agenticDigest.ts": [
        r'^  if \(/\\btruncat\(\?:ed\|ion\)\\b\(\?!\["\'\]\?\\s\*:\\s\*false\)\|截断\|省略\|…\|\\\.\\\.\\\.\\s\*\$/i\.test\(text\)\) return "ran";$',
    ],
    # Legacy HTTP status extractor regex for historical Chinese error prefixes.
    "src/lib/apiErrors.ts": [
        r'^  const legacy = message\.match\(/\(\?:\^\|\\bHTTP\\s\+\|认证失败 \\\(\|（\)\(401\|403\|404\|405\|409\|503\)\\b/i\);$',
    ],
    # Protocol silent sentinel and multi-agent roundtable model prompt (invariant across UI locales).
    "src/lib/bots.ts": [
        r'^  "\[静默\]",$',
        r'^  return \[\n(?:    `[^`\n]+`,\n){4}  \]\.join\("\\n\\n"\);$',
    ],
    # Internal unified-diff status enum keys asserted by rollback.test.mjs (translated in RollbackSheet).
    "src/lib/rollback.ts": [
        r'^  status: "新增" \| "删除" \| "修改" \| "改名" \| "复制";$',
        r'^    const entry: FileDiff = \{ path, status: "修改", binary: false, additions: 0, deletions: 0, lines: \[\] \};$',
        r'^      if \(before === "/dev/null"\) file\.status = "新增";$',
        r'^      if \(after === "/dev/null"\) file\.status = "删除";$',
        r'^      if \(line\.startsWith\("new file mode "\)\) file\.status = "新增";$',
        r'^      if \(line\.startsWith\("deleted file mode "\)\) file\.status = "删除";$',
        r'^        file\.status = line\.startsWith\("rename"\) \? "改名" : "复制";$',
    ],
    # Model-facing continuation instruction and conversation_history attachment note (invariant across UI locales).
    "src/lib/threads.ts": [
        r'^export const CONTINUE_PROMPT = "继续完成上一步数没有做完的部分，从中断的地方接着做";$',
        r'^          \? `\\n（这条消息附带了文件：\$\{message\.attachedFiles\.join\("、"\)\}，内容没有带过来）`$',
    ],
}


def violations(path, source):
    cleaned = strip_comments(source)
    for pattern in ALLOW.get(path, ()):
        cleaned = re.sub(pattern, lambda m: "\n" * m[0].count("\n"), cleaned, flags=re.M)
    return [f"{path}:{n}: {line.strip()}" for n, line in enumerate(cleaned.splitlines(), 1) if HAN.search(line)]


class I18nCoverageTest(unittest.TestCase):
    def test_no_untranslated_cjk_literals_in_ui_hooks_and_lib(self):
        self.assertTrue(any(p.parent == ROOT / "src/lib" for p in SCAN_TARGETS))
        offenders = []
        for path in SCAN_TARGETS:
            offenders.extend(violations(path.relative_to(ROOT).as_posix(), path.read_text(encoding="utf-8")))
        self.assertFalse(offenders, "Move UI text to src/lib/strings/:\n" + "\n".join(offenders))

    def test_comments_regex_backticks_and_allowlist_do_not_hide_ui_text(self):
        source = """// 注释
/* 多行
   注释 */ const url = "https://example.com/中文";
<button>按钮</button>
const message = `first
第二行`;
const other = { compute: "model 模型" };
const stripped = text.replace(/[*`~]/g, "");
// 正则内含单个反引号后，后续中文注释不应误报
const leaked = "未翻译提示";
"""
        errors = violations("src/components/CommandPalette.tsx", source)
        self.assertEqual([error.split(":")[1] for error in errors], ["3", "4", "6", "7", "10"])


if __name__ == "__main__":
    unittest.main()
