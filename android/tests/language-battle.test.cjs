'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const {stageEnglishBattle} = require('../port/language-battle.cjs');

const game = path.resolve(__dirname, '../..');
const source = process.env.OMORI_ENGLISH_ROOT || path.join(game, 'android', 'locales-src', 'en');
const actionPlugin = 'js/plugins/Custom Battle Action Text.js';
const battlePlugin = 'js/plugins/Omori Battle System.js';

test('mixed editions keep the shared battle plugins when English assets are absent', () => {
    stageEnglishBattle({game, write: () => assert.fail('No English source')});
    stageEnglishBattle({game, source: path.join(game, 'languages', 'en'), write: () => assert.fail('No English plugins')});
});

test('the installed English formatters retain damage, queues and input behavior', {
    skip: ![actionPlugin, battlePlugin].every(file => fs.existsSync(path.join(source, file))) && 'Requires official English game assets'
}, () => {
    const output = {};
    stageEnglishBattle({game, source, write: (name, contents) => { output[name] = contents; }});
    const baseAction = fs.readFileSync(path.join(game, actionPlugin), 'utf8');
    const baseBattle = fs.readFileSync(path.join(game, battlePlugin), 'utf8');
    const enBattle = output[battlePlugin];
    new vm.Script(enBattle);

    function battleLog(code) {
        function Window_BattleLog() {}
        Window_BattleLog.prototype.displayHpDamage = () => 'original damage handler';
        vm.runInNewContext('String.prototype.contains = String.prototype.includes;\n' + code, {Window_BattleLog, $gameSwitches: {}});
        const log = new Window_BattleLog();
        const queue = [];
        log.push = (...args) => queue.push(args);
        return {log, queue};
    }
    const cn = battleLog(baseAction), en = battleLog(output[actionPlugin]);
    const user = {name: () => 'OMORI'};
    const result = {isHit: () => true, hpDamage: 12, mpDamage: 2, elementStrong: true, critical: true};
    const target = {name: () => 'SPROUT MOLE', result: () => result, friendsUnit: () => ({getLowestIndexMember: () => 0})};
    const skill = action => ({meta: {BattleLogType: action}});
    const texts = (view, type) => view.log.makeCustomActionText(user, target, skill(type));

    assert.match(texts(cn, 'ATTACK'), /攻击了/);
    assert.match(texts(cn, 'ATTACK'), /12 点伤害/);
    en.log.displayCustomActionText(user, target, skill('ATTACK'));
    assert.deepEqual(en.queue.splice(0), [
        ['addText','OMORI attacks SPROUT MOLE!'], ['addText','IT HIT RIGHT IN THE HEART!'],
        ['addText','...It was a moving attack!'], ['addText','SPROUT MOLE takes 12 damage!'],
        ['addText','SPROUT MOLE lost 2 JUICE...'], ['wait',15]
    ]);
    assert.match(texts(en, 'STAB'), /^OMORI stabs SPROUT MOLE\./);
    assert.equal(texts(en, 'HAPPY'), 'SPROUT MOLE feels HAPPY!');
    assert.match(texts(en, 'SPARKLER'), /lights the SPARKLER!/);
    target._noEffectMessage = true;
    assert.equal(texts(en, 'HAPPY'), "SPROUT MOLE can't get HAPPIER!");
    delete target._noEffectMessage;
    result.elementStrong = false;
    result.elementWeak = true;
    assert.equal(en.log.displayHpDamage(target), 'original damage handler');
    assert.deepEqual(en.queue.splice(0), [['addText','...It was a dull attack!'], ['waitForNewLine']]);
    result.isHit = () => false;
    result.hpDamage = result.mpDamage = 0;
    result.critical = false;
    assert.match(texts(en, 'ATTACK'), /OMORI's attack whiffed!/);

    // The English edition also changed the timing of victory prompts. Keep the
    // active project's flow and select only language-dependent rendering.
    const method = (script, name) => script.match(new RegExp('^' + name.replaceAll('.', '\\.') + ' = function[^]*?^};', 'm'))[0];
    for (const name of ['BattleManager.displayVictoryMessage', 'BattleManager.displayDropItems', 'Window_BattleLog.prototype.addText']) {
        assert.equal(method(enBattle, name), method(baseBattle, name));
    }
    assert.match(method(enBattle, 'Sprite_EnemyBattlerStatus.prototype.refreshBitmap'), /fontSize = 24;/);
    assert.match(method(baseBattle, 'Sprite_EnemyBattlerStatus.prototype.refreshBitmap'), /fontSize = 17;/);
});
