import test from "node:test";
import assert from "node:assert/strict";
import {
  CHECK_INTERVAL_MS as WEEK, UPDATE_STORAGE_KEY, availableUpdate, createUpdateStore, isNewerVersion,
  sanitizeUpdateState, updateErrorText,
} from "./updateCheck.ts";
import { ZH_CN } from "./i18n.ts";

const PAGE = "https://github.com/Arismemo/Dermes/releases/tag/";
const reply = version => ({ currentVersion: "1.0.0", latestVersion: version, hasUpdate: true, releaseUrl: PAGE + "v" + version });
const release = version => ({ latestVersion: version, releaseUrl: PAGE + "v" + version, checkedAt: 5 });

/** 同一份存储上反复"启动"。`time` 是当前时间，`calls` 是发出的请求数 */
function app(saved) {
  const data = new Map(saved === undefined ? [] : [[UPDATE_STORAGE_KEY, typeof saved === "string" ? saved : JSON.stringify(saved)]]);
  const world = {
    time: 100 * WEEK, calls: 0, respond: async () => reply("1.0.1"), full: false,
    saved: () => JSON.parse(data.get(UPDATE_STORAGE_KEY) ?? "null"),
    start: () => createUpdateStore({
      storage: () => ({
        getItem: key => data.get(key) ?? null,
        setItem: (key, value) => { if (world.full) throw Error("quota"); data.set(key, value); },
      }),
      now: () => world.time,
      request: () => { world.calls++; return world.respond(); },
    }),
  };
  return world;
}

test("只有更高的、格式正确的版本才算新版本", () => {
  for (const [current, candidate] of [
    ["1.0.0", "1.0.1"], ["1.0.0", "v1.0.1"], ["1.9.0", "1.10.0"], ["0.9.9", "1.0.0"], ["1.0.0-rc.2", "1.0.0"],
  ]) {
    assert.equal(isNewerVersion(current, candidate), true, candidate);
    assert.equal(isNewerVersion(candidate, current), false, candidate);
  }
  for (const candidate of ["1.0.0", "1.0.0-rc.2", "", "2", "2.0", "2.0.0.0", "V2.0.0", " 2.0.0", "2.0.0\n", "+2.0.0",
    "02.0.0", "2.0.0-", "2.0.x", "9999999999.0.0"]) {
    assert.equal(isNewerVersion("1.0.0", candidate), false, JSON.stringify(candidate));
  }
  assert.equal(isNewerVersion("unknown", "2.0.0"), false);
});

test("存储的内容逐项校验", () => {
  const empty = { auto: false, lastAttemptAt: null, result: null };
  for (const raw of [undefined, null, 3, "x", [], { auto: "true", lastAttemptAt: "5", result: "1.0.1" },
    { auto: 1, lastAttemptAt: -1, result: {} }, { lastAttemptAt: 1e300 }]) {
    assert.deepEqual(sanitizeUpdateState(raw), empty, JSON.stringify(raw));
  }
  const good = { auto: true, lastAttemptAt: 9, result: release("1.0.1") };
  assert.deepEqual(sanitizeUpdateState({ ...good, extra: 1, result: { ...good.result, extra: 1 } }), good);
  for (const patch of [{ releaseUrl: "https://evil.example/" }, { releaseUrl: PAGE + "v1.0.2" }, { releaseUrl: PAGE + "../x" },
    { latestVersion: "latest" }, { latestVersion: 1 }, { checkedAt: null }, { checkedAt: 1e300 }]) {
    assert.equal(sanitizeUpdateState({ ...good, result: { ...good.result, ...patch } }).result, null, JSON.stringify(patch));
  }
  for (const saved of ["{", "null", "[]"]) {
    const { auto, lastAttemptAt, result } = app(saved).start().snapshot();
    assert.deepEqual({ auto, lastAttemptAt, result }, empty);
  }
});

test("升级之后旧结果不再提示更新", () => {
  const state = { auto: false, lastAttemptAt: null, result: release("1.0.1") };
  assert.equal(availableUpdate(state, "1.0.0"), state.result);
  for (const running of ["1.0.1", "1.1.0", "bad"]) assert.equal(availableUpdate(state, running), null);
  assert.equal(availableUpdate({ ...state, result: null }, "1.0.0"), null);
});

test("开关关闭时从不联网，存储里的内容不是严格的 true 也算关闭", async () => {
  for (const saved of [undefined, { auto: false, lastAttemptAt: null }, { auto: "true" }, "{"]) {
    const world = app(saved);
    await world.start().checkIfDue();
    assert.equal(world.calls, 0);
  }
});

test("打开后每 7 天最多一次，重复触发的启动检查只发一次", async () => {
  const world = app({ auto: true });
  const store = world.start();
  await Promise.all([store.checkIfDue(), store.checkIfDue()]);
  await store.checkIfDue();
  assert.equal(world.calls, 1);
  assert.equal(availableUpdate(store.snapshot(), "1.0.0").latestVersion, "1.0.1");
  world.time += WEEK - 1;
  await world.start().checkIfDue();
  assert.equal(world.calls, 1);
  world.time += 1;
  await world.start().checkIfDue();
  assert.equal(world.calls, 2);
});

test("失败和没等到结果就退出的检查也算一次，且不显示错误", async () => {
  for (const respond of [() => Promise.reject("network"), () => new Promise(() => {}), async () => null]) {
    const world = app({ auto: true, result: release("1.0.1") });
    world.respond = respond;
    const store = world.start();
    void store.checkIfDue();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(store.snapshot().error, null);
    assert.equal(world.saved().result.latestVersion, "1.0.1", "失败不丢掉已知的新版本");
    await world.start().checkIfDue();
    assert.equal(world.calls, 1);
  }
});

test("手动检查也计入 7 天", async () => {
  const world = app({ auto: true });
  await world.start().check();
  await world.start().checkIfDue();
  assert.equal(world.calls, 1);
});

test("时钟往回拨不会反复检查，也不会从此不再检查", async () => {
  const world = app({ auto: true, lastAttemptAt: 100 * WEEK });
  for (const time of [90 * WEEK, 80 * WEEK, 80 * WEEK + 1, 70 * WEEK]) {
    world.time = time;
    await world.start().checkIfDue();
  }
  assert.equal(world.calls, 0);
  world.time = 71 * WEEK;
  await world.start().checkIfDue();
  assert.equal(world.calls, 1);
});

test("记不下检查时间时静默检查不发，手动检查照常", async () => {
  const world = app({ auto: true });
  world.full = true;
  const store = world.start();
  await store.checkIfDue();
  assert.equal(world.calls, 0);
  assert.equal(store.snapshot().checking, false);
  await store.check();
  assert.equal(world.calls, 1);
  assert.equal(store.snapshot().result.latestVersion, "1.0.1");
});

test("手动检查：进行中不重复发，结果和错误都通知界面", async () => {
  const world = app();
  const store = world.start();
  const seen = [];
  const stop = store.subscribe(() => seen.push(store.snapshot().checking));
  let finish;
  world.respond = () => new Promise(resolve => { finish = resolve; });
  const first = store.check();
  await store.check();
  store.setAuto(true);
  finish(reply("1.0.2"));
  await first;
  assert.equal(world.calls, 1);
  assert.ok(seen.includes(true) && seen.at(-1) === false);
  assert.deepEqual(world.saved(), { auto: true, lastAttemptAt: world.time,
    result: { ...release("1.0.2"), checkedAt: world.time } });

  world.respond = () => Promise.reject("rate_limited");
  await store.check();
  assert.equal(store.snapshot().error, "rate_limited");
  assert.equal(store.snapshot().result.latestVersion, "1.0.2");
  world.respond = async () => ({ ...reply("1.0.3"), releaseUrl: "https://evil.example/" });
  await store.check();
  assert.equal(store.snapshot().error, "invalid_response");
  assert.equal(store.snapshot().result.latestVersion, "1.0.2");
  world.respond = async () => reply("1.0.3");
  await store.check();
  assert.equal(store.snapshot().error, null);
  stop();
  const count = seen.length;
  store.setAuto(false);
  assert.equal(seen.length, count);
});

test("错误代号都有对应的文字，认不出的不会原样显示", () => {
  for (const code of ["network", "no_release", "rate_limited", "invalid_response"]) {
    const [key] = updateErrorText(code);
    assert.ok(key in ZH_CN && key !== "updates.error.unknown", code);
  }
  assert.deepEqual(updateErrorText("http_503"), ["updates.error.http", { status: "503" }]);
  for (const code of ["", "http_5030", "Error: <b>x</b>", "toString"]) assert.deepEqual(updateErrorText(code), ["updates.error.unknown"]);
});
