// widgets/readiness - fleet readiness modal (spec v2): summary + full
// table; clicking a row opens that vehicle's window.
import * as ipc from '../core/ipc.js';
import * as modal from '../components/modal.js';
import * as vehicle from '../panels/vehicle.js';
import * as toast from './toast.js';

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;')
    .replace(/</g, '&lt;').replace(/>/g, '&gt;');

const mark = (ok) => (ok ? '✓' : '✗');
const okBad = (ok) => `<span class="${ok ? 'ok-mark' : 'bad-mark'}">${mark(ok)}</span>`;
const info = (t) => `<span class="info-mark">${t}</span>`;
const rtkLabel = (f) => (f === 6 ? '固定' : (f === 5 ? '浮点'
    : (f === null || f === undefined ? info('无') : info(String(f)))));
const batt = (p) => (p.battVolt === undefined ? info('-')
    : `${p.battVolt.toFixed(2)} V`);

let currentEl = null;
export function isOpen() { return !!currentEl; }

function onClosed() {
    currentEl = null;
}

export async function renderTable(host) {
    let r;
    try { r = await ipc.readiness(); } catch (e) { return; }
    const sum = host.querySelector('#ready-summary');
    sum.textContent =
        `${r.readyCount}/${r.total} 就绪 · 固件${r.versionConsistent
            ? '一致' : '不一致'}` + (r.version ? ` (${r.version})` : '');

    const head = ['机', '就绪', '舞步', '授权', '起播', '阶段', 'GPS', 'RTK',
        '固件', '电量', '原因'];
    let html = '<table><thead><tr>';
    for (const h of head) html += `<th>${h}</th>`;
    html += '</tr></thead><tbody>';
    for (const row of r.rows) {
        const p = row.parts;
        html += `<tr data-sysid="${row.sysid}" class="ready-row
            ${row.ready ? '' : 'row-notready'}">` +
            `<td>${esc(row.label)} <span class="mono dim">sys${row.sysid}</span></td>` +
            `<td>${row.ready ? '<span class="ok-mark">就绪</span>'
                : '<span class="bad-mark">未就绪</span>'}</td>` +
            `<td>${okBad(p.loaded)}</td><td>${okBad(p.authorized)}</td>` +
            `<td>${okBad(p.startSet)}</td>` +
            `<td>${esc(p.stageWaiting ? 'waiting' : row.stage)}</td>` +
            `<td>${p.gpsFix !== undefined
                ? (p.gpsOk ? okBad(true) + ` ${p.gpsFix}` : okBad(false))
                : info('-')}</td>` +
            `<td>${rtkLabel(p.rtkFix)}</td>` +
            `<td>${p.fwVersion ? esc(p.fwVersion) : info('-')}</td>` +
            `<td>${batt(p)}</td>` +
            `<td class="reason">${row.ready ? '' : esc(row.reasons.join('，'))}</td>` +
            '</tr>';
    }
    html += '</tbody></table>';
    host.querySelector('#ready-table').innerHTML = html;
    host.querySelectorAll('#ready-table tr[data-sysid]').forEach((tr) => {
        tr.addEventListener('click', () => {
            vehicle.open(Number(tr.dataset.sysid));
        });
    });
}

export async function open() {
    if (currentEl) return;
    const host = document.createElement('div');
    host.className = 'stack';
    host.innerHTML = `
      <div class="hrow">
        <span id="ready-summary" class="mono dim"></span>
        <span class="grow"></span>
        <button id="b-ready-sub" class="btn secondary"
          title="近场：向全队请求遥测流">订阅遥测</button>
        <button id="b-ready-refresh" class="btn ghost">刷新</button>
      </div>
      <div id="ready-table"></div>`;
    const { el } = modal.openModal({
        title: '编队就绪报告',
        body: host,
        size: 'lg',
        onClose: onClosed,
    });
    currentEl = el;
    host.querySelector('#b-ready-sub').addEventListener('click', async () => {
        const r = await ipc.subscribeDebug('on');
        toast.show(r && r.ok
            ? `已向 ${r.targets} 机请求订阅遥测（近场）` : '无目标车辆');
        setTimeout(() => renderTable(host), 1500);
    });
    host.querySelector('#b-ready-refresh').addEventListener('click',
        () => renderTable(host));
    renderTable(host);
}
