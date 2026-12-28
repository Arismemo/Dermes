/** Markdown 图片的处置：内联图和随包资源直接显示，远程图只给出外链，其余一律不渲染。 */
export type MarkdownImage =
  | { kind: "inline"; src: string }
  | { kind: "remote"; url: string; host: string }
  | { kind: "blocked" };

const INLINE = /^(?:data:image\/|blob:)/i;
// 只用来分辨相对地址，不会被请求
const LOCAL_BASE = "https://local.invalid";

/** react-markdown 默认会清掉 `data:` 和 `blob:`。只替图片地址放行这两类，其它协议仍交给默认规则。 */
export function isInlineImage(url: string): boolean {
  return INLINE.test(url);
}

/**
 * 回答里的远程图片可以把对话内容带在地址里外传，所以不能自动加载。
 * 交给 URL 解析器判断，`//host/x.png` 这类省略协议的写法也会认成远程。
 */
export function classifyMarkdownImage(src: string | undefined): MarkdownImage {
  if (!src) return { kind: "blocked" };
  if (isInlineImage(src)) return { kind: "inline", src };
  const url = parse(src);
  if (url?.origin === LOCAL_BASE) return { kind: "inline", src };
  if (url?.protocol !== "https:" && url?.protocol !== "http:") return { kind: "blocked" };
  return { kind: "remote", url: url.href, host: url.hostname };
}

/** 先按绝对地址解析，不成再当相对地址，避免 `https:host/x` 被基准地址吞成相对路径 */
function parse(src: string): URL | undefined {
  for (const base of [undefined, LOCAL_BASE]) {
    try {
      return new URL(src, base);
    } catch {
      // 换下一种解释
    }
  }
  return undefined;
}
