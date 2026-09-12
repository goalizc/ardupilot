// vendor_three - the vendored three.js must be complete, pinned and free of
// bare 'three' specifiers (the page CSP rejects an inline import map, so the
// addons import the core by relative path; a re-vendor that forgets that
// rewrite would break the 3D view at runtime only).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DIR = path.join(__dirname, '..', 'renderer', 'vendor', 'three');
const PIN = '0.186.0';
const FILES = [
    'three.module.js', 'three.core.js', 'LICENSE',
    'addons/OrbitControls.js', 'addons/CSS2DRenderer.js',
];

test('vendored three files all exist', () => {
    for (const f of FILES) {
        assert.ok(fs.existsSync(path.join(DIR, f)), `missing ${f}`);
    }
});

test('VERSION pins the version and matches every file hash', () => {
    const v = JSON.parse(fs.readFileSync(path.join(DIR, 'VERSION'), 'utf8'));
    assert.strictEqual(v.version, PIN);
    for (const f of FILES) {
        const h = crypto.createHash('sha256')
            .update(fs.readFileSync(path.join(DIR, f))).digest('hex');
        assert.strictEqual(v.files[f], h, `hash mismatch for ${f}`);
    }
});

test('no vendored file imports the bare specifier three', () => {
    for (const f of FILES) {
        const src = fs.readFileSync(path.join(DIR, f), 'utf8');
        assert.ok(!/from\s+'three'/.test(src), `${f} still imports 'three'`);
        assert.ok(!/from\s+"three"/.test(src), `${f} still imports "three"`);
    }
});

test('the addons import the core by relative path', () => {
    for (const f of ['addons/OrbitControls.js', 'addons/CSS2DRenderer.js']) {
        const src = fs.readFileSync(path.join(DIR, f), 'utf8');
        assert.ok(/from\s+'\.\.\/three\.module\.js'/.test(src),
            `${f} does not import ../three.module.js`);
    }
});
