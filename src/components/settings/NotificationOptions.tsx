import { useI18n } from "../../lib/i18n";
import type { UiPreferences } from "../../lib/preferences";
import { SettingsRow } from "./Primitives";
import { segmentedBtn, segmentedGroup } from "./styles";

/** "对话与通知"里的后台通知开关 */
export function NotificationOptions({ preferences, onUpdate }: {
  preferences: UiPreferences;
  onUpdate: (patch: Partial<UiPreferences>) => void;
}) {
  const { t } = useI18n();
  return (
    <SettingsRow
      label={t("settings.notifications.label")}
      description={t("settings.notifications.desc")}
      control={
        <div role="group" aria-label={t("settings.notifications.label")} className={segmentedGroup}>
          {(["all", "approvals", "off"] as const).map(notifications => (
            <button
              key={notifications}
              type="button"
              data-notifications-option={notifications}
              className={segmentedBtn}
              aria-pressed={preferences.notifications === notifications}
              onClick={() => onUpdate({ notifications })}
            >
              {t(`settings.notifications.${notifications}`)}
            </button>
          ))}
        </div>
      }
    />
  );
}
