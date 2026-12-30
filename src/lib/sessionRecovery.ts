import type { ChatThread, ModelOption } from "../types.ts";
import type { Translator } from "./i18n.ts";

type Refusal = {
  operation: string; profileId: string; botId: string; code: number; reason: string;
};

export function sessionRefusal(error: unknown, profile: string, bot: string): Refusal | null {
  const e = error as Partial<Refusal> | null;
  if (e?.profileId !== profile || e.botId !== bot || !Number.isInteger(e.code) ||
      !/^(session\.(list|resume|transcript)|profiles\.list)$/.test(e.operation ?? "") ||
      !/^[a-z_]{1,64}$/.test(e.reason ?? "")) return null;
  return e as Refusal;
}

export function refusalText(error: Refusal, t: Translator) {
  const context = error.operation.endsWith(".list") ? t("cron.directoryError") : t("cron.mountError");
  const reason = error.reason === "storage_unavailable" ? t("cron.storage") : t("cron.refused");
  return `${context} · ${error.profileId} / @${error.botId} · ${error.operation} · ${reason} (${error.reason}, ${error.code})`;
}

// A failed mount never changes the binding or invalidates the whole directory.
export function failedPreview(thread: ChatThread, error: unknown) {
  const refusal = sessionRefusal(error, thread.profileId, thread.botId ?? "default");
  if (!refusal || refusal.operation.endsWith(".list")) return null;
  return { ...thread, readOnly: true, recoveredApprovals: [], recoveredClarifies: [], pausedUnknown: null };
}

export function remoteModelOverride(model?: string | null, provider?: string | null,
  inherited?: string | null, inheritedProvider?: string | null): ModelOption | null {
  if (!model || model === "hermes-agent" || (model === inherited &&
      (!provider || !inheritedProvider || provider === inheritedProvider))) return null;
  return { id: model, label: model, provider: provider ?? null };
}

export function shouldSwitchModel(value: ModelOption | null, effortOnly: boolean, local: ModelOption | null,
  remote: ModelOption | null) {
  return !!value || (!effortOnly && !!(local || remote));
}
