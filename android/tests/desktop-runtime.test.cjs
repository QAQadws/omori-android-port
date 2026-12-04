'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { transform } = require('../port/transform.cjs');

const root = path.resolve(__dirname, '../..');
const source = file => fs.readFileSync(path.join(root, file), 'utf8');
const noop = () => {};
const tick = () => new Promise(resolve => setImmediate(resolve));
const response = data => ({ok: true, text: async () => JSON.stringify(data)});

function game(options = {}) {
    const files = new Map(), loaded = [], errors = [];
    const host = {
        gameLanguage: () => 'sc',
        exists: file => files.has(file),
        readText: file => files.get(file) ?? null,
        writeSave(file, text) { files.set(file, text); return true; },
        backupSave(file) { return this.writeSave(file + '.bak', files.get(file)); },
        removeSave: file => files.delete(file),
        renameSave(from, to) {
            if (!files.has(from)) return false;
            files.set(to, files.get(from));
            return files.delete(from);
        },
        ...options.host
    };
    const ctx = vm.createContext({
        OmoriHost: host, document: {addEventListener: noop}, sessionStorage: {getItem: noop},
        performance: {now: options.now || (() => 0)},
        addEventListener: noop, fetch: options.fetch, console: {error: error => errors.push(error)},
        OmoriGamepad: {install: noop}, OmoriAndroidMedia: {install: noop, setEditing: noop, setWindowActive: noop},
        OmoriPersistence: {failSaveMap: () => false, isLoadingSaveScene: () => false, trackEventRead: noop,
            pendingEventFile: noop, stageEventFile: () => false},
        OmoriLanguageGame: {install: noop, start: noop},
        OmoriLanguageMenu: {install: noop}, AudioManager: {}, Game_Interpreter: class {},
        SceneManager: {
            catchException: error => errors.push(error), initGraphics: noop, updateMain: options.updateMain || noop,
            stop() {this._stopped = true;}, resume() {this._stopped = false;}
        }, Scene_Boot: class {},
        Yanfly: {}, Graphics: {startLoading: noop, endLoading: noop}, Utils: {},
        ResourceHandler: {createLoader: () => Object.assign(() => {}, {cancel: noop})},
        StorageManager: {localFilePath: id => '/save/file' + id + '.rpgsave'},
        DataManager: {
            isDatabaseLoaded: () => true,
            unloadTiledMapData() { this._tempTiledData = null; this._tiledLoaded = false; this._tilesetToLoad = 0; },
            makeEmptyMap() { ctx.$dataMap = {events: []}; },
            onLoad: data => loaded.push(data.id)
        }
    });
    ctx.window = ctx;
    vm.runInContext(source('android/port/runtime.js'), ctx);
    ctx.OmoriAndroid.install([]);
    ctx.OmoriAndroid.start();
    return {ctx, host, files, loaded, errors};
}

test('the saved playtime counts foreground gameplay and ignores editor time and wall-clock changes', () => {
    let monotonic = 100, wall = 1700000000000, editing = false;
    const {ctx} = game({now: () => monotonic});
    ctx.Date = {now: () => wall};
    ctx.Game_System = class { initialize() {} onBeforeSave() {} };
    ctx.Playtime_Manager = null;
    ctx.OmoriControls = {isEditing: () => editing};
    Object.assign(ctx.SceneManager, {_getTimeInMsWithoutMobileSafari: () => monotonic,
        updateInputData: noop, requestUpdate: noop});
    const filename = 'js/plugins/GTP_OmoriFixes.js';
    const plugin = transform(filename, source(filename));
    const start = plugin.indexOf('Playtime_Manager = class {');
    const end = plugin.indexOf('\n\t}', plugin.indexOf('playtime() {', start)) + '\n\t}'.length;
    vm.runInContext(plugin.slice(start, end), ctx);
    const system = new ctx.Game_System();
    system.initialize();
    ctx.Playtime_Manager.clear();

    monotonic += 2300;
    assert.equal(system.playtime(), 2);
    ctx.OmoriAndroid.setWindowActive(false);
    monotonic += 900000;
    wall -= 1800000;
    ctx.OmoriAndroid.setWindowActive(true);
    monotonic += 700;
    editing = true;
    ctx.SceneManager.updateMain();
    monotonic += 20000;
    editing = false;
    ctx.SceneManager.updateMain();
    monotonic += 1250;
    system.onBeforeSave();
    assert.equal(system._playtime, 4250);

    system._playtime = -15000; // Old save produced after the system clock was changed.
    monotonic += 2500;
    assert.equal(system.playtime(), 2);
    system.onBeforeSave();
    assert.equal(system._playtime, 2500);
});

test('a resource retry stops the playtime clock immediately and respects background on resume', () => {
    let time = 0;
    const {ctx} = game({now: () => time});
    time = 2500;
    ctx.SceneManager.stop();
    time += 180000;
    assert.equal(ctx.OmoriAndroid.playtimeNow(), 2500);

    ctx.OmoriAndroid.setWindowActive(false);
    ctx.SceneManager.resume();
    time += 30000;
    ctx.OmoriAndroid.setWindowActive(true);
    time += 1500;
    assert.equal(ctx.OmoriAndroid.playtimeNow(), 4000);
});

test('a lost WebGL surface pauses playtime and clears input without waking a backgrounded game', () => {
    let now = 0;
    const {ctx} = game({now: () => now});
    const hooks = new Map();
    const mediaActivity = [];
    let clears = 0;
    ctx.Graphics._renderer = {gl: {}, view: {addEventListener: (name, callback) => hooks.set(name, callback)}};
    ctx.OmoriAndroidMedia.setWindowActive = active => mediaActivity.push(active);
    ctx.OmoriGamepad.suppressHeldKeys = noop;
    ctx.Input = {clear() { clears++; }};
    ctx.SceneManager.initGraphics();

    now = 1200;
    hooks.get('webglcontextlost')?.();
    now = 4900;
    assert.equal(ctx.OmoriAndroid.playtimeNow(), 1200);
    assert.equal(mediaActivity.at(-1), false);
    assert.equal(clears, 1);

    ctx.OmoriAndroid.setWindowActive(false);
    hooks.get('webglcontextrestored')?.();
    assert.equal(mediaActivity.at(-1), false);
    assert.equal(clears, 2);
    now = 5300;
    ctx.OmoriAndroid.setWindowActive(true);
    assert.equal(mediaActivity.at(-1), true);
    now = 5900;
    assert.equal(ctx.OmoriAndroid.playtimeNow(), 1800);
});

test('a queued map-to-menu transition only takes its background snapshot on a live WebGL surface', () => {
    const updateMain = source('js/plugins/GTP_OmoriFixes.js').match(/static updateMain\(\) \{([\s\S]*?)\r?\n\t\t\}/)[1];
    const {ctx} = game({updateMain: Function(updateMain)});
    const hooks = new Map(), snapshots = [];
    let lost = false;
    ctx.Graphics._renderer = {
        gl: {isContextLost: () => lost}, view: {addEventListener: (name, fn) => hooks.set(name, fn)}
    };
    ctx.OmoriGamepad.suppressHeldKeys = noop;
    ctx.SceneManager.initGraphics();
    ctx.Scene_Base = class {terminate() {} detachReservation() {} attachReservation() {}};
    ctx.Scene_Map = class extends ctx.Scene_Base {removeChild() {}};
    ctx.Scene_Battle = class {};
    ctx.Scene_Menu = class extends ctx.Scene_Base {create() {}};
    ctx.$gameScreen = {clearZoom: noop};
    for (const [file, method] of [['js/rpg_managers.js', 'SceneManager.changeScene'],
        ['js/rpg_scenes.js', 'Scene_Map.prototype.terminate']]) {
        const code = source(file);
        const start = code.indexOf(method + ' = function() {');
        vm.runInContext(code.slice(start, code.indexOf('\n};', start) + 3), ctx);
    }
    const manager = ctx.SceneManager;
    const map = manager._scene = new ctx.Scene_Map();
    Object.assign(map, {_spriteset: {update: noop}, _mapNameWindow: {hide: noop}});
    const menu = manager._nextScene = new ctx.Scene_Menu();
    Object.assign(manager, {updateOverlayFix: noop, updateInputData: noop, updateScene: noop,
        updateWebAudio: noop, updateVideos: noop, onSceneCreate: noop,
        isCurrentSceneBusy: () => false, isSceneChanging: () => !!manager._nextScene,
        isNextScene: type => manager._nextScene instanceof type,
        snapForBackground: () => snapshots.push(lost ? 'lost' : 'ready')});

    // The driver reports a lost context immediately. Its DOM event is queued separately.
    lost = true;
    manager.updateMain();
    assert.equal(manager._scene, map);
    assert.deepEqual(snapshots, []);
    hooks.get('webglcontextlost')();
    manager.updateMain();
    assert.equal(manager._nextScene, menu);
    assert.deepEqual(snapshots, []);
    lost = false;
    hooks.get('webglcontextrestored')();
    manager.updateMain();
    assert.equal(manager._scene, menu);
    assert.deepEqual(snapshots, ['ready']);
});

test('restoring defaults preserves settings if the atomic replacement fails', () => {
    let blocked = true;
    const {ctx, files} = game({host: {
        writeSave(file, text) {
            if (blocked) return false;
            files.set(file, text);
            return true;
        }
    }});
    const configPath = 'save/config.rpgsave';
    const original = '{"bgmVolume":42,"alwaysDash":true}';
    files.set(configPath, original);
    ctx.ConfigManager = {
        bgmVolume: 42, alwaysDash: true,
        setDefaultKeyboardKeyMap: noop, setDefaultGamepadKeyMap: noop, applyData: noop,
        save() {
            try {
                ctx.require('fs').writeFileSync(configPath, JSON.stringify({
                    bgmVolume: this.bgmVolume, alwaysDash: this.alwaysDash
                }));
            } catch (error) {
                return false;
            }
        }
    };
    const filename = 'js/plugins/Omori BASE.js';
    const plugin = transform(filename, source(filename));
    const start = plugin.indexOf('ConfigManager.restoreDefaultConfig = function() {');
    vm.runInContext(plugin.slice(start, plugin.indexOf('\n}', start) + 2), ctx);

    assert.equal(ctx.ConfigManager.restoreDefaultConfig(), false);
    assert.equal(files.get(configPath), original);
    assert.equal(ctx.ConfigManager.alwaysDash, false);
    blocked = false;
    ctx.ConfigManager.restoreDefaultConfig();
    assert.deepEqual(JSON.parse(files.get(configPath)), {bgmVolume: 70, alwaysDash: false});
});

test('transfers publish RPG events and all tilesets together, ignoring an older outstanding map', async () => {
    let finishOldTileset;
    const assets = {
        '/data/Map001.json': {id: 1}, '/data/Map002.json': {id: 2},
        '/maps/map1.json': {tilesets: [{firstgid: 2, source: 'old.json'}]},
        '/maps/map2.json': {tilesets: [{firstgid: 3, source: '../tiles/new.json'}, {firstgid: 6}]},
        '/maps/new.json': {tilecount: 3}
    };
    const {ctx, loaded} = game({
        host: {exists: key => Object.hasOwn(assets, '/' + key)},
        fetch: async url => url === '/maps/old.json'
            ? new Promise(resolve => { finishOldTileset = resolve; }) : response(assets[url])
    });
    const manager = ctx.DataManager;
    const older = manager.loadMapData(1);
    await tick();
    assert.equal(ctx.$dataMap, null);
    await manager.loadMapData(2);
    finishOldTileset(response({tilecount: 99}));
    await older;
    assert.deepEqual(loaded, [2]);
    assert.equal(ctx.$dataMap.id, 2);
    assert.equal(manager._tempTiledData.tilesets[0].tilecount, 3);
    assert.equal(manager._tempTiledData.tilesets[0].firstgid, 3);
    assert.equal(manager._tiledLoaded, true);
});

test('RPG Maker-only maps and the engine empty-map path can both finish loading', async () => {
    const {ctx, loaded} = game({fetch: async url => {
        assert.equal(url, '/data/Map003.json');
        return {ok: true, text: () => source('data/Map003.json')};
    }});
    await ctx.DataManager.loadMapData(3);
    assert.ok(ctx.$dataMap.events);
    assert.equal(loaded.length, 1);
    assert.equal(ctx.DataManager._tempTiledData, null);
    assert.equal(ctx.DataManager._tiledLoaded, true);
    ctx.DataManager.loadMapData(0);
    assert.equal(ctx.$dataMap.events.length, 0);
    assert.equal(ctx.DataManager._tiledLoaded, true);
});

test('a cold Continue waits for shared event templates and resumes after a transient failure', async () => {
    let attempts = 0;
    const {ctx} = game({fetch: async url => {
        if (url === '/data/Map003.json' && ++attempts === 1) return {ok: false, status: 503};
        return {ok: true, text: () => source(url.slice(1))};
    }});
    let retry;
    ctx.ResourceHandler.createLoader = (key, read) => () => {
        assert.equal(key, 'data/Map003.json');
        retry = read;
    };
    const plugins = vm.runInNewContext(source('js/plugins.js') + '; $plugins');
    ctx.PluginManager = {parameters: name => plugins.find(entry => entry.name === name).parameters};
    Object.assign(ctx.Yanfly, {EventCopier: {}, EventMorph: {}, EventSpawn: {}});
    for (const name of ['YEP_EventCopier', 'YEP_EventMorpher', 'YEP_EventSpawner']) {
        const file = 'js/plugins/' + name + '.js';
        const plugin = transform(file, source(file));
        const start = plugin.indexOf('Yanfly.Parameters = PluginManager.parameters(');
        const setup = 'Yanfly.SetupParameters();';
        vm.runInContext(plugin.slice(start, plugin.indexOf(setup, start) + setup.length), ctx);
    }
    const loading = ctx.DataManager.loadMapData(99);
    await tick();
    assert.equal(attempts, 1);
    assert.equal(ctx.DataManager.isDatabaseLoaded(), false);
    assert.equal(ctx.$dataMap, null);
    await retry();
    await loading;
    assert.equal(attempts, 2);
    assert.equal(ctx.DataManager.isDatabaseLoaded(), true);
    assert.equal(ctx.$dataMap.events[6].note, '<Copy Event: enemyForestBunny>');

    const copier = source('js/plugins/YEP_EventCopier.js');
    const start = copier.indexOf('Yanfly.EventCopier.event = Game_Event.prototype.event;');
    ctx.Game_Event = class {};
    vm.runInContext(copier.slice(start, copier.indexOf('\n};', start) + 3), ctx);
    const template = ctx.Yanfly.EventCopier.Template.ENEMYFORESTBUNNY;
    const savedEvent = Object.assign(new ctx.Game_Event(), {
        _copiedEvent: true, _copiedMapId: Number(template.mapId), _copiedEventId: Number(template.eventId)
    });
    assert.equal(savedEvent.event().name, 'enemyForestBunny');
});

test('a cold Tag animation waits for its own portrait and background atlases', () => {
    const commonEvents = JSON.parse(source('data/CommonEvents.json'));
    const core = source('js/rpg_core.js');
    const objects = source('js/rpg_objects.js');
    const pluginFile = 'js/plugins/Omori BASE.js';
    const plugin = transform(pluginFile, source(pluginFile));
    const cases = [[11, 'TAGATLAS'], [11, 'TAGATLAS_FA'], [54, 'TAGATLAS_BG_1'], [54, 'TAGATLAS_BG_2']];
    for (const [id, atlas] of cases) {
        const list = commonEvents[id].list;
        const command = list.findIndex(item => item.parameters[0] === `const bitmap = ImageManager.loadAtlas("${atlas}");`);
        assert.ok(command > 0);
        assert.equal(list[command + 1].parameters[0], 'this.waitForBitmap(bitmap);');
        const bitmap = {width: 0, height: 0, isRequestOnly: () => false, isReady() { return this.width > 0; }};
        const pending = {isRequestOnly: () => false, isReady: () => false};
        class ImageCache {}
        const cache = Object.assign(new ImageCache(), {_items: {unrelated: {bitmap: pending}}});
        const images = {_imageCache: cache, _requestQueue: {_queue: []}, loadAtlas(name) {
            assert.equal(name, atlas);
            cache._items[name] = {bitmap};
            return bitmap;
        }};
        class Game_Interpreter {}
        const ctx = vm.createContext({ImageCache, ImageManager: images, Game_Interpreter});
        function method(text, name) {
            const start = text.indexOf(name + ' = function');
            assert.notEqual(start, -1, name);
            vm.runInContext(text.slice(start, text.indexOf('\n};', start) + 3), ctx);
        }
        method(core, 'ImageCache.prototype.isReady');
        method(plugin, 'ImageManager.isReady');
        method(plugin, 'Game_Interpreter.prototype.waitForBitmap');
        for (const name of ['currentCommand', 'nextEventCode', 'executeCommand', 'command355', 'wait', 'updateWaitCount']) {
            method(objects, 'Game_Interpreter.prototype.' + name);
        }
        const interpreter = Object.assign(new Game_Interpreter(), {_list: list, _index: command, _waitCount: 0});
        interpreter.waitForBitmap(null);
        assert.equal(interpreter._waitCount, 0);
        assert.equal(interpreter.executeCommand(), true);
        assert.equal(images.isReady(), false);
        assert.equal(interpreter._index, command, atlas);
        assert.equal(interpreter._waitCount, 10);

        bitmap.width = bitmap.height = 128;
        for (let frame = 0; frame < 10; frame++) assert.equal(interpreter.updateWaitCount(), true);
        assert.equal(interpreter.updateWaitCount(), false);
        assert.equal(images.isReady(), false, 'the unrelated image is still pending');
        assert.equal(interpreter.executeCommand(), true);
        assert.equal(interpreter._index, command + 2, atlas);
        assert.equal(interpreter._waitCount, 0);
    }
});

test('parallel CallEvent commands wait for their own map and share a read only for the same target', async () => {
    const requests = new Map();
    const {ctx} = game({
        host: {exists: key => fs.existsSync(path.join(root, key))},
        fetch: url => new Promise(resolve => {
            assert.ok(!requests.has(url));
            requests.set(url, () => resolve({ok: true, text: () => source(url.slice(1))}));
        })
    });
    const read = text => vm.runInContext(text, ctx);
    ctx.$gameMap = {mapId: () => 109};
    read(source('js/rpg_objects.js'));
    read('Game_Interpreter.requestImages = function() {};');
    const file = 'js/plugins/YEP_CallEvent.js';
    read(transform(file, source(file)));

    const map = JSON.parse(source('data/Map109.json'));
    function call(id, page, resumed) {
        const list = map.events[id].pages[page - 1].list;
        const index = list.findIndex(item => item.code === 356 && item.parameters[0].startsWith('CallEvent '));
        assert.notEqual(index, -1);
        const interpreter = new ctx.Game_Interpreter();
        interpreter.setup(list, id);
        interpreter._index = index;
        // An older save might resume the rewound command with the old plugin's state.
        if (resumed) interpreter._callEvent_Running = true;
        interpreter.executeCommand();
        assert.equal(interpreter._index, index);
        return {interpreter, index};
    }
    const timer = call(2, 2);
    const anotherTimer = call(2, 2);
    const orange = call(9, 1, true);
    assert.deepEqual([...requests.keys()], ['/data/Map108.json', '/data/Map006.json']);

    function poll({interpreter}) {
        assert.equal(interpreter.updateWaitCount(), true);
        interpreter.executeCommand();
    }
    requests.get('/data/Map108.json')();
    await tick();
    poll(timer);
    poll(anotherTimer);
    poll(orange);
    const timerList = JSON.parse(source('data/Map108.json')).events[2].pages[1].list;
    assert.deepEqual(JSON.parse(JSON.stringify(timer.interpreter._childInterpreter._list)), timerList);
    assert.equal(timer.interpreter._childInterpreter._list, anotherTimer.interpreter._childInterpreter._list);
    assert.equal(orange.interpreter._childInterpreter, null);
    assert.equal(orange.interpreter._index, orange.index);

    requests.get('/data/Map006.json')();
    await tick();
    poll(orange);
    const orangeNpc = JSON.parse(source('data/Map006.json')).events[86];
    assert.equal(orangeNpc.name, 'ORAGNE JOE');
    assert.deepEqual(JSON.parse(JSON.stringify(orange.interpreter._childInterpreter._list)), orangeNpc.pages[0].list);
    assert.equal(orange.interpreter._index, orange.index + 1);
});

test('CallEvent retries an asset failure only while its command is waiting and uses the published map locally', async () => {
    let available = false;
    const requested = [];
    const {ctx} = game({
        host: {exists: key => /^data\/Map0(06|09).json$/.test(key)},
        fetch: async url => {
            requested.push(url);
            if (!available) return {ok: false, status: 503};
            return {ok: true, text: () => source(url.slice(1))};
        }
    });
    const retry = [];
    ctx.ResourceHandler.createLoader = (key, read) => () => retry.push([key, read]);
    assert.equal(ctx.OmoriAndroid.callEventMap(6), null);
    await tick();
    assert.deepEqual(retry, []); // A late failure alone must not stop another scene.
    assert.equal(ctx.OmoriAndroid.callEventMap(6), null);
    assert.equal(ctx.OmoriAndroid.callEventMap(6), null);
    assert.deepEqual(retry.map(([key]) => key), ['data/Map006.json']);
    available = true;
    await retry[0][1]();
    assert.equal(ctx.OmoriAndroid.callEventMap(6).events[86].name, 'ORAGNE JOE');

    await ctx.DataManager.loadMapData(9);
    assert.equal(ctx.OmoriAndroid.callEventMap(9), ctx.$dataMap);
    assert.equal(ctx.OmoriAndroid.callEventMap(5000).events.length, 0);
    assert.deepEqual(requested, ['/data/Map006.json', '/data/Map006.json', '/data/Map009.json']);
});

test('CallEvent resolves the correct map after Continue rolls back the published map object', async () => {
    const requests = [];
    const {ctx} = game({
        host: {exists: key => /^data\/Map\d+\.json$/.test(key)},
        fetch: async url => {
            requests.push(url);
            return {ok: true, text: () => source(url.slice(1))};
        }
    });
    await ctx.DataManager.loadMapData(108);
    const previous = ctx.$dataMap;
    await ctx.DataManager.loadMapData(6);
    ctx.$dataMap = previous; // A subsequent scene setup failed.
    assert.equal(ctx.OmoriAndroid.callEventMap(108), previous);
    assert.equal(ctx.OmoriAndroid.callEventMap(6), null);
    await tick();
    assert.equal(ctx.OmoriAndroid.callEventMap(6).events[86].name, 'ORAGNE JOE');
    assert.deepEqual(requests, ['/data/Map108.json', '/data/Map006.json', '/data/Map006.json']);
});

test('a second map starts its own CallEvent load and retires the source map retry', async () => {
    let attempts = 0;
    const target = '/data/Map006.json';
    const {ctx} = game({
        host: {exists: key => /^data\/Map\d+\.json$/.test(key)},
        fetch: async url => {
            if (url === target && ++attempts === 1) return {ok: false, status: 503};
            return {ok: true, text: () => source(url.slice(1))};
        }
    });
    let cancelled = false;
    let timer;
    let sourceMap = 108;
    ctx.$gameMap = {mapId: () => sourceMap};
    ctx.ResourceHandler.createLoader = (path, read) => {
        const retry = () => { timer = read; };
        retry.cancel = () => {
            if (path === target.slice(1) && timer) {
                cancelled = true;
                timer = undefined;
            }
        };
        return retry;
    };
    const read = text => vm.runInContext(text, ctx);
    read(source('js/rpg_objects.js'));
    read('Game_Interpreter.requestImages = function() {};');
    const plugin = 'js/plugins/YEP_CallEvent.js';
    read(transform(plugin, source(plugin)));

    function call(eventId, line) {
        const interpreter = new ctx.Game_Interpreter();
        interpreter.setup([{code: 356, indent: 0, parameters: [line]}], eventId);
        interpreter.executeCommand();
        return interpreter;
    }
    await ctx.DataManager.loadMapData(108);
    const line = ctx.$dataMap.events.flatMap(event => event ? event.pages.flatMap(page => page.list) : [])
        .find(command => command.code === 356 && command.parameters[0] === 'CallEvent 1, Map 6').parameters[0];
    const first = call(1, line);
    await tick();
    first.updateWaitCount();
    first.executeCommand();
    assert.equal(typeof timer, 'function');

    sourceMap = 109;
    await ctx.DataManager.loadMapData(sourceMap);
    assert.equal(cancelled, true);
    const orangeLine = ctx.$dataMap.events[9].pages[0].list.find(command =>
        command.code === 356 && command.parameters[0].startsWith('CallEvent ')).parameters[0];
    const orange = call(9, orangeLine);
    await tick();
    orange.updateWaitCount();
    orange.executeCommand();
    const cached = ctx.OmoriAndroid.callEventMap(6);
    assert.equal(attempts, 2);
    assert.equal(cached.events[86].name, 'ORAGNE JOE');
    assert.equal(typeof cached.data, 'undefined');
    assert.equal(orange._childInterpreter._list, cached.events[86].pages[0].list);

    // Scene_Map opens again on return from the stock pause menu.
    await ctx.DataManager.loadMapData(109);
    assert.equal(ctx.OmoriAndroid.callEventMap(6), cached);
    assert.equal(attempts, 2);
});

test('Continue starts a fresh CallEvent read when a different save resumes on the same map', async () => {
    const target = '/data/Map108.json';
    const pending = [];
    const {ctx, errors} = game({
        host: {exists: key => /^data\/Map\d+\.json$/.test(key)},
        fetch: (url, options) => {
            if (url !== target) return Promise.resolve({ok: true, text: () => source(url.slice(1))});
            return new Promise(resolve => pending.push({resolve, signal: options && options.signal}));
        }
    });
    ctx.AbortController = AbortController;
    ctx.$gameMap = {mapId: () => 109};
    ctx.SceneManager._scene = {};
    await ctx.DataManager.loadMapData(109);
    assert.ok(ctx.$dataMap.events[2].pages[1].list.some(command =>
        command.code === 356 && command.parameters[0] === 'CallEvent 2, Page 2, Map 108'));
    assert.equal(ctx.OmoriAndroid.callEventMap(108), null);

    ctx.$gameMap = {mapId: () => 109}; // DataManager.extractSaveContents installs another Game_Map.
    ctx.SceneManager._scene = {};
    await ctx.DataManager.loadMapData(109);
    assert.equal(ctx.OmoriAndroid.callEventMap(108), null);
    assert.equal(pending.length, 2);
    assert.equal(pending[0].signal.aborted, true);
    pending[0].resolve({ok: false, status: 503}); // An old WebView may still deliver this.
    pending[1].resolve({ok: true, text: () => source(target.slice(1))});
    await tick();
    assert.equal(ctx.OmoriAndroid.callEventMap(108).events[2].pages.length > 1, true);
    assert.deepEqual(errors, []);
});

test('discarding a save scene retires its CallEvent retry even after the primary map has loaded', async () => {
    let count = 0, retryRead, cancelled = false;
    const target = 'data/Map108.json';
    const {ctx} = game({
        host: {exists: key => /^data\/Map\d+\.json$/.test(key)},
        fetch: async url => {
            if (url === '/' + target && ++count === 1) return {ok: false, status: 503};
            return {ok: true, text: () => source(url.slice(1))};
        }
    });
    ctx.ResourceHandler.createLoader = (key, read) => {
        const retry = () => { if (key === target) retryRead = read; };
        retry.cancel = () => { if (key === target) cancelled = true; };
        return retry;
    };
    ctx.SceneManager._scene = {};
    await ctx.DataManager.loadMapData(109);
    assert.equal(ctx.OmoriAndroid.callEventMap(108), null);
    await tick();
    ctx.OmoriAndroid.callEventMap(108);
    assert.equal(typeof retryRead, 'function');
    ctx.OmoriAndroid.cancelMapLoad(ctx.SceneManager._scene);
    assert.equal(cancelled, true);
    await retryRead(); // A callback already dispatched must also stay inert.
    assert.equal(count, 1);
    assert.equal(ctx.OmoriAndroid.callEventMap(108), null);
    await tick();
    assert.equal(count, 2);
});

test('MV transfers and reopening a saved map run the original onLoad aliases and Tiled readiness check', async () => {
    const requested = [];
    const {ctx} = game({fetch: async url => {
        requested.push(url);
        return response({note: '<chapter:home>', events: [null, {note: '<door>'}]});
    }});
    Object.assign(ctx, {Scene_Base: class { create() {} isReady() { return true; } }, Scene_Map: class {},
        $dataSystem: {}, $dataActors: [], $dataSkills: [], _TDS_: {BattleCommandsList: {}, ActiveChainSkills: {}},
        Aetherflow: {Preload: {}}, $gameMap: {mapId: () => 39}, $gamePlayer: {newMapId: () => 999}});
    function install(file, marker, indent = '') {
        const text = source(file);
        const start = text.indexOf(marker);
        const end = text.indexOf('\n' + indent + '};', start) + indent.length + 3;
        assert.ok(start >= 0 && end > start);
        vm.runInContext(text.slice(start, end), ctx);
    }
    for (const method of ['checkError', 'onLoad', 'extractMetadata', 'isMapLoaded']) {
        install('js/rpg_managers.js', 'DataManager.' + method + ' = function');
    }
    install('js/plugins/YED_Tiled.js', 'var _isMapLoaded = DataManager.isMapLoaded;', '\t');
    for (const [name, alias] of [['Aetherflow_PreloadEverything', 'Aetherflow.Preload'],
        ['Battle Commands List', '_TDS_.BattleCommandsList'], ['Active Chain Skills', '_TDS_.ActiveChainSkills']]) {
        install('js/plugins/' + name + '.js', alias + '.DataManager_onLoad = DataManager.onLoad;');
    }
    for (const method of ['create', 'isReady', 'onMapLoaded']) {
        install('js/rpg_scenes.js', 'Scene_Map.prototype.' + method + ' = function');
    }
    let transfers = 0;
    ctx.$gamePlayer.performTransfer = () => transfers++;
    for (const transfer of [true, false]) {
        ctx.$gamePlayer.isTransferring = () => transfer;
        const scene = new ctx.Scene_Map();
        scene.createDisplayObjects = noop;
        scene._mapLoaded = false;
        scene.create();
        assert.equal(scene.isReady(), false);
        await tick();
        assert.equal(scene.isReady(), true);
        assert.equal(ctx.$dataMap.meta.chapter, 'home');
        assert.equal(ctx.$dataMap.events[1].meta.door, true);
    }
    assert.deepEqual(requested, ['/data/Map999.json', '/data/Map039.json']);
    assert.equal(transfers, 1);
});

test('a transient map error retries, and a superseded retry cannot replace the destination', async () => {
    let available = false;
    const {ctx, loaded} = game({
        fetch: async url => available ? response({id: Number(url.match(/\d+/)[0])}) : {ok: false, status: 503}
    });
    const pending = [], shown = [];
    ctx.setTimeout = retry => pending.push(retry);
    ctx.clearTimeout = noop;
    ctx.SceneManager.stop = () => { ctx.SceneManager._stopped = true; };
    ctx.SceneManager.resume = () => { ctx.SceneManager._stopped = false; };
    ctx.Graphics.printLoadingError = url => shown.push(url);
    ctx.Graphics.eraseLoadingError = noop;
    const core = transform('js/rpg_core.js', source('js/rpg_core.js'));
    vm.runInContext(core.slice(core.indexOf('ResourceHandler._reloaders = [];')), ctx);
    await ctx.DataManager.loadMapData(1);
    assert.equal(ctx.$dataMap, null);
    for (let attempt = 0; attempt < 3; attempt++) {
        pending.shift()();
        await tick();
    }
    assert.equal(ctx.ResourceHandler.exists(), true);
    assert.equal(ctx.SceneManager._stopped, true);
    assert.deepEqual(shown, ['data/Map001.json']);
    available = true;
    ctx.ResourceHandler.retry();
    await tick();
    assert.deepEqual(loaded, [1]);
    assert.equal(ctx.ResourceHandler.exists(), false);
    assert.equal(ctx.SceneManager._stopped, false);
    available = false;
    await ctx.DataManager.loadMapData(3);
    available = true;
    await ctx.DataManager.loadMapData(2);
    await pending.shift()();
    assert.deepEqual(loaded, [1, 2]);
});

test('late map responses cannot publish data or schedule retries after the loading scene is abandoned', async () => {
    for (const outcome of [response({id: 132}), {ok: false, status: 503}]) {
        let settle;
        const {ctx, loaded, errors} = game({fetch: () => new Promise(resolve => {settle = resolve;})});
        const liveMap = {id: 92};
        const liveTiles = {layers: []};
        let cancelled = 0, retried = 0, stoppedLoading = 0;
        ctx.ResourceHandler.createLoader = () => Object.assign(() => {retried++;}, {cancel() {cancelled++;}});
        ctx.Graphics.endLoading = () => {stoppedLoading++;};
        ctx.SceneManager._scene = {name: 'loaded save'};
        const abandoned = ctx.DataManager.loadMapData(132);

        // An independently failed asset can unwind the load while this request is still in flight.
        ctx.SceneManager._scene = {name: 'file menu'};
        ctx.$dataMap = liveMap;
        ctx.DataManager._tempTiledData = liveTiles;
        settle(outcome);
        await abandoned;

        assert.equal(ctx.$dataMap, liveMap);
        assert.equal(ctx.DataManager._tempTiledData, liveTiles);
        assert.deepEqual(loaded, []);
        assert.deepEqual(errors, []);
        assert.equal(retried, 0);
        assert.equal(cancelled, 1);
        assert.equal(stoppedLoading, 1);
    }
});

test('map cancellation and failed attempts stop outstanding external tileset reads', async () => {
    const map = '/data/Map132.json';
    const tiled = '/maps/map132.json';
    const snow = '/maps/DW_SnowForest.json';

    for (const abandoned of [false, true]) {
        let firstResponse;
        let firstTileset;
        let retry;
        let readActualFiles = false;
        const {ctx, loaded} = game({
            host: {exists: key => key === tiled.slice(1)},
            fetch(url, {signal} = {}) {
                if (!readActualFiles && (url === map || url === snow)) {
                    return new Promise((resolve, reject) => {
                        if (url === map) firstResponse = resolve;
                        else firstTileset = {signal};
                        if (signal) signal.addEventListener('abort', () => reject(signal.reason), {once: true});
                    });
                }
                return Promise.resolve({ok: true, text: () => source(url.slice(1))});
            }
        });
        ctx.AbortController = AbortController;
        ctx.ResourceHandler.createLoader = (key, read) => Object.assign(() => {retry = read;}, {cancel: noop});
        const scene = ctx.SceneManager._scene = {name: 'loading snowy forest'};
        const pending = ctx.DataManager.loadMapData(132);
        await tick();
        assert.ok(firstTileset);
        if (abandoned) ctx.OmoriAndroid.cancelMapLoad(scene);
        else firstResponse({ok: false, status: 503});
        await tick();
        assert.equal(firstTileset.signal?.aborted, true, 'the old tileset must stop reading');
        await pending;
        assert.deepEqual(loaded, []);

        if (abandoned) {
            assert.equal(retry, undefined);
        } else {
            readActualFiles = true;
            await retry();
            const tileset = ctx.DataManager._tempTiledData.tilesets.find(tile => tile.source === 'DW_SnowForest.json');
            assert.equal(ctx.DataManager._mapLoader, true);
            assert.ok(tileset.tilecount > 0);
            assert.notEqual(ctx.$dataMap, null);
        }
    }
});

test('exhausted save-map retries leave the engine available when persistence can recover', async () => {
    const {ctx, loaded} = game({
        fetch: async url => url.endsWith('Map132.json') ? {ok: false, status: 503} : response({id: 92})
    });
    const saveMap = {};
    ctx.SceneManager._scene = saveMap;
    const timers = [];
    ctx.setTimeout = callback => timers.push(callback);
    ctx.Graphics.printLoadingError = () => assert.fail('Save recovery must not block the menu with Retry');
    ctx.SceneManager.stop = () => assert.fail('Save recovery must not stop the menu');
    let fallbackCount = 0;
    ctx.OmoriPersistence.failSaveMap = (owner, error) => {
        assert.equal(owner, saveMap);
        assert.match(error.message, /Map132\.json \(503\)/);
        fallbackCount++;
        ctx.SceneManager._scene = {};
        return true;
    };
    const core = transform('js/rpg_core.js', source('js/rpg_core.js'));
    vm.runInContext(core.slice(core.indexOf('ResourceHandler._reloaders = [];')), ctx);
    await ctx.DataManager.loadMapData(132);
    for (let attempt = 0; attempt < 3; attempt++) {
        timers.shift()();
        await tick();
    }
    assert.equal(fallbackCount, 1);
    assert.equal(ctx.ResourceHandler.exists(), false);
    assert.deepEqual(loaded, []);
    await ctx.DataManager.loadMapData(92);
    assert.deepEqual(loaded, [92]);
});

test('asynchronous desktop plugin errors reach the engine error handler', async () => {
    const {ctx, errors} = game({fetch: async () => response({id: 1})});
    ctx.require('fs').readFile('/data/Map001.json', () => { throw Error('invalid event metadata'); });
    await tick();
    assert.equal(errors[0].message, 'invalid event metadata');
});

test('fatal engine errors reach Android recovery before a desktop-only error view can fail', () => {
    const reports = [], logged = [];
    const ctx = vm.createContext({
        Graphics: {}, SceneManager: {stop() { this._stopped = true; }},
        AudioManager: {stopAll() { this.stopped = true; }}, console: {error: error => logged.push(error)}
    });
    ctx.window = ctx;
    ctx.OmoriHost = {reportFatalError: detail => reports.push(detail)};
    for (const [file, names] of [
        ['js/rpg_core.js', ['Graphics.printError']],
        ['js/plugins/YEP_CoreEngine.js', ['Graphics.printFullError', 'SceneManager.catchException']]
    ]) {
        const script = transform(file, source(file));
        for (const name of names) {
            const start = script.indexOf(name + ' = function(');
            assert.ok(start >= 0, name);
            vm.runInContext(script.slice(start).match(/^[\s\S]*?\r?\n\};/)[0], ctx);
        }
    }
    vm.runInContext('SceneManager.catchException(new Error("fatal battle event"));', ctx);
    assert.equal(ctx.Graphics._errorShowed, true);
    assert.equal(ctx.SceneManager._stopped, true);
    assert.equal(ctx.AudioManager.stopped, true);
    assert.match(reports[0], /^Error: fatal battle event\b/);
    assert.equal(reports[0], logged[0]);

    ctx.Graphics._errorShowed = false;
    vm.runInContext('SceneManager.catchException("broken plugin");', ctx);
    assert.equal(ctx.Graphics._errorShowed, true);
    assert.equal(reports[1], 'UnknownError: broken plugin');
});

test('a full disk during backup preserves the original slot even if a stale backup exists', () => {
    const {ctx, files} = game({host: {writeSave: () => false}});
    files.set('save/file1.rpgsave', 'current');
    files.set('save/file1.rpgsave.bak', 'old backup');
    ctx.DataManager.saveGameWithoutRescue = () => assert.fail('must keep the previous save');
    assert.equal(ctx.DataManager.saveGame(1), false);
    assert.equal(files.get('save/file1.rpgsave'), 'current');
});

test('metadata failure rolls back a slot replacement or a new slot without allocating storage', () => {
    const original = 'save/file1.rpgsave';
    const modified = new Map([[original, 100]]);
    const {ctx, files} = game({host: {
        writeSave(file, bytes) {
            files.set(file, bytes);
            modified.set(file, 300);
            return true;
        },
        backupSave(file) {
            files.set(file + '.bak', files.get(file));
            modified.set(file + '.bak', modified.get(file));
            return true;
        },
        renameSave(from, to) {
            files.set(to, files.get(from));
            modified.set(to, modified.get(from));
            return files.delete(from);
        }
    }});
    const data = ctx.DataManager;
    data._lastAccessedId = 3;
    files.set(original, 'previous bytes');
    data.saveGameWithoutRescue = function (id) {
        files.set('save/file' + id + '.rpgsave', 'new game');
        modified.set('save/file' + id + '.rpgsave', 300);
        this._lastAccessedId = id;
        throw Error('global.rpgsave: out of space');
    };
    assert.equal(data.saveGame(1), false);
    assert.equal(data.saveGame(2), false);
    assert.deepEqual([...files], [['save/file1.rpgsave', 'previous bytes']]);
    assert.equal(modified.get(original), 100, 'failed save cannot promote older progress in Continue');
    assert.equal(data._lastAccessedId, 3);
    data.saveGameWithoutRescue = id => files.set('save/file' + id + '.rpgsave', 'saved') && true;
    assert.equal(data.saveGame(1), true);
    assert.equal(files.get('save/file1.rpgsave'), 'saved');
});

test('the original save UI accepts input again after either slot or title-flag write fails', async () => {
    const file = 'js/plugins/YIN_OmoriFixes.js';
    const plugin = transform(file, source(file));
    const {ctx, files} = game({host: {writeSave: () => false}});
    files.set('save', '');
    ctx.Scene_OmoriFile = class {};
    ctx.StorageManager.localFileDirectoryPath = () => '/save/';
    ctx.StorageManager.cleanBackup = noop;
    vm.runInContext(source('js/rpg_objects.js'), ctx);
    vm.runInContext(source('android/port/persistence.js'), ctx);
    ctx.console.warn = noop;
    ctx.Playtime_Manager = {accumulator: 10};
    ctx.$dataSystem = {versionId: 8};
    ctx.Graphics.frameCount = 170;
    ctx.AudioManager.saveBgm = () => ({name: 'room_lively'});
    ctx.AudioManager.saveBgs = () => ({name: ''});
    ctx.$gameSystem = new ctx.Game_System();
    const before = {...ctx.$gameSystem};
    ctx.$gameSwitches = {value: () => false};
    let buzzes = 0;
    ctx.SoundManager = {playSave: noop, playBuzzer: () => buzzes++};
    for (const name of ['DataManager.writeToFileAsync', 'Scene_OmoriFile.prototype.backupSaveFile',
        'Scene_OmoriFile.prototype.saveGame']) {
        const start = plugin.indexOf(name + ' = function(');
        assert.ok(start >= 0);
        const method = plugin.slice(start).match(/^[\s\S]*?\r?\n\};?/)[0];
        vm.runInContext(method, ctx);
    }
    const scene = new ctx.Scene_OmoriFile();
    Object.assign(scene, {_saveIndex: 0, savefileId: () => 1, updateSaveIndexCursor: noop,
        _fileWindows: [{refresh: noop}], _promptWindow: {deactivate: noop, close: noop},
        _waitingWindow: {show() { this.visible = true; }, clear() { this.visible = false; }}});
    ctx.DataManager.saveGame = () => false;
    scene.saveGame();
    assert.equal(scene._waitingWindow.visible, false);
    assert.equal(scene._canSelect, true);
    assert.equal(buzzes, 1);
    assert.deepEqual({...ctx.$gameSystem}, before);

    // An exception in the stock prepare hook must return to the slot picker too.
    const saveBgm = ctx.AudioManager.saveBgm;
    ctx.AudioManager.saveBgm = () => { throw Error('audio unavailable'); };
    scene._canSelect = false;
    scene.saveGame();
    assert.equal(scene._waitingWindow.visible, false);
    assert.equal(scene._canSelect, true);
    assert.equal(buzzes, 2);
    assert.deepEqual({...ctx.$gameSystem}, before);
    ctx.AudioManager.saveBgm = saveBgm;

    scene._canSelect = false;
    ctx.DataManager.saveGame = () => true;
    scene.saveGame();
    assert.equal(ctx.$gameSystem._saveCount, before._saveCount + 1);
    assert.equal(ctx.$gameSystem._framesOnSave, 170);
    assert.equal(scene._waitingWindow.visible, true);
    await tick();
    assert.equal(scene._waitingWindow.visible, false);
    assert.equal(scene._canSelect, true);
    assert.equal(files.has('save/TITLEDATA'), false);
});

test('the Mom’s Car event writes one letter for every valid name, including slash keys', () => {
    const file = 'js/plugins/GTP_OmoriFixes.js';
    const plugin = transform(file, source(file));
    const method = plugin.match(/\$\.Print_Something_Txt = function\(\) \{[\s\S]*?\r?\n\t\}/)[0];
    const {ctx, files} = game();
    ctx.$ = {};
    ctx.StorageManager.localFileDirectoryPath = () => '/save/';
    let name = '阳光';
    ctx.$gameActors = {actor: () => ({name: () => name})};
    vm.runInContext(method, ctx);
    ctx.$.Print_Something_Txt();
    name = 'A/B\\C';
    ctx.$.Print_Something_Txt();
    assert.ok(files.get('save/___for_阳光___.txt').length > 100);
    assert.equal(files.get('save/___for_A_B_C___.txt'), files.get('save/___for_阳光___.txt'));
});

test('the authored Sprout Mole Dungeon switch keeps scrolling when its camera event is absent', () => {
    const map = JSON.parse(source('data/Map183.json'));
    const command = map.events[30].pages[0].list.find(entry =>
        entry.code === 356 && entry.parameters[0].startsWith('CAM EVENT'));
    const [name, ...args] = command.parameters[0].split(' ');
    assert.equal(map.events[Number(args[1])], null);

    const character = {screenX: () => 50, screenY: () => 30};
    const player = {...character};
    const ctx = vm.createContext({
        Game_Map: class {event(id) { return map.events[id] ? character : undefined; }},
        Game_Player: class {}, Game_Interpreter: class {}, Scene_Map: class {},
        PluginManager: {parameters: () => ({'Tile Size': '16'})},
        Graphics: {boxWidth: 100, boxHeight: 60}, $gamePlayer: player
    });
    ctx.$gameMap = new ctx.Game_Map();
    ctx.$gameMap.zoom = {x: 1, y: 1};
    const plugin = 'js/plugins/GALV_CamControl.js';
    vm.runInContext(transform(plugin, source(plugin)), ctx);

    const interpreter = new ctx.Game_Interpreter();
    interpreter.pluginCommand(name, args);
    assert.doesNotThrow(() => ctx.$gameMap.updateScroll());
    assert.equal(ctx.$gameMap.camTarget, player);
    assert.equal(ctx.$gameMap.camSpeed, 1200);
    assert.equal(ctx.$gameMap.savedCamTarget[0], 'PLAYER');

    interpreter.pluginCommand('CAM', ['EVENT', '54', '900']);
    assert.equal(ctx.$gameMap.camTarget, character);
    assert.equal(ctx.$gameMap.camSpeed, 900);
    assert.equal(ctx.$gameMap.savedCamTarget[0], 'EVENT');

    // Event scripts also call camTargetSet directly, bypassing the CAM command.
    ctx.$gameMap.camTargetSet(ctx.$gameMap.event(31), 700);
    assert.doesNotThrow(() => ctx.$gameMap.updateScroll());
    assert.equal(ctx.$gameMap.camTarget, player);
    assert.equal(ctx.$gameMap.camSpeed, 700);
});
