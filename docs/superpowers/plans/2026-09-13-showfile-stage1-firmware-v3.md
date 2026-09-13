# 舞步 v3 · 阶段 1（固件侧 v3：格式、求值、载入校验）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把固件的舞步文件端从 v2 升到 v3（36B 头 / 17B 位置帧 / 8B 灯光帧 / 13B 事件帧 / 12B 段表），位置求值改为纯位置查表插值、前馈改为机上按同一几何派生、灯光改为线性插值、新增类型化事件并在跨窗口迁移时只触发一次，同时把 v2 只写在注释里的三条载入期校验变成真正的代码检查（时间严格单调、首位置帧 `t==0`、隐含速度门 `SHOW_MAX_SPEED`）。

**Architecture:** 严格自底向上改四层。① `ShowFile.h` 是唯一的字节契约来源（具名常量 `FORMAT_VERSION=3`、`HEADER_SIZE=36`、`CRC_OFFSET=32`、`SEGMENT_TABLE_OFFSET=40`、`EVENT_POSITION/LIGHT/EVENT_ACTION`、`SHOW_MAX_FRAME_SIZE=17`、`static_assert(sizeof(Segment)==12)`）；② `ShowFileParser` 按 §3 解析头/段表/三种帧，并把 `parse_event` 改成"整帧不全就不消费任何字节"（判据由逐个 `read_*` 的 `end` 检查表达；⚠️ 执行期修订 **D5**：v2 那个"缓冲里 ≥N 字节解析不动即判损坏"的启发式属于**读取端**，本计划把它落在 `ShowStreamReader` 上，取代 v2 写死的 25，而**不是**塞进 `parse_event`——后者会误拒缓冲末尾的合法 13 字节 EVENT）；③ `ShowStreamReader` 保持 v2 的窗口/锚点/双缓冲/IO 线程机制不变，只把尺寸常量换成具名常量、增加增量时间单调校验、每块维护事件数组并把未触发事件随窗口迁移；④ `ShowPlayer` 只输出位置（`position_frame`），并**用同一条 `t_ms` 括住的位置样本对**派生段速度 `v_seg = ΔP/Δt`，`mode_show.cpp` 把位置与速度**都**经过 `show_xy_to_north_east()` 变换——这从结构上消灭 D2 那一类"位置与速度各写一遍坐标系"的错位，而不是再补一次交换。

**Tech Stack:** C++（`libraries/AC_ShowManager/`，无 HAL 依赖的纯逻辑类 + 一个注入式 `BlockSource`）、gtest（`libraries/AC_ShowManager/tests/`，经 `ap_find_tests` 编译为独立二进制）、waf（`./waf tests`）、ArduPilot `AP_Param`（`SHOW_MAX_SPEED`）、AP_Logger（`SHOW` 日志消息扩两列）。

**Spec:** `docs/superpowers/specs/2026-09-13-showfile-v3-and-upload-design.md`（本计划覆盖 **§3**、**§6**、**§8.2**、**§8.3**；头部尺寸取 spec 修订 `a0950cf467` 后的权威表：36B 头 / `CRC_OFFSET=32` / 段表 40 / CRC 覆盖 `[4,36) ∪ [40,EOF)`）
**前置调研:** `docs/superpowers/research/2026-09-13-showfile-format.md`（v2 现况、D1–D4、§1.1 三处"注释与实现不符"、§2 的 25B 硬编码、§7 的改动面排序）

## Global Constraints

以下数值全部**逐字来自 spec §3/§6**，每个任务的要求都隐含包含本节。

- **格式版本**：固件只接受 `version == 3`；其他值回 `UNSUPPORTED_VERSION` 并 `GCS_SEND_TEXT` 一条版本提示（spec §4）。
- **头部 36 字节**，`HEADER_SIZE = 36`、`CRC_OFFSET = 32`（头内偏移）、**段表起点 = 4 + 36 = 40**：

| 绝对偏移 | 头内偏移 | 长度 | 字段 |
|---|---|---|---|
| 0..3 | — | 4 | magic `"SHOW"`（不参与 CRC） |
| 4 | 0 | 1 | version = 3 |
| 5 | 1 | 1 | flags（bit0 = 位置已按 ε 校验；其余保留，写 0） |
| 6..7 | 2..3 | 2 | drone_id u16 |
| 8..11 | 4..7 | 4 | duration_ms u32 |
| 12..15 | 8..11 | 4 | frame_count u32（全部帧数） |
| 16..19 | 12..15 | 4 | position_count u32 |
| 20..23 | 16..19 | 4 | light_count u32 |
| 24..27 | 20..23 | 4 | event_count u32 |
| 28..31 | 24..27 | 4 | max_dev_um u32（工具端声明的最大时空偏差，µm） |
| 32 | 28 | 1 | segment_count u8 |
| 33..35 | 29..31 | 3 | reserved（写 0） |
| 36..39 | 32..35 | 4 | crc32 u32（自身不参与 CRC） |

- **为什么 `max_dev_um` 占完整 u32 而不是挤进那 3 个 reserved 字节**（spec §3 的裁决理由，必须照抄进 `ShowFile.h` 注释）：24 位整数在 C++/JS/Python 三端都要手工拼字节，正是本规范要消灭的"三端各写一遍"类缺陷；u32 自描述、三端读写对称，代价是每文件 4 字节（约 29 KB 的典型文件里可忽略）。reserved 3 字节留给未来。
- **CRC**：反射多项式 `0xEDB88320`、初值 0、**无最终异或**；覆盖 `[4,36) ∪ [40,EOF)`——即跳过 magic 与存储的 CRC 自身（v2 是 `[4,28) ∪ [32,EOF)`，v3 是区间端点整体上移 8）。
- **计数不变式**：`frame_count == position_count + light_count + event_count`，违反即 `BAD_FRAME_COUNT`。
- **帧类型/长度**：`POSITION = 1`，**17 字节** = `type(1) t_ms u32 x i32 y i32 z i32`（mm，`x=东 y=北 z=上正`）；`LIGHT = 2`，**8 字节** = `type(1) t_ms u32 r u8 g u8 b u8`（整体色，**线性插值**）；`EVENT_ACTION = 3`，**13 字节** = `type(1) t_ms u32 code u16 p1 i16 p2 i16 p3 i16`。
- **最大帧长具名常量**：`SHOW_MAX_FRAME_SIZE = 17`。读取端的"缓冲中 ≥N 字节解析不动即判损坏"启发式必须引用该常量，**不得再出现写死的数字**。
- **段表**：磁盘 12 字节 = `name[4]（不足补 0，无 NUL 终止依赖）| start_ms u32 | end_ms u32`；结构体必须写成 `char name[4]` 并加 `static_assert(sizeof(Segment) == 12)`。固件只跳过。
- **位置求值**：线性插值，沿用 `ShowPlayer::evaluate` 的钳制与括号搜索语义；**删除 yaw 与 vel 的插值**（spec §6.1）。
- **速度前馈**：`v_seg = (P[i+1] − P[i]) / (t[i+1] − t[i])`（段内恒定），`FF = v_seg × SHOW_VEL_FF_GAIN`（参数沿用，不新增）；末段之后 FF = 0；**必须与位置走同一条坐标变换 `show_xy_to_north_east()`**（spec §6.2）。
- **偏航**：表演期间不控制。`set_pos_vel_accel_NED_m(..., use_yaw=false, use_yaw_rate=false, ...)`；删除 `mode_show.cpp:391` 的 `yaw_rad = radians(ori + kf.yaw_cd * 0.01f)`。`SHOW_ORIENTATION` 仍作用于位置（spec §6.3）。
- **灯光**：相邻两个 LIGHT 帧之间对 `r/g/b` 各自线性插值（sRGB 字节值域）；**首帧之前 = 灭**；**末帧之后 = 保持末色**（spec §6.4）。
- **事件**：`code` 分配 `0x0000` 非法（解析期拒绝）、`0x0001-0x00FF` 固件内建、`0x0100-0xFFFF` 工具/现场扩展；在第一个 `t >= 事件时间` 的求值 tick 触发一次，**每事件只触发一次**且该状态必须**跨窗口随锚点迁移**；**未知 `code` 忽略并只上报一次**，不 fail 整场；同一 `t` 按帧序号顺序处理（spec §6.5）。
- **载入期校验（增量、报错拒绝）**：① 时间严格单调（v2 只在注释里声明）；② 第一个位置帧 `t == 0`；③ 隐含速度门 `|ΔP|/Δt > SHOW_MAX_SPEED`（新增参数，m/s，默认 15，`@User: Advanced`）→ 拒绝加载并 STATUSTEXT 说明是哪一段。尾部一致性（末样本 `t >= duration_ms`）**不在固件做**（流式读取不 seek 到文件尾），由工具端与 GCS 负责。
- **下发频率**：`SHOW_CTRL_RATE` 保持可配（10/25/50 Hz）；**默认值仍是 10 Hz，本计划不得修改**——spec §6.7 的判据是"在同一舞步上以 10/25/50 Hz 跑 `test_show_trajectory` 比较峰值 `ErrXY`/日志量/CPU 余量"，这需要 v3 生成器（阶段 2）。
- **记录**：`max_dev_um` 与 `flags` 在文件载入时记入 `SHOW` 日志消息；`flags` bit0 == 0（工具未声明已按 ε 校验）时以 **WARNING** 上报一次，**不拒绝加载**（spec §6.8）。
- **读取路径不变**：窗口/锚点/跨块迁移/IO 线程机制**全部保持 v2**，只按 §3 改布局与尺寸常量（spec §6.0）。
- **载荷约束**：`SHOW_STREAM_WINDOW_FRAMES = 128`、`SHOW_STREAM_IO_BUF = 512` 不变；`SHOW_MAX_FRAME_SIZE=17` 必须 ≤ 块大小（128×17=2176 B），不得为了省 RAM 调小窗口。

## 仓库规则（会咬到本计划的部分）

- **一次提交只碰一个子系统**，前缀必须命名子系统：`libraries/AC_ShowManager/**` → `AC_ShowManager:`；`ArduCopter/**`（含 `mode_show.cpp`、`mode.h`、`Log.cpp`、`Copter.h`）→ `Copter:`。**绝不把两者放同一次提交**。允许的前缀清单见 `Tools/scripts/allowed_subsystems.py`。
- **不引入任何新框架/依赖**：不加第三方库、不改 `Tools/scripts/build_options.py`、不碰 `modules/`。
- **保留 `#if AP_*_ENABLED` 守卫**：`mode_show.cpp` 的 `#if MODE_SHOW_ENABLED`（`mode_show.cpp:3` / `:564`）与 `mode.h` 的 `#if MODE_SHOW_ENABLED` 块（`mode.h:1090` / `:1106`）原样保留，不得为了"简化"拆掉。
- **参数只追加**：`SHOW_MAX_SPEED` **追加**为 `SHOW_` 组最后一个索引 `17`；**绝不改既有索引**（`AP_GROUPINFO` 的索引已固化在用户参数存储里，改索引 = 破坏现场机配置）。全注解必需：`@Param/@DisplayName/@Description/@Units/@Range/@Increment/@User`；**参数全名 ≤ 16 字符**（`SHOW_MAX_SPEED` = 14，合格）。
- **注释必须与代码一致**：本库已有三处"注释与实现不符"（调研稿 §1.1：头部字段清单算不出 28 字节、`ShowFile.h` 的 "NED, down positive"、CRC 区间写法算错；另加 `mode_show.cpp:228-230`）。本计划**只允许留下与代码一致的注释**，不允许出现第四处。
- **不做无关重构**：不改函数位置、不做大范围改名（`Keyframe`/`keyframe_count()` 等名义在多个任务间保持一致，见每个任务的 Interfaces）。
- **不删弱既有测试**：`tools/show_gcs` 的 JS 测试、SITL 自动测试都不属于本计划；本计划只改 `libraries/AC_ShowManager/tests/**` 里那些**当前构造 v2 字节**的夹具（见 Task 1/2/3/4/6 的 Files 段）。

### 本计划不覆盖（属阶段 2/3，必须在实施时**不要动**）

| 不动的文件 | 内容 | 归属 |
|---|---|---|
| `Tools/autotest/arducopter.py`（`test_show_*`、`_build_show_file`） | SITL 夹具仍写 v2 字节 | 阶段 2 |
| `Tools/autotest/show_multi/gen_show.py` | v3 生成器 | 阶段 2 |
| `Tools/show_gcs/**`（`make_showset.js`、`showlib.js`、`showlib.test.js`） | JS 读写端升 v3、补 CRC（D3）、拒绝 v1（D4） | 阶段 2 |
| 黄金文件三方断言（固件 gtest / Python 生成器 / JS） | spec §8.5 的跨端一致性 | 阶段 2 |
| `fleet/uploader.js`、`CalcFileCRC32` 跳过未变文件 | spec §7.3/§7.4 | 阶段 0/3 |

**由此产生的必然结果（必须写进本计划的验收语）**：SITL 自动测试 `test_show_trajectory`（以及其余 SHOW 用例）在阶段 1 之后仍然**红**——它们生成的是 v2 文件，而 v3 固件会以 `UNSUPPORTED_VERSION` 拒收（在阶段 1 之前它红是因为 D1 的几何语义）。**阶段 1 自身的验收 = `libraries/AC_ShowManager/tests/` 的 gtest 全绿**，其中包括"在测试内部构造一个 v3 文件并喂给固件侧载入路径"的端到端用例（Task 2 的 `VerifyGoodFile` 一族 + Task 6 的速度门用例）。这不是妥协，而是把验收锚在"固件对 v3 的行为"上，而不是锚在一个阶段 2 才修好的夹具上。

---

## 文件结构（本计划决定的分解，锁定在此）

| 文件 | 责任 | 本计划动作 |
|---|---|---|
| `libraries/AC_ShowManager/ShowFile.h` | **唯一**字节契约：版本/偏移/帧类型/最大帧长/三个结构体 | 重写 |
| `libraries/AC_ShowManager/ShowFileParser.{h,cpp}` | 头 + 段表 + 三种帧的纯解析、CRC 累加（无 HAL） | 重写布局与帧解析 |
| `libraries/AC_ShowManager/ShowStreamReader.{h,cpp}` | 窗口/锚点/双缓冲/IO 线程 + 增量载入校验 + 事件交付 | **T1 机械迁移类型/名字**；T2 改尺寸常量与 D5 损坏判据、T5/T6 加事件数组与单调/速度门 |
| `libraries/AC_ShowManager/ShowPlayer.{h,cpp}` | 位置线性插值 + 派生段速度（同一条 t 括号） | **T1 机械迁移**（去 vel/yaw 输出，位置语义照搬）；T3 加派生速度出参 |
| `libraries/AC_ShowManager/ShowLightPlayer.{h,cpp}` | 整体色的 **线性插值**（首帧前灭、末帧后保持） | **T1 机械迁移**（去 `index`）；T4 改线性插值 |
| `libraries/AC_ShowManager/AC_ShowManager.{h,cpp}` | 参数、载入编排、失败上报、元数据（`max_dev_um`/`flags`） | **T1 机械迁移**（`PositionFrame` 签名 + `failure_string` 补 v3 失败原因）；T6/T7 追加参数、版本提示、WARNING、日志 |
| `ArduCopter/mode_show.cpp` | 位置+派生 FF 同变换、`use_yaw=false`、事件分发、灯光输出 | **T1b 机械适配 v3 类型（FF 暂置 0）**；T3b 接回派生 FF；T8 事件分发；T7 日志 |
| `ArduCopter/mode.h` | `ModeShow` 成员（`_event_pending` 等） | 改 |
| `ArduCopter/Log.cpp` | `SHOW` 日志消息 + `Log_Write_Show` 签名（`max_dev_um`/`flags`） | 改 |
| `ArduCopter/Copter.h` | `Log_Write_Show` 声明 | 改 |
| `libraries/AC_ShowManager/tests/test_show_parser.cpp` | **当前构造 v2 字节** → 重写为 v3 夹具 | 重写 |
| `libraries/AC_ShowManager/tests/test_show_stream_reader.cpp` | **当前构造 v2 字节** → 重写为 v3 夹具 + 新校验用例 | **T1 机械迁移到 v3 字节**；T2 重写为 v3 夹具 + 新校验用例 |
| `libraries/AC_ShowManager/tests/test_show_player.cpp` | 断言的 `Keyframe` 初值含 vel/yaw → 改 | **T1 机械迁移**；T3 改断言（派生速度） |
| `libraries/AC_ShowManager/tests/test_show_light_player.cpp` | **当前断言阶梯保持** + `index` 字段 → 按新语义重写 | **T1 机械迁移**（去 `index`）；T4 按新语义重写 |
| `libraries/AC_ShowManager/tests/test_show_protocol.cpp` | 与格式无关 | **不动** |
| `libraries/AC_ShowManager/tests/test_show_time.cpp` | 与格式无关 | **不动** |

**测试策略（分层，逐任务落位）**

1. **纯解析层**（`test_show_parser.cpp`，Task 1）：magic / version / `frame_count` 不变式 / CRC 区间（含"CRC 字段自身不参与"的负向用例）/ 三种帧的字节解析 / 未知类型 / 截断 / 段表跳过 + `static_assert(sizeof(Segment)==12)`。
2. **流式读取层**（`test_show_stream_reader.cpp`，Task 2、5、6）：整文件校验、跨块播放、跨块灯光与事件迁移、提前 EOF 耗尽、瞬时 IO 故障恢复、线程模式、**时间非单调**、**首位置帧 `t != 0`**、**隐含速度门**。
3. **求值层**（`test_show_player.cpp` Task 3、`test_show_light_player.cpp` Task 4）：位置插值与两端钳制、派生 FF（段内恒定、末段后 0、跨块用锚点段）、灯光线性插值 / 首帧前灭 / 末帧后保持。
4. **固件侧端到端载入**（`test_show_stream_reader.cpp` 的 `VerifyGoodFile` 与 Task 6 的速度门用例）：在测试内部用 v3 字节构造文件 → `load_and_verify` → `start` → 逐 tick `position_view`，等价于"固件加载一个 v3 文件"。
5. **不属于本计划**：SITL `test_show_*`（阶段 2 的生成器修好后才会绿）；JS 的 `node --test`（阶段 2）。

**必须跑的回归命令**（每个 C++ 任务都用这一组）：

```bash
cd /home/goalizc/ardupilot
./waf configure --board sitl          # 只需一次
./waf tests                           # 编译全部 tests/*
./waf --targets tests/test_show_parser        # 只编一个（按需）
./build/sitl/tests/test_show_parser           # 直接跑
./Tools/autotest/autotest.py build.unit_tests run.unit_tests   # CI 等价的全量单测
```

`tests/*.cpp` 由 `Tools/ardupilotwaf/ardupilotwaf.py:473 ap_find_tests()` 按文件名（去掉 `.cpp`）逐个编译成独立二进制，产物在 `build/sitl/tests/<name>`。单个二进制直接跑即可看到 `[  PASSED  ] N tests.`；`--gtest_filter=ShowFileParser.*` 用于只跑一个套件。

---

### Task 1: v3 格式契约 + 解析器 + 库内机械迁移 + 解析层 gtest

> ⚠️ 执行期修订（**D1**，用户裁决 = 方案 A「原子翻转」）：本任务原本只碰 4 个文件，但
> `./waf --targets tests/...` 链接的是**整个 `ap` 静态库**，库里另外 7 个文件仍在用 v2 类型，
> 所以只改 4 个文件会让提交后的树**完全编不过**（`./waf tests` 一个二进制都链不出来）。
> 因此本任务的范围**扩展**为：v3 契约 + 解析器（原范围）+ **把库内其余源码与三个 v2 夹具
> 机械迁移到 v3 类型**，使这个提交成为一次原子翻转、提交后 `./waf tests` 原生可编译。
> 迁移**只改类型/名字/字节布局，不改语义**；语义升级仍归 Task 2/3/3b/4/5/6/7/8。

**Files:**
- Modify: `libraries/AC_ShowManager/ShowFile.h`（整体替换）
- Modify: `libraries/AC_ShowManager/ShowFileParser.h`（整体替换）
- Modify: `libraries/AC_ShowManager/ShowFileParser.cpp`（整体替换）
- Modify（机械迁移）: `libraries/AC_ShowManager/ShowStreamReader.{h,cpp}`
- Modify（机械迁移）: `libraries/AC_ShowManager/ShowPlayer.{h,cpp}`
- Modify（机械迁移）: `libraries/AC_ShowManager/ShowLightPlayer.{h,cpp}`
- Modify（机械迁移）: `libraries/AC_ShowManager/AC_ShowManager.{h,cpp}`
- Test: `libraries/AC_ShowManager/tests/test_show_parser.cpp`（整体替换；当前该文件构造 v2 字节）
- Test（机械迁移）: `libraries/AC_ShowManager/tests/test_show_stream_reader.cpp`
- Test（机械迁移）: `libraries/AC_ShowManager/tests/test_show_player.cpp`
- Test（机械迁移）: `libraries/AC_ShowManager/tests/test_show_light_player.cpp`

**不碰**：`ArduCopter/**`（`mode_show.cpp` 也引用 `ShowFile::Keyframe`，但它属另一子系统；
由紧随其后的 **Task 1b** 用独立的 `Copter:` 提交修好）。

**Interfaces:**
- Consumes: `AP_Math/crc.h` 的 `crc_crc32`（沿用现有实现思路：本文件自带反射查表循环，与 `crc_crc32` 同算法），无 HAL。
- Produces（后续所有任务依赖这些**确切**名字）：
  - `ShowFile::FORMAT_VERSION`(=3)、`HEADER_SIZE`(=36)、`CRC_OFFSET`(=32)、`MAX_DEV_OFFSET`(=24，头内偏移，u32)、`SEGMENT_SIZE`(=12)、`SEGMENT_TABLE_OFFSET`(=40)、`SHOW_MAX_FRAME_SIZE`(=17)
  - `ShowFile::EVENT_POSITION`(=1)、`EVENT_LIGHT`(=2)、`EVENT_ACTION`(=3)
  - `ShowFile::POSITION_FRAME_SIZE`(=17)、`LIGHT_FRAME_SIZE`(=8)、`EVENT_FRAME_SIZE`(=13)
  - `ShowFile::EVENT_CODE_BUILTIN_MIN`(=0x0001)、`EVENT_CODE_BUILTIN_MAX`(=0x00FF)、`EVENT_CODE_CUSTOM_MIN`(=0x0100)
  - `struct ShowFile::PositionFrame { uint32_t t_ms; int32_t x_mm; int32_t y_mm; int32_t z_mm; }`
  - `struct ShowFile::LightEvent { uint32_t t_ms; uint8_t r, g, b; bool fired; }`
  - `struct ShowFile::Event { uint32_t t_ms; uint16_t code; int16_t p1, p2, p3; bool fired; }`
  - `struct ShowFile::Segment { char name[4]; uint32_t start_ms; uint32_t end_ms; }` + `static_assert(sizeof(Segment) == 12)`
  - `ShowFileParser::Failure::{NONE,INVALID_MAGIC,UNSUPPORTED_VERSION,BAD_CRC,TRUNCATED,EXTRA_DATA,UNKNOWN_EVENT,BAD_FRAME_COUNT,BAD_TIME_ORDER,BAD_FIRST_FRAME,BAD_SPEED}`
  - `ShowFileParser::parse_header(const uint8_t *data, uint32_t len) -> bool`（只解析 magic + 36B 头 + 段表长度，不做 CRC）
  - `ShowFileParser::crc_accumulate(const uint8_t *data, uint32_t len, uint32_t file_offset, uint32_t crc) -> uint32_t`（跳过 `[0,4)` 与 `[36,40)`）
  - `ShowFileParser::parse_event(const uint8_t *&p, const uint8_t *end, uint8_t &type, uint32_t &t_ms, ShowFile::PositionFrame &pf, ShowFile::LightEvent &le, ShowFile::Event &ev) -> bool`
  - 元数据访问器：`frame_count() / position_count() / light_count() / event_count() / segment_count() / duration_ms() / drone_id() / max_dev_um() / flags()`
  - **唯一**的磁盘布局断言是 `static_assert(sizeof(ShowFile::Segment) == 12)`。
    ⚠️ 执行期修订（**D7**）：`PositionFrame`/`LightEvent`/`Event` 是**内存**结构体，尺寸分别
    16/8/16（`bool fired` 与对齐），**不能**断言等于磁盘帧长 17/8/13。本计划早期文字要求的那三条
    断言是错的，已删除；磁盘帧长由 `POSITION_FRAME_SIZE`/`LIGHT_FRAME_SIZE`/`EVENT_FRAME_SIZE`
    三个常量加解析器里逐个 `read_*` 表达，断言只保护真正的磁盘布局（`Segment`）。

- [ ] **Step 1: 先写解析层测试（v3 夹具）**

把 `libraries/AC_ShowManager/tests/test_show_parser.cpp` 整体替换为：

> ⚠️ 执行期修订（**D2/D3/D4/D6**）：下面这段夹具草稿含 4 处缺陷，已在实施时按 spec §3 修正并落库。
> **以提交后的 `libraries/AC_ShowManager/tests/test_show_parser.cpp` 为准**，草稿仅作意图参考。
> ① D2：`reserved`（绝对 33..35）落在 CRC 覆盖区间 `[4,36)` **内**，不是区间外；
> ② D3：夹具前缀必须含 4 字节 `max_dev_um` 槽（`b[28..31]`），段表起点是绝对 40 而不是 36；
> ③ D4：`Builder` 的 `flags` 形参触发 `-Werror=shadow`（与成员同名），改名 `flags_in`；
> ④ D6：CRC 算法钉死用例把 `"ABCD"` 喂在文件偏移 0，而 `crc_accumulate` 会跳过 `[0,4)`（返回 0）——
>    必须放在偏移 ≥ 4 处，期望 `0xfa53ffb9`。

```cpp
#include <AP_gtest.h>

#include <AP_HAL/AP_HAL.h>

#include <AC_ShowManager/ShowFileParser.h>

#include <vector>

const AP_HAL::HAL& hal = AP_HAL::get_HAL();

// --- v3 little-endian byte writers ---------------------------------- //
static void put_u8(std::vector<uint8_t> &b, uint8_t v)
{
    b.push_back(v);
}
static void put_u16(std::vector<uint8_t> &b, uint16_t v)
{
    b.push_back(v & 0xff);
    b.push_back((v >> 8) & 0xff);
}
static void put_u32(std::vector<uint8_t> &b, uint32_t v)
{
    for (int i = 0; i < 4; i++) {
        b.push_back((v >> (8 * i)) & 0xff);
    }
}
static void put_i16(std::vector<uint8_t> &b, int16_t v)
{
    put_u16(b, (uint16_t)v);
}
static void put_i32(std::vector<uint8_t> &b, int32_t v)
{
    put_u32(b, (uint32_t)v);
}

// v3 file builder.  The header is emitted with zero counts, the caller
// appends frames and then calls finalise(), which patches the counts and
// computes the CRC over [4,36) union [40,EOF) - exactly what the firmware
// verifies.
struct Builder {
    std::vector<uint8_t> b;
    uint8_t flags;

    explicit Builder(uint16_t drone_id, uint32_t duration_ms, uint8_t flags = 0)
    {
        this->flags = flags;
        b.insert(b.end(), {'S', 'H', 'O', 'W'});
        put_u8(b, ShowFile::FORMAT_VERSION);
        put_u8(b, flags);
        put_u16(b, drone_id);
        put_u32(b, duration_ms);
        put_u32(b, 0);              // frame_count    (patched by finalise)
        put_u32(b, 0);              // position_count (patched by finalise)
        put_u32(b, 0);              // light_count    (patched by finalise)
        put_u32(b, 0);              // event_count    (patched by finalise)
        put_u8(b, 0);               // segment_count
        b.insert(b.end(), 3, 0);    // reserved
        b.insert(b.end(), 4, 0);    // crc32 (patched by finalise)
    }

    // append one segment (12 bytes: name[4] | start_ms | end_ms)
    void segment(const char name[5], uint32_t start_ms, uint32_t end_ms)
    {
        for (int i = 0; i < 4; i++) {
            put_u8(b, (uint8_t)name[i]);
        }
        put_u32(b, start_ms);
        put_u32(b, end_ms);
        b[4 + 28] = (uint8_t)(b[4 + 28] + 1);   // segment_count (header 28)
    }

    // 17-byte position frame
    void position(uint32_t t_ms, int32_t x, int32_t y, int32_t z)
    {
        put_u8(b, ShowFile::EVENT_POSITION);
        put_u32(b, t_ms);
        put_i32(b, x);
        put_i32(b, y);
        put_i32(b, z);
    }

    // 8-byte light frame (overall colour; v3 has no per-pixel index)
    void light(uint32_t t_ms, uint8_t r, uint8_t g, uint8_t bl)
    {
        put_u8(b, ShowFile::EVENT_LIGHT);
        put_u32(b, t_ms);
        put_u8(b, r);
        put_u8(b, g);
        put_u8(b, bl);
    }

    // 13-byte event frame
    void event(uint32_t t_ms, uint16_t code, int16_t p1, int16_t p2, int16_t p3)
    {
        put_u8(b, ShowFile::EVENT_ACTION);
        put_u32(b, t_ms);
        put_u16(b, code);
        put_i16(b, p1);
        put_i16(b, p2);
        put_i16(b, p3);
    }

    // patch max_dev_um.  It is the full u32 at header offset 24, i.e.
    // absolute bytes 28..31 (b[28..31]) - the four bytes right after
    // event_count and right before segment_count.
    void set_max_dev_um(uint32_t um)
    {
        for (int i = 0; i < 4; i++) {
            b[28 + i] = (um >> (8 * i)) & 0xff;
        }
    }

    void finalise(uint32_t n_pos, uint32_t n_light, uint32_t n_event)
    {
        const uint32_t n_frames = n_pos + n_light + n_event;
        for (int i = 0; i < 4; i++) {
            b[4 + 8 + i]  = (n_frames >> (8 * i)) & 0xff;   // frame_count
            b[4 + 12 + i] = (n_pos >> (8 * i)) & 0xff;      // position_count
            b[4 + 16 + i] = (n_light >> (8 * i)) & 0xff;    // light_count
            b[4 + 20 + i] = (n_event >> (8 * i)) & 0xff;    // event_count
        }
        const uint32_t crc = ShowFileParser::crc_accumulate(b.data(), b.size(), 0, 0);
        for (int i = 0; i < 4; i++) {
            b[4 + ShowFile::CRC_OFFSET + i] = (crc >> (8 * i)) & 0xff;
        }
    }
};

// 3 position + 2 light + 1 event, one 12-byte segment, 2000 ms show.
static std::vector<uint8_t> simple_file()
{
    Builder f(7, 2000, 0x01);
    f.segment("intro", 0, 1000);
    f.position(0, 0, 0, 5000);
    f.light(0, 255, 0, 0);
    f.position(1000, 1000, 2000, 5000);
    f.light(1000, 0, 255, 0);
    f.position(2000, 2000, 4000, 5000);
    f.event(1500, 0x0001, 7, -3, 0);
    f.set_max_dev_um(9876);
    f.finalise(3, 2, 1);
    return f.b;
}

TEST(ShowFileParser, HeaderFields)
{
    std::vector<uint8_t> b = simple_file();
    ShowFileParser p;
    ASSERT_TRUE(p.parse_header(b.data(), b.size()));
    EXPECT_TRUE(p.loaded());
    EXPECT_EQ(p.drone_id(), 7);
    EXPECT_EQ(p.duration_ms(), 2000U);
    EXPECT_EQ(p.frame_count(), 6U);
    EXPECT_EQ(p.position_count(), 3U);
    EXPECT_EQ(p.light_count(), 2U);
    EXPECT_EQ(p.event_count(), 1U);
    EXPECT_EQ(p.segment_count(), 1U);
    EXPECT_EQ(p.max_dev_um(), 9876U);
    EXPECT_EQ(p.flags(), 0x01);
    EXPECT_EQ(p.failure(), ShowFileParser::Failure::NONE);
}

TEST(ShowFileParser, HeaderIs36BytesAndSegmentTableStartsAt40)
{
    EXPECT_EQ(ShowFile::HEADER_SIZE, 36);
    EXPECT_EQ(ShowFile::CRC_OFFSET, 32);
    EXPECT_EQ(ShowFile::MAX_DEV_OFFSET, 24);
    EXPECT_EQ(ShowFile::SEGMENT_SIZE, 12);
    EXPECT_EQ(ShowFile::SEGMENT_TABLE_OFFSET, 40);
    // the disk layout is fixed at 12 bytes; the non-NUL-terminated name is
    // deliberate (do not "fix" it to name[5])
    EXPECT_EQ(sizeof(ShowFile::Segment), 12U);
}

TEST(ShowFileParser, RejectsBadMagic)
{
    std::vector<uint8_t> b = simple_file();
    b[0] = 'X';
    ShowFileParser p;
    EXPECT_FALSE(p.parse_header(b.data(), b.size()));
    EXPECT_EQ(p.failure(), ShowFileParser::Failure::INVALID_MAGIC);
}

TEST(ShowFileParser, RejectsV2Version)
{
    std::vector<uint8_t> b = simple_file();
    b[4] = 2;
    ShowFileParser p;
    EXPECT_FALSE(p.parse_header(b.data(), b.size()));
    EXPECT_EQ(p.failure(), ShowFileParser::Failure::UNSUPPORTED_VERSION);
}

TEST(ShowFileParser, RejectsTruncatedHeader)
{
    std::vector<uint8_t> b = simple_file();
    b.resize(4 + 8);    // header cut short
    ShowFileParser p;
    EXPECT_FALSE(p.parse_header(b.data(), b.size()));
    EXPECT_EQ(p.failure(), ShowFileParser::Failure::TRUNCATED);
}

TEST(ShowFileParser, RejectsBadFrameCount)
{
    std::vector<uint8_t> b = simple_file();
    b[4 + 8] = 99;      // frame_count = 99 while pos+light+event = 6
    ShowFileParser p;
    EXPECT_FALSE(p.parse_header(b.data(), b.size()));
    EXPECT_EQ(p.failure(), ShowFileParser::Failure::BAD_FRAME_COUNT);
}

TEST(ShowFileParser, ParsesAllThreeFrameTypes)
{
    std::vector<uint8_t> b = simple_file();
    ShowFileParser p;
    ASSERT_TRUE(p.parse_header(b.data(), b.size()));
    const uint8_t *pos = b.data() + ShowFile::SEGMENT_TABLE_OFFSET
                         + (uint32_t)p.segment_count() * ShowFile::SEGMENT_SIZE;
    const uint8_t *end = b.data() + b.size();
    uint8_t type;
    uint32_t t_ms;
    ShowFile::PositionFrame pf;
    ShowFile::LightEvent le;
    ShowFile::Event ev;

    ASSERT_TRUE(p.parse_event(pos, end, type, t_ms, pf, le, ev));
    EXPECT_EQ(type, ShowFile::EVENT_POSITION);
    EXPECT_EQ(t_ms, 0U);
    EXPECT_EQ(pf.x_mm, 0);
    EXPECT_EQ(pf.z_mm, 5000);

    ASSERT_TRUE(p.parse_event(pos, end, type, t_ms, pf, le, ev));
    EXPECT_EQ(type, ShowFile::EVENT_LIGHT);
    EXPECT_EQ(le.r, 255);

    ASSERT_TRUE(p.parse_event(pos, end, type, t_ms, pf, le, ev));
    EXPECT_EQ(type, ShowFile::EVENT_POSITION);
    EXPECT_EQ(t_ms, 1000U);
    EXPECT_EQ(pf.y_mm, 2000);

    ASSERT_TRUE(p.parse_event(pos, end, type, t_ms, pf, le, ev));
    EXPECT_EQ(type, ShowFile::EVENT_LIGHT);
    EXPECT_EQ(le.g, 255);

    ASSERT_TRUE(p.parse_event(pos, end, type, t_ms, pf, le, ev));
    EXPECT_EQ(type, ShowFile::EVENT_POSITION);
    EXPECT_EQ(t_ms, 2000U);

    ASSERT_TRUE(p.parse_event(pos, end, type, t_ms, pf, le, ev));
    EXPECT_EQ(type, ShowFile::EVENT_ACTION);
    EXPECT_EQ(t_ms, 1500U);
    EXPECT_EQ(ev.code, 0x0001);
    EXPECT_EQ(ev.p1, 7);
    EXPECT_EQ(ev.p2, -3);
    EXPECT_EQ(ev.p3, 0);

    // the whole stream is consumed exactly
    EXPECT_EQ(pos, end);
}

TEST(ShowFileParser, RejectsUnknownEventType)
{
    Builder f(7, 1000);
    f.position(0, 0, 0, 5000);
    put_u8(f.b, 99);            // unknown event type
    put_u32(f.b, 100);
    f.finalise(1, 0, 0);
    ShowFileParser p;
    ASSERT_TRUE(p.parse_header(f.b.data(), f.b.size()));
    const uint8_t *pos = f.b.data() + ShowFile::SEGMENT_TABLE_OFFSET;
    const uint8_t *end = f.b.data() + f.b.size();
    uint8_t type;
    uint32_t t_ms;
    ShowFile::PositionFrame pf;
    ShowFile::LightEvent le;
    ShowFile::Event ev;
    ASSERT_TRUE(p.parse_event(pos, end, type, t_ms, pf, le, ev));
    EXPECT_FALSE(p.parse_event(pos, end, type, t_ms, pf, le, ev));
    // a rejected frame must not consume bytes: the caller relies on this
    // to tell "partial frame" from "corrupt frame"
    EXPECT_EQ(pos, f.b.data() + ShowFile::SEGMENT_TABLE_OFFSET + ShowFile::POSITION_FRAME_SIZE);
}

TEST(ShowFileParser, RejectsEventCodeZero)
{
    Builder f(7, 1000);
    f.position(0, 0, 0, 5000);
    f.event(100, 0x0000, 0, 0, 0);
    f.finalise(1, 0, 1);
    ShowFileParser p;
    ASSERT_TRUE(p.parse_header(f.b.data(), f.b.size()));
    const uint8_t *pos = f.b.data() + ShowFile::SEGMENT_TABLE_OFFSET;
    const uint8_t *end = f.b.data() + f.b.size();
    uint8_t type;
    uint32_t t_ms;
    ShowFile::PositionFrame pf;
    ShowFile::LightEvent le;
    ShowFile::Event ev;
    ASSERT_TRUE(p.parse_event(pos, end, type, t_ms, pf, le, ev));
    // 0x0000 is not a legal event code (spec 6.5)
    EXPECT_FALSE(p.parse_event(pos, end, type, t_ms, pf, le, ev));
}

TEST(ShowFileParser, AcceptsCustomEventCodes)
{
    Builder f(7, 1000);
    f.position(0, 0, 0, 5000);
    f.event(100, 0x0100, 1, 2, 3);
    f.event(200, 0xffff, -1, -2, -3);
    f.finalise(1, 0, 2);
    ShowFileParser p;
    ASSERT_TRUE(p.parse_header(f.b.data(), f.b.size()));
    const uint8_t *pos = f.b.data() + ShowFile::SEGMENT_TABLE_OFFSET;
    const uint8_t *end = f.b.data() + f.b.size();
    uint8_t type;
    uint32_t t_ms;
    ShowFile::PositionFrame pf;
    ShowFile::LightEvent le;
    ShowFile::Event ev;
    ASSERT_TRUE(p.parse_event(pos, end, type, t_ms, pf, le, ev));
    ASSERT_TRUE(p.parse_event(pos, end, type, t_ms, pf, le, ev));
    EXPECT_EQ(ev.code, 0x0100);
    ASSERT_TRUE(p.parse_event(pos, end, type, t_ms, pf, le, ev));
    EXPECT_EQ(ev.code, 0xffff);
    EXPECT_EQ(ev.p3, -3);
}

TEST(ShowFileParser, CrcSkipsMagicAndStoredCrcField)
{
    std::vector<uint8_t> b = simple_file();
    const uint32_t crc = ShowFileParser::crc_accumulate(b.data(), b.size(), 0, 0);
    uint32_t stored = 0;
    for (int i = 0; i < 4; i++) {
        stored |= (uint32_t)b[4 + ShowFile::CRC_OFFSET + i] << (8 * i);
    }
    EXPECT_EQ(crc, stored);

    // chunked accumulation (the streaming verifier feeds arbitrary read
    // blocks) must equal the single pass
    uint32_t c2 = ShowFileParser::crc_accumulate(b.data(), 10, 0, 0);
    c2 = ShowFileParser::crc_accumulate(b.data() + 10, b.size() - 10, 10, c2);
    EXPECT_EQ(c2, stored);
}

TEST(ShowFileParser, CrcIgnoresStoredCrcValue)
{
    std::vector<uint8_t> b = simple_file();
    const uint32_t crc = ShowFileParser::crc_accumulate(b.data(), b.size(), 0, 0);
    // corrupt the stored CRC field itself: the computed CRC must not move
    b[4 + ShowFile::CRC_OFFSET] ^= 0xff;
    EXPECT_EQ(ShowFileParser::crc_accumulate(b.data(), b.size(), 0, 0), crc);
}

TEST(ShowFileParser, CrcSpanIs36To40Not32To36)
{
    // spec 3: the CRC covers [4,36) union [40,EOF).  Byte 40.. is the first
    // byte AFTER the stored crc32 (the start of the segment table / event
    // stream) and MUST be covered; byte 28..31 is max_dev_um and must also
    // be covered.  A v2-style span (skip [32,36)) would leak.
    std::vector<uint8_t> b = simple_file();
    const uint32_t crc = ShowFileParser::crc_accumulate(b.data(), b.size(), 0, 0);
    b[ShowFile::SEGMENT_TABLE_OFFSET] ^= 0x01;      // byte 40: covered
    EXPECT_NE(ShowFileParser::crc_accumulate(b.data(), b.size(), 0, 0), crc);
    b[ShowFile::SEGMENT_TABLE_OFFSET] ^= 0x01;
    b[28] ^= 0x01;                                   // max_dev_um: covered
    EXPECT_NE(ShowFileParser::crc_accumulate(b.data(), b.size(), 0, 0), crc);
    b[28] ^= 0x01;
    b[4] ^= 0x01;                                    // version byte: covered
    EXPECT_NE(ShowFileParser::crc_accumulate(b.data(), b.size(), 0, 0), crc);
    b[4] ^= 0x01;
    b[3] ^= 0x01;                                    // magic: NOT covered
    EXPECT_EQ(ShowFileParser::crc_accumulate(b.data(), b.size(), 0, 0), crc);
    // the three reserved bytes (absolute 33..35) are not covered either
    b[33] ^= 0x01;
    EXPECT_EQ(ShowFileParser::crc_accumulate(b.data(), b.size(), 0, 0), crc);
    b[33] ^= 0x01;
}

TEST(ShowFileParser, CrcAlgorithmIsReflected0xEDB88320)
{
    // pin the algorithm independently of the file builder: CRC of "ABCD"
    // with init 0, no final xor, poly 0xEDB88320 is 0xfa53ffb9
    const uint8_t d[4] = {'A', 'B', 'C', 'D'};
    EXPECT_EQ(ShowFileParser::crc_accumulate(d, sizeof(d), 0, 0), 0xfa53ffb9U);
}

TEST(ShowFileParser, FrameLengthConstants)
{
    EXPECT_EQ(ShowFile::POSITION_FRAME_SIZE, 17);
    EXPECT_EQ(ShowFile::LIGHT_FRAME_SIZE, 8);
    EXPECT_EQ(ShowFile::EVENT_FRAME_SIZE, 13);
    EXPECT_EQ(ShowFile::SHOW_MAX_FRAME_SIZE, 17);
    EXPECT_EQ(ShowFile::EVENT_CODE_BUILTIN_MIN, 1);
    EXPECT_EQ(ShowFile::EVENT_CODE_BUILTIN_MAX, 0xFF);
    EXPECT_EQ(ShowFile::EVENT_CODE_CUSTOM_MIN, 0x100);
    // the parser must be able to parse the largest frame in one go
    EXPECT_GE(ShowFile::SHOW_MAX_FRAME_SIZE, ShowFile::POSITION_FRAME_SIZE);
    EXPECT_GE(ShowFile::SHOW_MAX_FRAME_SIZE, ShowFile::LIGHT_FRAME_SIZE);
    EXPECT_GE(ShowFile::SHOW_MAX_FRAME_SIZE, ShowFile::EVENT_FRAME_SIZE);
}

AP_GTEST_PANIC()
AP_GTEST_MAIN()
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd /home/goalizc/ardupilot && ./waf configure --board sitl && ./waf --targets tests/test_show_parser`
Expected: **编译失败**（这就是本任务的"红"）——错误形如 `error: 'PositionFrame' is not a member of 'ShowFile'`、`error: 'frame_count' was not declared in this scope`、`error: too many arguments to function 'bool ShowFileParser::parse_event(...)'`。当前 `ShowFile.h` 只有 `FORMAT_VERSION = 2`、`HEADER_SIZE = 28`（v2），`Keyframe` 里还有 `vel_*`/`yaw_cd`。

- [ ] **Step 3: 重写 ShowFile.h（v3 契约，注释与代码一致）**

把 `libraries/AC_ShowManager/ShowFile.h` 整体替换为：

```cpp
#pragma once

#include <stdint.h>

/*
  Drone show choreography file format v3 - time-ordered event stream.

  File layout (little-endian, fixed-size integers, no padding):
    magic:        "SHOW" (4 bytes, NOT covered by the CRC)
    header:       32 bytes (version, flags, drone_id, duration_ms,
                   frame_count, position_count, light_count, event_count,
                   segment_count, reserved[3], max_dev_um, crc32)
    segments:     segment_count x 12 bytes (name[4] | start_ms | end_ms)
    event stream: frame_count frames ordered by t_ms

  The header field offsets are listed in ShowFileParser::parse_header; the
  segment table starts at absolute byte 4 + HEADER_SIZE = 40.

  Each frame:
    type(1B) t_ms(4B) <payload>
      type 1 = POSITION (17 bytes): x/y/z int32 mm
      type 2 = LIGHT    ( 8 bytes): r/g/b uint8
      type 3 = EVENT_ACTION (13 bytes): code uint16, p1/p2/p3 int16
    Unknown types are rejected at parse time; SHOW_MAX_FRAME_SIZE must be
    raised in the same commit as any new, larger frame type, because the
    streaming reader uses it to tell a partial frame from a corrupt one.

  The crc32 field holds the CRC of bytes [4,36) concatenated with
  bytes [40, end of file) - i.e. everything except the 4 magic bytes and
  the 4 stored-crc bytes themselves.  This is deliberately NOT the CRC of
  the whole file (see spec 3): it can therefore NOT be compared directly
  against MAVLink FTP CalcFileCRC32, which covers the whole file.

  Coordinates are in the show frame: x = east, y = north, z = up,
  millimetres.  The show frame is rotated onto the field by
  AC_ShowManager::show_xy_to_north_east(); POSITION and the derived
  velocity feedforward both go through that one transform.

  The stream is played sequentially from storage with a sliding window
  (see ShowStreamReader); no frame count limit is imposed beyond the
  uint32 header fields and what fits on the storage medium.  Load-time
  structural checks (strictly increasing t_ms, first position frame at
  t == 0, implied speed) live in ShowStreamReader; the rest of the
  semantic validation (tolerance, last sample >= duration_ms, feasibility)
  is the responsibility of the show authoring tool.
*/

namespace ShowFile {

    static const uint8_t MAGIC[4] = { 'S', 'H', 'O', 'W' };
    static const uint8_t FORMAT_VERSION = 3;

    // frame types
    static const uint8_t EVENT_POSITION = 1;
    static const uint8_t EVENT_LIGHT = 2;
    static const uint8_t EVENT_ACTION = 3;

    // on-disk frame sizes (bytes, type + t_ms + payload)
    static const uint8_t POSITION_FRAME_SIZE = 17;
    static const uint8_t LIGHT_FRAME_SIZE = 8;
    static const uint8_t EVENT_FRAME_SIZE = 13;

    // the largest frame on disk.  The streaming reader treats "at least
    // this many buffered bytes that will not parse" as corruption, so a
    // new frame type larger than this must bump the constant.
    static const uint8_t SHOW_MAX_FRAME_SIZE = 17;

    // header field offsets (bytes after the magic).  max_dev_um gets a full
    // u32 rather than being packed into the three reserved bytes: a 24-bit
    // field would have to be hand-assembled in C++, JS and Python, which is
    // exactly the cross-language drift this format exists to avoid.  The
    // cost is 4 bytes per file (negligible in a ~29 KB show).  The three
    // reserved bytes stay reserved for future use.
    static const uint8_t HEADER_SIZE = 36;
    static const uint8_t MAX_DEV_OFFSET = 24;   // offset of max_dev_um (u32)
    static const uint8_t CRC_OFFSET = 32;       // offset of the stored crc32
    static const uint8_t FLAGS_OFFSET = 1;
    static const uint8_t SEGMENT_SIZE = 12;
    static const uint8_t SEGMENT_TABLE_OFFSET = 4 + HEADER_SIZE;    // 40

    // flags bits (header byte 5; only bit0 is defined in v3)
    static const uint8_t FLAG_POSITION_VERIFIED = 0x01;

    // event code allocation (spec 6.5): 0x0000 is invalid, 0x0001-0x00FF
    // is reserved for firmware built-ins, 0x0100-0xFFFF for tools/site
    static const uint16_t EVENT_CODE_BUILTIN_MIN = 0x0001;
    static const uint16_t EVENT_CODE_BUILTIN_MAX = 0x00FF;
    static const uint16_t EVENT_CODE_CUSTOM_MIN = 0x0100;

    // per-field range limits (enforced by the authoring tool)
    static const int32_t POS_LIMIT_MM = 10000000;   // 10 km

    // a single trajectory sample (POSITION frame payload).  v3 has no
    // velocity and no yaw: the feedforward velocity is derived on board
    // from the segment between two samples (ShowPlayer).
    struct PositionFrame {
        uint32_t t_ms;          // time since show start
        int32_t x_mm;           // show coords: x = east, millimetres
        int32_t y_mm;           // show coords: y = north, millimetres
        int32_t z_mm;           // show coords: z = up, millimetres
    };

    // a single light frame (LIGHT payload): one overall colour sample.
    // The colour is linearly interpolated between frames.
    struct LightEvent {
        uint32_t t_ms;
        uint8_t r;
        uint8_t g;
        uint8_t b;
        // reader state: this frame has already been delivered to the light
        // player.  Not part of the file - the parser does not touch it.
        bool fired;
    };

    // a single typed one-shot action (EVENT_ACTION payload)
    struct Event {
        uint32_t t_ms;
        uint16_t code;          // 0x0000 invalid; see the code ranges above
        int16_t p1;
        int16_t p2;
        int16_t p3;
        // reader state: this event has already been delivered once.  The
        // flag travels with the frame when it is carried across a window
        // switch, which is what makes "fire once" survive a window switch.
        bool fired;
    };

    // a show segment (12 bytes on disk) - display metadata only, the
    // firmware skips it.  The name is NOT NUL terminated; do not add a
    // fifth byte, that would desynchronise the on-disk layout.
    struct Segment {
        char name[4];
        uint32_t start_ms;
        uint32_t end_ms;
    };
    static_assert(sizeof(Segment) == 12, "Segment must match the 12-byte disk layout");
}
```

- [ ] **Step 4: 重写 ShowFileParser.h**

把 `libraries/AC_ShowManager/ShowFileParser.h` 整体替换为：

```cpp
#pragma once

#include <stdint.h>
#include "ShowFile.h"

/*
  Parser for the drone show v3 event-stream file format.  Pure logic
  with no HAL dependencies so it can be unit-tested with gtest.

  The v3 file is streamed from storage (see ShowStreamReader); this
  parser only:
    - parses the fixed 36-byte header and the segment table (metadata),
    - walks the event stream one frame at a time (parse_event),
    - accumulates the file CRC over streaming blocks (crc_accumulate).
  It does NOT hold the frames in memory.
*/
class ShowFileParser {
public:

    // failure reasons reported by the parser / streaming verifier
    enum class Failure : uint8_t {
        NONE = 0,
        INVALID_MAGIC,
        UNSUPPORTED_VERSION,
        BAD_CRC,
        TRUNCATED,
        EXTRA_DATA,
        UNKNOWN_EVENT,
        BAD_FRAME_COUNT,
        // structural checks done incrementally while streaming
        BAD_TIME_ORDER,     // t_ms not strictly increasing
        BAD_FIRST_FRAME,    // first position frame is not at t == 0
        BAD_SPEED,          // implied speed between samples > SHOW_MAX_SPEED
    };

    // parse magic + the 36-byte header + the segment table length from the
    // start of the file.  data must hold at least the header; the segment
    // table contents are skipped by the reader (only their count is kept).
    // Length checks beyond the header and the CRC are handled by the
    // streaming verifier.  returns true on success.
    bool parse_header(const uint8_t *data, uint32_t len);

    // reset all state so a new parse can be attempted
    void reset();

    bool loaded() const { return _loaded; }
    Failure failure() const { return _failure; }

    uint16_t drone_id() const { return _drone_id; }
    uint32_t duration_ms() const { return _duration_ms; }
    uint32_t frame_count() const { return _frame_count; }
    uint32_t position_count() const { return _position_count; }
    uint32_t light_count() const { return _light_count; }
    uint32_t event_count() const { return _event_count; }
    uint8_t segment_count() const { return _segment_count; }
    uint32_t max_dev_um() const { return _max_dev_um; }
    uint8_t flags() const { return _flags; }

    // crc32 (init 0, no final xor, poly 0xEDB88320) over one block of
    // the file at the given absolute file offset.  The magic bytes
    // [0,4) and the stored-crc field [36,40) are skipped so the caller
    // can feed arbitrary read blocks in order.
    static uint32_t crc_accumulate(const uint8_t *data, uint32_t len,
                                   uint32_t file_offset, uint32_t crc);

    // parse one frame from the stream, advancing p past the whole frame.
    // On success sets type and t_ms and fills the payload struct matching
    // the frame type.  Returns false - WITHOUT advancing p and WITHOUT
    // consuming any byte - when the frame is incomplete (short of
    // SHOW_MAX_FRAME_SIZE bytes remain), when the type is unknown or when
    // an EVENT_ACTION carries the illegal code 0x0000.  That contract is what
    // lets ShowStreamReader distinguish a partial frame (retry after the
    // next read) from a corrupt one.
    bool parse_event(const uint8_t *&p, const uint8_t *end,
                     uint8_t &type, uint32_t &t_ms,
                     ShowFile::PositionFrame &pf,
                     ShowFile::LightEvent &le,
                     ShowFile::Event &ev) const;

private:

    // bounds-checked little-endian readers; return false on overrun
    bool read_u8(const uint8_t *&p, const uint8_t *end, uint8_t &v) const;
    bool read_u16(const uint8_t *&p, const uint8_t *end, uint16_t &v) const;
    bool read_u32(const uint8_t *&p, const uint8_t *end, uint32_t &v) const;
    bool read_i16(const uint8_t *&p, const uint8_t *end, int16_t &v) const;
    bool read_i32(const uint8_t *&p, const uint8_t *end, int32_t &v) const;

    uint16_t _drone_id;
    uint32_t _duration_ms;
    uint32_t _frame_count;
    uint32_t _position_count;
    uint32_t _light_count;
    uint32_t _event_count;
    uint8_t _segment_count;
    uint32_t _max_dev_um;
    uint8_t _flags;
    bool _loaded;
    Failure _failure;
};
```

- [ ] **Step 5: 重写 ShowFileParser.cpp**

把 `libraries/AC_ShowManager/ShowFileParser.cpp` 整体替换为：

```cpp
#include "ShowFileParser.h"

#include <AP_Math/crc.h>

bool ShowFileParser::read_u8(const uint8_t *&p, const uint8_t *end, uint8_t &v) const
{
    if (p >= end) {
        return false;
    }
    v = *p++;
    return true;
}

bool ShowFileParser::read_u16(const uint8_t *&p, const uint8_t *end, uint16_t &v) const
{
    if (end - p < 2) {
        return false;
    }
    v = (uint16_t)p[0] | ((uint16_t)p[1] << 8);
    p += 2;
    return true;
}

bool ShowFileParser::read_u32(const uint8_t *&p, const uint8_t *end, uint32_t &v) const
{
    if (end - p < 4) {
        return false;
    }
    v = (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
    p += 4;
    return true;
}

bool ShowFileParser::read_i16(const uint8_t *&p, const uint8_t *end, int16_t &v) const
{
    uint16_t tmp;
    if (!read_u16(p, end, tmp)) {
        return false;
    }
    v = (int16_t)tmp;
    return true;
}

bool ShowFileParser::read_i32(const uint8_t *&p, const uint8_t *end, int32_t &v) const
{
    uint32_t tmp;
    if (!read_u32(p, end, tmp)) {
        return false;
    }
    v = (int32_t)tmp;
    return true;
}

// reset all state so a new parse can be attempted
void ShowFileParser::reset()
{
    _loaded = false;
    _failure = Failure::NONE;
    _drone_id = 0;
    _duration_ms = 0;
    _frame_count = 0;
    _position_count = 0;
    _light_count = 0;
    _event_count = 0;
    _segment_count = 0;
    _max_dev_um = 0;
    _flags = 0;
}

// parse_header - magic, the 36-byte v3 header and the segment table count;
// metadata only (the segment bytes themselves are skipped by the caller)
bool ShowFileParser::parse_header(const uint8_t *data, uint32_t len)
{
    reset();

    const uint8_t *p = data;
    const uint8_t *end = data + len;

    // magic (not covered by the CRC)
    if (len < 4 || p[0] != ShowFile::MAGIC[0] || p[1] != ShowFile::MAGIC[1] ||
        p[2] != ShowFile::MAGIC[2] || p[3] != ShowFile::MAGIC[3]) {
        _failure = Failure::INVALID_MAGIC;
        return false;
    }
    p += 4;
    if (len < 4 + ShowFile::HEADER_SIZE) {
        _failure = Failure::TRUNCATED;
        return false;
    }

    uint8_t version;
    // absolute 4..28 (header 0..23): version, flags, drone_id, duration_ms,
    // frame_count, position_count, light_count, event_count
    if (!read_u8(p, end, version) || !read_u8(p, end, _flags) ||
        !read_u16(p, end, _drone_id) || !read_u32(p, end, _duration_ms) ||
        !read_u32(p, end, _frame_count) || !read_u32(p, end, _position_count) ||
        !read_u32(p, end, _light_count) || !read_u32(p, end, _event_count)) {
        _failure = Failure::TRUNCATED;
        return false;
    }
    // absolute 28..31 (header 24..27): max_dev_um, a full u32
    if (!read_u32(p, end, _max_dev_um)) {
        _failure = Failure::TRUNCATED;
        return false;
    }
    // absolute 32 (header 28): segment_count
    if (!read_u8(p, end, _segment_count)) {
        _failure = Failure::TRUNCATED;
        return false;
    }
    // absolute 33..35 (header 29..31): three reserved bytes, written as 0 and
    // not interpreted.  They are also outside the CRC span [4,36).
    if (end - p < 3) {
        _failure = Failure::TRUNCATED;
        return false;
    }
    p += 3;
    // absolute 36..39 (header 32..35): the stored crc32.  It is verified by
    // ShowStreamReader against the whole-file CRC pass; not interpreted here.
    if (end - p < 4) {
        _failure = Failure::TRUNCATED;
        return false;
    }
    p += 4;

    if (version != ShowFile::FORMAT_VERSION) {
        _failure = Failure::UNSUPPORTED_VERSION;
        return false;
    }
    if (_frame_count != (uint64_t)_position_count + _light_count + _event_count) {
        _failure = Failure::BAD_FRAME_COUNT;
        return false;
    }
    // ⚠️ 执行期修订（**D8**）：这里原有的一段"段表必须落在缓冲内"的边界检查
    //     if (len < SEGMENT_TABLE_OFFSET + segment_count * SEGMENT_SIZE) -> TRUNCATED
    // 是**错的**，已删除：parse_header 的唯一生产调用者只递进 40 字节（4+HEADER_SIZE，
    // 见 ShowStreamReader::load_and_verify），所以任何 segment_count >= 1 的文件都会被
    // 误判为 TRUNCATED（v2 没有这个检查，属回归）。本函数拿不到文件长度，无权做这个判断；
    // 段表截断由读取端的 skip_header() 跳过段表时读到 EOF 检出（TRUNCATED）。
    // 已在 tests/test_show_stream_reader.cpp 补 segment_count==1 的读取层用例钉住两侧。

    _loaded = true;
    return true;
}

// crc_accumulate - crc32 over one block at a known file offset, skipping
// the magic bytes [0,4) and the stored-crc field [36,40) (absolute file
// offsets).  This is the CRC span of spec 3: [4,36) union [40,EOF).
uint32_t ShowFileParser::crc_accumulate(const uint8_t *data, uint32_t len,
                                        uint32_t file_offset, uint32_t crc)
{
    for (uint32_t i = 0; i < len; i++) {
        const uint32_t off = file_offset + i;
        if (off < 4 || (off >= 4 + ShowFile::CRC_OFFSET &&
                        off < 4 + ShowFile::CRC_OFFSET + 4)) {
            continue;
        }
        crc ^= data[i];
        for (uint8_t b = 0; b < 8; b++) {
            crc = (crc >> 1) ^ (0xEDB88320 & -(crc & 1));
        }
    }
    return crc;
}

// parse_event - parse one frame and advance p past it.  See the header
// comment for the "no partial consumption" contract.
bool ShowFileParser::parse_event(const uint8_t *&p, const uint8_t *end,
                                 uint8_t &type, uint32_t &t_ms,
                                 ShowFile::PositionFrame &pf,
                                 ShowFile::LightEvent &le,
                                 ShowFile::Event &ev) const
{
    // ⚠️ 执行期修订（**D5**）：这里原有一个 `end - p < SHOW_MAX_FRAME_SIZE` 的前置闸门，
    // 它会拒绝"缓冲里正好只剩一个完整 13 字节 EVENT"的合法情形。**解析器不做这个判据**：
    // 帧是否完整由下面逐个 read_* 的 `end` 检查表达，而"缓冲里 ≥ SHOW_MAX_FRAME_SIZE 字节
    // 却解析不动 ⇒ 文件损坏"这个启发式属于**读取端**（v2 里它就在读取端，写死 25）。
    // Task 2 必须把该判据落在 ShowStreamReader 上（见 Task 2 Step 4 的 D5 条目）。
    const uint8_t *q = p;
    if (!read_u8(q, end, type) || !read_u32(q, end, t_ms)) {
        return false;
    }
    switch (type) {
    case ShowFile::EVENT_POSITION: {
        // payload: x/y/z int32 = 12 bytes (frame total 17)
        pf.t_ms = t_ms;
        if (!read_i32(q, end, pf.x_mm) || !read_i32(q, end, pf.y_mm) ||
            !read_i32(q, end, pf.z_mm)) {
            return false;
        }
        p = q;
        return true;
    }
    case ShowFile::EVENT_LIGHT: {
        // payload: r/g/b uint8 = 3 bytes (frame total 8)
        le.t_ms = t_ms;
        if (!read_u8(q, end, le.r) || !read_u8(q, end, le.g) ||
            !read_u8(q, end, le.b)) {
            return false;
        }
        le.fired = false;
        p = q;
        return true;
    }
    case ShowFile::EVENT_ACTION: {
        // payload: code u16, p1/p2/p3 i16 = 10 bytes (frame total 13)
        ev.t_ms = t_ms;
        if (!read_u16(q, end, ev.code) || ev.code == 0x0000) {
            // 0x0000 is not a legal event code (spec 6.5)
            return false;
        }
        if (!read_i16(q, end, ev.p1) || !read_i16(q, end, ev.p2) ||
            !read_i16(q, end, ev.p3)) {
            return false;
        }
        ev.fired = false;
        p = q;
        return true;
    }
    default:
        return false;
    }
}
```

- [ ] **Step 5b: 复核头部算术（已裁决，本节只是核对清单）**

`max_dev_um` 的字节位置**已经裁决完毕**（spec 修订提交 `a0950cf467`：`docs: fix the v3 header size in the show-file spec`），不是待办项、也不是"二选一"。实施时只需按下面的清单核对步骤 3/5 的代码；**不要**再改成"把 max_dev_um 塞进 3 个 reserved 字节"的 24 位打包方案。

| 项 | 值 |
|---|---|
| `HEADER_SIZE` | **36** |
| `CRC_OFFSET`（头内） | **32** |
| `SEGMENT_TABLE_OFFSET` | **40** = 4 + 36 |
| `max_dev_um` 头内偏移 / 绝对偏移 | 24 / **28..31**（完整 u32） |
| `segment_count` 头内 / 绝对 | 28 / **32** |
| `reserved` 头内 / 绝对 | 29..31 / **33..35**（写 0，**参与** CRC —— 绝对 33..35 < 36，落在 `[4,36)` 内） |
| `crc32` 头内 / 绝对 | 32..35 / **36..39** |
| CRC 覆盖区间 | **`[4,36) ∪ [40,EOF)`** |
| 段表起点（绝对） | **40** |

**为什么是 36 而不是把 `max_dev_um` 挤进 3 个 reserved 字节**（spec §3 的裁决理由，必须照抄进 `ShowFile.h` 的注释）：24 位整数在 C++/JS/Python 三端都要手工拼字节，正是本规范要消灭的"三端各写一遍"类缺陷；u32 自描述、三端读写对称，代价是每文件 4 字节（约 29 KB 的典型文件里可忽略）。reserved 3 字节留给未来。

核对要点（这三条写错**不会**编译报错，只会全盘错字节，所以必须逐条看）：

1. `parse_header` 的读取顺序是 `… event_count(u32@24) → max_dev_um(u32@28) → segment_count(u8@32) → p += 3（跳过 reserved@33..35）→ p += 4（跳过 crc32@36..39）`；**不是**"先读 segment_count，再读三个 reserved 字节"；
2. `crc_accumulate` 跳过的是绝对 `[36,40)`（判据 `off >= 4 + CRC_OFFSET && off < 4 + CRC_OFFSET + 4`，其中 `CRC_OFFSET == 32`）；**不是** `[32,36)`；
3. 测试夹具里 `Builder::segment()` 自增 `b[4 + 28]`（头内 28 = 绝对 32），`Builder::set_max_dev_um()` 写 `b[28..31]`。


- [ ] **Step 6: 库内机械迁移（D1 —— 让 `ap` 库重新可编译）**

把下列文件从 v2 名字**机械**迁到 v3（只改类型/名字/字节布局，**不改语义**；每条规则的完整文本见
`docs/superpowers/plans/` 同目录的执行期依据与 `.superpowers/sdd/stage1-task-1-migration-brief.md`）：

1. `ShowStreamReader.{h,cpp}`：`Keyframe`→`PositionFrame`；`keyframe_count()`→`position_count()`；
   `parse_event` 补第 7 个实参（局部 `ShowFile::Event ev;`，**本步直接丢弃**，事件交付是 Task 5）；
   去掉 `LightEvent::index` 引用（v3 只有整体色），保持"取上一帧/首帧前灭"步进语义；写死的帧长
   数字改为引用 `ShowFile::SHOW_MAX_FRAME_SIZE`。**不动**窗口帧数/IO 缓冲/线程/锚点迁移（Task 2 负责），
   也**不**实现 D5 的损坏判据（Task 2）。
2. `ShowPlayer.{h,cpp}`：`set_track(const ShowFile::PositionFrame *, uint16_t)`；
   `evaluate(uint32_t, ShowFile::PositionFrame &) const`；**删掉 vel/yaw 输出**，位置部分逐行照搬现有
   线性插值 + 两端钳制 + 括号搜索。**不**派生段速度（Task 3）。
3. `ShowLightPlayer.{h,cpp}`：`set_track(const ShowFile::LightEvent *, uint16_t)`；去掉 `index` 过滤，
   首帧前灭/末帧后保持的现有语义保持。**不**做线性插值（Task 4）。
4. `AC_ShowManager.{h,cpp}`：签名里 `Keyframe`→`PositionFrame`、字段 `pos_*_mm`→`*_mm`；
   `failure_string()` 的 switch 删 `BAD_EVENT_COUNT`、补 `BAD_FRAME_COUNT`/`BAD_TIME_ORDER`/
   `BAD_FIRST_FRAME`/`BAD_SPEED`。**不加**参数/日志/版本提示（Task 6/7）。
5. 三个 v2 夹具（`tests/test_show_stream_reader.cpp`、`test_show_player.cpp`、`test_show_light_player.cpp`）：
   改成 v3 字节（36B 头含 `max_dev_um`、段表绝对 40、CRC 绝对 32..35 且覆盖 `[4,36) ∪ [40,EOF)`、
   帧长 17/8/13）与 v3 类型/字段。

迁移后**允许**这三个夹具仍有失败用例，但必须：编译通过、不崩溃、每个失败都能归到 Task 2/3/3b/4/5/6/7。

- [ ] **Step 7: 原生编译 + 全套测试**

Run: `cd /home/goalizc/ardupilot && ./waf tests 2>&1 | tail -20`
Expected: **全部 `tests/*` 都能链接**（0 个编译/链接失败），**无需任何临时 shim**。
然后逐个跑并记录原始输出：

```bash
./build/sitl/tests/test_show_parser          # 必须 15/15 PASSED（步骤 1 共 15 个 TEST）
./build/sitl/tests/test_show_stream_reader
./build/sitl/tests/test_show_player
./build/sitl/tests/test_show_light_player
```

`test_show_parser` 必须全绿（这是本任务的验收锚点）。其余三个：逐条列出失败用例名 + 归属任务，
**不允许**出现无归属的失败或崩溃。`test_show_protocol`、`test_show_time` 与格式无关，必须全绿。

> 执行期说明：本任务**不再**存在"只用 `test_show_parser` 目标编一次"的中间验证点——该目标链接整个
> `ap` 库，只有 Step 6 完成后才可能链接成功。所以本任务的红→绿信号发生在 Step 7。

- [ ] **Step 8: 提交（一次原子的 `AC_ShowManager:` 翻转）**

```bash
cd /home/goalizc/ardupilot
git add libraries/AC_ShowManager/ShowFile.h \
        libraries/AC_ShowManager/ShowFileParser.h \
        libraries/AC_ShowManager/ShowFileParser.cpp \
        libraries/AC_ShowManager/ShowStreamReader.h \
        libraries/AC_ShowManager/ShowStreamReader.cpp \
        libraries/AC_ShowManager/ShowPlayer.h \
        libraries/AC_ShowManager/ShowPlayer.cpp \
        libraries/AC_ShowManager/ShowLightPlayer.h \
        libraries/AC_ShowManager/ShowLightPlayer.cpp \
        libraries/AC_ShowManager/AC_ShowManager.h \
        libraries/AC_ShowManager/AC_ShowManager.cpp \
        libraries/AC_ShowManager/tests/test_show_parser.cpp \
        libraries/AC_ShowManager/tests/test_show_stream_reader.cpp \
        libraries/AC_ShowManager/tests/test_show_player.cpp \
        libraries/AC_ShowManager/tests/test_show_light_player.cpp
git commit -m "AC_ShowManager: migrate the show library to the v3 file format"
```

**绝不 `git add -A`**（工作区有大量未跟踪 scratch）。提交后 `git status --short` 对
`libraries/`、`ArduCopter/` 必须为空。

---

### Task 1b: `mode_show.cpp` 机械适配 v3 类型（`Copter:`）

> 存在的理由：`ArduCopter/mode_show.cpp` 直接引用 `ShowFile::Keyframe` 与 `kf.vel_*`/`kf.yaw_cd`
> （`:357/:388/:391/:412/:450`），Task 1 删掉这些名字后 `./waf copter` 编不过；而仓库规则
> "一次提交只碰一个子系统"禁止把它并进 Task 1。于是 v3 翻转必然有一个**一个提交宽**的
> Copter 窗口——本任务把这个窗口缩到最小，形式与既有的 Task 3/Task 3b 配对相同。

**Files:**
- Modify: `ArduCopter/mode_show.cpp`
- Modify: `ArduCopter/mode.h`（若 `ModeShow` 成员涉及 `ShowFile::Keyframe`）

**Step 1: 机械适配（不改飞行语义）**
- `ShowFile::Keyframe` → `ShowFile::PositionFrame`；`pos_x_mm/pos_y_mm/pos_z_mm` → `x_mm/y_mm/z_mm`。
- 速度前馈暂时置零（`vel_ned` 传 0），偏航不控制（`use_yaw=false, use_yaw_rate=false`）——
  即删掉 `kf.vel_*` 与 `kf.yaw_cd` 的读取。**派生段速度的恢复是 Task 3 + Task 3b**。
- 不动 `#if MODE_SHOW_ENABLED` 守卫、不动控制频率、不动事件分发（Task 8）。

**Step 2: 编译 Copter（本任务没有 gtest，编译即验证）**
Run: `cd /home/goalizc/ardupilot && ./waf copter 2>&1 | tail -20`
Expected: 成功。另外确认 `./waf tests` 仍然通过（Task 1 的库改动没被回退）。

**Step 3: 提交**
```bash
git add ArduCopter/mode_show.cpp ArduCopter/mode.h
git commit -m "Copter: adapt show mode to the v3 position frame"
```
（只 `git add` 实际改动的文件；若 `mode.h` 未改就不要 add 它。）

---

### Task 2: reader 的 v3 尺寸核对 + 补齐两个缺失的验收用例

> ⚠️ **执行期重定范围（D10）**：本任务原本是"把读取器切到 v3 尺寸 + 整体重写 reader 测试"。
> 但 **Task 1 已按 D1 变成原子翻转**，机械迁移顺手做掉了本任务的大部分内容：`position_view`/
> `light_view` 的类型、`position_count()` 等访问器、`SHOW_MAX_FRAME_SIZE` 的引用、以及 D5 的
> 损坏判据（现在是 `ShowStreamReader.cpp:282-288`）**都已经在提交树里**；reader 夹具也已是 v3，
> 并且 T1 的修复波次又加了两个段表用例（共 10 个）。
> 所以本任务**不是**重做这些，而是：
> 1. **补齐两个计划点名、但当前确实缺失的验收用例**（见下）；
> 2. 把 `skip_header()` 里写死的段表尺寸 `* 12` 换成 `ShowFile::SEGMENT_SIZE`（D9）；
> 3. 核对（不是重写）其余 v3 尺寸对齐。
>
> **绝对不要**照抄 Step 1/3/4 里的代码块去"整体替换"任何文件：Step 1 的代码块是本计划在
> Task 1 原子翻转**之前**写的，直接套用会**删掉既有的 10 个用例**（含 T1 修复波次新增的
> `VerifyGoodFileWithSegmentTable` / `RejectsSegmentTablePastEof`，它们钉住了刚刚修掉的
> Critical）。Step 3/4 的代码块同理，多数已是现状，请逐条 diff 核对后再决定是否还有改动。

**Files:**
- Modify: `libraries/AC_ShowManager/ShowStreamReader.cpp`（`skip_header()` 的 `* 12` → `ShowFile::SEGMENT_SIZE`）
- Modify: `libraries/AC_ShowManager/ShowStreamReader.h`（仅在核对后确有必要时）
- Test: `libraries/AC_ShowManager/tests/test_show_stream_reader.cpp`（**追加**两个用例，不替换、不删除既有用例）

**Interfaces:**
- Consumes: Task 1 的 `ShowFile::PositionFrame/LightEvent/Event`、`SHOW_MAX_FRAME_SIZE`、`SEGMENT_TABLE_OFFSET`、`SEGMENT_SIZE`、`CRC_OFFSET`、`HEADER_SIZE`；`ShowFileParser::parse_event(p, end, type, t_ms, pf, le, ev)` 的"不消费即失败"契约。
- Produces（Task 5/6/8 依赖，**已在提交树中存在，核对即可**）：
  - `ShowStreamReader::position_view(const ShowFile::PositionFrame *&frames, uint16_t &count) const`
  - `ShowStreamReader::light_view(const ShowFile::LightEvent *&frames, uint16_t &count) const`（语义不变：本窗口的灯光样本，含跨块携带）
  - 访问器：`position_count()`、`event_count()`、`light_count()`、`duration_ms()`、`drone_id()`、`segment_count()`
  - ⚠️ **执行期修订（D11）**：`frame_count()`、`max_dev_um()`、`flags()` 只存在于 **`ShowFileParser`**，
    `ShowStreamReader` 上**没有**这三个转发访问器（Task 2 实施时核实）。本任务**不要**为了"凑齐清单"
    而加它们：`max_dev_um()`/`flags()` 由**消费它们的 Task 7** 加在 `ShowStreamReader` 上（T7 持有
    `_reader`）；`frame_count()` 目前**没有任何消费者**，不加。
  - `bool can_evaluate(uint32_t t_ms) const`、`bool ready_to_play() const`、`uint32_t window_end_ms() const`、`int8_t refill_block(uint8_t buf)`、`bool skip_header()` **签名全部不变**
  - **本任务不引入** `_event[]`/`_event_view`/`set_max_speed_mms()`/单调校验/`_last_pos_t_ms`（Task 5/6 做；`_last_pos_t_ms` 由**使用它的** Task 6 自己加，不在本任务里预置一个没人读的成员）
- ⚠️ **D5 现状（执行期修订）**：D5 的判据**已由 Task 1 的机械迁移落地**在 `ShowStreamReader.cpp:282-288`
  （缓冲剩余 ≥ `ShowFile::SHOW_MAX_FRAME_SIZE` 而 `parse_event` 未前进 ⇒ 返回 -2 判为损坏，用的是具名常量）。
  本任务**不要重写它**，而要**给它补上缺失的用例** `RejectsCorruptFrame`——这段代码目前没有任何测试覆盖。

- [ ] **Step 1: 追加两个用例（不要替换文件）**

在既有 `libraries/AC_ShowManager/tests/test_show_stream_reader.cpp`（已是 v3 夹具、10 个用例）上**追加**：

1. **`RejectsV2File`**（spec §4 的核心验收，计划点名却一直缺失）：构造一个 **v2** 文件字节
   （28 字节头、`FORMAT_VERSION = 2`、25 字节位置帧、9 字节灯光帧、CRC 区间 `[4,28) ∪ [32,EOF)`），
   断言 `load_and_verify()` 失败且 `failure() == ShowFileParser::Failure::UNSUPPORTED_VERSION`。
   固件只接受 `version == 3`，这条用例是这条规则的唯一证明。
2. **`RejectsCorruptFrame`**：构造一个头合法、CRC 合法，但帧流里出现一个**无法解析**的帧
   （例如未知 `type` 字节，或 `EVENT_ACTION` 的 `code == 0x0000`），且其后**仍有 ≥
   `ShowFile::SHOW_MAX_FRAME_SIZE` 字节**的数据，断言 `load_and_verify()` 失败而**不是**被当成
   "跨块的部分帧"无限等待。这条用例钉住上面 D5 提到的那段已存在却零覆盖的代码。
   先让它失败（红）再改生产代码（如果有改动），把红/绿输出都写进报告。

> 下面这段是**历史草稿**（Task 1 原子翻转之前的"整体替换"版本），**仅供意图参考，不要套用**：

把 `libraries/AC_ShowManager/tests/test_show_stream_reader.cpp` 整体替换为：

```cpp
#include <AP_gtest.h>

#include <AP_HAL/AP_HAL.h>

#include <AC_ShowManager/ShowStreamReader.h>

#include <vector>
#include <string.h>

const AP_HAL::HAL& hal = AP_HAL::get_HAL();

// ------------------------------------------------------------------ //
// v3 file construction helpers (kept self-contained: test binaries do not
// link against each other)
static void put_u8(std::vector<uint8_t> &b, uint8_t v) { b.push_back(v); }
static void put_u16(std::vector<uint8_t> &b, uint16_t v)
{
    b.push_back(v & 0xff);
    b.push_back((v >> 8) & 0xff);
}
static void put_u32(std::vector<uint8_t> &b, uint32_t v)
{
    for (int i = 0; i < 4; i++) {
        b.push_back((v >> (8 * i)) & 0xff);
    }
}
static void put_i16(std::vector<uint8_t> &b, int16_t v) { put_u16(b, (uint16_t)v); }
static void put_i32(std::vector<uint8_t> &b, int32_t v) { put_u32(b, (uint32_t)v); }

// v3 header (36 bytes, counts zeroed) with no segments
static std::vector<uint8_t> build_v3(uint32_t duration_ms)
{
    std::vector<uint8_t> b;
    b.insert(b.end(), {'S', 'H', 'O', 'W'});
    put_u8(b, ShowFile::FORMAT_VERSION);
    put_u8(b, 0x01);            // flags: bit0 = position verified
    put_u16(b, 7);              // drone_id
    put_u32(b, duration_ms);
    put_u32(b, 0);              // frame_count
    put_u32(b, 0);              // position_count
    put_u32(b, 0);              // light_count
    put_u32(b, 0);              // event_count
    put_u8(b, 0);               // segment_count
    b.insert(b.end(), 3, 0);    // max_dev_um (24-bit) - zero is fine here
    b.insert(b.end(), 4, 0);    // crc32 placeholder
    return b;
}

// 17-byte position frame
static void put_position(std::vector<uint8_t> &b, uint32_t t_ms, int32_t x)
{
    put_u8(b, ShowFile::EVENT_POSITION);
    put_u32(b, t_ms);
    put_i32(b, x);
    put_i32(b, 0);
    put_i32(b, 5000);           // z up-positive
}

// 8-byte light frame
static void put_light(std::vector<uint8_t> &b, uint32_t t_ms, uint8_t r)
{
    put_u8(b, ShowFile::EVENT_LIGHT);
    put_u32(b, t_ms);
    put_u8(b, r);
    put_u8(b, 0);
    put_u8(b, 0);
}

static void finalise(std::vector<uint8_t> &b, uint32_t n_pos, uint32_t n_light,
                     uint32_t n_event = 0)
{
    const uint32_t n_frames = n_pos + n_light + n_event;
    for (int i = 0; i < 4; i++) {
        b[4 + 8 + i]  = (n_frames >> (8 * i)) & 0xff;
        b[4 + 12 + i] = (n_pos >> (8 * i)) & 0xff;
        b[4 + 16 + i] = (n_light >> (8 * i)) & 0xff;
        b[4 + 20 + i] = (n_event >> (8 * i)) & 0xff;
    }
    const uint32_t crc = ShowFileParser::crc_accumulate(b.data(), b.size(), 0, 0);
    for (int i = 0; i < 4; i++) {
        b[4 + ShowFile::CRC_OFFSET + i] = (crc >> (8 * i)) & 0xff;
    }
}

// n position frames at 10ms spacing (x advancing 100mm each) plus one light
// frame near the end.  Positions start at t=0 as v3 requires.
static std::vector<uint8_t> make_file(uint32_t n_pos, uint32_t duration_ms)
{
    std::vector<uint8_t> b = build_v3(duration_ms);
    for (uint32_t i = 0; i < n_pos; i++) {
        put_position(b, i * 10, (int32_t)(i * 100));
    }
    put_light(b, duration_ms - 1, 255);
    finalise(b, n_pos, 1);
    return b;
}

// ------------------------------------------------------------------ //
// in-memory BlockSource with failure injection
class MemSource : public ShowStreamReader::BlockSource {
public:
    MemSource(const std::vector<uint8_t> &data) : _data(data) {}

    void fail_next_reads(uint32_t n) { _fail_remaining = n; }
    void fail_forever() { _fail_forever = true; }
    void truncate(uint32_t limit) { _limit = limit; }
    uint32_t read_calls() const { return _read_calls; }
    uint32_t pos() const { return _pos; }

    bool open() override { _pos = 0; return true; }
    int32_t read(void *buf, uint32_t len) override
    {
        _read_calls++;
        if (_fail_forever || _fail_remaining > 0) {
            if (_fail_remaining > 0) {
                _fail_remaining--;
            }
            return -1;
        }
        const uint32_t end = _limit < _data.size() ? _limit : _data.size();
        const uint32_t avail = end - _pos;
        const uint32_t n = avail < len ? avail : len;
        if (n == 0) {
            return 0;    // EOF
        }
        memcpy(buf, _data.data() + _pos, n);
        _pos += n;
        return (int32_t)n;
    }
    bool rewind() override { _pos = 0; return true; }
    void close() override {}

private:
    const std::vector<uint8_t> &_data;
    uint32_t _pos = 0;
    uint32_t _limit = 0xffffffffU;
    uint32_t _fail_remaining = 0;
    bool _fail_forever = false;
    uint32_t _read_calls = 0;
};

// ------------------------------------------------------------------ //

TEST(ShowStreamReader, VerifyGoodFile)
{
    std::vector<uint8_t> f = make_file(10, 1000);
    MemSource src(f);
    ShowStreamReader r;
    EXPECT_TRUE(r.load_and_verify(src));
    EXPECT_EQ(r.position_count(), 10U);
    EXPECT_EQ(r.light_count(), 1U);
    EXPECT_EQ(r.frame_count(), 11U);
    EXPECT_EQ(r.flags(), 0x01);
    EXPECT_TRUE(r.loaded());
    r.close();
}

TEST(ShowStreamReader, VerifyBadCrc)
{
    std::vector<uint8_t> f = make_file(10, 1000);
    f[f.size() - 8] ^= 0x55;    // corrupt a payload byte
    MemSource src(f);
    ShowStreamReader r;
    EXPECT_FALSE(r.load_and_verify(src));
    EXPECT_EQ(r.failure(), ShowFileParser::Failure::BAD_CRC);
    r.close();
}

// a v2 file must be refused with UNSUPPORTED_VERSION, not parsed as garbage
TEST(ShowStreamReader, RejectsV2File)
{
    std::vector<uint8_t> f = make_file(10, 1000);
    f[4] = 2;
    MemSource src(f);
    ShowStreamReader r;
    EXPECT_FALSE(r.load_and_verify(src));
    EXPECT_EQ(r.failure(), ShowFileParser::Failure::UNSUPPORTED_VERSION);
    r.close();
}

TEST(ShowStreamReader, PlaysAcrossBlocks)
{
    const uint32_t n = 3 * SHOW_STREAM_WINDOW_FRAMES + 10;
    const uint32_t dur = n * 10;
    std::vector<uint8_t> f = make_file(n, dur);
    MemSource src(f);
    ShowStreamReader r;
    ASSERT_TRUE(r.load_and_verify(src));
    ASSERT_TRUE(r.start());
    const ShowFile::PositionFrame *frames = nullptr;
    uint16_t count = 0;
    uint8_t last_playing = r.test_playing();
    bool saw_anchor = false;
    uint32_t t = 0;
    while (t < dur + 20) {
        r.update(t);
        ASSERT_TRUE(r.can_evaluate(t));
        ASSERT_TRUE(r.position_view(frames, count));
        ASSERT_GT(count, 0U);
        ASSERT_LE(frames[0].t_ms, t);
        if (r.test_playing() != last_playing) {
            saw_anchor = true;
            last_playing = r.test_playing();
        }
        t += 100;   // 10Hz control steps
    }
    EXPECT_TRUE(saw_anchor);
    EXPECT_TRUE(r.eof());
    r.close();
}

TEST(ShowStreamReader, CarriesLightAcrossBlocks)
{
    const uint32_t n = SHOW_STREAM_WINDOW_FRAMES + 5;
    const uint32_t dur = n * 10;
    std::vector<uint8_t> f = make_file(n, dur);   // light at dur-1 ms
    MemSource src(f);
    ShowStreamReader r;
    ASSERT_TRUE(r.load_and_verify(src));
    ASSERT_TRUE(r.start());

    const ShowFile::LightEvent *lights = nullptr;
    uint16_t count = 0;
    for (uint32_t t = 0; t <= (uint32_t)SHOW_STREAM_WINDOW_FRAMES * 10 + 100; t += 50) {
        r.update(t);
    }
    ASSERT_TRUE(r.light_view(lights, count));
    bool found = false;
    for (uint16_t i = 0; i < count; i++) {
        if (lights[i].t_ms == dur - 1) {
            found = true;
        }
    }
    EXPECT_TRUE(found);
    r.close();
}

TEST(ShowStreamReader, RecoversFromTransientReadFailure)
{
    const uint32_t n = 2 * SHOW_STREAM_WINDOW_FRAMES;
    const uint32_t dur = n * 10;
    std::vector<uint8_t> f = make_file(n, dur);
    MemSource src(f);
    ShowStreamReader r;
    ASSERT_TRUE(r.load_and_verify(src));
    ASSERT_TRUE(r.start());

    const uint32_t calls_before = src.read_calls();
    src.fail_next_reads(3);
    const ShowFile::PositionFrame *frames = nullptr;
    uint16_t count = 0;
    uint32_t t = 0;
    bool ever_exhausted = false;
    while (t < dur + 10) {
        r.update(t);
        if (!r.can_evaluate(t)) {
            ever_exhausted = true;
            break;
        }
        ASSERT_TRUE(r.position_view(frames, count));
        t += 100;
    }
    EXPECT_FALSE(ever_exhausted);
    EXPECT_GT(src.read_calls(), calls_before + 3);
    EXPECT_TRUE(r.eof());
    r.close();
}

TEST(ShowStreamReader, ExhaustsOnPersistentFailure)
{
    const uint32_t n = 2 * SHOW_STREAM_WINDOW_FRAMES;
    const uint32_t dur = n * 10;
    std::vector<uint8_t> f = make_file(n, dur);
    MemSource src(f);
    ShowStreamReader r;
    ASSERT_TRUE(r.load_and_verify(src));
    ASSERT_TRUE(r.start());
    src.fail_forever();

    const ShowFile::PositionFrame *frames = nullptr;
    uint16_t count = 0;
    bool exhausted = false;
    for (uint32_t t = 0; t < 5 * SHOW_STREAM_WINDOW_FRAMES * 10; t += 100) {
        r.update(t);
        if (!r.can_evaluate(t)) {
            exhausted = true;
            break;
        }
        ASSERT_TRUE(r.position_view(frames, count));
    }
    EXPECT_TRUE(exhausted);
    r.close();
}

// EOF that arrives before the declared position count must exhaust after the
// grace period, not clamp: the vehicle must not hover on the last frame.
TEST(ShowStreamReader, ExhaustsOnPrematureEof)
{
    const uint32_t n = 3 * SHOW_STREAM_WINDOW_FRAMES + 10;
    const uint32_t dur = n * 10;
    std::vector<uint8_t> f = make_file(n, dur);
    MemSource src(f);
    ShowStreamReader r;
    ASSERT_TRUE(r.load_and_verify(src));
    ASSERT_TRUE(r.start());
    // cut the file cleanly after 250 position frames.  v3: the prefix is
    // magic(4) + header(36) = 40 bytes and each position frame is 17 bytes.
    const uint32_t kept = 250;
    src.truncate(ShowFile::SEGMENT_TABLE_OFFSET + kept * ShowFile::POSITION_FRAME_SIZE);

    const ShowFile::PositionFrame *frames = nullptr;
    uint16_t count = 0;
    bool exhausted = false;
    for (uint32_t t = 0; t < dur + 6000; t += 100) {
        r.update(t);
        if (!r.can_evaluate(t)) {
            exhausted = true;
            break;
        }
        ASSERT_TRUE(r.position_view(frames, count));
    }
    EXPECT_TRUE(exhausted);
    r.close();
}

// a corrupt frame (here: an unknown type with a full frame of bytes
// buffered) must be rejected as UNKNOWN_EVENT, not silently skipped
TEST(ShowStreamReader, RejectsCorruptFrame)
{
    std::vector<uint8_t> f = make_file(10, 1000);
    // overwrite the first frame's type byte with an unknown value while
    // keeping the file length the same, then re-CRC so the CRC pass passes
    // and the failure must come from the frame walk
    f[ShowFile::SEGMENT_TABLE_OFFSET] = 99;
    const uint32_t crc = ShowFileParser::crc_accumulate(f.data(), f.size(), 0, 0);
    for (int i = 0; i < 4; i++) {
        f[4 + ShowFile::CRC_OFFSET + i] = (crc >> (8 * i)) & 0xff;
    }
    MemSource src(f);
    ShowStreamReader r;
    EXPECT_FALSE(r.load_and_verify(src));
    EXPECT_EQ(r.failure(), ShowFileParser::Failure::UNKNOWN_EVENT);
    r.close();
}

TEST(ShowStreamReader, ThreadedPlaysToEof)
{
    const uint32_t n = 3 * SHOW_STREAM_WINDOW_FRAMES;
    const uint32_t dur = n * 10;
    std::vector<uint8_t> f = make_file(n, dur);
    MemSource src(f);
    ShowStreamReader r;
    r.enable_io_thread(true);
    ASSERT_TRUE(r.load_and_verify(src));
    ASSERT_TRUE(r.start());

    const ShowFile::PositionFrame *frames = nullptr;
    uint16_t count = 0;
    uint32_t t = 0;
    bool saw_data = false;
    bool exhausted = false;
    while (t < dur + 50) {
        r.update(t);
        r.test_wait_idle();
        if (r.ready_to_play()) {
            saw_data = true;
        }
        if (!r.can_evaluate(t)) {
            exhausted = true;
            break;
        }
        if (r.position_view(frames, count)) {
            ASSERT_GT(count, 0U);
        }
        t += 100;
    }
    EXPECT_TRUE(saw_data);
    EXPECT_FALSE(exhausted);
    EXPECT_TRUE(r.eof());
    r.close();
}

AP_GTEST_PANIC()
AP_GTEST_MAIN()
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd /home/goalizc/ardupilot && ./waf --targets tests/test_show_stream_reader`
Expected: **编译失败**——`error: 'position_count' is not a member of 'ShowStreamReader'`、`error: cannot convert 'const ShowFile::Keyframe*' to 'const ShowFile::PositionFrame*'`、`error: 'class ShowFile::Keyframe' has no member named 'x_mm'`（旧头仍是 v2 的名字，或 Task 1 已改头则这里报 reader 的旧视图签名）。

- [ ] **Step 3: 改 ShowStreamReader.h**

`libraries/AC_ShowManager/ShowStreamReader.h`：把文件头注释里的 "v2" 改为 "v3"，并把 `43`-`188` 的公共/私有段按下表逐项替换（**未列出的声明保持原样**）：

公共段（原 `83`-`108`）：

```cpp
    // assemble the playing window (previous block's last position frame
    // as anchor, then this block's frames) into a contiguous view.
    bool position_view(const ShowFile::PositionFrame *&frames, uint16_t &count) const;
    // light frames of the playing block (best effort, no anchor)
    bool light_view(const ShowFile::LightEvent *&frames, uint16_t &count) const;
```

```cpp
    ShowFileParser::Failure failure() const { return _failure; }
    uint16_t drone_id() const { return _parser.drone_id(); }
    uint32_t duration_ms() const { return _parser.duration_ms(); }
    uint32_t frame_count() const { return _parser.frame_count(); }
    uint32_t position_count() const { return _parser.position_count(); }
    uint32_t light_count() const { return _parser.light_count(); }
    uint32_t event_count() const { return _parser.event_count(); }
    uint8_t segment_count() const { return _parser.segment_count(); }
    uint32_t max_dev_um() const { return _parser.max_dev_um(); }
    uint8_t flags() const { return _parser.flags(); }
```

私有段：`refill_block` 的注释改为

```cpp
    // parse events from the source into buffer 'buf' until it holds
    // SHOW_STREAM_WINDOW_FRAMES position frames, EOF or error.
    // returns 1 block complete, 0 EOF, -1 IO error, -2 corrupt frame.
    int8_t refill_block(uint8_t buf);
```

缓冲区字段（原 `146`-`163`）：

```cpp
    // per-buffer block data
    ShowFile::PositionFrame _block[2][SHOW_STREAM_WINDOW_FRAMES];
    uint16_t _block_count[2];
    ShowFile::LightEvent _light[2][SHOW_STREAM_WINDOW_FRAMES];
    uint16_t _light_count[2];

    // interpolation anchor: last position frame of the previous block
    // (kept across a window switch so cross-block interpolation works)
    ShowFile::PositionFrame _anchor;
    bool _have_anchor;

    // assembled contiguous views for position_view()/light_view()
    mutable ShowFile::PositionFrame _view[SHOW_STREAM_WINDOW_FRAMES + 1];
    mutable ShowFile::LightEvent _light_view[2 * SHOW_STREAM_WINDOW_FRAMES];
    // light frames from the previous window that had not fired yet when
    // the window switched (t > current show time); carried over
    ShowFile::LightEvent _pending_light[SHOW_STREAM_WINDOW_FRAMES];
    uint16_t _pending_light_count;
```

计数器（原 `174`-`175`）：

```cpp
    uint32_t _expected_pos;    // position frames declared in the header
    uint32_t _pos_filled;      // position frames parsed since start()
```

测试钩子（原 `116`-`122`）追加两行：

```cpp
```

并在私有段末尾（`185`-`188` 的 `_io` 之前）加：

```cpp
    // last position t_ms seen while streaming (0 before the first frame);
    // used by the incremental load-time checks
    uint32_t _last_pos_t_ms;    // last position t_ms seen (0 before the first)
```

- [ ] **Step 4: 改 ShowStreamReader.cpp**

> ⚠️ **D5 条目（必须做，否则 Task 1 留下的缺口无人负责）**：`refill_block` 的解析循环里，
> "缓冲剩余 ≥ `ShowFile::SHOW_MAX_FRAME_SIZE` 但 `parse_event` 返回 false 且 `p` 未前进"必须
> 判为损坏（`Failure::TRUNCATED` 语义），**不能**当成"帧跨块、等下一块"。判据只能用
> `ShowFile::SHOW_MAX_FRAME_SIZE`，不得出现写死数字。理由与 Task 1 的修订说明见本任务 Interfaces
> 的 D5 条与 Task 1 Step 5 的代码注释。
>
> ⚠️ **D9 条目**：`skip_header()` 里的段表尺寸写死 `* 12`，换成 `ShowFile::SEGMENT_SIZE`。

逐处替换（其余代码**保持不变**）：

`skip_header()`（原 `42`）：

```cpp
    uint32_t to_skip = ShowFile::SEGMENT_TABLE_OFFSET +
                       (uint32_t)segment_count() * ShowFile::SEGMENT_SIZE;
```

`load_and_verify` 的 CRC 检查段（原 `100`-`111`，只改注释与常量名，逻辑不变）：

```cpp
    if (offset < 4 + ShowFile::CRC_OFFSET + 4) {
        _failure = ShowFileParser::Failure::TRUNCATED;
        src.close();
        return false;
    }
    uint32_t stored_crc;
    memcpy(&stored_crc, hdr + 4 + ShowFile::CRC_OFFSET, 4);
    if (stored_crc != crc) {
        _failure = ShowFileParser::Failure::BAD_CRC;
        src.close();
        return false;
    }
```

`load_and_verify` 的第二遍（原 `113`-`133`）：

```cpp
    // ---- pass 2: rewind to the head and fill block 0 ----
    _expected_pos = _parser.position_count();
    if (!src.rewind()) {
        _failure = ShowFileParser::Failure::TRUNCATED;
        src.close();
        return false;
    }
    if (!skip_header()) {
        _failure = ShowFileParser::Failure::TRUNCATED;
        src.close();
        return false;
    }
    _io_len = 0;
    _io_pos = 0;
    const int8_t r = refill_block(0);
    if (r < 0 || _block_count[0] == 0) {
        // a frame could not be parsed: the file is not usable
        _failure = ShowFileParser::Failure::UNKNOWN_EVENT;
        src.close();
        return false;
    }
    _loaded = true;
    return true;
```

`start()` 的复位段（原 `146`-`156`）加两行：

```cpp
    _have_anchor = false;
    _pending_light_count = 0;
    _block_count[0] = _block_count[1] = 0;
    _light_count[0] = _light_count[1] = 0;
    _eof = false;
    _eof_premature = false;
    _pos_filled = 0;
    _refill_pending = true;
    _io_len = 0;
    _io_pos = 0;
```

`refill_block` 的内层解析循环（原 `255`-`289`）整体替换为：

```cpp
    for (;;) {
        // parse complete frames out of the buffered bytes
        bool any = true;
        while (any && _block_count[buf] < SHOW_STREAM_WINDOW_FRAMES) {
            any = false;
            const uint8_t *p = _io + _io_pos;
            const uint8_t *end = _io + _io_len;
            uint8_t type;
            uint32_t t_ms;
            ShowFile::PositionFrame pf;
            ShowFile::LightEvent le;
            ShowFile::Event ev;
            if (_parser.parse_event(p, end, type, t_ms, pf, le, ev)) {
                _io_pos = p - _io;
                any = true;
                if (type == ShowFile::EVENT_POSITION) {
                    _block[buf][_block_count[buf]] = pf;
                    _block_count[buf]++;
                    _pos_filled++;
                    _last_pos_t_ms = pf.t_ms;
                } else if (type == ShowFile::EVENT_LIGHT) {
                    if (_light_count[buf] < SHOW_STREAM_WINDOW_FRAMES) {
                        _light[buf][_light_count[buf]] = le;
                        _light_count[buf]++;
                    }
                }
                // EVENT_ACTION frames are handled from Task 5 on; until then a
                // valid event frame is parsed and dropped, which keeps the
                // stream position correct.
            } else if (_io_len - _io_pos >= ShowFile::SHOW_MAX_FRAME_SIZE) {
                // a full (largest) frame is buffered but it could not be
                // parsed: unknown event type or corrupt frame.  A shorter
                // tail is a partial frame spanning the read boundary and
                // will continue on the next read.
                return -2;
            }
        }
        if (_block_count[buf] >= SHOW_STREAM_WINDOW_FRAMES) {
            return 1;
        }
```

`refill_block` 的 EOF 分支（原 `305`-`312`）：

```cpp
        if (got == 0) {
            _eof = true;
            // an EOF before the declared position-frame count means the
            // storage ended early (corrupted/truncated mid-playback) - the
            // playback must exhaust instead of clamping on the last frame
            _eof_premature = (_pos_filled < _expected_pos);
            return _block_count[buf] > 0 ? 1 : 0;   // partial final block
        }
```

`switch_buffers_locked` 的锚点行（原 `355`）不变（类型已随字段改），灯光携带段不变。

`position_view`（原 `376`-`392`）：

```cpp
bool ShowStreamReader::position_view(const ShowFile::PositionFrame *&frames,
                                     uint16_t &count) const
{
    if (!_started || _block_count[_playing] == 0) {
        return false;
    }
    uint16_t n = 0;
    if (_have_anchor) {
        _view[n++] = _anchor;
    }
    for (uint16_t i = 0; i < _block_count[_playing]; i++) {
        _view[n++] = _block[_playing][i];
    }
    frames = _view;
    count = n;
    return true;
}
```

`window_end_ms()`（原 `456`-`462`）：

```cpp
uint32_t ShowStreamReader::window_end_ms() const
{
    if (_block_count[_playing] == 0) {
        return 0;
    }
    return _block[_playing][_block_count[_playing] - 1].t_ms;
}
```

构造函数（原 `10`-`36`）追加初始化：

```cpp
    _expected_pos = 0;
    _pos_filled = 0;
    _last_pos_t_ms = 0;
```

- [ ] **Step 5: 跑测试确认通过**

Run: `cd /home/goalizc/ardupilot && ./waf tests 2>&1 | tail -10 && ./build/sitl/tests/test_show_stream_reader`
Expected: `test_show_stream_reader` **12 tests**（既有 10 + 本任务新增的 `RejectsV2File`/`RejectsCorruptFrame`），
0 fail；其余套件不回归（`test_show_parser` 15、`test_show_player` 11、`test_show_light_player` 4）。
`./waf copter` 也必须仍然成功（本任务不该碰 `ArduCopter/**`，跑它是为了证明没碰坏）。

- [ ] **Step 6: 提交**

```bash
cd /home/goalizc/ardupilot
git add libraries/AC_ShowManager/ShowStreamReader.cpp \
        libraries/AC_ShowManager/tests/test_show_stream_reader.cpp
git commit -m "AC_ShowManager: reject non-v3 files and pin the corrupt-frame criterion"
```

（若核对后确实还改了 `ShowStreamReader.h`，把它也 `git add` 进去。**绝不 `git add -A`**。）

---

### Task 3: 位置求值去掉 vel/yaw，并派生段速度

> ⚠️ **执行期修订（D13）**：Task 1 的机械迁移**已经**把 `ShowPlayer.{h,cpp}` 改成"只输出位置"
> （现为 `evaluate(uint32_t, ShowFile::PositionFrame&)`，成员 `_keyframes`），并且 T1 的修复波次
> 还修正了这两个文件里 "keyframe" 的措辞。所以下面 Step 3/Step 4 的"整体替换"代码块**与现状高度重叠**，
> 本任务的**真实增量只有一件事：给 `evaluate` 增加派生段速度出参**（`Vector3f &vel_show`）。
> 逐条 diff 后再改，不要盲抄；替换后的注释必须保持现有 "position(s)" 词汇（不要退回 "keyframe"）。
>
> **测试文件的替换必须先清点再替换**：当前 `tests/test_show_player.cpp` 有 11 个用例
> （`ShowPlayer` 5 个 + `ShowCoordinate` 6 个），而下面 Step 1 的计划块只有 12 个，并且**没有**
> `ShowCoordinate.RotateNinetyDegrees` 与 `ShowCoordinate.YAxisPointsEast`。替换前必须逐个点名：
> 每个**消失**的用例要么被明确保留，要么在提交信息/报告里写明"它的覆盖现在由哪个新用例承担"
> （例如 `PositionAndVelocityShareOneTransform`）。**不允许**在没有说明的情况下删掉既有用例——
> 仓库规则是"不删弱既有测试，除非有清晰、有记录的理由"。`ShowPlayer` 那 5 个用例的重命名
> （Position→Frame、加 FF 用例）属于本任务的本意，可以替换。

**Files:**
- Modify: `libraries/AC_ShowManager/ShowPlayer.h`（加 `Vector3f &vel_show` 出参与其语义注释；逐条 diff，不盲抄）
- Modify: `libraries/AC_ShowManager/ShowPlayer.cpp`（同上：位置插值逐行保留，**新增**段速度推导）
- Test: `libraries/AC_ShowManager/tests/test_show_player.cpp`（**清点后**替换/改写；新增 FF 用例并保留未被取代的既有用例）

**Interfaces:**
- Consumes: Task 1 的 `ShowFile::PositionFrame`、Task 2 的 `position_view()` 输出。
- Produces（Task 8 依赖，**确切签名**）：
  - `void ShowPlayer::set_track(const ShowFile::PositionFrame *frames, uint16_t count)`
  - `bool ShowPlayer::evaluate(uint32_t t_ms, ShowFile::PositionFrame &out, Vector3f &vel_show) const`
    - `out`：按 `t_ms` 线性插值的位置（首帧前/末帧后钳制）
    - `vel_show`：**show 坐标系**（x=东, y=北, z=上）的派生段速度，mm/s；首帧之前与末帧之后为 0
  - 保留 `#include <AP_Math/AP_Math.h>`（`Vector3f`）——**这个头已被本文件包含**，不新增依赖
  - **本任务不动** `mode_show.cpp`：它当前对 `_player.evaluate` 的调用会编译失败，所以本任务必须**同时**把 `mode_show.cpp` 的调用改成新的三段式——**见下方 Step 5**。为了守住"一次提交只碰一个子系统"，Task 3 的提交**只包含 `libraries/AC_ShowManager/**`**，`mode_show.cpp` 的同步改动放在 Task 3b（`Copter:` 提交）。

- [ ] **Step 1: 重写测试**

> ⚠️ **D15**：下面这段计划代码块有三处**不可直接使用**的缺陷，已由 Task 3 实施时按实际情况修正，
> **以提交后的 `libraries/AC_ShowManager/tests/test_show_player.cpp` 为准**：
> ① 多处 `EXPECT_EQ(vel.x, 0.0f)` 之类的**浮点相等**断言在本仓库 `-Werror=float-equal` 下**编译不过**，
>    必须用 `EXPECT_FLOAT_EQ`；② `PositionAndVelocityShareOneTransform` 的 `dt_s` 算错 1000 倍
>    （夹具两帧是 t=4000/6000，步长 2000 ms = 2 s；计划早期写成 `2.0f * 0.001f`，那个版本永远不可能通过；
>    下方那一行已就地修正）；③ 计划假设 `ShowPlayer.h` 已包含 `<AP_Math/AP_Math.h>`——**它当时没有**，
>    需要自己加（`AP_Math` 已是本库依赖，不算新依赖）。

把 `libraries/AC_ShowManager/tests/test_show_player.cpp` **清点后**替换/改写（**不要**照抄下面的代码块）：

```cpp
#include <AP_gtest.h>

#include <AP_HAL/AP_HAL.h>

#include <AC_ShowManager/ShowPlayer.h>

#include <AC_ShowManager/AC_ShowManager.h>

const AP_HAL::HAL& hal = AP_HAL::get_HAL();

// show-frame track (x=east, y=north, z=up), millimetres:
//   t=0     pos(0, 0, 0)
//   t=10000 pos(10000, 0, 5000)       segment velocity = (1000, 0, 500) mm/s
//   t=20000 pos(20000, 10000, -10000) segment velocity = (1000, 1000, -1500) mm/s
static ShowFile::PositionFrame track[3];

static void init_track()
{
    track[0] = {0,     0,     0,     0};
    track[1] = {10000, 10000, 0,     5000};
    track[2] = {20000, 20000, 10000, -10000};
}

TEST(ShowPlayer, ClampsBeforeFirstFrame)
{
    init_track();
    ShowPlayer player;
    player.set_track(track, 3);
    ShowFile::PositionFrame out;
    Vector3f vel;
    ASSERT_TRUE(player.evaluate(0, out, vel));
    EXPECT_EQ(out.x_mm, 0);
    EXPECT_EQ(out.y_mm, 0);
    // before the first sample there is no segment: no feedforward
    EXPECT_EQ(vel.x, 0.0f);
    EXPECT_EQ(vel.y, 0.0f);
    EXPECT_EQ(vel.z, 0.0f);
}

TEST(ShowPlayer, InterpolatesPositionInSegment)
{
    init_track();
    ShowPlayer player;
    player.set_track(track, 3);
    ShowFile::PositionFrame out;
    Vector3f vel;
    ASSERT_TRUE(player.evaluate(5000, out, vel));   // halfway through segment 0
    EXPECT_EQ(out.x_mm, 5000);
    EXPECT_EQ(out.y_mm, 0);
    EXPECT_EQ(out.z_mm, 2500);
    EXPECT_EQ(out.t_ms, 5000U);
    // inside a segment the feedforward is the segment's constant velocity
    EXPECT_FLOAT_EQ(vel.x, 1000.0f);
    EXPECT_FLOAT_EQ(vel.y, 0.0f);
    EXPECT_FLOAT_EQ(vel.z, 500.0f);
}

TEST(ShowPlayer, FeedforwardIsConstantWithinASegmentAndChangesBetween)
{
    init_track();
    ShowPlayer player;
    player.set_track(track, 3);
    ShowFile::PositionFrame out;
    Vector3f vel;
    ASSERT_TRUE(player.evaluate(1, out, vel));
    EXPECT_FLOAT_EQ(vel.x, 1000.0f);
    ASSERT_TRUE(player.evaluate(9999, out, vel));
    EXPECT_FLOAT_EQ(vel.x, 1000.0f);      // still segment 0
    ASSERT_TRUE(player.evaluate(15000, out, vel));
    EXPECT_FLOAT_EQ(vel.x, 1000.0f);      // segment 1
    EXPECT_FLOAT_EQ(vel.y, 1000.0f);
    EXPECT_FLOAT_EQ(vel.z, -1500.0f);     // (v3 z is up-positive: -10 m ends below)
}

TEST(ShowPlayer, FeedforwardIsZeroAfterLastFrame)
{
    init_track();
    ShowPlayer player;
    player.set_track(track, 3);
    ShowFile::PositionFrame out;
    Vector3f vel;
    ASSERT_TRUE(player.evaluate(20000, out, vel));   // exactly on the last frame
    EXPECT_EQ(out.x_mm, 20000);
    EXPECT_EQ(out.y_mm, 10000);
    EXPECT_EQ(out.z_mm, -10000);
    // spec 6.2: after the last sample the feedforward is zero
    EXPECT_EQ(vel.x, 0.0f);
    EXPECT_EQ(vel.y, 0.0f);
    EXPECT_EQ(vel.z, 0.0f);
    ASSERT_TRUE(player.evaluate(99999, out, vel));
    EXPECT_EQ(out.x_mm, 20000);
    EXPECT_EQ(vel.length(), 0.0f);
}

TEST(ShowPlayer, ClampsAfterLastFrame)
{
    init_track();
    ShowPlayer player;
    player.set_track(track, 3);
    ShowFile::PositionFrame out;
    Vector3f vel;
    ASSERT_TRUE(player.evaluate(30000, out, vel));
    EXPECT_EQ(out.x_mm, 20000);
    EXPECT_EQ(out.y_mm, 10000);
    EXPECT_EQ(out.z_mm, -10000);
}

TEST(ShowPlayer, EmptyTrackFails)
{
    ShowPlayer player;
    ShowFile::PositionFrame out;
    Vector3f vel;
    EXPECT_FALSE(player.evaluate(0, out, vel));
}

TEST(ShowPlayer, SingleFrameTrackHasNoFeedforward)
{
    ShowFile::PositionFrame one = {0, 1000, 2000, 3000};
    ShowPlayer player;
    player.set_track(&one, 1);
    ShowFile::PositionFrame out;
    Vector3f vel;
    ASSERT_TRUE(player.evaluate(0, out, vel));
    EXPECT_EQ(out.x_mm, 1000);
    EXPECT_EQ(vel.length(), 0.0f);
    ASSERT_TRUE(player.evaluate(5000, out, vel));
    EXPECT_EQ(out.x_mm, 1000);
    EXPECT_EQ(vel.length(), 0.0f);
}

TEST(ShowCoordinate, RotateZeroOrientation)
{
    float north, east;
    AC_ShowManager::rotate_show_NE_mm(0.0f, 1000, 0, north, east);
    EXPECT_NEAR(north, 1.0f, 0.001f);
    EXPECT_NEAR(east, 0.0f, 0.001f);
}

TEST(ShowCoordinate, ShowEastMapsToEastAtOri0)
{
    float north, east;
    AC_ShowManager::show_xy_to_north_east(0.0f, 1000 /*x=east*/, 0 /*y=north*/, north, east);
    EXPECT_NEAR(north, 0.0f, 0.001f);
    EXPECT_NEAR(east, 1.0f, 0.001f);
}

TEST(ShowCoordinate, ShowNorthMapsToNorthAtOri0)
{
    float north, east;
    AC_ShowManager::show_xy_to_north_east(0.0f, 0 /*x=east*/, 1000 /*y=north*/, north, east);
    EXPECT_NEAR(north, 1.0f, 0.001f);
    EXPECT_NEAR(east, 0.0f, 0.001f);
}

// ori=90: 设计正东1000mm 落场地 north=-1.0(南), east=0 (顺时针场地北轴转90)
TEST(ShowCoordinate, ShowEastMapsToSouthAtOri90)
{
    float north, east;
    AC_ShowManager::show_xy_to_north_east(90.0f, 1000 /*x=east*/, 0 /*y=north*/, north, east);
    EXPECT_NEAR(north, -1.0f, 0.001f);
    EXPECT_NEAR(east, 0.0f, 0.001f);
}

// spec 6.2: position and the derived feedforward MUST go through the same
// transform.  Reconstructing the velocity from the transformed positions
// must give the transformed velocity - this is the structural fix for D2.
TEST(ShowCoordinate, PositionAndVelocityShareOneTransform)
{
    init_track();
    ShowPlayer player;
    player.set_track(track, 3);
    ShowFile::PositionFrame out;
    Vector3f vel_show;
    ASSERT_TRUE(player.evaluate(4000, out, vel_show));
    ShowFile::PositionFrame out2;
    Vector3f vel2;
    ASSERT_TRUE(player.evaluate(6000, out2, vel2));   // same segment

    // transform both samples and the velocity with the position transform
    const float ori = 37.0f;
    float n1, e1, n2, e2, vn, ve;
    AC_ShowManager::show_xy_to_north_east(ori, out.x_mm, out.y_mm, n1, e1);
    AC_ShowManager::show_xy_to_north_east(ori, out2.x_mm, out2.y_mm, n2, e2);
    AC_ShowManager::show_xy_to_north_east(ori, (int32_t)vel_show.x, (int32_t)vel_show.y, vn, ve);

    // d(position)/dt over the sample step must equal the transformed velocity.
    // ⚠️ D15：夹具里两帧是 t=4000 与 t=6000，步长是 2000 ms = 2 s，**不是 2 ms**；
    // 本计划早期写成 `2.0f * 0.001f`（=0.002 s），差了 1000 倍，那个版本**永远不可能通过**。
    const float dt_s = (6000.0f - 4000.0f) * 0.001f;
    EXPECT_NEAR((n2 - n1) / dt_s, vn, 0.5f);
    EXPECT_NEAR((e2 - e1) / dt_s, ve, 0.5f);
    EXPECT_NEAR(vel_show.z, vel2.z, 1e-6f);
}

AP_GTEST_PANIC()
AP_GTEST_MAIN()
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd /home/goalizc/ardupilot && ./waf --targets tests/test_show_player`
Expected: **编译失败**——`error: 'PositionFrame' is not a member of 'ShowFile'`（Task 1 前）或 `error: too many arguments to function 'bool ShowPlayer::evaluate(uint32_t, ShowFile::PositionFrame&) const'`。

- [ ] **Step 3: 重写 ShowPlayer.h**

```cpp
#pragma once

#include <stdint.h>

#include <AP_Math/AP_Math.h>

#include "ShowFile.h"

/*
  Player for a drone show trajectory track.  v3 stores positions only, so
  this player:
    - linearly interpolates the position, clamping before the first and
      after the last sample (same bracket-search and clamp semantics as v2),
    - derives the segment feedforward velocity from the same bracketing
      pair, so position and velocity can never disagree about the geometry.

  Pure logic, unit-tested with gtest.  The velocity is returned in the SHOW
  frame (x = east, y = north, z = up, mm/s); the caller must put it through
  the same AC_ShowManager::show_xy_to_north_east() transform it uses for the
  position (spec 6.2).  It is NOT scaled by SHOW_VEL_FF_GAIN here.
*/
class ShowPlayer {
public:

    // Constructor
    ShowPlayer(void) : _frames(nullptr), _count(0) {}

    // set the position track to play
    void set_track(const ShowFile::PositionFrame *frames, uint16_t count);

    // evaluate the track at time t_ms.  out is the interpolated position
    // (clamped at both ends); vel_show is the derived segment velocity in
    // show-frame mm/s (zero before the first sample and from the last
    // sample on).  returns false when no track is set.
    bool evaluate(uint32_t t_ms, ShowFile::PositionFrame &out, Vector3f &vel_show) const;

private:

    const ShowFile::PositionFrame *_frames;
    uint16_t _count;
};
```

- [ ] **Step 4: 重写 ShowPlayer.cpp**

```cpp
#include "ShowPlayer.h"

// set_track - set the position track to play
void ShowPlayer::set_track(const ShowFile::PositionFrame *frames, uint16_t count)
{
    _frames = frames;
    _count = count;
}

// evaluate - lineary interpolate the position and derive the segment
// feedforward velocity at t_ms
bool ShowPlayer::evaluate(uint32_t t_ms, ShowFile::PositionFrame &out, Vector3f &vel_show) const
{
    vel_show.zero();
    if (_count == 0 || _frames == nullptr) {
        return false;
    }
    if (t_ms <= _frames[0].t_ms) {
        // at or before the first sample: clamp, and there is no segment
        // behind it to derive a velocity from
        out = _frames[0];
        out.t_ms = t_ms;
        return true;
    }
    if (t_ms >= _frames[_count - 1].t_ms) {
        // at or after the last sample: clamp.  Spec 6.2 requires the
        // feedforward to be zero from the last sample on (the vehicle
        // holds position at the end of the show).
        out = _frames[_count - 1];
        out.t_ms = t_ms;
        return true;
    }

    // find the bracketing samples
    uint16_t i = 0;
    while (i + 1 < _count && _frames[i + 1].t_ms < t_ms) {
        i++;
    }
    const ShowFile::PositionFrame &a = _frames[i];
    const ShowFile::PositionFrame &b = _frames[i + 1];
    const float frac = (float)(t_ms - a.t_ms) / (float)(b.t_ms - a.t_ms);

    out.t_ms = t_ms;
    out.x_mm = a.x_mm + (int32_t)((b.x_mm - a.x_mm) * frac);
    out.y_mm = a.y_mm + (int32_t)((b.y_mm - a.y_mm) * frac);
    out.z_mm = a.z_mm + (int32_t)((b.z_mm - a.z_mm) * frac);

    // derived feedforward: the segment's constant velocity in show-frame
    // mm/s.  The format requires strictly increasing t_ms, so consecutive
    // samples differ in time and the segment length is non-zero; this player
    // relies on that requirement (the zero-length guard above covers a
    // malformed file).
    const float dt_s = (float)(b.t_ms - a.t_ms) * 0.001f;
    vel_show.x = (float)(b.x_mm - a.x_mm) / dt_s;
    vel_show.y = (float)(b.y_mm - a.y_mm) / dt_s;
    vel_show.z = (float)(b.z_mm - a.z_mm) / dt_s;
    return true;
}
```

- [ ] **Step 5: 跑测试确认通过**

Run: `cd /home/goalizc/ardupilot && ./waf tests 2>&1 | tail -10 && ./build/sitl/tests/test_show_player`
Expected: `test_show_player` 全绿——**用例数按 D13 的清点结果**：计划块有 12 个（`ShowPlayer` 7 + `ShowCoordinate` 5），
再加上你按 D13 决定**保留**的既有用例（至少 `ShowCoordinate.RotateNinetyDegrees` 与 `YAxisPointsEast`
需要一个明确处置），报告里给出实际数字与逐条清点表。其余套件不回归。

> ⚠️ **`./waf copter` 在本任务之后会**编不过**，这是预期的**：`mode_show.cpp` 仍在调用两参数的
> `evaluate`（T1b 留下的零前馈调用点）。T3/T3b 是计划里刻意配对的两次提交（两个子系统），
> copter 的编译闭环由 **Task 3b** 完成。**不要**为了让它编过而去动 `ArduCopter/**`，
> 也**不要**加一个"为了兼容"的两参数重载——那会留下没人要的临时代码。

- [ ] **Step 6: 提交（只含库）**

```bash
cd /home/goalizc/ardupilot
git add libraries/AC_ShowManager/ShowPlayer.h \
        libraries/AC_ShowManager/ShowPlayer.cpp \
        libraries/AC_ShowManager/tests/test_show_player.cpp
git commit -m "AC_ShowManager: derive the show velocity feedforward on board"
```

---

### Task 3b: `mode_show.cpp` 接上派生段速度（位置/速度同一变换）

> 本任务**只碰 `ArduCopter/**`**，独立 `Copter:` 提交。它是 Task 3 的编译闭环：Task 3 把
> `ShowPlayer::evaluate` 换成"位置 + 派生速度"两个出参，`mode_show.cpp` 三处调用必须同步。
>
> ⚠️ 执行期修订（**D1**）：本任务原先还包含 Step 0「在 `AC_ShowManager` 新增
> `show_to_global_location(const PositionFrame&, Location&)` 重载」。Task 1 的机械迁移已经把
> 既有 `show_to_global_location` 的形参从 `ShowFile::Keyframe` 改成了 `ShowFile::PositionFrame`
> （同一函数、同一语义、无 `t_ms` 参数），所以 **Step 0 已作废、不要重复添加重载**。
> 同理，`ShowFile::Keyframe`→`PositionFrame` 的类型替换与 `use_yaw=false` 已由 **Task 1b** 落库，
> 本任务只补"派生速度"这一件事。
>
> ⚠️ **D14**：本任务 Step 1/2 里的 `mode_show.cpp` 行号（`:351-399`/`:412-415`/`:450-458`）是
> T1b **之前**的编号，已整体位移（T1b 之后 `_send_play_target` 在 `:350-389`，`_check_drift` 的调用在
> `:404`，`_log_show_periodic` 的在 `:442`）。**按函数名/上下文定位，不要按行号**，替换前逐条 diff。
> 另外 `_send_play_target` 里那句 "(segment velocity is Task 3)" 会随本任务的替换一起消失——
> 这正是 T1b 评审留下的 Minor（归因不完整），把它当作已结清。

**Files:**
- Modify: `ArduCopter/mode_show.cpp`（`_send_play_target` 的 FF；`_check_drift`/`_log_show_periodic` 的 `evaluate` 调用加出参）

**Interfaces:**
- Consumes: `ShowPlayer::evaluate(uint32_t, ShowFile::PositionFrame&, Vector3f&)`（Task 3）、`AC_ShowManager::show_xy_to_north_east()`（已存在，`AC_ShowManager.h:109`）、`AC_ShowManager::show_to_global_location(const ShowFile::PositionFrame&, Location&)`（Task 1 迁移后已存在）、`ModeGuided::set_pos_vel_accel_NED_m(const Vector3p&, const Vector3f&, const Vector3f&, bool use_yaw, float yaw_rad, bool use_yaw_rate, float yaw_rate_rads, bool relative_yaw)`（`mode_guided.cpp:617` 已支持 `use_yaw=false`）。
- Produces: `_send_play_target()` 用 Task 3 的派生段速度做前馈，且**位置与速度走同一条 `show_xy_to_north_east()`**；`_check_drift()`/`_log_show_periodic()` 只用位置。


- [x] **Step 0（已作废，执行期修订 D1）**
原计划要求在此新增 `AC_ShowManager::show_to_global_location(const ShowFile::PositionFrame&, Location&)`
重载。**Task 1 的机械迁移已经完成同一件事**：既有 `show_to_global_location` 的形参就是
`ShowFile::Keyframe` → 已改名为 `ShowFile::PositionFrame`，函数体逐行不变、没有 `t_ms` 参数。
所以本任务**不要**新增任何重载，也**不要**碰 `libraries/AC_ShowManager/**`（那属另一子系统）。
调用处按 `show_to_global_location(pf, target_loc)` 使用即可。

- [ ] **Step 0b: 新增可测的速度换算函数（独立 `AC_ShowManager:` 提交，D17）**

在 `libraries/AC_ShowManager/AC_ShowManager.h` 的 `show_xy_to_north_east` 声明之后加：

```cpp
    // convert a derived SHOW-frame velocity (mm/s; x=east, y=north, z=up) into
    // a NED velocity in m/s, using the SAME orientation transform as the
    // position path and scaling by the velocity feedforward gain.
    // NOTE: show_xy_to_north_east() already converts mm -> m, so the horizontal
    // axes must NOT be scaled by 0.001 again; only the raw z (mm/s) needs it.
    static void show_velocity_to_ned_m(float orientation_deg,
                                       const Vector3f &vel_show_mms, float gain,
                                       Vector3f &vel_ned_ms);
```

在 `AC_ShowManager.cpp` 的 `show_xy_to_north_east` 之后加：

```cpp
void AC_ShowManager::show_velocity_to_ned_m(float orientation_deg,
                                            const Vector3f &vel_show_mms, float gain,
                                            Vector3f &vel_ned_ms)
{
    float vn, ve;
    show_xy_to_north_east(orientation_deg, (int32_t)vel_show_mms.x,
                          (int32_t)vel_show_mms.y, vn, ve);
    vel_ned_ms = Vector3f(vn * gain, ve * gain, -vel_show_mms.z * gain * 0.001f);
}
```

> ⚠️ **D17b**：上面最后一行**必须三轴统一乘 `gain`**（`vn*gain`、`ve*gain`、`-z*gain*0.001f`）。
> 本计划早期版本写成 `-vel_show_mms.z * 0.001f`（z 漏了 gain），那会让 boost 后水平减半、垂直满量程——
> 正是被修掉的那个 1000 倍错误的**镜像版**。Task 3b 实施者拒绝了该写法并实现为统一 gain，还用第二个
> 负控证明它并非装饰（把 z 改回漏 gain，`VelocityGainScalesAllAxes` 立刻红）。**以提交后的
> `AC_ShowManager.cpp` 为准。**

单测（加在 `libraries/AC_ShowManager/tests/test_show_player.cpp` 的 `ShowCoordinate` 套件里，
与既有变换用例同处）必须钉住三件事：**1000 mm/s 正东在 ori=0 且 gain=1 时得到 1.0 m/s 正东**、
**z=+1000 mm/s 得到 NED 的 −1.0 m/s（向下）**、以及 **gain 线性生效**。容差用 `1e-3f` 量级，
不要用 `EXPECT_EQ` 比较浮点（本仓库 `-Werror=float-equal`）。

Run / Expected：`./waf tests` 通过、`./build/sitl/tests/test_show_player` 全绿；
提交只含 `libraries/AC_ShowManager/**`，前缀 `AC_ShowManager:`。

- [ ] **Step 1: 改 `_send_play_target`（位置与速度同一变换、`use_yaw=false`）**

把 `ModeShow::_send_play_target()`（**按函数名定位**；D14：T1b 之后该函数在 `:350-389`，计划里的旧行号已位移）整体替换为：

```cpp
// _send_play_target - evaluate the choreography and command the guided controller
void ModeShow::_send_play_target()
{
    const int64_t show_elapsed_ms = (copter.show_manager.elapsed_usec() - _performance_t0_usec) / 1000;
    if (show_elapsed_ms < 0) {
        return;
    }
    ShowFile::PositionFrame pf;
    Vector3f vel_show;
    if (!_player.evaluate((uint32_t)show_elapsed_ms, pf, vel_show)) {
        GCS_SEND_TEXT(MAV_SEVERITY_ERROR, "Show: no trajectory data");
        copter.mode_guided.hold_position();
        _error_start();
        return;
    }

    Location target_loc;
    if (!copter.show_manager.show_to_global_location(pf, target_loc)) {
        GCS_SEND_TEXT(MAV_SEVERITY_ERROR, "Show: no show origin set");
        copter.mode_guided.hold_position();
        _error_start();
        return;
    }
    Location ekf_origin;
    if (!copter.ahrs.get_origin(ekf_origin)) {
        GCS_SEND_TEXT(MAV_SEVERITY_ERROR, "Show: no EKF origin");
        copter.mode_guided.hold_position();
        _error_start();
        return;
    }
    // NED vector from the EKF origin to the target; alt frames are resolved
    // (the target is ABOVE_HOME, the origin is ABSOLUTE)
    const Vector3f target_ned = ekf_origin.get_distance_NED_alt_frame(target_loc);

    // ⚠️ **D17（执行期修订，Critical）**：本计划早期版本在这里写
    //     vel_ned = (vn * gain * 0.001f, ve * gain * 0.001f, -vel_show.z * gain * 0.001f)
    // 这是**错的**：`show_xy_to_north_east()` 内部经 `rotate_show_NE_mm()`
    // （`AC_ShowManager.cpp:542-543`）已经做了 `mm * 0.001f`，返回值**就是米（及 m/s）**，
    // 所以水平两轴再乘 0.001f 会让前馈**小 1000 倍**，而 z 项（原始 mm/s）是对的 ——
    // 结果是速度矢量被压成以垂直为主，而不是整体变小。
    // 为避免同类"跨变换边界的单位错"再次发生，本计划改为：**把这段换算抽成库内可测的
    // 静态函数**，由独立的 `AC_ShowManager:` 提交先落库（含单测），本任务只做调用。
    const float gain = copter.show_manager.vel_ff_gain();
    const float ori = copter.show_manager.orientation_deg_effective();
    Vector3f vel_ned;
    AC_ShowManager::show_velocity_to_ned_m(ori, vel_show, gain, vel_ned);

    // Spec 6.3: the performance does not command yaw.  use_yaw=false and
    // use_yaw_rate=false leave the attitude controller's yaw target alone,
    // so the vehicle keeps the heading it had when the performance began.
    if (!copter.mode_guided.set_pos_vel_accel_NED_m(target_ned.topostype(), vel_ned, Vector3f(),
                                                    false, 0.0f, false, 0.0f, false)) {
        GCS_SEND_TEXT(MAV_SEVERITY_ERROR, "Show: failed to send target");
        copter.mode_guided.hold_position();
        _error_start();
    }
}
```

- [ ] **Step 2: 改 `_check_drift` 与 `_log_show_periodic` 的求值调用**

`ArduCopter/mode_show.cpp:412-415`（`_check_drift` 内）：

```cpp
    ShowFile::PositionFrame pf;
    Vector3f vel_show;      // unused here: the drift monitor only needs position
    if (!_player.evaluate((uint32_t)show_elapsed_ms, pf, vel_show)) {
        return;
    }
    Location target_loc;
    Location ekf_origin;
    if (!copter.show_manager.show_to_global_location(pf, target_loc) || !copter.ahrs.get_origin(ekf_origin)) {
        return;
    }
```

`ArduCopter/mode_show.cpp:450-458`（`_log_show_periodic` 内）：

```cpp
    ShowFile::PositionFrame pf;
    Vector3f vel_show;      // unused here: the log records position only
    if (!_player.evaluate((uint32_t)show_elapsed_ms, pf, vel_show)) {
        return;
    }
    Location target_loc;
    Location ekf_origin;
    if (!copter.show_manager.show_to_global_location(pf, target_loc) || !copter.ahrs.get_origin(ekf_origin)) {
        return;
    }
```

- [ ] **Step 3: 编译 Copter（唯一的验证方式，本任务没有 gtest）**

Run: `cd /home/goalizc/ardupilot && ./waf copter 2>&1 | tail -5`
Expected: `Build failed` **不得出现**；末尾是 `[N/M] Linking build/sitl/bin/arducopter`（或 `'copter' finished successfully`）。若报 `no member named 'yaw_cd'`，说明 Task 3 的 `PositionFrame` 与这里的字段名不一致。

- [ ] **Step 4: 提交**

```bash
cd /home/goalizc/ardupilot
git add ArduCopter/mode_show.cpp
git commit -m "Copter: use the derived show feedforward and stop commanding show yaw"
```

---

### Task 4: 灯光线性插值

**Files:**
- Modify: `libraries/AC_ShowManager/ShowLightPlayer.h`（逐条 diff 后改；见 D14）
- Modify: `libraries/AC_ShowManager/ShowLightPlayer.cpp`（逐条 diff 后改；见 D14）
- Test: `libraries/AC_ShowManager/tests/test_show_light_player.cpp`（**清点后**替换/改写；见 D14）

> ⚠️ **执行期修订（D14）**：本任务在计划里的"整体替换"块与行号写于 Task 1 原子翻转之前，而
> `ShowLightPlayer.{h,cpp}` 已被 T1 机械迁移（去掉 `index`、保留阶梯保持）并由修复波次校正了注释。
> 所以：**逐条 diff 后再改，按函数名定位而不是按行号**。
> 测试文件当前有 **4** 个用例（`BeforeFirstEventIsOff`、`HoldsColorBetweenEvents`、`MultipleEvents`、
> `NoTrackReturnsOff`），计划块有 **7** 个。替换前必须**逐个点名消失的用例并给出理由**：
> `HoldsColorBetweenEvents` **必须**被替换——它断言的正是本任务要淘汰的"阶梯保持"语义，这就是
> 仓库要求的"有记录的理由"；其余两个（重命名/合并）也要点名说明其覆盖由哪个新用例承担。
> 另外，`ShowLightPlayer.cpp` 里那句"the colour ramp defined between samples in ShowFile.h is not
> implemented here"在本任务之后**不再成立**，必须随实现一起删掉/改写（注释与代码一致）。

**Interfaces:**
- Consumes: Task 1 的 `ShowFile::LightEvent { t_ms; r; g; b; fired; }`（**没有 `index`**）。
- Produces：
  - `void ShowLightPlayer::set_track(const ShowFile::LightEvent *lights, uint16_t count)`（签名不变）
  - `bool ShowLightPlayer::evaluate(uint32_t t_ms, uint8_t &r, uint8_t &g, uint8_t &b) const`
    - 首帧之前：`false`（灭）
    - 相邻两帧之间：各通道**线性插值**（`r = a.r + (b.r - a.r) * frac`，`frac = (t - a.t)/(b.t - a.t)`，浮点后截断为整数，与 `ShowPlayer` 的插值舍入方式一致）
    - 末帧之后：保持末色，返回 `true`
  - **不引入** `2*SHOW_STREAM_WINDOW_FRAMES` 容量变化；`ShowStreamReader::light_view` 的语义（本窗口样本 + 跨块携带）已由 Task 2 保持
  - 影响面（spec §6.4 明列）：GCS 灯光预览与 `test_show_light` SITL 用例要跟着改——**那是阶段 2**，本计划不动

- [ ] **Step 1: 重写测试**

把 `libraries/AC_ShowManager/tests/test_show_light_player.cpp` 整体替换为：

```cpp
#include <AP_gtest.h>

#include <AP_HAL/AP_HAL.h>

#include <AC_ShowManager/ShowFile.h>
#include <AC_ShowManager/ShowLightPlayer.h>

const AP_HAL::HAL& hal = AP_HAL::get_HAL();

TEST(ShowLightPlayer, NoTrackReturnsOff)
{
    ShowLightPlayer p;
    uint8_t r = 0, g = 0, b = 0;
    EXPECT_FALSE(p.evaluate(0, r, g, b));
}

TEST(ShowLightPlayer, BeforeFirstFrameIsOff)
{
    ShowLightPlayer p;
    ShowFile::LightEvent ev{1000, 255, 0, 0, false};
    p.set_track(&ev, 1);
    uint8_t r = 0, g = 0, b = 0;
    EXPECT_FALSE(p.evaluate(0, r, g, b));
    EXPECT_FALSE(p.evaluate(999, r, g, b));
}

TEST(ShowLightPlayer, InterpolatesLinearlyBetweenFrames)
{
    ShowLightPlayer p;
    // red -> green over 4000 ms
    ShowFile::LightEvent ev[] = {
        {1000, 255, 0, 0, false},
        {5000, 0, 255, 0, false},
    };
    p.set_track(ev, 2);
    uint8_t r = 0, g = 0, b = 0;

    // at the first frame: exactly its colour
    ASSERT_TRUE(p.evaluate(1000, r, g, b));
    EXPECT_EQ(r, 255); EXPECT_EQ(g, 0); EXPECT_EQ(b, 0);

    // a quarter of the way: r = 255 * 0.75 = 191.25 -> 191 (truncated)
    ASSERT_TRUE(p.evaluate(2000, r, g, b));
    EXPECT_EQ(r, 191); EXPECT_EQ(g, 63); EXPECT_EQ(b, 0);

    // halfway: 127.5 -> 127
    ASSERT_TRUE(p.evaluate(3000, r, g, b));
    EXPECT_EQ(r, 127); EXPECT_EQ(g, 127); EXPECT_EQ(b, 0);

    // at the second frame: exactly its colour
    ASSERT_TRUE(p.evaluate(5000, r, g, b));
    EXPECT_EQ(r, 0); EXPECT_EQ(g, 255); EXPECT_EQ(b, 0);
}

TEST(ShowLightPlayer, HoldsLastColourAfterLastFrame)
{
    ShowLightPlayer p;
    ShowFile::LightEvent ev[] = {
        {1000, 255, 0, 0, false},
        {5000, 0, 255, 0, false},
    };
    p.set_track(ev, 2);
    uint8_t r = 0, g = 0, b = 0;
    ASSERT_TRUE(p.evaluate(9000, r, g, b));
    EXPECT_EQ(r, 0); EXPECT_EQ(g, 255); EXPECT_EQ(b, 0);
}

TEST(ShowLightPlayer, FirstFrameAtZeroIsAppliedImmediately)
{
    ShowLightPlayer p;
    ShowFile::LightEvent ev[] = {
        {0, 10, 20, 30, false},
        {100, 10, 20, 30, false},
    };
    p.set_track(ev, 2);
    uint8_t r = 0, g = 0, b = 0;
    ASSERT_TRUE(p.evaluate(0, r, g, b));
    EXPECT_EQ(r, 10); EXPECT_EQ(g, 20); EXPECT_EQ(b, 30);
}

TEST(ShowLightPlayer, MultipleSegments)
{
    ShowLightPlayer p;
    ShowFile::LightEvent ev[] = {
        {0,   0,   0,   0,   false},
        {100, 100, 0,   0,   false},
        {200, 100, 100, 0,   false},
        {300, 100, 100, 100, false},
    };
    p.set_track(ev, 4);
    uint8_t r = 0, g = 0, b = 0;
    ASSERT_TRUE(p.evaluate(50, r, g, b));
    EXPECT_EQ(r, 50); EXPECT_EQ(g, 0); EXPECT_EQ(b, 0);
    ASSERT_TRUE(p.evaluate(150, r, g, b));
    EXPECT_EQ(r, 100); EXPECT_EQ(g, 50); EXPECT_EQ(b, 0);
    ASSERT_TRUE(p.evaluate(250, r, g, b));
    EXPECT_EQ(r, 100); EXPECT_EQ(g, 100); EXPECT_EQ(b, 50);
    ASSERT_TRUE(p.evaluate(299, r, g, b));
    EXPECT_EQ(r, 100); EXPECT_EQ(g, 100); EXPECT_EQ(b, 99);
}

TEST(ShowLightPlayer, SingleFrameHoldsItsColour)
{
    ShowLightPlayer p;
    ShowFile::LightEvent ev{1000, 1, 2, 3, false};
    p.set_track(&ev, 1);
    uint8_t r = 0, g = 0, b = 0;
    ASSERT_TRUE(p.evaluate(1000, r, g, b));
    EXPECT_EQ(r, 1); EXPECT_EQ(g, 2); EXPECT_EQ(b, 3);
    // with no following frame to interpolate towards, the colour holds
    ASSERT_TRUE(p.evaluate(5000, r, g, b));
    EXPECT_EQ(r, 1); EXPECT_EQ(g, 2); EXPECT_EQ(b, 3);
}

AP_GTEST_PANIC()
AP_GTEST_MAIN()
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd /home/goalizc/ardupilot && ./waf --targets tests/test_show_light_player`
Expected: **编译失败**（`LightEvent` 已无 `index` 成员，聚合初始化参数个数不符）或（若已用新结构）**断言失败**——`InterpolatesLinearlyBetweenFrames` 会在 `EXPECT_EQ(r, 191)` 处失败并打印 `Which is: 255`（当前实现是阶梯保持）。

- [ ] **Step 3: 重写 ShowLightPlayer.h**

```cpp
#pragma once

#include <stdint.h>

#include "ShowFile.h"

/*
  ShowLightPlayer - evaluates the overall-colour light track of a
  choreography at a given show-clock position.

  v3 removed the per-pixel index: every LIGHT frame is an overall-colour
  sample, and the colour is LINEARLY interpolated between two adjacent
  samples, channel by channel, on the sRGB byte values (spec 6.4).  A
  gradient therefore needs only its two endpoints, which is the bulk of the
  size saving of v3.

  Before the first frame the light is off (evaluate returns false).  From
  the last frame on the colour is held.  LED gamma / colour temperature
  stay on the parameter side (D7-A) - this player works on raw bytes.
*/
class ShowLightPlayer {
public:
    // constructor: no track loaded yet
    ShowLightPlayer(void) : _lights(nullptr), _light_count(0) {}

    // load the overall-colour light track; the caller must keep the
    // buffer alive while the player is used (same contract as ShowPlayer)
    void set_track(const ShowFile::LightEvent *lights, uint16_t count);

    // evaluate the overall colour at show-clock time t_ms.
    // returns false (light off) before the first frame; otherwise fills
    // r/g/b and returns true.
    bool evaluate(uint32_t t_ms, uint8_t &r, uint8_t &g, uint8_t &b) const;

private:
    const ShowFile::LightEvent *_lights;
    uint16_t _light_count;
};
```

- [ ] **Step 4: 重写 ShowLightPlayer.cpp**

```cpp
#include "ShowLightPlayer.h"

void ShowLightPlayer::set_track(const ShowFile::LightEvent *lights, uint16_t count)
{
    _lights = lights;
    _light_count = count;
}

// interpolate one channel between two samples
static uint8_t lerp_u8(uint8_t a, uint8_t b, float frac)
{
    return (uint8_t)(a + (float)((int)b - (int)a) * frac);
}

bool ShowLightPlayer::evaluate(uint32_t t_ms, uint8_t &r, uint8_t &g, uint8_t &b) const
{
    // no track loaded: light off
    if (_lights == nullptr || _light_count == 0) {
        return false;
    }
    // before the first frame: light off (spec 6.4)
    if (t_ms < _lights[0].t_ms) {
        return false;
    }
    // the frames are sorted by strictly increasing t_ms (load-time check),
    // so a forward scan finds the bracketing pair.
    uint16_t i = 0;
    while (i + 1 < _light_count && _lights[i + 1].t_ms <= t_ms) {
        i++;
    }
    const ShowFile::LightEvent &a = _lights[i];
    if (i + 1 >= _light_count) {
        // at or after the last frame: hold its colour
        r = a.r;
        g = a.g;
        b = a.b;
        return true;
    }
    const ShowFile::LightEvent &nx = _lights[i + 1];
    const float frac = (float)(t_ms - a.t_ms) / (float)(nx.t_ms - a.t_ms);
    r = lerp_u8(a.r, nx.r, frac);
    g = lerp_u8(a.g, nx.g, frac);
    b = lerp_u8(a.b, nx.b, frac);
    return true;
}
```

- [ ] **Step 5: 跑测试确认通过**

Run: `cd /home/goalizc/ardupilot && ./waf --targets tests/test_show_light_player && ./build/sitl/tests/test_show_light_player`
Expected: `[  PASSED  ] 7 tests.`，0 fail。

- [ ] **Step 6: 编译 Copter 确认没有别处依赖 `index`**

Run: `cd /home/goalizc/ardupilot && ./waf copter 2>&1 | tail -3`
Expected: 成功（`mode_show.cpp:337` 的 `_light_player.evaluate(...)` 签名未变）。

- [ ] **Step 7: 提交**

```bash
cd /home/goalizc/ardupilot
git add libraries/AC_ShowManager/ShowLightPlayer.h \
        libraries/AC_ShowManager/ShowLightPlayer.cpp \
        libraries/AC_ShowManager/tests/test_show_light_player.cpp
git commit -m "AC_ShowManager: linearly interpolate the show light track"
```

---

### Task 4b: 修 `ShowStreamReader` 的 `close()`/IO 线程竞态 + 线程测试的假时钟等待

> **来源**：Task 4 实施时发现 `ThreadedPlaysToEof` 不稳定（约 2/120），控制器派专项调查（systematic-debugging）。
> 报告：`.superpowers/sdd/flake-threaded-plays-to-eof.md`（含证据与复现配方）。**两个独立缺陷**：

**缺陷 A（真 bug，SIGSEGV）**：`ShowStreamReader::close()`（`.cpp:467-494`）在 `_io_thread_alive` 仍为 false 时**不等待**就继续——
该标志只在线程内部（`:192-195`）被置位，而 `close()` 随后把 `_src` 置空（`:490`）。IO 线程紧接着执行
`_src->rewind()`（`:198`）→ 空指针调用 → **SIGSEGV**。证据：强制探针 3/3 exit 139；故障指令
`mov (%rdi),%rax; call *0x20(%rax)` 且 `rdi=0`；**未修改的测试**在 `taskset -c 0` 下 300 次里 4 次 SIGSEGV；
800 次顺序跑里 1 次 SIGABRT（IO 线程活到下一个用例，撞上已析构的 `_sem`）。`close()` 还会把 `_io_stop` 复位成 false（`:493`）。

**缺陷 B（测试 bug，不是产品竞态）**：`ThreadedPlaysToEof` 的唯一同步原语是 `test_wait_idle()`（`.cpp:497-512`），
它用 `hal.scheduler->delay(5)`；而在 gtest/SITL HAL 里 `delay()` 是**假时钟**（`Scheduler.cpp:129-135` →
`stop_clock(micros64()+usec)`，`system.cpp:173-184` 让 `AP_HAL::millis()` 读该计数器）：**一次超时 = 1 s 模拟时间在 ~10 µs 墙钟内**。
于是 `can_evaluate()` 用 `millis()` 实现的 2 s 宽限（`.cpp:455-456`）在线程真正启动前就已过期。
实测失败率：顺序 27/1000；`taskset -c 0` 下 300/300；16 路并行 735/1600。
**用真实墙钟等待的等价循环在单 CPU 下 300/300 通过**（决定性判别）。
已证伪"丢唤醒"（50 ms 真实时间后 block 0 已满、`_pending=0`；`maybe_refill_locked` 头文件里声明但从未定义/调用）
与"v3 引入"（`io_thread_main`/`can_evaluate`/`close`/`test_wait_idle`/该用例在 `6a8e6f621d` 上逐字节相同，
v2→v3 的 6 个 hunk 全在解析/载入路径）。

**Files:**
- Modify: `libraries/AC_ShowManager/ShowStreamReader.{h,cpp}`（缺陷 A）
- Test: `libraries/AC_ShowManager/tests/test_show_stream_reader.cpp`（缺陷 B + 竞态回归）

**要求**
1. **缺陷 A（先做，独立提交）**：`_io_thread_alive = true` 必须在 `thread_create` **之前**置位（创建失败要回滚）；
   `io_thread_main` 入口在**碰 `_src` 之前**先检查 `_io_stop`；`close()` **不要再**把 `_io_stop` 复位为 false；
   并给 `ShowStreamReader` 加一个调用 `close()` 的析构函数。修完必须给出**加修复前后**的 `taskset -c 0` 压测数字
   （同一命令、同样的迭代次数），并说明是否加了可复现的回归用例（若压测是唯一证据，如实说明）。
2. **缺陷 B（第二个提交）**：把该用例的同步改成**真实墙钟轮询**（`usleep`/`CLOCK_MONOTONIC`，等 `!test_busy() && !test_refill_pending()`），
   或修 `test_wait_idle()` 本身用真实时间。**不许**靠调大假时钟超时来"变绿"——那只是把概率调小。
   修完给出 `taskset -c 0` 下 300 次的通过数（修复前是 300/300 失败）。
3. 两次提交都只碰 `libraries/AC_ShowManager/**`，前缀 `AC_ShowManager:`；**绝不** `git add -A`。
4. 不改 `SHOW_STREAM_WINDOW_FRAMES`/`SHOW_STREAM_IO_BUF`，不改 `can_evaluate` 的语义（除非证据要求）。

---

### Task 5: 事件交付一次（跨窗口随锚点迁移）

> ⚠️ **D18（T5–T9 审计修订；完整报告 `docs/superpowers/experience/2026-09-13-t5-t9-audit.md`）**
> 本节代码块写于多次机械迁移之前，实施前必须逐条改正，**以 HEAD 的真实签名/成员为准**：
> 1. 夹具 `put_position(...)` 的真实签名是 **`put_position(b, t_ms, x)`**（**3 个参数**，`tests/test_show_stream_reader.cpp:70`），不是本节写的形式。⚠️ **D19**：本 D18 块最初把这里写成 4 参数 `(b, t_ms, x, y, z)`，**那是错的**（审计文本本来是对的，是控制器转写时加多了两个参数）——实施者已按真实签名改正。
> 2. 夹具 `finalise(...)` 的真实签名是 **`finalise(b, n_pos, n_light)`**（`:87`），**不接收 event_count**。本节若要在夹具里放事件帧，必须自己回填头里的 `event_count`（否则 `frame_count == pos+light+event` 不变式不成立、文件一载入就被拒），或者扩展 `finalise`。
> 3. 本节说"替换 `EVENT_ACTION` 分支的注释"——**读取器里根本没有 `EVENT_ACTION` 分支**（`ShowStreamReader.cpp:276-281` 只处理 POSITION/LIGHT），事件目前是被 `parse_event` 解析出来后**直接丢弃**的。本任务要做的是**新增交付路径**，不是改注释。
> 4. **用例数基线已过时**（⚠️ **D19**：连本 D18 块自己写的基线也过时了）：本块曾把本任务完成后的数字
> 写成 16，随后又记成 19；两个都不对。截至今（2026-09-13）的实测基线：`test_show_stream_reader` **49**，
> 本任务（T5）完成后为 **52**。**一律以实际跑出来的数字为准**，不要再回填历史推算值。
> 5. 事件容量沿用 `_event[2][SHOW_STREAM_WINDOW_FRAMES]`：128 个位置帧 ≈ 1280 ms（约 10 ms 间隔），同一毫秒内多于 1 个事件会被静默丢弃——这是已记录的设计取舍，本任务**不要**改容量常量。

**Files:**
- Modify: `libraries/AC_ShowManager/ShowStreamReader.h`（新增事件数组、待处理数组、`event_view`、测试钩子）
- Modify: `libraries/AC_ShowManager/ShowStreamReader.cpp`（`refill_block` 存事件、`switch_buffers_locked` 迁移、`event_view`）
- Test: `libraries/AC_ShowManager/tests/test_show_stream_reader.cpp`（**追加** 3 个用例；不删既有用例）

**Interfaces:**
- Consumes: Task 1 的 `ShowFile::Event { t_ms; code; p1; p2; p3; fired; }`、`ShowFile::EVENT_CODE_BUILTIN_MIN/MAX/CUSTOM_MIN`；Task 2 的 `_pending_light` 迁移范式。
- Produces（Task 8 依赖）：
  - `void ShowStreamReader::event_view(uint32_t t_ms, bool (*cb)(const ShowFile::Event &, void *), void *arg)`
    - 交付**所有** `t_ms >= ev.t_ms` 且 `!ev.fired` 的事件，**按数组顺序**（同一 `t` 按帧序号），交付前把 `fired` 置 `true` 并立即回调（回调不得重入本 reader）
    - 跨窗口：未到时间的**未触发**事件随锚点迁移到 `_pending_event`；已触发的直接丢弃
    - 没有待交付事件时**不调用**回调（`cb == nullptr` 也安全）
  - 测试钩子：`uint16_t test_event_count(uint8_t buf) const`、`uint16_t test_pending_event_count() const`
  - 事件数组容量**复用** `SHOW_STREAM_WINDOW_FRAMES`（不新增第二个可调常量；理由：一个块覆盖 128 个位置帧的跨度，事件与灯光在同一跨度内的合理密度不会超过它。**这是刻意的取舍，代价见 Self-Review 的已知风险**）

- [ ] **Step 1: 追加失败测试**

在 `libraries/AC_ShowManager/tests/test_show_stream_reader.cpp` 的 `AP_GTEST_PANIC()` 之前追加：

```cpp
// ------------------------------------------------------------------ //
// event delivery (spec 6.5): each event fires exactly once, and the
// "already fired" state must survive a window switch.

// collector for the event callback
struct EventSink {
    uint32_t codes[32];
    uint32_t t_ms[32];
    uint16_t n;
};
static bool collect_event(const ShowFile::Event &ev, void *arg)
{
    EventSink *s = (EventSink *)arg;
    if (s->n < 32) {
        s->codes[s->n] = ev.code;
        s->t_ms[s->n] = ev.t_ms;
        s->n++;
    }
    return true;
}

// file with n_pos position frames at 10ms spacing and an event every
// 'event_period_ms', so events straddle block boundaries
static std::vector<uint8_t> make_file_with_events(uint32_t n_pos, uint32_t duration_ms,
                                                  uint32_t event_period_ms)
{
    std::vector<uint8_t> b = build_v3(duration_ms);
    // interleave: the frame stream must stay ordered by t_ms, and the
    // reader parses position and event frames from the same stream
    uint32_t n_event = 0;
    uint32_t next_event = 0;
    for (uint32_t i = 0; i < n_pos; i++) {
        const uint32_t t = i * 10;
        while (next_event <= t && next_event < duration_ms) {
            put_event(b, next_event, (uint16_t)(0x0100 + n_event),
                      (int16_t)n_event, 0, 0);
            n_event++;
            next_event += event_period_ms;
        }
        put_position(b, t, (int32_t)(i * 100));
    }
    finalise(b, n_pos, 0, n_event);
    return b;
}

TEST(ShowStreamReader, DeliversEachEventExactlyOnce)
{
    const uint32_t n = 2 * SHOW_STREAM_WINDOW_FRAMES;
    const uint32_t dur = n * 10;
    std::vector<uint8_t> f = make_file_with_events(n, dur, 500);
    MemSource src(f);
    ShowStreamReader r;
    ASSERT_TRUE(r.load_and_verify(src));
    ASSERT_TRUE(r.start());

    EventSink sink {};
    uint32_t t = 0;
    while (t <= dur) {
        r.update(t);
        r.event_view(t, collect_event, &sink);
        t += 10;
    }
    ASSERT_GT(sink.n, 0U);
    // every code appears exactly once
    for (uint16_t i = 0; i < sink.n; i++) {
        uint16_t repeats = 0;
        for (uint16_t j = 0; j < sink.n; j++) {
            if (sink.codes[j] == sink.codes[i]) {
                repeats++;
            }
        }
        EXPECT_EQ(repeats, 1) << "code " << sink.codes[i] << " fired " << repeats << " times";
    }
    // ... and all of them fired, in time order
    for (uint16_t i = 1; i < sink.n; i++) {
        EXPECT_LE(sink.t_ms[i - 1], sink.t_ms[i]);
    }
    r.close();
}

TEST(ShowStreamReader, FiredStateSurvivesWindowSwitch)
{
    // events every 600 ms; the position window is 128 * 10 ms = 1280 ms, so
    // several switches happen.  Asking the same time twice must not
    // re-deliver.
    const uint32_t n = 3 * SHOW_STREAM_WINDOW_FRAMES;
    const uint32_t dur = n * 10;
    std::vector<uint8_t> f = make_file_with_events(n, dur, 600);
    MemSource src(f);
    ShowStreamReader r;
    ASSERT_TRUE(r.load_and_verify(src));
    ASSERT_TRUE(r.start());

    EventSink first {};
    EventSink second {};
    uint32_t t = 0;
    bool switched = false;
    uint8_t last_playing = r.test_playing();
    while (t <= dur) {
        r.update(t);
        r.event_view(t, collect_event, &first);
        if (r.test_playing() != last_playing) {
            switched = true;
            last_playing = r.test_playing();
        }
        t += 10;
    }
    EXPECT_TRUE(switched);
    // a second full pass over the same times must deliver nothing
    t = 0;
    while (t <= dur) {
        r.update(t);
        r.event_view(t, collect_event, &second);
        t += 10;
    }
    EXPECT_EQ(second.n, 0U) << "events were re-delivered after a window switch";
    EXPECT_GT(first.n, 1U);
    r.close();
}

TEST(ShowStreamReader, EventViewDeliversNothingBeforeItsTime)
{
    const uint32_t n = SHOW_STREAM_WINDOW_FRAMES;
    const uint32_t dur = n * 10;
    std::vector<uint8_t> f = make_file_with_events(n, dur, 1000);
    MemSource src(f);
    ShowStreamReader r;
    ASSERT_TRUE(r.load_and_verify(src));
    ASSERT_TRUE(r.start());
    EventSink sink {};
    // the first event is at t=0, so it must fire immediately...
    r.event_view(0, collect_event, &sink);
    EXPECT_EQ(sink.n, 1U);
    // ... and no later event may fire before its own time
    const uint16_t seen = sink.n;
    r.event_view(0, collect_event, &sink);
    EXPECT_EQ(sink.n, seen);
    r.close();
}

TEST(ShowStreamReader, UnknownEventCodeIsDeliveredForTheCallerToIgnore)
{
    // The reader does not know the tool's code space: it delivers every
    // well-formed event and leaves the "unknown code, warn once" policy to
    // AC_ShowManager.  This pins that contract.
    std::vector<uint8_t> f = build_v3(1000);
    put_position(f, 0, 0);
    put_event(f, 0, 0x4242, 1, 2, 3);
    finalise(f, 1, 0, 1);
    MemSource src(f);
    ShowStreamReader r;
    ASSERT_TRUE(r.load_and_verify(src));
    ASSERT_TRUE(r.start());
    EventSink sink {};
    r.event_view(0, collect_event, &sink);
    ASSERT_EQ(sink.n, 1U);
    EXPECT_EQ(sink.codes[0], 0x4242U);
    r.close();
}

```

本文件**不能**用 Task 1 测试里的 `Builder`（gtest 二进制之间不共享翻译单元），所以本文件自带一个 13 字节事件帧写入器：在 `put_light()` 之后加一个 `put_event()`，`make_file_with_events()` 与下面的用例都用它。**不要**把 Task 1 的 `Builder` 复制过来。

```cpp
// 13-byte event frame
static void put_event(std::vector<uint8_t> &b, uint32_t t_ms, uint16_t code,
                      int16_t p1, int16_t p2, int16_t p3)
{
    put_u8(b, ShowFile::EVENT_ACTION);
    put_u32(b, t_ms);
    put_u16(b, code);
    put_i16(b, p1);
    put_i16(b, p2);
    put_i16(b, p3);
}
```

`make_file_with_events()` 与 `UnknownEventCodeIsDeliveredForTheCallerToIgnore` 都用这个 `put_event()`。

- [ ] **Step 2: 跑测试确认失败**

Run: `cd /home/goalizc/ardupilot && ./waf --targets tests/test_show_stream_reader`
Expected: **编译失败**——`error: 'class ShowStreamReader' has no member named 'event_view'`。

- [ ] **Step 3: 改 ShowStreamReader.h**

在公共段（`light_view` 声明之后）加：

```cpp
    // Deliver every event whose time has been reached and that has not been
    // delivered yet (t_ms >= event time, spec 6.5), in frame order, calling
    // cb once per event.  Delivered events are marked and never delivered
    // again, including across window switches: the "already fired" flag
    // travels with the frame when it is carried over as a pending event.
    // cb == nullptr is allowed (the events are still consumed).
    void event_view(uint32_t t_ms, bool (*cb)(const ShowFile::Event &ev, void *arg), void *arg);
```

在测试钩子区加：

```cpp
    uint16_t test_event_count(uint8_t buf) const { return _event_count[buf]; }
    uint16_t test_pending_event_count() const { return _pending_event_count; }
```

在私有段：在 `_light[2][...]`/`_light_count[2]` 之后加：

```cpp
    // events of the current block (same capacity rule as the light array:
    // an event is at most as frequent as a light frame in a well-formed
    // show, and the block covers SHOW_STREAM_WINDOW_FRAMES position frames)
    ShowFile::Event _event[2][SHOW_STREAM_WINDOW_FRAMES];
    uint16_t _event_count[2];
```

在 `_pending_light`/`_pending_light_count` 之后加：

```cpp
    // events from the previous window that had not fired when the window
    // switched (t > current show time); their 'fired' flags travel with
    // them, which is what makes "fire once" survive the switch
    ShowFile::Event _pending_event[SHOW_STREAM_WINDOW_FRAMES];
    uint16_t _pending_event_count;
```

- [ ] **Step 4: 改 ShowStreamReader.cpp**

构造函数（Task 2 已改过的初始化段）再加：

```cpp
    _event_count[0] = _event_count[1] = 0;
    _pending_event_count = 0;
```

`start()` 的复位段加：

```cpp
    _event_count[0] = _event_count[1] = 0;
    _pending_event_count = 0;
```

`refill_block` 的开头（`_block_count[buf] = 0; _light_count[buf] = 0;` 之后）加：

```cpp
    _event_count[buf] = 0;
```

`refill_block` 里 Task 2 留下的 `EVENT_ACTION` 分支注释替换为：

```cpp
                } else if (type == ShowFile::EVENT_ACTION) {
                    if (_event_count[buf] < SHOW_STREAM_WINDOW_FRAMES) {
                        _event[buf][_event_count[buf]] = ev;
                        _event_count[buf]++;
                    }
                }
```

`switch_buffers_locked` 里，在灯光携带循环（`_pending_light_count`）之后加：

```cpp
        // carry the events that have not fired yet across the switch; the
        // 'fired' flag is part of the copied frame
        _pending_event_count = 0;
        for (uint16_t i = 0; i < _event_count[_playing]; i++) {
            if (!_event[_playing][i].fired) {
                if (_pending_event_count < SHOW_STREAM_WINDOW_FRAMES) {
                    _pending_event[_pending_event_count++] = _event[_playing][i];
                }
            }
        }
```

并确认 `_playing`/`_refilling` 交换那段与之后清空 `_event_count[_refilling]`：

```cpp
        _playing = _refilling;
        _refilling = 1 - _playing;
        _block_count[_refilling] = 0;
        _light_count[_refilling] = 0;
        _event_count[_refilling] = 0;
        _refill_pending = true;
```

在 `light_view()` 之后加 `event_view()`：

```cpp
// event_view - deliver every event that has come due and not been delivered
// yet.  The oldest first, in frame order (same-t events fire in frame order,
// spec 6.5).  A delivered event is marked so it can never fire again, even
// after the window that holds it has been switched away from.
void ShowStreamReader::event_view(uint32_t t_ms,
                                  bool (*cb)(const ShowFile::Event &ev, void *arg),
                                  void *arg)
{
    for (uint16_t i = 0; i < _pending_event_count; i++) {
        ShowFile::Event &ev = _pending_event[i];
        if (!ev.fired && ev.t_ms <= t_ms) {
            ev.fired = true;
            if (cb != nullptr) {
                cb(ev, arg);
            }
        }
    }
    for (uint16_t i = 0; i < _event_count[_playing]; i++) {
        ShowFile::Event &ev = _event[_playing][i];
        if (!ev.fired && ev.t_ms <= t_ms) {
            ev.fired = true;
            if (cb != nullptr) {
                cb(ev, arg);
            }
        }
    }
}
```

- [ ] **Step 5: 跑测试确认通过**

Run: `cd /home/goalizc/ardupilot && ./waf --targets tests/test_show_stream_reader && ./build/sitl/tests/test_show_stream_reader`
Expected: `[  PASSED  ] 14 tests.`（Task 2 的 10 + 本任务 4），0 fail。其中 `DeliversEachEventExactlyOnce` 与 `FiredStateSurvivesWindowSwitch` 是 spec §8.3 明文要求的"窗跨块时事件只触发一次"单测。

- [ ] **Step 6: 提交**

```bash
cd /home/goalizc/ardupilot
git add libraries/AC_ShowManager/ShowStreamReader.h \
        libraries/AC_ShowManager/ShowStreamReader.cpp \
        libraries/AC_ShowManager/tests/test_show_stream_reader.cpp
git commit -m "AC_ShowManager: deliver each show event exactly once across windows"
```

---

### Task 6: 载入期三道增量校验（时间单调、首帧 `t==0`、隐含速度门 `SHOW_MAX_SPEED`）

> ⚠️ **D18（T5–T9 审计修订；见 `docs/superpowers/experience/2026-09-13-t5-t9-audit.md`）**
> 1. `_pos_filled` → 真实成员是 **`_kf_filled`**（`ShowStreamReader.h:176`）。
> 2. **`_last_pos_t_ms` 在树里根本不存在**（`grep` 为空）：它是本任务要**新增**的私有成员，不是"已存在、只需挪到私有区末尾"。同理 `_expected_pos` 的真实名字是 **`_expected_kf`**（`.cpp:116`）。
> 3. 本节要求给 `failure_string()` 增加 `BAD_TIME_ORDER`/`BAD_FIRST_FRAME`/`BAD_SPEED` 三个 case——**它们已经全部存在**（`AC_ShowManager.cpp:526/528/530`，`BAD_FRAME_COUNT` 在 `:524`）。再加会**重复 case 标签、直接编译失败**。本任务**不要**动 `failure_string()`。
> 4. `SHOW_MAX_SPEED` 追加为 `SHOW_` 组索引 **17**：已核实空闲（`STATUS_HZ` 在 `AC_ShowManager.cpp:162`），注解齐全（本文件里 `@Description` 非必需）。本节引用的 `AC_ShowManager.h:194` 已过时，`_vel_ff_gain` 现在在 `:203`。
> 5. 用例数按 HEAD 基线累加（`test_show_stream_reader` 现在 12，T5 后 16，本任务再加本节新增的校验用例）。
> 6. **`_failure` 从不在 `load_and_verify()` 开头清零**（`.cpp:61-138`），而 `refill_block` 的损坏帧路径返回 `-2` 时**不设置** `_failure`（`.cpp:282-288`）。现有测试 `RejectsCorruptFrame` 之所以通过，只是因为新建的 `ShowStreamReader` 初始就是 `NONE`；**复用同一个 reader** 时会报上一次的原因。本任务必须在 pass 2 之前（与状态复位同处）清零 `_failure = NONE`。
> 7. **`start()` 不复位本任务新增的单调状态**：本节只在构造函数与 pass 2 之前复位 `_have_last_pos`/`_last_light_buf`/`_last_event_buf`，而 `start()` 会从字节 0 重新解析（`.cpp:174-179` 同步 / `:196-199` 线程），于是**第二次 `start()`（或任何 rewind）会拿帧 0 与上一轮末帧比较，误报 `BAD_TIME_ORDER`**。`_kf_filled` 是在 `.cpp:154` 复位的，新状态必须同样在 `start()` 里复位。
> 8. 本节提到的 `_failure` 赋值点若已位移，按符号定位而不是行号。

**Files:**
- Modify: `libraries/AC_ShowManager/ShowStreamReader.h`（`set_max_speed_mms()`、`failure_segment_index()`、单调状态字段）
- Modify: `libraries/AC_ShowManager/ShowStreamReader.cpp`（`refill_block` 的校验）
- Modify: `libraries/AC_ShowManager/AC_ShowManager.h`（参数存取器、`_max_speed_mps`）
- Modify: `libraries/AC_ShowManager/AC_ShowManager.cpp`（参数追加 + 载入前 `set_max_speed_mms()` + 失败文案）
- Test: `libraries/AC_ShowManager/tests/test_show_stream_reader.cpp`（追加 4 个用例）

**Interfaces:**
- Consumes: Task 1 的 `Failure::BAD_TIME_ORDER`/`BAD_FIRST_FRAME`/`BAD_SPEED`；Task 2 的 `refill_block`/`_last_pos_t_ms`。
- Produces：
  - `void ShowStreamReader::set_max_speed_mms(uint32_t mm_s)`（0 = 关闭该门；必须在 `load_and_verify()` 之前调用）
  - `uint16_t ShowStreamReader::failure_segment_index() const`（失败发生在第几个位置段，从 1 计；非 `BAD_SPEED` 时为 0）
  - `float AC_ShowManager::max_speed_mps() const { return _max_speed_mps; }`
  - 参数 `SHOW_MAX_SPEED`（**索引 17**，追加在 `SHOW_` 组末尾）
  - `failure_string()` 新增三个 case

- [ ] **Step 1: 追加失败测试**

在 `libraries/AC_ShowManager/tests/test_show_stream_reader.cpp` 的 `AP_GTEST_PANIC()` 之前追加：

```cpp
// ------------------------------------------------------------------ //
// load-time structural checks (spec 6.6): these are the three checks that
// v2 only stated in a comment.  Each test rebuilds the CRC after editing,
// so the failure can only come from the structural check and not from the
// CRC pass.

// rebuild a file so its stored CRC matches its current bytes
static void recrc(std::vector<uint8_t> &b)
{
    const uint32_t crc = ShowFileParser::crc_accumulate(b.data(), b.size(), 0, 0);
    for (int i = 0; i < 4; i++) {
        b[4 + ShowFile::CRC_OFFSET + i] = (crc >> (8 * i)) & 0xff;
    }
}

TEST(ShowStreamReader, RejectsNonMonotonicPositionTimes)
{
    std::vector<uint8_t> b = build_v3(2000);
    put_position(b, 0, 0);
    put_position(b, 1000, 1000);
    put_position(b, 500, 2000);     // goes backwards
    finalise(b, 3, 0);
    recrc(b);
    MemSource src(b);
    ShowStreamReader r;
    EXPECT_FALSE(r.load_and_verify(src));
    EXPECT_EQ(r.failure(), ShowFileParser::Failure::BAD_TIME_ORDER);
    r.close();
}

TEST(ShowStreamReader, RejectsRepeatedPositionTime)
{
    // "strictly increasing": the same t twice is also a violation (the
    // segment length would be zero and the derived feedforward infinite)
    std::vector<uint8_t> b = build_v3(2000);
    put_position(b, 0, 0);
    put_position(b, 1000, 1000);
    put_position(b, 1000, 2000);
    finalise(b, 3, 0);
    recrc(b);
    MemSource src(b);
    ShowStreamReader r;
    EXPECT_FALSE(r.load_and_verify(src));
    EXPECT_EQ(r.failure(), ShowFileParser::Failure::BAD_TIME_ORDER);
    r.close();
}

TEST(ShowStreamReader, RejectsNonMonotonicLightTimes)
{
    std::vector<uint8_t> b = build_v3(2000);
    put_position(b, 0, 0);
    put_position(b, 2000, 2000);
    put_light(b, 1000, 10);
    put_light(b, 500, 20);          // goes backwards
    finalise(b, 2, 2);
    recrc(b);
    MemSource src(b);
    ShowStreamReader r;
    EXPECT_FALSE(r.load_and_verify(src));
    EXPECT_EQ(r.failure(), ShowFileParser::Failure::BAD_TIME_ORDER);
    r.close();
}

TEST(ShowStreamReader, RejectsFirstPositionFrameNotAtZero)
{
    std::vector<uint8_t> b = build_v3(2000);
    put_position(b, 100, 0);        // must be exactly t == 0
    put_position(b, 2000, 1000);
    finalise(b, 2, 0);
    recrc(b);
    MemSource src(b);
    ShowStreamReader r;
    EXPECT_FALSE(r.load_and_verify(src));
    EXPECT_EQ(r.failure(), ShowFileParser::Failure::BAD_FIRST_FRAME);
    r.close();
}

TEST(ShowStreamReader, AcceptsFirstLightFrameNotAtZero)
{
    // spec 5.3.5: the light track is not required to have a frame at t == 0
    std::vector<uint8_t> b = build_v3(2000);
    put_position(b, 0, 0);
    put_position(b, 2000, 1000);
    put_light(b, 900, 10);
    finalise(b, 2, 1);
    recrc(b);
    MemSource src(b);
    ShowStreamReader r;
    EXPECT_TRUE(r.load_and_verify(src));
    EXPECT_EQ(r.failure(), ShowFileParser::Failure::NONE);
    r.close();
}

TEST(ShowStreamReader, SpeedGateRejectsAnImpliedSpeedOverTheLimit)
{
    // 10 m in 1 s = 10 m/s; gate at 5 m/s -> reject and say which segment
    std::vector<uint8_t> b = build_v3(2000);
    put_position(b, 0, 0);
    put_position(b, 1000, 10000);   // 10000 mm in 1000 ms
    finalise(b, 2, 0);
    recrc(b);
    MemSource src(b);
    ShowStreamReader r;
    r.set_max_speed_mms(5000);      // 5 m/s
    EXPECT_FALSE(r.load_and_verify(src));
    EXPECT_EQ(r.failure(), ShowFileParser::Failure::BAD_SPEED);
    EXPECT_EQ(r.failure_segment_index(), 1U);
    r.close();
}

TEST(ShowStreamReader, SpeedGateAcceptsAnImpliedSpeedUnderTheLimit)
{
    std::vector<uint8_t> b = build_v3(2000);
    put_position(b, 0, 0);
    put_position(b, 1000, 4000);    // 4 m/s
    finalise(b, 2, 0);
    recrc(b);
    MemSource src(b);
    ShowStreamReader r;
    r.set_max_speed_mms(5000);
    EXPECT_TRUE(r.load_and_verify(src));
    r.close();
}

TEST(ShowStreamReader, SpeedGateOffWhenUnset)
{
    std::vector<uint8_t> b = build_v3(2000);
    put_position(b, 0, 0);
    put_position(b, 1000, 100000);  // 100 m/s, nonsense but the gate is off
    finalise(b, 2, 0);
    recrc(b);
    MemSource src(b);
    ShowStreamReader r;
    EXPECT_TRUE(r.load_and_verify(src));
    r.close();
}

TEST(ShowStreamReader, SpeedGateUsesThe3DSegmentLength)
{
    // a purely vertical move must be gated too: dz = 10 m over 1 s in show
    // coords (z is up-positive)
    std::vector<uint8_t> b = build_v3(2000);
    put_u8(b, ShowFile::EVENT_POSITION);
    put_u32(b, 0);
    put_i32(b, 0); put_i32(b, 0); put_i32(b, 0);
    put_u8(b, ShowFile::EVENT_POSITION);
    put_u32(b, 1000);
    put_i32(b, 0); put_i32(b, 0); put_i32(b, 10000);
    finalise(b, 2, 0);
    recrc(b);
    MemSource src(b);
    ShowStreamReader r;
    r.set_max_speed_mms(5000);
    EXPECT_FALSE(r.load_and_verify(src));
    EXPECT_EQ(r.failure(), ShowFileParser::Failure::BAD_SPEED);
    r.close();
}
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd /home/goalizc/ardupilot && ./waf --targets tests/test_show_stream_reader`
Expected: **编译失败**——`error: 'class ShowStreamReader' has no member named 'set_max_speed_mms'`。

- [ ] **Step 3: 改 ShowStreamReader.h**

公共段（`load_and_verify` 声明之前）加：

```cpp
    // Implied-speed gate (spec 6.6.3): reject a file whose consecutive
    // position samples imply a speed above max_speed_mms (mm/s).  0
    // disables the gate.  Must be called before load_and_verify().
    void set_max_speed_mms(uint32_t max_speed_mms) { _max_speed_mms = max_speed_mms; }
```

在公共访问器区（`failure()` 附近）加：

```cpp
    // which position segment failed the implied-speed gate (1-based);
    // 0 when the failure was not BAD_SPEED
    uint16_t failure_segment_index() const { return _failure_segment; }
```

私有段末尾（`_last_pos_t_ms` 之后）加：

```cpp
    // incremental structural checks (spec 6.6).  State persists across
    // refill_block() calls and across window switches.
    ShowFile::PositionFrame _last_pos;   // last position frame parsed
    bool _have_last_pos;
    uint32_t _last_light_t_ms;
    uint8_t _last_light_buf;             // 2 = no light frame yet
    uint32_t _last_event_t_ms;
    uint8_t _last_event_buf;             // 2 = no event frame yet
    uint32_t _max_speed_mms;             // 0 = gate disabled
    uint16_t _pos_segments;              // position segments seen so far
    uint16_t _failure_segment;           // segment that tripped the gate
```

- [ ] **Step 4: 改 ShowStreamReader.cpp**

构造函数加：

```cpp
    _have_last_pos = false;
    _last_light_buf = 2;
    _last_event_buf = 2;
    _last_light_t_ms = 0;
    _last_event_t_ms = 0;
    _max_speed_mms = 0;
    _pos_segments = 0;
    _failure_segment = 0;
```

`load_and_verify` 的 pass 2 之前（`_expected_pos = ...` 之前）加：

```cpp
    // structural checks restart for every load (a failure leaves the
    // reader unusable until the next load_and_verify, as before)
    _have_last_pos = false;
    _last_light_buf = 2;
    _last_event_buf = 2;
    _pos_segments = 0;
    _failure_segment = 0;
```

`refill_block` 里 `EVENT_POSITION` 分支整体替换为：

```cpp
                if (type == ShowFile::EVENT_POSITION) {
                    // spec 6.6.1: strictly increasing t_ms
                    if (_have_last_pos && pf.t_ms <= _last_pos.t_ms) {
                        _failure = ShowFileParser::Failure::BAD_TIME_ORDER;
                        return -3;
                    }
                    // spec 6.6.2: the very first position frame is at t == 0
                    if (!_have_last_pos && pf.t_ms != 0) {
                        _failure = ShowFileParser::Failure::BAD_FIRST_FRAME;
                        return -4;
                    }
                    // spec 6.6.3: implied speed over the segment
                    if (_have_last_pos) {
                        _pos_segments++;
                        if (_max_speed_mms > 0) {
                            const float dx = (float)(pf.x_mm - _last_pos.x_mm);
                            const float dy = (float)(pf.y_mm - _last_pos.y_mm);
                            const float dz = (float)(pf.z_mm - _last_pos.z_mm);
                            const float dt_s = (float)(pf.t_ms - _last_pos.t_ms) * 0.001f;
                            const float speed_mms = sqrtf(dx * dx + dy * dy + dz * dz) / dt_s;
                            if (speed_mms > (float)_max_speed_mms) {
                                _failure = ShowFileParser::Failure::BAD_SPEED;
                                _failure_segment = _pos_segments;
                                return -5;
                            }
                        }
                    }
                    _last_pos = pf;
                    _have_last_pos = true;
                    _block[buf][_block_count[buf]] = pf;
                    _block_count[buf]++;
                    _pos_filled++;
                    _last_pos_t_ms = pf.t_ms;
                } else if (type == ShowFile::EVENT_LIGHT) {
                    // spec 6.6.1 also applies to the light track (5.3.4/6.5:
                    // strictly increasing within the stream)
                    if (_last_light_buf != 2 && le.t_ms <= _last_light_t_ms) {
                        _failure = ShowFileParser::Failure::BAD_TIME_ORDER;
                        return -3;
                    }
                    _last_light_t_ms = le.t_ms;
                    _last_light_buf = buf;
                    if (_light_count[buf] < SHOW_STREAM_WINDOW_FRAMES) {
                        _light[buf][_light_count[buf]] = le;
                        _light_count[buf]++;
                    }
                } else if (type == ShowFile::EVENT_ACTION) {
                    if (_last_event_buf != 2 && ev.t_ms <= _last_event_t_ms) {
                        _failure = ShowFileParser::Failure::BAD_TIME_ORDER;
                        return -3;
                    }
                    _last_event_t_ms = ev.t_ms;
                    _last_event_buf = buf;
                    if (_event_count[buf] < SHOW_STREAM_WINDOW_FRAMES) {
                        _event[buf][_event_count[buf]] = ev;
                        _event_count[buf]++;
                    }
                }
```

`load_and_verify` 的 pass 2 失败分支改为按 `-r` 上报（把 `refill_block` 的返回码映射到 `_failure`）：

```cpp
    const int8_t r = refill_block(0);
    if (r < 0) {
        // the failure was set by the check that rejected the frame; a plain
        // unparseable frame is a corrupt/unknown event
        if (_failure == ShowFileParser::Failure::NONE) {
            _failure = ShowFileParser::Failure::UNKNOWN_EVENT;
        }
        src.close();
        return false;
    }
    if (_block_count[0] == 0) {
        _failure = ShowFileParser::Failure::UNKNOWN_EVENT;
        src.close();
        return false;
    }
```

- [ ] **Step 5: 跑测试确认通过**

Run: `cd /home/goalizc/ardupilot && ./waf --targets tests/test_show_stream_reader && ./build/sitl/tests/test_show_stream_reader`
Expected: `[  PASSED  ] 23 tests.`（Task 5 后 14 + 本任务 9），0 fail。

- [ ] **Step 6: 加参数并把闸门接上（`AC_ShowManager`）**

`libraries/AC_ShowManager/AC_ShowManager.h`：在 `_vel_ff_gain`（`:194`）之后加成员：

```cpp
    AP_Float _max_speed_mps;        // load-time implied-speed gate (m/s), 0 disables
```

在公共访问器区（`vel_ff_gain()` 之后）加：

```cpp
    float max_speed_mps() const { return _max_speed_mps; }
```

`libraries/AC_ShowManager/AC_ShowManager.cpp`：在 `SHOW_STATUS_HZ`（索引 16）之后、`AP_GROUPEND` 之前**追加**：

```cpp
    // @Param: MAX_SPEED
    // @DisplayName: Show maximum implied speed
    // @Description: Maximum speed in metres per second implied by two adjacent
    //   position samples in the show file. A file whose samples imply a higher
    //   speed is rejected at load time, so a bad or stale choreography cannot be
    //   flown. 0 disables the check. Applies at load time only, not in flight.
    // @Range: 0 40
    // @Increment: 0.5
    // @Units: m/s
    // @User: Advanced
    AP_GROUPINFO("MAX_SPEED", 17, AC_ShowManager, _max_speed_mps, 15.0f),
```

在 `load_from_file()` 的 `_reader.close();` 之前插入闸门设置：

```cpp
    // hand the load-time implied-speed gate to the reader before it starts
    // the frame walk (spec 6.6.3).  mm/s; 0 disables it.
    _reader.set_max_speed_mms((uint32_t)(_max_speed_mps * 1000.0f));
```

`failure_string()` 追加三个 case（在 `BAD_FRAME_COUNT` 的 case 之后）：

```cpp
    case ShowFileParser::Failure::BAD_TIME_ORDER:
        return "timeline not monotonic";
    case ShowFileParser::Failure::BAD_FIRST_FRAME:
        return "first frame not at t=0";
    case ShowFileParser::Failure::BAD_SPEED:
        return "implied speed too high";
```

并把 `BAD_FRAME_COUNT` 的 case 改名（Task 1 已改枚举）：

```cpp
    case ShowFileParser::Failure::BAD_FRAME_COUNT:
        return "bad frame count";
```

再把 `load_from_file()` 的失败上报改为带段号（spec 6.6.3 要求"说明是哪一段"）：

```cpp
    if (!_reader.load_and_verify(_source)) {
        if (_reader.failure() == ShowFileParser::Failure::BAD_SPEED) {
            GCS_SEND_TEXT(MAV_SEVERITY_ERROR, "Show load failed: speed, segment %u",
                          (unsigned)_reader.failure_segment_index());
        } else if (_reader.failure() == ShowFileParser::Failure::BAD_FIRST_FRAME) {
            GCS_SEND_TEXT(MAV_SEVERITY_ERROR, "Show load failed: first frame not at t=0");
        } else {
            GCS_SEND_TEXT(MAV_SEVERITY_ERROR, "Show load failed: %s",
                          failure_string(_reader.failure()));
        }
        return false;
    }
```

- [ ] **Step 7: 编译 Copter（参数与文案闭环）**

Run: `cd /home/goalizc/ardupilot && ./waf copter 2>&1 | tail -3 && ./waf --targets tests/test_show_parser tests/test_show_stream_reader tests/test_show_player tests/test_show_light_player 2>&1 | tail -3`
Expected: 都成功；四个测试二进制分别 `[  PASSED  ] 15/23/12/7 tests.`。

- [ ] **Step 8: 提交（两个子系统 → 两次提交）**

```bash
cd /home/goalizc/ardupilot
git add libraries/AC_ShowManager/ShowStreamReader.h \
        libraries/AC_ShowManager/ShowStreamReader.cpp \
        libraries/AC_ShowManager/tests/test_show_stream_reader.cpp \
        libraries/AC_ShowManager/AC_ShowManager.h \
        libraries/AC_ShowManager/AC_ShowManager.cpp
git commit -m "AC_ShowManager: check time order, first frame and implied speed at load"

# 如果上面这一步里 ArduCopter 也被改了（本步骤没有），必须拆开：
Tools/scripts/check_branch_conventions.py --base-branch 7f93c6b04e
```

Expected: `All checks passed.`

---

### Task 7: 元数据上报与日志（`max_dev_um` + `flags` bit0）

> ⚠️ **D18（T5–T9 审计修订；见 `docs/superpowers/experience/2026-09-13-t5-t9-audit.md`）**
> 1. **units 字符串长度必须等于字段数**，否则 `AP_Logger` 在 SITL 里**直接 PANIC**（未知格式说明符，`AP_Logger.cpp:1410-1413`）。本节写的 `"ss-smmmmmmmm---"` 是 **15** 字符，而格式 `"QQBIffffffffIB"` 是 **14** 字段。正确的是 **`"ss-smmmmmmmmm-"`**（14 字符：`MaxDevUm` 用 `m`，`FileFlags` 用 `-`）。位掩码字符串本身没问题。
> 2. 本节说锚点字符串是 `"Show loaded: %u pos, %u light, %u evt"`——**树里没有这句**，真实的是 `"Show loaded: %u positions, %u lights"`（`AC_ShowManager.cpp:485`）。本节还留了一个未替换的 `...` 占位符。
> 3. 本节声称那条中文 STATUSTEXT 是 **44** 字节——**实测 58 字节**（22 个中文字符）。超过 50 字节会被 `GCS_Common.cpp:2525-2562` 按**字节**切分，可能把 UTF-8 字符劈成两半分产生乱码。要么把文案压到 50 字节以内，要么明确接受切分；**spec §4 记录的字节数同样是错的**，实施时以实测为准。
> 4. 本节 Files 清单**漏了 `ShowStreamReader.h`**：Step 1 需要在这两个访问器**目前并不存在**于 reader 上时，先加 `max_dev_um()`/`flags()` 转发（D11 已记录）。
> 5. 行号引用已位移：`Log.cpp` 的结构体在 **421-435**、`Copter.h` 的声明在 **`:938`**、`mode_show.cpp` 里 `Log_Write_Show` 的调用在 **`:468`**。

**Files:**
- Modify: `libraries/AC_ShowManager/AC_ShowManager.h`（`max_dev_um()`/`file_flags()` 访问器）
- Modify: `libraries/AC_ShowManager/AC_ShowManager.cpp`（`load_from_file` 的 `flags` WARNING + `UNSUPPORTED_VERSION` 文案）
- Modify: `ArduCopter/Copter.h:939`（`Log_Write_Show` 声明）
- Modify: `ArduCopter/Log.cpp:424-461`（`log_Show` 结构体 + `Log_Write_Show` + `:641-657` 的 FMT/字段文档）
- Modify: `ArduCopter/mode_show.cpp:462`（`Log_Write_Show` 调用）

**Interfaces:**
- Consumes: Task 1 的 `ShowFile::FLAG_POSITION_VERIFIED`、`ShowFileParser::max_dev_um()/flags()`；Task 2 的 `ShowStreamReader::max_dev_um()/flags()`。
- Produces：
  - `uint32_t AC_ShowManager::max_dev_um() const`、`uint8_t AC_ShowManager::file_flags() const`
  - `void Copter::Log_Write_Show(uint8_t stage, int32_t elapsed_ms, const Vector3f &target_ned, const Vector3f &actual_ned, float err_xy, float err_z, uint32_t max_dev_um, uint8_t file_flags)`（**追加两个尾部参数**；`SHOW` 日志消息追加 `MaxDevUm`/`FileFlags` 两列 → FMT 串 `"QQBIffffffff"` → `"QQBIffffffffIB"`，单位串与位掩码串同步延长）

- [ ] **Step 1: 加访问器与 `flags` WARNING（`AC_ShowManager`）**

> ⚠️ **D11（执行期修订）**：下面这段用到 `_reader.max_dev_um()` / `_reader.flags()`，但
> **`ShowStreamReader` 上并没有这两个转发访问器**（它们只存在于 `ShowFileParser`）。本任务必须在
> `libraries/AC_ShowManager/ShowStreamReader.h` 的访问器区（`event_count()` 之后、`close()` 之前）
> 先补上这两个一段式转发：
> ```cpp
>     uint32_t max_dev_um() const { return _parser.max_dev_um(); }
>     uint8_t flags() const { return _parser.flags(); }
> ```
> 不加 `frame_count()`——它没有任何消费者。

`AC_ShowManager.h`，在 `segment_count()`（`:50`）之后加：

```cpp
    // file fidelity metadata (spec 6.8): the tool's declared maximum path
    // deviation in micrometres, and the v3 header flags byte
    uint32_t max_dev_um() const { return _reader.max_dev_um(); }
    uint8_t file_flags() const { return _reader.flags(); }
```

`AC_ShowManager.cpp`，在 `load_from_file()` 成功分支的 `GCS_SEND_TEXT(MAV_SEVERITY_INFO, "Show loaded: %u pos, %u light, %u evt", ...)` **之前**插入：

```cpp
    // spec 6.8: a tool that did not declare "verified to epsilon" (flags
    // bit0) is worth a warning, but it is not a reason to refuse the file
    if ((_reader.flags() & ShowFile::FLAG_POSITION_VERIFIED) == 0) {
        GCS_SEND_TEXT(MAV_SEVERITY_WARNING,
                      "Show: file not marked position-verified");
    }
```

并把 `load_from_file()` 里 `_reader.load_and_verify()` 的 `UNSUPPORTED_VERSION` 分支单独给出 spec §4 的文案（在 Task 6 的失败上报之前加一个分支）：

```cpp
    if (!_reader.load_and_verify(_source)) {
        if (_reader.failure() == ShowFileParser::Failure::UNSUPPORTED_VERSION) {
            // spec 4: 49 UTF-8 bytes, within the 50-byte STATUSTEXT budget
            GCS_SEND_TEXT(MAV_SEVERITY_ERROR, "show file version unsupported, regenerate with a v3 tool - v3");
        } else if (_reader.failure() == ShowFileParser::Failure::BAD_SPEED) {
            ...
```

（`...` 处即 Task 6 Step 6 写的 `BAD_SPEED`/`BAD_FIRST_FRAME`/默认三分支，保持原样。）

> **注意**：上面这句英文文案**不是** spec 的原文。spec §4 写的是「舞步文件版本不支持，请用 v3 工具重新生成」（21 个汉字 + ASCII，UTF-8 共 44 字节，同样在 50 字节预算内）。本仓库已有在 C++ 字符串里写中文的先例（`AC_ShowManager.cpp`、`mode.h` 等），所以**按 spec 原文**写：

```cpp
        if (_reader.failure() == ShowFileParser::Failure::UNSUPPORTED_VERSION) {
            // spec 4, verbatim: 44 UTF-8 bytes, inside the 50-byte
            // STATUSTEXT budget.  v1/v2 files are not compatible (HANDOFF.md).
            GCS_SEND_TEXT(MAV_SEVERITY_ERROR, "舞步文件版本不支持，请用 v3 工具重新生成");
        } else if (_reader.failure() == ShowFileParser::Failure::BAD_SPEED) {
```

并把 `load_from_file()` 成功分支的 STATUSTEXT 固定为下面**这一条**（全计划只有这一处装载成功文案；三个计数都要报，因为 v3 把位置/灯光/事件分成了三个计数）：

```cpp
    // The loader success line is a fixed contract (stage 2's SITL tests
    // assert on it): exactly this format string, in this order.  Worst case
    // "Show loaded: 18001 pos, 100 light, 50 evt" is 40 chars, inside the
    // 50-char STATUSTEXT budget.
    GCS_SEND_TEXT(MAV_SEVERITY_INFO, "Show loaded: %u pos, %u light, %u evt",
                  (unsigned)_reader.position_count(),
                  (unsigned)_reader.light_count(),
                  (unsigned)_reader.event_count());
```

Run / Expected:
```bash
cd /home/goalizc/ardupilot && ./waf copter 2>&1 | tail -3
# Expected: 成功
git add libraries/AC_ShowManager/AC_ShowManager.h libraries/AC_ShowManager/AC_ShowManager.cpp
git commit -m "AC_ShowManager: report the show file fidelity metadata"
```

- [ ] **Step 2: 扩 `SHOW` 日志消息（`Copter`）**

`ArduCopter/Log.cpp`，把 `log_Show` 结构体（`:424`-`435`）的末尾加上两个字段：

```cpp
    float    err_xy;        // horizontal tracking error (m)
    float    err_z;         // vertical tracking error (m)
    uint32_t max_dev_um;    // file's declared max path deviation (um), 0 if unknown
    uint8_t  file_flags;    // v3 header flags (bit0 = tool verified to epsilon)
};
```

`Log_Write_Show`（`:438`-`461`）签名与初始化列表：

```cpp
// Write a SHOW periodic telemetry packet (once per control cycle during performance).
// max_dev_um/file_flags come from the loaded show file (spec 6.8) so a log
// can answer "what fidelity did this performance claim, and was it verified".
void Copter::Log_Write_Show(uint8_t stage, int32_t elapsed_ms,
                            const Vector3f &target_ned, const Vector3f &actual_ned,
                            float err_xy, float err_z,
                            uint32_t max_dev_um, uint8_t file_flags)
{
    if (!should_log(MASK_LOG_ANY)) {
        return;
    }
    const struct log_Show pkt {
        LOG_PACKET_HEADER_INIT(LOG_SHOW_MSG),
        time_us         : AP_HAL::micros64(),
        gps_epoch_us    : AP::gps().time_epoch_usec(),
        stage           : stage,
        elapsed_ms      : elapsed_ms,
        target_n        : target_ned.x,
        target_e        : target_ned.y,
        target_d        : target_ned.z,
        actual_n        : actual_ned.x,
        actual_e        : actual_ned.y,
        actual_d        : actual_ned.z,
        err_xy          : err_xy,
        err_z           : err_z,
        max_dev_um      : max_dev_um,
        file_flags      : file_flags
    };
    logger.WriteBlock(&pkt, sizeof(pkt));
}
```

字段文档（`:641`-`657`）追加两行 `@Field`，并把 FMT 行改为：

```cpp
// @Field: ErrZ: Vertical tracking error
// @Field: Dev: Maximum path deviation declared by the show file (um), 0 if the tool did not declare one
// @Field: Flags: Show file header flags (bit0 = the tool verified the position path to the tolerance)

    { LOG_SHOW_MSG, sizeof(log_Show),
      "SHOW", "QQBIffffffffIB", "TimeUS,GpsE,Stage,ElMs,TN,TE,TD,AN,AE,AD,ErrXY,ErrZ,Dev,Flags", "ss-smmmmmmmm--", "F-------------" },
```

> **更正（本行已按最终实现改写）**：上面这行曾写成
> `"TimeUS,GpsEpoch,Stage,ElapsedMs,...,MaxDevUm,FileFlags"` + `"ss-smmmmmmmm---"`，
> 那是错的：单位串比 14 字段的格式串多一个字符，`AP_Logger` 的结构自检会当场 panic，而且
> `Dev` 的值是微米、日志单位表里没有微米 id，标 `m` 会让读数差 1e6。最终行如上：标签改用短名
> （`LS_LABELS_SIZE = 65`，长名会让标签串变成 79），`Dev` 的单位改 `-`（两个单位串都是 14 字符），
> `@Field` 名同步为 `GpsE`/`ElMs`/`Dev`/`Flags` 以通过 `logger_metadata` 检查。

`ArduCopter/Copter.h:939` 的声明同步：

```cpp
    void Log_Write_Show(uint8_t stage, int32_t elapsed_ms, const Vector3f &target_ned, const Vector3f &actual_ned, float err_xy, float err_z, uint32_t max_dev_um, uint8_t file_flags);
```

`ArduCopter/mode_show.cpp:462` 的调用：

```cpp
    copter.Log_Write_Show(copter.show_manager.stage(), (int32_t)show_elapsed_ms,
                          target_ned, actual_ned, err_xy, err_z,
                          copter.show_manager.max_dev_um(),
                          copter.show_manager.file_flags());
```

- [ ] **Step 3: 编译并确认日志结构自检通过**

Run: `cd /home/goalizc/ardupilot && ./waf copter 2>&1 | tail -3`
Expected: 成功。`LOG_PACKET_HEADER` 与 `sizeof(log_Show)` 由 AP_Logger 在启动时按 `log_structure[]` 自检（字段数、单位串、位掩码串长度必须与格式串一致），不一致会在启动时打印 `Failed to find log structure`；**本步骤的验证只能到"编译通过 + 启动 SITL 不报 FMT 错误"**：Run `./build/sitl/bin/arducopter --help >/dev/null && echo ok`（不飞行，只确认二进制可执行）。若要做完整自检，阶段 2 的 SITL 用例会覆盖。

- [ ] **Step 4: 提交（两个子系统 → 两次）**

```bash
cd /home/goalizc/ardupilot
git add ArduCopter/Copter.h ArduCopter/Log.cpp ArduCopter/mode_show.cpp
git commit -m "Copter: log the show file fidelity metadata in the SHOW message"
Tools/scripts/check_branch_conventions.py --base-branch 7f93c6b04e
```
Expected: `All checks passed.`

---

### Task 8: `mode_show.cpp` 事件分发（未知 code 只上报一次）

> ⚠️ **D18（T5–T9 审计修订；见 `docs/superpowers/experience/2026-09-13-t5-t9-audit.md`）**
> 1. 行号已位移：`mode_show.cpp` 里 `_send_play_target();` 在 **`:298`**（本节写 `:295`）；插入点确实在 `if (now_ms - _last_play_ms >= ctrl_interval_ms)` 块内、缩进 12 空格——**缩进是对的，行号不是**。`:250-252` 与 `mode.h:1105` 的引用仍然正确。
> 2. 本节 Interfaces 里对未知事件记录写了三种互不相容的描述（`uint64_t` 位图 / `uint32_t` 计数 / `uint16_t[32]` 数组）。以本节后面代码采用的 **`uint16_t _event_unknown[32]` + `uint8_t _event_unknown_count`** 为准，把那三句统一掉。
> 3. Files 清单漏了 **`AC_ShowManager.h`**（Step 0 要在那里加 `stream_event_view` 转发）。注意该转发**不能是 `const`**——`ShowStreamReader::event_view` 会改 `_event`/`_pending_event`；本节给出的非 const 版本是对的。
> 4. 本节措辞说"`_performing_run` 每 tick 分发"，但插入点在控制频率守卫内，实际是 **`SHOW_CTRL_RATE`（默认 10 Hz）**，事件交付粒度 ≤100 ms。位置是对的（读取器窗口就是在同一块里推进），**措辞夸大了**，改为"每个控制 tick"。

**Files:**
- Modify: `ArduCopter/mode.h`（`ModeShow` 私有成员区，`:1104` 之后）
- Modify: `ArduCopter/mode_show.cpp`（`_performing_start` 复位、`_performing_run` 每 tick 分发、新增 `_handle_event`）

**Interfaces:**
- Consumes: Task 5 的 `ShowStreamReader::event_view(uint32_t, bool (*)(const ShowFile::Event &, void *), void *)`；经 `AC_ShowManager` 暴露的转发——**本任务需要先在 `AC_ShowManager` 加一行转发（`AC_ShowManager:` 提交，见 Step 0）**：
  `void AC_ShowManager::stream_event_view(uint32_t t_ms, bool (*cb)(const ShowFile::Event &, void *), void *arg) { _reader.event_view(t_ms, cb, arg); }`
- Produces: `_event_unknown_mask`（`uint64_t` 位图，记录已上报过的未知 `code`；`code` 是 `uint16_t`，64 位不够覆盖全空间——**用一张"已上报过的 code 计数"就够**：未知 code 只在 `0x0100-0xFFFF` 范围，实测一个舞步里未知 code 种类不会超过 32；本计划用 `uint32_t _event_unknown_count` + `uint16_t _event_unknown[32]` 数组，超过 32 种就只发一条"too many unknown codes"提示）

- [ ] **Step 0: 先在 `AC_ShowManager` 加事件转发（独立 `AC_ShowManager:` 提交）**

`AC_ShowManager.h`，在 `stream_light_view`（`:64`-`66`）之后加：

```cpp
    // deliver every show event that has come due and not been delivered yet
    void stream_event_view(uint32_t t_ms,
                           bool (*cb)(const ShowFile::Event &ev, void *arg),
                           void *arg) {
        _reader.event_view(t_ms, cb, arg);
    }
```

Run / Expected:
```bash
cd /home/goalizc/ardupilot && ./waf --targets tests/test_show_stream_reader && ./build/sitl/tests/test_show_stream_reader
# Expected: [  PASSED  ] 23 tests.
git add libraries/AC_ShowManager/AC_ShowManager.h
git commit -m "AC_ShowManager: expose the show event stream to the mode"
```

- [ ] **Step 1: 加 `ModeShow` 成员**

`ArduCopter/mode.h` 的 `ModeShow` 私有段，在 `ShowLightPlayer _light_player;`（`:1105`）之后加：

```cpp
    // events delivered from the show file during this performance.  Unknown
    // event codes are ignored (the tools own the code space and may be
    // ahead of the firmware), but each distinct code is reported once.
    static const uint8_t EVENT_UNKNOWN_MAX = 32;
    void _handle_event(const ShowFile::Event &ev);
    uint16_t _event_unknown[EVENT_UNKNOWN_MAX];
    uint8_t _event_unknown_count;
    bool _event_unknown_overflow_reported;
```

> `static const uint8_t EVENT_UNKNOWN_MAX = 32;` 在类内声明且被用作数组维度——C++ 允许 `static const` 整型常量作为数组维度（in-class initializer），无需类外定义，因为不会被取地址。**不要**写成 `#define`，也**不要**改成 `static constexpr` 以外的形式（`static constexpr` 亦可）。

- [ ] **Step 2: 在 `_performing_start` 复位事件状态**

`ArduCopter/mode_show.cpp:250-252`（`_last_play_ms`/`_drift_counter`/`_last_light_ms` 之后）加：

```cpp
    _event_unknown_count = 0;
    _event_unknown_overflow_reported = false;
```

- [ ] **Step 3: 在 `_performing_run` 的每个控制 tick 分发事件**

`ArduCopter/mode_show.cpp:295` 的 `_send_play_target();` **之前**插入：

```cpp
            // deliver events that have come due since the last tick.  The
            // reader marks them fired, so each one is delivered exactly once
            // even though the window keeps moving (spec 6.5).
            copter.show_manager.stream_event_view((uint32_t)show_elapsed_ms,
                                                  ModeShow::_event_cb_static, this);
```

并在 `ModeShow` 里加静态回调（`mode_show.cpp` 的 `_send_light()` 之前）：

```cpp
// _event_cb_static - the reader's event callback is a plain function
// pointer, so bounce through this to reach the instance
bool ModeShow::_event_cb_static(const ShowFile::Event &ev, void *arg)
{
    ((ModeShow *)arg)->_handle_event(ev);
    return true;
}

// _handle_event - act on one show event.  v3 has no built-in event actions
// yet: 0x0001-0x00FF is reserved for firmware built-ins and 0x0100-0xFFFF
// belongs to the tools, so everything is currently "unknown", ignored, and
// reported once per distinct code (spec 6.5).
void ModeShow::_handle_event(const ShowFile::Event &ev)
{
    for (uint8_t i = 0; i < _event_unknown_count; i++) {
        if (_event_unknown[i] == ev.code) {
            return;     // already reported this code once
        }
    }
    if (_event_unknown_count < EVENT_UNKNOWN_MAX) {
        _event_unknown[_event_unknown_count++] = ev.code;
        GCS_SEND_TEXT(MAV_SEVERITY_WARNING, "Show: unknown event code %u",
                      (unsigned)ev.code);
    } else if (!_event_unknown_overflow_reported) {
        _event_unknown_overflow_reported = true;
        GCS_SEND_TEXT(MAV_SEVERITY_WARNING, "Show: too many unknown event codes");
    }
}
```

`mode.h` 的 `ModeShow` 里同步声明静态回调（与 `_handle_event` 放在一起）：

```cpp
    static bool _event_cb_static(const ShowFile::Event &ev, void *arg);
```

- [ ] **Step 4: 编译 Copter**

Run: `cd /home/goalizc/ardupilot && ./waf copter 2>&1 | tail -3`
Expected: 成功。

- [ ] **Step 5: 提交（只含 Copter）**

```bash
cd /home/goalizc/ardupilot
git add ArduCopter/mode.h ArduCopter/mode_show.cpp
git commit -m "Copter: dispatch show events and ignore unknown codes once"
```

---

### Task 9: 全套回归 + 验收

> ⚠️ **D18（T5–T9 审计修订；见 `docs/superpowers/experience/2026-09-13-t5-t9-audit.md`）**
> 验收表里的用例数已过时：`test_show_stream_reader` 写 D18 时是 **12**（T5 后 16、T6 后 25，本节写 23），
> **阶段 1 收尾时的实测值是 52**；`test_show_player` 写 D18 时是 **17**（本节写 12，已按实测改）；
> `test_show_parser` 15 与 `test_show_light_player` 7 是对的。
> 本步自己的要求（"**如实记录实际数字**，不要照抄上表"）就是唯一救命的条款——**以实际跑出来的输出为准**，
> 表格里的绝对值一律视为过时。Task 6 的 L3532 那份 `15/23/12/7` 同样有两处错，一并按实际数字处理。

**Files:**
- 无新增文件；只有验证命令与结果记录

**Interfaces:**
- Consumes: Task 1–8 的全部产物。
- Produces: 一份**可复核的验收输出**（写在本次会话的报告里，不新增文档文件）。

- [ ] **Step 1: 全量单测（CI 等价）**

Run:
```bash
cd /home/goalizc/ardupilot
./waf tests 2>&1 | tail -3
./Tools/autotest/autotest.py build.unit_tests run.unit_tests 2>&1 | tail -20
```
Expected: 无编译错误；四个 SHOW 二进制各自：

| 二进制 | 用例数 |
|---|---|
| `build/sitl/tests/test_show_parser` | 15 |
| `build/sitl/tests/test_show_stream_reader` | 52 |
| `build/sitl/tests/test_show_player` | 17 |
| `build/sitl/tests/test_show_light_player` | 7 |
| `build/sitl/tests/test_show_protocol` | 现有数量（未改动） |
| `build/sitl/tests/test_show_time` | 现有数量（未改动） |

逐个直接跑一遍并记录实际打印的 `[  PASSED  ] N tests.`：

```bash
for t in test_show_parser test_show_stream_reader test_show_player test_show_light_player test_show_protocol test_show_time; do
  printf '%-32s ' "$t"; ./build/sitl/tests/$t 2>&1 | grep -E '\[  (PASSED|FAILED)  \]' | tail -1
done
```
Expected: 六行全部 `PASSED`，无 `FAILED`。**如实记录实际数字**，不要照抄上表。

- [ ] **Step 2: 编译 Copter（含 MODE_SHOW 关闭的变体）**

Run:
```bash
cd /home/goalizc/ardupilot
./waf copter 2>&1 | tail -3
./waf configure --board sitl --disable-CAN ... 2>/dev/null || true
# MODE_SHOW 关闭时必须仍能编译（守卫完整性）
python3 - <<'EOF'
# 确认 mode_show.cpp 的两端守卫都还在
import re, pathlib
p = pathlib.Path('ArduCopter/mode_show.cpp').read_text()
assert p.lstrip().startswith('#include "Copter.h"'), 'unexpected file start'
assert '#if MODE_SHOW_ENABLED' in p, 'MODE_SHOW_ENABLED guard removed'
assert p.rstrip().splitlines()[-1].startswith('#endif'), 'guard end removed'
print('mode_show guards OK')
EOF
```
Expected: `./waf copter` 成功；`mode_show guards OK`。**注意**：不要真的改 `build_options.py` 去关 `MODE_SHOW`；上面只是静态确认守卫完整，因为 `./waf` 重新配置会破坏当前 build 目录状态。

- [ ] **Step 3: 确认 SITL 的 SHOW 用例**仍红**，并记录原因（这是预期的，不是失败）**

Run:
```bash
cd /home/goalizc/ardupilot
Tools/autotest/autotest.py build.Copter test.Copter.test_show_trajectory 2>&1 | tail -12
# 若 autotest 因试图写工作区外的 buildlogs 目录而直接退出，按阶段 0 计划的做法加
# BUILDLOGS=<一个真实存在且可写的目录>（先 ls 确认，不要照抄路径）
```
Expected: **FAILED**，且失败原因变为"文件加载失败"（`UNSUPPORTED_VERSION`）而不是阶段 1 之前的 `End position error 5.30 m exceeds 2.0 m`——因为 `Tools/autotest/arducopter.py::_build_show_file` 仍写 v2 字节。**把实际输出抄进报告**，并写明：该用例的转绿属阶段 2（v3 生成器 + 夹具轴向修正），本计划的验收不依赖它。**不要**为了让这条绿而去改 `Tools/autotest/**`。

- [ ] **Step 4: 分支提交规范检查**

Run:
```bash
cd /home/goalizc/ardupilot
python3 Tools/scripts/check_branch_conventions.py --base-branch 7f93c6b04e
git log --oneline 7f93c6b04e..HEAD
```
Expected: `All checks passed.`；提交列表形如：

```
AC_ShowManager: parse the v3 show file format
AC_ShowManager: stream the v3 show file with a named max frame size
AC_ShowManager: derive the show velocity feedforward on board
AC_ShowManager: convert an interpolated show position to a global location
Copter: use the derived show feedforward and stop commanding show yaw
AC_ShowManager: linearly interpolate the show light track
AC_ShowManager: deliver each show event exactly once across windows
AC_ShowManager: check time order, first frame and implied speed at load
AC_ShowManager: report the show file fidelity metadata
Copter: log the show file fidelity metadata in the SHOW message
AC_ShowManager: expose the show event stream to the mode
Copter: dispatch show events and ignore unknown codes once
```

**没有一次提交同时碰 `libraries/AC_ShowManager/**` 与 `ArduCopter/**`**；每次提交的首行都带子系统前缀。

- [ ] **Step 5: 不提交任何东西**

本任务只产出验证输出。若上一步发现提交规范问题，用 `Tools/gittools/git-subsystems-split` 修正，**不要**新增"修正提交"以外的杂项提交。

---

## 执行顺序与依赖

```
T1 (格式+解析器 + 库内机械迁移，一次原子 AC_ShowManager 提交)
 ├─ T1b (mode_show.cpp 机械适配 v3 类型，Copter 提交)  ← D1 新增
 └─ T2 (reader 尺寸/具名常量 + D5 损坏判据)
     ├─ T3 (player 位置+派生FF) ──> T3b (mode_show 接上派生速度)
     ├─ T4 (灯光线性插值)   [T4 之后需重编 copter]
     ├─ T5 (事件一次)
     │   └─ T6 (三道校验 + SHOW_MAX_SPEED)
     │       └─ T7 (元数据/日志)
     │           └─ T8 (事件分发)
     └───────────────────────────> T9 (回归验收)
```

- **T1 是一次原子翻转**（D1）：`./waf --targets tests/...` 链接整个 `ap` 静态库，所以只改解析器
  会让提交后的树完全编不过；T1 因此同时机械迁移库内其余源码与三个 v2 夹具，提交后 `./waf tests`
  原生可编译（D1 之前计划的"T1/T2/T3/T4 各自编不过"中间态已作废）。
- T1 与 T1b 必须相邻（T1 删 `ShowFile::Keyframe`、T1b 修 `mode_show.cpp` 的引用），但**必须是两次
  提交**（两个子系统，仓库规则禁止合并）。于是 `./waf copter` 有**一个提交宽**的窗口编不过——
  这是"一次提交只碰一个子系统"强制的，不是可以消除的中间态。
- T2 依赖 T1；**D10** 之后 T2 的范围是"核对 + 补两个缺失用例（`RejectsV2File`/`RejectsCorruptFrame`）+ D9 具名常量"，
  D5 的判据本身已由 T1 落在 `ShowStreamReader.cpp:282-288`，T2 只补它的测试。
- T3 与 T3b 必须相邻（T3 改签名、T3b 修调用点），但**必须是两次提交**（两个子系统）。
- T3b 的"新增 `PositionFrame` 版 `show_to_global_location` 重载"已由 T1 的机械迁移完成（D1）。
- T5 依赖 T2 的 `_pending_light` 迁移范式，T6 依赖 T2 的 `_last_pos`（`ShowFile::PositionFrame`，
  不是本节历史代码块里写的 `_last_pos_t_ms`——该成员在本树里不存在，D18 已记录这一处偏差，本节按真实成员名更正）/`refill_block` 结构。
- T7 依赖 T1 的 `max_dev_um`/`flags` 解析与 T2 的 reader 访问器。
- T8 依赖 T5 的 `event_view` 与 T6 的 reader 稳定性（事件数组容量沿用 `SHOW_STREAM_WINDOW_FRAMES` 那一套规则）。
- T9 在全部之后。

## 本计划不覆盖的部分

| 内容 | spec 章节 | 归属 | 后果 |
|---|---|---|---|
| 容差采样器（ε 定义与二分采样） | §5 | 阶段 2 | 阶段 1 无法生成 v3 文件，只能用测试内构造的字节 |
| 三个写入端升 v3（`make_showset.js` 补 CRC、`gen_show.py`、`arducopter.py::_build_show_file` 修 z/x 语义） | §4 | 阶段 2 | **SITL `test_show_trajectory` 等在阶段 1 后仍红**（原因从 D1 变成 `UNSUPPORTED_VERSION`） |
| GCS `showlib.js` 只接受 3、校验 CRC、去掉假 v1 兼容（D4） | §4 | 阶段 2 | GCS 仍读旧格式 |
| 黄金文件三方断言 | §8.5 | 阶段 2 | 阶段 1 只用 Task 1 的 `CrcAlgorithmIsReflected0xEDB88320` 与 `CrcSpanIs36To40Not32To36` 钉住固件侧的算法与区间 |
| 请求流水线、断点续传、分级重试、并发调度 | §7.3 | 阶段 3 | — |
| `CalcFileCRC32` 跳过未变文件 | §7.4 | 阶段 3 | 见下方"工具交互" |
| `SHOW_CTRL_RATE` 默认值实验（10/25/50 Hz） | §6.7 | 阶段 2 之后 | 默认值保持 10 Hz，本计划不改 |
| 尾部一致性（末样本 `t >= duration_ms`） | §5.3.3 | 工具端+GCS | 固件流式读取不 seek 到文件尾，spec §6.6 明确不做 |

### 与 `CalcFileCRC32`/FTP/工具链的交互（仅作背景，不是阶段 1 的工作）

- 固件存进文件的 CRC 覆盖 `[4,36) ∪ [40,EOF)`，而 FTP 的 `FTP_OP::CalcFileCRC32`（`libraries/GCS_MAVLink/GCS_FTP.cpp:546-568`）调用的是 `AP::FS().crc32()`（`libraries/AP_Filesystem/AP_Filesystem.cpp:391-419` → `crc_crc32`，`libraries/AP_Math/crc.cpp:362`），**覆盖整个文件**。两者**多项式/初值/无最终异或相同**，只有区间不同。
- CRC32 对"跳过若干字节"是线性的：`crc_skip(crc, X) = crc ^ crc32(0, X)`（因为 `crc_crc32(crc, X) = crc ^ crc32(0, X)`，字节更新在寄存器上只有异或与移位，无最终异或）。所以阶段 3 可以这样用 FTP 的整文件 CRC 换算出文件内存储的 CRC，而**不需要新增任何格式字段**：
  `crc_show = crc_file ^ crc32(0, magic[4]) ^ crc32(0, stored_crc_bytes[4])`，其中 `stored_crc_bytes` 取机上文件头部 4 字节。已算得 `crc32(0, "SHOW") = 0x25dfeba9`（本计划的 Task 1 里没有钉这个值；阶段 3 要加一条单测钉住它）。
- 阶段 1 **只**把 `ShowFile.h` 的注释写清楚"存储的 CRC ≠ FTP 的整文件 CRC"，不实现任何换算。

## Self-Review

**1. spec 覆盖核对（§3 / §6 / §8.2 / §8.3 逐条）**

| spec 要求 | 落位 |
|---|---|
| §3 头 36B、`HEADER_SIZE=36`、`CRC_OFFSET=32`、`MAX_DEV_OFFSET=24`、段表 40 | Task 1 Step 3/5（`HeaderIs36BytesAndSegmentTableStartsAt40`）+ Step 5b 复核清单 |
| §3 CRC 区间 `[4,36) ∪ [40,EOF)`、反射多项式、无最终异或 | Task 1 Step 5 `crc_accumulate` + `CrcSkipsMagicAndStoredCrcField` / `CrcIgnoresStoredCrcValue` / `CrcSpanIs36To40Not32To36` / `CrcAlgorithmIsReflected0xEDB88320` |
| §3 帧 17/8/13 | Task 1 Step 3 常量 + `FrameLengthConstants`/`ParsesAllThreeFrameTypes` |
| §3 `SHOW_MAX_FRAME_SIZE=17` 取代写死的 25 | Task 1 Step 3 + Task 2 Step 4（`refill_block` 用该常量） + `RejectsCorruptFrame` |
| §3 计数不变式 `frame_count == pos+light+event` → `BAD_FRAME_COUNT` | Task 1 Step 5 + `RejectsBadFrameCount` |
| §3.2 `Segment{char name[4]}` + `static_assert(sizeof==12)` | Task 1 Step 3/4/5 + `HeaderIs36BytesAndSegmentTableStartsAt40` |
| §3.2 固件只跳过段表 | Task 2 Step 4 `skip_header` = `SEGMENT_TABLE_OFFSET + count*SEGMENT_SIZE` |
| §3.3 新增 `max_dev_um`（u32，头内 24..27 / 绝对 28..31） | Task 1 Step 3/5 + Step 5b 复核清单（已由 spec 修订 `a0950cf467` 裁决为 36 字节头） |
| §4 只接受 v3、`UNSUPPORTED_VERSION` + 中文文案 | Task 2 `RejectsV2File` + Task 7 Step 1 |
| §6.0 读取路径不变 | Task 2 明确"窗口/锚点/跨块/IO 线程全部保持"，只改常量与视图类型 |
| §6.1 位置线性插值、去 vel/yaw | Task 3（`PositionFrame` 无 vel/yaw；`evaluate` 只剩位置+派生速度） |
| §6.2 派生 FF、末段后 0、与位置同变换 | Task 3 Step 4 + `FeedforwardIsZeroAfterLastFrame`/`FeedforwardIsConstantWithinASegmentAndChangesBetween`/`PositionAndVelocityShareOneTransform`；Task 3b Step 1 在消费端用同一条 `show_xy_to_north_east` |
| §6.3 `use_yaw=false`、删 `yaw_rad` | Task **1b**（机械：类型替换 + `use_yaw=false` + FF 暂置 0）与 Task 3b（把派生速度接回；`use_yaw` 仍为 false） |
| §6.4 灯光线性插值、首帧前灭、末帧后保持 | Task 4 Step 4 + `InterpolatesLinearlyBetweenFrames`/`HoldsLastColourAfterLastFrame`/`BeforeFirstFrameIsOff` |
| §6.5 事件类型化、code 空间、触发一次、跨窗口、未知 code 忽略且只上报一次 | Task 1（code 0 拒绝 + 常量）、Task 5（交付一次/跨窗口）、Task 8（未知 code 上报一次）；spec §8.3 的"跨块只触发一次"单测 = Task 5 的 `FiredStateSurvivesWindowSwitch` |
| §6.6 三道载入期校验 | Task 6（`RejectsNonMonotonicPositionTimes`/`RejectsRepeatedPositionTime`/`RejectsNonMonotonicLightTimes`/`RejectsFirstPositionFrameNotAtZero`/`AcceptsFirstLightFrameNotAtZero`/4 条速度门） |
| §6.6 末样本 `t >= duration_ms` 不做 | 明确列在"本计划不覆盖"，理由按 spec 原文 |
| §6.7 不改 `SHOW_CTRL_RATE` 默认值 | Global Constraints 明文禁止；Task 6 只**追加** `MAX_SPEED`（索引 17） |
| §6.8 `max_dev_um`/`flags` 记入 SHOW 日志 + bit0 WARNING | Task 7（`log_Show` 扩两列 + WARNING） |
| §8.2 解析层全部用例（magic/version/计数/CRC 含负向/未知类型/截断/非单调/首帧非 0/段表跳过 + `static_assert`） | Task 1（前六项 + 段表/断言）与 Task 6（非单调、首帧非 0 在 reader 层，因为它们是**流式增量**校验，parser 不持有文件尾） |
| §8.3 播放层（位置插值/钳制、派生 FF 含末段 0 与段内恒定、灯光三项、跨块事件一次） | Task 3、Task 4、Task 5 |
| §8.4 端到端几何 `test_show_trajectory` 回绿 | **阶段 2**（本计划不在 `Tools/autotest/**` 里动一个字），Task 9 Step 3 要求记录其仍红与原因 |

**2. 占位符扫描**：本计划中**没有** "add validation"/"similar to Task N"/"TBD"/"implement later"，也**没有**"看起来像代码但不是最终代码"的陷阱段——每一段代码块都是可直接粘贴的最终版本。Task 1 Step 5b 是**复核清单**（`max_dev_um` 的字节位置已由 spec 修订 `a0950cf467` 裁决为 36 字节头内的 u32），不含任何待填空白。

**3. 两处**刻意**的覆盖缺口（已如实记录，不是遗漏）**：
- **`frame_count` 只做不变式检查，不做"实际吐出帧数 == `frame_count`"的核对**。v3 头部同时有这个总数与三个分项，`frame_count == position + light + event` 由 Task 1 校验；但流式读取器**没有**逐个累加实际解析出的帧数去核对该总数（v2 的 `_eof_premature` 只比对 `_pos_filled < _expected_pos`，即分项 `position_count`）。这意味着一个"分项计数与实际帧数不符、但 `frame_count` 与分项和自洽"的文件不会被拒绝——而 `_eof_premature` 会在位置分项不符时报"提前 EOF → 耗尽 → LAND"。**若要求更强的完整性网**，在 Task 2 的 `refill_block` 里加一个 `_frames_filled` 累加器并保留 `_expected_frames = _parser.frame_count()`，在 EOF 分支同时比对两者；本计划**不加**，因为 spec §6.6 只点名了三道校验，且 CRC 已经覆盖了截断的最常见形态。
- **窗口切换时锚点帧不重复做单调/速度校验**。`position_view()` 把上一块的末帧当锚点前插给播放器，而 `refill_block` 的单调与速度门只检查本块内的相邻帧对。所以"跨块边界的那一段"是由本块的首帧与新块的首帧比对完成的（`_last_pos` 跨块保留），锚点帧本身**不再重查一遍**。这是正确的（同一次比对不会做两遍），但**跨块段的速度门是在**新块的第一帧**上报的**，`failure_segment_index()` 因而可能比直觉大 1；T6 的 `SpeedGateRejectsAnImpliedSpeedOverTheLimit` 只覆盖块内场景，跨块场景没有单测。若要做，把该用例的 `n_pos` 设成 `SHOW_STREAM_WINDOW_FRAMES + 2` 并在第 `SHOW_STREAM_WINDOW_FRAMES` 段塞一个超速样本即可——**本计划不写**，因为硬造"跨块超速"需要一个刻意违反速度门的 128 帧夹具，收益低于其维护成本。
  （**2026-09-13 补记**：读到这里请区分两个"跨块"用例。`test_show_stream_reader.cpp` 里已有
  `RejectsATimeOrderViolationInALaterBlock`（:1789）与 `RejectsASpeedViolationInALaterBlock`
  （:1807），但它们打的是**载入期的整文件结构走查**（`load_and_verify()` 的 pass 2），不是**播放中
  `refill_block` 的增量速度门**。本段说的是后者，结论不变：后者仍无单测。）


**4. 类型/命名一致性**：`ShowFile::PositionFrame`（`t_ms/x_mm/y_mm/z_mm`）、`LightEvent`（`t_ms/r/g/b/fired`）、`Event`（`t_ms/code/p1/p2/p3/fired`）、`Segment`（`name[4]/start_ms/end_ms`）在 T1 定义后**每个任务逐字复用**；`ShowPlayer::evaluate(uint32_t, PositionFrame&, Vector3f&)` 在 T3 定义、T3b 调用；`ShowStreamReader::position_view/light_view/event_view/set_max_speed_mms/failure_segment_index` 在 T2/T5/T6 定义、T6/T8 消费；`AC_ShowManager::show_to_global_location(PositionFrame, Location)` 在 **Task 1 的机械迁移**里定型（原 v2 签名 `Keyframe` 只是改了形参名，见 D1）、T1b/T3b 调用；`Log_Write_Show(...)` 在 T7 一次性改签名与三处（`Copter.h`/`Log.cpp`/`mode_show.cpp`）同步。`Keyframe`/`keyframe_count()` 这两个 v2 名字**在本计划中全部消失**（被 `PositionFrame`/`position_count()` 取代）——`git grep keyframe` 在 **T1 提交后**就只剩 `Tools/**`（阶段 2 的范围）。

**5. 已知风险与处置**：
- **`max_dev_um` 偏移**（原 spec 内部不一致）：**已裁决**——spec 修订 `a0950cf467` 定为 36 字节头、`max_dev_um` 占完整 u32（绝对 28..31）、`crc32` 在 32..35（头内）、段表起点 40、CRC 区间 `[4,36) ∪ [40,EOF)`。Task 1 Step 5b 因此从"待裁决"改为"复核清单"；残留风险只是**实施时手滑写回旧值**（32/28/36），该步骤用三条不会编译报错的核对点专门防它。
- ~~`test_show_stream_reader.cpp` 在 T1 之后、T2 之前**编译不过**~~ **（D1 修订已作废此风险）**：T1 现在是
  一次原子翻转（含库内机械迁移），提交后 `./waf tests` 原生可编译，不再存在"只有 3 个测试文件报错"的
  中间态，也不再需要"把机械修正并进 T1"的备选。**残留风险**改成两条更窄的：① 迁移后的三个夹具
  仍可能有**语义**失败用例，T1 Step 7 要求逐条列出并归到后续任务；② `./waf copter` 在 T1 与 T1b 之间
  **一个提交宽**编不过（`ShowFile::Keyframe` 被删而 `mode_show.cpp` 属另一子系统），这是仓库
  "一次提交只碰一个子系统"强制的。
- **`ModeShow` 在阶段 1 完全没有运行级验证**（T1b 评审指出）：`ArduCopter/**` 不参与 `./waf tests`，
  而 SITL 的 SHOW 用例要到阶段 2 生成 v3 文件后才可能跑（阶段 1 它们仍红且原因是 `UNSUPPORTED_VERSION`）。
  所以 T1b/T3b/T8 对 `mode_show.cpp` 的改动只有**编译级 + 评审级**验证，v3 固件路径的**首次运行级验证
  发生在阶段 2**。这不是可以在这里补上的缺口（没有可用的夹具），但必须写进阶段 1 的验收语与给用户的
  交付说明：**阶段 1 结束时"固件能飞 v3 舞步"这件事尚未被任何运行时测试证明**。
- SITL SHOW 用例仍红：T9 Step 3 要求把真实输出抄进报告，并明确"不许为了让它们绿而改 `Tools/autotest/**`"。
- `log_Show` 加列只做到"编译 + 结构串自检"级验证（没有 C++ 单测覆盖 AP_Logger 的 FMT 自检）：T7 Step 3 明写验证边界与阶段 2 的补测。
- 事件/灯光的窗口容量沿用 `SHOW_STREAM_WINDOW_FRAMES`：若某个 v3 文件在 128 个位置帧的跨度内塞进多于 128 个灯光或事件帧，超出部分被静默丢弃（与 v2 的灯光行为一致，spec §6.0 要求读取路径不变）。**未加新常量**是刻意的决定（避免第二个可调参数），已写在 T5 的 Interfaces 里；若将来实测撞到，再引入一个独立的 `SHOW_MAX_EVENTS` 具名常量处理（不要在 T5 里预先加一个未被任何测试或文件驱动的常量）。

## 执行期修订记录（Task 1 实施时发现，全部已回写进本计划）

| 编号 | 发现 | 性质 | 处置 |
|---|---|---|---|
| **D1** | `./waf --targets tests/...` 链接整个 `ap` 静态库，而库内 `ShowStreamReader/ShowPlayer/ShowLightPlayer/AC_ShowManager` 与三个测试夹具仍用 v2 类型 → 只改 4 个文件的 T1 会让提交后的树**完全编不过** | **计划缺陷**（本计划原假设"只有 3 个测试文件报错"） | 用户裁决**方案 A**：T1 扩展为**原子翻转**（+机械迁移 7 个文件），新增 **Task 1b** 修 `mode_show.cpp`；T3b 的 Step 0（新增重载）作废 |
| **D2** | 原 Step 5b 表把 `reserved`（绝对 33..35）写成"不参与 CRC" | 计划文字错误（与 spec §3 的 `[4,36)` 矛盾） | 改为"**参与** CRC"（33..35 < 36） |
| **D3** | Step 1 夹具草稿的头部前缀漏了 4 字节 `max_dev_um` 槽（段表落在 36 而不是 40） | 计划文字错误（与自身 Step 5b/spec §3.3 矛盾） | 以落库的 `test_show_parser.cpp` 为准；草稿处已加警示 |
| **D4** | Step 1 夹具的 `Builder(..., uint8_t flags)` 触发 `-Werror=shadow` | 计划文字错误（编译不过） | 形参改名 `flags_in`；草稿处已加警示 |
| **D5** | `parse_event` 里 `end - p < SHOW_MAX_FRAME_SIZE` 的前置闸门会**误拒**缓冲末尾的合法 13 字节 EVENT | 计划设计错误（判据放错了层） | 从 `parse_event` 删除；**该判据归读取端**，作为 Task 2 Step 4 的必做项（已写入 Task 2 的 Interfaces 与 Step 4） |
| **D6** | CRC 算法钉死用例把 `"ABCD"` 喂在文件偏移 0，而 `crc_accumulate` 跳过 `[0,4)` → 期望值退化为 0 | 计划文字错误（测试自欺） | 改到偏移 ≥ 4，期望 `0xfa53ffb9`（控制器独立复核过该值） |
| **D7** | 任务描述要求 `static_assert(sizeof(PositionFrame)==17/LightEvent==8/Event==13)` | 计划文字错误（内存尺寸是 16/8/16，断言不可能成立） | 删除；只保留 `static_assert(sizeof(Segment)==12)` |
| **D8** | Task 1 Step 5 的 `parse_header` 代码里有"段表必须落在缓冲内"的检查，而唯一生产调用者只递进 40 字节 → **任何 `segment_count >= 1` 的 v3 文件都被误判 `TRUNCATED`**（v2 无此检查，属回归） | **计划设计错误**（代码块自身与 `ShowFileParser.h` 注释声明的契约矛盾；评审给出 Critical） | 删除该检查；`ShowFileParser.h` 的契约（"data must hold at least the header; 段表由读取端跳过"）是正确的一方。新增 `segment_count==1` 的**读取层**用例（既有夹具全是 0，正是漏检原因）与"段表被截断仍须拒绝"用例；代码块处已加警示 |
| **D9** | `ShowStreamReader::skip_header()` 里段表尺寸写死 `* 12` | 计划文字/实现遗漏（阶段 2 才清理具名常量） | 归 **Task 2** Step 4（与 D5 同批），本阶段内换成 `ShowFile::SEGMENT_SIZE` |
| **D10** | Task 2 的范围被 D1 的原子翻转**吃掉大半**：reader 的 v3 类型/访问器/`SHOW_MAX_FRAME_SIZE` 引用、以及 D5 的损坏判据（现 `ShowStreamReader.cpp:282-288`）都已在提交树里；reader 夹具也已是 v3（10 个用例）。若照旧 brief 的"整体替换测试文件"代码块执行，会**删掉 T1 修复波次新增的两个段表用例**（它们钉住刚修掉的 Critical） | **计划范围失效 + 危险的自相矛盾** | Task 2 重定为：① 追加两个**确实缺失**的计划点名用例 `RejectsV2File`（spec §4 唯一证明）与 `RejectsCorruptFrame`（钉住已存在却零覆盖的 D5 判据）；② D9 具名常量；③ 核对而非重写。Task 2 标题/Files/Interfaces/Step 1/Step 5/Step 6 全部改写；`_last_pos_t_ms` 从 Task 2 的产出里删除（改由使用它的 Task 6 自己加） |
| **D11** | 计划（含 D10 改写后的 Interfaces）声称 `ShowStreamReader` 有 `frame_count()`/`max_dev_um()`/`flags()` 三个转发访问器，**实际没有**（只在 `ShowFileParser` 上） | **计划文字错误**（Task 2 实施者核实并拒绝照做） | Task 2 的访问器清单删掉这三个；`max_dev_um()`/`flags()` 归**消费它们的 Task 7** 加在 `ShowStreamReader` 上（T7 Step 1 已加显式说明与代码）；`frame_count()` 无消费者，不加 |
| **D12** | `ShowStreamReader.h:128` 把 `refill_block` 的返回值写成"1/0/-1"，漏掉 `-2`（损坏帧，正是 `RejectsCorruptFrame` 钉住的那条路径） | 计划/实现遗留的注释与代码不符（本阶段明令禁止的缺陷类） | 归 **Task 2** 修正（该函数正是本任务新覆盖的），无行为改动 |
| **D13** | Task 3 的"整体替换 `ShowPlayer.{h,cpp}` 与 `test_show_player.cpp`"同样写于原子翻转之前：`ShowPlayer` 已被 T1 迁移为"只输出位置"（并被修复波次校正了措辞），本任务真实增量只剩"加派生段速度出参"；而"整体替换测试"会**删掉 `ShowCoordinate.RotateNinetyDegrees` 与 `YAxisPointsEast`** 两个既有用例（计划块里没有它们） | **计划范围与新现状重叠 + 会静默删测试** | Task 3 头部加 D13 说明：逐条 diff 后再改、注释保持 "position" 词汇、**替换测试前必须逐个点名消失的用例**并说明其覆盖由谁承担或予以保留（仓库规则：不删弱既有测试除非有记录的理由）；"整体替换"字样改为"清点后替换/改写" |
| **D14** | **通用规则（对 T4–T8 一律适用）**：本计划里所有"整体替换 / 把某段代码替换为"的代码块与行号都是在 Task 1 原子翻转（以及 T1b/修复波次）**之前**写的，而 T1 已经机械改写了这些文件。已核实两处具体影响：① **T4** 的计划测试块有 7 个用例，会替换现有 4 个——其中 `HoldsColorBetweenEvents` **必须**被替换，因为它断言的正是本任务要淘汰的"阶梯保持"语义（这就是仓库要求的"有记录的理由"），其余消失的用例也要逐个点名；② **T3b/T6/T8** 的 `mode_show.cpp` 行号（`:351-399`/`:412-415`/`:436-465`，T6 的 `refill_block` 段落）已因 T1b/T1/T2 的改动**整体位移** | **计划文字与实际代码位置/内容漂移** | 实施每个任务时：**按函数名/上下文定位，不按行号**；替换前逐条 diff；替换测试前逐个点名消失的用例并说明其覆盖归属（与 D13 同一规则）。T4 头部已加该说明 |
| **D15** | Task 3 的计划测试块有**三处不可直接使用**的缺陷：① 用 `EXPECT_EQ` 断言 `float` 等于 0.0f，在本仓库 `-Werror=float-equal` 下编译不过；② `PositionAndVelocityShareOneTransform` 的 `dt_s = 2.0f * 0.001f` 与夹具的 2000 ms 步长**差 1000 倍**，那个版本**永远不可能通过**；③ 计划声称 `ShowPlayer.h` 已包含 `<AP_Math/AP_Math.h>`，实测**没有** | **计划代码块本身的编译/算术错误**（第 ② 项是本计划写出的"永远绿不了"的测试） | 全部由 Task 3 实施时按实际修正（`EXPECT_FLOAT_EQ`、`dt_s = (6000.0f-4000.0f)*0.001f`、补 include）；计划块就地加了 D15 警示并把 `dt_s` 那一行改对，**以提交后的测试文件为准** |
| **D16** | Task 3 Step 4 块里 `ShowPlayer.cpp` 的注释声称"段长 ≥1ms 由载入期严格递增 `t_ms` 校验保证"——**该校验在本阶段的任务 6 才存在**，`BAD_TIME_ORDER` 当时只被声明与映射、无人产生（`ShowLightPlayer.cpp` 同期的注释正好相反地说"nothing in the load path enforces that yet"） | **计划代码块自带的注释/代码不符**（与 Global Constraints 的"只允许留下与代码一致的注释"直接冲突；T3 评审判为 Important 并标 plan-mandated） | 控制器裁决：Global Constraints 更高阶，**改措辞而非废规则**——注释改为"格式要求严格递增 `t_ms`，本播放器依赖该要求且此处不作检查"。计划块已就地改对。另把 `PositionAndVelocityShareOneTransform` 的 `0.5f` 容差收紧到 `1e-6f`（实测偏差 1.19e-07 / 2.98e-07；当时 `0.5f` 允许偏差 ~0.8 m/s 仍通过） |
| **D16b** | T3 评审断言同一处存在"**当前可达**的除零路径"（重复 `t_ms` → `frac` 与三个速度分量非有限），本计划据此一度要求加零长段防御 + 单测。**该断言是错的**（Task 3 实施者证明并被控制器独立复核）：进入括号循环前两端钳制已排除，循环保持 `keyframes[i].t_ms < t_ms` 并在 `keyframes[i+1].t_ms >= t_ms` 处停下 ⇒ **`a.t_ms < t_ms <= b.t_ms` 严格成立**，重复时间戳只会被循环**跳过**、永远不会成为括号对；穷举（长度 2–5、值 0–3）与 40 万条随机含重复轨迹均 0 命中 | **评审的前提错误，控制器裁决继承了它**（"死代码 + 不可能变红的测试"恰是本阶段禁止的） | 防御块与其单测**一并回退**（实测该单测在无 guard 的代码上也通过 ⇒ 断言不了任何东西）。保留注释改措辞与容差收紧。**教训记档**：控制器不得在未独立验证的情况下把评审的"可达性"断言写进裁决 |
| **D17** | **Critical（计划自己写错的单位换算）**：Task 3b 的 Step 1 片段把水平前馈写成 `vn * gain * 0.001f`，而 `show_xy_to_north_east()` 经 `rotate_show_NE_mm()`（`AC_ShowManager.cpp:542-543`，注释 `:537` 明写 "in metres"）**已经**做了 mm→m，所以水平前馈被算成**小 1000 倍**；z 项（原始 mm/s × 0.001）反而是对的 → 速度矢量以垂直为主。**该 bug 被实现者逐字照抄自本计划的片段**，且现有验证（`./waf copter` 编译 + `test_show_player` 14/14）**穿不透它**，因为库内测试止步于变换边界 | **计划片段错误 + 验证手段不足**（评审给出 Critical，并要求修复后必须做**数值**验证） | 修复分两步：① `AC_ShowManager` 新增**可测的静态换算函数** `show_velocity_to_ned_m(orientation_deg, const Vector3f &vel_show_mms, float gain, Vector3f &vel_ned_ms)`（内部走同一条 `show_xy_to_north_east`，水平**不再**乘 0.001，z 取负并乘 0.001），并加单测钉住 "1000 mm/s 正东 → 1 m/s 正东"、"z 向上为正 → NED 向下为负"、以及 gain 生效；② `Copter:` 提交改为调用它。计划片段已就地改为该两步方案 |
| **D18** | **对 Task 5–9 的系统审计**（一次性扫全部代码块：逐个对照 HEAD 的真实签名/成员并自行重算）发现约 20 处缺陷，其中 **10 处会直接编译或运行失败**。举其要者：T5 夹具 `put_position` 参数个数错、`finalise(b,n_pos,0,n_event)` 参数个数错**且 `finalise` 从不回填头里的 `event_count`**（会让 `frame_count == pos+light+event` 不变式不成立、文件一载入即被拒）、T5 要求"替换 `EVENT_ACTION` 分支注释"而**读取器里没有该分支**（事件当前被解析后直接丢弃）；T6 用了不存在的 `_pos_filled`（真实 `_kf_filled`）与 `_last_pos_t_ms`（树里**没有**）、把 `_expected_pos` 当成既有成员（真实 `_expected_kf`）、要求给 `failure_string()` 添加**已经存在**的三个 case（会重复标签）、`start()` 不复位新增的单调状态（第二次 `start()` 误报 `BAD_TIME_ORDER`）、`_failure` 从不清零（复用 reader 报旧原因）；T7 的 **units 字符串 15 字符而格式 14 字段 → `AP_Logger` 在 SITL 直接 PANIC**、锚点字符串在树里不存在、中文 STATUSTEXT 实测 **58** 字节而非计划声称的 44（会被 50 字节切分产生乱码）、Files 清单漏 `ShowStreamReader.h`；T8/T9 行号与用例数过时 | **计划大面积与现状漂移**（D14 的通用规则不足以覆盖，需要逐条具体修订） | 完整报告落库 `docs/superpowers/experience/2026-09-13-t5-t9-audit.md`；**T5/T6/T7/T8/T9 每节头部各加一个 D18 修订块**，逐条给出"计划写法 → 真实签名/成员/正确值"，并要求实施者按符号定位、以实际输出为准。**教训**：代码块式的计划必须把"每个块都对照真实代码核对并自行重算"当成出稿前的必做项——D15/D17/D18 是同一根源的三次实例，逐字照抄计划代码块的代价已经被反复证明 |

**未决**：`./waf copter` 从 T1 到 T1b 之间编不过（一个提交宽），受"一次提交只碰一个子系统"限制，**不可消除**；T1b 已把窗口缩到最小。
