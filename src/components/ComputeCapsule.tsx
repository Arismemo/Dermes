import { useI18n } from "../lib/i18n";
import { Brain, X, Zap } from "lucide-react";
import { cycleReasoningEffort, formatEffortLabel, type EffectiveCompute } from "../lib/computeLens";

interface Props {
  compute: EffectiveCompute;
  onOpen: () => void;
  onChangeEffort: (level: string | null) => void;
  onClear: () => void;
}

export function ComputeCapsule({ compute, onOpen, onChangeEffort, onClear }: Props) {
  const { t } = useI18n();
  if (!compute.hasSessionOverride) return null;
  const model = compute.isAmbiguousAcrossProviders && compute.provider
    ? compute.provider + " / " + compute.label : compute.label;
  const button = "py-1 px-1.5 hover:bg-black/[0.06] dark:hover:bg-white/[0.09]";
  return (
    <span data-compute className="inline-flex items-center max-w-full rounded-full bg-black/[0.05] dark:bg-white/[0.08] text-[11px] text-zinc-600 dark:text-zinc-300 select-none overflow-hidden">
      <button type="button" title={model + t("compute.switchHint")} onClick={onOpen}
        className={button + " flex items-center gap-1 min-w-0"}>
        {compute.hasModelOverride ? <Zap size={12}/> : <Brain size={12}/>}
        <span className="truncate max-w-56">{compute.hasModelOverride ? model : t("compute.thinking")}</span>
      </button>
      {compute.supportsReasoning && (
        <button type="button" title={t("compute.cycleEffort")}
          className={button + " shrink-0 " + (compute.reasoningEffort ? "text-amber-700 dark:text-amber-300" : "opacity-60")}
          onClick={() => onChangeEffort(cycleReasoningEffort(compute.availableEfforts, compute.reasoningEffort))}>
          · {formatEffortLabel(compute.reasoningEffort, t)}
        </button>
      )}
      <button type="button" className={button} title={t("compute.restoreInherited", { summary: compute.inheritedSummary })} onClick={onClear}>
        <X size={12}/>
      </button>
    </span>
  );
}
