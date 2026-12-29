const fence = /^ {0,3}(`{3,}|~{3,})/;
const listOrQuote = /^ {0,3}(?:[-*+]|\d+[.)]|>)(?:\s|$)/;

export function hasReferenceDefinitions(content: string): boolean {
  // Include definitions whose destination is still arriving on the next line.
  return /^[ \t]*\[(?:\\.|[^\]\\]){1,999}\]:/m.test(content);
}

export function splitStreamingMarkdownBlocks(content: string) {
  const frozenBlocks: string[] = [];
  if (content.length < 240 || hasReferenceDefinitions(content)) {
    return { frozenBlocks, activeTail: content };
  }

  let marker = "", previous = "", start = 0, offset = 0;
  let blank = false, inList = false;
  for (const line of content.split("\n")) {
    const opening = fence.exec(line)?.[1];
    if (marker) {
      if (opening?.startsWith(marker) && line.trim() === opening) marker = "";
    } else if (!line.trim()) {
      blank = true;
      offset += line.length + 1;
      continue;
    } else {
      // Only split *before* a real next block. Keep loose lists together,
      // including lazy continuation lines and nested items after blank lines.
      const continuation = /^(?: {2}|\t)/.test(line) ||
        (inList && listOrQuote.test(line)) || (previous.includes("|") && line.includes("|"));
      if (blank && previous && !continuation) {
        frozenBlocks.push(content.slice(start, offset));
        start = offset;
        inList = false;
      }
      if (listOrQuote.test(line)) inList = true;
      if (opening) marker = opening;
    }
    previous = line;
    blank = false;
    offset += line.length + 1;
  }
  return { frozenBlocks, activeTail: content.slice(start) };
}
