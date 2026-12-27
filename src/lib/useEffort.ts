import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { scopeKey } from "./sessionHistory";
import type { ComposerDraft } from "./drafts";

type Options = { model: string; provider: string; levels: string[] };

// 旧版按会话单独保存档位。新草稿优先，旧记录在修改或首发迁移后失效。
export function legacyEffort(profileId: string, botId: string, id: string) {
  const key = "dermes_effort_v1:" + scopeKey(profileId, botId, id);
  try {
    const saved = JSON.parse(localStorage.getItem(key) || "null");
    if (typeof saved?.level === "string" && typeof saved.model === "string" && typeof saved.provider === "string") {
      return { reasoningEffort: saved.level as string, effortSource: { model: saved.model, provider: saved.provider } };
    }
  } catch { /* 损坏的旧配置不生效 */ }
  return {};
}

export function forgetLegacyEffort(profileId: string, botId: string, id: string) {
  try { localStorage.removeItem("dermes_effort_v1:" + scopeKey(profileId, botId, id)); }
  catch { /* 仍可在内存里切换档位 */ }
}

export function useEffort(profileId: string, botId: string, id: string, model: string | null,
  paletteOpen: boolean, blocked: boolean, draft: ComposerDraft,
  update: (change: (d: ComposerDraft) => ComposerDraft) => void,
  onFailure: (profile: string, bot: string, message: string) => void) {
  const key = scopeKey(profileId, botId, id);
  const [revision, setRevision] = useState(0);
  const { reasoningEffort: saved, effortSource: source } = draft;
  const query = JSON.stringify([key, model, revision]);
  const [result, setResult] = useState<{ query: string; options?: Options; error?: string }>();
  const needsCheck = !blocked && (paletteOpen || Boolean(saved));
  useEffect(() => {
    if (!needsCheck) return;
    let stale = false;
    invoke<Options>("reasoning_options", { profileId, botId, model })
      .then(options => { if (!stale) setResult({ query, options }); })
      .catch(err => {
        if (stale) return;
        onFailure(profileId, botId, String(err));
        setResult({ query, error: "无法核实模型能力" });
      });
    return () => { stale = true; };
  }, [query, needsCheck, profileId, botId, model, onFailure]);
  const data = result?.query === query ? result : undefined;
  const options = data?.options;
  const level = !blocked && saved && options && (!source ||
    (source.model === options.model && source.provider === options.provider)) &&
    options.levels.includes(saved) ? saved : null;
  const set = (value: string | null) => {
    const selected = value && options?.levels.includes(value) ? value : null;
    update(d => ({ ...d, reasoningEffort: selected, effortSource: selected && options
      ? { model: options.model, provider: options.provider } : undefined }));
    forgetLegacyEffort(profileId, botId, id);
    if (!value) setRevision(n => n + 1);
  };
  const hint = blocked ? "当前会话不可设置" : data?.error ?? (!options ? "正在核实模型能力…" :
    options.levels.length ? options.model : options.model + " 未声明可用档位");
  return { level, set, hint, levels: blocked ? [] : options?.levels ?? [],
    checking: !blocked && Boolean(saved) && !data, inactive: Boolean(saved && !level) };
}
