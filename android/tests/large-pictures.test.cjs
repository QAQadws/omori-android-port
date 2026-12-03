'use strict';
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function fixture(limit, width, height) {
    const copies = [], draws = [], destroyed = [], disposedPages = [], sampleFrames = [];
    class Bitmap {
        constructor(width, height) {
            this.width = width;
            this.height = height;
            this.context = {clearRect() {}, drawImage: (...args) => copies.push(args)};
            this.baseTexture = {destroy: () => disposedPages.push(this)};
        }
        _setDirty() {}
    }
    class Sprite extends EventEmitter {
        constructor() {
            super();
            this.position = {set: (x, y) => { this.x = x; this.y = y; }};
            this.scale = {set() {}};
        }
        setFrame(x, y, width, height) { this.frame = [x, y, width, height]; }
        updateTransform() { assert.ok(this.parent); }
        _renderWebGL() {
            draws.push(this.parent ? [this.x, this.y, ...this.frame] : 'original');
            if (this._omoriSampleFrame) sampleFrames.push({...this._omoriSampleFrame});
        }
        destroy() { destroyed.push(this); }
    }
    // Like the engine, TilingSprite does not inherit from the MV Sprite class.
    class TilingSprite extends EventEmitter { _renderWebGL() {} destroy() {} }
    const script = fs.readFileSync(path.join(__dirname, '../port/large-pictures.js'), 'utf8');
    vm.runInNewContext(script, {Sprite, TilingSprite, Bitmap, PIXI: {SCALE_MODES: {LINEAR: 1}}});
    const renderer = {gl: {MAX_TEXTURE_SIZE: 3379, getParameter: key => key === 3379 ? limit : 0}};
    const base = Object.assign(new EventEmitter(), {width, height, source: {}});
    function make(Type = Sprite) {
        const sprite = new Type();
        sprite.texture = {baseTexture: base, frame: {x: 0, y: 0, width, height}, orig: {width, height}};
        sprite.anchor = {x: 0, y: 0};
        return sprite;
    }
    return {copies, draws, destroyed, disposedPages, sampleFrames, make, TilingSprite, base, renderer};
}

test('Red Space preserves the centered picture and all 4425 rows on a 4096 GPU', () => {
    const {copies, draws, destroyed, make, renderer} = fixture(4096, 32, 4425);
    const picture = make();
    picture.anchor = {x: 0.5, y: 0.5};
    picture._renderWebGL(renderer);
    assert.deepEqual(copies.map(c => c.slice(1, 5)), [[0, 0, 32, 4096], [0, 4096, 32, 329]]);
    assert.deepEqual(draws, [[-16, -2212.5, 0, 0, 32, 4096], [-16, 1883.5, 0, 0, 32, 329]]);
    picture._renderWebGL(renderer);
    assert.equal(copies.length, 2);
    picture.texture.baseTexture = {width: 640, height: 480};
    picture._renderWebGL(renderer);
    assert.equal(destroyed.length, 2);
    assert.equal(draws.at(-1), 'original');
});

test('animated battle cells and multiple instances share lazily copied 2048 pages', () => {
    const {copies, draws, make, base, renderer} = fixture(2048, 3000, 3000);
    const first = make(), second = make();
    first.texture.frame = {x: 2020, y: 0, width: 192, height: 192};
    second.texture.frame = {x: 2120, y: 192, width: 192, height: 192};
    first._renderWebGL(renderer);
    assert.deepEqual(draws.slice(), [[0, 0, 2020, 0, 28, 192], [28, 0, 0, 0, 164, 192]]);
    second._renderWebGL(renderer);
    assert.equal(copies.length, 2);
    first.texture.frame.y = 192;
    first._renderWebGL(renderer);
    assert.equal(copies.length, 2);
    first.destroy();
    second._renderWebGL(renderer);
    assert.equal(copies.length, 2);
    base.emit('update');
    second._renderWebGL(renderer);
    assert.equal(copies.length, 3);
});

test('the rafting parallax scrolls over a page boundary and wraps at the map edge', () => {
    const {copies, draws, make, TilingSprite, renderer} = fixture(2048, 3200, 1120);
    const map = make(TilingSprite);
    Object.assign(map, {width: 640, height: 480, tileScale: {x: 1, y: 1}, tilePosition: {x: -2000, y: -15}});
    map._renderWebGL(renderer);
    assert.deepEqual(draws, [[0, 0, 2000, 15, 48, 480], [48, 0, 0, 15, 592, 480]]);
    draws.length = 0;
    map.tilePosition.x = -3150;
    map._renderWebGL(renderer);
    assert.deepEqual(draws, [[0, 0, 1102, 15, 50, 480], [50, 0, 0, 15, 590, 480]]);
    assert.equal(copies.length, 2);
});

test('leaving a battle releases shared GPU pages even when the source bitmap remains cached', () => {
    const {base, make, renderer, copies, disposedPages} = fixture(2048, 3000, 3000);
    const first = make(), second = make();
    first._renderWebGL(renderer);
    second._renderWebGL(renderer);
    assert.equal(copies.length, 4);
    first.destroy();
    assert.equal(disposedPages.length, 0);
    second.destroy();
    assert.equal(disposedPages.length, 4);
    assert.equal(base.listenerCount('update'), 0);
    assert.equal(base.listenerCount('dispose'), 0);
    const next = make();
    next.texture.frame = {x: 0, y: 0, width: 192, height: 192};
    next._renderWebGL(renderer);
    assert.equal(copies.length, 5);
    base.emit('dispose');
    next.destroy();
    assert.equal(disposedPages.length, 5);
});

test('MV animation removal and map spriteset detachment release only their own texture pages', () => {
    const {base, make, renderer, copies, disposedPages} = fixture(2048, 960, 2880);
    const engine = fs.readFileSync(path.join(__dirname, '../../js/rpg_sprites.js'), 'utf8');
    const remove = vm.runInNewContext('(' +
        engine.match(/Sprite_Animation\.prototype\.remove = (function\(\) \{[\s\S]*?\n\});/)[1] + ')');
    function group(parent) {
        const node = new EventEmitter();
        node.parent = parent;
        node.removeChild = child => {
            assert.equal(child.parent, node);
            child.parent = null;
            child.emit('removed', node);
            return child;
        };
        return node;
    }
    const scene = group(null), map = group(scene), animation = group(map);
    animation._target = {setBlendColor() {}, show() {}};
    const cell = make(), other = make();
    cell.parent = animation;
    other.parent = map;
    cell._renderWebGL(renderer);
    other._renderWebGL(renderer);
    assert.equal(scene.listenerCount('removed'), 1);
    remove.call(animation);
    assert.equal(disposedPages.length, 0); // The map sprite still uses both pages.
    assert.equal(cell.listenerCount('removed'), 0);
    scene.removeChild(map);
    assert.equal(disposedPages.length, 2);
    assert.equal(scene.listenerCount('removed'), 0);
    assert.equal(base.listenerCount('update'), 0);

    // Reusing a detached container must restore its pages and removal hooks.
    animation.parent = scene;
    cell._renderWebGL(renderer);
    assert.equal(copies.length, 4);
    remove.call(animation);
    cell.destroy();
    other.destroy();
    assert.equal(disposedPages.length, 4);
    assert.equal(base.listenerCount('dispose'), 0);

    const disposable = make();
    disposable.parent = map;
    disposable.on('removed', () => disposable.destroy());
    disposable._renderWebGL(renderer);
    map.removeChild(disposable);
    assert.equal(disposedPages.length, 6);
});

test('filtered picture frames retain neighboring texels at a split and clamp to their atlas cell', () => {
    const {base, make, renderer, copies, draws, sampleFrames} = fixture(2048, 6000, 32);
    base.scaleMode = 1;
    const sprite = make();
    sprite._isPicture = true;
    sprite.texture.frame = {x: 2030, y: 3, width: 48, height: 20};
    sprite._renderWebGL(renderer);
    assert.deepEqual(copies.map(x => x.slice(1, 5)), [[0, 0, 2047, 32], [2045, 0, 2048, 32]]);
    assert.deepEqual(draws, [[0, 0, 2030, 3, 16, 20], [16, 0, 1, 3, 32, 20]]);
    assert.deepEqual(sampleFrames, [
        {x: 2030, y: 3, width: 17, height: 20}, {x: 0, y: 3, width: 33, height: 20}
    ]);
});
