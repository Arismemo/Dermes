import React, { useState } from "react";
import { ChevronRight, Check, Loader2, Terminal } from "lucide-react";
import { ToolCallItem } from "../types";

interface ExecutionTraceProps {
  reasoning?: string;
  toolCalls?: ToolCallItem[];
  isStreaming: boolean;
}

function summarizeArgs(rawArgs: string): string {
  if (!rawArgs) return "";
  try {
    const parsed = JSON.parse(rawArgs);
    const candidate =
      parsed.command ||
      parsed.cmd ||
      parsed.path ||
      parsed.file_path ||
      parsed.query ||
      parsed.url ||
      Object.values(parsed).find((v) => typeof v === "string");
    if (typeof candidate === "string") {
      return candidate.replace(/\s+/g, " ").slice(0, 68);
    }
  } catch {
    return rawArgs.replace(/\s+/g, " ").slice(0, 56);
  }
  return "";
}

export const ExecutionTrace: React.FC<ExecutionTraceProps> = ({
  reasoning,
  toolCalls,
  isStreaming,
}) => {
  // L2 开关：是否展开步骤清单
  const [listOpen, setListOpen] = useState(false);
  // L3 开关：记录具体哪一个 tool callId 被点开查看原始 Input/Output
  const [expandedToolIds, setExpandedToolIds] = useState<
    Record<string, boolean>
  >({});

  const tools = toolCalls || [];
  const hasReasoning = Boolean(reasoning && reasoning.trim().length > 0);
  if (!hasReasoning && tools.length === 0) {
    return null;
  }

  const runningTool = [...tools].reverse().find((t) => t.status === "running");

  const toggleToolDetail = (callId: string) => {
    setExpandedToolIds((prev) => ({ ...prev, [callId]: !prev[callId] }));
  };

  // 构建 L1 单行极简文案
  let summaryLabel = "";
  if (runningTool) {
    const argPreview = summarizeArgs(runningTool.arguments);
    summaryLabel = argPreview
      ? `正在执行 ${runningTool.name} · ${argPreview}`
      : `正在执行 ${runningTool.name}...`;
  } else if (isStreaming && hasReasoning && tools.length === 0) {
    summaryLabel = "正在思考...";
  } else if (tools.length > 0 && hasReasoning) {
    summaryLabel = `已完成思考与 ${tools.length} 项操作`;
  } else if (tools.length > 0) {
    summaryLabel = `已执行 ${tools.length} 项操作`;
  } else {
    summaryLabel = "思考过程";
  }

  const isActivelyWorking =
    Boolean(runningTool) || (isStreaming && hasReasoning && tools.length === 0);

  return (
    <div className="mb-2 select-none">
      {/* L1：无边框极简微字触发器 */}
      <button
        type="button"
        onClick={() => setListOpen((v) => !v)}
        className="inline-flex items-center gap-1.5 py-0.5 text-xs text-zinc-400 hover:text-zinc-600 dark:text-zinc-500 dark:hover:text-zinc-300 transition-colors max-w-full"
      >
        {isActivelyWorking ? (
          <Loader2 className="w-3 h-3 text-amber-500 animate-spin shrink-0" />
        ) : (
          <ChevronRight
            className={`w-3.5 h-3.5 shrink-0 transition-transform ${
              listOpen ? "rotate-90" : ""
            }`}
          />
        )}
        <span className="truncate font-mono text-[11.5px]">{summaryLabel}</span>
      </button>

      {/* L2：一阶展开——轻量时间线清单 */}
      {listOpen && (
        <div className="mt-1.5 ml-1.5 pl-3 border-l border-black/[0.08] dark:border-white/[0.1] space-y-1.5">
          {hasReasoning && (
            <div className="text-xs leading-relaxed text-zinc-500 dark:text-zinc-400 whitespace-pre-wrap selectable-text py-0.5">
              {reasoning}
            </div>
          )}

          {tools.map((tool) => {
            const detailOpen = Boolean(expandedToolIds[tool.callId]);
            const brief = summarizeArgs(tool.arguments);
            return (
              <div key={tool.callId} className="text-xs">
                <button
                  type="button"
                  onClick={() => toggleToolDetail(tool.callId)}
                  className="w-full flex items-center gap-1.5 py-0.5 text-left text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200 transition-colors"
                >
                  {tool.status === "running" ? (
                    <Loader2 className="w-3 h-3 text-amber-500 animate-spin shrink-0" />
                  ) : (
                    <Check className="w-3 h-3 text-emerald-500 shrink-0" />
                  )}
                  <Terminal className="w-3 h-3 opacity-60 shrink-0" />
                  <span className="font-mono font-medium shrink-0">
                    {tool.name}
                  </span>
                  {brief && (
                    <span className="font-mono text-zinc-400 dark:text-zinc-500 truncate">
                      · {brief}
                    </span>
                  )}
                  <ChevronRight
                    className={`w-3 h-3 ml-auto opacity-50 shrink-0 transition-transform ${
                      detailOpen ? "rotate-90" : ""
                    }`}
                  />
                </button>

                {/* L3：二阶展开——原始 JSON 参数与标准输出 */}
                {detailOpen && (
                  <div className="mt-1 mb-1.5 rounded-lg border border-black/[0.06] dark:border-white/[0.08] bg-zinc-50/80 dark:bg-black/25 px-3 py-2 space-y-2 selectable-text">
                    {tool.arguments && (
                      <div>
                        <div className="text-[10px] uppercase tracking-wider text-zinc-400 mb-0.5">
                          Input
                        </div>
                        <pre className="font-mono text-[11px] leading-relaxed text-zinc-700 dark:text-zinc-300 whitespace-pre-wrap break-all max-h-44 overflow-y-auto">
                          {tool.arguments}
                        </pre>
                      </div>
                    )}
                    {tool.output !== undefined && (
                      <div>
                        <div className="text-[10px] uppercase tracking-wider text-zinc-400 mb-0.5">
                          Output
                        </div>
                        <pre className="font-mono text-[11px] leading-relaxed text-zinc-600 dark:text-zinc-400 whitespace-pre-wrap break-all max-h-56 overflow-y-auto">
                          {tool.output || "(empty output)"}
                        </pre>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
