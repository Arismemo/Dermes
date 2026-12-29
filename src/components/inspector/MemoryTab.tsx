import { useI18n } from "../../lib/i18n";
import { localizeErrorMessage } from "../../lib/apiErrors";
import { errorText } from "../../hooks/shared";
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { RefreshCw } from "lucide-react";
import { useInspectorGuard } from "./guard";

type Kind = "agent" | "user";
type MemoryFile = { content: string; exists: boolean; revision: string };
type MemoryState = { botId: string; canEdit: boolean; unavailable?: string; file: MemoryFile | null };
type Editor = MemoryFile & { text: string; canEdit: boolean };
type Props = { profileId: string; baseUrl: string; botId: string; isLocal: boolean; sshTarget?: string };

// Mounted only while inspecting memory. The parent keys the panel by endpoint and identity.
// Both drafts live only here. Switching files never sends the other file's contents to Rust.
export function MemoryTab({ profileId, baseUrl, botId, isLocal, sshTarget }: Props) {
  const { t, locale } = useI18n();
  const files = { agent: t("memory.agent"), user: t("memory.user") };
  const [kind, setKind] = useState<Kind>("agent");
  const [editors, setEditors] = useState<Partial<Record<Kind, Editor>>>({});
  const [reload, setReload] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [unavailable, setUnavailable] = useState("");
  const [saved, setSaved] = useState(false);
  const editor = editors[kind];
  const dirty = (e?: Editor) => !!e && e.content !== e.text;
  const request = useInspectorGuard({ dirty: Object.values(editors).some(dirty), busy: saving });

  useEffect(() => {
    if (editor) return;
    let current = true;
    invoke<MemoryState>("fetch_agent_memory", { profileId, baseUrl, botId, kind, isLocal, sshTarget })
      .then(state => {
        if (!current) return;
        if (state.botId !== botId) throw new Error(t("memory.changed"));
        const f = state.file;
        if (!f) {
          setUnavailable(state.unavailable ? localizeErrorMessage(state.unavailable, locale) : t("memory.unavailable"));
          return;
        }
        if (!f.revision || typeof f.content !== "string") throw new Error(t("memory.invalid"));
        setEditors(prev => ({ ...prev, [kind]: { ...f, text: f.content, canEdit: Boolean(state.canEdit) } }));
      })
      .catch(err => { if (current) setError(errorText(err, locale)); });
    return () => { current = false; };
  }, [profileId, baseUrl, isLocal, sshTarget, botId, kind, reload, editor]);

  const refresh = () => {
    setError("");
    setSaved(false);
    setUnavailable("");
    setEditors(prev => ({ ...prev, [kind]: undefined }));
    setReload(n => n + 1);
  };
  const save = async () => {
    if (!editor || !editor.canEdit || saving || !dirty(editor)) return;
    setSaving(true);
    setError("");
    try {
      const file = await invoke<MemoryFile>("save_agent_memory", {
        profileId, baseUrl, sshTarget, botId, kind, content: editor.text, expectedRevision: editor.revision,
      });
      setEditors(prev => ({ ...prev, [kind]: { ...file, text: file.content, canEdit: true } }));
      setSaved(true);
    } catch (err) {
      setError(errorText(err, locale));
    } finally {
      setSaving(false);
    }
  };

  if (unavailable) return <p role="status" className="px-5 py-8 leading-6">{unavailable}</p>;
  const text = editor?.text ?? "";
  const canEdit = Boolean(editor?.canEdit);
  const count = Array.from(text).length;
  const tokens = Math.ceil((count + 3 * (text.match(/[^\x00-\x7F]/gu)?.length ?? 0)) / 4);
  return <section className="p-4 flex flex-col h-full gap-3">
    <div className="flex items-center gap-1">
      {(isLocal || Boolean(sshTarget) || Boolean(editor)) && (Object.keys(files) as Kind[]).map(key =>
        <button key={key} disabled={saving} aria-pressed={key === kind}
          className="rounded-lg py-1.5 px-2 aria-pressed:bg-black/[.06] dark:aria-pressed:bg-white/10 hover:bg-black/5 dark:hover:bg-white/5"
          onClick={() => {
            if (kind === key) return;
            setKind(key);
            setError("");
            setSaved(false);
          }}>{files[key]}{dirty(editors[key]) && " •"}</button>)}
      <button className="ml-auto p-1.5" title={t("memory.refresh")} onClick={() => dirty(editor) ? request(refresh) : refresh()} disabled={saving}>
        <RefreshCw size={14}/>
      </button>
    </div>
    {error && <p role="alert" className="text-rose-600 dark:text-rose-400 selectable-text">{error}</p>}
    {editor ? <>
      {canEdit && !saving && !editor.content && !text && <button data-memory-template
        className="self-start text-xs rounded-lg px-2.5 py-1.5 bg-zinc-500/10 hover:bg-zinc-500/15"
        onClick={() => {
          setSaved(false);
          setEditors({ ...editors, [kind]: { ...editor, text: t(kind === "user" ? "learn.user" : "learn.agent") } });
        }}>{t("learn.template")}</button>}
      <textarea value={text} aria-label={files[kind]} readOnly={saving || !canEdit}
        placeholder={editor.exists ? t("memory.empty") : t("memory.missing")}
        spellCheck={false} autoComplete="off" autoCorrect="off" autoCapitalize="off"
        className="min-h-24 flex-1 p-3 resize-none rounded-xl border border-black/10 dark:border-white/10 bg-white dark:bg-zinc-950 font-mono leading-relaxed selectable-text"
        onChange={e => {
          if (!canEdit) return;
          setSaved(false);
          setEditors({ ...editors, [kind]: { ...editor, text: e.target.value } });
        }}/>
      <div className="flex items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
        <span>{t("memory.size", { count, tokens })}</span>
        <span role="status" className="ml-auto">
          {!canEdit ? t("memory.readOnly") : saved ? t("memory.saved") : dirty(editor) ? t("memory.unsaved") : ""}
        </span>
        {canEdit && <button className="px-3 py-1.5 rounded-lg bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900 disabled:opacity-40"
          disabled={!dirty(editor) || saving} onClick={save}>{saving ? t("memory.saving") : t("memory.save")}</button>}
      </div>
      <p className="text-[11px] text-zinc-500 dark:text-zinc-400">{t("memory.note")}</p>
    </> : !error && <span role="status">{t("memory.loading")}</span>}
  </section>;
}
