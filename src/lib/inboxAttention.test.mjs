import test from "node:test";
import assert from "node:assert/strict";
import { buildWorkspaceAttentionMap, higherAttention, evaluateThreadAttention } from "./inboxAttention.ts";
import { parseSlashCommand } from "./composerInput.ts";

const row = (id, patch = {}) => ({ id, profileId: "local", botId: "coder", messages: [], ...patch });
const state = { profileId: "local", streamingThreadId: "active", unreadThreadIds: new Set(["active", "done", "other"]) };

test("AC-G03 blocked > running > unread > idle, independently at each level", () => {
  const pending = row("active", { messages: [{ status: "streaming", pendingApproval: { approvalId: "a" } }] });
  const threads = [row("done"), pending, row("empty"), row("other", { profileId: "remote", botId: "writer" })];
  const map = buildWorkspaceAttentionMap({ ...state, threads, botBusyById: { coder: true } });
  assert.deepEqual({ ...map.byThread }, { active: "blocked", done: "unread" });
  assert.deepEqual({ ...map.bySpace }, { coder: "blocked" });
  pending.messages[0].pendingApproval.resolvedChoice = "once";
  assert.equal(buildWorkspaceAttentionMap({ ...state, threads }).bySpace.coder, "running");
  assert.equal(higherAttention("unread", "running"), "running");
  assert.equal(higherAttention("blocked", "running"), "blocked");
  assert.equal(evaluateThreadAttention({ ...state, thread: row("empty") }), "idle");
});

test("AC-G03 pending recovery and roundtables are scoped, including the reserved bot slug", () => {
  const threads = [
    row("unknown", { pausedUnknown: {} }), row("recovered", { recoveredApprovals: [{}], botId: "roundtables" }),
    row("done", { participantBotIds: ["coder", "writer"] }),
  ];
  const map = buildWorkspaceAttentionMap({ ...state, threads, streamingBotId: "default" });
  assert.deepEqual({ ...map.bySpace }, { coder: "blocked", "bot:roundtables": "blocked", roundtables: "unread", default: "running" });
});

test("AC-G04 only bare commands toggle client mode", () => {
  assert.deepEqual(parseSlashCommand(" /plan  "), { kind: "plan-toggle" });
  assert.deepEqual(parseSlashCommand("/fast"), { kind: "plan-off" });
  for (const text of ["/plan 重构导航", "/plan\nreview", "/fast ship", "/planning"]) assert.equal(parseSlashCommand(text), null);
});
