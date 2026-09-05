// core/ipc - the only module that talks to window.gcs (the preload
// bridge).  Everything else calls these wrappers, so the bridge API
// surface is a single place to extend/test.
const gcs = () => window.gcs;

export async function detail(sysid) {
    return gcs().detail(sysid);
}
export async function summary() {
    return gcs().summary();
}
export async function applyFilter(query) {
    return gcs().applyFilter(query);
}
export async function groupsList() {
    return gcs().groupsList();
}
export async function groupsUpdate(n, patch) {
    return gcs().groupsUpdate(n, patch);
}
export async function groupsGet(n) {
    return gcs().groupsGet(n);
}
export async function runCommand(op) {
    return gcs().runCommand(op);
}
export async function runDebug(sysid, action, args) {
    return gcs().runDebug(sysid, action, args);
}
export async function subscribeDebug(mode) {
    return gcs().subscribeDebug(mode);
}
export async function readiness() {
    return gcs().readiness();
}
// onSnapshot/onEvent are the two push channels from the main process.
export function onSnapshot(cb) {
    gcs().onSnapshot(cb);
}
export function onEvent(cb) {
    gcs().onEvent(cb);
}
