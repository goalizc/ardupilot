# ShowGCS 操作员基准面（Phase 1）证据（提交、回归门原文、五态判定、限制）

> 日期：2026-09-13 ｜ 计划：`2026-09-13-show-gcs-datum-plane.md`（Task 5）｜ spec：
> `docs/superpowers/specs/2026-09-13-show-gcs-datum-and-global-params-design.md`
> （§3 判定表、§6 验收与回归、§7 开放项）
> 分支：show-mode ｜ 基线提交：`c7d3f16604`（本波次第一个提交的父提交）
> 环境：WSL2（内核 `6.6.87.2-microsoft-standard-WSL2`）、系统 Electron `v43.6.0`、
> Node `v26.8.1`、**无 GPU**（`drmGetDevices2() has not found any devices`）

本文只记录**本次会话实际跑出来的输出**：提交清单（§1）、三条回归门的命令与原文（§2）、
一次实测到的门禁抖动及其定位（§3）、五态判定表与 spec §3.3 判定表的逐行对应（§4）、
以及本轮公开声明的限制（§5）。文中每个数字都来自下面出现的命令输出或探针 stdout，
没有未运行的命令、没有推算值、没有凭记忆填写的数字；凡是引自计划/旧记录的基线
（224、88）都已标注来源，不当作本轮实测。

## 1. 提交清单

```bash
git log --oneline -6
```

```text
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

前四个提交的父提交是 `c7d3f16604`（spec 设计提交）。本轮 Task 5 只改文档，不改产品代码。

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
ℹ duration_ms 15643.854385
```

退出码 0。**235 pass / 0 fail**。`node --test` 中与本特性直接相关的用例（原文逐条）：

```text
✔ planeOriginSet carries the operator datum and its provenance (6.6876ms)
✔ moving the origin keeps the operator datum (0.8354ms)
✔ an explicit null clears the datum and 0 never becomes one (0.9047ms)
✔ loadPlaneOrigin brings the datum back after a restart (2.1316ms)
✔ datumFromVehicle takes alt - relAlt and refuses a missing relAlt (0.3725ms)
✔ resolveDatum prefers a consistent firmware datum and flags a manual one that disagrees (6.4145ms)
✔ resolveDatum uses the operator datum when the firmware has none or the fleet disagrees (1.0469ms)
✔ resolveDatum keeps an inconsistent fleet visibly unresolved (0.8424ms)
✔ manualAmslOf reads the operator datum off the origin record (0.445ms)
✔ the snapshot carries the operator datum on the origin (0.316ms)
```

计划 Global Constraints 记录的波次前基线是 **224 pass / 0 fail**（该数字引自计划文本，
本次**没有**为此去检出旧提交重跑，故不作为实测值）；本次实测 235，净增 **11** 条，
按提交逐个数（`git show <sha> -- 'Tools/show_gcs/test/*' | grep -c '^+.*test('`）：
T1 `e778b7ef26` **6** 条（`datum_settings.test.js` 4 条 + `snapshot_plane.test.js` 2 条）、
T2 `8c8f8ac8bb` **5** 条（`renderer_three.test.js`），6 + 5 = 11，与 235 − 224 一致。

### 2.2 UI 驱动回归（带 `--enable-unsafe-swiftshader`）

```bash
cd /home/goalizc/ardupilot/Tools/show_gcs && WAYLAND_DISPLAY=wayland-0 \
  /usr/bin/electron tools/ui_drive.js --no-sandbox --disable-gpu \
  --disable-dev-shm-usage --ozone-platform=wayland --enable-unsafe-swiftshader
```

结束行原文：

```text
ui_drive: 100/100 passed
```

退出码 0；同一次运行的 `grep -c '^PASS'` = 100、`grep -c '^FAIL'` = 0、
`grep -c 'ui_drive ERROR'` = 0。**分母 100**；计划记录的波次前基线是 **88/88**
（同样引自计划，非本轮实测），故本波次净增 **12 条**断言，与 T3/T4 的新增条数一致
（`git show <sha> -- Tools/show_gcs/tools/ui_drive.js | grep -c '^+ *check('`：
T3 `055f57e819` 7 条、T4 `13df63a398` 5 条，7 + 5 = 12）。

本特性新增的 12 条断言原文（同一次运行）：

```text
PASS  the datum action is disabled when the aircraft reports no relative altitude  -- {"rc4":{"ok":true,"x":472.5817232471388,"y":297.816083038579},"items4":[{"act":"set","text":"以此机地面高程设为基准面（该机未报相对高度）","disabled":true},{"act":"origin","text":"在此设置原点（平面位置）","disabled":false}]}
PASS  right-clicking an aircraft offers the datum action  -- {"rc1":{"ok":true,"x":414.9834140396438,"y":280.2065127137049},"items1":[{"act":"set","text":"以此机地面高程设为基准面（高度）：AMSL 620.00 − 相对 5.00 = 615.00 m · RTK 固定","disabled":false},{"act":"origin","text":"在此设置原点（平面位置）","disabled":false}]}
PASS  the datum action shows the aircraft numbers and fix type  -- 以此机地面高程设为基准面（高度）：AMSL 620.00 − 相对 5.00 = 615.00 m · RTK 固定
PASS  the datum action writes the ground elevation and its provenance to settings  -- {"setOK":true,"saved":{"lat":-35.353261,"lng":149.17523,"orientation":0,"amsl":615,"amslFrom":{"sysid":1,"at":1789227625253,"alt":620,"relAlt":5}}}
PASS  a stored datum offers the clear action  -- [{"act":"set","text":"以此机地面高程设为基准面（高度）：AMSL 620.00 − 相对 5.00 = 615.00 m · RTK 固定","disabled":false},{"act":"origin","text":"在此设置原点（平面位置）","disabled":false},{"act":"clear","text":"清除基准面","disabled":false}]
PASS  clearing the datum removes it from the settings  -- {"clearOK":true,"afterClear":{"lat":-35.353261,"lng":149.17523,"orientation":0}}
PASS  a 3D right-click on an aircraft opens the same menu  -- {"pick3":{"ok":true,"p":{"x":441.3192841746203,"y":207.285670027285}},"items3d":[{"act":"set","text":"以此机地面高程设为基准面（高度）：AMSL 620.00 − 相对 5.00 = 615.00 m · RTK 固定","disabled":false}]}
PASS  an operator datum is reported as manual  -- true manual
PASS  the 3D grid sits on the operator datum  -- {"ok":true,"z":615}
PASS  a manual datum that disagrees with the fleet is called out  -- 你看到的基准与机上不一致（差 7.0 m）
PASS  clearing the operator datum falls back to the derived one  -- true true derived
PASS  the grid follows the datum back to the derived one  -- {"ok":true,"z":600}
```

（`saved.amslFrom.at` 是探针当时的时间戳，每次运行都不同，其值不构成断言。）

### 2.3 同一驱动**不带**该参数（无 WebGL 的降级轮）

```bash
cd /home/goalizc/ardupilot/Tools/show_gcs && WAYLAND_DISPLAY=wayland-0 \
  /usr/bin/electron tools/ui_drive.js --no-sandbox --disable-gpu \
  --disable-dev-shm-usage --ozone-platform=wayland
```

结束行原文：

```text
ui_drive: 77/100 passed
```

退出码 1；同一次运行 `grep -c '^PASS'` = **77**、`grep -c '^FAIL'` = **23**、
`grep -c 'ui_drive ERROR'` = **0**。即**分母仍是 100**，23 条三维断言按设计失败，
**整轮跑完、没有中断**（`ui_drive ERROR = 0` 是关键：任何一条断言若因 `null.click()`
之类异常炸掉整轮，这个计数会 > 0，后面 77 条成功也就不可能存在）。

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

同一轮里本特性的 12 条断言分成两半（这也是"哪些要 WebGL、哪些不要"的实测分界）：

```text
PASS  the datum action is disabled when the aircraft reports no relative altitude  -- {"rc4":{"ok":true,"x":472.5817232471388,"y":297.816083038579},"items4":[{"act":"set","text":"以此机地面高程设为基准面（该机未报相对高度）","disabled":true},{"act":"origin","text":"在此设置原点（平面位置）","disabled":false}]}
PASS  right-clicking an aircraft offers the datum action  -- {"rc1":{"ok":true,"x":414.9834140396438,"y":280.2065127137049},"items1":[{"act":"set","text":"以此机地面高程设为基准面（高度）：AMSL 620.00 − 相对 5.00 = 615.00 m · RTK 固定","disabled":false},{"act":"origin","text":"在此设置原点（平面位置）","disabled":false}]}
PASS  the datum action shows the aircraft numbers and fix type  -- 以此机地面高程设为基准面（高度）：AMSL 620.00 − 相对 5.00 = 615.00 m · RTK 固定
PASS  the datum action writes the ground elevation and its provenance to settings  -- {"setOK":true,"saved":{"lat":-35.353261,"lng":149.17523,"orientation":0,"amsl":615,"amslFrom":{"sysid":1,"at":1789227656242,"alt":620,"relAlt":5}}}
PASS  a stored datum offers the clear action  -- [{"act":"set","text":"以此机地面高程设为基准面（高度）：AMSL 620.00 − 相对 5.00 = 615.00 m · RTK 固定","disabled":false},{"act":"origin","text":"在此设置原点（平面位置）","disabled":false},{"act":"clear","text":"清除基准面","disabled":false}]
PASS  clearing the datum removes it from the settings  -- {"clearOK":true,"afterClear":{"lat":-35.353261,"lng":149.17523,"orientation":0}}
FAIL  a 3D right-click on an aircraft opens the same menu  -- {"pick3":{"ok":false,"why":"no scene (no WebGL)"},"items3d":[]}
PASS  an operator datum is reported as manual  -- true manual
FAIL  the 3D grid sits on the operator datum  -- {"ok":false,"why":"no scene (no WebGL)"}
FAIL  a manual datum that disagrees with the fleet is called out  -- 当前环境不支持 WebGL，三维视图不可用；请用带硬件加速的浏览器，或给 Electron 加 --enable-unsafe-swiftshader
PASS  clearing the operator datum falls back to the derived one  -- true true derived
FAIL  the grid follows the datum back to the derived one  -- {"ok":false,"why":"no scene (no WebGL)"}
```

这 12 条里 8 条与 WebGL 无关（二维菜单内容、置灰、落盘、清除、两个状态词），
4 条必须看三维场景（三维右键、两条网格、不一致提示）——即"哪些要 WebGL"的实测分界。

## 3. 实测到的门禁抖动：`a 3D right-click on an aircraft opens the same menu`

**这一节记录一个真实的、本机可复现约一半概率的门禁抖动。§2.2 的 100/100 是真实输出，
但它不是每次都出现。**

同一条 §2.2 命令在本会话共完整跑了 **4 次**（每次都跑完、`ui_drive ERROR` 均为 0）：

| 运行 | 结束行 | 退出码 | FAIL 行 |
|---|---|---|---|
| 第 1 次 | `ui_drive: 99/100 passed` | 1 | `FAIL  a 3D right-click on an aircraft opens the same menu  -- {"pick3":{"ok":false,"why":"marker not in view"},"items3d":[]}` |
| 第 2 次 | `ui_drive: 100/100 passed` | 0 | — |
| 第 3 次 | `ui_drive: 100/100 passed` | 0 | — |
| 第 4 次 | `ui_drive: 99/100 passed` | 1 | 与第 1 次逐字相同 |

（第 1 次的完整 PASS/FAIL 计数没有落盘——那一轮的重定向写在会话私有的 `/tmp` 里，
只在结束时取回了结束行与那一条 FAIL 行，故上表只按结束行记 99/100；第 2–4 次都有
完整日志，`grep -c '^PASS'`/`^FAIL` 与结束行一致。**两次失败**都恒为同一条断言、
同一条判据 `marker not in view`，其余 99 条全过。）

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
其余 99 条断言（含同一轮里全部 23 条需要 WebGL 的断言）全过。

**处理**：Task 5 的范围是文档与证据，且计划把 `Tools:` 提交限定为 `DESIGN.md` 一处，
故本轮**只记录、不修改** `tools/ui_drive.js`。建议的修法（供后续任务）：把该断言里的
取点改成轮询（与同文件 `waitFor` 一致的 60 ms 间隔，最多 ~2 s），或在
`switchView('three3d')` 之后补一句与相邻断言相同的落定等待；两种改法都只动驱动、
不动产品代码。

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
   "RTK 固定 / RTK 浮动 / DGPS / 3D 定位 / 2D 定位 / 无定位"这一档粒度。
3. **本机无 GPU，三维只在 SwiftShader 软件渲染下验证过**（`drmGetDevices2()` 未找到设备）：
   §2.2/§2.3 的三维断言结论只成立于 `--enable-unsafe-swiftshader`；**渲染性能与真实浏览器
   基准本轮没有测量**，本证据不对它们作任何陈述。
4. **没有人工视觉验收**：本轮没有任何人在 GUI 前看过界面，本证据只包含单元测试与
   回归驱动的机械输出（§2–§4 的原文）。颜色、布局、文案观感这类判断需要人来做。
5. **Phase 2 未实现、未排期**（spec §4/§8）："起飞前一次性下发全局参数"（`SHOW_ORIGIN_*`、
   `SHOW_ORIENTATION`）本轮只定义在 spec 里，**没有**代码、**没有**测试。因此本证据中
   所有"零写入"的结论都只针对 Phase 1，不能读成"GCS 永远不会写参数"。
