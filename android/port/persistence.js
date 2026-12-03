/* Preserve playable saves when auxiliary files are missing or unreadable. */
(function () {
    'use strict';

    function record(value) {
        return value !== null && typeof value === 'object' && !Array.isArray(value);
    }

    function readJson(id) {
        try {
            const text = StorageManager.load(id);
            return text ? JSON.parse(text) : null;
        } catch (error) {
            console.warn('Could not read ' + StorageManager.localFilePath(id), error);
            return null;
        }
    }

    function optionalWrite(write) {
        return function () {
            try {
                return write.apply(this, arguments);
            } catch (error) {
                // A settings change, ending souvenir or skip flag may fail independently of the save slot.
                console.warn('Could not persist optional game data', error);
                return false;
            }
        };
    }

    function installCutscenes(manager) {
        const load = manager.load;
        manager.load = function () {
            try {
                load.call(this);
                if (record(this._cutsceneData)) return;
            } catch (error) {
                console.warn('Could not read cutscene skip flags', error);
            }
            this._cutsceneData = {};
        };
        manager.save = optionalWrite(manager.save);
    }

    function recoverPreview(id, modified) {
        // Deserialize a separate copy. A load-menu refresh must not replace the playing party or map.
        const save = JsonEx.parse(StorageManager.load(id));
        const members = save.party._actors.map(actorId => save.actors._data[actorId]).filter(Boolean);
        const actor = members[0];
        const map = save.map;
        let location = map._overrideDisplayName;
        if (!location) {
            const key = 'data/Map' + String(map.mapId()).padStart(3, '0') + '.json';
            const data = OmoriHost.readText(key);
            location = data ? JSON.parse(data).displayName : '';
        }
        const seconds = Math.floor((save.system._playtime || save.system._framesOnSave * 1000 / 60 || 0) / 1000);
        const playtime = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
            .map(value => String(value).padStart(2, '0')).join(':');
        return {
            globalId: DataManager._globalId, title: $dataSystem.gameTitle, timestamp: modified, playtime,
            characters: members.map(member => [member.characterName(), member.characterIndex()]),
            faces: members.map(member => [member.faceName(), member.faceIndex()]),
            worldIndex: save.variables.value(22), chapter: save.variables.value(23), location,
            actorData: {name: actor.name(), level: actor.level, faceName: actor.faceSaveLoad(), faceIndex: actor.faceSaveLoadIndex()}
        };
    }

    function install() {
        ConfigManager.load = function () {
            const config = readJson(-1);
            this.applyData(record(config) ? config : {});
        };
        ConfigManager.save = optionalWrite(ConfigManager.save);
        const readTitle = DataManager.readFromFile;
        DataManager.readFromFile = function (filename) {
            try {
                return readTitle.call(this, filename);
            } catch (error) {
                console.warn('Could not read title state ' + filename, error);
                return 0;
            }
        };
        DataManager.forceWriteToFile = optionalWrite(DataManager.forceWriteToFile);
        Gamefall.OmoriFixes.Print_Something_Txt = optionalWrite(Gamefall.OmoriFixes.Print_Something_Txt);

        // OMORI creates replacement game objects before decoding the selected slot.
        // On a failed load, returning to the map must resume the original session.
        const loadGame = DataManager.loadGame;
        DataManager.loadGame = function (id) {
            const live = Object.keys(window).filter(name => /^\$game[A-Z]/.test(name))
                .map(name => [name, window[name]]);
            const previousId = this._lastAccessedId;
            let loaded = false;
            try {
                loaded = loadGame.call(this, id);
                return loaded;
            } finally {
                if (!loaded) {
                    for (const [name, value] of live) window[name] = value;
                    this._lastAccessedId = previousId;
                }
            }
        };

        const recovered = new Map();
        DataManager.loadGlobalInfo = function () {
            const info = readJson(0);
            const slots = Array.isArray(info) ? info : [];
            for (let id = 1; id <= this.maxSavefiles(); id++) {
                if (!StorageManager.exists(id)) {
                    delete slots[id];
                    recovered.delete(id);
                    continue;
                }
                if (slots[id] && record(slots[id].actorData) && typeof slots[id].actorData.faceName === 'string') continue;
                const modified = Number(OmoriHost.saveModified(StorageManager.localFilePath(id)));
                let entry = recovered.get(id);
                if (!entry || entry.modified !== modified) {
                    entry = {modified, preview: null};
                    try {
                        entry.preview = recoverPreview(id, modified);
                    } catch (error) {
                        console.warn('Could not recover preview for save ' + id, error);
                    }
                    recovered.set(id, entry);
                }
                if (entry.preview) slots[id] = entry.preview;
                else delete slots[id];
            }
            // The next successful save writes the repaired index. Merely opening Continue changes no files.
            return slots;
        };
    }

    window.OmoriPersistence = {install, installCutscenes};
})();
