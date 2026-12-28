import { useI18n } from "../../lib/i18n";
import type { UiPreferences } from "../../lib/preferences";
import { note, segment } from "./styles";

/** "对话与交互"里的后台通知开关 */
export function NotificationOptions({ preferences, onUpdate }: {
  preferences: UiPreferences;
  onUpdate: (patch: Partial<UiPreferences>) => void;
}) {
  const { t } = useI18n();
  return <fieldset><legend className="font-medium mb-2">{t("settings.notifications.label")}</legend>
    <div className="flex gap-2">{(["off","approvals","all"] as const).map(notifications =>
      <button key={notifications} data-notifications-option={notifications} className={segment}
        aria-pressed={preferences.notifications === notifications}
        onClick={() => onUpdate({notifications})}>{t(`settings.notifications.${notifications}`)}</button>)}</div>
    <p className={note + " mt-1.5"}>{t("settings.notifications.desc")}</p>
  </fieldset>;
}
