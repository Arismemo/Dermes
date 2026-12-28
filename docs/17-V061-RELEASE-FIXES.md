Dermes 17：v0.6.1 发版前实机收口修复与验收规范（GPT-6.3 Astra 专版）
文档定位与基线声明：


1. 本文档（Doc 17）是对 hermes-lite-0.6.0（已完成 Docs 09 ～ 16 全部 M0 ～ M11 里程碑）进行深度全量源码审计后形成的发版前收口补丁规范（Milestone 12 / v0.6.1）。
2. 核心原则：严禁重构现有稳定架构、严禁改动任何 UI 布局或新增视觉元素；仅针对 非登录 SSH 远端环境兼容性、新建会话思考强度回退、归档实时配置脱敏、原生快捷键菜单对齐 共 5 项实机隐患（BUG-601 ～ BUG-605） 实施最小微创修复，并补齐对应回归测试。
0. 代码审计缺陷总表（BUG-601 ～ BUG-605）
编号
	级别
	涉及文件与位置
	实机触发根因
	收口修复目标
	BUG-601
	P1
	src-tauri/src/native_gateway.rs (remote_attach, L179-193)src-tauri/src/skills/cli.rs (ssh, L157-168)src-tauri/src/workspace_refs/ssh.py (git, L127)
	ssh -T host '<script>' 属于非登录非交互 Shell，不加载 .zshrc / .bash_profile，默认 PATH 通常仅有 /usr/bin:/bin。当远端通过官方脚本、uv、pipx 或 Homebrew 将 hermes / git 安装在 ~/.local/bin 或 /opt/homebrew/bin 时：① command -v hermes 误判 no-hermes 导致 auto 模式错误降级回 HTTP API；② skills/ssh.py 中 os.execvp("hermes", ...) 安装失败；③ macOS 远端工作站提取 @diff 找不到 Homebrew git。
	在远端 Shell 脚本末尾追加候选 PATH（注意置于原 $PATH 之后，既保证模拟测试桩优先命中，又兜底非登录 SSH 的真实路径）；扩充 workspace_refs/ssh.py 中 git() 的安全 PATH。
	BUG-602
	P1
	src-tauri/src/skills/cli.rs (ssh, L162-168)tests/skills_ssh.py (L18-24)
	① cli.rs 仅硬编码探测 hermes-agent/venv 与 .venv，漏掉了 uv tool / pipx 安装的 hermes 解释器环境；② 回退到系统 python3 时传入了 -I（Isolated Mode 会自动开启 -s，屏蔽用户级 ~/.local/lib/python*/site-packages），在仅通过 --user 安装 PyYAML 的主机及无全局 PyYAML 的测试环境中直接报 ModuleNotFoundError: No module named 'yaml'（退出码 2）。
	① 优先读取 command -v hermes 首行 #! Shebang 提取自带 PyYAML 的真实 Python 解释器（仅匹配绝对路径 *python* 且可执行，兼容测试里的 #!/bin/sh 假脚本平滑跳过），并补充 uv/pipx 常见 venv 路径；② 回退系统 python3 时改用 Python 3.7+ 通用的 -E -B 并在入口剔除空工作目录 sys.path 项（防当前目录劫持的同时保留本用户 site-packages）；③ tests/skills_ssh.py 探测 yaml 缺失时给出清晰前置依赖提示或优先选用本机 Hermes venv Python。
	BUG-603
	P1
	src-tauri/src/native_gateway/turn.rs (submit_params, L290-311)
	当用户在新建空白会话（或 snapshot["info"]["model"] 尚未写入具体模型名的会话）中未临时换模型、仅设置了思考强度（p.model_override.is_none() && p.reasoning_effort.is_some()）时，required(info, "model")? 会因 info.model 为空直接中断整轮消息发送。
	构建三级无感回退链：p.model_override → snapshot["info"]["model"] → 节点显式模型 self.profile.model（排除虚拟占位 "hermes-agent"）→ 惰性查询一次当前连接 model.options 的根级默认 "model"（同步补齐默认 "provider"）；仅当四者全空时才返回可操作的友好提示。
	BUG-604
	P2
	src-tauri/src/archive.rs (export_thread_markdown, L118-128)
	AppState.config 在启动时初始化为空列表（首次执行网络/节点命令才惰性加载），且后续若用户在外部编辑器修改 config.toml 新增了 api_key 或 bot_keys 后未触发其他后端命令便直接执行 /export，export_thread_markdown 仅读取内存态旧 state.config 会漏脱敏最新密钥。
	在 export_thread_markdown 中优先调用 (state.config_loader)() 获取最新磁盘配置列表（并与内存态 state.config 合并去重兜底），确保刚写入 config.toml 的密钥在导出时也能立即被 [redacted] 脱敏。
	BUG-605
	P2
	src-tauri/src/skills/ssh.py (run, L123-130)src-tauri/src/lib.rs (macOS Window 菜单, L1114-1150)
	① skills/ssh.py 在调用 hermes skills install 前使用 os.walk(skills) 对全目录所有历史文件执行严格 check()（要求无任何符号链接且 st_nlink == 1），一旦远端用户以前手工软链过某一个技能或包管理器使用硬链接缓存，会导致后续所有新技能安装被连坐阻断；② lib.rs 的 macOS 原生 Window 菜单注册了 ⌘M / ⌘B / ⌘I / ⌘N / ⌘⇧N / ⌘1..9，唯独漏掉了 v0.6.0 新增的 ⌘⇧E（导出当前对话为 Markdown）。
	① 安装前仅对 root、home、.no-bundled-skills 与 skills 顶层目录本身做 check() 防目录劫持，子目录交由官方 hermes skills install 自身安全管道处理；② 在 macOS Window 菜单补齐 Cmd+Shift+E（导出对话为 Markdown）并统一转发 Shift+ 组合键。
	1. 逐项精确修复规范（Milestone 12）
1.1 修复 BUG-601 & BUG-602：非登录 SSH PATH 补齐与 Python/PyYAML 解释器自适应
(1) src-tauri/src/native_gateway.rs（remote_attach，原 L179-193）
将常见用户级与包管理器二进制目录追加在现有 $PATH 末尾（切记必须是 $PATH:... 而非前置覆盖，以免破坏单元测试中通过 export PATH="$HERMES_HOME:$PATH" 注入的 Mock CLI 优先级）：


```
fn remote_attach(bot: &str) -> String {
    format!(
        r#"root=${{HERMES_HOME:-"$HOME/.hermes"}}
case "$root" in /*) ;; *) exit 1 ;; esac
case "$root" in */profiles/*) if [ "${{root%/*}}" = "${{root%/profiles/*}}/profiles" ]; then root=${{root%/profiles/*}}; fi ;; esac
root=$(CDPATH= cd -P "$root" && pwd -P) || exit 1
export PATH="$PATH:$HOME/.local/bin:$root/hermes-agent/venv/bin:$root/hermes-agent/.venv/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
command -v hermes >/dev/null 2>&1 || {{ printf 'no-hermes\n'; exit 127; }}
target="$root"
if [ '{bot}' != default ]; then target="$root/profiles/{bot}"; fi
[ "$(CDPATH= cd -P "$target" && pwd -P)" = "$target" ] || exit 1
printf '%s\n' "$root"
export HERMES_HOME="$root"
exec hermes -p {bot} gateway attach --json"#
    )
}

```
(2) src-tauri/src/skills/cli.rs（ssh，原 L153-174）
先追加安全 PATH，再按 「hermes Shebang 宿主 Python → Hermes 虚拟环境（含 uv / pipx） → 系统 python3 -E -B」 顺序定位具备 PyYAML 的解释器：


```
pub(super) async fn ssh(ssh: &GatewaySsh, bot: &str, mut request: Value) -> Result<Value> {
    request["bot"] = json!(bot);
    let install = request["install"].is_string();
    // Only the constant program crosses the shell boundary. Values go through stdin.
    let script = format!(
        r#"root=${{HERMES_HOME:-"$HOME/.hermes"}}
case "$root" in */profiles/*) root=${{root%/profiles/*}} ;; esac
case "$root" in /*) ;; *) exit 1 ;; esac
[ "$(CDPATH= cd -P "$root" && pwd -P)" = "$root" ] || exit 1
export PATH="$PATH:$HOME/.local/bin:$root/hermes-agent/venv/bin:$root/hermes-agent/.venv/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
py=""
hbin=$(command -v hermes 2>/dev/null || true)
if [ -n "$hbin" ] && [ -f "$hbin" ]; then
  first_line=$(IFS= read -r line < "$hbin" && printf '%s' "$line" || true)
  case "$first_line" in
    '#!'*)
      interp=$(printf '%s' "${{first_line#\#!}}" | awk '{{if ($1 ~ /env$/ && NF >= 2) print $2; else print $1}}')
      case "$interp" in
        /*python*) [ -x "$interp" ] && py="$interp" ;;
      esac
      ;;
  esac
fi
if [ -z "$py" ]; then
  for p in \
    "$root/hermes-agent/venv/bin/python" \
    "$root/hermes-agent/.venv/bin/python" \
    "$HOME/.hermes/hermes-agent/venv/bin/python" \
    "$HOME/.local/share/uv/tools/hermes-agent/bin/python" \
    "$HOME/.local/pipx/venvs/hermes-agent/bin/python"; do
    if [ -x "$p" ]; then py="$p"; break; fi
  done
fi
if [ -n "$py" ]; then
  exec "$py" -I -B -c '{}'
else
  exec python3 -E -B -c '{}'
fi"#,
        include_str!("ssh.py").replace('\'', "'\"'\"'"),
        include_str!("ssh.py").replace('\'', "'\"'\"'")
    );
    let bytes = run(ssh.remote(&script), Some(request), install).await?;
    if install {
        return Ok(Value::Null);
    }
    serde_json::from_slice(&bytes).map_err(|_| "无法核实远端技能配置".into())
}

```
(3) src-tauri/src/skills/ssh.py（入口安全清洗与安装前目录检查修复 —— 一并解决 BUG-605①）
* 在 src-tauri/src/skills/ssh.py 顶部 import sys 之后立刻清理当前工作目录项，确保在使用 python3 -E -B 回退时依然具备与 -P 等效的防当前目录模块劫持安全性（且完美兼容 Python 3.7 ～ 3.13）：


```
sys.path[:] = [p for p in sys.path if p not in ("", ".")]

```

* 在 run() 的 if req.get("install"): 分支（原 L123-130），移除对历史子文件的全树遍历拦截，仅校验顶层目录与标记文件本身非软链，避免某个旧软链/硬链技能连坐阻断所有新安装：


```
    if req.get("install"):
        check(home / ".no-bundled-skills")
        if skills.exists():
            if not skills.is_dir():
                raise ValueError()
            check(skills)
        os.environ["HERMES_HOME"] = str(root)
        os.chdir(home)
        os.execvp("hermes", ["hermes", "-p", bot, "skills", "install", req["install"], "--yes"])

```

* 在 tests/skills_ssh.py 顶部增加解释器选择兜底：若当前默认 sys.executable 未安装 yaml，自动探测 ~/.hermes/hermes-agent/venv/bin/python 或 ~/.local/share/uv/tools/hermes-agent/bin/python，仍无 PyYAML 时输出明确可诊断的错误信息而非裸 AssertionError: 2。
(4) src-tauri/src/workspace_refs/ssh.py（git 函数 PATH 扩充，原 L126-129）
支持远端 macOS（Apple Silicon /opt/homebrew/bin 与 Intel /usr/local/bin）及 Linux 常规路径下的 git：


```
def git(args, limit=4194304):
    env = dict(PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin",
               GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL="/dev/null",
               GIT_OPTIONAL_LOCKS="0", GIT_NO_LAZY_FETCH="1", GIT_TERMINAL_PROMPT="0")

```
1.2 修复 BUG-603：Gateway 模式仅调思考强度时的运行时模型惰性回退
在 src-tauri/src/native_gateway/turn.rs 的 submit_params（原 L290-311）中，当 p.model_override 为 None 且 snapshot["info"]["model"] 未填充具体模型名时，自动回退节点显式模型或惰性查询一次网关 model.options 获取当前分身真实生效的根级 model 与 provider：


```
        if p.model_override.is_some() || p.reasoning_effort.is_some() {
            let info = &snapshot["info"];
            let profile_model = Some(self.profile.model.as_str())
                .map(str::trim)
                .filter(|m| !m.is_empty() && *m != "hermes-agent");
            let mut runtime_fallback: Option<(String, Option<String>)> = None;
            if p.model_override.is_none()
                && required(info, "model").is_err()
                && profile_model.is_none()
            {
                if let Ok(opts) = self.connection.call("model.options", json!({})).await {
                    if let Ok(m) = required(&opts, "model") {
                        if m != "hermes-agent" {
                            let prov = required(&opts, "provider").ok().map(str::to_owned);
                            runtime_fallback = Some((m.to_owned(), prov));
                        }
                    }
                }
            }


            let model: String = if let Some(id) = p.model_override.as_deref() {
                id.to_owned()
            } else if let Ok(id) = required(info, "model") {
                id.to_owned()
            } else if let Some(id) = profile_model {
                id.to_owned()
            } else if let Some((ref id, _)) = runtime_fallback {
                id.clone()
            } else {
                return Err("当前会话尚未确定具体模型，请先在算力透镜 (⌘M) 选择模型后再调节思考强度"
                    .to_owned()
                    .into());
            };


            let mut entry = json!({"model": model});
            let provider = p.provider_override.as_deref().or_else(|| {
                if p.model_override.is_none() {
                    info["provider"]
                        .as_str()
                        .filter(|s| !s.trim().is_empty())
                        .or_else(|| {
                            profile_model
                                .and(self.profile.provider.as_deref())
                                .filter(|s| !s.trim().is_empty())
                        })
                        .or_else(|| runtime_fallback.as_ref().and_then(|(_, pr)| pr.as_deref()))
                } else {
                    None
                }
            });
            if let Some(name) = provider {
                entry["provider"] = json!(name);
            }
            if let Some(effort) = &p.reasoning_effort {
                entry["reasoning"] = json!(effort);
            }
            params["model_override"] = entry;
        }

```
1.3 修复 BUG-604：导出归档实时读取最新 config.toml 全量凭据脱敏
在 src-tauri/src/archive.rs 的 export_thread_markdown（原 L118-129）中，同时覆盖内存态快照与磁盘最新 config_loader 结果，消除启动初期或外部刚改完 config.toml 立即导出时的脱敏盲区：


```
#[tauri::command]
pub(crate) async fn export_thread_markdown(
    state: State<'_, Arc<AppState>>,
    mut title: String,
    mut content: String,
) -> Result<PathBuf, String> {
    let mem_profiles = state.config.lock().await.profiles.clone();
    let loader = state.config_loader.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut profiles = mem_profiles;
        if let Ok(fresh) = (loader)() {
            profiles.extend(fresh.profiles);
        }
        for profile in &profiles {
            title = profile.redact(&title);
            content = redact_archive(profile, &content);
        }
        let dir = dirs::home_dir().ok_or(FAILED)?.join("Downloads");
        // ... 后续日期格式化与独占写入逻辑保持完全不变

```
1.4 修复 BUG-605②：补齐 macOS 原生 Window 菜单的 ⌘⇧E 导出快捷键
在 src-tauri/src/lib.rs（原 L1120-1143）的 #[cfg(target_os = "macos")] 菜单构建与事件转发中补上 ("Shift+E", "导出当前对话为 Markdown")：


```
                for (key, title) in [
                    ("B", "切换侧栏"),
                    ("I", "智能体档案台"),
                    ("N", "新建对话"),
                    ("Shift+N", "新建默认 Hermes 对话"),
                    ("Shift+E", "导出当前对话为 Markdown"),
                ] {
                    window.append(&MenuItem::with_id(
                        app,
                        format!("dermes-key-{key}"),
                        title,
                        true,
                        Some(format!("Cmd+{key}")),
                    )?)?;
                }

```

并在下方 on_menu_event 中通用解析 Shift+ 前缀：


```
            if let Some(raw_key) = event.id().as_ref().strip_prefix("dermes-key-") {
                let (key, shift) = match raw_key.strip_prefix("Shift+") {
                    Some(rest) => (rest, true),
                    None => (raw_key, false),
                };
                if matches!(
                    key,
                    "B" | "I" | "N" | "E" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9"
                ) {
                    let _ = window.eval(format!(
                        "window.dispatchEvent(new KeyboardEvent('keydown',{{key:'{key}',metaKey:true,shiftKey:{shift}}}))"
                    ));
                }
            }

```

(注：src/App.tsx 第 1105 行已监听 e.metaKey && e.shiftKey && key === "e" 并内置浮层与子代理输入框焦点守卫，此处菜单事件派发后可直接无缝衔接。)
2. 版本号同步与必补回归测试清单（AC-601 ～ AC-605）
完成上述 5 处微创补丁后，同步将版本号更新至 0.6.1（package.json、src-tauri/Cargo.toml、src-tauri/tauri.conf.json 与 CHANGELOG.md），并在 Rust 与 Python 测试集中新增以下 5 项回归断言：


* AC-601（非登录 SSH 低 PATH 取票与 @diff 发现测试）：
   * 在模拟 SSH 测试中将远端 Shell 初始 PATH 设为仅 /usr/bin:/bin，把假 hermes 放入模拟 $HOME/.local/bin/hermes，断言 mint_ticket（SSH 模式）与 cli::ssh 均能正常定位并执行 hermes 而不会误报 Absent 降级。
* AC-602（Shebang Python 提取与非 -I 用户包兼容测试）：
   * 在 skills/tests.rs 与 tests/skills_ssh.py 中验证：① 当 hermes 首行带 #!/custom/venv/bin/python 时优先采用该解释器；② 在 skills/ 下存在一个历史软链接子目录时，install 分支依然能正常移交官方 hermes skills install 执行而不误报中断。
* AC-603（Gateway 空 info.model 下单调思考强度回退测试）：
   * 在 src-tauri/src/native_gateway/tests/flow.rs 中新增用例：模拟 session.create 返回 info: { profile_id: ... }（无 model 字段），客户端提交 model_override: None, reasoning_effort: Some("high")，Mock WS 网关响应 model.options 返回 {"model": "gpt-6.3-astra", "provider": "openai"}，断言 prompt.submit 准确收到 model_override: {"model": "gpt-6.3-astra", "provider": "openai", "reasoning": "high"}。
* AC-604（未预热内存配置时的导出脱敏测试）：
   * 在 src-tauri/src/archive.rs 新增单测：构造 state.config 为空、仅 config_loader 返回含 api_key 与 bot_keys 的 AppConfig，调用脱敏逻辑断言标题与正文中的裸密钥和 Markdown 转义密钥均被替换为 [redacted]。
* AC-605（全量门禁零回归）：
   * 依次跑通：
      * (cd src-tauri && cargo check --all-targets && cargo test)
      * npm test && npx tsc --noEmit && npm run build
      * tests/skills_ssh.py 及 tests/*_browser.py 全套隔离浏览器回归脚本
      * npm run tauri build（产出 Dermes 0.6.1 .app 与 .dmg）
3. 直接复制给 GPT-6.3 Astra 的收口执行提示词
将本文档导出保存为仓库内的 docs/17-V061-RELEASE-FIXES.md 后，直接把下面这段提示词发给 gpt-6.3-astra 即可完成最终发版收口：请完整阅读 docs/17-V061-RELEASE-FIXES.md，在当前 v0.6.0 代码基线上执行 Milestone 12（v0.6.1 发版前实机收口修复）。严格边界要求：不改动任何现有 UI 布局、样式或状态机结构，仅针对文档列出的 BUG-601 ～ BUG-605 完成精准微创修复：


1. 修复非登录 SSH 脚本（native_gateway.rs、skills/cli.rs、workspace_refs/ssh.py）的末尾兜底 PATH，确保置于原 $PATH 之后以兼容测试桩并支持 ~/.local/bin 与 /opt/homebrew/bin；
2. 升级 skills/cli.rs 的远端 Python 探测（优先提取 hermes Shebang 解释器与 uv/pipx 虚拟环境，系统 python3 回退改用 -E -B + ssh.py 入口剔除当前目录 sys.path），并将 skills/ssh.py 安装前检查收敛至顶层目录防历史软硬链接连坐阻断；
3. 在 native_gateway/turn.rs 的 submit_params 中，为仅设置 reasoning_effort 而 snapshot["info"]["model"] 为空的场景补齐 profile.model 与 model.options 根级模型惰性回退；
4. 在 archive.rs 的 export_thread_markdown 中结合 (state.config_loader)() 最新磁盘配置执行密钥脱敏；
5. 在 lib.rs 的 macOS 原生 Window 菜单补齐 Cmd+Shift+E 导出快捷键转发，同步更新版本号至 0.6.1 与 CHANGELOG.md。


修复完成后，补齐 AC-601 ～ AC-604 对应单测，并完整跑通 cargo check --all-targets、cargo test、npm test、npx tsc --noEmit && npm run build、tests/skills_ssh.py 与全套 tests/*_browser.py 门禁，确认零错误后提交。
