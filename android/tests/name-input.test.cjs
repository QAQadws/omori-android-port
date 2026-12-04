'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const {transform} = require('../port/transform.cjs');
const yaml = require('../../js/libs/js-yaml-master');

test('the authored name event uses the configured character limit when it does not pass one', () => {
    const file = 'js/plugins/Omori Name Input.js';
    const source = transform(file, fs.readFileSync(path.resolve(__dirname, '../..', file), 'utf8'));
    const start = source.indexOf('Game_Interpreter.prototype.showNameInputWindows = function');
    const end = source.indexOf('\n};', start);
    assert.ok(start >= 0 && end > start);
    const {Omori_Name_Input: labels} = yaml.safeLoad(fs.readFileSync(
        path.resolve(__dirname, '../../languages/sc/XX_BLUE.yaml'), 'utf8'));
    let shown;
    const context = vm.createContext({
        Game_Interpreter: class { setWaitMode() {} },
        LanguageManager: {getMessageData: () => labels},
        SceneManager: {_scene: {showNameInputWindows: (name, max) => { shown = [name, max]; }}}
    });
    vm.runInContext(source.slice(start, end + 3), context);
    const event = require('../../data/Map078.json').events[20].pages[1].list;
    const first = event.findIndex(command => command.parameters[0] === '// Show name input');
    const last = event.findIndex(command => command.parameters[0] === 'this.showNameInputWindows(name, max, wait);');
    assert.ok(first >= 0 && last > first);
    vm.runInContext('(function () {\n' + event.slice(first, last + 1).map(command => command.parameters[0]).join('\n') +
        '\n}).call(new Game_Interpreter());', context);
    assert.deepEqual(shown, ['SUNNY', 6]);
    new context.Game_Interpreter().showNameInputWindows('QA', 4);
    assert.deepEqual(shown, ['QA', 4]);
});

test('both virtual keyboards accept Android IME names and keep the game confirmation step', () => {
    const file = 'js/plugins/Omori Name Input.js';
    const source = transform(file, fs.readFileSync(path.resolve(__dirname, '../..', file), 'utf8'));
    const start = source.indexOf('class VirtualKeyboard extends');
    const end = source.indexOf('Window_Candidate =', start);
    assert.ok(start >= 0 && end > start);

    let input = 'SUNNY';
    let confirmed;
    let now = 600;
    const requests = [];
    const audio = [];
    const context = vm.createContext({
        OmoriHost: {gameLanguage: () => 'sc', requestNameInput(id, value, limit) {
            requests.push({id, value, limit});
            return true;
        }},
        document: {hidden: false},
        performance: {now: () => now},
        SceneManager: {_scene: {}},
        OmoriGamepad: {resetWindowInput() {}},
        OmoriAndroidMedia: {setWindowActive(active) { audio.push(active); }},
        Window_Selectable: class { refresh() {} },
        LanguageManager: {_language: 'sc', getMessageData: () => ({text: 'omocat'})},
        SoundManager: {playOk() {}},
        Window_OmoriInputLetters: {hiraganaToKatakana: text => text},
        $gameSystem: {_badWords: ['blocked']},
        $gameVariables: {setValue(id, value) { confirmed = [id, value]; }},
        _TDS_: {NameInput: {params: {nameVariableID: 18}}}
    });
    context.window = context;
    vm.runInContext(fs.readFileSync(path.resolve(__dirname, '../port/runtime.js'), 'utf8'), context);
    const bridge = context.OmoriAndroid;
    vm.runInContext(source.slice(start, end) + '\nthis.keyboard = new VirtualKeyboard();', context);
    const keyboard = context.keyboard;
    keyboard._nameWindow = {
        _maxCharacters: 7,
        name: () => input,
        clearName: value => { input = value; },
        close() {}
    };
    keyboard.dispose = () => {};
    keyboard.index = () => keyboard._currentLayout.flat().indexOf(keyboard.selected);

    for (const [locale, command, name] of [['sc', '{systemKeyboardSc}', '小太阳'], ['en', '{systemKeyboard}', 'Zoë']]) {
        context.LanguageManager._language = locale;
        keyboard._isCaps = false;
        keyboard._layoutType = 'default';
        keyboard.determineLayoutData();
        keyboard.selected = '{lock}';
        keyboard.processOk();
        assert.ok(keyboard._currentLayout.flat().includes('A'));
        assert.ok(keyboard._currentLayout.flat().includes(command));

        keyboard.selected = command;
        const initial = input;
        const playtime = bridge.playtimeNow();
        keyboard.processOk();
        const canceled = requests.shift();
        assert.deepEqual([canceled.value, canceled.limit], [initial, 7]);
        assert.equal(audio.at(-1), false);
        now += 4000;
        assert.equal(bridge.playtimeNow(), playtime);
        bridge.finishPlayerName(canceled.id - 1, 'stale response');
        assert.equal(input, initial);
        assert.equal(audio.at(-1), false);
        bridge.finishPlayerName(canceled.id, null);
        assert.equal(input, initial);
        assert.equal(audio.at(-1), true);
        keyboard.processOk();
        const accepted = requests.shift();
        assert.deepEqual([accepted.value, accepted.limit], [initial, 7]);
        bridge.finishPlayerName(accepted.id, name);
        assert.equal(input, name);
        assert.equal(confirmed, undefined);
        keyboard.selected = '{confirm}';
        keyboard.processOk();
        assert.deepEqual(confirmed, [18, name]);
        confirmed = undefined;
    }

    assert.ok(bridge.editPlayerName(keyboard._nameWindow));
    const abandoned = requests.shift();
    context.SceneManager._scene = {};
    bridge.finishPlayerName(abandoned.id, 'different scene');
    assert.equal(input, 'Zoë');
});
