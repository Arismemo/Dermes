# Dermes 28：1.2.0 代码包全面审查报告、问题修复清单与待推进阶段（Docs 25–27）执行总纲（GPT-6.3 Astra 专版）

> [原始审查文档](https://docs.google.com/document/d/1FvWRVuHoVZj1j33LGdQY6OsWtVl_gjD_l2nXokZDqTY/edit) · 归档说明（2026-12-29）
>
> 下文记录早期压缩包的审查结果，保留当时的判断和执行顺序。基线 `90d5550` 已完成 Docs 25–27（M32–M39）。本仓库的 `v1.0.0` 标签和该基线均已生成 Cask 预览，实际缺口是 Release 附件和发布后的 Tap 同步。本批保留 1.2.0，补齐 P0 与两项 P2。

文档定位声明：

本文档（Doc 28）基于 hermes-lite-1.2.0.zip（342 个条目，总计 7,064,910 字节）与 hermes-lite-1.0.0.zip（342 个条目，总计 7,061,721 字节）的全仓逐文件比对与跨模块代码走查编写。

本文档同时汇总了上一轮已设计完成但尚未合入代码库的 3 篇精修阶段 Google 设计与实施文档（Docs 25 ～ 27）直达链接，以及本次全仓审查新发现的 P0 ～ P3 工程修复补丁，作为后续驱动 gpt-6.3-astra 串行收口的总控面板。

## 第一部分：上一轮尚未推进的三阶段设计文档直达索引（Docs 25 ～ 27）

经核对 hermes-lite-1.2.0.zip 的 docs/ 目录（当前仅到 24-V095-ONBOARDING-DISCOVERY.md）与 src/、src-tauri/ 源码结构，以下 3 个核心打磨阶段（Milestone 32 ～ Milestone 39） 尚未在代码库中实施。请按顺序点击下方链接打开对应 Google 文档，导出为 Markdown 放入仓库 docs/ 目录后分轮交给 Agent 执行：

| 推荐执行顺序 | 仓库导出目标文件名 | 里程碑 | 设计与实施文档（本地归档） | 核心交付范围 |
| --- | --- | --- | --- | --- |
| 第 1 批 | docs/25-V101-POLISH-I18N.md | M32 – M33 | [25-V101-POLISH-I18N · 正式版无死角收口（全量国际化清零·纯文本代码围栏免误染·发布签名权限门禁）](25-V101-POLISH-I18N.md) | 清零 src/components/ 与 src/hooks/ 残余百余处硬编码中文并接入 coreUi.ts 三语词条；新增 tests/test_i18n_coverage.py CI 静态扫描门禁；新建 codeFence.ts 修复无语言代码块误按 tsx 语法乱染色问题；核验 .app Entitlements 签名与 release.yml。 |
| 第 2 批 | docs/26-V110-VISUAL-DIFF-CRAFT.md | M34 – M36 | [26-V110-VISUAL-DIFF-CRAFT · 视觉光影与工程走查微手感精修](26-V110-VISUAL-DIFF-CRAFT.md) | 暖纸模式侧栏半透明透出 macOS 原生毛玻璃（保留 main 精确色值兼容测试）与 `<dialog>` 统一 130ms 阻尼入场；浅色暖纸自适应暖亚麻代码主题与 >36 行长代码吸顶/DOM 保活限高（兼容 ⌘F 穿透检索）；聊天图片原位缩放检视器 ImageLightboxModal；WalkthroughCard 点击文件名直跳 RollbackSheet 双栏行号 + O(N) 行内词级 Diff；空白输入框按 ↑ 秒改上轮提问；多显示器防悬空窗口几何记忆 window_state.rs。 |
| 第 3 批 | docs/27-V120-PERF-STORAGE-SEARCH.md | M37 – M39 | [27-V120-PERF-STORAGE-SEARCH · 性能与存储检索底座升级](27-V120-PERF-STORAGE-SEARCH.md) | 流式长文"前序已闭合块 React.memo 静态冻结 + 尾部增量解析"streamingBlocks.ts（终态自动合一确保偏移与划词零误差）；Rust 0700/0600 私有分片会话库与 SHA-256 去重媒体池 thread_store.rs（突破 localStorage 5MB 瓶颈并兼容 Playwright Mock）；⌘K 正文与 PASTED 片段全文检索 fullTextSearch.ts 直跳 ⌘F 无损高亮定位。 |

## 第二部分：hermes-lite-1.2.0.zip 实际变更盘点与架构健康度评估

### 2.1 1.0.0 -> 1.2.0 压缩包实际文件变更核对

对比 1.0.0 与 1.2.0 两份归档包的文件清单与字节数：

#### 已完成的小修补：

- src/App.tsx（40,857 B -> 40,654 B）与 src/lib/i18n.ts（44,114 B -> 49,221 B）：已将 App.tsx 顶层残留的硬编码中文（如导出 Toast 按钮、远端读取提示等）迁入 i18n.ts，并在 src/lib/preferences.test.mjs（3,863 B -> 4,870 B）补充了校验；

- src-tauri/src/lib.rs（64,601 B -> 64,962 B）：已补齐 macOS 原生菜单 "dermes-shortcuts"（⌘/）的多语言标题同步；

- CHANGELOG.md、CONTRIBUTING.md、三语 README 以及 package.json / package-lock.json / Cargo.toml / Cargo.lock / tauri.conf.json：已整理发版日志并将版本号字符串替换为 1.2.0。

#### 发现的异常回退：

.github/workflows/release.yml 体积从 1.0.0 的 9,436 字节 骤降至 6,076 字节（与早期 v0.6.1 的 6,076 字节 完全相同），表明在修改发布脚本时出现了版本回退（详见第三部分 P0 项）。

### 2.2 已验证达标的架构与安全底座亮点

#### 清晰的模块边界与克制的体积控制

- Rust 后端（19 个正交模块）：transport.rs 统一调度 native_gateway/（WebSocket /api/ws + CLI 一次性票据）与 hermes/（HTTP /v1/runs、/v1/responses + 纯同步帧解析器 sse.rs）；单文件体积均保持在良性可维护范围。

- React 前端（App.tsx ~700 行 + 14 个领域 Hooks + 28 个纯逻辑库）：单一 `<Composer>` 实例在空态、骨架屏态与会话流态之间保持恒定挂载不卸载；运行时仅依赖 8 个轻量 NPM 包。

#### 纵深安全边界与抗竞态文件系统设计

- WebView 零信任隔离：tauri.conf.json 严格执行 script-src 'self'、阻断外部 img-src 与公网 connect-src，全仓 Rust 零 .eval( 调用；Markdown 远程图片自动降级为外链按钮防追踪像素嗅探；HTTP 客户端全局禁用重定向（Policy::none()）防跨站凭据泄露。

- 抗 TOCTOU 与防软链逃逸：archive.rs 使用 O_DIRECTORY | O_NOFOLLOW + libc::openat(..., O_CREAT | O_EXCL | O_NOFOLLOW, 0o600) 配合 (dev, ino) 收据核验；artifacts.rs 从 / 逐级 symlink_metadata 巡检并拒绝带可执行位（0o111）或敏感目录文件，严格只调只读 qlmanage -p 与 open -R；onboarding.rs 使用 O_NOFOLLOW | O_NONBLOCK 只读解析主机别名并通过固定 AppleScript on run argv 传参，零命令注入面。

- 钥匙串事务回滚与导出熔断（Fail-Closed）：keychain.rs 直接调用 Apple Security.framework（零 argv 泄密），结合 tokio::task::block_in_place 与互斥门控防止阻塞异步流或连环弹窗，且在任一钥匙串节点凭据残缺时由 archive.rs 主动阻断 Markdown 导出以杜绝脱敏漏网。

#### 高覆盖隔离回归体系

src/lib/*.test.mjs（26 套纯逻辑与 SSR 单测）、Rust 协议与沙箱单测，以及 tests/run_all.py 编排的 24 套独立临时 HOME 沙箱 Python/Playwright 回归套件构成严密防线。

## 第三部分：全仓深层代码审查问题清单（P0 ～ P3）与精确修复方案

| 级别 | 所在模块 / 文件 | 问题现象与根因分析 | 精确修复要求 |
| --- | --- | --- | --- |
| P0（发版阻断） | .github/workflows/release.yml | 发布工作流回退至 6,076 字节，丢失 Homebrew Cask 自动生成与 Tap 同步步骤：仓库内 scripts/render_homebrew_cask.py、tests/test_render_homebrew_cask.py 以及三语 README 中的 brew install --cask arismemo/tap/dermes 均在，但 release.yml 回退到了无 dermes.rb 产出的旧版。若直接打 Tag 发版，GitHub Release 会缺失 dermes.rb 且 Homebrew Tap 不会更新。 | 恢复 1.0.0 完整版 release.yml（先 sparse-checkout: scripts -> 下载双架构产物 -> 生成 SHA256SUMS.txt -> 运行 render_homebrew_cask.py 生成 out/dermes.rb -> 一并上传 Release -> 用 credential.helper 无痕条件同步 Arismemo/homebrew-tap），并在 build Job 增加 Entitlements.plist 与 CFBundleURLSchemes 签名校验。 |
| P1（版本规划对齐） | 全仓 6 处版本号文件 & CHANGELOG.md | 版本号超前标为 1.2.0，与实际代码进度错位：当前代码实质为 1.0.0 加上小幅国际化与菜单修补，尚未包含 Doc 26（v1.1.0）与 Doc 27（v1.2.0）的功能。 | 两种推荐路径二选一：• 路径 A（推荐，名实相副）：连续执行完 Doc 25 -> Doc 26 -> Doc 27 后，直接以满血形态发布 v1.2.0；• 路径 B（先发首版）：先合入 Doc 25 及本表 P0/P2 修复，将版本号定为 1.0.1（若未发过公开 Tag 则定为 1.0.0）先行发版，后续再按 1.1.0、1.2.0 递进。 |
| P1（国际化与代码块误染） | src/components/**/*.tsx & src/hooks/**/*.ts | 次级组件与 Hooks 硬编码中文未清零、无语言代码围栏仍误按 tsx 着色：App.tsx 之外的组件文件字节数与 1.0.0 相同，切到英文/日文界面时，MarkdownRenderer 代码块复制钮、ExecutionTrace 审批与工具摘要、MessageItem 插话状态、RollbackSheet、CommandPalette 部分条目及各 Hook 的 Toast 仍显示中文；无语言围栏 `language \|\| "tsx"` 仍会把日志和 ASCII 图染花。 | 完整执行 Doc 25（落地 coreUi.ts、codeFence.ts 与 tests/test_i18n_coverage.py）。 |
| P2（子进程规范与防僵尸进程） | src-tauri/src/lib.rs (reveal_hermes_home_in_finder, open_config_in_editor) | 调用裸 "open" 且未 wait() 回收子进程句柄：artifacts.rs 与 archive.rs 均严格使用 "/usr/bin/open" 并后台 wait 回收，而 lib.rs 中这两处仍使用依赖 PATH 的 std::process::Command::new("open")...spawn() 并直接丢弃 Child，运行期会产生未回收子进程表项。 | 统一封装 spawn_detached_open(args)：固定使用 "/usr/bin/open"，关闭 stdin/stdout/stderr，并通过 tauri::async_runtime::spawn 异步 wait() 回收退出状态（下方附完整修复代码）。 |
| P2（消除重复同步子进程阻塞） | src-tauri/src/lib.rs (system_locale) | 每次读取 BootstrapState 都在异步上下文同步拉起 /usr/bin/defaults 子进程：启动、新增/修改/删除节点均会调用 bootstrap() -> system_locale()，重复同步执行外部命令阻塞 Tokio 工作线程。 | 用 std::sync::OnceLock<Option<String>> 缓存首次读取的操作系统语言结果（下方附完整修复代码）。 |
| P3（存储配额与导出启发式规则） | src/hooks/useThreadStorage.ts & src/lib/exportMarkdown.ts | 1. 本地全量会话仍单键存于 localStorage（5MB 配额瓶颈，多图会话易触发 withoutImages 丢图）；2. exportMarkdown.ts 对含 token: / secret = 的普通技术讨论行会整行替换为 [已隐藏敏感内容]（偏保守安全策略）。 | 第 1 项在执行 Doc 27 时通过 Rust thread_store.rs 彻底根治；第 2 项保持当前高安全默认即可，后续按需精细化右侧值匹配。 |

### 3.1 本次审查新增 P2 项的 Rust 标准修复代码（随 Doc 25 一并合入 src-tauri/src/lib.rs）

system_locale() 进程级 OnceLock 零重复阻塞缓存：

```rust
fn system_locale() -> Option<String> {
    static CACHED: std::sync::OnceLock<Option<String>> = std::sync::OnceLock::new();
    CACHED
        .get_or_init(|| {
            #[cfg(target_os = "macos")]
            if let Ok(output) = std::process::Command::new("/usr/bin/defaults")
                .args(["read", "-g", "AppleLanguages"])
                .stdin(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .output()
            {
                if output.status.success() {
                    if let Some(lang) = String::from_utf8_lossy(&output.stdout)
                        .split(['(', ')', ',', '"'])
                        .map(str::trim)
                        .find(|s| !s.is_empty())
                    {
                        return Some(lang.into());
                    }
                }
            }
            ["LC_ALL", "LC_MESSAGES", "LANG"].iter().find_map(|key| {
                std::env::var(key)
                    .ok()
                    .filter(|s| !s.is_empty() && s != "C" && s != "POSIX")
            })
        })
        .clone()
}
```

/usr/bin/open 绝对路径与无僵尸后台回收辅助函数：

```rust
fn spawn_macos_open(args: impl IntoIterator<Item = std::ffi::OsString>) -> Result<(), String> {
    use std::process::Stdio;
    let mut child = tokio::process::Command::new("/usr/bin/open")
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn(async move {
        let _ = child.wait().await;
    });
    Ok(())
}
```

将 reveal_hermes_home_in_finder、open_config_in_editor 与 open_external_url（macOS 分支）统一改为调用 spawn_macos_open(...)。

## 第四部分：推进至满血 v1.2.0 的三步串行执行手册（可直接复制给 GPT-6.3 Astra）

准备工作：将第一部分表格中的 Doc 25、Doc 26、Doc 27 以及本文档（导出为 docs/28-V120-AUDIT-AND-ROADMAP.md）一并放入仓库 docs/ 目录，然后按以下 3 轮独立会话 依次交给 gpt-6.3-astra 执行：

### 第 1 轮会话指令：执行审查修复 + Doc 25（无死角收口与国际化清零）

请完整阅读 docs/28-V120-AUDIT-AND-ROADMAP.md 与 docs/25-V101-POLISH-I18N.md，在当前代码基线上一次性完成审查问题修复与 Milestone 32 ～ 33：

- 修复 P0 发布流水线回退：检查并恢复 .github/workflows/release.yml 中完整的 scripts/render_homebrew_cask.py 渲染、out/dermes.rb Release 产物上传、HOMEBREW_TAP_TOKEN 无痕条件同步，以及 codesign -d --entitlements - --xml "$app"（校验 com.apple.security.automation.apple-events）和 plutil（校验 CFBundleURLSchemes）步骤；

- 修复 P2 子进程卫生与缓存：按 Doc 28 第 3.1 节，为 src-tauri/src/lib.rs 的 system_locale() 增加 OnceLock 缓存，并将 reveal_hermes_home_in_finder、open_config_in_editor、open_external_url 统一改为固定 /usr/bin/open 绝对路径且异步 wait() 回收子进程；

- 落地 Doc 25 全量收口：新建 src/lib/strings/coreUi.ts 清零 src/components/**/*.tsx 与 src/hooks/**/*.ts 全部残余用户可见硬编码中文（默认 zh-CN 保持逐字一致），新增 tests/test_i18n_coverage.py 加入 tests/run_all.py；新建 src/lib/codeFence.ts 修复无语言/纯文本代码块误按 "tsx" 染色问题；修复 tests/run_all_selftest.py 对 Z 僵尸态子进程的跨环境判定。

- 跑通 cargo check --all-targets、cargo test、npm test、npx tsc --noEmit && npm run build 与 python3 tests/run_all.py 全绿后原子提交。

### 第 2 轮会话指令：执行 Doc 26（视觉光影与工程走查微手感精修）

请完整阅读 docs/26-V110-VISUAL-DIFF-CRAFT.md，严格遵守铁律 V1 ～ V8，串行执行 Milestone 34 → Milestone 35 → Milestone 36：落地暖纸模式侧栏半透明毛玻璃透光（保留 main 精确色值）与 `<dialog>` 阻尼入场、浅色暖纸自适应代码表面与 >36 行 DOM 保活吸顶折叠、`<main>` 外层 ImageLightboxModal.tsx 原位图片缩放、WalkthroughCard 文件点击直跳 RollbackSheet 双栏行号 + wordDiff.ts 行内词级高亮、空白输入框按 ↑ 秒改上一轮提问、以及带多显示器交集自愈校验的 src-tauri/src/window_state.rs。全部新增文案必须同步写入三语字典并通过 test_i18n_coverage.py，全套测试门禁通过后原子提交。

### 第 3 轮会话指令：执行 Doc 27（性能与存储检索底座升级，正式封板 v1.2.0）

请完整阅读 docs/27-V120-PERF-STORAGE-SEARCH.md，严格遵守铁律 S1 ～ S8，串行执行 Milestone 37 → Milestone 38 → Milestone 39 正式封板 Dermes v1.2.0：落地围栏与表格感知的流式闭合块静态冻结器 src/lib/streamingBlocks.ts（终态自动合一）、0700/0600 权限与 SHA-256 图片内容寻址去重的 Rust 私有分片会话库 src-tauri/src/thread_store.rs（含旧 localStorage 自动迁移与 Playwright Mock 双模兼容）、以及 src/lib/fullTextSearch.ts 驱动的 ⌘K 消息正文/PASTED 全文检索直跳 ⌘F 自动着亮滚入视口中央。对齐全仓 6 处版本号为 1.2.0 并整理 CHANGELOG.md，跑通全套 cargo test、npm test、npm run build 与 python3 tests/run_all.py 全部绿灯后输出最终 v1.2.0 封板报告。
