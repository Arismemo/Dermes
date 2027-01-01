import test from "node:test";
import assert from "node:assert/strict";
import { ScrollMemoryStore, captureScrollSnapshot, restoreScrollSnapshot } from "./scrollMemory.ts";

test("scroll memory isolates profile, space and thread and promotes recently read entries", () => {
  const store = new ScrollMemoryStore();
  const key = ScrollMemoryStore.keyOf;
  assert.equal(key("node", null), null);
  assert.notEqual(key("a::b", "c"), key("a", "b::c"));
  assert.notEqual(key("p", "t"), key("p", "t", "coder"));
  for (let i = 0; i < 120; i++) store.set(String(i), { scrollTop: i });
  assert.equal(store.get("0").scrollTop, 0);
  store.set("120", {});
  assert.equal(store.get("1"), undefined);
  assert.equal(store.get("0").scrollTop, 0);
  store.delete("0");
  assert.equal(store.get("0"), undefined);
});

test("restore the first visible message after reflow and fall back when the anchor disappears", () => {
  globalThis.CSS = { escape: id => id };
  let delta = 0;
  const children = [0, 100, 200].map((y, index) => ({
    getAttribute: () => String(index),
    getBoundingClientRect: () => ({ top: y + delta, bottom: y + delta + 100 }),
  }));
  const el = { scrollTop: 420, scrollHeight: 1000, clientHeight: 400,
    getBoundingClientRect: () => ({ top: 120 }), firstElementChild: { children },
    querySelector: selector => selector === '[data-msg-id="1"]' ? children[1] : null };
  const saved = captureScrollSnapshot(el);
  assert.equal(saved.anchorOffsetPx, -20);
  delta = 32;
  assert.equal(restoreScrollSnapshot(el, saved), true);
  assert.equal(el.scrollTop, 452);
  el.querySelector = () => null;
  restoreScrollSnapshot(el, saved);
  assert.equal(el.scrollTop, 420);
  el.scrollHeight *= 2;
  restoreScrollSnapshot(el, saved);
  assert.equal(el.scrollTop, 840);
  el.scrollTop = 1590;
  assert.equal(restoreScrollSnapshot(el, captureScrollSnapshot(el)), false);
  assert.equal(el.scrollTop, 2000);
  assert.equal(restoreScrollSnapshot(el), false);
});
