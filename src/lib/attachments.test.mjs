import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_IMAGE_BYTES,
  MAX_TEXT_BYTES,
  buildPrompt,
  fileToAttachment,
  filesFromClipboard,
  imagesOf,
  isSecretFile,
  isSvgFile,
  isTextFile,
} from "./attachments.ts";

const file = (name, content, type = "") =>
  new File([content], name, { type });

const SVG_SOURCE =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/></svg>';

/** Node 里没有这些浏览器全局对象。按用例需要装上替身，用完一定撤掉 */
function withGlobals(overrides, run) {
  const saved = new Map();
  for (const [name, value] of Object.entries(overrides)) {
    saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, {
      value,
      configurable: true,
      writable: true,
      enumerable: false,
    });
  }
  return (async () => {
    try {
      return await run();
    } finally {
      for (const [name, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else delete globalThis[name];
      }
    }
  })();
}

/** 一块假的画布，记下被画上去时的尺寸和参数 */
function fakeCanvas() {
  const drawn = [];
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({
      fillStyle: "",
      fillRect() {},
      drawImage(source, x, y, width, height) {
        drawn.push({ width: canvas.width, height: canvas.height, x, y, dw: width, dh: height });
      },
    }),
    toDataURL: () => "data:image/jpeg;base64,/9j/AAAA",
  };
  return { canvas, drawn };
}

/** 假的解码结果。`close` 被调用过就记一笔 */
class FakeBitmap {
  constructor(width, height) {
    this.width = width;
    this.height = height;
    this.closed = false;
  }

  close() {
    this.closed = true;
  }
}

test("SVG 当源码读，不当位图", async () => {
  let decoded = 0;
  await withGlobals(
    {
      // 真去解码就说明走错了路
      createImageBitmap: async () => {
        decoded += 1;
        throw new Error("不应解码 SVG");
      },
    },
    async () => {
      // 按扩展名和 MIME 类型都认
      for (const svg of [
        file("logo.svg", SVG_SOURCE, "image/svg+xml"),
        file("diagram.SVG", SVG_SOURCE),
        file("icon", SVG_SOURCE, "image/svg+xml"),
      ]) {
        assert.equal(isSvgFile(svg), true, svg.name);
        assert.equal(isTextFile(svg), true, svg.name);
        const outcome = await fileToAttachment(svg);
        assert.equal(outcome.skipped, undefined, `${svg.name} ${outcome.skipped}`);
        assert.equal(outcome.attachment.kind, "text");
        assert.equal(outcome.attachment.name, svg.name);
        assert.equal(outcome.attachment.textContent, SVG_SOURCE);
        // 不进图片附件，不会被当成图片发给服务端
        assert.deepEqual(imagesOf([outcome.attachment]), []);
      }
      // 以前 SVG 走的是位图这条路
      assert.equal(decoded, 0);
    }
  );

  // 密钥规则照常生效；文本文件的大小上限同样管着它
  assert.equal(isTextFile(file("notes.txt", "x", "text/plain")), true);
  assert.equal(isTextFile(file("vector.svg", "", "image/svg+xml")), true);
  assert.equal(isTextFile(file("photo.png", "", "image/png")), false);
  assert.equal(isSecretFile(file(".env.svg", "KEY=1", "image/svg+xml")), true);
  const tooBig = file("big.svg", "x".repeat(MAX_TEXT_BYTES + 1), "image/svg+xml");
  assert.match((await fileToAttachment(tooBig)).skipped, /文件超过 200KB/);
});

test("图片尺寸为 0 或不是有限数时不收，不往画布上画", async () => {
  // 没写宽高的 SVG 之类会解码成 0×0。以前这种情况照样往下走，画出一块空白的 1×1 缩略图
  for (const [width, height] of [
    [0, 0],
    [800, 0],
    [0, 600],
    [Infinity, 600],
    [600, Infinity],
    [NaN, 600],
    [600, NaN],
  ]) {
    let bitmap;
    const { canvas, drawn } = fakeCanvas();
    await withGlobals(
      {
        ImageBitmap: FakeBitmap,
        createImageBitmap: async () => (bitmap = new FakeBitmap(width, height)),
        document: { createElement: () => canvas },
      },
      async () => {
        const outcome = await fileToAttachment(file("shot.webp", "bytes", "image/webp"));
        assert.match(outcome.skipped ?? "", /这个图片读不出来/, `${width}×${height}`);
        assert.equal(outcome.attachment, undefined, `${width}×${height}`);
        assert.deepEqual(drawn, [], `${width}×${height}`);
        // 位图资源照样释放
        assert.equal(bitmap.closed, true, `${width}×${height}`);
      }
    );
  }

  // 正常尺寸：长边压到 1568 以内，画布尺寸是有限的整数
  const { canvas, drawn } = fakeCanvas();
  await withGlobals(
    {
      ImageBitmap: FakeBitmap,
      createImageBitmap: async () => new FakeBitmap(4000, 3000),
      document: { createElement: () => canvas },
    },
    async () => {
      const outcome = await fileToAttachment(file("wide.webp", "bytes", "image/webp"));
      assert.equal(outcome.attachment.kind, "image");
      assert.equal(outcome.attachment.dataUrl, "data:image/jpeg;base64,/9j/AAAA");
      assert.equal(drawn.length, 1);
      assert.equal(drawn[0].width, 1568);
      assert.equal(drawn[0].height, 1176);
      assert.deepEqual([drawn[0].x, drawn[0].y, drawn[0].dw, drawn[0].dh], [0, 0, 1568, 1176]);
    }
  );
  assert.equal(Object.hasOwn(globalThis, "document"), false);

  // 体积上限之类的其他规则没变
  const huge = { name: "huge.png", type: "image/png", size: MAX_IMAGE_BYTES + 1 };
  assert.match((await fileToAttachment(huge)).skipped, /图片超过 8MB/);
  assert.match((await fileToAttachment(file("a.bin", "x", "application/octet-stream"))).skipped, /暂不支持这个文件类型/);
});

test("粘贴板只在 items 里给文件时也能贴进来", () => {
  const shot = file("shot.png", "png", "image/png");
  const note = file("note.md", "# hi", "text/markdown");

  // 常规情况：files 里有
  assert.deepEqual(filesFromClipboard({ files: [shot], items: [] }), [shot]);
  // files 是空的 FileList，文件只在 items 里：富文本混着图片复制、从别的应用截图时常见
  assert.deepEqual(
    filesFromClipboard({
      files: [],
      items: [
        { kind: "string", type: "text/html", getAsFile: () => null },
        { kind: "file", type: "image/png", getAsFile: () => shot },
        { kind: "file", type: "text/markdown", getAsFile: () => note },
      ],
    }),
    [shot, note]
  );
  // 以前只看 files，这种粘贴什么都不会发生

  // 取不到文件的条目跳过；没有剪贴板数据、或者只有文字时返回空
  assert.deepEqual(filesFromClipboard({ files: [], items: [{ kind: "file", getAsFile: () => null }] }), []);
  assert.deepEqual(filesFromClipboard({ files: [], items: [{ kind: "string", getAsFile: () => shot }] }), []);
  assert.deepEqual(filesFromClipboard({ files: [], items: [] }), []);
  assert.deepEqual(filesFromClipboard(null), []);
  assert.deepEqual(filesFromClipboard(undefined), []);
});

test("文本附件的正文跟在消息后面，图片单独列出来", async () => {
  const svg = await fileToAttachment(file("logo.svg", SVG_SOURCE, "image/svg+xml"));
  const text = await fileToAttachment(file("notes.md", "# 标题\n正文", "text/markdown"));
  const prompt = buildPrompt("看看这两个文件", [svg.attachment, text.attachment]);
  assert.ok(prompt.startsWith("看看这两个文件\n\n"));
  assert.ok(prompt.includes('<attached_file name="logo.svg">\n' + SVG_SOURCE + "\n</attached_file>"));
  assert.ok(prompt.includes('<attached_file name="notes.md">\n# 标题\n正文\n</attached_file>'));
  assert.equal(buildPrompt("没有附件", []), "没有附件");
});
