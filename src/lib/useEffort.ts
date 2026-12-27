import { scopeKey } from "./sessionHistory";

// 旧版按会话单独保存档位。新草稿优先，旧记录在修改或首发迁移后失效。
export function legacyEffort(profileId: string, botId: string, id: string) {
  const key = "dermes_effort_v1:" + scopeKey(profileId, botId, id);
  try {
    const saved = JSON.parse(localStorage.getItem(key) || "null");
    if (typeof saved?.level === "string" && typeof saved.model === "string" && typeof saved.provider === "string") {
      return { reasoningEffort: saved.level as string, effortSource: { model: saved.model, provider: saved.provider } };
    }
  } catch { /* 损坏的旧配置不生效 */ }
  return {};
}

export function forgetLegacyEffort(profileId: string, botId: string, id: string) {
  try { localStorage.removeItem("dermes_effort_v1:" + scopeKey(profileId, botId, id)); }
  catch { /* 仍可在内存里切换档位 */ }
}
