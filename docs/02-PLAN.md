# **HermesLite 02：任务规划文档（渐进式极简版）**

**给执行模型（GLM-5.4）的强制调度规则**：

1. 严格按以下 **6 个 Milestone** 串行推进，**严禁跳步或合并里程碑盲写**。  
2. 每完成一个 Milestone，必须立即在终端运行该阶段的**验收门禁命令（Gate Check）**；只有在编译器返回 **0 Error** 后，才允许进入下一个 Milestone。  
3. 所有前端代码已在《03-详细实施文档》第三部分逐字给出，**严禁删减或自行重写 UI 逻辑**。

# **Milestone 1：Tauri v2 \+ Tailwind v4 极简工程基座初始化**

* **任务 1.1**：按《03-详细实施文档》第一部分完整写入前端工程文件：`package.json`、`vite.config.ts`、`tsconfig.json`、`index.html`。  
* **任务 1.2**：完整写入 Tauri 配置文件：`src-tauri/Cargo.toml`、`src-tauri/build.rs`、`src-tauri/tauri.conf.json`、`src-tauri/capabilities/default.json`。  
* **任务 1.3**：确认 `src-tauri/icons/` 存在合法图标（若为空目录，使用默认 PNG 生成 `npx tauri icon`）。  
* **任务 1.4**：在项目根目录执行 `npm install`。  
* **验收门禁（Gate 1）**：  
  * 检查根目录**不存在** `tailwind.config.js` 或 `postcss.config.js`。  
  * 检查 `src-tauri/tauri.conf.json` 中 `"macOSPrivateApi": true` 且窗口 `"transparent": true`、`"titleBarStyle": "Overlay"`。

# **Milestone 2：Rust 配置热加载与 SSH 隧道生命周期模块**

* **任务 2.1**：实现 `src-tauri/src/config.rs`。  
  * 自动定位 `~/.config/hermes-lite/config.toml`（首次运行自动创建单节点 `local` 默认配置）。  
  * 自动清洗 `base_url` 末尾多余的 `/` 或误填的 `/v1`，避免请求路径拼成 `/v1/v1/responses`。  
  * 提供脱敏转换 `ProfileConfig::to_public()`，绝不向前端暴露明文 `api_key`。  
* **任务 2.2**：实现 `src-tauri/src/tunnel.rs`。  
  * 实现 `TunnelManager::ensure_tunnel` 与 `stop`。  
  * 使用 `tokio::process::Command` 启动 `ssh`，注入 `-o ExitOnForwardFailure=yes -o ServerAliveInterval=15 -o BatchMode=yes` 并设置 `kill_on_drop(true)`。  
  * 解析 `base_url` 端口执行最长 4.5 秒（每 150ms 轮询）的 `TcpStream::connect` 本地转发端口就绪检测。  
* **验收门禁（Gate 2）**：  
  * 在 `src-tauri/` 下执行 `cargo check`，确保 `config.rs` 与 `tunnel.rs` 零编译错误。

# **Milestone 3：Rust Hermes `/v1/responses` SSE 状态机与原生毛玻璃挂载**

* **任务 3.1**：实现 `src-tauri/src/hermes.rs`。  
  * 实现 `check_node_health`：探测 `GET /health` 计算毫秒延迟，并携带 Bearer Key 校验 `GET /v1/models`。  
  * 实现 `stream_hermes_response`：通过 `reqwest` \+ `eventsource-stream` 消费 `POST /v1/responses` 字节流，将 `response.created`、`response.output_text.delta`、`response.reasoning.delta`、`response.output_item.added/done`（含 `function_call` 与 `function_call_output`）、`response.completed` 精确映射为 `StreamEvent` 推入 Tauri `Channel`。  
* **任务 3.2**：实现 `src-tauri/src/lib.rs` 与 `src-tauri/src/main.rs`。  
  * 在 `setup` 钩子中通过 `window_vibrancy::apply_vibrancy` 为 macOS 主窗口挂载 `NSVisualEffectMaterial::Sidebar` 原生毛玻璃材质。  
  * 注册全部 6 个 Tauri Commands（`get_bootstrap_state`、`check_health`、`switch_profile`、`send_message`、`cancel_stream`、`open_config_in_editor`）。  
  * 在 `RunEvent::Exit` 事件中同步清理残余 SSH 隧道子进程。  
* **验收门禁（Gate 3）**：  
  * 在 `src-tauri/` 下执行 `cargo check`，全量 Rust 后端 **0 Error**。

# **Milestone 4：渐进式核心视觉组件落地（顶栏、抽屉侧栏、三级轨迹、命令面板）**

* **任务 4.1**：原样写入 `src/index.css` 与 `src/types.ts`。  
* **任务 4.2**：原样写入四大渐进式披露核心组件：  
  1. `src/components/TitleBar.tsx`：实现"零噪音顶栏"逻辑——单节点且健康时隐藏节点胶囊，会话 `< 2` 时隐藏侧栏按钮，空对话时隐藏 `+` 按钮，仅在连接失败时浮现红色排障胶囊。  
  2. `src/components/Sidebar.tsx`：同时支持**常驻固定模式（Pinned）与左边缘 `10px` 悬停滑出抽屉模式（Floating Peek Drawer）**，移除底部冗余常驻状态灯。  
  3. `src/components/ExecutionTrace.tsx`：实现 **L1 单行摘要胶囊 → L2 工具与思考步骤清单 → L3 原始 JSON/Stdout 详情** 的三级渐进展开交互。  
  4. `src/components/CommandPalette.tsx`：实现 `⌘K` / `/` 全局命令面板，接管节点切换、实时延迟诊断、历史会话模糊检索与打开 `config.toml`。  
* **任务 4.3**：原样写入 `src/components/MarkdownRenderer.tsx`（GFM 表格 \+ `prism-react-renderer` 代码高亮与复制）。  
* **验收门禁（Gate 4）**：  
  * 执行 `npx tsc --noEmit` 检查已创建组件的 Props 与类型定义无误。

# **Milestone 5：双态输入框、消息流与全局渐进状态编排**

* **任务 5.1**：原样写入 `src/components/MessageItem.tsx`（`React.memo` 隔离 \+ 接入 `ExecutionTrace`）、`src/components/MessageList.tsx`（智能自动滚底与手动上翻保护）、`src/components/Composer.tsx`（Stage-0 居中聚焦态与 Stage-1 底部停靠态切换、中文输入法 `isComposing` 保护、空框按 `/` 唤起命令面板、满 3 会话渐进式快捷键提示）。  
* **任务 5.2**：原样写入 `src/App.tsx` 与 `src/main.tsx`，串联 `requestAnimationFrame` 流式缓冲、左边缘悬停热区、`localStorage` 会话缓存与全局快捷键（`⌘K`、`⌘B`、`⌘N`、`⌘,`、`Esc`）。  
* **验收门禁（Gate 5）**：  
  * 在项目根目录执行 `npm run build`（即 `tsc && vite build`），前端 0 Error 产出 `dist/`。

# **Milestone 6：渐进式体验全链路验收与 `.app` 打包**

* **任务 6.1**：运行 `npm run tauri dev`，按以下 **渐进式披露检查表** 逐项核验：  
  - [ ] **Day-0 首屏纯净度测试**：清空 `localStorage` 后启动，当本地 Hermes 正常运行时，界面只有红绿灯 \+ 居中输入框，**无侧栏、无状态灯、无节点下拉、无新建按钮**。  
  - [ ] **异常显影测试**：关闭本地 Hermes Gateway 后刷新，顶栏自动浮现红色 `未连接 Hermes · 点击排查` 胶囊；重启 Hermes 后刷新，警示胶囊自动消失回归纯净。  
  - [ ] **三级轨迹测试**：让 Hermes 执行多步 Shell 命令，执行中仅见单行动态状态；完成后坍缩为一行极淡摘要，点击一次展开步骤列表，再点具体工具展开输入输出。  
  - [ ] **会话生长测试**：发出第 1 条消息后输入框平滑沉底且右上角出现 `+`；点 `+` 开启第 2 个会话后，左上角出现侧边栏图标，且鼠标移至窗口最左边缘可滑出毛玻璃历史抽屉。  
  - [ ] **专家驾驶舱测试**：按 `⌘K`（或在空输入框按 `/`）弹出命令面板，可键盘上下键搜索历史、查看 `ms` 延迟、切换节点或打开 `config.toml`；流式生成中按 `Esc` 立即中断。  
* **任务 6.2**：运行 `npm run tauri build`，确认在 `src-tauri/target/release/bundle/macos/` 生成可独立运行的 `HermesLite.app`。

