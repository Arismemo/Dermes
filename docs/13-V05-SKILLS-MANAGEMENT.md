Dermes 13：技能库管理（Skills Management）详细设计与实施文档（GPT-6.3 Astra 专版）
文档定位与配套关系：


1. 本文档是《Dermes 09：设计方案》、《Dermes 10：任务规划》、《Dermes 11：详细实施文档》与《Dermes 12：算力透镜》的技能生命周期管理专项增补规范，补齐此前客户端"只能通过 @ 只读选技能，无法查看/启停/安装/编辑/按分身裁剪/沉淀技能"的功能缺口。
2. 实施嵌入点：
   * M0（只读协议校准）：核对本机 hermes skills --help 子命令、config.yaml 的技能禁用结构以及 tui_gateway 中 skills.reload / skills.manage 的真实参数；
   * Phase 1（M2 ～ M3）：落地 src-tauri/src/skills.rs 本机与 API 技能管理、src/lib/skills.ts、src/components/SkillsSheet.tsx、@ 浮层底部管理入口、回答悬停「沉淀为技能（/learn）」以及斜杠技能直通防误拦；
   * Phase 2（M6 NativeGatewayTransport）：打通 Gateway 模式下的 skills.reload 热刷新、远端 skills.manage RPC 对接及项目工作目录（/cwd）技能按需 trust 授权。
0. 技能管理专属六条防越界铁律（Guardrails S1 ～ S6）
gpt-6.3-astra 在实施本模块时，除遵守《Dermes 09》的 10 条总铁律与《Dermes 12》的 6 条算力铁律外，必须无条件执行以下 6 条技能专项禁令：


1. 铁律 S1（L0 首屏零商城化令）：严禁在主界面顶栏、左侧常驻栏或输入框旁新增任何"技能商店 / Skills 市场"图标或二级页面 Tab。首屏 L0 必须维持 100% 纯净的 发消息给 Hermes...。SkillsSheet 只能通过 ⌘K、裸敲 /skills、@ 补全浮层底部的微字入口，或 BotsSheet 分身编辑面板按需唤出。
2. 铁律 S2（官方安全扫描器不可绕过令）：安装任何外部技能（包括 official/... 可选技能、GitHub owner/repo/skill、在线 https://.../SKILL.md 或 hermes://skill/install?identifier=... 链接）必须委托给本机/远端官方 CLI hermes [-p <bot>] skills install <identifier>（或 Gateway 官方安装 RPC）执行，严禁在 Rust 中自行用 reqwest / git clone 直接下载文件塞进 ~/.hermes/skills/ 绕过 Hermes 内置的提示词注入与数据外泄安全扫描器！同时对已废弃的 clawhub/... 来源必须在前端与后端双重显式拦截并提示改用 GitHub 标识符。
3. 铁律 S3（路径沙箱与非破坏性裁剪令）：读写或删除本地 SKILL.md 时，必须对目标路径做 canonicalize 边界校验，确保其严格位于对应 Agent Home 的主 skills/ 目录内部（严禁跟随符号链接越界修改或删除 external_dirs 外部共享技能库，严禁包含 ..）。对内置（bundled）技能默认引导使用"停用（Disable）"与"净空标记（.no-bundled-skills）"，只有用户自建（custom）或 Hub 安装（hub）的技能才开放物理删除按钮（且须二次确认）。
4. 铁律 S4（原生 /skill 斜杠调用直通令）：在 Hermes 中，每一个已启用技能本身都是合法的原生斜杠命令（如 /github create a PR、/pdf ~/a.pdf extract tables，甚至支持最多 5 个前置技能串联如 /github /test-driven-development fix #12），且内置了 /plan 与 /learn。因此前端 parseSlashCommand 只允许拦截裸 /skills（或 /skills install ...）与裸 /learn：凡是 /learn <具体材料>、/plan [请求] 或 /<其他技能名> [参数] 必须 100% 原样作为对话消息发往服务端，绝不允许被客户端当成未知命令吞掉或报错！
5. 铁律 S5（跨连接形态诚实裁剪令）：
   * 本机直连节点：开放完整能力（全量检索、启停切换、SKILL.md 新建/内联编辑/删除、在 Finder 中定位、CLI 安全扫描安装、分身 .no-bundled-skills 精简开关、项目 /cwd 技能信任、/learn 提炼）；
   * SSH 远端 Gateway 节点：开放列表、启停切换、受控 SSH CLI 安装、skills.reload 与 /learn；隐藏"在本地 Finder 中显示"；
   * 纯 HTTP API 远端反代节点（无本地磁盘、无 SSH）：诚实降级为**"已启用技能只读目录 + 一键填入 @skill + /learn 对话提炼委派"**（由远端 Agent 自身调用 skill_manage 工具完成创建/修改），严禁渲染点击必败的本地文件编辑或 CLI 安装按钮。
6. 铁律 S6（@ 补全降噪与热同步令）：已停用（enabled == false）的技能必须从输入框 @ 弹出的 SkillPopover 候选列表中剔除，防止停用技能继续污染日常打字补全；但必须在 SkillsSheet 管理抽屉中保留展示（置灰排在底部或可筛选）以便随时重新启用。任何技能变更完成后，若当前处于 Gateway 模式必须自动触发一次 skills.reload RPC 并刷新前端 catalog，确保 1 秒内同步生效。
第一部分：渐进式交互设计方案（一处抽屉 + 两处原位微动作）
1.1 五维无感唤出路径（平时隐形，用时即达）
唤出场景
	触发动作
	落点状态
	1. 全局命令搜索
	⌘K 搜索 skill / 技能 或直接点选 技能库管理 (Hermes Skills)...
	打开 SkillsSheet（自动切至当前活跃专家分身作用域）
	2. 斜杠命令直呼
	输入框敲 /skills 回车（或 /skills install <target>）
	打开 SkillsSheet 列表态（带 install 参数时直接展开安装确认栏）
	3. @ 补全顺手管理
	输入框敲 @ 弹出 SkillPopover，点击浮层底部微字 ⚙ 管理与安装技能…
	关闭补全浮层并打开当前分身的 SkillsSheet
	4. 分身编辑联动
	在 BotsSheet 编辑某专家分身时，点击 管理该分身技能 →
	打开 SkillsSheet 并锁定至该专家分身作用域
	5. 对话原位沉淀
	鼠标悬停在任意已完成回答底部操作栏，点击 ✨ 沉淀为技能（或裸敲 /learn）
	将标准 /learn 提炼指令填入当前输入框草稿槽（或打开 /learn 引导栏），待用户确认后回车交由 Agent 自动编写 SKILL.md
	1.2 SkillsSheet 轻量管理抽屉视觉与交互规格
抽屉复用与 JobsSheet、BotsSheet 相同的紧凑毛玻璃模态架构（宽度 max-w-xl，支持分层 Esc 退出：先退编辑器/安装栏/删除确认，再关抽屉）：


╭────────────────────────────────────────────────────────────────────────╮
│ ✨ Hermes 技能库 (Skills)                        [+ 安装 / 提炼]  [✕]  │
├────────────────────────────────────────────────────────────────────────┤
│ 分身: [● Hermes] [@architect] [@coder]       [精简模式(拒收内置) ○]    │ ◄─ 分身条仅 bots≥2 显影
├────────────────────────────────────────────────────────────────────────┤
│ 🔍 搜索技能名、分类或描述 (共 38 项 · 已启用 31 项)...   [全部|自建|已停]│
├────────────────────────────────────────────────────────────────────────┤
│ ● dthor-vlan-debug       vehicle   [自建]   车载交换机拓扑与抓包排查 ✎ 🗑│
│ ● llm-wiki               research  [Hub]    长文档结构化知识库提炼   ✎ 🗑│
│ ● github                 devops    [内置]   GitHub PR、Issue 与检索  ✎  │
│ ○ ascii-art              creative  [内置]   已停用（不注入系统提示词）✎  │
├────────────────────────────────────────────────────────────────────────┤
│ 提示：点左侧圆点启停 · 点技能名直接插入对话 · 新增技能将在下一轮自动感知 │
╰────────────────────────────────────────────────────────────────────────╯
(1) 顶部「+ 安装 / 提炼」三合一折叠操作栏（无商城瀑布流噪音）
点击右上角 [+ 安装 / 提炼] 后，在搜索框上方平滑展开紧凑的三模式切换条：


1. 外部安全安装（Hub / GitHub / URL）：
   * 单行输入框支持粘贴四种官方合法标识：
      * 官方可选技能：official/research/arxiv
      * GitHub 技能路径：owner/repo/path-to-skill
      * 在线 SKILL.md：https://example.com/SKILL.md
      * 市场一键链接：hermes://skill/install?identifier=official%2Fsecurity%2F1password（粘贴后自动解码提取真实 identifier！）
   * 点击 [安全扫描并安装]，明确展示 安装目标：@<当前分身>，调用 hermes [-p <bot>] skills install <id>；安装期间显示进度态，若被 Hermes 安全扫描器拦截，在红色详情框内完整展示扫描告警原因。
2. AI 自动提炼（/learn 引导器）：
   * 提供单行源输入框（可填网页文档 URL、本地 SDK/书籍路径如 ~/projects/sdk、或一句话流程说明），点击 [填入对话由 AI 提炼]，自动向当前聊天输入框合成符合 Hermes 官方规范的 /learn ... 指令并关闭抽屉，交由具有完整工具链的运行态 Agent 抓取材料并通过 skill_manage 生成（甚至自动拆出 references/ 知识库）。
3. 手写新建 SKILL.md：
   * 一键进入内联 SKILL.md 编辑器，预填标准 agentskills.io / Hermes YAML Frontmatter 模板，实时显示 description 字符计数（友好提示 ≤ 60 字符 索引预算最佳实践，不强制阻断保存）。
(2) 内联 SKILL.md 编辑器视图
* 点击任意本地技能右侧的 ✎ 进入内联编辑态：
   * 展示技能相对路径（如 ~/.hermes/profiles/coder/skills/vehicle/dthor-vlan-debug/SKILL.md）；
   * 右上角附带低调的 [在 Finder 中显示] 按钮（当技能带 references/ 或 scripts/ 辅助脚本时，一键唤起系统 Finder/编辑器深度编辑）；
   * 保存时校验 Frontmatter 必填的 name 与 description，采用同目录 .dermes-partial 临时文件 + fs::rename 原子落盘，并自动触发 skills.reload。
1.3 两处对话流原位渐进式衔接
1. 已完成回答悬停栏新增「沉淀为技能」（MessageItem.tsx）：
   * 在 MessageItem.tsx 底部原有的悬停工具条（复制、分支）右侧增加 Sparkles 小图标按钮 沉淀为技能（平时 opacity-0，仅 group-hover:opacity-100 显影）。
   * 点击后绝不自动发出消息，而是把 /learn 请将刚才这轮对话中验证通过的解决步骤、核心命令与注意事项提炼保存为一个可复用的 Skill： 安全写入当前会话草稿槽（若草稿槽已有文字则换行追加，严守铁律 6 不覆盖用户草稿），并将焦点移入 <Composer> 供用户补充期望的技能名后手动按回车。
2. 工作目录（/cwd）未信任项目技能一次性微提示（ProjectSkillsTrustBar）：
   * 当本机直连会话设置了 workingDir（例如 ~/code/my-repo），后端静默检查 <workingDir>/.hermes/skills/ 是否存在 SKILL.md 且尚未被当前分身信任。
   * 若存在未信任项目技能，在 <Composer> 正上方渲染单行克制提示：检测到当前目录包含 N 项项目级技能（默认未加载） · [信任并加载] [忽略]；点击 [信任并加载] 调用 hermes [-p <bot>] skills trust <workingDir> 并刷新目录；点击 [忽略] 记录该路径本会话不再打扰。
第二部分：前端详细实施代码规范
2.1 src/types.ts 新增技能管理契约类型
export type SkillSourceKind = "bundled" | "hub" | "custom" | "external" | "remote";


export interface ManagedSkillItem {
  name: string;
  description: string;
  category: string;
  tags: string[];
  enabled: boolean;
  sourceKind: SkillSourceKind;
  /** 本机可定位时的相对路径，如 "devops/github/SKILL.md" */
  relativePath?: string | null;
  /** 是否包含 references/、templates/ 或 scripts/ 等附属资源目录 */
  hasSupportFiles?: boolean;
}


export interface SkillsWorkspaceState {
  botId: string;
  skills: ManagedSkillItem[];
  /** 当前分身是否开启了 .no-bundled-skills 净空标记 */
  bundledOptedOut: boolean;
  /** 能力裁剪位（前端据此诚实隐藏不支持的写按钮，严守铁律 S5） */
  canToggle: boolean;
  canEditFiles: boolean;
  canCliInstall: boolean;
  canRevealInFinder: boolean;
}


export interface SaveSkillMarkdownInput {
  botId: string | null;
  /** 新建时传期望的分类与技能代号；编辑已有技能时传原 relativePath */
  category: string;
  name: string;
  relativePath?: string | null;
  content: string;
}


export interface InstallSkillResult {
  installedName?: string | null;
  outputSummary: string;
}


export interface ProjectSkillsProbe {
  workingDir: string;
  skillNames: string[];
  needsTrust: boolean;
}
2.2 新建技能前端纯逻辑库：src/lib/skills.ts（完整可编译源码）
import type { ManagedSkillItem, SkillSummary } from "../types.ts";


/** Hermes 模型技能索引的默认单条简介长度建议上限 */
export const SKILL_DESC_RECOMMENDED_LIMIT = 60;


const VALID_SKILL_SLUG = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const SAFE_INSTALL_TARGET = /^[A-Za-z0-9_./:@?%&=-]{3,320}$/;


export type SkillListFilter = "all" | "enabled" | "custom" | "disabled";


/** 从全量管理态技能列表中提取供输入框 `@` 补全使用的已启用列表（严守铁律 S6） */
export function activeSkillsForCompletion(
  items: ManagedSkillItem[]
): SkillSummary[] {
  return items
    .filter((item) => item.enabled)
    .map((item) => ({
      name: item.name,
      description: item.description,
      category: item.category,
    }));
}


/** 解析并校验外部安装标识符（自动解码 hermes://skill/install?identifier=... 市场链接，拦截已废弃的 clawhub/） */
export function normalizeSkillInstallTarget(
  rawInput: string
): { ok: true; identifier: string } | { ok: false; error: string } {
  let trimmed = rawInput.trim();
  if (!trimmed) {
    return { ok: false, error: "请输入技能标识符、GitHub 路径或 SKILL.md 链接" };
  }


  // 兼容直接粘贴官方市场按钮的 hermes://skill/install?identifier=... 协议链接
  if (trimmed.toLowerCase().startsWith("hermes://")) {
    try {
      const parsed = new URL(trimmed);
      const idParam =
        parsed.searchParams.get("identifier") ||
        parsed.searchParams.get("target") ||
        parsed.searchParams.get("skill");
      if (!idParam || !idParam.trim()) {
        return { ok: false, error: "安装链接缺少 identifier 参数" };
      }
      trimmed = decodeURIComponent(idParam.trim());
    } catch {
      return { ok: false, error: "无法解析该 hermes:// 技能安装链接" };
    }
  }


  if (trimmed.toLowerCase().startsWith("clawhub/")) {
    return {
      ok: false,
      error:
        "Hermes 上游已停用 ClawHub 来源（clawhub/...），请改用 official/... 或 GitHub owner/repo/skill 标识符",
    };
  }


  if (trimmed.startsWith("-") || !SAFE_INSTALL_TARGET.test(trimmed)) {
    return {
      ok: false,
      error:
        "标识符包含非法字符（支持 official/分类/名、owner/repo/skill 或 https://.../SKILL.md）",
    };
  }


  const isOfficial = trimmed.startsWith("official/");
  const isHttps = trimmed.startsWith("https://") || trimmed.startsWith("http://");
  const slashCount = (trimmed.match(/\//g) || []).length;
  if (!isOfficial && !isHttps && slashCount < 1) {
    return {
      ok: false,
      error:
        "请提供带来源前缀的完整标识（例如 official/research/arxiv 或 owner/repo/skill），避免同名歧义",
    };
  }


  return { ok: true, identifier: trimmed };
}


/** 生成符合 agentskills.io 与 Hermes 规范的新建 SKILL.md 模板 */
export function buildDefaultSkillMarkdown(
  rawName = "my-workflow",
  category = "general",
  description = "简述这项技能解决什么任务（建议 60 字以内）"
): string {
  const slug =
    rawName
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "my-workflow";
  const cat =
    category
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-") || "general";


  return [
    "---",
    `name: ${slug}`,
    `description: "${description.replace(/"/g, "'")}"`,
    "version: 1.0.0",
    "metadata:",
    "  hermes:",
    `    category: ${cat}`,
    "    tags: []",
    "---",
    "",
    `# ${slug}`,
    "",
    "## When to Use",
    "说明触发并加载该技能的具体任务场景或前置信号。",
    "",
    "## Procedure",
    "1. 第一步检查与收集上下文",
    "2. 第二步执行核心命令或工具调用",
    "",
    "## Pitfalls",
    "- 记录已知的易错点与规避办法",
    "",
    "## Verification",
    "说明如何验证执行结果已达成预期。",
    "",
  ].join("\n");
}


/** 轻量提取 SKILL.md 的 YAML Frontmatter 用于保存前即时校验与字数提示 */
export function inspectSkillFrontmatter(markdown: string): {
  valid: boolean;
  name: string;
  description: string;
  category: string;
  error?: string;
} {
  const normalized = markdown.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) {
    return {
      valid: false,
      name: "",
      description: "",
      category: "general",
      error: "SKILL.md 顶部必须以 `---` 包裹的 YAML Frontmatter 开头",
    };
  }
  const closingIdx = normalized.indexOf("\n---", 4);
  if (closingIdx < 0) {
    return {
      valid: false,
      name: "",
      description: "",
      category: "general",
      error: "YAML Frontmatter 缺少闭合的 `---` 分隔行",
    };
  }


  const header = normalized.slice(4, closingIdx);
  const pick = (key: string): string => {
    const match = new RegExp(`^\\s*${key}:\\s*(.+)$`, "m").exec(header);
    if (!match) return "";
    return match[1].trim().replace(/^["']|["']$/g, "").trim();
  };


  const name = pick("name").toLowerCase();
  const description = pick("description");
  const category = pick("category") || "general";


  if (!name || !VALID_SKILL_SLUG.test(name)) {
    return {
      valid: false,
      name,
      description,
      category,
      error: "Frontmatter 中的 `name` 必须为小写字母、数字、连字符(-)或下划线(_)",
    };
  }
  if (!description) {
    return {
      valid: false,
      name,
      description,
      category,
      error: "Frontmatter 中的 `description` 不能为空",
    };
  }


  return { valid: true, name, description, category };
}


/** 排序与过滤：已启用优先、自建/Hub 优先于内置，已停用排末尾 */
export function filterManagedSkills(
  skills: ManagedSkillItem[],
  query: string,
  filter: SkillListFilter
): ManagedSkillItem[] {
  const q = query.trim().toLowerCase();
  const sourceRank: Record<string, number> = {
    custom: 0,
    hub: 1,
    external: 2,
    bundled: 3,
    remote: 4,
  };


  return skills
    .filter((sk) => {
      if (filter === "enabled" && !sk.enabled) return false;
      if (filter === "disabled" && sk.enabled) return false;
      if (
        filter === "custom" &&
        sk.sourceKind !== "custom" &&
        sk.sourceKind !== "hub"
      ) {
        return false;
      }
      if (!q) return true;
      return (
        sk.name.toLowerCase().includes(q) ||
        sk.category.toLowerCase().includes(q) ||
        sk.description.toLowerCase().includes(q) ||
        sk.tags.some((t) => t.toLowerCase().includes(q))
      );
    })
    .sort((a, b) => {
      if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
      const ra = sourceRank[a.sourceKind] ?? 9;
      const rb = sourceRank[b.sourceKind] ?? 9;
      if (ra !== rb) return ra - rb;
      return a.name.localeCompare(b.name);
    });
}


/** 组装交给当前会话输入框的 `/learn` 提炼草稿文本 */
export function composeLearnDraft(sourceInput?: string): string {
  const clean = (sourceInput || "").trim();
  if (!clean) {
    return "/learn 请将我们刚才在本次对话中验证通过的操作流程、关键命令与避坑要点，按标准规范提炼保存为一个可复用的 Skill";
  }
  return `/learn ${clean}`;
}
2.3 新建轻量技能管理抽屉组件：src/components/SkillsSheet.tsx（完整可编译源码）
import React, { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Sparkles,
  Plus,
  Search,
  Pencil,
  Trash2,
  FolderOpen,
  RefreshCw,
  Check,
  X,
  Download,
  Wand2,
  FileCode2,
} from "lucide-react";
import {
  BotSummary,
  InstallSkillResult,
  ManagedSkillItem,
  SkillsWorkspaceState,
} from "../types";
import { botAccentHex, showBotRoster } from "../lib/bots";
import {
  SKILL_DESC_RECOMMENDED_LIMIT,
  SkillListFilter,
  buildDefaultSkillMarkdown,
  composeLearnDraft,
  filterManagedSkills,
  inspectSkillFrontmatter,
  normalizeSkillInstallTarget,
} from "../lib/skills";


interface SkillsSheetProps {
  open: boolean;
  onClose: () => void;
  escapeGuardRef: React.MutableRefObject<() => boolean>;
  bots: BotSummary[];
  defaultBotId: string;
  /** 若由 `/skills install <target>` 或 `hermes://` 链接唤起，自动打开安装确认栏 */
  initialInstallTarget?: string;
  /** 点选某技能名直接插入聊天输入框，或通过 `/learn` 将提炼草稿送入输入框 */
  onInsertToComposer: (text: string) => void;
  /** 技能库变更后通知外层刷新 `@` 补全目录 */
  onCatalogChanged: () => void;
  onNotify: (msg: string) => void;
}


const SOURCE_LABELS: Record<string, string> = {
  custom: "自建",
  hub: "Hub",
  bundled: "内置",
  external: "外部",
  remote: "远端",
};


export const SkillsSheet: React.FC<SkillsSheetProps> = ({
  open,
  onClose,
  escapeGuardRef,
  bots,
  defaultBotId,
  initialInstallTarget = "",
  onInsertToComposer,
  onCatalogChanged,
  onNotify,
}) => {
  const [scopeBotId, setScopeBotIdState] = useState<string>("default");
  const scopeBotIdRef = useRef<string>("default");
  const setScopeBotId = (id: string) => {
    scopeBotIdRef.current = id;
    setScopeBotIdState(id);
  };


  const [workspace, setWorkspace] = useState<SkillsWorkspaceState | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);


  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<SkillListFilter>("all");


  // 顶部折叠添加区："install" | "learn" | null
  const [drawerTab, setDrawerTab] = useState<"install" | "learn" | null>(null);
  const [installInput, setInstallInput] = useState("");
  const [installing, setInstalling] = useState(false);
  const [learnSourceInput, setLearnSourceInput] = useState("");


  // 内联 SKILL.md 编辑器态
  const [editingSkill, setEditingSkill] = useState<{
    isNew: boolean;
    relativePath: string | null;
    markdown: string;
  } | null>(null);
  const [savingFile, setSavingFile] = useState(false);


  const [confirmDeleteName, setConfirmDeleteName] = useState<string | null>(null);


  const loadWorkspace = useCallback(async (targetBot?: string) => {
    const bot = targetBot ?? scopeBotIdRef.current;
    setLoading(true);
    setError(null);
    try {
      const state = await invoke<SkillsWorkspaceState>("fetch_skills_workspace", {
        botId: bot === "default" ? null : bot,
      });
      if (scopeBotIdRef.current !== bot) return;
      setWorkspace(state);
    } catch (err) {
      if (scopeBotIdRef.current !== bot) return;
      setError(String(err));
    } finally {
      if (scopeBotIdRef.current === bot) setLoading(false);
    }
  }, []);


  useEffect(() => {
    if (!open) return;
    const initBot = bots.some((b) => b.id === defaultBotId)
      ? defaultBotId
      : "default";
    setScopeBotId(initBot);
    setQuery("");
    setFilter("all");
    setEditingSkill(null);
    setConfirmDeleteName(null);
    if (initialInstallTarget.trim()) {
      setDrawerTab("install");
      setInstallInput(initialInstallTarget.trim());
    } else {
      setDrawerTab(null);
      setInstallInput("");
    }
    void loadWorkspace(initBot);
  }, [open, defaultBotId, initialInstallTarget, bots, loadWorkspace]);


  // 分层 Esc：编辑器 -> 添加栏/删除确认 -> 关闭整个面板
  useEffect(() => {
    escapeGuardRef.current = () => {
      if (editingSkill) {
        setEditingSkill(null);
        setError(null);
        return true;
      }
      if (drawerTab || confirmDeleteName) {
        setDrawerTab(null);
        setConfirmDeleteName(null);
        setError(null);
        return true;
      }
      return false;
    };
  }, [escapeGuardRef, editingSkill, drawerTab, confirmDeleteName]);


  const skills = workspace?.skills ?? [];
  const filteredSkills = useMemo(
    () => filterManagedSkills(skills, query, filter),
    [skills, query, filter]
  );


  const frontmatterInfo = useMemo(
    () =>
      editingSkill ? inspectSkillFrontmatter(editingSkill.markdown) : null,
    [editingSkill]
  );


  if (!open) return null;


  const hasBotRoster = showBotRoster(bots);
  const enabledCount = skills.filter((s) => s.enabled).length;
  const activeBotLabel =
    bots.find((b) => b.id === scopeBotId)?.name ||
    (scopeBotId === "default" ? "Hermes" : `@${scopeBotId}`);


  const switchBotScope = (botId: string) => {
    setScopeBotId(botId);
    setEditingSkill(null);
    setConfirmDeleteName(null);
    void loadWorkspace(botId);
  };


  const handleToggleEnabled = async (skill: ManagedSkillItem) => {
    if (!workspace?.canToggle) return;
    try {
      await invoke("toggle_skill_enabled", {
        botId: scopeBotId === "default" ? null : scopeBotId,
        skillName: skill.name,
        enabled: !skill.enabled,
      });
      await loadWorkspace();
      onCatalogChanged();
    } catch (err) {
      setError(String(err));
    }
  };


  const handleToggleBundledOptOut = async () => {
    if (!workspace) return;
    const nextOptOut = !workspace.bundledOptedOut;
    try {
      await invoke("set_bot_bundled_opt_out", {
        botId: scopeBotId === "default" ? null : scopeBotId,
        optOut: nextOptOut,
      });
      await loadWorkspace();
      onCatalogChanged();
      onNotify(
        nextOptOut
          ? `已开启精简标记：后续更新不再向 ${activeBotLabel} 自动塞入内置技能`
          : `已恢复内置技能同步`
      );
    } catch (err) {
      setError(String(err));
    }
  };


  const handleInstallExternal = async (e: React.FormEvent) => {
    e.preventDefault();
    const check = normalizeSkillInstallTarget(installInput);
    if (!check.ok) {
      setError(check.error);
      return;
    }
    setInstalling(true);
    setError(null);
    try {
      const res = await invoke<InstallSkillResult>("install_external_skill", {
        botId: scopeBotId === "default" ? null : scopeBotId,
        identifier: check.identifier,
      });
      setInstallInput("");
      setDrawerTab(null);
      await loadWorkspace();
      onCatalogChanged();
      onNotify(
        res.installedName
          ? `已通过安全扫描并安装技能 @${res.installedName}`
          : "技能安装完成"
      );
    } catch (err) {
      setError(String(err));
    } finally {
      setInstalling(false);
    }
  };


  const handleStartNewFile = () => {
    setError(null);
    setDrawerTab(null);
    setEditingSkill({
      isNew: true,
      relativePath: null,
      markdown: buildDefaultSkillMarkdown(),
    });
  };


  const handleOpenEdit = async (skill: ManagedSkillItem) => {
    if (!workspace?.canEditFiles) return;
    setError(null);
    try {
      const content = await invoke<string>("read_skill_markdown", {
        botId: scopeBotId === "default" ? null : scopeBotId,
        skillName: skill.name,
        relativePath: skill.relativePath ?? null,
      });
      setEditingSkill({
        isNew: false,
        relativePath: skill.relativePath ?? null,
        markdown: content,
      });
    } catch (err) {
      setError(`读取 SKILL.md 失败：${String(err)}`);
    }
  };


  const handleSaveMarkdown = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingSkill || !frontmatterInfo) return;
    if (!frontmatterInfo.valid) {
      setError(frontmatterInfo.error || "SKILL.md 格式有误");
      return;
    }
    setSavingFile(true);
    setError(null);
    try {
      await invoke("save_skill_markdown", {
        input: {
          botId: scopeBotId === "default" ? null : scopeBotId,
          category: frontmatterInfo.category,
          name: frontmatterInfo.name,
          relativePath: editingSkill.relativePath,
          content: editingSkill.markdown,
        },
      });
      setEditingSkill(null);
      await loadWorkspace();
      onCatalogChanged();
      onNotify(`已保存技能 @${frontmatterInfo.name}`);
    } catch (err) {
      setError(String(err));
    } finally {
      setSavingFile(false);
    }
  };


  const handleDeleteSkill = async (skill: ManagedSkillItem) => {
    if (confirmDeleteName !== skill.name) {
      setConfirmDeleteName(skill.name);
      return;
    }
    setConfirmDeleteName(null);
    try {
      await invoke("delete_custom_skill", {
        botId: scopeBotId === "default" ? null : scopeBotId,
        skillName: skill.name,
        relativePath: skill.relativePath ?? null,
      });
      await loadWorkspace();
      onCatalogChanged();
      onNotify(`已删除技能 @${skill.name}`);
    } catch (err) {
      setError(String(err));
    }
  };


  const handleSendLearnToChat = (e: React.FormEvent) => {
    e.preventDefault();
    onInsertToComposer(composeLearnDraft(learnSourceInput));
    setLearnSourceInput("");
    setDrawerTab(null);
    onClose();
  };


  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 bg-black/25 dark:bg-black/50 backdrop-blur-[2px] flex items-start justify-center pt-[11vh] px-4 select-none"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xl rounded-2xl bg-white/95 dark:bg-zinc-900/95 backdrop-blur-2xl shadow-2xl border border-black/[0.08] dark:border-white/[0.1] overflow-hidden text-xs"
      >
        {/* 顶栏 */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-black/[0.06] dark:border-white/[0.08]">
          <div className="flex items-center gap-2 text-sm font-medium text-zinc-800 dark:text-zinc-100">
            <Sparkles className="w-4 h-4 text-zinc-400" />
            <span>
              {editingSkill
                ? editingSkill.isNew
                  ? "新建技能 (SKILL.md)"
                  : `编辑技能 · ${frontmatterInfo?.name || ""}`
                : "Hermes 技能库 (Skills)"}
            </span>
          </div>


          <div className="flex items-center gap-1">
            {!editingSkill && (
              <>
                {workspace?.canCliInstall ? (
                  <button
                    type="button"
                    onClick={() =>
                      setDrawerTab((t) => (t === "install" ? null : "install"))
                    }
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900 font-medium hover:opacity-90"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>安装 / 提炼</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() =>
                      setDrawerTab((t) => (t === "learn" ? null : "learn"))
                    }
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900 font-medium hover:opacity-90"
                  >
                    <Wand2 className="w-3.5 h-3.5" />
                    <span>AI 提炼技能</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void loadWorkspace()}
                  title="重新扫描技能目录"
                  className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-black/[0.05] dark:hover:bg-white/[0.07]"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`}
                  />
                </button>
              </>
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


        {/* 分身作用域切换条（仅当节点存在 >= 2 个分身时渐进显影） */}
        {!editingSkill && (hasBotRoster || workspace?.canEditFiles) && (
          <div className="flex items-center justify-between gap-2 px-4 py-2 border-b border-black/[0.06] dark:border-white/[0.08] bg-black/[0.015] dark:bg-white/[0.02]">
            {hasBotRoster ? (
              <div className="flex items-center gap-1 overflow-x-auto">
                {bots.map((bot) => {
                  const active = scopeBotId === bot.id;
                  return (
                    <button
                      key={bot.id}
                      type="button"
                      onClick={() => switchBotScope(bot.id)}
                      className={`shrink-0 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full transition-colors ${
                        active
                          ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                          : "text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 bg-black/[0.04] dark:bg-white/[0.06]"
                      }`}
                    >
                      <span
                        className="w-1.5 h-1.5 rounded-full shrink-0"
                        style={{ backgroundColor: botAccentHex(bot.id) }}
                      />
                      <span className="max-w-[96px] truncate">{bot.name}</span>
                    </button>
                  );
                })}
              </div>
            ) : (
              <span className="text-[11px] text-zinc-400">
                当前作用域：默认主控 Agent
              </span>
            )}


            {workspace?.canEditFiles && (
              <button
                type="button"
                onClick={() => void handleToggleBundledOptOut()}
                title="开启后，Hermes 更新时不再向该分身自动填充新内置技能（对应 .no-bundled-skills 标记）"
                className={`shrink-0 px-2 py-0.5 rounded-md text-[11px] transition-colors ${
                  workspace.bundledOptedOut
                    ? "bg-amber-500/15 text-amber-700 dark:text-amber-300 font-medium"
                    : "text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200"
                }`}
              >
                {workspace.bundledOptedOut ? "● 拒收新内置" : "○ 同步内置"}
              </button>
            )}
          </div>
        )}


        {/* 折叠式「安装 / AI 提炼 / 新建」三合一操作栏 */}
        {!editingSkill && drawerTab && (
          <div className="p-3.5 border-b border-black/[0.06] dark:border-white/[0.08] bg-black/[0.02] dark:bg-white/[0.025] space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5">
                {workspace?.canCliInstall && (
                  <button
                    type="button"
                    onClick={() => setDrawerTab("install")}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg font-medium ${
                      drawerTab === "install"
                        ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                        : "text-zinc-500 hover:bg-black/[0.05] dark:hover:bg-white/[0.07]"
                    }`}
                  >
                    <Download className="w-3 h-3" />
                    <span>Hub / GitHub 安装</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setDrawerTab("learn")}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg font-medium ${
                    drawerTab === "learn"
                      ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                      : "text-zinc-500 hover:bg-black/[0.05] dark:hover:bg-white/[0.07]"
                  }`}
                >
                  <Wand2 className="w-3 h-3" />
                  <span>AI 学习提炼 (/learn)</span>
                </button>
                {workspace?.canEditFiles && (
                  <button
                    type="button"
                    onClick={handleStartNewFile}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-black/[0.05] dark:hover:bg-white/[0.07]"
                  >
                    <FileCode2 className="w-3 h-3" />
                    <span>手写新建 SKILL.md</span>
                  </button>
                )}
              </div>
              <span className="text-[11px] text-zinc-400">
                目标：{activeBotLabel}
              </span>
            </div>


            {drawerTab === "install" ? (
              <form onSubmit={handleInstallExternal} className="flex gap-2">
                <input
                  type="text"
                  value={installInput}
                  onChange={(e) => setInstallInput(e.target.value)}
                  placeholder="official/research/arxiv、owner/repo/skill 或 hermes:// 链接..."
                  className="flex-1 px-2.5 py-1.5 rounded-lg border border-black/[0.1] dark:border-white/[0.12] bg-white dark:bg-zinc-900 font-mono text-xs focus:outline-none selectable-text"
                />
                <button
                  type="submit"
                  disabled={installing || !installInput.trim()}
                  className="px-3 py-1.5 rounded-lg bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900 font-medium shrink-0 disabled:opacity-40"
                >
                  {installing ? "安全扫描安装中..." : "扫描并安装"}
                </button>
              </form>
            ) : (
              <form onSubmit={handleSendLearnToChat} className="flex gap-2">
                <input
                  type="text"
                  value={learnSourceInput}
                  onChange={(e) => setLearnSourceInput(e.target.value)}
                  placeholder="输入文档 URL、本地 SDK 路径，或留空提炼刚才的对话流程..."
                  className="flex-1 px-2.5 py-1.5 rounded-lg border border-black/[0.1] dark:border-white/[0.12] bg-white dark:bg-zinc-900 text-xs focus:outline-none selectable-text"
                />
                <button
                  type="submit"
                  className="px-3 py-1.5 rounded-lg bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900 font-medium shrink-0"
                >
                  填入对话提炼
                </button>
              </form>
            )}
          </div>
        )}


        {error && (
          <div className="px-4 py-2 text-xs text-rose-600 dark:text-rose-400 bg-rose-500/10 whitespace-pre-wrap break-all selectable-text">
            {error}
          </div>
        )}


        {/* 主体区：内联 SKILL.md 编辑器 vs 紧凑技能列表 */}
        {editingSkill ? (
          <form onSubmit={handleSaveMarkdown} className="p-4 space-y-2.5">
            <div className="flex items-center justify-between text-[11px] text-zinc-400">
              <span>
                索引简介字数：
                <strong
                  className={
                    (frontmatterInfo?.description.length ?? 0) >
                    SKILL_DESC_RECOMMENDED_LIMIT
                      ? "text-amber-500"
                      : "text-emerald-500"
                  }
                >
                  {frontmatterInfo?.description.length ?? 0}
                </strong>
                /{SKILL_DESC_RECOMMENDED_LIMIT}（超出部分仅在模型索引摘要中截断，不影响正文加载）
              </span>


              {!editingSkill.isNew &&
                editingSkill.relativePath &&
                workspace?.canRevealInFinder && (
                  <button
                    type="button"
                    onClick={() =>
                      void invoke("reveal_skill_in_finder", {
                        botId: scopeBotId === "default" ? null : scopeBotId,
                        relativePath: editingSkill.relativePath,
                      })
                    }
                    className="inline-flex items-center gap-1 text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100"
                  >
                    <FolderOpen className="w-3.5 h-3.5" />
                    <span>在 Finder 中打开目录</span>
                  </button>
                )}
            </div>


            <textarea
              rows={13}
              value={editingSkill.markdown}
              onChange={(e) =>
                setEditingSkill({ ...editingSkill, markdown: e.target.value })
              }
              spellCheck={false}
              className="w-full p-3 rounded-xl border border-black/[0.1] dark:border-white/[0.12] bg-white dark:bg-zinc-950 font-mono text-[11.5px] leading-relaxed resize-y focus:outline-none selectable-text"
            />


            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  setEditingSkill(null);
                  setError(null);
                }}
                className="px-3 py-1.5 rounded-lg text-zinc-500 hover:bg-black/[0.05] dark:hover:bg-white/[0.07]"
              >
                返回列表
              </button>
              <button
                type="submit"
                disabled={savingFile}
                className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-lg bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900 font-medium disabled:opacity-40"
              >
                <Check className="w-3.5 h-3.5" />
                <span>{savingFile ? "保存中..." : "保存 SKILL.md"}</span>
              </button>
            </div>
          </form>
        ) : (
          <>
            {/* 搜索与快速过滤栏 */}
            <div className="flex items-center justify-between gap-2 px-4 py-2 border-b border-black/[0.05] dark:border-white/[0.07]">
              <div className="flex items-center gap-2 flex-1 min-w-0">
                <Search className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={`搜索技能名、分类或描述（共 ${skills.length} 项，已启用 ${enabledCount} 项）...`}
                  className="w-full bg-transparent text-xs text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none"
                />
              </div>


              <div className="flex items-center gap-1 shrink-0 text-[11px]">
                {(
                  [
                    ["all", "全部"],
                    ["custom", "自建/Hub"],
                    ["disabled", "已停用"],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setFilter(key)}
                    className={`px-2 py-0.5 rounded-md transition-colors ${
                      filter === key
                        ? "bg-black/[0.07] dark:bg-white/[0.12] text-zinc-900 dark:text-zinc-100 font-medium"
                        : "text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-300"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>


            {/* 列表区 */}
            <div className="max-h-80 overflow-y-auto p-2 space-y-0.5">
              {filteredSkills.length === 0 ? (
                <div className="py-8 text-center text-xs text-zinc-400">
                  {loading ? "正在扫描技能库..." : "无匹配的技能条目"}
                </div>
              ) : (
                filteredSkills.map((sk) => {
                  const canDelete =
                    workspace?.canEditFiles &&
                    (sk.sourceKind === "custom" || sk.sourceKind === "hub");
                  const confirming = confirmDeleteName === sk.name;


                  return (
                    <div
                      key={`${sk.category}:${sk.name}`}
                      className={`flex items-center justify-between gap-2.5 px-2.5 py-2 rounded-xl hover:bg-black/[0.03] dark:hover:bg-white/[0.04] transition-colors ${
                        sk.enabled ? "" : "opacity-55"
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0 flex-1">
                        {/* 启停圆点按钮 */}
                        <button
                          type="button"
                          disabled={!workspace?.canToggle}
                          onClick={() => void handleToggleEnabled(sk)}
                          title={
                            !workspace?.canToggle
                              ? "当前远端 API 连接为只读技能目录"
                              : sk.enabled
                                ? "已启用 · 点击停用（从系统提示词与 @ 补全中隐藏）"
                                : "已停用 · 点击重新启用"
                          }
                          className="p-1 -m-1 shrink-0 disabled:cursor-default"
                        >
                          <span
                            className={`block w-2 h-2 rounded-full ${
                              sk.enabled
                                ? "bg-emerald-500"
                                : "border border-zinc-400 bg-transparent"
                            }`}
                          />
                        </button>


                        {/* 点击名称直接插入 @skill 到聊天框 */}
                        <button
                          type="button"
                          onClick={() => {
                            if (!sk.enabled) return;
                            onInsertToComposer(`@${sk.name} `);
                            onClose();
                          }}
                          className="min-w-0 flex-1 text-left"
                        >
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono font-medium text-zinc-900 dark:text-zinc-100 truncate">
                              @{sk.name}
                            </span>
                            <span className="font-mono text-[10px] text-zinc-400 shrink-0">
                              {sk.category}
                            </span>
                            <span className="text-[10px] px-1.5 rounded bg-black/[0.04] dark:bg-white/[0.07] text-zinc-500 shrink-0">
                              {SOURCE_LABELS[sk.sourceKind] || sk.sourceKind}
                            </span>
                          </div>
                          {sk.description && (
                            <div className="text-[11px] text-zinc-400 truncate mt-0.5">
                              {sk.description}
                            </div>
                          )}
                        </button>
                      </div>


                      <div className="flex items-center gap-1 shrink-0">
                        {workspace?.canEditFiles && sk.relativePath && (
                          <button
                            type="button"
                            onClick={() => void handleOpenEdit(sk)}
                            title="查看 / 编辑 SKILL.md"
                            className="p-1.5 rounded-md text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                        )}
                        {canDelete && (
                          <button
                            type="button"
                            onClick={() => void handleDeleteSkill(sk)}
                            title={
                              confirming
                                ? "再点一次确认删除该技能目录"
                                : "删除技能"
                            }
                            className={`p-1.5 rounded-md transition-colors flex items-center ${
                              confirming
                                ? "text-rose-600 bg-rose-500/10"
                                : "text-zinc-400 hover:text-rose-500 hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
                            }`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            {confirming && (
                              <span className="ml-1 text-[10.5px]">确认</span>
                            )}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
};
2.4 现有前端组件的精确接入点（5 处微创合入）
1. src/lib/composerInput.ts（斜杠命令精准分流 —— 严守铁律 S4）：
   * SlashCommand 新增：
      * | { kind: "skills"; installTarget?: string }
      * | { kind: "learn-sheet" }
   * 在 parseSlashCommand(text) 中：
      * command === "/skills"：若 rest.length === 0 或 rest[0] === "manage" 返回 { kind: "skills" }；若 rest[0] === "install" && rest[1] 返回 { kind: "skills", installTarget: rest.slice(1).join(" ") }；其余（如 /skills search ...）返回 null 直通服务端。
      * command === "/learn"：仅当 rest.length === 0（裸敲 /learn）时返回 { kind: "learn-sheet" } 打开 SkillsSheet 的 /learn 辅助栏；只要 rest.length > 0（例如 /learn https://... 或 /learn 刚才的部署步骤），必须返回 null 原样作为普通对话消息提交给 Agent 执行！
2. src/components/SkillPopover.tsx：
   * 新增可选 Prop onOpenSkillsSheet?: () => void；在候选列表最底部增加一行 border-t 微字按钮：⚙ 管理与安装技能 (/skills)（onMouseDown 阻止失焦并打开 SkillsSheet）。
3. src/components/MessageItem.tsx：
   * 新增可选 Prop onLearnFromMessage?: () => void；在已完成回答底部的悬停栏（复制、分支 右侧）新增按钮：


{onLearnFromMessage && (
  <button
    type="button"
    onClick={onLearnFromMessage}
    title="让 Hermes 将本轮对话提炼为可复用技能 (/learn)"
    className="inline-flex items-center gap-1 text-[11px] text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 transition-colors"
  >
    <Sparkles className="w-3 h-3" />
    <span>沉淀为技能</span>
  </button>
)}

4. src/components/BotsSheet.tsx：
   * 新增可选 Prop onManageBotSkills?: (botId: string) => void；在每个分身行的编辑按钮旁（或分身编辑页底部）提供 管理技能 快捷动作，一键带 botId 切入 SkillsSheet。
5. src/components/CommandPalette.tsx & src/App.tsx：
   * CommandPalette 根列表加入 技能库管理 (Hermes Skills)...（提示 /skills）；
   * App.tsx 挂载 <SkillsSheet />（接入 skillsEscapeGuardRef 分层 Esc），并在会话 workingDir 变化时静默调用 probe_cwd_skills 按需展示 ProjectSkillsTrustBar。
第三部分：Rust 后端技能管理模块详细实施规范（src-tauri/src/skills.rs）
新建 src-tauri/src/skills.rs，并在 lib.rs 注册以下 10 个命令：fetch_skills_workspace、read_skill_markdown、save_skill_markdown、toggle_skill_enabled、install_external_skill、delete_custom_skill、set_bot_bundled_opt_out、probe_cwd_skills、trust_cwd_skills、reveal_skill_in_finder。
3.1 磁盘沙箱校验、目录递归扫描与 YAML 禁用列表读写（核心实现规范）
//! Hermes 技能库管理：分身隔离扫描、启停切换、SKILL.md 原子读写、官方 CLI 安全扫描安装与项目级技能信任。
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::time::Duration;
use tokio::process::Command;


use crate::bots;
use crate::config::ProfileConfig;


const SKILL_INSTALL_TIMEOUT: Duration = Duration::from_secs(90);


/// 铁律 S3：校验技能目录名与分类名（仅允许小写字母、数字、连字符、下划线）
pub fn validate_skill_segment(raw: &str, field_label: &str) -> Result<String, String> {
    let s = raw.trim();
    if s.is_empty() || s.len() > 64 {
        return Err(format!("{field_label} 长度需在 1 到 64 个字符之间"));
    }
    if !s
        .bytes()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'_')
    {
        return Err(format!(
            "{field_label} 只能包含小写字母、数字、连字符(-)或下划线(_)"
        ));
    }
    Ok(s.to_string())
}


/// 铁律 S3：将传入的相对路径安全解析为位于 `<agent_home>/skills/` 内部的真实 SKILL.md 路径，
/// 拒绝一切 `..`、绝对路径或跳出 `skills_root` 的符号链接！
pub fn resolve_safe_skill_md(
    agent_home: &Path,
    relative_path: &str,
) -> Result<PathBuf, String> {
    let skills_root = agent_home.join("skills");
    let rel = Path::new(relative_path.trim());
    if rel.is_absolute() {
        return Err("不允许传入绝对技能路径".to_string());
    }
    for comp in rel.components() {
        if !matches!(comp, Component::Normal(_)) {
            return Err("非法的技能相对路径".to_string());
        }
    }
    let joined = skills_root.join(rel);
    let target = if joined.file_name().and_then(|n| n.to_str()) == Some("SKILL.md") {
        joined
    } else {
        joined.join("SKILL.md")
    };


    if target.exists() {
        let canon_root = fs::canonicalize(&skills_root)
            .map_err(|e| format!("无法定位技能根目录: {e}"))?;
        let canon_target = fs::canonicalize(&target)
            .map_err(|e| format!("无法解析技能文件路径: {e}"))?;
        if !canon_target.starts_with(&canon_root) {
            return Err("拒绝访问位于主 skills 目录之外的外部链接技能".to_string());
        }
    }
    Ok(target)
}


/// 扫描本机某个分身 `<agent_home>/skills/`（最多 3 层：`skills/<name>/SKILL.md` 或 `skills/<category>/<name>/SKILL.md`）
/// 并结合 `<agent_home>/config.yaml` 中的 `skills.disabled` 列表标记 `enabled`。
///
/// 来源分类判定优先级：
/// 1. 技能目录内含 `.hub_origin` / `.hub.json` / `origin.json` -> `"hub"`
/// 2. 技能目录内含 `.bundled` 或命中 `<agent_home>/skills/.bundled_manifest` -> `"bundled"`
/// 3. 其余位于主 `skills/` 目录下的用户或 Agent 创建技能 -> `"custom"`
3.2 技能启停、安全扫描安装与 Gateway 热刷新协同规则
1. 启停切换（toggle_skill_enabled）：
   * 本机直连节点：优先检测 hermes [-p <bot>] skills enable/disable <skill_name>（若 M0 核实本机 CLI 已提供非交互子命令则直接调用）；否则以行级非破坏方式更新 <agent_home>/config.yaml 中的 skills.disabled: [...] 列表（采用 .dermes-partial 原子替换，绝不损坏 config.yaml 其余段落）。
   * Gateway 热同步（铁律 S6）：一旦磁盘启停、编辑、安装或删除成功，若当前节点活跃引擎为 NativeGatewayTransport，立即对该分身连接调用一次 conn.call("skills.reload", json!({}))（忽略 -32601），使运行态斜杠目录同步刷新！
2. 外部技能安全扫描安装（install_external_skill —— 严守铁律 S2）：
   * Rust 端再次校验 identifier：拒绝空串、拒绝以 - 开头的参数注入、拒绝 clawhub/ 前缀。
   * 调用官方 CLI：


// args: ["-p", bot, "skills", "install", identifier] (default 分身省略 "-p", bot)
// timeout: 90s, kill_on_drop: true, env("HERMES_HOME", hermes_home)

   * 若退出码非 0，将 stderr + stdout 中的安全扫描拦截报告完整返回给前端 SkillsSheet 红色告警栏展示，绝不吞掉扫描详情。
3. 分身精简净空标记（set_bot_bundled_opt_out）：
   * opt_out == true：调用 hermes [-p <bot>] skills opt-out（不带 --remove 以保证安全无损，CLI 不在时直接写入 <agent_home>/.no-bundled-skills 空标记文件）；
   * opt_out == false：调用 hermes [-p <bot>] skills opt-in --sync（移除 .no-bundled-skills 并同步内置技能）。
4. 项目工作目录技能探测与信任（probe_cwd_skills & trust_cwd_skills）：
   * 当传入 working_dir 时（展开 ~/ 后），检查 <working_dir>/.hermes/skills/ 下是否存在 SKILL.md；若存在，可通过 hermes [-p <bot>] skills trust <working_dir> 完成用户显式确认后的信任授权。
第四部分：专项自动化测试与验收标准（AC-S01 ～ AC-S08）
在 src/lib/skills.test.mjs 与 Rust skills::tests 中必须补齐并通过以下 8 项测试：


1. AC-S01（斜杠命令零误拦测试）：断言 /skills 返回打开管理抽屉、/skills install official/research/arxiv 返回预填安装、裸 /learn 返回打开提炼栏；而 /learn https://docs.rs、/plan 重构导航、/github fix #42、/github /tdd 修 bug 全部返回 null 直通对话发送。
2. AC-S02（hermes:// 链接解码与 clawhub/ 拦截测试）：断言 hermes://skill/install?identifier=official%2Fsecurity%2F1password 准确解码为 official/security/1password；断言 clawhub/foo/bar 与 -rf 参数注入均被前后端拒绝。
3. AC-S03（路径穿越与越界删除防御测试）：在 Rust 临时目录构造 ../../outside/SKILL.md 与指向外部目录的软链接，断言 resolve_safe_skill_md 与 delete_custom_skill 100% 拦截报错，外部文件毫发无损。
4. AC-S04（启停状态对 @ 补全的实时过滤测试）：将技能 ascii-art 设为 enabled: false 后，断言 activeSkillsForCompletion 不再包含 ascii-art（@ 浮层零噪音），而 SkillsSheet 切到 已停用 过滤项仍可看到并重新启用。
5. AC-S05（SKILL.md 原子新建、编辑与 Frontmatter 校验测试）：缺少闭合 --- 或非法 name 时保存被拦截；合法内容原子落盘后重新扫描可准确读回 name、category、description，且 description > 60 字时前端给出琥珀色字数提示但不阻断保存。
6. AC-S06（多专家分身技能与 .no-bundled-skills 隔离测试）：在 @coder 作用域下新建技能与开启"拒收新内置"标记，断言文件严格落在 ~/.hermes/profiles/coder/ 下，default 主分身与 @architect 目录不受任何影响。
7. AC-S07（回答悬停「沉淀为技能」防丢草稿测试）：当当前会话草稿槽已有未发文字 "补充说明" 时，点击回答底部的「沉淀为技能」，断言 /learn ... 指令被安全合并而不覆盖原有草稿，且不自动发送消息。
8. AC-S08（跨连接形态诚实裁剪测试）：模拟纯远端 HTTP API 节点（canEditFiles = false, canCliInstall = false, canToggle = false），断言 SkillsSheet 正常展示只读技能列表与 AI 提炼技能 (/learn) 入口，不渲染无效的编辑/删除/Finder 按钮。
第五部分：给 GPT-6.3 Astra 的补充合入提示词
请同时阅读新增的 docs/13-V05-SKILLS-MANAGEMENT.md（技能库管理专项规范），将其与 09 / 10 / 11 / 12 合并执行