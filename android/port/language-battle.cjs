'use strict';

const fs = require('node:fs');
const path = require('node:path');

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

module.exports = {stageEnglishBattle};
