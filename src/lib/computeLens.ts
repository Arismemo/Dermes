import type { Translator } from "./i18n.ts";
import type {
  BotSummary,
  ModelOption,
  ProfilePublic,
} from "../types.ts";

export const COMPUTE_MRU_STORAGE_KEY = "dermes_compute_mru_v1";
export const COMPUTE_PREFS_STORAGE_KEY = "dermes_compute_prefs_v1";
export const MAX_RENDERED_MODELS = 60;
const MAX_MRU_ITEMS = 8;

const EFFORT_LABELS = {
  minimal: "极简",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "极高", max: "最大", ultra: "超高", persistent: "持续", none: "关闭",
};

const EFFORT_ALIASES: Record<string, string | null> = {
  default: null,
  off: null,
  none: null,
  reset: null,
  auto: null,
  min: "minimal",
  minimal: "minimal",
  l: "low",
  low: "low",
  m: "medium",
  med: "medium",
  medium: "medium",
  h: "high",
  high: "high",
  max: "max", ultra: "ultra", persistent: "persistent",
  xh: "xhigh",
  xhigh: "xhigh",
};

export interface ComputeMruEntry {
  provider: string | null;
  id: string;
  label: string;
  lastEffort: string | null;
  usedAt: number;
}

export interface EffectiveCompute {
  requestModel: ModelOption | null;
  modelId: string;
  provider: string | null;
  label: string;
  reasoningEffort: string | null;
  supportsReasoning: boolean;
  availableEfforts: string[];
  /** 是否存在会话/草稿级临时覆盖（决定 L2 微胶囊是否显影） */
  hasSessionOverride: boolean;
  hasModelOverride: boolean;
  hasEffortOverride: boolean;
  /** 恢复默认时展示的继承来源描述，如 "@architect · gpt-6.3-astra" */
  inheritedSummary: string;
  /** 当前模型 ID 是否在多个渠道下同名共存（决定胶囊是否冠以 provider/ 前缀） */
  isAmbiguousAcrossProviders: boolean;
}

/** 模型在多渠道目录中的复合唯一键 */
export function modelKeyOf(
  provider: string | null | undefined,
  id: string
): string {
  return `${(provider || "").trim().toLowerCase()}::${id.trim()}`;
}

export function formatEffortLabel(effort: string | null | undefined, t?: Translator): string {
  if (!effort) return t ? t("effort.default") : "默认";
  const key = effort.trim().toLowerCase() as keyof typeof EFFORT_LABELS;
  if (!Object.prototype.hasOwnProperty.call(EFFORT_LABELS, key)) return effort;
  return t ? t(`effort.${key}`) : EFFORT_LABELS[key];
}

/** 解析 /e <arg> 或 /effort <arg> 中的档位别名；无法识别时返回 undefined */
export function parseEffortAlias(
  raw: string
): { valid: true; effort: string | null } | { valid: false } {
  const key = raw.trim().toLowerCase();
  if (!key) return { valid: false };
  if (Object.prototype.hasOwnProperty.call(EFFORT_ALIASES, key)) {
    return { valid: true, effort: EFFORT_ALIASES[key] };
  }
  return { valid: false };
}

/** 找出在当前目录中跨越 >= 2 个不同 provider 出现的同名 model.id 集合 */
export function ambiguousModelIdsOf(models: ModelOption[]): Set<string> {
  const providersById = new Map<string, Set<string>>();
  for (const m of models) {
    const p = (m.provider || "").trim().toLowerCase();
    const set = providersById.get(m.id) ?? new Set<string>();
    set.add(p);
    providersById.set(m.id, set);
  }
  const ambiguous = new Set<string>();
  for (const [id, set] of providersById.entries()) {
    if (set.size >= 2) ambiguous.add(id);
  }
  return ambiguous;
}

/** 提取当前节点去重后的渠道列表（仅当长度 >= 2 时 UI 才展示渠道过滤条） */
export function extractProviders(models: ModelOption[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of models) {
    const p = (m.provider || "").trim();
    if (p && !seen.has(p.toLowerCase())) {
      seen.add(p.toLowerCase());
      out.push(p);
    }
  }
  return out;
}

export function findCatalogModel(
  models: ModelOption[],
  provider: string | null | undefined,
  id: string | null | undefined
): ModelOption | undefined {
  if (!id) return undefined;
  const cleanId = id.trim();
  const cleanProvider = (provider || "").trim().toLowerCase();
  const matches = models.filter(m => m.id === cleanId);
  return matches.find(m => (m.provider ?? "").toLowerCase() === cleanProvider)
    ?? (!cleanProvider && matches.length === 1 ? matches[0] : undefined);
}

export const keyOf = (m: ModelOption) => modelKeyOf(m.provider, m.id);

export function uniqueModels(models: ModelOption[]) {
  return [...new Map(models.map(m => [keyOf(m), m])).values()];
}

export function effortsForModel(model?: ModelOption): string[] {
  return model?.supportsReasoning === true ? model.reasoningEfforts ?? ["low", "medium", "high"] : [];
}

type ComputeParams = {
  t?: Translator;
  models: ModelOption[];
  activeProfile?: ProfilePublic | null;
  activeBot?: BotSummary | null;
  explicitDefault?: boolean;
  sessionModelOverride: ModelOption | null;
  sessionReasoningEffort: string | null;
  effortSource?: { model: string; provider: string };
  activeModelFromHealth?: string | null;
  runtimeProvider?: string | null;
};

// hermes-agent 是服务端入口，不把它当成 Gateway 可以直接运行的模型。
export function resolveEffectiveCompute(params: ComputeParams): EffectiveCompute {
  const { models, activeProfile: node, sessionModelOverride: override, effortSource } = params;
  const bot = params.activeBot?.isDefault && !(params.explicitDefault && (params.activeBot.model || params.activeBot.reasoningEffort)) ? null : params.activeBot;
  const nodeId = node?.model?.trim();
  const bound = bot?.model?.trim() || (nodeId !== "hermes-agent" && nodeId) || null;
  const baseId = bound ?? (params.activeModelFromHealth || "hermes-agent");
  const baseProvider = bot?.model ? bot.provider : node?.provider || (!bound ? params.runtimeProvider : null);
  const base = findCatalogModel(models, baseProvider, baseId);
  const inheritedLevel = bot?.reasoningEffort || (!bot?.model ? node?.reasoningEffort : null);
  const inherited = inheritedLevel && effortsForModel(base).includes(inheritedLevel) ? inheritedLevel : null;
  const owner = bot ? "@" + bot.id : node?.name || params.t?.("compute.nodeDefault") || "节点默认";
  const inheritedSummary = [owner, base?.label || baseId, inherited && formatEffortLabel(inherited, params.t)].filter(Boolean).join(" · ");
  const modelId = override?.id ?? baseId;
  const route = override ? override.provider : baseProvider;
  const match = findCatalogModel(models, route, modelId);
  const provider = route || match?.provider || null;
  const availableEfforts = effortsForModel(match);
  const sourceMatches = !effortSource ||
    modelKeyOf(effortSource.provider, effortSource.model) === modelKeyOf(provider, modelId);
  const level = params.sessionReasoningEffort;
  const hasEffortOverride = Boolean(sourceMatches && level && availableEfforts.includes(level));
  const reasoningEffort = hasEffortOverride ? level : override ? null : inherited;
  return {
    modelId, provider, label: match?.label || override?.label || modelId,
    reasoningEffort, availableEfforts, supportsReasoning: availableEfforts.length > 0,
    hasEffortOverride, hasModelOverride: Boolean(override),
    hasSessionOverride: Boolean(override || hasEffortOverride), inheritedSummary,
    isAmbiguousAcrossProviders: ambiguousModelIdsOf(models).has(modelId),
    // L4 保持运行时选择权，避免把健康检查的展示值固定到下一轮。
    requestModel: (override || bound || reasoningEffort || node?.provider) && modelId !== "hermes-agent"
      ? { id: modelId, provider, label: match?.label ?? modelId } : null,
  };
}

/** 支持 `provider/keyword` 斜杠语法与渠道胶囊联合过滤 */
export function filterModelsForLens(
  models: ModelOption[],
  query: string,
  providerFilter = "all", limit = MAX_RENDERED_MODELS
): ModelOption[] {
  let prefix = false;
  let activeProvider =
    providerFilter && providerFilter !== "all"
      ? providerFilter.toLowerCase()
      : "";
  let needle = query.trim().toLowerCase();

  // 解析搜索框内直接敲入的 `openrouter/claude` 语法
  if (needle.includes("/")) {
    const [left, ...rest] = needle.split("/");
    const candidateProv = left.trim();
    const hasMatchingProv = models.some((m) =>
      (m.provider || "").toLowerCase().startsWith(candidateProv)
    );
    if (candidateProv && hasMatchingProv) {
      activeProvider = candidateProv;
      prefix = !models.some(m => m.provider?.toLowerCase() === candidateProv);
      needle = rest.join("/").trim();
    }
  }

  const byProvider = activeProvider
    ? models.filter((m) =>
        prefix ? m.provider?.toLowerCase().startsWith(activeProvider) : m.provider?.toLowerCase() === activeProvider
      )
    : models;

  if (!needle) return byProvider.slice(0, limit);

  const prefixHits: ModelOption[] = [];
  const substringHits: ModelOption[] = [];
  for (const m of byProvider) {
    const idLow = m.id.toLowerCase();
    const labelLow = m.label.toLowerCase();
    const provLow = (m.provider || "").toLowerCase();
    if (idLow.startsWith(needle) || labelLow.startsWith(needle)) {
      prefixHits.push(m);
    } else if (
      idLow.includes(needle) ||
      labelLow.includes(needle) ||
      provLow.includes(needle)
    ) {
      substringHits.push(m);
    }
  }
  return [...prefixHits, ...substringHits].slice(0, limit);
}

/** L1 面板内按 ← / → 键单步拨动强度（不循环越界，左端为 null 默认） */
export function stepReasoningEffort(
  availableEfforts: string[],
  current: string | null,
  direction: -1 | 1
): string | null {
  if (availableEfforts.length === 0) return null;
  const sequence: (string | null)[] = [null, ...availableEfforts];
  const idx = Math.max(0, sequence.indexOf(current));
  const nextIdx = Math.min(
    sequence.length - 1,
    Math.max(0, idx + direction)
  );
  return sequence[nextIdx];
}

/** L2 微胶囊点击尾巴原位循环切换强度（默认 -> 低 -> 中 -> 高 -> 默认） */
export function cycleReasoningEffort(
  availableEfforts: string[],
  current: string | null
): string | null {
  if (availableEfforts.length === 0) return null;
  const sequence: (string | null)[] = [null, ...availableEfforts];
  const idx = sequence.indexOf(current);
  return sequence[(idx + 1) % sequence.length];
}

export function loadComputeMru(
  storageValue: string | null,
  availableModels: ModelOption[]
): ModelOption[] {
  if (!storageValue) return [];
  try {
    const parsed = JSON.parse(storageValue) as ComputeMruEntry[];
    if (!Array.isArray(parsed)) return [];
    const matched: ModelOption[] = [];
    for (const item of parsed) {
      const found = availableModels.find(m => keyOf(m) === keyOf(item));
      if (
        found &&
        !matched.some(
          (x) => modelKeyOf(x.provider, x.id) === modelKeyOf(found.provider, found.id)
        )
      ) {
        matched.push(found);
      }
      if (matched.length >= 4) break;
    }
    return matched;
  } catch {
    return [];
  }
}

export function updateComputeMruList(
  existingJson: string | null,
  selected: ModelOption,
  effort: string | null,
  now = Date.now()
): string {
  let list: ComputeMruEntry[] = [];
  try {
    const parsed = existingJson ? JSON.parse(existingJson) : [];
    if (Array.isArray(parsed)) list = parsed.filter(m => typeof m?.id === "string" && (!m.provider || typeof m.provider === "string"));
  } catch {
    list = [];
  }
  const key = modelKeyOf(selected.provider, selected.id);
  const filtered = list.filter((item) => modelKeyOf(item.provider, item.id) !== key);
  const next: ComputeMruEntry[] = [
    {
      provider: selected.provider ?? null,
      id: selected.id,
      label: selected.label,
      lastEffort: effort,
      usedAt: now,
    },
    ...filtered,
  ].slice(0, MAX_MRU_ITEMS);
  return JSON.stringify(next);
}

// 习惯按节点和分身隔离。只记住手选偏好，不在切换草稿时自动应用。
function buckets(key: string): Record<string, unknown> {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "{}");
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
  } catch { /* 隐私模式或损坏的缓存 */ }
  return {};
}

export function recentModels(scope: string, models: ModelOption[]) {
  return loadComputeMru(JSON.stringify(buckets(COMPUTE_MRU_STORAGE_KEY)[scope]), models);
}

export function stagedFor(scope: string, model: ModelOption, compute: EffectiveCompute) {
  if (keyOf(model) === modelKeyOf(compute.provider, compute.modelId)) return compute.reasoningEffort;
  const prefs = buckets(COMPUTE_PREFS_STORAGE_KEY)[scope] as Record<string, unknown> | undefined;
  const value = prefs?.[keyOf(model)];
  return typeof value === "string" && effortsForModel(model).includes(value) ? value : null;
}

export function rememberSelection(scope: string, model: ModelOption, level: string | null) {
  try {
    const recent = buckets(COMPUTE_MRU_STORAGE_KEY);
    recent[scope] = JSON.parse(updateComputeMruList(JSON.stringify(recent[scope]), model, level));
    localStorage.setItem(COMPUTE_MRU_STORAGE_KEY, JSON.stringify(recent));
    const prefs = buckets(COMPUTE_PREFS_STORAGE_KEY);
    prefs[scope] = { ...(prefs[scope] as object), [keyOf(model)]: level };
    localStorage.setItem(COMPUTE_PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch { /* 本次选择仍有效 */ }
}
