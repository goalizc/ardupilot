// panels/settings - the ground-station settings card (group naming),
// same side-card treatment as the detail panel.
import * as ipc from '../core/ipc.js';
import { state, actions } from '../core/state.js';

function esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
        .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function els() {
    return {
        card: document.getElementById('settings'),
        box: document.getElementById('group-editor'),
    };
}

export function isOpen() {
    return !els().card.classList.contains('hidden');
}

export function close() {
    els().card.classList.add('hidden');
}

// open - load groups once and render the 1..9 editor rows.
export async function open() {
    const { card, box } = els();
    actions.setGroups(await ipc.groupsList());
    box.innerHTML = '';
    for (let i = 1; i <= 9; i++) {
        const g = state.groups ? state.groups[String(i)] : null;
        const row = document.createElement('div');
        row.className = 'grow';
        row.innerHTML =
            `<span class="mono">${i}</span>` +
            `<input data-g="${i}" value="${esc(g && g.name)}">` +
            `<span class="gcount">${(g && g.sysids || []).length} 架</span>`;
        box.appendChild(row);
    }
    box.querySelectorAll('input').forEach((inp) => {
        inp.addEventListener('change', () => {
            ipc.groupsUpdate(Number(inp.dataset.g), { name: inp.value });
        });
    });
    card.classList.remove('hidden');
}

// init - bind the card's own chrome (✕ close button).
export function init() {
    document.getElementById('b-settings-close').addEventListener('click', close);
}
