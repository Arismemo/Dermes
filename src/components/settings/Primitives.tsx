import React from "react";
import { ChevronLeft } from "lucide-react";

/** 分组标题 + 圆角微边框内嵌卡片容器（Claude Desktop 式 Inset Grouped Card） */
export function SettingsGroup({
  title,
  action,
  children,
}: {
  title?: React.ReactNode;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="space-y-1.5">
      {(title || action) && (
        <div className="flex items-center justify-between gap-2 px-1">
          {title && (
            <h3 className="text-[11.5px] font-medium text-zinc-500 dark:text-zinc-400">
              {title}
            </h3>
          )}
          {action}
        </div>
      )}
      <div className="rounded-xl border border-black/[0.07] dark:border-white/[0.09] bg-zinc-500/[0.025] dark:bg-white/[0.02] divide-y divide-black/[0.06] dark:divide-white/[0.07] overflow-hidden">
        {children}
      </div>
    </section>
  );
}

/** 标准「左文（标题 + 灰字单行副标）+ 右控（单一紧凑控件）+ 可选行内展开抽屉」单行设置项 */
export function SettingsRow({
  label,
  description,
  htmlFor,
  control,
  children,
  dataRow,
}: {
  label: React.ReactNode;
  description?: React.ReactNode;
  htmlFor?: string;
  control?: React.ReactNode;
  /** 可选的行内展开抽屉（如内置渠道原地滑出密码输入框、连接体检明细） */
  children?: React.ReactNode;
  dataRow?: string;
}) {
  const LabelTag = htmlFor ? "label" : "div";
  return (
    <div {...(dataRow ? { "data-settings-row": dataRow } : {})} className="px-3.5 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <LabelTag
            {...(htmlFor ? { htmlFor } : {})}
            className="block text-[12.5px] font-medium text-zinc-800 dark:text-zinc-100"
          >
            {label}
          </LabelTag>
          {description && (
            <p className="mt-0.5 text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
              {description}
            </p>
          )}
        </div>
        {control && <div className="shrink-0 flex items-center gap-1.5">{control}</div>}
      </div>
      {children && (
        <div className="mt-2.5 pt-2.5 border-t border-black/[0.05] dark:border-white/[0.06]">
          {children}
        </div>
      )}
    </div>
  );
}

/** 右侧画布子表单推入时的返回顶栏 */
export function SubpageHeader({
  backLabel,
  title,
  onBack,
  disabled,
  backAttr,
}: {
  backLabel: string;
  title: string;
  onBack: () => void;
  disabled?: boolean;
  backAttr?: Record<string, string | boolean>;
}) {
  return (
    <div className="flex items-center gap-1.5 min-w-0">
      <button
        type="button"
        disabled={disabled}
        onClick={onBack}
        {...backAttr}
        className="inline-flex items-center gap-1 rounded-lg px-2 py-1 -ml-2 shrink-0 text-xs text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 hover:bg-zinc-500/10 disabled:opacity-40"
      >
        <ChevronLeft size={14} />
        <span>{backLabel}</span>
      </button>
      <span className="text-zinc-300 dark:text-zinc-700 shrink-0">/</span>
      <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 truncate">
        {title}
      </h3>
    </div>
  );
}
