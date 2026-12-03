'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const {transform} = require('../port/transform.cjs');

const plugin = 'js/plugins/GTP_OmoriFixes.js';
const source = transform(plugin, fs.readFileSync(path.join(__dirname, '../..', plugin), 'utf8'));
const methods = source.slice(source.indexOf('static update(deltaTime) {'), source.indexOf('static requestUpdate() {'));
function clock() {
    const graphics = {frameCount: 0, tickStart() {}, tickEnd() {}};
    const manager = vm.runInNewContext('(class SceneClock {' + methods + '})', {Graphics: graphics});
    const frames = [];
    let renders = 0;
    Object.assign(manager, {
        _elapsedTime: 0, isFocus: () => true, isCurrentSceneStarted: () => true,
        updateManagers() {}, updateMain() { frames.push(graphics.frameCount); },
        renderScene() { renders++; graphics.frameCount = (graphics.frameCount + 1) % 1024; }
    });
    return {manager, graphics, frames, renders: () => renders};
}

test('gameplay and animation advance at 60 Hz on 30, 45, 60, 90, 120 and 144 Hz displays', () => {
    for (const hz of [30, 45, 60, 90, 120, 144]) {
        const {manager, graphics, frames, renders} = clock();
        for (let callback = 0; callback < hz * 20; callback++) manager.update(60 / hz);
        assert.equal(frames.length, 1200, 'logic at ' + hz);
        assert.equal(renders(), Math.min(hz, 60) * 20, 'draws at ' + hz);
        assert.equal(graphics.frameCount, 1200 % 1024);
        assert.ok(frames.every((frame, i) => frame === i % 1024), 'effects at ' + hz);
    }
});

test('partial refreshes carry across rate changes and a long stall has bounded catch-up', () => {
    const {manager, frames, renders} = clock();
    manager.update(0.5);
    assert.equal(renders(), 0);
    manager.update(1.5);
    assert.equal(frames.length, 2);
    assert.equal(renders(), 1);
    manager.update(600);
    assert.equal(frames.length, 4);
    assert.equal(renders(), 2);
    manager.update(1);
    assert.equal(frames.length, 5);
});

test('an in-frame resource pause discards the remaining catch-up step', () => {
    const {manager, frames, renders} = clock();
    const step = manager.updateMain;
    manager.updateMain = function () {
        step.call(this);
        this._stopped = true;
    };
    manager.update(2);
    manager.update(2);
    assert.equal(frames.length, 1);
    assert.equal(renders(), 1);

    manager.updateMain = step;
    manager._stopped = false;
    manager.update(1);
    assert.equal(frames.length, 2);
});
