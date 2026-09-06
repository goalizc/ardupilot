// panels/detail - vehicle detail content for the vehicle modal's
// 详情 tab (visual v2 redesign): a status head (stage badge, armed
// chip) plus a graded health dashboard where every subsystem shows a
// status light and the overall health badge summarises the worst
// grade.  healthItems/healthSummary are pure and unit-tested.
function esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
        .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const fmt = (v, dp = 2) => (v === undefined || v === null ? '-'
    : Number(v).toFixed(dp));
export { fmt };

// fmtVersion - MAVLink flight stack version is packed: major.minor.
// patch in the top 24 bits (0xMMmmpp00).  Render as "MM.mm.pp".
function fmtVersion(fw) {
    if (fw === undefined || fw === null) return '-';
    const n = Number(fw) >>> 0;
    const maj = (n >> 24) & 0xFF, min = (n >> 16) & 0xFF,
        pat = (n >> 8) & 0xFF;
    return `${maj}.${min}.${pat}`;
}
export { fmtVersion };

// item(key, label, state, value, hint) - one graded health row.
function item(key, label, state, value, hint) {
    return { key, label, state, value, hint };
}

// healthItems(d) - every monitored subsystem graded:
//   ok / warn / danger / off (not subscribed) / unk (unknown).
export function healthItems(d) {
    const t = d.telemetry || null;
    const h = (t && t.health) || {};
    const out = [];

    // link age
    if (d.connected === false && d.linkAgeMs === 0) {
        out.push(item('link', '链路', 'danger', '未连接',
            '等待心跳'));
    } else if (d.linkAgeMs > 10000) {
        out.push(item('link', '链路', 'danger', `${fmt(d.linkAgeMs, 0)} s`,
            '失联'));
    } else if (d.linkAgeMs > 3000) {
        out.push(item('link', '链路', 'warn', `${fmt(d.linkAgeMs, 0)} s`,
            '心跳偏老'));
    } else {
        out.push(item('link', '链路', 'ok', `${fmt(d.linkAgeMs, 0)} ms`,
            '在线'));
    }

    // GPS / RTK
    if (!t || t.gpsFix === undefined) {
        out.push(item('gps', 'GPS', 'unk', '-', '未订阅遥测'));
    } else if (t.gpsFix <= 1) {
        out.push(item('gps', 'GPS', 'danger', `fix ${t.gpsFix}`,
            '无定位'));
    } else if (t.gpsFix === 2) {
        out.push(item('gps', 'GPS', 'warn', 'fix 2', '仅 2D'));
    } else {
        out.push(item('gps', 'GPS', 'ok', `fix ${t.gpsFix}`,
            t.rtkFix === 6 ? 'RTK 固定' : (t.rtkFix === 5 ? 'RTK 浮点'
                : '3D 定位')));
    }

    // EKF / mag from health bits
    for (const [key, label] of [['ekf', 'EKF'], ['mag', '罗盘']]) {
        if (h[key] === undefined) {
            out.push(item(key, label, 'unk', '-', '未订阅'));
        } else if (h[key] === false) {
            out.push(item(key, label, 'danger', '异常', '需处理'));
        } else {
            out.push(item(key, label, 'ok', '正常', ''));
        }
    }

    // battery
    if (!t || t.battVolt === undefined) {
        out.push(item('batt', '电量', 'unk', '-', '未订阅'));
    } else if (t.battVolt < 3.4) {
        out.push(item('batt', '电量', 'danger', `${fmt(t.battVolt)} V`,
            '过低'));
    } else if (t.battVolt < 3.5) {
        out.push(item('batt', '电量', 'warn', `${fmt(t.battVolt)} V`,
            '偏低'));
    } else {
        out.push(item('batt', '电量', 'ok', `${fmt(t.battVolt)} V`, ''));
    }

    // RSSI
    if (!t || t.rssi === undefined) {
        out.push(item('rssi', '信号', 'unk', '-', '未订阅'));
    } else if (t.rssi < 40) {
        out.push(item('rssi', '信号', 'warn', `${t.rssi} dBm`, '弱'));
    } else {
        out.push(item('rssi', '信号', 'ok', `${t.rssi} dBm`, ''));
    }

    // telemetry subscription itself
    out.push(t ? item('sub', '遥测', 'ok', '已订阅', '')
        : item('sub', '遥测', 'off', '未订阅', '订阅后显示数值'));
    return out;
}

// healthSummary(items) - worst grade across the monitored systems.
const RANK = { ok: 0, warn: 1, off: 1, unk: 1, danger: 2 };
export function healthSummary(items) {
    let worst = 'ok';
    for (const i of items) {
        if (RANK[i.state] > RANK[worst]) worst = i.state;
    }
    return worst === 'ok' ? 'ok'
        : worst === 'danger' ? 'danger'
            : (items.some((i) => i.state === 'warn') ? 'warn' : 'off');
}

function healthClass(state) {
    return state === 'unk' || state === 'off' ? 'off' : state;
}
const SUMMARY_TEXT = { ok: '健康良好', warn: '需注意', danger: '异常',
    off: '信息不足' };

// originFromVehicle - build the show-space origin for a vehicle:
// lat/lng come from the vehicle's GPS, while the orientation keeps the
// current origin (so setting a drone as the origin only moves the
// reference point, not the show-frame rotation).
export function originFromVehicle(lat, lng, currentOrigin) {
    const orientation = (currentOrigin
        && typeof currentOrigin.orientation === 'number')
        ? currentOrigin.orientation : 0;
    return { lat, lng, orientation };
}

function stageChip(d) {
    const stage = d.status ? d.status.stageName : '-';
    const cls = stage === 'error' ? 'chip err'
        : (d.alert === 'warn' ? 'chip warn' : 'chip ok');
    return `<span class="chip ${cls}">${esc(stage)}</span>`;
}

// renderInto - fill host with the detail content for record d.
// opts.onSetOrigin(d) - optional; if provided and the vehicle has GPS the
// head shows a 「设为原点」 button.
export function renderInto(host, d, opts = {}) {
    const t = d.telemetry || {};
    const items = healthItems(d);
    const summary = healthSummary(items);
    const cells = [];
    const onSetOrigin = opts.onSetOrigin;
    const hasGps = typeof t.lat === 'number' && typeof t.lon === 'number';
    const f = (k, v, mono = true) =>
        `<span class="k">${k}</span><span class="v${mono ? ' mono' : ''}">${v}</span>`;
    // connection / network info (from the transport link)
    const lk = d.link;
    if (lk) {
        const typeText = { udp: 'UDP', tcp: 'TCP' }[lk.type] || lk.type;
        cells.push(f('连接方式', typeText));
        cells.push(f('IP 地址', lk.address || '-'));
        cells.push(f('端口', lk.port ?? '-'));
    }
    cells.push(f('解锁', d.armed ? '已解锁' : '已上锁'));
    cells.push(f('模式', d.mode ?? '-'));
    cells.push(f('心跳龄', `${(d.linkAgeMs / 1000).toFixed(1)} s`));
    if (d.status) {
        cells.push(f('舞步', d.status.loaded ? '已加载' : '未加载'));
        cells.push(f('授权', d.status.authorized ? '已授权' : '未授权'));
        cells.push(f('起播', d.status.startSet ? '已设' : '未设'));
        cells.push(f('时长', `${(d.status.durationMs / 1000).toFixed(0)} s`));
    }
    if (d.telemetry) {
        cells.push(f('横滚 / 俯仰', `${fmt(t.roll)} / ${fmt(t.pitch)}°`));
        cells.push(f('航向角', `${fmt(t.yawDeg, 1)}°`));
        cells.push(f('地面航向', `${fmt(t.cog, 1)}°`));
        cells.push(f('电池', `${fmt(t.battVolt)} V · ${t.battPct ?? '-'} %`));
        cells.push(f('卫星数', t.satellites ?? '-'));
        cells.push(f('RTK', t.rtkFix === 6 ? '固定'
            : t.rtkFix === 5 ? '浮点' : '-'));
        cells.push(f('经纬度',
            `${fmt(t.lat, 6)}, ${fmt(t.lon, 6)}`));
    }
    if (d.autopilot) {
        cells.push(f('固件版本', fmtVersion(d.autopilot.flightSw)));
        cells.push(f('板卡', d.autopilot.board ?? '-'));
    }
    if (d.lastStatustext) cells.push(f('最后消息', esc(d.lastStatustext), false));
    if (d.clock) {
        cells.push(f('时钟', `GPS ${d.clock.gpsEpochUs} · 内部 ${d.clock.internalUs}`));
    }
    if (d.lastParam) {
        cells.push(f('最近参数',
            esc(`${d.lastParam.name} = ${Number(d.lastParam.value).toFixed(4)}`)));
    }

    host.innerHTML =
        `<div class="hrow veh-head">
           <h3>${esc(d.label)}</h3>
           <span class="mono dim">sys${d.sysid}</span>
           ${stageChip(d)}
           <span class="chip ${d.armed ? 'ok' : 'off'}">
             ${d.armed ? '已解锁' : '已上锁'}</span>
           ${onSetOrigin && hasGps
        ? `<button class="btn secondary" data-set-origin title="以本机为舞步原点">设为原点</button>` : ''}
           <span class="grow"></span>
           <span class="health-badge ${healthClass(summary)}">
             <span class="dot ${healthClass(summary)}"></span>
             ${SUMMARY_TEXT[summary]}</span>
         </div>
         <section class="sec">
           <h4 class="section-title">健康度</h4>
           <div class="health-grid">${items.map((i) =>
        `<div class="health-item ${healthClass(i.state)}"
              title="${esc(i.hint)}">
               <span class="dot ${healthClass(i.state)}"></span>
               <span class="hname">${esc(i.label)}</span>
               <span class="hval mono">${esc(i.value)}</span>
             </div>`).join('')}
           </div>
         </section>
         <section class="sec">
           <h4 class="section-title">状态与遥测</h4>
           <div class="fieldgrid">${cells.join('')}</div>
         </section>`;
    const btn = host.querySelector('[data-set-origin]');
    if (btn) btn.addEventListener('click', () => onSetOrigin(d));
}
