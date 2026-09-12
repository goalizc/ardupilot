// core/viewbar - the ONE placement rule for a view toolbar.
//
// Both toolbars (the 2D one built in app.js, the 3D one built in
// views/three3d.js) are absolutely positioned inside #stage.  Without an
// explicit top they fall back to the stylesheet's --sp-3 and land on the
// filter bar, where the 点阵/二维/三维 switcher lives: a covering toolbar makes
// the switcher unclickable (elementFromPoint returns the toolbar button).  The
// offset therefore lives here, below the filter bar plus the same --sp-3 gap
// the right edge uses, instead of being duplicated per bar.
//
// A bar registers (rather than each installing its own resize listener) so the
// 3D bar - created and destroyed on every view switch - is also unregistered
// and cannot keep repositioning a detached node.
export const VIEWBAR_GAP_PX = 12;
// The filter bar is always present; this only covers the pre-layout instant
// where offsetHeight is 0, and matches the 2D bar's original fallback.
export const VIEWBAR_FALLBACK_PX = 52;

export function viewBarTopPx(filterbar) {
    const h = filterbar && filterbar.offsetHeight;
    return (h || VIEWBAR_FALLBACK_PX) + VIEWBAR_GAP_PX;
}

export function placeViewBar(el, filterbar) {
    if (!el) return;
    const fb = filterbar || (typeof document !== 'undefined'
        ? document.getElementById('filterbar') : null);
    el.style.top = `${viewBarTopPx(fb)}px`;
}

const bars = new Set();

function placeAll() {
    for (const el of bars) placeViewBar(el);
}

// registerViewBar - place the bar now and keep it placed on every resize.
// Returns the unregister fn the owner MUST call when it removes the bar.
export function registerViewBar(el) {
    if (!el) return () => {};
    bars.add(el);
    placeViewBar(el);
    return () => { bars.delete(el); };
}

if (typeof window !== 'undefined') window.addEventListener('resize', placeAll);
