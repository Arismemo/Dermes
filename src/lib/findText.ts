/** 命中的一端：第几个文本节点、节点内的偏移 */
export interface TextPoint {
  chunk: number;
  offset: number;
}
export interface TextMatch {
  start: TextPoint;
  end: TextPoint;
}

interface Folded {
  text: string;
  /** 折叠后每个字符在原文里的起止位置。长度没变时位置一一对应，不必记 */
  spans?: [start: number, end: number][];
}

// 词尾的 ς 和换行、不换行空格都归一，单个字符换单个字符，不影响长度
const foldCase = (raw: string) => raw.toLowerCase().replace(/ς/g, "σ").replace(/\s/g, " ");

/** 转小写可能让字符串变长（İ 会变成两个字符），命中位置要能还原到原文 */
function fold(raw: string): Folded {
  const text = foldCase(raw);
  if (text.length === raw.length) return { text };
  let folded = "";
  let at = 0;
  const spans: [number, number][] = [];
  for (const char of raw) {
    const low = foldCase(char);
    for (let i = 0; i < low.length; i++) spans.push([at, at + char.length]);
    folded += low;
    at += char.length;
  }
  return { text: folded, spans };
}

/**
 * 在一段连续的行内文本里查找。`chunks` 是依次相邻的文本节点内容，
 * 语法高亮会把一行代码拆成许多节点，所以命中可以跨节点。忽略大小写，命中之间不重叠。
 */
export function findInChunks(chunks: string[], query: string, limit = Infinity): TextMatch[] {
  const needle = foldCase(query);
  if (!needle || limit <= 0) return [];
  const folded = chunks.map(fold);
  const text = folded.map((f) => f.text).join("");
  const matches: TextMatch[] = [];
  let chunk = 0;
  let base = 0;
  // 命中从左到右，要定位的位置只增不减，指针不用回头
  const locate = (index: number) => {
    while (index >= base + folded[chunk].text.length) base += folded[chunk++].text.length;
    const local = index - base;
    const [start, end] = folded[chunk].spans?.[local] ?? [local, local + 1];
    return { chunk, start, end };
  };
  let hit = text.indexOf(needle);
  while (hit !== -1 && matches.length < limit) {
    const first = locate(hit);
    // 用最后一个字符定位终点，终点就不会落到下一个节点的开头
    const last = locate(hit + needle.length - 1);
    matches.push({
      start: { chunk: first.chunk, offset: first.start },
      end: { chunk: last.chunk, offset: last.end },
    });
    hit = text.indexOf(needle, hit + needle.length);
  }
  return matches;
}
