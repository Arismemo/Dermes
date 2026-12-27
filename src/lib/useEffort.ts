import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { scopeKey } from "./sessionHistory";

type Options = { model: string; provider: string; levels: string[] };
type Preference = { model: string; provider: string; level: string };
const prefix = "dermes_effort_v1:";
function load(key: string): Preference | null {
  try { return JSON.parse(localStorage.getItem(prefix + key) || "null"); }
  catch { return null; }
}

export function useEffort(profileId: string, botId: string, id: string, model: string | null,
  paletteOpen: boolean, blocked: boolean) {
  const key = scopeKey(profileId, botId, id);
  const [revision, setRevision] = useState(0);
  const saved = load(key);
  const query = JSON.stringify([key, model, revision]);
  const [result, setResult] = useState<{ query: string; options?: Options; error?: string }>();
  const needsCheck = !blocked && (paletteOpen || Boolean(saved));
  useEffect(() => {
    if (!needsCheck) return;
    let stale = false;
    invoke<Options>("reasoning_options", { profileId, botId, model })
      .then(options => { if (!stale) setResult({ query, options }); })
      .catch(() => { if (!stale) setResult({ query, error: "无法核实模型能力" }); });
    return () => { stale = true; };
  }, [query, needsCheck, profileId, botId, model]);
  const data = result?.query === query ? result : undefined;
  const options = data?.options;
  const level = !blocked && saved && options && saved.model === options.model &&
    saved.provider === options.provider && options.levels.includes(saved.level) ? saved.level : null;
  const set = (value: string | null) => {
    if (value && options?.levels.includes(value)) {
      localStorage.setItem(prefix + key, JSON.stringify({ model: options.model, provider: options.provider, level: value }));
    } else localStorage.removeItem(prefix + key);
    if (!value) setRevision(n => n + 1);
    else setResult(prev => prev && { ...prev });
  };
  const transfer = (newId: string) => {
    if (!id && saved) {
      localStorage.setItem(prefix + scopeKey(profileId, botId, newId), JSON.stringify(saved));
      localStorage.removeItem(prefix + key);
    }
  };
  const hint = blocked ? "当前会话不可设置" : data?.error ?? (!options ? "正在核实模型能力…" :
    options.levels.length ? options.model : options.model + " 未声明可用档位");
  return { level, set, transfer, hint, levels: blocked ? [] : options?.levels ?? [],
    checking: !blocked && Boolean(saved) && !data, inactive: Boolean(saved && !level) };
}
