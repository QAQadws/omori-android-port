// Feed touch contacts through OMORI's gamepad reader, including its remapping screen.
(function () {
    'use strict';

    function makeController(index, id) {
        return {index, id, mapping: 'standard', connected: true,
            axes: [0, 0], buttons: Array.from({length: 17}, () => ({pressed: false}))};
    }

    // Slot 0 is touch, odd slots are browser devices, positive even slots are Android devices.
    // The remapping window can retain a raw slot while another controller connects or disconnects.
    const virtual = makeController(0, 'OMORI touch controller');
    const nativePads = new Map();
    const shortcutHolds = new Map();
    let activePads = [virtual];
    let focused = true;
    const contacts = new Map();
    let heldTouches = 0;
    let pendingTouches = 0;
    let suppressedTouches = 0;
    const opposite = {left: 'right', right: 'left', up: 'down', down: 'up'};
    // Right stick click first. Keep the D-pad for navigation and Guide for Android.
    const shortcutCandidates = [11, 10, 9, 7, 6, 8, 4, 5, 3, 2, 1, 0];
    const unusedActions = new Set(['SIX6', 'SEVEN7', 'NINE9', 'TEN10', 'ELEVEN11', 'SIXTEEN16']);
    const releasedButton = {pressed: false};
    const pressedButton = {pressed: true};
    let installed = false;

    function action(index) { return Input.gamepadMapper && Input.gamepadMapper[index]; }

    function keepDirectionChanges(pending, down) {
        const released = pending & ~down;
        if (!released || !down || !window.Input) return pending;
        // Keep short taps, but a released Left followed by Right is a reversal,
        // not two buttons held together. Compare mapped actions after rebinding.
        const superseded = new Set();
        virtual.buttons.forEach((button, i) => {
            const direction = opposite[action(i)];
            if ((down & (1 << i)) && direction) superseded.add(direction);
        });
        virtual.buttons.forEach((button, i) => {
            if ((released & (1 << i)) && superseded.has(action(i))) pending &= ~(1 << i);
        });
        return pending;
    }

    function retryLoad(index) {
        // MV stops its input polling when a resource load fails.
        if (!window.Input || action(index) !== 'ok' || !window.ResourceHandler || !ResourceHandler.exists()) return false;
        ResourceHandler.retry();
        return true;
    }

    function visibilityButton() {
        for (const index of shortcutCandidates) {
            const binding = action(index);
            if (!binding || unusedActions.has(binding)) return index;
        }
        return null;
    }

    function updateNativePad(deviceId, label, mask, leftX, leftY) {
        if (!focused) return;
        let pad = nativePads.get(deviceId);
        if (!pad) {
            const slots = new Set(Array.from(nativePads.values(), device => device.index));
            let index = 2;
            while (slots.has(index)) index += 2;
            pad = makeController(index, label);
            pad.mask = 0;
            pad.pendingPresses = 0;
            pad.retryMask = 0;
            nativePads.set(deviceId, pad);
        }
        // Android batches stick history as well as keys between MV frames.
        if (leftY < -0.5) mask |= 1 << 12;
        if (leftY > 0.5) mask |= 1 << 13;
        if (leftX < -0.5) mask |= 1 << 14;
        if (leftX > 0.5) mask |= 1 << 15;
        const pressed = mask & ~pad.mask;
        pad.retryMask &= mask;
        if (pressed && window.ResourceHandler && ResourceHandler.exists()) {
            for (let i = 0; i < pad.buttons.length; i++) {
                if ((pressed & (1 << i)) && retryLoad(i)) pad.retryMask |= 1 << i;
            }
        }
        pad.pendingPresses = keepDirectionChanges(pad.pendingPresses | (pressed & ~pad.retryMask), mask & ~pad.retryMask);
        pad.mask = mask;
        // Keep the sampled axes neutral when a remapped stick direction consumed Retry.
        pad.axes[0] = pad.retryMask & ((1 << 14) | (1 << 15)) ? 0 : leftX;
        pad.axes[1] = pad.retryMask & ((1 << 12) | (1 << 13)) ? 0 : leftY;
    }

    function removeNativePad(deviceId) {
        const pad = nativePads.get(deviceId);
        if (!pad) return;
        nativePads.delete(deviceId);
        delete activePads[pad.index];
        shortcutHolds.delete(pad.index);
    }

    function clearNativePads() {
        for (const id of nativePads.keys()) removeNativePad(id);
    }

    function addBrowserPads(pads) {
        // Activity dispatch already captures every Android controller. WebView can
        // also publish the same HID a frame later with an unrelated index and name.
        if (window.OmoriHost || !focused || !navigator.getGamepads) return;
        let devices;
        try { devices = navigator.getGamepads(); }
        catch (error) { return; } // A frame's permissions policy can disable this API.
        if (!devices) return;
        for (let slot = 0; slot < devices.length; slot++) {
            const pad = devices[slot];
            if (!pad || pad.connected === false) continue;
            const index = slot * 2 + 1;
            const buttons = Array.from(pad.buttons || [], button => {
                if (button && typeof button.pressed === 'boolean') return button;
                const value = typeof button === 'number' ? button : button && button.value;
                return value > 0.5 ? pressedButton : releasedButton;
            });
            pads[index] = {index, id: String(pad.id || 'Browser controller ' + slot), mapping: pad.mapping,
                connected: true, buttons, axes: pad.axes || [0, 0]};
        }
    }

    function sampleGamepads() {
        const pads = [virtual];
        addBrowserPads(pads);
        for (const pad of nativePads.values()) {
            pad.framePresses = pad.pendingPresses;
            pad.pendingPresses = 0;
            const mask = (pad.mask | pad.framePresses) & ~pad.retryMask;
            pad.buttons.forEach((button, i) => { button.pressed = (mask & (1 << i)) !== 0; });
            pads[pad.index] = pad;
        }
        return pads;
    }

    function tap(index) {
        if (!virtual.buttons[index]) return false;
        if (retryLoad(index)) return false;
        pendingTouches |= 1 << index;
        return true;
    }

    function setButtons(pointer, indices) {
        let mask = 0;
        for (const index of indices) if (virtual.buttons[index]) mask |= 1 << index;
        if (mask) contacts.set(pointer, mask);
        else contacts.delete(pointer);
        let next = 0;
        for (const buttons of contacts.values()) next |= buttons;
        const pressed = next & ~heldTouches;
        suppressedTouches &= next;
        virtual.buttons.forEach((button, i) => {
            if ((pressed & (1 << i)) && !tap(i)) suppressedTouches |= 1 << i;
        });
        pendingTouches = keepDirectionChanges(pendingTouches, next & ~suppressedTouches);
        heldTouches = next;
    }

    function resetTouchInput() {
        // MV clears input during menu transitions. Retain physical contact
        // ownership so a tiny movement of the same finger cannot press again.
        pendingTouches = 0;
        suppressedTouches = heldTouches;
        for (const button of virtual.buttons) button.pressed = false;
    }

    function clear() {
        contacts.clear();
        heldTouches = 0;
        resetTouchInput();
    }

    function refreshControls() {
        if (window.OmoriControls && OmoriControls.refreshMapping) OmoriControls.refreshMapping();
    }

    function installInput() {
        let lastVendor;
        let lastShortcut;
        let resuming = false;
        window.addEventListener('gamepaddisconnected', event => {
            const index = event.gamepad.index * 2 + 1;
            shortcutHolds.delete(index);
            delete activePads[index];
        });
        window.addEventListener('blur', () => { focused = false; clearNativePads(); clear(); });
        window.addEventListener('focus', () => { resuming = !focused; focused = true; });
        const mapped = new Set();
        const padActions = new Set();
        const clearInput = Input.clear;
        Input.clear = function () {
            clearInput.call(this);
            resetTouchInput();
            mapped.clear();
            padActions.clear();
            refreshControls();
        };

        Input._pollGamepads = function () {
            const pads = sampleGamepads();
            this._gamepadStates.forEach((state, i) => {
                if (!pads[i] || !activePads[i] || activePads[i].id !== pads[i].id) {
                    delete this._gamepadStates[i];
                    if (this._lastGamepad === i) this._lastGamepad = virtual.index;
                }
            });
            this._gamepadStates.length = pads.length;
            activePads = pads;
            const shortcut = visibilityButton();
            const canToggle = focused && !resuming && (lastShortcut === undefined || lastShortcut === shortcut);
            lastShortcut = shortcut;
            resuming = false;
            for (const i of shortcutHolds.keys()) {
                const button = pads[i] && pads[i].buttons[shortcut];
                if (!button || !button.pressed) shortcutHolds.delete(i);
            }

            // OMORI's reader applies the axis threshold and records raw buttons and
            // the last-used pad. Its single shared output would let the release on
            // one controller cancel a button still held on another (or a keyboard).
            const state = this._currentState;
            this._currentState = {};
            try {
                let toggle = false;
                for (const pad of pads) {
                    if (!pad || pad === virtual) continue;
                    const previous = this._gamepadStates[pad.index];
                    if (pad.framePresses && previous) {
                        previous.forEach((down, i) => {
                            if (down && (pad.framePresses & (1 << i))) this._previousState[action(i)] = false;
                        });
                    }
                    if (!pad.buttons[shortcut] || !pad.buttons[shortcut].pressed) {
                        this._updateGamepadState(pad);
                        continue;
                    }
                    if (canToggle && (shortcutHolds.get(pad.index) !== pad.id || (pad.framePresses & (1 << shortcut)))) {
                        toggle = true;
                        this._lastGamepad = pad.index;
                    }
                    shortcutHolds.set(pad.index, pad.id);
                    // Browser button objects are read-only. Exclude the shortcut
                    // before OMORI can interpret it as a gameplay or remapping input.
                    const buttons = Array.from(pad.buttons);
                    buttons[shortcut] = releasedButton;
                    this._updateGamepadState({index: pad.index, axes: pad.axes, buttons});
                }
                if (toggle) OmoriControls.toggleVisibility();
                virtual.framePresses = pendingTouches;
                const touchMask = (heldTouches | pendingTouches) & ~suppressedTouches;
                virtual.buttons.forEach((b, i) => {
                    if (b.pressed && (pendingTouches & (1 << i))) this._previousState[action(i)] = false;
                    b.pressed = i !== shortcut && !!(touchMask & (1 << i));
                });
                pendingTouches = 0;
                this._updateGamepadState(virtual);
            } finally {
                this._currentState = state;
            }
            padActions.clear();
            this._gamepadStates.forEach(buttons => {
                buttons.forEach((down, i) => {
                    if (!down) return;
                    const name = action(i);
                    if (!name) return;
                    padActions.add(name);
                    if (mapped.has(name)) return;
                    mapped.add(name);
                    let keyboard = !!state[name];
                    Object.defineProperty(state, name, {
                        enumerable: true, configurable: true,
                        get: () => keyboard || padActions.has(name),
                        set: value => { keyboard = value; }
                    });
                });
            });

            const active = pads[this._lastGamepad];
            if (!active || !active.connected) this._lastGamepad = virtual.index;
            const vendor = active && active.connected ? active.id : virtual.id;
            if (vendor !== lastVendor) {
                lastVendor = vendor;
                const scene = SceneManager._scene;
                if (scene && scene._commandHints && scene.refreshCommandHints) scene.refreshCommandHints();
            }
        };
    }

    // The title constructs the controls window on boot, even before New Game.
    // Its stock lookup requires an accessible key for every gameplay action.
    function completeBindings(saved, defaults, actions, gamepad) {
        if (!saved || typeof saved !== 'object') return Object.assign({}, defaults);
        const defaultKeys = Object.keys(defaults);
        const accessible = Object.keys(saved).filter(key => gamepad ? defaultKeys.includes(key)
            : /^(0|[1-9]\d*)$/.test(key) && Number(key) <= 255);
        const reserved = new Set();
        const missing = [];
        for (const name of actions) {
            const key = accessible.find(key => saved[key] === name);
            if (key !== undefined) reserved.add(key);
            else missing.push(defaultKeys.find(key => defaults[key] === name));
        }
        if (!missing.length) return saved;
        const result = Object.assign({}, saved);
        for (const key of missing) {
            if (!reserved.has(key)) {
                result[key] = defaults[key];
                reserved.add(key);
            }
        }
        for (const key of missing) {
            if (result[key] === defaults[key]) continue;
            const free = defaultKeys.filter(key => !reserved.has(key));
            const slot = free.find(key => !result[key] || unusedActions.has(result[key])) || free[0];
            result[slot] = defaults[key];
            reserved.add(slot);
        }
        return result;
    }

    function installHints() {
        ConfigManager.gamepadTips = true;
        const buttons = Object.assign({}, Input.gamepadMapper);
        const keys = Object.assign({}, Input.keyMapper);
        const actions = Object.keys(buttons).map(key => buttons[key]).filter(name => !unusedActions.has(name));
        const apply = ConfigManager.applyData;
        ConfigManager.applyData = function (config) {
            apply.call(this, config);
            Input.gamepadMapper = completeBindings(Input.gamepadMapper, buttons, actions, true);
            Input.keyMapper = completeBindings(Input.keyMapper, keys, actions, false);
            // Earlier APKs always saved the desktop default. Once the Android
            // profile is saved, honour the player's choice, including keyboard.
            if (config.androidGamepadProfile !== 1) this.gamepadTips = true;
            refreshControls();
        };
        const make = ConfigManager.makeData;
        ConfigManager.makeData = function () {
            const config = make.call(this);
            config.androidGamepadProfile = 1;
            return config;
        };
        const defaultMap = ConfigManager.setDefaultGamepadKeyMap;
        ConfigManager.setDefaultGamepadKeyMap = function () {
            defaultMap.call(this);
            refreshControls();
        };
        const setup = Sprite_InputButton.prototype.setupInput;
        Sprite_InputButton.prototype.setupInput = function (input, type, gamepad) {
            if (type === undefined && ConfigManager.gamepadTips) type = 'gamepadBlack24';
            return setup.call(this, input, type, gamepad);
        };
    }

    function installRemapping() {
        const controls = Window_OmoMenuOptionsControls.prototype;
        controls.hasGamePad = function () { return true; };
        let capture;
        let openingButtons;
        function setCapture(target, buttons) {
            capture = target;
            openingButtons = buttons;
            if (window.OmoriControls) OmoriControls.setRemapping(!!target && target.index() % 2 === 1);
        }
        const confirm = controls.onCommandOk;
        controls.onCommandOk = function () {
            // Stock onCommandOk clears Input, including the raw states.
            const opening = Input._gamepadStates.map(state => state.slice());
            confirm.call(this);
            if (this._waitingForInput) {
                setCapture(this, opening);
                this._gamePadInputDelay = 0;
            }
        };
        const replace = controls.updateInputReplacement;
        controls.updateInputReplacement = function () {
            if (capture !== this) return replace.call(this);
            // A held confirm or direction at entry must be released before it
            // can be rebound. Other buttons can be selected immediately.
            const raw = Input._gamepadStates;
            openingButtons.forEach((state, slot) => { if (!activePads[slot]) delete openingButtons[slot]; });
            const candidates = raw.map((state, slot) => state.map((down, i) => {
                if (!openingButtons[slot] || !openingButtons[slot][i]) return down;
                // A release and a new press can both arrive before the next poll.
                const fresh = activePads[slot].framePresses & (1 << i);
                openingButtons[slot][i] = down && !fresh;
                return down && !!fresh;
            }));
            Input._gamepadStates = candidates;
            try {
                replace.call(this);
            } finally {
                // Stock clears and re-polls input after a successful binding.
                if (Input._gamepadStates === candidates) Input._gamepadStates = raw;
            }
            if (!this._waitingForInput) setCapture(null);
        };
        window.addEventListener('omori-back', () => {
            if (capture) {
                capture.activate();
                capture._waitingForInput = false;
                capture._keyPromptWindow.close();
                setCapture(null);
                return;
            }
            const cancel = Object.keys(Input.gamepadMapper).find(i => action(i) === 'escape');
            if (cancel !== undefined) tap(Number(cancel));
        });
    }

    function install() {
        if (installed) return;
        installHints();
        installInput();
        installRemapping();
        installed = true;
    }

    window.OmoriGamepad = {install, setButtons, tap, clear, action, visibilityButton,
        getGamepads: () => activePads, updateNativePad, removeNativePad, clearNativePads};
})();
