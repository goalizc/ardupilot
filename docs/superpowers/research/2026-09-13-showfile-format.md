# 舞步文件格式（SHOW v2）调研合并稿

> 日期：2026-09-13 ｜ 分支：`show-mode` ｜ 范围：文件格式的字节契约、运行时语义、生成/解析端、设计历史、外部参照
> 方式：6 路**并行只读**子代理调研（A–F）＋ 控制器亲自复核 4 项 ＋ 1 项 SITL 实测
> 本文是**导航式合并稿**：结论 + 指针。逐条 file:line 的原始报告在 `.superpowers/research/showfile/`（索引见 §9）

## 0. 证据强度标记（本文严格遵守）

| 标记 | 含义 |
|---|---|
| ✅ | 控制器**亲自读过代码或实测**，可直接采信 |
| 🔎 | 子代理报告所载（多数附 file:line），控制器未逐条复核 |
| ⚠️ | 推断，未经证实；已注明 |

**控制器亲自复核的 5 项**：GCS 零 CRC（D3）、位置/速度坐标系错位（D2）、GCS 的假 v1 兼容（D4）、IO 线程二次启动（§4 小项 1）、Skybrush **机载侧**文件是 `.skyb`（§6.5）。**注意**：`.skyc` 究竟属于哪一侧**未核实**（本机 web 出网被拦到非公网 IP，`libskybrush` 未 checkout）——不能据此判定我们文档里的 `.skyc` 用词是错的。
**实测 1 项**：`test_show_trajectory` 在 HEAD 上失败（D1），命令与原文见 §4。

---

## 1. 权威字节布局（固件是唯一权威）

权威来源：`libraries/AC_ShowManager/ShowFile.h` + `ShowFileParser.cpp` + `ShowStreamReader.cpp`。🔎 A/B 一致，控制器抽验了 CRC 与头部算术。

```
偏移(绝对)  长度  字段                          备注
0..3         4    magic "SHOW"                 不参与 CRC
4            1    version = 2 (u8)             严格 ==2，否则 UNSUPPORTED_VERSION
5            1    flags (u8)                   读入后丢弃，无消费者
6..7         2    drone_id (u16 LE)
8..11        4    duration_ms (u32 LE)
12..15       4    event_count (u32 LE)
16..19       4    keyframe_count (u32 LE)
20..23       4    light_count (u32 LE)
24           1    segment_count (u8)
25..27       3    "reserved"（从不解析）
28..31       4    CRC32 (u32 LE, 存储值)        本身不参与 CRC
32 .. 32+12N-1   段表 N=segment_count，每段 12B   跳过，从不解析
32+12N ..        事件流，按 t_ms 升序，event_count 帧

POS   type=1  25B: type(1) t_ms u32 | pos_x i32 | pos_y i32 | pos_z i32 | vel_x i16 | vel_y i16 | vel_z i16 | yaw i16
LIGHT type=2   9B: type(1) t_ms u32 | index u8 | r u8 | g u8 | b u8
```

- **单位/坐标系**：位置 `mm`、速度 `mm/s`、`yaw` 为 `0.01°`（`0` = 不做偏航控制）；`pos_x = 东`、`pos_y = 北`、`pos_z = 上正`（✅ 与 `AC_ShowManager.cpp:548-575` 的消费端一致）。
- **CRC**：反射多项式 `0xEDB88320`、初值 `0`、**无最终异或**（不是 zlib 的 `crc32`）；覆盖 `[4,28) ∪ [32,EOF)`，即**跳过 magic 与存储的 CRC 自身**。🔎 A/B/E 三方一致。
- **强制不变式**：`event_count == keyframe_count + light_count`（`ShowFileParser.cpp:108`），否则 `BAD_EVENT_COUNT`。

### 1.1 三处"注释与实现对不上"（写实现时最容易照抄错的地方）✅/🔎

1. **头部字段清单算不出 28 字节**：注释里的字段加起来是 21 字节，而两个在树写入端都按"v2 头 28B（含 4 字节空洞）"实现，`4 + 28 = 32` 才是段表起点。**代码对、注释错**。
2. **`ShowFile.h:30` 仍写 "NED, down positive"**，与同文件 `:60-62`（z 上正）自相矛盾；消费端按上正实现。🔎 A/C/D/E 四方都独立指出。
3. **`ShowFile.h:26-29` / `ShowFileParser.h:51-54` 的 CRC 覆盖区间写法算错**；以 `CRC_OFFSET=24`、`HEADER_SIZE=28` 与生成端实现为准。🔎 A/D。

---

## 2. 运行时语义与硬约束

流水线（🔎 B，控制器未逐行复核）：SD `/SHOW/show.bin`（SITL `./show/show.bin`）→ `load_from_file`（stat + `>32B` 门；**文件不存在不算错误**）→ `load_and_verify`（**第一遍**整文件 CRC + 头解析；**第二遍** seek 回事件流起点并填第 0 块，**填块失败即校验失败**）→ `start_streaming` → IO 线程 `show-io`（4096B 栈，`PRIORITY_IO`）→ 主线程按表演时钟切窗 → `ShowPlayer`/`ShowLightPlayer` 求值 → `show_to_global_location` → 10Hz `set_pos_vel_accel_NED_m`。

**必须知道的硬约束**（全部 🔎 B，与 A 一致）：

| 约束 | 值/行为 |
|---|---|
| 窗口 | `SHOW_STREAM_WINDOW_FRAMES=128` 帧/块 |
| IO 缓冲 | 512 B |
| **灯帧静默丢弃** | 单块超 128 丢；跨块待处理（`_pending_light`）超 128 也丢；最坏内存按 `2×128` 计 |
| 时间单调 | **只写在注释里**（`ShowFile.h:14-16`），读取端从不校验；`ShowPlayer` 的扫描与切块判据都依赖它 |
| 跨块锚点 | 上一块末帧作为锚点前插；要求 `anchor.t <= 新块首帧`，`_view` 恰为 `WINDOW+1` |
| 损坏判定 | 缓冲中 **≥25 字节**解析不动即判损坏；25 是**硬编码的最大帧长** |
| 提前 EOF | `_eof_premature = (_kf_filled < header.keyframe_count)`，**信任未校验的头部计数** |
| 宽限/重试 | 位置耗尽宽限 2 s 后 error；灯耗尽保持末色；IO 重试 100 ms |
| 固件校验范围 | **仅** size/magic/version/计数和/整文件 CRC/已知类型 —— 不查时间单调、不查数值范围、不查 duration、不查尾随字节 |

- 范围常量 `POS_LIMIT_MM` / `VEL_LIMIT_MMS` / `YAW_LIMIT_CD` **双侧零消费者**（🔎 E 已 grep）；`Failure::EXTRA_DATA` 是死代码。
- 语义校验（时间单调、±10 km、±30 m/s、±180°、分镜边界）当年被**有意移出固件**，交给舞步工具（`ShowFile.h:34-36`）。

---

## 3. 版本与兼容政策

| 侧 | 行为 |
|---|---|
| 固件 | **硬拒 `version != 2`**（`ShowFileParser.cpp:104-107`）；树内**没有 v1 解析器** |
| 文档 | `HANDOFF.md:192`：「v1 文件不再兼容（需 v2 工具重新生成）」 |
| GCS | `showlib.js:18-24` **接受 1 也接受 2**，注释称"v1 与 v2 共享 28 字节头" —— 与真实 v1（24B 头、CRC 偏移 20、u16 计数、两个定长区）矛盾 → 见 D4 |

v1 → v2 的关键差异（🔎 E）：头 24B→28B、CRC 偏移 20→24、计数 u16→u32、两定长区（kf 24B / light 8B）→ 单轨时间序事件流（pos 25B / light 9B）、容量上限（2048/1024/16）→ 无上限。动因是"整场载入 57 KB 静态 + 30 min@10Hz ≈ 480 KB + 双游标 seek 易错"，见 `docs/superpowers/plans/2026-09-03-show-streaming-design.md:6-18`。提交：`3ecad094af`（v2 格式 + 线程化窗口读取）、`e62499dda7`（起飞起流 + 起播门）、`10d5bc5e4f`（测试/生成器 v2）、`cee4dd6789`（提前 EOF→error）。

---

## 4. 已确认缺陷（按后果排序）

### D1 ✅【最严重】**SHOW 的 SITL 回归网已失效**（2026-09-13 实测）
```
$ BUILDLOGS=<repo>/sitl/buildlogs Tools/autotest/autotest.py build.Copter test.Copter.test_show_trajectory
FAILED: "test_show_trajectory ...": NotAchievedException('End position error 5.30 m exceeds 2.0 m')
FAILED 1 tests: ['test.Copter.test_show_trajectory']
```
关键区分：固件**正常加载**了该文件（`Show loaded: 5 keyframes, 2 lights`）——**CRC 与帧格式没问题**，红的是几何/跟踪。与 D2、§5 的"生成端语义陈旧"吻合。时间线（🔎 E）：z 语义变更落在 `343443ea53`（2026-09-07），此后没有这些用例的重跑记录，**所以这不是本次改动引入的，而是回归网早就断了**。

### D2 ✅【真缺陷｜安全相关】**位置与速度的坐标系不一致**
- 位置路径**故意交换**：`show_xy_to_north_east()`（`AC_ShowManager.cpp:548-556`）把"北"放 arg1、"东"放 arg2 再进 `rotate_show_NE_mm`（该函数内部仍是旧约定 x=北/y=东）→ 位置正确。
- 速度路径**没有交换**：`ArduCopter/mode_show.cpp:388` 直接 `rotate_show_NE_mm(ori, kf.vel_x_mms, kf.vel_y_mms, vn, ve)` → `vel_x`（东）被当作北、`vel_y`（北）被当作东：**ori=0 即东/北互换**，ori≠0 时连旋转一起错。
- 后果：位置对、速度前馈错，二者互相打架；只在轨迹存在东/西向速度分量时显现，速度越大越明显。

### D3 ✅【真缺陷】GCS 自产 `.show` 的 CRC 恒为 0 → 固件必然拒收
- `Tools/show_gcs/tools/make_showset.js:28-37,59`：`Buffer.alloc(28)` 零填充建头，注释写 "bytes 21..27 reserved / crc"，然后 `Buffer.concat([MAGIC, hdr, events])` 直接返回；**整个 `Tools/show_gcs/` 无任何 CRC 计算**。
- 解析侧 `fleet/showlib.js:54` 也把 `crc: 0` 写死（从不校验）。
- 固件会比对（`ShowStreamReader.cpp:105-111` → `BAD_CRC`）→ **机上必然加载失败**。
- 触发面（控制器复核）：IPC 通道是齐的（`preload.js:45 → main.js:68 → gcs_core.js:395 → uploader.js:418`），但**渲染层没有任何 widget 调 `ipc.showlibUpload`** → 目前不会在生产路径上触发；一旦接上上传入口，它必然失败。
- 时间线：2026-09-12 那波修了 GCS 的**版本号**与**轴向**，**没修 CRC**。

### D4 ✅【缺陷】GCS 的"v1 兼容"是假的，且测试掩盖了它
- `showlib.js:18-24` 接受 `version ∈ {1,2}`，注释自称共享 28B 头（错），字段偏移照 v2 硬读（`:25-34` 读 `u32` at 12/16/20）→ 真 v1 文件要么 `BAD_EVENT_COUNT`，要么被**静默解析成一个错的舞步形状**。
- `test/showlib.test.js:95-100` 那条 "a version 1 file still parses" 用 `buildShow(..., {version: 1})`，**只是把 v2 缓冲的版本字节改成 1** → 名副其实的假绿灯。
- 策略上也自相矛盾：GCS 能入库/显示一个**飞机必然拒收**的文件。

### D5 ✅【缺陷】FTP opcode **数值**抄错，GCS 的上传路径从未传过一个字节
> 2026-09-13 由起草阶段 3 计划的代理发现，**控制器按生成的 MAVLink 枚举独立复核**。

- `Tools/show_gcs/link/ftp.js:6-7` 写的是 `TERMINATE: 2, RENAME: 5, OPEN_FILE_WO: 115, WRITE: 117`（`ACK:128`/`NAK:129` 正确）。
- 权威值来自生成的枚举 `build/sitl/libraries/GCS_MAVLink/include/mavlink/v2.0/common/common.h`：`TERMINATESESSION=1`(:2234)、`WRITEFILE=7`(:2240)、`OPENFILEWO=11`(:2244)、`RENAME=13`(:2246)、`CALCFILECRC=14`(:2247)。
- **115/117 在枚举里根本不存在**，所以 `OPEN_FILE_WO`/`WRITE` 都落进 `GCS_FTP.cpp:679-687` 的 `default:` → NAK `UnknownCommand`。
- 推论（推翻本稿旧结论）：**不是"字节已落盘、只是回报错误"，而是从来没有写进去过**。修正后的顺序是：先修 opcode 表 + 删掉多余 RENAME，再确认字节落盘，最后才谈吞吐基线。
- 为什么一直没被发现：现有 235 条测试只钉**符号**一致性（把 `FTP_OP.WRITE` 编码再解码读回来），没有任何一条钉**数值**与固件枚举一致。

### 小项（已确认或高可信，均不影响"能不能飞"，但会被后续实现者踩到）
1. ✅ `AC_ShowManager.h:70` 的 `stream_close()` **全仓零调用点**（死代码）；`ShowStreamReader::close()` 本身是干净的（置 `_io_stop` 后轮询等 `_io_thread_alive` 变假，线程在 `:242` 置假）。"同一 reader 二次线程化 start"**无测试覆盖**（gtest 8 处 `start()` 分属不同 reader，仅 1 处开 IO 线程）——控制器读过代码判定逻辑正确，但**未实测**。
2. 🔎 `refill_block` 的 `-2`（损坏）与 `-1`（IO 错）在两个调用点被归并 → 飞行中损坏无独立上报，退化为 2 s 宽限后 error→LAND。
3. 🔎 `mode_show.cpp:228-230` 注释说"等一会儿再 fail safe"，代码是首个 tick 无数据即 error——注释与代码不符。
4. 🔎 三份 CRC 规则副本；`test_show_stream_reader.cpp` 与 `test_show_parser.cpp` 各自实现一份字节写入夹具。
5. 🔎 未跟踪的旧产物 `Tools/show_gcs/build/testshowset2/`、`build/test-showset/` 里是 v1 + 零 CRC 文件（实测 stored 0 vs computed `0x9fefd853`）。

---

## 5. 写入端清单与兼容性（6 个写入端 + 2 个解析端）

| # | 写入端 | 版本 | CRC | 轴向/单位 | 判定 |
|---|---|---|---|---|---|
| 1 | `libraries/AC_ShowManager/tests/test_show_parser.cpp:38-113` | v2 | ✅ | 正确 | ✅ 兼容 |
| 2 | `libraries/AC_ShowManager/tests/test_show_stream_reader.cpp:30-94` | v2 | ✅ | 正确 | ✅ 兼容（与 #1 重复实现） |
| 3 | `Tools/show_gcs/tools/make_showset.js:25-59` | v2 | ❌ **恒 0** | ✅ 正确 | ❌ 机上必拒（D3） |
| 4 | `Tools/show_gcs/test/showlib.test.js:7-29` | **v1** | ❌ 0 | — | ❌ GCS 专用夹具，助长假 v1 兼容（D4） |
| 5 | `Tools/autotest/show_multi/gen_show.py`（含 `:99`） | v2 | ✅ | ❌ z 向下、x/y 旧 NED 注释 | ❌ 语义陈旧 |
| 6 | `Tools/autotest/arducopter.py:7184-7237`（夹具 `:7196`） | v2 | ✅ | ❌ `z=-5000`、x=north | ❌ 语义陈旧（D1 的直接来源） |

解析端：固件 `ShowFileParser`（权威）；GCS `fleet/showlib.js`（**接受 v1、从不校验 CRC、忽略段表**）。

⚠️ 未核实：D 推断"`gen_show.py` 与 `arducopter.py` 的其余 SHOW 用例在 HEAD 上也会红"——控制器只实测了 `test_show_trajectory` 一条（红）。其余（`test_show_full_flow` 的 z 值、`test_show_light` 等）尚未逐条实测。

---

## 6. 开放项与计划扩展（🔎 E，均未见实现）

| 项 | 状态 |
|---|---|
| 舞步桌面编排工具（格式的"作者端"） | **从未建**；格式冻结在 v2 |
| 加速度扩展位 | 设计里**仅预留**，v2 无 acc 字段 |
| 逐灯珠 `index ≥ 1` | **格式支持**，固件忽略（只处理整体色 `index==0`） |
| LED 工厂/gamma/色温（D7-A） | 属参数，不是文件字段 |
| 事件类型 3/4 | 设计预留；v2 解析器对未知类型拒收，但**新增类型不需升版本号** |
| 分镜（segment）语义 | v2 实际**已无段数据**，只剩 `segment_count` 一个字节（12B/段被跳过） |
| 压缩 | 全仓**零命中** |
| v1 文件 | 不兼容，需用 v2 工具重新生成 |
| `libskybrush` 许可证 | 无核实完成记录 |

实测过的规模数字（🔎 E 引用）：MatekF405 BSS ≈ 93.6 KB；30 min@10Hz = 18001 帧 / 450 KB / 141 次切块 / 日志一条不丢 / `ErrXY` 峰值 2.81 m（阈值 3 m）/ 10 机起播差 0.000 ms。

---

## 6.5 外部参照：Skybrush（on-board 文件是 `.skyb`，不是 `.skyc`）

来源：本地 remote `skybrush/CMCopter-4.6`（只读 `git show`）；`modules/libskybrush` **未 checkout**（pin `42779a5…`，本地缺该对象），因此 `.skyb` 的**容器字节布局 / 压缩 / 轨迹内部表示无法探明**。

- **机载侧文件（✅ 控制器复核）**：`libraries/AC_DroneShowManager/DroneShow_Constants.h:73` → `#define SHOW_FILE (HAL_BOARD_COLLMOT_DIRECTORY "/show.skyb")`；该分支里带点的 **`.skyc` 出现 0 次**（`skyc` 子串的 7 个命中全是 Webots 世界的 `skyColor` 加一个二进制 JPEG 误命中）。
  **但 `.skyc` 的归属未核实**：可能是 Skybrush **Studio/Server 侧**（Blender 插件导出、再由服务端转成 `.skyb`）的格式名——我们早期设计文档（`drone_show_firmware_design.md:37,41,54,139`、`HANDOFF.md:38`）用 `.skyc` 指代"Skybrush 的舞步文件"，**在此不作对错判定**。
  **为什么没核实**：本机 `web_fetch` 对 `docs.skybrush.io` / `raw.githubusercontent.com` / `deepwiki.com` 一律报 "resolves to a non-public IP address"，`modules/libskybrush` 又未 checkout（pin `42779a5…`，本地缺对象）。要确认只能换一台能出网的机器，或把该子模块拉下来。
- **读取模型**：**整文件载入，非流式** —— 一次 `calloc(st_size)`（`_Loader.cpp:106-110`）+ 完整读入（`:119-158`）+ 内存解析（`:164-166`）；原始缓冲在整个表演期间保留为 `_show_data`（`:232`），**再叠加**解析结果 `sb_screenplay_t`（`AC_DroneShowManager.h:706`）→ 内存随表演时长**线性增长**。（对照：我们 v2 是滑动窗口流式，见 §2。）
- **数据模型**：screenplay → scenes，每 scene 含轨迹 + 灯光程序 + 偏航程序 + 事件表（`AC_DroneShowManager.h:702-706`），另有可选 RTH scene；`sb_show_controller_t` 持有播放器与时间轴（`:717-719`）。**按需时间索引求值、各通道可选**（`AC_DroneShowManager.cpp:336,344,360`；`Lights.cpp:52-57`）。时间基是**秒 + 每 scene 的 warped 时间**（`Timing.cpp:73-83`），起播参考可为 GPS 或内部时钟（`:13-18`）。灯光是"本机一盏灯的一种颜色"，**不是逐灯珠**；通道映射 / gamma / 色温在参数侧（`h:638-660`）。
- **与我们 v2 的五点差异**：① 我们是自描述扁平头 + 段表 + 带类型事件流，它是不可自解析的 screenplay 二进制；② 我们流式（128 帧滑窗、无帧数上限），它整场驻留内存；③ 我们显式 pos+vel+yaw 帧，它是可选通道按时间查询；④ 我们逐 `index` 的 RGB 事件（`0`=整体色、`1..255`=逐灯珠），它是单色 + 参数侧映射；⑤ 我们只有"时间单调（且未校验）+ CRC"，它有 warped 时钟 + **载入期统计/合理性门**。
- **三条可借鉴**（各自点名出处）：
  1. **可迟到加入的 warped 表演时钟**（`Timing.cpp:73-83,13-18`）——对"起播时还没 GPS / 中途入网"更宽松；
  2. **载入期轨迹统计 + `is_trajectory_plausible` 合理性门**（`_Loader.cpp:272-310`，`h:406-413`）——我们目前**只查 CRC**、语义校验全在工具侧；工具侧一旦漏掉就没有第二道网（D1 的现实正呼应这点）；
  3. **带类型事件表的逐类型延时补偿**（`sb_event_list_adjust_timestamps_by_type(..., SB_EVENT_TYPE_PYRO, -time_compensation_msec)`，`_Loader.cpp:221-228`）——将来加"点火/特效"类事件时可复用这个思路。

---

## 7. 若改格式：改动面与耦合

**排序（D 的排序，控制器认可；"权威在前"）**
```
ShowFile.h  →  ShowFileParser.cpp  →  ShowStreamReader.cpp(:41-42,84-115)
   →  gen_show.py(:147-162 + 校验 :165-197)  →  arducopter.py(:7184-7237)
   →  make_showset.js(:17-59)  →  showlib.js(:3-55)  →  showlib.test.js(:7-29)
   →  C++ 测试夹具  →  ArduCopter/mode_show.cpp(:388 消费端)
```
**三条必须"同批改"的耦合**（分开改必然出现半新半旧）：
1. **轴向/单位语义成对**：写入端与消费端（`AC_ShowManager.cpp` 位置路径 + `mode_show.cpp` 速度路径）必须同一批对齐——D2 正是只改了一半的产物。
2. **最大帧长 25B 与"损坏判定阈值"硬编码耦合**：任何新增事件类型若 > 25B，会把"半帧"误判成"文件损坏"（§2）。
3. **头部字段清单与两处写入端的 4 字节空洞**：改头布局必须同时动 `ShowFile.h` 的字段表、`make_showset.js`、`gen_show.py`、`arducopter.py` 与 `ShowFileParser`/`ShowStreamReader` 的两遍校验偏移。

**若只做最小修复**（不改布局，建议顺序）：D3（补 CRC 计算 + 让 `showlib.js` 校验它）→ D1（修两个生成端语义并让 SHOW 用例回到绿）→ D2（速度路径补交换）→ D4（v1 分支改成显式拒绝，或按真实 24B 头实现解析——二选一）。

---

## 8. 未验证 / 空白

- **F（Skybrush 对比）**：已补齐（§6.5）。`modules/libskybrush` 未 checkout，`.skyb` 的容器字节布局 / 压缩 / 轨迹内部表示仍不可知（未做网络检索）。
- 真机上 `/show/show.bin` 与固件期望的 `/SHOW/show.bin` 的**大小写折叠**行为、以及 `/show` 目录是否先存在（🔎 C 未能验证）。
- FTP `Rename`（`uploader.js:56-58` 发 `size=0`，而 `GCS_FTP.cpp:657-676` 以 `InvalidDataSize` 拒绝）被拒后的会话状态（🔎 C）。**注意**：C 当时推断"字节已落到目标路径但上传器报失败"，该结论已被 D5 推翻——若 opcode 表本身就是错的，则一个字节也没写进去；Rename 的 `InvalidDataSize` 只有在 opcode 修好之后才会成为下一个拦路者。
- `parseShow` 对恶意/畸形缓冲**无逐帧边界检查**（`showlib.js:37` 起），是否可被构造为抛异常（🔎 C）。
- "同一 reader 二次线程化 start"、"`SHOW_STREAM_WINDOW_FRAMES` 覆盖后 25B 常量不跟随" 均无测试（🔎 B + ✅ 部分）。
- 除 `test_show_trajectory` 外，其余 SHOW SITL 用例在 HEAD 的真实状态未实测。

---

## 9. 原始报告索引（逐条 file:line 在这些文件里）

| 文件 | 内容 |
|---|---|
| `.superpowers/research/showfile/A-firmware-contract.md` | 固件字节契约（偏移/CRC/校验/容量/错误路径） |
| `.superpowers/research/showfile/B-runtime-streaming.md` | 流式读取与播放运行时（窗口/锚点/线程/耗尽策略） |
| `.superpowers/research/showfile/C-gcs-writer-reader.md` | GCS 写读与上传路径 + 与固件的逐字节对照 |
| `.superpowers/research/showfile/D-producers-inventory.md` | 全仓 6 写入端 + 2 解析端清单与兼容性判定 |
| `.superpowers/research/showfile/E-design-history.md` | D2 决策、v1→v2 演进、开放项、实测数字 |
| `.superpowers/research/showfile/F-skybrush-reference.md` | （重派中）Skybrush `.skyc` 对比 |

> 备注：这些报告与本文档都在未跟踪路径下（`.superpowers/` 是 SDD 草稿区；`docs/superpowers/research/` 未提交）。是否入库、以及 D1–D4 是否要开工修，由你决定。
