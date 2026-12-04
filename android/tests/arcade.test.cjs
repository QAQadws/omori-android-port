'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const {transform} = require('../port/transform.cjs');

const root = path.join(__dirname, '../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

test('the HOBBEEZ arcade keeps one playfield mask through ship entry and releases it on exit', () => {
    const data = JSON.parse(read('data/Map058.json'));
    const event = data.events[32];
    assert.equal(event.name, 'HOBBEEZARCADE1D');
    const entrance = event.pages[1].list.find(command => command.code === 355 && command.parameters[0].includes('Scene_SpaceInvader'));

    function Sprite() { this.opacity = 255; }
    function SceneBase() {}
    SceneBase.prototype.addChild = function (sprite) {
        this.children.push(sprite);
        sprite.parent = this;
    };
    SceneBase.prototype.removeChild = function (sprite) {
        const index = this.children.indexOf(sprite);
        if (index === -1) return;
        this.children.splice(index, 1);
        sprite.parent = null;
    };
    SceneBase.prototype.update = function () {};
    let scene;
    let press = '';
    const context = vm.createContext({Sprite, Sprite_Base: Sprite, Scene_Base: SceneBase,
        Scene_MenuBase: SceneBase, Window_Base: function () {}, Graphics: {boxHeight: 480},
        Input: {isTriggered: key => key === press},
        SceneManager: {push(type) { scene = Object.create(type.prototype); }},
        AudioManager: {playSe() {}}, $gameSystem: {replayBgm() {}},
        ImageManager: {loadPicture: name => ({name, height: 24})}});
    const game = 'js/plugins/YIN - Minigame - SpaceInvaders.js';
    vm.runInContext(transform(game, read(game)), context);
    vm.runInContext(entrance.parameters[0], context);

    const starts = [];
    Object.assign(scene, {children: [], _titleShowing: true,
        _player: {x: 176, width: 32, bitmap: {height: 24}},
        _UIWindow: {x: 160, width: 320}, parallaxStars: {origin: {x: 0, y: 0}},
        setupEnemies(level) { starts.push(level); }, setupBarricades() {}, updateUI() {}, popScene() { this.popped = true; }});
    const boundaries = () => scene.children.filter(sprite => sprite.bitmap?.name === 'INVADER-Boundary');

    scene.updateTitle();
    press = 'ok';
    scene.updateTitle();
    press = '';
    let mostBoundaries = 0;
    for (let frame = 0; frame < 200 && !scene._gameInProgress; frame++) {
        scene.updateTitle();
        mostBoundaries = Math.max(mostBoundaries, boundaries().length);
    }
    assert.deepEqual(starts, [1]);
    assert.equal(scene._player.x, 176);
    assert.equal(mostBoundaries, 1);
    assert.deepEqual(boundaries(), [scene._pressKey]);

    scene._exitFade = 1;
    scene.update();
    assert.equal(scene.popped, true);
    assert.deepEqual(boundaries(), []);
});
