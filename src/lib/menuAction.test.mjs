import test from "node:test";
import assert from "node:assert/strict";
import { subscribeMenuActions } from "../hooks/menuAction.ts";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const settings = { payload: { kind: "settings", key: null, shift: false } };

test("菜单动作送到处理函数，退订后不再送达", async () => {
  const seen = [];
  let emit, stopped = 0;
  const stop = subscribeMenuActions(async (handler) => {
    emit = handler;
    return () => { stopped++; };
  }, (action) => seen.push(action));
  await tick();
  emit(settings);
  assert.deepEqual(seen, [settings.payload]);
  stop();
  await tick();
  emit(settings);
  assert.equal(seen.length, 1);
  assert.equal(stopped, 1);
});

test("卸载之后才登记好的订阅马上撤掉", async () => {
  const seen = [];
  let emit, ready, stopped = 0;
  const stop = subscribeMenuActions((handler) => {
    emit = handler;
    return new Promise((resolve) => { ready = resolve; });
  }, (action) => seen.push(action));
  await tick();
  stop();
  emit(settings);
  ready(() => { stopped++; });
  await tick();
  assert.equal(stopped, 1);
  assert.deepEqual(seen, []);
});

test("订阅和退订失败都不外抛", async () => {
  const unhandled = [];
  const record = (error) => unhandled.push(error);
  process.on("unhandledRejection", record);
  try {
    subscribeMenuActions(() => { throw Error("sync"); }, () => {})();
    subscribeMenuActions(() => Promise.reject(Error("async")), () => {});
    const stop = subscribeMenuActions(async () => async () => { throw Error("unlisten"); }, () => {});
    await tick();
    stop();
    await tick();
    assert.deepEqual(unhandled, []);
  } finally {
    process.off("unhandledRejection", record);
  }
});
