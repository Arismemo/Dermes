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
]
HAN = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]")
# Match quoted strings first so URLs and comment-like text inside strings survive.
TOKENS = re.compile(
    r'''"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`'''
    r"|(?P<comment>//[^\n]*|/\*[\s\S]*?\*/)"
)


def strip_comments(source):
    def replace(match):
        if match.lastgroup == "comment":
            return "\n" * match[0].count("\n")
        return match[0]

    return TOKENS.sub(replace, source)


# Only these declarations may contain non-UI search terms, language names or parser keys.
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
}


def violations(path, source):
    cleaned = strip_comments(source)
    for pattern in ALLOW.get(path, ()):
        cleaned = re.sub(pattern, lambda m: "\n" * m[0].count("\n"), cleaned, flags=re.M)
    return [f"{path}:{n}: {line.strip()}" for n, line in enumerate(cleaned.splitlines(), 1) if HAN.search(line)]


class I18nCoverageTest(unittest.TestCase):
    def test_no_untranslated_cjk_literals_in_ui_and_hooks(self):
        offenders = []
        for path in SCAN_TARGETS:
            offenders.extend(violations(path.relative_to(ROOT).as_posix(), path.read_text(encoding="utf-8")))
        self.assertFalse(offenders, "Move UI text to src/lib/strings/:\n" + "\n".join(offenders))

    def test_comments_and_allowlist_do_not_hide_ui_text(self):
        source = """// 注释
/* 多行
   注释 */ const url = "https://example.com/中文";
<button>按钮</button>
const message = `first
第二行`;
const other = { compute: "model 模型" };
"""
        errors = violations("src/components/CommandPalette.tsx", source)
        self.assertEqual([error.split(":")[1] for error in errors], ["3", "4", "6", "7"])


if __name__ == "__main__":
    unittest.main()
