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
            const slot = this.loadGlobalInfo()?.[id];
            if (!slot) return null;
            // English-edition events can save a chapter key. Older slots
            // instead contain the localized chapter name itself.
            const chapters = LanguageManager.getMessageData('XX_BLUE.Chapter_Names');
            const info = {...slot, chapter: chapters[slot.chapter] ?? this.convertNameToLanguage('chapter', slot.chapter),
                location: this.convertNameToLanguage('location', slot.location)};
            const actor = slot.actorData;
            if (actor?.faceName && actor.faceName !== '01_FA_OMORI_BATTLE') {
                info.actorData = {...actor, name: this.convertNameToLanguage('actor', actor.name)};
            }
            return info;
        };
    }

    window.OmoriLanguageGame = {install, start};
})();
