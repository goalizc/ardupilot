// components/modal - modal window base (spec v2 §2.3).  One shared
// stack on #modal-root; Esc closes the top modal, ✕/overlay click
// close their own.  Content is passed as a Node/HTML string; each
// opener is responsible for filling and updating its own body.
const root = () => document.getElementById('modal-root');
const stack = [];

// closeEl - tear down one modal element and fire its onClose.
function closeEl(el) {
    if (!el || !el.isConnected) return;
    const i = stack.indexOf(el);
    if (i >= 0) stack.splice(i, 1);
    if (el._onClose) el._onClose();
    el.remove();
}

function iconClose() {
    return '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" '
        + 'stroke="currentColor" stroke-width="2" stroke-linecap="round">'
        + '<path d="M18 6 6 18M6 6l12 12"/></svg>';
}

// openModal({title, body, size, onClose}) -> {el, close}
// body: string (innerHTML) or Node.  Rendered into #modal-root.
export function openModal({ title, body, size, onClose } = {}) {
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    const modal = document.createElement('div');
    modal.className = 'modal' + (size === 'lg' ? ' modal-lg'
        : size === 'xl' ? ' modal-xl' : '');
    modal.innerHTML =
        `<div class="card-head"><h3></h3><div class="head-actions">
           <button class="btn ghost" aria-label="关闭" title="关闭 (Esc)"></button>
         </div></div><div class="modal-body"></div>`;
    modal.querySelector('h3').textContent = title || '';
    modal.querySelector('.head-actions .btn').innerHTML = iconClose();
    const bodyEl = modal.querySelector('.modal-body');
    if (typeof body === 'string') bodyEl.innerHTML = body;
    else if (body) bodyEl.appendChild(body);
    overlay.appendChild(modal);
    root().appendChild(overlay);
    stack.push(overlay);

    const close = () => closeEl(overlay);
    overlay._onClose = onClose;
    overlay.addEventListener('mousedown', (e) => {
        if (e.target === overlay) close();       // overlay click
    });
    modal.querySelector('.head-actions .btn')
        .addEventListener('click', close);

    // Esc handled globally in app.js (closeTop) so shortcuts stay in
    // one place; focus the panel for immediate keyboard use.
    const first = modal.querySelector('button, input, select');
    if (first) first.focus({ preventScroll: true });
    return { el: overlay, modal, close };
}

export function isOpen() { return stack.length > 0; }
export function closeTop() {
    if (stack.length) closeEl(stack[stack.length - 1]);
}
export function closeAll() {
    while (stack.length) closeEl(stack[stack.length - 1]);
}
export function top() { return stack.length ? stack[stack.length - 1] : null; }
