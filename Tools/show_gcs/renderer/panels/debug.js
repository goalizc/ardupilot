// panels/debug - per-vehicle near-field debug card (spec 5.0b):
// telemetry subscription, sensor calibration, motor test, param
// read/write, prearm/arm/disarm/reboot and mode switching.  Ops go
// through core/ipc semantic actions; the main process maps them to
// MAVLink (link/debug_cmds.js).  Destructive actions need a two-step
// confirm (DESIGN.md graded confirmation).
import * as ipc from '../core/ipc.js';
import { state, subscribe } from '../core/state.js';
import * as toast from '../widgets/toast.js';

function els() {
    return {
        card: document.getElementById('debug'),
        target: document.getElementById('debug-target'),
        body: document.getElementById('debug-body'),
    };
}

export function isOpen() {
    return !els().card.classList.contains('hidden');
}

export function open() {
    els().card.classList.remove('hidden');
    render();
}

export function close() {
    els().card.classList.add('hidden');
}

function sysid() {
    return state.selected;
}

// twoStep - arm a destructive button; the second click within 3s runs.
function twoStep(btn, fn) {
    let armed = false;
    btn.addEventListener('click', () => {
        if (!armed) {
            armed = true;
            const orig = btn.textContent;
            btn.textContent = `再点一次确认 ${orig}？`;
            btn.classList.add('danger');
            setTimeout(() => {
                armed = false;
                btn.textContent = orig;
                btn.classList.remove('danger');
            }, 3000);
            return;
        }
        armed = false;
        fn();
    });
}

async function send(action, args, verb, armedBtn) {
    const s = sysid();
    if (s === null) return;
    if (armedBtn) armedBtn.classList.remove('danger');
    const r = await ipc.runDebug(s, action, args || {});
    if (r && r.ok) {
        toast.show(`${verb}已发送 sys${s}`);
    } else {
        toast.show(`无链路或命令失败 sys${s}（先连接再调试）`);
    }
}

function fmt(v, d = '-') { return (v === undefined || v === null) ? d : v; }

// render - (re)draw the card body for the currently selected vehicle
// and re-bind its controls.  Cheap enough for open/refresh actions.
export async function render() {
    const s = sysid();
    const { target, body } = els();
    target.textContent = s === null ? '' : `sys${s}`;
    const d = s === null ? null : await ipc.detail(s);
    const t = d && d.telemetry ? d.telemetry : {};
    const h = t.health || {};
    const armed = d ? d.armed : false;

    body.innerHTML =
        `<div class="dbg-section">
          <h4>遥测订阅（近场）</h4>
          <div class="dbg-monitor">
            <span class="k">模式</span><span>${d ? fmt(d.mode) : '-'}
              ${armed ? '<span class="dbg-armed">· 已解锁</span>' : '· 已上锁'}</span>
            <span class="k">roll/pitch</span><span>${fmt(t.roll, '-')?.toFixed ? t.roll.toFixed(2) : fmt(t.roll)} / ${fmt(t.pitch, '-')?.toFixed ? t.pitch.toFixed(2) : fmt(t.pitch)}</span>
            <span class="k">电池</span><span>${fmt(t.battVolt, '-')?.toFixed ? t.battVolt.toFixed(2) + 'V' : fmt(t.battVolt)} · ${fmt(t.battPct, '-')}%</span>
            <span class="k">GPS/RTK</span><span>fix=${fmt(t.gpsFix)} rtk=${t.rtkFix === 6 ? '固定' : (t.rtkFix === 5 ? '浮点' : '无')}</span>
            <span class="k">RSSI</span><span>${fmt(t.rssi, '-')} dBm</span>
            <span class="k">健康</span><span>ekf ${h.ekf === false ? '✗' : '✓'} · gps ${h.gps === false ? '✗' : '✓'} · mag ${h.mag === false ? '✗' : '✓'}</span>
          </div>
          <div class="btnrow">
            <button id="dbg-sub-on" class="btn secondary outline">订阅此机</button>
            <button id="dbg-sub-off" class="btn secondary outline">停止订阅</button>
            <button id="dbg-refresh" class="btn secondary outline">刷新读数</button>
          </div>
        </div>
        <div class="dbg-section">
          <h4>传感器校准</h4>
          <p class="dbg-hint">解锁会被固件拒绝；六面/水平/罗盘校准按提示摆位或转动。</p>
          <div class="btnrow">
            <button id="dbg-cal-gyro" class="btn secondary outline">陀螺仪</button>
            <button id="dbg-cal-level" class="btn secondary outline">水平</button>
            <button id="dbg-cal-accel" class="btn secondary outline danger-two">加速度计</button>
            <button id="dbg-cal-baro" class="btn secondary outline">气压计</button>
            <button id="dbg-cal-mag" class="btn secondary outline danger-two">罗盘</button>
          </div>
        </div>
        <div class="dbg-section">
          <h4>电机测试</h4>
          <p class="dbg-hint dbg-danger">危险：确认无桨、人清场后再试；固件在解锁状态会拒绝。</p>
          <div class="dbg-form">
            <select id="dbg-motor" title="电机编号"></select>
            <input id="dbg-throttle" type="number" min="1" max="100" value="10" title="油门 %">
            <input id="dbg-seconds" type="number" min="1" max="10" value="2" title="时长 s">
            <button id="dbg-motor-go" class="btn secondary outline danger-two">测试电机</button>
          </div>
        </div>
        <div class="dbg-section">
          <h4>参数（读写）</h4>
          <div class="dbg-form">
            <input id="dbg-pname" placeholder="参数名，如 SHOW_STATUS_HZ">
            <button id="dbg-pread" class="btn secondary outline">读取</button>
          </div>
          <div class="dbg-form">
            <input id="dbg-pval" type="number" step="any" placeholder="值">
            <button id="dbg-pwrite" class="btn secondary outline danger-two">写入</button>
          </div>
          <p class="dbg-hint" id="dbg-plast">最近读取：${d && d.lastParam
            ? `${d.lastParam.name} = ${d.lastParam.value}` : '-'}</p>
        </div>
        <div class="dbg-section">
          <h4>系统</h4>
          <div class="btnrow">
            <button id="dbg-prearm" class="btn secondary outline">自检</button>
            <button id="dbg-arm" class="btn secondary outline danger-two">解锁</button>
            <button id="dbg-disarm" class="btn secondary outline danger-two">上锁</button>
            <button id="dbg-reboot" class="btn danger danger-two">重启</button>
          </div>
          <div class="dbg-form dbg-mode">
            <select id="dbg-mode"></select>
            <button id="dbg-mode-go" class="btn secondary outline danger-two">切模式</button>
          </div>
        </div>`;

    // motor options
    const motorSel = body.querySelector('#dbg-motor');
    for (let i = 1; i <= 12; i++) {
        const o = document.createElement('option');
        o.value = i;
        o.textContent = `电机 ${i}`;
        motorSel.appendChild(o);
    }
    // copter mode options (ArduCopter custom mode numbers)
    const COPTER_MODES = [['31', 'SHOW'], ['6', 'RTL'], ['9', 'LAND'],
        ['5', 'LOITER'], ['4', 'GUIDED'], ['2', 'ALT_HOLD'], ['0', 'STABILIZE']];
    const modeSel = body.querySelector('#dbg-mode');
    for (const [num, label] of COPTER_MODES) {
        const o = document.createElement('option');
        o.value = num;
        o.textContent = `${label} (${num})`;
        modeSel.appendChild(o);
    }

    const bind = (id, fn) =>
        body.querySelector('#' + id).addEventListener('click', fn);

    bind('dbg-sub-on', () => send('subscribe', { on: true }, '遥测订阅', null));
    bind('dbg-sub-off', () => send('subscribe', { on: false }, '停止遥测订阅', null));
    bind('dbg-refresh', render);
    bind('dbg-cal-gyro', () => send('calibrate', { kind: 'gyro' }, '陀螺仪校准'));
    bind('dbg-cal-level', () => send('calibrate', { kind: 'level' }, '水平校准'));
    bind('dbg-cal-baro', () => send('calibrate', { kind: 'baro' }, '气压计校准'));
    twoStep(body.querySelector('#dbg-cal-accel'), () =>
        send('calibrate', { kind: 'accel' }, '加速度计校准开始'));
    twoStep(body.querySelector('#dbg-cal-mag'), () =>
        send('calibrate', { kind: 'mag' }, '罗盘校准开始'));
    twoStep(body.querySelector('#dbg-motor-go'), () => send('motor', {
        motor: Number(motorSel.value),
        percent: Number(body.querySelector('#dbg-throttle').value || 10),
        seconds: Number(body.querySelector('#dbg-seconds').value || 2),
    }, '电机测试'));
    bind('dbg-prearm', () => send('prearm', {}, '自检'));
    twoStep(body.querySelector('#dbg-arm'), () => send('arm', {}, '解锁'));
    twoStep(body.querySelector('#dbg-disarm'), () => send('disarm', {}, '上锁'));
    twoStep(body.querySelector('#dbg-reboot'), () => send('reboot', {}, '重启'));

    const pname = body.querySelector('#dbg-pname');
    bind('dbg-pread', async () => {
        const name = pname.value.trim();
        if (!name) { toast.show('先输入参数名'); return; }
        await send('param_read', { name }, '参数读取');
        setTimeout(async () => {          // PARAM_VALUE echo lands async
            const fresh = await ipc.detail(sysid());
            const last = fresh && fresh.lastParam;
            const el = body.querySelector('#dbg-plast');
            if (el) el.textContent = '最近读取：' + (last
                ? `${last.name} = ${last.value}` : '-');
        }, 1200);
    });
    twoStep(body.querySelector('#dbg-pwrite'), async () => {
        const name = pname.value.trim();
        const value = Number(body.querySelector('#dbg-pval').value);
        if (!name) { toast.show('先输入参数名'); return; }
        await send('param_set', { name, value }, '参数写入');
        setTimeout(async () => {
            const fresh = await ipc.detail(sysid());
            const last = fresh && fresh.lastParam;
            const el = body.querySelector('#dbg-plast');
            if (el) el.textContent = '最近读取：' + (last
                ? `${last.name} = ${last.value}` : '-');
        }, 1200);
    });
    twoStep(body.querySelector('#dbg-mode-go'), () => send('set_mode', {
        mode: Number(modeSel.value),
    }, '切模式'));
}

// init - card chrome + store-driven refresh while open.  The body only
// re-renders when the selected vehicle changes (snapshot churn every
// 200ms must not rebuild the form the operator is editing).
export function init() {
    document.getElementById('b-debug-close').addEventListener('click', close);
    document.getElementById('b-debug').addEventListener('click', () => {
        if (isOpen()) close(); else open();
    });
    let lastSysid = null;
    subscribe(() => {
        if (isOpen() && state.selected !== lastSysid) {
            lastSysid = state.selected;
            render();
        }
    });
}
