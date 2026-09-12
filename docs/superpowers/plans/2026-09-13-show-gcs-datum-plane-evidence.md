# ShowGCS 操作员基准面（Phase 1）证据（提交、回归门原文、五态判定、限制）

> 日期：2026-09-13 ｜ 计划：`2026-09-13-show-gcs-datum-plane.md`（Task 5）｜ spec：
> `docs/superpowers/specs/2026-09-13-show-gcs-datum-and-global-params-design.md`
> （§3 判定表、§6 验收与回归、§7 开放项）
> 分支：show-mode ｜ 基线提交：`c7d3f16604`（本波次第一个提交的父提交）
> 环境：WSL2（内核 `6.6.87.2-microsoft-standard-WSL2`）、系统 Electron `v43.6.0`、
> Node `v26.8.1`、**无 GPU**（`drmGetDevices2() has not found any devices`）
>
> 修订：本文件在最终整波评审的修复波（`2caa0c63e8`、`c80cc09cfb`）之后复测过一次并
> 按复测值改写——§1 收录这两支提交，§2 的全部数字都是修复后的实测值（§2.2 的分母
> 因此从 100 变成 101），§3 记录的那次抖动已定位并在 `2caa0c63e8` 修复。旧版的
> 100/100、77/100 等数字已按实测替换，不与新数字并列。

本文只记录**本次会话实际跑出来的输出**：提交清单（§1）、三条回归门的命令与原文（§2）、
一次实测到的门禁抖动及其定位（§3）、五态判定表与 spec §3.3 判定表的逐行对应（§4）、
以及本轮公开声明的限制（§5）。文中每个数字都来自下面出现的命令输出或探针 stdout，
没有未运行的命令、没有推算值、没有凭记忆填写的数字；凡是引自计划/旧记录的基线
（224、88）都已标注来源，不当作本轮实测。

## 1. 提交清单

```bash
git log --oneline -10 c80cc09cfb
```

```text
c80cc09cfb Tools: show_gcs grey out the disabled datum action
2caa0c63e8 Tools: show_gcs settle the 3D scene before the menu check
bdc5fd6170 Tools: show_gcs note the datum module in the layering table
b84a191df4 docs: record the operator datum plane implementation and its evidence
13df63a398 Tools: show_gcs draw the operator datum and warn on a mismatch
055f57e819 Tools: show_gcs set the vertical datum from a right-clicked aircraft
8c8f8ac8bb Tools: show_gcs add the datum resolution maths
e778b7ef26 Tools: show_gcs persist the operator datum on the show origin
c7d3f16604 docs: design the operator-set datum plane and the deferred global-param push
95d70e7766 Tools: show_gcs put the 3D ground grid on the scene ground plane
```

| 提交 | Task | 交付 |
|---|---|---|
| `e778b7ef26` | T1 服务端 | `settings.display.planeOrigin.{amsl,amslFrom}` 持久化（`amsl` 键缺省=保留、`null`=清除、`0`=未设置）；快照车辆项带 `fix`（`gpsFix`） |
| `8c8f8ac8bb` | T2 纯逻辑 | `three_math.js`：`datumFromVehicle`（`alt − relAlt`）、`manualAmslOf`、`DATUM_MISMATCH_M = 3`、`resolveDatum`（五态） |
| `055f57e819` | T3 入口 | `renderer/core/datum.js`（二维/三维共用右键菜单：设基准面/清除/置灰）+ `app.js`/`three3d.js` 接线 + `ui_drive.js` 断言 |
| `13df63a398` | T4 消费 | 视图按 `resolveDatum` 画：`heightsComparable()`=known\|manual\|derived、网格取同一锚点、`#three-note` 的 >3 m 不一致提示 |
| `2caa0c63e8` | 修复波 | `ui_drive.js`：把 `a 3D right-click on an aircraft opens the same menu` 的 ~50% 假红（§3）改成等待场景落定——`debugState().counts.fleet` 连续两次采样不变、且投影可用，再在**同一次**调用里派发 `mousedown`+`contextmenu`（投影与派发之间不留时间差） |
| `c80cc09cfb` | 修复波 | `components.css` 的 `.pop .item:disabled` 置灰 + `:hover` 复位；`datum.js` 的 `fixLabel(undefined)`→`定位未知`、菜单两个异步动作补 `.catch`；`three3d.js` 删掉死导入 `originAmslKnown`；`ui_drive.js` 新增「置灰可见」断言 |

前四个提交（T1–T4）的父提交是 `c7d3f16604`（spec 设计提交）。其后的 `b84a191df4` 与
`bdc5fd6170` 是 Task 5 的证据文档与分层表提交；`2caa0c63e8` 与 `c80cc09cfb` 是最终
整波评审之后的修复波（一支修抖动的门禁、一支修四个小项，后者含本节新增的那条断言）。
截至 `c80cc09cfb`，`c7d3f16604..HEAD` 共 **8** 个提交。承载本文件本次更新的那条
`docs:` 提交在 `c80cc09cfb` 之上，所以它不出现在上面的 `-10` 里——与上一版把自身
排除在外的做法一致。

## 2. 回归门（本次实测）

### 2.1 纯逻辑单测

```bash
cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/
```

结尾原文：

```text
ℹ tests 235
ℹ suites 0
ℹ pass 235
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 15692.667817
```

退出码 0。**235 pass / 0 fail**。`node --test` 中与本特性直接相关的用例（原文逐条）：

```text
✔ planeOriginSet carries the operator datum and its provenance (14.3382ms)
✔ moving the origin keeps the operator datum (0.847ms)
✔ an explicit null clears the datum and 0 never becomes one (0.621ms)
✔ loadPlaneOrigin brings the datum back after a restart (0.5057ms)
✔ datumFromVehicle takes alt - relAlt and refuses a missing relAlt (0.3206ms)
✔ resolveDatum prefers a consistent firmware datum and flags a manual one that disagrees (2.5998ms)
✔ resolveDatum uses the operator datum when the firmware has none or the fleet disagrees (0.3926ms)
✔ resolveDatum keeps an inconsistent fleet visibly unresolved (0.4715ms)
✔ manualAmslOf reads the operator datum off the origin record (0.3062ms)
✔ the snapshot carries the operator datum on the origin (0.2849ms)
```

计划 Global Constraints 记录的波次前基线是 **224 pass / 0 fail**（该数字引自计划文本，
本次**没有**为此去检出旧提交重跑，故不作为实测值）；修复波后的实测仍是 235，净增
**11** 条，按提交逐个数（`git show <sha> -- 'Tools/show_gcs/test/*' | grep -c '^+.*test('`）：
T1 `e778b7ef26` **6** 条（`datum_settings.test.js` 4 条 + `snapshot_plane.test.js` 2 条）、
T2 `8c8f8ac8bb` **5** 条（`renderer_three.test.js`），6 + 5 = 11，与 235 − 224 一致。
修复波的两支 `Tools:` 提交没有增删 `test/` 下的用例（`fixLabel` 的改动由 §2.2 的置灰
断言间接覆盖），所以这个数字不变。

### 2.2 UI 驱动回归（带 `--enable-unsafe-swiftshader`）

```bash
cd /home/goalizc/ardupilot/Tools/show_gcs && WAYLAND_DISPLAY=wayland-0 \
  /usr/bin/electron tools/ui_drive.js --no-sandbox --disable-gpu \
  --disable-dev-shm-usage --ozone-platform=wayland --enable-unsafe-swiftshader
```

结束行原文：

```text
ui_drive: 101/101 passed
```

退出码 0；同一次运行的 `grep -c '^PASS'` = 101、`grep -c '^FAIL'` = 0、
`grep -c 'ui_drive ERROR'` = 0。**分母 101**；计划记录的波次前基线是 **88/88**
（同样引自计划，非本轮实测），故本波次净增 **13 条**断言：T3/T4 的 12 条
（`git show <sha> -- Tools/show_gcs/tools/ui_drive.js | grep -c '^+ *check('`：
T3 `055f57e819` 7 条、T4 `13df63a398` 5 条，7 + 5 = 12），加上修复波 `c80cc09cfb`
新增的 **1** 条（`the disabled datum action is visibly greyed out`，同一命令实测为 1），
12 + 1 = 13，与 101 − 88 一致。

`ui_drive` 的 `menuItems()` 在本轮修复波里开始附带 `getComputedStyle` 的 `opacity`
与 `cursor`，所以下面这些载荷比上一版多两个字段——它们都是同一轮运行的原样输出。

本特性新增的 13 条断言原文（同一次运行）：

```text
PASS  the datum action is disabled when the aircraft reports no relative altitude  -- {"rc4":{"ok":true,"x":472.5817232471388,"y":297.816083038579},"items4":[{"act":"set","text":"以此机地面高程设为基准面（该机未报相对高度）","disabled":true,"opacity":"0.5","cursor":"not-allowed"},{"act":"origin","text":"在此设置原点（平面位置）","disabled":false,"opacity":"1","cursor":"pointer"}]}
PASS  the disabled datum action is visibly greyed out  -- {"disabled":{"act":"set","text":"以此机地面高程设为基准面（该机未报相对高度）","disabled":true,"opacity":"0.5","cursor":"not-allowed"},"enabled":{"act":"origin","text":"在此设置原点（平面位置）","disabled":false,"opacity":"1","cursor":"pointer"}}
PASS  right-clicking an aircraft offers the datum action  -- {"rc1":{"ok":true,"x":414.9834140396438,"y":280.2065127137049},"items1":[{"act":"set","text":"以此机地面高程设为基准面（高度）：AMSL 620.00 − 相对 5.00 = 615.00 m · RTK 固定","disabled":false,"opacity":"1","cursor":"pointer"},{"act":"origin","text":"在此设置原点（平面位置）","disabled":false,"opacity":"1","cursor":"pointer"}]}
PASS  the datum action shows the aircraft numbers and fix type  -- 以此机地面高程设为基准面（高度）：AMSL 620.00 − 相对 5.00 = 615.00 m · RTK 固定
PASS  the datum action writes the ground elevation and its provenance to settings  -- {"setOK":true,"saved":{"lat":-35.353261,"lng":149.17523,"orientation":0,"amsl":615,"amslFrom":{"sysid":1,"at":1789228675734,"alt":620,"relAlt":5}}}
PASS  a stored datum offers the clear action  -- [{"act":"set","text":"以此机地面高程设为基准面（高度）：AMSL 620.00 − 相对 5.00 = 615.00 m · RTK 固定","disabled":false,"opacity":"1","cursor":"pointer"},{"act":"origin","text":"在此设置原点（平面位置）","disabled":false,"opacity":"1","cursor":"pointer"},{"act":"clear","text":"清除基准面","disabled":false,"opacity":"1","cursor":"pointer"}]
PASS  clearing the datum removes it from the settings  -- {"clearOK":true,"afterClear":{"lat":-35.353261,"lng":149.17523,"orientation":0}}
PASS  a 3D right-click on an aircraft opens the same menu  -- {"pick3":{"ok":true,"p":{"x":441.3192841746203,"y":207.285670027285},"fleet":4},"items3d":[{"act":"set","text":"以此机地面高程设为基准面（高度）：AMSL 620.00 − 相对 5.00 = 615.00 m · RTK 固定","disabled":false,"opacity":"1","cursor":"pointer"}]}
PASS  an operator datum is reported as manual  -- true manual
PASS  the 3D grid sits on the operator datum  -- {"ok":true,"z":615}
PASS  a manual datum that disagrees with the fleet is called out  -- 你看到的基准与机上不一致（差 7.0 m）
PASS  clearing the operator datum falls back to the derived one  -- true true derived
PASS  the grid follows the datum back to the derived one  -- {"ok":true,"z":600}
```

（`saved.amslFrom.at` 是探针当时的时间戳，每次运行都不同，其值不构成断言。上面是三次
带 `--enable-unsafe-swiftshader` 运行中的第三次；三次的结束行与退出码都是
`ui_drive: 101/101 passed` / 0，即 §3 那条约一半概率的假红在修复后没有再出现。）

### 2.3 同一驱动**不带**该参数（无 WebGL 的降级轮）

```bash
cd /home/goalizc/ardupilot/Tools/show_gcs && WAYLAND_DISPLAY=wayland-0 \
  /usr/bin/electron tools/ui_drive.js --no-sandbox --disable-gpu \
  --disable-dev-shm-usage --ozone-platform=wayland
```

结束行原文：

```text
ui_drive: 78/101 passed
```

退出码 1；同一次运行 `grep -c '^PASS'` = **78**、`grep -c '^FAIL'` = **23**、
`grep -c 'ui_drive ERROR'` = **0**。即**分母是 101**，23 条三维断言按设计失败，
**整轮跑完、没有中断**（`ui_drive ERROR = 0` 是关键：任何一条断言若因 `null.click()`
之类异常炸掉整轮，这个计数会 > 0，后面 78 条成功也就不可能存在）。

23 条 FAIL 全部是"需要 WebGL 场景"的断言，原文如下（`grep '^FAIL'`）：

```text
FAIL  the 3D view reports a usable WebGL context  -- no-webgl
FAIL  the 3D scene holds the fleet and the design points  -- {"azDeg":0,"elDeg":0,"distM":0,"target":{"x":0,"y":0,"z":0},"counts":{"fleet":0,"design":0,"lines":0},"truncated":false,"noAlt":0,"theme":{"clear":null,"grid":null,"gridMajor":null,"design":null},"datum":"unknown"}
FAIL  a 3D camera preset moves the camera  -- el 0 -> 0
FAIL  the ground grid sits on the ground plane, not at z=0  -- {"ok":false,"why":"no scene (no WebGL)"}
FAIL  the ground grid covers the ground the camera can see  -- {"ok":false,"why":"no scene (no WebGL)"}
FAIL  the ground grid follows a datum change with the camera still  -- {"ok":false,"why":"no scene (no WebGL)"}
FAIL  the 3D view projects a vehicle to a screen point  -- null
FAIL  clicking a 3D marker opens the vehicle modal
FAIL  the degradation note is visible while the datum is unset
FAIL  the degradation note clears once the fleet agrees on a datum
FAIL  the note names the disagreement, not a generic failure
FAIL  a vehicle with no reported altitude is excluded, not drawn at z=0  -- {"noAlt":0,"fleet":0,"lines":0}
FAIL  the placement layer drives 3D lines too
FAIL  the HUD reports the horizontal and vertical deviations apart  -- 当前环境不支持 WebGL，三维视图不可用；请用带硬件加速的浏览器，或给 Electron 加 --enable-unsafe-swiftshader
FAIL  the label layer is visible while the 3D view is active
FAIL  clicking 对位 computes a plan and draws 3D placement lines  -- showlib=true {"on":false,"lines":0}
FAIL  the derived datum keeps the two ends in one frame  -- {"ok":false,"why":"no scene (no WebGL)"}
FAIL  placement line colours come from the theme tokens  -- {"ok":false,"why":"no scene (no WebGL)"}
FAIL  the light themes re-skin the live 3D scene without a reload  -- {"theme":"light-day","want":"#F4F7FB","clear":null,"grid":null}
FAIL  a 3D right-click on an aircraft opens the same menu  -- {"pick3":{"ok":false,"why":"no scene (no WebGL)"},"items3d":[]}
FAIL  the 3D grid sits on the operator datum  -- {"ok":false,"why":"no scene (no WebGL)"}
FAIL  a manual datum that disagrees with the fleet is called out  -- 当前环境不支持 WebGL，三维视图不可用；请用带硬件加速的浏览器，或给 Electron 加 --enable-unsafe-swiftshader
FAIL  the grid follows the datum back to the derived one  -- {"ok":false,"why":"no scene (no WebGL)"}
```

同一轮里本特性的 13 条断言分成两半（这也是"哪些要 WebGL、哪些不要"的实测分界）：

```text
PASS  the datum action is disabled when the aircraft reports no relative altitude  -- {"rc4":{"ok":true,"x":472.5817232471388,"y":297.816083038579},"items4":[{"act":"set","text":"以此机地面高程设为基准面（该机未报相对高度）","disabled":true,"opacity":"0.5","cursor":"not-allowed"},{"act":"origin","text":"在此设置原点（平面位置）","disabled":false,"opacity":"1","cursor":"pointer"}]}
PASS  the disabled datum action is visibly greyed out  -- {"disabled":{"act":"set","text":"以此机地面高程设为基准面（该机未报相对高度）","disabled":true,"opacity":"0.5","cursor":"not-allowed"},"enabled":{"act":"origin","text":"在此设置原点（平面位置）","disabled":false,"opacity":"1","cursor":"pointer"}}
PASS  right-clicking an aircraft offers the datum action  -- {"rc1":{"ok":true,"x":414.9834140396438,"y":280.2065127137049},"items1":[{"act":"set","text":"以此机地面高程设为基准面（高度）：AMSL 620.00 − 相对 5.00 = 615.00 m · RTK 固定","disabled":false,"opacity":"1","cursor":"pointer"},{"act":"origin","text":"在此设置原点（平面位置）","disabled":false,"opacity":"1","cursor":"pointer"}]}
PASS  the datum action shows the aircraft numbers and fix type  -- 以此机地面高程设为基准面（高度）：AMSL 620.00 − 相对 5.00 = 615.00 m · RTK 固定
PASS  the datum action writes the ground elevation and its provenance to settings  -- {"setOK":true,"saved":{"lat":-35.353261,"lng":149.17523,"orientation":0,"amsl":615,"amslFrom":{"sysid":1,"at":1789228700202,"alt":620,"relAlt":5}}}
PASS  a stored datum offers the clear action  -- [{"act":"set","text":"以此机地面高程设为基准面（高度）：AMSL 620.00 − 相对 5.00 = 615.00 m · RTK 固定","disabled":false,"opacity":"1","cursor":"pointer"},{"act":"origin","text":"在此设置原点（平面位置）","disabled":false,"opacity":"1","cursor":"pointer"},{"act":"clear","text":"清除基准面","disabled":false,"opacity":"1","cursor":"pointer"}]
PASS  clearing the datum removes it from the settings  -- {"clearOK":true,"afterClear":{"lat":-35.353261,"lng":149.17523,"orientation":0}}
FAIL  a 3D right-click on an aircraft opens the same menu  -- {"pick3":{"ok":false,"why":"no scene (no WebGL)"},"items3d":[]}
PASS  an operator datum is reported as manual  -- true manual
FAIL  the 3D grid sits on the operator datum  -- {"ok":false,"why":"no scene (no WebGL)"}
FAIL  a manual datum that disagrees with the fleet is called out  -- 当前环境不支持 WebGL，三维视图不可用；请用带硬件加速的浏览器，或给 Electron 加 --enable-unsafe-swiftshader
PASS  clearing the operator datum falls back to the derived one  -- true true derived
FAIL  the grid follows the datum back to the derived one  -- {"ok":false,"why":"no scene (no WebGL)"}
```

这 13 条里 9 条与 WebGL 无关（二维菜单内容、置灰、**置灰的计算样式**、落盘、清除、
两个状态词），4 条必须看三维场景（三维右键、两条网格、不一致提示）——即"哪些要
WebGL"的实测分界。新增的置灰样式断言读的是 `getComputedStyle`，所以它落在无 WebGL
也全过的那一半（78 = 上一版的 77 + 这一条）。

## 3. 实测到的门禁抖动：`a 3D right-click on an aircraft opens the same menu`

**这一节记录一个真实的、本机可复现约一半概率的门禁抖动——它已经被定位，并已在
`2caa0c63e8` 修复。** 下面 §3.1 的探针数据是**修复前**的诊断记录（当时的分母是
100）；§2.2 的 101/101 是修复后的输出，修复后连续跑了 **3** 次，这条假红一次都没有
再出现。

修复前，同一条 §2.2 命令在本会话共完整跑了 **4 次**（每次都跑完、`ui_drive ERROR`
均为 0）：

| 运行 | 结束行 | 退出码 | FAIL 行 |
|---|---|---|---|
| 第 1 次 | `ui_drive: 99/100 passed` | 1 | `FAIL  a 3D right-click on an aircraft opens the same menu  -- {"pick3":{"ok":false,"why":"marker not in view"},"items3d":[]}` |
| 第 2 次 | `ui_drive: 100/100 passed` | 0 | — |
| 第 3 次 | `ui_drive: 100/100 passed` | 0 | — |
| 第 4 次 | `ui_drive: 99/100 passed` | 1 | 与第 1 次逐字相同 |

（上表四次都是**修复前**、分母 100 时的运行。第 1 次的完整 PASS/FAIL 计数没有落盘——
那一轮的重定向写在会话私有的 `/tmp` 里，只在结束时取回了结束行与那一条 FAIL 行，故上表
只按结束行记 99/100；第 2–4 次都有完整日志，`grep -c '^PASS'`/`^FAIL` 与结束行一致。
**两次失败**都恒为同一条断言、同一条判据 `marker not in view`，其余 99 条全过。）

### 3.1 定位方法与实测数据

为定位它，我把 `tools/ui_drive.js` 复制成一份**未跟踪**的探针（`tools/ui_drive_probe.js`），
只在被怀疑的断言之前挂了一个**不阻塞**的采样器（`requestAnimationFrame` 逐帧记录
`mounted / glStatus / 相机 az/el/dist/target / counts.fleet / canvas 尺寸 /
screenPointForSysid(1)`），原断言本身不动、时序不变，跑完再读采样。探针共跑 3 次：
第 1 次采样器自己写错了字段（把 `_debug()` 当相机状态取，异步块抛异常、数组为空，
该轮 100/100 但无数据），修正后跑的第 2、3 次一次 100/100、一次 99/100
（失败与第 1/4 次逐字相同）。有数据那两次的探针原文：

```text
# 通过那次：第 0 帧就已经可拾取
{"dt":0,"p":{"x":441.3192841746203,"y":207.285670027285},"mounted":true,"status":"ok","hasCam":true,"scene":true,"az":-45,"el":45,"dist":59.29,"target":{"x":5,"y":-0.009400000008099596,"z":605},"fleet":4,"datum":"derived","st":"ok","hid":false,"cw":992,"ch":665}

# 失败那次：第 0 帧 p=null 且 fleet=3，22 ms 后 camera 完全没变、fleet=4、p 有效
{"dt":0,"p":null,"mounted":true,"status":"ok","hasCam":true,"scene":true,"az":-45,"el":45,"dist":59.29,"target":{"x":5,"y":-0.009400000008099596,"z":605},"fleet":3,"datum":"derived","st":"ok","hid":false,"cw":992,"ch":665}
{"dt":22,"p":{"x":441.3192841746203,"y":207.285670027285},"mounted":true,"status":"ok","hasCam":true,"scene":true,"az":-45,"el":45,"dist":59.29,"target":{"x":5,"y":-0.009400000008099596,"z":605},"fleet":4,"datum":"derived","st":"ok","hid":false,"cw":992,"ch":665}
{"dt":1021,"p":{"x":441.3192841746203,"y":207.285670027285},"mounted":true,"status":"ok","hasCam":true,"scene":true,"az":-45,"el":45,"dist":59.29,"target":{"x":5,"y":-0.009400000008099596,"z":605},"fleet":4,"datum":"derived","st":"ok","hid":false,"cw":992,"ch":665}
```

排除掉的三个假设（都有实测反证）：

- **不是"三维视图没挂上"**：失败采样里 `mounted:true`、`status:'ok'`、`scene:true`、
  `hasCam:true`，canvas 可见（`hid:false`、`cw:992`/`ch:665`）。
- **不是相机/视锥问题**：失败采样与通过采样的 `az/el/dist/target` 逐字相同
  （`-45 / 45 / 59.29 / (5,-0.0094,605)`），22 ms 后同一个点就有效了。
- **不是无 WebGL 的降级分支**：判据是 `marker not in view` 而不是 `no scene (no WebGL)`，
  且同一轮里所有需要 WebGL 的断言都过了（无 WebGL 那轮 §2.3 的 23 条 FAIL 就是这组断言）。

**留下的、与全部证据一致的结论**：这条断言在 `switchView('three3d')` 之后**立刻**取点，
而此刻渲染层的机队状态还没落定——失败采样里场景只认得 **3** 架（`fleet:3`），下一帧才是
**4** 架；同一份驱动里紧邻的网格断言正是为这件事写着
`await sleep(300); // 等这次进入三维的 resize/栅格重建落地`，而这条取点断言没有那段等待。
所以这是**回归驱动自身的取样时序问题，不是产品缺陷**：标记在一帧之后就在原位可拾取，
其余 99 条断言（含同一轮里全部 23 条需要 WebGL 的断言）全过。这个结论随后被修法本身
验证：`2caa0c63e8` 只按 `counts.fleet` 的落定状态取点，未改任何产品代码，3 次运行全绿。

**处理（已完成）**：修复落在修复波的第一支提交 `2caa0c63e8`（`Tools: show_gcs settle
the 3D scene before the menu check`），只动驱动、不动产品代码——与此前的判断一致。
它把该断言的取点改成**等待观测到的状态而不是等一个固定睡眠**：先有界地（上限 2 s）
采样 `debugState().counts.fleet`，直到**连续两次采样相同**、且 `screenPointForSysid(1)`
可用，再在**同一次** `js()` 调用里派发 `mousedown` + `contextmenu`，使投影与派发之间
没有时间差；无 WebGL 时判据仍是 `no scene (no WebGL)`，立刻记 FAIL、不进重试。
修复后 §2.2 的命令连续跑 3 次，结束行均为 `ui_drive: 101/101 passed`、退出码 0、
`grep -c '^FAIL'` = 0，即上面那 2/4 次的假红没有再出现。

## 4. 五态判定：与 spec §3.3 判定表逐行对应

实现唯一入口是 `renderer/views/three_math.js` 的 `resolveDatum({firmware, manual, derived})`
（视图侧经 `three3d.js` 的 `resolveNow()`/`datumState()` 消费）。下表的
"spec §3.3 行"按该节表格从上到下编号（首个命中即用）：

| spec §3.3 行 | 触发条件 | `state` | 画高度关系？ | 本次实测证据 |
|---|---|---|---|---|
| 1 | 固件值有效且各机一致 | `known` | **是**（若同时存在手动值且差 > 3 m，另显示不一致提示） | 单测 `resolveDatum prefers a consistent firmware datum and flags a manual one that disagrees`；驱动器 `the 3D scene holds the fleet and the design points`（其载荷里含 `"datum":"known"`） |
| 2 | 固件值存在但各机不一致，**且手动值存在** | `manual` | **是**（提示：机上基准各机不一致，当前用你指定的值） | 单测 `resolveDatum uses the operator datum when the firmware has none or the fleet disagrees` |
| 3 | 无固件值（未设置 = 0），且手动值存在 | `manual` | **是** | 驱动器 `an operator datum is reported as manual -- true manual`、`the 3D grid sits on the operator datum -- {"ok":true,"z":615}` |
| 4 | 固件值存在但各机不一致，**且无手动值** | `inconsistent` | **否**（S1 语义，保持） | 单测 `resolveDatum keeps an inconsistent fleet visibly unresolved`；驱动器 `a datum the fleet disagrees on is reported as inconsistent`、`the note names the disagreement, not a generic failure` |
| 5 | 无固件值、无手动值，机队可推算 | `derived` | **是** | 驱动器 `an unset datum falls back to the fleet-derived one`、`clearing the operator datum falls back to the derived one -- true true derived`、`the grid follows the datum back to the derived one -- {"ok":true,"z":600}` |
| 6 | 以上皆无 | `unknown` | **否** | 驱动器 `an unset datum is reported, not silently treated as 0`、`the degradation note is visible while the datum is unset`（断言文案含"未比较高度"） |

配套的两条规则同样是实测过的：

- `heightsComparable()` 放宽为 `known | manual | derived`：第 4 行（`inconsistent`）与
  第 6 行（`unknown`）**不画**高度关系，实测分别由驱动器的
  `a datum the fleet disagrees on is reported as inconsistent` +
  `the note names the disagreement, not a generic failure`（第 4 行），以及
  `an unset datum is reported, not silently treated as 0` +
  `the degradation note is visible while the datum is unset`（第 6 行，断言文案含"未比较高度"）
  覆盖；可画高度的三态则由 §2.2 的三条网格断言覆盖（`z` = 300 / 615 / 600）。
- **不一致提示**：`manual` 存在且固件有效值与之相差 **> 3 m**（`DATUM_MISMATCH_M`）时，
  驱动器把机上基准设为 608 m、操作员值 615 m，实测提示原文为
  `你看到的基准与机上不一致（差 7.0 m）`，且 `dataset.datumWarn === 'manual-differs'`
  （该断言同时检查文案含"不一致"与"7.0"）。阈值两侧都由单测钉住实测值
  （`DATUM_MISMATCH_M === 3`）：**正好 3.0 m 不提示**（`warn === null`）、
  **3.5 m 提示**（`warn === 'manual-differs'`）；驱动器那一档是 7 m。
- **网格取同一锚点**：驱动器实测 `z` 随基准走 `300`（机上）→ `615`（操作员）
  → `600`（清除后回推算），三次都读的是 `scene._grid.position.z`。
- **零写入**：本特性两次落盘实测（§2.2 的 `saved` / `afterClear`）都只出现
  `planeOrigin` 字段、没有参数写入；代码检视上 `renderer/core/datum.js` 也只有
  `ipc.planeOriginSet` 一个出口（改 GCS 自己的 settings），文件头注释写明了"零写入"。
  这是**代码检视 + 落盘载荷**，不是一条机械化的"全程无 `PARAM_SET`"断言。

## 5. 已知限制（本轮公开声明）

1. **基准精度只来自那一架机**（spec §7 开放项 1）：本特性的唯一外部可信来源就是操作员
   手挑的那一架真机的 **`alt − relAlt`**，而各机自身高度偏置不同（无 RTK 时逐机约 ±2–3 m，
   spec §2）。这一个平面"代表全队"，所以视图里其余飞机与设计点的高度关系都承了这架机的
   偏置。所谓"手动挑一架"的意义正是让操作员用菜单里的定位类型自己判断这架可不可信；
   本实现**没有**做整队取中位/多点拟合（spec §5 明确不做），也没有任何交叉校验。
   实测范围仅到"数值取对了、五态判对了、网格与提示跟着走"，**没有**任何真机/RTK 数据。
2. **菜单只显示 `gpsFix`，不含 `h_acc`/`v_acc`**（spec §7 开放项 3）：`core/datum.js`
   的 `fixLabel()` 只把现有遥测的 `gpsFix` 译成话（实测菜单项文案里出现
   `= 615.00 m · RTK 固定`，原文见 §2.2），
   没有水平/垂直精度数字可用——要显示解算质量得先扩遥测字段。操作员因此只能看到
   "RTK 固定 / RTK 浮动 / DGPS / 3D 定位 / 2D 定位 / 无定位"这一档粒度。完全没报
   `gpsFix` 的机显示 `定位未知`（修复波 `c80cc09cfb` 之前这里会渲染成面向操作员的
   `定位类型 undefined`）。
3. **本机无 GPU，三维只在 SwiftShader 软件渲染下验证过**（`drmGetDevices2()` 未找到设备）：
   §2.2/§2.3 的三维断言结论只成立于 `--enable-unsafe-swiftshader`；**渲染性能与真实浏览器
   基准本轮没有测量**，本证据不对它们作任何陈述。
4. **没有人工视觉验收**：本轮没有任何人在 GUI 前看过界面，本证据只包含单元测试与
   回归驱动的机械输出（§2–§4 的原文）。颜色、布局、文案观感这类判断需要人来做。
   修复波新增的"置灰可见"断言也一样：它读的是 `getComputedStyle` 的 `opacity`/`cursor`
   计算值（`0.5` / `not-allowed`，对照同一菜单里的可用项 `1` / `pointer`），证明的是
   "样式规则确实生效且与可用项不同"，**不是**人眼对观感的验收。
5. **Phase 2 未实现、未排期**（spec §4/§8）："起飞前一次性下发全局参数"（`SHOW_ORIGIN_*`、
   `SHOW_ORIENTATION`）本轮只定义在 spec 里，**没有**代码、**没有**测试。因此本证据中
   所有"零写入"的结论都只针对 Phase 1，不能读成"GCS 永远不会写参数"。
