import type { ComposerDraft } from "./drafts.ts";
import type { Translator } from "./i18n.ts";
import { MAX_PLAN_ANNOTATIONS, MAX_QUOTES_PER_DRAFT, type PlanAnnotationItem } from "./structuredFeedback.ts";

// A permanent Bot Chat slot can be rebound to another remote session.
export function scopedReview(draft: ComposerDraft, reviewScope: string): ComposerDraft {
  if (!draft.reviewScope || draft.reviewScope === reviewScope) return draft;
  const { quotes, planAnnotations, reviewScope: previous, ...rest } = draft;
  return rest;
}

export function reviewActions(
  draft: ComposerDraft, reviewScope: string, updateDraft: (change: (draft: ComposerDraft) => ComposerDraft) => void,
  focus: () => void, showToast: (text: string) => void, t: Translator,
) {
  return {
    annotations: draft.planAnnotations,
    onQuote: (text: string) => {
      const quotes = draft.quotes ?? [];
      if (quotes.length >= MAX_QUOTES_PER_DRAFT && !quotes.some(q => q.text === text)) {
        showToast(t("quote.limit"));
        return;
      }
      const item = { id: crypto.randomUUID(), text };
      updateDraft(d => d.quotes?.some(q => q.text === text) ? d :
        { ...d, reviewScope, quotes: [...(d.quotes ?? []), item].slice(0, MAX_QUOTES_PER_DRAFT) });
      focus();
    },
    onAnnotate: (item: PlanAnnotationItem) => {
      const same = (a: typeof item) => a.messageId === item.messageId && a.blockKey === item.blockKey;
      if ((draft.planAnnotations?.length ?? 0) >= MAX_PLAN_ANNOTATIONS && !draft.planAnnotations?.some(same)) {
        showToast(t("note.limit"));
        return;
      }
      updateDraft(d => {
        const notes = d.planAnnotations ?? [];
        return { ...d, reviewScope, planAnnotations: notes.some(same) ? notes.map(a => same(a) ? item : a)
          : [...notes, item].slice(0, MAX_PLAN_ANNOTATIONS) };
      });
    },
  };
}
