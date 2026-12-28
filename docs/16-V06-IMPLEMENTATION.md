Dermes 16：v0.6 详细实施规范与全周期执行手册（GPT-6.3 Astra 专版）
给执行模型（GPT-6.3 Astra / gpt-6.3-astra）的施工总纲：


1. 本文档（Doc 16）与《Dermes 15：v0.6 设计方案》（Doc 15）配套使用，承接 Docs 09 ～ 14 的 M0 ～ M7 里程碑，继续编号为 M8 ～ M11。
2. 前置硬性门禁：只有在 v0.5.0（WorkspaceSidebar 对称双层空间、AgentInspectorModal 四合一档案台、⌘M 算力透镜、Skills 技能管理与 NativeGateway + ApiServer 双擎传输）全部通过四道编译测试门禁并稳定提交后，才允许进入本文档的 M8 施工。
3. 零新前端重依赖：Diff 视图、上下文比例尺与 Markdown 导出均使用原生 TypeScript + Tailwind CSS 实现，不引入 monaco-editor、shiki 或任何重型富文本库。
第 0 部分：M8 开工前的只读协议校准脚本（落实铁律 V6-7）
进入 v0.6 开发前，先在终端执行以下纯只读脚本，核对本机 Hermes 1.1.1 tui_gateway 中四大方法族的真实请求/响应字段名（不修改任何文件）：


python3 -c '
import importlib.util, pathlib, re


spec = importlib.util.find_spec("tui_gateway")
if not spec or not spec.origin:
    print("tui_gateway not found in default python3; check hermes venv python")
else:
    root = pathlib.Path(spec.origin).parent
    targets = ("rollback.", "subagent.", "complete.path", "context_breakdown", "session.export")
    for py in sorted(root.rglob("*.py")):
        txt = py.read_text(errors="ignore")
        hits = [t for t in targets if t in txt]
        if hits:
            print(f"{py.relative_to(root)}: {hits}")
'

只读查阅命中文件并确认以下 4 组字段别名（在 Rust 反序列化层采用双字段兼容读取）：


1. rollback.*：确认 rollback.list 返回的检查点 ID 字段（checkpoint_id / id）、摘要与文件列表字段；rollback.diff 与 rollback.session_diff 返回的 unified diff 字符串字段（diff / patch）；rollback.restore 所需的确认参数。
2. subagent.*：确认 subagent.list 与流式子代理通知事件（如 subagent.started / subagent.progress / subagent.completed）中的子代理 ID 字段（subagent_id / agent_id / id）；subagent.tail 的行数/游标参数；subagent.steer 与 subagent.interrupt 的入参键名。
3. complete.path：确认入参（session_id、prefix / query、cwd）与返回的候选路径数组格式（是否区分目录末尾 /）。
4. session.context_breakdown & session.export：确认返回的各类别 Token 数字段（system、memory、skills、messages / history、tools、total / limit）。
第一部分：v0.6 串行里程碑规划与推理档位调度（M8 ～ M11）
里程碑
	核心交付范围
	推荐 gpt-6.3-astra 推理强度
	四道硬门禁与关键回归点
	M8：@file / @diff 工作区上下文沙箱引用
	Rust workspace_refs.rs（canonicalize 沙箱扫描、150ms/5000 条限流、密钥黑名单拦截、git diff 提取、Gateway complete.path 桥接）+ 前端 contextRefs.ts 与 SkillPopover 三段合流
	medium
	cargo test + npm test；重点验证 .env/.pem 100% 拒收、../../etc/passwd 越界拦截、带 / 的文件路径 @src/App.tsx 精确补全
	M9：影子检查点 Diff 预览与两步安全回滚
	Gateway rollback.list / diff / session_diff / restore 对接 + rollback.ts Diff 解析器 + RollbackSheet.tsx + 消息悬停 ↺ 回滚变更 与 /rollback
	high
	cargo test + npm test；重点验证流进行中禁止回滚、必须经过两步确认才触发 rollback.restore、纯 API 模式诚实降级
	M10：并行子代理内联观测树与单子代理微控
	StreamEvent::SubagentUpdated + Gateway subagent.list / tail / steer / interrupt + ExecutionTrace.tsx 三级子代理折叠树与按需轮询销毁
	high
	cargo test + npm test；重点验证收起面板立即停止 tail 定时器、中止单子代理绝不误杀父级主对话流
	M11：/ctx 上下文透视、/export 导出与 v0.6 终验
	ContextBreakdownModal.tsx（含一键触发 /compact）+ exportMarkdown.ts 与原生落盘导出（/export、⌘Shift+E）+ 全链路 Mock WS 压测与 macOS 打包
	medium
	cargo check --all-targets、cargo test、npm test、npx tsc --noEmit && npm run build、npm run tauri build 全绿
	第二部分：前端类型契约与纯逻辑库完整源码
2.1 src/types.ts 增量类型定义
/** 升级 `@` 补全候选项类型：同框承载 专家分身 · 技能 · Git Diff · 工作区文件/目录 */
export interface MentionCandidate {
  kind: "bot" | "skill" | "diff" | "file";
  /** 插入到 @ 后面的标识符，如 "coder"、"github"、"diff"、"src/App.tsx" */
  name: string;
  label: string;
  description: string;
  accentHex?: string;
  isDir?: boolean;
}


export interface WorkspacePathCandidate {
  relativePath: string;
  isDir: boolean;
}


export interface CheckpointSummary {
  id: string;
  label: string;
  createdAtMs: number;
  filesChanged: number;
  turnIndex?: number | null;
}


export interface CheckpointDiffResult {
  checkpointId: string;
  files: { path: string; status: "added" | "modified" | "deleted"; additions: number; deletions: number }[];
  rawPatch: string;
  truncated: boolean;
}


export type SubagentStatus = "running" | "done" | "failed" | "interrupted";


export interface SubagentItem {
  subagentId: string;
  title: string;
  model?: string | null;
  activeTool?: string | null;
  status: SubagentStatus;
  summary?: string | null;
  startedAtMs?: number;
  finishedAtMs?: number;
}


export interface ContextCategorySlice {
  key: "system" | "memory" | "skills" | "messages" | "tools";
  label: string;
  tokens: number;
}


export interface ContextBreakdownResult {
  totalTokens: number;
  contextLimit?: number | null;
  estimated: boolean;
  slices: ContextCategorySlice[];
}


// StreamEvent 新增子代理实时状态变体：
// | {
//     type: "subagent_updated";
//     subagent: SubagentItem;
//   }
// | {
//     type: "checkpoints_available";
//     count: number;
//     latestCheckpointId?: string | null;
//   }


// ChatMessage 新增可选字段：
// subagents?: SubagentItem[];
// hasCheckpoint?: boolean;
// contextRefs?: string[]; // 记录用户本条消息引用的 @file / @diff 标签，供气泡清爽展示
2.2 新建工作区引用与 Markdown 归档纯逻辑库：src/lib/contextRefs.ts（完整可编译源码）
关键升级点：原有的 SKILL_TOKEN 正则 [A-Za-z0-9_.:-] 不包含路径斜杠 /。本模块在兼容 @bot 与 @skill 的同时，支持 @src/components/App.tsx 带路径斜杠的补全提取，并严防把邮箱 user@domain.com 或 URL 当成引用。


import type { ChatMessage, ChatThread } from "../types.ts";
import { isSecretFile } from "./attachments.ts";


export interface MentionToken {
  start: number;
  query: string;
  /** query 中包含 `/` 时说明用户正在深入补全工作区子目录路径 */
  isPathQuery: boolean;
}


const REF_CHARS = "[A-Za-z0-9_./:-]";
const MENTION_BEFORE_CARET = new RegExp(`(^|\\s)@(${REF_CHARS}*)$`);
const INLINE_WORKSPACE_REFS = new RegExp(`(^|\\s)@(${REF_CHARS}+)`, "g");


const SECRET_PATH_PATTERNS = [
  /(^|\/)\.env($|\.(?!example$|sample$|template$))/i,
  /\.(pem|key|p12|pfx|keystore)$/i,
  /(^|\/)(id_rsa|id_ed25519|authorized_keys|known_hosts)$/i,
  /(^|\/)\.git\/config$/i,
];


export function isSecretRelativePath(relPath: string): boolean {
  const clean = relPath.trim().replace(/\\/g, "/").replace(/^\/+/, "");
  if (!clean || clean.includes("..")) return true;
  if (SECRET_PATH_PATTERNS.some((re) => re.test(clean))) return true;
  // 复用文件名级校验兜底
  const base = clean.split("/").pop() || clean;
  const fakeFile = { name: base } as File;
  return isSecretFile(fakeFile);
}


/** 提取光标前正在输入的 `@token`（同时支持 `@bot`、`@skill`、`@diff` 与 `@src/path/file.ts`） */
export function mentionTokenBeforeCaret(
  text: string,
  caret: number
): MentionToken | null {
  const before = text.slice(0, caret);
  const match = MENTION_BEFORE_CARET.exec(before);
  if (!match) return null;
  const query = match[2];
  if (query.includes("..")) return null;
  return {
    start: before.length - query.length - 1,
    query,
    isPathQuery: query.includes("/"),
  };
}


/**
 * 选中补全项后写回文本：
 * - 若选中的是文件夹（`isDir === true`，如 `src/components/`），末尾不加空格以便继续连贯补全内部文件！
 * - 其余分身、技能、具体文件或 `@diff` 末尾自动补一个空格。
 */
export function completeMentionToken(
  text: string,
  caret: number,
  name: string,
  isDir = false
): { text: string; caret: number } {
  const token = mentionTokenBeforeCaret(text, caret);
  if (!token) return { text, caret };
  const normalized = isDir && !name.endsWith("/") ? `${name}/` : name;
  const suffix = isDir ? "" : " ";
  const inserted = `@${normalized}${suffix}`;
  return {
    text: text.slice(0, token.start) + inserted + text.slice(caret),
    caret: token.start + inserted.length,
  };
}


/** 从将要发送的用户消息中提取出疑似工作区引用的候选列表（交由后端在工作区沙箱内核实并展开） */
export function extractWorkspaceRefTokens(
  text: string,
  knownBotIds: Set<string>,
  knownSkillNames: Set<string>
): { includeGitDiff: boolean; filePaths: string[] } {
  let includeGitDiff = false;
  const filePaths: string[] = [];


  for (const match of text.matchAll(INLINE_WORKSPACE_REFS)) {
    const raw = match[2].replace(/[.,:;!?)+]+$/, "");
    if (!raw) continue;
    const low = raw.toLowerCase();
    if (low === "diff" || low === "git-diff") {
      includeGitDiff = true;
      continue;
    }
    if (knownBotIds.has(low) || knownSkillNames.has(low)) {
      continue;
    }
    if (!isSecretRelativePath(raw) && !filePaths.includes(raw)) {
      filePaths.push(raw);
    }
  }
  return { includeGitDiff, filePaths };
}


/** 将一段完整会话序列化为排版整洁、可在 GitHub / Obsidian 中优雅阅读的纯净 Markdown（供 `/export` 使用） */
export function serializeThreadToMarkdown(
  thread: ChatThread,
  exportedAt = new Date()
): string {
  const lines: string[] = [
    `# ${thread.title || "Hermes 对话记录"}`,
    "",
    `- **导出时间**：${exportedAt.toISOString()}`,
    `- **所属空间**：${thread.botId && thread.botId !== "default" ? `@${thread.botId}` : "Hermes (default)"}`,
    ...(thread.workingDir ? [`- **工作目录**：\`${thread.workingDir}\``] : []),
    "",
    "---",
    "",
  ];


  for (const msg of thread.messages) {
    if (msg.role === "user") {
      lines.push("### User", "");
      if (msg.attachedFiles && msg.attachedFiles.length > 0) {
        lines.push(`> 附件：${msg.attachedFiles.map((f) => `\`${f}\``).join(" · ")}`, "");
      }
      if (msg.contextRefs && msg.contextRefs.length > 0) {
        lines.push(`> 引用上下文：${msg.contextRefs.map((r) => `\`@${r}\``).join(" · ")}`, "");
      }
      lines.push(msg.content.trim(), "", "---", "");
      continue;
    }


    const speaker = msg.authorBotName
      ? `${msg.authorBotName} (@${msg.authorBotId})`
      : thread.botId && thread.botId !== "default"
        ? `@${thread.botId}`
        : "Hermes";
    lines.push(`### ${speaker}`, "");


    const hasTrace =
      Boolean(msg.reasoning?.trim()) ||
      Boolean(msg.toolCalls && msg.toolCalls.length > 0) ||
      Boolean(msg.subagents && msg.subagents.length > 0);


    if (hasTrace) {
      lines.push("<details>", "<summary>思考与工具执行轨迹</summary>", "");
      if (msg.reasoning?.trim()) {
        lines.push("#### 思考过程", "", msg.reasoning.trim(), "");
      }
      if (msg.subagents && msg.subagents.length > 0) {
        lines.push("#### 并行子代理", "");
        for (const sub of msg.subagents) {
          lines.push(`- **[${sub.status}] ${sub.title}** (\`${sub.subagentId}\`)`);
        }
        lines.push("");
      }
      if (msg.toolCalls && msg.toolCalls.length > 0) {
        lines.push("#### 工具调用", "");
        for (const tc of msg.toolCalls) {
          lines.push(`- \`${tc.name}\`: \`${tc.arguments.slice(0, 160)}\``);
        }
        lines.push("");
      }
      lines.push("</details>", "");
    }


    if (msg.content.trim()) {
      lines.push(msg.content.trim(), "");
    }
    if (msg.errorMessage) {
      lines.push(`> 错误：${msg.errorMessage}`, "");
    }
    lines.push("---", "");
  }


  return lines.join("\n");
}
2.3 新建 Unified Diff 轻量解析器：src/lib/rollback.ts（完整可编译源码）
export const MAX_DIFF_PREVIEW_CHARS = 200_000;


export interface ParsedDiffLine {
  kind: "meta" | "hunk" | "add" | "del" | "context";
  text: string;
}


export interface ParsedFileDiff {
  path: string;
  additions: number;
  deletions: number;
  lines: ParsedDiffLine[];
}


/** 将标准 Unified Diff 字符串解析为按文件分组的轻量渲染结构（零外部依赖，超出 200KB 安全截断） */
export function parseUnifiedDiff(rawPatch: string): {
  files: ParsedFileDiff[];
  totalAdditions: number;
  totalDeletions: number;
  truncated: boolean;
} {
  const truncated = rawPatch.length > MAX_DIFF_PREVIEW_CHARS;
  const safeText = truncated
    ? rawPatch.slice(0, MAX_DIFF_PREVIEW_CHARS)
    : rawPatch;


  const files: ParsedFileDiff[] = [];
  let current: ParsedFileDiff | null = null;
  let totalAdditions = 0;
  let totalDeletions = 0;


  for (const line of safeText.split("\n")) {
    if (line.startsWith("diff --git ")) {
      const match = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
      const path = match ? match[2] : line.slice("diff --git ".length).trim();
      current = { path, additions: 0, deletions: 0, lines: [] };
      files.push(current);
      continue;
    }
    if (line.startsWith("+++ ") && !current) {
      const path = line.slice(4).replace(/^b\//, "").trim();
      if (path && path !== "/dev/null") {
        current = { path, additions: 0, deletions: 0, lines: [] };
        files.push(current);
      }
      continue;
    }
    if (!current) {
      if (!line.trim()) continue;
      current = { path: "workspace", additions: 0, deletions: 0, lines: [] };
      files.push(current);
    }


    if (
      line.startsWith("index ") ||
      line.startsWith("--- ") ||
      line.startsWith("+++ ") ||
      line.startsWith("new file mode") ||
      line.startsWith("deleted file mode")
    ) {
      current.lines.push({ kind: "meta", text: line });
    } else if (line.startsWith("@@")) {
      current.lines.push({ kind: "hunk", text: line });
    } else if (line.startsWith("+")) {
      current.additions += 1;
      totalAdditions += 1;
      current.lines.push({ kind: "add", text: line });
    } else if (line.startsWith("-")) {
      current.deletions += 1;
      totalDeletions += 1;
      current.lines.push({ kind: "del", text: line });
    } else {
      current.lines.push({ kind: "context", text: line });
    }
  }


  return { files, totalAdditions, totalDeletions, truncated };
}
第三部分：前端核心组件完整代码与微创挂载规范
3.1 新建检查点审查与两步回滚抽屉：src/components/RollbackSheet.tsx（完整可编译源码）
import React, { useState, useEffect, useCallback, useMemo } from "react";
import { invoke } from "@tauri-apps/api/core";
import { RotateCcw, AlertTriangle, FileCode, Check, X } from "lucide-react";
import { CheckpointDiffResult, CheckpointSummary } from "../types";
import { parseUnifiedDiff } from "../lib/rollback";


interface RollbackSheetProps {
  open: boolean;
  onClose: () => void;
  escapeGuardRef: React.MutableRefObject<() => boolean>;
  sessionId: string | null;
  botId: string | null;
  isStreaming: boolean;
  onRestored: (checkpointLabel: string) => void;
  onNotify: (msg: string) => void;
}


export const RollbackSheet: React.FC<RollbackSheetProps> = ({
  open,
  onClose,
  escapeGuardRef,
  sessionId,
  botId,
  isStreaming,
  onRestored,
  onNotify,
}) => {
  const [checkpoints, setCheckpoints] = useState<CheckpointSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | "SESSION_ALL" | null>(
    null
  );
  const [diffData, setDiffData] = useState<CheckpointDiffResult | null>(null);
  const [loadingList, setLoadingList] = useState(false);
  const [loadingDiff, setLoadingDiff] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [confirmRestoreId, setConfirmRestoreId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);


  const loadCheckpoints = useCallback(async () => {
    if (!sessionId) return;
    setLoadingList(true);
    setError(null);
    try {
      const list = await invoke<CheckpointSummary[]>("list_session_checkpoints", {
        sessionId,
        botId,
      });
      setCheckpoints(list);
      setSelectedId(list[0]?.id ?? null);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoadingList(false);
    }
  }, [sessionId, botId]);


  useEffect(() => {
    if (!open) return;
    setConfirmRestoreId(null);
    setDiffData(null);
    void loadCheckpoints();
  }, [open, loadCheckpoints]);


  useEffect(() => {
    if (!open || !sessionId || !selectedId) return;
    let cancelled = false;
    setLoadingDiff(true);
    setConfirmRestoreId(null);
    const cmd =
      selectedId === "SESSION_ALL"
        ? invoke<CheckpointDiffResult>("fetch_session_total_diff", {
            sessionId,
            botId,
          })
        : invoke<CheckpointDiffResult>("fetch_checkpoint_diff", {
            sessionId,
            checkpointId: selectedId,
            botId,
          });
    cmd
      .then((res) => {
        if (!cancelled) setDiffData(res);
      })
      .catch((err) => {
        if (!cancelled) setError(String(err));
      })
      .finally(() => {
        if (!cancelled) setLoadingDiff(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, sessionId, selectedId, botId]);


  // 分层 Esc：正处于二次确认恢复态时，按一下 Esc 先取消危险确认
  useEffect(() => {
    escapeGuardRef.current = () => {
      if (!confirmRestoreId) return false;
      setConfirmRestoreId(null);
      return true;
    };
  }, [escapeGuardRef, confirmRestoreId]);


  const parsedDiff = useMemo(
    () => parseUnifiedDiff(diffData?.rawPatch || ""),
    [diffData]
  );


  if (!open) return null;


  const targetCheckpoint = checkpoints.find((c) => c.id === selectedId) || null;
  const canRestore =
    !isStreaming &&
    Boolean(targetCheckpoint) &&
    selectedId !== "SESSION_ALL" &&
    !restoring;


  const handleRestoreClick = async () => {
    if (!canRestore || !targetCheckpoint || !sessionId) return;
    // 铁律 V6-2：强制两步确认，绝不单击直接覆写用户磁盘
    if (confirmRestoreId !== targetCheckpoint.id) {
      setConfirmRestoreId(targetCheckpoint.id);
      return;
    }
    setRestoring(true);
    setError(null);
    try {
      await invoke("restore_session_checkpoint", {
        sessionId,
        checkpointId: targetCheckpoint.id,
        botId,
      });
      setConfirmRestoreId(null);
      onRestored(targetCheckpoint.label || targetCheckpoint.id);
      onNotify(`已将工作区文件恢复至检查点：${targetCheckpoint.label || targetCheckpoint.id}`);
      onClose();
    } catch (err) {
      setError(String(err));
    } finally {
      setRestoring(false);
    }
  };


  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 bg-black/25 dark:bg-black/50 backdrop-blur-[2px] flex items-start justify-center pt-[9vh] px-4 select-none"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-3xl rounded-2xl bg-white/95 dark:bg-zinc-900/95 backdrop-blur-2xl shadow-2xl border border-black/[0.08] dark:border-white/[0.1] overflow-hidden text-xs flex flex-col max-h-[78vh]"
      >
        {/* 顶栏 */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-black/[0.06] dark:border-white/[0.08] shrink-0">
          <div className="flex items-center gap-2 text-sm font-medium text-zinc-800 dark:text-zinc-100">
            <RotateCcw className="w-4 h-4 text-zinc-400" />
            <span>文件检查点与安全回滚 (Checkpoints)</span>
          </div>
          <div className="flex items-center gap-1.5">
            {checkpoints.length > 0 && (
              <button
                type="button"
                onClick={() => setSelectedId("SESSION_ALL")}
                className={`px-2.5 py-1 rounded-lg transition-colors ${
                  selectedId === "SESSION_ALL"
                    ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900 font-medium"
                    : "text-zinc-500 hover:bg-black/[0.05] dark:hover:bg-white/[0.07]"
                }`}
              >
                本会话累计变更
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>


        {error && (
          <div className="px-4 py-2 text-xs text-rose-600 dark:text-rose-400 bg-rose-500/10 shrink-0 selectable-text">
            {error}
          </div>
        )}


        {/* 主体左右双栏：左侧时间线 + 右侧 Unified Diff */}
        <div className="flex-1 min-h-0 flex divide-x divide-black/[0.06] dark:divide-white/[0.08]">
          <div className="w-56 shrink-0 overflow-y-auto p-2 space-y-1">
            {loadingList ? (
              <div className="py-8 text-center text-zinc-400">
                正在读取检查点...
              </div>
            ) : checkpoints.length === 0 ? (
              <div className="py-8 px-3 text-center text-zinc-400 leading-relaxed">
                当前会话尚未产生文件系统检查点
              </div>
            ) : (
              checkpoints.map((cp) => {
                const active = selectedId === cp.id;
                return (
                  <button
                    key={cp.id}
                    type="button"
                    onClick={() => setSelectedId(cp.id)}
                    className={`w-full text-left px-2.5 py-2 rounded-xl transition-colors ${
                      active
                        ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                        : "text-zinc-700 dark:text-zinc-300 hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
                    }`}
                  >
                    <div className="font-medium truncate">
                      {cp.label || cp.id.slice(0, 10)}
                    </div>
                    <div
                      className={`text-[10.5px] mt-0.5 flex items-center justify-between ${
                        active
                          ? "text-zinc-300 dark:text-zinc-600"
                          : "text-zinc-400"
                      }`}
                    >
                      <span>改动 {cp.filesChanged} 个文件</span>
                      {cp.createdAtMs > 0 && (
                        <span>
                          {new Date(cp.createdAtMs).toLocaleTimeString([], {
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                        </span>
                      )}
                    </div>
                  </button>
                );
              })
            )}
          </div>


          <div className="flex-1 min-w-0 overflow-y-auto p-3 space-y-3 selectable-text">
            {loadingDiff ? (
              <div className="py-12 text-center text-zinc-400 select-none">
                正在加载变更差异...
              </div>
            ) : parsedDiff.files.length === 0 ? (
              <div className="py-12 text-center text-zinc-400 select-none">
                无文件差异内容
              </div>
            ) : (
              <>
                <div className="flex items-center justify-between text-[11px] text-zinc-500 pb-1">
                  <span>共 {parsedDiff.files.length} 个文件变更</span>
                  <span className="font-mono">
                    <span className="text-emerald-600 dark:text-emerald-400">
                      +{parsedDiff.totalAdditions}
                    </span>{" "}
                    /{" "}
                    <span className="text-rose-600 dark:text-rose-400">
                      -{parsedDiff.totalDeletions}
                    </span>
                  </span>
                </div>


                {parsedDiff.files.map((file) => (
                  <div
                    key={file.path}
                    className="rounded-xl border border-black/[0.07] dark:border-white/[0.09] overflow-hidden"
                  >
                    <div className="px-3 py-1.5 bg-black/[0.025] dark:bg-white/[0.03] flex items-center justify-between font-mono text-[11px]">
                      <span className="flex items-center gap-1.5 truncate font-medium">
                        <FileCode className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                        {file.path}
                      </span>
                      <span className="shrink-0">
                        <span className="text-emerald-600 dark:text-emerald-400">
                          +{file.additions}
                        </span>{" "}
                        <span className="text-rose-600 dark:text-rose-400">
                          -{file.deletions}
                        </span>
                      </span>
                    </div>
                    <pre className="p-2.5 font-mono text-[11px] leading-relaxed overflow-x-auto bg-white dark:bg-zinc-950">
                      {file.lines.map((ln, i) => {
                        const cls =
                          ln.kind === "add"
                            ? "bg-emerald-500/10 text-emerald-800 dark:text-emerald-300"
                            : ln.kind === "del"
                              ? "bg-rose-500/10 text-rose-800 dark:text-rose-300"
                              : ln.kind === "hunk"
                                ? "text-indigo-500 dark:text-indigo-400"
                                : ln.kind === "meta"
                                  ? "text-zinc-400"
                                  : "text-zinc-600 dark:text-zinc-400";
                        return (
                          <div key={i} className={`px-1.5 rounded-sm ${cls}`}>
                            {ln.text || " "}
                          </div>
                        );
                      })}
                    </pre>
                  </div>
                ))}


                {parsedDiff.truncated && (
                  <div className="text-center text-[11px] text-zinc-400 py-1">
                    差异超过 200KB，已截断预览（不影响完整恢复）
                  </div>
                )}
              </>
            )}
          </div>
        </div>


        {/* 底部安全确认栏 */}
        <div className="px-4 py-2.5 border-t border-black/[0.06] dark:border-white/[0.08] bg-black/[0.015] dark:bg-white/[0.02] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-1.5 text-[11px] text-zinc-500 min-w-0">
            <AlertTriangle className="w-3.5 h-3.5 text-amber-500 shrink-0" />
            <span className="truncate">
              {isStreaming
                ? "当前回答正在生成中，请等待结束或停止后再执行回滚"
                : "恢复将用所选检查点覆盖工作区对应文件"}
            </span>
          </div>


          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded-lg text-zinc-500 hover:bg-black/[0.05] dark:hover:bg-white/[0.07]"
            >
              关闭
            </button>
            {targetCheckpoint && selectedId !== "SESSION_ALL" && (
              <button
                type="button"
                disabled={!canRestore}
                onClick={() => void handleRestoreClick()}
                className={`inline-flex items-center gap-1 px-3.5 py-1.5 rounded-lg font-medium transition-colors disabled:opacity-35 ${
                  confirmRestoreId === targetCheckpoint.id
                    ? "bg-amber-500 hover:bg-amber-600 text-white"
                    : "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                }`}
              >
                <Check className="w-3.5 h-3.5" />
                <span>
                  {restoring
                    ? "正在恢复文件..."
                    : confirmRestoreId === targetCheckpoint.id
                      ? "确认覆盖磁盘并恢复"
                      : "恢复到此检查点..."}
                </span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
3.2 ExecutionTrace.tsx 并行子代理折叠树与 ContextBreakdownModal.tsx 挂载规范
1. src/components/ExecutionTrace.tsx（内联三级子代理树 —— 严守铁律 V6-5 & V6-6）：
   * 新增可选 Props：subagents?: SubagentItem[]、sessionId?: string | null、botId?: string | null、canControlSubagents?: boolean、onOpenContextBreakdown?: () => void。
   * 当 subagents && subagents.length > 0 时：
      * L1 摘要标题：若有运行中子代理，优先展示 正在并行协作 · ${runningCount} 个子代理运行中 (${doneCount}/${subagents.length} 已完成)；
      * L2 子代理行列表：在展开的轨迹面板顶部列出每个 SubagentItem（状态图标 + title + 可选当前工具微标）；
      * L3 按需 tail 与独立微控：用 expandedSubagentId: string | null 记录当前点开查看的单个子代理。仅当 expandedSubagentId === sub.subagentId && canControlSubagents 时，在 useEffect 内读取 invoke<string>("tail_subagent", { sessionId, subagentId, botId })（若 sub.status === "running" 则每 1500ms 轮询一次，cleanup 函数内 clearInterval 保证收起或卸载即停！）；
      * 若 sub.status === "running" && canControlSubagents，在该子代理日志框下方渲染单行紧凑微控：[ 给此子代理补充指令... ] + [插话]（调用 invoke("steer_subagent", { sessionId, subagentId, text, botId })）+ [中止]（调用 invoke("interrupt_subagent", { sessionId, subagentId, botId })，严禁触发顶层 onCancel）。
   * 底部 Tokens: X in · Y out 文本升级为可点击按钮（当传入 onOpenContextBreakdown 时点击直接打开 /ctx 上下文透视卡片）。
2. 新建 src/components/ContextBreakdownModal.tsx（/ctx 轻量透视卡）：
   * 打开时调用 invoke<ContextBreakdownResult>("fetch_context_breakdown", { sessionId, botId, fallbackThreadSnapshot })；
   * 渲染一条 h-2.5 rounded-full overflow-hidden flex 五段彩色比例尺与图例明细（系统人设 / 持久记忆 / 技能索引 / 对话历史 / 工具输出），若 result.estimated === true 标注 (基于最近一轮 Token 估算)；
   * 底部提供 [立即压缩会话上下文 (/compact)] 按钮，点击调用 compact_bot_session（Gateway 模式原生 slash.exec("/compact")）后刷新占比。
3. src/components/SkillPopover.tsx & src/components/MessageItem.tsx：
   * SkillPopover 支持渲染 kind === "diff"（GitBranch 图标）与 kind === "file"（文件夹 Folder / 文件 FileCode 图标）分组；点击文件夹项（item.isDir === true）时调用 completeMentionToken(..., true) 保留浮层继续补全子文件！
   * MessageItem 在 (message.hasCheckpoint || hasFileMutatingTool(message.toolCalls)) && canRollback 为真时，于底部悬停栏显示 ↺ 回滚变更 按钮。
第四部分：Rust 后端核心模块实现规范
4.1 新建工作区路径沙箱与 Git Diff 提取模块：src-tauri/src/workspace_refs.rs（完整核心代码）
//! 工作区 `@file` / `@folder` 模糊路径补全与 `@diff` 安全内联展开（严格限制在会话绑定的 workingDir 沙箱内）。
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use tokio::process::Command;


const MAX_SCAN_ENTRIES: usize = 5_000;
const MAX_SCAN_DURATION: Duration = Duration::from_millis(150);
const MAX_SINGLE_REF_BYTES: usize = 120 * 1024;
const MAX_TOTAL_REF_BYTES: usize = 240 * 1024;


const IGNORED_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    "dist",
    "build",
    ".next",
    ".venv",
    "venv",
    "__pycache__",
    ".idea",
    ".vscode",
];


#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspacePathCandidate {
    pub relative_path: String,
    pub is_dir: bool,
}


#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExpandedRefsBlock {
    pub appended_markdown: String,
    pub resolved_labels: Vec<String>,
    pub skipped_notices: Vec<String>,
}


/// 铁律 V6-3：与前端 attachments.ts / contextRefs.ts 完全一致的敏感凭据文件黑名单
pub fn is_secret_path(rel_path: &str) -> bool {
    let norm = rel_path.trim().replace('\\', "/");
    let lower = norm.to_ascii_lowercase();
    let file_name = lower.rsplit('/').next().unwrap_or(&lower);


    if file_name == ".env"
        || (file_name.starts_with(".env.")
            && !matches!(
                file_name,
                ".env.example" | ".env.sample" | ".env.template"
            ))
    {
        return true;
    }
    if matches!(
        file_name,
        "id_rsa" | "id_ed25519" | "authorized_keys" | "known_hosts"
    ) || lower.ends_with(".git/config")
    {
        return true;
    }
    if let Some((_, ext)) = file_name.rsplit_once('.') {
        if matches!(ext, "pem" | "key" | "p12" | "pfx" | "keystore") {
            return true;
        }
    }
    false
}


fn canonical_root(working_dir: &str) -> Result<PathBuf, String> {
    let expanded = crate::hermes::expand_tilde_path(working_dir.trim());
    let path = PathBuf::from(expanded);
    if !path.is_dir() {
        return Err("当前工作目录不存在或不可访问".to_string());
    }
    fs::canonicalize(&path).map_err(|e| format!("无法解析工作目录: {e}"))
}


/// 在 `working_dir` 沙箱内做限时（150ms）、限流（5000 条）的广度优先路径补全。
pub fn complete_local_workspace_paths(
    working_dir: &str,
    query: &str,
    limit: usize,
) -> Result<Vec<WorkspacePathCandidate>, String> {
    let root = canonical_root(working_dir)?;
    let needle = query.trim().trim_start_matches('/').to_ascii_lowercase();
    let deadline = Instant::now() + MAX_SCAN_DURATION;


    let mut queue = VecDeque::new();
    queue.push_back(root.clone());


    let mut scanned = 0usize;
    let mut prefix_hits = Vec::new();
    let mut sub_hits = Vec::new();


    while let Some(dir) = queue.pop_front() {
        if scanned >= MAX_SCAN_ENTRIES || Instant::now() >= deadline {
            break;
        }
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            scanned += 1;
            if scanned > MAX_SCAN_ENTRIES {
                break;
            }
            let path = entry.path();
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            // 拒绝符号链接防跳出沙箱
            if ft.is_symlink() {
                continue;
            }
            let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if ft.is_dir() && IGNORED_DIRS.contains(&name) {
                continue;
            }
            let Ok(rel) = path.strip_prefix(&root) else {
                continue;
            };
            let rel_str = rel.to_string_lossy().replace('\\', "/");
            if is_secret_path(&rel_str) {
                continue;
            }
            if ft.is_dir() {
                queue.push_back(path.clone());
            }


            let display = if ft.is_dir() {
                format!("{rel_str}/")
            } else {
                rel_str
            };
            let low = display.to_ascii_lowercase();
            if needle.is_empty() || low.starts_with(&needle) {
                prefix_hits.push(WorkspacePathCandidate {
                    relative_path: display,
                    is_dir: ft.is_dir(),
                });
            } else if low.contains(&needle) {
                sub_hits.push(WorkspacePathCandidate {
                    relative_path: display,
                    is_dir: ft.is_dir(),
                });
            }
        }
    }


    prefix_hits.sort_by(|a, b| a.relative_path.len().cmp(&b.relative_path.len()));
    sub_hits.sort_by(|a, b| a.relative_path.len().cmp(&b.relative_path.len()));
    prefix_hits.extend(sub_hits);
    prefix_hits.truncate(limit);
    Ok(prefix_hits)
}


/// 在发送前安全展开 `@file` 与 `@diff`（严格 canonicalize 边界校验 + 密钥拦截 + 240KB 总预算保护）。
pub async fn expand_workspace_references(
    working_dir: &str,
    file_paths: &[String],
    include_git_diff: bool,
) -> Result<ExpandedRefsBlock, String> {
    let root = canonical_root(working_dir)?;
    let mut blocks = Vec::new();
    let mut resolved_labels = Vec::new();
    let mut skipped_notices = Vec::new();
    let mut used_bytes = 0usize;


    if include_git_diff {
        if let Ok(Ok(out)) = tokio::time::timeout(
            Duration::from_secs(3),
            Command::new("git")
                .args(["-C", &root.to_string_lossy(), "diff", "HEAD", "--no-ext-diff"])
                .kill_on_drop(true)
                .output(),
        )
        .await
        {
            if out.status.success() {
                let diff_txt = String::from_utf8_lossy(&out.stdout);
                let trimmed = diff_txt.trim();
                if !trimmed.is_empty() {
                    let slice: String = trimmed.chars().take(MAX_SINGLE_REF_BYTES).collect();
                    used_bytes += slice.len();
                    resolved_labels.push("diff".to_string());
                    blocks.push(format!("<context_git_diff>\n{slice}\n</context_git_diff>"));
                }
            }
        }
    }


    for rel in file_paths {
        if used_bytes >= MAX_TOTAL_REF_BYTES {
            skipped_notices.push(format!("已达单轮引用容量上限 (240KB)，跳过 @{rel}"));
            break;
        }
        let clean = rel.trim().trim_start_matches('/');
        if clean.is_empty() || clean.contains("..") || is_secret_path(clean) {
            skipped_notices.push(format!("已拦截受保护或非法路径 @{rel}"));
            continue;
        }
        let candidate = root.join(clean);
        let Ok(canon) = fs::canonicalize(&candidate) else {
            // 不存在的文件名也许只是用户在正文里随手写的 @某词，静默放行不报错
            continue;
        };
        if !canon.starts_with(&root) {
            skipped_notices.push(format!("拒绝读取工作目录之外的路径 @{rel}"));
            continue;
        }
        if canon.is_file() {
            let Ok(meta) = fs::metadata(&canon) else { continue };
            if meta.len() as usize > MAX_SINGLE_REF_BYTES {
                skipped_notices.push(format!("文件 @{clean} 超过 120KB，未自动内联全文"));
                continue;
            }
            if let Ok(text) = fs::read_to_string(&canon) {
                if !text.contains('\0') {
                    used_bytes += text.len();
                    resolved_labels.push(clean.to_string());
                    blocks.push(format!(
                        "<context_file path=\"{clean}\">\n{text}\n</context_file>"
                    ));
                }
            }
        }
    }


    Ok(ExpandedRefsBlock {
        appended_markdown: blocks.join("\n\n"),
        resolved_labels,
        skipped_notices,
    })
}
4.2 native_gateway.rs & lib.rs 新增 v0.6 Tauri Commands 映射清单
在 src-tauri/src/lib.rs 与 transport.rs 注册并分发以下 9 个 v0.6 命令：


1. complete_workspace_path(session_id: Option<String>, working_dir: Option<String>, query: String, bot_id: Option<String>)：
   * Gateway 模式且有 session_id 时优先调 conn.call("complete.path", ...)（过滤掉 is_secret_path 项）；若返回 -32601 或无 session_id，且当前为本机节点并带有 working_dir，回退调 workspace_refs::complete_local_workspace_paths(&dir, &query, 8)。
2. expand_local_context_refs(working_dir: String, file_paths: Vec<String>, include_git_diff: bool)：
   * 本机节点调用 workspace_refs::expand_workspace_references。
3. list_session_checkpoints(session_id: String, bot_id: Option<String>)：
   * Gateway 模式调用 conn.call("rollback.list", json!({ "session_id": session_id }))；API 模式返回明确错误 "文件检查点回滚需要启用 Native Gateway 连接"。
4. fetch_checkpoint_diff(session_id: String, checkpoint_id: String, bot_id: Option<String>) & fetch_session_total_diff(session_id: String, bot_id: Option<String>)：
   * Gateway 模式分别调用 rollback.diff 与 rollback.session_diff。
5. restore_session_checkpoint(session_id: String, checkpoint_id: String, bot_id: Option<String>)：
   * Gateway 模式校验当前 active_streams 无该会话活跃运行流后，调用 rollback.restore。
6. tail_subagent(session_id: String, subagent_id: String, bot_id: Option<String>)、steer_subagent(session_id: String, subagent_id: String, text: String, bot_id: Option<String>)、interrupt_subagent(session_id: String, subagent_id: String, bot_id: Option<String>)：
   * Gateway 模式分别转发至 subagent.tail、subagent.steer、subagent.interrupt。
7. fetch_context_breakdown(session_id: Option<String>, bot_id: Option<String>)：
   * Gateway 模式调用 session.context_breakdown（不支持时调 slash.exec("/context") 解析）。
8. export_thread_markdown(default_filename: String, content: String)：
   * 安全清洗文件名后写入用户下载目录 ~/Downloads/<safe_name>.md（重名自动加 -(2) 后缀防误覆盖已有文件），返回落盘绝对路径。
第五部分：v0.6 专项自动化测试与 12 项验收标准（AC-V6-01 ～ AC-V6-12）
编号
	验收场景
	通过判定标准
	测试层级
	AC-V6-01
	首屏与常驻布局零膨胀
	合入 v0.6 后，Stage-0 空状态、顶栏、WorkspaceSidebar、AgentInspectorModal 与 <Composer> 默认态无任何新增常驻按钮。
	[组件测试]
	AC-V6-02
	@file 沙箱防穿越与密钥零泄露
	在临时测试目录放入 .env、.env.production、cert.pem、src/main.rs 及外部软链：complete_local_workspace_paths 与 expand_workspace_references 100% 过滤密钥与软链，../../ 请求被拦截，.env.example 正常放行。
	[Rust 单测]
	AC-V6-03
	文件夹连续路径补全与 @diff
	选中文件夹候选 @src/components/ 时不追加尾空格，浮层持续跟进展示该子目录内文件；包含 @diff 时准确提取 git diff HEAD，用户聊天气泡仅保留清爽的 @diff 微标而不刷屏代码。
	[前端+Rust 单测]
	AC-V6-04
	大目录扫描 150ms 熔断保护
	构造含 node_modules（万级假文件）的目录树，断言 IGNORED_DIRS 被直接跳过，检索耗时 < 150ms。
	[Rust 单测]
	AC-V6-05
	检查点 Unified Diff 解析与 200KB 保护
	多文件增删改 Patch 被精确拆分为文件卡片与 +/- 计数；超过 200KB 的超大 Patch 安全截断不卡死渲染进程。
	[前端单测]
	AC-V6-06
	回滚两步确认与流运行中互斥锁
	isStreaming === true 时恢复按钮禁用；空闲时第一次点击仅进入琥珀色"确认覆盖磁盘并恢复"态（按 Esc 可撤回确认），第二次点击才真正发出 rollback.restore RPC。
	[Mock WS + 组件测试]
	AC-V6-07
	子代理状态流实时聚合
	Mock Gateway 连续推送 3 个子代理的启动、工具切换与完成事件，ExecutionTrace 准确显示 2 个运行中，1 个已完成 及各子代理条目。
	[Mock WS 测试]
	AC-V6-08
	子代理 tail 按需启停零僵尸轮询
	折叠态下 subagent.tail 调用次数为 0；展开某运行中子代理才启动 tail，收起面板或子代理完成后定时器立即清零。
	[组件/逻辑测试]
	AC-V6-09
	单子代理插话与中止隔离
	对子代理 #2 执行 steer_subagent / interrupt_subagent，Mock 网关精确收到 subagent_id: "#2"，主对话流保持 streaming 不中断。
	[Mock WS 测试]
	AC-V6-10
	/ctx 上下文透视与一键 /compact 联动
	输入 /ctx 或点击 Token 统计打开五色比例尺卡片，点击底部压缩按钮成功触发会话 /compact 并刷新占比。
	[Mock WS 测试]
	AC-V6-11
	/export 纯净 Markdown 导出防覆盖
	执行 /export 生成含 <details> 折叠轨迹的 .md 文件，连续导出同名对话自动加序号后缀，绝不静默覆盖用户已有文件。
	[前端+Rust 单测]
	AC-V6-12
	纯 HTTP API 模式诚实降级
	切换 transport = "api"：不渲染无效的子代理单控与悬停回滚钮，敲 /rollback 给出清晰友好的单行模式说明，本机 /cwd 下的 @file / @diff 与 /export 依然 100% 可用。
	[双擎回归测试]
	第六部分：Dermes 全周期（Docs 09 ～ 16）Agent 三阶段执行总控手册
现在你的 docs/ 目录下已拥有完整、严密且前后无缝衔接的 8 篇工程规范文档（09 至 16）。把它们交给 GPT-6.3 Astra 执行时，强烈建议分以下三个独立阶段会话（每阶段跑通全部门禁并打一个干净的 Git Tag/Commit 后再开下一阶段），既稳妥又能发挥模型的最佳工程水准：


阶段
	交付版本
	涵盖文档与里程碑
	核心目标
	Stage 1
	v0.4.1
	Docs 09, 10, 11, 12, 13, 14 中的 M0 ～ M3
	完成只读协议校准、对称 L1/L2 统一空间导航、多槽位草稿隔离、⌘I 四合一档案台（人设·技能·记忆·定时任务）、⌘M 算力透镜、分身 401 熔断、409 五分类与断流补尾。
	Stage 2
	v0.5.0
	Docs 09 ～ 14 中的 M4 ～ M7
	落地 BackendTransport 双擎路由与 NativeGatewayTransport（/api/ws），打通免分身 API Key 直连、DESK/TUI 原地续聊、真 /compact、崩溃 unknown 解锁与 1 秒热回滚。
	Stage 3
	v0.6.0
	Docs 15, 16 中的 M8 ～ M11
	在稳固的双擎底座上合入 @file/@diff 工作区沙箱引用、影子检查点 Diff 与两步安全回滚、并行子代理内联观测与单控、/ctx 上下文透视与 /export 归档导出。
	Stage 3（v0.6.0）直接复制给 GPT-6.3 Astra 的启动提示词
（注：Stage 1 与 Stage 2 的总装启动提示词见《Doc 14》第六部分；当 Stage 2 v0.5.0 验收通过后，直接发送下方指令启动 Stage 3）：v0.5.0 双擎 Gateway 与统一空间架构已全部验收通过。现在请完整阅读 docs/15-V06-DESIGN.md 与 docs/16-V06-IMPLEMENTATION.md，无条件遵守《15》第 1 节的 8 条 v0.6 防越界铁律（特别是：零新增常驻按钮、回滚强制先看 Diff 再两步确认、@file 严格限制在 canonicalize(workingDir) 沙箱内并拦截 .env/私钥文件、子代理 tail 收起即停、单子代理中止绝不误杀父级主对话流）。请按顺序先运行《16》第 0 部分的只读脚本核对本机 Hermes 1.1.1 tui_gateway 中 rollback.*、subagent.*、complete.path、session.context_breakdown 的真实字段名，随后串行执行 Milestone 8 → Milestone 9 → Milestone 10 → Milestone 11。每完成一个 Milestone，必须同步补齐前后端单测与本地 Mock WebSocket 网关集成测试，依次跑通 (cd src-tauri && cargo check --all-targets && cargo test)、npm test、npx tsc --noEmit && npm run build 四道硬门禁并创建原子 Commit；在 M11 收尾时逐项核验 AC-V6-01 ～ AC-V6-12 并执行 npm run tauri build 完成打包终验。