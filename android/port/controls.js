/* Touch surface for standard gamepad button indices. OMORI resolves their actions. */
(function () {
    'use strict';

    const symbols = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'View', 'Menu',
        'LS', 'RS', 'Up', 'Down', 'Left', 'Right', 'Guide'];
    const actionNames = {
        ok: ['确认', 'Confirm'], escape: ['取消 / 菜单', 'Back / Menu'],
        shift: ['冲刺', 'Run'], tag: ['换人', 'Tag'], pageup: ['上一页', 'Previous page'],
        pagedown: ['下一页', 'Next page'], tab: ['切换', 'Switch'], control: ['快进', 'Fast forward'],
        up: ['上', 'Up'], down: ['下', 'Down'], left: ['左', 'Left'], right: ['右', 'Right']
    };
    const extraButtons = [6, 7, 9, 10, 11, 16];
    const buttons = new Map();
    const contacts = new Map();
    let leftPad, rightPad, leftShoulder, rightShoulder;
    let remapping = false;

    function refreshMapping() {
        const locale = (window.LanguageManager && LanguageManager._language) || navigator.language;
        const language = /^(sc|ch|zh)/i.test(locale) ? 0 : 1;
        for (const [index, button] of buttons) {
            const action = OmoriGamepad.action(index);
            const name = actionNames[action];
            const label = name ? symbols[index] + ' · ' + name[language] : symbols[index];
            if (button.getAttribute('aria-label') !== label) button.setAttribute('aria-label', label);
            if (extraButtons.includes(index)) {
                button.hidden = !remapping && (!action || /^[A-Z]+\d+$/.test(action));
            }
        }
    }

    function updateContact(id, indices) {
        if (indices.length) contacts.set(id, indices);
        else contacts.delete(id);
        OmoriGamepad.setButtons(id, indices);
        const held = new Set();
        for (const contact of contacts.values()) for (const index of contact) held.add(index);
        for (const [index, button] of buttons) button.classList.toggle('is-down', held.has(index));
    }

    function clearContacts() {
        contacts.clear();
        for (const button of buttons.values()) button.classList.remove('is-down');
        OmoriGamepad.clear();
    }

    function makeButton(group, index) {
        const button = document.createElement('button');
        button.type = 'button';
        button.tabIndex = -1;
        button.dataset.button = index;
        button.setAttribute('aria-label', symbols[index]);
        const cap = document.createElement('span');
        cap.className = 'cap';
        cap.setAttribute('aria-hidden', 'true');
        if (index === 8 || index === 9 || (index >= 12 && index <= 15)) {
            const glyph = document.createElement('i');
            glyph.className = index === 8 ? 'view-icon' : index === 9 ? 'menu-icon' : 'arrow';
            cap.appendChild(glyph);
        } else {
            cap.textContent = symbols[index];
        }
        button.appendChild(cap);
        button.addEventListener('click', event => {
            // WebView can send a zero-detail click after a touch already handled above.
            // Keyboard and accessibility activation have no pointer source.
            if (event.detail === 0 && !event.pointerType && !event.sourceCapabilities?.firesTouchEvents) {
                OmoriGamepad.tap(index);
            }
        });
        group.appendChild(button);
        buttons.set(index, button);
    }

    function directions(event) {
        const rect = leftPad.getBoundingClientRect();
        const x = (event.clientX - rect.left) * 2 / rect.width - 1;
        const y = (event.clientY - rect.top) * 2 / rect.height - 1;
        const ax = Math.abs(x), ay = Math.abs(y);
        if (Math.max(ax, ay) > 1.16 || Math.max(ax, ay) < 0.19) return [];
        const pressed = [];
        if (ax > ay * 0.52) pressed.push(x < 0 ? 14 : 15);
        if (ay > ax * 0.52) pressed.push(y < 0 ? 12 : 13);
        return pressed;
    }

    function buttonAt(group, x, y) {
        const hit = document.elementFromPoint(x, y);
        const button = hit && hit.closest('button[data-button]');
        return button && group.contains(button) ? [Number(button.dataset.button)] : [];
    }

    function makeGroup(parent, className, indices, directional) {
        const group = document.createElement('div');
        group.className = className;
        parent.appendChild(group);
        indices.forEach(index => makeButton(group, index));
        function hit(event) {
            return directional ? directions(event) : buttonAt(group, event.clientX, event.clientY);
        }
        group.addEventListener('pointerdown', event => {
            if (event.button !== 0) return;
            const pressed = hit(event);
            if (!pressed.length && !directional) return;
            event.preventDefault();
            group.setPointerCapture(event.pointerId);
            updateContact(event.pointerId, pressed);
        });
        group.addEventListener('pointermove', event => {
            if (group.hasPointerCapture(event.pointerId)) updateContact(event.pointerId, hit(event));
        });
        for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
            group.addEventListener(type, event => updateContact(event.pointerId, []));
        }
        // MV also listens for multi-touch cancel gestures on the document.
        for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) {
            group.addEventListener(type, event => event.stopPropagation(), {passive: true});
        }
        return group;
    }

    function install() {
        const controls = document.createElement('div');
        controls.id = 'omori-controls';
        document.body.appendChild(controls);
        leftPad = makeGroup(controls, 'direction-pad', [12, 14, 15, 13], true);
        rightPad = makeGroup(controls, 'face-pad', [3, 2, 1, 0], false);
        leftShoulder = makeGroup(controls, 'shoulders left-shoulder', [4, 8, 6, 10, 16], false);
        rightShoulder = makeGroup(controls, 'shoulders right-shoulder', [5, 7, 9, 11], false);
        refreshMapping();
        controls.addEventListener('contextmenu', event => event.preventDefault());
        controls.addEventListener('focusin', refreshMapping);
        window.addEventListener('load', refreshMapping);
        window.addEventListener('blur', clearContacts);
        window.addEventListener('pagehide', clearContacts);
        document.addEventListener('visibilitychange', () => {
            if (document.hidden) clearContacts();
            else refreshMapping();
        });
    }

    window.OmoriControls = {
        refreshMapping,
        setRemapping(active) {
            remapping = active;
            refreshMapping();
        },
        gameWidth() {
            if (!rightShoulder) return window.innerWidth;
            const width = window.innerWidth;
            const left = Math.max(leftPad.getBoundingClientRect().right, leftShoulder.getBoundingClientRect().right);
            const right = Math.min(rightPad.getBoundingClientRect().left, rightShoulder.getBoundingClientRect().left);
            return Math.max(1, width - 2 * (Math.max(left, width - right) + 3));
        }
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', install);
    else install();
})();
