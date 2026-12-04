'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const {stageEnglishText, adaptGameLanguage} = require('../port/language-data.cjs');
const project = path.resolve(__dirname, '../..');
const fixes = 'js/plugins/GTP_OmoriFixes.js';

test('retired event filenames resolve to shipped dialogue for both languages', () => {
    const yaml = require('../../js/libs/js-yaml-master');
    const plugin = 'js/plugins/Text_LanguageProcessor_MissingYAMLCrashPrevent.js';
    const languageGame = fs.readFileSync(path.join(__dirname, '../port/language-game.js'), 'utf8');
    const manager = {_data: {}, getTextData(file, key, language) { return this._data[language].text[file][key]; }};
    const context = {window: {}, LanguageManager: manager};
    vm.runInNewContext(languageGame, context);
    context.OmoriLanguageGame = context.window.OmoriLanguageGame;
    vm.runInNewContext(adaptGameLanguage(plugin, fs.readFileSync(path.join(project, plugin), 'utf8')), context);
    for (const language of ['sc', 'en']) {
        const names = ['XX_GENERAL', 'dreamworld_npc_dialogue_forgottenpier', 'dreamworld_npc_dialogue_pinwheel'];
        const tables = Object.fromEntries(names.map(file => [file, yaml.safeLoad(
            fs.readFileSync(path.join(project, 'languages', language, file + '.yaml'), 'utf8'))]));
        manager._data[language] = {text: tables};
        manager._language = language;
        assert.equal(manager.getTextData('GENERAL', 'message_1'), tables.XX_GENERAL.message_1);
        assert.equal(manager.getTextData('dreamworld_npc_dialogue_forgottenpierghostparty', 'message_1'),
            tables.dreamworld_npc_dialogue_forgottenpier.message_1);
        for (let id = 0; id < 20; id++) {
            const msg = manager.getTextData('[XX]WISE_ROCK', 'message_' + id);
            assert.ok(msg.text && !msg.text.includes("doesn't exist"));
        }
        assert.match(manager.getTextData('absent', 'message_1').text, /absent/);
        assert.match(manager.getTextData('XX_GENERAL', 'absent').text, /absent/);
    }
    assert.equal(context.data, undefined);
});

test('English packaging preserves dialogue and supplies all menu fields used by the Chinese edition', () => {
    const tables = {};
    stageEnglishText(project, (name, data) => {
        tables[name] = data;
        assert.doesNotMatch(JSON.stringify(data), /[\p{Script=Katakana}\p{Script=Hiragana}]/u, name);
    });
    const ui = tables['XX_BLUE.yaml'], system = tables['System.yaml'];
    assert.deepEqual(ui.Omori_Title_Screen.commands, ['NEW GAME', 'CONTINUE', 'OPTIONS']);
    assert.deepEqual(ui.Omori_Mainmenu_Sceneoptions.commands, ['GENERAL', 'AUDIO', 'CONTROLS', 'SYSTEM']);
    assert.equal(ui.Omori_Battle_System.hold, 'HELD: x%1');
    const mapPlugin = 'js/plugins/Omori BlackLetterMap.js';
    const map = adaptGameLanguage(mapPlugin, fs.readFileSync(path.join(project, mapPlugin), 'utf8'));
    const name = map.match(/^\s*var name = (\$gameSwitches\.value\(data\.nameSwitchId\)[^\r\n]+)/m)[1];
    const regions = Array.from(map.matchAll(/^\s*\{name: '([^']+)'[^\r\n]+?nameSwitchId: (\d+)/gm),
        ([, name, id]) => ({name, nameSwitchId: Number(id)}));
    const names = (language, discovered) => regions.map(data => vm.runInNewContext(name, {data,
        LanguageManager: {_language: language, getMessageData: key => ui[key.split('.')[1]]},
        $gameSwitches: {value: id => discovered.includes(id)}}));
    const allRegions = [30, 31, 32, 33, 34, 35, 36];
    assert.deepEqual(names('en', allRegions), ['PYREFLY FOREST', 'PINWHEEL FOREST', 'SPROUT MOLE TOWN',
        'VAST FOREST', 'DEEP WELL', 'ORANGE OASIS', 'OTHERWORLD']);
    assert.deepEqual(names('sc', allRegions), ['焚火虫森林', '风车森林', '树苗鼹鼠村', '辽阔森林', '深井', '橙子绿洲', '异世界']);
    assert.deepEqual(names('en', [33]), ['???', '???', '???', 'VAST FOREST', '???', '???', '???']);
    assert.equal(ui.Quest_Names.LostBall, "BERLY'S LOST BALL");
    assert.equal(ui.World_Currency_Unit.clams, 'CLAMS');
    assert.equal(system.plugins.optionsMenu.buttonHints.confirm, 'CONFIRM');
    assert.ok(system.InputIcons.gamepadBlack24.rects[6].down.width);
    assert.match(tables['01_cutscenes_neighbors.yaml'].message_0.text, /playground/);
    assert.ok(tables['dreamworld_extras_dinosdig.yaml'].message_53.text);
    const book = tables['Bestiary.yaml'].Information;
    const yaml = require('../../js/libs/js-yaml-master');
    const englishBook = yaml.safeLoad(fs.readFileSync(path.join(project, 'languages/en/Bestiary.yaml'), 'utf8')).Information;
    assert.deepEqual(Object.keys(book), Object.keys(englishBook));
    assert.deepEqual(book[881], englishBook[881]);
    assert.equal(book[881].name, 'SLICE, SESAME, & SOURDOUGH');
    const summon = require('../../data/Map343.json').events[1].pages[1].list;
    assert.ok(summon.some(command => command.code === 355 && command.parameters[0] === '$gameParty.addDefeatedEnemy(881);'));
});

test('an optional English edition wins on translated fields and retains Chinese-only content and complete choice arrays', t => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'omori-language-'));
    t.after(() => fs.rmSync(temp, {recursive: true, force: true}));
    const write = (name, data) => {
        const file = path.join(temp, name);
        fs.mkdirSync(path.dirname(file), {recursive: true});
        fs.writeFileSync(file, JSON.stringify(data));
    };
    write('data/Quests.yaml', {quests: {}});
    write('languages/sc/XX_BLUE.yaml', {test: '保留'});
    write('languages/en/XX_BLUE.yaml', {Omori_Title_Screen: {commands: ['はじめる']}});
    write('external/XX_BLUE.yaml', {Omori_Title_Screen: {commands: ['Start', 'Resume']}, Numeric: {a: 0}});
    write('languages/sc/story.yaml', {message_1: {text: '简中'}});
    write('external/extra.yaml', {message_2: {text: 'English only'}});
    const tables = {};
    stageEnglishText(temp, (name, data) => { tables[name] = data; }, path.join(temp, 'external'));
    assert.equal(tables['XX_BLUE.yaml'].test, '保留');
    assert.equal(tables['XX_BLUE.yaml'].Numeric.a, 0);
    assert.deepEqual(tables['XX_BLUE.yaml'].Omori_Title_Screen.commands, ['Start', 'Resume']);
    assert.equal(tables['story.yaml'].message_1.text, '简中');
    assert.equal(tables['extra.yaml'].message_2.text, 'English only');
});

test('cross-language loads and previews preserve the player name, even when it matches a party member', () => {
    const plugin = adaptGameLanguage(fixes, fs.readFileSync(path.join(project, fixes), 'utf8'));
    const start = plugin.indexOf('DataManager.loadGameWithoutRescue = function (savefileId)');
    const end = plugin.indexOf('DataManager.loadSavefileInfo = function (savefileId)', start);
    assert.ok(start >= 0 && end > start);
    const party = [];
    for (const id of [2, 8]) party[id] = {
        _name: '奥布里', name() { return this._name; }, setName(value) { this._name = value; }
    };
    const data = {
        convertNameToLanguage: (type, name) => ({'奥布里': 'AUBREY', '序章': 'PROLOGUE', '外面': 'OUTSIDE'})[name] ?? name,
        loadGlobalInfo() { return this.slots; },
        slots: [null,
            {actorData: {name: '奥布里', faceName: '01_FA_OMORI_BATTLE'}, chapter: '序章', location: '外面'},
            {actorData: {name: '奥布里', faceName: '02_AUBREY_BATTLE'}, chapter: 'prologue', location: '外面'}]
    };
    let canLoad = false, fontResets = 0;
    const context = vm.createContext({DataManager: data, $gameSystem: {initMessageFontSettings() { fontResets++; }},
        $gameActors: {_data: party, actor(id) { assert.ok(party[id], 'must not create an uninitialized actor'); return party[id]; }},
        _old_loadGameWithoutRescue: () => canLoad,
        Game_Actor: function () {}, LanguageManager: {_language: 'en', getMessageData: key =>
            key === 'XX_BLUE.Chapter_Names' ? {prologue: 'PROLOGUE'} : {}}, window: {}});
    vm.runInContext(plugin.slice(start, end), context);
    vm.runInContext(fs.readFileSync(path.join(project, 'android/port/language-game.js'), 'utf8'), context);
    context.window.OmoriLanguageGame.start();
    assert.equal(data.loadGameWithoutRescue(1), false);
    assert.equal(party[2].name(), '奥布里');
    assert.equal(fontResets, 0);
    canLoad = true;
    assert.equal(data.loadGameWithoutRescue(1), true);
    assert.equal(fontResets, 1);
    assert.equal(party[8].name(), '奥布里');
    assert.equal(party[2].name(), 'AUBREY');
    assert.equal(data.loadSavefileInfo(1).actorData.name, '奥布里');
    assert.equal(data.loadSavefileInfo(2).actorData.name, 'AUBREY');
    assert.equal(data.loadSavefileInfo(1).chapter, 'PROLOGUE');
    assert.equal(data.loadSavefileInfo(2).chapter, 'PROLOGUE');
    assert.equal(data.slots[2].actorData.name, '奥布里');
    assert.equal(data.loadSavefileInfo(3), null);
});

test('Orange Oasis save previews use the active locale for current and legacy names', () => {
    const plugin = adaptGameLanguage(fixes, fs.readFileSync(path.join(project, fixes), 'utf8'));
    const start = plugin.indexOf('DataManager.actorNamesPerLanguage =');
    const end = plugin.indexOf('_old_loadGameWithoutRescue =', start);
    const slotNames = ['橙子绿洲', '橙子绿', 'ORANGE OASIS'];
    const slots = [null, ...slotNames.map(location => ({location,
        actorData: {name: '橙子绿', faceName: '01_FA_OMORI_BATTLE'}}))];
    const manager = {loadGlobalInfo: () => slots};
    const language = {_language: 'sc', defaultLanguage() {return this._language;}, getMessageData: () => ({})};
    const context = vm.createContext({DataManager: manager, LanguageManager: language, Game_Actor: function () {}, window: {}});
    vm.runInContext(plugin.slice(start, end), context);
    vm.runInContext(fs.readFileSync(path.join(project, 'android/port/language-game.js'), 'utf8'), context);
    context.window.OmoriLanguageGame.start();
    for (const [code, name] of [['sc', '橙子绿洲'], ['en', 'ORANGE OASIS']]) {
        language._language = code;
        for (let id = 1; id < slots.length; id++) {
            const preview = manager.loadSavefileInfo(id);
            assert.equal(preview.location, name);
            assert.equal(preview.actorData.name, '橙子绿');
        }
    }
    assert.deepEqual(slots.slice(1).map(slot => slot.location), slotNames);
});

test('title hints have room in English and the save and load buttons use the active language', () => {
    const tables = {en: ['SAVE', 'LOAD', 'YES', 'NO'], sc: ['保存', '加载', '是', '否']};
    const language = {
        _language: 'sc',
        getMessageData(id) {
            const [save_command, load_command, yes, no] = tables[this._language];
            return {'XX_BLUE.Omori_Save_Load': {save_command, load_command}, 'XX_SYSTEM.message_10': {text: yes},
                'XX_SYSTEM.message_11': {text: no}}[id];
        }
    };
    class Title {
        addChild() {}
        refreshCommandHints() {}
    }
    class Commands {
        constructor() { this.commands = []; }
        addCommand(label) { this.commands.push(label); }
    }
    class Prompt extends Commands {}
    const context = vm.createContext({LanguageManager: language, Scene_OmoriTitleScreen: Title,
        Window_OmoriFileCommand: Commands, Window_OmoriFilePrompt: Prompt, Graphics: {boxWidth: 640, boxHeight: 480},
        Bitmap: class { constructor(width) { this.width = width; } },
        Sprite: class { constructor(bitmap) { this.width = bitmap.width; this.position = {set() {}}; } }});
    function installMethod(file, method) {
        const source = adaptGameLanguage(file, fs.readFileSync(path.join(project, file), 'utf8'));
        const begin = source.indexOf(method + ' = function');
        assert.ok(begin >= 0);
        const end = source.indexOf('\n}', begin);
        vm.runInContext(source.slice(begin, end + 2), context);
    }
    installMethod('js/plugins/Omori Title Screen.js', 'Scene_OmoriTitleScreen.prototype.createCommandHints');
    installMethod('js/plugins/Omori Save & Load.js', 'Window_OmoriFileCommand.prototype.makeCommandList');
    installMethod('js/plugins/Omori Save & Load.js', 'Window_OmoriFilePrompt.prototype.makeCommandList');
    for (const code of ['sc', 'en']) {
        language._language = code;
        const title = new Title(), commands = new Commands(), prompt = new Prompt();
        title.createCommandHints();
        commands.makeCommandList();
        prompt.makeCommandList();
        assert.equal(title._commandHints.width, code === 'en' ? 229 : 160);
        assert.deepEqual(commands.commands.concat(prompt.commands), tables[code]);
    }
});

test('English wrapping consumes the break space and Chinese fallback wrapping preserves the glyph', () => {
    const plugin = adaptGameLanguage(fixes, fs.readFileSync(path.join(project, fixes), 'utf8'));
    const start = plugin.indexOf('Window_Base.prototype.isEasternLocale =');
    const end = plugin.indexOf('const _old_omomenuhelp_refresh', start);
    const effects = {};
    function WindowBase() {}
    WindowBase.prototype.checkWordWrap = state => state.text[state.index] === ' ';
    const language = {_language: 'en'};
    vm.runInNewContext(plugin.slice(start, end), {Window_Base: WindowBase, LanguageManager: language,
        $: {_enable_2byte_linebreak: true}, _TDS_: {TextEffects: effects}});
    const win = new WindowBase();
    Object.assign(win, {_wordWrap: true, contents: {fontSize: 18}, standardFontSize: () => 18,
        textWidthExCheck: () => 10, wordwrapWidth: () => 20, canLineBreak: () => false,
        processNewLine: state => state.index++});
    const state = {text: 'A word', index: 1, x: 18};
    effects.Window_Base_processNormalCharacter.call(win, state);
    assert.equal(state.index, 2);
    Object.assign(state, {text: '甲乙', index: 1});
    effects.Window_Base_processNormalCharacter.call(win, state);
    assert.equal(state.index, 1);
    win._item = {description: '中文说明'};
    assert.equal(win.isEasternLocale(), true);
    language._language = 'sc';
    assert.equal(win.isEasternLocale('A'), true);
});
