// main - ShowGCS Electron shell.  All model/pipeline logic lives in
// fleet/gcs_core.js (pure Node); this file only wires the app core to
// a BrowserWindow: snapshots/events are forwarded over the preload IPC
// bridge and renderer commands arrive via ipcMain, one thin handler
// per core action.  Run with a system Electron:
//   electron . --ports 14650 [--tcp 127.0.0.1:5760]
const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const { ShowGcsApp, parseArgs, actions } = require('./fleet/gcs_core.js');
const { snapshot } = require('./main_snapshot.js');

let appInst = null;

function createWindow() {
    const win = new BrowserWindow({
        width: 1280,
        height: 800,
        backgroundColor: '#F2F5F9',
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false,
        },
    });
    win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
    return win;
}

// registerIpc - wire renderer-facing IPC handlers to an app instance.
// Each handler is a one-line adapter over the shared action surface.
function registerIpc(inst) {
    const A = actions(inst);
    // app core -> windows: forward push streams over IPC
    const off = inst.onPush((type, payload) => {
        const channel = type === 'snapshot' ? 'fleet:snapshot'
            : 'fleet:event';
        for (const win of BrowserWindow.getAllWindows()) {
            win.webContents.send(channel, payload);
        }
    });
    ipcMain.handle('cmd:run', (_e, op) => A.cmdRun(op));
    ipcMain.handle('fleet:detail', (_e, sysid) => A.detail(sysid));
    ipcMain.handle('fleet:summary', () => A.summary());
    ipcMain.handle('filter:apply', (_e, query) => A.applyFilter(query));
    ipcMain.handle('groups:list', () => A.groupsList());
    ipcMain.handle('groups:update', (_e, n, patch) =>
        A.groupsUpdate(n, patch));
    ipcMain.handle('groups:get', (_e, n) => A.groupsGet(n));
    ipcMain.handle('settings:get', () => A.settingsGet());
    ipcMain.handle('settings:set', (_e, patch) => A.settingsSet(patch));
    ipcMain.handle('debug:run', (_e, sysid, action, args) =>
        A.debugRun(sysid, action, args));
    ipcMain.handle('debug:subscribe', (_e, mode) =>
        A.debugSubscribe(mode));
    ipcMain.handle('fleet:readiness', () => A.readiness());
    ipcMain.handle('plane:originSet', (_e, origin) => A.planeOriginSet(origin));
    ipcMain.handle('plane:screenToOrigin', (_e, world) =>
        A.screenToOrigin(world));
    ipcMain.handle('showlib:list', () => A.showlibList());
    ipcMain.handle('showlib:loadSet', (_e, args) => A.showlibLoadSet(args));
    ipcMain.handle('showlib:loadZip', (_e, args) => A.showlibLoadZip(args));
    ipcMain.handle('showlib:remove', (_e, args) => A.showlibRemove(args));
    ipcMain.handle('placement:compute', (_e, args) =>
        A.placementCompute(args));
    ipcMain.handle('auto:align', (_e, args) => A.autoAlign(args));
    ipcMain.handle('plane:placementLayerSet', (_e, args) =>
        A.placementLayerSet(args));
    ipcMain.handle('showlib:upload', (_e, args) => A.showlibUpload(args));
    return off;
}

function main() {
app.whenReady().then(() => {
    const args = parseArgs(process.argv);
    appInst = new ShowGcsApp(args);
    appInst.start();
    registerIpc(appInst);
    createWindow();

    app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
});

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
});
}

if (require.main === module) {
    main();
}

module.exports = { ShowGcsApp, parseArgs, snapshot, registerIpc };
