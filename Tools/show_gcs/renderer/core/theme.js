// core/theme - multi-accent theme system (spec v2 3.2).  Structure
// tokens are theme-independent (styles/tokens.css); only the accent
// family switches with <html data-theme>.  Pure table/resolution
// helpers are unit-tested; applyTheme/getVar touch the DOM so the
// canvas and chrome read the active theme through CSS variables.
export const DEFAULT_THEME = 'night-cyan';

export const THEMES = {
    'night-cyan': {
        label: '夜空电青',
        swatch: '#35C4F0',
        accent: '#35C4F0',
        hover: '#5CD4F7',
        focus: 'rgba(53, 196, 240, 0.28)',
        inverse: '#07141C',
    },
    amber: {
        label: '控台琥珀',
        swatch: '#FFB020',
        accent: '#FFB020',
        hover: '#FFC24E',
        focus: 'rgba(255, 176, 32, 0.28)',
        inverse: '#1A1000',
    },
    magenta: {
        label: '品红紫',
        swatch: '#E255C8',
        accent: '#E255C8',
        hover: '#EC7BD6',
        focus: 'rgba(226, 85, 200, 0.28)',
        inverse: '#1C0618',
    },
    'light-day': {
        label: '白昼',
        swatch: '#2563EB',
        accent: '#2563EB',
        hover: '#1D4ED8',
        focus: 'rgba(37, 99, 235, 0.22)',
        inverse: '#FFFFFF',
    },
    'light-paper': {
        label: '暖纸',
        swatch: '#C2571A',
        accent: '#C2571A',
        hover: '#A94A14',
        focus: 'rgba(194, 87, 26, 0.22)',
        inverse: '#FFFFFF',
    },
    'light-frost': {
        label: '冰蓝',
        swatch: '#0E7490',
        accent: '#0E7490',
        hover: '#155E75',
        focus: 'rgba(14, 116, 144, 0.22)',
        inverse: '#FFFFFF',
    },
};

// resolveThemeName - pick a valid theme from persisted display
// settings; anything unknown falls back to the default.
export function resolveThemeName(display) {
    const t = display && display.theme;
    return THEMES[t] ? t : DEFAULT_THEME;
}

// onThemeChange - register a listener run whenever the active theme changes.
// Canvas views read their colours through getVar(), so a switch that only
// flips data-theme leaves an on-demand renderer (the 3D scene) showing the old
// palette until something else happens to redraw it; the listener is where a
// view says "redraw me".  Returns an unsubscribe fn.
const themeListeners = new Set();

export function onThemeChange(fn) {
    themeListeners.add(fn);
    return () => themeListeners.delete(fn);
}

// applyTheme - set the active theme on the document root.
export function applyTheme(name) {
    if (typeof document === 'undefined') return;
    document.documentElement.dataset.theme = name;
    for (const fn of themeListeners) fn(name);
}

// getVar - read a resolved CSS custom property from :root.
export function getVar(name) {
    if (typeof document === 'undefined') return null;
    return getComputedStyle(document.documentElement)
        .getPropertyValue(name).trim() || null;
}
