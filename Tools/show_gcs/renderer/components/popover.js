// components/popover - single anchored popover used by the theme
// picker and the group rename box, so every floating control shares
// one look/behaviour (Esc and outside-click close).  Replaces ad-hoc
// per-widget popups.
let current = null;

// openPop({anchor, content}) -> { close }.  content: Node appended to
// the .pop shell anchored under the button.
export function openPop({ anchor, content }) {
    closePop();
    const pop = document.createElement('div');
    pop.className = 'pop';
    pop.appendChild(content);
    document.body.appendChild(pop);
    const r = anchor.getBoundingClientRect();
    pop.style.top = `${r.bottom + 6}px`;
    pop.style.right = `${Math.max(8, window.innerWidth - r.right)}px`;

    const cleanup = () => {
        document.removeEventListener('mousedown', onDoc);
        document.removeEventListener('keydown', onKey);
        pop.remove();
        if (current && current.el === pop) current = null;
    };
    const onDoc = (e) => {
        if (!pop.contains(e.target) && e.target !== anchor) cleanup();
    };
    const onKey = (e) => {
        if (e.key === 'Escape') cleanup();
    };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    current = { el: pop, close: cleanup };
    const first = pop.querySelector('input, button');
    if (first) first.focus({ preventScroll: true });
    return current;
}

export function closePop() {
    if (current) current.close();
}
export function isOpen() { return !!current; }
