// core/datum - 操作员指定的垂直基准面（基准面）。由操作员手挑一架真机、取它
// 脚下的地面高程，是本系统里唯一有可信外部来源的 AMSL 参照：固件的
// SHOW_ORIGIN_AMSL 是逐机参数（0 = 未设置，GCS 从没写过它），而机队推算是拿
// 同一批读数算出来的，用它去校验那批读数等于自证。
//
// 零写入：本模块从不向飞机发参数。基准面只存在 GCS 设置里
// (settings.display.planeOrigin.amsl，见 fleet/gcs_core.planeOriginSet)，
// 只改变 GCS 画什么。把它写到机队是 Phase 2 的事，且只在起飞前、机队 disarmed
// 时由显式动作执行。
import * as ipc from './ipc.js';
import { state } from './state.js';
import * as toast from '../widgets/toast.js';
import * as popover from '../components/popover.js';
import { datumFromVehicle, manualAmslOf } from '../views/three_math.js';

// fixLabel - MAVLink GPS fix_type -> 操作员认得的话。菜单要显示它，因为"手动
// 挑一架"本身就是在判断这架机自己的高度偏置可信到什么程度。
const FIX_LABEL = { 0: '无定位', 1: '无定位', 2: '2D 定位', 3: '3D 定位',
    4: 'DGPS', 5: 'RTK 浮动', 6: 'RTK 固定' };
export function fixLabel(fix) {
    // 没报 gpsFix 的机：`Number(undefined)` 是 NaN，落到下面那句会渲染成
    // 面向操作员的「定位类型 undefined」。宁可说「未知」，不要让操作员对着
    // 一个内部值做「这架机可不可信」的判断。
    if (fix === undefined || fix === null) return '定位未知';
    return FIX_LABEL[Number(fix)] || `定位类型 ${fix}`;
}

// datumExists - 有没有可以清除的操作员基准面。
export function datumExists() {
    return manualAmslOf(state.planeOrigin) !== null;
}

// setFromVehicle - 取某架机脚下的地面高程存成 GCS 基准面。水平原点原样带过
// 去：这个动作绝不能移动舞步。
export async function setFromVehicle(v) {
    const amsl = datumFromVehicle(v);
    if (amsl === null) {
        toast.show('该机未报相对高度，取不到地面高程');
        return false;
    }
    const cur = state.planeOrigin;
    if (!cur || typeof cur.lat !== 'number' || typeof cur.lng !== 'number') {
        toast.show('请先设置舞步原点');
        return false;
    }
    const r = await ipc.planeOriginSet({ lat: cur.lat, lng: cur.lng,
        orientation: Number(cur.orientation) || 0, amsl,
        amslFrom: { sysid: v.sysid, at: Date.now(), alt: v.alt,
            relAlt: v.relAlt } });
    if (!r || !r.ok) { toast.show('基准面保存失败'); return false; }
    if (r.planeOrigin) state.planeOrigin = r.planeOrigin;
    toast.show(`基准面 ${amsl.toFixed(2)} m（取自 ${
        v.label || 'sys' + v.sysid}）`);
    return true;
}

// clear - 清除操作员基准面。`amsl: null` 是显式的"清除"信号：amsl 键**缺省**
// 表示"保留"（见 planeOriginSet），所以挪动原位不可能顺手把它丢掉。
export async function clear() {
    const cur = state.planeOrigin;
    if (!cur || typeof cur.lat !== 'number' || typeof cur.lng !== 'number') {
        return false;
    }
    const r = await ipc.planeOriginSet({ lat: cur.lat, lng: cur.lng,
        orientation: Number(cur.orientation) || 0, amsl: null });
    if (!r || !r.ok) { toast.show('基准面清除失败'); return false; }
    if (r.planeOrigin) state.planeOrigin = r.planeOrigin;
    toast.show('基准面已清除');
    return true;
}

// openMenu - 右键菜单。二维与三维共用一份实现：二维传入 onSetOrigin（它自己的
// 「在此设置原点」编辑动作），三维不传。文案把「基准面（高度）」与「原点（平面
// 位置）」明确分开——这是两个不同的问题。
export function openMenu({ anchor, x, y, sysid = null, onSetOrigin = null }) {
    const menu = document.createElement('div');
    const v = sysid === null ? null
        : state.vehicles.find((it) => it.sysid === sysid) || null;
    if (v) {
        const ground = datumFromVehicle(v);
        const b = document.createElement('button');
        b.className = 'item';
        b.dataset.datumAct = 'set';
        b.disabled = ground === null;
        b.textContent = ground === null
            ? '以此机地面高程设为基准面（该机未报相对高度）'
            : '以此机地面高程设为基准面（高度）：'
                + `AMSL ${Number(v.alt).toFixed(2)} − 相对 `
                + `${Number(v.relAlt).toFixed(2)} = ${ground.toFixed(2)} m`
                + ` · ${fixLabel(v.fix)}`;
        menu.appendChild(b);
    }
    if (onSetOrigin) {
        const b = document.createElement('button');
        b.className = 'item';
        b.dataset.datumAct = 'origin';
        b.textContent = '在此设置原点（平面位置）';
        menu.appendChild(b);
    }
    if (datumExists()) {
        const b = document.createElement('button');
        b.className = 'item';
        b.dataset.datumAct = 'clear';
        b.textContent = '清除基准面';
        menu.appendChild(b);
    }
    const pl = popover.openPop({ anchor, content: menu, ignoreAnchor: true });
    const close = () => { if (pl) pl.close(); };
    if (pl && pl.el) {
        pl.el.style.top = `${y + 6}px`;
        pl.el.style.left = `${x}px`;
        pl.el.style.right = 'auto';
    }
    for (const b of menu.querySelectorAll('button[data-datum-act]')) {
        const act = b.dataset.datumAct;
        b.addEventListener('click', () => {
            close();
            // 落盘失败有两种：服务端回 ok:false（函数内部已提示），以及
            // 传输层抛错。后者若没人接就是 renderer 里的 unhandled
            // rejection、而且操作员看不到任何提示——与 origin.js 的
            // warnOrientationWriteFailed 同一个理由，这里用 catch 兜住。
            if (act === 'set') {
                setFromVehicle(v).catch(() => toast.show('基准面保存失败'));
            } else if (act === 'clear') {
                clear().catch(() => toast.show('基准面清除失败'));
            } else if (act === 'origin') onSetOrigin();
        });
    }
    return pl;
}
