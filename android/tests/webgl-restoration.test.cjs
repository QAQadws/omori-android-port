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

function renderAfterBackgroundChanges() {
    Graphics._width = 816;
    Graphics._height = 624;
    const renderer = Graphics._renderer = new PIXI.WebGLRenderer(Graphics.width, Graphics.height,
        {preserveDrawingBuffer: true});
    document.body.appendChild(renderer.view);
    window.Scene_Battle = class {};
    window.Scene_Menu = class {};
    window.$gameParty = {inBattle: () => false};
    let nextScene = Scene_Menu;
    SceneManager.isNextScene = type => type === nextScene;
    SceneManager.snap = () => Bitmap.snap(SceneManager._scene);

    const map = new PIXI.Container();
    const tiles = new PIXI.Graphics();
    map.addChild(tiles);
    const snapshots = [];
    function drawMenu(background) {
        const menu = new PIXI.Container();
        menu.addChild(new Sprite(background));
        renderer.render(menu);
        const pixel = new Uint8Array(4);
        renderer.gl.readPixels(16, 16, 1, 1, renderer.gl.RGBA, renderer.gl.UNSIGNED_BYTE, pixel);
        return Array.from(pixel);
    }
    for (const color of [0x32ad72, 0xab3257, 0x5e3198, 0x2093e0]) {
        tiles.clear().beginFill(color).drawRect(0, 0, Graphics.width, Graphics.height).endFill();
        SceneManager._scene = map;
        SceneManager.snapForBackground();
        const bitmap = SceneManager._backgroundBitmap;
        snapshots.push(bitmap);
        drawMenu(bitmap);
    }

    const latest = snapshots[snapshots.length - 1];
    const submenuPixel = drawMenu(latest);
    nextScene = Scene_Battle;
    SceneManager.snapForBackground(); // The encounter must keep the current snapshot.
    const stillCurrent = SceneManager._backgroundBitmap === latest;
    const managed = renderer.textureManager._managedTextures;
    const resident = snapshots.filter(bitmap => managed.includes(bitmap.baseTexture)).length;
    // A scene or tag sprite that still has the old bitmap may draw it again.
    const reusedPixel = drawMenu(snapshots[0]);
    return {resident, submenuPixel, stillCurrent, reusedPixel, error: renderer.gl.getError()};
}

test('menu snapshots release their replaced uploads and keep valid bitmap contents', browserTestOptions, async t => {
    const {evaluate} = await openChromium(t, 'about:blank',
        ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']);
    for (const name of ['js/libs/pixi.js', 'js/libs/pixi-tilemap.js', 'js/libs/pixi-picture.js', 'js/rpg_core.js']) {
        const source = fs.readFileSync(path.resolve(__dirname, '../..', name), 'utf8');
        await evaluate(transform(name, source) + '\n;void 0');
    }
    const name = 'js/plugins/GTP_OmoriFixes.js';
    const source = transform(name, fs.readFileSync(path.resolve(__dirname, '../..', name), 'utf8'));
    const snap = source.match(/static snapForBackground\(forceAppear = true\) \{[\s\S]*?\r?\n\t\t\}/)?.[0];
    assert.ok(snap);
    await evaluate('window.SceneManager = class { ' + snap + ' };');
    const frames = await evaluate('(' + renderAfterBackgroundChanges.toString() + ')()');
    assert.deepEqual(frames, {resident: 1, submenuPixel: [32, 147, 224, 255], stillCurrent: true,
        reusedPixel: [50, 173, 114, 255], error: 0});
});
