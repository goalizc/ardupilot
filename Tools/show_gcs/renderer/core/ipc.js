// core/ipc - the only module that talks to the ShowGCS backend, and the
// single place where the transport is chosen:
//   - Electron: window.gcs (preload bridge, ipcRenderer under the hood)
//   - Browser:  POST /api JSON actions + GET /events Server-Sent Events
// Every other module calls these wrappers with the same signatures in
// both modes, so the UI code never knows which backend it runs on.
function isElectron() {
    return typeof window !== 'undefined' && !!window.gcs;
}

// ------------------------------------------------------------------ //
// electron transport
function electronTransport() {
    const gcs = () => window.gcs;
    return {
        detail: (sysid) => gcs().detail(sysid),
        summary: () => gcs().summary(),
        applyFilter: (query) => gcs().applyFilter(query),
        groupsList: () => gcs().groupsList(),
        groupsUpdate: (n, patch) => gcs().groupsUpdate(n, patch),
        groupsGet: (n) => gcs().groupsGet(n),
        settingsGet: () => gcs().settingsGet(),
        settingsSet: (patch) => gcs().settingsSet(patch),
        runCommand: (op) => gcs().runCommand(op),
        runDebug: (sysid, action, args) =>
            gcs().runDebug(sysid, action, args),
        subscribeDebug: (mode) => gcs().subscribeDebug(mode),
        readiness: () => gcs().readiness(),
        planeOriginSet: (origin) => gcs().planeOriginSet(origin),
        screenToOrigin: (world) => gcs().screenToOrigin(world),
        showlibList: () => gcs().showlibList(),
        showlibLoadSet: (args) => gcs().showlibLoadSet(args),
        showlibLoadZip: (args) => gcs().showlibLoadZip(args),
        showlibRemove: (args) => gcs().showlibRemove(args),
        placementCompute: (args) => gcs().placementCompute(args),
        autoAlign: (args) => gcs().autoAlign(args),
        placementLayerSet: (args) => gcs().placementLayerSet(args),
        showlibUpload: (args) => gcs().showlibUpload(args),
        onSnapshot: (cb) => gcs().onSnapshot(cb),
        onEvent: (cb) => gcs().onEvent(cb),
    };
}

// ------------------------------------------------------------------ //
// http transport
function httpTransport() {
    let es = null;
    const listeners = { snapshot: new Set(), event: new Set() };

    function ensureStream() {
        if (es) return;
        es = new EventSource('/events');
        es.addEventListener('snapshot', (ev) => {
            let snap;
            try { snap = JSON.parse(ev.data); } catch (e) { return; }
            for (const cb of listeners.snapshot) cb(snap);
        });
        es.addEventListener('event', (ev) => {
            let item;
            try { item = JSON.parse(ev.data); } catch (e) { return; }
            for (const cb of listeners.event) cb(item);
        });
    }

    async function call(name, args) {
        const r = await fetch('/api', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ name, args: args || [] }),
        });
        let j;
        try { j = await r.json(); } catch (e) {
            throw new Error(`bad response from ${name}`);
        }
        if (j && 'e' in j) throw new Error(j.e);
        return j ? j.v : undefined;
    }

    return {
        detail: (sysid) => call('fleet:detail', [sysid]),
        summary: () => call('fleet:summary', []),
        applyFilter: (query) => call('filter:apply', [query]),
        groupsList: () => call('groups:list', []),
        groupsUpdate: (n, patch) => call('groups:update', [n, patch]),
        groupsGet: (n) => call('groups:get', [n]),
        settingsGet: () => call('settings:get', []),
        settingsSet: (patch) => call('settings:set', [patch]),
        runCommand: (op) => call('cmd:run', [op]),
        runDebug: (sysid, action, args) =>
            call('debug:run', [sysid, action, args]),
        subscribeDebug: (mode) => call('debug:subscribe', [mode]),
        readiness: () => call('fleet:readiness', []),
        planeOriginSet: (origin) => call('plane:originSet', [origin]),
        screenToOrigin: (world) => call('plane:screenToOrigin', [world]),
        showlibList: () => call('showlib:list', []),
        showlibLoadSet: (args) => call('showlib:loadSet', [args]),
        showlibLoadZip: (args) => call('showlib:loadZip', [args]),
        showlibRemove: (args) => call('showlib:remove', [args]),
        placementCompute: (args) => call('placement:compute', [args]),
        autoAlign: (args) => call('auto:align', [args]),
        placementLayerSet: (args) => call('plane:placementLayerSet', [args]),
        showlibUpload: (args) => call('showlib:upload', [args]),
        onSnapshot(cb) {
            listeners.snapshot.add(cb);
            ensureStream();
        },
        onEvent(cb) {
            listeners.event.add(cb);
            ensureStream();
        },
    };
}

const transport = isElectron() ? electronTransport() : httpTransport();

export async function detail(sysid) { return transport.detail(sysid); }
export async function summary() { return transport.summary(); }
export async function applyFilter(query) { return transport.applyFilter(query); }
export async function groupsList() { return transport.groupsList(); }
export async function groupsUpdate(n, patch) {
    return transport.groupsUpdate(n, patch);
}
export async function groupsGet(n) { return transport.groupsGet(n); }
export async function settingsGet() { return transport.settingsGet(); }
export async function settingsSet(patch) { return transport.settingsSet(patch); }
export async function runCommand(op) { return transport.runCommand(op); }
export async function runDebug(sysid, action, args) {
    return transport.runDebug(sysid, action, args);
}
export async function subscribeDebug(mode) {
    return transport.subscribeDebug(mode);
}
export async function readiness() { return transport.readiness(); }
export async function planeOriginSet(origin) {
    return transport.planeOriginSet(origin);
}
export async function screenToOrigin(world) {
    return transport.screenToOrigin(world);
}
export async function showlibList() { return transport.showlibList(); }
export async function showlibLoadSet(args) {
    return transport.showlibLoadSet(args);
}
export async function showlibLoadZip(args) {
    return transport.showlibLoadZip(args);
}
export async function showlibRemove(args) {
    return transport.showlibRemove(args);
}
export async function placementCompute(args) {
    return transport.placementCompute(args);
}
export async function autoAlign(args) {
    return transport.autoAlign(args);
}
export async function placementLayerSet(args) {
    return transport.placementLayerSet(args);
}
export async function showlibUpload(args) {
    return transport.showlibUpload(args);
}
export function onSnapshot(cb) { transport.onSnapshot(cb); }
export function onEvent(cb) { transport.onEvent(cb); }
