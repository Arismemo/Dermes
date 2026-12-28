import type { ToolCallItem } from "../types.ts";
import { isSecretFile } from "./attachments.ts";

/** 与 Rust 侧一次核验的上限一致 */
const MAX_CANDIDATES = 4;
/** 一条消息最多扫描这么多字符，工具输出可能有几 MB */
const MAX_SCAN_CHARS = 200_000;

/** 只是不让明显不能预览的路径占掉名额，真正的安全判断在 Rust 侧 */
const BLOCKED_EXTENSIONS = /\.(?:app|command|pkg|dmg|sh|bash|zsh|env)$/i;

const ROOT = String.raw`(?:\/Users\/|(?:\/private)?\/tmp\/|(?:\/private)?\/var\/folders\/|~\/)`;
const PLAN = String.raw`(?:\.\/)?\.hermes\/plans\/`;
const START = `(?:${ROOT}|${PLAN})`;
// 至少带一个字母，不然 `/Users/me/v1.0` 也算文件
const EXTENSION = String.raw`\.(?=\d*[A-Za-z])[A-Za-z0-9]{1,10}`;

// 引号、反引号或括号里的路径可以带空格。空格后面又是一条路径或一个选项的，是命令行，不当成一条路径
const DELIMITED = ["``", '""', "''", "<>", "()", "“”", "‘’", "「」", "『』", "《》", "【】"]
  .map(([open, close]) => {
    const char = String.raw`(?!\s(?:--?[A-Za-z]|${START}))[^${close}\n]`;
    return "\\" + open + String.raw`((?:file:\/\/)?${START}(?:${char}){1,1000}?${EXTENSION})` + "\\" + close;
  });

// 没有定界符时到空白或标点为止；`\ ` 是命令行里转义过的空格
const BARE_CHAR = String.raw`(?:\\ |[^\s\\\`"'<>|*?(){}\[\]:;,，。；：、！？（）【】《》「」『』“”‘’…])`;
// 不用后行断言：旧系统的 WebKit 不认，整个脚本都会加载失败。
// 前一个字符是路径的一部分或 `主机:` 时不算，免得把网址和远端地址当成本机路径
const BARE_PREFIX = String.raw`(?:^|MEDIA:|[^\w.~/\\:-]|[^\w.-]:)`;
const BARE = String.raw`${BARE_PREFIX}((?:file:\/\/)?${START}${BARE_CHAR}{1,1000}${EXTENSION})(?![\w\-/]|\.[A-Za-z0-9])`;

const PATHS = [...DELIMITED, BARE].join("|");

/** 工具参数和输出多半是 JSON，里面的中文和换行是转义过的，要先解开 */
function textsOf(raw: string): string[] {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return [raw];
  }
  const texts: string[] = [];
  const visit = (item: unknown) => {
    if (typeof item === "string") {
      // 整个值就是一条路径时照定界的算，名字里可以有空格
      texts.push(/^[~/.][^\n`]*$/.test(item) ? "`" + item + "`" : item);
    } else if (item && typeof item === "object") {
      Object.values(item).forEach(visit);
    }
  };
  visit(value);
  return texts;
}

function normalize(match: string): string {
  if (!match.startsWith("file://")) return match.replace(/\\ /g, " ");
  try {
    return decodeURIComponent(match.slice("file://".length));
  } catch {
    return "";
  }
}

/**
 * 从已完成的回答和工具结果里找出可能是本地产物的路径，最多 4 条，正文里的在前。
 * 这里只看文字，文件是否存在、能不能预览由 `probe_local_artifacts` 核验。
 */
export function extractCandidateArtifactPaths(content: string, toolCalls?: ToolCallItem[]): string[] {
  const found: string[] = [];
  let budget = MAX_SCAN_CHARS;
  const scan = (text: string) => {
    const part = text.slice(0, budget);
    budget -= part.length;
    for (const match of part.matchAll(new RegExp(PATHS, "g"))) {
      const path = normalize(match.slice(1).find(Boolean) ?? "");
      const name = path.split("/").pop() ?? "";
      if (!name || path.split("/").includes("..") || found.includes(path)) continue;
      if (BLOCKED_EXTENSIONS.test(name) || isSecretFile({ name: name.toLowerCase() } as File)) continue;
      found.push(path);
      if (found.length === MAX_CANDIDATES) return;
    }
  };
  const full = () => found.length === MAX_CANDIDATES || budget <= 0;

  scan(content);
  for (const call of toolCalls ?? []) {
    if (call.status !== "done") continue;
    for (const raw of [call.arguments, call.output]) {
      if (full()) return found;
      for (const text of raw ? textsOf(raw) : []) {
        if (full()) return found;
        scan(text);
      }
    }
  }
  return found;
}
