import test from "node:test";
import assert from "node:assert/strict";
import {
  completeSkill,
  matchSkills,
  parseSlashCommand,
  skillHintOf,
  skillTokenBefore,
} from "./composerInput.ts";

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
  assert.deepEqual(parseSlashCommand("/model"), { kind: "model" });
  assert.deepEqual(parseSlashCommand("/fork"), { kind: "fork" });
  assert.deepEqual(parseSlashCommand("/branch"), { kind: "fork" });
  assert.deepEqual(parseSlashCommand("/"), { kind: "palette" });
  // 大小写不敏感，前后空白不算
  assert.deepEqual(parseSlashCommand("  /CWD   /tmp "), { kind: "cwd", path: "/tmp" });

  assert.equal(parseSlashCommand("/usr/bin/env 是这个路径"), null);
  assert.equal(parseSlashCommand("/cwdx /tmp"), null);
  assert.equal(parseSlashCommand("普通消息"), null);
});
