// widgets/theme_menu - top-bar accent theme picker (shared .pop
// component).  Applies the theme immediately and persists
// display.theme through the settings IPC; the settings modal's
// appearance section reuses switchTheme.
import * as config from '../core/config.js';
import * as toast from './toast.js';
import { THEMES, applyTheme, DEFAULT_THEME } from '../core/theme.js';
import { openPop, closePop } from '../components/popover.js';

const ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" '
    + 'stroke="currentColor" stroke-width="2" stroke-linecap="round" '
    + 'stroke-linejoin="round"><path d="M12 22a10 10 0 1 1 10-10c0 '
    + '2.2-3.6 3-5 3h-1.6a2 2 0 0 0-1.5 3.3c.5.7.2 1.7-.7 1.7"/></svg>';

const current = () => document.documentElement.dataset.theme
    || DEFAULT_THEME;

// switchTheme - apply + persist one theme.
export async function switchTheme(name) {
    if (!THEMES[name]) return;
    applyTheme(name);
    try {
        const r = await config.setConfig({ theme: name });
        if (r && !r.ok) toast.show('主题未能保存：配置目录不可写');
    } catch (e) { /* noop */ }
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
        const root = document.createElement('div');
        root.innerHTML = Object.entries(THEMES).map(([name, t]) =>
            `<button class="item" data-theme="${name}">
               <span class="swatch"></span>${t.label}</button>`).join('');
        root.querySelectorAll('.item').forEach((b) => {
            b.style.setProperty('--sw', THEMES[b.dataset.theme].swatch);
            b.classList.toggle('active', b.dataset.theme === current());
            b.addEventListener('click', () => {
                switchTheme(b.dataset.theme);
                closePop();
            });
        });
        openPop({ anchor: btn, content: root });
    });
    wrap.appendChild(btn);
}
