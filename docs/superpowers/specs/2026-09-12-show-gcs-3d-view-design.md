# ShowGCS 三维视图设计（S1：三维基础设施 + 高度数据通路 + 摆位校验）

> 日期：2026-09-12 ｜ 状态：设计待审（三节已逐节与用户确认）
> 范围：**S1**。S2（表演中实时三维监控）、S3（舞步三维预览 + 播放钟）另立 spec——
> 拆分理由：S1 所需的高度与舞步数据通路正是后两者共用的地基，先把它说清可避免返工。
> 配套固件：AC_ShowManager + ArduCopter SHOW 模式（本仓库 `show-mode` 分支）；工具目录 `Tools/show_gcs/`

## 0. 结论（决策摘要）

| # | 决策 | 来源 |
|---|---|---|
| D1 | 三用途（摆位校验 / 表演中监控 / 三维预览）全要，但拆三个子项目，**先做 S1** | 用户 |
| D2 | 引入 **three.js** 自绘替代方案不采纳（不自绘） | 用户 |
| D3 | 引入方式：**vendor 核心两文件（原样）+ 两个 addon（各改一处 specifier）**，**不用 import map**（CSP 实测拦掉了它）；CSP 不放宽 | 实测推导 |
| D4 | 三维是**新增独立视图**（`views/three3d.js` + 独立 canvas），不重写点阵/二维 | 用户确认方案 A |
| D5 | 三维在 S1 **只读**：拖原点/右键设原点/自动对齐/表盘改 θ 仍只在二维做 | 用户 |
| D6 | 高度语义：**设计点高度分层 + 机队实测高度都要画** | 用户 |
| D7 | 垂直基准 = **固件 `SHOW_ORIGIN_AMSL` 为唯一事实来源**（经已有 `param_read` 读取） | 用户 |
| D8 | 平面偏差与竖直偏差**分开呈现**，不合成一个数 | 设计 |
| D9 | 标签只给选中/告警/悬停子集（CSS2D）；机队主体用 instanced 几何 | 设计 |
| D10 | 三维**不做框选**（3D 框选语义需额外定义）；单击/Ctrl 多选与二维同义 | 设计 |
| D11 | 性能**不设人为档位上限**；WSL/Electron 下不设帧率断言，性能只在真实浏览器量 | 用户（真实使用路径是浏览器 + 硬件渲染） |

## 1. 背景与目标

ShowGCS 的 `viewMode` 注册表（`renderer/app.js`）自设计之初就写明
「add card/GPS/3D renderers here later」，目前只注册了 `points`（点阵）与 `plane2d`（二维）。
本 spec 补齐三维视图，解决三件事——**S1 只做第一件**：

1. **现场摆位校验（S1）**：把二维「对位图层」升到三维，看机位与舞步设计点的高度分层对不对、
   有没有跨层错位。二维会把同 x/y 的不同高度层压在一起，这正是三维的增量价值——
   分层编队是真实用法：`Tools/autotest/show_multi/gen_show.py --rows` 就是"高度分层排布"，
   P6 的 10 机演示用过它（见 `HANDOFF.md` §P6）。
2. **表演中实时监控（S2）**：实时三维显示机队位置与跟踪偏差。
3. **舞步三维预览（S3）**：加载舞步文件后按时间轴三维播放整段编排。

## 2. 已取证的事实（均为本机实测，非推测）

### 2.1 三维渲染在本机（WSL）的真实状态

`drmGetDevices2() has not found any devices`——**无 GPU**。隐藏窗口一次性探针
（`Tools/show_gcs/.probe_tmp/webgl_probe.js`，用 `ui_drive.js` 同款参数；探针脚本为一次性取证，
**不入仓**，结果记录如下）：

| 启动参数 | `webgl2` | `webgl1` |
|---|---|---|
| `--no-sandbox --disable-gpu --disable-dev-shm-usage --ozone-platform=wayland`（= `ui_drive` 现状） | **false** | false |
| 去掉 `--disable-gpu` | **false** | false |
| 加 `--enable-unsafe-swiftshader` | **true**（WebGL 2.0，SwiftShader 软件栈） | false |
| `--use-angle=swiftshader --enable-unsafe-swiftshader` | true | false |

结论：本机要跑三维**必须** `--enable-unsafe-swiftshader`；这正是"WebGL 不可用"降级路径的天然夹具（见 §4.2）。
隐藏窗口下的帧率微基准（`.probe_tmp/perf_probe.js`，即使加了 `gl.finish()`）量出 10 万 fps 级别，
**不可信**（隐藏窗口不合成，软件 GL 未真正光栅化）——故本 spec 不据此设任何性能结论。

### 2.2 CSP 与三种引入方式

`renderer/index.html` 的 CSP 为 `default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; font-src 'self'`。
探针（`.probe_tmp/csp_probe/`）实测：

- 内联 `<script type="importmap">` **被拦**：`Executing inline script violates the following Content Security Policy directive 'script-src 'self''`；
  随之 `await import('three')` 报 `Failed to resolve module specifier 'three'`。
- 相对路径 `import './spiked.js'` 正常。

结论：**不用 import map**（否则要么加 `unsafe-inline`，要么把一段脆弱的 sha256 写进 CSP——
地面站的 CSP 不因便利而放宽）。落点见 §3.1。

### 2.3 three.js 的实际文件构成（`three@0.186.0`，`npm pack` 实测）

| 文件 | 体积 | import 情况 |
|---|---|---|
| `build/three.module.js` | 662,772 B | 仅**相对** import `./three.core.js`（无需改动） |
| `build/three.core.js` | 1,458,113 B | 无 import（自包含） |
| `examples/jsm/controls/OrbitControls.js` | 40,755 B | 一处 `} from 'three';` 需改相对路径 |
| `examples/jsm/renderers/CSS2DRenderer.js` | 7,990 B | 一处 `} from 'three';` 需改相对路径 |
| `LICENSE` | MIT | 随 vendor 入仓 |

`npm view three version` → `0.186.0`；registry 可达；但本机 `~/.npm` 只读（`rofs`），
**npm cache 必须落在工作区内**（`--cache <workspace>/.probe_tmp/npmcache` 实测成功）。

### 2.4 环境版本

Electron `v43.6.0`、Node `v26.8.1`、内核 `6.6.87.2-microsoft-standard-WSL2`。

### 2.5 数据通路的既有缺口（本 spec 要收的三条）

**(a) 舞步设计点没有 z，且 GCS 与固件对版本的判定不一致。**

- `fleet/showlib.js`：`if (version !== 1) return { ok:false, reason:'UNSUPPORTED_VERSION' }`；`nedToDesign(px/1000, py/1000, 0)` 把 **z 传死 0**；只取首个位置帧。
- `tools/make_showset.js`：写 `version = 1`。
- 固件 `libraries/AC_ShowManager/ShowFileParser.cpp:104`：要求 `version == ShowFile::FORMAT_VERSION`（= 2）；
  `Tools/autotest/show_multi/gen_show.py` 写 2。
- `fleet/uploader.js` 的上传目标是固件加载路径 `/show/show.bin`。

两侧字段布局实测一致（`ShowFile.h`：`HEADER_SIZE=28`、`CRC_OFFSET=24`、事件流起始 4+28=32；
`make_showset.js` 与 `showlib.js` 的偏移互相对得上），**差的只是版本字节**。
后果：GCS 自产的舞步集上传给固件会被拒；真机在用的 v2 文件 GCS 解不了。

**(b) 全链路没有高度。**

- `link/telemetry.js` 只解码 6 类报文，**没有任何一处处理 `GLOBAL_POSITION_INT`**——而高度就在那条
  报文上（`alt`=AMSL、`relative_alt`=相对 home，均 mm）。MAVLink 的 `GPS_RAW_INT` 只有 `alt`，
  **没有相对高度字段**（vendor 解码器 fieldnames 可核）；本 GCS 一直在发
  `request_data_stream(..., MAV_DATA_STREAM_ALL, 10, ...)`，而 `MAV_DATA_STREAM_POSITION = 6`
  的注释写明 "Enable LOCAL_POSITION, GLOBAL_POSITION_INT messages"，即飞机很可能早就在发，
  只是被 `fromMessage` 的 default 分支丢掉了。
- `main_snapshot.js` 的车辆项字段为 `sysid/label/armed/mode/linkAgeMs/alert/stage/durationMs/x/y/lat/lng/heading`，**无高度**。

**(c) 垂直基准没有来源。**

- 固件 `SHOW_ORIGIN_AMSL`（`AC_ShowManager.cpp:73-80`）：全名 `SHOW_ORIGIN_AMSL`，`@Units: mm`，
  `@Range: -10000000 10000000`，默认 **0 = 未设置**（`ORIGIN_LAT/LNG` 默认 0、`ORIENTATION` 默认 -1 同属"未设置"约定）。
- GCS 侧 `planeOrigin` 只有 `{lat, lng, orientation}`，**没有 AMSL**。
- 已有通路可用：`link/debug_cmds.js` 的 `paramRead(name)` → `fleet_link.js` 已处理 `PARAM_VALUE`。

### 2.6 顺带确认、但**本次不修**的既有缺口（记录备案）

`fleet/commands.js` 里**没有任何 `SHOW_ORIGIN_*` / `SHOW_ORIENTATION` 写入**：GCS 的
「设原点 / 自动对齐 / 表盘转 θ」只落在 GCS 本地 settings，固件侧的 `SHOW_ORIGIN_LAT/LNG/AMSL/ORIENTATION`
仍需另行下发（调试面板逐机写参数）。这是"两个事实来源"一类的隐患，属既有问题，不在 S1 范围。

## 3. 设计

### 3.1 three.js 的 vendor 机制

落点：

```
renderer/vendor/three/three.module.js      (原样)
renderer/vendor/three/three.core.js        (原样)
renderer/vendor/three/LICENSE              (MIT，原样)
renderer/vendor/three/addons/OrbitControls.js    (改 1 处 specifier)
renderer/vendor/three/addons/CSS2DRenderer.js    (改 1 处 specifier)
```

新增 `tools/vendor_three.js` 作为**唯一可复现来源**：按 pin 的版本 `npm pack`（cache 落工作区）→ 解包 →
只取上述文件 → 把 addon 的 `} from 'three';` 改为指向 `../three.module.js` 的相对路径 → 打印版本与
各文件 sha256。仓库不 vendor 整包（5.6 MB tgz / 6.6 MB build 目录），只入仓实际引用的 5 个文件（≈2.2 MB）。

**不用 import map**（§2.2）；**不改 CSP**。回归加一条断言：`renderer/vendor/three/**` 中裸 `from 'three'` 计数为 0
（防升级时忘改 specifier）。

被否方案：只 vendor 核心、自己写 orbit 相机（约 120 行）——省掉"改第三方文件"的味道，但
OrbitControls 的阻尼/平移/触屏手感不是 120 行能补齐的；而 vendor 脚本 + 断言已让改动可复现、可审计。

### 3.2 视图注册表与能力声明（`renderer/app.js` 收口）

现状注册项只有 `{ label, draw, hit }`，而 `app.js` 另有硬分支。扩为：

```js
{ label, canvas, caps: { marquee, pan, wheel, contextmenu, originDrag, viewbar },
  mount(), unmount(), onEnter(), onLeave(), resize(), draw(live) -> 可见数量, hit(x, y) }
```

必须收口的硬分支（逐个改为查 `caps`）：`renderFrame()` 的 points 特判、`mousedown` 的 originDrag/marquee、
`mousemove` 的中键平移与框选、`mouseup`、`wheel`、`mouseleave`、`contextmenu`。
三维的 caps：`{ marquee:false, pan:true, wheel:true, contextmenu:true(仅 preventDefault), originDrag:false, viewbar:true }`。
`config.view` 已支持任意注册名（`viewModes[c.view]`），`filterbar.addViewSwitcher` 已按注册表生成，两者不改。

### 3.3 视图模块 `renderer/views/three3d.js` 与 `three_math.js`

- `three3d.js`：自持 `Scene` / `PerspectiveCamera` / `WebGLRenderer` / `OrbitControls`；**按需渲染**
  （`renderSoon()`，与 `plane2d` 同款；不挂无限 rAF——省电，且让回归可确定）。
- `three_math.js`：**不 import three** 的纯函数层，供 `node --test` 直接测试（§4.1）。three 相关对象只存在于
  `three3d.js`。这条分层是本 spec 可测性的前提。
- 尺寸：沿用 `fitCanvas` 的教训（见 `app.js:42-53` 注释），量 **canvas 自身盒子**，不用父元素 rect。

场景四层，各自独立开关：

| 层 | 内容 | 规模手段 |
|---|---|---|
| 地面参考 | 自适应地面网格 + 原点十字 + 北向指示（与二维同语义） | 单次几何 |
| 机队 | 位姿标记 + 逐实例颜色（复用 `points.alertColor` 四色）+ 朝向 | 一个 `InstancedMesh` |
| 舞步 | 设计点菱形（含 z）+ 对位匹配连线 + 竖直偏差线 | `InstancedMesh` + 一个 `LineSegments` |
| 标签 | 选中/告警/悬停子集的文字 | `CSS2DRenderer` DOM 覆盖 |

### 3.4 DOM 与 canvas

`index.html` 声明 `<canvas id="three" class="hidden">`，与 `#points` 并列；按 `state.view` 切显隐。
空态 `#emptystate` 继续由 `draw()` 返回的可见数量驱动（`n > 0`）。

### 3.5 数据通路（三条，全部为主进程改动）

**(a) 舞步设计点 z + 版本兼容 + **轴向/符号对齐固件契约**（`fleet/showlib.js`、`tools/make_showset.js`）**

> **2026-09-12 追补（实现期发现，已与用户确认按此收口）**：本 spec 初稿写的"取 `pos_z_mm`
> 经 `nedToDesign`"是错的。固件契约是 **x=东、y=北、z=上正**，三处源码一致：
> `ShowFile.h:60-62` 的字段注释、以及读取端 `AC_ShowManager.cpp:563`（`show_xy_to_north_east(...,
> kf.pos_x_mm, kf.pos_y_mm, ...)`）与 `:572`（`alt_m = kf.pos_z_mm * 0.001f; // up-positive`）。
> 也就是说 show 文件帧与项目 design 帧 C_g **完全一致**，既不该换轴也不该取负。
> 而 GCS 生成端 `tools/make_showset.js` 三个轴**全反**（`pos_x` 写北、`pos_y` 写东、`pos_z` 写下正），
> `fleet/showlib.js` 又把 `pos_x` 当北读再换轴——两者互相抵消，于是 GCS 自洽、与固件不一致。
> **这有安全含义**：`fleet/gcs_core.js:showlibUpload` 会把 `.show` 字节经 MAVLink FTP 写到机上
> `/show/show.bin`；今天固件因版本号拒收（静默的运气），一旦只修版本号而不修轴向，固件就会
> **接受并飞一套镜像编排**。故版本号与轴向必须同批修。
> 另记（**不在本 spec 范围**）：固件侧 `Tools/autotest/show_multi/gen_show.py` 也写 `alt_mm =
> -alt_m*1000`（下正），与固件读取端的上正约定同样矛盾，留待固件侧处理。

- 版本判定放宽为接受 `2`（并保留 v1 读取能力，见 §4.1 兼容矩阵）。
- `designed` 改为**直读**首帧：`{x: pos_x_mm/1000, y: pos_y_mm/1000, z: pos_z_mm/1000}`
  （不换轴、不取负；z 天然上正，与 design 帧一致）。
- `tools/make_showset.js`：`version = 2`；并写正确的轴与符号——`xe → pos_x`、`yn → pos_y`、
  `zM → pos_z`（zM 为上正设计高度）。消除"GCS 上传的文件固件拒收"与"上传镜像编排"两个缺陷。
- 影响面：既有 `test/showlib.test.js` 与其它使用 v1 夹具的测试需同步（见 §4.1）。
  磁盘夹具（`Tools/show_gcs/build/`）不入仓（根 `.gitignore:83`），无需重建提交。

**(b) 机队实测高度（`link/telemetry.js` → `main_snapshot.js`）**

- 新增 `GLOBAL_POSITION_INT` case 作为**唯一**高度源：`altM`（mm → m，AMSL）与 `relAltM`（相对
  home）；`GPS_RAW_INT` 去掉高度、继续供 lat/lon/fix/cog（一个基准一个来源，二者不可能互相矛盾）。
  快照车辆项增加 `alt`；`relAltM` 在 S1 不被消费，留给 S2/S3。
- `fleet/filters.js` 的 `TELEMETRY_ALIAS` 同步加 `alt`（遵守"加字段必同步"的既有注释约定）。
- `link/debug_cmds.js` 的 `TELEMETRY_MSGS` 增加 `GLOBAL_POSITION_INT`（显式订阅，不靠 ALL 流的
  默认行为兜底）；`test/debug_cmds.test.js` 的断言是 `length >= 5` 下界与"操作数 == 列表长度"，
  加一条不会打破。

**(c) 垂直基准 = 固件 `SHOW_ORIGIN_AMSL`（主进程）**

- 经已有 `paramRead('SHOW_ORIGIN_AMSL')` 读每机值（固件单位 **mm** → m），缓存在 `fleet/manager.js`，
  随快照带出 `originAmsl` 与一致性标记（各机是否一致）。
- 渲染语义：设计点画在 `originAmsl + designed.z`；机队用 `alt`（AMSL）；二者可直接比较。
- **歧义与降级**：`0` 视为未设置（与 `ORIGIN_LAT/LNG` 同约定）⇒ 海平面场地会退化为相对高度显示，
  这一点必须写在 UI 提示里；基准未知或各机不一致时**不画竖直偏差线**，明示原因，
  **不得用 0 冒充已知基准**。

### 3.6 相机与交互

- 透视相机；默认方位角对齐**舞步 θ**（与二维表盘同一语义），俯仰 45°，target = 机队质心。
- `OrbitControls`：左键拖旋转、中/右键拖平移、滚轮缩放。三维 `marquee:false`，左键拖不承担框选；
  保留二维的 `suppressClick` 语义（拖动 > 4px 后释放不得触发点选）。
- `contextmenu` 只 `preventDefault`（给 OrbitControls 让路），不弹菜单——二维的"在此设置原点"是编辑动作。
- viewbar 按钮改为三维视角组：俯视 / 侧视 / 正北 / 斜 45° / 框住全部（fit）/ 复位。
  实现上：三维视图向 `#stage` 挂**自己的 bar**（与二维 viewbar 同位置同观感），
  两者的显隐由各视图的 `caps.viewbar` 决定；现有 `buildViewBar()` 里
  `state.view === 'plane2d' ? 'flex' : 'none'` 的硬判断改为查 caps，二维 bar 本身不改。
  **表盘（视口旋转、舞步 θ）不出现在三维**——它们是二维的编辑控件。
- 相机**锁定滚转**（保持 OrbitControls 默认 up 向量，不引入 roll）：地面站里"地平线歪了"
  会让高度判读变难，S1 不提供该自由度。
- 拾取：`Raycaster` → instanced `instanceId` → sysid，按像素半径阈值命中；单击开单机详情、
  Ctrl/⌘ 单击多选、点空清空（与二维/点阵同义）。悬停只做高亮 + 标签。
- 高度标尺：z 轴按米标注；地面网格步长自适应（复用 `plane2d.gridStep` 思路，不重复造）；
  比例尺遵守"只有一处"的约定，放画布左下角（三维用 DOM HUD）。

### 3.7 图层语义与偏差分离

- 对位图层复用**同一个** `state.showPlacementLayer`：二维切开关三维跟着变，反之亦然；
  plan 仍由服务端 `placementCompute` 算，三维不引入第二个事实来源。
- 三维比二维多画**高度**：设计点菱形按 `originAmsl + designed.z` 悬浮、机位按其 `alt`、二者之间画竖直线。
- **平面偏差与竖直偏差分开报**：平面用 plan 既有的 `dev`；竖直用 `(originAmsl + designed.z) − alt`。
  理由：高度差 3 m 而平面 0.2 m 是两层错位，合成成 3.01 m 一个数会让操作员看不出该动谁。
- 配色沿用图例承诺：设计点标记用 **accent**（沿用上次修复波次的结论——用偏差色会在"摆得准"时
  与机位填充同色而不可见），匹配线绿/黄/红按 match/overDev；标记绘制顺序在机位之后。

### 3.8 错误与降级

| 情况 | 行为 |
|---|---|
| **WebGL2 不可用** | 不白屏：视图内给方向性文案（"当前环境不支持 WebGL；请用带硬件加速的浏览器，或给 Electron 加 `--enable-unsafe-swiftshader`"）；视图切换按钮保持可点但落在该提示；若持久化的 `config.view` 为 `three3d` 则启动回退二维 |
| vendor 模块 import 失败 | 同上路径（捕获 import 错误 → 文案），不让异常冒泡成白屏 |
| 未连接 / 无机队 | 复用 `#emptystate` 方向文案 |
| 未加载舞步集 | 只画地面与机队，明示"未加载舞步集" |
| 基准未设置或各机不一致 | 不画竖直偏差线，明示"高度基准未知 / 各机基准不一致"，不给假数 |

### 3.9 视觉规范

颜色一律走 token（`core/theme.js` 的 `getVar`）；状态四色复用 `points.alertColor`；
字体沿用 vendor 的 Inter / JetBrains Mono（CSS2D 是 DOM，天然继承）。
三维需要的新视觉（地面网格色、远端淡化）**先加 `renderer/styles/tokens.css` 并三主题同步**
（night-cyan / amber / magenta），遵守 DESIGN.md「新视觉先加 token」。
三维不是默认视图（默认仍二维），选择持久化在 `config.view`。

## 4. 测试与验证

### 4.1 纯逻辑单测（`node --test`，必须新增）

- 新增 `test/renderer_three.test.js` 打 `three_math.js`：世界坐标合成（`originAmsl + designed.z`，
  含 `designed.z` 缺省与 `originAmsl` 未设置两种退化）、竖直/平面偏差分离（基准未知时必须返回"无偏差"
  而非 0）、相机预设球坐标、fit 包围盒、拾取阈值换算、`world→screen` 投影、网格步长、高度标尺文本。
- 扩展 `test/showlib.test.js`：**v1/v2 兼容矩阵**（v2 解析通过、`z` 提取正确、坏版本仍拒绝、CRC 不变）。
- 扩展遥测/快照测试：`GLOBAL_POSITION_INT` → `altM`/`relAltM` 映射（mm→m）、`GPS_RAW_INT` 不再
  报高度（钉住单一来源）、订阅表含该报文、快照带 `alt` 与 `originAmsl` 一致性标记，并补两条
  安全规则守护（`0`=未设置 → `null`；各机不一致 → `false`）。

### 4.2 `ui_drive.js`（必须新增断言；只测接线与场景图，**不测像素、不测帧率**）

先加启动参数 `--enable-unsafe-swiftshader`（README 与计划同步）。

| # | 断言 | 证明什么 |
|---|---|---|
| 1 | 视图 seg 出现「三维」；切过去后 `#three` 可见、`#points` 隐藏 | 注册表与 canvas 切换接线 |
| 2 | **不带 swiftshader 跑同一用例**：必须出现 WebGL 不可用提示且不白屏 | 本机默认状态即是该故障路径的天然夹具 |
| 3 | 相机预设按钮改变相机状态（读视图暴露的 `debugState()`，不读像素） | 预设与 fit 真接上了 |
| 4 | 用 `world→screen` 算出合成车辆的屏幕点并点击 → 详情打开；Ctrl 点击 → 多选 | 拾取链（阈值 + 实例 id → sysid） |
| 5 | 对位图层开关在三维下生效（共享 `state.showPlacementLayer`；场景对象计数变化） | 三维/二维同一开关，无第二事实来源 |
| 6 | `originAmsl=0`（未设置）与各机不一致两种输入 → 不画竖直偏差且文案存在 | 基准降级不是"沉默的 0" |
| 7 | `renderer/vendor/three/**` 裸 `from 'three'` 计数为 0 | 防升级 three 时忘改 specifier（§3.1 的隐患） |

第 1/4/5 条要做**负向对照**（把 /tmp 副本的产品代码改坏后断言必须变红），沿用本项目已有做法
（上次修复波次正是靠负向对照证明断言不是空转）。

### 4.3 只能人工/截图证据（写进计划，不谎称自动化）

三维队形的空间可读性（透视、遮挡、标签锐度）、三主题配色、**真实浏览器 1000 架性能基准**——
用 `tools/shots.js` 出证据图，连同浏览器基准说明记入
`docs/superpowers/plans/2026-09-12-show-gcs-3d-view-evidence.md`（日期随实现当日调整，与既有
`*-evidence.md` 命名一致）。明确写明：WSL/Electron 下不设帧率断言（SwiftShader），
性能只在真实浏览器量。

### 4.4 回归基线（改动前后都必须记录）

`node --test test/` **本会话实测 191 pass / 0 fail**（2026-09-12；`HANDOFF.md` 记录的 173 是
2026-09-10 修复波次时的旧值，之后又加了用例）。
`ui_drive` **本会话实测 56/56 passed**（命令：`WAYLAND_DISPLAY=wayland-0 /usr/bin/electron
tools/ui_drive.js --no-sandbox --disable-gpu --disable-dev-shm-usage --ozone-platform=wayland`，
退出码 0；`HANDOFF.md` 记录的 52/52 同样已过时）。改动后两项都不得下降（新增断言另计）。
提交前 `git diff --check` 无输出、`Tools/scripts/check_branch_conventions.py --base-branch origin/show-mode` 全过。

## 5. 开放项

1. **原点未下发机队**（§2.6）：GCS 的 lat/lng/orientation 与固件 `SHOW_ORIGIN_*` 是两个事实来源。
   与三维直接相关的后果是垂直基准要靠读参数对齐。是否在 S2/S3 之前补一条"批量下发原点"通路由用户定。
2. `SHOW_ORIGIN_AMSL == 0` 的海平面歧义（§3.5c）：是否需要新增"已设置"标志或改用 `ORIGIN_LAT/LNG` 非零作为判据。

## 6. 明确不做

- 不重写点阵/二维视图（被否方案 B，见 §0/D4）。
- 三维不做原点/θ 编辑（D5），不做 3D 框选（D10）。
- 不引入构建步骤（保持渲染层零构建原生 ES modules），不引入 import map，不改 CSP。
- 不做人为档位上限（D11）；不设帧率断言。
- 不修 §2.6 的原点下发缺口（S1 只记录）。
- 不触碰固件（本 spec 全部改动在 `Tools/show_gcs/` 内；固件只有既有参数被读取）。

## 7. 阶段（供 writing-plans 分解）

| # | 任务 | 关键验收 |
|---|---|---|
| T1 | `tools/vendor_three.js` + vendor 5 文件 + 裸 specifier 断言 | 断言 7；CSP 不变 |
| T2 | `three_math.js` 纯函数层 + 单测 | §4.1 新增用例全绿 |
| T3 | `app.js` 能力声明收口 + `#three` canvas + 视图切换 | 断言 1；既有 56 条不降 |
| T4 | `three3d.js`：场景/相机/OrbitControls/按需渲染/地面层/机队层/拾取/标签/降级 | 断言 2、3、4 及负向对照 |
| T5 | 数据通路 (a)：`showlib.js` v2+z、`make_showset.js` v2 | §4.1 兼容矩阵 |
| T6 | 数据通路 (b)：telemetry `alt` + 快照字段 | §4.1 遥测用例 |
| T7 | 数据通路 (c)：`SHOW_ORIGIN_AMSL` 读取 + 一致性标记 + 降级 | 断言 6 |
| T8 | 舞步层：设计点 z + 竖直偏差线 + 图例 | 断言 5 + 人工截图 |
| T9 | `ui_drive.js` 全部新断言 + swiftshader 参数 + README | 断言 1–7 全绿 |
| T10 | 证据文档：截图 + 真实浏览器 1000 架基准 | evidence 文档 |

## 8. 交界面（ArduPilot AGENTS）

- 改动全部位于 `Tools/show_gcs/`（含 `renderer/`、`tools/`、`test/`），不涉及固件、不改 `modules/`、不改参数索引。
- 代码提交前缀 `Tools: show_gcs`（与既有 11 个对位图层提交同一先例）。
- **本 spec 文件的前缀必须是 `docs:`**：`Tools/scripts/allowed_subsystems.py` 把 `docs/` 路径归给
  子系统 `docs`，CI 的 `check_branch_conventions.py` 会拒绝 `Tools:` 前缀的 `docs/**` 文件
  （实测：`... is not part of subsystem 'Tools'; it belongs to: docs`）。
  注：现存 40 余个 spec/plan/evidence **均未跟踪**（`git ls-files docs/superpowers` 仅 3 个），
  历史上两个被跟踪的（`c5e5b844da`、`e45b79572e`）用的是 `Tools:` 前缀，属不合格写法——
  它们未触发检查只因已推送、不在检查范围内。本文件按规则用 `docs:`。
- 新增依赖只入仓 vendor 文件（无 npm 运行时依赖），符合 DESIGN.md「离线自足、无 CDN」。

## 9. 决策记录

| 被否方案 | 理由 |
|---|---|
| Babylon.js / deck.gl / regl | 体积或表达力不匹配（§0/D2：用户要成熟库，但离线和零构建约束下 three 最合） |
| 用 import map 引 three | CSP 实测拦截内联 importmap（§2.2）；放宽 CSP 不可接受 |
| 自己写 orbit 相机 | 手感与维护成本；vendor 脚本 + 断言已足够可控（§3.1） |
| 让 three 全面接管点阵/二维（方案 B） | 改动面覆盖 `points.js`+`plane2d.js` 及其 191 个单测与 `ui_drive` 全部断言，风险远大于收益 |
| 复用现有 canvas 混用 2D/WebGL（方案 C） | 技术不可行：一个 canvas 只能有一个上下文类型 |
| 按机数分档上限 / 自适应降级 | 用户真实使用路径是硬件加速浏览器，档位属过度设计（D11） |
| 纯相对高度 / GCS 自行标定 AMSL | 前者有常值偏差、后者新增第二事实来源（§0/D7） |
