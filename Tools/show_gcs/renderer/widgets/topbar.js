// widgets/topbar - top-bar readouts (online/alerts/max heartbeat age),
// the selection counter, the connection line and the action buttons.
// Reads the store and re-renders its own region on any state change.
import * as ipc from '../core/ipc.js';
import { state, subscribe } from '../core/state.js';
import * as settingsPanel from '../panels/settings.js';
import * as readiness from './readiness.js';

// summarize - pure readout aggregation over a snapshot's vehicles
// (exported for unit tests).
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
    const byId = {
        'r-online': online,
        'r-alert': c.warn + c.error,
        'r-linkage': online ? `${(c.maxAge / 1000).toFixed(1)}s` : '-',
        links: online ? `编队在线 ${online}` : '未连接',
        selcount: state.selectedSysids.size
            ? `已选 ${state.selectedSysids.size}` : '',
    };
    for (const [id, text] of Object.entries(byId)) {
        document.getElementById(id).textContent = text;
    }
    const any = online > 0;
    for (const id of ['b-ready', 'b-auth', 'b-start', 'b-estop']) {
        document.getElementById(id).disabled = !any;
    }
}

export function init() {
    // action buttons; ready/auth/start wire up as their features land.
    document.getElementById('b-ready').addEventListener('click', () => {
        if (readiness.isOpen()) readiness.close();
        else readiness.open();
    });
    document.getElementById('b-estop').addEventListener('click', () => {
        const sysids = state.vehicles.map((v) => v.sysid);
        ipc.runCommand({ targets: sysids, kind: 'estop', args: { modeNum: 9 } });
    });
    document.getElementById('b-settings').addEventListener('click', () => {
        if (settingsPanel.isOpen()) settingsPanel.close();
        else settingsPanel.open();
    });
    subscribe(render);
    render();
}
