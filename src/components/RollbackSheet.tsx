import { enrichDiffLines, resolveDiffFileMatch, type DiffFileMatch } from "../lib/wordDiff";
import { useI18n } from "../lib/i18n";
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { History, X } from "lucide-react";
import { errorText } from "../hooks/shared";
import { parseUnifiedDiff, type DiffLine, type CheckpointList, type Preview, type ReviewScope, type Target } from "../lib/rollback";

type Props = {
  target: Target;
  initialFilePath?: string | null;
  streaming: boolean;
  workingDir: string | null;
  onClose: () => void;
  onRestore: (scope: ReviewScope, hash: string, permit: number) => Promise<void>;
};

const fileStatus = {
  "新增": "rollback.added",
  "删除": "rollback.deleted",
  "修改": "rollback.modified",
  "改名": "rollback.renamed",
  "复制": "rollback.copied",
} as const;
const lineColor = {
  add: "bg-emerald-500/10 text-emerald-800 dark:text-emerald-300",
  del: "bg-red-500/10 text-red-800 dark:text-red-300",
  hunk: "bg-violet-500/5 text-violet-600 dark:text-violet-300",
  meta: "text-zinc-500 dark:text-zinc-400", context: "",
};
const subtle = "text-zinc-500 dark:text-zinc-400";
const selected = "bg-zinc-200/75 dark:bg-zinc-700";
const button = "rounded-lg px-3 py-2 hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-45";

function Changes({ patch, parsed, cut, index, setIndex, pathNotice }: {
  index: number; setIndex: (index: number) => void;
  patch: Preview; parsed: ReturnType<typeof parseUnifiedDiff>; cut: boolean;
  pathNotice?: DiffFileMatch | null;
}) {
  const { t } = useI18n();
  const active = useRef<HTMLButtonElement>(null);
  const file = parsed.files[index];
  useLayoutEffect(() => {
    active.current?.scrollIntoView({ block: "nearest" });
  }, [index]);
  return <div className="min-w-0 min-h-0 flex flex-col">
    {cut && <p role="alert" className="px-4 py-2 bg-amber-500/15 text-amber-800 dark:text-amber-300">
      {t("rollback.truncated")}
    </p>}
    {pathNotice && (pathNotice.kind === "ambiguous" || pathNotice.kind === "missing") && (
      <div
        role="status"
        data-diff-match-notice={pathNotice.kind}
        className="px-4 py-2 bg-amber-500/10 border-b border-amber-500/20 text-amber-800 dark:text-amber-200 space-y-1.5"
      >
        <p>
          {t(
            pathNotice.kind === "ambiguous" ? "rollback.ambiguousPath" : "rollback.missingPath",
            { path: pathNotice.requestedPath ?? "" }
          )}
        </p>
        {pathNotice.kind === "ambiguous" && !!pathNotice.candidates?.length && (
          <div className="flex flex-wrap gap-1.5">
            {pathNotice.candidates.map((candIdx) => {
              const cand = parsed.files[candIdx];
              if (!cand) return null;
              return (
                <button
                  key={candIdx}
                  type="button"
                  onClick={() => setIndex(candIdx)}
                  className="px-2 py-0.5 rounded bg-amber-500/15 hover:bg-amber-500/25 font-mono text-[11px]"
                >
                  {cand.path}
                </button>
              );
            })}
          </div>
        )}
      </div>
    )}
    <div className="p-4 overflow-y-auto max-h-[38%] shrink-0 border-b border-zinc-500/15">
      <div className="font-medium mb-2">{t(parsed.files.length === 1 ? "rollback.one" : "rollback.many", { count: parsed.files.length })}
        <span className="ml-3 text-emerald-600 dark:text-emerald-400">+{parsed.totalAdditions}</span>
        <span className="ml-2 text-red-600 dark:text-red-400">−{parsed.totalDeletions}</span>
        {parsed.files.length > 1 && <span className={"ml-3 font-normal " + subtle}>{t("diff.switch")}</span>}
      </div>
      {(!file || cut) && patch.stat && <pre className="overflow-auto selectable-text mb-2">{patch.stat}</pre>}
      {!file && !patch.stat && <p className={subtle}>{t("rollback.noDiff")}</p>}
      {parsed.files.slice(Math.floor(index / 80) * 80, Math.floor(index / 80) * 80 + 80).map((f, i) => {
        const n = Math.floor(index / 80) * 80 + i;
        return <button key={n} ref={index === n ? active : undefined} aria-pressed={index === n} onClick={() => { setIndex(n); }}
          className={`w-full flex items-center text-left gap-3 py-1.5 px-2 rounded ${index === n ? selected : "hover:bg-zinc-500/10"}`}>
          <span className={subtle}>{t(fileStatus[f.status])}</span>
          <bdi className="font-mono flex-1 break-all">{f.from && f.from + " → "}{f.path}</bdi>
          {f.binary ? t("rollback.binary") : <span className="tabular-nums">+{f.additions} −{f.deletions}</span>}
        </button>;
      })}
      {parsed.files.length > 80 && <div>
        <button className={button} disabled={index < 80} onClick={() => { setIndex(index - 80); }}>{t("rollback.prevGroup")}</button>
        <button className={button} disabled={Math.floor(index / 80) * 80 + 80 >= parsed.files.length}
          onClick={() => { setIndex(Math.floor(index / 80) * 80 + 80); }}>{t("rollback.nextGroup")}</button>
      </div>}
    </div>
    {file && <DiffPreview key={index} source={file.lines}/>}
  </div>;
}

function DiffPreview({ source }: { source: DiffLine[] }) {
  const { t } = useI18n();
  const [page, setPage] = useState(0);
  const start = page * 300;
  const lines = useMemo(() => enrichDiffLines(source), [source]);
  return <>
    <pre key={page} className="selectable-text flex-1 overflow-auto text-[12px] leading-5 py-3">
      <code className="block w-max min-w-full">{lines.slice(start, start + 300).map((l, i) =>
        <span key={i} data-diff-line={l.kind} className={`px-3 block ${lineColor[l.kind]}`}>
          <span aria-hidden="true" title={t("diff.lines")} className="inline-flex gap-2 mr-3 select-none tabular-nums opacity-45 text-right">
            <span className="w-[6ch] before:content-[attr(data-old)]" data-old={l.oldLine}/>
            <span className="w-[6ch] before:content-[attr(data-new)]" data-new={l.newLine}/>
          </span>
          {l.segments ? <>{l.text[0]}{l.segments.map((segment, k) => segment.changed
            ? <span key={k} data-word-change className={l.kind === "add"
              ? "bg-emerald-500/25 dark:bg-emerald-400/25 rounded-[2px]"
              : "bg-red-500/25 dark:bg-red-400/25 rounded-[2px]"}>{segment.text}</span>
            : segment.text)}</> : l.text || " "}
        </span>)}</code>
    </pre>
    {lines.length > 300 && <div className="px-3 py-1">
      <button className={button} disabled={!page} onClick={() => setPage(page - 1)}>{t("rollback.prevPage")}</button>
      {page + 1} / {Math.ceil(lines.length / 300)}
      <button className={button} disabled={start + 300 >= lines.length} onClick={() => setPage(page + 1)}>{t("rollback.nextPage")}</button>
    </div>}
  </>;
}

export function RollbackSheet({ target, initialFilePath, streaming, workingDir, onClose, onRestore }: Props) {
  const { t, locale } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const [list, setList] = useState<CheckpointList>();
  const [hash, select] = useState<string>();
  const [patch, setPatch] = useState<Preview>();
  const [error, setError] = useState("");
  const [armed, arm] = useState(false);
  const [saving, save] = useState(false);
  const request = useRef(0);
  const inFlight = useRef(false);
  const disconnected = useRef(false);
  const scope = list?.scope;
  const parsed = useMemo(() => patch && parseUnifiedDiff(patch.diff, t), [patch, t]);
  const [selectedIndex, setIndex] = useState<number | null>(null);
  const fileMatch = useMemo(() => resolveDiffFileMatch(parsed?.files ?? [], initialFilePath), [parsed, initialFilePath]);
  const index = selectedIndex ?? fileMatch.index;
  const cut = !!(patch?.truncated || parsed?.truncated);
  const mismatch = !!workingDir && workingDir !== scope?.cwd;
  const allowed = !!(scope && hash && !cut && !mismatch && !streaming && !saving && !error &&
    patch?.permit && parsed?.files.length && list?.checkpoints.some(c => c.hash === hash));

  useLayoutEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    modal.focus({ preventScroll: true });
    return () => modal.close();
  }, []);
  useLayoutEffect(() => {
    const blur = () => arm(false);
    window.addEventListener("blur", blur);
    return () => window.removeEventListener("blur", blur);
  }, []);

  function load(scope: ReviewScope, id: string) {
    const seq = ++request.current;
    select(id);
    setIndex(null);
    arm(false);
    setPatch(undefined);
    setError("");
    invoke<Preview>(id ? "fetch_checkpoint_diff" : "fetch_session_total_diff",
      { ...target, scope, ...(id && { hash: id }) }).then(result => {
        if (request.current === seq) setPatch(result);
      }).catch(err => { if (request.current === seq) setError(errorText(err, locale)); });
  }

  useEffect(() => {
    const seq = ++request.current;
    const onDisconnect = new Channel<void>();
    let live = true;
    let opened: ReviewScope | null = null;
    const release = () => {
      if (opened) void invoke("dismiss_checkpoint_review", { ...target, scope: opened }).catch(() => {});
    };
    onDisconnect.onmessage = () => {
      if (!live || inFlight.current) return;
      disconnected.current = true;
      ++request.current;
      arm(false);
      setPatch(undefined);
      setList(undefined);
      setError(t("rollback.disconnected"));
    };
    invoke<CheckpointList>("list_session_checkpoints", { ...target, onDisconnect }).then(result => {
      opened = result.scope;
      if (request.current !== seq) { release(); return; }
      const current = result.scope;
      if (!result.enabled) throw t("rollback.disabled");
      if (!current?.cwd || current.sessionId !== target.sessionId) throw t("rollback.unverified");
      setList(result);
      if (result.checkpoints.length) load(current, result.checkpoints[0].hash);
      else setError(t("rollback.empty"));
    }).catch(err => { if (request.current === seq) setError(errorText(err, locale)); });
    return () => { live = false; ++request.current; release(); };
  }, [target]);

  async function restore() {
    if (!allowed || !scope || !hash || !patch?.permit || disconnected.current || inFlight.current) return;
    if (!armed) { arm(true); return; }
    arm(false);
    inFlight.current = true;
    save(true);
    try {
      await onRestore(scope, hash, patch.permit);
    } catch (err) {
      setPatch(undefined);
      setError(errorText(err, locale));
      inFlight.current = false;
      save(false);
    }
  }

  return <dialog tabIndex={-1} ref={dialog} aria-label={t("rollback.title")}
    onCancel={e => { e.preventDefault(); if (!saving) armed ? arm(false) : onClose(); }}
    onKeyDown={e => {
      if (e.repeat && ["Enter", " "].includes(e.key)) e.preventDefault();
      if (!parsed?.files.length || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.nativeEvent.isComposing) return;
      if (e.key === "[" || e.key === "]") {
        e.preventDefault();
        setIndex(Math.max(0, Math.min(parsed.files.length - 1, index + (e.key === "[" ? -1 : 1))));
      }
    }}
    className="m-auto w-[min(94vw,940px)] h-[min(85vh,680px)] bg-white dark:bg-zinc-900 text-zinc-800 dark:text-zinc-200
      backdrop:bg-black/30 rounded-2xl shadow-2xl text-xs overflow-hidden">
    <div className="flex flex-col h-full">
      <header className="px-4 py-3 flex items-center gap-2 border-b border-zinc-500/15">
        <History size={16}/><h2 className="font-semibold text-sm flex-1">{t("rollback.title")}</h2>
        {scope && <button disabled={saving} className={button + (hash === "" ? " " + selected : "")}
          onClick={() => load(scope, "")}>{t("rollback.total")}</button>}
        <button disabled={saving} className={button} aria-label={t("close")} onClick={onClose}><X size={15}/></button>
      </header>
      {scope && <div className={`px-5 py-2 break-all ${subtle}`}>
        {target.profileId} · @{target.botId} · {target.sessionId}　<bdi className="selectable-text">{scope.cwd}</bdi>
        <p className="mt-1">{hash === "" ? t("rollback.range") :
          t("rollback.shared")}</p>
      </div>}
      <div className="grid flex-1 min-h-0 grid-cols-[min(31%,215px)_1fr] border-y border-zinc-500/15">
        <aside aria-label={t("rollback.timeline")} className="bg-zinc-500/5 overflow-y-auto p-2 border-r border-zinc-500/15">
          {scope && list?.checkpoints.map(c => <button disabled={saving} key={c.hash} aria-pressed={c.hash === hash}
            onClick={() => load(scope, c.hash)} title={c.hash}
            className={`w-full text-left p-3 rounded-lg break-all ${c.hash === hash ? selected : "hover:bg-zinc-500/10"}`}>
            <span className="font-mono">{c.hash.slice(0, 8)}</span>
            <time className={`block my-1 ${subtle}`}>{c.timestamp.replace("T", " ").slice(0, 16)}</time>
            <span className="line-clamp-3">{c.message}</span>
          </button>)}
        </aside>
        {error ? <p role="alert" className="p-5">{error}</p> : patch && parsed ?
          <Changes index={index} setIndex={setIndex} patch={patch} parsed={parsed} cut={cut}
            pathNotice={selectedIndex === null ? fileMatch : null}/> : <p className="p-5">{t("rollback.loading")}</p>}
      </div>
      <footer className="flex flex-wrap items-center gap-3 px-5 py-4">
        {armed && scope && <p role="alert" className="w-full text-amber-800 dark:text-amber-300 break-all leading-5">
          {t("rollback.beforePath")}<bdi>{scope.cwd}</bdi>{t("rollback.afterPath", { hash: hash?.slice(0, 8) ?? "" })}
        </p>}
        <span className={`flex-1 min-w-36 ${subtle}`}>{streaming ? t("rollback.streaming") :
          mismatch && scope ? t("rollback.mismatch") :
          hash === "" ? t("rollback.previewOnly") : allowed ? t("rollback.warning") :
          saving ? t("rollback.saving") : t("rollback.requirements")}</span>
        <button className={button} disabled={saving} onClick={() => armed ? arm(false) : onClose()}>{t("rollback.cancel")}</button>
        {hash !== "" && <button disabled={!allowed} onClick={e => { if (e.detail <= 1) void restore(); }}
          className={`px-4 py-2 rounded-lg font-medium disabled:opacity-35 ${armed ?
            "bg-amber-500 text-zinc-950" : "bg-zinc-800 text-white dark:bg-zinc-100 dark:text-black"}`}>
          {armed ? t("rollback.confirm") : t("rollback.restore")}
        </button>}
      </footer>
    </div>
  </dialog>;
}
