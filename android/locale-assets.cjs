'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {stageEnglishBattle, translateBattleNote} = require('./port/language-battle.cjs');
const {englishSpeakerMacros} = require('./port/language-data.cjs');

const databaseText = {
    Actors: ['name', 'nickname', 'profile'],
    Armors: ['name', 'description'],
    Classes: ['name'],
    Enemies: ['name'],
    Items: ['name', 'description'],
    Skills: ['name', 'description', 'message1', 'message2'],
    States: ['name', 'message1', 'message2', 'message3', 'message4'],
    Weapons: ['name', 'description']
};
const mediaTypes = {
    img: new Set(['.png', '.jpg', '.json', '.yaml']),
    audio: new Set(['.ogg', '.m4a']),
    movies: new Set(['.webm', '.mp4']),
    fonts: new Set(['.ttf', '.otf'])
};

function* walk(directory) {
    if (!fs.existsSync(directory)) return;
    for (const entry of fs.readdirSync(directory, {withFileTypes: true})) {
        const full = path.join(directory, entry.name);
        if (entry.isDirectory()) yield* walk(full);
        else if (entry.isFile()) yield full;
    }
}

// Large movies need only a bounded amount of memory for the comparison.
function identical(left, right) {
    const size = fs.statSync(left).size;
    if (fs.statSync(right, {throwIfNoEntry: false})?.size !== size) return false;
    const block = Buffer.allocUnsafe(128 * 1024);
    const other = Buffer.allocUnsafe(block.length);
    const a = fs.openSync(left, 'r');
    try {
        const b = fs.openSync(right, 'r');
        try {
            for (let offset = 0; offset < size;) {
                const length = Math.min(block.length, size - offset);
                const count = fs.readSync(a, block, 0, length, offset);
                if (!count || fs.readSync(b, other, 0, count, offset) !== count ||
                    block.compare(other, 0, count, 0, count)) return false;
                offset += count;
            }
            return true;
        } finally { fs.closeSync(b); }
    } finally { fs.closeSync(a); }
}

function mergeDatabase(table, base, english) {
    // Map events, numeric identifiers, notes containing executable scripts, and battle
    // mechanics come from the running project. A locale supplies only display text.
    if (table === 'System') {
        const replaceText = (original, translated) => {
            if (typeof original === 'string') return typeof translated === 'string' ? translated : original;
            if (Array.isArray(original) && Array.isArray(translated)) {
                return original.map((value, i) => replaceText(value, translated[i]));
            }
            if (!original || !translated || typeof original !== 'object' || typeof translated !== 'object') return original;
            for (const key of Object.keys(original)) original[key] = replaceText(original[key], translated[key]);
            return original;
        };
        for (const key of ['gameTitle', 'currencyUnit', 'locale', 'terms', 'armorTypes', 'elements',
            'equipTypes', 'skillTypes', 'weaponTypes']) base[key] = replaceText(base[key], english[key]);
        return base;
    }
    const records = new Map(english.filter(Boolean).map(entry => [entry.id, entry]));
    for (const item of base) {
        if (!item) continue;
        const translation = records.get(item.id);
        if (!translation) continue;
        for (const field of databaseText[table]) {
            if (typeof translation[field] === 'string') item[field] = translation[field];
        }
        if ((table === 'Skills' || table === 'Items') && typeof item.note === 'string') {
            item.note = translateBattleNote(item.note, translation.note);
        }
        if (table === 'Items' && typeof item.note === 'string') {
            const clueTag = /<BlackLetterClue:[^>]*>/i;
            const clue = translation.note?.match(clueTag);
            if (clue) item.note = item.note.replace(clueTag, () => clue[0]);
        }
    }
    return base;
}

function englishPizzaNote(plugin, hasWordSprites) {
    // Leave the project’s gameplay, house selection and window handling in place.
    // Only the composition and lettering of the note differ between releases.
    const compose = "var text = part.replace('{1}', $gameSystem.pizza[0]).replace('{2}', $gameSystem.pizza[1]);";
    const layout = /var nextX = 36;[\s\S]+?nextX = nextX \+ bitmap\.width \+ randint\(-30, -25, text\.charCodeAt\(i\)\) \+ randint\(0, 5, text\.charCodeAt\(i\)\);\s*}/;
    if (!plugin.includes(compose) || !layout.test(plugin)) throw Error('Update the English pizza note for this project version.');
    const draw = hasWordSprites ? [
        "var word = ImageManager.loadPicture('PIZZA-' + token);",
        'if (nextX + word.width > 580) { nextX = 24; nextY += 64; }',
        'this.contents.blt(word, 0, 0, word.width, word.height, nextX, nextY);',
        'nextX += word.width + 20;'
    ] : [
        'var width = this.contents.measureTextWidth(token);',
        'if (nextX + width > 580) { nextX = 24; nextY += 42; }',
        'this.contents.drawText(token, nextX, nextY, width + 2, 42);',
        'nextX += width + this.contents.measureTextWidth(" ");'
    ];
    return plugin.replace(compose, [
        "var description = LanguageManager.getMessageData('XX_BLUE.Yin_Pizza_Delivery');",
        "var text = part + $gameSystem.pizza[0] + description.descriptionLink + $gameSystem.pizza[1];",
        "text = text.replace(description.theNo[0], description.theNo[1]);"
    ].join('\n    ')).replace(layout, [
        'var nextX = 24, nextY = 32;',
        'for (const token of text.split(/\\s+/).filter(Boolean)) {',
        ...draw.map(line => '    ' + line),
        '}'
    ].join('\n    '));
}

function stageEnglishAssets({game, files, source}) {
    const paths = [];
    function output(relative) {
        paths.push(relative);
        const key = 'locale/en/' + relative;
        files.add(key);
        const target = path.join(game, key);
        fs.mkdirSync(path.dirname(target), {recursive: true});
        return target;
    }
    function write(relative, text) {
        const target = output(relative);
        if (!fs.existsSync(target) || fs.readFileSync(target, 'utf8') !== text) fs.writeFileSync(target, text);
    }
    if (source) {
        const pluginList = 'js/plugins.js';
        const activeList = path.join(game, pluginList), editionList = path.join(source, pluginList);
        if (files.has(pluginList) && fs.existsSync(editionList)) {
            const active = fs.readFileSync(activeList, 'utf8');
            const localized = englishSpeakerMacros(active, fs.readFileSync(editionList, 'utf8'));
            if (localized !== active) write(pluginList, localized);
        }
        for (const [directory, allowed] of Object.entries(mediaTypes)) {
            for (const full of walk(path.join(source, directory))) {
                const ext = path.extname(full).toLowerCase();
                if (!allowed.has(ext)) continue;
                const relative = path.relative(source, full).split(path.sep).join('/');
                const base = path.join(game, relative);
                // The previous build may still have a shared file which expires when
                // prepare-game cleans its output. Only this build's index can share it.
                const hasBase = files.has(relative);
                if (ext === '.yaml') {
                    const yaml = require('../js/libs/js-yaml-master');
                    const text = JSON.stringify(yaml.safeLoad(fs.readFileSync(full, 'utf8')) ?? null);
                    if (!hasBase || text !== fs.readFileSync(base, 'utf8')) write(relative, text);
                } else if (!hasBase || !identical(full, base)) {
                    const target = output(relative);
                    if (!identical(full, target)) fs.copyFileSync(full, target);
                }
            }
        }
        for (const table of [...Object.keys(databaseText), 'System']) {
            const relative = 'data/' + table + '.json';
            const en = path.join(source, relative), shared = path.join(game, relative);
            if (!files.has(relative) || !fs.existsSync(en)) continue;
            const base = JSON.parse(fs.readFileSync(shared, 'utf8'));
            const before = JSON.stringify(base);
            const merged = mergeDatabase(table, base, JSON.parse(fs.readFileSync(en, 'utf8')));
            const after = JSON.stringify(merged);
            if (before !== after) write(relative, after);
        }
        const metadata = path.join(source, 'data/Atlas.yaml');
        if (files.has('data/Atlas.yaml') && fs.existsSync(metadata) && files.has('locale/en/img/atlases/MN_PizzaItems.png')) {
            const shared = JSON.parse(fs.readFileSync(path.join(game, 'data/Atlas.yaml'), 'utf8'));
            const english = require('../js/libs/js-yaml-master').safeLoad(fs.readFileSync(metadata, 'utf8'));
            // The pizza sheet contains English word sprites in this release and
            // Chinese character sprites in the base project. Their rectangles differ.
            for (const [name, frame] of Object.entries(shared.source)) {
                if (frame.atlasName === 'MN_PizzaItems') delete shared.source[name];
            }
            for (const [name, frame] of Object.entries(english.source)) {
                if (frame.atlasName === 'MN_PizzaItems') shared.source[name] = frame;
            }
            write('data/Atlas.yaml', JSON.stringify(shared));
        }
    }
    const pizza = 'js/plugins/YIN - Minigame - PizzaDelivery.js';
    if (files.has(pizza)) {
        const code = fs.readFileSync(path.join(game, pizza), 'utf8');
        write(pizza, englishPizzaNote(code, files.has('locale/en/data/Atlas.yaml')));
    }

    // The menu still shows both language names. Keep the original CJK face available
    // when the active English font lacks a glyph (including names in existing saves).
    const font = ['OMORI_GAME2.ttf', 'OMORI_GAME_en.ttf'].find(name =>
        files.has('locale/en/fonts/' + name) || files.has('fonts/' + name));
    if (font) {
        const css = fs.readFileSync(path.join(game, 'fonts/gamefont.css'), 'utf8');
        // All three shipped OMORI English faces have the same Unicode cmap. In
        // particular they draw € and curly quotes, but lack é, — and … .
        const englishGlyphs = 'U+0020-007E, U+00A2-00A3, U+00AC, U+00B1, U+2013, U+2018-2019, U+201C-201D, U+20AC';
        const otherGlyphs = 'U+0000-001F, U+007F-00A1, U+00A4-00AB, U+00AD-00B0, U+00B2-2012, ' +
            'U+2014-2017, U+201A-201B, U+201E-20AB, U+20AD-10FFFF';
        const fallback = css.replace(/@font-face\s*\{[^}]+\}/gi, face => {
            if (!/font-family\s*:\s*['"]?GameFont['"]?\s*;/i.test(face)) return face;
            return face.replace(/unicode-range\s*:[^;}]+;?/ig, '')
                .replace(/\}$/, ' unicode-range: ' + otherGlyphs + '; }');
        });
        write('fonts/gamefont.css', fallback + '\n@font-face { font-family: GameFont; src: url("' + font +
            '"); unicode-range: ' + englishGlyphs + '; }\n');
    }
    stageEnglishBattle({game, source, write});
    return paths;
}

// Read the formats used by the official Windows 1.0.8 release. The release's
// data key and the per-project MV image/audio key are separate. This importer
// runs offline and emits ordinary assets; neither key is included in the APK.
function importEnglishGame(www, destination) {
    const crypto = require('node:crypto');
    const yaml = require('../js/libs/js-yaml-master');
    const project = path.dirname(__dirname);
    const source = path.resolve(www);
    const out = path.resolve(destination);
    const plugins = fs.readFileSync(path.join(source, 'js/plugins.js'), 'utf8');
    if (!/"Default Language"\s*:\s*"en"/.test(plugins)) throw Error('Expected the English Windows release of OMORI.');
    require('./steam-locale-integrity.cjs').verifyEnglishSource(source, relative => {
        if (relative === 'js/plugins.js' || relative === 'data/Atlas.PLUTO') return true;
        const [directory] = relative.split('/');
        const ext = path.extname(relative).toLowerCase();
        if (directory === 'data') return ext === '.kel' &&
            (path.parse(relative).name === 'System' || Object.hasOwn(databaseText, path.parse(relative).name));
        if (relative.startsWith('languages/en/')) return ext === '.hero';
        if (relative.startsWith('js/plugins/')) return ext === '.omori';
        return mediaTypes[directory]?.has(ext) || (directory === 'img' && ext === '.rpgmvp') ||
            (directory === 'audio' && ext === '.rpgmvo');
    });
    const decode = (file) => {
        const bytes = fs.readFileSync(file);
        const cipher = crypto.createDecipheriv('aes-256-ctr', '6bdb2e585882fbd48826ef9cffd4c511', bytes.subarray(0, 16));
        return Buffer.concat([cipher.update(bytes.subarray(16)), cipher.final()]);
    };
    const system = JSON.parse(decode(path.join(source, 'data/System.KEL')));
    if (!/^[\da-f]{32}$/i.test(system.encryptionKey)) throw Error('Missing MV asset key in System data.');
    const mvKey = Buffer.from(system.encryptionKey, 'hex');
    const mvHeader = Buffer.from('5250474d560000000003010000000000', 'hex');
    const snapshot = '.omori-import.json';
    // Never replace unrelated user files. A new output can be prepared alongside
    // an older one, and failed imports cannot replace the current source pack.
    if (fs.existsSync(out) && !fs.existsSync(path.join(out, snapshot))) {
        throw Error('Import destination already exists and is not an imported pack: ' + out);
    }
    const parent = path.dirname(out);
    fs.mkdirSync(parent, {recursive: true});
    const stage = fs.mkdtempSync(path.join(parent, '.omori-import-'));
    const tempParent = fs.realpathSync(parent);
    function discardStaging(dir) {
        if (path.dirname(fs.realpathSync(dir)) !== tempParent || !path.basename(dir).startsWith('.omori-import-')) {
            throw Error('Unexpected staging path: ' + dir);
        }
        fs.rmSync(dir, {recursive: true, force: true});
    }
    const stats = {};
    function put(relative, data, raw) {
        const shared = path.join(project, relative);
        if (raw && identical(raw, shared)) return;
        if (!raw && fs.statSync(shared, {throwIfNoEntry: false})?.size === data.length &&
            data.equals(fs.readFileSync(shared)) && !relative.startsWith('languages/')) return;
        const target = path.join(stage, relative);
        fs.mkdirSync(path.dirname(target), {recursive: true});
        if (raw) fs.copyFileSync(raw, target);
        else fs.writeFileSync(target, data);
        const directory = relative.split('/')[0];
        stats[directory] = (stats[directory] || 0) + 1;
    }
    try {
        for (const table of [...Object.keys(databaseText), 'System']) {
            const data = decode(path.join(source, 'data', table + '.KEL'));
            JSON.parse(data);
            put('data/' + table + '.json', data);
        }
        const atlas = decode(path.join(source, 'data/Atlas.PLUTO'));
        yaml.safeLoad(atlas.toString('utf8'));
        put('data/Atlas.yaml', atlas);
        for (const file of walk(path.join(source, 'languages/en'))) {
            if (path.extname(file).toLowerCase() !== '.hero') continue;
            const data = decode(file);
            yaml.safeLoad(data.toString('utf8'));
            put('languages/en/' + path.parse(file).name + '.yaml', data);
        }
        put('js/plugins.js', null, path.join(source, 'js/plugins.js'));
        for (const file of walk(path.join(source, 'js/plugins'))) {
            if (path.extname(file).toLowerCase() !== '.omori') continue;
            const data = decode(file);
            put('js/plugins/' + path.parse(file).name + '.js', data);
        }
        for (const [directory, allowed] of Object.entries(mediaTypes)) {
            for (const file of walk(path.join(source, directory))) {
                const relative = path.relative(source, file).split(path.sep).join('/');
                const ext = path.extname(file).toLowerCase();
                if (ext === '.rpgmvp' || ext === '.rpgmvo') {
                    const bytes = fs.readFileSync(file);
                    if (!mvHeader.equals(bytes.subarray(0, 16))) throw Error('Unexpected MV header: ' + relative);
                    const data = bytes.subarray(16);
                    for (let i = 0; i < mvKey.length; i++) data[i] ^= mvKey[i];
                    const isImage = ext === '.rpgmvp';
                    // Some album thumbnails are JPEGs under MV's standard picture suffix.
                    const validImage = data.readUInt32BE(0) === 0x89504e47 || data.readUInt16BE(0) === 0xffd8;
                    const audioHeader = data.toString('ascii', 0, 4);
                    const validAudio = audioHeader === 'OggS' || audioHeader === 'RIFF' ||
                        audioHeader.startsWith('ID3') || (data.readUInt16BE(0) & 0xffe0) === 0xffe0;
                    if (isImage ? !validImage : !validAudio) {
                        throw Error('Invalid MV media data: ' + relative);
                    }
                    put(relative.slice(0, -ext.length) + (isImage ? '.png' : '.ogg'), data);
                } else if (allowed.has(ext)) put(relative, null, file);
            }
        }
        fs.writeFileSync(path.join(stage, snapshot), JSON.stringify({language: 'en', files: stats}, null, 2));
        if (fs.existsSync(out)) {
            const backup = fs.mkdtempSync(path.join(parent, '.omori-import-'));
            const previous = path.join(backup, 'previous');
            fs.renameSync(out, previous);
            try { fs.renameSync(stage, out); }
            catch (error) { fs.renameSync(previous, out); throw error; }
            discardStaging(backup);
        } else fs.renameSync(stage, out);
        return stats;
    } finally { if (fs.existsSync(stage)) discardStaging(stage); }
}

if (require.main === module) {
    const [, , source, destination = path.join(__dirname, 'locales-src/en')] = process.argv;
    if (!source) throw Error('Usage: node android/locale-assets.cjs <English Steam www directory> [destination]');
    console.log('Imported English release assets:', importEnglishGame(source, destination));
}

module.exports = {stageEnglishAssets, mergeDatabase};
