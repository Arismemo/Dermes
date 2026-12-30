import { useI18n, type Translator } from "../../lib/i18n";
import { localizeErrorMessage } from "../../lib/apiErrors";
import { errorText } from "../../hooks/shared";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Eye, FolderOpen, Pencil, Plus, RefreshCw, Search, Sparkles, Trash2 } from "lucide-react";
import type {
  InstallSkillResult,
  ManagedSkillItem,
  ProjectSkillsProbe,
  SkillsWorkspaceState,
} from "../../types";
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
} from "../../lib/skills";
import { useInspectorGuard } from "./guard";

const field =
  "min-w-0 flex-1 px-2.5 py-1.5 rounded-lg border border-zinc-500/20 bg-white dark:bg-zinc-950 outline-none focus:border-zinc-500 selectable-text";
const action =
  "rounded-lg px-2.5 py-1.5 bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900 disabled:opacity-40";
const subtle = "rounded-lg px-2 py-1.5 text-zinc-500 dark:text-zinc-400 hover:bg-zinc-500/10 disabled:opacity-40";
const line = "flex items-center gap-2 border-b border-zinc-500/15 px-4 py-2";
async function fetchWorkspace(scope: SkillScope, t: Translator) {
  const result = await invoke<SkillsWorkspaceState>("fetch_skills_workspace", { scope });
  if (result.botId !== scope.botId) throw Error(t("skills.mismatch"));
  return result;
}

// 管理与补全共用同一来源。旧节点、旧工作目录和旧一轮读取都不能回填当前槽。
export function useSkillCatalog(scope: SkillScope, connected: boolean, revision: number) {
  const { t } = useI18n();
  const [catalog, setCatalog] = useState<{ key: string; items: ManagedSkillItem[] }>();
  const key = JSON.stringify([scope, revision]);
  useEffect(() => {
    if (!connected) return;
    let live = true;
    fetchWorkspace(scope, t)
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
  current: boolean;
  onCount: (count: number) => void;
  onChanged: (scope: SkillScope) => void;
  onInsert: (text: string) => void;
  onNotify: (msg: string) => void;
}

export function SkillsTab({scope, entry, onChanged, onInsert, onNotify, current, onCount}: Props) {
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
  const { t, locale } = useI18n();
  const [edit, setEdit] = useState<{ path?: string; original?: string; content: string; readOnly?: boolean }>();
  const header = useMemo(() => inspectSkillFrontmatter(edit?.content ?? "", t), [edit, t]);
  const count = Array.from(header.description).length;
  const skills = workspace?.skills ?? [];
  const matches = useMemo(() => filterManagedSkills(skills, query, filter), [skills, query, filter]);
  const request = useRef(0);
  const targetInfo = normalizeSkillInstallTarget(target, t);
  const writing = !!busy && busy !== "loading";
  const back = () => {
    if (edit) setEdit(undefined);
    else setTab(null);
    setError("");
  };
  const guard = useInspectorGuard({
    busy: writing,
    dirty: !!edit && !edit.readOnly && edit.content !== (edit.original ?? buildDefaultSkillMarkdown(undefined, undefined, undefined, t))
      || !!material.trim() || !!target.trim() && target !== entry.installTarget,
    back: edit ? back : undefined,
    cancelConfirmation: deleting ? () => setDeleting("") : !edit && tab ? back : undefined,
  });

  async function load(afterWrite = false) {
    const id = ++request.current;
    if (!afterWrite) setWarning("");
    setError("");
    setBusy("loading");
    setWorkspace(undefined);
    try {
      const result = await fetchWorkspace(scope, t);
      if (id !== request.current) return;
      setWorkspace(result);
      onCount(result.skills.length);
      if (tab === "install" && !result.canCliInstall) {
        setTab(null);
        setError(t("skills.noInstall"));
      }
    } catch (e) {
      if (id === request.current) {
        const errMsg = errorText(e, locale);
        setError(afterWrite ? t("skills.refreshFailed", { error: errMsg }) : errMsg);
      }
    } finally {
      if (id === request.current) setBusy("");
    }
  }
  useEffect(() => {
    void load();
    return () => {
      request.current++;
    };
  }, []);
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
        setError(errorText(e, locale));
        setBusy("");
        setDeleting("");
      }
    }
  }
  async function openFile(relativePath: string, reveal = false, readOnly = false) {
    const id = ++request.current;
    setWarning("");
    setError("");
    setBusy("loading");
    try {
      const content = await invoke<string>(reveal ? "reveal_skill_in_finder" : "read_skill_markdown", {
        scope,
        relativePath,
      });
      if (!reveal && id === request.current) {
        setEdit({ path: relativePath, original: content, content, readOnly });
        setTab(null);
        setDeleting("");
      }
    } catch (e) {
      if (id === request.current) setError(errorText(e, locale));
    } finally {
      if (id === request.current) setBusy("");
    }
  }

  return (
    <div className="flex flex-col h-full overflow-auto text-xs">
        <div className={line}>
          <Sparkles size={16} className="text-zinc-400" />
          <h2 className="text-sm font-medium flex-1 truncate">
            {edit ? (edit.readOnly ? t("skills.viewReadOnly") : edit.path ? t("skills.edit") : t("skills.create")) : t("skills.title")}
          </h2>
          <span className="text-zinc-500 truncate max-w-32">
            @{scope.botId}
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
                    ? t("skills.install")
                    : workspace?.canEditFiles
                      ? t("skills.new")
                      : t("skills.learn")}
                </button>
              )}
              <button
                className={subtle}
                disabled={!!busy}
                title={t("skills.refresh")}
                onClick={() => {
                  setDeleting("");
                  void load();
                  onChanged(scope);
                }}
              >
                <RefreshCw className={busy === "loading" ? "animate-spin" : ""} size={14} />
              </button>
            </>
          )}
        </div>
        {!edit && (
          <>
            {workspace?.canEditFiles && (
              <div className={line + " justify-between text-[11px] text-zinc-500"}>
                <span>{t("skills.note")}</span>
                <button
                  disabled={!!busy}
                  className={subtle}
                  aria-pressed={workspace.bundledOptedOut}
                  onClick={() =>
                    void operate(
                      "set_bot_bundled_opt_out",
                      { optOut: !workspace.bundledOptedOut },
                      workspace.bundledOptedOut ? t("skills.syncOn") : t("skills.syncOff"),
                    )
                  }
                >
                  {workspace.bundledOptedOut ? t("skills.optIn") : t("skills.optOut")}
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
                      {t("skills.hubInstall")}
                    </button>
                  )}
                  {current && (
                    <button
                      disabled={!!busy}
                      className={tab === "learn" ? action : subtle}
                      onClick={() => setTab("learn")}
                    >
                      {t("skills.learnCommand")}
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
                        setEdit({ content: buildDefaultSkillMarkdown(undefined, undefined, undefined, t) });
                      }}
                    >
                      {t("skills.write")}
                    </button>
                  )}
                </div>
                {tab === "install" && workspace.canCliInstall && (
                  <>
                    <div className="text-[11px] break-all">
                      {t("skills.target", { id: scope.botId })} {target && (targetInfo.ok ? " · " + targetInfo.identifier : "")}
                    </div>
                    <div className="flex gap-2">
                      <input
                        className={field}
                        aria-label={t("skills.identifier")}
                        placeholder={t("skills.identifierExample")}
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
                                t("skills.installed"),
                              )
                            : setError(targetInfo.error)
                        }
                      >
                        {busy === "install_external_skill" ? t("skills.scanning") : t("skills.confirmInstall")}
                      </button>
                    </div>
                  </>
                )}
                {tab === "learn" && current && (
                  <form
                    className="flex gap-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      onInsert(composeLearnDraft(material, t));
                    }}
                  >
                    <input
                      className={field}
                      aria-label={t("skills.material")}
                      placeholder={t("skills.materialHint")}
                      value={material}
                      onChange={(e) => setMaterial(e.target.value)}
                    />
                    <button className={action}>{t("skills.insertLearn")}</button>
                  </form>
                )}
              </div>
            )}
          </>
        )}
        {(warning || workspace?.warning) && (
          <p className="px-4 py-2 text-amber-600">{localizeErrorMessage(warning || workspace?.warning || "", locale)}</p>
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
                  <FolderOpen size={14} />{t("artifact.reveal")}
                </button>
              )}
            </div>
            <textarea
              className={field + " font-mono text-[12px] w-full h-[41vh] resize-y"}
              spellCheck={false}
              autoFocus
              aria-label="SKILL.md"
              readOnly={edit.readOnly}
              disabled={writing}
              value={edit.content}
              onChange={(e) => !edit.readOnly && setEdit({ ...edit, content: e.target.value })}
            />
            <div className="flex gap-2 items-center">
              <div className="flex-1 text-zinc-500">
                {edit.readOnly ? t("skills.externalReadOnly") : (header.error ?? (
                  <>
                    {t("skills.description")}{" "}
                    <strong
                      className={count > SKILL_DESC_RECOMMENDED_LIMIT ? "text-amber-500" : "text-emerald-500"}
                    >
                      {count}
                    </strong>{" "}
                    {t("skills.recommended")}
                  </>
                ))}
              </div>
              <button className={subtle} disabled={writing} onClick={() => guard(back)}>
                {t("skills.back")}
              </button>
              {!edit.readOnly && (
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
                      t("skills.saved"),
                    )
                  }
                >
                  {t("skills.save")}
                </button>
              )}
            </div>
          </div>
        ) : (
          <>
            <div className={line + " text-[11px]"}>
              <Search size={14} />
              <input
                className="min-w-0 flex-1 outline-none"
                placeholder={t("skills.search")}
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setDeleting("");
                }}
              />
              <span className="text-zinc-500">
                {t("skills.count", { enabled: skills.filter((s) => s.enabled).length, total: skills.length })}
              </span>
              {(
                [
                  ["all", t("skills.all")],
                  ["enabled", t("skills.enabled")],
                  ["custom", t("skills.customFilter")],
                  ["disabled", t("skills.disabled")],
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
            <div className="flex-1 min-h-0 overflow-y-auto p-2">
              {!matches.length && (
                <p className="text-center py-7 text-zinc-500">{busy ? t("skills.loading") : t("skills.empty")}</p>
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
                      title={t(s.enabled ? "skills.disableNamed" : "skills.enableNamed", { name: s.name })}
                      className={subtle}
                      onClick={() =>
                        void operate(
                          "toggle_skill_enabled",
                          { skillName: s.name, enabled: !s.enabled },
                          s.enabled ? t("skills.disabled") : t("skills.enabled"),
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
                    <span className="text-zinc-400 px-1" title={s.toggleBlock ?? t("skills.readOnly")}>
                      {s.enabled ? "●" : "○"}
                    </span>
                  )}
                  <button
                    className="flex-1 min-w-0 text-left"
                    disabled={!!busy || !s.enabled || !current}
                    title={current ? s.description : t("skills.switchFirst")}
                    onClick={() => guard(() => onInsert("@" + s.name + " "))}
                  >
                    <span className="flex gap-2 items-center">
                      <strong className="truncate font-mono">@{s.name}</strong>
                      <span className="text-zinc-500 text-[10px] truncate">{s.category}</span>
                      <span className="text-[10px] shrink-0 bg-zinc-500/10 px-1 rounded">
                        {t(`skills.${s.sourceKind}`)}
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
                        title={t(s.readOnly ? "skills.viewReadOnly" : "skills.view")}
                        onClick={() => void openFile(s.relativePath!, false, Boolean(s.readOnly))}
                      >
                        {s.readOnly ? <Eye size={14} /> : <Pencil size={14} />}
                      </button>
                      {!s.readOnly && (s.sourceKind === "hub" || s.sourceKind === "custom") && (
                        <button
                          disabled={!!busy}
                          title={t("skills.delete")}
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
                                  t("skills.deleted"),
                                )
                              : (setTab(null), setDeleting(s.relativePath!))
                          }
                        >
                          <Trash2 size={14} />
                          {deleting === s.relativePath && <span className="text-rose-500">{t("skills.confirmDelete")}</span>}
                        </button>
                      )}
                    </>
                  )}
                </div>
              ))}
            </div>
            <div className="text-[11px] text-zinc-500 border-t border-zinc-500/15 px-4 py-2">
              {current
                ? (workspace?.canToggle ? t("skills.toggle") : "") + t("skills.insert")
                : t("skills.manageOnly")}
            </div>
          </>
        )}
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
  const { t, locale } = useI18n();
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
      setError(result?.warning ? localizeErrorMessage(result.warning, locale) : "");
      onChanged(scope);
    } catch (e) {
      setError(errorText(e, locale));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="text-[11px] px-3 py-1 text-center text-zinc-500 break-all">
      {t("skills.project", { id: scope.botId, root: probe.root, count: probe.skillNames.length })}
      <button className={subtle + " underline"} disabled={busy} onClick={() => void trust()}>
        {t("skills.trust")}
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
        {t("skills.ignore")}
      </button>
      {error && <span className="text-rose-500">{error}</span>}
    </div>
  );
}
