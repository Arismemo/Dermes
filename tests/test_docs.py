"""Links in the READMEs and the guides, matching content in three languages, and one version number everywhere.
Standard library only: python3 tests/test_docs.py"""
from pathlib import Path
import json
import re
import unittest

ROOT = Path(__file__).resolve().parents[1]
READMES = ("README.md", "README.zh-CN.md", "README.ja.md")
# Written for contributors. Links in them are relative to the document, which may sit in a folder
GUIDES = ("ARCHITECTURE.md", "GOVERNANCE.md", "DESIGN.md", "ROADMAP.md", "CODE_OF_CONDUCT.md",
          ".github/SUPPORT.md", "docs/development/README.md", "docs/development/demo.md",
          "docs/development/testing.md", "docs/development/collaboration-audit.md")
FENCE = re.compile(r"^```.*?^```$", re.S | re.M)


def read(name):
    return (ROOT / name).read_text(encoding="utf-8")


def anchors(text):
    """Heading anchors as GitHub builds them."""
    found = set()
    for heading in re.findall(r"^#{1,6} +(.+?)\s*$", FENCE.sub("", text), re.M):
        plain = re.sub(r"\[([^\]]*)\]\([^)]*\)|[`*]", r"\1", heading).lower()
        found.add(re.sub(r"[^\w\- ]", "", plain).replace(" ", "-"))
    return found


def targets(text):
    text = FENCE.sub("", text)
    return re.findall(r"\]\(([^)\s]+)\)", text) + re.findall(r'(?:src|srcset|href)="([^"]+)"', text)


def section(text, number):
    """The text of the nth second-level section."""
    return re.split(r"^## ", FENCE.sub("", text), flags=re.M)[number]


class DocsTest(unittest.TestCase):
    def test_local_links_images_and_anchors_exist(self):
        for name in (*READMES, "CONTRIBUTING.md", "SECURITY.md", *GUIDES):
            text = read(name)
            for target in targets(text):
                if re.match(r"[a-z]+:", target):
                    continue
                path, _, anchor = target.partition("#")
                # A link is relative to its document, which may sit in a folder
                linked = ((ROOT / name).parent / (path or Path(name).name)).relative_to(ROOT)
                with self.subTest(name, target=target):
                    self.assertTrue((ROOT / linked).exists())
                    if anchor:
                        self.assertIn(anchor, anchors(read(str(linked))))

    def test_every_readme_links_to_the_others(self):
        for name in READMES:
            header = read(name).split("</div>")[0]
            for other in READMES:
                with self.subTest(name, other=other):
                    self.assertEqual(f"]({other})" in header, other != name)

    def test_the_readmes_have_the_same_structure(self):
        def outline(text):
            return re.findall(r"^#+(?= )", FENCE.sub("", text), re.M)

        def images(text):
            return re.findall(r"assets/screenshots/[\w-]+\.jpg", text)

        def rows(text):
            return len(re.findall(r"^\|", text, re.M))

        english = read(READMES[0])
        for name in READMES[1:]:
            text = read(name)
            with self.subTest(name):
                self.assertEqual(outline(text), outline(english))
                self.assertEqual(images(text), images(english))
                self.assertEqual(rows(text), rows(english))

    def test_the_readmes_name_the_same_shortcuts_and_commands(self):
        def shortcuts(text):
            return sorted(set(re.findall(r"⌘⇧?[A-Z1-9,]", text)))

        english = shortcuts(read(READMES[0]))
        for key in ("⌘,", "⌘⇧,", "⌘F", "⌘⇧E"):
            self.assertIn(key, english)
        for name in READMES:
            text = read(name)
            with self.subTest(name):
                self.assertEqual(shortcuts(text), english)
                for needed in ("brew install --cask arismemo/tap/dermes", "brew upgrade --cask arismemo/tap/dermes",
                               "shasum -a 256 -c SHA256SUMS.txt", 'credential_store = "keychain"', "keychain_bots",
                               "dermes://chat", "hermes://skill/install", "tests/run_all.py"):
                    self.assertIn(needed, text)

    def test_one_version_number(self):
        version = json.loads(read("package.json"))["version"]
        lock = json.loads(read("package-lock.json"))
        self.assertEqual([lock["version"], lock["packages"][""]["version"]], [version] * 2)
        self.assertEqual(json.loads(read("src-tauri/tauri.conf.json"))["version"], version)
        self.assertEqual(re.search(r'^version = "(.+)"$', read("src-tauri/Cargo.toml"), re.M)[1], version)
        self.assertIn(f'name = "dermes"\nversion = "{version}"\n', read("src-tauri/Cargo.lock"))
        self.assertEqual(re.search(r"^## (\d\S*) - \d{4}-\d\d-\d\d$", read("CHANGELOG.md"), re.M)[1], version)


if __name__ == "__main__":
    unittest.main()
