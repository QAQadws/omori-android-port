'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '../..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');

function setup(language) {
    const choices = [];
    const context = vm.createContext({
        Window: function () {},
        Scene_OmoriTitleScreen: function () {},
        OmoriLocale: {current: () => language, switchTo: code => { choices.push(code); return true; }},
        SoundManager: {playBuzzer() {}}
    });
    context.window = context;
    // Exercise MV's command lists, selection by symbol/ext and handler dispatch without drawing.
    vm.runInContext(read('js/rpg_windows.js'), context);
    const title = new context.Scene_OmoriTitleScreen();
    const makeMenu = () => Object.assign(Object.create(context.Window_Command.prototype), {
        _handlers: {}, _index: 0,
        refresh() { this.clearCommandList(); this.makeCommandList(); },
        makeCommandList() { this.addCommand('Exit', 'exit'); },
        getCommandHelpText() { return 'Original help'; },
        select(i) { this._index = i; },
        activate() { this.active = true; },
        _helpWindow: {setText(text) { this.text = text; }}
    });
    context.Scene_OmoriTitleScreen.prototype.createSystemOptionsWindow = function () {
        this._systemOptionsWindow = makeMenu();
        this._systemOptionsWindow.refresh();
    };
    title.onOptionWindowCancel = () => { title.cancelled = true; };
    vm.runInContext(read('android/port/language-menu.js'), context);
    context.OmoriLanguageMenu.install();
    title.createSystemOptionsWindow();
    return {menu: title._systemOptionsWindow, title, makeMenu, choices, context};
}

test('title system options confirm and cancel language selection using MV command handlers', () => {
    for (const [current, next] of [['en', 'sc'], ['sc', 'en']]) {
        const {menu, title, makeMenu, choices} = setup(current);
        const inGameMenu = makeMenu();
        inGameMenu.refresh();
        assert.equal(inGameMenu.findSymbol('language'), -1);
        assert.equal(menu.findSymbol('language'), 0);
        assert.equal(menu.getCommandHelpText('exit'), 'Original help');

        menu.callOkHandler();
        assert.deepEqual(Array.from(menu._list, entry => entry.name), ['简体中文', 'English']);
        assert.equal(menu.currentExt(), current);
        menu.callOkHandler();
        assert.equal(menu.currentSymbol(), 'language');

        menu.callOkHandler();
        menu.selectExt(next);
        menu.callCancelHandler();
        assert.equal(menu.currentSymbol(), 'language');
        assert.equal(title.cancelled, undefined);
        assert.deepEqual(choices, []);
        menu.callCancelHandler();
        assert.equal(title.cancelled, true);

        menu.callOkHandler();
        menu.selectExt(next);
        menu.callOkHandler();
        assert.deepEqual(choices, [next]);
    }
});

test('a failed preference save leaves the selected language available to retry', () => {
    const {menu, context} = setup('sc');
    context.OmoriLocale.switchTo = () => false;
    menu.callOkHandler();
    menu.selectExt('en');
    menu.active = false;
    menu.callOkHandler();
    assert.equal(menu.currentExt(), 'en');
    assert.equal(menu.active, true);
    assert.match(menu._helpWindow.text, /重试/);
});

test('previously generated ending letters can be selected for export from the title', () => {
    const {menu, context} = setup('sc');
    assert.equal(menu.findSymbol('letters'), -1);
    const exported = [];
    context.OmoriHost = {
        list: () => JSON.stringify(['file1.rpgsave', '___for_QA___.txt', '___for_NAME___.txt', '___for_../invalid___.txt']),
        exportEndingLetter: name => { exported.push(name); return true; }
    };
    menu.refresh();
    menu.selectSymbol('letters');
    menu.callOkHandler();
    assert.deepEqual(Array.from(menu._list, entry => entry.name), ['QA', 'NAME']);
    menu.selectExt('___for_NAME___.txt');
    menu.callOkHandler();
    assert.deepEqual(exported, ['___for_NAME___.txt']);
    assert.equal(menu.active, true);
    menu.callCancelHandler();
    assert.equal(menu.currentSymbol(), 'letters');
});
