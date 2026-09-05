// widgets/events - the bottom event stream.  Long-term log of fleet
// events (STATUSTEXT/alerts), newest on top, capped at 200 entries.
import * as ipc from '../core/ipc.js';

const MAX = 200;

function push(ev) {
    const box = document.getElementById('events');
    const div = document.createElement('div');
    div.className = 'ev';
    const t = new Date(ev.ts);
    const cls = ev.level === 'error' ? 'lv-err'
        : (ev.level === 'warn' ? 'lv-warn' : '');
    div.innerHTML =
        `<span class="t">${String(t.getHours()).padStart(2, '0')}:` +
        `${String(t.getMinutes()).padStart(2, '0')}:` +
        `${String(t.getSeconds()).padStart(2, '0')}</span>` +
        `<span>sys${ev.sysid}</span><span class="${cls}"></span>` +
        `<span>${(ev.text || '').replace(/</g, '&lt;')}</span>`;
    box.prepend(div);
    while (box.children.length > MAX) box.lastChild.remove();
}

export function init() {
    ipc.onEvent(push);
}
