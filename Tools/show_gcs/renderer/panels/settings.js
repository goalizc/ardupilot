// panels/settings - ground-station settings modal: 外观 (accent theme
// swatches) and a read-only group overview (groups are slots 1..9
// filled with Ctrl+1..9 - naming was removed as meaningless).
import * as ipc from '../core/ipc.js';
import * as modal from '../components/modal.js';
import * as themeMenu from '../widgets/theme_menu.js';
import * as filterbar from '../widgets/filterbar.js';

let currentEl = null;
export function isOpen() { return !!currentEl; }

function onClosed() {
    currentEl = null;
}

// renderGroupPicker - compact button row: 全队 + 组 1..9 with member
// counts; clicking switches the fleet view to that group (and closes
// the modal so the effect is visible).
async function renderGroupPicker(box, close) {
    const groups = await ipc.groupsList();
    box.innerHTML = '';
    const make = (label, n, count) => {
        const b = document.createElement('button');
        b.className = 'btn secondary group-pick';
        b.dataset.group = String(n);
        if (n === 0) {
            b.textContent = label;
        } else {
            b.innerHTML = `组 ${n} <span class="cnt">${count} 架</span>`;
            b.classList.toggle('has', count > 0);
        }
        b.addEventListener('click', async () => {
            await filterbar.selectGroup(n);
            close();
        });
        box.appendChild(b);
    };
    make('全队', 0, null);
    for (let i = 1; i <= 9; i++) {
        const g = groups[String(i)];
        make('', i, (g && g.sysids || []).length);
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
        <h4 class="section-title">分组（点击直接查看）</h4>
        <div id="group-editor" class="btnrow group-picker"></div>
        <p class="hint">选定后 Ctrl+1..9 存入对应组；数字键 1..9 快速切组，0 全队。</p>
      </section>`;
    const { el, close } = modal.openModal({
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
    renderGroupPicker(host.querySelector('#group-editor'), close);
}
