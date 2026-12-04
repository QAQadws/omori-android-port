'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {createHash, webcrypto} = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {transform} = require('../port/transform.cjs');
const lz = require('../../js/libs/lz-string');
const root = path.resolve(__dirname, '../..');
const source = name => fs.readFileSync(path.join(root, name), 'utf8');

function slotPreview(faceName = '01_OMORI_BATTLE', timestamp = 100) {
    return {timestamp, playtime: '00:00:00', chapter: 'PROLOGUE', location: 'WHITE SPACE',
        actorData: {name: 'OMORI', level: 1, faceName, faceIndex: 0}};
}

function fixture(files = new Map()) {
    const times = new Map();
    let full = false;
    const ctx = vm.createContext({
        console: {warn() {}}, Scene_Map: class { start() {} update() {} detachReservation() {this.released = true;} },
        crypto: webcrypto,
        Scene_OmoriFile: class {loadGame() {}}, $gameTemp: {},
        Bitmap: class {_onError() {}}, ImageManager: {_imageCache: {_items: {}}},
        EXA: {FC: {}}, SceneManager: {_stack: [], isFocus: () => true, isCurrentSceneStarted() {return !!this._scene;},
            updateScene() {this._scene.update();}, catchException(error) {throw error;}}, Scene_OmoriTitleScreen: class {},
        Graphics: {render() {this._rendered = !this.skipFrame;}},
        LanguageManager: { getMessageData: () => ({}) }, AudioManager: {stopAll() {}},
        Playtime_Manager: {clear() {this.accumulator = 0;}},
        $dataSystem: {gameTitle: 'OMORI'}, $dataActors: [null, {id: 1}],
        StorageManager: {
            load: id => lz.decompressFromBase64(files.get(id) || ''),
            exists: id => files.has(id), localFilePath: id => 'save/' + id,
            localFileDirectoryPath: () => 'save',
            cleanBackup() { if (full) throw Error('EIO'); }
        },
        require: name => name === 'path' ? path.posix : {
            existsSync: key => key === 'save' || files.has(key), readFileSync: key => files.get(key),
            writeFileSync: (key, text) => { if (full) throw Error('ENOSPC'); files.set(key, text); }
        },
        OmoriHost: {
            exists: key => fs.existsSync(path.join(root, key)),
            saveModified: p => times.get(Number(p.slice(5))) || 0,
            saveFingerprint: p => {
                const bytes = files.get(Number(p.slice(5)));
                return bytes === undefined ? null : createHash('sha256').update(bytes).digest('base64');
            },
            readText: p => p === 'data/Map096.json' ? source(p) : null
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
    assert.equal(ctx.StorageManager.cleanBackup(1), false);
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

test('MV and OMORI restore playable slots, reject damaged game objects and preserve quest data on failure', () => {
    const {ctx, read, files, set, times} = fixture();
    ctx.$dataSystem = JSON.parse(source('data/System.json'));
    ctx.PluginManager = {parameters: () => ({})};
    ctx.Utils = {isOptionValid: () => false};
    Object.assign(ctx.ImageManager, {isObjectCharacter: () => false, clearRequest() {}});
    ctx.Graphics.frameCount = 1;
    ctx.console.error = () => {};
    ctx.StorageManager.isLocalMode = () => true;
    ctx.StorageManager.remove = id => files.delete(id);
    const managers = source('js/rpg_managers.js');
    const core = source('js/rpg_core.js');
    read(core.slice(core.indexOf('function JsonEx()'), core.indexOf('function Decrypter()')));
    read(source('js/rpg_objects.js'));
    for (const name of ['createGameObjects', 'makeSaveContents', 'extractSaveContents', 'loadGame', 'isThisGameFile']) {
        const start = managers.indexOf('DataManager.' + name + ' = function(');
        read(managers.slice(start, managers.indexOf('\n};', start) + 3));
    }
    read(source('js/plugins/Liquid_EventData.js'));
    const filters = source('js/plugins/FilterController.js');
    read(filters.slice(filters.indexOf('var extractSaveContents = DataManager.'), filters.indexOf('function strMapToArray')));
    const tremble = source('js/plugins/fuku_EventTremble.js');
    read(tremble.slice(tremble.indexOf('var dm_extractSaveContents='), tremble.indexOf('var hook_screenX')));
    const fixes = 'js/plugins/GTP_OmoriFixes.js';
    const plugin = transform(fixes, source(fixes));
    const load = plugin.slice(plugin.indexOf('static loadGameWithoutRescue('), plugin.indexOf('static setupNewGame()'));
    read('DataManager.loadGameWithoutRescue = function ' + load.replace('static ', ''));
    read(plugin.slice(plugin.indexOf('_old_loadGameWithoutRescue ='), plugin.indexOf('DataManager.loadSavefileInfo = function (savefileId)')));
    read('Game_System.prototype.initMessageFontSettings = function() {};');
    ctx.OmoriPersistence.install();
    read(`DataManager.createGameObjects();
        $gameMap._mapId = 99;
        $gameMap._events[6] = Object.assign(Object.create(Game_Event.prototype), {_mapId: 99, _eventId: 6});
        $gameSystem._versionId = $dataSystem.versionId;
        $gameSystem._framesOnSave = 123;
        $gameVariables.setValue(16, 6);
        $eventData.addCategory('eventcon');
        $eventData.setValueExt('eventcon', 99, 6, ['quest', 1]);`);
    const saved = read('JsonEx.stringify(DataManager.makeSaveContents())');
    const preview = slotPreview();
    set(0, JSON.stringify([null, preview, preview]));
    set(1, saved);
    ctx.DataManager._lastAccessedId = 2;
    read("$eventData.setValueExt('eventcon', 99, 6, ['quest', 2]);");
    const live = [ctx.$gameParty, ctx.$gamePlayer, ctx.$gameMap, ctx.$eventData];
    const broken = JSON.parse(saved);
    delete broken.player;
    set(44, JSON.stringify(broken));
    const checkpoint = files.get(44);
    const yin = transform('js/plugins/YIN_OmoriFixes.js', source('js/plugins/YIN_OmoriFixes.js'));
    let target;
    ctx.Scene_Boot = class {start() {target = 'title';} fadeOutAll() {}};
    ctx.SceneManager.goto = scene => {target = scene; ctx.SceneManager._nextScene = new scene();};
    read(yin.slice(yin.indexOf('var yin_titlecrashload_initialize ='), yin.indexOf('// Cursor on continue')));
    new ctx.Scene_Boot().start();
    assert.equal(target, 'title');
    assert.equal(files.get(44), checkpoint);
    const noVehicles = JSON.parse(saved);
    noVehicles.map._vehicles = null;
    set(44, JSON.stringify(noVehicles));
    const damagedCheckpoint = files.get(44);
    new ctx.Scene_Boot().start();
    assert.equal(target, 'title');
    assert.equal(files.get(44), damagedCheckpoint);
    const truncated = JSON.parse(saved);
    truncated.map._vehicles['@a'].pop(); // An incomplete table still contains only valid Game_Vehicle objects.
    set(44, JSON.stringify(truncated));
    assert.throws(() => read(`(() => {
        const before = $gameMap, slot = JsonEx.parse(StorageManager.load(44));
        try {
            $gameMap = slot.map;
            $gameMap.roundXWithDirection = x => x;
            $gameMap.roundYWithDirection = y => y;
            slot.player.getOnVehicle();
        } finally { $gameMap = before; }
    })()`), /pos/);
    new ctx.Scene_Boot().start();
    assert.equal(target, 'title');
    assert.equal(ctx.StorageManager.load(44), JSON.stringify(truncated));
    for (const damage of [
        () => '{',
        data => { delete data.player; },
        data => { data.map._mapId = 9999; },
        data => { data.map._events['@a'][6] = {}; },
        data => { data.map._vehicles['@a'].splice(0); },
        data => { data.map._commonEvents = null; },
        data => { data.player._followers = null; },
        data => { data.player._followers._data = []; },
        data => { data.player._followers._data['@a'][0] = null; },
        data => { data.eventData = {}; },
        data => { data._map_filterConArray = 12; } // An alias throws after replacing the globals.
    ]) {
        const contents = JSON.parse(saved);
        set(2, damage(contents) || JSON.stringify(contents));
        assert.equal(ctx.DataManager.loadGame(2), false);
        assert.equal(ctx.DataManager._lastAccessedId, 2);
        [ctx.$gameParty, ctx.$gamePlayer, ctx.$gameMap, ctx.$eventData].forEach((object, i) => assert.equal(object, live[i]));
        assert.equal(read("$eventData.valueExt('eventcon', 99, 6)[1]"), 2);
    }
    assert.equal(ctx.DataManager.loadGame(1), true);
    assert.equal(ctx.$gamePlayer.isTransferring(), false);
    assert.equal(ctx.$gameMap.event(6).eventId(), 6);
    assert.equal(ctx.$gameVariables.value(16), 6);
    assert.equal(read("$eventData.valueExt('eventcon', 99, 6)[1]"), 1);
    const legacy = JSON.parse(saved);
    delete legacy.eventData;
    delete legacy.selfVariables;
    // A save written before a pending transfer finishes has no active map yet.
    legacy.map._mapId = 0;
    legacy.player._transferring = true;
    legacy.player._newMapId = 99;
    set(2, JSON.stringify(legacy));
    assert.equal(ctx.DataManager.loadGame(2), true);
    assert.equal(ctx.$gamePlayer.newMapId(), 99);
    assert.equal(ctx.$eventData.hasCategory('eventcon'), false);
    assert.equal(ctx.$gameSelfVariables.value([99, 6]), 0);

    // A save can still fail in a plugin or a later scene initializer after deserialization.
    // Such a checkpoint stays on disk and even a failed Scene_Map teardown cannot trap boot.
    set(44, saved);
    const previous = ctx.$gameParty;
    const oldFrame = ctx.Graphics.frameCount;
    new ctx.Scene_Boot().start();
    assert.equal(target, ctx.Scene_Map);
    const partial = ctx.SceneManager._nextScene;
    ctx.SceneManager._scene = partial;
    ctx.SceneManager.catchException(Error('map plugin could not initialize'));
    assert.equal(target, ctx.Scene_OmoriTitleScreen);
    assert.equal(ctx.SceneManager._scene, null);
    assert.equal(partial.released, true);
    assert.equal(ctx.$gameParty, previous);
    assert.equal(ctx.Graphics.frameCount, oldFrame);
    assert.ok(files.has(44));
    assert.ok(files.has(1));
    assert.throws(() => ctx.SceneManager.catchException(Error('unrelated engine error')), /unrelated engine error/);

    new ctx.Scene_Boot().start();
    const loading = ctx.SceneManager._scene = ctx.SceneManager._nextScene;
    assert.equal(ctx.OmoriPersistence.failSaveMap(partial, Error('obsolete map request')), false);
    assert.equal(ctx.OmoriPersistence.failSaveMap(loading, Error('could not read checkpoint map')), true);
    assert.equal(target, ctx.Scene_OmoriTitleScreen);
    assert.equal(loading.released, true);
    assert.equal(ctx.$gameParty, previous);
    assert.equal(ctx.StorageManager.load(44), saved);

    new ctx.Scene_Boot().start();
    assert.equal(target, ctx.Scene_Map);
    assert.equal(ctx.Graphics.frameCount, 123);
    assert.ok(files.has(44));
    const resumed = ctx.SceneManager._scene = ctx.SceneManager._nextScene;
    resumed.start();
    ctx.SceneManager.updateScene();
    ctx.Graphics.render(resumed);
    assert.ok(!files.has(44));
    assert.equal(read("$eventData.valueExt('eventcon', 99, 6)[1]"), 1);

    // Older manual progress dated ahead by a clock adjustment cannot suppress the checkpoint.
    // Even a matching fingerprint in a malformed manual save cannot suppress it.
    set(44, saved);
    times.set(44, 200);
    times.set(1, 202);
    const malformed = read('OmoriPersistence.tagSaveContents(2, JsonEx.parse(StorageManager.load(44)))');
    delete malformed.player;
    set(2, ctx.JsonEx.stringify(malformed));
    times.set(2, 203);
    const liveParty = ctx.$gameParty;
    new ctx.Scene_Boot().start();
    assert.equal(target, ctx.Scene_Map);
    assert.ok(files.has(44));
    ctx.StorageManager.remove = () => { throw Error('read-only save directory'); };
    ctx.OmoriHost.renameSave = () => false;
    const replayed = ctx.SceneManager._scene = ctx.SceneManager._nextScene;
    const resumedParty = ctx.$gameParty;
    replayed.start();
    ctx.SceneManager.updateScene();
    ctx.Graphics.render(replayed);
    // Unlink and rename both failed, but this checkpoint is already playable.
    assert.equal(target, ctx.Scene_Map);
    assert.equal(ctx.SceneManager._scene, replayed);
    assert.notEqual(resumedParty, liveParty);
    assert.equal(ctx.$gameParty, resumedParty);
    assert.equal(ctx.OmoriPersistence.isLoadingSaveScene(replayed), false);
    assert.equal(ctx.StorageManager.load(44), saved);

    // A later manual save supersedes the retained copy even when the device clock went back.
    read('$gameVariables.setValue(16, 7);');
    const latest = read('JsonEx.stringify(OmoriPersistence.tagSaveContents(1, DataManager.makeSaveContents()))');
    set(1, latest);
    times.set(1, 190);
    new ctx.Scene_Boot().start();
    assert.equal(target, 'title');
    assert.equal(ctx.StorageManager.load(44), saved);
    assert.equal(ctx.StorageManager.load(1), latest);

    // Markers for an earlier checkpoint cannot suppress a new visit to the same event.
    const fresh = read('JsonEx.stringify(OmoriPersistence.tagSaveContents(44, JsonEx.parse(StorageManager.load(44))))');
    set(44, fresh);
    new ctx.Scene_Boot().start();
    assert.equal(target, ctx.Scene_Map);
});

function ordinaryLoadFixture() {
    const state = fixture();
    const {ctx, read, files} = state;
    const liveParty = {}, liveMap = {}, liveTiles = {}, work = [];
    const controls = {followerControl: true, followerControlId: 2, followerStop: true, followerCollision: true};
    Object.assign(ctx, {$gameParty: liveParty, $dataMap: liveMap, Graphics: {frameCount: 50, render() {this._rendered = true;}},
        Playtime_Manager: {accumulator: 10}, EXA: {FC: {...controls}},
        SoundManager: {playLoad() {}, playBuzzer() {work.push('buzzer');}}});
    Object.assign(ctx.AudioManager, {saveBgm: () => 'old bgm', saveBgs: () => 'old bgs',
        replayBgm(value) {work.push(value);}, replayBgs(value) {work.push(value);}});
    Object.assign(ctx.DataManager, {_lastAccessedId: 1, _tempTiledData: liveTiles});
    ctx.ImageManager.clearRequest = () => work.push('clear');
    ctx.Scene_Base = class {terminate() {}};
    ctx.Scene_OmoriFile = class {
        constructor() {
            this._canLoad = true;
            this._canSave = false;
            this._promptWindow = {close() {}, deactivate() {}};
        }
        savefileId() {return 2;}
        fadeOutAll() {}
        fadeSpeed() {return 12;}
        start() {this.active = true;}
        startFadeIn() {this.visible = true;}
        setup(save, load) {this._canSave = save; this._canLoad = load;}
    };
    ctx.SceneManager._stack = [ctx.Scene_OmoriTitleScreen];
    ctx.SceneManager.goto = function (type) {this._nextScene = new type();};
    const original = 'js/plugins/Omori Save & Load.js';
    const file = transform(original, source(original));
    for (const method of ['loadGame', 'terminate']) {
        const start = file.indexOf('Scene_OmoriFile.prototype.' + method + ' = function(');
        read(file.slice(start, file.indexOf('\n};', start) + 3));
    }
    let loadError;
    ctx.DataManager.loadGame = id => {
        ctx.$gameParty = {id};
        ctx.DataManager._lastAccessedId = id;
        ctx.$gameSystem = {versionId: () => 1, onAfterLoad() {
            ctx.Graphics.frameCount = 200;
            ctx.Playtime_Manager.accumulator = 100;
            ctx.EXA.FC.followerControl = false;
            if (loadError) throw loadError;
        }};
        return true;
    };
    ctx.$dataSystem.versionId = 1;
    files.set(2, 'original bytes');
    return {...state, liveParty, liveMap, liveTiles, work, controls, failLoad(error) {loadError = error;}};
}

test('ordinary loads restore the previous session and file menu on setup or map retry failure', () => {
    const {ctx, files, liveParty, liveMap, liveTiles, work, controls, failLoad} = ordinaryLoadFixture();
    failLoad(Error('late load hook'));
    ctx.OmoriPersistence.install();
    const menu = ctx.SceneManager._scene = new ctx.Scene_OmoriFile();
    menu.loadGame();
    assert.equal(menu._loadSuccess, true);
    try { menu.terminate(); } catch (error) { ctx.SceneManager.catchException(error); }
    assert.equal(ctx.SceneManager._scene, menu);
    assert.equal(ctx.SceneManager._nextScene, null);
    assert.equal(menu._canSelect, true);
    assert.equal(menu.active, true);
    assert.equal(menu.visible, true);
    assert.equal(ctx.$gameParty, liveParty);
    assert.equal(ctx.Graphics.frameCount, 50);
    assert.equal(ctx.Playtime_Manager.accumulator, 10);
    assert.deepEqual(ctx.EXA.FC, controls);

    failLoad();
    menu.loadGame();
    menu.terminate();
    const brokenMapScene = ctx.SceneManager._scene = ctx.SceneManager._nextScene;
    ctx.SceneManager._nextScene = null;
    ctx.SceneManager._stack = [];
    ctx.$dataMap = {};
    ctx.DataManager._tempTiledData = {};
    assert.equal(ctx.OmoriPersistence.failSaveMap(menu, Error('obsolete map request')), false);
    assert.equal(ctx.OmoriPersistence.failSaveMap(brokenMapScene, Error('map retries exhausted')), true);
    assert.equal(brokenMapScene.released, true);
    assert.equal(ctx.SceneManager._scene, null);
    assert.ok(ctx.SceneManager._nextScene instanceof ctx.Scene_OmoriFile);
    assert.equal(ctx.SceneManager._nextScene._canLoad, true);
    assert.equal(ctx.SceneManager._nextScene._canSave, false);
    assert.deepEqual(ctx.SceneManager._stack, [ctx.Scene_OmoriTitleScreen]);
    assert.equal(ctx.$gameParty, liveParty);
    assert.equal(ctx.$dataMap, liveMap);
    assert.equal(ctx.DataManager._tempTiledData, liveTiles);
    assert.equal(ctx.DataManager._lastAccessedId, 1);
    assert.deepEqual(ctx.EXA.FC, controls);
    assert.equal(files.get(2), 'original bytes');
    assert.deepEqual(work, ['old bgm', 'old bgs', 'buzzer', 'old bgm', 'old bgs', 'clear', 'buzzer']);
    assert.throws(() => ctx.SceneManager.catchException(Error('other error')), /other error/);
});

test('loads follow a transfer queued by the saved event until the destination either draws or fails', () => {
    const transfer = JSON.parse(source('data/Map015.json')).events[104].pages
        .flatMap(page => page.list).find(command => command.code === 201);
    assert.equal(transfer.parameters[1], 19);
    for (const id of [2, 44]) {
        for (const fail of [true, false]) {
            const {ctx, files, read, liveParty, liveMap, liveTiles} = ordinaryLoadFixture();
            read(source('js/rpg_objects.js'));
            const install = (file, method) => {
                const script = source(file);
                const start = script.indexOf(method + ' = function(');
                read(script.slice(start, script.indexOf('\n};', start) + 3));
            };
            install('js/rpg_managers.js', 'SceneManager.changeScene');
            install('js/rpg_scenes.js', 'Scene_Map.prototype.updateTransferPlayer');
            Object.assign(ctx.SceneManager, {isSceneChanging() {return !!this._nextScene;},
                isCurrentSceneBusy: () => false, onSceneCreate() {}});
            Object.assign(ctx.Scene_Map.prototype, {attachReservation() {}, terminate() {}});
            ctx.$gamePlayer = read('Object.create(Game_Player.prototype)');
            ctx.$gameMessage = {isBusy: () => false};
            ctx.Playtime_Manager.clear = () => {};
            ctx.StorageManager.remove = slot => files.delete(slot);
            if (id === 44) files.set(id, 'checkpoint bytes');
            const originalBytes = files.get(id);
            ctx.OmoriPersistence.install();
            if (id === 44) ctx.OmoriPersistence.resumeHangmanCheckpoint({fadeOutAll() {}});
            else {
                const menu = ctx.SceneManager._scene = new ctx.Scene_OmoriFile();
                menu.loadGame();
                menu.terminate();
            }
            const sourceMap = ctx.SceneManager._scene = ctx.SceneManager._nextScene;
            ctx.SceneManager._nextScene = null;
            ctx.$gameParty.inBattle = () => false;
            sourceMap.update = () => {
                const interpreter = new ctx.Game_Interpreter();
                interpreter._params = transfer.parameters;
                interpreter.command201();
                sourceMap.updateTransferPlayer();
            };
            ctx.SceneManager.updateScene();
            ctx.Graphics.render(sourceMap);
            const destination = ctx.SceneManager._nextScene;
            assert.ok(destination instanceof ctx.Scene_Map);
            assert.equal(ctx.$gamePlayer.newMapId(), 19);
            assert.equal(files.get(id), originalBytes);
            destination.create = () => {
                ctx.$dataMap = {id: 19};
                ctx.DataManager._tempTiledData = {layers: []};
                if (fail) throw Error('map 19 did not initialize');
            };
            try { ctx.SceneManager.changeScene(); } catch (error) { ctx.SceneManager.catchException(error); }
            if (fail) {
                assert.equal(destination.released, true);
                assert.equal(ctx.$gameParty, liveParty);
                assert.equal(ctx.$dataMap, liveMap);
                assert.equal(ctx.DataManager._tempTiledData, liveTiles);
                assert.deepEqual(ctx.SceneManager._stack, [ctx.Scene_OmoriTitleScreen]);
                assert.ok(ctx.SceneManager._nextScene instanceof (id === 44 ? ctx.Scene_OmoriTitleScreen : ctx.Scene_OmoriFile));
                assert.equal(files.get(id), originalBytes);
            } else {
                ctx.Graphics.render(destination);
                assert.equal(files.get(id), originalBytes, 'destination must update first');
                ctx.SceneManager.updateScene();
                ctx.Graphics.render(destination);
                assert.equal(files.has(id), id !== 44);
                assert.equal(ctx.$gameParty.id, id);
                assert.throws(() => ctx.SceneManager.catchException(Error('later error')), /later error/);
            }
        }
    }
});

function attachAndroidFiles(ctx, read, files) {
    ctx.OmoriHost.gameLanguage = () => 'sc';
    ctx.OmoriHost.exists = key => key === 'save' || files.has(key) || fs.existsSync(path.join(root, key));
    ctx.OmoriHost.readText = key => files.get(key) || null;
    ctx.OmoriHost.writeSave = (key, value) => {files.set(key, value); return true;};
    ctx.Utils = {};
    ctx.OmoriLanguageGame = {install() {}};
    ctx.console.error = () => {};
    read(source('android/port/runtime.js'));
    ctx.OmoriAndroid.install([]);
}

test('a checkpoint waits for the restored excavation timer to receive its remote event page', async () => {
    const commands = JSON.parse(source('data/Map109.json')).events[2].pages[1].list;
    const index = commands.findIndex(command => command.code === 356 && command.parameters[0].startsWith('CallEvent '));
    assert.ok(index >= 0);
    for (const result of ['loaded', 'failed', 'page changed']) {
        const {ctx, files, read} = ordinaryLoadFixture();
        attachAndroidFiles(ctx, read, files);
        read(source('js/rpg_objects.js'));
        read('Game_Interpreter.requestImages = function() {};');
        const file = 'js/plugins/YEP_CallEvent.js';
        read(transform(file, source(file)));
        ctx.ResourceHandler = {};
        const core = transform('js/rpg_core.js', source('js/rpg_core.js'));
        read(core.slice(core.indexOf('ResourceHandler._reloaders = [];')));
        ctx.ResourceHandler._defaultRetryInterval = [];
        const interpreter = new ctx.Game_Interpreter();
        const activeEvent = {_interpreter: interpreter};
        ctx.$gameMap = {mapId: () => 109, _events: [null, activeEvent], _commonEvents: []};
        ctx.$gameTroop = {};
        interpreter.setup(commands, 2);
        interpreter._index = index;
        let finish;
        ctx.fetch = url => {
            assert.equal(url, '/data/Map108.json');
            return new Promise(resolve => {finish = resolve;});
        };
        ctx.Playtime_Manager.clear = () => {};
        files.set(44, 'saved timer');
        ctx.StorageManager.remove = id => files.delete(id);
        ctx.OmoriPersistence.install();
        ctx.OmoriPersistence.resumeHangmanCheckpoint({fadeOutAll() {}});
        const map = ctx.SceneManager._scene = ctx.SceneManager._nextScene;
        ctx.SceneManager._nextScene = null;
        map.update = () => {if (activeEvent._interpreter) interpreter.executeCommand();};
        ctx.SceneManager.updateScene();
        ctx.Graphics.render(map);
        assert.equal(files.get(44), 'saved timer');
        if (result === 'page changed') activeEvent._interpreter = null;
        finish(result === 'loaded' ? {ok: true, text: () => source('data/Map108.json')} : {ok: false, status: 503});
        await new Promise(resolve => setImmediate(resolve));
        if (result !== 'page changed') {
            ctx.Graphics.render(map);
            assert.equal(files.get(44), 'saved timer', 'the interpreter must receive its page first');
        }
        try { ctx.SceneManager.updateScene(); } catch (error) { ctx.SceneManager.catchException(error); }
        if (result === 'failed') {
            assert.ok(ctx.SceneManager._nextScene instanceof ctx.Scene_OmoriTitleScreen);
            assert.equal(files.get(44), 'saved timer');
            assert.equal(ctx.ResourceHandler.exists(), false);
        } else {
            ctx.Graphics.render(map);
            assert.equal(files.has(44), false);
            if (result === 'loaded') assert.ok(interpreter._childInterpreter);
        }
    }
});

test('a failed restored event cannot change the title, unlock a cutscene or leave an ending letter', () => {
    const {ctx, read, files} = ordinaryLoadFixture();
    attachAndroidFiles(ctx, read, files);
    ctx.StorageManager.localFileDirectoryPath = () => '/save/';
    const fs = ctx.require('fs');
    const title = 'save/TITLEDATA', cutscenes = 'save/CUTSCENE.json', letter = 'save/___for_SUNNY___.txt';
    files.set(title, '448');
    files.set(cutscenes, '{"pluto":true}');
    ctx.Permanent_Manager.load();
    const fixes = 'js/plugins/GTP_OmoriFixes.js';
    const plugin = transform(fixes, source(fixes));
    ctx.$ = ctx.Gamefall.OmoriFixes;
    read(plugin.match(/\$\.Print_Something_Txt = function\(\) \{[\s\S]*?\r?\n\t\}/)[0]);
    const yin = source('js/plugins/YIN_OmoriFixes.js');
    const write = yin.indexOf('DataManager.writeToFile = function(');
    read(yin.slice(write, yin.indexOf('\n}', write) + 2));
    const force = plugin.indexOf('static forceWriteToFile(');
    read('DataManager.forceWriteToFile = function ' + plugin.slice(force + 7, plugin.indexOf('\n\t\t}', force) + 4));
    const car = JSON.parse(source('data/Map013.json')).events[83].pages[0].list;
    const boss = JSON.parse(source('data/Map126.json')).events[1].pages[5].list;
    const script = (commands, pattern) => commands.find(c => c.code === 355 && pattern.test(c.parameters[0])).parameters[0];
    const events = [script(car, /forceWriteToFile/), script(car, /Print_Something_Txt/), script(boss, /addCutscene/)];
    let playerName = 'SUNNY';
    ctx.$gameActors = {actor: () => ({name: () => playerName})};
    ctx.OmoriPersistence.install();
    for (const fail of [true, false]) {
        const menu = ctx.SceneManager._scene = new ctx.Scene_OmoriFile();
        menu.loadGame();
        menu.terminate();
        const map = ctx.SceneManager._scene = ctx.SceneManager._nextScene;
        ctx.SceneManager._nextScene = null;
        playerName = 'SUNNY';
        map.update = () => events.forEach(line => read(line));
        ctx.SceneManager.updateScene();
        assert.equal(fs.readFileSync(title), '0');
        assert.equal(fs.existsSync(letter), true);
        assert.equal(ctx.Permanent_Manager.isCutsceneSkippable('space_ex_boyfriend'), true);
        assert.equal(files.get(title), '448');
        assert.equal(files.has(letter), false);
        assert.deepEqual(JSON.parse(files.get(cutscenes)), {pluto: true});
        if (fail) {
            ctx.SceneManager.catchException(Error('could not finish map setup'));
            assert.equal(ctx.Permanent_Manager.isCutsceneSkippable('space_ex_boyfriend'), false);
            assert.equal(fs.readFileSync(title), '448');
            assert.equal(fs.existsSync(letter), false);
        } else {
            playerName = 'KEL';
            ctx.Graphics.render(map);
            assert.equal(files.get(title), '0');
            assert.ok(files.get(letter).length > 100);
            assert.equal(files.has('save/___for_KEL___.txt'), false);
            assert.deepEqual(JSON.parse(files.get(cutscenes)), {pluto: true, space_ex_boyfriend: true});
        }
    }
});

test('a saved child event failing during the first map update discards its movie and restores the previous session', () => {
    const {ctx, files, read, liveParty} = ordinaryLoadFixture();
    const objects = source('js/rpg_objects.js');
    read('function Game_Interpreter() {}\n' + ['updateChild', 'command355', 'currentCommand', 'nextEventCode'].map(method => {
        const start = objects.indexOf('Game_Interpreter.prototype.' + method + ' = function(');
        return objects.slice(start, objects.indexOf('\n};', start) + 3);
    }).join('\n'));
    const pages = JSON.parse(source('data/Map005.json')).events[128].pages;
    const list = pages.find(page => page.list.some(command => command.code === 355 &&
        command.parameters[0].includes("newVideo('whitespace_something.webm'"))).list;
    const movieIndex = list.findIndex(command => command.code === 355 &&
        command.parameters[0].includes("newVideo('whitespace_something.webm'"));
    const playing = new Map(), discarded = [], cancelled = [];
    ctx.OmoriAndroid = {cancelMapLoad(scene) {cancelled.push(scene);}};
    ctx.ysp = {VideoPlayer: {
        newVideo(name, id) {playing.set(id, {name, scene: ctx.SceneManager._scene});},
        playVideoById(id) {playing.get(id).playing = true;}
    }};
    ctx.OmoriAndroidMedia = {discardScene(scene) {
        discarded.push(scene);
        for (const [id, movie] of playing) if (movie.scene === scene) playing.delete(id);
    }};
    ctx.Scene_Map.prototype.update = function () {
        if (this.intro) this.intro.command355();
        this.interpreter.updateChild();
    };
    ctx.OmoriPersistence.install();

    function enterSavedMap() {
        const menu = ctx.SceneManager._scene = new ctx.Scene_OmoriFile();
        menu.loadGame();
        menu.terminate();
        const map = ctx.SceneManager._scene = ctx.SceneManager._nextScene;
        ctx.SceneManager._nextScene = null;
        map.interpreter = new ctx.Game_Interpreter();
        map.start();
        ctx.SceneManager._sceneStarted = true;
        return map;
    }

    const broken = enterSavedMap();
    broken.intro = new ctx.Game_Interpreter();
    broken.intro._list = list;
    broken.intro._index = movieIndex;
    broken.interpreter._childInterpreter = {};
    try { ctx.SceneManager.updateScene(); } catch (error) {
        assert.deepEqual(playing.get(1), {name: 'whitespace_something.webm', scene: broken, playing: true});
        ctx.SceneManager.catchException(error);
    }
    assert.ok(ctx.SceneManager._nextScene instanceof ctx.Scene_OmoriFile);
    assert.equal(broken.released, true);
    assert.deepEqual(cancelled, [broken]);
    assert.deepEqual(discarded, [broken]);
    assert.equal(playing.size, 0);
    assert.equal(ctx.$gameParty, liveParty);
    assert.equal(files.get(2), 'original bytes');

    const healthy = enterSavedMap();
    ctx.SceneManager.updateScene();
    ctx.Graphics.render(healthy);
    assert.equal(ctx.$gameParty.id, 2);
    assert.throws(() => ctx.SceneManager.catchException(Error('later error')), /later error/);
    assert.equal(ctx.SceneManager._scene, healthy);
});

function useGameRenderer(ctx, read) {
    let contextLost = false;
    const renderer = {
        gl: {isContextLost: () => contextLost}, emit() {}, bindRenderTexture() {},
        currentRenderer: {start() {}, flush() {}}, textureGC: {update() {}}
    };
    Object.assign(ctx.Graphics, {_renderer: renderer, _restoreContext() {}, _skipCount: 0, _maxSkip: 0});
    ctx.WebGLRenderer = {prototype: renderer};
    const pixi = source('js/libs/pixi.js');
    const draw = pixi.indexOf('WebGLRenderer.prototype.render = function render(');
    read(pixi.slice(draw, pixi.indexOf('\n    };', draw) + 7));
    const engine = source('js/plugins/GTP_OmoriFixes.js');
    const present = engine.indexOf('static render(stage) {');
    read('Graphics.render = function ' + engine.slice(present + 'static '.length, engine.indexOf('\n\t\t}', present) + 4));
    return {setContextLost(value) {contextLost = value;}};
}

test('an ordinary load rolls back a failed first draw after the WebGL context returns', () => {
    const {ctx, files, read, liveParty, liveMap} = ordinaryLoadFixture();
    const renderer = useGameRenderer(ctx, read);
    ctx.OmoriPersistence.install();
    function enterSavedMap(draw) {
        const menu = ctx.SceneManager._scene = new ctx.Scene_OmoriFile();
        menu.loadGame();
        menu.terminate();
        const map = ctx.SceneManager._scene = ctx.SceneManager._nextScene;
        ctx.SceneManager._nextScene = null;
        map.updateTransform = () => {};
        map.renderWebGL = draw;
        map.start();
        ctx.SceneManager.updateScene();
        return map;
    }

    const broken = enterSavedMap(() => {throw Error('could not draw the restored map');});
    renderer.setContextLost(true);
    ctx.Graphics.render(broken);
    assert.equal(ctx.Graphics._rendered, true, 'OMORI marks the frame even when Pixi cannot draw');
    assert.equal(ctx.$gameParty.id, 2);
    renderer.setContextLost(false);
    ctx.Graphics.render(broken);
    assert.equal(ctx.SceneManager._scene, null);
    assert.ok(ctx.SceneManager._nextScene instanceof ctx.Scene_OmoriFile);
    assert.equal(broken.released, true);
    assert.equal(ctx.$gameParty, liveParty);
    assert.equal(ctx.$dataMap, liveMap);
    assert.equal(files.get(2), 'original bytes');

    let drawn = 0;
    const healthy = enterSavedMap(() => {drawn++;});
    ctx.Graphics.render(healthy);
    assert.equal(drawn, 1);
    assert.equal(ctx.$gameParty.id, 2);
    healthy.renderWebGL = () => {throw Error('later draw error');};
    assert.throws(() => ctx.Graphics.render(healthy), /later draw error/);
    assert.equal(ctx.SceneManager._scene, healthy);
});

test('a broken destination tileset abandons a pending load and cannot poison later image loads', () => {
    const {ctx, files, read, liveParty} = ordinaryLoadFixture();
    const filename = 'js/rpg_core.js';
    const core = transform(filename, source(filename));
    const slice = name => {
        const start = core.indexOf(name);
        return core.slice(start, core.indexOf('\n};', start) + 3);
    };
    read(core.slice(core.indexOf('function ResourceHandler()')));
    for (const method of ['isReady', 'isRequestOnly', '_onError', '_requestImage']) {
        read(slice('Bitmap.prototype.' + method + ' = function('));
    }
    const timers = new Map();
    let requests = 0, lastTimer = 0;
    Object.assign(ctx, {
        setTimeout(callback) {timers.set(++lastTimer, callback); return lastTimer;},
        clearTimeout(id) {timers.delete(id);},
        Image: class {
            listeners = new Map();
            set src(url) {requests++;}
            addEventListener(type, handler) {this.listeners.set(type, handler);}
            removeEventListener(type, handler) {
                if (this.listeners.get(type) === handler) this.listeners.delete(type);
            }
            fail() {this.listeners.get('error')?.();}
        },
        Decrypter: {checkImgIgnore: () => false, hasEncryptedImages: false}
    });
    Object.assign(ctx.Bitmap, {_reuseImages: []});
    Object.assign(ctx.Bitmap.prototype, {_onLoad() {}, removeLoadListeners() {this._image.listeners.clear();}});
    Object.assign(ctx.Graphics, {printLoadingError(url) {this.loadingError = url;}});
    ctx.SceneManager.stop = function () {this._stopped = true;};
    ctx.OmoriPersistence.install();

    const cache = ctx.ImageManager._imageCache._items;
    function bitmap(url) {
        const image = new ctx.Bitmap();
        image._decodeAfterRequest = true;
        image._requestImage(url);
        cache[url] = {bitmap: image};
        return image;
    }
    function beginLoad() {
        const menu = ctx.SceneManager._scene = new ctx.Scene_OmoriFile();
        menu.loadGame();
        menu.terminate();
        ctx.SceneManager._scene = ctx.SceneManager._nextScene;
        ctx.SceneManager._nextScene = null;
    }
    const retained = bitmap('img/system/Window.png');
    retained._loadingState = 'loaded';
    const previousPending = bitmap('img/system/IconSet.png');
    beginLoad();
    const roof = 'img/tilesets/DW_SnowForest.png';
    const failed = bitmap(roof);
    const start = requests;
    for (let i = 0; i < 3; i++) {
        failed._image.fail();
        const retry = timers.get(lastTimer);
        timers.delete(lastTimer);
        retry();
    }
    assert.equal(requests - start, 3);
    const abandoned = bitmap('img/tilesets/DW_Otherworld.png');
    abandoned._image.fail();
    const stale = timers.get(lastTimer);
    assert.ok(stale);

    failed._image.fail();
    assert.equal(ctx.SceneManager._scene, null);
    assert.ok(ctx.SceneManager._nextScene instanceof ctx.Scene_OmoriFile);
    assert.equal(ctx.$gameParty, liveParty);
    assert.equal(files.get(2), 'original bytes');
    assert.equal(ctx.ResourceHandler.exists(), false);
    assert.equal(ctx.SceneManager._stopped, undefined);
    assert.equal(cache[roof], undefined);
    assert.equal(cache['img/tilesets/DW_Otherworld.png'], undefined);
    assert.equal(cache['img/system/Window.png'].bitmap, retained);
    assert.equal(cache['img/system/IconSet.png'].bitmap, previousPending);
    assert.equal(timers.size, 0);
    const after = requests;
    stale();
    assert.equal(requests, after, 'an abandoned queued retry cannot reopen the error');

    beginLoad();
    const replacement = bitmap(roof);
    assert.notEqual(replacement, failed);
    replacement._loadingState = 'loaded';
    const loadedMap = ctx.SceneManager._scene;
    loadedMap.start();
    ctx.SceneManager.updateScene();
    ctx.Graphics.render(loadedMap);
    // An image requested during ordinary active gameplay still offers Retry.
    ctx.ResourceHandler._defaultRetryInterval = [];
    const gameplayImage = 'img/pictures/QA-gameplay.png';
    bitmap(gameplayImage)._image.fail();
    assert.equal(ctx.SceneManager._scene, loadedMap);
    assert.equal(ctx.SceneManager._stopped, true);
    assert.equal(ctx.ResourceHandler.exists(), true);
    assert.equal(ctx.Graphics.loadingError, gameplayImage);
});

test('a failed Toast Grave note restores the previous session and cancels the abandoned map audio', () => {
    const {ctx, files, read, liveParty} = ordinaryLoadFixture();
    const coreName = 'js/rpg_core.js';
    const core = transform(coreName, source(coreName));
    const pluginName = 'js/plugins/Aetherflow_PreloadEverything.js';
    const plugin = transform(pluginName, source(pluginName));
    const timers = [];
    const requests = [];
    Object.assign(ctx, {
        Aetherflow: {Param: {AudioCacheSize: 20000000}, Preload: {}},
        Utils: {generateRuntimeId: () => 1},
        Decrypter: {hasEncryptedAudio: false},
        setTimeout(callback) {timers.push(callback); return callback;},
        clearTimeout(callback) {
            const index = timers.indexOf(callback);
            if (index >= 0) timers.splice(index, 1);
        },
        XMLHttpRequest: class {
            open(method, url) {this.url = url;}
            send() {requests.push(this);}
            abort() {this.aborted = true; this.onerror();}
            respond(status) {this.status = status; this.response = new ArrayBuffer(16); this.onload();}
        }
    });
    Object.assign(ctx.AudioManager, {_path: 'audio/', _seBuffers: [], _staticBuffers: [], audioFileExt: () => '.ogg'});
    Object.assign(ctx.Graphics, {printLoadingError(url) {this.loadingError = url;}});
    ctx.SceneManager.stop = function () {this._stopped = true;};
    read(core.slice(core.indexOf('function ResourceHandler()')));
    read(core.slice(core.indexOf('function WebAudio()'), core.indexOf('function Html5Audio()')));
    ctx.WebAudio._initialized = true;
    ctx.WebAudio._context = {decodeAudioData(_, done) {done({duration: 1});}};
    ctx.WebAudio.prototype._readLoopComments = function () {};
    read(plugin.slice(plugin.indexOf('function AudioCache()'), plugin.indexOf('Aetherflow.Preload.DataManager_onLoad =')));
    const plugins = vm.runInNewContext(source('js/plugins.js') + '\n$plugins');
    const entries = JSON.parse(plugins.find(item => item.name === 'Aetherflow_PreloadEverything').parameters.PreloadMaps);
    const toastGrave = entries.map(entry => JSON.parse(entry)).find(map => map.MapId === '334');
    ctx.Aetherflow.Preload.MapContainers = [{MapId: 334, Audio: JSON.parse(toastGrave.Audio)}];
    ctx.$gameMap = {mapId: () => 334};
    const preload = plugin.indexOf('Scene_Map.prototype.preloadAssets =');
    read(plugin.slice(preload, plugin.indexOf('\n};', preload) + 3));
    ctx.OmoriPersistence.install();

    function loadSavedMap() {
        const menu = ctx.SceneManager._scene = new ctx.Scene_OmoriFile();
        menu.loadGame();
        menu.terminate();
        const map = ctx.SceneManager._scene = ctx.SceneManager._nextScene;
        ctx.SceneManager._nextScene = null;
        map.preloadAssets();
        return map;
    }
    const existing = ctx.AudioManager.reserveSe('SE_dig');
    const brokenMap = loadSavedMap();
    const note = 'audio/se/toast_C.ogg';
    const failed = requests.find(request => request.url === note);
    failed.respond(404);
    for (let attempt = 0; attempt < 3; attempt++) {
        timers.shift()();
        requests.at(-1).respond(404);
    }

    assert.equal(brokenMap.released, true);
    assert.ok(ctx.SceneManager._nextScene instanceof ctx.Scene_OmoriFile);
    assert.equal(ctx.$gameParty, liveParty);
    assert.equal(files.get(2), 'original bytes');
    assert.equal(ctx.ResourceHandler.exists(), false);
    assert.equal(ctx.AudioManager._cache.get(note), null);
    assert.equal(ctx.AudioManager._cache.get('audio/se/SE_dig.ogg'), existing);
    assert.ok(requests.filter(request => request.url !== note && request !== requests[0]).every(request => request.aborted));
    requests[0].respond(200);
    assert.equal(ctx.AudioManager.isReady(), true);

    const count = requests.length;
    const loadedMap = loadSavedMap();
    assert.equal(requests.length - count, 17);
    for (const request of requests.slice(count)) request.respond(200);
    assert.equal(ctx.AudioManager.isReady(), true);
    loadedMap.start();
    ctx.SceneManager.updateScene();
    ctx.Graphics.render(loadedMap);
    ctx.ResourceHandler._defaultRetryInterval = [];
    ctx.AudioManager.reserveSe('SE_light_match');
    requests.at(-1).respond(404);
    assert.equal(ctx.SceneManager._scene, loadedMap);
    assert.equal(ctx.ResourceHandler.exists(), true);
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
    ctx.LanguageManager.getMessageData = key => {
        assert.equal(key, 'XX_BLUE.Map_Display_Names');
        return {96: '辽阔森林'};
    };
    const json = read(`(()=>{
        const actor = Object.create(Game_Actor.prototype);
        Object.assign(actor,{_actorId:1,_level:9,_name:'OMORI',_characterName:'lead',_characterIndex:0,_faceName:'face',_faceIndex:0});
        const vars=new Game_Variables();vars._data[22]=1;vars._data[23]='PROLOGUE';
        const map=Object.create(Game_Map.prototype);map._mapId=96;
        return JsonEx.stringify({actors:{_data:[null,actor]},party:{_actors:[1]},variables:vars,map,system:{_playtime:123000}});
    })()`);
    set(1, json);
    const live = {sentinel: true};
    ctx.$gameParty = live;
    const valid = slotPreview('01_FA_OMORI_BATTLE', 42);
    valid.actorData.name = 'SUNNY';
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
        assert.equal(info[1].location, '辽阔森林');
        assert.equal(info[1].playtime, '00:02:03');
        assert.equal(info[1].timestamp, 8777);
        assert.equal(info[3], undefined);
        assert.equal(files.get(0), before);
    }
    set(0, JSON.stringify([null,null,valid]));
    assert.deepEqual(JSON.parse(JSON.stringify(ctx.DataManager.loadGlobalInfo()[2])), valid);
    times.set(2, 5000); // Updated slot survived, but the process died before the index was replaced.
    assert.equal(ctx.DataManager.loadGlobalInfo(2)[2].actorData.name, 'SUNNY');
    assert.equal(ctx.DataManager.loadGlobalInfo()[2].actorData.name, 'OMORI');
    assert.equal(ctx.DataManager.loadGlobalInfo()[2].timestamp, 5000);
    assert.equal(ctx.$gameParty, live);
    assert.equal(files.get(1), bytes);

    const withOverride = read(`(() => {
        const save = JsonEx.parse(${JSON.stringify(json)});
        save.map._mapId = 17;
        save.map._overrideDisplayName = 'A custom room';
        return JsonEx.stringify(save);
    })()`);
    set(1, withOverride);
    times.set(1, 8800);
    assert.equal(ctx.DataManager.loadGlobalInfo()[1].location, 'A custom room');
});

test('an interrupted save after a wall-clock rollback recovers its own preview and stays latest', () => {
    const {ctx, files, times, set, read} = fixture();
    const core = source('js/rpg_core.js');
    read(core.slice(core.indexOf('function JsonEx()'), core.indexOf('function Decrypter()')));
    read(source('js/rpg_objects.js'));
    const plugin = source('js/plugins/Omori Save & Load.js');
    read(plugin.slice(plugin.indexOf('Game_Actor.prototype.faceSaveLoad ='), plugin.indexOf('_TDS_.OmoriSaveLoad.DataManager_makeSavefileInfo')));
    const manager = transform('js/rpg_managers.js', source('js/rpg_managers.js'));
    for (const method of ['isThisGameFile', 'latestSavefileId', 'saveGameWithoutRescue']) {
        const start = manager.indexOf('DataManager.' + method + ' = function(');
        read(manager.slice(start, manager.indexOf('\n};', start) + 3));
    }
    ctx.StorageManager.isLocalMode = () => true;
    const contents = name => read(`(() => {
        const actor = Object.assign(Object.create(Game_Actor.prototype), {_actorId: 1, _name: '${name}', _level: 3});
        const map = Object.assign(Object.create(Game_Map.prototype), {_mapId: 96});
        return {actors: {_data: [null, actor]}, party: {_actors: [1]}, map, system: {_playtime: 70000},
            variables: new Game_Variables()};
    })()`);
    ctx.LanguageManager.getMessageData = () => ({96: 'VAST FOREST'});
    const legacy = slotPreview('01_OMORI_BATTLE', 5000);
    legacy.actorData.name = 'SUNNY';
    set(1, ctx.JsonEx.stringify(contents('SUNNY')));
    times.set(1, 5000);
    set(2, ctx.JsonEx.stringify(contents('OMORI')));
    times.set(2, 6000);
    set(0, JSON.stringify([null, legacy, slotPreview('01_OMORI_BATTLE', 6000)]));
    assert.equal(ctx.DataManager.latestSavefileId(), 2);
    assert.equal(ctx.DataManager.loadGlobalInfo()[1].actorData.name, 'SUNNY');

    ctx.Date = {now: () => 100};
    ctx.StorageManager.save = (id, json) => {set(id, json); times.set(id, 100);};
    ctx.DataManager.makeSaveContents = () => contents('OMORI');
    ctx.DataManager.makeSavefileInfo = () => slotPreview('01_OMORI_BATTLE', 100);
    ctx.DataManager.saveGlobalInfo = () => {throw Error('process interrupted during index write');};
    const oldIndex = files.get(0);
    assert.throws(() => ctx.DataManager.saveGameWithoutRescue(1), /process interrupted/);
    assert.equal(files.get(0), oldIndex);
    assert.equal(ctx.DataManager.loadGlobalInfo()[1].actorData.name, 'OMORI');
    assert.equal(ctx.DataManager.loadGlobalInfo()[1].timestamp, 6001);
    assert.equal(ctx.DataManager.latestSavefileId(), 1);

    ctx.DataManager.saveGlobalInfo = info => set(0, JSON.stringify(info));
    assert.equal(ctx.DataManager.saveGameWithoutRescue(2), true);
    const persisted = JSON.parse(ctx.StorageManager.load(0));
    assert.equal(persisted[1].timestamp, 6001);
    assert.equal(persisted[2].timestamp, 6002);
    assert.equal(persisted[2].omoriSaveFingerprint, ctx.OmoriHost.saveFingerprint('save/2'));
    const load = ctx.StorageManager.load;
    ctx.StorageManager.load = id => {
        assert.equal(id, 0, 'matching previews do not reopen slot payloads');
        return load(id);
    };
    assert.equal(ctx.DataManager.latestSavefileId(), 2);
});

test('Continue reserves and draws only existing portraits, retaining saves whose portrait cannot be recovered', () => {
    const {ctx, times, set, read} = fixture();
    const core = source('js/rpg_core.js');
    read(core.slice(core.indexOf('function JsonEx()'), core.indexOf('function Decrypter()')));
    read(source('js/rpg_objects.js'));
    const plugin = source('js/plugins/Omori Save & Load.js');
    read(plugin.slice(plugin.indexOf('Game_Actor.prototype.faceSaveLoad ='), plugin.indexOf('_TDS_.OmoriSaveLoad.DataManager_makeSavefileInfo')));
    const files = new Set(['img/faces/01_OMORI_BATTLE.png', 'img/characters/Atlas Variant.png']);
    ctx.OmoriHost.exists = key => files.has(key);
    ctx.AtlasManager = {hasAltasData: key => key === 'img/faces/Atlas Only.png'};
    ctx.$dataActors[5] = {id: 5};
    ctx.LanguageManager.getMessageData = key => ({
        'XX_BLUE.Map_Display_Names': {96: 'VAST FOREST'}, 'XX_BLUE.Chapter_Names': {},
        'XX_BLUE.Window_OmoriFileInformation': {refresh_contents_fontsize: 20, refresh_drawText_position: [0, 0]},
        'XX_BLUE.Omori_Save_Load': {file: {format: () => 'FILE'}, level: 'LEVEL', playtime: 'PLAYTIME', location: 'LOCATION'}
    }[key]);
    ctx.DataManager.convertNameToLanguage = (_type, label) => label;
    ctx.StorageManager.isLocalMode = () => true;
    ctx.Scene_Base = class {loadReservedBitmaps() {}};
    ctx.Window_OmoriFileInformation = class {};
    ctx.Window_Base = {_faceWidth: 144, _faceHeight: 144};
    const manager = source('js/rpg_managers.js');
    const imageCalls = [];
    const requestFace = (method, filename) => {
        if (filename) assert.ok(files.has('img/faces/' + filename + '.png') || ctx.AtlasManager.hasAltasData('img/faces/' + filename + '.png'));
        imageCalls.push([method, filename]);
        return {addLoadListener: callback => callback()};
    };
    ctx.ImageManager = {reserveFace: filename => requestFace('reserve', filename), reserveSystem() {}, reserveParallax() {},
        reserveCharacter(filename) {assert.equal(filename, 'Atlas Variant');}, loadSystem: () => ({width: 100, height: 100}),
        loadFace: filename => requestFace('load', filename)};
    for (const [code, name] of [[manager, 'DataManager.isThisGameFile'], [manager, 'DataManager.loadSavefileImages'],
        [plugin, 'Scene_OmoriFile.prototype.loadReservedBitmaps'], [plugin, 'Window_OmoriFileInformation.prototype.refresh']]) {
        const start = code.indexOf(name + ' = function(');
        read(code.slice(start, code.indexOf('\n};', start) + 3));
    }
    read(source('android/port/language-game.js'));
    ctx.OmoriLanguageGame.start();
    for (const [slotId, actorId] of [[1, 1], [2, 5], [3, 1], [4, 1]]) {
        set(slotId, read(`(() => {
            const actor = Object.assign(Object.create(Game_Actor.prototype), {_actorId: ${actorId}, _name: 'OMORI',
                _level: 3, _faceName: 'MISSING_BATTLE_PORTRAIT', _faceIndex: 0, _characterName: 'Atlas Variant', _characterIndex: 0});
            const map = Object.assign(Object.create(Game_Map.prototype), {_mapId: 96});
            return JsonEx.stringify({actors: {_data: {${actorId}: actor}}, party: {_actors: [${actorId}]}, map,
                system: {_playtime: 20000}, variables: new Game_Variables()});
        })()`));
        times.set(slotId, 100);
    }
    const corrupted = slotPreview('OMORI_ANDROID_QA_MISSING_PORTRAIT');
    const atlas = slotPreview('Atlas Only');
    atlas.faces = [['OMORI_ANDROID_QA_MISSING_PORTRAIT', 0], null, ['Atlas Only', 0]];
    const invalidIndex = slotPreview();
    invalidIndex.actorData.faceIndex = {toString: null};
    set(0, JSON.stringify([null, corrupted, corrupted, atlas, invalidIndex]));
    const info = ctx.DataManager.loadGlobalInfo();
    const scene = new ctx.Scene_OmoriFile();
    scene.loadReservedBitmaps();
    const names = ['01_OMORI_BATTLE', '', 'Atlas Only', '01_OMORI_BATTLE'];
    const window = new ctx.Window_OmoriFileInformation();
    window.contents = {clear() {}, fillRect() {}, drawText() {}, blt() {}};
    window.drawFace = filename => assert.equal(filename, names[window._index]);
    for (const [index, name] of names.entries()) {
        const id = index + 1;
        assert.equal(ctx.DataManager.isThisGameFile(id), true);
        assert.equal(ctx.DataManager.loadSavefileInfo(id).actorData.faceName, name);
        window._index = index;
        window.refresh();
    }
    assert.deepEqual(imageCalls, names.map(name => ['reserve', name]).concat(names.map(name => ['load', name])));
    assert.equal(info[1].actorData.level, 3);
    assert.equal(info[4].actorData.faceIndex, 0);
    ctx.DataManager.loadSavefileImages(info[1]);
    ctx.DataManager.loadSavefileImages(info[3]);
    assert.deepEqual(imageCalls.slice(8), [['reserve', 'Atlas Only']]);
    assert.equal(JSON.parse(ctx.StorageManager.load(0))[1].actorData.faceName, corrupted.actorData.faceName);
});

test('Hangman waits for a durable checkpoint before exiting and accepts controller retry or cancel', () => {
    const {ctx, read, set} = fixture();
    const name = 'js/plugins/Omori BlackLetterMenu.js';
    const plugin = transform(name, source(name));
    const begin = plugin.indexOf('Scene_OmoBlackLetterMenu.prototype.startCrash = function()');
    const end = plugin.indexOf('\n};', begin) + 3;
    let input, possible = false, attempts = 0, notices = 0, pops = 0, completed = false;
    Object.assign(ctx, {
        Scene_OmoBlackLetterMenu: class {},
        Window_Help: class {setText(t) { this.text = t; } hide() { this.hidden = true; }},
        Input: {isTriggered: action => action === input}, SceneManager: {pop: () => pops++},
        SoundManager: {playBuzzer: () => notices++},
        AudioManager: {playBgs() {}, saveBgm: () => ({name: 'BGM'}), saveBgs: () => ({name: 'BGS'})},
        Graphics: {frameCount: 123}, document: {hidden: false},
        $gameSwitches: {value: () => completed, setValue(id, state) { assert.equal(id, 45); completed = state; }}
    });
    let now = 100;
    ctx.performance = {now: () => now};
    ctx.OmoriHost.gameLanguage = () => 'en';
    ctx.$dataSystem.versionId = 12;
    read(source('android/port/runtime.js'));
    read(source('js/rpg_objects.js'));
    const fixesName = 'js/plugins/GTP_OmoriFixes.js';
    const fixes = transform(fixesName, source(fixesName));
    const classEnd = fixes.indexOf('\n\t}', fixes.indexOf('playtime() {', fixes.indexOf('Game_System = class extends Game_System {')));
    read(fixes.slice(fixes.indexOf('Playtime_Manager = class {'), classEnd + 3));
    read('$gameSystem = new Game_System(); Playtime_Manager.clear();');
    now += 1500;
    ctx.$gameSystem.onBeforeSave();
    const previous = {...ctx.$gameSystem}, previousAccumulator = ctx.Playtime_Manager.accumulator;
    set(1, JSON.stringify(previous));
    set(44, 'earlier checkpoint');
    now += 2000;
    ctx.Graphics.frameCount = 245;
    ctx.DataManager.saveGame = id => {
        attempts++;
        assert.equal(id, 44);
        assert.equal(completed, true);
        assert.equal(ctx.$gameSystem._framesOnSave, 245);
        assert.equal(ctx.$gameSystem._saveCount, previous._saveCount + 1);
        if (!possible) return false;
        set(id, JSON.stringify(ctx.$gameSystem));
        return true;
    };
    read(plugin.slice(begin, end));
    const scene = new ctx.Scene_OmoBlackLetterMenu();
    let queued = 0;
    const list = {active: true, deactivate() { this.active = false; }};
    Object.assign(scene, {_crashing: false, _noiseFilter: {}, _blackLetterListWindow: list,
        addChild() {}, queueGlitch() {}, queue() { queued++; }});
    scene.startCrash();
    scene.startCrash();
    assert.equal(attempts, 1);
    assert.equal(notices, 1);
    assert.equal(completed, false);
    assert.equal(queued, 0);
    assert.equal(list.active, false);
    assert.match(scene._checkpointHelp.text, /retry/);
    assert.deepEqual({...ctx.$gameSystem}, previous);
    assert.equal(ctx.Playtime_Manager.accumulator, previousAccumulator);
    assert.equal(ctx.StorageManager.load(44), 'earlier checkpoint');
    input = 'cancel';
    scene.startCrash();
    assert.equal(pops, 1);
    assert.equal(attempts, 1);
    assert.deepEqual({...ctx.$gameSystem}, previous);
    ctx.OmoriAndroid.setWindowActive(false);
    now += 1800;
    ctx.OmoriAndroid.setWindowActive(true);
    now += 400;
    possible = true;
    input = 'ok';
    scene.startCrash();
    assert.equal(queued > 0, true);
    assert.equal(completed, true);
    assert.equal(scene._crashing, true);
    assert.equal(scene._checkpointHelp.hidden, true);
    const saved = JSON.parse(ctx.StorageManager.load(44));
    assert.equal(saved._playtime, 3900);
    assert.equal(saved._framesOnSave, 245);
    assert.equal(JSON.parse(ctx.StorageManager.load(1))._playtime, 1500);
    now += 100;
    assert.equal(ctx.Playtime_Manager.saveTime(), 100);
});

test('a hidden checkpoint survives an unfocused start until the map updates and draws a visible frame', () => {
    const {ctx, files, read} = fixture();
    files.set(44, 'existing slot');
    assert.equal(ctx.DataManager.isThisGameFile(44), true);
    const name = 'js/plugins/YIN_OmoriFixes.js';
    const plugin = transform(name, source(name));
    const start = plugin.indexOf('var yin_titlecrashload_initialize = Scene_Boot.prototype.start;');
    const end = plugin.indexOf('// Cursor on continue', start);
    let target;
    let now = 2500;
    Object.assign(ctx, {Scene_Boot: class {start() {} fadeOutAll() {}},
        $gameSystem: {versionId: () => 3, _framesOnSave: 123}, $dataSystem: {versionId: 3},
        Playtime_Manager: {accumulator: 600, clear() {this.accumulator = now;}}});
    ctx.SceneManager.goto = scene => {target = scene; ctx.SceneManager._nextScene = new scene();};
    ctx.DataManager.loadGame = id => ctx.DataManager.isThisGameFile(id);
    ctx.StorageManager.remove = id => files.delete(id);
    read(plugin.slice(start, end));
    new ctx.Scene_Boot().start();
    assert.equal(target, ctx.Scene_Map);
    assert.equal(files.has(44), true);
    assert.equal(ctx.Graphics.frameCount, 123);
    assert.equal(ctx.$gameSystem._playtime, 2050); // Older checkpoints may only have the saved frame count.
    assert.equal(ctx.Playtime_Manager.accumulator, 600);
    const map = ctx.SceneManager._scene = ctx.SceneManager._nextScene;
    ctx.SceneManager.isFocus = () => false;
    map.start();
    ctx.Graphics.render(map);
    assert.equal(files.has(44), true);
    ctx.SceneManager.isFocus = () => true;
    ctx.Graphics.render(map);
    assert.equal(files.has(44), true);
    ctx.SceneManager.updateScene();
    ctx.Graphics.skipFrame = true;
    ctx.Graphics.render(map);
    assert.equal(files.has(44), true);
    ctx.Graphics.skipFrame = false;
    ctx.OmoriControls = {isEditing: () => true};
    ctx.Graphics.render(map);
    assert.equal(files.has(44), true);
    ctx.OmoriControls.isEditing = () => false;
    now += 800;
    ctx.Graphics.render(map);
    assert.equal(files.has(44), false);
    assert.equal(ctx.DataManager.isThisGameFile(44), false);
    assert.equal(ctx.$gameSystem._playtime, 2050);
    assert.equal(ctx.Playtime_Manager.accumulator, 3300);
});

test('Hangman retains its checkpoint when the WebGL context is lost or the first map draw fails', () => {
    const {ctx, files, read} = fixture(new Map([[44, 'original checkpoint']]));
    const renderer = useGameRenderer(ctx, read);
    const originalParty = ctx.$gameParty = {id: 'title'};
    ctx.$dataSystem.versionId = 1;
    ctx.SceneManager.goto = scene => {ctx.SceneManager._nextScene = new scene();};
    ctx.ImageManager.clearRequest = () => {};
    ctx.DataManager.loadGame = () => {
        ctx.$gameParty = {id: 'checkpoint'};
        ctx.$gameSystem = {versionId: () => 1};
        return true;
    };
    ctx.StorageManager.remove = id => files.delete(id);
    ctx.OmoriPersistence.install();
    function resume(draw) {
        ctx.OmoriPersistence.resumeHangmanCheckpoint({fadeOutAll() {}});
        const map = ctx.SceneManager._scene = ctx.SceneManager._nextScene;
        ctx.SceneManager._nextScene = null;
        map.updateTransform = () => {};
        map.renderWebGL = draw;
        map.start();
        ctx.SceneManager.updateScene();
        return map;
    }

    const broken = resume(() => {throw Error('could not draw the restored checkpoint');});
    renderer.setContextLost(true);
    ctx.Graphics.render(broken);
    assert.equal(ctx.Graphics._rendered, true, 'OMORI marks the frame even when Pixi cannot draw');
    assert.equal(files.get(44), 'original checkpoint');
    assert.equal(ctx.$gameParty.id, 'checkpoint');

    renderer.setContextLost(false);
    ctx.Graphics.render(broken);
    assert.equal(ctx.SceneManager._scene, null);
    assert.ok(ctx.SceneManager._nextScene instanceof ctx.Scene_OmoriTitleScreen);
    assert.equal(broken.released, true);
    assert.equal(ctx.$gameParty, originalParty);
    assert.equal(files.get(44), 'original checkpoint');

    let drawn = 0;
    const healthy = resume(() => {drawn++;});
    ctx.Graphics.render(healthy);
    assert.equal(drawn, 1);
    assert.equal(ctx.$gameParty.id, 'checkpoint');
    assert.equal(files.has(44), false);
});

test('resuming one checkpoint does not remove a replacement installed while the map was loading', () => {
    const files = new Map([[44, 'first checkpoint']]);
    const {ctx} = fixture(files);
    ctx.$gameSystem = {versionId: () => 1};
    ctx.$dataSystem.versionId = 1;
    ctx.SceneManager.goto = type => {ctx.SceneManager._nextScene = new type();};
    ctx.DataManager.loadGame = id => ctx.StorageManager.exists(id);
    ctx.StorageManager.remove = id => files.delete(id);
    const boot = {fadeOutAll() {}};
    function resume() {
        ctx.OmoriPersistence.resumeHangmanCheckpoint(boot);
        const map = ctx.SceneManager._scene = ctx.SceneManager._nextScene;
        ctx.SceneManager._nextScene = null;
        ctx.SceneManager.updateScene();
        return map;
    }
    const original = resume();
    files.set(44, 'newer checkpoint');
    ctx.Graphics.render(original);
    assert.equal(files.get(44), 'newer checkpoint');
    ctx.Graphics.render(resume());
    assert.equal(files.has(44), false);
});

test('a checkpoint retired after unlink fails stays consumed on relaunch, even if cleanup also fails', () => {
    const files = new Map([[44, 'original checkpoint']]);
    const retiredPath = 'save/44.consumed';
    const boot = {fadeOutAll() {}};
    function open() {
        const {ctx} = fixture(files);
        Object.assign(ctx, {$gameSystem: {versionId: () => 3}, $dataSystem: {versionId: 3}});
        ctx.SceneManager.goto = scene => {ctx.SceneManager._nextScene = new scene();};
        ctx.SceneManager.goto(ctx.Scene_OmoriTitleScreen);
        ctx.DataManager.loadGame = id => ctx.DataManager.isThisGameFile(id);
        return ctx;
    }

    const first = open();
    first.StorageManager.remove = () => { throw Error('unlink failed'); };
    first.OmoriHost.renameSave = (from, to) => {
        assert.equal(from, 'save/44');
        assert.equal(to, retiredPath);
        files.set(to, files.get(44));
        return files.delete(44);
    };
    first.OmoriHost.removeSave = file => {
        assert.equal(file, retiredPath);
        return false;
    };
    first.OmoriPersistence.resumeHangmanCheckpoint(boot);
    assert.ok(first.SceneManager._nextScene instanceof first.Scene_Map);
    assert.equal(files.get(44), 'original checkpoint');
    const map = first.SceneManager._scene = first.SceneManager._nextScene;
    map.start();
    first.SceneManager.updateScene();
    first.Graphics.render(map);
    assert.equal(files.has(44), false);
    assert.equal(files.get(retiredPath), 'original checkpoint');

    const restarted = open();
    restarted.OmoriPersistence.resumeHangmanCheckpoint(boot);
    assert.ok(restarted.SceneManager._nextScene instanceof restarted.Scene_OmoriTitleScreen);
    files.set(44, 'fresh checkpoint');
    restarted.StorageManager.remove = id => files.delete(id);
    restarted.OmoriPersistence.resumeHangmanCheckpoint(boot);
    assert.ok(restarted.SceneManager._nextScene instanceof restarted.Scene_Map);
    const nextMap = restarted.SceneManager._scene = restarted.SceneManager._nextScene;
    nextMap.start();
    restarted.SceneManager.updateScene();
    restarted.Graphics.render(nextMap);
    assert.equal(files.has(44), false);
});

test('checkpoint files never select an ordinary slot or publish menu metadata', () => {
    const {ctx, files, read, set} = fixture();
    const original = 'js/rpg_managers.js';
    const manager = transform(original, source(original));
    for (const method of ['latestSavefileId', 'isAnySavefileExists', 'saveGameWithoutRescue']) {
        const start = manager.indexOf('DataManager.' + method + ' = function(');
        read(manager.slice(start, manager.indexOf('\n};', start) + 3));
    }
    const preview = slotPreview();
    const slots = [null, preview];
    slots[44] = {...preview, timestamp: 900};
    set(0, JSON.stringify(slots));
    set(1, 'normal');
    set(44, 'first checkpoint');
    ctx.DataManager.isThisGameFile = id => files.has(id);
    assert.equal(ctx.DataManager.isAnySavefileExists(), true);
    assert.equal(ctx.DataManager.latestSavefileId(), 1);
    files.delete(1);
    assert.equal(ctx.DataManager.isAnySavefileExists(), false);
    assert.equal(ctx.DataManager.isThisGameFile(44), true);
    ctx.JsonEx = JSON;
    ctx.Date = {now: () => 200};
    ctx.StorageManager.save = set;
    ctx.DataManager.makeSaveContents = () => ({newCheckpoint: true});
    ctx.DataManager._lastAccessedId = 3;
    const globalInfo = files.get(0);
    assert.equal(ctx.DataManager.saveGameWithoutRescue(44), true);
    assert.equal(ctx.DataManager._lastAccessedId, 3);
    assert.equal(files.get(0), globalInfo);
    const checkpoint = JSON.parse(ctx.StorageManager.load(44));
    assert.equal(checkpoint.newCheckpoint, true);
    assert.match(checkpoint.omoriCheckpointNonce, /^[a-f0-9]{32}$/);
    const identity = ctx.OmoriHost.saveFingerprint('save/44');
    ctx.DataManager.makeSavefileInfo = slotPreview;
    ctx.DataManager.saveGlobalInfo = index => set(0, JSON.stringify(index));
    ctx.DataManager.makeSaveContents = () => ({ordinarySave: true});
    assert.equal(ctx.DataManager.saveGameWithoutRescue(1), true);
    assert.deepEqual(JSON.parse(ctx.StorageManager.load(1)), {
        ordinarySave: true,
        omoriSupersedesCheckpoint: identity,
        omoriSaveTimestamp: 200
    });
    ctx.DataManager.makeSaveContents = () => ({newCheckpoint: true});
    assert.equal(ctx.DataManager.saveGameWithoutRescue(44), true);
    assert.notEqual(ctx.OmoriHost.saveFingerprint('save/44'), identity);

    files.delete(44);
    ctx.DataManager.makeSaveContents = () => ({ordinarySave: true});
    assert.equal(ctx.DataManager.saveGameWithoutRescue(1), true);
    assert.deepEqual(JSON.parse(ctx.StorageManager.load(1)), {ordinarySave: true, omoriSaveTimestamp: 201});
});
