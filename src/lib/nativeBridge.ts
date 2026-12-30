import type { ToolCallItem } from "../types.ts";
import { isSecretFile } from "./attachments.ts";
import type { TranslationKey } from "./i18n.ts";
import type { NotificationMode } from "./preferences.ts";
import { normalizeSkillInstallTarget } from "./skills.ts";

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

/** 与 Rust 侧队列的单条上限一致 */
const MAX_LINK_CHARS = 64 * 1024;
const MAX_LINK_DRAFT_CHARS = 4000;
const BOT_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/** 外部链接最多能要求的事。没有一种会自己发送消息或安装技能 */
export type DeepLinkIntent =
  | { kind: "install-skill"; identifier: string }
  | { kind: "open-chat"; botId: string; draft: string }
  | { kind: "open-settings" };

/**
 * 链接里的草稿来自网页或别的应用，用户要能看见自己将要发送的全部内容：
 * 去掉控制字符，以及零宽、反转方向和标签区这类看不见的字符。换行和制表符留着
 */
function visibleDraft(raw: string): string {
  return raw
    .replace(/\r\n?|[\u2028\u2029]/g, "\n")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u200b\u200e\u200f\u202a-\u202e\u2060-\u206f\ufeff\u{e0000}-\u{e0fff}]/gu, "")
    .slice(0, MAX_LINK_DRAFT_CHARS)
    // 不留半个表情
    .replace(/[\ud800-\udbff]$/, "");
}

/** 解析 dermes:// 与 hermes:// 唤起链接。不认识的、超长的、格式不对的一律返回 null */
export function parseDermesDeepLink(raw: unknown): DeepLinkIntent | null {
  if (typeof raw !== "string" || raw.length > MAX_LINK_CHARS) return null;
  let link: URL;
  try {
    link = new URL(raw);
  } catch {
    return null;
  }
  const dermes = link.protocol === "dermes:";
  if (!dermes && link.protocol !== "hermes:") return null;
  if (!link.hostname || link.username || link.password || link.port) return null;
  const route = (link.hostname + link.pathname).toLowerCase().replace(/\/$/, "");
  // 同名参数出现两次时说不清以哪个为准，不猜
  const param = (name: string) => {
    const values = link.searchParams.getAll(name);
    return values.length > 1 ? null : values[0] ?? "";
  };

  if (route === "skill/install") {
    const identifier = param("identifier")?.trim();
    if (!identifier) return null;
    const target = normalizeSkillInstallTarget(identifier);
    return target.ok && target.identifier === identifier ? { kind: "install-skill", identifier } : null;
  }
  if (!dermes) return null;
  if (route === "settings") return { kind: "open-settings" };
  if (route === "new" || route === "chat") {
    const botId = param("space");
    const draft = param("draft");
    if (botId === null || draft === null || (botId && !BOT_ID.test(botId))) return null;
    return { kind: "open-chat", botId: botId || "default", draft: visibleDraft(draft) };
  }
  return null;
}

/** 从提交到结束至少这么久，才算值得提醒的长任务 */
export const LONG_TURN_MS = 15_000;

/** 对话里发生的、可能要提醒用户的事。botId 为 null 是整场圆桌 */
export type NoticeEvent =
  | { kind: "routine"; botId: string; diagnostic: boolean }
  | { kind: "approval"; botId: string; toolName: string; key: string }
  | { kind: "finished" | "failed"; botId: string | null; elapsedMs: number };

type Translate = (key: TranslationKey, vars?: Record<string, string | number>) => string;

/** 通知和提示里对一位分身的称呼。分身表也来自服务端，格式不对的 id 不照抄 */
export function agentLabel(botId: string): string {
  return botId !== "default" && BOT_ID.test(botId) ? "@" + botId : "Hermes";
}

export function formatDuration(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes}m ${seconds % 60}s` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/**
 * 按用户的偏好决定这件事要不要提醒、怎么写。文字里只有身份、工具名和耗时。
 * 工具名由服务端给，可能夹带命令：不像一个工具名的整个换掉，不截取其中一段
 */
export function noticeFor(mode: NotificationMode, event: NoticeEvent, t: Translate) {
  if (mode === "off") return null;
  if (event.kind === "routine") {
    // Hermes may derive job_name from the prompt. Never include it or the Inbox preview.
    return mode !== "all" ? null : {
      title: t(event.diagnostic ? "cron.diagnostic" : "cron.result"),
      body: agentLabel(event.botId) + " · " + t("cron.openResult"),
      urgent: false,
    };
  }
  if (event.kind === "approval") {
    const named = typeof event.toolName === "string" && /^[A-Za-z0-9][\w.:-]{0,63}$/.test(event.toolName);
    const tool = named ? event.toolName : t("notice.approval.tool");
    return {
      title: t("notice.approval.title"),
      body: t("notice.approval.body", { agent: agentLabel(event.botId), tool }),
      urgent: true,
    };
  }
  if (mode !== "all" || event.elapsedMs < LONG_TURN_MS) return null;
  const duration = formatDuration(event.elapsedMs);
  return {
    title: t(`notice.${event.kind}.title`),
    body: event.botId === null ? t(`notice.${event.kind}.roundtable`, { duration })
      : t(`notice.${event.kind}.body`, { agent: agentLabel(event.botId), duration }),
    urgent: false,
  };
}
