// core/origin - single path for setting the show origin from the UI.
// Both entry points (the vehicle detail 设为原点 button and the 二维 view's
// right-click "在此设置原点") build an origin and call applyOrigin, so the
// fleet-anchoring + save + feedback are written once instead of twice.
import * as ipc from './ipc.js';
import * as plane2d from '../views/plane2d.js';
import * as toast from '../widgets/toast.js';
import { state } from './state.js';

// applyOrigin - anchor the view to the current fleet, then save the origin
// and report.  Called with an origin {lat, lng, orientation}; the aircraft
// stay visually put because pinFleet() lets plane2d shift the pan by the
// amount the origin move translates the fleet.
export async function applyOrigin(origin) {
    plane2d.pinFleet();
    const r = await ipc.planeOriginSet(origin);
    // 立刻把服务端返回的 origin 落到本地 state（与 app.js 自动对齐路径
    // 同一处理）。快照 ≤5 Hz，若只等快照，紧接着的舞步表盘提交会带**旧**
    // lat/lng 回写新 θ，把刚设好的展示参考系静默转回去。
    if (r && r.planeOrigin) state.planeOrigin = r.planeOrigin;
    toast.show(r && r.ok ? '舞步原点已保存' : '原点设置失败');
    return !!r;
}

// screenToOrigin - ask the server to convert a show-frame point (x, y m)
// into a lat/lng for the current origin (keeping its orientation).  Pure
// conversion; does NOT save.  The caller then passes the result to
// applyOrigin so anchoring + save happen once.
export async function screenToOrigin(x, y) {
    return ipc.screenToOrigin({ x, y });
}

// 连续同类失败只提示一次：舞步表盘拖动时 300ms 防抖会反复落盘，不能每个
// tick 都弹一次 toast；任何一次成功都会清除这个状态。
let _orientWarn = null;                 // 上次已提示过的失败文案
function warnOrientation(msg) {
    if (_orientWarn === msg) return;
    _orientWarn = msg;
    toast.show(msg);
}

// warnOrientationWriteFailed - 落盘失败(服务端返回 ok:false, 或传输层
// 抛错)的提示入口。  fire-and-forget 的调用点用它兜住 rejection，这样
// renderer 里不会留下 unhandled rejection，也不会重复刷屏。
export function warnOrientationWriteFailed() {
    warnOrientation('舞步旋转保存失败');
}

// applyOrientation - persist the dance rotation (舞步绕原点旋转) to the
// server.  It is the show's ORIENTATION, not a view-only setting, so it
// must live server-side; the view rotation (view.phi) is deliberately
// never persisted.  Needs an origin: without lat/lng there is nothing to
// attach the orientation to.  A write that does not land is reported (the
// caller may ignore the return value), so the dial never silently claims a
// rotation the server does not have.
export async function applyOrientation(deg) {
    const cur = state.planeOrigin;
    if (!cur || typeof cur.lat !== 'number' || typeof cur.lng !== 'number') {
        warnOrientation('请先设置舞步原点');
        return false;
    }
    const d = ((Number(deg) || 0) % 360 + 360) % 360;
    const r = await ipc.planeOriginSet({ lat: cur.lat, lng: cur.lng,
                                         orientation: d });
    if (!r || !r.ok) {
        warnOrientationWriteFailed();
        return false;
    }
    _orientWarn = null;
    return true;
}
