import test from "node:test";
import assert from "node:assert/strict";
import { archiveFallbacks, archiveKey, bookmark, parseArchive } from "./threadArchive.ts";
import { scopeKey } from "./sessionHistory.ts";
import { workspaceThreads } from "./workspaceThreads.ts";

const t = { profileId: "p", botId: "coder", id: "local", remoteSessionId: "same",
  updatedAt: 12, title: "Old row", source: "cli", readOnly: true, messages: [{ content: "not stored" }] };

test("archive identity separates local ids, real bots, nodes and virtual roundtables", () => {
  assert.equal(archiveKey(t), archiveKey({ ...t, id: "another", title: "renamed" }));
  const local = { ...t, remoteSessionId: null, id: "same" };
  const table = { ...local, botId: undefined, participantBotIds: ["a", "b"] };
  assert.equal(new Set([t, local, table, { ...local, botId: "roundtables" },
    { ...t, profileId: "q" }, { ...t, botId: "writer" }].map(archiveKey)).size, 6);
  assert.equal(bookmark(table), null);
  assert.equal(bookmark(local), null);
  assert.equal(parseArchive(JSON.stringify([[archiveKey(table), null]])).has(archiveKey(table)), true);
});

test("off-page archive survives reload, yields to current rows and cannot bypass denial or removal", () => {
  const raw = JSON.stringify([[archiveKey(t), bookmark(t)]]);
  assert.doesNotMatch(raw, /not stored/);
  const saved = parseArchive(raw);
  const key = scopeKey("p", "coder", "");
  const dirs = { [key]: { status: "ok", rows: [] } };
  const list = (hidden = []) => workspaceThreads("p", ["coder"], [], dirs, {}, hidden, new Map(),
    true, archiveFallbacks(saved, "p", dirs, true), false).filter(row => row.remoteSessionId);
  assert.equal(list()[0].readOnly, true);
  assert.equal(archiveKey(list()[0]), archiveKey(t));
  assert.equal(list([scopeKey("p", "coder", "same")]).length, 0);
  dirs[key].rows.push({ id: "same", title: "New title", updatedAtMs: 42, source: "cli", archived: true });
  assert.deepEqual(list().map(r => [r.title, r.archived]), [["New title", true]]);
  dirs[key].status = "unauthorized";
  assert.equal(list().length, 0);
  assert.deepEqual(archiveFallbacks(saved, "q", dirs, false), []);
  assert.equal(parseArchive("bad").size, 0);
  assert.equal(parseArchive(JSON.stringify([["foreign", bookmark(t)]])).size, 0);
});
