#!/usr/bin/env python3
"""Render the Homebrew cask `dermes.rb` from a release version and its SHA256SUMS.txt."""

from pathlib import Path
import re
import sys

SHA_RE = re.compile(r"[0-9a-f]{64}")
VERSION_RE = re.compile(r"[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?")
# A `sha256sum` line: digest, a space, then a space (text) or an asterisk (binary), then the name.
LINE_RE = re.compile(r"(\S+) [ *](.+)")

CASK = """\
cask "dermes" do
  arch arm: "aarch64", intel: "x86_64"

  version "@VERSION@"
  sha256 arm:   "@ARM_SHA@",
         intel: "@INTEL_SHA@"

  url "https://github.com/Arismemo/Dermes/releases/download/v#{version}/Dermes_#{version}_#{arch}.dmg"
  name "Dermes"
  desc "Desktop client for Hermes Agent"
  homepage "https://github.com/Arismemo/Dermes"

  depends_on macos: ">= :big_sur"

  app "Dermes.app"

  # Release builds are ad-hoc signed and not notarized, so Gatekeeper would block the first launch.
  postflight do
    system_command "/usr/bin/xattr",
                   args: ["-dr", "com.apple.quarantine", "#{appdir}/Dermes.app"],
                   must_succeed: false
  end

  zap trash: "~/.config/dermes"
end
"""


def read_digest(sums: str, name: str) -> str:
    """Return the digest listed for `name`. Digests are not normalized: uppercase is an error."""
    lines = (LINE_RE.fullmatch(line) for line in sums.splitlines())
    digests = {line[1] for line in lines if line and line[2] == name}
    if not digests:
        raise ValueError(f"no checksum entry for {name}")
    if len(digests) > 1:
        raise ValueError(f"conflicting checksum entries for {name}")
    digest = digests.pop()
    if not SHA_RE.fullmatch(digest):
        raise ValueError(f"checksum for {name} is not 64 lowercase hex characters")
    return digest


def render(version: str, sums: str) -> str:
    if not VERSION_RE.fullmatch(version):
        raise ValueError(f"invalid version: {version!r}")
    arm = read_digest(sums, f"Dermes_{version}_aarch64.dmg")
    intel = read_digest(sums, f"Dermes_{version}_x86_64.dmg")
    if arm == intel:
        raise ValueError("the aarch64 and x86_64 images have the same checksum")
    return CASK.replace("@VERSION@", version).replace("@ARM_SHA@", arm).replace("@INTEL_SHA@", intel)


def main(argv: list[str]) -> int:
    if len(argv) != 3:
        print("usage: render_homebrew_cask.py <version> <SHA256SUMS.txt> <out/dermes.rb>", file=sys.stderr)
        return 2
    version, sums_path, out_path = argv[0], Path(argv[1]), Path(argv[2])
    try:
        cask = render(version, sums_path.read_text(encoding="utf-8"))
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(cask, encoding="utf-8")
    except (OSError, ValueError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 1
    print(f"Wrote {out_path} for Dermes {version}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
