# ShowGCS 三维视图 S1 证据（截图 + 回归门 + 数据通路缺陷）

> 日期：2026-09-12 ｜ 计划：`2026-09-12-show-gcs-3d-view.md`（Task 10）｜ spec：
> `docs/superpowers/specs/2026-09-12-show-gcs-3d-view-design.md`（§3 设计、§4 验证）
> 分支：show-mode ｜ 基线提交：`01605554e3`
> 环境：WSL2（内核 `6.6.87.2-microsoft-standard-WSL2`）、系统 Electron `v43.6.0`、
> Node `v26.8.1`、**无 GPU**（`drmGetDevices2() has not found any devices`）

本文记录本次实际观测到的输出：两条回归门的原文、六张截图的产生方式与被捕获时的
真实场景数字、本子项目查出并修掉的四个既有缺陷与一处自身代码缺陷（§4），以及本机限制
与尚未测量的浏览器基准。文中没有任何未运行的命令或推算出来的数字；所有数字都来自下面的
命令输出与探针 stdout。

> §1.2、§1.3 与 §2 的截图在修掉 §4 那条标签层缺陷的提交之后重跑/重拍；§1.1 是同一次
> 复跑的结果。**§1.1–§1.3 与 §7 在最终修复波（whole-branch review 的 6 条）之后又整体
> 重跑了一次**，是同一棵最终树上的数字。**§2 的截图随后也在 `873ac5df46`（最终修复波）
> 之后用同一探针、同一场景整体重拍**（五张重拍 + 新增第⑥张浅色主题），所以图里的三维
> 工具条已经是修复后的偏移，浅色主题也第一次进了图（§2.1/§2.2）。重拍之后 §1 的三条门
> 又各复跑一次，通过/失败数与退出码与下面的原文一致。

## 1. 回归门（本次实测）

### 1.1 纯逻辑单测

```bash
cd Tools/show_gcs && node --test test/
```

```text
ℹ tests 220
ℹ suites 0
ℹ pass 220
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 15675.033006
```

退出码 0。**220 pass / 0 fail**（Task 9 冻结时的同名命令也是 220；本次为最终修复波
（§7）之后的新一次运行，数字与 §1.2/§1.3 同一棵树）。

### 1.2 UI 驱动回归（带 `--enable-unsafe-swiftshader`）

```bash
cd Tools/show_gcs && WAYLAND_DISPLAY=wayland-0 /usr/bin/electron tools/ui_drive.js \
  --no-sandbox --disable-gpu --disable-dev-shm-usage --ozone-platform=wayland \
  --enable-unsafe-swiftshader
```

三维块原文（GL 的 `GPU stall due to ReadPixels` 性能提示在原始 stderr 里与
这些行交错出现，与判定无关，此处按 PASS/FAIL 行照抄）：

```text
PASS  三维 view switcher appears and activates
PASS  the 3D canvas replaces the point canvas
PASS  while 3D is active the view switcher is hit-testable  -- hit=BUTTON[three3d] barTop=65px barY=134 switchY=80
PASS  the 3D view reports a usable WebGL context  -- ok
PASS  the 3D view either renders or explains the missing WebGL
PASS  the 3D scene holds the fleet and the design points  -- {"azDeg":-45.00000000000001,"elDeg":44.999999999999986,"distM":28.124999999999993,"target":{"x":5,"y":5,"z":7.5},"counts":{"fleet":3,"design":3,"lines":0},"truncated":false,"noAlt":0,"theme":{"clear":"#0A0E13","grid":"#1B2430","gridMajor":"#26313F","design":"#35C4F0"},"datum":"known"}
PASS  a 3D camera preset moves the camera  -- el 44.999999999999986 -> 89.8999999999998
PASS  the 3D view projects a vehicle to a screen point  -- {"x":440.87887607995725,"y":382.33378192576987}
PASS  clicking a 3D marker opens the vehicle modal
PASS  an unset datum is reported, not silently treated as 0
PASS  the degradation note is visible while the datum is unset
PASS  the degradation note clears once the fleet agrees on a datum
PASS  a datum the fleet disagrees on is reported as inconsistent
PASS  the note names the disagreement, not a generic failure
PASS  a vehicle with no reported altitude is excluded, not drawn at z=0  -- {"noAlt":1,"fleet":2,"lines":0}
PASS  the placement layer drives 3D lines too
PASS  the HUD reports the horizontal and vertical deviations apart  -- 平面偏差 0.00 m · 高度偏差 +0.00 m
PASS  the label layer is visible while the 3D view is active
PASS  clearing the placement layer clears the 3D lines
PASS  clicking 对位 computes a plan and draws 3D placement lines  -- showlib=true {"on":true,"lines":3}
PASS  the light themes re-skin the live 3D scene without a reload  -- {"theme":"light-day","want":"#F4F7FB","clear":"#F4F7FB","grid":"#DCE3EC"}
PASS  the 3D viewbar is removed once 3D is left
PASS  the 3D readouts are hidden once 3D is left
PASS  leaving 3D unmounts the view

ui_drive: 80/80 passed
```

退出码 0；`grep -c '^PASS'` = 80、`grep -c '^FAIL'` = 0、`grep -c 'ui_drive ERROR'` = 0。
**80/80**（56 条既有 + 24 条三维新增；最终修复波 §7 又加 5 条，分母 75 → 80）。本轮是
最终修复波之后的最终树。

### 1.3 同一驱动**不带**该参数（降级路径，按设计失败）

```bash
cd Tools/show_gcs && WAYLAND_DISPLAY=wayland-0 /usr/bin/electron tools/ui_drive.js \
  --no-sandbox --disable-gpu --disable-dev-shm-usage --ozone-platform=wayland
```

三维块原文：

```text
PASS  三维 view switcher appears and activates
PASS  the 3D canvas replaces the point canvas
PASS  while 3D is active the view switcher is hit-testable  -- hit=BUTTON[three3d] barTop=null barY=null switchY=80
FAIL  the 3D view reports a usable WebGL context  -- no-webgl
PASS  the 3D view either renders or explains the missing WebGL
FAIL  the 3D scene holds the fleet and the design points  -- {"azDeg":0,"elDeg":0,"distM":0,"target":{"x":0,"y":0,"z":0},"counts":{"fleet":0,"design":0,"lines":0},"truncated":false,"noAlt":0,"theme":{"clear":null,"grid":null,"gridMajor":null,"design":null},"datum":"unknown"}
FAIL  a 3D camera preset moves the camera  -- el 0 -> 0
FAIL  the 3D view projects a vehicle to a screen point  -- null
FAIL  clicking a 3D marker opens the vehicle modal
PASS  an unset datum is reported, not silently treated as 0
FAIL  the degradation note is visible while the datum is unset
FAIL  the degradation note clears once the fleet agrees on a datum
PASS  a datum the fleet disagrees on is reported as inconsistent
FAIL  the note names the disagreement, not a generic failure
FAIL  a vehicle with no reported altitude is excluded, not drawn at z=0  -- {"noAlt":0,"fleet":0,"lines":0}
FAIL  the placement layer drives 3D lines too
FAIL  the HUD reports the horizontal and vertical deviations apart  -- 当前环境不支持 WebGL，三维视图不可用；请用带硬件加速的浏览器，或给 Electron 加 --enable-unsafe-swiftshader
FAIL  the label layer is visible while the 3D view is active
PASS  clearing the placement layer clears the 3D lines
FAIL  clicking 对位 computes a plan and draws 3D placement lines  -- showlib=true {"on":false,"lines":0}
FAIL  the light themes re-skin the live 3D scene without a reload  -- {"theme":"light-day","want":"#F4F7FB","clear":null,"grid":null}
PASS  the 3D viewbar is removed once 3D is left
PASS  the 3D readouts are hidden once 3D is left
PASS  leaving 3D unmounts the view

ui_drive: 66/80 passed
```

（`drmGetDevices2() has not found any devices`、Electron 的 `handshake failed` 等 stderr 与判定
无关，此处按 PASS/FAIL 行照抄。）

`grep -c '^PASS'` = 66、`grep -c '^FAIL'` = 14、`grep -c 'ui_drive ERROR'` = **0**：
**这一轮没有中断**，照常打印汇总（旧版本会在第 2 个 FAIL 处抛异常终止；Task 9 加的守卫
让它走完全程）。退出码 1（`failed.length` 非零，符合驱动约定）。

上引原文里只有一个字段不逐次稳定：`the 3D scene holds the fleet…` 那行末尾的 `"datum"`
取决于快照是否已把 `SHOW_ORIGIN_AMSL` 送到渲染层——重拍时复跑两次分别读到 `known` 与
`unknown`，而分母始终 66/14、退出码始终 1，与这行无关。

按设计失败的 14 条（全部依赖真实 WebGL2 上下文）：WebGL 上下文可用、场景持有
机队与设计点、相机预设改变相机、机位投影到屏幕点、点选 3D 标记开详情、基准未设置
提示可见、基准恢复后提示消失、基准不一致文案、对位图层驱动 3D 连线、HUD 分开报两个偏差、
标签层在三维激活期间可见、**未报高度计数（§7 缺陷 2）**、**对位按钮算 plan（§7 缺陷 4）**、
**浅色主题重读（§7 缺陷 3，CSS 那半通过、渲染层那半读不到 WebGL 场景）**。

**为什么通过数是 66**：56 条既有断言 + **10 条与环境无关的三维断言**。后 10 条在无 WebGL
时也必须通过，它们证明的正是降级路径本身：视图切换按钮出现并激活、`#three` 换下 `#points`、
**三维激活期间切换器仍可命中（§7 缺陷 1；无 WebGL 时没有三维工具条，所以天然不被压住）**、
"要么渲染要么说明 WebGL 缺失"、基准未设置/不一致仍被如实上报、收起对位图层后连线为 0、
离开三维后 viewbar 移除、读数隐藏、**离开三维后 `mounted === false`（§7 缺陷 5）**。

## 2. 截图（人工证据）

### 2.1 产生方式

截图来自**真实应用**（不是示意图）：一次性探针
`Tools/show_gcs/.probe_tmp/shots3d.js`（**取证后已删除**，不入仓），在隐藏的 offscreen
Electron 窗口里跑 `ShowGcsApp`，用与 `ui_drive` 相同的启动参数（本机 WebGL2 只存在于
SwiftShader 下）。既有截图工具 `tools/shots.js` 只驱动点阵/详情/设置/主题，不驱动三维
视图，故本任务另写一次性探针：

```bash
cd Tools/show_gcs && \
  UI_SHOTS_DIR=/home/goalizc/ardupilot/docs/superpowers/plans/2026-09-12-show-gcs-3d-view-evidence \
  WAYLAND_DISPLAY=wayland-0 /usr/bin/electron .probe_tmp/shots3d.js \
  --no-sandbox --disable-gpu --disable-dev-shm-usage --ozone-platform=wayland \
  --enable-unsafe-swiftshader
```

场景数据（探针 stdout 可核）：

- 舞步集由**真实生成器 CLI** 产生，再由**真实解析器**读入：
  `node tools/make_showset.js --out build/showset-3d-evidence --n 5 --layout l --alt-m 8`，
  输出 `show-01..05.show` + `show-init.json`；随后经 `fleet/showlib.js` 的
  `loadShowset` 解析，得到
  `[{"name":"show-01.show","designed":{"x":0,"y":0,"z":8}}, … {"designed":{"x":24,"y":0,"z":8}}]`
  （x/y 取 init 元数据，**z=8 来自文件本身**）。该目录在 `build/` 下，git 忽略。
- 原点是 `lat -35.353261, lng 149.175230, orientation 0`；5 架机位 = 各自设计点 +
  (0.4,0.3)/(0.6,-0.5)/(2.2,1.5)/(-0.5,0.6)/(1.8,-1.2) m 的场地偏移，
  高度 `altM` = 6/12/18/24/30 m，`SHOW_ORIGIN_AMSL` 5 架都报 `8000` mm（基准 8 m）。
  于是设计点画在 `8 + 8 = 16 m`，机队分布在 6–30 m，侧视下分层可见。
- 第④张的对位计划由**主进程真实摆位引擎**经同一 IPC 算出（探针 stdout：
  `placement plan: {"match":3,"overDev":2,"devThreshold":1}`）；HUD 里被比较的那架机由
  `actions.select(1)` 选中，应用自己渲染出 `平面偏差 0.50 m · 高度偏差 +10.00 m`
  （0.50 = `hypot(0.4, 0.3)`，+10.00 = `(8 + 8) − 6`）。
- 每张图都在 `m.draw()` 强制渲染后 `webContents.capturePage()` 落盘。

**修复后重拍（2026-09-12，标签层缺陷见 §4）**：五张图用同一探针、同一场景整体重拍，所以
画面里的标签文字是本文要证明的东西。重拍时 4 条健康链路在每次截图前重新打心跳，让顶栏
"异常"计数稳定为 1（只有 Unit-5 带 error 状态），不再随运行时长漂移；其余场景参数与
上面完全一致。

**最终修复波后重拍（2026-09-12，`873ac5df46`）**：§2 的图在最终修复波之后又整体重拍了一次
（第①–⑤张按上面的探针与参数重拍，另加第⑥张），所以现在图里的三维工具条已经是修复后的
偏移——探针实测 `barTop=65px barY=134 switchY=80`，切换器中心的 `elementFromPoint` 是
`BUTTON[three3d]`（§7 缺陷 1）。第⑥张由探针调用应用自己的主题切换
（`widgets/theme_menu.js` 的 `switchTheme('light-day')`，不是手改 DOM 属性），把浅色主题
直接作用在活着的三维场景上：`debugState().theme` 实测为
`clear #F4F7FB / grid #DCE3EC / gridMajor #C2CCDA / design #2563EB`（§7 缺陷 3）。第①–⑤张
的场景数字（`target`/`dist`/`counts`/对位计划/HUD）与重拍前完全一致（下表为重拍时实测）。

### 2.2 六张图

| 文件 | 内容（一行说明） | 捕获时 `debugState()` |
|---|---|---|
| `1-iso45-fleet-design.png` | 斜 45°（三维默认取景，`fit` 后即 iso45）：5 架机（绿=正常、红=异常）+ 悬浮在 16 m 的 5 个青色设计点 | `az -45 / el 45 / dist 82.89 / target (12.9, 12.15, 18.0) / counts fleet 5 design 5 lines 0 / datum known` |
| `2-top.png` | 俯视：同一场景的正上方视角，可见机位相对设计点的平面偏移（含红色异常机与"红方格"形状标记） | `az 0 / el 89.9 / dist 71.84 / counts 5/5/0 / datum known` |
| `3-side.png` | 侧视（仰角 8°）：高度分层最清楚的一张——6/12/18/24/30 m 的机队与 16 m 的设计点分布在不同高度带上 | `az 0 / el 8 / dist 88.42 / counts 5/5/0 / datum known` |
| `4-placement-layer.png` | 对位图层打开：3 条绿线（阈值内）+ 2 条红线（超差）从机位连到设计点，底部 HUD 同时给出 `平面偏差 0.50 m · 高度偏差 +10.00 m` | `az -45 / el 45 / counts fleet 5 design 5 lines 5 / datum known` |
| `5-datum-unset.png` | 基准未设置（`SHOW_ORIGIN_AMSL=0`）的降级态：读数为 0，底部提示 `未取到高度基准（SHOW_ORIGIN_AMSL），未比较高度`，不画高度比较 | `az -45 / el 45 / counts 5/5/0 / datum unknown` |
| `6-light-theme.png` | 浅色主题（`data-theme='light-day'`）下的同一三维场景：视图底色与网格改用该主题的 `--fade3d`/`--grid3d`/`--grid3d-major`，设计点改用该主题的 accent 色，标签底片与左下角比例尺叠片都改用该主题的 `--bg-inset`（叠片见追补三）；机队、设计点、标签层与第①张同场景 | `az -45 / el 45 / dist 82.89 / target (12.9, 12.15, 18.0) / counts 5/5/0 / datum known / theme clear #F4F7FB grid #DCE3EC gridMajor #C2CCDA design #2563EB` |

图像为 1280×800 PNG，由 `capturePage()` 直接落盘，未经任何后处理或美化。

标签层（spec §3.3 / D9 的"选中/告警/悬停子集"）在六张图里都真的可见：宿主
`#three-labels` 的 `display` 为 `block`，每张图至少画出 Unit-5（error 状态）的 `Unit-5`
标签，第④张另有被选中的 Unit-1 的标签。探针每次截图时实测：

```text
labels[1-iso45-fleet-design.png] = {"cls":"","kids":1,"display":"block","visible":1,"text":["Unit-5"]}
labels[2-top.png]                = {"cls":"","kids":1,"display":"block","visible":1,"text":["Unit-5"]}
labels[3-side.png]               = {"cls":"","kids":1,"display":"block","visible":1,"text":["Unit-5"]}
labels[4-placement-layer.png]    = {"cls":"","kids":2,"display":"block","visible":2,"text":["Unit-5","Unit-1"]}
labels[5-datum-unset.png]        = {"cls":"","kids":1,"display":"block","visible":1,"text":["Unit-5"]}
labels[6-light-theme.png]        = {"cls":"","kids":1,"display":"block","visible":1,"text":["Unit-5"]}
```

（修复前同一探针测到的是 `{"cls":"hidden","kids":1,"display":"none"}`——见 §4。）

> **第⑥张于本提交（追补二）重拍**：同一探针、同一场景另测到该标签的
> `chip:[{"bg":"rgb(225, 231, 239)","color":"rgb(24, 34, 48)"}]`，即 `light-day` 的
> `--bg-inset`/`--text`；修复前同一处读到的是 `rgba(8, 11, 15, 0.7)` 配同一个 `--text`。
> 上面 `labels[6-light-theme.png]` 那一行在重拍前后逐字符相同（同一 `Unit-5`、同一
> `display:block`）。第⑥张随后在「追补三」（提示条/比例尺底片 token 化）里又重拍了一次，
> 场景参数与本次逐字段相同。

> **说明（最终修复波后已重拍）**：六张图都在 `873ac5df46` 之后用同一探针、同一场景重拍，
> 所以第①–⑤张的三维工具条已经停在修复后的偏移（不再压在切换器上，缺陷 1），第⑥张直接
> 给出浅色主题下的活三维场景（缺陷 3）。`debugState()` 在最终修复波里新增了 `noAlt` 与
> `theme` 两个字段，上表已按重拍时的实测值列出。
> **其后第⑥张又在「追补二」里单独重拍过一次**（标签底片 token 化），场景与第①张同参数；
> 随后又在「追补三」里重拍过一次（提示条/比例尺底片 token 化），时效性以文末「追补三」的
> 「证据图的时效性说明（以本提交为准）」为准。

## 3. 本子项目查出并修掉的四个既有缺陷

四个缺陷都发生在 S1 要新建的高度/舞步数据通路上，都是**先于本子项目存在**的代码。

### 3.1 舞步文件版本字节：GCS 写 v1，固件要求 v2

- 现象：固件加载器要求版本 2——`libraries/AC_ShowManager/ShowFileParser.cpp:104`
  `if (version != ShowFile::FORMAT_VERSION)`，`ShowFile.h:42`
  `FORMAT_VERSION = 2`；而 GCS 生成器写 1，解析器又只认 1（`if (version !== 1) return
  { ok:false, reason:'UNSUPPORTED_VERSION' }`）。
  后果是**双向都不通**：GCS 自产舞步集上传给固件被拒（上传路径见
  `fleet/gcs_core.js:387` 的 `/show/show.bin`、`fleet/uploader.js:11`），真机在用的
  v2 文件 GCS 也解不了。
- 修复：`fleet/showlib.js:18-22` 接受 1 与 2、继续拒绝其它；
  `tools/make_showset.js:26` 默认写 `version = 2`。提交
  `8b4f5f2daf Tools: show_gcs read version 2 show files and their design height`。
- 证据/回归：`test/showlib.test.js` 的兼容矩阵——v2 解析通过并保住 z
  （`:70`）、v1 仍可读（`:95`）、未知版本仍被拒（`:102`）；本次 `node --test` 220/0 覆盖。

### 3.2 舞步文件 FRAME：GCS 生成端与解析端"两个错误互相抵消"

- 现象：固件契约是 **x=东、y=北、z=上正**，三处源码一致——
  `ShowFile.h:60-62` 的字段注释、`AC_ShowManager.cpp:563`
  `show_xy_to_north_east(…, kf.pos_x_mm, kf.pos_y_mm, …)`、`:572`
  `alt_m = kf.pos_z_mm * 0.001f; // up-positive`。而 GCS 生成端三个轴全反
  （`pos_x` 写北、`pos_y` 写东、`pos_z` 写下正），解析端又把 `pos_x` 当北读再经
  `nedToDesign()` 换轴——两侧错误抵消，于是**GCS 自洽、与固件互为镜像**。
  安全含义：`fleet/gcs_core.js` 的 `showlibUpload` 会把 `.show` 字节写到机上
  `/show/show.bin`；今天固件因版本号拒收（静默的运气），只修版本号不修轴向，
  固件就会**接受并飞一套镜像编排**，所以两者必须同批修。
- 修复：`tools/make_showset.js:39-45` 直写 `xe→pos_x`、`yn→pos_y`、`zM→pos_z`；
  `fleet/showlib.js:37-48` 直读三轴（不换轴、不取负），并删掉不再使用的
  `nedToDesign` 导入。提交
  `210d1aa074 Tools: show_gcs read and write show files in the firmware frame`。
- 证据/回归：`test/showlib.test.js:90-91` 独立于生成器与解析器，直接断言原始
  int32——`buf.readInt32LE(off + 5) === 12000`（east）、`-7000`（north），
  两个错误不可能再互相抵消；`:36-39` 直读断言、`:117-119` 断言 init 管 x/y、
  文件管 z。

### 3.3 全链路没有高度：GPS_RAW_INT 根本没有相对高度字段

- 现象：`link/telemetry.js` 曾在 `GPS_RAW_INT` 上取 `m.relative_alt`，但那条报文
  **没有这个字段**——vendored 解码器的字段表
  `mavlink.js:6860` 是
  `['time_usec','fix_type','lat','lon','alt','eph','epv','vel','cog','satellites_visible','alt_ellipsoid','h_acc','v_acc','vel_acc','hdg_acc','yaw']`。
  于是 `relAltM` 恒为 undefined，覆盖它的测试描述的是"线上不可能出现的报文"。
  高度其实在 `GLOBAL_POSITION_INT` 上（`mavlink.js:14163`：
  `alt`=AMSL、`relative_alt`=相对 home，均 mm），而 `fromMessage` 的 default
  分支把它整个丢掉了。
- 修复：高度改由 `GLOBAL_POSITION_INT` 作为**唯一来源**
  （`link/telemetry.js:61-70`，mm→m 写入 `altM`/`relAltM`）；`GPS_RAW_INT` 去掉高度、
  继续供 lat/lon/fix/cog（`:45-59` 注释写明原因）；`link/debug_cmds.js` 的订阅表
  显式加上该报文；`main_snapshot.js:57` 把 `alt` 带进快照。提交
  `d7bd96c66b Tools: show_gcs source altitude from GLOBAL_POSITION_INT`
  （快照/基准部分随后由 `f87f00d97d`、`ee22731cf6` 收口）。
- 证据/回归：`test/telemetry.test.js:66` GLOBAL_POSITION_INT → `altM = 612.345`、
  `relAltM` 换算；`:74` 钉住"GPS_RAW_INT 不再报高度"（单一来源）；
  `test/debug_cmds.test.js` 断言订阅表含该报文；`test/snapshot_plane.test.js` 钉住
  快照基准（`0`=未设置、各机不一致）。本次 220/0 覆盖。

### 3.4 三维点选是死的：raycaster 缓存了全泊位时的包围球

- 现象：three 的 `Points.raycast` 只在 `geometry.boundingSphere === null` 时计算一次，
  之后一直用缓存值——`renderer/vendor/three/three.core.js:28782`
  `if (geometry.boundingSphere === null) geometry.computeBoundingSphere();`、
  `:28784` `_sphere.copy(geometry.boundingSphere);`，随后
  `raycaster.ray.intersectsSphere(_sphere) === false` 就直接返回。而
  `three3d.js` 的 `buildScene()` 把全部 `MAX_FLEET` 槽位初始化到 1e6 m 外
  （`three3d.js:250`），真实机位要到第一次 `draw()` 才写入；只要**第一次** raycast
  落在那之前，缓存下来的就是"全部泊位"的球（半径 0，球心在 `[0,1e6,0]`），
  此后每次点选都在球测试处被拒，一个点也不会测——三维单击选机从未生效。
- 修复：`renderer/views/three3d.js:408-413` 在写入后用
  `fleetPoints.geometry.computeBoundingSphere()` 让包围球与缓冲同步（注释记录了机制）。
  提交 `9028a3a3b9 Tools: show_gcs cover the 3D view in the UI regression gate`
  （该提交同时把三维接进 UI 回归门）。
- 证据/回归：`tools/ui_drive.js:798-818` 先用 `screenPointForSysid(1)` 算出真实屏幕点，
  再在该点派发 mousedown/click，断言单机详情打开；带 swiftshader 的 75/75 中
  `PASS clicking a 3D marker opens the vehicle modal`。这条断言在修掉包围球之前
  不可能通过。

## 4. 已修缺陷与限制

- **本机没有 GPU。** 本文件里所有三维画面都是 **SwiftShader 软件渲染**的产物
  （WSL2 下 `drmGetDevices2() has not found any devices`；Electron 只有加
  `--enable-unsafe-swiftshader` 才有 WebGL2）。因此本文件的任何三维画面都
  **不代表真实硬件渲染下的性能**；本机帧率数字一律不作数，本文件也不给帧率断言
  （spec §0/D11、§4.3）。
- 隐藏窗口不参与合成，软件 GL 未真正光栅化，即使 `gl.finish()` 量出的
  10 万 fps 级数字也不可信（spec §2.1），故本文件不报告任何本机 fps。
- **已修缺陷（本子项目自身代码）：CSS2D 标签层从未被解除隐藏。** 现象：标签宿主
  `#three-labels` 在 `renderer/index.html:62` 带 `class="hidden"`，而渲染层没有任何代码
  移除该类——`three3d.js:99` 只把该元素交给 `CSS2DRenderer`，`onLeave()` 的隐藏清单也只
  覆盖 `three-note`/`three-scale`。于是 spec §3.3 / D9 的"选中/告警/悬停子集"标签在应用里
  全部不可见：CSS2D 对象确实已创建并挂在场景上，但父节点 `display:none`。
  修复前探针每次捕获实测
  `labels={"cls":"hidden","kids":1,"display":"none"}`，五张证据图里没有一处标签文字。
  修复：`renderer/views/three3d.js` 的 `onEnter()` 在 `mount()` 探测成功后
  `labelHost.classList.remove('hidden')`（`mount()` 在渲染器已存在时提前返回，`onEnter()`
  才是每次进入都会跑到的地方），并在 `onLeave()` 的 id 清单里加回 `'three-labels'`；
  回归断言：`Tools/show_gcs/tools/ui_drive.js` 新增
  `the label layer is visible while the 3D view is active`（在一架机被选中时读），
  离场断言 `the 3D readouts are hidden once 3D is left` 的 id 清单扩到三个。
  提交 `052b1ff38c Tools: show_gcs un-hide the 3D CSS2D label layer`。
  修复后测量：六张图（重拍后）宿主均为 `display: block`，每张至少一个可见标签
  （`visible: 1`），第④张 `visible: 2`、文本 `["Unit-5","Unit-1"]`（见 §2.2）；带
  swiftshader 的 `ui_drive` 由 74/74 变 **75/75**。
- 第⑤张图里机队高度仍是 AMSL 值而设计点是相对高度（基准未设置时视图不再比较二者），
  这正是该降级态的语义；图中读数为 `datum unknown`、提示文案可见。
- **浅色主题下三维 CSS2D 标签底片不跟随主题（当时只报告，后在文末追补二修掉）。**
  `renderer/styles/components.css:433` 的 `#three-labels .lbl3d` 曾用固定的
  `background: rgba(8, 11, 15, 0.7)` 配 `color: var(--text)`；`light-day` 的 `--text` 是
  `#182230`，于是深色文字压在深色底片上（按两个颜色算，对比度约 2:1），第⑥张图里的
  `Unit-5` 标签就是这种低对比状态。当时的浅色主题修复只覆盖**三维场景**（底色/网格/
  设计点，§7 缺陷 3）。底片后来改为 `--bg-inset`，第⑥张图随之重拍，见文末
  「三维标签底片 token 化（追补二，本提交）」。同一文件里同病的两个兄弟——
  `#three-note` 的 `rgba(8, 11, 15, 0.85)` 与 `#three-scale` 的 `rgba(8, 11, 15, 0.7)`——
  也在追补三里一并 token 化（受追补二的「只动这一个 chip」约束当时未动），见
  「三维提示条与比例尺底片 token 化（追补三）」。至此三维视图的每条样式声明里都不再出现
  字面量颜色。

## 5. 浏览器基准（真实硬件，**尚未测量**）

> **NOT YET MEASURED — 需要用户在自己的浏览器里跑。** 本机无 GPU，任何本机数字都不作数，
> 所以这里**不填任何帧率**。

请在有硬件 WebGL2 的机器上按以下步骤测量，并把机器/浏览器/数字补回本节：

1. 起服务端（GCS 内建 HTTP 模式）：

   ```bash
   node Tools/show_gcs/tools/gcs_server.js --ports 14650 --http 8787
   ```

2. 用带硬件加速的浏览器打开 `http://127.0.0.1:8787`，切到**三维**视图。
3. 造千架负载：`node Tools/show_gcs/tools/bench.js --count 1000 --seconds 30` 量的是
   **主进程消息管线**的吞吐（不是 GL 帧率）。要让三维场景里真有 1000 个机位标记，需让
   `gcs_server.js` 实际收进 1000 架机的遥测（真机 / SITL / 自建合成注入器均可）；
   本节要记的是**该场景下浏览器的帧率**。
4. 在浏览器控制台量平均帧率：连续数 `requestAnimationFrame` 5 秒的次数再除以 5
   （例如 `let n=0,t0=performance.now(); const f=()=>{n++; if(performance.now()-t0<5000)
   requestAnimationFrame(f); else console.log(n/5)}; requestAnimationFrame(f)`）。
5. 记录：机器的 CPU/GPU、浏览器与版本、`chrome://gpu` 里的 WebGL 渲染器字符串、
   1000 架时的平均帧率、以及是否有掉帧（长任务）。
6. 把上面结果写进本节，替换掉 "尚未测量" 标记；**不要**把 SwiftShader 下的数字混进来。

## 6. 提交

- 本文档与截图按项目约定用 `docs:` 前缀提交（`Tools/scripts/allowed_subsystems.py`
  把 `docs/**` 归给子系统 `docs`，CI 会拒绝 `Tools:` 前缀）。
- 提交信息：`docs: add the 3D view S1 evidence`（首次入库，5 张截图 + 本文档）。
- 标签层缺陷修复后重拍五张截图并更新本文档：提交
  `docs: re-capture the 3D evidence with the label layer visible`。
- 最终修复波（§7）分两个提交，一个子系统一个：
  `Tools: show_gcs fix the 3D viewbar, altitude, theme and placement`（产品 + 驱动）
  与 `docs: correct the 3D view plan for the final fix wave`（计划 + 本文档）。
- 最终修复波后重拍五张、新增第⑥张浅色主题截图并更新本文档：提交
  `docs: re-capture the 3D view screenshots after the fix wave`。
- 截图目录：`docs/superpowers/plans/2026-09-12-show-gcs-3d-view-evidence/`（6 张）。
- 标签底片 token 化（追补二）：产品 + 驱动一个子系统一个提交
  `Tools: show_gcs take the 3D label chip colours from the theme`，
  本文档 + 重拍第⑥张为 `docs: re-capture the 3D light-theme screenshot with the label chip fixed`。
- 提示条/比例尺底片 token 化（追补三）：产品 + 驱动一个子系统一个提交
  `Tools: show_gcs take the 3D HUD overlays from the theme tokens`，
  本文档 + 重拍第⑥张为 `docs: re-capture the 3D light-theme screenshot with the overlays fixed`。

## 7. 最终修复波（2026-09-12，whole-branch review 的 6 条）

六条缺陷都由 reviewer 在真实渲染器里量到；下表是**本轮修复后**的实测，并给出修复前同一
测量的对照（RED）。新增断言全部先跑红、再修绿。

| # | 缺陷 | 修复前（RED） | 修复后（GREEN） |
|---|---|---|---|
| 1 | 三维 viewbar 压住 点阵/二维/三维 切换器 | `elementFromPoint`（切换器中心）= `<button data-cam="placement">`，`barTop=12px barY=81 switchY=80` | `elementFromPoint` = 切换器按钮，`barTop=65px barY=134 switchY=80` |
| 2 | 没报高度的机被画在 z=0 并伪造偏差 | `{"fleet":3,"lines":1}`（被剥掉 `alt` 的机仍计入、仍画出连线） | `{"noAlt":1,"fleet":2,"lines":0}` |
| 3 | 浅色主题不重刷三维场景 | `data-theme='light-day'` 时 `--fade3d` 仍 `#0A0E13` | `{"theme":"light-day","want":"#F4F7FB","clear":"#F4F7FB","grid":"#DCE3EC"}` |
| 4 | 三维「对位」只翻标志、不算 plan | `showlib=true {"on":true,"lines":0}` | `showlib=true {"on":true,"lines":3}` |
| 5 | `unmount` 是死代码 | `_debug().mounted` 恒 `true` → 断言 FAIL | `PASS leaving 3D unmounts the view`（`mounted === false`） |
| 6 | `no-vendor` 降级路径不可达 | 静态 import：vendor 缺失 → 整个模块图 reject → 白屏 | `{"status":"no-vendor","noteHidden":false,"noteDatum":"unavailable","noteText":"three.js 资源加载失败，三维视图不可用","emptystate":false,"active":true}` |

实现落点：

- **1**：新增 `renderer/core/viewbar.js` —— 二维/三维共用一条摆放规则（filterbar 高 +
  12px）与单一 resize 处理器；三维条在 `removeBar()` 里注销注册，不再各自加监听。
- **2**：`renderer/views/three_math.js` 新增 `vehicleAltM()`（`null` = 未报高度）；
  `three3d.js` 的 `zOf()` 返回 `null`、新增 `drawableVehicles()`：未报高度的机不画、不标、
  不拾取、不产生对位线，`debugState().noAlt` 与 HUD 的 `N 架未报高度，未画入三维`
  如实给出数量。
- **3**：`tokens.css` 的 `light-day`/`light-paper`/`light-frost` 各补
  `--grid3d`/`--grid3d-major`/`--fade3d`（取自本主题的页面底色与内嵌色阶）；
  `core/theme.js` 新增 `onThemeChange()`；`three3d.draw()` 比对令牌，变化时
  `updateGrid(true)` 重建网格、重设设计点颜色，clear 色每帧重读。
- **4**：新增 `renderer/core/placement.js`（唯一的 toggle/refresh 实现），二维条与三维
  「对位」都调它的 `toggle()`；视图是否画这一层由注册表的 `caps.placement` 声明，
  快照处理器读 caps，没有「如果是某个视图」的分支。
- **5**：`app.js` 切换视图时调用离开视图的 `unmount()`。**选择接线而不是删钩子**：注册表
  已经声明它，且 `mounted = false` 还能挡住已经排进 rAF 的那一帧画进隐藏的三维画布。
- **6**：`app.js` 的 `three3d` 改成 try 内的动态 `import()`，失败时注册降级视图
  （`status/statusText/mount/unmount/resize/onEnter/onLeave/draw/hit`，写
  `canvas.dataset.threeStatus='no-vendor'` 与 `#three-note` 的方向性文案）。

缺陷 6 用一次性探针在**真实应用**里验证：把 `renderer/vendor/three/three.module.js`
临时移开，跑隐藏 offscreen 窗口 + 与 `ui_drive` 相同参数的探针，点「三维」后读到上表的
`status/noteText`；探针与临时改名都已还原/删除。这条路径**不进 `ui_drive`**：它需要破坏
vendor 树，不适合当常驻回归门。

驱动侧的两处必要配套（都不是放宽断言）：

- 三维机队 fixture 现在给三架机都发 `altM`。旧 fixture 里 2、3 号没报高度，等于把
  「机队」和「可画子集」混为一谈；修复 2 之后 `counts.fleet` 只剩 1，旧断言随之变红。
  未报高度的场景改由**单独一条**断言覆盖（同步剥掉一架的 `alt` 后读 `noAlt`）。
- `ui_drive` 在点第一个切换器之前 `waitFor('#filterbar [data-view="plane2d"]')`：静态
  shell id 立即可见，而 `app.js` 多了动态 import 的 await，抢跑会在 `null` 上 click，
  以 `Script failed to execute` 中断整轮。

门（本轮最终树，原文见 §1）：

- `cd Tools/show_gcs && node --test test/` → **220 pass / 0 fail**，退出码 0。
- `ui_drive --enable-unsafe-swiftshader` → **80/80**，`^FAIL` = 0、`ui_drive ERROR` = 0，退出码 0。
- 同一命令不带该参数 → **66/80**，`^FAIL` = 14、`ui_drive ERROR` = **0**（整轮跑完），退出码 1。

新增的 5 条断言：`while 3D is active the view switcher is hit-testable`、
`a vehicle with no reported altitude is excluded, not drawn at z=0`、
`clicking 对位 computes a plan and draws 3D placement lines`、
`the light themes re-skin the live 3D scene without a reload`、
`leaving 3D unmounts the view`。

---

## 追补 2026-09-13：主题化配色 + 机队推算基准

> 本节是 S1 交付后用户报告两个问题、经 systematic-debugging Phase 1 取证并修复后的补充记录。
> 上文（2026-09-12）的数字是**当时**的真实状态，不改写；下表是本轮结束时的状态。

### 两个问题的根因（均为实测）

| 报告 | 根因 | 证据 |
|---|---|---|
| 深色模式下三维颜色不随主题变 | `three3d.js` 的 `updateLines` 用**字面量** `'#2FD98A'/'#E5484D'`（违反 token 铁律，且分级只有两档）；两个深色 accent 主题只有 `--design3d`，结构色仍来自 `:root` | 二维参照实现是 `plane2d.js` 的 `color('ok'/'warn'/'danger')` 三档 token |
| 舞步"跟真机这么远" | 固件基准 `SHOW_ORIGIN_AMSL` 默认 0=未设置**且 GCS 从不写它**，于是机位画在 AMSL（实测 605 m）、设计点画在相对高度（8 m）→ **垂直差 597.00 m** | 探针实测（`FAR` 探针，已删） |
| —— 水平方向 | 项目 spec（`2026-09-10-...-placement-orientation-design.md` §2.6/§84）已把快照 `v.x/v.y` 与 plan 的 site 点同钉在场地帧；先前探针里的 5.18 m 是夹具自造的真实偏差 | 该 spec 原文 |

### 本轮改动（提交）

| 提交 | 内容 |
|---|---|
| `a96ac5f0f0` | 三维场景颜色取自主题：连线改走 `--ok/--warn/--danger` 三档（与二维同语义）；`amber`/`magenta` 各有自己的 `--grid3d/--grid3d-major/--fade3d` |
| `63c5aa880e` | 基准未知时由机队推算：快照带 `relAlt`；纯逻辑 `impliedSiteAmsl()` = `median(alt − relAlt)`；四态 `known/derived/inconsistent/unknown` |
| `a9d2ebc6f3` | 收尾两条评审 Minor：`fleetOriginAmsl()` 的契约与注释一致（行为中性，四态探针日志逐字节相同）；补 median-vs-mean 判别测试（变异为均值时只有该测试失败：698.33 vs 600） |

**四态语义**：`known`（固件基准有效且一致）与 `derived`（固件基准缺失但机队可推算）**都画真实高度关系**；`inconsistent`（固件基准存在但各机不一致）与 `unknown`（无任何可用基准）把设计点放在**机队高度中位数**处、**不画**竖直连线——绝不画假高度。`inconsistent` 保持原义：不替操作员掩盖某台机参数写错。

**明确不做**：把 AMSL 下发给机队（B3）——用户表示「暂时还没有一个好的取值办法」。写入无来源的基准比"基准未知"更危险（固件会当真）。`impliedSiteAmsl` 是它将来的天然候选值；届时应是一次显式、逐机 ACK 的动作，且需确认机队 disarmed。

### 门禁（主题化配色 + 机队推算基准轮结束时，控制器独立复跑）

```
ℹ tests 224     ℹ pass 224     ℹ fail 0          # node --test test/
ui_drive: 84/84 passed                             # --enable-unsafe-swiftshader，退出码 0
ui_drive: 68/84 passed                             # 不带该参数：56 条既有全过 + 12 条环境无关的三维断言，
                                                   # 16 条 WebGL 相关按设计失败，ui_drive ERROR = 0（不中断）
```

---

## 追补 2026-09-13（二）：三维标签底片 token 化

### 缺陷与修法

`renderer/styles/components.css` 的 `#three-labels .lbl3d` 用固定
`background: rgba(8, 11, 15, 0.7)` 配 `color: var(--text)`。`--text` 随主题，底片不随，
于是 `light-day` 的深色 `--text`（`#182230`）压在深色底片上（按两色算约 2:1，§4 与第⑥张
图记录的现象）。改为 `background: var(--bg-inset)`：`tokens.css` 六个主题块
（`night-cyan`/`amber`/`magenta`/`light-day`/`light-paper`/`light-frost`）各自定义了
`--bg-inset` 与 `--text`，所以深色主题是浅字深底（`night-cyan` 实测 `#E8EDF4` on
`#080B0F`），浅色主题是深字浅底（`light-day` 实测 `#182230` on `#E1E7EF`，约 12.6:1）。
不需要新增 token，也不需要半透明：`--bg-inset` 正是原字面量在暗场里对应的"内嵌底色"
层，暗场观感不变。

> 范围说明：同文件的 `#three-note`（`rgba(8, 11, 15, 0.85)`）与 `#three-scale`
> （`rgba(8, 11, 15, 0.7)`）仍带同样的字面量底片；本次只按任务要求动标签 chip，
> 不碰它们（约束：产品行为只允许改这一个 chip 的颜色）。**这两个叠片随后在「追补三」
> 里一并 token 化；那条断言也在那一轮扩成三个叠层并改名。**

### 回归门（真的会红的那一条）

`Tools/show_gcs/tools/ui_drive.js` 的三维块在「标签层可见」之后读**同一个** `.lbl3d` 元素
在 `night-cyan` 与 `light-day` 下的 `getComputedStyle().backgroundColor`，要求两者不同。
写死值在任何主题下都等于同一个颜色 → 必然相等 → 红；token 化 → 必然不等 → 绿。元素先由
`actions.select(1)` 经 `updateLabels()` 真实建出（实测 `real:true`，走的是真实路径而不是
兜底）；无 WebGL 时场景不建元素，则照标签层的写法补一个同 class 的元素读 CSS 并在读完
移除，绝不让断言因「没有元素」静默通过（降级轮实测 `real:false` 且该条仍通过）。

RED（改 CSS 之前，命令见 §1.2）：

```text
FAIL  the 3D label chip background comes from the theme tokens  -- {"real":true,"night":"rgba(8, 11, 15, 0.7)","light":"rgba(8, 11, 15, 0.7)"}
ui_drive: 84/85 passed
```

GREEN（改 CSS 之后，同一命令）：

```text
PASS  the 3D label chip background comes from the theme tokens  -- {"real":true,"night":"rgb(8, 11, 15)","light":"rgb(225, 231, 239)"}
ui_drive: 85/85 passed
```

### 门禁（本提交，控制器独立复跑）

```
ℹ tests 224     ℹ pass 224     ℹ fail 0          # node --test test/
ui_drive: 85/85 passed                             # --enable-unsafe-swiftshader，退出码 0
ui_drive: 69/85 passed                             # 不带该参数：56 条既有全过 + 13 条环境无关的三维断言，
                                                   # 16 条 WebGL 相关按设计失败，ui_drive ERROR = 0（不中断）
```

新增断言 1 条：`the 3D label chip background comes from the theme tokens`（分母 84 → 85）。
它不依赖 WebGL，所以降级轮里也通过。产品行为只动了这一个 chip 的颜色，没有新增单测。

> 追补三里这条断言扩成三个叠层（标签底片 + 提示条 + 比例尺）并改名为
> `the 3D overlay backgrounds come from the theme tokens`，条数仍是一条、分母仍是 85；
> 它报的字段也从 `real` 变成 `labelProbe`（含义相同：`false` = 真元素）。

### 证据图的时效性说明（追补二当时的状态；第⑥张的重拍已被追补三取代）

- `6-light-theme.png` **是当前图**：本提交用一次性探针
  `Tools/show_gcs/.probe_tmp/shots3d_light.js`（取证后已删，不入仓）以同一场景重拍——
  `node tools/make_showset.js --out build/showset-3d-evidence --n 5 --layout l --alt-m 8`
  的真实产物经真实解析器读入，5 架机（alt 6/12/18/24/30 m、`SHOW_ORIGIN_AMSL=8000`）、
  原点 `-35.353261, 149.175230, orientation 0`，应用自己的
  `theme_menu.switchTheme('light-day')` 作用在活着的三维场景上。重拍前后逐像素比对
  （阈值 8/255）只有 **769 个像素**不同，且全部落在标签底片那一处 **49×16 px** 的矩形里
  （`bbox (665,360)-(714,376)`，即 `Unit-5` 的 chip）——这次重拍只改了这一处。捕获时
  `debugState` 与上表第⑥行逐字段相同，标签实测
  `{"display":"block","visible":1,"text":["Unit-5"],"chip":{"bg":"rgb(225, 231, 239)","color":"rgb(24, 34, 48)"}}`。
- `1-iso45-fleet-design.png`、`2-top.png`、`3-side.png`、`4-placement-layer.png`、
  `5-datum-unset.png` **不是当前图**：它们仍摄于 `873ac5df46`，早于 2026-09-13 的主题化
  配色轮（`a96ac5f0f0`），更早于本提交。主题化配色轮的改动对它们的影响：对位连线由两档字面量改为
  三档 token（`--ok`/`--warn` 在被摄场景中的取值与原字面量接近，故第 4 张的绿/黄/红语义
  不变，但**新增的 warn 档在这五张图里没有出现**）；深色主题的场景结构色现在随 accent 族
  变化，而这五张均在 `night-cyan` 下拍摄，故不受影响；推算基准（`derived`）不在截图场景中
  （夹具显式设置了 `SHOW_ORIGIN_AMSL=8000`）；标签底片在这五张里仍是修复前的深色片，因为
  它们全是 `night-cyan`——那片深色与本提交之后的 `--bg-inset`（`#080B0F`，与原字面量几乎
  同色）在暗场里肉眼不可分。第⑥张的场景参数与第①张完全相同，所以这五张的三维场景本身
  仍与代码一致，只有颜色 token 的来路与那一处底片不同。

---

## 追补 2026-09-13（三）：三维提示条与比例尺底片 token 化

### 缺陷与修法

`renderer/styles/components.css` 的 `#three-note` 与 `#three-scale` 是标签 chip 的同病兄弟：
底片写死 `rgba(8, 11, 15, 0.85)` / `rgba(8, 11, 15, 0.7)`（夜场内嵌色），文字却是随主题的
`--text-dim`。浅色主题下就是「深底片压深字」：把 85%/70% 的 `#080B0F` 合成到 `light-day`
的 `--fade3d`（`#F4F7FB`）上再与 `--text-dim`（`#5A6B7C`）算，只有 **2.5:1 / 1.4:1**——
第⑥张图左下角那条就是它。改法与 chip 同源，仍是既有 token、不新增：

- `#three-note`：`background: color-mix(in srgb, var(--bg-inset) 85%, transparent)`；
- `#three-scale`：`background: color-mix(in srgb, var(--bg-inset) 70%, transparent)`。

`--bg-inset` 正是被删字面量在暗场对应的内嵌层；`color-mix(..., transparent)` 保留原来的
85%/70% 两级不透明度，所以「提示更实更醒目、比例尺更轻」的主次关系原样保留，而底片随主题
翻转。`color-mix` 不是新写法：`utilities.css:12`、`components.css:26` 已在用同一模式。

文字由 `--text-dim` 改为 chip 用的 `--text`。理由是可读性阈值，不是审美：`--text-dim` 在
`light-paper` 里对**任何**亮底都到不了 4.5:1（`#8A7A63` 压在白底上也只有 4.1:1，压在
85%/70% 的浅色底片上是 3.2:1/3.3:1），不满足「六个主题都可读」。

对比度实测（底片按各自不透明度合成到该主题的 `--fade3d` 上，再与文字色算）：

| 主题 | `--bg-inset` | 提示 85% + `--text` | 比例尺 70% + `--text` | 旧字面量 + `--text-dim`（提示/比例尺） |
|---|---|---|---|---|
| night-cyan | `#080B0F` | 16.7:1 | 16.7:1 | 7.4:1 / 7.3:1 |
| amber | `#100B05` | 17.1:1 | 17.0:1 | 9.0:1 / 9.0:1 |
| magenta | `#0C0710` | 17.3:1 | 17.3:1 | 9.4:1 / 9.4:1 |
| light-day | `#E1E7EF` | 13.2:1 | 13.5:1 | 2.5:1 / 1.4:1 |
| light-paper | `#E7DCC7` | 10.9:1 | 11.2:1 | 3.3:1 / 1.9:1 |
| light-frost | `#D7E5EA` | 11.0:1 | 11.3:1 | 2.6:1 / 1.5:1 |

### 回归门（扩的是同一条断言，分母不变）

`tools/ui_drive.js` 三维块里原来只读标签 `.lbl3d` 的那条断言，现在一次读**三个**叠层
（`.lbl3d`、`#three-note`、`#three-scale`），要求每一个在 `night-cyan` 与 `light-day` 下
读到不同的 `background-color`，并改名为
`the 3D overlay backgrounds come from the theme tokens`。断言条数不变，分母仍 85。
`#three-note`/`#three-scale` 是 `index.html` 的常驻元素（不依赖 WebGL，也不依赖场景）；标签
那一路仍先等 `updateLabels()` 真正建出元素，没有就补一个同 class 的探针元素读完移除。

RED（改 CSS 之前，命令见 §1.2）：

```text
FAIL  the 3D overlay backgrounds come from the theme tokens  -- {"label":{"night":"rgb(8, 11, 15)","light":"rgb(225, 231, 239)"},"note":{"night":"rgba(8, 11, 15, 0.85)","light":"rgba(8, 11, 15, 0.85)"},"scale":{"night":"rgba(8, 11, 15, 0.7)","light":"rgba(8, 11, 15, 0.7)"},"labelProbe":false}
ui_drive: 84/85 passed
```

标签那一路在追补二已 token 化，所以两条读数字节相同的是 note 与 scale——正是缺陷本身；
`labelProbe:false` 说明标签元素来自 `updateLabels()`，不是兜底探针。

GREEN（改 CSS 之后，同一命令）：

```text
PASS  the 3D overlay backgrounds come from the theme tokens  -- {"label":{"night":"rgb(8, 11, 15)","light":"rgb(225, 231, 239)"},"note":{"night":"color(srgb 0.0313725 0.0431373 0.0588235 / 0.85)","light":"color(srgb 0.882353 0.905882 0.937255 / 0.85)"},"scale":{"night":"color(srgb 0.0313726 0.0431373 0.0588235 / 0.7)","light":"color(srgb 0.882353 0.905882 0.937255 / 0.7)"},"labelProbe":false}
ui_drive: 85/85 passed
```

`color(srgb 0.0313725 0.0431373 0.0588235 / 0.85)` 就是 `rgba(8, 11, 15, 0.85)`
（night-cyan），`color(srgb 0.882353 0.905882 0.937255 / 0.85)` 就是 `rgba(225, 231, 239, 0.85)`
（light-day）：同一个 85%，底片换成了本主题的 `--bg-inset`。（`color-mix` 的求值结果在
计算样式里就长这样，与写死的 `rgba(...)` 不是同一种序列化，但数值逐通道相同。）

### 证据图重拍（第⑥张）

用与追补二同一支一次性探针（`Tools/show_gcs/.probe_tmp/shots3d_light.js`，取证后已删，
不入仓）、同一场景重拍：

- **先验证探针可复现**：改 CSS 之前先用它拍了一张，与仓库里的第⑥张**逐字节相同**
  （sha256 两边都是 `e8a697fdb9f781ecb1198a7b836ada24dddb7a729e603cac93f78893bf9930e2`）。
  重拍前后的差异因此全部来自本轮改动，不掺探针漂移。
- **改 CSS 之后再拍**：与重拍前逐像素比对（阈值 8/255）有 **3850 个像素**不同（>0 的 3896 个），
  全部落在 `bbox (23,757)-(218,777)` 这一处 **196×21 px** 的矩形里，即左下角比例尺叠片的
  chip。提示条在本场景里是隐藏的（`datum known`、无选中、无对位层），标签 chip 上一轮已经
  token 化，所以这次只有这一处动。
- 捕获时实测（探针 stdout）：

```text
linkage at capture: 0.5s     # 顶栏心跳龄，与仓库里那张同值
debugState: {"azDeg":-45.0,"elDeg":45.0,"distM":82.89387511290876,
  "target":{"x":12.9,"y":12.15,"z":18.0},"counts":{"fleet":5,"design":5,"lines":0},
  "truncated":false,"noAlt":0,
  "theme":{"clear":"#F4F7FB","grid":"#DCE3EC","gridMajor":"#C2CCDA","design":"#2563EB"},
  "datum":"known"}
labels: {"cls":"","kids":1,"display":"block","text":["Unit-5"],
  "chip":[{"bg":"rgb(225, 231, 239)","color":"rgb(24, 34, 48)"}]}
three-note: hidden=true text="" bg=color(srgb 0.882353 0.905882 0.937255 / 0.85) color=rgb(24, 34, 48)
three-scale: hidden=false text="1 像素 ≈ 0.12 m · 网格 ≈ 10 m"
  bg=color(srgb 0.882353 0.905882 0.937255 / 0.7) color=rgb(24, 34, 48)
```

`debugState` 与 §2.2 第⑥行逐字段相同。

### 门禁（本提交，控制器独立复跑）

```text
ℹ tests 224     ℹ pass 224     ℹ fail 0          # node --test test/
ui_drive: 85/85 passed                             # --enable-unsafe-swiftshader，退出码 0
ui_drive: 69/85 passed                             # 不带该参数：56 条既有 + 13 条环境无关的三维断言，
                                                   # 16 条 WebGL 相关按设计失败，ui_drive ERROR = 0（不中断）
```

断言分母没有变（84 → 85 是追补二那轮的）；本轮只是把那条断言扩到三个叠层。降级轮里三个
叠层都读得到：`#three-note`/`#three-scale` 常驻，标签那一路走兜底探针（实测
`labelProbe:true`），所以这条在无 WebGL 时同样通过。

### 证据图的时效性说明（**以本提交为准**）

- `6-light-theme.png` **是当前图**：由上面那支探针在本提交之后重拍，场景与参数与追补二那次
  逐字段相同（同一生成器产物、同一原点与偏移、同一 `altM` 序列、同一
  `theme_menu.switchTheme('light-day')`），重拍后与本提交前的图只差左下角比例尺叠片一处。
- `1-iso45-fleet-design.png`、`2-top.png`、`3-side.png`、`4-placement-layer.png`、
  `5-datum-unset.png` **仍不是当前图**（都摄于 `873ac5df46`）。本轮对它们的影响是实测的：
  用同一支探针在 `night-cyan` 下重拍第①张的场景（`SKIP_THEME=1`）再与仓库里的第①张比对
  （阈值 8/255），**729 个像素**不同，集中在两处——
  ① 左下角比例尺叠片的**文字**（653 个像素，`bbox x 30-210, y 762-771`）：暗场里
  `--bg-inset` 与原字面量同为 `#080B0F`，所以**底片逐像素不变**（那块矩形里只有字形像素有
  差异），变的只是字色 `--text-dim` → `--text`，读数比旧图更亮；
  ② `Unit-5` 标签底片那一小片（76 个像素，`bbox x 678-696, y 369-375`）：旧图里是半透明的
  字面量底片，机位标记的红色从底片下透出来（旧图像素 `(27,17,22)`，现在是 `(8,11,15)`）——
  这是**追补二**把底片换成不透明 `--bg-inset` 造成的，与本轮无关（本轮的第⑥张与追补二的
  第⑥张在标签处逐像素相同）。第⑤张的基准降级提示条同理：底片同色，只有字色变亮。
  除这三处叠片外，这五张图的三维场景本身（机队、设计点、相机、场景色）仍与代码一致。
