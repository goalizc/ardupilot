// widgets/readiness - fleet readiness report (spec 5.0a): one row per
// vehicle with STATUS gates (loaded/authorized/startSet/waiting), GPS/
// RTK, firmware and battery; any unmet gate marks the row red with a
// concrete reason.  Opened from the top-bar "就绪报告" button.
import * as ipc from '../core/ipc.js';
import * as toast from './toast.js';

function els() {
    return {
        overlay: document.getElementById('readiness'),
        summary: document.getElementById('ready-summary'),
        table: document.getElementById('ready-table'),
    };
}

export function isOpen() {
    return !els().overlay.classList.contains('hidden');
}

export function close() {
    els().overlay.classList.add('hidden');
}

function mark(ok) { return ok ? '✓' : '✗'; }
function cell(ok) {
    return `<span class="${ok ? 'ok-mark' : 'bad-mark'}">${mark(ok)}</span>`;
}
function info(text) {
    return `<span class="info-mark">${text}</span>`;
}
function esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

function rtkLabel(fix) {
    if (fix === 6) return '固定';
    if (fix === 5) return '浮点';
    if (fix === null || fix === undefined) return info('无');
    return info(String(fix));
}
function battLabel(row) {
    const b = row.parts.battVolt;
    if (b === undefined) return info('-');
    return b < 3.5 ? `${b.toFixed(2)}V` : `${b.toFixed(2)}V`;
}

export async function render() {
    const { summary, table } = els();
    let r;
    try {
        r = await ipc.readiness();
    } catch (e) {
        summary.textContent = '读取失败';
        return;
    }
    const part = (row) => row.parts;
    summary.textContent =
        `${r.readyCount}/${r.total} 就绪 · 固件${r.versionConsistent ? '一致' : '不一致'}` +
        (r.version ? ` (${r.version})` : '');
    const head = ['机', '就绪', '舞步', '授权', '起播', '阶段', 'GPS', 'RTK',
        '固件', '电量', '原因'];
    let html = '<table><thead><tr>';
    for (const h of head) html += `<th>${h}</th>`;
    html += '</tr></thead><tbody>';
    for (const row of r.rows) {
        const p = part(row);
        html += `<tr class="${row.ready ? '' : 'row-notready'}">` +
            `<td>${esc(row.label)} <span class="mono dim">sys${row.sysid}</span></td>` +
            `<td>${row.ready ? '<span class="ok-mark">就绪</span>'
                : '<span class="bad-mark">未就绪</span>'}</td>` +
            `<td>${cell(p.loaded)}</td><td>${cell(p.authorized)}</td>` +
            `<td>${cell(p.startSet)}</td>` +
            `<td>${esc(p.stageWaiting ? 'waiting' : row.stage)}</td>` +
            `<td>${p.gpsFix !== undefined
                ? (p.gpsOk ? cell(true) + ` ${p.gpsFix}` : cell(false)) : info('-')}</td>` +
            `<td>${rtkLabel(p.rtkFix)}</td>` +
            `<td>${p.fwVersion ? esc(p.fwVersion) : info('-')}</td>` +
            `<td>${battLabel(row)}</td>` +
            `<td class="reason">${row.ready ? '' : esc(row.reasons.join('，'))}</td>` +
            '</tr>';
    }
    html += '</tbody></table>';
    table.innerHTML = html;
}

export async function open() {
    els().overlay.classList.remove('hidden');
    await render();
}

// init - bind the modal chrome.
export function init() {
    document.getElementById('b-ready-close').addEventListener('click', close);
    document.getElementById('b-ready-refresh').addEventListener('click', render);
    document.getElementById('b-ready-sub').addEventListener('click', async () => {
        const r = await ipc.subscribeDebug('on');
        toast.show(r && r.ok
            ? `已向 ${r.targets} 机请求订阅遥测（近场）`
            : '无目标车辆');
        setTimeout(render, 1500);
    });
}
