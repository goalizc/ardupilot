// core/state - single renderer-side state store (single-writer,
// many-reader).  Views and widgets never mutate foreign DOM directly:
// they read this store, mutate it through the actions below, and
// re-render from their own subscription.  Emitting on every action is
// cheap (5Hz snapshots); subscribers decide what to redraw.
export const state = {
    vehicles: [],            // latest snapshot vehicles
    matched: null,           // [sysid] from the main-process filter, or null
    selected: null,          // sysid of the last-picked vehicle (detail)
    selectedSysids: new Set(),  // multi-select (Ctrl+click)
    view: 'plane2d',         // default to the 二维 plane view
    groups: null,            // {n: {name, sysids}} loaded on settings open
    showPlacementLayer: null,  // {on, plan} placement overlay for the 2D view
    showlib: null,           // current show set {name, files:[{designed:{x,y}}]}
    showDatum: null,         // {amsl, consistent} from the snapshot (3D view)
};

const listeners = new Set();

// subscribe - register a change listener; returns an unsubscribe fn.
export function subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
}

function changed() {
    for (const fn of listeners) fn(state);
}

// ---- actions (the only writers) ---------------------------------- //
export const actions = {
    setVehicles(vehicles) {
        state.vehicles = vehicles || [];
        changed();
    },
    setMatched(ids) {
        state.matched = ids;          // null = no filter
        changed();
    },
    setView(name) {
        if (name === state.view) return;
        state.view = name;
        changed();
    },
    setGroups(groups) {
        state.groups = groups || null;
        changed();
    },
    // single selection opens the detail card for sysid
    select(sysid) {
        state.selected = sysid;
        state.selectedSysids.clear();
        changed();
    },
    // Ctrl+click toggles a vehicle in the multi-selection
    toggleMulti(sysid) {
        if (state.selectedSysids.has(sysid)) {
            state.selectedSysids.delete(sysid);
        } else {
            state.selectedSysids.add(sysid);
        }
        changed();
    },
    // marquee selection: replace the multi-selection with ids (append
    // when the caller already merged under Ctrl); leaves the single
    // selection (detail window) untouched.
    setMultiSelect(ids) {
        state.selectedSysids = new Set(ids || []);
        changed();
    },
    clearSelection() {
        state.selected = null;
        state.selectedSysids.clear();
        changed();
    },
    // placement layer toggle for the 2D view (overlay showing designed
    // positions, vehicle positions and their match lines).
    setShowPlacementLayer(layer) {
        state.showPlacementLayer = layer || null;
        changed();
    },
    // current show set (its files' designed positions are drawn on the 2D)
    setShowlib(lib) {
        state.showlib = lib || null;
        changed();
    },
    // show datum: the firmware SHOW_ORIGIN_AMSL (mm -> m, null = unset) plus
    // whether every reporting vehicle agreed on it.  The 3D view must not draw
    // a height comparison when this is unset or inconsistent.
    setShowDatum(d) {
        state.showDatum = d || null;
        changed();
    },
};
