Dermes 12：渠道·模型·思考强度（算力透镜 Compute Lens）详细设计与实施文档（GPT-6.3 Astra 专版）
文档定位与配套关系：


1. 本文档是《Dermes 09：设计方案》、《Dermes 10：任务规划》与《Dermes 11：详细实施文档》的算力交互专项增补规范，专门定义 渠道（Provider）· 模型（Model）· 思考强度（Reasoning Effort） 三位一体的极简交互与全链路实现。
2. 实施嵌入点：在《Dermes 10》的 Milestone 1 & Milestone 3（前端状态机、<Composer> 槽位与 API 参数透传）以及 Milestone 6（NativeGatewayTransport 的 model.options 与 prompt.submit 对接）中一并合入落地。
0. 算力交互专属六条防越界铁律（Guardrails C1 ～ C6）
gpt-6.3-astra 在实施本模块时，除遵守《Dermes 09》的 10 条总铁律外，必须严格执行以下 6 条专项禁令：


1. 铁律 C1（L0 默认零像素静默令）：当当前会话或新建草稿未偏离"专家分身 / 节点默认算力"时，输入框上下严禁渲染任何模型选择器、渠道下拉框或思考强度图标；首屏必须保持 100% 纯净的 发消息给 Hermes...。
2. 铁律 C2（浮层容器单一复用令）：⌘M 算力透镜必须作为现有 CommandPalette.tsx 的子模式（mode: "root" | "cwd" | "compute"）复用同一套毛玻璃模态壳体，严禁另起炉灶新建独立的第二套全局弹窗体系。
|---|C3（推理能力诚实宣告令）**：仅当模型的 supportsReasoning === true（服务端明确宣告支持，或命中用户在 config.toml 显式配置的 reasoning_models 白名单）时，才在界面渲染思考强度档位并向后端发送 reasoning.effort。能力未知（普通 /v1/models 无元数据）或明确不支持时，行尾直接留白，严禁渲染灰色的禁用档位按钮，也严禁向后端盲发 reasoning 参数。
3. 铁律 C4（跨渠道同名按需消歧令）：内存中一律以 ${provider ?? ""}::${modelId} 作为模型复合唯一键（禁止仅按 modelId 去重误杀同名异渠道模型）；但在 L2 微胶囊展示时，仅当同一 modelId 在当前节点目录中跨越 ≥ 2 个渠道同时存在时，才自动显示 provider / label，否则只显示干净的 label。
4. 铁律 C5（解除 60 模型硬截断令）：必须解除 src-tauri/src/management.rs 原有的 MAX_MODEL_OPTIONS = 60 硬截断（放宽至 2000），避免 OpenRouter / Nous Portal 等 300+ 模型目录在后端被静默腰斩；前端在过滤匹配全量内存数组后，仅将前 60 条挂载进 DOM 列表以保证 60fps 滚动。
5. 铁律 C6（分身算力绑定可逆令）：在 BotsSheet 与 bots.rs 中，用户将专家分身的绑定模型清空改回"沿用默认"时，必须真正从该分身的 config.yaml / profile.yaml 中移除对应的覆盖键值（修复 v0.4.0 中 clean_model == None 时跳过写盘导致旧模型永久锁死的缺陷）。
第一部分：详细设计方案（四层继承模型 + 三级渐进披露）
1.1 四层算力继承与自动清洗链（4-Layer Compute Inheritance）
为了用"专家分身预绑定"消灭日常 80% 的手动切模型动作，算力决议严格遵循以下四层优先级（由高到低）：t
Layer 1: 当前会话 / 当前草稿槽临时覆盖 (Thread / Draft Slot Override)  ──► 触发 L2 合一微胶囊显影
│ (未设置时回退)
▼
Layer 2: 当前专家分身默认绑定 (Bot Default in profile.yaml / config.yaml) ──► 保持 L0 零胶囊静默
│ (未设置或处于 default 分身且未绑时回退)
▼
Layer 3: 当前机器连接节点默认配置 (ProfileConfig in ~/.config/dermes/config.toml) ──► 保持 L0 零胶囊静默
│ (未设置时回退)
▼
Layer 4: Hermes 服务端运行时默认模型 (Server Runtime Default)



**跨层合并与推理档位自动清洗规则表**：


| 会话临时模型 (`L1.model`) | 会话临时强度 (`L1.effort`) | 分身/节点继承基准 (`L2/L3`) | 最终发往后端的有效算力 | 输入框底部 L2 微胶囊表现 |
| --- | --- | --- | --- | --- |
| 未设置 (`null`) | 未设置 (`null`) | `openai / gpt-6.3-astra · high` | `openai` + `gpt-6.3-astra` + `high` | **完全隐藏（0 像素，L0 态）** |
| 未设置 (`null`) | 设为 `low` | `openai / gpt-6.3-astra · high`（支持推理） | `openai` + `gpt-6.3-astra` + `low` | `[ 🧠 思考：低 × ]` |
| 设为 `zhipu / glm-5.4`（不支持推理） | 未设置（或残留旧值） | `openai / gpt-6.3-astra · high` | `zhipu` + `glm-5.4` + **`effort = null`（自动清洗剥离！）** | `[ ⚡ glm-5.4 × ]` |
| 设为 `openrouter / claude-4.5`（存在同名 `anthropic` 渠道，支持推理） | 设为 `high` | 任意基准 | `openrouter` + `claude-4.5` + `high` | `[ ⚡ openrouter / claude-4.5 · 高 × ]` |


### 1.2 三级渐进式披露交互规格（L0 → L1 → L2）


#### (1) L0 静默期与多维零负担唤出入口
* **键盘直达**：全局快捷键 **`⌘M`**（直接打开/关闭 `CommandPalette` 的 `compute` 算力透镜模式）。
* **输入框斜杠捷径**（在 `Composer.tsx` 回车即刻生效，不污染聊天记录）：
  * `/m` 或 `/model`：打开 `⌘M` 算力透镜；
  * `/m <词>` 或 `/model <词>`（如 `/m astra`、`/m openrouter/`）：打开 `⌘M` 算力透镜并自动填入过滤词；
  * `/e <档位>` 或 `/effort <档位>`（支持 `low | l`、`medium | m`、`high | h`、`minimal | min`、`xhigh | xh`、`default | off | reset`）：**无需弹窗**，直接在当前会话/草稿槽切换思考强度并弹出一句轻提示（若当前有效模型未宣告支持推理，则诚实提示"当前模型不支持调节思考强度"并拒绝写入无效参数）；
  * `/e` 或 `/effort`（无参数）：打开 `⌘M` 算力透镜并直接高亮定位到当前生效模型行。
* **`⌘K` 命令面板智能协同**：
  * `⌘K` 搜索框**为空**时：不再向根列表平铺倾倒 25 个模型，仅保留**单条高优聚合入口** `切换渠道、模型与思考强度...`（右侧提示 `⌘M`），让 `⌘K` 根菜单重归清爽；
  * `⌘K` 搜索框**非空**时（用户习惯按 `⌘K` 直接搜模型名或"思考"）：自动在结果末尾穿透检索全量 `models`（最多展示前 8 条匹配模型，回车直接选中）。


#### (2) L1 唤出态：`⌘M` 三合一算力透镜（一步锁定 渠道 + 模型 + 强度）


```text
╭────────────────────────────────────────────────────────────────────╮
│ ⚡ 搜索模型或渠道（如 astra、sonnet、openrouter/）...         ⌘M   │
├────────────────────────────────────────────────────────────────────┤
│ [全部]  [openai]  [anthropic]  [openrouter]  [zhipu]      ⇥ Tab切  │ ◄─ 仅渠道数 ≥ 2 时渲染！
├────────────────────────────────────────────────────────────────────┤
│ ↺ 恢复默认继承（跟随 @architect · gpt-6.3-astra · 高）             │ ◄─ 仅当前有覆盖时渲染！
│                                                                    │
│ 最近常用                                                           │
│ ● gpt-6.3-astra          openai       [默认 | 低 | 中 | ●高]       │ ◄─ 高亮且支持推理：内联档位
│   glm-5.4                zhipu                                     │ ◄─ 不支持推理：右侧干净留白
│                                                                    │
│ 全部模型 (共 184 个)                                               │
│   claude-sonnet-4-5      anthropic                                 │
│   claude-sonnet-4-5      openrouter                                │ ◄─ 同名模型保留双渠道条目
├────────────────────────────────────────────────────────────────────┤
│ ↑↓ 选模型 · Tab 切渠道 · ←→(或⌥←→) 调思考强度 · ↵ 一次确认         │
╰────────────────────────────────────────────────────────────────────╯

L1 面板无冲突键盘与鼠标交互细则：


   1. 顶部渠道胶囊栏（Progressive Provider Strip）：
   * 从当前节点 models 提取去重后的 providers 列表；若 providers.length < 2，整栏隐藏（0 高度）。
   * 按 Tab / Shift+Tab 循环切换激活渠道（全部 -> provider1 -> provider2 ...）；鼠标点击胶囊直接筛选；搜索框输入 provider/keyword（含 /）时自动按斜杠前渠道 + 斜杠后模型关键词双重过滤。
   2. 最近常用置顶（MRU Top 4）：
   * 本地 localStorage（键 dermes_compute_mru_v1）记录最近手动选过的 8 个 { provider, id, label, lastEffort }，当搜索词为空且渠道选"全部"时，自动与当前节点可用目录求交集并置顶展示前 4 项。
   3. 行内思考强度分段器与无冲突左右键：
   * 焦点切换至某模型行时，该行的临时强度 stagedEffort 按以下顺序初始化：① 若该行即当前会话已生效模型，取当前生效强度；② 否则读取本地单模型强度记忆表 dermes_compute_prefs_v1[modelKey]；③ 否则为 null（默认）。
   * 防抢夺光标设计：
   * 当搜索框为空（query === ""）时，按 ← / → 直接在当前高亮推理模型的 [默认, ...reasoningEfforts] 之间左右拨动 stagedEffort；
   * 当搜索框非空（query.length > 0）时，裸按 ← / → 保持原生文本框光标移动以方便改字，按 ⌥← / ⌥→（Alt + ArrowLeft/Right）或 ⌃← / ⌃→ 随时拨动 stagedEffort！
   * 鼠标一键联选：鼠标悬停或停留在任意支持推理的模型行上时，直接点击右侧分段器上的某个档位（如 [高]），单次点击同时完成"选中该渠道模型 + 设定该思考强度 + 关闭面板"！点击行左侧模型名则以当前 stagedEffort 确认选中。
(3) L2 覆盖态：输入框底栏「三段式合一微胶囊」（ComputeCapsule）
仅当当前会话/草稿槽存在 modelOverride !== null || reasoningEffort !== null 时渲染在 <Composer> 底部（与工作目录胶囊同行）：


   * 左段（模型区）：点击直接打开 ⌘M 算力透镜；
   * 中段（强度快切区，仅当当前生效模型 supportsReasoning === true 时出现）：显示 · 高（若仅换了推理模型但强度未设，显示极淡的 · 默认），鼠标左键每点一下直接在 [默认 -> 低 -> 中 -> 高 -> 默认] 之间原位循环切档，无需打开任何弹窗；
   * 右段（清除按钮 ×）：一键清空本会话的 modelOverride 与 reasoningEffort，瞬间退回 L0 静默继承态。
第二部分：详细实施规范与核心生产代码
2.1 新建前端算力透镜纯逻辑库：src/lib/computeLens.ts（完整可编译源码）
import type {
  BotSummary,
  ModelOption,
  ProfilePublic,
  StructuredModelOverride,
} from "../types.ts";


export const COMPUTE_MRU_STORAGE_KEY = "dermes_compute_mru_v1";
export const COMPUTE_PREFS_STORAGE_KEY = "dermes_compute_prefs_v1";
export const MAX_RENDERED_MODELS = 60;
const MAX_MRU_ITEMS = 8;


const EFFORT_LABELS: Record<string, string> = {
  minimal: "极简",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "极高",
};


const EFFORT_ALIASES: Record<string, string | null> = {
  default: null,
  off: null,
  none: null,
  reset: null,
  auto: null,
  min: "minimal",
  minimal: "minimal",
  l: "low",
  low: "low",
  m: "medium",
  med: "medium",
  medium: "medium",
  h: "high",
  high: "high",
  xh: "xhigh",
  xhigh: "xhigh",
};


export interface ComputeMruEntry {
  provider: string | null;
  id: string;
  label: string;
  lastEffort: string | null;
  usedAt: number;
}


export interface EffectiveCompute {
  modelId: string;
  provider: string | null;
  label: string;
  reasoningEffort: string | null;
  supportsReasoning: boolean;
  availableEfforts: string[];
  /** 是否存在会话/草稿级临时覆盖（决定 L2 微胶囊是否显影） */
  hasSessionOverride: boolean;
  hasModelOverride: boolean;
  hasEffortOverride: boolean;
  /** 恢复默认时展示的继承来源描述，如 "@architect · gpt-6.3-astra" */
  inheritedSummary: string;
  /** 当前模型 ID 是否在多个渠道下同名共存（决定胶囊是否冠以 provider/ 前缀） */
  isAmbiguousAcrossProviders: boolean;
}


/** 模型在多渠道目录中的复合唯一键 */
export function modelKeyOf(
  provider: string | null | undefined,
  id: string
): string {
  return `${(provider || "").trim().toLowerCase()}::${id.trim()}`;
}


export function formatEffortLabel(effort: string | null | undefined): string {
  if (!effort) return "默认";
  const key = effort.trim().toLowerCase();
  return EFFORT_LABELS[key] ?? effort;
}


/** 解析 /e <arg> 或 /effort <arg> 中的档位别名；无法识别时返回 undefined */
export function parseEffortAlias(
  raw: string
): { valid: true; effort: string | null } | { valid: false } {
  const key = raw.trim().toLowerCase();
  if (!key) return { valid: false };
  if (Object.prototype.hasOwnProperty.call(EFFORT_ALIASES, key)) {
    return { valid: true, effort: EFFORT_ALIASES[key] };
  }
  return { valid: false };
}


/** 找出在当前目录中跨越 >= 2 个不同 provider 出现的同名 model.id 集合 */
export function ambiguousModelIdsOf(models: ModelOption[]): Set<string> {
  const providersById = new Map<string, Set<string>>();
  for (const m of models) {
    const p = (m.provider || "").trim().toLowerCase();
    const set = providersById.get(m.id) ?? new Set<string>();
    set.add(p);
    providersById.set(m.id, set);
  }
  const ambiguous = new Set<string>();
  for (const [id, set] of providersById.entries()) {
    if (set.size >= 2) ambiguous.add(id);
  }
  return ambiguous;
}


/** 提取当前节点去重后的渠道列表（仅当长度 >= 2 时 UI 才展示渠道过滤条） */
export function extractProviders(models: ModelOption[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of models) {
    const p = (m.provider || "").trim();
    if (p && !seen.has(p.toLowerCase())) {
      seen.add(p.toLowerCase());
      out.push(p);
    }
  }
  return out;
}


export function findCatalogModel(
  models: ModelOption[],
  provider: string | null | undefined,
  id: string | null | undefined
): ModelOption | undefined {
  if (!id) return undefined;
  const cleanId = id.trim();
  const cleanProvider = (provider || "").trim().toLowerCase();
  if (cleanProvider) {
    const exact = models.find(
      (m) =>
        m.id === cleanId &&
        (m.provider || "").trim().toLowerCase() === cleanProvider
    );
    if (exact) return exact;
  }
  return models.find((m) => m.id === cleanId);
}


export function effortsForModel(model?: ModelOption): string[] {
  if (!model?.supportsReasoning) return [];
  return model.reasoningEfforts && model.reasoningEfforts.length > 0
    ? model.reasoningEfforts
    : ["low", "medium", "high"];
}


/** 四层算力继承与自动清洗决议器 */
export function resolveEffectiveCompute(params: {
  models: ModelOption[];
  activeProfile?: ProfilePublic | null;
  activeBot?: BotSummary | null;
  sessionModelOverride: StructuredModelOverride | null;
  sessionReasoningEffort: string | null;
  activeModelFromHealth?: string | null;
}): EffectiveCompute {
  const {
    models,
    activeProfile,
    activeBot,
    sessionModelOverride,
    sessionReasoningEffort,
    activeModelFromHealth,
  } = params;


  const ambiguousIds = ambiguousModelIdsOf(models);


  // 计算 L2/L3 继承基准（用于展示"恢复默认继承"提示与无覆盖时的底座）
  const botHasModel = Boolean(activeBot && !activeBot.isDefault && activeBot.model);
  const inheritedModelId =
    (botHasModel ? activeBot?.model : null) ||
    activeProfile?.model ||
    activeModelFromHealth ||
    "hermes-agent";
  const inheritedProvider =
    (botHasModel ? activeBot?.provider : null) ?? null;
  const inheritedBotEffort =
    (activeBot && activeBot.reasoningEffort) || null;


  const inheritedCatalog = findCatalogModel(
    models,
    inheritedProvider,
    inheritedModelId
  );
  const inheritedLabel = inheritedCatalog?.label || inheritedModelId;
  const ownerPrefix =
    activeBot && !activeBot.isDefault
      ? `@${activeBot.id}`
      : activeProfile?.name || "节点默认";
  const inheritedSummary = inheritedBotEffort
    ? `${ownerPrefix} · ${inheritedLabel} · ${formatEffortLabel(inheritedBotEffort)}`
    : `${ownerPrefix} · ${inheritedLabel}`;


  // 叠加 Layer 1 会话临时覆盖
  const hasModelOverride = Boolean(sessionModelOverride?.id);
  const targetId = sessionModelOverride?.id || inheritedModelId;
  const targetProvider = hasModelOverride
    ? sessionModelOverride?.provider ?? null
    : inheritedProvider;


  const catalogMatch = findCatalogModel(models, targetProvider, targetId);
  const effectiveProvider = targetProvider ?? catalogMatch?.provider ?? null;
  const effectiveLabel =
    sessionModelOverride?.label || catalogMatch?.label || targetId;


  // 铁律 C3：校验目标模型的推理支持性，不支持时强制清洗屏蔽任何残留的 reasoningEffort
  const supportsReasoning = Boolean(catalogMatch?.supportsReasoning);
  const availableEfforts = effortsForModel(catalogMatch);


  const rawEffort =
    sessionReasoningEffort !== null
      ? sessionReasoningEffort
      : hasModelOverride
        ? null // 临时换了新模型但未指定强度时，不盲目套用旧分身的默认强度
        : inheritedBotEffort;


  const validEffort =
    supportsReasoning &&
    rawEffort &&
    (availableEfforts.includes(rawEffort) || availableEfforts.length === 0)
      ? rawEffort
      : null;


  const hasEffortOverride =
    supportsReasoning && sessionReasoningEffort !== null && validEffort !== null;


  return {
    modelId: targetId,
    provider: effectiveProvider,
    label: effectiveLabel,
    reasoningEffort: validEffort,
    supportsReasoning,
    availableEfforts,
    hasSessionOverride: hasModelOverride || hasEffortOverride,
    hasModelOverride,
    hasEffortOverride,
    inheritedSummary,
    isAmbiguousAcrossProviders: ambiguousIds.has(targetId),
  };
}


/** 支持 `provider/keyword` 斜杠语法与渠道胶囊联合过滤 */
export function filterModelsForLens(
  models: ModelOption[],
  query: string,
  providerFilter: string
): ModelOption[] {
  let activeProvider =
    providerFilter && providerFilter !== "all"
      ? providerFilter.toLowerCase()
      : "";
  let needle = query.trim().toLowerCase();


  // 解析搜索框内直接敲入的 `openrouter/claude` 语法
  if (needle.includes("/")) {
    const [left, ...rest] = needle.split("/");
    const candidateProv = left.trim();
    const hasMatchingProv = models.some((m) =>
      (m.provider || "").toLowerCase().startsWith(candidateProv)
    );
    if (candidateProv && hasMatchingProv) {
      activeProvider = candidateProv;
      needle = rest.join("/").trim();
    }
  }


  const byProvider = activeProvider
    ? models.filter((m) =>
        (m.provider || "").toLowerCase().includes(activeProvider)
      )
    : models;


  if (!needle) return byProvider.slice(0, MAX_RENDERED_MODELS);


  const prefixHits: ModelOption[] = [];
  const substringHits: ModelOption[] = [];
  for (const m of byProvider) {
    const idLow = m.id.toLowerCase();
    const labelLow = m.label.toLowerCase();
    const provLow = (m.provider || "").toLowerCase();
    if (idLow.startsWith(needle) || labelLow.startsWith(needle)) {
      prefixHits.push(m);
    } else if (
      idLow.includes(needle) ||
      labelLow.includes(needle) ||
      provLow.includes(needle)
    ) {
      substringHits.push(m);
    }
  }
  return [...prefixHits, ...substringHits].slice(0, MAX_RENDERED_MODELS);
}


/** L1 面板内按 ← / → 键单步拨动强度（不循环越界，左端为 null 默认） */
export function stepReasoningEffort(
  availableEfforts: string[],
  current: string | null,
  direction: -1 | 1
): string | null {
  if (availableEfforts.length === 0) return null;
  const sequence: (string | null)[] = [null, ...availableEfforts];
  const idx = Math.max(0, sequence.indexOf(current));
  const nextIdx = Math.min(
    sequence.length - 1,
    Math.max(0, idx + direction)
  );
  return sequence[nextIdx];
}


/** L2 微胶囊点击尾巴原位循环切换强度（默认 -> 低 -> 中 -> 高 -> 默认） */
export function cycleReasoningEffort(
  availableEfforts: string[],
  current: string | null
): string | null {
  if (availableEfforts.length === 0) return null;
  const sequence: (string | null)[] = [null, ...availableEfforts];
  const idx = sequence.indexOf(current);
  return sequence[(idx + 1) % sequence.length];
}


export function loadComputeMru(
  storageValue: string | null,
  availableModels: ModelOption[]
): ModelOption[] {
  if (!storageValue) return [];
  try {
    const parsed = JSON.parse(storageValue) as ComputeMruEntry[];
    if (!Array.isArray(parsed)) return [];
    const matched: ModelOption[] = [];
    for (const item of parsed) {
      const found = findCatalogModel(availableModels, item.provider, item.id);
      if (
        found &&
        !matched.some(
          (x) => modelKeyOf(x.provider, x.id) === modelKeyOf(found.provider, found.id)
        )
      ) {
        matched.push(found);
      }
      if (matched.length >= 4) break;
    }
    return matched;
  } catch {
    return [];
  }
}


export function updateComputeMruList(
  existingJson: string | null,
  selected: ModelOption,
  effort: string | null,
  now = Date.now()
): string {
  let list: ComputeMruEntry[] = [];
  try {
    const parsed = existingJson ? JSON.parse(existingJson) : [];
    if (Array.isArray(parsed)) list = parsed;
  } catch {
    list = [];
  }
  const key = modelKeyOf(selected.provider, selected.id);
  const filtered = list.filter((item) => modelKeyOf(item.provider, item.id) !== key);
  const next: ComputeMruEntry[] = [
    {
      provider: selected.provider ?? null,
      id: selected.id,
      label: selected.label,
      lastEffort: effort,
      usedAt: now,
    },
    ...filtered,
  ].slice(0, MAX_MRU_ITEMS);
  return JSON.stringify(next);
}
2.2 新建 L2 三段式合一微胶囊组件：src/components/ComputeCapsule.tsx（完整可编译源码）
import React from "react";
import { Brain, X, Zap } from "lucide-react";
import {
  EffectiveCompute,
  cycleReasoningEffort,
  formatEffortLabel,
} from "../lib/computeLens";


interface ComputeCapsuleProps {
  compute: EffectiveCompute;
  onOpenComputeLens: () => void;
  onChangeEffort: (nextEffort: string | null) => void;
  onClearOverride: () => void;
}


/**
 * L2 激活覆盖态微胶囊：
 * - L0 无任何会话级临时覆盖时返回 null（0 像素）；
 * - 左段点模型名唤出 ⌘M 算力透镜；
 * - 中段点强度原位循环切档（无需开弹窗）；
 * - 右段点 × 一键清空所有覆盖恢复分身/节点默认。
 */
export const ComputeCapsule: React.FC<ComputeCapsuleProps> = ({
  compute,
  onOpenComputeLens,
  onChangeEffort,
  onClearOverride,
}) => {
  if (!compute.hasSessionOverride) return null;


  const displayModel =
    compute.isAmbiguousAcrossProviders && compute.provider
      ? `${compute.provider} / ${compute.label}`
      : compute.label;


  const effortText = formatEffortLabel(compute.reasoningEffort);


  return (
    <span className="inline-flex items-center rounded-full bg-black/[0.05] dark:bg-white/[0.08] text-[11px] text-zinc-600 dark:text-zinc-300 select-none overflow-hidden">
      {/* 左段：模型身份（或仅调节了默认模型的强度时显示"思考"） */}
      <button
        type="button"
        onClick={onOpenComputeLens}
        title="点击切换渠道与模型 (⌘M)"
        className="inline-flex items-center gap-1 pl-2 pr-1.5 py-0.5 hover:bg-black/[0.06] dark:hover:bg-white/[0.09] transition-colors"
      >
        {compute.hasModelOverride ? (
          <>
            <Zap className="w-3 h-3 opacity-75 shrink-0" />
            <span className="max-w-[14rem] truncate font-mono">
              {displayModel}
            </span>
          </>
        ) : (
          <>
            <Brain className="w-3 h-3 text-amber-600 dark:text-amber-400 shrink-0" />
            <span className="font-mono">{compute.label}</span>
          </>
        )}
      </button>


      {/* 中段：内联思考强度原位快切（仅当前生效模型支持推理时渲染） */}
      {compute.supportsReasoning && (
        <button
          type="button"
          onClick={() =>
            onChangeEffort(
              cycleReasoningEffort(
                compute.availableEfforts,
                compute.reasoningEffort
              )
            )
          }
          title="点击原位循环切换思考强度"
          className={`px-1.5 py-0.5 font-mono border-l border-black/[0.06] dark:border-white/[0.08] hover:bg-black/[0.06] dark:hover:bg-white/[0.09] transition-colors ${
            compute.reasoningEffort
              ? "text-amber-700 dark:text-amber-300 font-medium"
              : "text-zinc-400 dark:text-zinc-500"
          }`}
        >
          思考:{effortText}
        </button>
      )}


      {/* 右段：一键恢复默认继承 */}
      <button
        type="button"
        onClick={onClearOverride}
        title={`恢复默认继承（${compute.inheritedSummary}）`}
        className="px-1.5 py-0.5 border-l border-black/[0.06] dark:border-white/[0.08] text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-100 hover:bg-black/[0.07] dark:hover:bg-white/[0.12] transition-colors"
      >
        <X className="w-3 h-3" />
      </button>
    </span>
  );
};
2.3 CommandPalette.tsx、Composer.tsx、BotsSheet.tsx 与 App.tsx 挂载规范
   1. src/components/CommandPalette.tsx（新增 mode: "compute" 子视图）：
   * CommandPaletteProps 新增 initialMode?: "root" | "cwd" | "compute"、effectiveCompute: EffectiveCompute、onApplyComputeOverride: (model: StructuredModelOverride | null, effort: string | null) => void。
   * 打开时若 initialMode === "compute"（由 ⌘M、/m、/model 或点击 ComputeCapsule 触发），直接进入算力透镜视图：
   * 渲染顶部渠道胶囊栏（providers.length >= 2 时显影，Tab / Shift+Tab 循环切换 providerFilter）；
   * 组装行数组 [...(effectiveCompute.hasSessionOverride ? [resetItem] : []), ...mruItems, ...filteredCatalogItems]，为活动行绑定 ref 调用 el?.scrollIntoView({ block: "nearest" }) 修复上下键滚出视口问题；
   * 高亮行（或鼠标悬停行）若 item.model.supportsReasoning === true，右侧内联渲染 [null, ...effortsForModel(item.model)] 档位按钮：
   * 点击任意档位按钮直接执行 commitSelection(item.model, clickedEffort) 一步提交并关窗；
   * 键盘当 query === "" 时按 ArrowLeft / ArrowRight，或任意时刻按 Alt+ArrowLeft / Alt+ArrowRight（及 Ctrl+ArrowLeft / Ctrl+ArrowRight），调用 stepReasoningEffort 更新当前行的 stagedEffort；按 Enter 执行 commitSelection(item.model, stagedEffort)。
   2. src/lib/composerInput.ts & src/components/Composer.tsx：
   * SlashCommand 扩展：
   * /m 或 /model（后接可选查询词 query）-> { kind: "compute", query }；
   * /e 或 /effort（无参数）-> { kind: "compute", query: "" }；
   * /e <level> 或 /effort <level> -> { kind: "effort", rawLevel }（通过 parseEffortAlias 解析，若 effectiveCompute.supportsReasoning 为真则立即更新当前槽位 reasoningEffort 并轻提示，否则轻提示"当前模型未宣告思考强度支持"）。
   * <Composer> 底部用 <ComputeCapsule> 替换原有的单调模型胶囊。
   3. src/components/BotsSheet.tsx（分身默认算力绑定升级）：
   * 在新建/编辑专家分身表单中，移除简陋且丢失 provider 的 <datalist> 文本框，替换为三个清晰紧凑的同行控件：
   * 渠道选择（当 providers.length >= 2 时显示 <select>：自动/默认 + 各 provider）；
   * 绑定模型（带实时过滤或从当前渠道可选模型中选择，支持一键"恢复沿用节点默认"）；
   * 默认思考强度（仅当所选绑定模型或继承模型 supportsReasoning === true 时显示：默认 | 低 | 中 | 高）。
   4. src/App.tsx 全局快捷键新增 ⌘M：
   * 在全局 keydown 监听器 if (e.metaKey || e.ctrlKey) 分支中新增：


if (e.metaKey && key === "m") {
  e.preventDefault();
  if (overlaysRef.current.paletteOpen && paletteModeRef.current === "compute") {
    setPaletteOpen(false);
  } else {
    openPalette("", "compute");
  }
}
2.4 Rust 后端全链路算力目录、YAML 可逆绑定与参数透传补丁
(1) src-tauri/src/config.rs：支持节点级可选 provider、reasoning_effort 与自定义反代 reasoning_models 白名单
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProfileConfig {
    pub id: String,
    pub name: String,
    pub base_url: String,
    pub api_key: String,
    #[serde(default = "default_model")]
    pub model: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reasoning_effort: Option<String>,
    /// 供使用纯 OpenAI 兼容反代（/v1/models 不带推理元数据）的高级用户显式声明哪些模型支持推理强度（支持末尾 `*` 前缀通配，如 `["gpt-6*", "o3*", "claude-3-7*"]`）
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub reasoning_models: Vec<String>,
    #[serde(default)]
    pub ssh_tunnel: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transport: Option<String>,
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub bot_keys: std::collections::BTreeMap<String, String>,
}
(2) src-tauri/src/management.rs：解除 60 模型截断并提取多格式推理能力元数据（供 API 与 Gateway 双擎共用）
/// 放宽至 2000，彻底解决 OpenRouter / Nous Portal 300+ 模型目录被腰斩的问题（铁律 C5）
const MAX_MODEL_OPTIONS: usize = 2000;


#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelOption {
    pub id: String,
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
    pub supports_reasoning: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub reasoning_efforts: Vec<String>,
}


fn matches_reasoning_whitelist(model_id: &str, patterns: &[String]) -> bool {
    let id_low = model_id.to_ascii_lowercase();
    patterns.iter().any(|pat| {
        let p = pat.trim().to_ascii_lowercase();
        if p.is_empty() {
            false
        } else if let Some(prefix) = p.strip_suffix('*') {
            id_low.starts_with(prefix)
        } else {
            id_low == p
        }
    })
}


/// 从服务端模型条目（兼容 Hermes `/api/model/options`、Gateway `model.options`、OpenRouter `supported_parameters`）提取推理能力位
pub(crate) fn extract_reasoning_capability(
    item: &Value,
    model_id: &str,
    whitelist: &[String],
) -> (bool, Vec<String>) {
    let mut explicit_efforts: Vec<String> = Vec::new();
    for arr_candidate in [
        &item["reasoning_efforts"],
        &item["reasoning"]["efforts"],
        &item["reasoning"]["levels"],
        &item["capabilities"]["reasoning_efforts"],
        &item["efforts"],
    ] {
        if let Some(arr) = arr_candidate.as_array() {
            for v in arr {
                if let Some(s) = v.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                    let norm = s.to_ascii_lowercase();
                    if matches!(norm.as_str(), "minimal" | "low" | "medium" | "high" | "xhigh")
                        && !explicit_efforts.contains(&norm)
                    {
                        explicit_efforts.push(norm);
                    }
                }
            }
        }
    }


    let explicit_flag = item["supports_reasoning"]
        .as_bool()
        .or_else(|| item["reasoning"].as_bool())
        .or_else(|| item["reasoning"]["supported"].as_bool())
        .or_else(|| item["reasoning"]["enabled"].as_bool())
        .or_else(|| item["capabilities"]["reasoning"].as_bool())
        .or_else(|| {
            // OpenRouter / Nous Portal 模型元数据规范：supported_parameters 包含 "reasoning" 或 "reasoning_effort"
            item["supported_parameters"].as_array().map(|params| {
                params.iter().any(|p| {
                    matches!(
                        p.as_str(),
                        Some("reasoning") | Some("reasoning_effort") | Some("include_reasoning")
                    )
                })
            })
        });


    let supported = match explicit_flag {
        Some(true) => true,
        Some(false) => false,
        None => !explicit_efforts.is_empty() || matches_reasoning_whitelist(model_id, whitelist),
    };


    if !supported {
        return (false, Vec::new());
    }
    let efforts = if explicit_efforts.is_empty() {
        vec!["low".to_string(), "medium".to_string(), "high".to_string()]
    } else {
        explicit_efforts
    };
    (true, efforts)
}

去重注意：在 parse_models 中使用 HashSet<(Option<String>, String)> 按 (provider.to_lowercase(), id) 复合键去重，最后 options.truncate(MAX_MODEL_OPTIONS)。
(3) src-tauri/src/bots.rs：分身 provider + reasoning_effort 持久化与清空可逆修复（铁律 C6）
   * BotSummary、CreateBotInput、UpdateBotInput 同步新增：


#[serde(default, skip_serializing_if = "Option::is_none")]
pub provider: Option<String>,
#[serde(default, skip_serializing_if = "Option::is_none")]
pub reasoning_effort: Option<String>,

   * 新增按路径删除 YAML 叶子键的纯函数 remove_yaml_leaf(raw: &str, path: &[&str]) -> String（定位到目标缩进叶子行及其折行区间 index..scalar_end 后移除该行）。
   * 在 write_bot_files_in 中：
   * 当 clean_model 为 Some(m) 时：upsert_yaml_scalar(&existing, &["model", "default"], m)；当 clean_model 为 None（用户恢复默认继承）时：调用 remove_yaml_leaf(&existing, &["model", "default"]) 真正擦除旧绑定！
   * 同理对 ["model", "provider"] 与 ["model", "reasoning_effort"] 执行"有值 upsert、空值 remove_yaml_leaf"。
第三部分：专项自动化测试与验收标准（AC-C01 ～ AC-C08）
在 src/lib/computeLens.test.mjs 与 Rust management::tests / bots::tests 中必须覆盖以下 8 项验收断言：


   1. AC-C01（L0 零像素静默与四层继承）：当会话无临时覆盖、而分身 @architect 绑定了 openai / gpt-6.3-astra · high 时，resolveEffectiveCompute 输出 hasSessionOverride === false（<ComputeCapsule> 渲染 null），但发往后端的有效参数准确为 provider: "openai", model: "gpt-6.3-astra", reasoningEffort: "high"。
   2. AC-C02（跨渠道同名消歧）：目录同时存在 anthropic / claude-sonnet-4-5 与 openrouter / claude-sonnet-4-5 时，后端不误去重，选中后者时 L2 胶囊显示 openrouter / claude-sonnet-4-5 且请求体携带 "provider": "openrouter"；若目录中 gpt-6.3-astra 仅存在于单渠道，胶囊仅显示 gpt-6.3-astra。
   3. AC-C03（不支持推理自动清洗）：从支持推理的 gpt-6.3-astra (high) 切换到不支持推理的 glm-5.4 时，有效 reasoningEffort 自动归零为 null，绝不向后端发送残留的 model_options.reasoning。
   4. AC-C04（能力未知严禁盲列档位）：普通 /v1/models 返回无推理元数据的模型时，supports_reasoning 必为 false（不显示档位）；当 config.toml 配置了 reasoning_models = ["gpt-6*"] 时，匹配模型正确解锁 [low, medium, high]。
   5. AC-C05（300+ 大目录零截断与毫秒级检索）：向 parse_models 喂入 400 个多渠道模型，断言返回 400 个完整条目（不被 60 截断）；前端输入 openrouter/deepseek 准确命中对应渠道下的模型且 DOM 渲染不超过 60 项。
   6. AC-C06（⌘M 无冲突键盘流）：搜索框为空时 ← / → 准确拨动 stagedEffort；搜索框有文字时裸 ← / → 不抢夺输入光标，⌥← / ⌥→ 准确拨动 stagedEffort；Tab 循环切换渠道胶囊；中文输入法 isComposing 期间按回车绝不误触提交。
   7. AC-C07（L2 胶囊原位切档与 /e 盲打捷径）：点击 ComputeCapsule 中段强度区可按序循环切换 默认 -> 低 -> 中 -> 高 -> 默认；输入框敲 /e high 回车直接改档且不发出聊天消息。
   8. AC-C08（分身清空绑定真实可逆）：在 bots.rs 中先为分身写入绑定模型与强度，再次调用 write_bot_files_in 传入 model: None, provider: None, reasoning_effort: None，重新扫描磁盘确认该分身已恢复为 None（沿用默认）。
第四部分：给 GPT-6.3 Astra 的补充合入提示词
请同时阅读 docs/12-V05-COMPUTE-LENS.md（算力透镜专项规范），将其与 09 / 10 / 11 合并执行