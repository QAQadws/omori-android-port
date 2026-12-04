'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const {createHash} = require('node:crypto');
const {stageEnglishAssets} = require('../locale-assets.cjs');
const {verifyEnglishSource} = require('../steam-locale-integrity.cjs');
const {transform} = require('../port/transform.cjs');

test('staged dialogue expands speaker macros in the selected language and preserves other plugin settings', t => {
    const project = path.resolve(__dirname, '../..');
    const tree = fs.mkdtempSync(path.join(os.tmpdir(), 'omori-speakers-'));
    t.after(() => fs.rmSync(tree, {recursive: true, force: true}));
    const game = path.join(tree, 'game'), source = path.join(tree, 'en');
    const registry = 'js/plugins.js';
    const read = (root, file) => fs.readFileSync(path.join(root, file), 'utf8');
    const plugins = script => vm.runInNewContext(script + '\nJSON.stringify($plugins)').toString();
    const yaml = require('../../js/libs/js-yaml-master');
    const examples = [[5, 'bas', '贝瑟尔', 'BASIL'], [10, 'mar', '玛里', 'MARI'], [101, 'kim', '小金', 'KIM'],
        [201, 'wis', '贤者石', 'WISE ROCK'], [301, 'sbf', '太空男友', 'SPACE BOYFRIEND']];
    const activeScript = read(project, registry);
    const active = JSON.parse(plugins(activeScript));
    const release = path.join(process.env.OMORI_ENGLISH_ROOT || path.join(project, 'android/locales-src/en'), registry);
    const edition = fs.existsSync(release) ? fs.readFileSync(release, 'utf8') : 'var $plugins = ' +
        JSON.stringify([1, 2, 3, 4].map(bank => ({name: 'YEP_X_MessageMacros' + bank,
            parameters: Object.fromEntries(examples.filter(([id]) => Math.ceil(id / 100) === bank)
                .flatMap(([id, alias, , en]) => [['Macro ' + id + ' Name', alias], ['Macro ' + id + ' Text', '\\n<' + en + '>']]))}))) + ';';
    for (const [root, script] of [[game, activeScript], [source, edition]]) {
        fs.mkdirSync(path.join(root, 'js'), {recursive: true});
        fs.writeFileSync(path.join(root, registry), script);
    }
    const files = new Set([registry]);
    const previousImport = path.join(tree, 'old-en');
    fs.mkdirSync(previousImport);
    stageEnglishAssets({game, source: previousImport, files});
    assert.ok(!files.has('locale/en/' + registry));
    assert.equal(read(game, registry), activeScript);
    stageEnglishAssets({game, source, files});
    assert.ok(files.has('locale/en/' + registry));
    const localized = JSON.parse(plugins(read(game, 'locale/en/' + registry)));
    const official = new Map(JSON.parse(plugins(edition)).map(plugin => [plugin.name, plugin.parameters]));
    const expected = structuredClone(active);
    let translated = 0;
    for (const plugin of expected.filter(p => /^YEP_X_MessageMacros[1-4]$/.test(p.name))) {
        for (const [key, value] of Object.entries(official.get(plugin.name))) {
            if (/^Macro \d+ Text$/.test(key) && value !== plugin.parameters[key]) {
                plugin.parameters[key] = value;
                translated++;
            }
        }
    }
    assert.equal(translated, fs.existsSync(release) ? 103 : examples.length);
    assert.deepEqual(localized, expected);
    for (const [language, config] of [['sc', active], ['en', localized]]) {
        const context = vm.createContext({Window_Base: function () {}, Imported: {YEP_MessageCore: true},
            PluginManager: {parameters: name => config.find(entry => entry.name === name).parameters}});
        for (let bank = 1; bank <= 4; bank++) {
            vm.runInContext(read(project, 'js/plugins/YEP_X_MessageMacros' + bank + '.js'), context);
        }
        const window = new context.Window_Base();
        const expand = text => window.convertMacroText(text).replace(/\x1b/g, '\\');
        const scene = yaml.safeLoad(read(project, 'languages/' + language + '/01_cutscenes_neighbors.yaml'));
        assert.ok(expand(scene.message_87.text).includes(language === 'sc' ? '\\n<玛里>' : '\\n<MARI>'));
        for (const [id, alias, sc, en] of examples) {
            const name = '\\n<' + (language === 'sc' ? sc : en) + '>';
            assert.equal(expand('\\' + alias), name);
            assert.equal(expand('\\m[' + id + ']'), name);
        }
    }
});

test('custom macro behavior and reassigned speaker aliases survive an English import', () => {
    const {englishSpeakerMacros} = require('../port/language-data.cjs');
    const registry = parameters => 'var $plugins = ' + JSON.stringify([{name: 'YEP_X_MessageMacros1', parameters}]) + ';';
    const active = registry({'Macro 1 Name': 'mar', 'Macro 1 Text': '\\n<玛里>', 'Macro 2 Name': 'play',
        'Macro 2 Text': '\\se<local>', 'Macro 3 Name': 'kim', 'Macro 3 Text': '\\n<小金>'});
    const english = registry({'Macro 1 Name': 'other', 'Macro 1 Text': '\\n<MARI>', 'Macro 2 Name': 'play',
        'Macro 2 Text': '\\n<PLAY>', 'Macro 3 Name': 'kim', 'Macro 3 Text': '\\n<KIM>\\se<extra>'});
    assert.equal(englishSpeakerMacros(active, english), active);
});

test('Steam verification catches a preallocated video with the right size and the wrong bytes', t => {
    const temp = fs.realpathSync(os.tmpdir());
    const dir = fs.mkdtempSync(path.join(temp, 'omori-depot-'));
    t.after(() => { if (path.dirname(fs.realpathSync(dir)) === temp) fs.rmSync(dir, {recursive: true, force: true}); });
    const apps = path.join(dir, 'steamapps'), source = path.join(apps, 'common', 'OMORI', 'www');
    const cache = path.join(dir, 'depotcache');
    for (const sub of [path.join(source, 'js'), path.join(source, 'movies'), cache]) fs.mkdirSync(sub, {recursive: true});
    fs.writeFileSync(path.join(apps, 'appmanifest_1150690.acf'), '"InstalledDepots" { "1150694" { "manifest" "123" } }');
    const field = (n, bytes) => Buffer.concat([Buffer.from([8 * n + 2, bytes.length]), bytes]);
    const input = new Map([['js/plugins.js', 'English'], ['movies/example.webm', '12345678']]);
    const mappings = [];
    for (const [name, content] of input) {
        fs.writeFileSync(path.join(source, name), content);
        const sha = createHash('sha1').update(content).digest();
        mappings.push(field(1, Buffer.concat([field(1, Buffer.from('www/' + name)), field(5, sha)])));
    }
    const proto = Buffer.concat(mappings), header = Buffer.alloc(8);
    header.writeUInt32LE(0x71f617d0);
    header.writeUInt32LE(proto.length, 4);
    fs.writeFileSync(path.join(cache, '1150694_123.manifest'), Buffer.concat([header, proto]));
    assert.equal(verifyEnglishSource(source, () => true), 2);
    fs.writeFileSync(path.join(source, 'movies/example.webm'), Buffer.alloc(8));
    assert.throws(() => verifyEnglishSource(source, () => true), /checksum mismatch: movies\/example\.webm/);
});

test('English overrides include different media and visible database fields from matching IDs', t => {
    const temp = fs.realpathSync(os.tmpdir());
    const dir = fs.mkdtempSync(path.join(temp, 'omori-locale-'));
    t.after(() => { if (path.dirname(fs.realpathSync(dir)) === temp) fs.rmSync(dir, {recursive: true, force: true}); });
    const game = path.join(dir, 'game');
    const source = path.join(dir, 'en');
    function write(tree, file, value) {
        const target = path.join(tree, file);
        fs.mkdirSync(path.dirname(target), {recursive: true});
        fs.writeFileSync(target, typeof value === 'string' ? value : JSON.stringify(value));
    }
    for (const tree of [game, source]) {
        write(tree, 'movies/shared.webm', 'shared');
        // These two identical files left the shared tree since the previous build.
        write(tree, 'movies/now-english-only.webm', 'old shared recording');
        write(tree, 'img/atlases/now-english-only.yaml', '{"frames":[]}');
    }
    write(game, 'movies/credits.webm', '中文');
    write(source, 'movies/credits.webm', 'English');
    write(source, 'img/pictures/English only%.png', 'image');
    write(source, 'js/plugins/desktop-only.js', 'desktop code');
    write(source, 'data/CommonEvents.json', {events: 'desktop events'});
    const base = [null, {id: 22, name: '道具', description: '说明', note: '<Hook: 42>\n<BlackLetterClue:线索>', price: 30},
        {id: 7, name: '中文独有'}];
    write(game, 'data/Items.json', base);
    write(source, 'data/Items.json', [null, {id: 1, name: 'first'}, {id: 22, name: 'Item',
        description: 'Help', price: 5, note: '<BlackLetterClue: Clue>\n<Hook: 77>'}]);
    write(game, 'data/System.json', {locale: 'zh_CN', switches: ['游戏开关'], versionId: 5});
    write(source, 'data/System.json', {locale: 'en_US', switches: ['English debug name'], versionId: 2});
    write(game, 'fonts/gamefont.css', '@font-face { font-family: GameFont; src: url("Chinese.ttf"); }');
    const files = new Set(['movies/shared.webm', 'movies/credits.webm', 'data/Items.json',
        'data/System.json', 'fonts/gamefont.css', 'fonts/OMORI_GAME_en.ttf']);
    const result = stageEnglishAssets({game, source, files});
    assert.deepEqual(result.sort(), ['data/Items.json', 'data/System.json', 'fonts/gamefont.css',
        'img/atlases/now-english-only.yaml', 'img/pictures/English only%.png', 'movies/credits.webm',
        'movies/now-english-only.webm']);
    const variant = relative => fs.readFileSync(path.join(game, 'locale/en', relative), 'utf8');
    assert.deepEqual(JSON.parse(variant('data/Items.json')), [null,
        {...base[1], name: 'Item', description: 'Help', note: '<Hook: 42>\n<BlackLetterClue: Clue>'}, base[2]]);
    assert.deepEqual(JSON.parse(variant('data/System.json')), {locale: 'en_US', switches: ['游戏开关'], versionId: 5});
    assert.equal(variant('movies/credits.webm'), 'English');
    assert.equal(variant('movies/now-english-only.webm'), 'old shared recording');
    assert.deepEqual(JSON.parse(variant('img/atlases/now-english-only.yaml')), {frames: []});
    assert.match(variant('fonts/gamefont.css'), /Chinese\.ttf/);
    assert.match(variant('fonts/gamefont.css'), /OMORI_GAME_en\.ttf/);
    const css = variant('fonts/gamefont.css');
    const ranges = [...css.matchAll(/src: url\("([^"]+)"\);\s*unicode-range: ([^;]+);/g)].flatMap(([, font, ranges]) =>
        ranges.split(', ').map(range => {
            const [first, last = first] = range.slice(2).split('-').map(hex => parseInt(hex, 16));
            return {first, last, font};
        })).sort((a, b) => a.first - b.first);
    assert.equal(ranges[0].first, 0);
    assert.equal(ranges.at(-1).last, 0x10ffff);
    for (let i = 1; i < ranges.length; i++) assert.equal(ranges[i].first, ranges[i - 1].last + 1);
    const fontFor = char => ranges.find(({first, last}) => first <= char.codePointAt(0) && char.codePointAt(0) <= last).font;
    for (const char of 'M €–“’') assert.equal(fontFor(char), 'OMORI_GAME_en.ttf', char);
    for (const char of '简体中文é—…☆') assert.equal(fontFor(char), 'Chinese.ttf', char);
    assert.equal(files.has('locale/en/img/pictures/English only%.png'), true);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(game, 'data/Items.json'))), base);
});

test('the English pizza note draws the words from its matching atlas', t => {
    const temp = fs.realpathSync(os.tmpdir());
    const dir = fs.mkdtempSync(path.join(temp, 'omori-pizza-'));
    t.after(() => { if (path.dirname(fs.realpathSync(dir)) === temp) fs.rmSync(dir, {recursive: true, force: true}); });
    const game = path.join(dir, 'game'), source = path.join(dir, 'src');
    const pizza = 'js/plugins/YIN - Minigame - PizzaDelivery.js';
    for (const sub of ['game/data', 'game/js/plugins', 'src/data', 'src/img/atlases']) {
        fs.mkdirSync(path.join(dir, sub), {recursive: true});
    }
    const runningPlugin = fs.readFileSync(path.join(__dirname, '../..', pizza), 'utf8');
    fs.writeFileSync(path.join(game, pizza), transform(pizza, runningPlugin));
    const baseFrames = {'shared': {atlasName: 'other'}, 'PIZZA-19968': {atlasName: 'MN_PizzaItems'}};
    const enFrames = {'PIZZA-The': {atlasName: 'MN_PizzaItems'}};
    fs.writeFileSync(path.join(game, 'data/Atlas.yaml'), JSON.stringify({source: baseFrames}));
    fs.writeFileSync(path.join(source, 'data/Atlas.yaml'), JSON.stringify({source: enFrames}));
    fs.writeFileSync(path.join(source, 'img/atlases/MN_PizzaItems.png'), 'sheet');
    const files = new Set([pizza, 'data/Atlas.yaml']);
    stageEnglishAssets({game, source, files});
    const output = path.join(game, 'locale/en');
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(output, 'data/Atlas.yaml'))).source,
        {shared: baseFrames.shared, 'PIZZA-The': enFrames['PIZZA-The']});
    const pictures = [];
    const gameTypes = ['Game_Interpreter', 'Game_System', 'Window_Base', 'Scene_Map', 'Game_Player', 'Game_Character'];
    const context = Object.fromEntries(gameTypes.map(type => [type, function () {}]));
    context.ImageManager = {loadPicture(name) { pictures.push(name); return {width: 32, height: 16}; }};
    const hints = {houseHints: {1: ['Blue Door', 'No Fence']}, partPool: ['Find The '],
        descriptionLink: ' And The ', theNo: ['The No', 'No']};
    context.LanguageManager = {getMessageData: () => hints};
    context.$gameSystem = {randomizeArray: choices => choices, _chosenHouses: Object.assign([], {
        contains: Array.prototype.includes
    })};
    vm.runInNewContext(fs.readFileSync(path.join(output, pizza), 'utf8'), context);
    const note = new context.Game_Interpreter().generateHouse(1);
    assert.equal(note, 'Find The Blue Door And No Fence');
    context.Window_PizzaDeliveryNote.prototype.refresh.call({contents: {clear() {}, blt() {}}}, note);
    assert.deepEqual(pictures, ['PIZZA-Background', ...note.split(' ').map(word => 'PIZZA-' + word)]);

    // A second delivery can choose the same house during the same play session.
    context.$gameSystem._chosenHouses.length = 0;
    assert.equal(new context.Game_Interpreter().generateHouse(1), note);
    assert.deepEqual(hints.houseHints[1], ['Blue Door', 'No Fence']);
});

test('the pizza note draws only after both images are ready and ignores premature confirmation', () => {
    const plugin = 'js/plugins/YIN - Minigame - PizzaDelivery.js';
    const types = ['Game_Interpreter', 'Game_System', 'Window_Base', 'Scene_Map', 'Game_Player', 'Game_Character'];
    const context = Object.fromEntries(types.map(name => [name, function () {}]));
    const draw = [];
    let paperReady = false, atlasReady = false, closed = false;
    context.Window_Base.prototype.initialize = function () {
        this.contents = {clear() {}, blt(bitmap) { draw.push(bitmap.name); }};
    };
    context.Window_Base.prototype.update = () => {};
    context.Graphics = {boxWidth: 652, boxHeight: 489};
    context.Input = {isTriggered: () => true};
    context.ImageManager = {
        loadAtlas() { return {isReady: () => atlasReady}; },
        loadPicture(name) { return {name, width: 32, height: 16, isReady: () => paperReady}; }
    };
    const source = fs.readFileSync(path.join(__dirname, '../..', plugin), 'utf8');
    vm.runInNewContext(transform(plugin, source), context);

    const note = new context.Window_PizzaDeliveryNote('请');
    note.closeNote = () => { closed = true; };
    note.update();
    paperReady = true;
    note.update();
    assert.deepEqual(draw, []);
    assert.equal(closed, false);

    atlasReady = true;
    note.update();
    assert.deepEqual(draw, ['PIZZA-Background', 'PIZZA-' + '请'.charCodeAt(0)]);
    assert.equal(closed, false);
    note.update();
    assert.equal(closed, true);
});
