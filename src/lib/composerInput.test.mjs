import test from "node:test";
import assert from "node:assert/strict";
import {
  completeSkill,
  matchMentions,
  matchSkills,
  parseSlashCommand,
  skillHintOf,
  skillTokenBefore,
} from "./composerInput.ts";
import { botAccentHex } from "./bots.ts";

const skills = [
  { name: "pdf", description: "Extract text and tables from PDF files", category: "document" },
  { name: "pdf-tools", description: "Merge, split and compress PDFs", category: "document" },
  { name: "web-research", description: "Search the web and summarize findings", category: "research" },
  { name: "vercel-deploy", description: "Deploy a project to Vercel", category: "devops" },
  { name: "xlsx", description: "Work with spreadsheets", category: "document" },
];

test("光标前紧挨着一个 @词 时才算在点技能", () => {
  assert.deepEqual(skillTokenBefore("帮我 @pd", 6), { start: 3, query: "pd" });
  assert.deepEqual(skillTokenBefore("@", 1), { start: 0, query: "" });
  assert.deepEqual(skillTokenBefore("换个思路\n@pdf-tools 后面", 15), { start: 5, query: "pdf-tools" });
  // 词写完、后面已经有空格：浮层收起
  assert.equal(skillTokenBefore("@pdf ", 5), null);
  assert.equal(skillTokenBefore("@pdf。", 5), null);
  // 邮箱和代码里的 @ 不是在点技能
  assert.equal(skillTokenBefore("a@b", 3), null);
  assert.equal(skillTokenBefore("user@example.com", 17), null);
  assert.equal(skillTokenBefore("", 0), null);
});

test("技能按名字前缀排在前面，其余看名字或简介里有没有", () => {
  assert.deepEqual(matchSkills(skills, "pdf").map((s) => s.name), ["pdf", "pdf-tools"]);
  // 名字中间带 sea 的也能搜到
  assert.deepEqual(matchSkills(skills, "sea").map((s) => s.name), ["web-research"]);
  // 空查询等于列出全部，条数有上限
  assert.deepEqual(matchSkills(skills, "", 3).map((s) => s.name), ["pdf", "pdf-tools", "web-research"]);
  assert.deepEqual(matchSkills(skills, "zzz"), []);
});

test("补全把光标前的 @词 换成完整技能名", () => {
  assert.deepEqual(completeSkill("看 @pd 这里", 5, "pdf-tools"), { text: "看 @pdf-tools  这里", caret: 13 });
  assert.deepEqual(completeSkill("@", 1, "pdf"), { text: "@pdf ", caret: 5 });
  // 光标前没有 @词 时原样返回
  assert.deepEqual(completeSkill("看看这里", 4, "pdf"), { text: "看看这里", caret: 4 });
});

test("消息里点到、而且服务端确实装了的技能才作为提示送出去", () => {
  assert.equal(skillHintOf("用 @pdf 和 @web-research 处理", skills), "pdf web-research");
  // 句末标点不是名字的一部分
  assert.equal(skillHintOf("帮我 @pdf。", skills), "pdf");
  // 没装的、邮箱里的都不算；重复的只算一次
  assert.equal(skillHintOf("@nope a@pdf @pdf @PDF", skills), "pdf PDF");
  assert.equal(skillHintOf("这里没有技能", skills), null);
});

test("斜杠命令只认这几个，其余以 / 开头的内容当普通消息", () => {
  assert.deepEqual(parseSlashCommand("/cwd ~/code/my repo"), { kind: "cwd", path: "~/code/my repo" });
  assert.deepEqual(parseSlashCommand("/cwd"), { kind: "clear-cwd" });
  assert.deepEqual(parseSlashCommand("/jobs"), { kind: "jobs" });
  assert.deepEqual(parseSlashCommand("/model"), { kind: "compute", query: "" });
  assert.deepEqual(parseSlashCommand("/fork"), { kind: "fork" });
  assert.deepEqual(parseSlashCommand("/branch"), { kind: "fork" });
  assert.deepEqual(parseSlashCommand("/"), { kind: "palette" });
  // 大小写不敏感，前后空白不算
  assert.deepEqual(parseSlashCommand("  /CWD   /tmp "), { kind: "cwd", path: "/tmp" });

  assert.equal(parseSlashCommand("/usr/bin/env 是这个路径"), null);
  assert.equal(parseSlashCommand("/cwdx /tmp"), null);
  assert.equal(parseSlashCommand("普通消息"), null);
});

test("专家分身管理与圆桌各有斜杠命令，/new 与 /reset 归成一种", () => {
  assert.deepEqual(parseSlashCommand("/bots"), { kind: "bots" });
  assert.deepEqual(parseSlashCommand("/bot"), { kind: "bots" });
  assert.deepEqual(parseSlashCommand("/AGENTS"), { kind: "bots" });
  assert.deepEqual(parseSlashCommand("/group"), { kind: "group" });
  assert.deepEqual(parseSlashCommand("/roundtable"), { kind: "group" });
  assert.deepEqual(parseSlashCommand(" /New "), { kind: "new-or-reset" });
  assert.deepEqual(parseSlashCommand("/reset"), { kind: "new-or-reset" });
  // 后面还带着别的词的是普通消息，比如在问一个以 /new 开头的东西
  assert.equal(parseSlashCommand("/new-api 的用法"), null);
  assert.equal(parseSlashCommand("/reset password"), null);
  assert.equal(parseSlashCommand("/botsman"), null);
});

const bots = [
  { id: "default", name: "Hermes", description: "默认主控 Agent", isDefault: true, hasSoul: true, busy: false },
  { id: "coder", name: "Rust 架构师", description: "负责并发安全审计", isDefault: false, hasSoul: true, busy: false },
  { id: "reviewer", name: "挑刺员", description: "负责找反例", isDefault: false, hasSoul: true, busy: false },
];

test("敲 @ 时先列专家分身，再列技能；只有一个分身时不列分身", () => {
  // 节点上只有 default：和没有分身功能时完全一样，只有技能
  const onlyDefault = matchMentions([bots[0]], "default", skills, "");
  assert.deepEqual(
    onlyDefault.map((c) => c.kind),
    ["skill", "skill", "skill", "skill", "skill"]
  );
  // 只有一个分身时，哪怕当前不在它那儿，也不把它列成候选
  assert.deepEqual(matchMentions([bots[0]], "ghost", skills, "").map((c) => c.kind), ["skill", "skill", "skill", "skill", "skill"]);

  // 在 default 的对话里敲 @：其他分身排在技能前面，自己不列
  const mixed = matchMentions(bots, "default", skills, "");
  assert.deepEqual(
    mixed.map((c) => `${c.kind}:${c.name}`),
    [
      "bot:coder",
      "bot:reviewer",
      "skill:pdf",
      "skill:pdf-tools",
      "skill:web-research",
      "skill:vercel-deploy",
      "skill:xlsx",
    ]
  );
  assert.equal(mixed[0].label, "Rust 架构师");
  assert.equal(mixed[0].accentHex, botAccentHex("coder"));
  assert.equal(mixed[0].description, "负责并发安全审计");
  // 技能候选不带色点
  assert.equal(mixed[2].accentHex, undefined);

  // 按代号、名字、简介都能搜到分身；在 coder 自己的对话里不列 coder
  assert.deepEqual(matchMentions(bots, "coder", skills, "rev").map((c) => c.name), ["reviewer"]);
  assert.deepEqual(matchMentions(bots, "coder", skills, "挑刺").map((c) => c.name), ["reviewer"]);
  assert.deepEqual(matchMentions(bots, "default", skills, "并发").map((c) => c.name), ["coder"]);
  // 分身和技能一起匹配
  assert.deepEqual(matchMentions(bots, "default", skills, "re").map((c) => c.name), ["reviewer", "pdf-tools", "web-research", "xlsx"]);
});

test("分身再多，@ 浮层里也给技能留位置", () => {
  const many = Array.from({ length: 8 }, (_, i) => ({
    id: `bot${i}`,
    name: `分身${i}`,
    description: "",
    isDefault: false,
    hasSoul: true,
    busy: false,
  }));
  const list = matchMentions([bots[0], ...many], "default", skills, "");
  // 分身最多占 5 个位置，技能至少 3 个，总数不超过上限
  assert.equal(list.filter((c) => c.kind === "bot").length, 5);
  assert.deepEqual(list.filter((c) => c.kind === "skill").map((c) => c.name), ["pdf", "pdf-tools", "web-research"]);
  assert.equal(list.length, 8);
  // 没有简介的分身给一句兜底说明
  assert.equal(list[0].description, "专家分身");
});

test("无参本地面板命令在带额外参数时原样直通，既有带参命令保持契约不变", () => {
  for (const [bare, expectedKind] of [
    ["/ctx", "context"],
    ["/context", "context"],
    ["/export", "export"],
    ["/rollback", "rollback"],
    ["/jobs", "jobs"],
    ["/cron", "jobs"],
    ["/agents", "bots"],
    ["/bots", "bots"],
    ["/bot", "bots"],
    ["/group", "group"],
    ["/roundtable", "group"],
    ["/fork", "fork"],
    ["/branch", "fork"],
    ["/settings", "settings"],
    ["/prefs", "settings"],
  ]) {
    assert.equal(parseSlashCommand(bare)?.kind, expectedKind, bare);
    assert.equal(parseSlashCommand(`${bare} extra-arg`), null, `${bare} extra-arg should pass through`);
  }

  // 既有带参命令契约保持不变
  assert.deepEqual(parseSlashCommand("/cwd /tmp/demo"), { kind: "cwd", path: "/tmp/demo" });
  for (const mode of ["light-neutral", "light-warm", "dark-neutral", "dark-warm"]) {
    assert.deepEqual(parseSlashCommand("/theme " + mode), { kind: "theme", mode });
  }
  assert.deepEqual(parseSlashCommand("/theme dark"), { kind: "theme", mode: "dark" });
  assert.deepEqual(parseSlashCommand("/theme warm"), { kind: "theme", mode: "warm" });
  assert.deepEqual(parseSlashCommand("/theme neutral"), { kind: "theme", mode: "neutral" });
  assert.deepEqual(parseSlashCommand("/theme serif"), { kind: "theme", mode: "serif" });
  assert.deepEqual(parseSlashCommand("/theme editorial"), { kind: "theme", mode: "serif" });
  assert.deepEqual(parseSlashCommand("/theme sans"), { kind: "theme", mode: "sans" });
  assert.deepEqual(parseSlashCommand("/model claude"), { kind: "compute", query: "claude" });
  assert.deepEqual(parseSlashCommand("/e high"), { kind: "effort", rawLevel: "high" });
  assert.deepEqual(parseSlashCommand("/skills install owner/repo/skill"), {
    kind: "skills",
    installTarget: "owner/repo/skill",
  });
  assert.equal(parseSlashCommand("/plan write architecture"), null);
});
