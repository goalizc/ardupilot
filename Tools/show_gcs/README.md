# ShowGCS — 编队灯光表演地面指挥台

ArduPilot SHOW 模式的**唯一地面通信/控制系统**（千架级、近场调试/指挥 + 远场时间线）。
配套固件：本仓库 AC_ShowManager + ArduCopter SHOW 模式（mode 31）。设计规格：
`docs/superpowers/specs/2026-09-05-show-gcs-design.md`（仓库根）。

## 功能总览

- **近场（地面准备/收场）**：链路监控读数、编队点阵/时间线视图、filter（预设+高级）、
  快速分组（Ctrl+1..9 存组 / 1..9 切组）、**就绪报告**（STATUS 位 + GPS/RTK/固件/电量逐车评估）、
  单机**调试面板**（传感器校准、电机测试、参数读写、自检/解锁/重启/模式，两级确认）、
  批量授权 / 设起播 / 急停（命令总线逐车 ACK 回执）。
- **远场（表演中）**：预期时间线视图（链路断开仍显示）。
- 架构分层：主进程做全部 MAVLink 消息处理（UDP 汇聚 / TCP 源 → 状态模型 → 快照+事件 IPC），
  渲染进程零构建原生 JS（ES modules 分层 + Pico.css 组件 + 设计 token）。

## 运行

依赖：Node ≥ 20（开发/测试）、系统 Electron（本机 Arch 用 `/usr/bin/electron`，
npm 的 electron 预编译与 Arch glibc 不兼容，见 `package.json` 注释）。

```bash
cd Tools/show_gcs
npm install                 # jspack/underscore（mavlink.js 生成库的依赖）

# 连一个 SITL（TCP 5760，sysid 1）
/usr/bin/electron . --no-sandbox --tcp 127.0.0.1:5760

# 连真机 UDP 汇聚端口（多车同口，按 sysid 分流）
/usr/bin/electron . --no-sandbox --ports 14650,14651
```

`--no-sandbox`：无 root/SUID sandbox 环境需要（如 WSL）。

## 浏览器模式（无需 Electron）

同一套 UI 也可在普通浏览器里操作：纯 Node 服务托管页面（静态）+ 命令（POST
`/api`）+ 推送（Server-Sent Events `/events`）。渲染层经 `renderer/core/ipc.js`
自动选择传输（Electron preload 或 HTTP/SSE），UI 代码零改动。

```bash
node Tools/show_gcs/tools/gcs_server.js --ports 14650 --http 8787
# 任意浏览器打开 http://127.0.0.1:8787
```

## 视觉与主题（v2 演出控台）

深色「夜空指挥台」设计系统（自建 styles/ 五件套，弃 Pico）：结构 token 固定、
`data-theme` 切换 accent 族——`night-cyan`（默认）/ `amber` / `magenta`；顶栏色板与
设置窗可切换并持久化（settings `display.theme`）；canvas 读 CSS 变量随主题。
字体 vendor（OFL variable）：`renderer/vendor/fonts/{inter-var,jbmono-var}.ttf`，
缺失自动回退系统字体（补文件命令见 `docs/superpowers/plans/2026-09-05-show-gcs-visual-v2-evidence.md`）。
组件与布局规范见 `DESIGN.md`。

## SITL 演示（3 机 UDP）

```bash
Tools/show_gcs/tools/sitl_fleet_up.sh 3
# 另开终端：
cd Tools/show_gcs && /usr/bin/electron . --no-sandbox --ports 14650
# 在调试面板把每机切到 SHOW (31) 即可看到 STATUS 周期上报；
# 就绪报告/订阅遥测/校准命令与真机同一路径。
```

## 架构

```
┌──────────── Electron ─────────────┐
│ 渲染进程 (renderer/, ES modules)    │
│   app.js 装配 + canvas + viewMode   │
│   core/{state,ipc}  views/  panels/ │
│   widgets/{topbar,filterbar,events, │
│            toast,readiness}         │
│        ▲ IPC (快照 5Hz + 事件即时)   │
│ 主进程 (Node, 消息管线)             │
│   link/{udp_collector,tcp_source,   │
│         fleet_link,debug_cmds,      │
│         telemetry}                  │
│   fleet/{manager,commands,filters,  │
│          readiness}                 │
│   protocol.js —— 字段唯一来源        │
└─────────────────────────────────────┘
```

- `link/fleet_link.js` 把字节帧解成状态写入 `fleet/manager.js`（sysid 路由：UDP 帧头 hint）；
- `main_snapshot.js` 每 200ms 推最小快照；事件/ACK 即时推；
- 命令：渲染层只发语义动作（`authorize/start/estop/debug…`），主进程经
  `fleet/commands.js` 与 `link/debug_cmds.js` 映射为 MAVLink（渲染不摸 mavlink）；
- **字段/概念唯一来源 `protocol.js`**（镜像固件 ShowProtocol.h / ModeShow::Stage）。

## 命名与模块约定

见 `Tools/show_gcs/DESIGN.md`（铁律：状态只经 core/state、IPC 只经 core/ipc、
模块只摸自己区域 DOM、新视觉先加 token、危险操作先定级）。

## 测试与回归

```bash
cd Tools/show_gcs
node --test                  # 纯逻辑单测（协议/状态/命令映射/就绪/布局数学/基准）
# UI 驱动回归（隐藏窗口真实 Electron，合成机队断言读数/点选/视图/filter/
# 分组/设置/就绪报告/调试卡；settings 走 SHOW_GCS_CONFIG 隔离，不碰真实配置）：
WAYLAND_DISPLAY=wayland-0 /usr/bin/electron tools/ui_drive.js --no-sandbox \
  --disable-gpu --disable-dev-shm-usage --ozone-platform=wayland
# （X11 桌面直接跑 ui_drive.js 即可，无需 ozone 参数）
node tools/bench.js --count 1000 --seconds 30   # 千车消息管线基准
```

三维视图需要 WebGL：本机（WSL，无 GPU）跑 `ui_drive` 的三维断言**必须**
加 `--enable-unsafe-swiftshader`，否则 WebGL2 不可用（属预期失败，见该节说明）。
真实使用走浏览器模式（硬件加速），性能以浏览器实测为准。

分层：纯逻辑必单测（`node --test`）、UI 交互必驱动回归（`tools/ui_drive.js`）、
patch 必验证（改 HTML/CSS/JS 后核对 id/类并跑回归）——见 DESIGN.md。

## 协议映射（GCS↔机，字段定义在 protocol.js）

| 方向 | 消息 | 内容 |
|---|---|---|
| 机→GCS | HEARTBEAT | 在线/armed/mode |
| 机→GCS | DATA16 packet=7 | STATUS：loaded/授权/起播已设/stage/duration（周期 + 变化即时） |
| 机→GCS | DATA32 packet=8 | CLOCK：gps/internal 双时钟 |
| 机→GCS | STATUSTEXT / COMMAND_ACK | 事件流 / 命令回执 |
| 机→GCS | 遥测流（订阅后） | ATTITUDE/BATTERY_STATUS/GPS_RAW_INT/RADIO_STATUS/SYS_STATUS/EKF |
| GCS→机 | MAV_CMD_USER_1 p1=0/1/10/11/12 | reload / clear / start-config / 状态请求 / 时钟请求 |
| GCS→机 | SET_MODE | 模式切换（含急停 LAND=9 / RTL=6） |
| GCS→机 | 调试命令 | 校准/电机/自检/arm/重启/参数读写/订阅（debug_cmds.js） |

## Roadmap / 占位

- 视图：卡片 / GPS 平面 / 3D（注册入口已留，见 app.js viewMode 表）
- 调试：ESC 校准向导、传感器原始值监视、日志下载/擦除（spec 5.0b 占位项）
- 收场：时间线实际 vs 预期核对（远场恢复后）
- 版本：0.1.0
