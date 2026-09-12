#!/usr/bin/env node
// vendor_three - the ONE reproducible source of renderer/vendor/three.
// Pins the version, unpacks the npm tarball, keeps only the files the 3D
// view imports, rewrites the addons' bare 'three' specifier to the relative
// core path (an inline import map would be blocked by the page CSP) and
// records a sha256 per file.  npm cache must live inside the repo: ~/.npm is
// read-only under the sandbox (rofs).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const PIN = '0.186.0';
const ROOT = path.join(__dirname, '..');
const TMP = path.join(ROOT, '.vendor_tmp');
const OUT = path.join(ROOT, 'renderer', 'vendor', 'three');
const KEEP = ['three.module.js', 'three.core.js', 'LICENSE'];
// the package keeps LICENSE at its root; only the builds live in build/.
const KEEP_SRC = {
    'three.module.js': 'build/three.module.js',
    'three.core.js': 'build/three.core.js',
    'LICENSE': 'LICENSE',
};
const ADDONS = [
    ['controls/OrbitControls.js', 'addons/OrbitControls.js'],
    ['renderers/CSS2DRenderer.js', 'addons/CSS2DRenderer.js'],
];

function main() {
    fs.rmSync(TMP, { recursive: true, force: true });
    fs.mkdirSync(path.join(TMP, 'cache'), { recursive: true });
    execFileSync('npm', ['pack', `three@${PIN}`,
        '--cache', path.join(TMP, 'cache')], { cwd: TMP, stdio: 'inherit' });
    const tgz = fs.readdirSync(TMP).find((f) => f.endsWith('.tgz'));
    if (!tgz) throw new Error('npm pack produced no tarball');
    execFileSync('tar', ['xzf', tgz], { cwd: TMP });
    const pkg = path.join(TMP, 'package');

    fs.mkdirSync(path.join(OUT, 'addons'), { recursive: true });
    for (const f of KEEP) {
        fs.copyFileSync(path.join(pkg, KEEP_SRC[f]), path.join(OUT, f));
    }
    // three.module.js imports ./three.core.js and three.core.js imports
    // nothing: verify that assumption instead of trusting it.
    const mod = fs.readFileSync(path.join(OUT, 'three.module.js'), 'utf8');
    if (!/from\s+'\.\/three\.core\.js'/.test(mod)) {
        throw new Error('three.module.js no longer imports ./three.core.js');
    }
    const core = fs.readFileSync(path.join(OUT, 'three.core.js'), 'utf8');
    if (/^\s*import\s/m.test(core)) {
        throw new Error('three.core.js gained imports; vendor them too');
    }
    for (const [src, dst] of ADDONS) {
        let text = fs.readFileSync(path.join(pkg, 'examples', 'jsm', src), 'utf8');
        const hits = text.match(/from\s+'three'/g) || [];
        if (hits.length === 0) {
            throw new Error(`${src}: no bare 'three' specifier to rewrite`);
        }
        text = text.replace(/from\s+'three'/g, "from '../three.module.js'");
        fs.writeFileSync(path.join(OUT, dst), text);
    }

    const files = {};
    const all = KEEP.concat(ADDONS.map(([, d]) => d));
    for (const f of all) {
        // hash with LF endings, exactly as they sit in the repo
        const buf = fs.readFileSync(path.join(OUT, f));
        files[f] = crypto.createHash('sha256').update(buf).digest('hex');
    }
    fs.writeFileSync(path.join(OUT, 'VERSION'),
        JSON.stringify({ version: PIN, files }, null, 2) + '\n');
    fs.rmSync(TMP, { recursive: true, force: true });
    console.log(`vendored three@${PIN} -> renderer/vendor/three (${all.length} files)`);
}

main();
