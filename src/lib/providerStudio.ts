import type { TranslationKey } from "./i18n.ts";
export type ProviderApiMode =
  | "chat_completions"
  | "codex_responses"
  | "anthropic_messages";
export interface CustomEndpointPreset {
  id: string;
  labelKey: TranslationKey;
  defaultSlug: string;
  baseUrl: string;
  apiMode: ProviderApiMode;
  optionalKey: boolean;
}
export const ENDPOINT_PRESETS: readonly CustomEndpointPreset[] = [
  {
    id: "oneapi",
    labelKey: "providers.preset.oneapi",
    defaultSlug: "oneapi",
    baseUrl: "https://api.example.com/v1",
    apiMode: "chat_completions",
    optionalKey: false,
  },
  {
    id: "ollama",
    labelKey: "providers.preset.ollama",
    defaultSlug: "ollama-local",
    baseUrl: "http://127.0.0.1:11434/v1",
    apiMode: "chat_completions",
    optionalKey: true,
  },
  {
    id: "lmstudio",
    labelKey: "providers.preset.lmstudio",
    defaultSlug: "lmstudio-local",
    baseUrl: "http://127.0.0.1:1234/v1",
    apiMode: "chat_completions",
    optionalKey: true,
  },
  {
    id: "vllm",
    labelKey: "providers.preset.vllm",
    defaultSlug: "vllm-server",
    baseUrl: "http://127.0.0.1:8000/v1",
    apiMode: "chat_completions",
    optionalKey: true,
  },
  {
    id: "responses",
    labelKey: "providers.preset.responses",
    defaultSlug: "responses-gw",
    baseUrl: "https://api.openai.com/v1",
    apiMode: "codex_responses",
    optionalKey: false,
  },
  {
    id: "anthropic-proxy",
    labelKey: "providers.preset.anthropic",
    defaultSlug: "claude-proxy",
    baseUrl: "https://api.anthropic.com",
    apiMode: "anthropic_messages",
    optionalKey: false,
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
/**
 * 清洗用户粘贴的 Base URL：
 * - 去除首尾空白和多余尾斜杠；
 * - 若用户误将完整接口路径（如 `.../v1/chat/completions`、`.../v1/responses`、`.../v1/messages`、`.../v1/models`）贴入，自动剥离尾部动作段，防止出现 `/v1/chat/completions/chat/completions`！
 */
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
/**
 * 生成实时请求路径预览，帮助用户一眼发现是否漏写或多写了 `/v1`
 */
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
/**
 * 当用户未手动填渠道代号时，从显示名称或 Base URL 域名自动推导合法的 `providers.<slug>` 代号（借鉴上游 #38975）
 */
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
  builtins: ProviderStatus[];
  customProviders: CustomProvider[];
  clientCustomModels: ConfiguredModel[];
}

export function validBaseUrl(raw: string) {
  try {
    const url = new URL(raw);
    return /^https?:\/\//.test(raw) && !/[\\?#\s]/.test(raw) && !url.username && !url.password;
  } catch { return false; }
}

export function mergeProbe(previous: ConfiguredModel[], discovered: ConfiguredModel[]) {
  const rows = new Map(previous.map(m => [m.id, m]));
  for (const m of discovered) if (!rows.has(m.id)) rows.set(m.id, m);
  return [...rows.values()];
}

export function providerError(error: unknown): TranslationKey {
  const code = String(error);
  switch (code) {
    case "config": case "invalid": case "scope": case "conflict": case "partial":
    case "origin": case "url": case "network": case "response": case "redirect":
    case "tooLarge": case "missing": case "savedRejected": case "newRejected": case "ssh":
      return `providers.error.${code}`;
    default: return "providers.error.config";
  }
}
