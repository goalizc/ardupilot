// core/placement - the ONE placement-layer toggle and refresh.
//
// Two entry points share it: the 2D toolbar button (app.js) and the 3D
// toolbar button (views/three3d.js).  A view must never flip
// state.showPlacementLayer by itself: turning the flag on without computing a
// plan draws an empty layer silently (the defect this replaces), and a plan
// that is never recomputed keeps a stale match/overDev classification - that
// classification is decided at compute time from the vehicle positions while
// the line endpoints are live.  Living in core/ rather than app.js lets a view
// import it without the cycle app.js -> views/three3d.js -> app.js.
import * as ipc from './ipc.js';
import { state, actions } from './state.js';
import * as plane2d from '../views/plane2d.js';
import * as toast from '../widgets/toast.js';

let layer = null;               // cached {on: true, plan}
let key = null;                 // the placementKey the cache was computed for
let timer = null;

// computePlacement - ask the server for a plan for the current state.
// Resolves to {plan, key} (key captured with the REQUEST, so a fleet that
// moved during the round trip leaves the cache stale and triggers another
// pass) or null.  Never rejects: a transport error must not become an
// unhandled rejection.
export function computePlacement() {
    const k = plane2d.placementKey(state.planeOrigin, state.vehicles);
    return ipc.showlibList()
        .then((libRes) => {
            const showlibs = (libRes && libRes.showlibs) || [];
            const showset = showlibs[showlibs.length - 1];
            if (!showset) { toast.show('请先加载舞步集'); return null; }
            const veh = state.vehicles.filter((v) => typeof v.x === 'number')
                .map((v) => ({ sysid: v.sysid, rx: v.x, ry: v.y }));
            return ipc.placementCompute({ showset, vehicles: veh });
        })
        .then((r) => {
            if (r && r.ok) return { plan: r.plan, key: k };
            if (r && r.reason) toast.show(r.reason);
            return null;
        })
        .catch(() => null);
}

// toggle - flip the layer.  Turning it ON always has a computed plan behind
// it (reusing the cache only while the key it was computed for is unchanged);
// turning it OFF clears the layer.  Shared verbatim by both toolbars.
export function toggle() {
    const cur = state.showPlacementLayer;
    if (cur && cur.on) {
        actions.setShowPlacementLayer(null);
        key = null;
        return;
    }
    const k = plane2d.placementKey(state.planeOrigin, state.vehicles);
    if (layer && layer.plan && key === k) {
        actions.setShowPlacementLayer(layer);
        return;
    }
    computePlacement().then((out) => {
        if (!out) return;
        layer = { on: true, plan: out.plan };
        key = out.key;
        actions.setShowPlacementLayer(layer);
    });
}

// scheduleRefresh - while the layer is OPEN it must never keep a stale
// classification on screen: a frozen plan colours the line green from
// match/overDev membership decided at compute time while the vehicle endpoint
// is live, so a fleet that drifted past the threshold still shows green.
// Recompute whenever the key changes.  Debounced because the key carries raw
// vehicle x/y (jitter at the snapshot rate) and every recompute is a server
// round trip.  Chosen over hiding the overlay until it is fresh: hiding would
// blank the layer on every jitter, making it useless exactly while the
// operator is positioning the fleet.
const PLACEMENT_REFRESH_MS = 200;
export function scheduleRefresh() {
    const cur = state.showPlacementLayer;
    if (!cur || !cur.on) return;
    if (key === plane2d.placementKey(state.planeOrigin, state.vehicles)) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
        timer = null;
        const live = state.showPlacementLayer;
        if (!live || !live.on) return;
        computePlacement().then((out) => {
            // failed/refused refresh: hide the stale plan rather than leave
            // its previous deviation colours on screen
            if (!out) { actions.setShowPlacementLayer(null); return; }
            layer = { on: true, plan: out.plan };
            key = out.key;
            actions.setShowPlacementLayer(layer);
        });
    }, PLACEMENT_REFRESH_MS);
}

// clearCache - forget the cached plan (used by auto-align, which changes the
// origin and dance rotation the next plan must be computed for).
export function clearCache() {
    layer = null;
    key = null;
}
