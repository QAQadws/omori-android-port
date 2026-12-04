/* Touch surface for standard gamepad button indices. OMORI resolves their actions. */
(function () {
    'use strict';

    const symbols = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'View', 'Menu',
        'LS', 'RS', 'Up', 'Down', 'Left', 'Right', 'Guide', 'C', 'Z'];
    const actionNames = {
        ok: ['确认', 'Confirm'], escape: ['取消 / 菜单', 'Back / Menu'],
        shift: ['冲刺', 'Run'], tag: ['换人', 'Tag'], pageup: ['上一页', 'Previous page'],
        pagedown: ['下一页', 'Next page'], tab: ['切换', 'Switch'], control: ['快进', 'Fast forward'],
        up: ['上', 'Up'], down: ['下', 'Down'], left: ['左', 'Left'], right: ['右', 'Right']
    };
    const extraButtons = [6, 7, 9, 10, 11, 16, 17, 18];
    const buttons = new Map();
    const contacts = new Map();
    let controls, visibilityToggle, leftPad, layout;
    let remapping = false;
    let collapsed = false;

    function refreshMapping() {
        const locale = (window.LanguageManager && LanguageManager._language) || navigator.language;
        const language = /^(sc|ch|zh)/i.test(locale) ? 0 : 1;
        const shortcut = OmoriGamepad.visibilityButton();
        if (visibilityToggle) {
            const description = collapsed ? ['显示触屏按钮', 'Show touch controls'] : ['隐藏触屏按钮', 'Hide touch controls'];
            const key = shortcut === 11 ? 'R3' : shortcut === 10 ? 'L3' : symbols[shortcut];
            const label = description[language] + (key ? ' · ' + key : '');
            visibilityToggle.setAttribute('aria-label', label);
            visibilityToggle.setAttribute('aria-expanded', String(!collapsed));
            visibilityToggle.title = label;
        }
        for (const [index, button] of buttons) {
            const action = OmoriGamepad.action(index);
            const name = actionNames[action];
            const label = name ? symbols[index] + ' · ' + name[language] : symbols[index];
            if (button.getAttribute('aria-label') !== label) button.setAttribute('aria-label', label);
            const unused = !action || /^[A-Z]+\d+$/.test(action);
            button.hidden = index === shortcut || (extraButtons.includes(index) && !remapping && unused);
        }
        if (layout) layout.refresh();
    }

    function updateButtons(id, indices) {
        OmoriGamepad.setButtons(id, indices);
        const held = new Set();
        for (const contact of contacts.values()) for (const index of contact.indices) held.add(index);
        for (const [index, button] of buttons) button.classList.toggle('is-down', held.has(index));
    }

    function clearContacts() {
        for (const [id, {group}] of contacts) {
            if (group.hasPointerCapture(id)) group.releasePointerCapture(id);
        }
        contacts.clear();
        for (const button of buttons.values()) button.classList.remove('is-down');
        OmoriGamepad.clear();
    }

    function releaseTouches() {
        clearContacts();
        if (layout) layout.releasePointers();
    }

    function isEditing() {
        return Boolean(layout && layout.isEditing());
    }

    function toggleVisibility() {
        if (isEditing()) return;
        collapsed = !collapsed;
        if (collapsed) clearContacts();
        controls.classList.toggle('is-collapsed', collapsed);
        refreshMapping();
        try { localStorage.setItem('omori.touchControlsHidden', String(collapsed)); } catch (error) {}
    }

    function isNonPointerClick(event) {
        // WebView can send a zero-detail click after a touch already handled by pointerdown.
        return event.detail === 0 && !event.pointerType && !(event.sourceCapabilities && event.sourceCapabilities.firesTouchEvents);
    }

    function makeVisibilityToggle() {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'visibility-toggle';
        button.tabIndex = -1;
        button.innerHTML = '<span class="cap" aria-hidden="true"><i class="eye-icon"></i></span>';
        button.addEventListener('pointerdown', event => {
            event.stopPropagation();
            if (event.button !== 0) return;
            event.preventDefault();
            toggleVisibility();
        });
        button.addEventListener('click', event => {
            if (isNonPointerClick(event)) toggleVisibility();
        });
        return button;
    }

    function makeButton(group, index) {
        const button = document.createElement('button');
        button.type = 'button';
        button.tabIndex = -1;
        button.dataset.button = index;
        if (!group.dataset.layoutId) button.dataset.layoutId = 'button-' + index;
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
            if (!isEditing() && isNonPointerClick(event)) OmoriGamepad.tap(index);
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

    function buttonAt(x, y) {
        const hit = document.elementFromPoint(x, y);
        const button = hit && hit.closest('button[data-button]');
        return button && controls.contains(button) && !leftPad.contains(button) ? [Number(button.dataset.button)] : [];
    }

    function makeGroup(parent, className, indices, layoutId) {
        const group = document.createElement('div');
        group.className = className;
        if (layoutId) group.dataset.layoutId = layoutId;
        const directional = layoutId === 'dpad';
        parent.appendChild(group);
        indices.forEach(index => makeButton(group, index));
        function hit(event) {
            return directional ? directions(event) : buttonAt(event.clientX, event.clientY);
        }
        group.addEventListener('pointerdown', event => {
            if (event.button !== 0 || isEditing()) return;
            const pressed = hit(event);
            // A thumb can start in the middle of either pad and roll onto a button.
            if (!pressed.length && !layoutId) return;
            event.preventDefault();
            group.setPointerCapture(event.pointerId);
            contacts.set(event.pointerId, {group, indices: pressed});
            updateButtons(event.pointerId, pressed);
        });
        group.addEventListener('pointermove', event => {
            const contact = contacts.get(event.pointerId);
            if (!contact || contact.group !== group) return;
            contact.indices = hit(event);
            updateButtons(event.pointerId, contact.indices);
        });
        for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
            group.addEventListener(type, event => {
                const contact = contacts.get(event.pointerId);
                if (!contact || contact.group !== group) return;
                contacts.delete(event.pointerId);
                updateButtons(event.pointerId, []);
            });
        }
        return group;
    }

    function installGameTouches() {
        if (!window.TouchInput) return;
        const fingers = new Set();
        const loadingError = () => window.ResourceHandler && ResourceHandler.exists();
        for (const phase of ['Start', 'Move', 'End', 'Cancel']) {
            const name = '_onTouch' + phase;
            const handle = TouchInput[name];
            TouchInput[name] = function (event) {
                if (loadingError()) {
                    if (phase === 'Start') event.preventDefault();
                    return;
                }
                // MV's cancel gesture counts all fingers on the document. A finger
                // that began on a black bar or an overlay stays out for its lifetime.
                const changed = Array.from(event.changedTouches).filter(touch => {
                    if (phase === 'Start') {
                        const x = Graphics.pageToCanvasX(touch.pageX), y = Graphics.pageToCanvasY(touch.pageY);
                        if (!controls.contains(touch.target) && Graphics.isInsideCanvas(x, y)) fingers.add(touch.identifier);
                        else fingers.delete(touch.identifier);
                    }
                    return fingers.has(touch.identifier);
                });
                if (!changed.length) return;
                const touches = Array.from(event.touches).filter(touch => fingers.has(touch.identifier));
                if (phase === 'End' || phase === 'Cancel') changed.forEach(touch => fingers.delete(touch.identifier));
                return handle.call(this, {touches, changedTouches: changed, preventDefault: () => event.preventDefault()});
            };
        }
        for (const name of ['_onMouseDown', '_onWheel']) {
            const handle = TouchInput[name];
            TouchInput[name] = function (event) {
                if (!loadingError()) return handle.call(this, event);
            };
        }
        const mouseUp = TouchInput._onMouseUp;
        TouchInput._onMouseUp = function (event) {
            // A release after Retry still needs a matching gameplay press.
            if (!loadingError() && this._mousePressed) return mouseUp.call(this, event);
        };
        const clear = TouchInput.clear;
        TouchInput.clear = function () { fingers.clear(); return clear.call(this); };
        window.addEventListener('blur', () => TouchInput.clear());
        const pointerDown = TouchInput._onPointerDown;
        TouchInput._onPointerDown = function (event) {
            // MV's legacy Edge fallback interprets any secondary pointer as Cancel.
            // Android WebView already delivers touchstart for the same contact.
            if (event.pointerType !== 'touch') return pointerDown.call(this, event);
        };
    }

    function install() {
        controls = document.createElement('div');
        controls.id = 'omori-controls';
        try { collapsed = localStorage.getItem('omori.touchControlsHidden') === 'true'; } catch (error) {}
        controls.classList.toggle('is-collapsed', collapsed);
        document.body.appendChild(controls);
        installGameTouches();
        leftPad = makeGroup(controls, 'direction-pad', [12, 14, 15, 13], 'dpad');
        makeGroup(controls, 'face-pad', [3, 2, 1, 0], 'facepad');
        makeGroup(controls, 'shoulders left-shoulder', [4, 8, 6, 10, 16, 17]);
        makeGroup(controls, 'shoulders right-shoulder', [5, 7, 9, 11, 18]);
        const tools = document.createElement('div');
        tools.className = 'control-tools';
        controls.appendChild(tools);
        visibilityToggle = makeVisibilityToggle();
        tools.appendChild(visibilityToggle);
        layout = OmoriControlLayout.install(controls, consumedKeyCode => {
            clearContacts();
            // A physical button pressed in the editor should require a new edge in gameplay.
            OmoriGamepad.suppressHeldKeys(consumedKeyCode);
            if (window.Input) Input.clear();
            if (window.TouchInput) TouchInput.clear();
            if (window.KeyboardInput) KeyboardInput.clear();
        });
        refreshMapping();
        // MV listens at document level for touches, mouse presses and multi-finger cancel.
        // Keep those events on the overlay even when a button is placed over the game.
        for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'mousedown',
            'mousemove', 'mouseup', 'click', 'touchstart', 'touchmove', 'touchend', 'touchcancel', 'wheel']) {
            controls.addEventListener(type, event => event.stopPropagation(), {passive: true});
        }
        controls.addEventListener('keydown', event => {
            // Chromium turns Enter/Space on a focused button into a click. Keep
            // that activation out of MV's document-level keyboard mapping.
            if (event.target.tagName === 'BUTTON' && (event.key === 'Enter' || event.key === ' ')) {
                event.stopPropagation();
                if (event.repeat) event.preventDefault();
            }
        });
        window.addEventListener('omori-back', event => {
            if (!layout.isEditing()) return;
            event.stopImmediatePropagation();
            layout.cancel();
        }, true);
        controls.addEventListener('contextmenu', event => event.preventDefault());
        controls.addEventListener('focusin', refreshMapping);
        window.addEventListener('load', refreshMapping);
        window.addEventListener('blur', releaseTouches);
        window.addEventListener('pagehide', releaseTouches);
        document.addEventListener('visibilitychange', () => {
            if (document.hidden) releaseTouches();
            else refreshMapping();
        });
    }

    window.OmoriControls = {
        refreshMapping, toggleVisibility, releaseTouches,
        isEditing,
        cancelEdit() { if (isEditing()) layout.cancel(); },
        setRemapping(active) {
            remapping = active;
            refreshMapping();
        }
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', install);
    else install();
})();
