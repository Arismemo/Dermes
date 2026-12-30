import { useLayoutEffect, useMemo, useState, type KeyboardEvent } from "react";
import { useI18n } from "../lib/i18n";
import {
  buildSlashCatalog,
  buildThemeOptionsCatalog,
  completeOnEnter,
  extractLeadingSlashQuery,
  extractThemeSubQuery,
  filterSlashCatalog,
  filterThemeOptionsCatalog,
  type SlashCatalogItem,
  type SlashSkillCandidate,
  type SlashThemeState,
} from "../lib/slashCatalog";

function hasSlashToken(value: string, caret: number) {
  return extractLeadingSlashQuery(value, caret) !== null || extractThemeSubQuery(value, caret) !== null;
}

export function useSlashMenu(
  input: string,
  enabled: boolean,
  draftKey: string,
  isGateway: boolean,
  botCount: number,
  isCanonicalBotChat: boolean,
  skills: ReadonlyArray<SlashSkillCandidate> = [],
  themeState?: SlashThemeState,
) {
  const { t } = useI18n();
  const [token, setToken] = useState<string>();
  const [cursor, setCursor] = useState({ index: 0, navigated: false });
  const [dismissed, setDismissed] = useState<string>();
  const [composing, setComposing] = useState(false);
  useLayoutEffect(() => {
    setToken(undefined);
    setDismissed(undefined);
    setComposing(false);
  }, [draftKey, enabled]);
  function sync(el: HTMLTextAreaElement) {
    const next = el.selectionStart === el.selectionEnd && el === document.activeElement &&
      hasSlashToken(el.value, el.selectionStart) ? el.value : undefined;
    if (next !== token) {
      setCursor({ index: 0, navigated: false });
      setDismissed(undefined);
      setToken(next);
    }
  }
  function openFor(value: string) {
    const next = hasSlashToken(value, value.length) ? value : undefined;
    setCursor({ index: 0, navigated: false });
    setDismissed(undefined);
    setToken(next);
  }
  const open = enabled && !composing && token === input && token !== dismissed;
  const items = useMemo(() => {
    if (!open) return [];
    const themeQuery = extractThemeSubQuery(input, input.length);
    if (themeQuery !== null) {
      return filterThemeOptionsCatalog(buildThemeOptionsCatalog(themeState, t), themeQuery);
    }
    return filterSlashCatalog(buildSlashCatalog({
      isGateway, botCount, isCanonicalBotChat, skills,
    }, t), input.slice(1));
  }, [open, t, input, isGateway, botCount, isCanonicalBotChat, skills,
    themeState?.theme, themeState?.surfaceStyle, themeState?.typographyMode]);
  const index = Math.min(cursor.index, items.length - 1);
  function handle(e: KeyboardEvent<HTMLTextAreaElement>, enter: boolean, select: (item: SlashCatalogItem) => void) {
    if (!items.length || e.currentTarget.selectionStart !== input.length) return false;
    if (e.key === "Escape") {
      setDismissed(input);
    } else if (e.key === "Enter" && enter && completeOnEnter(input, items[index], cursor.navigated)) {
      select(items[index]);
    } else if (!e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey && e.key === "Tab") {
      select(items[index]);
    } else if (!e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      setCursor({ index: (index + items.length + (e.key === "ArrowDown" ? 1 : -1)) % items.length, navigated: true });
    } else return false;
    e.preventDefault();
    e.stopPropagation();
    return true;
  }
  return { items, index, sync, openFor, composing, setComposing, handle, close: () => setToken(undefined) };
}
