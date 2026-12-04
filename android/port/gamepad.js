// Feed touch contacts through OMORI's gamepad reader, including its remapping screen.
(function () {
    'use strict';

    const additionalBindings = {17: 'SEVENTEEN17', 18: 'EIGHTEEN18'};
    const additionalLabels = {17: 'C', 18: 'Z'};

    function makeController(index, id) {
        return {index, id, mapping: 'standard', connected: true, mask: 0, suppressed: 0, pendingPresses: 0, pendingTriggers: 0,
            axes: [0, 0], buttons: Array.from({length: 19}, () => ({pressed: false}))};
    }

    // Slot 0 is touch, odd slots are browser devices, positive even slots are Android devices.
    // The remapping window can retain a raw slot while another controller connects or disconnects.
    const virtual = makeController(0, 'OMORI touch controller');
    const nativePads = new Map();
    const shortcutHolds = new Map();
    let activePads = [virtual];
    let focused = true;
    const contacts = new Map();
    const heldKeys = new Set();
    const suppressedKeys = new Set();
    const gameplayKeys = new Set();
    let gameplayPresses = 0;
    const opposite = {left: 'right', right: 'left', up: 'down', down: 'up'};
    // Right stick click first. Keep the D-pad for navigation and Guide for Android.
    const shortcutCandidates = [11, 10, 9, 7, 6, 8, 4, 5, 3, 2, 1, 0];
    const unusedActions = new Set(['SIX6', 'SEVEN7', 'NINE9', 'TEN10', 'ELEVEN11', 'SIXTEEN16',
        ...Object.values(additionalBindings)]);
    const releasedButton = {pressed: false};
    const pressedButton = {pressed: true};
    let installed = false;

    function action(index) { return Input.gamepadMapper && Input.gamepadMapper[index]; }

    function suppressHeldKeys(consumedKeyCode) {
        // Escape can close the layout editor before it reaches the document listener.
        if (consumedKeyCode !== undefined) heldKeys.add(consumedKeyCode);
        for (const code of heldKeys) suppressedKeys.add(code);
    }

    function heldPadButtons(except) {
        let mask = except === virtual ? 0 : virtual.mask & ~virtual.suppressed;
        for (const device of nativePads.values()) if (device !== except) mask |= device.mask & ~device.suppressed;
        return mask;
    }

    function heldActions(mask) {
        const held = new Set();
        virtual.buttons.forEach((_, i) => { if (mask & (1 << i)) held.add(action(i)); });
        for (const key of gameplayKeys) held.add(Input.keyMapper[key]);
        for (let slot = 1; slot < activePads.length; slot += 2) {
            const buttons = activePads[slot] && Input._gamepadStates && Input._gamepadStates[slot];
            if (buttons) buttons.forEach((down, i) => { if (down) held.add(action(i)); });
        }
        return held;
    }

    function recordPresses(pad, pressed, previousMask) {
        // Preserve raw edges for remapping. Resolve movement in arrival order
        // across all touch contacts and Android controllers before the next poll.
        pad.pendingPresses |= pressed;
        gameplayPresses |= pressed;
        // A programmatic tap (e.g. Android Back) is also a press, even when
        // its source has no held contact to report.
        const others = heldPadButtons(pad);
        const before = previousMask | others;
        let fresh = pressed & ~before;
        if (fresh && window.Input) {
            // Distinct buttons and a keyboard key can be bound to the same action.
            const held = heldActions(before);
            virtual.buttons.forEach((_, i) => { if (held.has(action(i))) fresh &= ~(1 << i); });
        }
        pad.pendingTriggers |= fresh;
        const down = pressed | others | (pad.mask & ~pad.suppressed);
        const released = gameplayPresses & ~down;
        if (!released || !down || !window.Input) return;
        const superseded = new Set();
        virtual.buttons.forEach((button, i) => {
            const direction = opposite[action(i)];
            if ((down & (1 << i)) && direction) superseded.add(direction);
        });
        virtual.buttons.forEach((button, i) => {
            if ((released & (1 << i)) && superseded.has(action(i))) gameplayPresses &= ~(1 << i);
        });
    }

    function isRetryPending() {
        return window.ResourceHandler && ResourceHandler.exists();
    }

    function retryLoad(pressed) {
        // MV stops its input polling when a resource load fails.
        if (window.Input && pressed && virtual.buttons.some((_, i) => (pressed & (1 << i)) && action(i) === 'ok')) {
            ResourceHandler.retry();
        }
    }

    function visibilityButton() {
        for (const index of shortcutCandidates) {
            const binding = action(index);
            if (!binding || unusedActions.has(binding)) return index;
        }
        return null;
    }

    function setMask(pad, mask) {
        const pressed = mask & ~pad.mask;
        const previous = pad.mask & ~pad.suppressed;
        pad.mask = mask;
        pad.suppressed &= mask;
        if (isRetryPending()) {
            // Do not replay ignored taps or held movement when the queue resumes.
            pad.suppressed |= mask;
            retryLoad(pressed);
            return;
        }
        recordPresses(pad, pressed & ~pad.suppressed, previous);
    }

    function updateNativePad(deviceId, label, mask, leftX, leftY, previousButtons) {
        if (!focused) return;
        let pad = nativePads.get(deviceId);
        if (!pad) {
            const slots = new Set(Array.from(nativePads.values(), device => device.index));
            let index = 2;
            while (slots.has(index)) index += 2;
            pad = makeController(index, label);
            // Android retains the controller when a language change reloads the page.
            // Only an edge that actually occurred in this event can start an action.
            pad.mask = pad.suppressed = previousButtons || 0;
            nativePads.set(deviceId, pad);
        }
        // Android batches stick history as well as keys between MV frames.
        if (leftY < -0.5) mask |= 1 << 12;
        if (leftY > 0.5) mask |= 1 << 13;
        if (leftX < -0.5) mask |= 1 << 14;
        if (leftX > 0.5) mask |= 1 << 15;
        setMask(pad, mask);
        // MV also reads the axes directly. A consumed stick direction stays silent until release.
        pad.axes[0] = pad.suppressed & ((1 << 14) | (1 << 15)) ? 0 : leftX;
        pad.axes[1] = pad.suppressed & ((1 << 12) | (1 << 13)) ? 0 : leftY;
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
            sampleButtons(pad);
            pads[pad.index] = pad;
        }
        return pads;
    }

    function sampleButtons(pad) {
        pad.framePresses = pad.pendingPresses;
        pad.pendingPresses = 0;
        const mask = (pad.mask | (pad.framePresses & gameplayPresses)) & ~pad.suppressed;
        pad.frameTriggers = pad.pendingTriggers & mask;
        pad.pendingTriggers = 0;
        pad.buttons.forEach((button, i) => { button.pressed = !!(mask & (1 << i)); });
    }

    function tap(index) {
        if (!virtual.buttons[index]) return false;
        if (isRetryPending()) {
            retryLoad(1 << index);
            return false;
        }
        recordPresses(virtual, 1 << index, virtual.mask & ~virtual.suppressed);
        return true;
    }

    function setButtons(pointer, indices) {
        let mask = 0;
        for (const index of indices) if (virtual.buttons[index]) mask |= 1 << index;
        if (mask) contacts.set(pointer, mask);
        else contacts.delete(pointer);
        let next = 0;
        for (const buttons of contacts.values()) next |= buttons;
        setMask(virtual, next);
    }

    function suppressHeldButtons(pad) {
        // MV clears input during menu transitions. Keep device ownership so
        // a still-held confirm, stick or finger cannot activate the next window.
        pad.pendingPresses = pad.framePresses = 0;
        pad.pendingTriggers = pad.frameTriggers = 0;
        pad.suppressed = pad.mask;
        pad.axes[0] = pad.axes[1] = 0;
        for (const button of pad.buttons) button.pressed = false;
    }

    function clear() {
        contacts.clear();
        virtual.mask = 0;
        suppressHeldButtons(virtual);
    }

    function resetWindowInput() {
        suppressHeldKeys();
        heldKeys.clear(); // Android can deliver the matching keyup to another window.
        clearNativePads();
        if (window.OmoriControls && OmoriControls.releaseTouches) OmoriControls.releaseTouches();
        else clear();
        if (window.Input) Input.clear();
        if (window.TouchInput && TouchInput.clear) TouchInput.clear();
        if (window.KeyboardInput) KeyboardInput.clear();
    }

    function refreshControls() {
        if (window.OmoriControls && OmoriControls.refreshMapping) OmoriControls.refreshMapping();
    }

    function installInput() {
        let lastVendor;
        let lastShortcut;
        let resuming = false;
        const clearedBrowserButtons = new Map();
        window.addEventListener('gamepaddisconnected', event => {
            const index = event.gamepad.index * 2 + 1;
            clearedBrowserButtons.delete(index);
            shortcutHolds.delete(index);
            delete activePads[index];
        });
        window.addEventListener('blur', () => { focused = false; resetWindowInput(); });
        window.addEventListener('focus', () => { resuming = !focused; focused = true; });
        // Filter before both MV's gameplay listener and OMORI's raw typing listener.
        document.addEventListener('keydown', event => {
            const code = event.keyCode;
            const held = heldKeys.has(code);
            const fresh = !event.repeat && !held;
            if (fresh) suppressedKeys.delete(code); // A release can be missed while unfocused.
            if (!event.repeat) heldKeys.add(code);
            else if (!held) suppressedKeys.add(code); // An OS repeat has no matching press in this window.
            const retry = isRetryPending();
            if (retry) suppressedKeys.add(code);
            if (!suppressedKeys.has(code)) return;
            event.stopImmediatePropagation();
            const confirm = retry && Input.keyMapper[code] === 'ok';
            const onRetryButton = retry && event.target && event.target.matches &&
                event.target.matches('#ErrorPrinter.android-loading-error button');
            const navigateDialog = retry && !confirm &&
                (code === 9 || (onRetryButton && fresh && (code === 13 || code === 32)));
            if (!navigateDialog) event.preventDefault();
            if (confirm && fresh) ResourceHandler.retry();
        }, true);
        document.addEventListener('keyup', event => {
            heldKeys.delete(event.keyCode);
            const retry = isRetryPending();
            if (!suppressedKeys.delete(event.keyCode) && !retry) return;
            event.stopImmediatePropagation();
            if (!retry) event.preventDefault();
        }, true);
        const mapped = new Set();
        const padActions = new Set();
        // Only count keys that reach MV. Enter on an overlay button and keys
        // consumed by Retry or remapping must not own a gameplay action.
        const keyDown = Input._onKeyDown;
        Input._onKeyDown = function (event) {
            const name = this.keyMapper[event.keyCode];
            if (name && !event.repeat && !gameplayKeys.has(event.keyCode) && !heldActions(heldPadButtons()).has(name)) {
                this._previousState[name] = false;
            }
            if (name) gameplayKeys.add(event.keyCode);
            return keyDown.call(this, event);
        };
        const keyUp = Input._onKeyUp;
        Input._onKeyUp = function (event) {
            gameplayKeys.delete(event.keyCode);
            const result = keyUp.call(this, event);
            const name = this.keyMapper[event.keyCode];
            if (name) {
                for (const key of gameplayKeys) {
                    if (this.keyMapper[key] === name) this._currentState[name] = true;
                }
            }
            return result;
        };
        const clearInput = Input.clear;
        Input.clear = function () {
            if (this._gamepadStates) this._gamepadStates.forEach((buttons, i) => {
                if (i % 2 && activePads[i] && buttons.some(Boolean)) {
                    clearedBrowserButtons.set(i, {id: activePads[i].id, buttons: buttons.slice()});
                }
            });
            clearInput.call(this);
            gameplayKeys.clear();
            suppressHeldButtons(virtual);
            for (const pad of nativePads.values()) suppressHeldButtons(pad);
            gameplayPresses = 0;
            mapped.clear();
            padActions.clear();
            refreshControls();
        };

        const printLoadingError = Graphics.printLoadingError;
        Graphics.printLoadingError = function (url) {
            suppressHeldKeys();
            Input.clear();
            if (window.KeyboardInput) KeyboardInput.clear();
            if (window.TouchInput && TouchInput.clear) TouchInput.clear();
            return printLoadingError.call(this, url);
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
            const canToggle = focused && (lastShortcut === undefined || lastShortcut === shortcut);
            const firstAfterFocus = resuming;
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
                    if (!pad.buttons[shortcut] || !pad.buttons[shortcut].pressed) {
                        this._updateGamepadState(pad);
                        continue;
                    }
                    // The first browser snapshot may be an old hold. Android
                    // reports actual new presses separately, even before this frame.
                    const fresh = pad.framePresses & (1 << shortcut);
                    if (canToggle && (fresh || (!firstAfterFocus && shortcutHolds.get(pad.index) !== pad.id))) {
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
                sampleButtons(virtual);
                if (shortcut !== null) virtual.buttons[shortcut].pressed = false;
                this._updateGamepadState(virtual);
                gameplayPresses = 0;
            } finally {
                this._currentState = state;
            }
            padActions.clear();
            for (const [slot, ignored] of clearedBrowserButtons) {
                if (!pads[slot] || pads[slot].id !== ignored.id) clearedBrowserButtons.delete(slot);
            }
            this._gamepadStates.forEach((buttons, slot) => {
                const ignored = clearedBrowserButtons.get(slot);
                buttons.forEach((down, i) => {
                    if (ignored && ignored.buttons[i]) {
                        ignored.buttons[i] = down;
                        return;
                    }
                    if (!down) return;
                    const name = action(i);
                    if (!name) return;
                    // A different controller may have released this action since MV's last frame.
                    if (pads[slot].frameTriggers & (1 << i)) this._previousState[name] = false;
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
                if (ignored && !ignored.buttons.some(Boolean)) clearedBrowserButtons.delete(slot);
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
        Input.gamepadMapper = Object.assign({}, additionalBindings, Input.gamepadMapper);
        const buttons = Object.assign({}, Input.gamepadMapper);
        const keys = Object.assign({}, Input.keyMapper);
        const actions = Object.keys(buttons).map(key => buttons[key]).filter(name => !unusedActions.has(name));
        const apply = ConfigManager.applyData;
        ConfigManager.applyData = function (config) {
            apply.call(this, config);
            const bindings = completeBindings(Input.gamepadMapper, buttons, actions, true);
            Input.gamepadMapper = Object.assign({}, additionalBindings, bindings);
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
            Object.assign(Input.gamepadMapper, additionalBindings);
            refreshControls();
        };
        const inputName = LanguageManager.getInputName;
        LanguageManager.getInputName = function (type, code) {
            return (type === 'gamepad' && additionalLabels[code]) || inputName.apply(this, arguments);
        };
        // C/Z have no frames in the original gamepad atlas. Use the matching
        // letter from the bundled key atlas wherever a gamepad hint is drawn.
        const keyIcon = Bitmap.prototype.drawKeyIcon;
        Bitmap.prototype.drawKeyIcon = function (code, x, y, type = this.defaultInputIcons(), side) {
            const label = type === 'gamepadBlack24' && additionalLabels[code];
            if (label) return keyIcon.call(this, label.charCodeAt(0), x, y, 'keyboardBlack24', side);
            return keyIcon.call(this, code, x, y, type, side);
        };
        const alignedIcon = Bitmap.prototype.drawAlginedKeyIcon;
        Bitmap.prototype.drawAlginedKeyIcon = function (code, x, y, width, height, align, type = this.defaultInputIcons(), side) {
            const label = type === 'gamepadBlack24' && additionalLabels[code];
            if (label) return alignedIcon.call(this, label.charCodeAt(0), x, y, width, height, align, 'keyboardBlack24', side);
            return alignedIcon.call(this, code, x, y, width, height, align, type, side);
        };
        function useLetterFrame(sprite, type) {
            const label = type === 'gamepadBlack24' && additionalLabels[sprite._inputKey];
            if (!label) return;
            const atlas = LanguageManager.languageData().text.System.InputIcons.keyboardBlack24;
            sprite.bitmap = ImageManager.loadSystem('Input/' + atlas.source);
            sprite._iconRects = sprite.bitmap.keyIconRects(label.charCodeAt(0), 'keyboardBlack24');
            sprite.refreshFrame();
        }
        const setupKey = Sprite_InputButton.prototype.setupKey;
        Sprite_InputButton.prototype.setupKey = function (code, type = this._inputType, gamepad) {
            const result = setupKey.call(this, code, type, gamepad);
            useLetterFrame(this, type);
            return result;
        };
        const setup = Sprite_InputButton.prototype.setupInput;
        Sprite_InputButton.prototype.setupInput = function (input, type, gamepad) {
            if (type === undefined && ConfigManager.gamepadTips) type = 'gamepadBlack24';
            const result = setup.call(this, input, type, gamepad);
            useLetterFrame(this, type);
            return result;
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
            const previous = Input._currentState;
            confirm.call(this);
            if (Input._currentState !== previous) suppressHeldKeys();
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
            const shortcut = visibilityButton();
            openingButtons.forEach((state, slot) => { if (!activePads[slot]) delete openingButtons[slot]; });
            const candidates = raw.map((state, slot) => {
                const pad = activePads[slot];
                if (!pad) return [];
                return state.map((down, i) => {
                    if (i === shortcut) return false;
                    // A binding prompt still needs the physical edge when
                    // gameplay discards a superseded direction.
                    const fresh = !!(pad.framePresses & (1 << i));
                    if (!openingButtons[slot] || !openingButtons[slot][i]) return down || fresh;
                    openingButtons[slot][i] = down && !fresh;
                    return fresh;
                });
            });
            Input._gamepadStates = candidates;
            const previous = Input._currentState;
            try {
                replace.call(this);
            } finally {
                // Stock clears and re-polls input after a successful binding.
                if (Input._gamepadStates === candidates) Input._gamepadStates = raw;
            }
            // The stock window clears accepted and invalid key events. Wait for a
            // new physical press before an OS key repeat can reopen or fill it.
            if (Input._currentState !== previous) suppressHeldKeys();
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

    window.OmoriGamepad = {install, setButtons, tap, clear, action, visibilityButton, suppressHeldKeys, resetWindowInput,
        getGamepads: () => activePads, updateNativePad, removeNativePad, clearNativePads};
})();
