import test from "node:test";
import assert from "node:assert/strict";
import { nextDetachedOnUserScroll as next, shouldDisengageOnWheel as wheel } from "./streamScroll.ts";
test("up intent detaches even within 24px, only a return scroll reattaches", () => {
  const move = (top, from, detached=true, height=1000) => next({currentlyDetached:detached,
    prevScrollTop:from,prevScrollHeight:1000,current:{scrollTop:top,clientHeight:500,scrollHeight:height}});
  assert.equal(wheel(-18),true);
  assert.equal(wheel(-2),false);
  assert.equal(move(490,500,false),true);
  assert.equal(move(490,490),true);
  assert.equal(move(460,500,false,960),false);
  assert.equal(move(475,470),true);
  assert.equal(move(476,470),false);
  assert.equal(move(480,480,false,1200),false);
});
