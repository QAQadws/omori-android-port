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
    const latched = new Set();
    // Right stick click first. Keep the D-pad for navigation and Guide for Android.
    const shortcutCandidates = [11, 10, 9, 7, 6, 8, 4, 5, 3, 2, 1, 0];
    const unusedActions = new Set(['SIX6', 'SEVEN7', 'NINE9', 'TEN10', 'ELEVEN11', 'SIXTEEN16']);
    const releasedButton = {pressed: false};
    let held = new Set();
    let installed = false;

    function action(index) { return Input.gamepadMapper && Input.gamepadMapper[index]; }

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
            nativePads.set(deviceId, pad);
        }
        // Android can deliver both halves of a tap before MV advances one frame.
        pad.pendingPresses |= mask & ~pad.mask;
        pad.mask = mask;
        pad.axes[0] = leftX;
        pad.axes[1] = leftY;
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

    function sampleGamepads() {
        const pads = [virtual];
        const browserPads = navigator.getGamepads && navigator.getGamepads() || [];
        for (const pad of browserPads) {
            if (!pad || !pad.connected) continue;
            const index = pad.index * 2 + 1;
            pads[index] = {index, id: pad.id, mapping: pad.mapping, connected: true,
                buttons: pad.buttons, axes: pad.axes};
        }
        for (const pad of nativePads.values()) {
            pad.framePresses = pad.pendingPresses;
            pad.pendingPresses = 0;
            const mask = pad.mask | pad.framePresses;
            pad.buttons.forEach((button, i) => { button.pressed = (mask & (1 << i)) !== 0; });
            pads[pad.index] = pad;
        }
        return pads;
    }

    function tap(index) {
        latched.add(index);
        // The engine stops polling while a resource load error is on screen.
        if (action(index) === 'ok' && window.ResourceHandler && ResourceHandler.exists()) ResourceHandler.retry();
    }

    function setButtons(pointer, indices) {
        if (indices.length) contacts.set(pointer, indices);
        else contacts.delete(pointer);
        const next = new Set();
        for (const buttons of contacts.values()) for (const index of buttons) next.add(index);
        for (const index of next) if (!held.has(index)) tap(index);
        held = next;
    }

    function clear() {
        contacts.clear();
        held.clear();
        latched.clear();
        for (const button of virtual.buttons) button.pressed = false;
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
        window.addEventListener('blur', () => { focused = false; clearNativePads(); });
        window.addEventListener('focus', () => { resuming = !focused; focused = true; });
        const mapped = new Set();
        const padActions = new Set();
        const clearInput = Input.clear;
        Input.clear = function () {
            clearInput.call(this);
            clear();
            mapped.clear();
            padActions.clear();
            refreshControls();
        };

        Input._pollGamepads = function () {
            const pads = sampleGamepads();
            this._gamepadStates.forEach((state, i) => {
                if (!pads[i] || activePads[i]?.id !== pads[i].id) {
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
                if (!pads[i]?.connected || !pads[i].buttons[shortcut]?.pressed) shortcutHolds.delete(i);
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
                    if (!pad.buttons[shortcut]?.pressed) {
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
                virtual.buttons.forEach((b, i) => { b.pressed = i !== shortcut && (held.has(i) || latched.has(i)); });
                latched.clear();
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

    function installHints() {
        ConfigManager.gamepadTips = true;
        const apply = ConfigManager.applyData;
        ConfigManager.applyData = function (config) {
            apply.call(this, config);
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
        function showExtraButtons(target) {
            capture = target;
            if (window.OmoriControls) OmoriControls.setRemapping(!!target);
        }
        const confirm = controls.onCommandOk;
        controls.onCommandOk = function () {
            confirm.call(this);
            if (this._waitingForInput && this.index() % 2 === 1) showExtraButtons(this);
        };
        const replace = controls.updateInputReplacement;
        controls.updateInputReplacement = function () {
            replace.call(this);
            if (capture === this && !this._waitingForInput) showExtraButtons(null);
        };
        window.addEventListener('omori-back', () => {
            if (capture) {
                capture.activate();
                capture._waitingForInput = false;
                capture._keyPromptWindow.close();
                showExtraButtons(null);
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
