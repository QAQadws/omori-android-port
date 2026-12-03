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
    for (const tree of [game, source]) write(tree, 'movies/shared.webm', 'shared');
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
    const files = new Set(['fonts/OMORI_GAME_en.ttf']);
    const result = stageEnglishAssets({game, source, files});
    assert.deepEqual(result.sort(), ['data/Items.json', 'data/System.json', 'fonts/gamefont.css',
        'img/pictures/English only%.png', 'movies/credits.webm']);
    const variant = relative => fs.readFileSync(path.join(game, 'locale/en', relative), 'utf8');
    assert.deepEqual(JSON.parse(variant('data/Items.json')), [null,
        {...base[1], name: 'Item', description: 'Help', note: '<Hook: 42>\n<BlackLetterClue: Clue>'}, base[2]]);
    assert.deepEqual(JSON.parse(variant('data/System.json')), {locale: 'en_US', switches: ['游戏开关'], versionId: 5});
    assert.equal(variant('movies/credits.webm'), 'English');
    assert.match(variant('fonts/gamefont.css'), /Chinese\.ttf/);
    assert.match(variant('fonts/gamefont.css'), /OMORI_GAME_en\.ttf/);
    assert.match(variant('fonts/gamefont.css'), /U\+0250-1FFF, U\+2070-10FFFF/);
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
    fs.copyFileSync(path.join(__dirname, '../..', pizza), path.join(game, pizza));
    const baseFrames = {'shared': {atlasName: 'other'}, 'PIZZA-19968': {atlasName: 'MN_PizzaItems'}};
    const enFrames = {'PIZZA-The': {atlasName: 'MN_PizzaItems'}};
    fs.writeFileSync(path.join(game, 'data/Atlas.yaml'), JSON.stringify({source: baseFrames}));
    fs.writeFileSync(path.join(source, 'data/Atlas.yaml'), JSON.stringify({source: enFrames}));
    fs.writeFileSync(path.join(source, 'img/atlases/MN_PizzaItems.png'), 'sheet');
    const files = new Set([pizza]);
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
});
