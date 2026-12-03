// Feed touch contacts through OMORI's gamepad reader, including its remapping screen.
(function () {
    'use strict';

    const virtual = {
        index: -1, id: 'OMORI touch controller', mapping: 'standard', connected: true,
        axes: [0, 0], buttons: Array.from({length: 17}, () => ({pressed: false}))
    };
    const contacts = new Map();
    const latched = new Set();
    let held = new Set();
    let installed = false;

    function action(index) { return Input.gamepadMapper && Input.gamepadMapper[index]; }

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
            const pads = navigator.getGamepads && navigator.getGamepads() || [];
            // Put the touch pad after the browser's physical slots; a newly exposed
            // physical slot must never inherit the virtual pad's previous buttons.
            const nextIndex = pads.length;
            if (virtual.index !== nextIndex) {
                if (this._lastGamepad === virtual.index) this._lastGamepad = nextIndex;
                delete this._gamepadStates[virtual.index];
                virtual.index = nextIndex;
            }
            for (let i = 0; i < pads.length; i++) {
                if (!pads[i] || !pads[i].connected) delete this._gamepadStates[i];
            }
            this._gamepadStates.length = nextIndex + 1;
            virtual.buttons.forEach((b, i) => { b.pressed = held.has(i) || latched.has(i); });
            latched.clear();

            // OMORI's reader applies the axis threshold and records raw buttons and
            // the last-used pad. Its single shared output would let the release on
            // one controller cancel a button still held on another (or a keyboard).
            const state = this._currentState;
            this._currentState = {};
            try {
                for (const pad of pads) if (pad && pad.connected) this._updateGamepadState(pad);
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
        const vendorRect = Bitmap.prototype.determineVendorRect;
        Bitmap.prototype.determineVendorRect = function () {
            if (Input._lastGamepad == null || Input._lastGamepad === virtual.index) return 144; // Xbox atlas column
            return vendorRect.call(this);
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

    window.OmoriGamepad = {install, setButtons, tap, clear, action};
})();
