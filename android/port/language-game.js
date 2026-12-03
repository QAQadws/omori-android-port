/* Select the edition before OMORI initializes its language and layout plugins. */
(function () {
    'use strict';

    function install(plugins, language) {
        const processor = plugins.find(plugin => plugin.name === 'Text_Language_Processor');
        processor.parameters['Default Language'] = language;
        document.documentElement.lang = language === 'en' ? 'en' : 'zh-CN';
    }

    function start() {
        if (LanguageManager._language === 'en') {
            // The shipping save converter already has the game's English place
            // names. The English text in the Chinese edition lacks this table.
            const locations = LanguageManager.getMessageData('XX_BLUE.Map_Display_Names');
            for (const key of Object.keys(locations)) {
                locations[key] = DataManager.convertNameToLanguage('location', locations[key]);
            }
            const setupActor = Game_Actor.prototype.setup;
            Game_Actor.prototype.setup = function (actorId) {
                setupActor.call(this, actorId);
                if (actorId !== 8) this.setName(DataManager.convertNameToLanguage('actor', this.name()));
            };
        }
        // The original slot preview replaces names containing non-Latin
        // characters with SUNNY in English. Actor 8 is the nameable player;
        // its saved portrait identifies it in existing saves as well.
        DataManager.loadSavefileInfo = function (id) {
            const slots = this.loadGlobalInfo();
            const slot = slots && slots[id];
            if (!slot) return null;
            // English-edition events can save a chapter key. Older slots
            // instead contain the localized chapter name itself.
            const chapters = LanguageManager.getMessageData('XX_BLUE.Chapter_Names');
            const chapter = chapters[slot.chapter];
            const info = Object.assign({}, slot, {
                chapter: chapter != null ? chapter : this.convertNameToLanguage('chapter', slot.chapter),
                location: this.convertNameToLanguage('location', slot.location)
            });
            const actor = slot.actorData;
            if (actor && actor.faceName && actor.faceName !== '01_FA_OMORI_BATTLE') {
                info.actorData = Object.assign({}, actor, {name: this.convertNameToLanguage('actor', actor.name)});
            }
            return info;
        };
    }

    // Older events still use filenames from before the dialogue tables were
    // reorganized. Reuse each edition's text and face metadata.
    function legacyMessage(tables, file, name) {
        if (file === 'GENERAL') return tables.XX_GENERAL && tables.XX_GENERAL[name];
        if (file === 'dreamworld_npc_dialogue_forgottenpierghostparty') {
            const pier = tables.dreamworld_npc_dialogue_forgottenpier;
            return pier && pier[name];
        }
        if (file === '[XX]WISE_ROCK' && /^message_\d+$/.test(name)) {
            // Common event 60 and the shipped Wise Rock event in map 346
            // group the lines by greeting, advice quality, prompt and price.
            const lines = [11, 13, 14, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 12, 35];
            const pinwheel = tables.dreamworld_npc_dialogue_pinwheel;
            return pinwheel && pinwheel['message_' + lines[Number(name.slice(8))]];
        }
    }

    window.OmoriLanguageGame = {install, start, legacyMessage};
})();
