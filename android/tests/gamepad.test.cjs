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
const optionsFile = 'js/plugins/Omori Main Menu - Scene Options.js';
const options = transform(optionsFile, read(optionsFile));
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
    const extraButtons = [];
    const ctx = vm.createContext({
        SceneManager: {}, ConfigManager: {}, KeyboardInput: {clear() {}},
        TouchInput: {isPressed: () => false, isTriggered: () => false},
        ResourceHandler: {exists: () => false}, navigator: {getGamepads: () => pads},
        OmoriControls: {refreshMapping() {}, setRemapping: state => extraButtons.push(state),
            visible: true, toggleVisibility() { this.visible = !this.visible; }},
        addEventListener: (name, callback) => { events[name] = callback; }
    });
    vm.runInContext([
        'var window = this; function Bitmap() {} function Sprite_InputButton() {}',
        'function Window_OmoMenuOptionsControls() {}',
        'Array.prototype.contains = Array.prototype.includes; String.prototype.contains = String.prototype.includes;',
        'var _TDS_ = {OmoriBASE:{ConfigManager_applyData() {}, ConfigManager_makeData() { return {}; }}};',
        'var Yanfly = {Param:{}, updateResolution() {}, moveToCenter() {}}; var $gameSwitches = null;',
        core.slice(core.indexOf('function Input()'), core.indexOf('function TouchInput()')),
        method(fixes, 'Input._updateGamepadState', '\t'),
        ...['ConfigManager.applyData', 'ConfigManager.makeData', 'ConfigManager.setDefaultKeyboardKeyMap',
            'ConfigManager.setDefaultGamepadKeyMap', 'Bitmap.prototype.determineVendorRect',
            'Input.inputKeyCode'].map(name => method(base, name)),
        ...['onCommandOk', 'updateInputReplacement'].map(name =>
            method(options, 'Window_OmoMenuOptionsControls.prototype.' + name)),
        'Sprite_InputButton.prototype.setupInput = function(input,type = this._inputType) { this.type = type; };',
        'ConfigManager.setDefaultKeyboardKeyMap(); ConfigManager.setDefaultGamepadKeyMap();',
        bridge, 'OmoriGamepad.install(); Input.clear();'
    ].join('\n'), ctx);
    return Object.assign(ctx, {pads, events, extraButtons});
}

function physical(id = 'Sony 054c', index = 0) {
    return {id, index, connected: true, mapping: 'standard', axes: [0, 0],
        buttons: Array.from({length: 17}, () => ({pressed: false}))};
}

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
