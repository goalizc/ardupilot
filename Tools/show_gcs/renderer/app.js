// app - renderer entry (visual v2): assembles the modules around the
// shared canvas and the viewMode registry (currently the point-field
// is the only registered view; registering another view re-enables the
// toolbar switcher).  Global shortcuts orchestrate module APIs; each
// module owns its own DOM region.
import * as ipc from './core/ipc.js';
import { state, actions, subscribe } from './core/state.js';
import * as theme from './core/theme.js';
import * as pointsView from './views/points.js';
import * as vehicle from './panels/vehicle.js';
import * as modal from './components/modal.js';
import * as topbar from './widgets/topbar.js';
import * as filterbar from './widgets/filterbar.js';
import * as events from './widgets/events.js';
import * as toast from './widgets/toast.js';
import * as themeMenu from './widgets/theme_menu.js';

const canvas = document.getElementById('points');
const ctx = canvas.getContext('2d');
const emptyState = document.getElementById('emptystate');

// viewMode registry: add card/GPS/3D renderers here later.  A view is
// { label, draw(ctx), hit(x, y) }.
const viewModes = {
    points: {
        label: '点阵',
        draw: () => pointsView.draw(ctx),
        hit: (x, y) => pointsView.hit(x, y),
    },
};
const registeredViews = () => Object.keys(viewModes);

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
canvas.addEventListener('click', (e) => {
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const sysid = viewModes[state.view].hit(x, y);
    if (sysid === null) { actions.clearSelection(); return; }
    if (e.ctrlKey || e.metaKey) {
        actions.toggleMulti(sysid);
    } else {
        actions.select(sysid);
        vehicle.open(sysid);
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
        if (modal.isOpen()) modal.closeTop();
        else actions.clearSelection();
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
theme.applyTheme(theme.resolveThemeName(null));   // index default in HTML
// restore the persisted theme once settings arrive
ipc.settingsGet().then((display) => {
    theme.applyTheme(theme.resolveThemeName(display));
}).catch(() => {});
void registeredViews;                              // registry count hook
filterbar.init();
events.init();
themeMenu.init();
topbar.init();
subscribe(redraw);
fitCanvas();
