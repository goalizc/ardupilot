// widgets/filterbar - filter row: preset dropdown, advanced query
// input, and the view-mode switcher.  Query/preset results land in the
// store (matched); the store subscription re-renders the fleet views.
import * as ipc from '../core/ipc.js';
import { state, actions } from '../core/state.js';

const queryEl = () => document.getElementById('query');
const presetEl = () => document.getElementById('fpreset');

async function applyQuery(text) {
    try {
        const ids = await ipc.applyFilter(text);
        actions.setMatched(ids);        // null = no filter, [] = none matched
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

function syncPreset() {
    const p = presetEl();
    if (p.value) {
        queryEl().value = p.value;
        applyQuery(p.value);
    } else {
        clearFilter();
    }
}

function viewButtonActive(name) {
    document.querySelectorAll('#viewmode button').forEach((b) => {
        b.classList.toggle('active', b.dataset.vm === name);
    });
}

// init - bind the row's own controls.  viewNames lists the registered
// view modes (placeholders stay disabled in the HTML).
export function init(viewNames) {
    queryEl().addEventListener('input', () => queryEl().classList.remove('bad'));
    queryEl().addEventListener('keydown', (e) => {
        if (e.key === 'Enter') applyQuery(queryEl().value);
        if (e.key === 'Escape') clearFilter();
    });
    presetEl().addEventListener('change', syncPreset);
    document.querySelectorAll('#viewmode button').forEach((btn) => {
        btn.addEventListener('click', () => {
            const name = btn.dataset.vm;
            if (!viewNames.includes(name) || btn.disabled) return;
            actions.setView(name);
            viewButtonActive(name);
        });
    });
    viewButtonActive(state.view);
}
