import test from "node:test";
import assert from "node:assert/strict";
import { classifyMarkdownImage, isInlineImage } from "./markdownImages.ts";

test("内联图和相对地址直接显示", () => {
  for (const src of ["data:image/png;base64,AA", "DATA:image/gif;base64,AA", "blob:tauri://localhost/1", "/logo.png", "icons/a.png"]) {
    assert.deepEqual(classifyMarkdownImage(src), { kind: "inline", src });
  }
});

test("远程图片只给外链，换写法也绕不过去", () => {
  for (const [src, url] of [
    ["https://example.com/a.png?ctx=1", "https://example.com/a.png?ctx=1"],
    ["HTTP://Example.com/a.png", "http://example.com/a.png"],
    ["//example.com/a.png", "https://example.com/a.png"],
    ["/\\example.com/a.png", "https://example.com/a.png"],
    ["https:example.com/a.png", "https://example.com/a.png"],
    ["/\t/example.com/a.png", "https://example.com/a.png"],
  ]) {
    assert.deepEqual(classifyMarkdownImage(src), { kind: "remote", url, host: "example.com" }, src);
  }
});

test("其它协议不渲染，也不会被当成内联图放行", () => {
  for (const src of [undefined, "", "javascript:alert(1)", "data:text/html,x", "file:///etc/hosts", "ftp://example.com/a.png", "https://"]) {
    assert.deepEqual(classifyMarkdownImage(src), { kind: "blocked" }, String(src));
  }
  for (const src of ["data:text/html;image/png,x", "javascript:data:image/png", " data:text/html,x"]) {
    assert.equal(isInlineImage(src), false, src);
  }
});
