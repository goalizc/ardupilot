// tokens.js - JS-side design tokens (single source, in sync with
// styles/tokens.css).  Structure constants and status mapping for JS/
// canvas defaults; the live accent/status colours are read from CSS
// variables through core/theme.js so UI follows the active theme.
// Canvas code must never hard-code hex values.
const EXPORTS = {
    COLORS: {
        bg: '#0B0F14',
        panel: '#11161D',
        raised: '#1A212B',
        line: 'rgba(255,255,255,.07)',
        text: '#E8EDF4',
        textDim: '#8FA0B5',
        ok: '#2FD98A',
        warn: '#F5B82E',
        danger: '#FF4D5E',
        off: '#56637A',
        accent: '#35C4F0',
    },
    // alert level -> colour + shape code (colour-blind safe)
    ALERT: {
        none: { color: '#2FD98A', shape: 'circle' },
        warn: { color: '#F5B82E', shape: 'diamond' },
        error: { color: '#FF4D5E', shape: 'square' },
        offline: { color: '#56637A', shape: 'circle' },
    },
    FONT_UI: "'Inter','PingFang SC','Microsoft YaHei'," +
        "'Noto Sans CJK SC',system-ui,sans-serif",
    FONT_MONO: "'JetBrains Mono',ui-monospace,'SFMono-Regular'," +
        'Menlo,Consolas,monospace',
};

if (typeof module !== 'undefined' && module.exports) {
    module.exports = EXPORTS;
} else if (typeof window !== 'undefined') {
    window.gcsTokens = EXPORTS;
}
