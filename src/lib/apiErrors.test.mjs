import test from "node:test";
import assert from "node:assert/strict";
import {
  apiFailure, classifyApiFailure, completedPairs, failureNotice,
  localizeErrorMessage, localizedErrorText, prepareReadonlyContinuation, requestId,
} from "./apiErrors.ts";
import { translate } from "./i18n.ts";
import { historyTurnsOf, knownReadOnly, needsHistorySeed, normalizeModelOverride, settleTurn } from "./threads.ts";
import { emptyDraft, restoreDraftsFromStorage, serializeDraftsForStorage } from "./drafts.ts";
import { refreshedMessages } from "./sessionHistory.ts";

test("HTTP 状态和机器码优先，409 五类与已受理的 503 分离", () => {
  for (const [code, expected] of [
    ["permission_denied", "readonly_session_409"], ["read_only", "readonly_session_409"],
    ["native_session_refusal", "readonly_session_409"], ["unknown_execution", "unknown_execution_409"],
    ["admission_conflict", "admission_conflict_409"], ["idempotency_key_conflict", "admission_conflict_409"],
    ["session_busy", "session_busy_409"], ["already_running", "session_busy_409"],
    ["run_not_accepting_steer", "steer_too_late_409"], ["steer_not_accepted", "steer_too_late_409"],
  ]) {
    assert.equal(classifyApiFailure(409, " " + code.toUpperCase(), "permission_denied"), expected);
    assert.equal(classifyApiFailure(null, null, "Hermes 返回 HTTP 409: " + code), expected);
    assert.equal(classifyApiFailure(500, code, "HTTP 409 " + code), "other");
  }
  assert.equal(classifyApiFailure(409, "approval_not_pending", "permission_denied"), "other");
  assert.equal(classifyApiFailure(409, null, "native session source unavailable"), "other");
  assert.equal(classifyApiFailure(409, null, "not_permission_denied"), "other");
  assert.equal(classifyApiFailure(409, null, "queue is paused"), "session_busy_409");
  assert.equal(classifyApiFailure(503, "admission_queued"), "admission_queued_503");
  assert.equal(classifyApiFailure(null, "unknown_execution"), "unknown_execution_409");
  assert.equal(classifyApiFailure(null, "admission_queued"), "admission_queued_503");
  assert.equal(classifyApiFailure(503, "storage_unavailable"), "other");
  for (const msg of Object.values(failureNotice)) assert.doesNotMatch(msg, /重试|重新发送|在新会话继续/);
  assert.equal(apiFailure({ status: 409, code: "session_busy", message: "HTTP 401" }).status, 409);
  assert.equal(apiFailure(new Error("API Key 认证失败 (403)")).status, 403);
  for (const status of [401, 403, 404, 405]) {
    assert.equal(classifyApiFailure(status, null, "", false), "other");
    assert.equal(classifyApiFailure(status, null, "", true), status < 404 ? "bot_unauthorized" : "bot_unrouted");
  }
  // 二级分身收到带会话级只读错误码的 403 时，优先归为只读会话，不锁死整个分身目录
  assert.equal(classifyApiFailure(403, "session_read_only", "Session is read-only", true, true), "readonly_session_409");
  assert.equal(classifyApiFailure(403, "native_session_refusal", "CLI session refusal", true, false), "readonly_session_409");
  assert.equal(classifyApiFailure(403, "permission_denied", "Cannot mutate session", true, true), "readonly_session_409");
  assert.equal(classifyApiFailure(403, null, "Hermes HTTP 403: session is read-only", true, false), "readonly_session_409");
  // 无已绑定会话的 403 permission_denied 或网关密钥失败仍归为 bot_unauthorized
  assert.equal(classifyApiFailure(403, "permission_denied", "Invalid API key", true, false), "bot_unauthorized");
  assert.equal(classifyApiFailure(403, "gateway_auth_failed", "Invalid API key", true, true), "bot_unauthorized");
  for (const source of ["", undefined, "api", "api_server", "bot_room"]) assert.equal(knownReadOnly(source), false);
  for (const source of ["DESK", "TUI", "desktop", "cli"]) assert.equal(knownReadOnly(source), true);
});

const msg = (role, content, status = "done") => ({ role, content, status, createdAt: 1 });
test("配对跳过插话，拒绝孤立、未完成、空和跨失败轮次的问答", () => {
  const user = msg("user", "问题");
  const answer = msg("assistant", "回答");
  for (const status of ["error", "streaming", "cancelled", "incomplete"]) {
    assert.deepEqual(completedPairs([answer, user, msg("assistant", "x", status), answer, user]), []);
    assert.deepEqual(completedPairs([msg("user", "x", status), answer]), []);
  }
  assert.deepEqual(completedPairs([user, msg("assistant", "  "), answer]), []);
  assert.deepEqual(completedPairs([msg("user", "上一个问题"), user, { ...user, steer: true }, answer]), [[user, answer]]);
});

test("25 轮只读迁移保留 20 对，问答共享 8000 码点，去除工具、旧标识和附件，只种一次", () => {
  const messages = Array.from({length:25}, (_, i) => [
    { ...msg("user", "问题" + i), images:["private"], attachedFiles:["secret"] },
    { ...msg("assistant", "答案" + i), reasoning:"secret", responseId:"old", toolCalls:[{}] },
  ]).flat();
  messages.at(-2).content = "😀".repeat(5000);
  messages.at(-1).content = "语".repeat(6000);
  messages.at(-3).content = "😀".repeat(9000);
  const source = { id:"s", profileId:"node", botId:"bot", title:"标题", remoteSessionId:"old",
    sessionKey:"old", lastResponseId:"old", readOnly:true, messages };
  const copy = structuredClone(source);
  const plan = prepareReadonlyContinuation(source, "fresh", 42);
  const t = plan.newThread;
  assert.deepEqual(source, copy);
  assert.equal(plan.totalCompletedTurnCount, 25);
  assert.equal(plan.copiedTurnCount, 20);
  assert.ok(plan.truncatedChars && plan.truncatedTurns && t.seedHistoryOnce);
  assert.equal(t.profileId, "node");
  assert.equal(t.botId, "bot");
  assert.equal(t.sessionKey, "dermes-fresh");
  assert.equal(t.messages.length, 40);
  assert.equal(t.messages[0].content, "问题5");
  assert.equal(t.messages.at(-2).content, "😀".repeat(4000));
  assert.equal(t.messages.at(-1).content, "语".repeat(4000));
  assert.equal(t.messages.at(-3).content, "😀".repeat(7996));
  assert.doesNotMatch(JSON.stringify(t), /old|secret|private|toolCalls|readOnly/);
  assert.ok(needsHistorySeed(t));
  assert.equal(historyTurnsOf(t.messages).length, 40);
  assert.ok(!needsHistorySeed(settleTurn(t, { messageId:"a", runId:"r", sessionId:"new" })));
  assert.equal(prepareReadonlyContinuation({ ...source, botId: undefined }, "id").targetBotId, "default");
});

test("模型与未决警告随槽持久化，旧字符串不猜测同名提供商", () => {
  const a = {id:"shared", provider:"a", label:"A"};
  const b = {id:"shared", provider:"b", label:"B"};
  assert.deepEqual(normalizeModelOverride(b,[a,b]), b);
  assert.deepEqual(normalizeModelOverride(" shared ",[a,b]), {id:"shared",provider:null,label:"shared"});
  assert.equal(normalizeModelOverride({id:false}), null);
  const d = { ...emptyDraft(), modelOverride:b, hold:"unknown_execution_409" };
  const stored = serializeDraftsForStorage({"thread:n:t": d});
  assert.deepEqual(restoreDraftsFromStorage(stored)["thread:n:t"], d);
});

test("同毫秒请求仍有独立幂等键", () => {
  const now = Date.now;
  try {
    Date.now = () => 10;
    const ids = Array.from({length:20}, requestId);
    assert.equal(new Set(ids).size, ids.length);
    assert.ok(ids.every(id => /^req_10_[0-9a-f]{8}$/.test(id)));
  } finally { Date.now = now; }
});

test("插话只按对应轮和次数抵消，跨页重复 id 合并，同文普通消息和不同插话保留", () => {
  const q = { ...msg("user","问"), id:"q" };
  const a = { ...msg("assistant","答"), id:"a" };
  const note = { ...msg("user","补充"), id:"s", steer:true };
  const local = [q, { ...a, additions:[{id:"st1", text:"补充", status:"accepted"}] }];
  const remote = [q,a,note,note,{...note,id:"s2"},{...note,id:"u",steer:false}];
  const merged = refreshedMessages(local,remote);
  assert.deepEqual(merged.slice(2).map(m=>m.steer),[true,false]);
  assert.deepEqual(refreshedMessages(merged,remote),merged);
  assert.equal(refreshedMessages([],remote).length,5);
});

test("readonly continuation title suffix and backend error mappings localize for English and Japanese", () => {
  const source = {
    id: "s", profileId: "node", botId: "coder", title: "Desktop sample",
    sessionKey: "old", lastResponseId: null, readOnly: true, messages: [],
  };
  assert.equal(prepareReadonlyContinuation(source, "n1").newThread.title, "Desktop sample · 继续");
  assert.equal(
    prepareReadonlyContinuation(source, "n2", 1, (k, v) => translate("en", k, v)).newThread.title,
    "Desktop sample · Continued",
  );
  assert.equal(
    prepareReadonlyContinuation(source, "n3", 1, (k, v) => translate("ja", k, v)).newThread.title,
    "Desktop sample · 続き",
  );

  // zh-CN preserves original Chinese error text verbatim
  assert.equal(localizeErrorMessage("未找到 Hermes CLI 或共享网关未运行", "zh-CN"), "未找到 Hermes CLI 或共享网关未运行");
  // Common gateway, permission, stop, skill, memory and workspace errors map cleanly in en / ja
  assert.equal(
    localizeErrorMessage("未找到 Hermes CLI 或共享网关未运行", "en"),
    "Hermes CLI not found or shared Gateway is not running",
  );
  assert.equal(
    localizeErrorMessage("未找到 Hermes CLI 或共享网关未运行", "ja"),
    "Hermes CLI が見つからないか、共有 Gateway が起動していません",
  );
  assert.equal(localizeErrorMessage("没有权限执行此操作", "en"), "Permission denied for this operation");
  assert.equal(
    localizeErrorMessage("停止远端任务失败: 无法连接", "en"),
    "Failed to stop remote task: connection refused",
  );
  assert.equal(
    localizeErrorMessage("停止远端任务失败: 无法连接", "ja"),
    "リモートタスクの停止に失敗しました: 接続できません",
  );
  assert.equal(
    localizedErrorText(new Error("API Key 认证失败 (401)"), "en"),
    "API key authentication failed (401)",
  );
  assert.equal(
    localizeErrorMessage("变更已保存，网关热刷新未确认，请核对运行态技能目录", "en"),
    "Changes saved, but Gateway live reload was not confirmed. Check active skills.",
  );
  assert.equal(
    localizeErrorMessage("请用 /cwd 显式绑定允许访问的绝对工作目录", "ja"),
    "/cwd でアクセスを許可する絶対パスの作業ディレクトリを指定してください",
  );
  // Unknown server diagnostic strings are preserved verbatim
  assert.equal(
    localizeErrorMessage("Upstream OpenRouter 502: bad_gateway_upstream_xyz", "en"),
    "Upstream OpenRouter 502: bad_gateway_upstream_xyz",
  );
});
