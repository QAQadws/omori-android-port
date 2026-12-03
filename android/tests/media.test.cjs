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
const preloadScript = fs.readFileSync(path.join(__dirname, '../../js/plugins/Aetherflow_PreloadEverything.js'), 'utf8');

function methods(source, begin, end) {
    return source.slice(source.indexOf(begin), source.indexOf(end, source.indexOf(begin)));
}

function movie() {
    const listeners = new Map();
    return {
        paused: true, ended: false, currentTime: 0, duration: 15, plays: 0, pauses: 0, loads: 0, urls: [],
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
    const SceneManager = {changeScene() { this._scene = scene(); },
        stop() { this.stopped = true; }, resume() { this.stopped = false; }};
    function Game_Interpreter() { this._branch = {}; this._indent = 0; }
    const scheduled = [];
    const window = {};
    const context = vm.createContext({window, document, Graphics, SceneManager, WebAudio, PIXI,
        Sprite: PIXI.Sprite, Spriteset_Base, Game_Interpreter, ...audioGlobals,
        setTimeout: callback => scheduled.push(callback)});
    vm.runInContext(yspScript, context);
    context.ysp = window.ysp;
    const player = window.ysp.VideoPlayer;
    SceneManager.changeScene();
    vm.runInContext(methods(core, 'Graphics.playVideo =', 'Graphics.isVideoPlaying ='), context);
    vm.runInContext(originalCore.slice(originalCore.indexOf('function ResourceHandler() {')), context);
    vm.runInContext(methods(objects, 'Game_Interpreter.prototype.skipBranch =', 'Game_Interpreter.prototype.currentCommand ='), context);
    vm.runInContext(methods(objects, 'Game_Interpreter.prototype.command111 =', 'Game_Interpreter.prototype.command112 ='), context);
    if (audioGlobals.AudioManager) {
        vm.runInContext(methods(preloadScript, 'function AudioCache()', 'Aetherflow.Preload.DataManager_onLoad = '), context);
        vm.runInContext(methods(core, 'WebAudio.prototype._onLoad =', 'WebAudio.prototype._readLoopComments ='), context);
    }
    vm.runInContext(script, context);
    const media = window.OmoriAndroidMedia;
    media.install();
    context.WebAudio._context = audio;
    context.WebAudio._setupEventHandlers();
    audio.calls.length = 0;
    return {media, document, WebAudio, audio, Graphics, SceneManager, cache, player, scheduled,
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
    scheduled.shift()();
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

test('leaving a scene cancels the retry of its required movie, even before a sprite exists', () => {
    const {player, SceneManager, scheduled, ResourceHandler} = game();
    const source = player.loadVideo('bookcase.webm').baseTexture.source;
    assert.equal(player.isReady('bookcase.webm'), false);
    source.emit('error');
    SceneManager.changeScene();
    const retiredLoads = source.loads;
    scheduled.shift()();
    source.emit('error');
    assert.equal(source.loads, retiredLoads);
    assert.equal(ResourceHandler.exists(), false);
    assert.equal(player.isReady(), true);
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

test('decoded jukebox tracks trim idle cache entries without cutting off the current or reserved tracks', () => {
    function WebAudio() { this._loadListeners = []; }
    WebAudio.prototype.isReady = function () { return Boolean(this._buffer); };
    WebAudio.prototype.isPlaying = function () { return Boolean(this._playing); };
    WebAudio.prototype.play = function () {
        if (this.isReady()) this._playing = true;
        else this._loadListeners.push(() => this.play());
    };
    WebAudio.prototype.stop = function () { this._playing = false; this._loadListeners.length = 0; };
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
    decode(previousRequest, 8_288_256); // Decoding can finish after the player has skipped the song.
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
