import { Fragment, useLayoutEffect, useRef } from "react";
import type { SlashCatalogItem } from "../lib/slashCatalog";
import { useI18n } from "../lib/i18n";

export function SlashPopover({ items, selectedIndex, onSelect }: {
  items: SlashCatalogItem[]; selectedIndex: number; onSelect: (item: SlashCatalogItem) => void;
}) {
  const { t } = useI18n();
  const active = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    el.style.maxHeight = Math.max(80, Math.min(288, el.parentElement!.getBoundingClientRect().top - 54)) + "px";
    if (!selectedIndex) el.scrollTop = 0;
    else active.current?.scrollIntoView({ block: "nearest" });
  }, [items, selectedIndex]);
  return <div data-slash-popover ref={list} id="slash-options" role="listbox" aria-label={t("slash.label")}
    onMouseDown={e => e.preventDefault()}
    className="absolute bottom-full left-0 right-0 mb-2 z-40 max-h-72 overflow-y-auto p-1.5 rounded-2xl border border-zinc-500/20 shadow-xl bg-white/95 dark:bg-zinc-900/95 backdrop-blur-xl select-none text-xs">
    {items.map((item, i) => {
      const hint = item.disabledReason ?? item.shortcut ?? (item.active ? `✓ ${t("slash.active")}` : undefined);
      return <Fragment key={item.group + ":" + item.command}>
        {item.group !== items[i-1]?.group &&
          <div className="px-2.5 pt-2 pb-1 text-[10.5px] font-medium text-zinc-500 dark:text-zinc-400">{t(`slash.${item.group}`)}</div>}
        <button ref={selectedIndex === i ? active : undefined} role="option" aria-selected={selectedIndex === i}
          data-slash-command={item.command} data-active={item.active ? "true" : undefined}
          id={"slash-" + i} tabIndex={-1} type="button" disabled={!!item.disabledReason} onClick={() => onSelect(item)}
          className="flex items-center gap-2 w-full px-2.5 py-1.5 rounded-lg text-left hover:bg-zinc-500/10 aria-selected:bg-zinc-900 aria-selected:text-white dark:aria-selected:bg-zinc-100 dark:aria-selected:text-zinc-900 disabled:opacity-60">
          <code className="min-w-20 shrink-0">{item.command}</code>
          {item.argPlaceholder && <code className="max-w-[16rem] sm:max-w-[20rem] truncate opacity-65 text-[11px]">{"<" + item.argPlaceholder + ">"}</code>}
          <span className="flex-1 min-w-0 truncate opacity-80">{item.title}</span>
          {hint && <kbd className="ml-auto shrink-0 text-[11px]">{hint}</kbd>}
        </button>
      </Fragment>;
    })}
  </div>;
}
