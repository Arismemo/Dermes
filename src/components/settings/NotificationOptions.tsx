import type { UiPreferences } from "../../lib/preferences";

/** "对话与交互"里的后台通知开关。M19 实现 */
export function NotificationOptions(_: {
  preferences: UiPreferences;
  onUpdate: (patch: Partial<UiPreferences>) => void;
}) {
  return null;
}
