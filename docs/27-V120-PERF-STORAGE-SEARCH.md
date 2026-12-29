# Dermes 27：v1.2.0 性能与存储检索底座升级（流式已闭合块静态冻结渲染 · Rust 私有分片会话库突破 5MB 限制 · ⌘K 全文检索直跳 ⌘F 高亮定位）详细设计与实施文档（GPT-6.3 Astra 专版）

[Google Docs 原文](https://docs.google.com/document/d/1cMl_SqqBJd_jWg_vUOdx0uy3r9InGcC_LGdBv7SE2P8/edit)

## 阶段定位与前置基线声明：

1. 本文档（Doc 27）承接《Dermes 25：v1.0.1 正式版无死角收口》与《Dermes 26：v1.1.0 视觉光影与工程走查微手感精修》，定义 Dermes v1.2.0（Milestone 37 ～ Milestone 39） 的渲染帧率、本地存储容量与跨会话全文检索底座升级规范。
2. 前置门禁硬要求：必须在 v1.1.0 全量验收通过后启动本阶段施工；新增文案全部写入 src/lib/strings/ 三语词条库并通过 tests/test_i18n_coverage.py。
3. 核心使命：在主界面保持 0 新增常驻控件 的前提下，彻底消除超长流式回复后半程的全量 Markdown 重解析开销，解除 WebKit localStorage 5MB 配额导致的历史多模态附图丢失瓶颈，并让 ⌘K 命令面板进化为"搜一句话直跳会话并自动唤起 ⌘F 无损高亮定位"的全量记忆中枢。

## 0. v1.2.0 专属八条防越界与防回归铁律（Guardrails S1 ～ S8）
gpt-6.3-astra 在实施本阶段时，必须无条件遵守以下 8 条铁律：

1. 铁律 S1（流式分块仅限无内联插话的 streaming 阶段、终态 100% 合一令）：
   * "前序已闭合块静态冻结 + 尾部活跃块增量解析"优化仅当 message.status === "streaming" && inline.length === 0 && !contentHasReferenceDefinitions(content) 时启用！
   * 一旦回答含有内联插话锚点（inline.length > 0，依赖 placeAdditions 对整棵 HAST 树的全局字符偏移计算）、含有 [ref]: url 跨段引用链接定义，或回答进入终态（done | incomplete | cancelled | error），必须立即回退为单一完整的 <MarkdownRenderer>！这保证了终态下的 PlanAnnotation 块偏移、跨段鼠标划词引用（SelectionQuoteToolbar）与内联插话位置 100% 零偏差。
2. 铁律 S2（围栏、列表与表格跨行语义绝对不误切令）：
   * 切分流式 Markdown 已闭合块时，必须维护严格的代码围栏状态机（支持 3 个及以上反引号 或 3 个及以上波浪号 嵌套闭合）、连续表格块保活与缩进列表连续性：在代码围栏尚未闭合、表格仍在续写下一行 | ... |、或紧邻非空行时，绝不允许在内部切刀！且尾部最后一块（无论是否后跟换行）永远留作活跃增量块（tail）。
3. 铁律 S3（Rust 私有分片会话库 0700 / 0600 权限与 O_NOFOLLOW 沙箱令）：
   * 本地分片会话库固定存放在 ~/.config/dermes/threads/（测试环境下跟随 XDG_CONFIG_HOME / HOME 沙箱隔离），目录权限强制 0700，所有分片 JSON（<id>.json）与去重附图文件（media/<sha256>.dat）权限强制 0600，所有读写打开操作均带 O_NOFOLLOW 拒绝符号链接穿越。
   * 单张附图持久化上限对齐 4 MB，总媒体缓存目录超过 256 MB 时在启动后台按最久未引用（LRU）温和淘汰旧图片，绝不阻塞启动或丢弃文字历史。
4. 铁律 S4（localStorage 无损平滑迁移与 Playwright 纯前端 Mock 双模兼容令）：
   * 真实 Tauri 运行时：首次启动若 Rust load_thread_store 为空而 WebView localStorage.dermes_threads_v1 存在旧历史，前端自动调用一次 import_legacy_threads 原子迁入 Rust 分片库；同时每次会话增删改后，仍在 localStorage.dermes_threads_v1 同步维护一份去除了 images Base64 的轻量无图摘要镜像。
   * 纯浏览器 Mock 测试环境：当 invoke("load_thread_store") 未被 Mock（返回 undefined 或抛错）时，useThreadStorage 无缝退回 localStorage 原有逻辑——这与"轻量镜像"双保险结合，确保 tests/editorial_craft_browser.py L167（JSON.parse(localStorage.dermes_threads_v1).length === 1）及全部 25+ 套既有测试 100% 零改动通过！
5. 铁律 S5（会话删除与分组删除的磁盘物理擦除令）：
   * 当用户在侧栏删除某条会话或整组 branchGroupId 改写变体时，除了从内存状态和 localStorage 镜像移除外，必须调用 Rust delete_thread_shards 物理删除对应的 <id>.json 分片，并异步清理引用计数归零的 media/<sha256>.dat 图片文件，不留隐私残影。
6. 铁律 S6（⌘K 全文检索"命令与标题绝对优先"排序兼容令）：
   * 在 CommandPalette.tsx 输入查询词时，结果排序优先级必须严格固定为：
① 匹配的面板命令与模型项 → ② 标题匹配的会话项（跳转对话：{title}） → ③ 消息正文 / PASTED 片段全文命中项（仅在查询词有效长度 >= 2 且该会话未已在标题匹配中出现时追加，最多展示 10 条）。
   * 这确保了 tests/session_browser.py（如搜索 "Palette 18" 校验首项高亮与滚动条位置）与 tests/compute_browser.py（搜索 "开始" 精确匹配 "跳转对话：开始"）100% 不受任何排序干扰！
7. 铁律 S7（全文检索命中直跳 ConversationFindBar 无损着亮且不抢夺键盘阅读流令）：
   * 从 ⌘K 选中一条"正文命中"会话后：先关闭 CommandPalette 并打开目标会话；待目标会话消息挂载完成（本地会话当帧、远端未缓存会话待 reading === false）后，自动通过 findRef.current?.openWithQuery(matchedNeedle, { stealFocus: false }) 打开右上角 ConversationFindBar 填入关键词、用 CSS.highlights 高亮并滚到首处命中位置，用户可直接阅读、按 ⌘G 跳下一处或按 Esc 收起查找条。
8. 铁律 S8（全文检索脱敏与零工作区外部文件索引令）：
   * 全文检索与摘要切片只扫描会话消息中的可见 content 与 pastedSnippets[].content（剥离 <attached_file> / <context_*> / <pasted_text> 包装标签），单次检索扫描总耗时上限控制在 12ms 以内。

## 第一部分：流式长文"已闭合块静态冻结 + 尾部增量解析"实现（Milestone 37）

### 1.1 新建围栏与表格感知的流式分块器：src/lib/streamingBlocks.ts（完整可编译源码）
````ts
const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})/;
const REF_DEF_RE = /^ {0,3}\[[^\]]+\]:\s*\S+/m;
const TABLE_ROW_RE = /^ {0,3}\|/;
const LIST_OR_QUOTE_RE = /^(?: {0,3}(?:[-*+]|\d+[.)]|>)\s|\s{2,}\S)/;

/**
 * 判断流式文本是否包含引用式链接/图片定义（如 `[ref]: https://...`）。
 * 若包含则不切块，交由单棵 ReactMarkdown 统一解析引用表。
 */
export function hasReferenceDefinitions(content: string): boolean {
  return REF_DEF_RE.test(content);
}

export interface StreamingSplitResult {
  /** 前序已经彻底闭合、后续 delta 绝不会再改变其 AST 结构的稳定 Markdown 块列表 */
  frozenBlocks: string[];
  /** 末尾仍在生长的活跃块（始终非空，除非全文为空） */
  activeTail: string;
}

/**
 * 将正在流式增长的 Markdown 文本安全切分为 `frozenBlocks` + `activeTail`。
 * 切分点（Split Boundary）必须同时满足：
 * 1. 当前不在任何未闭合的 ``` 或 ~~~ 代码围栏内部；
 * 2. 遇到至少一个完整空行（`\n\n`）；
 * 3. 空行前后的块不属于连续的 GFM 表格，也不属于缩进续接的子列表（缩进 >= 2 空格）；
 * 4. 最后一个块永远保留在 `activeTail` 中不提前冻结，防止下一帧紧跟列表子项或引用续行。
 */
export function splitStreamingMarkdownBlocks(content: string): StreamingSplitResult {
  if (!content || content.length < 240 || hasReferenceDefinitions(content)) {
    return { frozenBlocks: [], activeTail: content };
  }

  const lines = content.split("\n");
  const blocks: string[] = [];
  let buf: string[] = [];
  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    buf.push(line);

    const fenceMatch = FENCE_OPEN_RE.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      const ch = marker[0] as "`" | "~";
      if (!fenceChar) {
        fenceChar = ch;
        fenceLen = marker.length;
      } else if (
        ch === fenceChar &&
        marker.length >= fenceLen &&
        line.trim() === marker
      ) {
        fenceChar = null;
        fenceLen = 0;
      }
      continue;
    }

    if (fenceChar) continue;

    // 当前行为空行，且下一行非空且不是缩进子块、也不是表格续行时，才可作为候选块边界
    if (line.trim() === "" && i + 1 < lines.length) {
      const nextLine = lines[i + 1];
      if (nextLine.trim() === "") continue;

      const prevNonEmpty =
        [...buf]
          .reverse()
          .find((l) => l.trim().length > 0) ?? "";
      const inTable = TABLE_ROW_RE.test(prevNonEmpty) && TABLE_ROW_RE.test(nextLine);
      const indentedContinuation = /^\s{2,}\S/.test(nextLine) && LIST_OR_QUOTE_RE.test(prevNonEmpty);

      if (!inTable && !indentedContinuation) {
        blocks.push(buf.join("\n"));
        buf = [];
      }
    }
  }

  if (buf.length > 0) {
    blocks.push(buf.join("\n"));
  }

  if (blocks.length <= 1) {
    return { frozenBlocks: [], activeTail: content };
  }

  // 铁律 S2：除末尾正在生长的最后一块外，倒数第二块若为列表头也保留合并到 activeTail，防跨空行松散列表被拆断
  let freezeEnd = blocks.length - 1;
  if (freezeEnd > 0 && LIST_OR_QUOTE_RE.test(blocks[freezeEnd].trimStart())) {
    freezeEnd -= 1;
  }

  if (freezeEnd <= 0) {
    return { frozenBlocks: [], activeTail: content };
  }

  return {
    frozenBlocks: blocks.slice(0, freezeEnd),
    activeTail: blocks.slice(freezeEnd).join("\n"),
  };
}
````

### 1.2 MessageItem.tsx 中的零重绘流式挂载方式
在 MessageItem.tsx 中定义 const FrozenMarkdownChunk = React.memo(({ text }: { text: string }) => <MarkdownRenderer content={text} />);：

   * 当 message.status === "streaming" && inline.length === 0 时，调用 splitStreamingMarkdownBlocks(message.content)：
   * 若 frozenBlocks.length === 0，直接渲染单个 <MarkdownRenderer content={message.content} />；
   * 若 frozenBlocks.length > 0，依次渲染 frozenBlocks.map((chunk, idx) => <FrozenMarkdownChunk key={idx} text={chunk} />) + 尾部 <MarkdownRenderer key="tail" content={activeTail} />（前序已闭合的数十段文字、大表格与长代码块在后续几百次 RAF 吐字中 0 次重新解析、0 次 Prism 重新分词！）；
   * 一旦 message.status !== "streaming" 或用户发出了内联插话（inline.length > 0），立即渲染单一完整的 <AnswerBody />，终态 DOM 与之前 100% 相同！

## 第二部分：Rust 私有分片会话库突破 localStorage 5MB 上限（Milestone 38）

### 2.1 分片目录拓扑结构（~/.config/dermes/threads/）
```text
~/.config/dermes/
├── config.toml                   (0600 节点配置)
├── window-state.json             (0600 窗口几何记忆)
└── threads/                      (0700 私有分片会话库)
├── shards/                   (0700 按会话 ID 独立原子落盘，改一条只写一个几 KB 文件)
│   ├── th_a1b2c3d4.json      (0600 会话完整消息结构，图片字段替换为 "dermes-media://")
│   └── canonical_local_default.json
└── media/                    (0700 内容寻址去重多模态图片池，改写分支共享同一附图 0 重复占用)
└── 8f3c...e91a.dat       (0600 Data URL 文本，单文件上限 4MB)

```

### 2.2 新建 Rust 原子分片存储模块：`src-tauri/src/thread_store.rs`（核心架构源码）

```rust
//! 本地会话与多模态附图的 0700/0600 私有分片持久化库，彻底解除 WebView localStorage 5MB 配额瓶颈。
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};

const MEDIA_SCHEME: &str = "dermes-media://";
const MAX_SINGLE_MEDIA_BYTES: usize = 4 * 1024 * 1024;
const MAX_SHARD_BYTES: u64 = 8 * 1024 * 1024;

pub fn store_root_dir() -> PathBuf {
    crate::config::config_file_path()
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join("threads")
}

fn shard_file_key(thread_id: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(thread_id.as_bytes());
    let digest = hex_of(&hasher.finalize()[..12]);
    let prefix: String = thread_id
        .chars()
        .take(24)
        .map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '-' { c } else { '_' })
        .collect();
    format!("{prefix}_{digest}.json")
}

fn hex_of(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

fn ensure_private_dir(dir: &Path) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| format!("无法创建会话存储目录: {e}"))?;
    let meta = fs::symlink_metadata(dir).map_err(|e| e.to_string())?;
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return Err("会话存储目录不能是符号链接".into());
    }
    let _ = fs::set_permissions(dir, fs::Permissions::from_mode(0o700));
    Ok(())
}

fn atomic_write_private(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = path.parent().ok_or("无效路径")?;
    ensure_private_dir(parent)?;
    let tmp = parent.join(format!(
        ".tmp.{}.{}",
        std::process::id(),
        path.file_name().and_then(|n| n.to_str()).unwrap_or("shard")
    ));
    {
        let mut f = OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW)
            .open(&tmp)
            .map_err(|e| format!("写入临时分片失败: {e}"))?;
        f.write_all(bytes)
            .and_then(|_| f.sync_all())
            .map_err(|e| format!("落盘分片失败: {e}"))?;
    }
    fs::rename(&tmp, path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("原子替换分片失败: {e}")
    })
}

fn read_no_follow(path: &Path, max_bytes: u64) -> Option<Vec<u8>> {
    let meta = fs::symlink_metadata(path).ok()?;
    if meta.file_type().is_symlink() || !meta.is_file() || meta.len() > max_bytes {
        return None;
    }
    let mut f = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW)
        .open(path)
        .ok()?;
    let mut buf = Vec::with_capacity(meta.len() as usize);
    f.read_to_end(&mut buf).ok()?;
    Some(buf)
}

/// 将单条会话 JSON 中的 `data:image/...` 提取存入 `media/<sha256>.dat` 并替换为 `dermes-media://<sha256>`
pub fn save_thread_in(root: &Path, mut thread: Value) -> Result<(), String> {
    let id = thread
        .get("id")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .ok_or("会话缺少有效 id")?
        .to_owned();

    let shards_dir = root.join("shards");
    let media_dir = root.join("media");
    ensure_private_dir(&shards_dir)?;
    ensure_private_dir(&media_dir)?;

    if let Some(messages) = thread.get_mut("messages").and_then(Value::as_array_mut) {
        for msg in messages {
            let Some(images) = msg.get_mut("images").and_then(Value::as_array_mut) else {
                continue;
            };
            for img in images {
                let Some(raw) = img.as_str() else { continue };
                if raw.starts_with("data:image/") && raw.len() <= MAX_SINGLE_MEDIA_BYTES {
                    let mut hasher = Sha256::new();
                    hasher.update(raw.as_bytes());
                    let hash = hex_of(&hasher.finalize());
                    let media_path = media_dir.join(format!("{hash}.dat"));
                    if !media_path.exists() {
                        atomic_write_private(&media_path, raw.as_bytes())?;
                    }
                    *img = Value::String(format!("{MEDIA_SCHEME}{hash}"));
                }
            }
        }
    }

    let payload = serde_json::to_vec(&thread).map_err(|e| e.to_string())?;
    atomic_write_private(&shards_dir.join(shard_file_key(&id)), &payload)
}

/// 读取全部本地分片会话并水合还原 `dermes-media://<sha256>` 图片引用
pub fn load_all_threads_in(root: &Path) -> Vec<Value> {
    let shards_dir = root.join("shards");
    let media_dir = root.join("media");
    let Ok(entries) = fs::read_dir(&shards_dir) else {
        return Vec::new();
    };
    let mut threads = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        let Some(bytes) = read_no_follow(&path, MAX_SHARD_BYTES) else {
            continue;
        };
        let Ok(mut thread) = serde_json::from_slice::<Value>(&bytes) else {
            continue;
        };
        if let Some(messages) = thread.get_mut("messages").and_then(Value::as_array_mut) {
            for msg in messages {
                let Some(images) = msg.get_mut("images").and_then(Value::as_array_mut) else {
                    continue;
                };
                images.retain_mut(|img| {
                    let Some(s) = img.as_str() else { return false };
                    let Some(hash) = s.strip_prefix(MEDIA_SCHEME) else {
                        return s.starts_with("data:image/");
                    };
                    if hash.len() != 64 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
                        return false;
                    }
                    let media_path = media_dir.join(format!("{hash}.dat"));
                    let Some(raw) = read_no_follow(&media_path, MAX_SINGLE_MEDIA_BYTES as u64) else {
                        return false;
                    };
                    let Ok(data_url) = String::from_utf8(raw) else {
                        return false;
                    };
                    *img = Value::String(data_url);
                    true
                });
            }
        }
        threads.push(thread);
    }
    threads.sort_by_key(|t| std::cmp::Reverse(t.get("updatedAt").and_then(Value::as_i64).unwrap_or(0)));
    threads
}

/// 删除指定 ID 集合的会话分片，并回收不再被任何剩余分片引用的孤儿图片文件
pub fn delete_threads_in(root: &Path, ids: &[String]) -> Result<(), String> {
    let shards_dir = root.join("shards");
    for id in ids {
        let p = shards_dir.join(shard_file_key(id));
        if fs::symlink_metadata(&p).is_ok() {
            let _ = fs::remove_file(&p);
        }
    }
    gc_orphan_media_in(root);
    Ok(())
}

pub fn gc_orphan_media_in(root: &Path) {
    let shards_dir = root.join("shards");
    let media_dir = root.join("media");
    let Ok(shard_entries) = fs::read_dir(&shards_dir) else { return };
    let mut referenced = HashSet::new();
    for entry in shard_entries.flatten() {
        let Some(bytes) = read_no_follow(&entry.path(), MAX_SHARD_BYTES) else { continue };
        let Ok(text) = std::str::from_utf8(&bytes) else { continue };
        for part in text.split(MEDIA_SCHEME).skip(1) {
            if part.len() >= 64 && part[..64].bytes().all(|b| b.is_ascii_hexdigit()) {
                referenced.insert(format!("{}.dat", &part[..64]));
            }
        }
    }
    let Ok(media_entries) = fs::read_dir(&media_dir) else { return };
    for entry in media_entries.flatten() {
        let fname = entry.file_name().to_string_lossy().into_owned();
        if fname.ends_with(".dat") && !referenced.contains(&fname) {
            let _ = fs::remove_file(entry.path());
        }
    }
}
```

### 2.3 前端 useThreadStorage.ts 增量脏会话同步与双模兼容策略
   * 在 useThreadStorage.ts 中维护 lastSavedTimestampsRef = useRef<Map<string, number>>(new Map())：
   * 每次防抖写盘时，只挑出 thread.updatedAt !== lastSavedTimestampsRef.current.get(thread.id) 的变更分片（通常只有当前正在聊的 1 条会话！）调用 invoke("save_thread_shards", { threads: dirtyBatch })，把原本每次序列化几 MB 全量会话数组的主线程开销直接降为 单条会话几 KB 的 O(1) 写入！
   * 同时保留 localStorage.setItem(STORAGE_KEY, JSON.stringify(withoutImages(threads))) 轻量无图镜像，既作为极端恢复兜底，又保证所有读取 localStorage.dermes_threads_v1 的既有 Playwright 回归套件 100% 零改动通过！

## 第三部分：⌘K 会话正文全文检索与直跳 ⌘F 无损高亮定位（Milestone 39）

### 3.1 新建有界正文检索与上下文摘要提取库：src/lib/fullTextSearch.ts（完整可编译源码）
````ts
import type { ChatThread } from "../types.ts";

export interface ThreadContentHit {
  thread: ChatThread;
  /** 命中的单行前后文摘要（如 "…排查 BCM89586 VLAN 丢包根因…"） */
  snippet: string;
  /** 用于跳转后自动传入 ConversationFindBar 着亮的精确搜索词 */
  matchedQuery: string;
}

const WRAPPER_TAG_SPLIT_RE =
  /<(?:context_(?:ref|file|folder|git_diff)|attached_file|pasted_text|quoted_excerpt|inline_plan_annotations|planning_mode_constraint)\b/i;

function visibleMessageBody(raw: string): string {
  return raw.split(WRAPPER_TAG_SPLIT_RE, 1)[0] ?? "";
}

function buildExcerptAround(text: string, hitIndex: number, needleLen: number): string {
  const flat = text.replace(/\s+/g, " ");
  const radius = 34;
  const start = Math.max(0, hitIndex - radius);
  const end = Math.min(flat.length, hitIndex + needleLen + radius);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < flat.length ? "…" : "";
  return `${prefix}${flat.slice(start, end).trim()}${suffix}`;
}

/**
 * 在候选会话列表中做有界正文与 PASTED 片段全文检索（严守铁律 S6 & S8）：
 * - 查询词 < 2 个字符或以 "/" 开头时返回空数组；
 * - 自动排除已经在"标题匹配"中命中的 excludeThreadIds，避免同一会话重复出现两次；
 * - 倒序优先匹配会话中较新的消息，最多返回 limit (默认 10) 条，单次扫描设字符预算上限防卡顿。
 */
export function searchThreadBodies(params: {
  threads: ChatThread[];
  rawQuery: string;
  excludeThreadIds: ReadonlySet<string>;
  limit?: number;
  maxScannedChars?: number;
}): ThreadContentHit[] {
  const needle = params.rawQuery.trim();
  if (needle.length < 2 || needle.startsWith("/")) return [];

  const lowNeedle = needle.toLowerCase();
  const limit = params.limit ?? 10;
  const budgetLimit = params.maxScannedChars ?? 1_500_000;
  let scannedChars = 0;
  const hits: ThreadContentHit[] = [];

  for (const thread of params.threads) {
    if (params.excludeThreadIds.has(thread.id)) continue;
    if (!thread.messages || thread.messages.length === 0) continue;

    let matchedSnippet: string | null = null;
    for (let i = thread.messages.length - 1; i >= 0; i--) {
      const msg = thread.messages[i];
      const candidates: string[] = [visibleMessageBody(msg.content)];
      if (msg.pastedSnippets) {
        for (const p of msg.pastedSnippets) {
          if (p.content) candidates.push(p.content);
        }
      }

      for (const raw of candidates) {
        if (!raw) continue;
        const flat = raw.replace(/\s+/g, " ");
        scannedChars += flat.length;
        const pos = flat.toLowerCase().indexOf(lowNeedle);
        if (pos !== -1) {
          matchedSnippet = buildExcerptAround(flat, pos, lowNeedle.length);
          break;
        }
        if (scannedChars >= budgetLimit) break;
      }
      if (matchedSnippet || scannedChars >= budgetLimit) break;
    }

    if (matchedSnippet) {
      hits.push({
        thread,
        snippet: matchedSnippet,
        matchedQuery: needle,
      });
      if (hits.length >= limit) break;
    }
    if (scannedChars >= budgetLimit) break;
  }

  return hits;
}
````

### 3.2 CommandPalette.tsx 与 ConversationFindBar.tsx 直跳高亮衔接规范
1. 扩展 ConversationFindBar.tsx 的 FindHandle：

````ts
export interface FindHandle {
  isOpen: () => boolean;
  open: () => void;
  /** 打开查找条并预设查询词高亮首处命中；stealFocus=false 时不抢走主舞台滚动/键盘焦点 */
  openWithQuery: (initialQuery: string, options?: { stealFocus?: boolean }) => void;
  close: () => void;
  step: (delta: 1 | -1) => void;
}
````

2. CommandPalette.tsx 与 App.tsx 联动：
   * CommandPaletteProps 的 onSelectThread 升级为 (id: string, highlightQuery?: string) => void。
   * 在 CommandPalette 搜索态（trimmedQuery.length >= 2）下，先列出命令匹配项与标题匹配的会话（id: "thread-" + t.id），随后调用 searchThreadBodies 追加正文命中项（id: "body-hit-" + hit.thread.id，主标题显示会话标题，副标题/hint 显示带命中上下文的 hit.snippet）。
   * 点击或回车选中正文命中项时，App.tsx 调用 openThread(thread) 并记录 pendingFindQueryRef.current = { threadId: thread.id, query: highlightQuery }；在 useLayoutEffect 中一旦检测到 activeThreadId === pending.threadId && !reading && currentMessages.length > 0，立即执行 findRef.current?.openWithQuery(pending.query, { stealFocus: false }) 并清空 pendingFindQueryRef！

## 第四部分：12 项验收标准（AC-V120-01 ～ AC-V120-12）
1. AC-V120-01（流式分块边界安全性）：streamingBlocks.test.mjs 验证：含未闭合 ```rust 或 ~~~~ 围栏、多行 GFM 表格、缩进子列表与 [ref]: url 引用定义的流式文本绝不在块内误切；前序已闭合段落稳定落在 frozenBlocks 中。
2. AC-V120-02（流式期间前序块零重绘与终态 DOM 合一）：流式注入 30 段带代码块的回答时，前序已闭合段落的 DOM 节点引用在后续 text_delta 帧中保持稳定不重建；回答 completed 后切回单一 .assistant-prose 容器，跨段划词引用、方案逐段批注与内联插话位置 100% 准确。
3. AC-V120-03（Rust 分片存储 0700 / 0600 权限与去重附图水合）：在 Rust 单测中保存含 2 张 Base64 截图的会话，断言 threads/ 与 shards/、media/ 权限为 0700，分片 JSON 与 .dat 权限为 0600，分片 JSON 内图片已转为 dermes-media://<sha256>，且 load_all_threads_in 读回后完整还原原始 data:image/...。
4. AC-V120-04（突破 5MB 多会话大图持久化）：连续创建总附图体积超过 12 MB 的多条本地会话并重载，所有会话文字与历史附图 100% 完整保留无丢失。
5. AC-V120-05（原位改写分支共享附图零重复落盘）：对带截图的会话派生分支或改写后续提问，media/ 目录下相同 SHA-256 的图片仅存 1 份 .dat 文件。
6. AC-V120-06（删除会话同步物理擦除分片与孤儿图片回收）：删除会话（或整组 branchGroupId 兄弟变体）后，对应的 shards/*.json 与无其他引用的 media/*.dat 被立即物理删除。
7. AC-V120-07（旧版 localStorage 自动迁移与既有 Playwright Mock 100% 兼容）：首次启动自动将 localStorage 既有会话导入分片库；在纯前端 Mock 测试中（含 editorial_craft_browser.py L167）全部断言原样通过。
8. AC-V120-08（⌘K 全文搜索排序不干扰标题与命令检索）：在 ⌘K 输入 "Palette 18" 或 "开始" 时，标题命中项依然排在正文命中项之前，session_browser.py 与 compute_browser.py 100% 零改动通过。
9. AC-V120-09（⌘K 检索消息正文与 PASTED 日志片段）：当会话标题为 "日常排障"、而第 4 轮回答或 PASTED 折叠卡片内部包含 "BCM89586" 时，在 ⌘K 输入 "BCM89586" 准确列出该会话及前后文摘要。
10. AC-V120-10（⌘K 正文命中回车直跳 ⌘F 自动高亮滚入视野）：在另一会话中按 ⌘K 搜索 "BCM89586" 并回车跳转后，自动切入目标会话、右上角 ConversationFindBar 自动填入 "BCM89586" 显示 1/N 并将命中段落滚入视口中央高亮。
11. AC-V120-11（全量三语静态门禁与文档版本对齐）：python3 tests/test_i18n_coverage.py 与 python3 tests/test_docs.py（全仓六处版本对齐 1.2.0）全部通过。
12. AC-V120-12（全套 CI 门禁大满贯）：新增 streamingBlocks.test.mjs、fullTextSearch.test.mjs、thread_store.rs 单测与 tests/perf_storage_search_browser.py（登记入 tests/run_all.py），cargo test、npm test、npx tsc --noEmit && npm run build 与 python3 tests/run_all.py 全数通过。

## 第五部分：直接复制给 GPT-6.3 Astra 的启动提示词
将本文档导出保存为仓库内的 docs/27-V120-PERF-STORAGE-SEARCH.md 后，在 v1.1.0 验收完成后直接复制以下指令发给 gpt-6.3-astra：v1.1.0 视觉光影与走查微手感精修已验收通过。现在请完整阅读 docs/27-V120-PERF-STORAGE-SEARCH.md，严格遵守第 0 节的 8 条铁律（S1 ～ S8），串行执行 Milestone 37 → Milestone 38 → Milestone 39 交付 Dermes v1.2.0 性能与存储检索底座升级：

1. M37（流式长文前序闭合块静态冻结渲染）：新建 src/lib/streamingBlocks.ts（实现代码围栏、表格与缩进列表感知的 splitStreamingMarkdownBlocks），在 MessageItem.tsx 仅针对 status === "streaming" && inline.length === 0 的消息用 React.memo 冻结前序已闭合块、每帧仅重解析 activeTail，进入终态或出现内联插话时立即切回单一完整 <MarkdownRenderer> 确保偏移与划词 100% 零偏差；
2. M38（Rust 私有分片会话库与去重媒体池）：新建 src-tauri/src/thread_store.rs（~/.config/dermes/threads/{shards,media}，0700 / 0600 权限 + O_NOFOLLOW 保护 + SHA-256 内容寻址图片拆离与孤儿图片 GC），在 useThreadStorage.ts 实现按 updatedAt 脏会话增量落盘、首次启动自动迁移 localStorage 旧历史，并保留无图轻量镜像及纯前端 Mock 回退以 100% 兼容现有全部 Playwright 测试；
3. M39（⌘K 会话正文全文检索直跳 ⌘F 无损高亮定位）：新建 src/lib/fullTextSearch.ts，在 CommandPalette.tsx 保持"命令 -> 标题命中 -> 正文与 PASTED 片段命中"严格优先级排序，扩展 ConversationFindBar.tsx 的 FindHandle.openWithQuery，实现从 ⌘K 选中正文命中项后自动跳转会话并唤起 ⌘F 着亮滚入视口中央，将全仓六处版本号更新至 1.2.0 并记录 CHANGELOG.md。

所有新增文案必须同步写入 zh / en / ja 三语字典并通过 test_i18n_coverage.py。补齐 streamingBlocks.test.mjs、fullTextSearch.test.mjs、thread_store.rs 单测与 tests/perf_storage_search_browser.py（加入 tests/run_all.py），完整跑通 cargo check --all-targets、cargo test、npm test、npx tsc --noEmit && npm run build 与 python3 tests/run_all.py，核验 AC-V120-01 ～ AC-V120-12 全部通过后提交汇报。
