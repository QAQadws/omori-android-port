// Android-only controls for the RPG Maker input actions used by OMORI.
(function () {
    'use strict';

    const keys = {
        up: ['▲', '上', 'Up'], down: ['▼', '下', 'Down'],
        left: ['◀', '左', 'Left'], right: ['▶', '右', 'Right'],
        ok: ['Z', '确认', 'OK'], escape: ['X', '菜单 / 取消', 'Menu / Back'],
        shift: ['⇧', '冲刺', 'Run'], tag: ['A', '换人', 'Tag'],
        pageup: ['Q', '上一页', 'Page up'], pagedown: ['W', '下一页', 'Page down'],
        tab: ['Tab', '切换', 'Tab'], control: ['Ctrl', '快进', 'Ctrl']
    };

    const buttons = new Map();
    const contacts = new Map();
    let held = new Set();
    let newPresses = new Set();
    let sampledPresses = new Set();
    let leftPad;
    let rightPad;
    let language;

    function updateContact(id, actions) {
        if (actions.length) contacts.set(id, actions);
        else contacts.delete(id);
        const next = new Set();
        contacts.forEach(names => names.forEach(name => next.add(name)));
        next.forEach(name => { if (!held.has(name)) newPresses.add(name); });
        buttons.forEach((button, name) => button.classList.toggle('held', next.has(name)));
        held = next;
    }

    function resetTouch() {
        contacts.clear();
        held.clear();
        newPresses.clear();
        sampledPresses.clear();
        buttons.forEach(button => button.classList.remove('held'));
    }

    function installInput() {
        // MV polls hardware into _currentState and uses the same state for repeat,
        // direction, escape/menu aliases and the in-game name entry keyboard.
        const clear = Input.clear;
        Input.clear = function () {
            clear.call(this);
            resetTouch();
            Object.keys(keys).forEach(name => {
                let hardware = false;
                Object.defineProperty(this._currentState, name, {
                    enumerable: true,
                    configurable: true,
                    get: () => hardware || held.has(name) || sampledPresses.has(name),
                    set: value => { hardware = value; }
                });
            });
        };
        const update = Input.update;
        Input.update = function () {
            // A quick tap between two game frames must still reach the game.
            sampledPresses.clear();
            if (newPresses.size) {
                const reusable = sampledPresses;
                sampledPresses = newPresses;
                newPresses = reusable;
            }
            update.call(this);
            updateLabels();
        };
    }

    function updateLabels() {
        const locale = window.LanguageManager && LanguageManager._language || navigator.language;
        const next = /^(sc|ch|zh)/i.test(locale) ? 1 : 2;
        if (language === next) return;
        language = next;
        buttons.forEach((button, name) => {
            const label = keys[name][language];
            button.setAttribute('aria-label', label);
            const caption = button.querySelector('small');
            if (caption) caption.textContent = label;
        });
    }

    function makeGroup(parent, className) {
        const group = document.createElement('div');
        group.className = className;
        parent.appendChild(group);
        return group;
    }

    function makeButton(group, name, caption) {
        const button = document.createElement('button');
        button.type = 'button';
        button.tabIndex = -1;
        button.dataset.action = name;
        button.textContent = keys[name][0];
        if (caption) button.appendChild(document.createElement('small'));
        group.appendChild(button);
        buttons.set(name, button);
        // Accessibility services may activate a button without pointer events.
        button.addEventListener('click', event => {
            if (event.detail === 0) newPresses.add(name);
        });
        return button;
    }

    function padDirections(event) {
        const rect = leftPad.getBoundingClientRect();
        const x = (event.clientX - rect.left) / rect.width * 2 - 1;
        const y = (event.clientY - rect.top) / rect.height * 2 - 1;
        const ax = Math.abs(x);
        const ay = Math.abs(y);
        if (ax > 1 || ay > 1 || Math.max(ax, ay) < 0.22) return [];
        const actions = [];
        if (ax > ay * 0.52) actions.push(x < 0 ? 'left' : 'right');
        if (ay > ax * 0.52) actions.push(y < 0 ? 'up' : 'down');
        return actions;
    }

    function listen(group, isDpad) {
        group.addEventListener('pointerdown', event => {
            if (event.button !== 0) return;
            const button = event.target.closest('button');
            if (!isDpad && !button) return;
            event.preventDefault();
            group.setPointerCapture(event.pointerId);
            const actions = isDpad ? padDirections(event) : [button.dataset.action];
            updateContact(event.pointerId, actions);
            if (actions.includes('ok') && window.ResourceHandler && ResourceHandler.exists()) {
                ResourceHandler.retry();
            }
        });
        if (isDpad) group.addEventListener('pointermove', event => {
            if (group.hasPointerCapture(event.pointerId)) {
                updateContact(event.pointerId, padDirections(event));
            }
        });
        for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
            group.addEventListener(type, event => updateContact(event.pointerId, []));
        }
        // A second finger on a control must not trigger MV's canvas cancel gesture.
        for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) {
            group.addEventListener(type, event => event.stopPropagation(), {passive: true});
        }
    }

    function install() {
        const controls = document.createElement('div');
        controls.id = 'omori-controls';
        document.body.appendChild(controls);
        leftPad = makeGroup(controls, 'direction-pad');
        for (const action of ['up', 'left', 'right', 'down']) makeButton(leftPad, action, false);
        listen(leftPad, true);
        rightPad = makeGroup(controls, 'action-pad');
        for (const action of ['shift', 'tag', 'escape', 'ok']) makeButton(rightPad, action, true);
        listen(rightPad, false);
        const shoulders = [
            ['left-shoulder', 'pageup', 'tab'], ['right-shoulder', 'control', 'pagedown']
        ];
        for (const [className, first, second] of shoulders) {
            const group = makeGroup(controls, className);
            makeButton(group, first, false);
            makeButton(group, second, false);
            listen(group, false);
        }
        updateLabels();
        installInput();
        window.addEventListener('omori-back', () => newPresses.add('escape'));
        window.addEventListener('blur', resetTouch);
        window.addEventListener('pagehide', resetTouch);
        document.addEventListener('visibilitychange', () => { if (document.hidden) resetTouch(); });
        controls.addEventListener('contextmenu', event => event.preventDefault());
    }

    // Reserve equal gutters so the 4:3 image stays centered between both thumbs.
    window.OmoriControls = {
        gameWidth: function () {
            const width = window.innerWidth;
            if (!leftPad || !rightPad) return width;
            const gutter = Math.max(leftPad.getBoundingClientRect().right,
                width - rightPad.getBoundingClientRect().left);
            return Math.max(width * 0.5, width - 2 * (gutter + 4));
        }
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', install);
    else install();
})();
