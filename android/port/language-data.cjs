'use strict';

const fs = require('node:fs');
const path = require('node:path');
const yaml = require('../../js/libs/js-yaml-master');

// The Chinese release includes the English dialogue, but its English copy of
// XX_BLUE has Japanese menu labels and predates several fields the plugins read.
const ui = {
    World_Currency_Unit: {clams: 'CLAMS', dollars: '$'},
    item_loaf: {text: 'BREAD'}, item_SPAGHETTI: {text: 'SPAGHETTI'}, item_LIFEJAM: {text: 'LIFE JAM'},
    item_COOKIES: {text: 'COOKIES'}, item_OATMEALCOOKIES: {text: 'OATMEAL COOKIES'},
    item_FORESTBUNNY: {text: 'FOREST BUNNY'}, item_STRAYCAT: {text: 'STRAY CAT'},
    item_RECIPEFORDISASTER: {text: 'RECIPE FOR DISASTER'},
    Chapter_Names: {unknown: '???', moving_day: 'MOVING DAY', one_day_left: 'ONE DAY LEFT...',
        two_days_left: 'TWO DAYS LEFT...', three_days_left: 'THREE DAYS LEFT...', prologue: 'PROLOGUE'},
    Map_Display_Names: {106: 'ORANGE OASIS'},
    Pluto_Ride_Names: {otherworld: 'OTHERWORLD', orange_oasis: 'ORANGE OASIS', vast_forest: 'VAST FOREST',
        pyrefly: 'PYREFLY FOREST', deep_well: 'DEEP WELL', snowglobe_mountain: 'SNOWGLOBE MOUNTAIN'},
    Map_Character_Tag: {leader: 'LEADER', tag_who: 'TAG WHO?'},
    Omori_Battle_System: {hold: 'HELD: x%1', cost: 'COST:'},
    Omori_Blackletter_Menu: {hangman: 'HANGMAN', collect_desc: 'Collect the KEYS to fill in the blanks.',
        incorrect_desc: 'Incorrect KEYS will be discarded to the right.'},
    Blackletter_Map_Regions: {30: 'PYREFLY FOREST', 31: 'PINWHEEL FOREST', 32: 'SPROUT MOLE TOWN',
        33: 'VAST FOREST', 34: 'DEEP WELL', 35: 'ORANGE OASIS', 36: 'OTHERWORLD'},
    Omori_Item_Shop: {total_price: 'TOTAL PRICE:', amount: 'QUANTITY:'},
    Omori_Mainmenu_Sceneskill: {do_what: 'DO WHAT?', use_on_who: 'USE ON WHO?', use_on_all: 'USE ON EVERYONE?',
        use: 'USE', swap: 'SWAP'},
    Omori_Mainmenu: {select_who: 'SELECT WHO?'},
    Omori_Mainmenu_Sceneoptions: {commands: ['GENERAL', 'AUDIO', 'CONTROLS', 'SYSTEM']},
    Omori_Name_Input: {nameask: 'What is his name?', defaultname: 'SUNNY'},
    Omori_Save_Load: {file: 'FILE %1:', level: 'LEVEL:', playtime: 'TOTAL PLAYTIME:', location: 'LOCATION:',
        overwrite_file: 'Overwrite this file?', load_file: 'Load this file?', save_command: 'SAVE', load_command: 'LOAD'},
    Yin_Blackjack: {bets: ['$5', '$25', '$100', 'QUIT'], jack_commands: ['STAND', 'HIT'],
        dealer_streak: 'Dealer %1', player_streak: 'Player %1', streak_string: ' - Streak: %1',
        score: 'Score: Dealer - %1   You - %2', bet: 'Bet: $%1 x%2   Total Cash - $%3',
        maincommands: ['NEW GAME', 'CONTINUE', 'QUIT']},
    Yin_Omori_Fixes: {continue: 'Do you want to continue?', retry: 'Do you want to retry?'},
    Omori_Title_Screen: {commands: ['NEW GAME', 'CONTINUE', 'OPTIONS']}
};

function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// Arrays are complete choices, positions or hints; combining their indices
// across editions can add answers which do not exist in the current event.
function overlay(base, preferred, unusableText) {
    if (preferred === undefined) return base;
    if (preferred === null) return base ?? null;
    if (unusableText && typeof preferred === 'string' && unusableText.test(preferred)) return base;
    if (Array.isArray(preferred) && unusableText && preferred.some(value =>
        typeof value === 'string' && unusableText.test(value))) return base;
    if (!isRecord(preferred)) return preferred;
    const result = isRecord(base) ? {...base} : {};
    for (const [key, value] of Object.entries(preferred)) result[key] = overlay(result[key], value, unusableText);
    return result;
}

function readYaml(file) {
    return yaml.safeLoad(fs.readFileSync(file, 'utf8'));
}

function stageEnglishText(project, writeEnglish, englishLanguageDir) {
    const root = path.join(project, 'languages');
    const folders = [path.join(root, 'sc'), path.join(root, 'en')];
    if (englishLanguageDir) folders.push(englishLanguageDir);
    const entries = folders.map(folder => new Set(fs.readdirSync(folder).filter(name => name.endsWith('.yaml'))));
    const quests = readYaml(path.join(project, 'data', 'Quests.yaml')).quests;
    const questNames = Object.fromEntries(Object.entries(quests).filter(([, quest]) => quest.name?.en)
        .map(([key, quest]) => [key, quest.name.en]));
    for (const name of new Set(entries.flatMap(files => [...files]))) {
        let data = entries[0].has(name) ? readYaml(path.join(folders[0], name)) : undefined;
        if (name === 'XX_BLUE.yaml') data = overlay(data, {...ui, Quest_Names: questNames});
        for (let i = 1; i < folders.length; i++) {
            if (!entries[i].has(name)) continue;
            // Only this legacy interface file contains Japanese placeholders, including
            // labels composed entirely of Han characters. Real English entries win.
            const placeholder = name === 'XX_BLUE.yaml' ? /[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}]/u : null;
            const edition = readYaml(path.join(folders[i], name));
            // Both entries describe the bread children. The English book uses
            // the group illustration (881), the Chinese book uses Slice (113).
            if (name === 'Bestiary.yaml' && data?.Information?.[113] &&
                edition?.Information?.[881] && !edition.Information[113]) {
                delete data.Information[113];
            }
            data = overlay(data, edition, placeholder);
        }
        writeEnglish(name, data ?? null);
    }
}

// Both releases use the same quick macro names in their dialogue (e.g. \\mar).
// Keep the running project's plugin list and bindings; localize only each
// registered macro's expansion, which supplies the visible speaker name.
function englishSpeakerMacros(active, edition) {
    function pluginList(source) {
        const match = source.match(/\bvar\s+\$plugins\s*=\s*(\[[\s\S]*\])\s*;\s*$/);
        if (!match) throw Error('Expected an RPG Maker MV plugin list');
        return JSON.parse(match[1]);
    }
    const plugins = pluginList(active);
    const english = new Map(pluginList(edition).map(plugin => [plugin.name, plugin.parameters]));
    const staticSpeaker = /^\s*\\n<[^<>\\\r\n]+>\s*$/;
    let changed = false;
    for (const plugin of plugins) {
        const translated = english.get(plugin.name);
        if (!translated || !/^YEP_X_MessageMacros[1-4]$/.test(plugin.name)) continue;
        for (const key of Object.keys(plugin.parameters)) {
            if (!/^Macro \d+ Text$/.test(key)) continue;
            const alias = key.replace(' Text', ' Name');
            if (!plugin.parameters[alias] || plugin.parameters[alias] !== translated[alias] ||
                !staticSpeaker.test(plugin.parameters[key]) || !staticSpeaker.test(translated[key]) ||
                plugin.parameters[key] === translated[key]) continue;
            plugin.parameters[key] = translated[key];
            changed = true;
        }
    }
    return changed ? 'var $plugins =\n' + JSON.stringify(plugins).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029') + ';\n' : active;
}

function adaptGameLanguage(relativePath, source) {
    const convertActor = "let newName = this.convertNameToLanguage('actor', name);";
    const english = 'LanguageManager._language === "en"';
    const select = (en, sc) => '(' + english + ' ? ' + en + ' : ' + sc + ')';
    // Latin word wrapping consumes the breaking space. Chinese wrapping must
    // keep the next glyph. Both occur in English mode when a string falls back.
    const char = 'textState && textState.text && textState.text[textState.index]';
    const changes = {
        'data/Map328.json': [
            // The other exits on the same moving train use the correct command and message.
            ['"ShowMessage_dw_flavor_text.message_669"', '"ShowMessage dw_flavor_text.message_669"']
        ],
        'js/rpg_objects.js': [
            // Return false at the interpreter command boundary: pluginCommand's
            // return value is discarded by MV. Keep a parallel event on its line
            // while another interpreter owns the shared message window.
            ['Game_Interpreter.prototype.command356 = function() {', [
                'Game_Interpreter.prototype.command356 = function() {',
                '    if (/^(?:ShowMessage|ShowChoices)(?: |$)/.test(this._params[0]) && $gameMessage.isBusy()) return false;'
            ].join('\n')]
        ],
        'js/plugins/Text_Language_Processor.js': [
            // Paired messages pass the command argument as a string. The choice
            // window requires a numeric -1 to disable cancel.
            ['var cancelType = cancel;', 'var cancelType = cancel === undefined ? -1 : Number(cancel);']
        ],
        'js/plugins/Omori Name Input.js': [
            ['entry.toLowerCase() === LanguageManager.getMessageData("XX_BLUE.OMOCAT").text)',
                'entry.toLowerCase() === LanguageManager.getMessageData("XX_BLUE.OMOCAT").text.toLowerCase())']
        ],
        'js/plugins/Omori BlackLetterMap.js': [
            ['? data.name : "???"', '? (' + select('LanguageManager.getMessageData("XX_BLUE.Blackletter_Map_Regions")[data.nameSwitchId] || data.name', 'data.name') + ') : "???"']
        ],
        'js/plugins/Text_LanguageProcessor_MissingYAMLCrashPrevent.js': [
            ['if (!this._data[language].text[file][name])', [
                'const tables = (this._data[language] || {}).text || {};',
                'if (!tables[file]) {',
                '    const legacy = OmoriLanguageGame.legacyMessage(tables, file, name);',
                '    if (legacy) return legacy;',
                '}',
                'if (!tables[file] || !tables[file][name])'
            ].join('\n            ')],
            ['return data = {', 'return {']
        ],
        'js/plugins/Omori Title Screen.js': [
            ['Math.ceil(Graphics.boxWidth / 4)', 'Math.ceil(Graphics.boxWidth / ' + select(2.8, 4) + ')'],
            ['(156 * textList.length)) / 1.4', '(156 * textList.length)) / ' + select(1.8, 1.4)]
        ],
        'js/plugins/Omori Save & Load.js': [
            ['this.addCommand("保存"', 'this.addCommand(LanguageManager.getMessageData("XX_BLUE.Omori_Save_Load").save_command'],
            ['this.addCommand("加载"', 'this.addCommand(LanguageManager.getMessageData("XX_BLUE.Omori_Save_Load").load_command'],
            ['this.addCommand("是"', 'this.addCommand(LanguageManager.getMessageData("XX_SYSTEM.message_10").text'],
            ['this.addCommand("否"', 'this.addCommand(LanguageManager.getMessageData("XX_SYSTEM.message_11").text'],
            ['this.contents.fontSize = LanguageManager.getMessageData("XX_BLUE.Window_OmoriFileInformation").refresh_contents_fontsize;',
                'const fileLayout = LanguageManager.getMessageData("XX_BLUE.Window_OmoriFileInformation");\n  this.contents.fontSize = fileLayout.refresh_contents_fontsize;'],
            ['.file.format(id), 10 + 30, 4,', '.file.format(id), ...' + select('fileLayout.file_position', '[40, 4]') + ','],
            ['.level, 290 +25, 30,', '.level, ...' + select('fileLayout.level_position', '[315, 30]') + ','],
            ['(actor.level, 290 + 55, 30,', '(actor.level, ...' + select('fileLayout.level_position', '[345, 30]') + ','],
            ['(info.playtime, 295 + 34, 55,', '(info.playtime, ...' + select('fileLayout.playtime_position', '[329, 55]') + ',']
        ],
        'js/plugins/Omori BASE.js': [
            ['if(this.name() === "SPACE EX-HUSBAND") {', 'if (baseId === 402) {'],
            ['_TDS_.OmoriBASE.Window_Message_calcTextHeight.call(this, textState, all) + 4',
                '_TDS_.OmoriBASE.Window_Message_calcTextHeight.call(this, textState, all) + ' + select(-7, 4)],
            ['Window_Base.prototype.wordwrapWidth.call(this) - 20', 'Window_Base.prototype.wordwrapWidth.call(this) - ' + select(10, 20)],
            ['Window_ChoiceList.prototype.lineHeight = function() { return 22;', 'Window_ChoiceList.prototype.lineHeight = function() { return ' + select(30, 22) + ';'],
            ['Window_ChoiceList.prototype.customCursorRectTextYOffset = function() { return -2;', 'Window_ChoiceList.prototype.customCursorRectTextYOffset = function() { return ' + select(-5, -2) + ';']
        ],
        'js/plugins/GTP_OmoriFixes.js': [
            ['"오렌지 오아시스","橙子绿"', '"오렌지 오아시스","橙子绿洲"'],
            ["let myLanguageIndex = ['en', 'jp', 'kr', 'sc'].indexOf(LanguageManager.defaultLanguage());",
                "if (type === 'location' && name === '橙子绿') name = '橙子绿洲';\n\t\tlet myLanguageIndex = ['en', 'jp', 'kr', 'sc'].indexOf(LanguageManager.defaultLanguage());"],
            [`(spaceRequired ? ' ' : '') + "没有足够的活力了！"`,
                select('" does not have enough JUICE!"', `(spaceRequired ? ' ' : '') + "没有足够的活力了！"`)],
            ['stateMsg = " 眼前一黑！";', 'stateMsg = ' + select('" blacked out!"', '" 眼前一黑！"') + ';'],
            ['target.name() + targetSp + "无法变得更害怕了！\\r\\n"',
                'tname + ' + select('" cannot be more AFRAID!\\r\\n"', '"无法变得更害怕了！\\r\\n"')],
            ['`${tname}无法变得${em}`', select("`${tname} can't get ${em}`", '`${tname}无法变得${em}`')],
            ['`${tname + (tname[tname.length - 1] <= \'z\' ? " " : "")}的${stat}无法变得`',
                select("`${tname}'s ${stat} can't go`", '`${tname + (tname[tname.length - 1] <= \'z\' ? " " : "")}的${stat}无法变得`')],
            ['let second = `${hl}`;', 'let second = ' + select('`any ${hl}`', 'hl') + ';'],
            ['`${noStateChangeText}${second}`', select('`${noStateChangeText} ${second}`', '`${noStateChangeText}${second}`')],
            ['Window_Base.prototype.isEasternLocale = function() {', 'Window_Base.prototype.isEasternLocale = function(text = this._item && this._item.description) {'],
            ['return !!$._enable_2byte_linebreak', 'return LanguageManager._language === "sc" || /[\\u2e80-\\u9fff\\uf900-\\ufaff\\uff00-\\uffef]/u.test(text || "")'],
            ['if(!this.isEasternLocale()) {return _old_window_base_checkWordWrap', 'if(!this.isEasternLocale(' + char + ')) {return _old_window_base_checkWordWrap'],
            ['if (!this._letterEffectsActive) textState.index -= 1;', 'if (!this._letterEffectsActive && this.isEasternLocale(' + char + ')) textState.index -= 1;'],
            ['let result = _old_loadGameWithoutRescue.call(this, savefileId);',
                'let result = _old_loadGameWithoutRescue.call(this, savefileId);\n\t\tif (!result) return result;'],
            // Game_Actors.actor creates missing objects. Translate only the actors actually in this save.
            ['let actor = $gameActors.actor(actorID);', 'let actor = $gameActors._data[actorID];'],
            [convertActor, 'if (actorID === 8) continue; // The player chose this name.\n\t\t\t' + convertActor]
        ]
    };
    for (const [original, replacement] of changes[relativePath] || []) {
        if (!source.includes(original)) throw Error('Missing OMORI locale hook in ' + relativePath + ': ' + original);
        source = source.replace(original, replacement);
    }
    return source;
}

module.exports = {stageEnglishText, englishSpeakerMacros, adaptGameLanguage};
