// app - renderer entry: assemble core + views + panels + widgets.
// Owns the shared canvas and the viewMode registry (view switch only
// swaps draw/hit functions); global shortcuts orchestrate module APIs.
// Each other module binds its own DOM region through init() and never
// touches another module's area.
import * as ipc from './core/ipc.js';
import { state, actions, subscribe } from './core/state.js';
import * as pointsView from './views/points.js';
import * as timelineView from './views/timeline.js';
import * as detail from './panels/detail.js';
import * as settingsPanel from './panels/settings.js';
import * as debugPanel from './panels/debug.js';
import * as topbar from './widgets/topbar.js';
import * as filterbar from './widgets/filterbar.js';
import * as events from './widgets/events.js';
import * as toast from './widgets/toast.js';
import * as readiness from './widgets/readiness.js';

const canvas = document.getElementById('points');
const ctx = canvas.getContext('2d');
const emptyState = document.getElementById('emptystate');

// viewMode registry (spec 5.1 / plan): add card/GPS/3D renderers here.
const viewModes = {
    points: {
        label: '点阵',
        draw: () => pointsView.draw(ctx),
        hit: (x, y) => pointsView.hit(x, y),
    },
    timeline: {
        label: '时间线',
        draw: () => timelineView.draw(ctx),
        hit: (x, y) => timelineView.hit(y),
    },
};

// redraw - run the active view's draw; empty results surface the
// stage empty state (the stage chrome belongs to the app).
function redraw() {
    const vm = viewModes[state.view];
    const n = vm.draw();
    emptyState.classList.toggle('hidden', n > 0);
}

function fitCanvas() {
    const r = canvas.parentElement.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(10, r.width * dpr);
    canvas.height = Math.max(10, r.height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    canvas.style.width = `${r.width}px`;
    canvas.style.height = `${r.height}px`;
}
window.addEventListener('resize', fitCanvas);

// ---- canvas interaction ------------------------------------------ //
async function openVehicle(sysid) {
    actions.select(sysid);
    const shown = await detail.open(sysid);
    if (!shown) actions.clearSelection();
}

// closePanels - blank click / no-hit closes the side cards (the stage
// then takes the full row again).
function closePanels() {
    if (detail.isOpen()) {
        actions.clearSelection();
        detail.close();
    }
    if (debugPanel.isOpen()) debugPanel.close();
    if (settingsPanel.isOpen()) settingsPanel.close();
}

canvas.addEventListener('click', (e) => {
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const sysid = viewModes[state.view].hit(x, y);
    if (sysid === null) { closePanels(); return; }
    if (e.ctrlKey || e.metaKey) {
        actions.toggleMulti(sysid);
    } else {
        openVehicle(sysid);
    }
});

// ---- global shortcuts -------------------------------------------- //
async function groupSwitch(n) {
    if (n === 0) {
        filterbar.setQueryValue('');
        actions.setMatched(null);
        return;
    }
    const ids = await ipc.groupsGet(n);
    actions.setMatched(ids.length ? ids : []);
    filterbar.setQueryValue(ids.length ? `group:${n}` : '');
}

document.addEventListener('keydown', (e) => {
    if (e.key === '/') { e.preventDefault(); filterbar.focusQuery(); return; }
    if (e.key === 'Escape') {
        if (readiness.isOpen()) {
            readiness.close();
        } else if (detail.isOpen()) {
            actions.clearSelection();
            detail.close();
            if (debugPanel.isOpen()) debugPanel.close();
        } else if (settingsPanel.isOpen()) {
            settingsPanel.close();
        }
        return;
    }
    if (!e.ctrlKey && /^[0-9]$/.test(e.key)) {
        groupSwitch(Number(e.key));
        return;
    }
    if (e.ctrlKey && /^[1-9]$/.test(e.key)) {
        e.preventDefault();
        const n = Number(e.key);
        const sysids = [...state.selectedSysids];
        ipc.groupsUpdate(n, { sysids }).then(() => {
            const g = state.groups ? state.groups[String(n)] : null;
            const named = g && g.name !== `组 ${n}`;
            toast.show(`已存入组 ${n}${named ? `（${g.name}）` : ''}` +
                `：${sysids.length} 架`);
        });
        return;
    }
});

// ---- stream in ---------------------------------------------------- //
ipc.onSnapshot((snap) => actions.setVehicles(snap.vehicles));

// ---- assembly ------------------------------------------------------ //
filterbar.init(Object.keys(viewModes));
events.init();
detail.init();
settingsPanel.init();
debugPanel.init();
readiness.init();
topbar.init();                 // binds store subscription + renders
subscribe(redraw);             // canvas follows every store change
fitCanvas();
