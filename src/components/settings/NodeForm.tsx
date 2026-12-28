import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState, type FormEvent } from "react";
import type { ProfilePublic } from "../../types";
import { useI18n } from "../../lib/i18n";
import { field, icon, note, primary, segment } from "./styles";

/** 节点行里的状态徽标 */
export function NodeBadges({ profile }: { profile: ProfilePublic }) {
  const { t } = useI18n();
  if (!profile.keychain) return null;
  const { status } = profile.keychain;
  const problem = status === "denied" || status === "missing";
  return <span data-keychain-badge={status}
    className={"shrink-0 text-[10px] " + (problem ? "text-amber-600 dark:text-amber-400" : "text-zinc-500 dark:text-zinc-400")}>
    {t(problem ? `keychain.badge.${status}` : "keychain.badge")}
  </span>;
}

export function NodeForm({ profile, busy, submit, cancel }: {
  profile: ProfilePublic | null;
  busy: boolean;
  submit: (input: Record<string, unknown>, id: string) => void;
  cancel: () => void;
}) {
  const { t } = useI18n();
  const [clearKey, setClearKey] = useState(false);
  const [clearSsh, setClearSsh] = useState(false);
  const [hosts, setHosts] = useState<string[]>([]);
  const [ssh, setSsh] = useState("");
  const [url, setUrl] = useState(profile?.baseUrl ?? "http://127.0.0.1:8642");
  const [mode, setMode] = useState<string>(profile?.transportMode ?? "auto");
  useEffect(() => {
    let live = true;
    invoke<string[]>("list_ssh_config_hosts").then(names => {
      if (live && Array.isArray(names)) setHosts(names);
    }, () => {});
    return () => { live = false; };
  }, []);
  const saved = profile?.keychain;
  const savedStore = saved ? "keychain" : "file";
  const [store, setStore] = useState<"file" | "keychain">(savedStore);
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    const text = (key: string) => String(data.get(key) ?? "").trim();
    const id = profile?.id ?? text("id");
    submit({
      isNew: !profile, id, name: text("name"), baseUrl: text("baseUrl"),
      expectedBaseUrl: profile?.baseUrl, expectedSshTarget: profile?.workspaceSshTarget,
      transport: text("transport") === "auto" ? null : text("transport"),
      apiKey: text("apiKey") || null, clearApiKey: clearKey,
      sshTunnel: text("sshTunnel") || null, clearSshTunnel: clearSsh,
      // 没动过就不传，免得把别处刚改的存放位置又改回来
      credentialStore: store === savedStore ? null : store,
    }, id);
  }
  return <form onSubmit={save} autoComplete="off" className="space-y-3">
    <div className="grid grid-cols-2 gap-3">
      <label>{t("settings.nodes.name")}<input name="name" className={field} required defaultValue={profile?.name}/></label>
      <label>{t("settings.nodes.id")}<input name="id" className={field} required pattern="[a-zA-Z0-9_\-]{1,48}"
        disabled={!!profile} defaultValue={profile?.id} placeholder="remote-dev"/></label>
    </div>
    <div className="grid gap-3">
      <label>{t("settings.nodes.baseUrl")}<input name="baseUrl" className={field}
        type="url" required value={url} onChange={e => setUrl(e.target.value)}/></label>
      <label>{t("settings.nodes.transport")}<select name="transport" className={field} value={mode} onChange={e => setMode(e.target.value)}>
        {(["auto", "gateway", "api"] as const).map(key => <option value={key} key={key}>{t(`node.${key}`)} ({key})</option>)}
        <optgroup label={t("node.advanced")}>
          <option value="runs">{t("node.runs")}</option>
          <option value="responses">{t("node.responses")}</option>
        </optgroup>
      </select></label>
    </div>
    <div>
      {profile?.hasApiKey && <label className="float-right flex gap-1"><input type="checkbox"
        checked={clearKey} onChange={e => setClearKey(e.target.checked)}/>{t("settings.nodes.clearKey")}</label>}
      <label>{t("settings.nodes.apiKey")}<input name="apiKey" type="password" autoComplete="new-password" className={field}
        key={String(clearKey)} disabled={clearKey} placeholder={t(profile?.hasApiKey ? "settings.nodes.apiKeyKeep" : "settings.nodes.apiKeyEmpty")}/></label>
    </div>
    <div>
      {hosts.length > 0 && <div className="flex items-center gap-1 flex-wrap max-h-24 overflow-y-auto mb-2">
        <span className={note}>{t("node.hosts")}</span>
        {hosts.map(host => <button type="button" key={host} data-ssh-alias={host} disabled={busy}
          className="px-2 py-1 rounded-md bg-zinc-500/10 hover:bg-zinc-500/20 font-mono break-all"
          aria-pressed={ssh === "ssh " + host} onClick={() => {
            setClearSsh(false);
            setSsh("ssh " + host);
            setMode("gateway");
            setUrl("http://127.0.0.1:8642");
          }}>{host}</button>)}
      </div>}
      {profile?.hasSshTunnel && <label className="float-right flex gap-1"><input type="checkbox"
        checked={clearSsh} onChange={e => { setSsh(""); setClearSsh(e.target.checked); }}/>{t("settings.nodes.clearSsh")}</label>}
      <label>{t("settings.nodes.ssh")}<input name="sshTunnel" type="password" autoComplete="new-password" className={field}
        value={ssh} onChange={e => setSsh(e.target.value)} disabled={clearSsh} placeholder={profile?.hasSshTunnel ? t("settings.nodes.sshKeep") : "ssh -N -L 18642:127.0.0.1:8642 user@remote-host"}/></label>
    </div>
    <p className={note}>{t("settings.nodes.credentials")}</p>
    <fieldset disabled={busy} className="space-y-1.5">
      <legend className="mb-1">{t("keychain.label")}</legend>
      <div className="flex gap-2">{(["file","keychain"] as const).map(option =>
        <button key={option} type="button" data-credential-option={option} className={segment}
          aria-pressed={store === option} onClick={() => setStore(option)}>{t(`keychain.${option}`)}</button>)}</div>
      <p className={note}>{t(store === "file" ? "keychain.fileNote" : "keychain.keychainNote")}</p>
      {profile && store !== savedStore && <p className={note}>{t(store === "keychain" ? "keychain.moveIn" : "keychain.moveOut")}</p>}
      {saved && store === "keychain" && <div className="space-y-1.5 text-[11px] leading-relaxed text-amber-600 dark:text-amber-400">
        {saved.status === "denied" && <p role="status">{t("keychain.denied")}{" "}
          <button type="submit" className="underline font-medium">{t("keychain.retry")}</button></p>}
        {saved.status === "missing" && !profile.hasApiKey && <p role="status">{t("keychain.missing")}</p>}
        {saved.missingBots.length > 0 && <p role="status">{t("keychain.missingBots", { bots: saved.missingBots.join(", ") })}</p>}
        {saved.plaintextInFile && <p role="status">{t("keychain.plaintext")}</p>}
      </div>}
    </fieldset>
    <div className="flex justify-end gap-2">
      <button type="button" disabled={busy} className={icon} onClick={cancel}>{t("settings.nodes.cancel")}</button>
      <button type="submit" disabled={busy} className={primary}>{t("settings.nodes.save")}</button>
    </div>
  </form>;
}
