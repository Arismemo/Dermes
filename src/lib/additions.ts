import type { Addition } from "../types.ts";
import type { Element, Root, RootContent } from "hast";

// UTF-16 偏移与 Markdown 的 position.offset 一致。指纹仅用于识别历史正文变化。
export function makeAnchor(prefix: string) {
  let hash = 0;
  for (let i = 0; i < prefix.length; i++) hash = (Math.imul(hash, 31) + prefix.charCodeAt(i)) | 0;
  return { offset: prefix.length, prefixHash: hash };
}

export function validAnchor(content: string, note: Addition) {
  const a = note.anchor;
  return Boolean(a && Number.isSafeInteger(a.offset) && a.offset >= 0 && a.offset <= content.length &&
    makeAnchor(content.slice(0, a.offset)).prefixHash === a.prefixHash);
}

export function updateAddition(previous: Addition[] = [], note: Addition): Addition[] {
  if (note.status === "pending") return [...previous, note];
  if (note.status === "failed") return previous.filter(a => a.id !== note.id);
  return previous.map(a => a.id === note.id && a.status === "pending" ? { ...a, status: note.status } : a);
}

export function markUndelivered(previous: Addition[] = [], text: string, requestId: string) {
  const notes = [...previous];
  let rest = text.trim();
  for (let i = notes.length - 1; i >= 0 && rest; i--) {
    const note = notes[i];
    if (note.status === "failed" || !note.text || (rest !== note.text && !rest.endsWith("\n" + note.text))) continue;
    notes[i] = { ...note, status: "undelivered" };
    rest = rest.slice(0, -note.text.length).trim();
  }
  if (rest && !notes.some(a => a.id === requestId)) notes.push({ id: requestId, text: rest, status: "undelivered" });
  return notes;
}

// 只在文档顶层插入。结构化块整体保留，普通段落只在源文本完全对应的字素边界拆分。
// 解析一次全文，链接引用、脚注等跨段信息不因气泡丢失。
function splitParagraph(block: RootContent, content: string, offset: number): [Element, Element] | undefined {
  if (block.type !== "element" || block.tagName !== "p") return;
  const at = block.children.findIndex(child => (child.position?.end.offset ?? -1) > offset);
  if (at < 0) return;
  const child = block.children[at];
  const start = child.position?.start.offset;
  const end = child.position?.end.offset;
  if (start == null || end == null || start > offset) return;
  const before = block.children.slice(0, at);
  const after = block.children.slice(at + 1);
  if (offset === start) after.unshift(child);
  else {
    if (child.type !== "text" || child.value !== content.slice(start, end) || !Intl.Segmenter) return;
    const i = offset - start;
    const segment = new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(child.value).containing(i);
    const cut = segment && segment.index < i ? segment.index + segment.segment.length : i;
    before.push({ type: "text", value: child.value.slice(0, cut) });
    if (cut < child.value.length) after.unshift({ ...child, value: child.value.slice(cut),
      position: { ...child.position!, start: { ...child.position!.start, offset: start + cut } } });
  }
  if (!before.length || !after.length) return;
  return [{ ...block, children: before }, { ...block, children: after }];
}

export function placeAdditions(tree: Root, content: string, notes: Addition[]) {
  const out: RootContent[] = [];
  let i = 0;
  const take = () => {
    out.push({ type: "element", tagName: "aside", properties: { index: i++ }, children: [] });
  };
  for (let block of tree.children) {
    const start = block.position?.start.offset;
    const end = block.position?.end.offset;
    if (start != null && end != null) {
      while (i < notes.length && notes[i].anchor!.offset <= start) take();
      while (i < notes.length && notes[i].anchor!.offset < end) {
        const offset = notes[i].anchor!.offset;
        const split = splitParagraph(block, content, offset);
        if (!split) break;
        out.push(split[0]);
        block = split[1];
        do { take(); } while (i < notes.length && notes[i].anchor!.offset <= offset);
      }
    }
    out.push(block);
    if (end != null) while (i < notes.length && notes[i].anchor!.offset <= end) take();
  }
  while (i < notes.length) take();
  tree.children = out;
}
