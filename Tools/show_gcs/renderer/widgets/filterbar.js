// widgets/filterbar - toolbar row inside the stage card: preset
// dropdown + advanced query + selection count.  Query/preset results
// land in the store (matched).  Owns #selcount rendering (selection
// count chip) through a store subscription.
import * as ipc from '../core/ipc.js';
import { state, actions, subscribe } from '../core/state.js';

const queryEl = () => document.getElementById('query');
const presetEl = () => document.getElementById('fpreset');
const selEl = () => document.getElementById('selcount');

async function applyQuery(text) {
    try {
        const ids = await ipc.applyFilter(text);
        actions.setMatched(ids);         // null = no filter, [] = none
    } catch (e) {
        queryEl().classList.add('bad');
    }
}

function clearFilter() {
    queryEl().value = '';
    actions.setMatched(null);
}

// focusQuery - '/' shortcut target.
export function focusQuery() {
    queryEl().focus();
    queryEl().select();
}

// setQueryValue - show a query token (used by group switching); does
// not apply it.
export function setQueryValue(text) {
    queryEl().value = text;
}

// selectGroup - switch the fleet view to a group slot (shared by the
// number keys and the settings picker).  n=0 shows the whole fleet.
export async function selectGroup(n) {
    if (n === 0) {
        setQueryValue('');
        actions.setMatched(null);
        return;
    }
    const ids = await ipc.groupsGet(n);
    actions.setMatched(ids.length ? ids : []);
    setQueryValue(ids.length ? `group:${n}` : '');
}

function syncPreset() {
    const p = presetEl();
    if (p.value) {
        queryEl().value = p.value;
        applyQuery(p.value);
    } else {
        clearFilter();
    }
}

function renderSelCount() {
    const n = state.selectedSysids.size;
    selEl().textContent = n ? `已选 ${n}` : '';
}

export function init() {
    queryEl().addEventListener('input', () => queryEl().classList.remove('bad'));
    queryEl().addEventListener('keydown', (e) => {
        if (e.key === 'Enter') applyQuery(queryEl().value);
        if (e.key === 'Escape') clearFilter();
    });
    presetEl().addEventListener('change', syncPreset);
    subscribe(renderSelCount);
    renderSelCount();
}
