// panels/detail - vehicle detail content (rendered into the vehicle
// modal's 详情 tab, spec v2 §2.3).  Pure render helpers; the window
// lifecycle lives in panels/vehicle.js.
function esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
        .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const stageChip = (d) => {
    const stage = d.status ? d.status.stageName : '-';
    const cls = stage === 'error' ? 'chip err'
        : (d.alert === 'warn' ? 'chip warn' : 'chip ok');
    return `<span class="chip ${cls}">${esc(stage)}</span>`;
};

function field(k, v, mono = true) {
    return `<span class="k">${esc(k)}</span>` +
        `<span class="v${mono ? ' mono' : ''}">${v}</span>`;
}

// renderInto - fill host with the detail field grid for record d.
export function renderInto(host, d) {
    const t = d.telemetry || {};
    const h = t.health || {};
    const healthy = (x) => (x === false ? '✗' : '✓');
    const fw = (n, dp) => n === undefined || n === null ? '-'
        : (typeof n === 'number' ? n.toFixed(dp) : n);
    const cells = [];
    cells.push(field('状态', stageChip(d), false));
    cells.push(field('armed', d.armed ? '已解锁' : '已上锁'));
    cells.push(field('模式', d.mode ?? '-'));
    cells.push(field('告警', esc(d.alert)));
    cells.push(field('心跳龄', `${(d.linkAgeMs / 1000).toFixed(1)} s`));
    if (d.status) {
        cells.push(field('舞步', d.status.loaded ? '已加载' : '未加载'));
        cells.push(field('授权', d.status.authorized ? '已授权' : '未授权'));
        cells.push(field('起播', d.status.startSet ? '已设' : '未设'));
        cells.push(field('时长', `${(d.status.durationMs / 1000).toFixed(0)} s`));
    }
    if (d.status || Object.keys(t).length) {
        cells.push(field('电压', fw(t.battVolt, 2) + ' V'));
        cells.push(field('电量', t.battPct === undefined ? '-' : `${t.battPct} %`));
        cells.push(field('RSSI', t.rssi === undefined ? '-' : `${t.rssi} dBm`));
        cells.push(field('roll / pitch',
            `${fw(t.roll, 2)} / ${fw(t.pitch, 2)}°`));
        cells.push(field('GPS / RTK',
            `fix ${t.gpsFix ?? '-'} · ${t.rtkFix === 6 ? 'RTK 固定'
                : (t.rtkFix === 5 ? 'RTK 浮点' : '无 RTK')}`));
        cells.push(field('健康', `ekf ${healthy(h.ekf)} · gps ${healthy(h.gps)}`
            + ` · mag ${healthy(h.mag)}`, false));
    }
    if (d.lastStatustext) {
        cells.push(field('最后消息', esc(d.lastStatustext), false));
    }
    if (d.clock) {
        cells.push(field('CLOCK', `gps ${d.clock.gpsEpochUs}`
            + ` · int ${d.clock.internalUs}`));
    }
    if (d.lastParam) {
        cells.push(field('最近参数', esc(`${d.lastParam.name} = `
            + `${Number(d.lastParam.value).toFixed(4)}`)));
    }
    host.innerHTML =
        `<div class="hrow vhead">
           <h3>${esc(d.label)}</h3>
           <span class="mono dim">sys${d.sysid}</span>${stageChip(d)}
         </div>` +
        `<div class="fieldgrid">${cells.join('')}</div>`;
}
