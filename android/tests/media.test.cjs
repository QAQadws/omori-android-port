'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const script = fs.readFileSync(path.join(__dirname, '../port/media.js'), 'utf8');

function movie() {
    return {
        paused: true, ended: false, currentTime: 0, plays: 0, pauses: 0,
        play() { this.plays++; this.paused = false; return Promise.resolve(); },
        pause() { this.pauses++; this.paused = true; }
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
    const player = {
        getVideoMap: () => sprites,
        getVideoById: id => sprites[id],
        stopVideoById(id) { sprites[id].texture.baseTexture.source.pause(); delete sprites[id]; }
    };
    const WebAudio = {_context: audio, unlocked: 0, _onTouchStart() { this.unlocked++; }};
    const Graphics = {
        _video: movie(),
        isVideoPlaying() { return this.visible || this._videoLoading; },
        _isVideoVisible() { return this.visible; },
        _updateVisibility(value) { this.visible = value; }
    };
    const SceneManager = {_scene: {_spriteset: {addVideo() {}}}};
    const window = {};
    vm.runInNewContext(script, {window, document, Graphics, SceneManager, WebAudio, ysp: {VideoPlayer: player}});
    const media = window.OmoriAndroidMedia;
    media.install();
    WebAudio._setupEventHandlers();
    audio.calls.length = 0;
    return {media, document, WebAudio, audio, Graphics, SceneManager, sprites, player};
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
