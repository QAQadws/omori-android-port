'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const {stageEnglishBattle} = require('../port/language-battle.cjs');
const {mergeDatabase} = require('../locale-assets.cjs');
const {adaptGameLanguage} = require('../port/language-data.cjs');
const {transform} = require('../port/transform.cjs');

const game = path.resolve(__dirname, '../..');
const source = process.env.OMORI_ENGLISH_ROOT || path.join(game, 'android', 'locales-src', 'en');
const actionPlugin = 'js/plugins/Custom Battle Action Text.js';
const battlePlugin = 'js/plugins/Omori Battle System.js';

test('Space Ex-Husband flashes on emotion transformations in both languages', () => {
    const basePlugin = 'js/plugins/Omori BASE.js';
    const script = adaptGameLanguage(basePlugin, fs.readFileSync(path.join(game, basePlugin), 'utf8'));
    const method = script.match(/Game_Enemy\.prototype\.refreshEmotionStateTransform = function\(\) \{[\s\S]*?^\};/m)[0];
    const cn = JSON.parse(fs.readFileSync(path.join(game, 'data/Enemies.json')));
    const edition = path.join(source, 'data/Enemies.json');
    const en = fs.existsSync(edition) ? mergeDatabase('Enemies', cn, JSON.parse(fs.readFileSync(edition)))
        : cn.map(enemy => enemy && enemy.id >= 402 && enemy.id <= 405 ? {...enemy, name: 'SPACE EX-HUSBAND'} : enemy);
    for (const database of [cn, en]) {
        const calls = [];
        const context = vm.createContext({Game_Enemy: function () {}, $gameScreen: {
            setFlashWait(frames) { calls.push(frames); },
            startFlash(color, frames) { calls.push([...color, frames]); }
        }});
        vm.runInContext(method, context);
        for (const [id, emotion, next] of [[402, 'angry', 405], [405, 'sad', 404], [404, 'happy', 403],
            [403, 'normal', 402], [402, 'normal', 402], [379, 'happy', 380]]) {
            const target = new context.Game_Enemy();
            Object.assign(target, {_enemyId: id, isDead: () => false, getStateEmotion: () => emotion,
                name: () => database[id].name, transform(nextId) { this._enemyId = nextId; },
                enemy: () => ({meta: {TransformBaseID: database[id].note.match(/<TransformBaseID:\s*(\d+)>/)[1]}})});
            calls.length = 0;
            target.refreshEmotionStateTransform();
            assert.equal(target._enemyId, next);
            assert.deepEqual(calls, id >= 402 && id !== next ? [60, [255, 255, 255, 255, 130]] : []);
        }
    }
});

test('all Release Energy tiers respect Space Ex-Husband’s immunity in either language', () => {
    const read = file => fs.readFileSync(path.join(game, file), 'utf8');
    const skillsPath = 'data/Skills.json';
    const enemiesPath = 'data/Enemies.json';
    const baseSkills = transform(skillsPath, read(skillsPath));
    const troops = JSON.parse(read('data/Troops.json'));
    assert.equal(troops[426].members[0].enemyId, 402);

    const stock = read('js/rpg_objects.js');
    const damage = read('js/plugins/YEP_DamageCore.js');
    const emotion = read('js/plugins/GTP_OmoriFixes.js');
    const method = (code, start) => {
        const index = code.indexOf(start + ' = function');
        return code.slice(index, code.indexOf('\n};', index) + 3);
    };
    const emotionStart = emotion.indexOf('Game_Battler.prototype.isEmotionAffected =');
    const emotionEnd = emotion.indexOf('//================', emotion.indexOf('Game_Battler.prototype.isAnyEmotionAffected =', emotionStart));
    for (const language of ['sc', 'en']) {
        let skills = JSON.parse(baseSkills);
        let enemies = JSON.parse(read(enemiesPath));
        if (language === 'en') {
            const english = file => fs.existsSync(path.join(source, file))
                ? JSON.parse(fs.readFileSync(path.join(source, file), 'utf8')) : [];
            skills = mergeDatabase('Skills', skills, english(skillsPath));
            enemies = mergeDatabase('Enemies', enemies, english(enemiesPath));
        }
        const context = vm.createContext({$dataEnemies: enemies, DataManager: {},
            $gameVariables: {_data: []}, $gameSwitches: {_data: []},
            Yanfly: {Util: {displayError(error) { throw error; }}}});
        vm.runInContext('Array.prototype.contains = Array.prototype.includes;\n' + stock, context);
        vm.runInContext(emotion.slice(emotionStart, emotionEnd), context);
        vm.runInContext(method(damage, 'DataManager.processDMGNotetags1') + '\n' +
            method(damage, 'Game_Action.prototype.evalDamageFormula'), context);

        const action = Object.create(context.Game_Action.prototype);
        action.subject = () => null;
        const target = Object.create(context.Game_Enemy.prototype);
        const neutral = vm.runInContext('[]', context), angry = vm.runInContext('[14]', context);
        const tiers = [[53, 300], [54, 600], [55, 1000]];
        context.DataManager.processDMGNotetags1([null, ...tiers.map(([id]) => skills[id])]);
        for (const [id, fullDamage] of tiers) {
            action.item = () => skills[id];
            for (const enemyId of [402, 403, 404, 405]) {
                target._enemyId = enemyId;
                target._states = neutral;
                assert.equal(action.evalDamageFormula(target), 0, `${language} skill ${id}, neutral enemy ${enemyId}`);
                target._states = angry;
                assert.equal(action.evalDamageFormula(target), fullDamage, `${language} skill ${id}, angry enemy ${enemyId}`);
            }
            target._enemyId = 379;
            target._states = neutral;
            assert.equal(action.evalDamageFormula(target), fullDamage, `${language} skill ${id}, different neutral enemy`);
        }
    }
});

test('battle notes import only display literals with matching expressions and RPG escapes', () => {
    const lines = [
        'eval: BattleManager.addText(target.name() + "的攻击下降了。")',
        'eval: target.gainHp(4)',
        'eval: BattleManager.addText(`${user.name()}抓住了敌人`)',
        'eval: BattleManager.addText("\\\\n[8] 感到开心！")',
        'if target.isStateAffected(4)',
        'wait: 16'
    ];
    const english = [
        'eval: BattleManager.addText(target.name() + "\'s ATTACK fell.")',
        'eval: target.gainHp(99)',
        'eval: BattleManager.addText(`${other.name()} grabs the enemy!`)',
        'eval: BattleManager.addText("\\\\n[9] feels HAPPY!")',
        'if target.isStateAffected(2)',
        'wait: 42'
    ];
    const result = mergeDatabase('Skills', [{id: 4, note: lines.join('\n')}], [{id: 4, note: english.join('\n')}]);
    assert.deepEqual(result[0].note.split('\n'), [english[0], ...lines.slice(1)]);
});

test('the English release supplies every localized skill and item action message', {
    skip: !['Skills', 'Items'].every(t => fs.existsSync(path.join(source, 'data', t + '.json'))) && 'Requires official English game data'
}, () => {
    for (const [table, expected] of [['Skills', 21], ['Items', 14]]) {
        const database = dir => JSON.parse(fs.readFileSync(path.join(dir, 'data', table + '.json')));
        const base = database(game), english = database(source);
        const localized = base.filter(row => row && /\p{Script=Han}/u.test(row.note.replace(/<BlackLetterClue:[^>]*>/gi, '')));
        assert.equal(localized.length, expected);
        const merged = mergeDatabase(table, base, english);
        for (const row of localized) assert.equal(merged[row.id].note, english[row.id].note, table + ' #' + row.id);
        if (table === 'Skills') {
            const logs = [];
            const action = merged[35].note.split('\n').find(line => line.includes('ATTACK fell.')).slice('eval:'.length);
            vm.runInNewContext(action, {target: {name: () => 'SPROUT MOLE'},
                SceneManager: {_scene: {_logWindow: {push: (command, text) => logs.push(text)}}}});
            assert.deepEqual(logs, ["SPROUT MOLE's ATTACK fell."]);
        }
    }
});

test('maximum emotion and stat messages use the active language and preserve battle-log delays', () => {
    const plugin = 'js/plugins/GTP_OmoriFixes.js';
    const code = adaptGameLanguage(plugin, fs.readFileSync(path.join(game, plugin), 'utf8'));
    const begin = code.indexOf('$.parseNoEffectEmotion ='), end = code.indexOf('//####', begin);
    const log = [], context = {$: {}, LanguageManager: {_language: 'en'}, BattleManager: {addText: (...args) => log.push(args)}};
    vm.runInNewContext('String.prototype.contains = String.prototype.includes;\n' + code.slice(begin, end), context);
    assert.equal(context.$.parseNoEffectEmotion('AUBREY', 'HAPPIER!'), "AUBREY can't get HAPPIER!");
    assert.equal(context.$.parseNoEffectEmotion('AUBREY', 'AFRAID!'), 'AUBREY cannot be more AFRAID!\r\n');
    context.$.parseNoStateChange('SPROUT MOLE', 'DEFENSE', 'lower!');
    assert.deepEqual(log.pop(), ['any lower!', 16]);
    assert.deepEqual(log.pop(), ["SPROUT MOLE's DEFENSE can't go", 1]);
    context.LanguageManager._language = 'sc';
    assert.equal(context.$.parseNoEffectEmotion('奥布里', '更开心了！'), '奥布里无法变得更开心了！');
    context.$.parseNoStateChange('奥布里', '防御', '下降了！');
    assert.deepEqual(log, [['奥布里的防御无法变得下降了！', 16]]);
});

test('running out of JUICE and blacking out use the active battle language', () => {
    const read = file => fs.readFileSync(path.join(game, file), 'utf8');
    const plugin = 'js/plugins/GTP_OmoriFixes.js';
    const code = adaptGameLanguage(plugin, read(plugin));
    const method = name => {
        const start = code.indexOf('Yanfly.BEC.' + name + ' = function(');
        return code.slice(start, code.indexOf('\n\t}', start) + 3);
    };
    const skill = JSON.parse(read('data/Skills.json'))[35];
    const cleared = [];
    const action = {prepare: () => cleared.push('prepared'), isValid: () => false, item: () => skill};
    const death = JSON.parse(read('data/States.json'))[1];
    const subject = {mp: 0, name: () => 'OMORI', currentAction: () => action,
        removeCurrentAction: () => cleared.push('removed'), isActor: () => true,
        actorId: () => 1, deathStateId: () => 1, result: () => ({addedStateObjects: () => [death]})};
    assert.ok(skill.mpCost > subject.mp);
    const context = vm.createContext({Yanfly: {BEC: {}}, LanguageManager: {}, DataManager: {isSkill: item => item === skill}});
    vm.runInContext('Array.prototype.contains = Array.prototype.includes;\n' +
        method('BattleManager_processTurn') + '\n' + method('Window_BattleLog_displayAddedStates'), context);
    for (const [language, noJuice, blackedOut] of [
        ['sc', 'OMORI 没有足够的活力了！', 'OMORI 眼前一黑！'],
        ['en', 'OMORI does not have enough JUICE!', 'OMORI blacked out!']
    ]) {
        context.LanguageManager._language = language;
        const messages = [], log = {push: (...args) => messages.push(args)};
        context.Yanfly.BEC.BattleManager_processTurn.call({_subject: subject, _logWindow: log});
        assert.deepEqual(messages.splice(0), [['addText', noJuice], ['wait']]);
        assert.deepEqual(cleared.splice(0), ['prepared', 'removed']);

        context.Yanfly.BEC.Window_BattleLog_displayAddedStates.call(log, subject);
        assert.deepEqual(messages, [['performCollapse', subject], ['popBaseLine'], ['pushBaseLine'],
            ['addText', blackedOut], ['waitForEffect']]);
    }
});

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
