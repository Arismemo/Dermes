"""Homebrew cask rendering. Standard library only: python3 tests/test_render_homebrew_cask.py"""
from pathlib import Path
from tempfile import TemporaryDirectory
from textwrap import dedent
import subprocess
import sys
import unittest

SCRIPT = Path(__file__).resolve().parent.parent / "scripts" / "render_homebrew_cask.py"
ARM = "0123456789abcdef" * 4
INTEL = "fedcba9876543210" * 4


def sums(arm=ARM, intel=INTEL, version="1.0.0"):
    return (f"{arm}  Dermes_{version}_aarch64.dmg\n"
            f"{intel}  Dermes_{version}_x86_64.dmg\n"
            f"{'a' * 64}  Dermes_{version}_aarch64.app.tar.gz\n"
            f"{'b' * 64}  Dermes_{version}_x86_64.app.tar.gz\n")


class RenderCaskTest(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.sums = Path(folder.name) / "SHA256SUMS.txt"
        self.cask = Path(folder.name) / "out" / "dermes.rb"

    def run_script(self, *args):
        return subprocess.run([sys.executable, str(SCRIPT), *map(str, args)], capture_output=True, text=True)

    def render(self, text, version="1.0.0"):
        self.sums.write_text(text, encoding="utf-8")
        return self.run_script(version, self.sums, self.cask)

    def assert_rejected(self, result, message):
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn(message, result.stderr)
        self.assertNotIn("Traceback", result.stderr)
        self.assertFalse(self.cask.exists())

    def test_release_stages_cask_and_only_syncs_after_publication(self):
        workflow = (SCRIPT.parents[1] / ".github/workflows/release.yml").read_text(encoding="utf-8")
        draft, sync = workflow.split("\n  sync-tap:\n")
        self.assertIn('scripts/render_homebrew_cask.py "$VERSION" out/SHA256SUMS.txt out/dermes.rb', draft)
        self.assertIn("out/dermes.rb", draft.split("files: |")[-1])
        self.assertIn("types: [published]", draft)
        self.assertIn("github.event_name == 'release'", sync)
        self.assertIn("secrets.HOMEBREW_TAP_TOKEN", sync)
        self.assertIn('credential.helper="$helper"', sync)
        script = dedent(sync.split("run: |\n", 1)[1])
        for token, expected in (("", "unset"), ("test-only", "unavailable")):
            with self.subTest(expected=expected):
                result = subprocess.run(
                    ["bash", "-eu", "-c", script], cwd=self.sums.parent, capture_output=True, text=True,
                    env={"PATH": "/usr/bin:/bin", "TAP_TOKEN": token, "TAG": "v1.2.0",
                         "TAP_URL": str(self.sums.parent / "missing"), "RUNNER_TEMP": str(self.sums.parent)},
                )
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertIn(expected, result.stdout)
                self.assertNotIn("test-only", result.stdout + result.stderr)

    def test_renders_the_cask(self):
        result = self.render(sums())
        self.assertEqual(result.returncode, 0, result.stderr)
        text = self.cask.read_text(encoding="utf-8")
        for expected in (
            'cask "dermes" do\n',
            'arch arm: "aarch64", intel: "x86_64"\n',
            'version "1.0.0"\n',
            f'sha256 arm:   "{ARM}",\n         intel: "{INTEL}"\n',
            'url "https://github.com/Arismemo/Dermes/releases/download/'
            'v#{version}/Dermes_#{version}_#{arch}.dmg"\n',
            'name "Dermes"\n',
            'desc "',
            'homepage "https://github.com/Arismemo/Dermes"\n',
            'depends_on macos: :big_sur\n',
            'app "Dermes.app"\n',
            'postflight_steps do\n    run "/usr/bin/xattr",\n',
            'args:         ["-dr", "com.apple.quarantine", "{{appdir}}/Dermes.app"]',
            'zap trash: "~/.config/dermes"\n',
        ):
            self.assertIn(expected, text)
        self.assertNotIn("@", text)
        self.assertTrue(text.endswith("\nend\n"))

    def test_accepts_a_prerelease_and_binary_mode_checksums(self):
        result = self.render(sums(version="1.0.0-beta.1").replace("  ", " *"), "1.0.0-beta.1")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('version "1.0.0-beta.1"\n', self.cask.read_text(encoding="utf-8"))

    def test_rejects_a_missing_entry(self):
        for name in ("aarch64.dmg", "x86_64.dmg"):
            with self.subTest(name):
                text = "".join(line for line in sums().splitlines(True) if name not in line)
                self.assert_rejected(self.render(text), f"no checksum entry for Dermes_1.0.0_{name}")

    def test_rejects_checksums_of_another_version(self):
        self.assert_rejected(self.render(sums(version="0.9.0")), "no checksum entry")

    def test_rejects_malformed_digests(self):
        for label, digest in (("truncated", ARM[:-1]), ("too long", ARM + "0"),
                              ("uppercase", ARM.upper()), ("not hex", "g" + ARM[1:])):
            for arch in ("arm", "intel"):
                with self.subTest(label, arch=arch):
                    self.assert_rejected(self.render(sums(**{arch: digest})), "not 64 lowercase hex")

    def test_rejects_identical_digests(self):
        self.assert_rejected(self.render(sums(intel=ARM)), "same checksum")

    def test_rejects_conflicting_entries(self):
        self.assert_rejected(self.render(sums() + sums(arm="c" * 64)), "conflicting checksum entries")

    def test_rejects_a_bad_version(self):
        # The checksum file names the same version, so only the version check can reject it.
        for version in ("", "1.0", "v1.0.0", "1.0.0-", "1.0.0 ", "1.0.0\n", '1.0.0"', "1.0.0-#{x}", "../1.0.0"):
            with self.subTest(version):
                self.assert_rejected(self.render(sums(version=version), version), "invalid version")

    def test_rejects_an_unreadable_checksum_file(self):
        self.assert_rejected(self.run_script("1.0.0", self.sums, self.cask), "error:")

    def test_wrong_argument_count_prints_usage(self):
        result = self.run_script("1.0.0")
        self.assertEqual(result.returncode, 2)
        self.assertIn("usage:", result.stderr)


if __name__ == "__main__":
    unittest.main()
