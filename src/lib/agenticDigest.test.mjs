import test from "node:test";
import assert from "node:assert/strict";
import { extractLatestThinkingHeadline as headline, extractWalkthroughDigest as digest,
  extractSessionGrantedTools as grants, thinkingWindow } from "./agenticDigest.ts";

test("AC-G05 grants ignore single approvals, rejected requests and records inherited by another branch", () => {
  const session = { toolName: "terminal", resolvedChoice: "session", grantThreadId: "source" };
  const answers = [{ role: "assistant", approvalHistory: [session, session,
    { ...session, toolName: "once", resolvedChoice: "once" }, { ...session, toolName: "pending", sending: true }],
    pendingApproval: { ...session, toolName: "browser" } }];
  assert.deepEqual(grants(answers, "source"), ["terminal", "browser"]);
  assert.deepEqual(grants(answers, "branch"), []);
  assert.deepEqual(grants(answers, "source", "new-session"), []);
  const rebound = [{ role: "assistant", pendingApproval: { ...session, grantSessionId: "old" } }];
  assert.deepEqual(grants(rebound, "source", "new"), []);
});

test("AC-G06 bounded reasoning tail across fences, even when the opener is more than 1200 characters back", () => {
  assert.equal(headline("**first**\n### Next\n```ts\n**not a title**"), "Next");
  assert.equal(headline("~~~\n### ignore\n~~~\n1. **Go on**"), "Go on");
  assert.equal(headline("### past\n" + "x".repeat(1200)), null);
  assert.equal(headline("**" + "长".repeat(90) + "**").length, 38);
  const append = thinkingWindow();
  assert.equal(headline(append("**start**\n``")), "start");
  append("`ts\n" + "x".repeat(4000));
  assert.equal(headline(append("\n### hidden")), null);
  assert.equal(headline(append("\n```\n**end**")), "end");
});

const tool = (name, args, output = "") => ({ name, arguments: JSON.stringify(args), status: "done", output });
const edit = tool("edit_file", { path: "src/a.ts" });
const terminal = (output, command = "cargo test") => tool("terminal", { command }, output);
const answer = (...toolCalls) => ({ role: "assistant", status: "done", toolCalls });
test("AC-G07 completed tools only, no commands inferred from prose, view, failed or unconfirmed writes", () => {
  assert.equal(digest({ ...answer(edit), status: "incomplete" }), null);
  assert.equal(digest(answer({ ...edit, unconfirmed: true }, { ...edit, status: "running" },
    tool("str_replace_editor", { command: "view", path: "ignored" }), { ...edit, output: "error: denied" },
    terminal("PASS", "echo cargo test"), tool("patch", {}))), null);
  assert.deepEqual(digest(answer(edit, edit, terminal("FAILED"), terminal("test result: ok. 1 passed; 0 failed"))),
    { mutatedFiles: ["src/a.ts"], latestVerification: { commandLabel: "cargo test", verdict: "passed" } });
});
test("AC-G07 failure outranks positive markers, ambiguous and truncated output stays neutral", () => {
  const status = text => digest(answer(terminal(text))).latestVerification.verdict;
  for (const failure of ["FAILED", "panicked", "error: nope", "exit code: 2", "exit status 1", '{"exit_code":-9}', "AssertionError"])
    assert.equal(status("test result: ok\n" + failure), "issue", failure);
  for (const output of ["", "0 passed", "unknown", "test result: ok\n[truncated]", "passed…", "not passed", "0 failed", "Finished `test` profile"])
    assert.equal(status(output), "ran", output);
  assert.equal(status("test result: ok"), "passed");
  assert.equal(status("# pass 2\n# fail 0"), "passed");
  assert.equal(status("# pass 3\n# fail 1"), "issue");
});

test("V4A patch headers extract mutated files while failed tools and truncated previews are excluded", () => {
  const v4aPatch = [
    "*** Begin Patch",
    "*** Add File: src/new_feature.ts",
    "+export const x = 1;",
    "*** Update File: src/old.ts",
    "*** Move to: src/renamed.ts",
    "@@",
    "-a",
    "+b",
    "*** Delete File: src/obsolete.ts",
    "*** Move File: docs/a.md -> docs/b.md",
    "*** End Patch",
  ].join("\n");
  assert.deepEqual(
    digest(answer(
      tool("patch", { patch: v4aPatch }, "Success. Updated files."),
      { ...tool("write_file", { path: "src/failed_write.ts" }, "ok"), isError: true },
      { name: "patch", arguments: "*** Update File: src/truncated_preview...", status: "done", output: "ok" },
      { name: "edit_file", arguments: "path=src/not_json_preview.ts", status: "done", output: "ok" },
    )),
    {
      mutatedFiles: ["src/new_feature.ts", "src/renamed.ts", "src/obsolete.ts", "docs/b.md"],
      latestVerification: null,
    }
  );
});
