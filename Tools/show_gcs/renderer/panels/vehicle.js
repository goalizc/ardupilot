// panels/vehicle - the single-vehicle modal window (spec v2 §2.3):
// tabs 详情 | 调试 over the same vehicle.  Only one vehicle window
// exists; opening another vehicle replaces it.  Closing clears the
// selection so the stage ring follows the window.
import * as ipc from '../core/ipc.js';
import { actions } from '../core/state.js';
import * as modal from '../components/modal.js';
import * as detail from './detail.js';
import * as debug from './debug.js';
import * as toast from '../widgets/toast.js';

let currentEl = null;      // modal overlay element of the open window
let currentSysid = null;

export function isOpen() { return !!currentEl; }
export function sysid() { return currentSysid; }

export function close() {
    if (currentEl) modal.closeTop();   // closeTop fires onClose -> close()
}
function onClosed() {
    currentEl = null;
    currentSysid = null;
    actions.clearSelection();
}

function tabBody() {
    const host = document.createElement('div');
    host.className = 'stack';
    host.innerHTML =
        `<div class="tabbar" role="tablist">
           <button class="tab active" data-tab="detail" role="tab">详情</button>
           <button class="tab" data-tab="debug" role="tab">调试</button>
         </div>
         <div id="v-detail"></div>
         <div id="v-debug" class="hidden"></div>`;
    const show = (name) => {
        host.querySelectorAll('.tab').forEach((t) =>
            t.classList.toggle('active', t.dataset.tab === name));
        host.querySelector('#v-detail').classList.toggle('hidden',
            name !== 'detail');
        host.querySelector('#v-debug').classList.toggle('hidden',
            name !== 'debug');
    };
    host.querySelectorAll('.tab').forEach((t) => {
        t.addEventListener('click', () => show(t.dataset.tab));
    });
    return { host, show, vdetail: () => host.querySelector('#v-detail'),
             vdebug: () => host.querySelector('#v-debug') };
}

// open - fetch sysid and show the window (replacing any open one).
export async function open(sysid) {
    const d = await ipc.detail(sysid);
    if (!d) return false;
    if (currentEl) close();

    const { host, show, vdetail, vdebug } = tabBody();
    const { el } = modal.openModal({
        title: `${d.label} · sys${d.sysid}`,
        body: host,
        size: 'lg',
        onClose: onClosed,
    });
    currentEl = el;
    currentSysid = sysid;
    // setOrigin - make the current vehicle the show-space origin (keep
    // the existing orientation).  Only available when it reports GPS.
    const setOrigin = async (rec) => {
        const t = (rec && rec.telemetry) || {};
        if (typeof t.lat !== 'number' || typeof t.lon !== 'number') return;
        let cur = null;
        try { cur = (await ipc.settingsGet()) || {}; } catch (e) {}
        const origin = detail.originFromVehicle(t.lat, t.lon,
            cur.planeOrigin || null);
        const r = await ipc.planeOriginSet(origin);
        toast.show(r && r.ok ? '舞步原点已设为该机位置' : '原点设置失败');
    };
    const opts = { onSetOrigin: (rec) => setOrigin(rec) };
    detail.renderInto(vdetail(), d, opts);
    debug.renderInto(vdebug(), sysid);     // fire and forget
    show('detail');
    // keep the 详情 tab live: patch the existing DOM on every snapshot via
    // updateInto instead of re-rendering the whole panel, so it does not
    // flash and the 设为原点 button keeps its listener.
    const refresh = () => {
        if (!currentEl || currentSysid !== sysid) return;
        ipc.detail(sysid).then((nd) => {
            if (currentEl && nd) detail.updateInto(vdetail(), nd);
        }).catch(() => {});
    };
    ipc.onSnapshot(refresh);
    return true;
}
