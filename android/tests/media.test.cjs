'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const {transform} = require('../port/transform.cjs');

const script = fs.readFileSync(path.join(__dirname, '../port/media.js'), 'utf8');
const coreFile = 'js/rpg_core.js';
const originalCore = fs.readFileSync(path.join(__dirname, '../..', coreFile), 'utf8');
const core = transform(coreFile, originalCore);
const yspScript = fs.readFileSync(path.join(__dirname, '../../js/plugins/YSP_VideoPlayer.js'), 'utf8');
const objects = fs.readFileSync(path.join(__dirname, '../../js/rpg_objects.js'), 'utf8');
const managers = fs.readFileSync(path.join(__dirname, '../../js/rpg_managers.js'), 'utf8');
const scenes = fs.readFileSync(path.join(__dirname, '../../js/rpg_scenes.js'), 'utf8');
const preloadFile = 'js/plugins/Aetherflow_PreloadEverything.js';
const preloadScript = transform(preloadFile, fs.readFileSync(path.join(__dirname, '../..', preloadFile), 'utf8'));
const yepCoreScript = fs.readFileSync(path.join(__dirname, '../../js/plugins/YEP_CoreEngine.js'), 'utf8');
const battleScript = fs.readFileSync(path.join(__dirname, '../../js/plugins/Omori Battle System.js'), 'utf8');
const fixesScript = fs.readFileSync(path.join(__dirname, '../../js/plugins/GTP_OmoriFixes.js'), 'utf8');
const waitScript = fs.readFileSync(path.join(__dirname, '../../js/plugins/SRD_WaitOptions.js'), 'utf8');

function methods(source, begin, end) {
    return source.slice(source.indexOf(begin), source.indexOf(end, source.indexOf(begin)));
}

function movie() {
    const listeners = new Map();
    return {
        paused: true, ended: false, loop: false, currentTime: 0, duration: 15, plays: 0, pauses: 0, loads: 0, urls: [],
        networkState: 0, NETWORK_NO_SOURCE: 3,
        play() { this.plays++; this.paused = false; return Promise.resolve(); },
        pause() { this.pauses++; this.paused = true; },
        load() { this.loads++; this.currentTime = 0; this.paused = true; this.ended = false; this.urls.push(this.src); },
        removeAttribute(name) { delete this[name]; },
        addEventListener(name, fn) {
            if (!listeners.has(name)) listeners.set(name, new Set());
            listeners.get(name).add(fn);
        },
        removeEventListener(name, fn) { listeners.get(name)?.delete(fn); },
        emit(name) {
            for (const fn of listeners.get(name) || []) fn();
            this['on' + name]?.();
        }
    };
}

function game(audioGlobals = {}) {
    const events = new Map();
    const document = {
        hidden: false,
        addEventListener(event, handler) {
            if (!events.has(event)) events.set(event, []);
            events.get(event).push(handler);
        },
        emit(event) {
            for (const handler of events.get(event) || []) handler();
        }
    };
    const audio = {
        state: 'running', calls: [],
        suspend() { this.calls.push('suspend'); this.state = 'suspended'; return Promise.resolve(); },
        resume() { this.calls.push('resume'); this.state = 'running'; return Promise.resolve(); }
    };
    const cache = new Set();
    const PIXI = {
        Sprite: class {
            constructor(texture) { this.texture = texture; }
            addChild(child) { child.parent = this; }
            removeChild(child) { assert.equal(child.parent, this); child.parent = null; }
            destroy() { this._destroyed = true; this.texture = null; }
        },
        Texture: {fromVideo(url) {
            const source = movie();
            source.src = url;
            const baseTexture = {source, hasLoaded: false, _onCanPlay() { this.hasLoaded = true; }};
            cache.add(baseTexture);
            return {baseTexture, destroy(destroyBase) {
                assert.equal(destroyBase, true);
                cache.delete(this.baseTexture);
                source.removeAttribute('src');
                source.load();
                this.baseTexture.source = null;
                this.baseTexture = null;
            }};
        }}
    };
    const WebAudio = {_context: audio, unlocked: 0, _onTouchStart() { this.unlocked++; }};
    const Graphics = {
        _video: movie(),
        isVideoPlaying() { return this.visible || this._videoLoading; },
        _isVideoVisible() { return this.visible; },
        _updateVisibility(value) { this.visible = value; },
        printLoadingError(url) { this.loadingError = url; },
        eraseLoadingError() { this.loadingError = null; }
    };
    class Spriteset_Base extends PIXI.Sprite { createUpperLayer() {} }
    function scene() {
        const _spriteset = new Spriteset_Base();
        _spriteset.createUpperLayer();
        return {_spriteset};
    }
    class Scene_OmoriTitleScreen {}
    const SceneManager = {
        goto(sceneType) { this._nextScene = new sceneType(); },
        changeScene() { this._scene = this._nextScene || scene(); this._nextScene = null; },
        updateScene(update) { if (this.isFocus()) update(); },
        stop() { this._stopped = this.stopped = true; },
        resume() { this._stopped = this.stopped = false; }
    };
    function Game_Interpreter() { this._branch = {}; this._indent = 0; this._waitConditions = []; }
    const scheduled = [];
    const window = {};
    const context = vm.createContext({window, document, Graphics, SceneManager, Scene_OmoriTitleScreen, WebAudio, PIXI,
        Sprite: PIXI.Sprite, Spriteset_Base, Game_Interpreter, ...audioGlobals,
        setTimeout(callback) { scheduled.push(callback); return callback; },
        clearTimeout(callback) {
            const index = scheduled.indexOf(callback);
            if (index >= 0) scheduled.splice(index, 1);
        }});
    vm.runInContext(yspScript, context);
    context.ysp = window.ysp;
    const player = window.ysp.VideoPlayer;
    SceneManager.changeScene();
    vm.runInContext(methods(core, 'Graphics.playVideo =', 'Graphics.isVideoPlaying ='), context);
    vm.runInContext(core.slice(core.indexOf('function ResourceHandler() {')), context);
    vm.runInContext(methods(objects, 'Game_Interpreter.prototype.isRunning =', 'Game_Interpreter.prototype.command101 ='), context);
    vm.runInContext(methods(objects, 'Game_Interpreter.prototype.command111 =', 'Game_Interpreter.prototype.command112 ='), context);
    vm.runInContext(methods(objects, 'Game_Interpreter.prototype.command355 =', 'Game_Interpreter.prototype.command356 ='), context);
    if (audioGlobals.AudioManager) {
        if (audioGlobals.XMLHttpRequest) {
            vm.runInContext(methods(core, 'function WebAudio() {', 'function Html5Audio() {'), context);
            vm.runInContext(methods(managers, 'AudioManager.isCurrentBgm =', 'AudioManager.playSe ='), context);
            vm.runInContext(methods(managers, 'AudioManager.updateSeParameters =', 'AudioManager.stopAll ='), context);
            vm.runInContext(methods(managers, 'AudioManager.saveBgm =', 'AudioManager.createBuffer ='), context);
            vm.runInContext(methods(managers, 'AudioManager.createBuffer =', 'AudioManager.audioFileExt ='), context);
            vm.runInContext(methods(managers, 'AudioManager.shouldUseHtml5Audio =', 'AudioManager.checkErrors ='), context);
            vm.runInContext(methods(objects, 'Game_Interpreter.prototype.command241 =', 'Game_Interpreter.prototype.command261 ='), context);
            vm.runInContext(methods(battleScript, 'AudioManager._dangerBgs = null;', '//============================================================================='), context);
            vm.runInContext(methods(fixesScript, 'AudioManager.areAllSECompleted =', '\t//#####'), context);
            context.Game_Interpreter.prototype.pluginCommand = function () {};
            context.PluginManager = {parameters: () => ({'SE Wait Buffer': '4'})};
            vm.runInContext(methods(objects, 'Game_Interpreter.prototype.command356 =', 'Game_Interpreter.prototype.pluginCommand ='), context);
            vm.runInContext(waitScript, context);
        }
        vm.runInContext(methods(preloadScript, 'function AudioCache()', 'Aetherflow.Preload.DataManager_onLoad = '), context);
        context.Yanfly = {Core: {}};
        vm.runInContext(methods(core, 'Object.defineProperties(Array.prototype', 'function Utils()'), context);
        vm.runInContext(methods(yepCoreScript, 'Yanfly.Core.AudioManager_playSe =', '//============================================================================='), context);
        vm.runInContext(methods(core, 'WebAudio.prototype._onLoad =', 'WebAudio.prototype._readLoopComments ='), context);
    }
    vm.runInContext(script, context);
    const media = window.OmoriAndroidMedia;
    media.install();
    context.WebAudio._context = audio;
    context.WebAudio._setupEventHandlers();
    audio.calls.length = 0;
    return {media, document, WebAudio: context.WebAudio, audio, Graphics, SceneManager, cache, player, scheduled, context,
        Game_Interpreter, ResourceHandler: context.ResourceHandler, AudioCache: context.AudioCache};
}

test('opening the layout editor keeps audio and both movie clocks paused across Android focus changes', () => {
    const {media, document, audio, WebAudio, Graphics, SceneManager, player} = game();
    Graphics._onVideoLoad();
    Graphics._video.currentTime = 7;
    const inScene = player.newVideo('in-scene.webm', 1).texture.baseTexture.source;
    player.playVideoById(1);
    inScene.currentTime = 4;
    inScene.pause(); // A WebView can pause its own media before reporting the window change.
    media.setEditing(true);
    document.emit('mousedown');
    document.emit('touchend');
    Graphics._onTouchEnd();
    assert.equal(WebAudio.unlocked, 0);
    media.setWindowActive(false);
    media.setEditing(false);
    document.hidden = true;
    media.setWindowActive(true);
    assert.equal(SceneManager.isFocus(), false);
    assert.equal(audio.state, 'suspended');
    assert.equal(Graphics._video.paused, true);
    assert.equal(inScene.paused, true);
    document.hidden = false;
    document.emit('visibilitychange');
    assert.equal(SceneManager.isFocus(), true);
    for (let frame = 0; frame < 60; frame++) {
        SceneManager.updateWebAudio();
        SceneManager.updateVideos();
    }
    assert.deepEqual(audio.calls, ['suspend', 'resume']);
    assert.deepEqual([Graphics._video.currentTime, inScene.currentTime], [7, 4]);
    assert.deepEqual([Graphics._video.plays, inScene.plays], [2, 2]);
});

test('movies loaded while inactive wait for the game, and stopped or merely prepared videos stay paused', () => {
    const {media, Graphics, player} = game();
    const prepared = player.newVideo('prepared.webm', 1).texture.baseTexture.source;
    const stopped = player.newVideo('stopped.webm', 2).texture.baseTexture.source;
    media.setWindowActive(false);
    Graphics._onVideoLoad();
    player.playVideoById(2);
    player.stopVideoById(2);
    assert.equal(Graphics._video.plays, 0);
    media.setWindowActive(true);
    assert.deepEqual([Graphics._video.plays, prepared.plays, stopped.plays], [1, 0, 0]);
});

test('a movie retries in place and resumes from its last position after the layout editor closes', () => {
    const {media, player, scheduled} = game();
    const sprite = player.newVideo('cutscene.webm', 1);
    const texture = sprite.texture.baseTexture;
    const source = texture.source;
    texture._onCanPlay();
    player.playVideoById(1);
    source.currentTime = 6;
    source.emit('error');
    source.emit('error');
    assert.equal(player.isReady(), false);
    assert.equal(scheduled.length, 1);
    scheduled.shift()();
    assert.equal(source.loads, 1);
    media.setEditing(true);
    source.emit('canplay');
    assert.equal(player.isReady(), true);
    assert.equal(source.currentTime, 6);
    assert.equal(source.plays, 1);
    media.setEditing(false);
    assert.equal(source.plays, 2);
    assert.equal(player.getVideoById(1), sprite);
});

test('persistent movie failures show MV Retry and a successful reload clears the stalled cache', () => {
    const {player, scheduled, Graphics, SceneManager, ResourceHandler} = game();
    const texture = player.loadVideo('credits.webm').baseTexture;
    const source = texture.source;
    assert.equal(player.isReady('credits.webm'), false);
    source.emit('error');
    for (let attempt = 0; attempt < 3; attempt++) {
        scheduled.shift()();
        source.emit('error');
    }
    assert.equal(ResourceHandler.exists(), true);
    assert.equal(SceneManager.stopped, true);
    assert.equal(Graphics.loadingError, 'movies/credits.webm');
    ResourceHandler.retry();
    source.emit('canplaythrough');
    assert.equal(ResourceHandler.exists(), false);
    assert.equal(SceneManager.stopped, false);
    assert.equal(player.isReady(), true);
    assert.equal(source.plays, 0);
    assert.equal(player.loadVideo('credits.webm').baseTexture, texture);
});

test('releasing a failed movie cancels its pending retry', () => {
    const {player, scheduled, SceneManager, ResourceHandler} = game();
    const source = player.loadVideo('preloaded.webm').baseTexture.source;
    assert.equal(player.isReady('preloaded.webm'), false);
    source.emit('error');
    player.releaseVideo('preloaded.webm');
    const retiredLoads = source.loads;
    assert.equal(scheduled.length, 0);
    source.emit('error');
    assert.equal(source.loads, retiredLoads);
    assert.equal(ResourceHandler.exists(), false);
    assert.equal(scheduled.length, 0);
    assert.equal(player.isReady(), true);

    const exhausted = player.loadVideo('abandoned.webm').baseTexture.source;
    assert.equal(player.isReady('abandoned.webm'), false);
    exhausted.emit('error');
    for (let attempt = 0; attempt < 3; attempt++) {
        scheduled.shift()();
        exhausted.emit('error');
    }
    assert.equal(ResourceHandler.exists(), true);
    assert.equal(SceneManager.stopped, true);
    player.releaseVideo('abandoned.webm');
    assert.equal(ResourceHandler.exists(), false);
    assert.equal(SceneManager.stopped, false);
});

test('an optional bad ending preload cannot stop a different scene or block its good ending wait', () => {
    const {player, scheduled, SceneManager, Game_Interpreter, ResourceHandler} = game();
    const hospital = JSON.parse(fs.readFileSync(path.join(__dirname, '../../data/Map390.json'), 'utf8'));
    const bad = 'Bad End Credits Draft 4.webm';
    const good = 'Good End Credits Draft 5.webm';
    const parallel = hospital.events[22].pages[1];
    assert.deepEqual(parallel.list[1].parameters, [`ysp.VideoPlayer.loadVideo('${bad}')`]);
    const unused = player.loadVideo(bad).baseTexture.source;
    unused.emit('error');
    assert.equal(scheduled.length, 0);
    SceneManager.changeScene();
    const loadedGood = player.loadVideo(good).baseTexture;
    loadedGood._onCanPlay();
    let wait = new Game_Interpreter();
    wait._list = hospital.events[12].pages[1].list;
    wait._index = 86;
    wait._indent = wait._list[wait._index].indent;
    wait._params = wait._list[wait._index].parameters;
    assert.equal(wait.command111(), true);
    assert.equal(wait._branch[wait._indent], true);
    assert.equal(player.isReady(), true);
    assert.equal(ResourceHandler.exists(), false);
    assert.notEqual(SceneManager.stopped, true);

    wait = new Game_Interpreter();
    wait._list = hospital.events[11].pages[0].list;
    wait._index = 20;
    wait._indent = wait._list[wait._index].indent;
    wait._params = wait._list[wait._index].parameters;
    assert.equal(wait.command111(), true);
    assert.equal(wait._branch[wait._indent], false);
    assert.equal(scheduled.length, 1);
    scheduled.shift()();
    assert.equal(unused.loads, 1);
    unused.emit('canplay');
    wait._index = 20;
    wait.command111();
    assert.equal(wait._branch[wait._indent], true);
});

test('returning to the title releases the hospital’s unused ending preload', () => {
    const {player, cache, SceneManager, Game_Interpreter} = game();
    const bad = 'Bad End Credits Draft 4.webm';
    const preload = new Game_Interpreter();
    preload._list = mapEventList('Map390.json', 22, 1);
    preload._index = 1;
    preload.command355();
    assert.equal(cache.size, 1);
    const texture = player.loadVideo(bad);
    const base = texture.baseTexture;
    const source = base.source;
    base._onCanPlay();

    SceneManager.changeScene();
    assert.equal(cache.has(base), true);
    const ending = new Game_Interpreter();
    ending._list = mapEventList('Map390.json', 12, 1);
    ending._index = 154;
    ending.command355();
    SceneManager.changeScene();

    assert.equal(cache.has(base), false);
    assert.equal(texture.baseTexture, null);
    assert.equal(source.src, undefined);
    const fresh = player.loadVideo(bad);
    assert.notEqual(fresh.baseTexture.source, source);
});

test('leaving a scene cancels the retry of its required movie, even before a sprite exists', () => {
    const {player, SceneManager, scheduled, ResourceHandler} = game();
    const source = player.loadVideo('bookcase.webm').baseTexture.source;
    assert.equal(player.isReady('bookcase.webm'), false);
    source.emit('error');
    SceneManager.changeScene();
    const retiredLoads = source.loads;
    assert.equal(scheduled.length, 0);
    source.emit('error');
    assert.equal(source.loads, retiredLoads);
    assert.equal(ResourceHandler.exists(), false);
    assert.equal(player.isReady(), true);
});

function mapEventList(mapName, eventId, page, staged = true) {
    const source = fs.readFileSync(path.join(__dirname, '../../data', mapName), 'utf8');
    const map = JSON.parse(staged ? transform('data/' + mapName, source) : source);
    return map.events[eventId].pages[page].list;
}

function spriteMovieEvent(mapName, eventId, page, {start = 4, end = 13} = {}) {
    const fixture = game();
    const {context, Game_Interpreter, Graphics, SceneManager} = fixture;
    const list = mapEventList(mapName, eventId, page);
    const tints = [];
    Graphics.frameCount = 0;
    SceneManager.isSceneChanging = () => false;
    SceneManager._scene.startFadeIn = () => {};
    context.$gameMessage = {isBusy: () => false};
    context.$gameScreen = {startFadeIn() {}, startTint: (_, duration) => tints.push(duration)};
    context.AudioManager = {fadeOutBgm() {}, playSe() {}};
    for (const [first, last] of [[222, 224], [230, 231], [242, 243], [250, 251]]) {
        vm.runInContext(methods(objects, `Game_Interpreter.prototype.command${first} =`,
            `Game_Interpreter.prototype.command${last} =`), context);
    }
    const interpreter = new Game_Interpreter();
    Object.assign(interpreter, {_list: list, _index: start, _frameCount: 0, _freezeChecker: 0, _waitCount: 0, _waitMode: ''});
    function tick(count = 1, current = interpreter) {
        for (let frame = 0; frame < count; frame++) {
            Graphics.frameCount++;
            if (!SceneManager.stopped && current._index <= end) SceneManager.updateScene(() => current.update());
        }
    }
    return {...fixture, interpreter, tick, tints};
}

test('the final battle reveals the screen one second into its movie even when Android pauses playback', () => {
    const file = 'data/Troops.json';
    const data = fs.readFileSync(path.join(__dirname, '../..', file), 'utf8');
    const list = JSON.parse(transform(file, data))[891].pages[0].list;
    const stop = list.findIndex(command => command.code === 355 &&
        command.parameters[0] === 'ysp.VideoPlayer.stopVideoById(1)');
    assert.ok(stop > 64);

    for (const beforePause of [0, 0.25]) {
        const {media, Graphics, SceneManager, player, scheduled, context, Game_Interpreter} = game();
        SceneManager.isSceneChanging = () => false;
        for (const name of ['_faceWindowsContainer', '_helpWindow', '_logWindow']) {
            SceneManager._scene[name] = {visible: true};
        }
        context.PluginManager = {parameters: () => ({})};
        context.$gameMessage = {isBusy: () => false};
        context.Game_Interpreter.prototype.pluginCommand = function () {};
        vm.runInContext(methods(objects, 'Game_Interpreter.prototype.command356 =', 'Game_Interpreter.prototype.pluginCommand ='), context);
        vm.runInContext(waitScript, context);
        vm.runInContext(methods(fixesScript, 'ysp.VideoPlayer.hasVideoFinished =', '\t//#####'), context);

        const cues = [];
        context.$gameScreen = {
            startFadeIn(duration) { cues.push(['fade', duration, source.currentTime]); },
            startTint(tone, duration) { cues.push(['tint', [...tone], duration, source.currentTime]); }
        };
        const texture = player.loadVideo('player_keeps_going.webm');
        texture.baseTexture._onCanPlay();
        const {source} = texture.baseTexture;
        const interpreter = new Game_Interpreter();
        Object.assign(interpreter, {_list: list.slice(0, stop + 1), _index: 64, _frameCount: 0,
            _freezeChecker: 0, _waitCount: 0, _waitMode: ''});
        Graphics.frameCount = 0;
        function tick() {
            Graphics.frameCount++;
            SceneManager.updateScene(() => interpreter.update());
        }

        tick();
        assert.equal(player.getVideoById(1).texture, texture);
        assert.equal(SceneManager._scene._faceWindowsContainer.visible, false);
        source.currentTime = beforePause;
        tick();
        if (beforePause) media.setWindowActive(false);
        for (const elapsed of scheduled.splice(0)) elapsed(); // The old wall timer could fire while the clip was frozen.
        tick();
        assert.equal(source.currentTime, beforePause);
        assert.deepEqual(cues, []);

        media.setWindowActive(true);
        source.currentTime = 0.99;
        tick();
        assert.deepEqual(cues, []);
        source.currentTime = 1.01;
        tick();
        assert.deepEqual(cues, [['fade', 1, 1.01], ['tint', [255, 255, 255, 255], 1, 1.01]]);
        source.currentTime = source.duration;
        tick();
        assert.equal(player.getVideoById(1), undefined);
        assert.equal(cues.length, 2);
    }
});

test('both White Space doors play the original cue with their first video frame and preserve the full fade', () => {
    for (const [map, eventId, page] of [['Map005.json', 128, 0], ['Map088.json', 6, 5]]) {
        for (const delay of [0, 150]) {
            const {interpreter, player, tick, tints, context} = spriteMovieEvent(map, eventId, page);
            const cue = mapEventList(map, eventId, page, false)[6].parameters[0];
            const sounds = [];
            context.AudioManager.playSe = effect => sounds.push(effect);
            tick(21);
            const texture = player.loadVideo('whitespace_something.webm');
            const {source} = texture.baseTexture;
            texture.baseTexture._onCanPlay();
            tick(delay); // The platform has requested playback but has yet to advance a frame.
            assert.deepEqual(sounds, []);
            assert.equal(source.plays, 1);
            assert.equal(interpreter._index, 8);
            assert.deepEqual(tints, []);

            source.currentTime = 1 / 30;
            tick(1);
            assert.deepEqual(sounds, [cue]);
            assert.deepEqual(tints, [1]);
            tick(39);
            assert.equal(player.getVideoById(1).texture, texture);
            tick(60);
            assert.equal(player.getVideoById(1), undefined);
            assert.deepEqual(tints, [1, 30, 1]);
            assert.deepEqual(sounds, [cue]);
        }
    }
});

test('the Map088 White Space event keeps waiting through failure and resumes its movie after restore', () => {
    const {Game_Interpreter, interpreter, player, tick, tints, scheduled, Graphics, SceneManager, ResourceHandler} =
        spriteMovieEvent('Map088.json', 6, 5);
    tick(1);
    const texture = player.loadVideo('whitespace_something.webm');
    const {source} = texture.baseTexture;
    source.emit('error');
    tick(60);
    for (let attempt = 0; attempt < 3; attempt++) {
        scheduled.shift()();
        source.emit('error');
        tick(60);
    }
    assert.equal(ResourceHandler.exists(), true);
    assert.equal(Graphics.loadingError, 'movies/whitespace_something.webm');
    assert.equal(SceneManager.stopped, true);
    assert.equal(interpreter._index, 8);
    assert.deepEqual(tints, []);

    ResourceHandler.retry();
    source.emit('canplay');
    tick(1);
    assert.equal(interpreter._index, 8);
    assert.equal(source.plays, 1);

    const restored = Object.assign(new Game_Interpreter(), JSON.parse(JSON.stringify(interpreter)));
    // Android versions through .16 saved this wait with a dedicated string.
    restored._waitMode = 'omoriWhiteSpaceMovieStart';
    restored._list = mapEventList('Map088.json', 6, 5, false);
    restored._index = 9; // In the old sequence the cue has already played.
    delete restored._omoriMovie;
    SceneManager.changeScene();
    SceneManager._scene.startFadeIn = () => {};
    assert.equal(player.getVideoById(1), undefined);
    tick(1, restored);
    const restarted = player.getVideoById(1).texture.baseTexture;
    assert.notEqual(restarted.source, source);
    assert.equal(restarted.source.plays, 1);
    restarted._onCanPlay();
    restarted.source.currentTime = 1 / 30;
    tick(100, restored);
    assert.equal(restored._waitMode, '');
    assert.equal(player.getVideoById(1), undefined);
    assert.deepEqual(tints, [1, 30, 1]);
});

test('the Black Space Stump cutscene ignores the absent loop target and keeps all 620 frames after startup', () => {
    for (const [page, start, play, stop] of [[1, 148, 150, 159], [2, 160, 161, 170]]) {
        const {interpreter, player, tick, tints} = spriteMovieEvent('Map306.json', 2, page, {start, end: stop});
        tick(21);
        const clip = player.getVideoById(1).texture.baseTexture;
        assert.equal(clip.source.loop, false);
        assert.equal(interpreter._index, play + 3);
        assert.deepEqual(tints, []);

        tick(500);
        clip._onCanPlay();
        tick(60);
        assert.equal(interpreter._index, play + 3);
        assert.deepEqual(tints, []);

        clip.source.currentTime = 1 / 30;
        tick(1);
        assert.deepEqual(tints, [1]);
        assert.equal(interpreter._waitCount, 24); // MV's fade-in command has its own wait.
        tick(25);
        assert.equal(interpreter._waitCount, 619);
        tick(619);
        assert.equal(player.getVideoById(1).texture.baseTexture, clip);
        tick(31);
        assert.equal(player.getVideoById(1), undefined);
        assert.deepEqual(tints, [1, 30]);
    }
});

test('saved playtime excludes automatic movie retries even when recovery finishes in the background', () => {
    const {context, player, scheduled} = game();
    let now = 100, wall = 1700000000000;
    context.performance = {now: () => now};
    context.Date = {now: () => wall};
    context.window.OmoriHost = {gameLanguage: () => 'sc'};
    context.OmoriAndroidMedia = context.window.OmoriAndroidMedia;
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../port/runtime.js'), 'utf8'), context);
    context.OmoriAndroid = context.window.OmoriAndroid;
    context.Game_System = class {initialize() {} onBeforeSave() {}};
    const fixes = transform('js/plugins/GTP_OmoriFixes.js', fixesScript);
    const end = fixes.indexOf('\n\t}', fixes.indexOf('playtime() {', fixes.indexOf('Playtime_Manager = class {')));
    vm.runInContext(fixes.slice(fixes.indexOf('Playtime_Manager = class {'), end + 3), context);
    const system = new context.Game_System();
    system.initialize();
    context.Playtime_Manager.clear();
    const base = player.newVideo('whitespace_something.webm', 1).texture.baseTexture;
    base._onCanPlay();
    player.playVideoById(1);

    now += 1000;
    base.source.emit('error');
    now += 3000;
    wall -= 3600000;
    scheduled.shift()();
    base.source.emit('canplay');
    now += 500;
    base.source.emit('error');
    now += 2500;
    context.OmoriAndroid.setWindowActive(false);
    scheduled.shift()();
    base.source.emit('canplay');
    now += 30000;
    context.OmoriAndroid.setWindowActive(true);
    now += 500;
    system.onBeforeSave();
    assert.equal(system._playtime, 2000);
});

test('the Neighbors Room door keeps its movie, effect and event in step through a mid-play retry', () => {
    const {interpreter, player, tick, tints, scheduled, SceneManager, audio, media, context} =
        spriteMovieEvent('Map088.json', 6, 5);
    const sounds = [];
    context.AudioManager.playSe = effect => sounds.push(effect.name);
    tick(21);
    const base = player.getVideoById(1).texture.baseTexture;
    const {source} = base;
    base._onCanPlay();
    source.currentTime = 1 / 30;
    tick(26);
    assert.deepEqual(sounds, ['SE_something_disappears']);
    assert.equal(interpreter._waitCount, 9);
    tick(3);
    source.currentTime = 0.5;
    const remaining = interpreter._waitCount;
    const command = interpreter._index;

    source.emit('error');
    assert.equal(source.paused, true);
    assert.equal(scheduled.length, 1);
    assert.equal(SceneManager.stopped, undefined); // Backoff is already holding playback before MV Retry.
    tick(30);
    assert.equal(interpreter._index, command);
    assert.equal(interpreter._waitCount, remaining);
    assert.equal(audio.state, 'suspended');

    media.setWindowActive(false);
    scheduled.shift()();
    source.emit('canplay');
    assert.equal(source.currentTime, 0.5);
    assert.equal(source.paused, true);
    assert.equal(audio.state, 'suspended');
    tick(45);
    assert.equal(interpreter._waitCount, remaining);

    media.setWindowActive(true);
    assert.equal(source.paused, false);
    assert.equal(source.plays, 2);
    assert.equal(audio.state, 'running');
    tick(remaining);
    assert.equal(player.getVideoById(1).texture.baseTexture, base);
    tick(31);
    assert.equal(player.getVideoById(1), undefined);
    assert.deepEqual(sounds, ['SE_something_disappears']);
    assert.deepEqual(tints, [1, 30, 1]);
});

test('restoring the intro while a loop is starting restarts the same clip before its scripted wait', () => {
    const {Game_Interpreter, interpreter, player, SceneManager, tick} =
        spriteMovieEvent('Map001.json', 8, 1, {start: 20, end: 23});
    tick(1);
    const first = player.getVideoById(1).texture.baseTexture;
    assert.equal(first.source.loop, true);
    tick(230);
    assert.equal(interpreter._index, 23);
    assert.equal(interpreter._waitCount, 0);

    const restored = Object.assign(new Game_Interpreter(), JSON.parse(JSON.stringify(interpreter)));
    SceneManager.changeScene();
    assert.equal(player.getVideoById(1), undefined);
    tick(1, restored);
    const resumed = player.getVideoById(1).texture.baseTexture;
    assert.notEqual(resumed.source, first.source);
    assert.equal(resumed.source.loop, true);
    resumed._onCanPlay();
    resumed.source.currentTime = 1 / 30;
    tick(1, restored);
    assert.equal(restored._waitCount, 206);
    assert.equal(restored._waitMode, '');
});

test('simultaneous loading errors keep both movies paused until the last cancellation and foreground return', () => {
    const {media, Graphics, player, ResourceHandler} = game();
    const fullscreen = Graphics._video;
    Graphics._onVideoLoad();
    fullscreen.currentTime = 7;
    const sprite = player.newVideo('scene.webm', 1).texture.baseTexture.source;
    player.playVideoById(1);
    sprite.currentTime = 4;

    const first = ResourceHandler.createLoader('data/Map005.json', () => {}, null, []);
    const second = ResourceHandler.createLoader('audio/bgm/other.ogg', () => {}, null, []);
    first();
    second();
    assert.deepEqual([fullscreen.paused, sprite.paused], [true, true]);
    assert.deepEqual([fullscreen.pauses, sprite.pauses], [1, 1]);
    first.cancel();
    assert.equal(Graphics.loadingError, 'audio/bgm/other.ogg');
    assert.deepEqual([fullscreen.paused, sprite.paused], [true, true]);

    media.setWindowActive(false);
    media.setEditing(true);
    second.cancel();
    assert.equal(ResourceHandler.exists(), false);
    assert.deepEqual([fullscreen.paused, sprite.paused], [true, true]);
    media.setWindowActive(true);
    assert.deepEqual([fullscreen.paused, sprite.paused], [true, true]);
    media.setEditing(false);
    assert.deepEqual([fullscreen.currentTime, sprite.currentTime], [7, 4]);
    assert.deepEqual([fullscreen.plays, sprite.plays], [2, 2]);
});

test('a WebView play promise completing during Retry cannot wake a paused movie', async () => {
    const {player, ResourceHandler} = game();
    const source = player.newVideo('deferred.webm', 1).texture.baseTexture.source;
    let finish;
    source.play = function () {
        this.plays++;
        return new Promise(resolve => {
            finish = () => {
                this.paused = false;
                resolve();
            };
        });
    };
    player.playVideoById(1);
    const fail = ResourceHandler.createLoader('data/Map005.json', () => {}, null, []);
    fail();
    finish();
    await Promise.resolve();
    assert.equal(source.paused, true);
    assert.equal(source.pauses, 1);
    fail.cancel();
    finish();
    await Promise.resolve();
    assert.equal(source.plays, 2);
    assert.equal(source.paused, false);
});

test('an automatically recovered movie seeks before clearing its last Retry and resumes once', () => {
    const {player, scheduled, ResourceHandler} = game();
    const source = player.newVideo('scene.webm', 1).texture.baseTexture.source;
    const play = source.play;
    const positions = [];
    source.play = function () {
        positions.push(this.currentTime);
        return play.call(this);
    };
    player.playVideoById(1);
    source.currentTime = 6;
    source.emit('error');
    for (let attempt = 0; attempt < 3; attempt++) {
        scheduled.shift()();
        source.emit('error');
    }
    assert.equal(ResourceHandler.exists(), true);
    assert.equal(source.currentTime, 0);
    source.emit('canplay');
    assert.equal(ResourceHandler.exists(), false);
    assert.deepEqual(positions, [0, 6]);
    assert.equal(source.paused, false);
});

test('fullscreen loading failures keep the event waiting until Retry really plays the requested movie', () => {
    const {media, Graphics, SceneManager, scheduled, ResourceHandler} = game();
    const source = Graphics._video;
    const url = 'movies/final_duet.webm';
    Graphics.playVideo(url);
    source.emit('error');
    source.emit('error');
    for (let attempt = 0; attempt < 3; attempt++) {
        scheduled.shift()();
        source.emit('error');
    }
    source.emit('ended'); // A late callback from a failed attempt cannot end the wait.
    assert.equal(ResourceHandler.exists(), true);
    assert.equal(Graphics.loadingError, url);
    assert.equal(Graphics.isVideoPlaying(), true);
    assert.equal(SceneManager.stopped, true);
    media.setWindowActive(false);
    ResourceHandler.retry();
    source.emit('loadeddata');
    assert.equal(source.plays, 0);
    assert.equal(Graphics.isVideoPlaying(), true);
    assert.equal(SceneManager.stopped, false);
    assert.deepEqual(source.urls, Array(5).fill(url));
    media.setWindowActive(true);
    assert.equal(source.plays, 1);
    source.emit('ended');
    assert.equal(Graphics.isVideoPlaying(), false);
    assert.equal(source.src, undefined);
});

test('fullscreen retry near the last frame resumes near the end without advancing the event early', () => {
    const {Graphics, scheduled} = game();
    const source = Graphics._video;
    Graphics.playVideo('movies/final_duet.webm');
    source.emit('loadeddata');
    source.currentTime = source.duration;
    source.emit('error');
    assert.equal(source.paused, true);
    assert.equal(Graphics.isVideoPlaying(), true);
    scheduled.shift()();
    source.emit('loadeddata');
    assert.ok(source.currentTime > source.duration - 0.1 && source.currentTime < source.duration);
    assert.equal(source.plays, 2);
    source.emit('ended');
    assert.equal(Graphics.isVideoPlaying(), false);
});

test('stopping one video keeps a shared active texture alive and releases it after the last stop', () => {
    const {player, cache} = game();
    const name = 'bookcase_animation_final.webm';
    const texture = player.loadVideo(name);
    const base = texture.baseTexture;
    const source = base.source;
    player.newVideo(name, 1);
    player.newVideo(name, 2);
    player.playVideoById(1);
    player.playVideoById(2);
    player.releaseVideo(name); // Explicit release is deferred while either sprite is live.
    player.stopVideoById(1);
    assert.equal(source.paused, false);
    assert.equal(player.getVideoById(2).texture, texture);
    assert.equal(cache.has(base), true);
    player.stopVideoById(2);
    assert.equal(source.paused, true);
    assert.equal(cache.has(base), false);
    assert.equal(texture.baseTexture, null);
    assert.notEqual(player.loadVideo(name), texture);
});

test('replacing a sprite ID and changing scenes unload old movies while keeping pure preloads', () => {
    const {player, cache, SceneManager} = game();
    const preload = player.loadVideo('next-battle.webm');
    const old = player.newVideo('outgoing.webm', 1);
    const oldBase = old.texture.baseTexture;
    player.playVideoById(1);
    const replacement = player.newVideo('replacement.webm', 1);
    const replacementBase = replacement.texture.baseTexture;
    assert.equal(old._destroyed, true);
    assert.equal(cache.has(oldBase), false);
    player.playVideoById(1);
    SceneManager.changeScene();
    assert.equal(player.getVideoById(1), undefined);
    assert.equal(replacement._destroyed, true);
    assert.equal(cache.has(replacementBase), false);
    assert.equal(player.loadVideo('next-battle.webm'), preload);
});

test('abandoning an unfinished loaded map retires its movies even after detaching the scene', () => {
    const {media, Graphics, player, SceneManager, scheduled, tick, audio} =
        spriteMovieEvent('Map306.json', 2, 1, {start: 150, end: 153});
    const shared = player.loadVideo('Good End Credits Draft 5.webm');
    SceneManager.changeScene();
    const failed = SceneManager._scene;
    const unneeded = player.loadVideo('Bad End Credits Draft 4.webm');

    tick(1); // The Stump event starts its cutscene before the map update finishes.
    const sprite = player.getVideoById(1);
    const source = sprite.texture.baseTexture.source;
    assert.equal(source.paused, false);
    Graphics.playVideo('movies/final_duet.webm');
    Graphics._onVideoLoad();
    assert.equal(Graphics._video.paused, false);
    source.emit('error');
    assert.equal(scheduled.length, 1);
    assert.equal(audio.state, 'suspended');
    assert.equal(Graphics._video.paused, true);

    SceneManager._scene = null; // Save rollback bypasses the partially initialized scene's terminate hook.
    media.discardScene(failed);
    SceneManager.changeScene();
    assert.equal(player.getVideoById(1), undefined);
    assert.equal(sprite._destroyed, true);
    assert.equal(scheduled.length, 0);
    assert.equal(unneeded.baseTexture, null);
    assert.equal(Graphics._video.src, undefined);
    assert.equal(Graphics._video.paused, true);
    assert.equal(Graphics.isVideoPlaying(), false);
    assert.equal(audio.state, 'running');
    assert.equal(player.loadVideo('Good End Credits Draft 5.webm'), shared);
});

test('MV Web Audio retries HTTP and decoder failures and can still play the same buffer', async () => {
    const requests = [];
    let rejectDecode = true;
    function WebAudio() {}
    WebAudio._context = {
        decodeAudioData(bytes, success, failure) {
            if (rejectDecode) {
                const error = new Error('Cannot decode data');
                failure(error);
                return Promise.reject(error);
            }
            success({duration: 8});
            return Promise.resolve();
        }
    };
    class XMLHttpRequest {
        open(method, url) { this.url = url; }
        send() { requests.push(this); }
        respond(status, response) { Object.assign(this, {status, response}); this.onload(); }
    }
    vm.runInNewContext(methods(core, 'WebAudio.prototype._load =', 'WebAudio.prototype._startPlaying ='),
        {WebAudio, XMLHttpRequest, Decrypter: {hasEncryptedAudio: false}});
    const sound = new WebAudio();
    const url = 'audio/me/xx_fish_song.ogg';
    let attempts = 0;
    let played = false;
    sound._readLoopComments = () => {};
    sound._onLoad = () => { played = true; };
    sound._loader = () => { attempts++; sound._load(url); };
    sound._load(url);
    requests[0].respond(404, new ArrayBuffer(2));
    assert.equal(attempts, 1);
    requests[1].respond(200, new ArrayBuffer(2));
    assert.equal(attempts, 2);
    assert.equal(played, false);
    rejectDecode = false;
    requests[2].respond(200, new ArrayBuffer(2));
    assert.equal(sound._loopLength, 8);
    assert.equal(sound._hasError, false);
    assert.equal(played, true);
    assert.ok(requests.every(request => request.url === url));
    await Promise.resolve();
});

function audioEngine() {
    const requests = [];
    const decoding = [];
    class XMLHttpRequest {
        open(method, url) { this.url = url; }
        send() { requests.push(this); }
        abort() { this.aborted = true; this.onerror(); }
        respond(status) { this.status = status; this.response = new ArrayBuffer(16); this.onload(); }
    }
    const AudioManager = {_path: 'audio/', audioFileExt: () => '.ogg', _bgmVolume: 100, _bgsVolume: 100,
        _meVolume: 100, _seVolume: 100, _seBuffers: [], _staticBuffers: []};
    const fixture = game({AudioManager, XMLHttpRequest, Decrypter: {hasEncryptedAudio: false},
        Aetherflow: {Param: {AudioCacheSize: 20_000_000}}, Utils: {generateRuntimeId: () => 1}});
    const {WebAudio, audio} = fixture;
    WebAudio._initialized = true;
    WebAudio.prototype._readLoopComments = function () {};
    WebAudio.prototype._startPlaying = function () { this._sourceNode = {stop() {}}; };
    audio.decodeAudioData = (_, done, fail) => { decoding.push({done, fail}); };
    const pcm = {duration: 90, length: 90 * 44100, numberOfChannels: 2};
    function play(name) {
        AudioManager.playBgm({name, volume: 0, pitch: 100, pan: 0});
        return AudioManager._bgmBuffer;
    }
    function failThroughBackoff(request = requests.at(-1)) {
        request.respond(404);
        for (let attempt = 0; attempt < 3; attempt++) {
            fixture.scheduled.shift()();
            requests.at(-1).respond(404);
        }
    }
    function cached(name) { return AudioManager._cache.get(`audio/bgm/${name}.ogg`); }
    return {...fixture, AudioManager, play, cached, requests, decoding, pcm, failThroughBackoff};
}

test('the neutral credits movie pauses while the earlier ambulance ambience is on Retry', () => {
    const {AudioManager, Game_Interpreter, player, audio, requests, decoding, pcm, failThroughBackoff,
        Graphics, ResourceHandler, SceneManager} = audioEngine();
    const list = mapEventList('Map013.json', 83, 0);
    const interpreter = new Game_Interpreter();
    interpreter._list = list;
    interpreter._index = 47;
    interpreter.command355(); // Preload the original neutral ending credits.
    const clip = player.loadVideo('Neutral End Credits Draft 2.webm').baseTexture;
    const source = clip.source;
    clip._onCanPlay();
    assert.equal(list[56].code, 245);
    interpreter._params = list[56].parameters;
    interpreter.command245(); // Request the ambience that will fail.
    interpreter._index = 57;
    interpreter.command355(); // Start the original credits sprite.
    assert.equal(source.paused, false);
    source.currentTime = 4.5;
    assert.equal(requests[0].url, 'audio/bgs/credits_ambulance.ogg');

    failThroughBackoff();
    assert.equal(ResourceHandler.exists(), true);
    assert.equal(Graphics.loadingError, requests[0].url);
    assert.equal(SceneManager.stopped, true);
    assert.equal(source.paused, true);
    assert.equal(audio.state, 'suspended');
    assert.equal(AudioManager.isReady(), false);

    ResourceHandler.retry();
    assert.equal(SceneManager.stopped, false);
    assert.equal(source.paused, false);
    assert.equal(source.currentTime, 4.5);
    assert.equal(source.plays, 2);
    assert.equal(audio.state, 'running');
    requests.at(-1).respond(200);
    decoding.shift().done(pcm);
    assert.equal(AudioManager.isReady(), true);
});

test('switching the jukebox BGM cancels backoff, aborts requests, and ignores late decode callbacks', () => {
    const {AudioManager, play, cached, requests, decoding, pcm, scheduled, SceneManager, ResourceHandler} = audioEngine();
    const obsolete = play('jb_banshee');
    requests[0].respond(404);
    assert.equal(scheduled.length, 1);
    assert.equal(play('jb_banshee'), obsolete);
    assert.equal(requests.length, 1);
    const healthy = play('jb_omniboi');
    assert.equal(scheduled.length, 0);
    assert.equal(cached('jb_banshee'), null);
    requests[1].respond(200);
    decoding.shift().done(pcm);
    assert.equal(AudioManager.isReady(), true);
    assert.equal(healthy.isPlaying(), true);

    const fresh = play('jb_banshee');
    assert.notEqual(fresh, obsolete);
    assert.equal(play('jb_omniboi'), healthy);
    assert.equal(requests[2].aborted, true);
    requests[2].respond(404);
    const skippedDuringDecode = play('jb_banshee');
    requests[3].respond(200);
    assert.equal(play('jb_omniboi'), healthy);
    const stale = decoding.shift();
    stale.done(pcm);
    stale.fail(new Error('Delayed failure'));
    assert.equal(skippedDuringDecode.isReady(), false);
    assert.equal(skippedDuringDecode.isPlaying(), false);
    assert.equal(cached('jb_banshee'), null);
    assert.equal(healthy.isPlaying(), true);
    assert.equal(AudioManager.isReady(), true);
    assert.equal(scheduled.length, 0);
    assert.equal(ResourceHandler.exists(), false);
    assert.notEqual(SceneManager.stopped, true);
});

test('retiring a queued BGM failure preserves the loading error and Retry for a reserved BGM', () => {
    const {AudioManager, play, cached, requests, decoding, pcm, Graphics, SceneManager, ResourceHandler, failThroughBackoff} =
        audioEngine();
    play('jb_banshee');
    failThroughBackoff();
    assert.equal(Graphics.loadingError, 'audio/bgm/jb_banshee.ogg');
    assert.equal(SceneManager.stopped, true);
    const reserved = AudioManager.reserveBgm('reserved');
    failThroughBackoff();

    assert.equal(play('reserved'), reserved);
    assert.equal(Graphics.loadingError, 'audio/bgm/reserved.ogg');
    assert.equal(cached('jb_banshee'), null);
    const healthy = play('jb_omniboi');
    requests.at(-1).respond(200);
    decoding.shift().done(pcm);
    assert.equal(cached('reserved'), reserved);
    assert.equal(healthy.isPlaying(), true);
    assert.equal(AudioManager.isReady(), false);
    assert.equal(ResourceHandler.exists(), true);
    assert.equal(SceneManager.stopped, true);

    ResourceHandler.retry();
    assert.equal(requests.at(-1).url, 'audio/bgm/reserved.ogg');
    requests.at(-1).respond(200);
    decoding.shift().done(pcm);
    assert.equal(reserved.isReady(), true);
    assert.equal(reserved.isPlaying(), false);
    assert.equal(healthy.isPlaying(), true);
    assert.equal(AudioManager.isReady(), true);
    assert.equal(ResourceHandler.exists(), false);
    assert.equal(SceneManager.stopped, false);
});

test('the Fear of Heights event stops an unfinished ambience request before it can retry', () => {
    const {AudioManager, Game_Interpreter, requests, scheduled, ResourceHandler, SceneManager} = audioEngine();
    const list = mapEventList('Map322.json', 13, 4);
    const interpreter = new Game_Interpreter();
    for (const command of list.slice(6, 8)) {
        assert.equal(command.code, 245);
        interpreter._params = command.parameters;
        interpreter.command245();
    }

    const obsolete = requests[0];
    assert.equal(obsolete.url, 'audio/bgs/AMB_sub_bass.ogg');
    assert.equal(obsolete.aborted, true);
    obsolete.respond(404);
    assert.equal(requests.length, 1);
    assert.equal(scheduled.length, 0);
    assert.equal(AudioManager._currentBgs.name, '');
    assert.equal(AudioManager._bgsBuffer, null);
    assert.equal(AudioManager._cache.get(obsolete.url), null);
    assert.equal(AudioManager.isReady(), true);
    assert.equal(ResourceHandler.exists(), false);
    assert.notEqual(SceneManager.stopped, true);
});

test('the Descent event discards a pending track on fade but keeps the audible fade for a ready track', () => {
    const {AudioManager, Game_Interpreter, audio, requests, decoding, pcm, scheduled, ResourceHandler} = audioEngine();
    const list = mapEventList('Map148.json', 1, 1);
    const interpreter = new Game_Interpreter();
    const play = list[4];
    const fade = list[12];
    assert.equal(play.code, 241);
    assert.equal(fade.code, 242);

    interpreter._params = play.parameters;
    interpreter.command241();
    const pending = AudioManager._bgmBuffer;
    assert.equal(requests[0].url, 'audio/bgm/xx_ambient_loop.ogg');
    requests[0].respond(404);
    assert.equal(scheduled.length, 1);
    interpreter._params = fade.parameters;
    interpreter.command242();
    assert.equal(scheduled.length, 0);
    assert.equal(ResourceHandler.exists(), false);
    assert.equal(AudioManager._bgmBuffer, null);
    assert.equal(AudioManager._currentBgm, null);
    assert.equal(AudioManager.isReady(), true);

    interpreter._params = play.parameters;
    interpreter.command241();
    const ready = AudioManager._bgmBuffer;
    assert.notEqual(ready, pending);
    requests[1].respond(200);
    decoding.shift().done(pcm);
    audio.currentTime = 10;
    const ramp = [];
    ready._gainNode = {gain: {
        setValueAtTime() {},
        linearRampToValueAtTime: (value, time) => ramp.push([value, time])
    }};
    interpreter._params = fade.parameters;
    interpreter.command242();
    assert.deepEqual(ramp, [[0, audio.currentTime + fade.parameters[0]]]);
    assert.equal(AudioManager._bgmBuffer, ready);
    assert.equal(AudioManager._currentBgm, null);
    assert.equal(ready.isPlaying(), true);
    assert.equal(AudioManager._cache.get(requests[1].url), ready);
});

test('the neutral ending stops the ambulance loop at the end of its fade', () => {
    const {AudioManager, AudioCache, Game_Interpreter, audio, requests, decoding, pcm} = audioEngine();
    const list = mapEventList('Map013.json', 83, 0);
    const interpreter = new Game_Interpreter();
    assert.equal(list[56].code, 245);
    assert.equal(list[66].code, 246);
    interpreter._params = list[56].parameters;
    interpreter.command245();
    const buffer = AudioManager._bgsBuffer;
    const [request] = requests;
    assert.equal(request.url, 'audio/bgs/credits_ambulance.ogg');
    request.respond(200);
    decoding.shift().done(pcm);
    const source = buffer._sourceNode;
    const stopTimes = [], ramp = [];
    source.stop = time => stopTimes.push(time);
    const gainNode = {gain: {setValueAtTime() {}, linearRampToValueAtTime: (value, time) => ramp.push([value, time])}};
    buffer._gainNode = gainNode;
    audio.currentTime = 10;
    interpreter._params = list[66].parameters;
    interpreter.command246();
    const fadeEnd = 10 + list[66].parameters[0];
    assert.deepEqual(ramp, [[0, fadeEnd]]);
    assert.deepEqual(stopTimes, [fadeEnd]);
    assert.equal(buffer.isPlaying(), true);

    interpreter._params = list[56].parameters;
    interpreter.command245(); // Replay the same decoded clip with a new source node.
    const replacement = buffer._sourceNode;
    assert.notEqual(replacement, source);
    source.onended();
    assert.equal(AudioManager._bgsBuffer, buffer);
    assert.equal(buffer._sourceNode, replacement);
    assert.equal(requests.length, 1);

    buffer._gainNode = gainNode;
    interpreter._params = list[66].parameters;
    interpreter.command246();
    AudioCache.maxSize = 0;
    audio.currentTime = fadeEnd;
    replacement.onended();
    assert.equal(buffer.isPlaying(), false);
    assert.equal(AudioManager._bgsBuffer, null);
    assert.equal(AudioManager._cache.get(request.url), null);
});

test('healing OMORI cancels a pending battle heartbeat and releases a playing one after fading', () => {
    const {context, AudioManager, audio, requests, decoding, pcm, ResourceHandler, scheduled} = audioEngine();
    context.Sprite.prototype.update = function () {};
    context.Sprite_BattleLowHpOverlay = class {};
    context.BattleManager = {_showLowHpOverlay: true};
    context.$gameSwitches = {value: () => false};
    vm.runInContext(methods(battleScript, 'Sprite_BattleLowHpOverlay.prototype.update =', '//============================================================================='), context);
    const overlay = new context.Sprite_BattleLowHpOverlay();
    const actor = {_oldHp: null, hp: 15, mhp: 100, hpRate() { return this.hp / this.mhp; }};
    Object.assign(overlay, {_actor: actor, _originalBGM: AudioManager.makeEmptyAudioObject(), _activeOpacity: -60,
        _opacityChange: 0, _opacitySide: 0});

    overlay.update();
    const heartbeat = requests[0];
    assert.equal(heartbeat.url, 'audio/bgs/boss_something_heartbeat.ogg');
    heartbeat.respond(200);
    const obsolete = AudioManager._dangerBgsBuffer;
    actor.hp = 80;
    overlay.update();
    assert.equal(heartbeat.aborted, true);
    decoding.shift().done(pcm);
    assert.equal(obsolete.isPlaying(), false);
    assert.equal(AudioManager._dangerBgsBuffer, null);

    actor.hp = 15;
    overlay.update();
    requests[1].respond(404);
    assert.equal(scheduled.length, 1);
    actor.hp = 0; // The stock overlay replaces the heartbeat with the flatline.
    overlay.update();
    assert.equal(scheduled.length, 0);
    assert.equal(requests[2].url, 'audio/bgs/%5Bsfx%5Dbattle_flatline.ogg');
    assert.equal(ResourceHandler.exists(), false);

    actor.hp = 15;
    overlay.update();
    requests[3].respond(200);
    decoding.shift().done(pcm);
    const playing = AudioManager._dangerBgsBuffer;
    const source = playing._sourceNode;
    const stopTimes = [];
    source.stop = time => stopTimes.push(time);
    playing._gainNode = {gain: {setValueAtTime() {}, linearRampToValueAtTime() {}}};
    audio.currentTime = 20;
    actor.hp = 80;
    overlay.update();
    assert.deepEqual(stopTimes, [21]);
    source.onended();
    assert.equal(playing.isPlaying(), false);
    assert.equal(AudioManager._dangerBgsBuffer, null);
});

test('the bathroom sequence and final duel hold their sound effect waits through a slow decode', () => {
    const {AudioManager, Game_Interpreter, Graphics, requests, decoding, pcm} = audioEngine();
    Graphics.frameCount = 0;
    const map = mapEventList('Map018.json', 73, 2);
    const event = new Game_Interpreter();
    const finalBattle = new Game_Interpreter();
    const troop = JSON.parse(fs.readFileSync(path.join(__dirname, '../../data/Troops.json'), 'utf8'))[891].pages[8].list;

    assert.equal(map[10].code, 250);
    event._params = map[10].parameters;
    event.command250();
    assert.equal(requests[0].url, 'audio/se/SE_bathtub.ogg');
    assert.equal(map[11].code, 356);
    event._params = map[11].parameters;
    event.command356();
    assert.equal(troop[19].code, 356);
    finalBattle._params = troop[19].parameters;
    finalBattle.command356();

    assert.equal(event.updateWaitMode(), true);
    assert.equal(finalBattle.updateWaitMode(), true);
    requests[0].respond(200);
    decoding.shift().done(pcm);
    assert.equal(event.updateWaitMode(), true);
    assert.equal(finalBattle.updateWaitMode(), true);
    AudioManager._seBuffers[0].stop();
    assert.equal(event.updateWaitMode(), false);
    assert.equal(finalBattle.updateWaitMode(), false);
});

test('the final duet proceeds when a fading battle track releases its gain node between frames', () => {
    const {AudioManager, Game_Interpreter, audio, requests, decoding, pcm} = audioEngine();
    const file = 'data/Troops.json';
    const source = fs.readFileSync(path.join(__dirname, '../..', file), 'utf8');
    const list = JSON.parse(transform(file, source))[891].pages[8].list;
    const interpreter = new Game_Interpreter();
    audio.currentTime = 10;

    for (const [channel, slot, name, fade, wait] of [
        ['Bgm', '_bgmBuffer', 'boss_OMORI', 4, 12],
        ['Bgs', '_bgsBuffer', 'credits_ambulance', 3, 16]
    ]) {
        AudioManager['play' + channel]({name, volume: 90, pitch: 100, pan: 0});
        requests.at(-1).respond(200);
        decoding.shift().done(pcm);
        const buffer = AudioManager[slot];
        buffer._gainNode = {gain: {value: 1, setValueAtTime() {}, linearRampToValueAtTime() {}}};
        const node = buffer._sourceNode;
        interpreter._params = list[fade].parameters;
        interpreter['command' + list[fade].code]();
        interpreter._params = list[wait].parameters;
        interpreter.command356();
        assert.equal(interpreter.updateWaitMode(), true);
        node.onended();
        assert.equal(AudioManager[slot], null);
        assert.equal(interpreter.updateWaitMode(), false);
    }
});

test('a faded ambience keeps a required preload while a discarded ME resumes the current music', () => {
    const {AudioManager, play, requests, decoding, pcm, scheduled, ResourceHandler, Graphics, failThroughBackoff} =
        audioEngine();
    const reserved = AudioManager.reserveBgs('reserved_ambience');
    AudioManager.playBgs({name: 'reserved_ambience'});
    failThroughBackoff();
    assert.equal(Graphics.loadingError, 'audio/bgs/reserved_ambience.ogg');
    AudioManager.fadeOutBgs(2);
    assert.equal(AudioManager._bgsBuffer, null);
    assert.equal(AudioManager._cache.get('audio/bgs/reserved_ambience.ogg'), reserved);
    assert.equal(ResourceHandler.exists(), true);
    ResourceHandler.retry();
    requests.at(-1).respond(200);
    decoding.shift().done(pcm);
    assert.equal(reserved.isReady(), true);
    assert.equal(reserved.isPlaying(), false);

    const bgm = play('current');
    requests.at(-1).respond(200);
    decoding.shift().done(pcm);
    assert.equal(bgm.isPlaying(), true);
    AudioManager.playMe({name: 'abandoned'});
    assert.equal(bgm.isPlaying(), false);
    requests.at(-1).respond(404);
    assert.equal(scheduled.length, 1);
    AudioManager.fadeOutMe(2);
    assert.equal(AudioManager._meBuffer, null);
    assert.equal(AudioManager._cache.get('audio/me/abandoned.ogg'), null);
    assert.equal(scheduled.length, 0);
    assert.equal(ResourceHandler.exists(), false);
    assert.equal(AudioManager.isReady(), true);
    assert.equal(bgm.isPlaying(), true);
});

function sceneSoundCommands(fixture, map, event, page) {
    const file = path.join(__dirname, '../../data/Map' + map + '.json');
    const commands = JSON.parse(fs.readFileSync(file, 'utf8')).events[event].pages[page - 1].list;
    const interpreter = new fixture.Game_Interpreter();
    return index => {
        const command = commands[index];
        assert.ok([250, 251].includes(command.code));
        interpreter._params = command.parameters;
        interpreter['command' + command.code]();
    };
}

test('the refrigerator event cancels the stopped SE retry while a newly requested effect can still retry', () => {
    const fixture = audioEngine();
    const {AudioManager, Graphics, SceneManager, ResourceHandler, scheduled, requests, decoding, pcm} = fixture;
    const run = sceneSoundCommands(fixture, '078', 21, 4);
    run(8);
    const abandoned = requests[0];
    const url = 'audio/se/SE_bs_ghost_moving2.ogg';
    assert.equal(abandoned.url, url);
    abandoned.respond(404);
    assert.equal(scheduled.length, 1);
    run(10);
    assert.equal(AudioManager._seBuffers.length, 0);
    assert.equal(AudioManager._cache.get(url), null);
    assert.equal(scheduled.length, 0);
    assert.equal(ResourceHandler.exists(), false);
    assert.equal(AudioManager.isReady(), true);
    assert.notEqual(SceneManager.stopped, true);

    run(13);
    assert.equal(requests.at(-1).url, 'audio/se/GEN_hit.ogg');
    requests.at(-1).respond(200);
    decoding.shift().done(pcm);
    assert.equal(AudioManager._seBuffers[0].isPlaying(), true);

    AudioManager.clearUniqueCheckSe();
    run(8);
    assert.notEqual(requests.at(-1), abandoned);
    fixture.failThroughBackoff();
    assert.equal(Graphics.loadingError, url);
    assert.equal(SceneManager.stopped, true);
    ResourceHandler.retry();
    requests.at(-1).respond(200);
    decoding.shift().done(pcm);
    assert.equal(AudioManager._cache.get(url).isPlaying(), true);
    assert.equal(AudioManager.isReady(), true);
    assert.equal(SceneManager.stopped, false);
});

test('the wedding keeps queued SE through later sounds and Stop SE suppresses a late successful decode', () => {
    const fixture = audioEngine();
    const {AudioManager, requests, decoding, pcm} = fixture;
    const run = sceneSoundCommands(fixture, '171', 5, 2);
    run(453);
    const voice = AudioManager._seBuffers[0];
    assert.equal(requests[0].url, 'audio/se/SE_ohoho.ogg');
    requests[0].respond(200);
    const delayed = decoding.shift();
    run(454);
    run(455);
    run(456);
    assert.equal(requests.length, 2);
    assert.equal(requests[1].url, 'audio/se/SE_Applause1.ogg');
    assert.equal(AudioManager._seBuffers.length, 2);
    assert.ok(AudioManager._seBuffers.includes(voice));
    const applause = AudioManager._seBuffers[1];
    assert.equal(applause._loadListeners.length, 1);
    requests[1].respond(200);
    decoding.shift().done(pcm);
    assert.equal(applause.isPlaying(), true);
    run(459);
    assert.equal(voice._autoPlay, false);
    assert.equal(applause.isPlaying(), false);
    assert.equal(AudioManager._seBuffers.length, 0);
    delayed.done(pcm);
    assert.equal(voice.isPlaying(), false);
    assert.equal(voice.isReady(), false);
    assert.equal(AudioManager._cache.get(requests[0].url), null);
});

test('Stop SE preserves independently reserved loads and static effects', () => {
    const fixture = audioEngine();
    const {AudioManager, WebAudio, Graphics, ResourceHandler, requests, decoding, pcm} = fixture;
    const reserved = AudioManager.reserveSe('reserved');
    AudioManager.playSe({name: 'reserved', volume: 90, pitch: 100, pan: 0});
    const staticEffect = new WebAudio('audio/se/static.ogg');
    AudioManager._staticBuffers.push(staticEffect);
    staticEffect.play(false);
    AudioManager.stopSe();
    assert.equal(reserved._autoPlay, false);
    assert.equal(AudioManager._cache.get(requests[0].url), reserved);
    assert.equal(requests[0].aborted, undefined);
    assert.equal(requests[1].aborted, undefined);
    requests[1].respond(200);
    decoding.shift().done(pcm);
    assert.equal(staticEffect.isPlaying(), true);

    // The explicit reservation still owns its request even though its playback was stopped.
    fixture.failThroughBackoff(requests[0]);
    assert.equal(Graphics.loadingError, requests[0].url);
    ResourceHandler.retry();
    requests.at(-1).respond(200);
    decoding.shift().done(pcm);
    assert.equal(reserved.isReady(), true);
    assert.equal(reserved.isPlaying(), false);
    assert.equal(staticEffect.isPlaying(), true);
});

function mapAssetPreloads(context, activeMap) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../../js/plugins.js'), 'utf8'), context);
    const plugin = context.$plugins.find(entry => entry.name === 'Aetherflow_PreloadEverything');
    assert.equal(plugin.status, true);
    const containers = JSON.parse(plugin.parameters.PreloadMaps).map(raw => {
        const {MapId, Audio, Images} = JSON.parse(raw);
        return {MapId: Number(MapId), Audio: JSON.parse(Audio || '[]'), Images: JSON.parse(Images || '[]')};
    });
    context.Aetherflow.Preload = {MapContainers: containers};
    let destination;
    context.$gameMap = {mapId: () => activeMap};
    context.$gamePlayer = {newMapId: () => destination, performTransfer() { activeMap = destination; }};
    context.Scene_Map = class { createDisplayObjects() {} };
    const imageLoads = [];
    context.Bitmap = {load(url) {
        imageLoads.push(url);
        return {width: 1444, height: 1311, isReady: () => true, isRequestOnly: () => false, addLoadListener() {}};
    }};
    vm.runInContext(methods(core, 'function ImageCache()', 'function RequestQueue()'), context);
    const imageCache = new context.ImageCache();
    context.ImageManager = {_imageCache: imageCache};
    vm.runInContext(methods(managers, 'ImageManager._generateCacheKey =', 'ImageManager.loadAnimation ='), context);
    vm.runInContext(methods(managers, 'ImageManager.loadNormalBitmap =', 'ImageManager.clear ='), context);
    vm.runInContext(methods(managers, 'ImageManager.reserveNormalBitmap =', 'ImageManager.setDefaultReservationId ='), context);
    vm.runInContext(methods(preloadScript, 'ImageCache.prototype.releaseItem =', 'ImageCache.prototype.addContainer ='), context);
    vm.runInContext(methods(preloadScript, 'ImageManager.releaseItem =', 'ImageManager.releaseContainer ='), context);
    vm.runInContext(methods(scenes, 'Scene_Map.prototype.onMapLoaded =', 'Scene_Map.prototype.start ='), context);
    vm.runInContext(preloadScript.slice(preloadScript.indexOf('Scene_Map.prototype.releaseAssets =')), context);
    let reservationId = 0;
    return {
        containers,
        imageLoads,
        cachedImage(url) { return imageCache.get(context.ImageManager._generateCacheKey(url, 0)); },
        loadMap(target) {
            context.ImageManager.releaseReservation(reservationId);
            context.ImageManager._defaultReservationId = ++reservationId;
            destination = target;
            const scene = new context.Scene_Map();
            scene._transfer = target !== undefined;
            scene.onMapLoaded();
            return scene;
        },
        restoreMap(mapId) { activeMap = mapId; }
    };
}

test('the Pizza Delivery transfer does not wait for the unreserved bike bell to decode', () => {
    const {context, AudioManager, Game_Interpreter, Graphics, requests, decoding, pcm} = audioEngine();
    const {loadMap} = mapAssetPreloads(context, 402);
    const list = mapEventList('Map402.json', 1, 0);
    const interpreter = new Game_Interpreter();
    context.$gameParty = {inBattle: () => false};
    context.$gameMessage = {isBusy: () => false};
    context.Scene_Base = class { isReady() { return true; } }; // The destination map and its bitmaps have loaded.
    vm.runInContext(methods(objects, 'Game_Interpreter.prototype.command201 =', 'Game_Interpreter.prototype.command202 ='), context);
    vm.runInContext(methods(scenes, 'Scene_Map.prototype.isReady =', 'Scene_Map.prototype.onMapLoaded ='), context);
    vm.runInContext(methods(preloadScript, 'Aetherflow.Preload.Scene_Base_isReady =', 'Scene_Boot.loadSystemAudio ='), context);
    let destination;
    context.$gamePlayer.reserveTransfer = function (mapId) { destination = mapId; };

    Graphics.frameCount = 0;
    assert.equal(list[181].code, 250);
    interpreter._params = list[181].parameters;
    interpreter.command250();
    const request = requests[0];
    assert.equal(request.url, 'audio/se/se_bike_bell.ogg');

    assert.equal(list[182].code, 201);
    interpreter._params = list[182].parameters;
    interpreter.command201();
    assert.equal(destination, 405);
    const scene = loadMap(destination);
    scene._mapLoaded = true;
    assert.equal(scene.isReady(), true);
    const bell = AudioManager._cache.get(request.url);
    assert.equal(bell.isReady(), false);
    assert.equal(bell._autoPlay, true);

    AudioManager.reserveSe('se_bike_bell');
    assert.equal(scene.isReady(), false); // An explicit preload still gates scene startup.
    request.respond(200);
    decoding.shift().done(pcm);
    assert.equal(scene.isReady(), true);
    assert.equal(bell.isPlaying(), true);
    assert.equal(requests.length, 1);
});

test('the Pyrefly Forest map preload reserves the already decoded candle effect without loading it again', () => {
    const {context, AudioManager, Game_Interpreter, Graphics, ResourceHandler, requests, decoding, pcm} = audioEngine();
    const readMap = id => JSON.parse(fs.readFileSync(path.join(__dirname, '../../data/Map' + id + '.json'), 'utf8'));
    const command = readMap(161).events[10].pages[0].list[7];
    const url = 'audio/se/SE_light_match.ogg';
    assert.equal(command.code, 250);
    Graphics.frameCount = 0;
    const interpreter = new Game_Interpreter();
    interpreter._params = command.parameters;
    interpreter.command250();
    assert.deepEqual(requests.map(request => request.url), [url]);
    const effect = AudioManager._cache.get(url);
    requests[0].respond(200);
    decoding.shift().done(pcm);
    assert.equal(effect.isReady(), true);

    const route = [161, 160, 158, 156, 154, 155];
    const exits = [1, 1, 1, 1, 2];
    const {containers, loadMap} = mapAssetPreloads(context, route[0]);
    assert.deepEqual(containers.find(map => map.MapId === 155).Audio, ['se/SE_light_match']);
    for (const [index, exit] of exits.entries()) {
        const destination = route[index + 1];
        const originalExit = readMap(context.$gameMap.mapId()).events[exit];
        assert.ok(originalExit.pages.some(page => page.list.some(entry =>
            entry.parameters[0] === '$gameVariables.setValue(9, ' + destination + ');')));
        loadMap(destination);
    }

    assert.equal(context.$gameMap.mapId(), 155);
    assert.equal(AudioManager._cache.get(url), effect);
    assert.equal(AudioManager._cache._items[url].reservationId, AudioManager._defaultReservationId);
    assert.deepEqual(requests.map(request => request.url), [url]);
    assert.equal(AudioManager.isReady(), true);
    assert.equal(ResourceHandler.exists(), false);
});

test('Toast Grave reuses its notes after reopening a menu and releases them when leaving or loading elsewhere', () => {
    const {context, AudioManager, Game_Interpreter, Graphics, ResourceHandler, requests, decoding, pcm} = audioEngine();
    const {containers, loadMap, restoreMap} = mapAssetPreloads(context, 92);
    const notes = containers.find(map => map.MapId === 334).Audio.map(name => 'audio/' + name + '.ogg');
    assert.equal(notes.length, 17);
    loadMap(334);
    assert.deepEqual(requests.map(request => request.url), notes);
    for (const request of requests) {
        request.respond(200);
        decoding.shift().done(pcm);
    }
    const original = notes.map(name => AudioManager._cache.get(name));
    assert.equal(AudioManager.isReady(), true);

    const note = mapEventList('Map334.json', 8, 0)[0];
    assert.equal(note.code, 250);
    assert.equal(note.parameters[0].name, 'toast_C');
    const interpreter = new Game_Interpreter();
    interpreter._params = note.parameters;
    Graphics.frameCount = 0;
    interpreter.command250();

    loadMap(); // Closing the menu creates a new Scene_Map without a transfer.
    loadMap(334); // A transfer within the same map keeps its preloads too.
    assert.equal(requests.length, notes.length);
    assert.ok(notes.every((name, index) => AudioManager._cache.get(name) === original[index]));
    assert.equal(ResourceHandler.exists(), false);

    loadMap(92);
    assert.ok(notes.every(name => !AudioManager._cache.get(name)));
    AudioManager.stopSe();
    loadMap(334);
    assert.equal(requests.length, notes.length * 2);
    for (const request of requests.slice(notes.length)) {
        request.respond(200);
        decoding.shift().done(pcm);
    }
    restoreMap(92); // Loading a slot replaces $gameMap before Scene_Map.create.
    loadMap();
    assert.ok(notes.every(name => !AudioManager._cache.get(name)));
});

test('the Basil Memories route keeps shared polaroid atlases until the party leaves', () => {
    const {context} = audioEngine();
    const route = [310, 311, 312, 313, 314, 315, 316, 317, 318, 80];
    const exits = [2, 1, 1, 4, 1, 8, 1, 1, 6];
    const names = ['atlases/BlackSpaceAtlas_01', 'atlases/BlackSpaceAtlas_02'];
    const urls = names.map(name => 'img/' + name + '.png');
    const {containers, imageLoads, cachedImage, loadMap} = mapAssetPreloads(context, route[0]);
    const commonEvents = JSON.parse(fs.readFileSync(path.join(__dirname, '../../data/CommonEvents.json'), 'utf8'));
    assert.ok(commonEvents[31].list.some(entry => entry.parameters[0] ===
        '$gamePlayer.reserveTransfer(mapId, x, y, direction, 2);'));

    loadMap(route[0]);
    const originals = urls.map(cachedImage);
    assert.ok(originals.every(Boolean));
    // Simulate a full image cache when the next map builds its Spriteset_Map.
    // Stock MV has already detached the prior scene's reservation at that point.
    context.ImageCache.limit = 1;
    context.Scene_Map.prototype.createDisplayObjects = function () {
        if (context.$gameMap.mapId() === 311) {
            context.ImageManager.loadNormalBitmap('img/characters/%24bs_mari_hair.png', 0);
        }
    };
    for (const [index, exit] of exits.entries()) {
        const source = route[index];
        const destination = route[index + 1];
        assert.ok(names.every(name => containers.find(map => map.MapId === source).Images.includes(name)));
        const originalMap = JSON.parse(fs.readFileSync(path.join(__dirname, '../../data/Map' + source + '.json'), 'utf8'));
        assert.ok(originalMap.events[exit].pages.some(page =>
            page.list.some(entry => entry.parameters[0] === '$gameVariables.setValue(9, ' + destination + ');') &&
            page.list.some(entry => entry.code === 117 && entry.parameters[0] === 31)));
        loadMap(destination);
        if (destination !== 80) {
            for (const [index, url] of urls.entries()) assert.equal(cachedImage(url), originals[index]);
        }
    }

    assert.equal(context.$gameMap.mapId(), 80);
    assert.deepEqual(imageLoads.filter(url => urls.includes(url)), urls);
    assert.deepEqual(urls.map(cachedImage), [null, null]);
});

test('duplicate system reservations share one pending sound and preserve its retry', () => {
    const fixture = audioEngine();
    const {context, AudioManager, Graphics, ResourceHandler, requests, decoding, pcm} = fixture;
    const url = 'audio/se/SE_dig.ogg';
    context.Scene_Boot = {};
    context.$dataSystem = JSON.parse(fs.readFileSync(path.join(__dirname, '../../data/System.json'), 'utf8'));
    context.Aetherflow.Param.PreloadSystem = true;
    assert.equal(context.$dataSystem.sounds.filter(sound => sound.name === 'SE_dig').length, 2);
    vm.runInContext(methods(preloadScript, 'Scene_Boot.loadSystemAudio =', 'Scene_Boot.loadGlobalContainer ='), context);
    context.Scene_Boot.loadSystemAudio();

    const digRequests = () => requests.filter(request => request.url === url);
    const effect = AudioManager._cache.get(url);
    assert.equal(effect.isReady(), false);
    assert.equal(AudioManager._cache._items[url].reservationId, AudioManager._systemReservationId);
    assert.equal(AudioManager.reserveSe('SE_dig', 'test-reservation'), effect);
    assert.equal(AudioManager._cache._items[url].reservationId, 'test-reservation');
    assert.equal(digRequests().length, 1);

    fixture.failThroughBackoff(digRequests()[0]);
    assert.equal(digRequests().length, 4);
    assert.equal(ResourceHandler.exists(), true);
    assert.equal(Graphics.loadingError, url);
    assert.equal(AudioManager.reserveSe('SE_dig'), effect);
    assert.equal(digRequests().length, 4);
    ResourceHandler.retry();
    assert.equal(digRequests().length, 5);
    digRequests().at(-1).respond(200);
    decoding.shift().done(pcm);
    assert.equal(effect.isReady(), true);
    assert.equal(ResourceHandler.exists(), false);
});

test('stock menu sounds share system preloads without sharing playback state', () => {
    const fixture = audioEngine();
    const {context, AudioManager, Graphics, ResourceHandler, requests, decoding, pcm} = fixture;
    context.Scene_Boot = {};
    context.$dataSystem = JSON.parse(fs.readFileSync(path.join(__dirname, '../../data/System.json'), 'utf8'));
    context.Aetherflow.Param.PreloadSystem = true;
    vm.runInContext(methods(preloadScript, 'Scene_Boot.loadSystemAudio =', 'Scene_Boot.loadGlobalContainer ='), context);
    vm.runInContext(methods(managers, 'function SoundManager() {', 'SoundManager.playBuzzer ='), context);
    context.Scene_Boot.loadSystemAudio();

    const [cursor, ok] = context.$dataSystem.sounds;
    const cursorUrl = 'audio/se/sys_cursor1.ogg';
    const okUrl = 'audio/se/' + ok.name + '.ogg';
    assert.equal(cursor.name, 'sys_cursor1');
    const cursorRequests = () => requests.filter(request => request.url === cursorUrl);
    const readyCursor = AudioManager._cache.get(cursorUrl);
    const loadingOk = AudioManager._cache.get(okUrl);
    cursorRequests()[0].respond(200);
    decoding.shift().done(pcm);

    context.SoundManager.preloadImportantSounds();
    const [staticCursor, staticOk] = AudioManager._staticBuffers;
    assert.equal(cursorRequests().length, 1);
    assert.notEqual(staticCursor, readyCursor);
    assert.equal(staticCursor._buffer, readyCursor._buffer);
    assert.notEqual(staticOk, loadingOk);
    assert.equal(staticOk.isReady(), false);

    Graphics.frameCount = 0;
    AudioManager.playSe(cursor);
    context.SoundManager.playCursor();
    assert.equal(readyCursor.isPlaying(), true);
    assert.equal(staticCursor.isPlaying(), true);
    AudioManager.stopSe();
    assert.equal(readyCursor.isPlaying(), false);
    assert.equal(staticCursor.isPlaying(), true);

    context.SoundManager.playOk();
    const okRequests = () => requests.filter(request => request.url === okUrl);
    assert.equal(okRequests().length, 1);
    fixture.failThroughBackoff(okRequests()[0]);
    assert.equal(okRequests().length, 4);
    assert.equal(Graphics.loadingError, okUrl);
    assert.equal(ResourceHandler.exists(), true);
    ResourceHandler.retry();
    assert.equal(okRequests().length, 5);
    okRequests().at(-1).respond(200);
    decoding.shift().done(pcm);
    assert.equal(ResourceHandler.exists(), false);
    assert.equal(staticOk._buffer, loadingOk._buffer);
    assert.equal(staticOk.isPlaying(), true);
    assert.equal(loadingOk.isPlaying(), false);
});

test('decoded jukebox tracks trim idle cache entries without cutting off the current or reserved tracks', () => {
    function WebAudio() { this._loadListeners = []; }
    WebAudio.prototype.isReady = function () { return Boolean(this._buffer); };
    WebAudio.prototype.isPlaying = function () { return Boolean(this._playing); };
    WebAudio.prototype.play = function () {
        if (this.isReady()) this._playing = true;
        else this._loadListeners.push(() => this.play());
    };
    WebAudio.prototype.stop = function () { this._playing = false; this._loadListeners.length = 0; };
    WebAudio.prototype._cancelLoad = function () { this._cancelled = true; };
    const AudioManager = {
        _path: 'audio/',
        audioFileExt: () => '.ogg',
        isCurrentBgm(bgm) { return this._currentBgm?.name === bgm.name; },
        updateBgmParameters() {},
        updateCurrentBgm(bgm) { this._currentBgm = bgm; },
        stopBgm() { this._bgmBuffer?.stop(); this._bgmBuffer = null; },
        stopBgs() {}, stopMe() {}
    };
    let clock = 0;
    const {AudioCache} = game({AudioManager, WebAudio, Date: {now: () => ++clock},
        Aetherflow: {Param: {AudioCacheSize: 20_000_000}},
        Utils: {generateRuntimeId: () => ++clock}, Decrypter: {hasEncryptedAudio: false}});
    function decode(audio, length, numberOfChannels = 2) {
        audio._buffer = {length, numberOfChannels};
        audio._onLoad();
    }
    function play(name) {
        AudioManager.playBgm({name});
        return AudioManager._bgmBuffer;
    }
    function cached(name) { return AudioManager._cache.get('audio/bgm/' + name + '.ogg'); }

    const reserved = AudioManager.reserveSe('cursor');
    decode(reserved, 20_000, 1);
    const banshee = play('jb_banshee');
    decode(banshee, 12_174_722);
    assert.equal(cached('jb_banshee'), banshee); // A single playing track may exceed the target.
    assert.equal(banshee.isPlaying(), true);

    const previousRequest = play('jb_omniboi');
    assert.equal(cached('jb_banshee'), null);
    const current = play('jb_slimegirls');
    decode(current, 7_970_440);
    assert.equal(previousRequest._cancelled, true);
    assert.equal(cached('jb_omniboi'), null);
    assert.equal(cached('jb_slimegirls'), current);
    assert.equal(AudioManager._cache.get('audio/se/cursor.ogg'), reserved);
    assert.equal(AudioManager._bgmBuffer, current);
    assert.equal(current.isPlaying(), true);
    assert.equal(previousRequest.isPlaying(), false);
    const sampleCount = Object.values(AudioManager._cache._items).reduce((sum, {buffer}) =>
        sum + buffer._buffer.length * buffer._buffer.numberOfChannels, 0);
    assert.ok(sampleCount <= AudioCache.maxSize);
});

test('leaving the Faraway karaoke area during a cold decode preserves the requested music position', () => {
    const map = require('../../data/Map081.json');
    const entry = map.events[23];
    for (const [exitId, intendedPosition] of [[24, 0], [26, 5.25]]) {
        const {AudioManager, Game_Interpreter, WebAudio, context, audio, requests, decoding, pcm} = audioEngine();
        const starts = [];
        vm.runInContext(methods(core, 'WebAudio.prototype._startPlaying =', 'WebAudio.prototype._createNodes ='), context);
        WebAudio.prototype._createNodes = function () {
            this._sourceNode = {start(_when, offset) { starts.push(offset); }, stop() {}};
        };
        WebAudio.prototype._connectNodes = function () {};
        context.$gameTemp = {_karaokePos: intendedPosition};
        audio.currentTime = 600;

        const exit = map.events[exitId];
        assert.equal(entry.pages[0].trigger, 2);
        assert.equal(exit.pages[0].trigger, 2);
        assert.equal(Math.abs(exit.x - entry.x) + Math.abs(exit.y - entry.y), 1);
        function stepOn(event) {
            const interpreter = new Game_Interpreter();
            interpreter._list = event.pages[0].list;
            interpreter._index = 0;
            while (interpreter._index < interpreter._list.length) {
                assert.equal(interpreter.executeCommand(), true);
            }
        }

        stepOn(entry);
        const interrupted = requests.at(-1);
        const pending = AudioManager._bgmBuffer;
        assert.equal(interrupted.url, 'audio/bgm/amb_karaoke.ogg');
        assert.equal(pending.isReady(), false);
        audio.currentTime += 0.25;
        stepOn(exit);
        assert.equal(context.$gameTemp._karaokePos, intendedPosition);
        assert.equal(interrupted.aborted, true);
        assert.equal(pending.seek(), 0);

        stepOn(entry);
        assert.notEqual(requests.at(-1), interrupted);
        assert.equal(AudioManager.saveBgm().pos, intendedPosition);
        requests.at(-1).respond(200);
        decoding.shift().done(pcm);
        assert.deepEqual(starts, [intendedPosition]);
        audio.currentTime += 0.5;
        assert.equal(AudioManager._bgmBuffer.seek(), intendedPosition + 0.5);

        const reserved = AudioManager.reserveBgm('jb_banshee');
        assert.equal(reserved.isReady(), false);
        assert.equal(reserved.seek(), 0);
    }
});

test('the igloo fish quest resumes when its delayed song ends while the menu is open', () => {
    for (const menuInterrupted of [false, true]) {
        const {context, Game_Interpreter, AudioManager, requests, decoding, pcm} = audioEngine();
        const list = mapEventList('Map132.json', 20, 2);
        vm.runInContext(methods(objects, 'Game_Interpreter.prototype.command108 =', 'Game_Interpreter.prototype.command111 ='), context);
        const interpreter = new Game_Interpreter();
        Object.assign(interpreter, {_list: list, _index: 2, _waitCount: 0, _waitMode: ''});

        function advanceToTrapDoor() {
            while (!interpreter.updateWaitMode() && interpreter.currentCommand().code !== 117) {
                assert.equal(interpreter.executeCommand(), true);
            }
        }
        advanceToTrapDoor(); // Play ME from the authored page.
        assert.equal(interpreter.updateWaitMode(), true);
        assert.equal(AudioManager.isReady(), false);
        assert.equal(requests[0].url, 'audio/me/xx_fish_song.ogg');

        requests[0].respond(200);
        decoding[0].done(pcm);
        assert.equal(AudioManager.isReady(), true); // The menu can now finish opening.
        assert.equal(AudioManager._meBuffer.isPlaying(), true);
        if (!menuInterrupted) {
            advanceToTrapDoor();
            assert.equal(interpreter.updateWaitMode(), true);
        }
        AudioManager._meBuffer.stop(); // Normal end listener clears the buffer.

        assert.equal(AudioManager._meBuffer, null);
        advanceToTrapDoor();
        assert.equal(interpreter.currentCommand().code, 117);
        assert.equal(interpreter.currentCommand().parameters[0], 314); // Continue opening the trap door.
    }
});
