'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const yaml = require('../../js/libs/js-yaml-master');
const {adaptGameLanguage} = require('../port/language-data.cjs');

const project = path.resolve(__dirname, '../..');
const read = name => fs.readFileSync(path.join(project, name), 'utf8');
const table = (language, file) => yaml.safeLoad(read('languages/' + language + '/' + file + '.yaml'));
const engine = 'js/rpg_objects.js';
const processor = 'js/plugins/Text_Language_Processor.js';

function eventRuntime(language) {
    class Interpreter {}
    class Message {}
    class ChoiceWindow {}
    const message = new Message();
    const tables = {};
    const context = vm.createContext({
        Game_Interpreter: Interpreter, Game_Message: Message, Window_ChoiceList: ChoiceWindow,
        $gameMessage: message, Imported: {}, _TDS_: {TextLanguageProcessor: {Game_Interpreter_pluginCommand() {}}},
        LanguageManager: {getMessageData(code) {
            const [file, key] = code.split('.');
            tables[file] ??= table(language, file);
            return tables[file][key];
        }}
    });
    vm.runInContext('Array.prototype.clone = function() { return this.slice(); };', context);
    function install(file, owner, methods) {
        const source = adaptGameLanguage(file, read(file));
        for (const method of methods.split(' ')) {
            const start = source.indexOf(owner + '.prototype.' + method + ' = function');
            const end = source.indexOf('\n};', start);
            assert.ok(start >= 0 && end > start, method);
            vm.runInContext(source.slice(start, end + 3), context);
        }
    }
    install(engine, 'Game_Interpreter', 'executeCommand currentCommand nextEventCode command356 setWaitMode');
    install(engine, 'Game_Message', 'clear add setFaceImage setBackground setPositionType setChoices setChoiceBackground setChoicePositionType setChoiceCallback choiceCancelType hasText isChoice isNumberInput isItemChoice isBusy');
    install(processor, 'Game_Interpreter', 'pluginCommand commandShowLanguageMessage addLanguageChoice commandShowLanguageChoices setupLanguageChoices');
    install(processor, 'Game_Message', 'showLanguageMessage makeFaceBackgroundColor setLanguageLabels');
    install('js/rpg_windows.js', 'Window_ChoiceList', 'isCancelEnabled');
    message.clear();
    return {message, interpreter: new Interpreter(), window: new ChoiceWindow()};
}

test('a White Space parallel event waits for the shared message window and emits its line once', () => {
    const page = require('../../data/Map087.json').events[8].pages[2];
    assert.equal(page.trigger, 4);
    const index = page.list.findIndex(command => command.parameters[0] === 'ShowMessage 01_map_whitespace.message_19');
    assert.ok(index > 0);
    for (const language of ['sc', 'en']) {
        const {message, interpreter} = eventRuntime(language);
        interpreter._list = page.list;
        interpreter._index = index;
        message.add('Busy');
        assert.equal(interpreter.executeCommand(), false);
        assert.equal(interpreter._index, index);
        assert.deepEqual([...message._texts], ['Busy']);
        message.clear();
        assert.equal(interpreter.executeCommand(), true);
        assert.equal(interpreter._index, index + 1);
        assert.equal(interpreter._waitMode, 'message');
        assert.deepEqual([...message._texts], [language === 'en' ? 'Something fell nearby.' : '附近有东西掉下来了。']);
    }
});

test('the statue password blocks cancel while the standalone Black Space choice keeps its cancel branch', () => {
    const statue = require('../../data/Map006.json').events[42].pages[0].list;
    const home = require('../../data/Map503.json').events[2].pages[1].list;
    for (const language of ['sc', 'en']) {
        const {message, interpreter, window} = eventRuntime(language);
        interpreter._list = statue;
        const firstAnswer = statue.findIndex(command => command.parameters[0] === 'AddChoice XX_MELON.message_27 Label1A');
        interpreter._index = firstAnswer;
        interpreter.executeCommand();
        const prompt = statue.findIndex(command => command.parameters[0] === 'ShowMessage XX_MELON.message_26');
        interpreter._index = prompt;
        interpreter.executeCommand();
        assert.equal(interpreter._index, prompt + 2);
        assert.equal(message.choiceCancelType(), -1);
        assert.equal(window.isCancelEnabled(), false);
        assert.equal(message._choices[0], language === 'en' ? 'MAGICAL' : '神奇');

        interpreter._list = home;
        for (const [index, command] of home.entries()) {
            if (command.code === 356 && command.parameters[0].startsWith('AddChoice ')) {
                interpreter._index = index;
                assert.equal(interpreter.executeCommand(), true);
            }
        }
        const choice = home.findIndex(command => command.parameters[0] === 'ShowChoices 1');
        interpreter._index = choice;
        assert.equal(interpreter.executeCommand(), false);
        assert.equal(interpreter._index, choice);
        message.clear();
        assert.equal(interpreter.executeCommand(), true);
        assert.equal(message.choiceCancelType(), 1);
        assert.equal(window.isCancelEnabled(), true);
        assert.deepEqual([...message._choiceLabels], ['Label1', 'Label2']);
    }
});

test('the north train door shows the same localized moving-train message as the other exits', () => {
    const file = 'data/Map328.json';
    const map = JSON.parse(adaptGameLanguage(file, read(file)));
    const door = map.events[40].pages[0];
    assert.equal(door.trigger, 1);
    assert.deepEqual(door.list[0].parameters, [6, -1, 8]);
    const line = door.list.find(command => command.code === 356);
    for (const id of [20, 21]) {
        assert.ok(map.events[id].pages.some(page => page.list.some(command => command.parameters[0] === line.parameters[0])));
    }
    for (const language of ['en', 'sc']) {
        const {message, interpreter} = eventRuntime(language);
        interpreter._list = [line];
        interpreter._index = 0;
        interpreter.executeCommand();
        assert.deepEqual([...message._texts], [language === 'en' ? 'The train is moving.' : '火车正在行驶。']);
    }
});

test('the on-screen name entry recognizes the case used by each authored achievement keyword', () => {
    const file = 'js/plugins/Omori Name Input.js';
    const source = adaptGameLanguage(file, read(file));
    const start = source.indexOf('  confirmEntry() {');
    const end = source.indexOf('\n  }', start);
    assert.ok(start >= 0 && end > start);
    const english = path.join('android/locales-src/en/languages/en', 'XX_BLUE.yaml');
    const en = fs.existsSync(path.join(project, english)) ? yaml.safeLoad(read(english)).OMOCAT.text : 'OMOCAT';
    for (const keyword of [table('sc', 'XX_BLUE').OMOCAT.text, en]) {
        let achievement;
        const context = {LanguageManager: {getMessageData: () => ({text: keyword})},
            $gameSystem: {_badWords: ['unused'], unlockAchievement(key) { achievement = key; }},
            _TDS_: {NameInput: {params: {nameVariableID: 0}}},
            Window_OmoriInputLetters: {hiraganaToKatakana: name => name}};
        const keyboard = vm.runInNewContext('({' + source.slice(start, end + 4) + '})', context);
        keyboard._nameWindow = {name: () => 'OmOcAt', close() {}};
        keyboard.dispose = () => {};
        keyboard.confirmEntry();
        assert.equal(achievement, 'YOU_THINK_YOU_RE_CLEVER_HUH');
    }
});
