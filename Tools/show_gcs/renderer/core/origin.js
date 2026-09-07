// core/origin - single path for setting the show origin from the UI.
// Both entry points (the vehicle detail 设为原点 button and the 二维 view's
// right-click "在此设置原点") build an origin and call applyOrigin, so the
// fleet-anchoring + save + feedback are written once instead of twice.
import * as ipc from './ipc.js';
import * as plane2d from '../views/plane2d.js';
import * as toast from '../widgets/toast.js';

// applyOrigin - anchor the view to the current fleet, then save the origin
// and report.  Called with an origin {lat, lng, orientation}; the aircraft
// stay visually put because pinFleet() lets plane2d shift the pan by the
// amount the origin move translates the fleet.
export async function applyOrigin(origin) {
    plane2d.pinFleet();
    const r = await ipc.planeOriginSet(origin);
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
