'use strict';
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function fixture(limit, width, height) {
    const copies = [], draws = [], destroyed = [];
    class Bitmap {
        constructor(width, height) {
            this.width = width;
            this.height = height;
            this.context = {clearRect() {}, drawImage: (...args) => copies.push(args)};
            this.baseTexture = {destroy() {}};
        }
        _setDirty() {}
    }
    class Sprite {
        constructor() {
            this.position = {set: (x, y) => { this.x = x; this.y = y; }};
            this.scale = {set() {}};
        }
        setFrame(x, y, width, height) { this.frame = [x, y, width, height]; }
        updateTransform() { assert.ok(this.parent); }
        _renderWebGL() { draws.push(this.parent ? [this.x, this.y, ...this.frame] : 'original'); }
        destroy() { destroyed.push(this); }
    }
    // Like the engine, TilingSprite does not inherit from the MV Sprite class.
    class TilingSprite { _renderWebGL() {} destroy() {} }
    const script = fs.readFileSync(path.join(__dirname, '../port/large-pictures.js'), 'utf8');
    vm.runInNewContext(script, {Sprite, TilingSprite, Bitmap});
    const renderer = {gl: {MAX_TEXTURE_SIZE: 3379, getParameter: key => key === 3379 ? limit : 0}};
    const base = Object.assign(new EventEmitter(), {width, height, source: {}});
    function make(Type = Sprite) {
        const sprite = new Type();
        sprite.texture = {baseTexture: base, frame: {x: 0, y: 0, width, height}, orig: {width, height}};
        sprite.anchor = {x: 0, y: 0};
        return sprite;
    }
    return {copies, draws, destroyed, make, TilingSprite, base, renderer};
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
