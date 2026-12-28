import { useState, type FormEvent } from "react";
import type { ProfilePublic } from "../../types";
import { useI18n } from "../../lib/i18n";
import { field, icon, note, primary } from "./styles";

/** 节点行里的状态徽标 */
export function NodeBadges(_: { profile: ProfilePublic }) {
  return null;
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
    }, id);
  }
  return <form onSubmit={save} autoComplete="off" className="space-y-3">
    <div className="grid grid-cols-2 gap-3">
      <label>{t("settings.nodes.name")}<input name="name" className={field} required defaultValue={profile?.name}/></label>
      <label>{t("settings.nodes.id")}<input name="id" className={field} required pattern="[a-zA-Z0-9_\-]{1,48}"
        disabled={!!profile} defaultValue={profile?.id} placeholder="remote-dev"/></label>
    </div>
    <div className="grid grid-cols-3 gap-3">
      <label className="col-span-2">{t("settings.nodes.baseUrl")}<input name="baseUrl" className={field}
        type="url" required defaultValue={profile?.baseUrl ?? "http://127.0.0.1:8642"}/></label>
      <label>{t("settings.nodes.transport")}<select name="transport" className={field} defaultValue={profile?.transportMode ?? "auto"}>
        {["auto","gateway","api","runs","responses"].map(mode => <option key={mode}>{mode}</option>)}
      </select></label>
    </div>
    <div>
      {profile?.hasApiKey && <label className="float-right flex gap-1"><input type="checkbox"
        checked={clearKey} onChange={e => setClearKey(e.target.checked)}/>{t("settings.nodes.clearKey")}</label>}
      <label>{t("settings.nodes.apiKey")}<input name="apiKey" type="password" autoComplete="new-password" className={field}
        key={String(clearKey)} disabled={clearKey} placeholder={t(profile?.hasApiKey ? "settings.nodes.apiKeyKeep" : "settings.nodes.apiKeyEmpty")}/></label>
    </div>
    <div>
      {profile?.hasSshTunnel && <label className="float-right flex gap-1"><input type="checkbox"
        checked={clearSsh} onChange={e => setClearSsh(e.target.checked)}/>{t("settings.nodes.clearSsh")}</label>}
      <label>{t("settings.nodes.ssh")}<input name="sshTunnel" type="password" autoComplete="new-password" className={field}
        key={String(clearSsh)} disabled={clearSsh} placeholder={profile?.hasSshTunnel ? t("settings.nodes.sshKeep") : "ssh -N -L 18642:127.0.0.1:8642 user@remote-host"}/></label>
    </div>
    <p className={note}>{t("settings.nodes.credentials")}</p>
    <div className="flex justify-end gap-2">
      <button type="button" disabled={busy} className={icon} onClick={cancel}>{t("settings.nodes.cancel")}</button>
      <button type="submit" disabled={busy} className={primary}>{t("settings.nodes.save")}</button>
    </div>
  </form>;
}
