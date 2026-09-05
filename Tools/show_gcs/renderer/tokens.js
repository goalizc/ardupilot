// tokens.js - JS-side design tokens (single source, in sync with
// tokens.css).  Canvas and any imperative colour use must read from
// here, never hard-code hex values.
const EXPORTS = {
    COLORS: {
        bg: '#F2F5F9',
        panel: '#FFFFFF',
        line: '#DCE3EC',
        text: '#17202E',
        textDim: '#5E6F84',
        ok: '#1F9D6B',
        warn: '#C07A1E',
        danger: '#D33A3A',
        off: '#98A5B3',
        accent: '#2E6BE6',
    },
    // alert level -> colour + shape code (colour-blind safe)
    ALERT: {
        none: { color: '#1F9D6B', shape: 'circle' },
        warn: { color: '#C07A1E', shape: 'diamond' },
        error: { color: '#D33A3A', shape: 'square' },
        offline: { color: '#98A5B3', shape: 'circle' },
    },
    FONT_MONO: 'ui-monospace, "JetBrains Mono", monospace',
};

if (typeof module !== 'undefined' && module.exports) {
    module.exports = EXPORTS;
} else if (typeof window !== 'undefined') {
    window.gcsTokens = EXPORTS;
}
