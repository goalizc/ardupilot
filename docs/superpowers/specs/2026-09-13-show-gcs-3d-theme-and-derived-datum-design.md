# ShowGCS 三维视图：主题化配色 + 基准未知时的机队推算基准（设计）

> 日期：2026-09-13 ｜ 状态：设计定稿（用户已确认 S1/S2 两节，并要求后续流程自动通过至实施完成）
> 关系：扩展 `2026-09-12-show-gcs-3d-view-design.md`（S1 三维视图）；**B3（原点含 AMSL 下发）记录为阻塞项**，见 §3。

## 0. 背景与取证（systematic-debugging Phase 1，实测非推断）

用户报告两点：① 深色模式下三维界面颜色一直不随主题改变；② 三维里舞步"跟真机这么远"。

| 现象 | 取证 | 结论 |
|---|---|---|
| 深色族场景色不变 | `tokens.css:34-36` 只在 `:root` 定义 `--grid3d/--grid3d-major/--fade3d`，`amber`(:84)/`magenta`(:102) 只覆盖 `--design3d` | 原为 DESIGN.md「结构层固定 + accent 族」的**有意设计**；按用户选择 A2，本轮放宽为随 accent 变 |
| 颜色不随主题（真缺陷） | `three3d.js:556-557` 用**字面量** `'#2FD98A'/'#E5484D'`；二维参照是 `color('ok'/'warn'/'danger')` 三档 token（`plane2d.js:352,507`） | 对位连线颜色任何主题都不变，且违反「canvas 一律取 token」铁律；分级还比二维少一档 |
| 舞步"跟真机这么远" | 基准未知（`SHOW_ORIGIN_AMSL=0`，固件默认 **且 GCS 从不写该参数**）：机位画在 AMSL（实测 605 m），设计点画在相对高度（8 m）→ 垂直差 **597.00 m** | 几何未遵守 HUD 已有的同一条规则（HUD 显示"未比较高度"，几何却照画） |
| —— 水平方向 | 项目 spec（`2026-09-10-show-gcs-placement-orientation-design.md` §2.6 表 + §84）明确：快照 `v.x/v.y`（`gpsToPlane`）与 plan 的 `siteEast/siteNorth` **同为场地帧** | **不是**帧错误。先前探针里的 5.18 m 是夹具自造的真实偏差（把机位放在 `(0,-10)` 却要求它去 `(-5,-8.66)`），三维画得正确——已在设计评审中纠正 |

## 1. S1：三维场景颜色随主题

1. **对位连线改走 token**（`renderer/views/three3d.js` 的 `updateLines`）：
   - 删除 `GREEN = '#2FD98A'` / `RED = '#E5484D'` 两个字面量；
   - 改为读取与二维同源的 token（`--ok` / `--warn` / `--danger`，经 `core/theme.js` 的 `getVar`；与 `plane2d.js` 的 `color()` helper 同一约定）；
   - 分级补齐为二维的三档：`dev > 2·thr → danger`、`dev > thr → warn`、否则 `ok`。
   - 之所以无需额外机制：`updateLines` 每次 `draw()` 重建整条几何与顶点色，颜色天然跟随当前主题。
2. **两个深色主题各自给场景色**（`renderer/styles/tokens.css`）：在 `html[data-theme='amber']` 与
   `html[data-theme='magenta']` 块内补 `--grid3d` / `--grid3d-major` / `--fade3d`，取值从各自 accent
   与底色族推导，保持「夜空指挥台」观感、不过亮不刺眼；`light-day` / `light-paper` / `light-frost`
   已在上一轮具备（tokens.css:151-153, 179-181, 207-209）。
3. 主题切换时的场景重建机制已具备（`onThemeChange()` + `draw()` 中的 token diff，见 `three3d.js`
   的 `themeColors()`），本轮只需保证连线颜色走同一路径（见 1.1）。

## 2. S2：基准未知时用机队推算（取代 597 m 错位）

数据已在链路上：Task 6 的遥测已产出 `relAltM`（相对自身 home，来自 `GLOBAL_POSITION_INT.relative_alt`），
但快照从未携带它——本轮让它派上用场。

1. **快照**（`main_snapshot.js`）：车辆项增加 `relAlt`（米；来自遥测 `relAltM`）。加字段同时更新
   `fleet/filters.js` 的 `TELEMETRY_ALIAS`（该文件注释要求）。
2. **纯逻辑**（`renderer/views/three_math.js`，可 `node --test` 直测）：
   `impliedSiteAmsl(samples)` → 输入 `[{alt, relAlt}]`，返回 `{amsl, count}` 或 `null`；
   `amsl = median(alt − relAlt)`（机队脚下的地面高度）。样本不足（有效样本 < 2）返回 `null`。
3. **基准解析优先级**（`three3d.js`）：
   - ① 固件 `SHOW_ORIGIN_AMSL` 有效且各机一致 → `known`（行为不变）；
   - ② 否则若推算有值 → **`derived`**：用同一个 `impliedSiteAmsl` 画**同一套几何**（设计点
     `隐含AMSL + designed.z`，机位用真实 AMSL），使两端处于同一真实基准；
   - ③ 否则 → `unknown`：**不画**悬浮高度与竖直连线，只保留水平对位与说明（不再伪造高度）。
4. **标注**：`#three-note` 的 `data-datum` 增加 `derived`；文案区分三态，`derived` 明示
   「高度基准由机队地面高度推算（SHOW_ORIGIN_AMSL 未设置）」；HUD 的高度偏差在 `derived` 下同样给出
   数值（它已是真实同一基准下的差），并在文案中标注推算来源。
5. **边界**：
   - 缺 `relAlt` 的机（未上报 `GLOBAL_POSITION_INT` 或尚无 home）：不参与中位数，也不参与高度相关几何
     （避免伪造高度——与 `noAlt` 的处理一致）；
   - 有效样本 < 2 → 退化为 `unknown`（宁可不画，不给假数）；
   - 基准由 `known` 变为 `derived`（或反之）时，已画的几何必须重算——`draw()` 每帧重算，天然满足。

## 3. 明确不做（记录备案）

**B3：把原点（含 `SHOW_ORIGIN_AMSL`）下发到机队。** 用户明确表示「暂时还没有一个好的取值办法」。
把无来源的 AMSL 写进全队比「基准未知」更危险：固件会把它当作唯一垂直基准，整场表演会整体偏移。
故本轮不设计该写入通路。将来取值可信时（RTK 基站/场地测绘/`impliedSiteAmsl` 被信任），它应是一次
**显式的、逐机 ACK 的动作**（`fleet/commands.js` 的命令总线已具备 ACK + 重试能力），并需确认机队处于
disarmed 状态。`impliedSiteAmsl`（本轮的推算值）是它的天然候选来源。

## 4. 测试与验收

- **单测**（`node --test`）：`impliedSiteAmsl` 的 median 语义、奇数/偶数样本、缺样本过滤、样本 < 2 退化、
  非有限值剔除。
- **`ui_drive`**（需 `--enable-unsafe-swiftshader`，否则按设计失败但不中断）：
  1. 基准未设置（`SHOW_ORIGIN_AMSL=0`）且各机带 `relAlt` 时：`debugState().datum === 'derived'`；
     对位连线的**垂直分量≈真实高度差**（600 m 级的 597 m 错位消失，断言 `|vert| < 50`）；
     `#three-note` 文案含「推算」。
  2. 基准有效时：`datum === 'known'`，且既有断言（数值、文案、隐藏/显示）全部不变。
  3. 推算样本不足时：`datum === 'unknown'`，**不画**竖直几何（`counts.lines === 0`）。
  4. 主题：切换 `data-theme` 后，场景 clear 色等于该主题的 `--fade3d`（深色主题至少验证一个 accent 主题与
     `night-cyan` 不同）；对位连线颜色等于该主题的 `--ok`/`--warn`/`--danger` 之一，且**不再**等于
     字面量 `#2FD98A`/`#E5484D`。
- **回归基线**：`node --test` 现 220 pass；`ui_drive` 现 80/80。本设计只增不减。

## 5. 开放项

1. **B3 的 AMSL 取值办法**（阻塞）：需要可信来源。候选：RTK 基站高程、场地测绘、或直接用
   `impliedSiteAmsl`（需先明确其精度期望，无 RTK 时 GPS 高度约 ±2–3 m）。
2. `impliedSiteAmsl` 用 median 而非 mean：对个别高度异常的机器更稳健；若将来需要精度报告，
   可在 `derived` 模式下同时给出样本离散度（本轮 YAGNI，不做）。
3. spec `2026-09-12-...-design.md` §3.6 承诺而尚未实现的三维偏差仍记录在案：原点十字 + 北向指示、
   三维图例、默认相机方位角对齐舞步 θ、`cameraPresets().north` 与 `iso45` 重复致「正北」为空操作。
