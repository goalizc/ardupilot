// panels/detail - the vehicle detail card.  Sits beside the stage in
// the same #content row (same card styling) and is removed from the
// layout entirely while closed (display:none -> the stage takes the
// full row).  Opens on selection, closes on ✕ / Esc / blank click.
import * as ipc from '../core/ipc.js';

// esc - escape user/vehicle-controlled text before innerHTML use.
function esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
        .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function els() {
    return {
        card: document.getElementById('detail'),
        body: document.getElementById('detail-body'),
    };
}

export function isOpen() {
    return !els().card.classList.contains('hidden');
}

export function close() {
    els().card.classList.add('hidden');
}

// open - fetch the full record for sysid and render it.  Returns false
// when the vehicle is gone (nothing shown).
export async function open(sysid) {
    const d = await ipc.detail(sysid);
    if (!d) return false;
    const { card, body } = els();
    body.innerHTML =
        `<h3>${esc(d.label)} <span class="mono">sys${d.sysid}</span></h3>` +
        `<p>stage: <b>${esc(d.status ? d.status.stageName : '-')}</b> · ` +
        `armed: ${d.armed} · alert: ${esc(d.alert)}</p>` +
        (d.status
            ? `<p class="mono">loaded ${d.status.loaded} · ` +
              `授权 ${d.status.authorized} · 起播已设 ${d.status.startSet}` +
              ` · duration ${(d.status.durationMs / 1000).toFixed(0)}s</p>` : '') +
        `<p class="mono">心跳龄 ${(d.linkAgeMs / 1000).toFixed(1)}s</p>` +
        (d.telemetry
            ? `<p class="mono">batt ${d.telemetry.battVolt !== undefined
                ? d.telemetry.battVolt.toFixed(2) + 'V' : '-'} · ` +
              `rssi ${d.telemetry.rssi ?? '-'}` +
              (d.telemetry.health
                ? ` · health ${Object.entries(d.telemetry.health)
                    .filter(([, ok]) => !ok).map(([k]) => k).join(',')
                    || 'ok'}` : '') + `</p>` : '') +
        (d.lastStatustext
            ? `<p class="mono">${esc(d.lastStatustext)}</p>` : '') +
        (d.clock
            ? `<p class="mono">CLOCK gps=${d.clock.gpsEpochUs} ` +
              `int=${d.clock.internalUs}</p>` : '');
    card.classList.remove('hidden');
    return true;
}

// init - bind the card's own chrome (✕ close button).
export function init() {
    document.getElementById('b-detail-close').addEventListener('click', close);
}
