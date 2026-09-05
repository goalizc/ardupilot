// panels/settings - ground-station settings modal (spec v2): 外观
// (accent theme swatches, applies immediately; persistence lands with
// the settings IPC) and group naming 1..9.
import * as ipc from '../core/ipc.js';
import * as modal from '../components/modal.js';
import * as themeMenu from '../widgets/theme_menu.js';
import { actions } from '../core/state.js';
import * as toast from '../widgets/toast.js';

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;')
    .replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

let currentEl = null;
export function isOpen() { return !!currentEl; }

function onClosed() {
    currentEl = null;
}

// renderGroupEditor - fill #group-editor with rows 1..9.
async function renderGroupEditor(box) {
    const groups = await ipc.groupsList();
    actions.setGroups(groups);
    box.innerHTML = '';
    for (let i = 1; i <= 9; i++) {
        const g = groups[String(i)];
        const row = document.createElement('div');
        row.className = 'hrow grow';
        row.innerHTML =
            `<span class="mono dim">${i}</span>` +
            `<input data-g="${i}" value="${esc(g && g.name)}">` +
            `<span class="mono faint">${(g && g.sysids || []).length} 架</span>`;
        box.appendChild(row);
    }
    box.querySelectorAll('input').forEach((inp) => {
        inp.addEventListener('change', () => {
            ipc.groupsUpdate(Number(inp.dataset.g), { name: inp.value })
                .then((r) => { if (r && !r.ok) {
                    toast.show('分组改名保存失败：配置目录不可写');
                } });
        });
    });
}

export async function open() {
    if (currentEl) return;
    const host = document.createElement('div');
    host.className = 'stack';
    host.innerHTML = `
      <section>
        <h4 class="section-title">外观 · 主题</h4>
        <div class="btnrow theme-swatches">
          <button class="btn secondary" data-theme="night-cyan"
            title="夜空电青">夜空电青</button>
          <button class="btn secondary" data-theme="amber"
            title="控台琥珀">控台琥珀</button>
          <button class="btn secondary" data-theme="magenta"
            title="品红紫">品红紫</button>
        </div>
      </section>
      <section>
        <h4 class="section-title">分组命名（1..9）</h4>
        <p class="hint">选定无人机后 Ctrl+1..9 存入分组；按 1..9 切到该组，0 看全队。</p>
        <div id="group-editor" class="stack"></div>
      </section>`;
    const { el } = modal.openModal({
        title: '地面站设置',
        body: host,
        onClose: onClosed,
    });
    currentEl = el;
    host.querySelectorAll('.theme-swatches button').forEach((b) => {
        b.addEventListener('click', () => {
            themeMenu.switchTheme(b.dataset.theme);
            host.querySelectorAll('.theme-swatches button')
                .forEach((x) => x.classList.toggle('active', x === b));
        });
    });
    renderGroupEditor(host.querySelector('#group-editor'));
}
