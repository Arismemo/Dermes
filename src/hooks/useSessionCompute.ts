import { remoteModelOverride, shouldSwitchModel } from "../lib/sessionRecovery";
import type { Translator } from "../lib/i18n";
import { useEffect, useMemo, type RefObject } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { BotSummary, ChatThread, ModelOption, ProfilePublic } from "../types";
import { requestId as newRequestId } from "../lib/apiErrors";
import {
  effortsForModel, findCatalogModel, keyOf, modelKeyOf, rememberSelection, resolveEffectiveCompute,
} from "../lib/computeLens";
import type { ComposerDraft } from "../lib/drafts";
import { scopeKey } from "../lib/sessionHistory";
import { normalizeModelOverride } from "../lib/threads";
import { forgetLegacyEffort } from "../lib/useEffort";
import { draftSlotKeyOf, type WorkspaceNavState } from "../lib/workspaceNav";
import { errorText } from "./shared";
import type { SessionDirectories } from "./useSessionDirectories";
import type { StreamState } from "./useStreamController";
import type { ThreadStorage } from "./useThreadStorage";

interface Args {
  stream: StreamState;
  storage: ThreadStorage;
  session: SessionDirectories;
  navRef: RefObject<WorkspaceNavState>;
  draft: ComposerDraft;
  draftKey: string;
  updateDraft: (change: (current: ComposerDraft) => ComposerDraft) => void;
  activeProfile: ProfilePublic | undefined;
  activeBot: BotSummary | undefined;
  t: Translator;
  showToast: (text: string, path?: string) => void;
}

/** 当前对话实际用的模型和思考强度，以及对它们和工作目录的修改 */
export function useSessionCompute({
  t, stream, storage, session, navRef, draft, draftKey, updateDraft, activeProfile, activeBot, showToast,
}: Args) {
  const { activeRequestIdRef, sendPendingRef, restoring } = stream;
  const { setThreads } = storage;
  const {
    activeProfileId, activeThreadId, activeBotId, round, connection, native, botsWorkspace, catalog, models,
    selection, preview, setPreview, reading, readError, currentThread, blockedByRecovery,
  } = session;

  const activeModelOverride = useMemo(() => normalizeModelOverride(draft.modelOverride, models), [draft.modelOverride, models]);
  const computeScope = scopeKey(activeProfileId, activeBotId, "");
  const sessionModel = currentThread?.sessionModel !== "hermes-agent" ? currentThread?.sessionModel : null;
  const runtimeModel = catalog?.runtimeModel || (activeBotId === "default" ? connection?.activeModel : null);
  const runtimeProvider = catalog?.runtimeProvider;
  const [baseCompute, compute, snapshotOverride] = useMemo(() => {
    const params = { t, activeProfile, activeBot, explicitDefault: botsWorkspace?.isLocalGateway, models,
      activeModelFromHealth: runtimeModel, runtimeProvider };
    const base = resolveEffectiveCompute({ ...params, sessionModelOverride: null, sessionReasoningEffort: null });
    const snapshot = native && currentThread?.remoteSessionId
      ? remoteModelOverride(sessionModel, currentThread.sessionProvider, base.modelId, base.provider) : null;
    const selected = resolveEffectiveCompute({ ...params,
      activeModelFromHealth: native ? runtimeModel : sessionModel || runtimeModel,
      sessionModelOverride: activeModelOverride ?? snapshot,
      sessionReasoningEffort: draft.reasoningEffort, effortSource: draft.effortSource });
    // A route seen on the server is for display. Never pin it into the next prompt.
    if (snapshot && !activeModelOverride) selected.requestModel = null;
    return [base, selected, snapshot] as const;
  }, [t, activeProfile, activeBot, botsWorkspace?.isLocalGateway, models, runtimeModel, runtimeProvider, native,
    currentThread?.remoteSessionId, sessionModel, currentThread?.sessionProvider, activeModelOverride, draft.reasoningEffort, draft.effortSource]);
  const checkingCompute = !catalog && Boolean(draft.reasoningEffort || ((activeBotId !== "default" || botsWorkspace?.isLocalGateway) && activeBot?.model) || activeBot?.reasoningEffort ||
    activeProfile?.reasoningEffort || activeProfile?.model && activeProfile.model !== "hermes-agent");
  useEffect(() => {
    if (!draft.reasoningEffort || compute.hasEffortOverride || !models.length || reading || readError ||
        (activeBotId !== "default" && !activeBot) || !findCatalogModel(models, compute.provider, compute.modelId)) return;
    updateDraft(d => d.reasoningEffort === draft.reasoningEffort && d.effortSource === draft.effortSource
      ? { ...d, reasoningEffort: null, effortSource: undefined } : d);
    forgetLegacyEffort(activeProfileId, activeBotId, activeThreadId ?? "");
  }, [draftKey, draft.reasoningEffort, models, compute.modelId, compute.provider, compute.hasEffortOverride, reading, readError, activeBot]);

  // 工作目录和模型跟着对话走。还没有对话时先记成草稿，
  // 第一条消息建出对话时带过去，之后新开的对话又回到默认
  const overrideFor = (patch: Partial<Pick<ComposerDraft, "workingDir" | "modelOverride" | "reasoningEffort" | "effortSource">>) => {
    updateDraft(d => ({ ...d, ...patch }));
    const fields = { ...("workingDir" in patch && { workingDir: patch.workingDir }),
      ...("modelOverride" in patch && { modelOverride: patch.modelOverride }) };
    if (preview) setPreview(prev => prev && { ...prev, ...fields });
    if (activeThreadId) setThreads(prev => prev.map(thread => thread.id === activeThreadId
      ? { ...thread, ...fields } : thread));
  };

  const handleSetWorkingDir = (dir: string | null) => overrideFor({ workingDir: dir?.trim() || null });

  const applyCompute = async (value: ModelOption | null, level: string | null, effortOnly = false) => {
    if (draftSlotKeyOf(navRef.current) !== draftKey) return;
    const model = normalizeModelOverride(value);
    const selected = model ?? findCatalogModel(models, compute.provider, compute.modelId);
    const declared = selected && findCatalogModel(models, selected.provider, selected.id);
    const valid = level && effortsForModel(declared).includes(level) ? level : null;
    const remote = native && !round && currentThread?.remoteSessionId;
    if (remote && shouldSwitchModel(model, effortOnly, activeModelOverride, snapshotOverride)) {
      if (sendPendingRef.current || activeRequestIdRef.current || restoring.current || reading ||
          readError || currentThread?.readOnly || blockedByRecovery || !connection?.ok) {
        showToast(t("session.modelUnavailable"));
        return;
      }
      const pending = Symbol();
      const origin = selection.current;
      sendPendingRef.current = pending;
      try {
        const route = await invoke<{ model: string; provider: string | null }>("switch_session_model", {
          profileId: activeProfileId, botId: activeBotId, sessionId: remote,
          requestId: newRequestId(), model: model?.id ?? null, provider: model?.provider || null,
        });
        if (!route?.model?.trim()) throw new Error(t("session.modelUnavailable"));
        if (origin !== selection.current || draftSlotKeyOf(navRef.current) !== draftKey) return;
        const accept = (t: ChatThread) => t.id === activeThreadId && t.remoteSessionId === remote
          ? { ...t, sessionModel: route.model, sessionProvider: route.provider } : t;
        setPreview(prev => prev && accept(prev));
        setThreads(prev => prev.map(accept));
      } catch (error) {
        if (origin === selection.current) showToast(t("session.modelFailed", { error: errorText(error) }));
        return;
      } finally {
        if (sendPendingRef.current === pending) sendPendingRef.current = null;
      }
    }
    if (value && declared) rememberSelection(computeScope, declared, valid);
    const sameBase = !remote && model && keyOf(model) === modelKeyOf(baseCompute.provider, baseCompute.modelId);
    const sessionLevel = sameBase && valid === baseCompute.reasoningEffort ? null : valid;
    overrideFor({
      modelOverride: sameBase ? null : model,
      reasoningEffort: sessionLevel,
      effortSource: sessionLevel && declared ? { model: declared.id, provider: declared.provider ?? "" } : undefined,
    });
    forgetLegacyEffort(activeProfileId, activeBotId, activeThreadId ?? "");
  };
  const changeEffort = (level: string | null) => {
    const selected = findCatalogModel(models, compute.provider, compute.modelId);
    if (!activeModelOverride && selected) rememberSelection(computeScope, selected, level);
    void applyCompute(activeModelOverride, !activeModelOverride && level === baseCompute.reasoningEffort ? null : level, true);
  };

  return {
    activeModelOverride, computeScope, compute, checkingCompute, applyCompute, changeEffort, handleSetWorkingDir,
  };
}

export type SessionCompute = ReturnType<typeof useSessionCompute>;
