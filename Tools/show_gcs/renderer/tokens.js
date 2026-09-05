// tokens.js - JS-side design tokens (single source, in sync with
// tokens.css).  Canvas and any imperative colour use must read from
// here, never hard-code hex values.
const EXPORTS = {
    COLORS: {
        bg: '#0B1017',
        panel: '#111A24',
        line: '#1E2936',
        text: '#E6EDF3',
        textDim: '#8B98A9',
        ok: '#7FD1C0',
        warn: '#E8A33D',
        danger: '#E5484D',
        off: '#3A4350',
        accent: '#4C8DFF',
    },
    // alert level -> colour + shape code (colour-blind safe)
    ALERT: {
        none: { color: '#7FD1C0', shape: 'circle' },
        warn: { color: '#E8A33D', shape: 'diamond' },
        error: { color: '#E5484D', shape: 'square' },
        offline: { color: '#3A4350', shape: 'circle' },
    },
    FONT_MONO: 'ui-monospace, "JetBrains Mono", monospace',
};

if (typeof module !== 'undefined' && module.exports) {
    module.exports = EXPORTS;
} else if (typeof window !== 'undefined') {
    window.gcsTokens = EXPORTS;
}
