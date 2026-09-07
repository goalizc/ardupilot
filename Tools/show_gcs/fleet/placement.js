// fleet/placement - geometry-based assignment of show files to ground
// vehicles, per rules R1-R5.  Pure; vehicles already carry C_g positions
// (rx, ry).  The engine guarantees one file gets at most one vehicle and
// never lets one vehicle serve two files (R1); a file whose nearest free
// vehicle is beyond the threshold goes to overDev (R4); a file with no
// free-ish vehicle at all is missing (R3).  Conflicts (R2, two vehicles
// contending for one file) are surfaced by the caller when it detects
// same-position vehicles, since one file is one trajectory.
function assign(files, vehicles, opts = {}) {
    const thr = (opts.devThreshold === undefined) ? 1.0 : opts.devThreshold;
    const match = [];
    const used = new Set();
    const missingFiles = [];
    const overDev = [];
    const conflicts = [];
    for (const f of files) {
        let best = null, bestDev = Infinity;
        for (const v of vehicles) {
            if (used.has(v.sysid)) continue;
            const dx = v.rx - f.designed.x;
            const dy = v.ry - f.designed.y;
            const dev = Math.hypot(dx, dy);
            if (dev < bestDev) { bestDev = dev; best = { sysid: v.sysid, dx, dy, dev }; }
        }
        if (best && bestDev <= thr) {
            match.push({ file: f.name, sysid: best.sysid,
                         dx: best.dx, dy: best.dy, dev: best.dev });
            used.add(best.sysid);
        } else if (best && bestDev > thr) {
            overDev.push({ file: f.name, sysid: best.sysid,
                           dev: bestDev, nearestFile: f.name });
        } else {
            missingFiles.push(f.name);
        }
    }
    return { match, missingFiles, overDev, conflicts };
}

module.exports = { assign };
