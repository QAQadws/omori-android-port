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

function renderAfterShopVisits(list) {
    Graphics._width = 640;
    Graphics._height = 480;
    const renderer = Graphics._renderer = new PIXI.WebGLRenderer(Graphics.width, Graphics.height,
        {preserveDrawingBuffer: true});
    document.body.appendChild(renderer.view);
    const map = new PIXI.Container();
    const floor = new PIXI.Graphics();
    map.addChild(floor);
    window.$gameParty = {inBattle: () => false};
    window.$gameTemp = {clearShopData() { this._shopData = {}; }};
    const snapshots = [];
    const pixels = [];
    const residentBeforeClose = [];
    for (const color of [0x32ad72, 0x2093e0, 0xab3257]) {
        floor.clear().beginFill(color).drawRect(0, 0, Graphics.width, Graphics.height).endFill();
        SceneManager._scene = map;
        $gameTemp.clearShopData();

        const interpreter = new Game_Interpreter();
        interpreter._list = list;
        interpreter._index = list.findIndex(command => command.code === 302);
        interpreter._params = interpreter.currentCommand().parameters;
        interpreter.command302();
        const shop = SceneManager._nextScene;
        shop.createBackground();
        const snapshot = shop._backgroundSprite.bitmap.baseTexture;
        snapshots.push(snapshot);
        renderer.render(shop);
        const pixel = new Uint8Array(4);
        renderer.gl.readPixels(16, 16, 1, 1, renderer.gl.RGBA, renderer.gl.UNSIGNED_BYTE, pixel);
        pixels.push(Array.from(pixel));
        residentBeforeClose.push(renderer.textureManager._managedTextures.includes(snapshot));
        shop.terminate();
    }
    const emptyShop = new Scene_OmoriItemShop();
    emptyShop.createBackground();
    emptyShop.terminate();

    const residentAfterClose = snapshots.filter(texture => renderer.textureManager._managedTextures.includes(texture)).length;
    return {pixels, residentBeforeClose, residentAfterClose, error: renderer.gl.getError()};
}

function gameScript(file) {
    return transform(file, fs.readFileSync(path.resolve(__dirname, '../..', file), 'utf8'));
}

async function loadBitmapRendering(evaluate) {
    for (const file of ['js/libs/pixi.js', 'js/libs/pixi-tilemap.js', 'js/libs/pixi-picture.js', 'js/rpg_core.js']) {
        await evaluate(gameScript(file) + '\n;void 0');
    }
}

async function loadMethods(evaluate, file, names) {
    const source = gameScript(file);
    for (const name of names) {
        const start = source.indexOf(name + ' = function(');
        const end = source.indexOf('\n};', start);
        assert.ok(start >= 0 && end > start, name);
        await evaluate(source.slice(start, end + 3));
    }
}

test('an item shop releases its background upload when leaving the scene', browserTestOptions, async t => {
    const {evaluate} = await openChromium(t, 'about:blank',
        ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']);
    await loadBitmapRendering(evaluate);

    await evaluate(`window.SceneManager = {
        push(scene) { this._nextScene = new scene(); },
        prepareNextScene(...args) { this._nextScene.prepare(...args); }
    };
    window.Game_Interpreter = function() {};
    window.Scene_BaseEX = class extends PIXI.Container { terminate() {} };
    window.Scene_OmoriItemShop = class extends Scene_BaseEX {};`);
    await loadMethods(evaluate, 'js/rpg_managers.js', ['SceneManager.snap']);
    await loadMethods(evaluate, 'js/rpg_objects.js', ['Game_Interpreter.prototype.currentCommand', 'Game_Interpreter.prototype.nextEventCode']);
    await loadMethods(evaluate, 'js/plugins/Omori Item Shop.js', ['Game_Interpreter.prototype.command302',
        'Scene_OmoriItemShop.prototype.prepare', 'Scene_OmoriItemShop.prototype.createBackground',
        'Scene_OmoriItemShop.prototype.terminate']);

    const list = require('../../data/Map061.json').events[22].pages[0].list;
    const result = await evaluate('(' + renderAfterShopVisits.toString() + ')(' + JSON.stringify(list) + ')');
    assert.deepEqual(result, {pixels: [[50, 173, 114, 255], [32, 147, 224, 255], [171, 50, 87, 255]],
        residentBeforeClose: [true, true, true], residentAfterClose: 0, error: 0});
});

function renderAfterPageTurns() {
    Graphics._width = 640;
    Graphics._height = 480;
    const renderer = Graphics._renderer = new PIXI.WebGLRenderer(Graphics.width, Graphics.height,
        {preserveDrawingBuffer: true});
    document.body.appendChild(renderer.view);
    const pages = ['#ff0000', '#00ff00'].map(color => {
        const page = new Bitmap(454, 320);
        page.fillAll(color);
        return page;
    });
    window.AudioManager = {playSe() {}};
    window.ImageManager = {loadPicture(name) { return pages[Number(name.slice(-1)) - 1]; }};
    const scene = new Scene_OmoriPhotoAlbum();
    const album = scene._albumSprite = new Sprite_OmoriPictureAlbum();
    album._page = 0;
    album._index = 0;
    album._albumData = {group: 'Faraway', maxImages: 48, maxPages: 8, pageTextImageName: 'faraway_pg'};
    album._picturePositions = Array.from({length: 6}, () => [0, 0]);
    album.picture = () => null;
    album.updatePageCursorVisibility = () => {};
    album.updatePictureBorderVisibility = () => {};
    album.move = new Object_Movement();
    album._backgroundSprite = new Sprite(new Bitmap(454, 320));
    album._backgroundSprite.bitmap.fillAll('#000000');
    album.addChild(album._backgroundSprite);
    album.createContentsSprite();
    album.createPageSprite();
    album.refreshPage(2);

    const captures = [];
    const makePageBitmap = album.makePageBitmap;
    album.makePageBitmap = function(side) {
        const bitmap = makePageBitmap.call(this, side);
        captures.push(bitmap.baseTexture);
        return bitmap;
    };
    function render() {
        renderer.render(album);
        return [32, 420].map(x => {
            const pixel = new Uint8Array(4);
            renderer.gl.readPixels(x, Graphics.height - 32, 1, 1, renderer.gl.RGBA, renderer.gl.UNSIGNED_BYTE, pixel);
            return Array.from(pixel);
        });
    }
    function resident() {
        return captures.filter(base => renderer.textureManager._managedTextures.includes(base)).length;
    }
    const initial = render();
    const turns = [];
    for (const turn of ['turnPageLeft', 'turnPageRight', 'turnPageLeft', 'turnPageRight']) {
        album[turn]();
        const old = render();
        for (let frame = 0; frame < 45 && album.move.isMoving(); frame++) {
            album.move.update();
            if (frame % 5 === 0) render();
        }
        if (album.move.isMoving()) throw Error('The page turn is still moving after 45 frames');
        turns.push({old, next: render(), resident: resident()});
    }
    album.turnPageLeft();
    render();
    const beforeClose = resident();
    scene.terminate();
    return {initial, turns, beforeClose, afterClose: resident(), captured: captures.length, error: renderer.gl.getError()};
}

test('photo album page turns keep the old and new art visible and retire their temporary uploads', browserTestOptions, async t => {
    const {evaluate} = await openChromium(t, 'about:blank',
        ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']);
    await loadBitmapRendering(evaluate);
    await evaluate(`window.Sprite_OmoriPictureAlbum = class extends PIXI.Container {};
        window.Scene_BaseEX = class { terminate() {} };
        window.Scene_OmoriPhotoAlbum = class extends Scene_BaseEX {};
        Sprite_OmoriPictureAlbum.prototype.maxPagePictures = function() { return 6; };
        Sprite_OmoriPictureAlbum.prototype.maxPages = function() { return this._albumData.maxPages - 1; };`);
    const base = gameScript('js/plugins/Omori BASE.js');
    const scale = base.indexOf("Object.defineProperty(Sprite.prototype, 'scaleX', {");
    assert.ok(scale >= 0);
    await evaluate(base.slice(scale, base.indexOf('\n});', scale) + 4));
    const movement = base.indexOf('function Object_Movement()');
    const update = base.indexOf('Object_Movement.prototype.update = function()', movement);
    assert.ok(movement >= 0 && update > movement);
    await evaluate(base.slice(movement, base.indexOf('\n};', update) + 3));
    await loadMethods(evaluate, 'js/plugins/Omori Photo Album.js', ['Sprite_OmoriPictureAlbum.prototype.createContentsSprite',
        'Sprite_OmoriPictureAlbum.prototype.createPageSprite', 'Sprite_OmoriPictureAlbum.prototype.makePageBitmap',
        'Sprite_OmoriPictureAlbum.prototype.refreshPage', 'Sprite_OmoriPictureAlbum.prototype.turnPageLeft',
        'Sprite_OmoriPictureAlbum.prototype.turnPageRight', 'Sprite_OmoriPictureAlbum.prototype.setFlipBitmap',
        'Scene_OmoriPhotoAlbum.prototype.terminate']);

    const result = await evaluate('(' + renderAfterPageTurns.toString() + ')()');
    const red = Array(2).fill([179, 0, 0, 255]);
    const green = Array(2).fill([0, 179, 0, 255]);
    assert.deepEqual(result, {initial: red, turns: [
        {old: red, next: green, resident: 0}, {old: green, next: red, resident: 0},
        {old: red, next: green, resident: 0}, {old: green, next: red, resident: 0}
    ], beforeClose: 2, afterClose: 0, captured: 14, error: 0});
});
