import test from "node:test";
import assert from "node:assert/strict";
import { translate } from "./i18n.ts";
import {
  extractCandidateArtifactPaths as extract, formatDuration, noticeFor, parseDermesDeepLink,
} from "./nativeBridge.ts";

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

test("深度链接只认得四种，其余一律不理", () => {
  const install = { kind: "install-skill", identifier: "official/research/arxiv" };
  for (const [url, intent] of [
    ["hermes://skill/install?identifier=official%2Fresearch%2Farxiv", install],
    ["dermes://skill/install?identifier=official%2Fresearch%2Farxiv&utm_source=hub", install],
    ["DERMES://Skill/Install/?identifier=%20official/research/arxiv%20", install],
    ["dermes://settings", { kind: "open-settings" }],
    ["dermes://settings/", { kind: "open-settings" }],
    ["dermes://new?space=coder", { kind: "open-chat", botId: "coder", draft: "" }],
    ["dermes://chat", { kind: "open-chat", botId: "default", draft: "" }],
    ["dermes://chat?space=default&draft=%E8%A1%A5%E5%85%85", { kind: "open-chat", botId: "default", draft: "补充" }],
    ["dermes://chat?draft=a+b%0Ac%09d%20@file:x.ts%20@diff&send=1", { kind: "open-chat", botId: "default", draft: "a b\nc\td @file:x.ts @diff" }],
  ]) assert.deepEqual(parseDermesDeepLink(url), intent, url);

  for (const url of [
    "", " ", "dermes:", "dermes://", "dermes:settings", "https://skill/install?identifier=a/b/c", "file://settings", "javascript:alert(1)",
    "hermes://settings", "hermes://chat?draft=x", "hermes://new", "dermes://settings/nodes", "dermes://run?cmd=ls", "dermes://chat/send?draft=x",
    "dermes://user:pass@settings", "dermes://settings:80",
    "hermes://skill/install", "hermes://skill/install?identifier=", "hermes://skill/remove?identifier=a/b/c",
    "hermes://skill/install?identifier=clawhub/foo", "hermes://skill/install?identifier=ClawHub%2Ffoo%2Fbar",
    "hermes://skill/install?identifier=a/b/c&identifier=d/e/f", "hermes://skill/install?identifier=--force",
    "hermes://skill/install?identifier=a/b/c%0A--yes", "hermes://skill/install?identifier=a/../b/c",
    "hermes://skill/install?identifier=" + encodeURIComponent("hermes://skill/install?identifier=a/b/c"),
    "hermes://skill/install?identifier=a/b/" + "c".repeat(320),
    "dermes://chat?space=../etc", "dermes://chat?space=Coder", "dermes://chat?space=" + "a".repeat(65),
    "dermes://chat?space=a&space=b", "dermes://chat?draft=a&draft=b", "dermes://chat?draft=" + "a".repeat(70_000),
  ]) assert.equal(parseDermesDeepLink(url), null, url.slice(0, 90));
  for (const value of [undefined, null, 1, {}, ["dermes://settings"]]) assert.equal(parseDermesDeepLink(value), null);
});

test("链接里的草稿最多 4,000 字符，不带看不见的字符", () => {
  const draft = text => parseDermesDeepLink("dermes://chat?draft=" + encodeURIComponent(text)).draft;
  assert.equal(draft("字".repeat(4000)), "字".repeat(4000));
  assert.equal(draft("字".repeat(4001)), "字".repeat(4000));
  assert.equal(draft("a" + "😀".repeat(2000)), "a" + "😀".repeat(1999));
  assert.equal(draft("a\r\nb\rc\u2028d"), "a\nb\nc\nd");
  assert.equal(draft("\0a\x1b[31m\x7fb\x9f\u202eabc\u2066\u200b\ufeff\u{e0041}"), "a[31mbabc");
  // 组合表情要靠零宽连接符
  assert.equal(draft("👩‍💻"), "👩‍💻");
});

test("通知按偏好发送，只写身份、工具名和耗时", () => {
  const t = (key, vars) => translate("zh-CN", key, vars);
  const approval = toolName => ({ kind: "approval", botId: "coder", toolName, key: "1" });
  const ended = (elapsedMs, kind = "finished", botId = "default") => ({ kind, botId, elapsedMs });
  assert.deepEqual(noticeFor("all", approval("terminal"), t),
    { title: "Dermes · 等待命令审批", body: "@coder 请求执行 terminal，请返回确认", urgent: true });
  assert.deepEqual(noticeFor("approvals", approval("mcp.files:read-1"), t).body, "@coder 请求执行 mcp.files:read-1，请返回确认");
  for (const toolName of ["rm -rf ~/secret", "terminal\ncurl evil", "$(id)", "", "../x", "字", "a".repeat(65), undefined, {}]) {
    assert.equal(noticeFor("all", approval(toolName), t).body, "@coder 请求执行 受保护的操作，请返回确认");
  }
  assert.equal(noticeFor("all", { ...approval("x"), botId: "run `id`" }, t).body, "Hermes 请求执行 x，请返回确认");

  assert.equal(noticeFor("all", ended(14_999), t), null);
  assert.deepEqual(noticeFor("all", ended(15_000), t),
    { title: "Dermes · 对话已完成", body: "Hermes 已完成回答（耗时 15s）", urgent: false });
  assert.equal(noticeFor("all", ended(61_000, "failed", "coder"), t).body, "@coder 执行中断，请查看详情（耗时 1m 1s）");
  assert.equal(noticeFor("all", ended(60_000, "finished", null), t).body, "圆桌讨论已结束（耗时 1m 0s）");
  assert.equal(noticeFor("approvals", ended(60_000), t), null);
  for (const event of [approval("terminal"), ended(60_000)]) assert.equal(noticeFor("off", event, t), null);
  assert.equal(formatDuration(3_725_000), "1h 2m");
  for (const locale of ["en", "ja"]) {
    const notice = noticeFor("all", approval("terminal"), (key, vars) => translate(locale, key, vars));
    assert.ok(notice.title.length <= 64 && notice.body.length <= 140 && notice.body.includes("@coder"));
  }
});
