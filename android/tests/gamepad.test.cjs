'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const {transform} = require('../port/transform.cjs');

const root = path.resolve(__dirname, '../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n');
const core = read('js/rpg_core.js');
const baseFile = 'js/plugins/Omori BASE.js';
const base = transform(baseFile, read(baseFile));
const fixes = read('js/plugins/GTP_OmoriFixes.js');
const nameInput = read('js/plugins/Omori Name Input.js');
const optionsFile = 'js/plugins/Omori Main Menu - Scene Options.js';
const options = transform(optionsFile, read(optionsFile));
const qte = read('js/plugins/Omori Map QTE.js');
const battle = read('js/plugins/Omori Battle System.js');
const bridge = read('android/port/gamepad.js');

// Load the game's own poller, mappers, prompt selection and options menu.
// Other engine facilities (graphics/audio/storage) do not participate in input.
function method(source, name, indent = '') {
    const start = source.indexOf(name + ' = function(');
    assert.notEqual(start, -1, name);
    const end = source.indexOf('\n' + indent + '}', start);
    assert.notEqual(end, -1, name);
    return source.slice(start, end + indent.length + 2) + ';';
}

function game() {
    const pads = [];
    const events = {};
    const documentEvents = {};
    const extraButtons = [];
    const ctx = vm.createContext({
        SceneManager: {}, ConfigManager: {}, KeyboardInput: {clear() {}},
        LanguageManager: {getInputName: (type, index) => type + index},
        TouchInput: {isPressed: () => false, isTriggered: () => false},
        Graphics: {printLoadingError() {}}, ResourceHandler: {exists: () => false},
        document: {addEventListener: (name, callback) => { documentEvents[name] = callback; }},
        navigator: {getGamepads: () => pads},
        OmoriControls: {refreshMapping() {}, setRemapping: state => extraButtons.push(state),
            visible: true, toggleVisibility() { this.visible = !this.visible; }},
        addEventListener: (name, callback) => { events[name] = callback; }
    });
    vm.runInContext([
        'var window = this; function Bitmap() {} function Sprite_InputButton() {}',
        'function Window_OmoMenuOptionsControls() {} function Window_OmoriMapQTESmash() {} function Window_BattleLog() {}',
        'Array.prototype.contains = Array.prototype.includes; String.prototype.contains = String.prototype.includes;',
        'var _TDS_ = {OmoriBASE:{ConfigManager_applyData() {}, ConfigManager_makeData() { return {}; }}};',
        'var Yanfly = {Param:{}, updateResolution() {}, moveToCenter() {}}; var $gameSwitches = null;',
        core.slice(core.indexOf('function Input()'), core.indexOf('function TouchInput()')),
        method(fixes, 'Input._updateGamepadState', '\t'),
        ...['ConfigManager.applyData', 'ConfigManager.makeData', 'ConfigManager.setDefaultKeyboardKeyMap',
            'ConfigManager.setDefaultGamepadKeyMap', 'Bitmap.prototype.determineVendorRect',
            'Input.inputKeyCode'].map(name => method(base, name)),
        method(qte, 'Window_OmoriMapQTESmash.prototype.isSmashTriggered'),
        method(battle, 'Window_BattleLog.prototype.updateInputWait'),
        ...['onCommandOk', 'updateInputReplacement', 'makeOptionsList'].map(name =>
            method(options, 'Window_OmoMenuOptionsControls.prototype.' + name)),
        'Bitmap.prototype.drawKeyIcon = function(code, x, y, type) { return [code, type]; };',
        'Bitmap.prototype.drawAlginedKeyIcon = function(code, x, y, width, height, align, type) { return [code, type]; };',
        'Sprite_InputButton.prototype.setupInput = function(input,type = this._inputType) { this.type = type; };',
        'ConfigManager.setDefaultKeyboardKeyMap(); ConfigManager.setDefaultGamepadKeyMap();',
        bridge, 'OmoriGamepad.install(); Input.clear();'
    ].join('\n'), ctx);
    return Object.assign(ctx, {pads, events, documentEvents, extraButtons});
}

function physical(id = 'Sony 054c', index = 0) {
    return {id, index, connected: true, mapping: 'standard', axes: [0, 0],
        buttons: Array.from({length: 17}, () => ({pressed: false}))};
}

test('Android General options display and update only settings that affect the game', () => {
    const yaml = require('../../js/libs/js-yaml-master');
    for (const language of ['sc', 'en']) {
        const text = yaml.safeLoad(read('languages/' + language + '/System.yaml')).plugins.optionsMenu.general;
        const seed = {screenResolution: 1, fullScreen: false, gamepadTips: true, textSkip: false,
            battleLogSpeed: 1, alwaysDash: true};
        const context = vm.createContext({
            ConfigManager: {...seed}, LanguageManager: {getPluginText: () => text}, SceneManager: {}
        });
        vm.runInContext([
            'function Scene_OmoriTitleScreen() {}',
            'SceneManager._scene = new Scene_OmoriTitleScreen();',
            'SceneManager._scene.refreshCommandHints = function() { this.refreshed = true; };',
            'function Window_OmoMenuOptionsGeneral() {}',
            'var Window_Selectable = {prototype:{cursorRight() {},cursorLeft() {}}};',
            ...['makeOptionsList', 'cursorRight', 'cursorLeft', 'processOptionCommand'].map(name =>
                method(options, 'Window_OmoMenuOptionsGeneral.prototype.' + name))
        ].join('\n'), context);
        const menu = Object.assign(new context.Window_OmoMenuOptionsGeneral(), {
            selected: 0, index() { return this.selected; }, updateCursor() {}
        });
        menu.makeOptionsList();
        assert.deepEqual(Array.from(menu._optionsList, datum => datum.name),
            ['gamepadTips', 'textSkip', 'battleLogSpeed', 'alwaysDash']);
        for (let index = 0; index < menu._optionsList.length; index++) {
            menu.selected = index;
            menu.cursorRight();
        }
        assert.equal(context.SceneManager._scene.refreshed, true);
        assert.deepEqual(context.ConfigManager, {...seed, gamepadTips: false, textSkip: true,
            battleLogSpeed: 2, alwaysDash: false});
        menu.selected = 0;
        menu.cursorLeft();
        assert.equal(context.ConfigManager.gamepadTips, true);
    }
});

test('touch uses the stock bindings, reports raw indices and preserves taps between frames', () => {
    const {Input, OmoriGamepad: pad} = game();
    for (const [index, name] of Object.entries(Input.gamepadMapper)) {
        pad.setButtons(1, [Number(index)]);
        pad.setButtons(1, []);
        Input.update();
        const gameplayButton = Number(index) !== pad.visibilityButton();
        assert.equal(Input.isTriggered(name), gameplayButton, name);
        assert.equal(Input._gamepadStates[Input._lastGamepad][index], gameplayButton);
        Input.update();
        assert.equal(Input.isPressed(name), false);
    }
});

test('right stick click toggles once and is absent from game and remapping input', () => {
    const {pads, Input, OmoriGamepad: pad, OmoriControls: overlay} = game();
    const device = physical();
    pads.push(device);
    assert.equal(pad.visibilityButton(), 11);
    device.buttons[11].pressed = true;
    device.buttons[0].pressed = true;
    Input.update();
    assert.equal(overlay.visible, false);
    assert.equal(Input.isTriggered('ok'), true);
    assert.equal(Input.isPressed('ELEVEN11'), false);
    assert.equal(Input._gamepadStates[1][11], false);
    Input.clear(); // The settings window does this while capturing a binding.
    for (let i = 0; i < 45; i++) Input.update();
    assert.equal(overlay.visible, false);
    assert.equal(Input._gamepadStates[1][11], false);
    device.buttons[11].pressed = false;
    Input.update();
    device.buttons[11].pressed = true;
    Input.update();
    assert.equal(overlay.visible, true);
});

test('the shortcut leaves custom bindings intact and ignores a held button when resuming', () => {
    const {pads, events, Input, OmoriGamepad: pad, OmoriControls: overlay} = game();
    const device = physical();
    pads.push(device);
    Input.gamepadMapper[0] = 'ELEVEN11';
    Input.gamepadMapper[11] = 'ok';
    assert.equal(pad.visibilityButton(), 10);
    device.buttons[11].pressed = true;
    Input.update();
    assert.equal(Input.isTriggered('ok'), true);
    assert.equal(overlay.visible, true);
    events.blur();
    device.buttons[10].pressed = true;
    events.focus();
    Input.update();
    assert.equal(overlay.visible, true);
    device.buttons[10].pressed = false;
    Input.update();
    device.buttons[10].pressed = true;
    Input.update();
    assert.equal(overlay.visible, false);
    pads[0] = null;
    Input.update();
    pads[0] = physical();
    pads[0].buttons[10].pressed = true;
    Input.update();
    assert.equal(overlay.visible, true);
    assert.equal(Input.gamepadMapper[11], 'ok');
});

test('two controllers track independent presses and a fully bound profile keeps every game action', () => {
    const {pads, Input, OmoriGamepad: pad, OmoriControls: overlay} = game();
    pads.push(physical('pad 1', 0), physical('pad 2', 1));
    pads[0].buttons[11].pressed = true;
    Input.update();
    assert.equal(overlay.visible, false);
    pads[1].buttons[11].pressed = true;
    Input.update();
    assert.equal(overlay.visible, true);
    Input.update();
    assert.equal(overlay.visible, true);
    for (let i = 0; i < 17; i++) Input.gamepadMapper[i] = 'action' + i;
    assert.equal(pad.visibilityButton(), null);
    Input.update();
    assert.equal(Input.isPressed('action11'), true);
    assert.equal(overlay.visible, true);
});

test('Android callbacks preserve short A and R3 taps and use the native controller icon atlas', () => {
    const {pads, Input, Bitmap, OmoriGamepad: pad, OmoriControls: overlay} = game();
    const bitmap = new Bitmap();
    const send = mask => pad.updateNativePad(91, 'Wireless Controller (054c)', mask, 0, 0);
    pads.push(null, null, null, null); // This WebView exposes no pads, even after Android sees one.
    send(1 | (1 << 11));
    send(0);
    Input.update();
    const slot = Input._lastGamepad;
    assert.equal(Input.isTriggered('ok'), true);
    assert.equal(Input._gamepadStates[slot][0], true);
    assert.equal(Input._gamepadStates[slot][11], false);
    assert.equal(overlay.visible, false);
    assert.equal(bitmap.determineVendorRect(), 72);
    send(1 << 11);
    Input.update();
    assert.equal(overlay.visible, true); // release and repress between polls
    Input.update();
    assert.equal(overlay.visible, true);
    assert.equal(Input.isPressed('ok'), false);
    pad.removeNativePad(91);
    Input.update();
    assert.equal(Input._gamepadStates[slot], undefined);
    assert.equal(bitmap.determineVendorRect(), 144);
});

test('native slots survive independent hotplug and touch cleanup; focus loss releases native input', () => {
    const {pads, Input, Bitmap, OmoriGamepad: pad, events} = game();
    pad.updateNativePad(12, 'Xbox (045e)', 1 << 2, 0.8, 0);
    Input.update();
    const firstSlot = Input._lastGamepad;
    assert.equal(Input.isPressed('shift'), true);
    assert.equal(Input.dir4, 6);
    assert.equal(new Bitmap().determineVendorRect(), 144);
    pads.push(physical('Browser controller'));
    pads[0].buttons[2].pressed = true;
    pad.updateNativePad(28, 'Other pad', 1 << 3, 0, 0);
    pad.setButtons(5, [0]);
    Input.update();
    const secondSlot = pad.getGamepads().find(p => p?.id === 'Other pad').index;
    pad.clear();
    pad.removeNativePad(12);
    Input.update();
    assert.equal(pad.getGamepads()[secondSlot].id, 'Other pad');
    assert.equal(Input._gamepadStates[firstSlot], undefined);
    assert.equal(Input.isPressed('shift'), true); // independently held by browser
    assert.equal(Input.isPressed('tag'), true);
    assert.equal(Input.isPressed('ok'), false);
    assert.equal(Input.dir4, 0);
    pads[0] = null;
    events.blur();
    pad.updateNativePad(28, 'Other pad', 1, 1, 1); // late Android event after focus loss
    events.focus();
    Input.update();
    assert.equal(Input.isPressed('shift'), false);
    assert.equal(Input.isPressed('tag'), false);
    assert.equal(Input.isPressed('ok'), false);
    assert.equal(Input.dir4, 0);
    pad.updateNativePad(28, 'Other pad', 1 << 3, 0, 0);
    Input.update();
    assert.equal(Input.isTriggered('tag'), true);
    pad.clearNativePads();
    Input.update();
    assert.equal(Input.isPressed('tag'), false);
});

test('Android button taps can rebind gameplay in the raw gamepad settings window', () => {
    const {Input, Window_OmoMenuOptionsControls, OmoriGamepad: pad} = game();
    const menu = Object.assign(new Window_OmoMenuOptionsControls(), {
        index: () => 1, _optionsList: [null, {key: 0}], _keyPromptWindow: {open() {}, close() {}},
        makeOptionsList() {}, refresh() {}, select() {}, activate() {}
    });
    menu.onCommandOk();
    while (menu._gamePadInputDelay) menu.updateInputReplacement();
    pad.updateNativePad(81, 'KunPeng 20', 1 << 11, 0, 0);
    Input.update();
    menu.updateInputReplacement();
    assert.equal(menu._waitingForInput, true);
    pad.updateNativePad(81, 'KunPeng 20', 1 << 2, 0, 0);
    pad.updateNativePad(81, 'KunPeng 20', 0, 0, 0);
    Input.update();
    menu.updateInputReplacement();
    assert.equal(menu._waitingForInput, false);
    assert.equal(pad.action(2), 'ok');
    assert.equal(pad.action(0), 'shift');
});

test('one Android device reported by both WebView and Activity toggles the overlay only once', () => {
    const ctx = game();
    ctx.OmoriHost = {};
    const duplicate = physical('Wireless Controller');
    ctx.pads.push(duplicate);
    duplicate.buttons[11].pressed = true;
    ctx.Input.update();
    ctx.OmoriGamepad.updateNativePad(2, 'Wireless Controller (Vendor: 054c Product: 09cc)', 1 << 11, 0, 0);
    ctx.Input.update();
    assert.equal(ctx.OmoriControls.visible, false);
    assert.equal(ctx.OmoriGamepad.getGamepads().filter(Boolean).length, 2);
});

test('an incomplete desktop profile opens the stock controls window and keeps valid custom keys', () => {
    const ctx = game();
    const actions = ['up','down','left','right','ok','escape','shift','tag','tab','pageup','pagedown'];
    ctx.LanguageManager = {
        getPluginText: () => ({inputNames: Object.fromEntries(actions.map(a => [a,a]))}),
        getInputName: (_, key) => String(key)
    };
    const menu = new ctx.Window_OmoMenuOptionsControls();
    // A desktop-only extra button is the sole confirm and Page Up is missing.
    ctx.ConfigManager.applyData({gamepadInputMap: {1:'shift',2:'escape',30:'ok'},
        keyboardInputMap: {75:'ok',27:'escape',37:'left'}});
    assert.doesNotThrow(() => menu.makeOptionsList());
    for (const action of actions) {
        assert.ok(menu._optionsList.some(e => e.gamepad && e.map === action && e.key >= 0 && e.key <= 16), action);
    }
    assert.equal(ctx.Input.gamepadMapper[1], 'shift');
    assert.equal(ctx.Input.gamepadMapper[2], 'escape');
    assert.equal(ctx.Input.keyMapper[75], 'ok');
    assert.equal(ctx.Input.keyMapper[27], 'escape');
    const repaired = ctx.ConfigManager.makeData();
    ctx.ConfigManager.applyData(JSON.parse(JSON.stringify(repaired)));
    assert.equal(JSON.stringify(ctx.ConfigManager.makeData().gamepadInputMap), JSON.stringify(repaired.gamepadInputMap));
    ctx.ConfigManager.applyData({gamepadInputMap:null, keyboardInputMap:{}});
    assert.doesNotThrow(() => menu.makeOptionsList());
});

test('a remapped browser pad with numeric buttons and no axes operates the stock QTE and battle prompt', () => {
    const ctx = game();
    ctx.Input.gamepadMapper[0] = 'shift';
    ctx.Input.gamepadMapper[2] = 'ok';
    ctx.pads.push({buttons:[0, null, 1]});
    const qte = new ctx.Window_OmoriMapQTESmash();
    const log = new ctx.Window_BattleLog();
    log._waitingForInput = true;
    ctx.Input.update();
    assert.equal(qte.isSmashTriggered(), true);
    assert.equal(log.updateInputWait(), false);
    // Embedded browser policies can disable navigator.getGamepads even when it exists.
    ctx.navigator.getGamepads = () => { throw Error('Gamepad access denied'); };
    ctx.Input.update();
    ctx.OmoriGamepad.tap(2);
    ctx.Input.update();
    assert.equal(qte.isSmashTriggered(), true);
});

test('native stick flicks and fast consecutive hardware or screen taps reach the stock input triggers', () => {
    const {Input, OmoriGamepad: pad} = game();
    const send = (mask, x = 0) => pad.updateNativePad(1, 'Test', mask, x, 0);
    send(0, -1);
    send(0);
    Input.update();
    assert.equal(Input.dir4, 4);
    Input.update();
    assert.equal(Input.dir4, 0);
    send(1);
    Input.update();
    assert.equal(Input.isTriggered('ok'), true);
    send(0);
    send(1);
    Input.update();
    assert.equal(Input.isTriggered('ok'), true);
    Input.update();
    assert.equal(Input.isTriggered('ok'), false);
    send(0);
    pad.setButtons(71, [2]);
    Input.update();
    pad.setButtons(71, []);
    pad.setButtons(72, [2]);
    Input.update();
    assert.equal(Input.isTriggered('shift'), true);
});

test('a fast reversal lands on the last direction while genuine opposing holds and remapped actions survive', () => {
    for (const native of [true, false]) {
        const {Input, OmoriGamepad: pad} = game();
        const send = indices => {
            if (native) pad.updateNativePad(1, 'Pad', indices.reduce((mask, i) => mask | (1 << i), 0), 0, 0);
            else pad.setButtons(12, indices);
        };
        send([14]);
        send([15]);
        send([]);
        Input.update();
        assert.equal(Input.dir4, 6, 'left-to-right flick before one frame');
        Input.update();
        assert.equal(Input.dir4, 0);
        send([12, 13]);
        Input.update();
        assert.equal(Input.dir4, 0, 'both directions really held');
        send([12]);
        Input.update();
        assert.equal(Input.dir4, 8);
        send([]);
        Input.update();
        Input.gamepadMapper[14] = 'ok';
        send([14]);
        send([15]);
        Input.update();
        assert.equal(Input.isPressed('ok'), true, 'custom action on the former left key');
        assert.equal(Input.dir4, 6);
    }
});

test('rapid handoffs resolve the last direction across touch and multiple native controllers', () => {
    const {Input, OmoriGamepad: pad} = game();
    const native = (id, x) => pad.updateNativePad(id, 'Pad ' + id, 0, x, 0);
    pad.setButtons(1, [14]);
    pad.setButtons(1, []);
    native(7, 1);
    native(7, 0);
    Input.update();
    assert.equal(Input.dir4, 6);
    Input.update();
    native(7, 1);
    native(7, 0);
    pad.setButtons(1, [14]);
    pad.setButtons(1, []);
    Input.update();
    assert.equal(Input.dir4, 4);
    Input.update();
    native(7, -1);
    native(7, 0);
    pad.tap(15);
    Input.update();
    assert.equal(Input.dir4, 6, 'accessibility tap without a held pointer');
    Input.update();
    native(7, -1);
    native(8, 1);
    Input.update();
    assert.equal(Input.dir4, 0, 'two directions physically held');
    native(7, 0);
    Input.update();
    assert.equal(Input.dir4, 6);
});

test('one held physical confirm fires a reactivated menu command just once across Input.clear', () => {
    const {Input, OmoriGamepad: pad, pads} = game();
    let resets = 0;
    function frame() {
        Input.update();
        if (Input.isRepeated('ok')) {
            // Window_Selectable.processOk polls once more, then the Restore Defaults
            // command reactivates itself and calls Input.clear in the title scene.
            Input.update();
            resets++;
            Input.clear();
        }
    }
    pad.updateNativePad(7, 'Pad', 1, 0, 0);
    for (let i = 0; i < 45; i++) frame();
    assert.equal(resets, 1);
    pad.updateNativePad(7, 'Pad', 0, 0, 0);
    pad.updateNativePad(7, 'Pad', 1, 0, 0);
    frame();
    assert.equal(resets, 2);
    // A mapped stick direction must obey the same rule, including while an
    // independent controller sends its own presses and releases.
    Input.gamepadMapper[0] = 'right';
    Input.gamepadMapper[15] = 'ok';
    pad.updateNativePad(7, 'Pad', 0, 1, 0);
    for (let i = 0; i < 5; i++) frame();
    assert.equal(resets, 3);
    pad.updateNativePad(8, 'Second', 0, 1, 0);
    frame();
    assert.equal(resets, 4);
    const browserPad = physical('Browser fallback');
    pads.push(browserPad);
    browserPad.axes[0] = 1;
    for (let i = 0; i < 45; i++) frame();
    assert.equal(resets, 5);
    browserPad.axes[0] = 0;
    frame();
    browserPad.axes[0] = 1;
    frame();
    assert.equal(resets, 6);
});

test('remapping captures a short raw D-pad tap even while an opposite stick direction is held', () => {
    const {Input, Window_OmoMenuOptionsControls, OmoriGamepad: pad} = game();
    const menu = Object.assign(new Window_OmoMenuOptionsControls(), {
        index: () => 1, _optionsList: [null, {key: 2}], _keyPromptWindow: {open() {}, close() {}},
        makeOptionsList() {}, refresh() {}, select() {}, activate() {}
    });
    const send = buttons => pad.updateNativePad(4, 'Pad', buttons, 1, 0);
    send(0);
    Input.update();
    send(1);
    Input.update();
    assert.equal(Input.isTriggered('ok'), true);
    menu.onCommandOk();
    send(0);
    Input.update();
    menu.updateInputReplacement();
    send(1 << 14);
    send(0);
    Input.update();
    menu.updateInputReplacement();
    assert.equal(menu._waitingForInput, false);
    assert.equal(pad.action(14), 'shift');
});

test('the remapped physical or touch confirm retries a stopped resource load without confirming the next scene', () => {
    for (const native of [true, false]) {
        const {Input, ResourceHandler, OmoriGamepad: pad} = game();
        Input.gamepadMapper[0] = 'shift';
        Input.gamepadMapper[2] = 'ok';
        let retries = 0;
        ResourceHandler.exists = () => retries === 0;
        ResourceHandler.retry = () => retries++;
        const send = down => native ? pad.updateNativePad(7, 'Pad', down ? 4 : 0, 0, 0)
            : pad.setButtons(1, down ? [2] : []);
        send(true);
        assert.equal(retries, 1); // No Input.update while SceneManager is stopped.
        Input.update();
        assert.equal(Input.isPressed('ok'), false);
        send(false);
        send(true);
        Input.update();
        assert.equal(Input.isTriggered('ok'), true);
    }
});

test('a Retry dialog discards queued gameplay presses and its confirm does not pass through', () => {
    for (const source of ['native', 'touch', 'Android Back']) {
        const {Graphics, Input, ResourceHandler, OmoriGamepad: pad, events} = game();
        let waiting = false;
        ResourceHandler.exists = () => waiting;
        ResourceHandler.retry = () => { waiting = false; };
        const send = indices => source === 'native'
            ? pad.updateNativePad(7, 'Pad', indices.reduce((mask, i) => mask | (1 << i), 0), 0, 0)
            : pad.setButtons(1, indices);

        send([4]);
        send([]); // A tap entered the queue just before the resource error stopped polling.
        Graphics.printLoadingError('data/Map132.json');
        waiting = true;
        if (source === 'Android Back') events['omori-back']();
        else {
            send([1]);
            send([]);
        }
        send([15]); // Keep Right held while using a second button to retry.
        send([15, 0]);
        assert.equal(waiting, false);
        Input.update();
        for (const action of ['pageup', 'cancel', 'ok']) {
            assert.equal(Input.isPressed(action), false, source + ' leaked ' + action);
        }
        assert.equal(Input.dir4, 0, source + ' leaked Right');
        send([]);
        Input.update();
        send([15]);
        Input.update();
        assert.equal(Input.dir4, 6, source + ' did not accept a fresh press');
    }
});

test('resource Retry consumes held and repeated keyboard keys without typing or playing them back', () => {
    const ctx = game();
    vm.runInContext(nameInput.slice(nameInput.indexOf('function KeyboardInput()'),
        nameInput.indexOf('_TDS_.NameInput.SceneManager_initInput')) + '\nKeyboardInput.clear();', ctx);
    const {Graphics, Input, KeyboardInput, ResourceHandler, documentEvents} = ctx;
    let waiting = false;
    ResourceHandler.exists = () => waiting;
    ResourceHandler.retry = () => { waiting = false; };
    function key(keyCode, phase = 'down', repeat = false, target) {
        const event = {keyCode, repeat, target, getModifierState: () => false,
            preventDefault() { this.defaultPrevented = true; },
            stopImmediatePropagation() { this.stopped = true; }};
        documentEvents['key' + phase]?.(event);
        if (!event.stopped) {
            const handler = phase === 'down' ? '_onKeyDown' : '_onKeyUp';
            Input[handler](event);
            KeyboardInput[handler](event);
        }
        return event;
    }

    key(39); // A key held before Retry opens.
    key(90); // Default keyboard confirm.
    Graphics.printLoadingError('data/Map132.json');
    waiting = true;
    key(88); // Cancel during Retry.
    key(65); // A gameplay action and a raw name-entry character.
    const tab = key(9);
    assert.equal(tab.defaultPrevented, undefined, 'Tab can still focus the Retry button');
    key(9, 'up');
    assert.equal(key(13, 'down', false, {matches: () => false}).defaultPrevented, true,
        'Enter cannot activate a layout button behind Retry');
    key(13, 'up');
    assert.equal(key(32, 'down', false, {matches: () => true}).defaultPrevented, undefined,
        'Space can activate the focused Retry button');
    assert.equal(key(32, 'up').defaultPrevented, undefined, 'native Space activation completes on keyup');
    key(90, 'down', true);
    assert.equal(waiting, true, 'a held confirm must not dismiss Retry');
    key(90, 'up');
    assert.ok(key(90).defaultPrevented, 'consume the mapped keyboard confirm');
    assert.equal(waiting, false);

    for (const held of [39, 88, 65, 90]) key(held, 'down', true);
    Input.update();
    KeyboardInput.update();
    assert.equal(Input.dir4, 0);
    for (const action of ['cancel', 'tag', 'ok']) assert.equal(Input.isPressed(action), false, action);
    for (const character of ['A', 'X', 'Z']) assert.equal(KeyboardInput.isTriggered(character), false, character);

    Input.keyMapper[13] = 'ok';
    key(13);
    Input.update();
    assert.equal(Input.isTriggered('ok'), true);
    key(90, 'up');
    Input.update();
    assert.equal(Input.isPressed('ok'), true, 'Retry keyup cannot release a different current confirm');
    key(13, 'up');
    for (const held of [39, 88, 65]) key(held, 'up');
    Input.update();
    key(90);
    Input.update();
    KeyboardInput.update();
    assert.equal(Input.isTriggered('ok'), true, 'next fresh confirm reaches gameplay');
    assert.equal(KeyboardInput.isTriggered('Z'), true, 'next fresh key reaches normal typing');
});

test('holding the button that opened remapping cannot bind it, and Android Back leaves either column', () => {
    const {Input, Window_OmoMenuOptionsControls, OmoriGamepad: pad, events} = game();
    let column = 1;
    const menu = Object.assign(new Window_OmoMenuOptionsControls(), {
        index: () => column, _optionsList: [{key: 90}, {key: 2}], _keyPromptWindow: {open() {}, close() {}},
        makeOptionsList() {}, refresh() {}, select() {}, activate() {}
    });
    pad.updateNativePad(4, 'Pad', 1, 0, 0);
    Input.update();
    menu.onCommandOk();
    for (let frame = 0; frame < 45; frame++) { Input.update(); menu.updateInputReplacement(); }
    assert.equal(menu._waitingForInput, true);
    pad.updateNativePad(4, 'Pad', 0, 0, 0);
    Input.update();
    menu.updateInputReplacement();
    pad.updateNativePad(4, 'Pad', 2, 0, 0);
    Input.update();
    menu.updateInputReplacement();
    assert.equal(menu._waitingForInput, false);
    assert.equal(pad.action(1), 'shift');
    pad.updateNativePad(4, 'Pad', 0, 0, 0);
    Input.update();
    column = 0;
    menu.onCommandOk();
    assert.equal(menu._waitingForInput, true);
    events['omori-back']();
    assert.equal(menu._waitingForInput, false);
});

test('a new press on the opening button can rebind it after a fast release or a controller reconnect', () => {
    for (const reconnect of [false, true]) {
        const {Input, Window_OmoMenuOptionsControls, OmoriGamepad: pad} = game();
        const menu = Object.assign(new Window_OmoMenuOptionsControls(), {
            index: () => 1, _optionsList: [null, {key: 2}], _keyPromptWindow: {open() {}, close() {}},
            makeOptionsList() {}, refresh() {}, select() {}, activate() {}
        });
        pad.updateNativePad(1, 'Gamepad', 1, 0, 0);
        Input.update();
        menu.onCommandOk();
        Input.update();
        menu.updateInputReplacement();
        assert.equal(menu._waitingForInput, true);
        if (reconnect) {
            pad.removeNativePad(1);
            Input.update();
            menu.updateInputReplacement();
        } else {
            pad.updateNativePad(1, 'Gamepad', 0, 0, 0);
        }
        pad.updateNativePad(reconnect ? 2 : 1, 'Gamepad', 1, 0, 0);
        Input.update();
        menu.updateInputReplacement();
        assert.equal(menu._waitingForInput, false, reconnect ? 'reconnected' : 'fast release');
        assert.equal(pad.action(0), 'shift');
    }
});

test('slight movement of the same finger that opened remapping is not a new touch press', () => {
    const {Input, Window_OmoMenuOptionsControls, OmoriGamepad: pad} = game();
    const menu = Object.assign(new Window_OmoMenuOptionsControls(), {
        index: () => 1, _optionsList: [null, {key: 2}], _keyPromptWindow: {open() {}, close() {}},
        makeOptionsList() {}, refresh() {}, select() {}, activate() {}
    });
    pad.setButtons(42, [0]);
    Input.update();
    menu.onCommandOk(); // Stock clears Input here even while the finger is still down.
    pad.setButtons(42, [0]);
    Input.update();
    menu.updateInputReplacement();
    assert.equal(menu._waitingForInput, true);
    pad.setButtons(42, []);
    pad.setButtons(43, [0]);
    Input.update();
    menu.updateInputReplacement();
    assert.equal(menu._waitingForInput, false);
    assert.equal(pad.action(0), 'shift');
});

test('overlapping fingers and held directions retain stock diagonals and repeat', () => {
    const {Input, OmoriGamepad: pad} = game();
    pad.setButtons(1, [12, 15]);
    pad.setButtons(2, [15]);
    Input.update();
    assert.equal(Input.dir8, 9);
    pad.setButtons(1, [13]);
    Input.update();
    assert.equal(Input.dir8, 3);
    pad.setButtons(1, []);
    Input.update();
    assert.equal(Input.dir4, 6);
    pad.tap(0);
    pad.setButtons(3, [0]);
    Input.update();
    for (let i = 0; i < Input.keyRepeatWait; i++) Input.update();
    assert.equal(Input.isLongPressed('ok'), true);
    assert.equal(Input.isRepeated('ok'), true);
    pad.clear();
    Input.update();
    assert.equal(Input.dir8, 0);
    assert.equal(Input.isPressed('ok'), false);
});

test('a release on one device cannot release an action held on another', () => {
    const {pads, Input, OmoriGamepad: pad} = game();
    const device = physical();
    const keyboard = {keyCode: 90};
    Input._onKeyDown(keyboard);
    pad.setButtons(1, [0]);
    Input.update();
    pads.push(device);
    device.buttons[0].pressed = true;
    Input.update();
    assert.equal(Input._gamepadStates[0][0], true);
    assert.equal(Input._gamepadStates[1][0], true);
    pad.setButtons(1, []);
    Input.update();
    pads[0] = null;
    Input.update();
    assert.equal(Input.isPressed('ok'), true);
    Input._onKeyUp(keyboard);
    assert.equal(Input.isPressed('ok'), false);
    pad.setButtons(1, [0]);
    Input.update();
    Input._onKeyDown(keyboard);
    Input._onKeyUp(keyboard);
    assert.equal(Input.isPressed('ok'), true);
    Input.clear();
    Input.update();
    assert.equal(Input.isPressed('ok'), false);
});

test('touch defaults to Xbox hints and the last active physical pad selects its native atlas', () => {
    const {pads, Bitmap, Input, OmoriGamepad: pad, SceneManager} = game();
    const bitmap = new Bitmap();
    const hints = [];
    SceneManager._scene = {_commandHints: {}, refreshCommandHints: () => hints.push(bitmap.determineVendorRect())};
    assert.equal(bitmap.determineVendorRect(), 144);
    pads.push(null, physical('PlayStation', 1));
    Input.update();
    assert.equal(bitmap.determineVendorRect(), 144);
    pads[1].axes[0] = 0.75;
    Input.update();
    assert.equal(Input.dir4, 6);
    assert.equal(bitmap.determineVendorRect(), 72);
    pad.tap(2);
    Input.update();
    assert.equal(bitmap.determineVendorRect(), 144);
    pads[1].buttons[0].pressed = true;
    Input.update();
    pads[1] = null;
    Input.update();
    assert.equal(Input.isPressed('ok'), false);
    assert.equal(Input.dir4, 0);
    assert.deepEqual(hints, [144, 72, 144, 72, 144]);
});

test('upgrading changes the historical default once and saves the chosen hint style', () => {
    const {ConfigManager: config, Input, Sprite_InputButton} = game();
    assert.equal(config.gamepadTips, true);
    config.applyData({gamepadTips: false});
    assert.equal(config.gamepadTips, true);
    assert.equal(Input.inputKeyCode('ok'), '0');
    const prompt = new Sprite_InputButton();
    prompt._inputType = 'keyboardBlack24';
    prompt.setupInput('ok');
    assert.equal(prompt.type, 'gamepadBlack24');
    prompt.setupInput('ok', 'custom');
    assert.equal(prompt.type, 'custom');
    config.gamepadTips = false;
    config.applyData(JSON.parse(JSON.stringify(config.makeData())));
    assert.equal(config.gamepadTips, false);
    assert.equal(Input.inputKeyCode('ok'), '90');
    prompt.setupInput('ok');
    assert.equal(prompt.type, 'keyboardBlack24');
    config.applyData(config); // Stock restoreDefaultConfig applies the manager itself.
    assert.equal(config.gamepadTips, true);
});

test('the native options menu can rebind a short B tap, cancel capture, and reset bindings', () => {
    const {Input, ConfigManager, Window_OmoMenuOptionsControls, OmoriGamepad: pad, events, extraButtons} = game();
    const menu = Object.assign(new Window_OmoMenuOptionsControls(), {
        index: () => 1, _optionsList: [null, {key: 0}], _keyPromptWindow: {open() {}, close() {}},
        makeOptionsList() {}, refresh() {}, select() {}, activate() {}
    });
    assert.equal(menu.hasGamePad(), true);
    menu.onCommandOk();
    assert.equal(menu._waitingForInput, true);
    while (menu._gamePadInputDelay) menu.updateInputReplacement();
    pad.tap(1);
    Input.update();
    menu.updateInputReplacement();
    assert.equal(menu._waitingForInput, false);
    assert.equal(pad.action(0), 'escape');
    assert.equal(pad.action(1), 'ok');
    events['omori-back']();
    Input.update();
    assert.equal(Input.isTriggered('cancel'), true);
    assert.equal(Input._gamepadStates[Input._lastGamepad][0], true);
    menu.onCommandOk();
    events['omori-back']();
    assert.equal(menu._waitingForInput, false);
    assert.deepEqual(extraButtons, [true, false, true, false]);
    ConfigManager.setDefaultGamepadKeyMap();
    assert.equal(pad.action(0), 'ok');
});

test('Android C and Z have independent assignable slots that survive saving and reopening', () => {
    const {Input, ConfigManager, LanguageManager, Bitmap, Window_OmoMenuOptionsControls, OmoriGamepad: pad} = game();
    ConfigManager.applyData({gamepadInputMap: {0: 'ok', 1: 'escape', 2: 'shift'}});
    assert.equal(pad.visibilityButton(), 11);
    assert.equal(LanguageManager.getInputName('gamepad', 17), 'C');
    assert.equal(LanguageManager.getInputName('gamepad', 18), 'Z');
    assert.equal(LanguageManager.getInputName('keyboard', 17), 'keyboard17');
    assert.deepEqual(Array.from(new Bitmap().drawKeyIcon(17, 0, 0, 'gamepadBlack24')), [67, 'keyboardBlack24']);
    assert.deepEqual(Array.from(new Bitmap().drawAlginedKeyIcon(18, 0, 0, 24, 24, 'center', 'gamepadBlack24')),
        [90, 'keyboardBlack24']);
    const menu = Object.assign(new Window_OmoMenuOptionsControls(), {
        index: () => 1, _optionsList: [null, {key: 0}], _keyPromptWindow: {open() {}, close() {}},
        makeOptionsList() {}, refresh() {}, select() {}, activate() {}
    });
    const send = mask => pad.updateNativePad(91, 'Six-button controller', mask, 0, 0);
    menu.onCommandOk();
    send(1 << 17);
    send(0);
    Input.update();
    menu.updateInputReplacement();
    assert.equal(pad.action(17), 'ok');
    menu._optionsList[1] = {key: 2};
    menu.onCommandOk();
    send(1 << 18);
    send(0);
    Input.update();
    menu.updateInputReplacement();
    assert.equal(pad.action(18), 'shift');
    const saved = JSON.parse(JSON.stringify(ConfigManager.makeData()));
    ConfigManager.setDefaultGamepadKeyMap();
    ConfigManager.applyData(saved);
    assert.equal(pad.action(17), 'ok');
    assert.equal(pad.action(18), 'shift');
    assert.equal(pad.visibilityButton(), 11);
    send((1 << 17) | (1 << 18));
    Input.update();
    assert.equal(Input.isPressed('ok'), true);
    assert.equal(Input.isPressed('shift'), true);
    send(1 << 18);
    Input.update();
    assert.equal(Input.isPressed('ok'), false);
    assert.equal(Input.isPressed('shift'), true);
    ConfigManager.setDefaultGamepadKeyMap();
    assert.equal(pad.action(17), 'SEVENTEEN17');
    assert.equal(pad.action(18), 'EIGHTEEN18');
});
