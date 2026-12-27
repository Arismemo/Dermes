import { extractProviders, filterModelsForLens, findCatalogModel, keyOf, modelKeyOf,
  formatEffortLabel, effortsForModel, uniqueModels } from "../lib/computeLens";
import React, { useState, useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  AlertTriangle,
  Bot,
  Check,
  Pencil,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import { BotSummary, ModelOption, ProfilePublic, WorkspaceCatalog } from "../types";
import { botAccentHex } from "../lib/bots";

/** 分身代号的长度上限，与 Hermes 自己的规则一致 */
const MAX_ID_LENGTH = 64;

interface BotsSheetProps {
  profileId: string;
  open: boolean;
  onClose: () => void;
  /**
   * Esc 的分层在 App 的全局按键处理里。编辑表单还开着时，面板把"这一下我来处理"
   * 登记在这个 ref 上：先退回列表，不关整个面板。
   */
  escapeGuardRef: React.MutableRefObject<() => boolean>;
  bots: BotSummary[];
  activeBotId: string;
  /** 当前节点是不是本机直连的网关：只有这种节点能在这里建分身、改文件 */
  isLocalGateway: boolean;
  /** 网关有没有在按 /p/<分身>/ 路由各分身 */
  multiplexEnabled: boolean;
  models: ModelOption[];
  activeProfile?: ProfilePublic;
  onManageBotSkills?: (botId: string) => void;
  onSelectBot: (botId: string) => void;
  /** 一位分身被删掉了：它的永久主对话留在本地也没有去处 */
  onBotDeleted?: (botId: string) => void;
  onRefreshBots: () => Promise<void>;
  onNotify: (text: string) => void;
}

const inputClass =
  "w-full px-2.5 py-1.5 rounded-lg border border-black/[0.1] dark:border-white/[0.12] bg-white dark:bg-zinc-900 focus:outline-none";
const labelClass = "block text-[11px] text-zinc-500 mb-1";

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** 专家分身管理：花名册、新建分身、编辑 SOUL.md 与绑定模型、本机开启网关多路复用 */
export const BotsSheet: React.FC<BotsSheetProps> = ({
  profileId,
  open,
  onClose,
  escapeGuardRef,
  bots,
  activeBotId,
  isLocalGateway,
  multiplexEnabled,
  models, activeProfile,
  onManageBotSkills, onSelectBot,
  onBotDeleted,
  onRefreshBots,
  onNotify,
}) => {
  // 正在编辑的是哪一位：NEW 是新建，其余是已有分身的代号
  const [editingId, setEditingId] = useState<string | null>(null);
  const [idInput, setIdInput] = useState("");
  const [nameInput, setNameInput] = useState("");
  const [descInput, setDescInput] = useState("");
  const [modelInput, setModelInput] = useState("");
  const [provider, setProvider] = useState("");
  const [level, setLevel] = useState("");
  const [query, setQuery] = useState("");
  const [edited, setEdited] = useState(false);
  const [catalog, setCatalog] = useState<WorkspaceCatalog>();
  useEffect(() => {
    if (!open || !editingId || editingId === "default") return;
    let stale = false;
    setCatalog(undefined);
    // 新分身以节点为准。编辑时核对目标分身自己的目录，不能借用当前聊天的能力位。
    const botId = editingId === "NEW" ? "default" : editingId;
    invoke<WorkspaceCatalog>("fetch_workspace_catalog", { profileId, botId, includeSessions: false })
      .then(data => { if (!stale) setCatalog(data); })
      .catch(() => { if (!stale) setCatalog({ models: [], skills: [], remoteSessions: [] }); });
    return () => { stale = true; };
  }, [open, profileId, editingId]);
  const choices = uniqueModels(catalog?.models ?? (editingId === activeBotId ? models : []));
  const providers = extractProviders(choices);
  const filtered = filterModelsForLens(choices, query, provider || "all");
  const nodeId = activeProfile?.model === "hermes-agent" ? catalog?.runtimeModel : activeProfile?.model;
  const bound = modelInput ? findCatalogModel(choices, provider, modelInput)
    : findCatalogModel(choices, activeProfile?.provider || (nodeId === catalog?.runtimeModel ? catalog?.runtimeProvider : null), nodeId);
  const levels = effortsForModel(bound);
  const binding = {
    model: modelInput || null, provider: modelInput && provider || null,
    reasoningEffort: levels.includes(level) ? level : null,
  };
  const resetBinding = () => {
    setModelInput(""); setProvider(""); setLevel(""); setQuery(""); setEdited(true);
  };
  const [soulInput, setSoulInput] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 删除分身会连它的记忆一起删掉，不可撤销：第一下只是把它变成"确认"，再点一下才真删
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setEditingId(null);
      setError(null);
      setConfirmDeleteId(null);
    }
  }, [open]);

  // 编辑表单开着时，Esc 只退回列表
  useEffect(() => {
    escapeGuardRef.current = () => {
      if (!editingId) return false;
      setEditingId(null);
      setError(null);
      return true;
    };
  }, [escapeGuardRef, editingId]);

  if (!open) return null;

  // default 的显示名、简介和模型来自它自己的配置，这里只改它的 SOUL.md
  const editingDefault = editingId === "default";

  const leaveEditing = () => {
    setEditingId(null);
    setError(null);
  };

  const startCreate = () => {
    setEditingId("NEW");
    setIdInput("");
    setNameInput("");
    setDescInput("");
    resetBinding();
    setSoulInput("");
    setError(null);
  };

  const startEdit = async (bot: BotSummary) => {
    setError(null);
    // 先把现有的 SOUL.md 读出来再进编辑。读不出来就不进：
    // 不然编辑框是空的，一保存就把原来的 SOUL.md 换成模板了
    let soul = "";
    try {
      soul = await invoke<string>("get_bot_soul", { profileId, botId: bot.id });
    } catch (err) {
      setError(`读取 @${bot.id} 的 SOUL.md 失败：${errorText(err)}`);
      return;
    }
    setEditingId(bot.id);
    setIdInput(bot.id);
    setNameInput(bot.name);
    setDescInput(bot.description);
    setModelInput(bot.model || "");
    setProvider(bot.provider || "");
    setLevel(bot.reasoningEffort || "");
    setEdited(false);
    setQuery("");
    setSoulInput(soul);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      if (editingId === "NEW") {
        const created = await invoke<BotSummary>("create_bot", {
          profileId,
          input: {
            id: idInput.trim().toLowerCase(),
            name: nameInput.trim() || idInput.trim(),
            description: descInput.trim(),
            ...binding,
            soul: soulInput,
          },
        });
        await onRefreshBots();
        setEditingId(null);
        onNotify(`已创建专家分身 @${created.id}`);
        onSelectBot(created.id);
        onClose();
      } else if (editingId) {
        await invoke<BotSummary>("update_bot", {
          profileId,
          input: {
            id: editingId,
            name: nameInput.trim() || editingId,
            description: descInput.trim(),
            ...(edited && !editingDefault ? binding : {}),
            soul: soulInput,
          },
        });
        await onRefreshBots();
        setEditingId(null);
        onNotify(`已更新 @${editingId} 的配置与 SOUL.md`);
      }
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (botId: string) => {
    if (confirmDeleteId !== botId) {
      setConfirmDeleteId(botId);
      return;
    }
    setConfirmDeleteId(null);
    try {
      await invoke("delete_bot", { profileId, botId });
      onBotDeleted?.(botId);
      await onRefreshBots();
      onNotify(`已删除分身 @${botId}`);
    } catch (err) {
      setError(errorText(err));
    }
  };

  const handleEnableMultiplex = async () => {
    try {
      const changed = await invoke<boolean>("enable_multiplex_config", { profileId });
      await onRefreshBots();
      onNotify(
        changed
          ? "已写入 gateway.multiplex_profiles: true，重启一次 hermes gateway 生效"
          : "配置里已经是开启状态，请确认 hermes gateway 重启过"
      );
    } catch (err) {
      setError(errorText(err));
    }
  };

  const enterBot = (botId: string) => {
    onSelectBot(botId);
    onClose();
  };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 bg-black/25 dark:bg-black/50 backdrop-blur-[2px] flex items-start justify-center pt-[12vh] px-4 select-none"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg rounded-2xl bg-white/95 dark:bg-zinc-900/95 backdrop-blur-2xl shadow-2xl border border-black/[0.08] dark:border-white/[0.1] overflow-hidden"
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-black/[0.06] dark:border-white/[0.08]">
          <div className="flex items-center gap-2 text-sm font-medium text-zinc-800 dark:text-zinc-100">
            <Bot className="w-4 h-4 text-zinc-400" />
            <span>
              {editingId === "NEW"
                ? "新建专家分身"
                : editingId
                  ? `编辑分身 @${editingId}`
                  : "专家分身 (Hermes Bots)"}
            </span>
          </div>
          <div className="flex items-center gap-1">
            {!editingId && isLocalGateway && (
              <button
                type="button"
                onClick={startCreate}
                title="新建专家分身"
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900 hover:opacity-90"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>新建分身</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* 已经有多位分身、网关却没有在路由它们时才提示 */}
        {!editingId && isLocalGateway && bots.length >= 2 && !multiplexEnabled && (
          <div className="px-4 py-2.5 bg-amber-500/10 border-b border-amber-500/20 flex items-center justify-between gap-3 text-xs text-amber-700 dark:text-amber-300">
            <div className="flex items-start gap-1.5 min-w-0">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <div>网关还没有路由各分身（/p/&lt;分身&gt;/ 不通）</div>
                <div className="text-[11px] opacity-80 mt-0.5">
                  新版 Hermes 会自动接管，稍等或刷新；一直不通就写入配置后重启 hermes gateway
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void handleEnableMultiplex()}
              className="px-2.5 py-1 rounded-md bg-amber-500 text-white font-medium shrink-0 hover:bg-amber-600"
            >
              写入配置
            </button>
          </div>
        )}

        {error && (
          <div className="px-4 py-2 text-xs text-rose-500 bg-rose-500/10 selectable-text">
            {error}
          </div>
        )}

        {editingId ? (
          <form onSubmit={handleSave} className="p-4 space-y-3 text-xs">
            {!editingDefault && (
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className={labelClass}>
                    代号 (@handle，小写字母、数字、- 、_)
                  </label>
                  <input
                    type="text"
                    required
                    disabled={editingId !== "NEW"}
                    maxLength={MAX_ID_LENGTH}
                    value={idInput}
                    onChange={(e) => setIdInput(e.target.value)}
                    placeholder="如 coder、researcher"
                    className={`${inputClass} font-mono disabled:opacity-50`}
                  />
                </div>
                <div>
                  <label className={labelClass}>显示名称</label>
                  <input
                    type="text"
                    value={nameInput}
                    onChange={(e) => setNameInput(e.target.value)}
                    placeholder="如 Rust 架构师"
                    className={inputClass}
                  />
                </div>
              </div>
            )}

            {!editingDefault && (
              <div className="space-y-2">
                <div>
                  <label className={labelClass}>一句话职责简介</label>
                  <input
                    type="text"
                    value={descInput}
                    onChange={(e) => setDescInput(e.target.value)}
                    placeholder="负责并发安全审计与性能优化"
                    className={inputClass}
                  />
                </div>
                <div className="flex gap-2 items-end">
                  {providers.length >= 2 && <label className="w-[28%]">
                    <span className={labelClass}>渠道</span>
                    <select aria-label="渠道" value={provider} className={inputClass} onChange={e => {
                      setProvider(e.target.value); setModelInput(""); setLevel(""); setQuery(""); setEdited(true);
                    }}>
                      <option value="">自动</option>
                      {providers.map(name => <option key={name}>{name}</option>)}
                    </select>
                  </label>}
                  <label className="flex-1 min-w-0">
                    <span className={labelClass}>绑定模型</span>
                    <select aria-label="绑定模型" value={modelInput ? modelKeyOf(provider, modelInput) : ""}
                      className={inputClass} onChange={e => {
                        const model = choices.find(m => keyOf(m) === e.target.value);
                        if (!model) { resetBinding(); return; }
                        setProvider(model.provider ?? ""); setModelInput(model.id); setLevel(""); setEdited(true);
                      }}>
                      <option value="">沿用节点默认</option>
                      {modelInput && !filtered.some(m => keyOf(m) === modelKeyOf(provider, modelInput)) &&
                        <option value={modelKeyOf(provider, modelInput)}>{modelInput}</option>}
                      {filtered.map(m => <option key={keyOf(m)} value={keyOf(m)}>
                        {m.provider && !provider ? m.provider + " / " : ""}{m.label}{m.id !== m.label ? " · " + m.id : ""}
                      </option>)}
                    </select>
                  </label>
                  {levels.length > 0 && <label className="w-[24%]">
                    <span className={labelClass}>默认思考强度</span>
                    <select aria-label="默认思考强度" className={inputClass} value={level}
                      onChange={e => { setLevel(e.target.value); setEdited(true); }}>
                      <option value="">默认</option>
                      {levels.map(v => <option key={v} value={v}>{formatEffortLabel(v)}</option>)}
                    </select>
                  </label>}
                </div>
                <div className="flex gap-2">
                  {choices.length > 60 && <input className={inputClass} value={query}
                    onChange={e => setQuery(e.target.value)} placeholder="筛选模型"/>}
                  <button type="button" className="shrink-0 text-xs text-zinc-500 hover:underline"
                    onClick={resetBinding}>恢复沿用节点默认</button>
                </div>
              </div>
            )}

            <div>
              <label className={labelClass}>
                {editingDefault
                  ? "人格与常驻指令 (SOUL.md)"
                  : "人格与常驻指令 (SOUL.md，留空自动生成模板)"}
              </label>
              <textarea
                rows={7}
                value={soulInput}
                onChange={(e) => setSoulInput(e.target.value)}
                placeholder="定义这位专家的行事准则、代码风格要求与输出偏好..."
                className="w-full p-2.5 rounded-xl border border-black/[0.1] dark:border-white/[0.12] bg-white dark:bg-zinc-900 font-mono text-[11.5px] leading-relaxed resize-y focus:outline-none selectable-text"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={leaveEditing}
                className="px-3 py-1.5 rounded-lg text-zinc-500 hover:bg-black/[0.05] dark:hover:bg-white/[0.07]"
              >
                返回
              </button>
              <button
                type="submit"
                disabled={saving}
                title={
                  editingId === "NEW"
                    ? "优先使用 Hermes CLI 创建，API 授权请在 config.toml 中配置"
                    : undefined
                }
                className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-lg bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900 font-medium disabled:opacity-40"
              >
                <Check className="w-3.5 h-3.5" />
                <span>
                  {saving
                    ? editingId === "NEW"
                      ? "正在创建（要拷贝技能，请稍等）..."
                      : "保存中..."
                    : editingId === "NEW"
                      ? "创建分身"
                      : "保存分身"}
                </span>
              </button>
            </div>
          </form>
        ) : (
          <div className="max-h-80 overflow-y-auto p-2 space-y-1">
            {bots.map((bot) => {
              const active = bot.id === activeBotId;
              const confirming = confirmDeleteId === bot.id;
              return (
                <div
                  key={bot.id}
                  className="flex items-center justify-between gap-3 pl-1 pr-2 py-1 rounded-xl text-xs transition-colors hover:bg-black/[0.03] dark:hover:bg-white/[0.04]"
                >
                  {/* 点名字这一块就是进它的永久 Bot Chat */}
                  <button
                    type="button"
                    onClick={() => enterBot(bot.id)}
                    title={`${bot.name} (@${bot.id}) · 进入永久 Bot Chat`}
                    className={`flex items-center gap-2.5 min-w-0 flex-1 text-left px-2 py-1.5 rounded-lg ${
                      active
                        ? "bg-black/[0.05] dark:bg-white/[0.08]"
                        : "hover:bg-black/[0.03] dark:hover:bg-white/[0.04]"
                    }`}
                  >
                    <span
                      className="relative w-2.5 h-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: botAccentHex(bot.id) }}
                    >
                      {bot.busy && (
                        <span
                          className="absolute inset-0 rounded-full animate-ping opacity-60"
                          style={{ backgroundColor: botAccentHex(bot.id) }}
                        />
                      )}
                    </span>
                    <span className="min-w-0">
                      <span className="flex items-center gap-1.5">
                        <span className="font-medium text-zinc-900 dark:text-zinc-100 truncate">
                          {bot.name}
                        </span>
                        <span className="font-mono text-[11px] text-zinc-400">
                          @{bot.id}
                        </span>
                        {bot.model && (
                          <span className="font-mono text-[10px] px-1.5 rounded bg-black/[0.04] dark:bg-white/[0.07] text-zinc-500 truncate max-w-[130px]">
                            {[bot.provider, bot.model].filter(Boolean).join(" / ")}{bot.reasoningEffort && " · " + formatEffortLabel(bot.reasoningEffort)}
                          </span>
                        )}
                      </span>
                      {bot.description && (
                        <span className="block text-[11px] text-zinc-400 truncate mt-0.5">
                          {bot.description}
                        </span>
                      )}
                    </span>
                  </button>

                  <div className="flex items-center gap-1 shrink-0">
                    {onManageBotSkills && <button type="button" onClick={() => onManageBotSkills(bot.id)}
                      title={`管理 @${bot.id} 的技能`} className="text-[11px] text-zinc-500 hover:underline">管理技能</button>}
                    {isLocalGateway && (
                      <button
                        type="button"
                        onClick={() => void startEdit(bot)}
                        title="编辑 SOUL.md 与模型"
                        className="p-1.5 rounded-md text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {isLocalGateway && !bot.isDefault && (
                      <button
                        type="button"
                        onClick={() => void handleDelete(bot.id)}
                        title={
                          confirming
                            ? "再点一次永久删除这位分身（连同它的记忆）"
                            : "删除分身"
                        }
                        className={`p-1.5 rounded-md transition-colors ${
                          confirming
                            ? "text-rose-600 bg-rose-500/10"
                            : "text-zinc-400 hover:text-rose-500 hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
                        }`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
