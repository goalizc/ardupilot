// core/config - a single read/write point for persisted GCS display
// configuration (theme, view mode, plane origin, …).  The app loads it
// once at startup (loadConfig) and every feature initialises from the
// cached getConfig(); writes go through setConfig so they stay in one
// place instead of each widget calling settingsSet directly.
import * as ipc from './ipc.js';

let cache = null;   // the display config, populated by loadConfig()

// getConfig - synchronously read the cached display config.
export function getConfig() { return cache || {}; }

// loadConfig - fetch the persisted display config once at startup.
export async function loadConfig() {
    try {
        const r = await ipc.settingsGet();
        cache = (r && typeof r === 'object') ? r : {};   // settingsGet -> display
    } catch (e) {
        cache = {};
    }
    return cache;
}

// setConfig - persist a patch and refresh the cache.
export async function setConfig(patch) {
    const r = await ipc.settingsSet(patch || {});
    cache = { ...(cache || {}), ...(patch || {}) };
    return r;
}
