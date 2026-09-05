// widgets/topbar - top bar: readouts (online/alerts/max heartbeat
// age), connection line/state dot and the action buttons.  Buttons
// open the modal windows; batch ops keep their fleet-wide semantics.
import * as ipc from '../core/ipc.js';
import { state, subscribe } from '../core/state.js';
import * as settingsPanel from '../panels/settings.js';
import * as readiness from './readiness.js';

// summarize - pure readout aggregation over snapshot vehicles.
export function summarize(vehicles) {
    const counts = { online: 0, warn: 0, error: 0 };
    let maxAge = 0;
    for (const v of vehicles) {
        if (v.alert === 'error') counts.error++;
        else if (v.alert === 'warn') counts.warn++;
        else counts.online++;
        if (v.linkAgeMs > maxAge) maxAge = v.linkAgeMs;
    }
    counts.total = vehicles.length;
    counts.maxAge = maxAge;
    return counts;
}

export function render() {
    const c = summarize(state.vehicles);
    const online = c.total;
    document.getElementById('r-online').textContent = online;
    document.getElementById('r-alert').textContent = c.warn + c.error;
    document.getElementById('r-linkage').textContent =
        online ? `${(c.maxAge / 1000).toFixed(1)}s` : '-';
    // link line carries the link state through its colour (no count:
    // the readout already shows it)
    const links = document.getElementById('links');
    links.textContent = online ? '链路在线' : '未连接';
    links.classList.toggle('online', online);
    links.classList.toggle('offline', !online);
    const any = online > 0;
    for (const id of ['b-ready', 'b-auth', 'b-start', 'b-estop']) {
        document.getElementById(id).disabled = !any;
    }
}

export function init() {
    document.getElementById('b-ready').addEventListener('click', () => {
        if (!readiness.isOpen()) readiness.open();
    });
    document.getElementById('b-estop').addEventListener('click', () => {
        const sysids = state.vehicles.map((v) => v.sysid);
        ipc.runCommand({ targets: sysids, kind: 'estop', args: { modeNum: 9 } });
    });
    document.getElementById('b-settings').addEventListener('click', () => {
        if (!settingsPanel.isOpen()) settingsPanel.open();
    });
    subscribe(render);
    render();
}
