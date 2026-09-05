# ShowGCS Design System

地面指挥台的视觉与交互规范。**任何新增 UI 必须遵守本文件**，防风格漂移。

## 铁律

1. **颜色/间距/圆角/动效只用 token**：CSS 侧 `renderer/tokens.css`（含 Pico 变量映射），JS/canvas 侧 `renderer/tokens.js`（两文件同源）。新样式先加 token，禁止散值。
2. **状态色语义化 + 双编码**：正常圆点 / 告警◇ / 危险□ / 离线灰——不得只用颜色表达状态。
3. **文案**：按钮动词与回执同词（"解除授权"→回执"已解除"）；sentence case（不用全大写标签）；错误给方向不道歉；数字单位格式统一（时间 mm:ss、电压 x.xx V、信号 dBm、百分比 %）。
4. **动效只响应动作**（展开/确认/状态变化）；自发动画仅告警闪烁可用。遵守 reduced-motion。
5. **危险操作分级确认**（spec 5.5.5）：强确认=输确认词或倒计时逃生（急停/ESC 校准/日志擦除）；普通确认=确认弹窗（解除授权/arm/重启/电机测试/清舞步）；直接执行=授权/设起播/过滤/分组。新增危险操作先定级再实现。
6. **触屏目标 ≥44px**；键盘可用（焦点可见，快捷键见 spec 5.5.3）。

## 架构与维护规则（重构后固化，spec 4.4）

renderer 为 **ES modules** 分层（浏览器按 `<script type="module">` 加载，Node 可用
`node --test` 直测纯逻辑；`renderer/package.json` 声明 type:module）：

| 层 | 职责 | 守则 |
|---|---|---|
| `app.js` | 装配入口：共享 canvas、viewMode 注册表、全局快捷键编排 | 注册新视图只加 registry 项 |
| `core/state.js` | 中央状态单写多读 + subscribe/actions | 状态改动只经 actions |
| `core/ipc.js` | 后端唯一封装：Electron preload（window.gcs）或 HTTP/SSE 浏览器模式 | 新 IPC 调用来这里加包装 |
| `views/*` | 纯绘制 + 命中；布局/命中纯函数导出 | 只读 state；不摸 DOM（canvas 由 app 提供） |
| `panels/*` | 侧卡（detail/settings）：open/close 自管 | 只碰自己的卡片 DOM |
| `widgets/*` | topbar/filterbar/events/toast | 只碰自己的区域 DOM |

- **模块不跨层摸 DOM 他人区域**；模块间通信走 core/state 或模块公开函数。
- 颜色/字体等 canvas 与 CSS 两侧只读 tokens；`tokens.js` 经 `window.gcsTokens`（classic UMD 脚本）。
- **UI 交互必过驱动回归**：`tools/ui_drive.js`（隐藏窗口真实 Electron，合成机队断言
  读数/点选详情/视图切换/filter/分组/设置）——任何 UI 改动（HTML/CSS/JS）后先跑它，
  新增交互先补断言再实现。
- **patch 必验证**：改 HTML/CSS 后核对 id/类存在（吸取"replace 静默失败"教训）。
- **纯逻辑必单测**：gridDims/命中/读数聚合等 `test/renderer_*.test.js`。

## 新增功能流程（强制）

1. 查本文件与 token——现有组件/变量够用就直接复用。
2. 需要新视觉：先在 tokens.css/tokens.js 加 token → 再写组件（Pico 组件样式不够时经
   `tokens.css` 的 `--pico-*` 映射调整，禁散值）。
3. 需要新交互/危险操作：先在 spec 5.5 的任务流/确认分级找对应模式，没有则补设计。
4. 新交互先补 `tools/ui_drive.js` 断言。
5. 完成前自查：无散色值/散间距；颜色有形状或文字兜底；文案动词一致。

## 组件速查

| 组件 | 规格 |
|---|---|
| 顶栏读数 | 等宽大字（--fs-hero），主值 + 小标签，状态色前缀点 |
| 主按钮 | accent 底白字（Pico primary），圆角 --r-md，高 ≥44px；危险变体 `.danger` 经 `--pico-*` 变量改色 |
| 按钮态 | disabled 时 --off 色 + 不可点；操作中显示进度（x/y） |
| 侧卡（详情/设置） | 与点阵同风格 `<article class="card">`（同 bg/radius/shadow）；**隐藏即 `display:none` 不占位**，点阵自动让位 |
| 弹窗/确认 | --panel 底 + --line 边；标题+说明+确认/取消；强确认含输入框或倒计时 |
| 事件条目 | 时间(等宽)+机 label+级别色条+文本；新上旧下，上限 200 |
| 表格（就绪/详情） | 行 hover 高亮，状态列色点+文字 |
| 空/错误态 | 给方向不给 mood（"没有匹配的机——换个条件试试"） |

## 模式（从 spec 5.5 固化）

- 近场（链路在）：顶栏读数+点阵+filter+事件流；点选进详情
- 远场（表演中）：预期时间线为主视图；恢复后核对实际 vs 预期
- 告警：视觉 + 可选声音（设置开关，error/warn 分级音）
- 快捷键：1-9 切组、Ctrl+1..9 存组、Esc 取消/关侧卡、/ 聚焦 filter
