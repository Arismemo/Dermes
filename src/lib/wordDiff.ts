import type { DiffLine } from "./rollback.ts";

export interface DiffSegment {
  text: string;
  changed: boolean;
}

export interface NumberedDiffLine {
  kind: DiffLine["kind"];
  text: string;
  oldLine: number | null;
  newLine: number | null;
  /** 仅成对修改的 del / add 行带有词级高亮分段，其余行为 undefined 直接整行渲染 */
  segments?: DiffSegment[];
}

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;
const MAX_LINE_LEN_FOR_WORD_DIFF = 400;
const MAX_PAIR_BLOCK_SIZE = 32;

function tokenizeForDiff(body: string): string[] {
  return body.match(/[A-Za-z0-9_]+|\s+|[^\w\s]/gu) ?? [body];
}

function mergeSegments(raw: DiffSegment[]): DiffSegment[] {
  const out: DiffSegment[] = [];
  for (const seg of raw) {
    if (!seg.text) continue;
    const prev = out[out.length - 1];
    if (prev && prev.changed === seg.changed) {
      prev.text += seg.text;
    } else {
      out.push({ ...seg });
    }
  }
  return out;
}

/**
 * 对一对相邻的旧行与新行（均不含首字符 '-' / '+'）提取公共前后缀与中间变更段。
 * 时间与空间复杂度严格 O(N)，绝不对超长压缩行做平方级 LCS。
 */
export function computeIntraLinePair(
  oldBody: string,
  newBody: string
): { oldSegments: DiffSegment[]; newSegments: DiffSegment[] } | null {
  if (
    !oldBody ||
    !newBody ||
    oldBody === newBody ||
    oldBody.length > MAX_LINE_LEN_FOR_WORD_DIFF ||
    newBody.length > MAX_LINE_LEN_FOR_WORD_DIFF
  ) {
    return null;
  }

  const a = tokenizeForDiff(oldBody);
  const b = tokenizeForDiff(newBody);

  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
    prefix++;
  }

  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }

  // 若两行完全没有任何公共锚点 token（例如整行彻底重写），不做词级加深以免视觉杂乱
  if (prefix === 0 && suffix === 0) return null;

  const build = (tokens: string[]): DiffSegment[] => {
    const midEnd = tokens.length - suffix;
    return mergeSegments([
      { text: tokens.slice(0, prefix).join(""), changed: false },
      { text: tokens.slice(prefix, midEnd).join(""), changed: true },
      { text: tokens.slice(midEnd).join(""), changed: false },
    ]);
  };

  return {
    oldSegments: build(a),
    newSegments: build(b),
  };
}

/**
 * 为 parseUnifiedDiff 产出的单文件 DiffLine[] 注入旧/新双栏行号与相邻成对词级高亮分段。
 */
export function enrichDiffLines(lines: DiffLine[]): NumberedDiffLine[] {
  let oldNo = 0;
  let newNo = 0;
  const out: NumberedDiffLine[] = lines.map((line) => {
    if (line.kind === "hunk") {
      const m = HUNK_HEADER_RE.exec(line.text);
      if (m) {
        oldNo = Number(m[1]);
        newNo = Number(m[2]);
      }
      return { ...line, oldLine: null, newLine: null };
    }
    if (line.kind === "del") {
      return { ...line, oldLine: oldNo++, newLine: null };
    }
    if (line.kind === "add") {
      return { ...line, oldLine: null, newLine: newNo++ };
    }
    if (line.kind === "context") {
      return { ...line, oldLine: oldNo++, newLine: newNo++ };
    }
    return { ...line, oldLine: null, newLine: null };
  });

  // 扫描连续的 del... 后紧跟等量 add... 的块，按行配对计算词级高亮
  let i = 0;
  while (i < out.length) {
    if (out[i].kind !== "del") {
      i++;
      continue;
    }
    const delStart = i;
    while (i < out.length && out[i].kind === "del") i++;
    const delCount = i - delStart;

    const addStart = i;
    while (i < out.length && out[i].kind === "add") i++;
    const addCount = i - addStart;

    if (
      addCount > 0 &&
      delCount <= MAX_PAIR_BLOCK_SIZE &&
      addCount <= MAX_PAIR_BLOCK_SIZE &&
      delCount === addCount
    ) {
      for (let k = 0; k < delCount; k++) {
        const pair = computeIntraLinePair(
          out[delStart + k].text.slice(1),
          out[addStart + k].text.slice(1)
        );
        if (pair) {
          out[delStart + k].segments = pair.oldSegments;
          out[addStart + k].segments = pair.newSegments;
        }
      }
    }
  }

  return out;
}

export interface DiffFileMatch {
  kind: "none" | "exact" | "suffix" | "ambiguous" | "missing";
  index: number;
  requestedPath?: string;
  candidates?: number[];
}

/**
 * 按候选文件路径在 Diff 文件列表中定位索引，并区分：
 * - `none`：未指定目标路径或文件列表为空；
 * - `exact`：精确命中完整路径；
 * - `suffix`：唯一后缀命中（如绝对路径匹配相对路径，或唯一无目录文件名匹配）；
 * - `ambiguous`：存在多个同名后缀候选，或请求的父目录与快照中的同名文件不一致；
 * - `missing`：当前快照未找到任何同名或后缀匹配文件。
 */
export function resolveDiffFileMatch(
  files: { path: string; from?: string }[],
  requestedPath?: string | null
): DiffFileMatch {
  if (!requestedPath || files.length === 0) return { kind: "none", index: 0 };
  const clean = requestedPath.trim().replace(/\\/g, "/").replace(/^\.?\//, "");
  if (!clean) return { kind: "none", index: 0 };

  const exact = files.findIndex((f) => f.path === clean || f.from === clean);
  if (exact >= 0) return { kind: "exact", index: exact, requestedPath: clean };

  // 1. 完整路径后缀匹配（如快照为 repo/src/a.ts，请求为 src/a.ts）
  const tail = "/" + clean;
  const suffixHits: number[] = [];
  for (const [index, file] of files.entries()) {
    if (file.path.endsWith(tail) || file.from?.endsWith(tail)) {
      suffixHits.push(index);
    }
  }
  if (suffixHits.length === 1) {
    return { kind: "suffix", index: suffixHits[0], requestedPath: clean };
  }
  if (suffixHits.length > 1) {
    return { kind: "ambiguous", index: suffixHits[0], requestedPath: clean, candidates: suffixHits };
  }

  // 2. 反向后缀匹配（如请求为绝对路径 /Users/x/repo/src/a.ts，快照为 src/a.ts）
  // 至少包含目录分隔或唯一匹配时才视为可靠后缀
  let bestLength = 0;
  let reverseHits: number[] = [];
  for (const [index, file] of files.entries()) {
    for (const path of [file.path, file.from]) {
      if (!path) continue;
      if (clean.endsWith("/" + path) && (path.includes("/") || !clean.includes("/"))) {
        if (path.length > bestLength) {
          bestLength = path.length;
          reverseHits = [index];
        } else if (path.length === bestLength && !reverseHits.includes(index)) {
          reverseHits.push(index);
        }
      }
    }
  }
  if (reverseHits.length === 1) {
    return { kind: "suffix", index: reverseHits[0], requestedPath: clean };
  }
  if (reverseHits.length > 1) {
    return { kind: "ambiguous", index: reverseHits[0], requestedPath: clean, candidates: reverseHits };
  }

  // 3. 仅文件名（basename）匹配
  const name = clean.slice(clean.lastIndexOf("/") + 1);
  const baseHits: number[] = [];
  for (const [index, file] of files.entries()) {
    if (
      file.path === name ||
      file.path.endsWith("/" + name) ||
      file.from === name ||
      file.from?.endsWith("/" + name)
    ) {
      baseHits.push(index);
    }
  }
  if (baseHits.length === 1 && !clean.includes("/")) {
    return { kind: "suffix", index: baseHits[0], requestedPath: clean };
  }
  if (baseHits.length >= 1) {
    // 请求带父目录（如 absent/foo.ts）却只命中其他目录下的 foo.ts，或存在多个同名 foo.ts：明确标记为歧义
    return { kind: "ambiguous", index: baseHits[0], requestedPath: clean, candidates: baseHits };
  }

  return { kind: "missing", index: 0, requestedPath: clean };
}

/** 按候选文件路径（支持精确匹配或后缀路径匹配）在 Diff 文件列表中定位索引 */
export function matchDiffFileIndex(
  files: { path: string; from?: string }[],
  requestedPath?: string | null
): number {
  return resolveDiffFileMatch(files, requestedPath).index;
}
