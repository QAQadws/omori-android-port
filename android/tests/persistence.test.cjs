'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {transform} = require('../port/transform.cjs');
const lz = require('../../js/libs/lz-string');
const root = path.resolve(__dirname, '../..');
const source = name => fs.readFileSync(path.join(root, name), 'utf8');

function fixture() {
    const files = new Map(), times = new Map();
    let full = false;
    const ctx = vm.createContext({
        console: {warn() {}}, $dataSystem: {gameTitle: 'OMORI'}, $dataActors: [null, {id: 1}],
        StorageManager: {
            load: id => lz.decompressFromBase64(files.get(id) || ''),
            exists: id => files.has(id), localFilePath: id => 'save/' + id,
            localFileDirectoryPath: () => 'save'
        },
        require: name => name === 'path' ? path.posix : {
            existsSync: key => key === 'save' || files.has(key), readFileSync: key => files.get(key),
            writeFileSync: (key, text) => { if (full) throw Error('ENOSPC'); files.set(key, text); }
        },
        OmoriHost: {
            saveModified: p => times.get(Number(p.slice(5))) || 0,
            readText: p => p === 'data/Map092.json' ? '{"displayName":"FOREST PLAYGROUND"}' : null
        },
        ConfigManager: {applyData(config) {this.applied = config;}, save() {if (full) throw Error('ENOSPC');}},
        Gamefall: {PermanentData: {}, OmoriFixes: {Print_Something_Txt() {if (full) throw Error('ENOSPC');}}},
        DataManager: {
            maxSavefiles: () => 6, _globalId: 'RPGMV',
            forceWriteToFile() {if (full) throw Error('ENOSPC');},
            readFromFile() {throw Error('EIO');}
        }
    });
    ctx.window = ctx;
    const read = src => vm.runInContext(src, ctx);
    read(source('android/port/persistence.js'));
    const plugin = transform('js/plugins/GTP_OmoriFixes.js', source('js/plugins/GTP_OmoriFixes.js'));
    const marker = 'Permanent_Manager = class {';
    read(plugin.slice(plugin.indexOf(marker), plugin.indexOf('})(Gamefall.PermanentData)')));
    read('OmoriPersistence.install()');
    function set(id, value) {files.set(id, lz.compressToBase64(value));}
    return {ctx, read, files, times, set, full: value => {full = value;}};
}

test('corrupt preferences and a failed optional write do not interrupt startup or an ending', () => {
    const {ctx, files, set, full} = fixture();
    for (const bad of ['{', 'null', '[]']) {
        set(-1, bad);
        ctx.ConfigManager.load();
        assert.deepEqual(Object.keys(ctx.ConfigManager.applied), []);
        assert.equal(ctx.StorageManager.load(-1), bad);
    }
    const original = {bgmVolume: 42, gamepadInputMap: {'6': 'ok'}};
    set(-1, JSON.stringify(original));
    ctx.ConfigManager.load();
    assert.deepEqual(JSON.parse(JSON.stringify(ctx.ConfigManager.applied)), original);

    const file = 'save/CUTSCENE.json';
    for (const bad of ['bad json', 'null', '[]']) {
        files.set(file, bad);
        ctx.Permanent_Manager.load();
        assert.equal(ctx.Permanent_Manager.isCutsceneSkippable('pluto'), false);
        assert.equal(files.get(file), bad);
    }
    files.set(file, '{"pluto":true}');
    ctx.Permanent_Manager.load();
    full(true);
    ctx.Permanent_Manager.addCutscene('sweetheart');
    assert.equal(ctx.Permanent_Manager.isCutsceneSkippable('sweetheart'), true);
    assert.equal(files.get(file), '{"pluto":true}');
    assert.equal(ctx.ConfigManager.save(), false);
    assert.equal(ctx.Gamefall.OmoriFixes.Print_Something_Txt(), false);
    assert.equal(ctx.DataManager.forceWriteToFile(448), false);
    assert.equal(ctx.DataManager.readFromFile('TITLEDATA'), 0);
    full(false);
    ctx.Permanent_Manager.addCutscene('unbread');
    assert.deepEqual(JSON.parse(files.get(file)), {pluto: true, sweetheart: true, unbread: true});
});

test('failing to load a damaged slot preserves the session that opened Continue', () => {
    const {ctx, read} = fixture();
    const party = {name: 'current party'}, map = {id: 87}, messages = {lines: ['still here']};
    Object.assign(ctx, {$gameParty: party, $gameMap: map, $gameMessage: messages});
    const manager = ctx.DataManager;
    manager._lastAccessedId = 2;
    const managers = source('js/rpg_managers.js');
    const begin = managers.indexOf('DataManager.loadGame = function(');
    read(managers.slice(begin, managers.indexOf('\n};', begin) + 3));
    ctx.console.error = () => {};
    manager.loadGameWithoutRescue = function (id) {
        ctx.$gameParty = {};
        ctx.$gameMap = {};
        ctx.$gameMessage = {};
        this._lastAccessedId = id;
        if (id === 4) JSON.parse('{');
        return true;
    };
    ctx.OmoriPersistence.install();
    assert.equal(manager.loadGame(4), false);
    assert.equal(ctx.$gameParty, party);
    assert.equal(ctx.$gameMap, map);
    assert.equal(ctx.$gameMessage, messages);
    assert.equal(manager._lastAccessedId, 2);
    assert.equal(manager.loadGame(3), true);
    assert.notEqual(ctx.$gameMap, map);
    assert.equal(manager._lastAccessedId, 3);
});

test('a settings write failure leaves the original language and document active until a retry succeeds', () => {
    const {ctx, read, full} = fixture();
    const selected = [], reloads = [];
    ctx.OmoriHost.gameLanguage = () => 'sc';
    ctx.OmoriHost.saveGameLanguage = code => {selected.push(code); return true;};
    ctx.location = {reload: () => reloads.push(true)};
    ctx.sessionStorage = {setItem() {}};
    read(source('android/port/runtime.js'));
    full(true);
    assert.equal(ctx.OmoriLocale.switchTo('en'), false);
    assert.deepEqual(selected, []);
    assert.deepEqual(reloads, []);
    full(false);
    assert.equal(ctx.OmoriLocale.switchTo('en'), true);
    assert.deepEqual(selected, ['en']);
    assert.deepEqual(reloads, [true]);
});

test('Continue rebuilds damaged global metadata from intact compressed MV slots without replacing game objects', () => {
    const {ctx, files, times, set, read} = fixture();
    const core = source('js/rpg_core.js');
    read(core.slice(core.indexOf('function JsonEx()'), core.indexOf('function Decrypter()')));
    read(source('js/rpg_objects.js'));
    const plugin = source('js/plugins/Omori Save & Load.js');
    read(plugin.slice(plugin.indexOf('Game_Actor.prototype.faceSaveLoad ='), plugin.indexOf('function Scene_OmoriFile()')).split('_TDS_.OmoriSaveLoad.DataManager_makeSavefileInfo')[0]);
    const json = read(`(()=>{
        const actor = Object.create(Game_Actor.prototype);
        Object.assign(actor,{_actorId:1,_level:9,_name:'OMORI',_characterName:'lead',_characterIndex:0,_faceName:'face',_faceIndex:0});
        const vars=new Game_Variables();vars._data[22]=1;vars._data[23]='PROLOGUE';
        const map=Object.create(Game_Map.prototype);map._mapId=92;
        return JsonEx.stringify({actors:{_data:[null,actor]},party:{_actors:[1]},variables:vars,map,system:{_playtime:123000}});
    })()`);
    set(1, json);
    const live = {sentinel: true};
    ctx.$gameParty = live;
    const valid = {actorData: {name: 'SUNNY', faceName:'01_FA_OMORI_BATTLE'}, timestamp: 42};
    set(2, json);
    set(3, 'damaged slot');
    times.set(1, 8777);
    const bytes = files.get(1);
    for (const bad of [undefined, 'bad json', '{"1":"wrong"}', '[null,{"actorData":null}]']) {
        if (bad === undefined) files.delete(0); else set(0, bad);
        const before = files.get(0);
        const info = ctx.DataManager.loadGlobalInfo();
        assert.equal(info[1].actorData.name, 'OMORI');
        assert.equal(info[1].actorData.faceName, '01_OMORI_BATTLE');
        assert.equal(info[1].actorData.level, 9);
        assert.equal(info[1].chapter, 'PROLOGUE');
        assert.equal(info[1].worldIndex, 1);
        assert.equal(info[1].location, 'FOREST PLAYGROUND');
        assert.equal(info[1].playtime, '00:02:03');
        assert.equal(info[1].timestamp, 8777);
        assert.equal(info[3], undefined);
        assert.equal(files.get(0), before);
    }
    set(0, JSON.stringify([null,null,valid]));
    assert.deepEqual(JSON.parse(JSON.stringify(ctx.DataManager.loadGlobalInfo()[2])), valid);
    assert.equal(ctx.$gameParty, live);
    assert.equal(files.get(1), bytes);
});
