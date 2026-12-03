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
const base = read('js/plugins/Omori BASE.js');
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
        OmoriControls: {refreshMapping() {}, setRemapping: state => extraButtons.push(state)},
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
        assert.equal(Input.isTriggered(name), true, name);
        assert.equal(Input._gamepadStates[Input._lastGamepad][index], true);
        Input.update();
        assert.equal(Input.isPressed(name), false);
    }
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
    pads.push(device); // A new browser slot displaces the virtual controller.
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
