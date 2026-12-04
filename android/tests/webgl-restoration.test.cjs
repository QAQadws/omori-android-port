'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {openChromium, browserTestOptions} = require('./helpers/chromium.cjs');
const {transform} = require('../port/transform.cjs');

// This function runs in Chromium with the same Pixi libraries as the staged Android game.
async function renderAcrossContextLosses() {
    const renderer = new PIXI.WebGLRenderer(160, 32, {preserveDrawingBuffer: true});
    document.body.appendChild(renderer.view);
    const gl = renderer.gl;
    const lose = gl.getExtension('WEBGL_lose_context');
    const stage = new PIXI.Container();
    const image = document.createElement('canvas');
    image.width = image.height = 32;
    const ctx = image.getContext('2d');
    ctx.fillStyle = '#32ad72';
    ctx.fillRect(0, 0, 32, 32);
    const texture = PIXI.Texture.fromCanvas(image);

    // YED_Tiled uses this tile renderer and MV uses Graphics for its window masks.
    const tiles = new PIXI.tilemap.CompositeRectTileLayer(0, [texture], false);
    tiles.addFrame(texture, 0, 0);
    stage.addChild(tiles);
    const polygon = new PIXI.Graphics();
    polygon.beginFill(0x32ad72).drawPolygon([32, 0, 64, 0, 64, 32, 32, 32]).endFill();
    stage.addChild(polygon);
    const mesh = new PIXI.mesh.Plane(texture, 2, 2);
    mesh.x = 64;
    stage.addChild(mesh);
    const sprite = new PIXI.Sprite(texture);
    sprite.x = 96;
    sprite.filters = [new PIXI.filters.ColorMatrixFilter()];
    stage.addChild(sprite);
    const target = PIXI.RenderTexture.create(32, 32);
    const sourceSprite = new PIXI.Sprite(texture);
    const targetSprite = new PIXI.Sprite(target);
    targetSprite.x = 128;
    stage.addChild(targetSprite);

    function frame() {
        renderer.render(sourceSprite, target, true);
        renderer.render(stage);
        const colors = [16, 48, 80, 112, 144].map(x => {
            const pixel = new Uint8Array(4);
            gl.readPixels(x, 16, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
            return Array.from(pixel);
        });
        return {colors, error: gl.getError(), textureUpdateListeners: texture.baseTexture.listeners('update').length};
    }
    const results = [frame()];
    for (let cycle = 0; cycle < 2; cycle++) {
        const lost = new Promise(resolve => renderer.view.addEventListener('webglcontextlost', resolve, {once:true}));
        const restored = new Promise(resolve => renderer.view.addEventListener('webglcontextrestored', resolve, {once:true}));
        lose.loseContext();
        await lost;
        await new Promise(resolve => setTimeout(resolve, 100));
        lose.restoreContext();
        await restored;
        results.push(frame(), frame());
    }
    return results;
}

test('Android Pixi redraws tiles, polygons, meshes, filters and render textures after two context losses',
    browserTestOptions, async t => {
        const {evaluate} = await openChromium(t, 'about:blank',
            ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']);
        for (const library of ['pixi', 'pixi-tilemap', 'pixi-picture']) {
            const name = 'js/libs/' + library + '.js';
            const source = fs.readFileSync(path.resolve(__dirname, '../..', name), 'utf8');
            await evaluate(transform(name, source) + '\n;void 0');
        }
        const frames = await evaluate('(' + renderAcrossContextLosses.toString() + ')()');
        assert.deepEqual(frames[0].colors, Array(5).fill([50, 173, 114, 255]));
        assert.equal(frames[0].error, 0);
        frames.slice(1).forEach((frame, index) => {
            assert.deepEqual(frame, frames[0], 'restored draw ' + (index + 1));
        });
    });
