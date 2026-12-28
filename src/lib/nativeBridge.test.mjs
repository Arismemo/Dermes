import test from "node:test";
import assert from "node:assert/strict";
import { extractCandidateArtifactPaths as extract } from "./nativeBridge.ts";

const call = (args, output, status = "done") =>
  ({ callId: "c", name: "tool", arguments: args, output, status });

test("正文里的绝对路径和计划文件按出现顺序取出", () => {
  assert.deepEqual(
    extract("图在 /Users/me/out/chart.png，计划见 `.hermes/plans/p1.md`，数据在 ~/data.csv 和 /tmp/a.tar.gz."),
    ["/Users/me/out/chart.png", ".hermes/plans/p1.md", "~/data.csv", "/tmp/a.tar.gz"]
  );
  assert.deepEqual(extract("/var/folders/xx/T/a.pdf\n/private/tmp/b.pdf"), ["/var/folders/xx/T/a.pdf", "/private/tmp/b.pdf"]);
});

test("中文文件名和紧挨着的中文标点", () => {
  for (const [text, path] of [
    ["已保存到/Users/me/网络拓扑图.png。", "/Users/me/网络拓扑图.png"],
    ["路径：/tmp/报告/季度总结.md；请查看", "/tmp/报告/季度总结.md"],
    ["路径:/tmp/报告.md", "/tmp/报告.md"],
    ["/tmp/图表.png已生成", "/tmp/图表.png"],
    ["计划写在 .hermes/plans/重构方案.md（共三步）", ".hermes/plans/重构方案.md"],
    ["“/tmp/图 表.png”", "/tmp/图 表.png"],
  ]) assert.deepEqual(extract(text), [path], text);
});

test("定界的路径可以带空格，命令行不会并成一条", () => {
  for (const [text, paths] of [
    ["`/Users/me/My Report (1).pdf`", ["/Users/me/My Report (1).pdf"]],
    ["[报告](</Users/me/My Report.pdf>)", ["/Users/me/My Report.pdf"]],
    ["[报告](/Users/me/report.pdf)", ["/Users/me/report.pdf"]],
    ["**/tmp/a.png**", ["/tmp/a.png"]],
    ["file:///Users/me/a%20b.png", ["/Users/me/a b.png"]],
    ["MEDIA:/tmp/voice.mp3", ["/tmp/voice.mp3"]],
    ["`/tmp/run.py --out /tmp/b.png`", ["/tmp/run.py", "/tmp/b.png"]],
    ["open /tmp/My\\ File.txt", ["/tmp/My File.txt"]],
    ["/tmp/main.ts:42", ["/tmp/main.ts"]],
  ]) assert.deepEqual(extract(text), paths, text);
});

test("网址、远端地址、目录和不能预览的文件不算候选", () => {
  for (const text of [
    "https://example.com/Users/me/a.png", "https://example.com/tmp/a.png", "scp host:/tmp/a.png .",
    "project/tmp/a.png", "/Users/me/out/", "/Users/me/v1.0", "/etc/hosts.txt", "/tmp/../etc/a.png",
    "`/tmp/x/../a.png`", "/tmp/a.sh", "/tmp/A.APP", "/tmp/.env", "/tmp/server.PEM", ".hermes/config.yaml",
    "file:///tmp/%E0%A4%A.png", "",
  ]) assert.deepEqual(extract(text), [], text);
});

test("工具结果从 JSON 里解开，正文优先，未完成的调用不看", () => {
  const calls = [
    call('{"path":"/tmp/\\u62a5\\u544a final.md"}', JSON.stringify({ output: "wrote /tmp/x.csv\nDone", files: ["/tmp/y.csv"] })),
    call("{}", "saved /tmp/plain.txt"),
    call('{"path":"/tmp/running.txt"}', undefined, "running"),
  ];
  assert.deepEqual(extract("", calls), ["/tmp/报告 final.md", "/tmp/x.csv", "/tmp/y.csv", "/tmp/plain.txt"]);
  assert.equal(extract("见 /tmp/answer.md", calls)[0], "/tmp/answer.md");
  assert.deepEqual(extract("", [call("{}", undefined), calls[2]]), []);
});

test("去重，最多四条", () => {
  assert.deepEqual(extract("/tmp/a.md /tmp/a.md `/tmp/a.md` /tmp/b.md"), ["/tmp/a.md", "/tmp/b.md"]);
  assert.equal(extract(Array.from({ length: 9 }, (_, i) => `/tmp/${i}.md`).join("\n")).length, 4);
});

test("很长的输出不会拖住界面", () => {
  for (const chunk of ["/tmp/", "中/tmp/a", "`/tmp/a ", "/tmp/a.b", "\"~/"]) {
    const start = performance.now();
    extract("", [call("{}", chunk.repeat(400_000 / chunk.length))]);
    const elapsed = performance.now() - start;
    assert.ok(elapsed < 1500, `${chunk}: ${elapsed}`);
  }
});
