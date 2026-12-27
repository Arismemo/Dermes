import React, { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { FolderOpen, Pencil, Plus, RefreshCw, Search, Sparkles, Trash2, X } from "lucide-react";
import type {
  BotSummary,
  InstallSkillResult,
  ManagedSkillItem,
  ProjectSkillsProbe,
  SkillsWorkspaceState,
} from "../types";
import {
  activeSkillsForCompletion,
  buildDefaultSkillMarkdown,
  composeLearnDraft,
  filterManagedSkills,
  inspectSkillFrontmatter,
  normalizeSkillInstallTarget,
  SKILL_DESC_RECOMMENDED_LIMIT,
  type SkillEntry,
  type SkillListFilter,
  type SkillScope,
} from "../lib/skills";
import { botAccentHex } from "../lib/bots";

const field =
  "min-w-0 flex-1 px-2.5 py-1.5 rounded-lg border border-zinc-500/20 bg-white dark:bg-zinc-950 outline-none focus:border-zinc-500 selectable-text";
const action =
  "rounded-lg px-2.5 py-1.5 bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900 disabled:opacity-40";
const subtle = "rounded-lg px-2 py-1.5 text-zinc-500 dark:text-zinc-400 hover:bg-zinc-500/10 disabled:opacity-40";
const line = "flex items-center gap-2 border-b border-zinc-500/15 px-4 py-2";
const labels = {
  custom: "自建",
  hub: "Hub",
  bundled: "内置",
  external: "外部",
  remote: "远端",
  unknown: "来源未确认",
};

async function fetchWorkspace(scope: SkillScope) {
  const result = await invoke<SkillsWorkspaceState>("fetch_skills_workspace", { scope });
  if (result.botId !== scope.botId) throw Error("技能目录与分身不匹配");
  return result;
}

// 管理与补全共用同一来源。旧节点、旧工作目录和旧一轮读取都不能回填当前槽。
export function useSkillCatalog(scope: SkillScope, connected: boolean, revision: number) {
  const [catalog, setCatalog] = useState<{ key: string; items: ManagedSkillItem[] }>();
  const key = JSON.stringify([scope, revision]);
  useEffect(() => {
    if (!connected) return;
    let live = true;
    fetchWorkspace(scope)
      .then((result) => {
        if (live) setCatalog({ key, items: result.skills });
      })
      .catch(() => {
        if (live) setCatalog(undefined);
      });
    return () => {
      live = false;
    };
  }, [key, connected]);
  return useMemo(
    () => (connected && catalog?.key === key ? activeSkillsForCompletion(catalog.items) : []),
    [catalog, key, connected],
  );
}

interface Props {
  scope: SkillScope;
  entry: SkillEntry;
  bots: BotSummary[];
  onClose: () => void;
  onChanged: (scope: SkillScope) => void;
  onInsert: (text: string) => void;
  onNotify: (msg: string) => void;
  escapeGuardRef: React.MutableRefObject<() => boolean>;
}

export function SkillsSheet(props: Props) {
  const [bot, setBot] = useState(props.entry.lockedBot ?? props.scope.botId);
  const scope =
    bot === props.scope.botId ? props.scope : { ...props.scope, botId: bot, sessionId: null, workingDir: null };
  return <Library key={bot} {...props} scope={scope} setBot={setBot} current={bot === props.scope.botId} />;
}

function Library({
  scope,
  entry,
  bots,
  onClose,
  onChanged,
  onInsert,
  onNotify,
  escapeGuardRef,
  current,
  setBot,
}: Props & { current: boolean; setBot: (id: string) => void }) {
  const [workspace, setWorkspace] = useState<SkillsWorkspaceState>();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [warning, setWarning] = useState("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<SkillListFilter>("all");
  const [deleting, setDeleting] = useState("");
  const [tab, setTab] = useState<"install" | "learn" | null>(
    current && entry.installTarget ? "install" : current && entry.learn ? "learn" : null,
  );
  const [target, setTarget] = useState(current ? (entry.installTarget ?? "") : "");
  const [material, setMaterial] = useState("");
  const [edit, setEdit] = useState<{ path?: string; original?: string; content: string }>();
  const header = useMemo(() => inspectSkillFrontmatter(edit?.content ?? ""), [edit]);
  const count = Array.from(header.description).length;
  const skills = workspace?.skills ?? [];
  const matches = useMemo(() => filterManagedSkills(skills, query, filter), [skills, query, filter]);
  const request = useRef(0);
  const dialog = useRef<HTMLDivElement>(null);
  const targetInfo = normalizeSkillInstallTarget(target);
  const writing = !!busy && busy !== "读取";
  const close = () => {
    if (!writing) onClose();
  };

  async function load(afterWrite = false) {
    const id = ++request.current;
    if (!afterWrite) setWarning("");
    setError("");
    setBusy("读取");
    setWorkspace(undefined);
    try {
      const result = await fetchWorkspace(scope);
      if (id !== request.current) return;
      setWorkspace(result);
      if (tab === "install" && !result.canCliInstall) {
        setTab(null);
        setError("当前连接无法安装外部技能，可使用 AI 提炼");
      }
    } catch (e) {
      if (id === request.current) setError((afterWrite ? "操作已成功，目录刷新失败 · " : "") + String(e));
    } finally {
      if (id === request.current) setBusy("");
    }
  }
  useEffect(() => {
    void load();
    dialog.current?.focus();
    return () => {
      request.current++;
    };
  }, []);
  React.useLayoutEffect(() => {
    escapeGuardRef.current = () => {
      if (writing) return true;
      if (edit) setEdit(undefined);
      else if (deleting) setDeleting("");
      else if (tab) setTab(null);
      else return false;
      setError("");
      return true;
    };
    return () => {
      escapeGuardRef.current = () => false;
    };
  });

  async function operate(command: string, args: object, success: string) {
    if (busy) return;
    const id = ++request.current;
    setBusy(command);
    setError("");
    setWarning("");
    try {
      const result = await invoke<InstallSkillResult>(command, { scope, ...args });
      onChanged(scope);
      if (id !== request.current) return;
      setWarning(result?.warning ?? "");
      setEdit(undefined);
      setDeleting("");
      setTab(null);
      if (command === "install_external_skill") setTarget("");
      onNotify(success + " · @" + scope.botId);
      await load(true);
    } catch (e) {
      if (id === request.current) {
        setError(String(e));
        setBusy("");
        setDeleting("");
      }
    }
  }
  async function openFile(relativePath: string, reveal = false) {
    const id = ++request.current;
    setWarning("");
    setError("");
    setBusy("读取");
    try {
      const content = await invoke<string>(reveal ? "reveal_skill_in_finder" : "read_skill_markdown", {
        scope,
        relativePath,
      });
      if (!reveal && id === request.current) {
        setEdit({ path: relativePath, original: content, content });
        setTab(null);
        setDeleting("");
      }
    } catch (e) {
      if (id === request.current) setError(String(e));
    } finally {
      if (id === request.current) setBusy("");
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-black/25 dark:bg-black/50 backdrop-blur-[2px] flex items-start justify-center pt-[9vh] px-4 select-none"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div
        ref={dialog}
        onKeyDown={(e) => {
          if (e.key !== "Tab") return;
          const items = Array.from(
            e.currentTarget.querySelectorAll<HTMLElement>("button:enabled,input:enabled,textarea:enabled"),
          );
          const first = items[0],
            last = items[items.length - 1];
          if (
            !first ||
            !items.includes(document.activeElement as HTMLElement) ||
            (e.shiftKey ? document.activeElement === first : document.activeElement === last)
          ) {
            e.preventDefault();
            (e.shiftKey ? last : first)?.focus();
          }
        }}
        role="dialog"
        aria-modal="true"
        aria-label="技能库"
        tabIndex={-1}
        className="outline-none w-full max-w-xl max-h-[82vh] overflow-y-auto rounded-2xl bg-white/95 dark:bg-zinc-900/95 text-zinc-800 dark:text-zinc-100 backdrop-blur-2xl shadow-2xl border border-zinc-500/15 text-xs"
      >
        <div className={line}>
          <Sparkles size={16} className="text-zinc-400" />
          <h2 className="text-sm font-medium flex-1 truncate">
            {edit ? (edit.path ? "编辑技能" : "新建技能") : "Hermes 技能库 (Skills)"}
          </h2>
          <span className="text-zinc-500 truncate max-w-32">
            {entry.lockedBot && "锁定 "}@{scope.botId}
          </span>
          {!edit && (
            <>
              {(workspace?.canCliInstall || workspace?.canEditFiles || current) && (
                <button
                  className={action + " flex items-center gap-1"}
                  disabled={!!busy}
                  onClick={() => {
                    setDeleting("");
                    setError("");
                    setTab(tab ? null : workspace?.canCliInstall ? "install" : "learn");
                  }}
                >
                  <Plus size={13} />
                  {workspace?.canCliInstall
                    ? "安装 / 提炼"
                    : workspace?.canEditFiles
                      ? "新建 / 提炼"
                      : "AI 提炼技能"}
                </button>
              )}
              <button
                className={subtle}
                disabled={!!busy}
                title="重新扫描技能目录"
                onClick={() => {
                  setDeleting("");
                  void load();
                  onChanged(scope);
                }}
              >
                <RefreshCw className={busy === "读取" ? "animate-spin" : ""} size={14} />
              </button>
            </>
          )}
          <button className={subtle} disabled={writing} title="关闭技能库" onClick={close}>
            <X size={15} />
          </button>
        </div>
        {!edit && (
          <>
            {!entry.lockedBot && bots.length >= 2 && (
              <div className={line + " overflow-x-auto"}>
                {bots.map((b) => (
                  <button
                    key={b.id}
                    disabled={writing}
                    aria-pressed={scope.botId === b.id}
                    title={"@" + b.id}
                    className={(scope.botId === b.id ? action : subtle) + " flex items-center gap-1.5 shrink-0"}
                    onClick={() => setBot(b.id)}
                  >
                    <span className="w-1.5 h-1.5 rounded-full" style={{ background: botAccentHex(b.id) }} />
                    {b.name}
                  </button>
                ))}
              </div>
            )}
            {workspace?.canEditFiles && (
              <div className={line + " justify-between text-[11px] text-zinc-500"}>
                <span>保留已有和必需技能，仅影响后续内置同步</span>
                <button
                  disabled={!!busy}
                  className={subtle}
                  aria-pressed={workspace.bundledOptedOut}
                  onClick={() =>
                    void operate(
                      "set_bot_bundled_opt_out",
                      { optOut: !workspace.bundledOptedOut },
                      workspace.bundledOptedOut ? "已恢复内置同步" : "已拒收新内置",
                    )
                  }
                >
                  {workspace.bundledOptedOut ? "● 拒收新内置 · 恢复同步" : "○ 同步内置 · 拒收新内置"}
                </button>
              </div>
            )}
            {tab && workspace && (
              <div className="px-4 py-3 space-y-2 border-b border-zinc-500/15 bg-zinc-500/5">
                <div className="flex items-center gap-1">
                  {workspace.canCliInstall && (
                    <button
                      disabled={!!busy}
                      className={tab === "install" ? action : subtle}
                      onClick={() => setTab("install")}
                    >
                      Hub / GitHub 安装
                    </button>
                  )}
                  {current && (
                    <button
                      disabled={!!busy}
                      className={tab === "learn" ? action : subtle}
                      onClick={() => setTab("learn")}
                    >
                      AI 提炼 (/learn)
                    </button>
                  )}
                  {workspace.canEditFiles && (
                    <button
                      disabled={!!busy}
                      className={subtle}
                      onClick={() => {
                        setTab(null);
                        setWarning("");
                        setError("");
                        setEdit({ content: buildDefaultSkillMarkdown() });
                      }}
                    >
                      手写新建 SKILL.md
                    </button>
                  )}
                </div>
                {tab === "install" && workspace.canCliInstall && (
                  <>
                    <div className="text-[11px] break-all">
                      安装目标 @{scope.botId} {target && (targetInfo.ok ? " · " + targetInfo.identifier : "")}
                    </div>
                    <div className="flex gap-2">
                      <input
                        className={field}
                        aria-label="安装标识"
                        placeholder="official/分类/名、owner/repo/skill 或安装链接"
                        disabled={!!busy}
                        value={target}
                        onChange={(e) => {
                          setError("");
                          setTarget(e.target.value);
                        }}
                      />
                      <button
                        className={action}
                        disabled={!!busy || !target.trim()}
                        onClick={() =>
                          targetInfo.ok
                            ? void operate(
                                "install_external_skill",
                                { identifier: targetInfo.identifier, confirmed: true },
                                "安装完成",
                              )
                            : setError(targetInfo.error)
                        }
                      >
                        {busy === "install_external_skill" ? "安全扫描安装中…" : "确认扫描并安装"}
                      </button>
                    </div>
                  </>
                )}
                {tab === "learn" && current && (
                  <form
                    className="flex gap-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      onInsert(composeLearnDraft(material));
                    }}
                  >
                    <input
                      className={field}
                      aria-label="提炼材料"
                      placeholder="文档 URL、路径或流程，留空提炼本轮对话"
                      value={material}
                      onChange={(e) => setMaterial(e.target.value)}
                    />
                    <button className={action}>填入对话提炼</button>
                  </form>
                )}
              </div>
            )}
          </>
        )}
        {(warning || workspace?.warning) && (
          <p className="px-4 py-2 text-amber-600">{warning || workspace?.warning}</p>
        )}
        {error && (
          <p
            role="alert"
            className="max-h-40 overflow-y-auto px-4 py-2 text-rose-600 dark:text-rose-400 bg-rose-500/10 whitespace-pre-wrap break-all selectable-text"
          >
            {error}
          </p>
        )}
        {edit ? (
          <div className="p-4 space-y-3">
            <div className="flex items-center justify-between gap-2 text-zinc-500">
              <span className="truncate selectable-text">
                skills/{edit.path ?? (header.valid ? header.category + "/" + header.name + "/SKILL.md" : "…")}
              </span>
              {edit.path && workspace?.canRevealInFinder && (
                <button
                  className={subtle + " flex gap-1 shrink-0"}
                  disabled={!!busy}
                  onClick={() => void openFile(edit.path!, true)}
                >
                  <FolderOpen size={14} />在 Finder 中显示
                </button>
              )}
            </div>
            <textarea
              className={field + " font-mono text-[12px] w-full h-[41vh] resize-y"}
              spellCheck={false}
              autoFocus
              aria-label="SKILL.md"
              disabled={writing}
              value={edit.content}
              onChange={(e) => setEdit({ ...edit, content: e.target.value })}
            />
            <div className="flex gap-2 items-center">
              <div className="flex-1 text-zinc-500">
                {header.error ?? (
                  <>
                    简介{" "}
                    <strong
                      className={count > SKILL_DESC_RECOMMENDED_LIMIT ? "text-amber-500" : "text-emerald-500"}
                    >
                      {count}
                    </strong>{" "}
                    / 60（建议，可超出）
                  </>
                )}
              </div>
              <button className={subtle} disabled={writing} onClick={() => escapeGuardRef.current()}>
                返回列表
              </button>
              <button
                className={action}
                disabled={!!busy || !header.valid}
                onClick={() =>
                  void operate(
                    "save_skill_markdown",
                    {
                      input: {
                        category: header.category,
                        name: header.name,
                        content: edit.content,
                        relativePath: edit.path,
                        original: edit.original,
                      },
                    },
                    "已保存技能",
                  )
                }
              >
                保存 SKILL.md
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className={line + " text-[11px]"}>
              <Search size={14} />
              <input
                className="min-w-0 flex-1 outline-none"
                placeholder="搜索名称、分类、描述或标签"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setDeleting("");
                }}
              />
              <span className="text-zinc-500">
                启用 {skills.filter((s) => s.enabled).length} / {skills.length}
              </span>
              {(
                [
                  ["all", "全部"],
                  ["enabled", "已启用"],
                  ["custom", "自建/Hub"],
                  ["disabled", "已停用"],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  className={filter === id ? action : subtle}
                  onClick={() => {
                    setFilter(id);
                    setDeleting("");
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="max-h-80 overflow-y-auto p-2">
              {!matches.length && (
                <p className="text-center py-7 text-zinc-500">{busy ? "正在读取技能…" : "没有匹配的技能"}</p>
              )}
              {matches.map((s) => (
                <div
                  key={s.relativePath ?? s.name}
                  data-skill={s.name}
                  className={
                    "flex items-center gap-1.5 rounded-xl px-2 py-1.5 hover:bg-zinc-500/5 " +
                    (!s.enabled ? "opacity-60" : "")
                  }
                >
                  {workspace?.canToggle && !s.toggleBlock ? (
                    <button
                      disabled={!!busy}
                      title={(s.enabled ? "停用 " : "启用 ") + s.name}
                      className={subtle}
                      onClick={() =>
                        void operate(
                          "toggle_skill_enabled",
                          { skillName: s.name, enabled: !s.enabled },
                          s.enabled ? "已停用" : "已启用",
                        )
                      }
                    >
                      <span
                        className={
                          "block w-2 h-2 rounded-full " + (s.enabled ? "bg-emerald-500" : "border border-zinc-400")
                        }
                      />
                    </button>
                  ) : (
                    <span className="text-zinc-400 px-1" title={s.toggleBlock ?? "只读目录"}>
                      {s.enabled ? "●" : "○"}
                    </span>
                  )}
                  <button
                    className="flex-1 min-w-0 text-left"
                    disabled={!!busy || !s.enabled || !current}
                    title={current ? s.description : "请先切换到该分身对话"}
                    onClick={() => onInsert("@" + s.name + " ")}
                  >
                    <span className="flex gap-2 items-center">
                      <strong className="truncate font-mono">@{s.name}</strong>
                      <span className="text-zinc-500 text-[10px] truncate">{s.category}</span>
                      <span className="text-[10px] shrink-0 bg-zinc-500/10 px-1 rounded">
                        {labels[s.sourceKind]}
                      </span>
                      {s.hasSupportFiles && <FolderOpen size={12} />}
                    </span>
                    <span className="block text-zinc-500 text-[11px] truncate">{s.description}</span>
                  </button>
                  {workspace?.canEditFiles && s.relativePath && (
                    <>
                      <button
                        disabled={!!busy}
                        className={subtle}
                        title="查看 / 编辑 SKILL.md"
                        onClick={() => void openFile(s.relativePath!)}
                      >
                        <Pencil size={14} />
                      </button>
                      {(s.sourceKind === "hub" || s.sourceKind === "custom") && (
                        <button
                          disabled={!!busy}
                          title="删除技能目录"
                          className={subtle + " flex gap-1 items-center"}
                          onClick={() =>
                            deleting === s.relativePath
                              ? void operate(
                                  "delete_custom_skill",
                                  {
                                    skillName: s.name,
                                    relativePath: s.relativePath,
                                    revision: s.revision,
                                    confirmed: true,
                                  },
                                  "已删除技能",
                                )
                              : (setTab(null), setDeleting(s.relativePath!))
                          }
                        >
                          <Trash2 size={14} />
                          {deleting === s.relativePath && <span className="text-rose-500">确认删除整个目录</span>}
                        </button>
                      )}
                    </>
                  )}
                </div>
              ))}
            </div>
            <div className="text-[11px] text-zinc-500 border-t border-zinc-500/15 px-4 py-2">
              {current
                ? (workspace?.canToggle ? "点圆点启停 · " : "") + "点名称插入对话 · 新技能可在下一轮使用"
                : "仅管理此分身，切换到该分身对话后可插入或提炼"}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

export function ProjectSkillsTrustBar({
  scope,
  slot,
  ignored,
  onChanged,
}: {
  slot: string;
  scope: SkillScope;
  ignored: React.MutableRefObject<Set<string>>;
  onChanged: Props["onChanged"];
}) {
  const [probe, setProbe] = useState<ProjectSkillsProbe>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const key = JSON.stringify([slot, scope.workingDir]);
  useEffect(() => {
    if (ignored.current.has(key)) return;
    let live = true;
    invoke<ProjectSkillsProbe>("probe_cwd_skills", { scope })
      .then((result) => {
        if (live && result?.needsTrust) setProbe(result);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [key]);
  if (!probe) return error ? <p className="text-center text-xs text-amber-600">{error}</p> : null;
  async function trust() {
    setBusy(true);
    try {
      const result = await invoke<InstallSkillResult>("trust_cwd_skills", {
        scope,
        root: probe!.root,
        confirmed: true,
      });
      setProbe(undefined);
      setError(result?.warning ?? "");
      onChanged(scope);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="text-[11px] px-3 py-1 text-center text-zinc-500 break-all">
      @{scope.botId} · {probe.root} 有 {probe.skillNames.length} 项项目技能（.hermes 和 .agents，默认未加载）
      <button className={subtle + " underline"} disabled={busy} onClick={() => void trust()}>
        信任并加载
      </button>
      <button
        className={subtle}
        disabled={busy}
        onClick={() => {
          ignored.current.add(key);
          setProbe(undefined);
          setError("");
        }}
      >
        忽略
      </button>
      {error && <span className="text-rose-500">{error}</span>}
    </div>
  );
}
