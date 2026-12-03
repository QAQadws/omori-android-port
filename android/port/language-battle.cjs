'use strict';

const fs = require('node:fs');
const path = require('node:path');

const cjkText = /[\p{Script=Han}\u3000-\u303f\uff01-\uff60]/u;
const literal = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/g;
const logExpression = /^\s*(?:eval:\s*)?(?:(?:BattleManager(?:\._logWindow)?|SceneManager\._scene\._logWindow)\.(?:addText\(|push\(["']addText["'],)|Gamefall\.OmoriFixes\.parseNoStateChange\(|var (?:msg|text) = user\.name\(\) \+)/;

function adaptReleaseEnergySkills(source) {
    const skills = JSON.parse(source);
    const nameCheck = 'target.name() === "SPACE EX-HUSBAND"';
    // Space Ex-Husband changes database entries between phases and has a localized display name.
    const bossCheck = 'target.isEnemy() && [402, 403, 404, 405].includes(target.enemyId())';
    for (const id of [53, 54, 55]) {
        const skill = skills[id];
        if (!skill?.note?.includes(nameCheck)) throw Error('Cannot locate the Release Energy formula in skill ' + id);
        skill.note = skill.note.replace(nameCheck, bossCheck);
    }
    return JSON.stringify(skills);
}

function messageShape(line) {
    return line.trim().replace(literal, token => {
        const controls = token.match(/\$\{[^}]*\}|\\\\\w+\[\d+\]/g) || [];
        return token[0] + controls.join('') + token[0];
    });
}

function translateBattleNote(note, english) {
    if (!note || !english || !cjkText.test(note)) return note;
    // The Chinese ENCOURAGE note splits its actor-name escape across lines.
    // Join it only when the English message refers to the same actor.
    const lines = note.split(/\n(?!\[\d+\])/), translated = english.split('\n');
    if (lines.length !== translated.length) return note;
    for (let i = 0; i < lines.length; i++) {
        const active = lines[i].replace(/\\\r?\n(?=\[\d+\])/g, '\\\\n'), candidate = translated[i];
        if (!logExpression.test(active) || !logExpression.test(candidate) || !cjkText.test(active)) continue;
        // Keep every operator, argument, template expression and RPG escape.
        // Only the words and punctuation inside the displayed literals may differ.
        if (messageShape(active) !== messageShape(candidate)) continue;
        const texts = candidate.match(literal);
        let index = 0;
        lines[i] = active.replace(literal, token => {
            const replacement = texts[index++];
            return cjkText.test(token) ? replacement : token;
        });
    }
    return lines.join('\n');
}

// Use the English plugin's presentation methods, keeping the running game's
// action callbacks, battle-log waits, input handling and reward processing.
const presentation = {
    'Custom Battle Action Text.js': [
        'Window_BattleLog.prototype.makeCustomActionText(subject, target, item)',
        'Window_BattleLog.prototype.displayHpDamage(target)'
    ],
    'Omori Battle System.js': [
        'Sprite_StressBar.prototype.drawStressCountValue(value = this._ekgRow)',
        'Window_OmoriBattleActorStatus.prototype.drawHP(hp, maxHP)',
        'Window_OmoriBattleActorStatus.prototype.drawMP(mp, maxMP)',
        'Window_BattleItem.prototype.drawItem(index)',
        'Window_BattleSkill.prototype.drawItem(index)',
        'Sprite_ScrollingText.prototype.initialize()',
        'Sprite_ScrollingText.prototype.addLine(text)',
        'Sprite_EnemyBattlerStatus.prototype.refreshBitmap(battler)'
    ]
};

function method(source, signature) {
    const declaration = signature.replace('(', ' = function(') + ' {';
    const start = source.indexOf('\n' + declaration) + 1;
    const end = source.indexOf('\n};', start);
    if (!start || end < 0 || source.indexOf('\n' + declaration, start) !== -1) {
        throw Error('Incompatible OMORI battle plugin: ' + signature);
    }
    return source.slice(start, end + 3);
}

function stageEnglishBattle({game, source, write}) {
    if (!source) return;
    for (const [name, signatures] of Object.entries(presentation)) {
        const relative = 'js/plugins/' + name;
        const shared = path.join(game, relative), translated = path.join(source, relative);
        if (!fs.existsSync(shared) || !fs.existsSync(translated)) continue;
        const original = fs.readFileSync(shared, 'utf8');
        const english = fs.readFileSync(translated, 'utf8');
        let result = original;
        for (const signature of signatures) {
            const active = method(result, signature), replacement = method(english, signature);
            if (signature.startsWith('Window_BattleLog.prototype.makeCustomActionText')) {
                const labels = text => Array.from(text.matchAll(/^\s*case\s+(["'])(.*?)\1\s*:/gm), m => m[2]);
                const available = new Set(labels(replacement));
                const missing = labels(active).find(label => !available.has(label));
                if (missing) throw Error('English battle formatter is missing an action from the running game: ' + missing);
            }
            // A replacement function keeps any literal $ tokens in the plugin intact.
            result = result.replace(active, () => replacement);
        }
        if (result !== original) write(relative, result);
    }
}

module.exports = {adaptReleaseEnergySkills, stageEnglishBattle, translateBattleNote};
