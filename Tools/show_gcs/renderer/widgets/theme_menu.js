// widgets/theme_menu - top-bar accent theme picker.  Switches the
// <html data-theme> immediately and persists display.theme through
// the settings IPC; the settings modal's appearance section reuses
// switchTheme so both entry points stay in sync.
import * as ipc from '../core/ipc.js';
import * as toast from './toast.js';
import { THEMES, applyTheme, DEFAULT_THEME } from '../core/theme.js';

const ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" '
    + 'stroke="currentColor" stroke-width="2" stroke-linecap="round" '
    + 'stroke-linejoin="round"><path d="M12 22a10 10 0 1 1 10-10c0 '
    + '2.2-3.6 3-5 3h-1.6a2 2 0 0 0-1.5 3.3c.5.7.2 1.7-.7 1.7"/></svg>';

let pop = null;
const current = () => document.documentElement.dataset.theme
    || DEFAULT_THEME;

// switchTheme - apply + persist one theme.
export async function switchTheme(name) {
    if (!THEMES[name]) return;
    applyTheme(name);
    try {
        const r = await ipc.settingsSet({ theme: name });
        if (r && !r.ok) toast.show('主题未能保存：配置目录不可写');
    } catch (e) { /* noop */ }
    markActive();
}

function markActive() {
    if (!pop) return;
    const t = current();
    pop.querySelectorAll('[data-theme]').forEach((b) =>
        b.classList.toggle('active', b.dataset.theme === t));
}

function renderPop(btn) {
    pop = document.createElement('div');
    pop.className = 'theme-pop';
    pop.innerHTML = Object.entries(THEMES).map(([name, t]) =>
        `<button class="theme-item" data-theme="${name}">
           <span class="swatch"></span>${t.label}</button>`).join('');
    document.body.appendChild(pop);
    const r = btn.getBoundingClientRect();
    pop.style.top = `${r.bottom + 6}px`;
    pop.style.right = `${Math.max(8, window.innerWidth - r.right)}px`;
    pop.querySelectorAll('.theme-item').forEach((b) => {
        b.style.setProperty('--sw', THEMES[b.dataset.theme].swatch);
        b.addEventListener('click', () => {
            switchTheme(b.dataset.theme);
            closePop();
        });
    });
    markActive();
}

function closePop() {
    if (pop) { pop.remove(); pop = null; }
}

function togglePop(btn) {
    if (pop) { closePop(); return; }
    renderPop(btn);
}

export function init() {
    const wrap = document.querySelector('#topbar .actions');
    if (!wrap) return;
    const btn = document.createElement('button');
    btn.id = 'b-theme';
    btn.className = 'btn ghost';
    btn.title = '主题';
    btn.innerHTML = ICON;
    btn.addEventListener('click', (e) => {
        e.stopPropagation();
        togglePop(btn);
    });
    wrap.appendChild(btn);
    document.addEventListener('click', (e) => {
        if (pop && !pop.contains(e.target) && e.target !== btn) closePop();
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') closePop();
    });
}
