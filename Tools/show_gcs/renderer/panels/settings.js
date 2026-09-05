// panels/settings - ground-station settings modal: 外观 (accent theme
// swatches) and a read-only group overview (groups are slots 1..9
// filled with Ctrl+1..9 - naming was removed as meaningless).
import * as ipc from '../core/ipc.js';
import * as modal from '../components/modal.js';
import * as themeMenu from '../widgets/theme_menu.js';
import { actions } from '../core/state.js';

let currentEl = null;
export function isOpen() { return !!currentEl; }

function onClosed() {
    currentEl = null;
}

// renderGroupOverview - fill #group-editor with a member-count line
// per slot; no name input.
async function renderGroupOverview(box) {
    const groups = await ipc.groupsList();
    actions.setGroups(groups);
    box.innerHTML = '';
    for (let i = 1; i <= 9; i++) {
        const g = groups[String(i)];
        const row = document.createElement('div');
        row.className = 'hrow';
        row.innerHTML =
            `<span class="chip off">组 ${i}</span>` +
            `<span class="mono faint">${(g && g.sysids || []).length} 架</span>`;
        box.appendChild(row);
    }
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
        <h4 class="section-title">分组（1..9 快捷槽）</h4>
        <p class="hint">选定无人机后 Ctrl+1..9 存入对应槽；按 1..9 只看该组，0 看全队。</p>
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
    renderGroupOverview(host.querySelector('#group-editor'));
}
