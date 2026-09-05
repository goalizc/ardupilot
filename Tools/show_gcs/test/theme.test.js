// theme - pure helpers of the multi-accent theme system (spec v2
// 3.2).  DOM-side helpers (applyTheme/getVar) are kept out of the pure
// path so node --test can cover the tables and resolution logic.
const test = require('node:test');
const assert = require('node:assert');

test('theme table exposes the six themes', async () => {
    const { THEMES } = await import('../renderer/core/theme.js');
    const names = Object.keys(THEMES);
    assert.deepStrictEqual(names.sort(),
        ['amber', 'light-day', 'light-frost', 'light-paper',
            'magenta', 'night-cyan']);
    for (const t of Object.values(THEMES)) {
        assert.ok(t.accent && t.hover && t.focus && t.inverse);
        assert.ok(/^#[0-9a-fA-F]{6}$/.test(t.accent));
    }
});

test('resolveThemeName defaults to night-cyan and rejects unknown', async () => {
    const { resolveThemeName, DEFAULT_THEME } =
        await import('../renderer/core/theme.js');
    assert.strictEqual(DEFAULT_THEME, 'night-cyan');
    assert.strictEqual(resolveThemeName(undefined), 'night-cyan');
    assert.strictEqual(resolveThemeName({}), 'night-cyan');
    assert.strictEqual(resolveThemeName({ theme: 'amber' }), 'amber');
    assert.strictEqual(resolveThemeName({ theme: 'nope' }), 'night-cyan');
});
