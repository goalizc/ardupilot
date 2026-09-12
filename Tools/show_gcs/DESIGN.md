# ShowGCS Design System v2（演出控台）

地面指挥台的视觉与交互规范 v2：**深色「夜空指挥台」语言 + 多配色主题 + 弹窗式信息架构**。
任何新增 UI 必须遵守本文件，防风格漂移。

## 铁律

1. **颜色/间距/圆角/动效只用 token**：CSS 侧 `renderer/styles/tokens.css`（结构层固定 +
   `data-theme` accent 族：night-cyan 默认 / amber / magenta），JS/canvas 侧
   `renderer/tokens.js` 同源结构常量 + `renderer/core/theme.js getVar()` 读主题色。
   canvas 与 UI 一律取 token，禁止散值。
2. **状态色语义化 + 双编码**：正常圆点/告警◇/危险□/离线灰（canvas 形状），列表/徽章另有
   文字/色 chip 兜底——不得只用颜色表达状态。
3. **文案**：按钮动词与回执同词（"解除授权"→回执"已解除"）；错误给方向不道歉；数字单位
   统一（时间 mm:ss、电压 x.xx V、dBm、%）。
4. **动效只响应动作**（modal 进入/状态确认）；告警光晕可用但遵守 reduced-motion。
5. **危险操作分级确认**：急停等用危险按钮 + **两段确认**（点击变 `armed` "再点一次确认"，
   3s 超时复位）；解除授权/arm/重启/电机测试等沿用；直接执行=授权/设起播/过滤/分组。
6. **触屏目标 ≥44px**（键鼠场景控件 36-40 允许）；焦点环可见（`--accent-focus`）。
7. **离线自足**：字体 vendor（Inter/JetBrains Mono OFL variable），无 CDN。

## 架构与维护规则（spec 4.4 / 视觉 v2）

- renderer 为 ES modules 分层：`app.js` 装配（共享 canvas + viewMode 注册表——
  目前仅点阵；注册 ≥2 视图时工具栏才出现切换 seg）、`core/{state,ipc,theme,origin,datum,placement}`、
  `views/*`、`panels/*`、`widgets/*`、`components/modal.js`。
- 样式分层 `styles/{base,tokens,components,layout,utilities}.css`（弃 Pico）。
- **模块不跨层摸 DOM 他人区域**；状态只经 core/state；后端只经 core/ipc（Electron
  preload 或浏览器 HTTP/SSE 自适应）。
- **UI 交互必过驱动回归** `tools/ui_drive.js`（100 断言：读数/弹窗页签/分组/设置/就绪
  行下钻/主题切换持久化）；改 UI 先跑它，新交互先补断言。
- **patch 必验证**：改 HTML/CSS/JS 后核对 id/类并跑回归。
- **纯逻辑必单测**（布局数学/主题表/命令映射/就绪/telemetry 等 `node --test`）。

## 布局（信息架构 v2）

- 页面 min-width 1280；`#topbar`(56) 字标+链路灯｜中央读数｜右侧操作组；告警条；
- 内容行 80/20：`#stage.card`（工具行 #filterbar 内嵌 + 点阵）｜`#log-col` 日志竖栏
  （事件流常驻）；**无时间线视图**（时间线产品概念已移除；viewMode 机制保留）。
- 弹窗（components/modal）：单机窗=**详情|调试页签**；设置窗（外观主题 + **分组选择单行按钮**：全队+组 1..9，命名组显示组名、带成员数；点击切组并关窗，**右键组按钮重命名**）；
  就绪窗（汇总+表格，行点击直达单机窗）；✕/Esc/遮罩关闭；Esc 关最上层弹窗，无弹窗时清选。

## 主题系统

- `html data-theme` 切换 accent 族；顶栏色板 + 设置窗外观区即时切换并持久化
  `settings display.theme`（IPC settings:get/set / 浏览器 /api 同义），启动恢复。
- canvas 状态色/选中环读 CSS 变量（theme.getVar），随主题联动。

## 新增功能流程（强制）

1. 查本文件与 styles/tokens.css——够用就复用。
2. 新视觉：先加 token/主题（若属 accent 族需三主题同步）→ 再写组件到 styles/components.css。
3. 新交互/危险操作：先按确认分级与 modal 模式设计。
4. 新交互先补 `tools/ui_drive.js` 断言。
5. 完成前自查：无散色值/散间距；状态有形状/文字兜底；文案动词一致；切一次主题无破绽。

## 组件速查

| 组件 | 规格 |
|---|---|
| 顶栏读数 | 等宽大字 --fs-hero，主值+小标签+状态点 |
| 按钮族 | primary(accent)/secondary(浮雕)/outline/ghost/danger + `.armed` 两段确认 + aria-busy |
| 侧栏卡 | `.card` panel 底+细描边；卡头 raised 分隔 |
| 弹窗 | `.modal` 居中、遮罩、卡头+关闭、body 滚动；modal-lg 大表 |
| 徽章/表格 | chip（ok/warn/err/off）、表格行 hover+状态双编码、`row-notready` 红字 |
| 事件条目 | 时间(mono)+sys+级别点+文本，新上旧下，上限 200 |
| 空态 | `#emptystate` 方向文案（图标可选） |

## 模式

- 近场：点阵+filter+日志+就绪/设置弹窗；点选开单机窗（详情|调试）
- 点阵选择（实时预览：拖动中框内点即时高亮、角标即时计数，松手定稿）：

| 手势 | 语义 |
|---|---|
| 单击 | 开单机窗（详情\|调试） |
| Ctrl/⌘ + 单击 | 切换加入多选 |
| 单击空白 | 清空选择 |
| 拖拽框选 | **替换**选择 = 框内点（空框=清空；旧选将移除者拖动态灰显） |
| Ctrl/⌘ + 拖拽 | **追加**框内点到选择（并集） |
| Shift + 拖拽 | **减选**：从选择中移除框内点 |
| Esc | 清空选择 / 关弹窗 |
- 告警：视觉（横幅+日志+顶栏计数）可选声音留占位
- 分组：1..9 编号槽（Ctrl+1..9 存选定、数字键切组、0 全队）；toast/界面不带组名；快捷键 Esc 关弹窗/清选、`/` 聚焦查询
- 主题：顶栏色板切换三主题并记忆
