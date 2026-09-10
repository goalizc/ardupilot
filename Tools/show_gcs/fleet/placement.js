// fleet/placement - geometry-based assignment of show files to ground
// vehicles, per rules R1-R5.  Pure; vehicles carry site-frame C_g
// positions (rx, ry), and the file's design-frame point is rotated into
// the site frame by designToSite before any distance is taken.
//
// The engine guarantees one file gets at most one vehicle and never lets
// one vehicle serve two files (R1); a file whose nearest free vehicle is
// beyond the threshold goes to overDev (R4); a file with no free-ish
// vehicle at all is missing (R3).  Conflicts (R2, two vehicles contending
// for one file) are surfaced by the caller when it detects same-position
// vehicles, since one file is one trajectory.
const { designToSite } = require('./geo.js');

// assign - match each show file to a free vehicle.  `opts.orientation` is
// the dance rotation (deg, = firmware SHOW_ORIENTATION); it is applied to
// every design point so the comparison happens in the site frame.
// Returns a self-describing plan: `orientation` and `devThreshold` travel
// with it so the renderer never re-derives them, and `siteEast`/
// `siteNorth` are the FIXED site-frame design points the layer draws.
function assign(files, vehicles, opts = {}) {
    const thr = (opts.devThreshold === undefined) ? 1.0 : opts.devThreshold;
    const orientation = opts.orientation || 0;
    const match = [];
    const used = new Set();
    const missingFiles = [];
    const overDev = [];
    const conflicts = [];
    for (const f of files) {
        const site = designToSite(f.designed.x, f.designed.y, orientation);
        let best = null, bestDev = Infinity;
        for (const v of vehicles) {
            if (used.has(v.sysid)) continue;
            const dev = Math.hypot(v.rx - site.east, v.ry - site.north);
            if (dev < bestDev) { bestDev = dev; best = { sysid: v.sysid }; }
        }
        if (best && bestDev <= thr) {
            match.push({ file: f.name, sysid: best.sysid, dev: bestDev,
                         siteEast: site.east, siteNorth: site.north });
            used.add(best.sysid);
        } else if (best && bestDev > thr) {
            overDev.push({ file: f.name, sysid: best.sysid, dev: bestDev,
                           siteEast: site.east, siteNorth: site.north });
        } else {
            missingFiles.push(f.name);
        }
    }
    return { orientation, devThreshold: thr, match, missingFiles,
             overDev, conflicts };
}

module.exports = { assign };
