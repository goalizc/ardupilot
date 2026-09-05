// panels/debug - per-vehicle debug content (spec v2: rendered into the
// 调试 tab of the vehicle modal).  Ops go through core/ipc semantic
// actions; destructive actions need a two-step confirm (.armed).
import * as ipc from '../core/ipc.js';
import * as toast from '../widgets/toast.js';
import { healthItems, healthSummary, fmt } from './detail.js';

const esc = (s) => String(s ?? '').replace(/</g, '&lt;');

// twoStep - arm a destructive button; the second click within 3s runs.
function twoStep(btn, fn) {
    let armed = false;
    btn.addEventListener('click', () => {
        if (!armed) {
            armed = true;
            const orig = btn.textContent;
            btn.classList.add('armed');
            btn.textContent = `再点一次确认：${orig}`;
            setTimeout(() => {
                armed = false;
                btn.textContent = orig;
                btn.classList.remove('armed');
            }, 3000);
            return;
        }
        armed = false;
        btn.classList.remove('armed');
        fn();
    });
}

async function send(host, sysid, action, args, verb, armedBtn) {
    if (armedBtn) armedBtn.classList.remove('armed');
    const r = await ipc.runDebug(sysid, action, args || {});
    toast.show(r && r.ok
        ? `${verb}已发送 sys${sysid}`
        : `无链路或命令失败 sys${sysid}（先连接再调试）`);
}

const num = (v, dp = 2) => (v === undefined || v === null ? '-'
    : Number(v).toFixed(dp));

// renderInto - (re)draw the debug controls for sysid into host and
// bind them.  All ids below are unique because only one vehicle modal
// exists at a time.
export async function renderInto(host, sysid) {
    const d = await ipc.detail(sysid);
    const t = (d && d.telemetry) || {};
    const h = t.health || {};
    const healthy = (x) => (x === false ? '✗' : '✓');
    const armed = d ? d.armed : false;

    const items = healthItems(d || {});
    const hsum = healthSummary(items);
    const HS = { ok: '健康良好', warn: '需注意', danger: '异常',
        off: '信息不足' };
    const stage = d && d.status ? d.status.stageName : '-';
    const stageCls = stage === 'error' ? 'err' : 'ok';
    host.innerHTML =
        `<div class="stack">
          <div class="hrow veh-head">
            <span class="chip ${stageCls}">${stage}</span>
            <span class="chip ${d && d.armed ? 'ok' : 'off'}">
              ${d && d.armed ? '已解锁' : '已上锁'}</span>
            <span class="mono dim">mode ${fmt(d && d.mode, 0)}</span>
            <span class="grow"></span>
            <span class="health-badge ${hsum}"><span class="dot ${hsum}">
              </span>${HS[hsum]}</span>
          </div>
          <section>
            <h4 class="section-title">遥测订阅（近场）</h4>
            <div class="fieldgrid">
              <span class="k">模式</span><span class="v">${fmt(d && d.mode)} ·
                ${armed ? '已解锁' : '已上锁'}</span>
              <span class="k">roll / pitch</span>
                <span class="v">${num(t.roll)} / ${num(t.pitch)}°</span>
              <span class="k">电池</span>
                <span class="v">${num(t.battVolt)} V · ${fmt(t.battPct)} %</span>
              <span class="k">GPS / RTK</span>
                <span class="v">fix ${fmt(t.gpsFix)} · ${t.rtkFix === 6
                  ? '固定' : (t.rtkFix === 5 ? '浮点' : '无')}</span>
              <span class="k">RSSI</span><span class="v">${fmt(t.rssi)} dBm</span>
              <span class="k">健康</span>
                <span class="v">ekf ${healthy(h.ekf)} · gps ${healthy(h.gps)} ·
                  mag ${healthy(h.mag)}</span>
            </div>
            <div class="btnrow">
              <button id="dbg-sub-on" class="btn secondary">订阅此机</button>
              <button id="dbg-sub-off" class="btn secondary">停止订阅</button>
              <button id="dbg-refresh" class="btn ghost">刷新读数</button>
            </div>
          </section>

          <section>
            <h4 class="section-title">传感器校准</h4>
            <p class="hint">解锁会被固件拒绝；六面/水平/罗盘按提示摆位或转动。</p>
            <div class="btnrow">
              <button id="dbg-cal-gyro" class="btn secondary">陀螺仪</button>
              <button id="dbg-cal-level" class="btn secondary">水平</button>
              <button id="dbg-cal-accel" class="btn secondary">加速度计</button>
              <button id="dbg-cal-baro" class="btn secondary">气压计</button>
              <button id="dbg-cal-mag" class="btn secondary">罗盘</button>
            </div>
          </section>

          <section>
            <h4 class="section-title">电机测试</h4>
            <p class="hint">危险：确认无桨、人清场；固件在解锁状态会拒绝。</p>
            <div class="formrow">
              <select id="dbg-motor" title="电机编号"></select>
              <input id="dbg-throttle" type="number" min="1" max="100"
                value="10" title="油门 %">
              <input id="dbg-seconds" type="number" min="1" max="10"
                value="2" title="时长 s">
              <button id="dbg-motor-go" class="btn secondary">测试电机</button>
            </div>
          </section>

          <section>
            <h4 class="section-title">参数（读写）</h4>
            <div class="formrow">
              <input id="dbg-pname" placeholder="参数名，如 SHOW_STATUS_HZ">
              <button id="dbg-pread" class="btn secondary">读取</button>
            </div>
            <div class="formrow">
              <input id="dbg-pval" type="number" step="any" placeholder="值">
              <button id="dbg-pwrite" class="btn secondary">写入</button>
            </div>
            <p class="hint" id="dbg-plast">最近读取：${d && d.lastParam
                ? `${esc(d.lastParam.name)} = ${Number(d.lastParam.value)
                    .toFixed(4)}` : '-'}</p>
          </section>

          <section>
            <h4 class="section-title">系统</h4>
            <div class="btnrow">
              <button id="dbg-prearm" class="btn secondary">自检</button>
              <button id="dbg-arm" class="btn secondary">解锁</button>
              <button id="dbg-disarm" class="btn secondary">上锁</button>
              <button id="dbg-reboot" class="btn danger">重启</button>
            </div>
            <div class="formrow">
              <select id="dbg-mode"></select>
              <button id="dbg-mode-go" class="btn secondary">切模式</button>
            </div>
          </section>
        </div>`;

    const motorSel = host.querySelector('#dbg-motor');
    for (let i = 1; i <= 12; i++) {
        const o = document.createElement('option');
        o.value = i;
        o.textContent = `电机 ${i}`;
        motorSel.appendChild(o);
    }
    const COPTER_MODES = [['31', 'SHOW'], ['6', 'RTL'], ['9', 'LAND'],
        ['5', 'LOITER'], ['4', 'GUIDED'], ['2', 'ALT_HOLD'], ['0', 'STABILIZE']];
    const modeSel = host.querySelector('#dbg-mode');
    for (const [numStr, label] of COPTER_MODES) {
        const o = document.createElement('option');
        o.value = numStr;
        o.textContent = `${label} (${numStr})`;
        modeSel.appendChild(o);
    }

    const byId = (id) => host.querySelector('#' + id);
    const bind = (id, fn) => byId(id).addEventListener('click', fn);

    bind('dbg-sub-on', () => send(host, sysid, 'subscribe', { on: true },
        '遥测订阅'));
    bind('dbg-sub-off', () => send(host, sysid, 'subscribe', { on: false },
        '停止遥测订阅'));
    bind('dbg-refresh', () => renderInto(host, sysid));
    bind('dbg-cal-gyro', () => send(host, sysid, 'calibrate', { kind: 'gyro' },
        '陀螺仪校准'));
    bind('dbg-cal-level', () => send(host, sysid, 'calibrate', { kind: 'level' },
        '水平校准'));
    bind('dbg-cal-baro', () => send(host, sysid, 'calibrate', { kind: 'baro' },
        '气压计校准'));
    twoStep(byId('dbg-cal-accel'), () => send(host, sysid, 'calibrate',
        { kind: 'accel' }, '加速度计校准开始', byId('dbg-cal-accel')));
    twoStep(byId('dbg-cal-mag'), () => send(host, sysid, 'calibrate',
        { kind: 'mag' }, '罗盘校准开始', byId('dbg-cal-mag')));
    twoStep(byId('dbg-motor-go'), () => send(host, sysid, 'motor', {
        motor: Number(motorSel.value),
        percent: Number(byId('dbg-throttle').value || 10),
        seconds: Number(byId('dbg-seconds').value || 2),
    }, '电机测试', byId('dbg-motor-go')));
    bind('dbg-prearm', () => send(host, sysid, 'prearm', {}, '自检'));
    twoStep(byId('dbg-arm'), () => send(host, sysid, 'arm', {}, '解锁',
        byId('dbg-arm')));
    twoStep(byId('dbg-disarm'), () => send(host, sysid, 'disarm', {}, '上锁',
        byId('dbg-disarm')));
    twoStep(byId('dbg-reboot'), () => send(host, sysid, 'reboot', {}, '重启',
        byId('dbg-reboot')));

    const pname = byId('dbg-pname');
    const refreshLastParam = async () => {
        const fresh = await ipc.detail(sysid);
        const last = fresh && fresh.lastParam;
        const el = host.querySelector('#dbg-plast');
        if (el) el.textContent = '最近读取：' + (last
            ? `${esc(last.name)} = ${Number(last.value).toFixed(4)}` : '-');
    };
    bind('dbg-pread', async () => {
        const name = pname.value.trim();
        if (!name) { toast.show('先输入参数名'); return; }
        await send(host, sysid, 'param_read', { name }, '参数读取');
        setTimeout(refreshLastParam, 1200);
    });
    twoStep(byId('dbg-pwrite'), async () => {
        const name = pname.value.trim();
        const value = Number(byId('dbg-pval').value);
        if (!name) { toast.show('先输入参数名'); return; }
        await send(host, sysid, 'param_set', { name, value }, '参数写入',
            byId('dbg-pwrite'));
        setTimeout(refreshLastParam, 1200);
    });
    twoStep(byId('dbg-mode-go'), () => send(host, sysid, 'set_mode', {
        mode: Number(modeSel.value),
    }, '切模式', byId('dbg-mode-go')));
}
