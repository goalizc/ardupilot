// widgets/readiness - fleet readiness modal (visual v2 redesign):
// extra-large window, status-coloured rows/cells and click-to-sort
// columns.  Row click drills into the vehicle window.  compareRows is
// exported for unit tests.
import * as ipc from '../core/ipc.js';
import * as modal from '../components/modal.js';
import * as vehicle from '../panels/vehicle.js';
import * as toast from './toast.js';

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;')
    .replace(/</g, '&lt;').replace(/>/g, '&gt;');

// COLUMNS - key, label, numeric alignment.  Value lookup in colVal.
const COLUMNS = [
    { key: 'sysid', label: '机', num: false },
    { key: 'ready', label: '就绪', num: false },
    { key: 'loaded', label: '舞步', num: false },
    { key: 'authorized', label: '授权', num: false },
    { key: 'startSet', label: '起播', num: false },
    { key: 'stage', label: '阶段', num: false },
    { key: 'gpsFix', label: 'GPS', num: true },
    { key: 'rtk', label: 'RTK', num: false },
    { key: 'fw', label: '固件', num: false },
    { key: 'volt', label: '电量', num: true },
    { key: 'clock', label: '时钟差', num: true },
    { key: 'reason', label: '原因', num: false },
];

// colVal - comparable value of a row for key (nulls sort last).
function colVal(row, key) {
    const p = row.parts || {};
    switch (key) {
    case 'sysid': return row.sysid;
    case 'ready': return row.ready ? 1 : 0;
    case 'loaded': return p.loaded ? 1 : 0;
    case 'authorized': return p.authorized ? 1 : 0;
    case 'startSet': return p.startSet ? 1 : 0;
    case 'stage': return row.stage;
    case 'gpsFix': return p.gpsFix === undefined ? null : p.gpsFix;
    case 'rtk': return p.rtkFix == null ? -1 : p.rtkFix;
    case 'fw': return p.fwVersion || null;
    case 'volt': return p.battVolt == null ? null : p.battVolt;
    case 'clock': return p.clockDiffMs == null ? null : p.clockDiffMs;
    case 'reason': return row.reasons.join('，') || '';
    default: return '';
    }
}

// compareRows - stable sort of rows by key; numbers compare numeric,
// nulls always last.  Export for unit tests.
export function compareRows(rows, key, dir = 'asc') {
    const sign = dir === 'desc' ? -1 : 1;
    const isNum = (v) => typeof v === 'number'
        || (typeof v === 'string' && v !== '' && !Number.isNaN(Number(v)));
    return rows.slice().sort((a, b) => {
        const va = colVal(a, key);
        const vb = colVal(b, key);
        if (va == null && vb == null) return a.sysid - b.sysid;
        if (va == null) return 1;
        if (vb == null) return -1;
        let c;
        if (isNum(va) && isNum(vb)) {
            c = Number(va) - Number(vb);
        } else {
            c = String(va).localeCompare(String(vb), 'zh');
        }
        if (c === 0) return a.sysid - b.sysid;   // stable by sysid
        return c * sign;
    });
}

const mark = (ok) => (ok ? '✓' : '✗');
const stBadge = (ok, text) =>
    `<span class="st ${ok ? 'ok' : 'bad'}"><span class="dot ${ok
        ? 'ok' : 'error'}"></span>${text}</span>`;
const okCross = (ok) => ok ? mark(true) : mark(false);

function stageRow(row) {
    if (row.parts.stageWaiting) return '<span class="st ok">waiting</span>';
    const err = row.stage === 'error';
    return `<span class="st ${err ? 'bad' : ''}">${esc(row.stage)}</span>`;
}
const rtkText = (f) => (f === 6 ? '固定' : (f === 5 ? '浮点' : '无'));
const fmtNum = (v, dp = 2) => (v == null ? '-' : Number(v).toFixed(dp));

export function cellHtml(row) {
    const p = row.parts;
    const cells = [];
    const label = `${esc(row.label)}<span class="mono dim"> sys${row.sysid}</span>`;
    cells.push(label);
    cells.push(row.ready ? stBadge(true, '就绪') : stBadge(false, '未就绪'));
    cells.push(okCross(p.loaded));
    cells.push(okCross(p.authorized));
    cells.push(okCross(p.startSet));
    cells.push(stageRow(row));
    cells.push(p.gpsFix === undefined
        ? '<span class="dim">-</span>'
        : `<span class="num ${p.gpsOk ? 'okc' : 'badd'}">${p.gpsFix}</span>`);
    cells.push(`<span class="st ${p.rtkFix === 6 ? 'ok'
        : p.rtkFix === 5 ? '' : ''}">${rtkText(p.rtkFix)}</span>`);
    cells.push(p.fwVersion ? `<span class="mono">${esc(p.fwVersion)}</span>`
        : '<span class="dim">-</span>');
    const lowBatt = typeof p.battVolt === 'number' && p.battVolt < 3.5;
    cells.push(`<span class="num ${lowBatt ? 'badd' : ''}">${fmtNum(p.battVolt)}</span>`);
    cells.push(p.clockDiffMs == null
        ? '<span class="dim">-</span>'
        : `<span class="num">${fmtNum(p.clockDiffMs, 1)} ms</span>`);
    cells.push(`<span class="reason dim">${row.ready ? '' : esc(row.reasons.join('，'))}</span>`);
    return cells.map((c, i) => `<td class="${COLUMNS[i].num ? 'num' : ''}">${c}</td>`).join('');
}

let currentEl = null;
let sortState = { key: 'sysid', dir: 'asc' };
export function isOpen() { return !!currentEl; }

function onClosed() {
    currentEl = null;
}

// renderTable - refetch readiness and redraw sorted rows.
export async function renderTable(host) {
    let r;
    try { r = await ipc.readiness(); } catch (e) { return; }
    const readyOk = r.readyCount;
    const sum = host.querySelector('#ready-summary');
    sum.textContent = `${readyOk}/${r.total} 就绪 · 固件${r.versionConsistent
        ? '一致' : '不一致'}` + (r.version ? ` (${r.version})` : '');

    const rows = compareRows(r.rows, sortState.key, sortState.dir);
    const head = '<thead><tr>' + COLUMNS.map((c) => {
        const arrow = sortState.key === c.key
            ? `<span class="arrow">${sortState.dir === 'asc' ? '▲' : '▼'}</span>` : '';
        const cls = 'sortable' + (c.num ? ' num' : '');
        return `<th data-key="${c.key}" class="${cls}">${c.label}${arrow}</th>`;
    }).join('') + '</tr></thead>';
    const body = '<tbody>' + rows.map((row) =>
        `<tr data-sysid="${row.sysid}" class="${row.ready ? ''
            : 'row-notready'}">${cellHtml(row)}</tr>`).join('') + '</tbody>';
    const tbl = host.querySelector('#ready-table');
    tbl.innerHTML = '<table>' + head + body + '</table>';
    tbl.querySelectorAll('th.sortable').forEach((th) => {
        th.addEventListener('click', () => {
            const key = th.dataset.key;
            if (sortState.key === key) {
                sortState.dir = sortState.dir === 'asc' ? 'desc' : 'asc';
            } else {
                sortState = { key, dir: 'asc' };
            }
            renderTable(host);
        });
    });
    tbl.querySelectorAll('tr[data-sysid]').forEach((tr) => {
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
        <span id="ready-summary" class="mono"></span>
        <span class="grow"></span>
        <button id="b-ready-sub" class="btn secondary"
          title="近场：向全队请求遥测流">订阅遥测</button>
        <button id="b-ready-refresh" class="btn ghost">刷新</button>
      </div>
      <div id="ready-table"></div>`;
    const { el } = modal.openModal({
        title: '编队就绪报告',
        body: host,
        size: 'xl',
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
