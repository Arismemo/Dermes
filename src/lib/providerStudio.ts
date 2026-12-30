import type { TranslationKey } from "./i18n.ts";

export type ProviderApiMode =
  | "chat_completions"
  | "codex_responses"
  | "anthropic_messages";

export type StudioOrigin = "direct" | "compute" | "inspector" | "settings";

export interface CustomEndpointPreset {
  id: string;
  labelKey: TranslationKey;
  category: "gateway" | "local";
  defaultName: string;
  defaultSlug: string;
  baseUrl: string;
  apiMode: ProviderApiMode;
  optionalKey: boolean;
}

export const ENDPOINT_PRESETS: readonly CustomEndpointPreset[] = [
  {
    id: "oneapi",
    labelKey: "providers.preset.oneapi",
    category: "gateway",
    defaultName: "OneAPI / NewAPI",
    defaultSlug: "oneapi",
    baseUrl: "https://api.example.com/v1",
    apiMode: "chat_completions",
    optionalKey: false,
  },
  {
    id: "responses",
    labelKey: "providers.preset.responses",
    category: "gateway",
    defaultName: "Responses Gateway",
    defaultSlug: "responses-gw",
    baseUrl: "https://api.openai.com/v1",
    apiMode: "codex_responses",
    optionalKey: false,
  },
  {
    id: "anthropic-proxy",
    labelKey: "providers.preset.anthropic",
    category: "gateway",
    defaultName: "Claude Compatible Proxy",
    defaultSlug: "claude-proxy",
    baseUrl: "https://api.anthropic.com",
    apiMode: "anthropic_messages",
    optionalKey: false,
  },
  {
    id: "ollama",
    labelKey: "providers.preset.ollama",
    category: "local",
    defaultName: "Ollama",
    defaultSlug: "ollama-local",
    baseUrl: "http://127.0.0.1:11434/v1",
    apiMode: "chat_completions",
    optionalKey: true,
  },
  {
    id: "lmstudio",
    labelKey: "providers.preset.lmstudio",
    category: "local",
    defaultName: "LM Studio",
    defaultSlug: "lmstudio-local",
    baseUrl: "http://127.0.0.1:1234/v1",
    apiMode: "chat_completions",
    optionalKey: true,
  },
  {
    id: "vllm",
    labelKey: "providers.preset.vllm",
    category: "local",
    defaultName: "vLLM / SGLang",
    defaultSlug: "vllm-server",
    baseUrl: "http://127.0.0.1:8000/v1",
    apiMode: "chat_completions",
    optionalKey: true,
  },
] as const;

const RESERVED_PROVIDER_IDS = new Set([
  "auto",
  "default",
  "openrouter",
  "anthropic",
  "openai",
  "deepseek",
  "gemini",
  "xai",
  "zai",
  "kimi-coding",
  "fireworks",
  "minimax",
  "lmstudio",
  "nous",
  "portal",
]);

/** 自动剥离用户粘贴 Base URL 时误带的 /chat/completions、/responses、/messages、/models 尾部路径 */
export function normalizeProviderBaseUrl(raw: string): string {
  let cleaned = raw.trim().replace(/\/+$/, "");
  for (const suffix of [
    "/chat/completions",
    "/responses",
    "/messages",
    "/models",
  ]) {
    if (cleaned.toLowerCase().endsWith(suffix)) {
      cleaned = cleaned.slice(0, -suffix.length).replace(/\/+$/, "");
      break;
    }
  }
  return cleaned;
}

/** 生成单行实时请求路径预览，直观暴露漏写或多写 /v1 的问题 */
export function previewResolvedEndpoint(
  rawBaseUrl: string,
  apiMode: ProviderApiMode
): string {
  const base = normalizeProviderBaseUrl(rawBaseUrl);
  if (!base) return "";
  if (apiMode === "anthropic_messages") {
    return base.endsWith("/v1") ? `${base}/messages` : `${base}/v1/messages`;
  }
  const route = apiMode === "codex_responses" ? "responses" : "chat/completions";
  if (/\/v\d+(?:beta\d*)?$/i.test(base)) {
    return `${base}/${route}`;
  }
  return `${base}/v1/${route}`;
}

/** 从渠道名称或 Base URL 域名自动推导合法的 providers.<slug> 代号，免去普通用户手填英文 ID */
export function deriveProviderSlug(name: string, baseUrl: string): string {
  const fromName = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  let candidate = fromName;
  if (!candidate || candidate.length < 2) {
    try {
      const url = new URL(baseUrl.trim());
      const host = url.hostname
        .toLowerCase()
        .replace(/^api\./, "")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
      candidate = url.port ? `${host}-${url.port}` : host;
    } catch {
      candidate = "custom-endpoint";
    }
  }
  candidate = candidate.slice(0, 40).replace(/-+$/g, "") || "custom-endpoint";
  if (RESERVED_PROVIDER_IDS.has(candidate)) {
    candidate = `${candidate}-custom`;
  }
  return candidate;
}

export function validateProviderSlug(raw: string): TranslationKey | null {
  const s = raw.trim();
  if (!/^[a-z0-9][a-z0-9_-]{1,47}$/.test(s)) {
    return "providers.error.invalidSlug";
  }
  if (RESERVED_PROVIDER_IDS.has(s)) {
    return "providers.error.reservedSlug";
  }
  return null;
}

/** 对探测与已选模型排序：首选模型排第一，已勾选模型永远置顶，其余按字母序排列 */
export function sortCandidateModels<T extends { id: string }>(
  items: readonly T[],
  selectedIds: ReadonlySet<string>,
  primaryId?: string | null
): T[] {
  return [...items].sort((a, b) => {
    const aPrimary = a.id === primaryId ? 1 : 0;
    const bPrimary = b.id === primaryId ? 1 : 0;
    if (aPrimary !== bPrimary) return bPrimary - aPrimary;
    const aSel = selectedIds.has(a.id) ? 1 : 0;
    const bSel = selectedIds.has(b.id) ? 1 : 0;
    if (aSel !== bSel) return bSel - aSel;
    return a.id.localeCompare(b.id);
  });
}

/** Hermes 工具调用要求上下文窗口至少 64,000 tokens，低于此值时给出非阻断式琥珀色温和预警 */
export function isBelowRecommendedContextLength(
  contextLength?: number | null
): boolean {
  return (
    typeof contextLength === "number" &&
    Number.isFinite(contextLength) &&
    contextLength > 0 &&
    contextLength < 64_000
  );
}

export interface ConfiguredModel {
  id: string;
  contextLength?: number;
  supportsReasoning?: boolean;
}

export interface ProbeModelsResult {
  latencyMs: number;
  models: ConfiguredModel[];
}

export interface ProviderStatus {
  id: string;
  name: string;
  keyEnv: string;
  hasKey: boolean;
  optionalKey?: boolean;
}

export interface CustomProvider extends ProviderStatus {
  apiMode: ProviderApiMode;
  baseUrl: string;
  defaultModel?: string;
  discoverModels: boolean;
  models: ConfiguredModel[];
}

export interface ProvidersWorkspaceState {
  capability: "local" | "ssh" | "http_client_only";
  botId: string;
  route: string;
  activeProvider?: string | null;
  activeModel?: string | null;
  builtins: ProviderStatus[];
  customProviders: CustomProvider[];
  clientCustomModels: ConfiguredModel[];
}

export function validBaseUrl(raw: string) {
  try {
    const url = new URL(raw);
    return /^https?:\/\//.test(raw) && !/[\\?#\s]/.test(raw) && !url.username && !url.password;
  } catch {
    return false;
  }
}

export function mergeProbe(previous: ConfiguredModel[], discovered: ConfiguredModel[]) {
  const rows = new Map(previous.map(m => [m.id, m]));
  for (const m of discovered) if (!rows.has(m.id)) rows.set(m.id, m);
  return [...rows.values()];
}

export function providerError(error: unknown): TranslationKey {
  const code = String(error);
  switch (code) {
    case "config":
    case "invalid":
    case "scope":
    case "conflict":
    case "partial":
    case "origin":
    case "url":
    case "network":
    case "response":
    case "redirect":
    case "tooLarge":
    case "missing":
    case "savedRejected":
    case "newRejected":
    case "ssh":
      return `providers.error.${code}`;
    default:
      return "providers.error.config";
  }
}
