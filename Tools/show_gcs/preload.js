// preload - exposes a minimal, explicit API to the renderer.  The
// renderer never touches Node/Electron APIs directly.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('gcs', {
    onSnapshot(cb) {
        ipcRenderer.on('fleet:snapshot', (_e, snap) => cb(snap));
    },
    onEvent(cb) {
        ipcRenderer.on('fleet:event', (_e, ev) => cb(ev));
    },
    runCommand(op) { return ipcRenderer.invoke('cmd:run', op); },
    summary() { return ipcRenderer.invoke('fleet:summary'); },
    detail(sysid) { return ipcRenderer.invoke('fleet:detail', sysid); },
    applyFilter(query) {
        return ipcRenderer.invoke('filter:apply', query);
    },
    groupsList() { return ipcRenderer.invoke('groups:list'); },
    groupsUpdate(n, patch) { return ipcRenderer.invoke('groups:update', n, patch); },
    groupsGet(n) { return ipcRenderer.invoke('groups:get', n); },
    settingsGet() { return ipcRenderer.invoke('settings:get'); },
    settingsSet(patch) { return ipcRenderer.invoke('settings:set', patch); },
    runDebug(sysid, action, args) {
        return ipcRenderer.invoke('debug:run', sysid, action, args);
    },
    subscribeDebug(mode) { return ipcRenderer.invoke('debug:subscribe', mode); },
    readiness() { return ipcRenderer.invoke('fleet:readiness'); },
    planeOriginSet(origin) {
        return ipcRenderer.invoke('plane:originSet', origin);
    },
    screenToOrigin(world) {
        return ipcRenderer.invoke('plane:screenToOrigin', world);
    },
    showlibList() { return ipcRenderer.invoke('showlib:list'); },
    showlibLoadSet(args) { return ipcRenderer.invoke('showlib:loadSet', args); },
    showlibLoadZip(args) { return ipcRenderer.invoke('showlib:loadZip', args); },
    showlibRemove(args) { return ipcRenderer.invoke('showlib:remove', args); },
    placementCompute(args) {
        return ipcRenderer.invoke('placement:compute', args);
    },
    autoAlign(args) { return ipcRenderer.invoke('auto:align', args); },
    placementLayerSet(args) {
        return ipcRenderer.invoke('plane:placementLayerSet', args);
    },
    showlibUpload(args) { return ipcRenderer.invoke('showlib:upload', args); },
});
