import type { BotSummary, ChatMessage, ChatThread, CronJobItem } from "../types.ts";

/** 克制的 8 色几何色盘（深浅色背景下均有良好可读性） */
const BOT_PALETTE = [
  "#6366f1", // Indigo
  "#10b981", // Emerald
  "#f59e0b", // Amber
  "#ec4899", // Pink
  "#0ea5e9", // Sky
  "#8b5cf6", // Violet
  "#14b8a6", // Teal
  "#f97316", // Orange
];

/** 圆桌最多讨论几轮、总共最多请几位（几次）分身发言 */
export const MAX_ROUNDTABLE_ROUNDS = 2;
export const MAX_ROUNDTABLE_TURNS = 6;

/** 成员用这些话表示“我没有要补充的” */
const SILENT_SENTINELS = new Set([
  "[pass]",
  "[silent]",
  "no_reply",
  "[no_reply]",
  "[静默]",
  "pass",
]);

/** 根据 botId 计算永恒不变的身份色值 */
export function botAccentHex(botId?: string | null): string {
  const id = (botId || "default").trim().toLowerCase();
  if (id === "default") return "#71717a"; // Zinc-500
  let hash = 2166136261;
  for (let i = 0; i < id.length; i += 1) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return BOT_PALETTE[Math.abs(hash) % BOT_PALETTE.length];
}

/** 按 id 找分身；找不到时退回主分身。列表为空时返回 undefined */
export function botById(bots: BotSummary[], botId?: string | null): BotSummary | undefined {
  const id = (botId || "default").trim();
  return (
    bots.find((bot) => bot.id === id) ??
    bots.find((bot) => bot.isDefault) ??
    bots[0]
  );
}

/**
 * 分身花名册、@分身补全、任务过滤条、圆桌入口要不要出现：
 * 节点上只有 default 一个时，界面和 v0.3.1 完全一样，不多任何一个按钮。
 */
export function showBotRoster(bots: BotSummary[]): boolean {
  return bots.length >= 2;
}

export function canonicalThreadId(profileId: string, botId: string): string {
  return `botchat:${profileId}:${botId}`;
}

export function canonicalSessionKey(botId: string): string {
  return `botchat-${botId}`;
}

/** 这段对话是不是多专家圆桌：有两位以上与会的分身就是 */
export function isRoundtableThread(
  thread: Pick<ChatThread, "participantBotIds">
): boolean {
  return (thread.participantBotIds ?? []).length >= 2;
}

export function ensureCanonicalBotThread(
  threads: ChatThread[],
  profileId: string,
  bot: Pick<BotSummary, "id">,
  now = Date.now()
): { thread: ChatThread; nextThreads: ChatThread[] } {
  const id = canonicalThreadId(profileId, bot.id);
  const existing = threads.find((t) => t.id === id);
  if (existing) {
    return { thread: existing, nextThreads: threads };
  }
  const created: ChatThread = {
    id,
    // 铁律 18：标题保持 "Bot Chat" 以激活 Hermes 核心的队友协议与 message_agent
    title: "Bot Chat",
    profileId,
    botId: bot.id,
    isCanonicalBotChat: true,
    sessionKey: canonicalSessionKey(bot.id),
    lastResponseId: null,
    messages: [],
    updatedAt: now,
  };
  return { thread: created, nextThreads: [created, ...threads] };
}

/** 解析定时任务名中的 `[bot:<id>]` 前缀。官方桌面端给分身建任务时就是这样命名的 */
export function parseJobBotTag(name: string): {
  botId: string | null;
  cleanName: string;
} {
  const match = /^\[bot:([a-z0-9_-]+)\]\s*(.*)$/i.exec(name.trim());
  if (!match) return { botId: null, cleanName: name };
  return {
    botId: match[1].toLowerCase(),
    cleanName: match[2].trim() || name,
  };
}

/** 给非 default 的分身建任务时用的名字 */
export function formatBotJobName(
  botId: string | null | undefined,
  rawName: string
): string {
  const clean = rawName.trim();
  if (!botId || botId === "all" || botId === "default") return clean;
  return `[bot:${botId}] ${clean}`;
}

/**
 * 一条任务属于哪个分身：合并各分身的列表时记下的归属优先，
 * 其次是名字里的 `[bot:<id>]`（别的客户端建的任务），都没有就是 default 的。
 */
export function jobBotId(job: Pick<CronJobItem, "name" | "botId">): string {
  return job.botId || parseJobBotTag(job.name).botId || "default";
}

/**
 * 定时任务面板要读哪几张任务表。任务按分身各存各的：“全部”是 default 的加上每位具名分身自己的
 * （节点上有多位分身时才去读别位），选了谁就读谁那一张。null 表示 default 的。
 */
export function jobStoresToFetch(filter: string, bots: BotSummary[]): (string | null)[] {
  if (!filter || filter === "all") {
    const others = showBotRoster(bots)
      ? bots.filter((bot) => !bot.isDefault).map((bot) => bot.id)
      : [];
    return [null, ...others];
  }
  if (filter === "default") return [null];
  return [filter];
}

/** 判断圆桌成员的回复是否属于“无新观点静默跳过” */
export function isRoundtablePass(text: string): boolean {
  // 模型常把标记加粗或包进反引号，句末再补个句号：这些都算同一个意思。
  // 中间的下划线要留着，no_reply 自己就带一个。
  const norm = text
    .trim()
    .toLowerCase()
    .replace(/[*`~]/g, "")
    .replace(/^_+|_+$/g, "")
    .replace(/[.。!！]+$/, "")
    .trim();
  if (!norm) return true;
  return SILENT_SENTINELS.has(norm);
}

/**
 * 从一段发言中提取被 @点名的房间内分身 ID 列表（按出现先后，去重）。
 *
 * `@` 前面只要不是代号的一部分（字母、数字、`.:-_`）就算一次点名：
 * 中文里点名常常紧跟在逗号、句号后面，中间没有空格；邮箱和代码里的 a@b 不算。
 */
export function mentionedRoomBots(
  text: string,
  participantIds: string[],
  excludeBotId?: string
): string[] {
  const allowed = new Set(participantIds.map((id) => id.toLowerCase()));
  const found: string[] = [];
  const regex = /(?<![A-Za-z0-9_.:-])@([a-z0-9_-]+)/gi;
  for (const m of text.matchAll(regex)) {
    const id = m[1].toLowerCase();
    if (allowed.has(id) && id !== excludeBotId && !found.includes(id)) {
      found.push(id);
    }
  }
  return found;
}

/** 为圆桌中的某位分身构造带署名上下文的本轮提示词 */
export function buildRoundtablePrompt(
  bot: BotSummary,
  peers: BotSummary[],
  recentMessages: ChatMessage[]
): string {
  const peerDesc = peers
    .filter((p) => p.id !== bot.id)
    .map((p) => `@${p.id} (${p.name})`)
    .join(", ");

  const transcript = recentMessages
    .slice(-10)
    .filter((m) => m.presentation !== "notice" && m.content.trim().length > 0)
    .map((m) => {
      if (m.role === "user") return `[User]: ${m.content}`;
      const tag = m.authorBotId
        ? `@${m.authorBotId} (${m.authorBotName || m.authorBotId})`
        : "Assistant";
      return `[${tag}]: ${m.content}`;
    })
    .join("\n\n");

  return [
    `[Roundtable Context] 你现在是专家分身 @${bot.id} (${bot.name})，正在与 ${peerDesc || "其他专家"} 进行多专家圆桌协作。`,
    `规则：1) 只从你的专业职责（${bot.description || bot.name}）出发补充高价值增量观点或指出漏洞，不要重复他人已说过的客套话；2) 如需某位同伴接力验证，可在回复中 @对方代号；3) 如果前面的发言已经完整准确、你无需补充，请只回复 [PASS] 四个字母。`,
    `--- 最近讨论记录 ---\n${transcript}`,
    `请给出 @${bot.id} 的本轮发言（或回复 [PASS]）：`,
  ].join("\n\n");
}

/** 一场圆桌最多请几位专家 */
export const MAX_ROUNDTABLE_SEATS = 4;

/** 打开发起器时默认勾上哪几位：花名册的前三位。不足两位就一位都不勾 */
export function defaultRoundtableSeats(bots: BotSummary[]): string[] {
  const picked = bots.slice(0, 3).map((bot) => bot.id);
  return picked.length >= 2 ? picked : [];
}

/** 勾选或取消一位：已经勾上的再点一下取消；坐满了之后点别人不生效 */
export function toggleRoundtableSeat(selected: string[], botId: string): string[] {
  if (selected.includes(botId)) return selected.filter((id) => id !== botId);
  if (selected.length >= MAX_ROUNDTABLE_SEATS) return selected;
  return [...selected, botId];
}

/** 第 1 轮的发言顺序：用户在消息里 @点名 的成员排在最前（按点名的先后），其余按参与者顺序跟在后面 */
export function initialRoundtableQueue(participants: string[], userText: string): string[] {
  const mentioned = mentionedRoomBots(userText, participants);
  return [...mentioned, ...participants.filter((id) => !mentioned.includes(id))];
}

export type RoundtableStop = "settled" | "cancelled" | "turn_cap";

export type RoundtableEvent =
  | { type: "turn_started"; botId: string; round: number }
  | { type: "turn_finished"; botId: string; text: string; passed: boolean; round: number }
  | { type: "finished"; reason: RoundtableStop };

export interface RoundtableRun {
  /** 参与的 2 到 4 位分身，数组顺序就是默认的发言顺序 */
  participants: string[];
  /** 用户这一问的原文，里面的 @点名 决定谁先说 */
  userText: string;
  /** 给某位成员的这一轮提示词 */
  promptFor: (botId: string) => string;
  /**
   * 请一位成员发言，返回它的回答。这一棒没有答出来（出错或者被打断）时返回 null。
   * 每调用一次算一次发言。
   */
  speak: (botId: string, prompt: string) => Promise<string | null>;
  /** 用户有没有按 Esc */
  cancelled: () => boolean;
  onEvent: (event: RoundtableEvent) => void;
  maxRounds?: number;
  maxTurns?: number;
}

/**
 * 多专家圆桌的串行调度：一轮里按队列请成员依次发言，发言中新 @到的同伴进下一轮的追问队列。
 *
 * 铁律 20：最多 `maxRounds` 轮、总共最多 `maxTurns` 次发言；回 [PASS] 的不算有效发言；
 * 一整轮没有人说出有效内容，或者没有人被点名追问，就收轮；用户随时按 Esc 立即停。
 *
 * 返回怎么停的。调度只认 `speak` 和 `cancelled` 这两个回调，不碰界面状态。
 */
export async function runRoundtable(run: RoundtableRun): Promise<RoundtableStop> {
  const maxRounds = run.maxRounds ?? MAX_ROUNDTABLE_ROUNDS;
  const maxTurns = run.maxTurns ?? MAX_ROUNDTABLE_TURNS;
  let queue = initialRoundtableQueue(run.participants, run.userText);
  let turns = 0;

  for (let round = 1; round <= maxRounds; round += 1) {
    // 这一轮里被新点到的同伴，下一轮接着说。回 [PASS] 的和没答上来的不产生追问，
    // 所以一整轮没有一句有效发言时它自然是空的。
    const followups: string[] = [];
    while (queue.length > 0) {
      if (run.cancelled()) {
        run.onEvent({ type: "finished", reason: "cancelled" });
        return "cancelled";
      }
      if (turns >= maxTurns) {
        run.onEvent({ type: "finished", reason: "turn_cap" });
        return "turn_cap";
      }
      const speaker = queue.shift()!;
      turns += 1;
      run.onEvent({ type: "turn_started", botId: speaker, round });
      const text = await run.speak(speaker, run.promptFor(speaker));
      if (run.cancelled()) {
        run.onEvent({ type: "finished", reason: "cancelled" });
        return "cancelled";
      }
      if (text === null) continue;
      const passed = isRoundtablePass(text);
      run.onEvent({ type: "turn_finished", botId: speaker, text, passed, round });
      // 纯 [PASS] 里不会有 @，自然不产生追问
      for (const id of mentionedRoomBots(text, run.participants, speaker)) {
        if (!followups.includes(id) && !queue.includes(id)) followups.push(id);
      }
    }
    // 一整轮没有一句有效发言，或者没有人被点名追问：讨论到这里就结束了
    if (followups.length === 0) break;
    queue = followups;
  }
  run.onEvent({ type: "finished", reason: "settled" });
  return "settled";
}
