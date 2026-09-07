// panels/settings - ground-station settings modal: 外观 (theme
// swatches) and a one-line group picker.  Group buttons show a custom
// name when one exists (right-click to rename, persisted), otherwise
// the slot label 组 N.  All visuals come from styles/ components.
import * as ipc from '../core/ipc.js';
import * as modal from '../components/modal.js';
import * as themeMenu from '../widgets/theme_menu.js';
import * as theme from '../core/theme.js';
import { actions, state } from '../core/state.js';
import * as filterbar from '../widgets/filterbar.js';
import * as toast from '../widgets/toast.js';
import { openPop } from '../components/popover.js';

let currentEl = null;
export function isOpen() { return !!currentEl; }

function onClosed() {
    currentEl = null;
}

// visibleName - a real custom name overrides the slot label.
function visibleName(n, g) {
    const name = g && g.name;
    return (name && name !== `组 ${n}`) ? name : `组 ${n}`;
}

// renameGroup - right-click on a group button opens the shared
// popover with a name input; empty input clears the custom name.
function renameGroup(n, anchor, refresh) {
    const root = document.createElement('div');
    root.className = 'stack';
    root.style.gap = '4px';
    root.innerHTML =
        `<div class="pop-head"><span class="lbl">重命名 组 ${n}</span></div>
         <input type="text" placeholder="组名（留空恢复 组 N）">`;
    const input = root.querySelector('input');
    const done = async () => {
        const name = input.value.trim();
        const r = await ipc.groupsUpdate(n, { name });
        if (r && !r.ok) {
            toast.show('组名保存失败：配置目录不可写');
            return;
        }
        closePop();
        refresh();
    };
    const row = document.createElement('div');
    row.className = 'pop-actions';
    const ok = document.createElement('button');
    ok.className = 'btn primary';
    ok.textContent = '保存';
    const cancel = document.createElement('button');
    cancel.className = 'btn ghost';
    cancel.textContent = '取消';
    cancel.addEventListener('click', () => closePop());
    ok.addEventListener('click', done);
    input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') done();
    });
    row.appendChild(ok);
    row.appendChild(cancel);
    root.appendChild(row);
    const pop = openPop({ anchor, content: root });
    currentPop = pop;
}

let currentPop = null;
function closePop() {
    if (currentPop) { currentPop.close(); currentPop = null; }
}

// renderGroupPicker - one line of buttons (scrolls, never wraps):
// 全队 + 组 1..9, member counts on filled slots.
async function renderGroupPicker(box, close) {
    const groups = await ipc.groupsList();
    box.innerHTML = '';
    const mkAll = document.createElement('button');
    mkAll.className = 'btn secondary group-pick';
    mkAll.dataset.group = '0';
    mkAll.textContent = '全队';
    mkAll.title = '显示全队';
    mkAll.addEventListener('click', async () => {
        await filterbar.selectGroup(0);
        close();
    });
    box.appendChild(mkAll);
    for (let i = 1; i <= 9; i++) {
        const g = groups[String(i)];
        const count = (g && g.sysids || []).length;
        const btn = document.createElement('button');
        btn.className = 'btn secondary group-pick' + (count ? ' has' : '');
        btn.dataset.group = String(i);
        btn.title = `组 ${i}（右键重命名）`;
        btn.innerHTML = `<span class="gname">${visibleName(i, g)}</span>`
            + (count ? `<span class="cnt">${count} 架</span>` : '');
        btn.addEventListener('click', async () => {
            await filterbar.selectGroup(i);
            close();
        });
        btn.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            closePop();
            renameGroup(i, btn, () => renderGroupPicker(box, close));
        });
        box.appendChild(btn);
    }
}

export async function open() {
    if (currentEl) return;
    const host = document.createElement('div');
    host.className = 'stack';
    host.innerHTML = `
      <section>
        <h4 class="section-title">外观 · 主题</h4>
        <div class="btnrow theme-swatches"></div>
      </section>
      <section>
        <h4 class="section-title">舞步原点（二维/对位基准）</h4>
        <div class="formrow origin-form">
          <input id="origin-lat" type="number" step="any" placeholder="纬度">
          <input id="origin-lng" type="number" step="any" placeholder="经度">
          <input id="origin-ori" type="number" step="any" placeholder="朝向°">
          <button id="b-origin-save" class="btn primary">保存原点</button>
        </div>
        <p class="hint">与机侧 SHOW_ORIGIN_LAT/LNG/ORIENTATION 设同一值；保存后二维视图按
          它显示机队摆位。</p>
      </section>
      <section>
        <h4 class="section-title">舞步集</h4>
        <div class="formrow showzip-row">
          <input id="showzip-file" type="file" accept=".zip" class="hidden-input"
                 aria-label="选择舞步集 zip">
          <button id="b-showzip-pick" class="btn secondary" type="button">选择文件</button>
          <span id="showzip-filename" class="showzip-filename">未选择文件</span>
          <button id="b-showzip-load" class="btn primary" type="button">加载舞步集 (ZIP)</button>
        </div>
        <div id="showlib-list" class="showlib-list"></div>
        <p class="hint">选择一个包含各 .show 与 show-init.json 的 zip 包；选择后点
          「加载舞步集」才真正入库。已加载的舞步集会保留，可直接再次选用。</p>
      </section>
      <section>
        <h4 class="section-title">分组</h4>
        <div id="group-editor" class="btnrow group-picker"></div>
        <p class="hint">点击按钮切到该组；Ctrl+1..9 存入当前选定、数字键 1..9 快速切换、0 全队；
          右键组按钮可重命名。</p>
      </section>`;
    const { el, close } = modal.openModal({
        title: '地面站设置',
        body: host,
        onClose: onClosed,
    });
    currentEl = el;
    ipc.settingsGet().then((d) => {
        const o = d && d.planeOrigin;
        if (o) {
            host.querySelector('#origin-lat').value = o.lat;
            host.querySelector('#origin-lng').value = o.lng;
            host.querySelector('#origin-ori').value = o.orientation || 0;
        }
    }).catch(() => {});
    host.querySelector('#b-origin-save').addEventListener('click', async () => {
        const num = (sel) => Number(host.querySelector(sel).value);
        const origin = { lat: num('#origin-lat'), lng: num('#origin-lng'),
                         orientation: num('#origin-ori') || 0 };
        if (!origin.lat || !origin.lng) {
            toast.show('请输入纬度与经度');
            return;
        }
        const r = await ipc.planeOriginSet(origin);
        toast.show(r && r.ok ? '舞步原点已保存' : '原点保存失败');
    });
    // load a舞步集 zip: read the chosen file's bytes, POST to the server,
    // which unpacks it (zlib) and stores the show set.
    const zipInput = host.querySelector('#showzip-file');
    const loadZip = () => {
        const f = zipInput && zipInput.files && zipInput.files[0];
        if (!f) { toast.show('请先选择一个舞步集 zip 文件'); return; }
        f.arrayBuffer().then((ab) => {
            const base64 = btoa(String.fromCharCode(...new Uint8Array(ab)));
            return ipc.showlibLoadZip({ dir: f.name.replace(/\.zip$/, ''), zip: base64 });
        }).then((r) => {
            if (r && r.ok) toast.show(`舞步集已加载：${(r.showset && r.showset.name) || ''}`);
            else toast.show((r && r.reason) || '舞步集加载失败');
        }).catch(() => toast.show('读取 zip 失败'));
    };
    const loadBtn = host.querySelector('#b-showzip-load');
    if (loadBtn) loadBtn.addEventListener('click', loadZip);
    // 选择文件只记录, 不自动加载; 点「加载舞步集」才真正入库.
    const pickBtn = host.querySelector('#b-showzip-pick');
    const filename = host.querySelector('#showzip-filename');
    if (pickBtn) pickBtn.addEventListener('click', () => zipInput && zipInput.click());
    if (zipInput) zipInput.addEventListener('change', () => {
        const f = zipInput.files && zipInput.files[0];
        if (filename) filename.textContent = f ? f.name : '未选择文件';
        if (loadBtn) loadBtn.classList.toggle('ready', !!f);
    });
    // 已加载舞步集列表 (历史记录): 从 showlib:list 拉取并展示.
    const showlibList = host.querySelector('#showlib-list');
    const renderShowlibs = () => ipc.showlibList().then((r) => {
        const libs = (r && r.showlibs) || [];
        if (!showlibList) return;
        showlibList.innerHTML = '';
        if (!libs.length) {
            showlibList.textContent = '尚未加载舞步集';
            showlibList.classList.add('empty');
            return;
        }
        showlibList.classList.remove('empty');
        for (const s of libs.slice().reverse()) {
            const row = document.createElement('div');
            row.className = 'showlib-item';
            row.title = s.dir;
            const name = document.createElement('span');
            name.className = 'showlib-name';
            name.textContent = s.dir || s.name || '舞步集';   // 完整路径
            const meta = document.createElement('span');
            meta.className = 'showlib-meta';
            meta.textContent = `${(s.files || []).length} 文件`;
            const rm = document.createElement('button');
            rm.type = 'button';
            rm.className = 'showlib-rm';
            rm.title = '移除该舞步集';
            rm.textContent = '×';
            rm.addEventListener('click', (e) => {
                e.stopPropagation();   // 不触发选中
                ipc.showlibRemove({ dir: s.dir }).then(() => {
                    toast.show('已移除舞步集');
                    renderShowlibs();
                    if (state.showlib && state.showlib.dir === s.dir) {
                        actions.setShowlib(null);
                    }
                }).catch(() => {});
            });
            row.appendChild(name);
            row.appendChild(meta);
            row.appendChild(rm);
            row.addEventListener('click', () => {
                actions.setShowlib(s);   // 选用该舞步集 -> 二维视图显示位点
                showlibList.querySelectorAll('.showlib-item')
                    .forEach((x) => x.classList.toggle('active', x === row));
                toast.show('已选用舞步集');
            });
            showlibList.appendChild(row);
        }
    }).catch(() => {});
    renderShowlibs();
    const swatches = host.querySelector('.theme-swatches');
    for (const [name, t] of Object.entries(theme.THEMES)) {
        const b = document.createElement('button');
        b.className = 'btn secondary';
        b.dataset.theme = name;
        b.title = t.label;
        b.textContent = t.label;
        b.addEventListener('click', () => {
            themeMenu.switchTheme(name);
            swatches.querySelectorAll('button')
                .forEach((x) => x.classList.toggle('active', x === b));
        });
        swatches.appendChild(b);
    }
    renderGroupPicker(host.querySelector('#group-editor'), close);
}
