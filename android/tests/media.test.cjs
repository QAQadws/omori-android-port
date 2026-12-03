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

function methods(source, begin, end) {
    return source.slice(source.indexOf(begin), source.indexOf(end, source.indexOf(begin)));
}

function movie() {
    const listeners = new Map();
    return {
        paused: true, ended: false, currentTime: 0, duration: 15, plays: 0, pauses: 0, loads: 0,
        networkState: 0, NETWORK_NO_SOURCE: 3,
        play() { this.plays++; this.paused = false; return Promise.resolve(); },
        pause() { this.pauses++; this.paused = true; },
        load() { this.loads++; this.currentTime = 0; this.paused = true; },
        addEventListener(name, fn) {
            if (!listeners.has(name)) listeners.set(name, new Set());
            listeners.get(name).add(fn);
        },
        removeEventListener(name, fn) { listeners.get(name).delete(fn); },
        emit(name) { for (const fn of listeners.get(name) || []) fn(); }
    };
}

function game() {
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
    const sprites = {};
    const textures = new Map();
    const player = {
        loadVideo(name) {
            if (!textures.has(name)) {
                textures.set(name, {baseTexture: {source: movie(), hasLoaded: false,
                    _onCanPlay() { this.hasLoaded = true; }}});
            }
            return textures.get(name);
        },
        newVideo(name, id) { return sprites[id] = {texture: textures.get(name)}; },
        releaseVideo(name) { textures.delete(name); },
        isReady() { return Array.from(textures.values()).every(t => t.baseTexture.hasLoaded); },
        getVideoMap: () => sprites,
        getVideoById: id => sprites[id],
        stopVideoById(id) { sprites[id].texture.baseTexture.source.pause(); delete sprites[id]; }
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
    const SceneManager = {_scene: {_spriteset: {addVideo() {}}},
        stop() { this.stopped = true; }, resume() { this.stopped = false; }};
    const scheduled = [];
    const window = {};
    const context = vm.createContext({window, document, Graphics, SceneManager, WebAudio,
        ysp: {VideoPlayer: player}, setTimeout: callback => scheduled.push(callback)});
    vm.runInContext(originalCore.slice(originalCore.indexOf('function ResourceHandler() {')), context);
    vm.runInContext(script, context);
    const media = window.OmoriAndroidMedia;
    media.install();
    WebAudio._setupEventHandlers();
    audio.calls.length = 0;
    return {media, document, WebAudio, audio, Graphics, SceneManager, sprites, player, scheduled,
        ResourceHandler: context.ResourceHandler};
}

test('opening the layout editor keeps audio and both movie clocks paused across Android focus changes', () => {
    const {media, document, audio, WebAudio, Graphics, SceneManager, sprites, player} = game();
    Graphics._onVideoLoad();
    Graphics._video.currentTime = 7;
    const inScene = movie();
    sprites[1] = {texture: {baseTexture: {source: inScene}}};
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
    const {media, Graphics, sprites, player} = game();
    const prepared = movie(), stopped = movie();
    sprites[1] = {texture: {baseTexture: {source: prepared}}};
    sprites[2] = {texture: {baseTexture: {source: stopped}}};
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
    const {player, scheduled, ResourceHandler} = game();
    const source = player.loadVideo('preloaded.webm').baseTexture.source;
    source.emit('error');
    player.releaseVideo('preloaded.webm');
    scheduled.shift()();
    source.emit('error');
    assert.equal(source.loads, 0);
    assert.equal(ResourceHandler.exists(), false);
    assert.equal(scheduled.length, 0);
    assert.equal(player.isReady(), true);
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
