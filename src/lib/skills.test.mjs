import test from "node:test";
import assert from "node:assert/strict";
import { parseSlashCommand } from "./composerInput.ts";
import {
  activeSkillsForCompletion,
  filterManagedSkills,
  normalizeSkillInstallTarget,
  composeLearnDraft,
  appendSkillDraft,
  buildDefaultSkillMarkdown,
  inspectSkillFrontmatter,
} from "./skills.ts";

test("AC-S01 only skill management and bare learn are client actions", () => {
  assert.deepEqual(parseSlashCommand("/skills"), { kind: "skills" });
  assert.deepEqual(parseSlashCommand("/skills manage"), { kind: "skills" });
  assert.deepEqual(parseSlashCommand("/skills install official/research/arxiv"), {
    kind: "skills",
    installTarget: "official/research/arxiv",
  });
  assert.deepEqual(parseSlashCommand("/learn"), { kind: "learn-sheet" });
  for (const s of [
    "/learn https://docs.rs",
    "/learn 刚才的部署步骤",
    "/plan 重构导航",
    "/github fix #42",
    "/github /tdd 修 bug",
    "/a /b /c /d /e  chain",
    "/skills search tools",
    "/skills install",
    "/skills manage more",
  ])
    assert.equal(parseSlashCommand(s), null, s);
  assert.deepEqual(parseSlashCommand("/m foo"), { kind: "compute", query: "foo" });
  assert.deepEqual(parseSlashCommand("/e high"), { kind: "effort", rawLevel: "high" });
});
test("AC-S02 decode once, reject obsolete, ambiguous and unsafe install input", () => {
  const parse = normalizeSkillInstallTarget;
  assert.deepEqual(parse("hermes://skill/install?identifier=official%2Fsecurity%2F1password"), {
    ok: true,
    identifier: "official/security/1password",
  });
  for (const id of ["user/repo/name", "official/research/arxiv", "https://example.com/SKILL.md"])
    assert.equal(parse(id).identifier, id);
  for (const id of [
    "clawhub/foo/bar",
    "-rf",
    "-f/user/repo",
    "../a/b",
    "owner/repo/../skill",
    "owner/repo/s --force",
    "hermes://skill/install?identifier=CLAWHub%2Ffoo%2Fbar",
    "hermes://bad/install?identifier=a/b/c",
    "hermes://skill/install?identifier=clawhub%252Ffoo%252Fbar",
    "https://user:pass@example.com/SKILL.md",
    "https://example.com/SKILL.md?token=fake",
    "http://example.com/SKILL.md",
  ])
    assert.equal(parse(id).ok, false, id);
});
test("AC-S04 completion excludes disabled items, management can restore them", () => {
  const item = {
    name: "ascii-art",
    description: "文字符号",
    category: "creative",
    tags: ["draw"],
    enabled: false,
    sourceKind: "custom",
  };
  const entries = [item, { ...item, name: "github", sourceKind: "bundled", enabled: true }];
  assert.deepEqual(
    activeSkillsForCompletion(entries).map((x) => x.name),
    ["github"],
  );
  for (const q of ["ASCI", "符号", "creative", "draw"])
    assert.deepEqual(filterManagedSkills(entries, q, "disabled"), [item]);
  item.enabled = true;
  assert.deepEqual(
    filterManagedSkills(entries, "", "all").map((x) => x.name),
    ["ascii-art", "github"],
  );
  assert.equal(activeSkillsForCompletion(entries).length, 2);
});
test("AC-S05 YAML, malformed boundaries, Unicode and advisory budget", () => {
  const md = buildDefaultSkillMarkdown("my-flow", "dev", "测".repeat(61));
  assert.equal(inspectSkillFrontmatter(md).description.length, 61);
  assert.equal(inspectSkillFrontmatter(md.replaceAll("\n", "\r\n")).valid, true);
  assert.equal(inspectSkillFrontmatter("---\nname: a\ndescription: |\n  中文\n---\n").description, "中文");
  for (const bad of [
    md.replace("---\n\n#", "---oops\n\n#"),
    md.replace("name: my-flow", "name: Bad"),
    md.replace("description:", "bad:"),
    md.replace("name:", "name: duplicate\nname:"),
    "---\nname: a\n---",
  ])
    assert.equal(inspectSkillFrontmatter(bad).valid, false);
});
test("AC-S07 append an unsent learn instruction to the same slot without losing attachments", () => {
  const draft = { text: "补充说明", textVersion: 10, attachments: [{ name: "a.txt" }], workingDir: "/repo" };
  const next = appendSkillDraft(draft, composeLearnDraft());
  assert.match(next.text, /^补充说明\n\/learn /);
  assert.equal(next.attachments, draft.attachments);
  assert.equal(next.textVersion, 11);
  assert.equal(draft.text, "补充说明");
  assert.equal(composeLearnDraft("  ~/sdk  "), "/learn ~/sdk");
});
