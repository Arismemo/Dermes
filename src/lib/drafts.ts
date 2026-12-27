import type { ChatThread, ComposerAttachment, ModelOverride } from "../types.ts";
import { normalizeModelOverride } from "./threads.ts";

export interface ComposerDraft {
  text: string;
  attachments: ComposerAttachment[];
  workingDir: string | null;
  modelOverride: ModelOverride | null;
  hold?: "unknown_execution_409" | "admission_queued_503";
  reasoningEffort: string | null;
  // 保留旧版本的模型/提供商校验，防止同名模型误用档位。
  effortSource?: { model: string; provider: string };
  textVersion?: number;
}
export type Drafts = Record<string, ComposerDraft>;
export const DRAFTS_KEY = "dermes_drafts_v1";

export function emptyDraft(thread?: ChatThread | null): ComposerDraft {
  return {
    text: "", attachments: [], workingDir: thread?.workingDir ?? null,
    modelOverride: thread?.modelOverride ?? null, reasoningEffort: null,
  };
}

export function restoreDraftsFromStorage(raw: string | null): Drafts {
  const drafts: Drafts = {};
  if (!raw) return drafts;
  const string = (v: unknown) => typeof v === "string" ? v : null;
  try {
    for (const [key, item] of Object.entries(JSON.parse(raw))) {
      if (!/^(thread|new):/.test(key) || !item || typeof item !== "object") continue;
      const d = item as Partial<ComposerDraft>;
      drafts[key] = {
        text: string(d.text) ?? "", attachments: [], workingDir: string(d.workingDir),
        modelOverride: string(d.modelOverride) ?? normalizeModelOverride(d.modelOverride),
        ...((d.hold === "unknown_execution_409" || d.hold === "admission_queued_503") && { hold: d.hold }),
        reasoningEffort: string(d.reasoningEffort),
        ...(typeof d.effortSource?.model === "string" && typeof d.effortSource.provider === "string"
          ? { effortSource: { model: d.effortSource.model, provider: d.effortSource.provider } } : {}),
      };
    }
  } catch { return {}; }
  return drafts;
}

export function serializeDraftsForStorage(map: Drafts): string {
  return JSON.stringify(Object.fromEntries(Object.entries(map).flatMap(([key, d]) => {
    const { text, workingDir, modelOverride, reasoningEffort, effortSource, hold } = d;
    return hold || text || workingDir || modelOverride || reasoningEffort
      ? [[key, { text, workingDir, modelOverride, reasoningEffort, effortSource, hold }]] : [];
  })));
}

// 只消费本次提交的快照。慢绑定期间新写的文字（包括重新输入的同一句）及晚到附件留在原槽。
export function consumeDraft(map: Drafts, key: string, sent: ComposerDraft, target = key): Drafts {
  const current = map[key] ?? sent;
  const unchanged = current.textVersion === sent.textVersion && current.text === sent.text;
  const attachments = current.attachments.filter(a => !sent.attachments.includes(a));
  const next = { ...map, [key]: { ...current, text: unchanged ? "" : current.text, attachments } };
  if (target !== key) {
    next[target] = { ...sent, text: "", attachments: [] };
    if (unchanged && !attachments.length && current.workingDir === sent.workingDir &&
        current.modelOverride === sent.modelOverride && current.reasoningEffort === sent.reasoningEffort) {
      delete next[key];
    }
  }
  return next;
}

export function returnDraft(current: ComposerDraft, sent: ComposerDraft): ComposerDraft {
  return {
    ...current,
    text: [sent.text, current.text].filter(Boolean).join("\n"),
    attachments: [...sent.attachments, ...current.attachments.filter(a => !sent.attachments.includes(a))],
  };
}

export function continuationDraft(source: ComposerDraft, fallback: string): ComposerDraft {
  return { ...source, text: source.text || fallback };
}
