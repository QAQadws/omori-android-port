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

    function saveSlot(id) {
        const system = $gameSystem;
        const previousSystem = Object.getOwnPropertyDescriptors(system);
        const previousAccumulator = Playtime_Manager.accumulator;
        try {
            system.onBeforeSave();
            if (DataManager.saveGame(id)) return true;
        } catch (error) {
            console.warn('Could not write save slot ' + id, error);
        }
        // The normal save hook updates the clock baseline and save counters
        // before serialization. A retry must still include all elapsed time.
        for (const key of Object.keys(system)) {
            if (!Object.prototype.hasOwnProperty.call(previousSystem, key)) delete system[key];
        }
        Object.defineProperties(system, previousSystem);
        Playtime_Manager.accumulator = previousAccumulator;
        return false;
    }

    function saveHangmanCheckpoint(scene) {
        // startCrash is polled every frame. After a write failure require an
        // explicit retry, keeping the live party and the original map intact.
        if (scene._checkpointHelp) {
            if (Input.isTriggered('cancel')) {
                SceneManager.pop();
                return false;
            }
            if (!Input.isTriggered('ok')) return false;
        }
        const previous = $gameSwitches.value(45);
        $gameSwitches.setValue(45, true);
        if (saveSlot(44)) {
            if (scene._checkpointHelp) scene._checkpointHelp.hide();
            return true;
        }
        $gameSwitches.setValue(45, previous);
        SoundManager.playBuzzer();
        if (!scene._checkpointHelp) {
            // The letter list consumes A/B in its child update, before the scene checks its prompt.
            scene._blackLetterListWindow.deactivate();
            const help = new Window_Help(2);
            help.setText(OmoriLocale.current() === 'en'
                ? 'Could not save. Check available storage.\nConfirm to retry. Cancel to return.'
                : '未能保存。请检查剩余存储空间。\n按确认重试，或按取消返回。');
            scene._checkpointHelp = help;
            scene.addChild(help);
        }
        return false;
    }

    const imageAssets = new Map();

    function hasImage(folder, name) {
        if (typeof name !== 'string' || !name) return false;
        // Use the same unescaped path as the Android request handler and atlas loader.
        const path = folder + name + '.png';
        if (!imageAssets.has(path)) imageAssets.set(path, OmoriHost.exists(path));
        return imageAssets.get(path) || (window.AtlasManager && AtlasManager.hasAltasData(path));
    }

    function faceExists(name) {
        return hasImage('img/faces/', name);
    }

    function imageIndex(index) {
        return Number.isInteger(index) && index >= 0 && index < 8;
    }

    function validPreview(preview) {
        if (!record(preview) || !Number.isFinite(preview.timestamp)) return false;
        const actor = preview.actorData;
        const label = value => typeof value === 'string' || Number.isFinite(value);
        return record(actor) && typeof actor.name === 'string' && label(actor.level) &&
            (actor.faceName === '' || faceExists(actor.faceName)) && imageIndex(actor.faceIndex) &&
            label(preview.chapter) && label(preview.location) && typeof preview.playtime === 'string';
    }

    function availablePreviewImages(preview) {
        for (const [key, folder] of [['characters', 'img/characters/'], ['faces', 'img/faces/']]) {
            if (key in preview) {
                const images = preview[key];
                preview[key] = Array.isArray(images) ? images.filter(pair =>
                    Array.isArray(pair) && imageIndex(pair[1]) && hasImage(folder, pair[0])) : [];
            }
        }
        return preview;
    }

    function recoverActorPreview(actor) {
        if (!actor) return {name: '', level: 0, faceName: '', faceIndex: 0};
        let faceName = actor.faceSaveLoad();
        let faceIndex = actor.faceSaveLoadIndex();
        if (!faceExists(faceName) || !imageIndex(faceIndex)) {
            faceName = actor.faceName();
            faceIndex = actor.faceIndex();
        }
        if (!faceExists(faceName) || !imageIndex(faceIndex)) {
            // An empty filename uses MV's ready, empty bitmap in both the
            // reservation and drawing paths, keeping the slot selectable.
            faceName = '';
            faceIndex = 0;
        }
        return {name: actor.name(), level: actor.level, faceName, faceIndex};
    }

    function savedPlaytime(system) {
        if (Number.isFinite(system._playtime) && system._playtime >= 0) return system._playtime;
        return Number.isFinite(system._framesOnSave) && system._framesOnSave > 0
            ? Math.floor(system._framesOnSave * 1000 / 60) : 0;
    }

    function recoverPreview(save, timestamp, fingerprint) {
        const members = save.party._actors.map(actorId => save.actors._data[actorId]).filter(Boolean);
        const actor = members[0];
        const map = save.map;
        const mapId = map.mapId();
        // Match the real save screen's Game_Map.displayName() precedence.
        const mapNames = LanguageManager.getMessageData('XX_BLUE.Map_Display_Names') || {};
        let location = mapNames[mapId] || map._overrideDisplayName;
        if (!location) {
            const key = 'data/Map' + String(mapId).padStart(3, '0') + '.json';
            const data = OmoriHost.readText(key);
            location = data ? JSON.parse(data).displayName : '';
        }
        const seconds = Math.floor(savedPlaytime(save.system) / 1000);
        const playtime = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
            .map(value => String(value).padStart(2, '0')).join(':');
        return availablePreviewImages({
            globalId: DataManager._globalId, title: $dataSystem.gameTitle, timestamp, playtime,
            omoriSaveFingerprint: fingerprint || undefined,
            characters: members.map(member => [member.characterName(), member.characterIndex()]),
            faces: members.map(member => [member.faceName(), member.faceIndex()]),
            worldIndex: save.variables.value(22), chapter: save.variables.value(23), location,
            actorData: recoverActorPreview(actor)
        });
    }

    function validateSave(contents) {
        const types = {
            system: Game_System, screen: Game_Screen, timer: Game_Timer, switches: Game_Switches,
            variables: Game_Variables, selfSwitches: Game_SelfSwitches, actors: Game_Actors,
            party: Game_Party, map: Game_Map, player: Game_Player
        };
        for (const key of Object.keys(types)) {
            if (!contents || !(contents[key] instanceof types[key])) throw new Error('Invalid save object: ' + key);
        }
        // Older saves may predate these additions. Keep explicitly damaged values detectable.
        if (!('selfVariables' in contents)) contents.selfVariables = new Game_SelfVariables();
        if (!('eventData' in contents)) contents.eventData = new Game_EventData();
        const followers = contents.player._followers;
        const vehicles = contents.map._vehicles;
        const vehicleTypes = ['boat', 'ship', 'airship'];
        if (!(contents.selfVariables instanceof Game_SelfVariables) || !record(contents.selfVariables._data) ||
            !(contents.eventData instanceof Game_EventData) || !record(contents.eventData._data) ||
            !record(contents.selfSwitches._data) || !Array.isArray(contents.switches._data) ||
            !Array.isArray(contents.variables._data) || !Array.isArray(contents.actors._data) ||
            !Array.isArray(contents.party._actors) || !Array.isArray(contents.map._events) ||
            !Array.isArray(contents.map._commonEvents) || !Array.isArray(vehicles) || vehicles.length !== vehicleTypes.length ||
            vehicleTypes.some((type, i) => !(vehicles[i] instanceof Game_Vehicle) || vehicles[i]._type !== type) ||
            contents.map._events.some(event => event != null && !(event instanceof Game_Event)) ||
            !(contents.map._interpreter instanceof Game_Interpreter) ||
            !(followers instanceof Game_Followers) || !Array.isArray(followers._data) || !followers._data.length ||
            Array.from(followers._data).some(follower => !(follower instanceof Game_Follower))) {
            throw new Error('Invalid game data in save');
        }
        const id = contents.player.isTransferring() ? contents.player.newMapId() : contents.map.mapId();
        if (!Number.isInteger(id) || id < 1 || !OmoriHost.exists('data/Map' + String(id).padStart(3, '0') + '.json')) {
            throw new Error('Invalid map in save: ' + id);
        }
    }

    let checkpoint;
    let ordinaryLoad;

    function isPendingBitmap(bitmap) {
        return !bitmap.isRequestOnly() && !bitmap.isReady();
    }

    function capturePendingBitmaps() {
        return new Set(Object.values(ImageManager._imageCache._items)
            .map(item => item.bitmap).filter(isPendingBitmap));
    }

    function discardMapBitmaps(previous) {
        const items = ImageManager._imageCache._items;
        for (const key of Object.keys(items)) {
            const {bitmap} = items[key];
            if (!isPendingBitmap(bitmap) || previous.has(bitmap)) continue;
            if (bitmap._loader) bitmap._loader.cancel();
            bitmap.removeLoadListeners();
            delete items[key];
        }
    }

    function capturePendingAudio() {
        const cache = AudioManager._cache;
        const items = cache ? Object.values(cache._items) : [];
        return new Set(items.map(item => item.buffer).filter(buffer => !buffer.isReady()));
    }

    function discardMapAudio(previous) {
        const cache = AudioManager._cache;
        if (!cache) return;
        const discarded = new Set();
        for (const [key, {buffer}] of Object.entries(cache._items)) {
            if (buffer.isReady() || previous.has(buffer)) continue;
            cache.releaseItem(key);
            discarded.add(buffer);
        }
        if (!discarded.size) return;
        // Clear a cancelled channel before restoring it, even if the old track has the same name.
        if (discarded.has(AudioManager._bgmBuffer)) AudioManager.stopBgm();
        if (discarded.has(AudioManager._bgsBuffer)) AudioManager.stopBgs();
        if (discarded.has(AudioManager._meBuffer)) AudioManager.stopMe();
        AudioManager._seBuffers = AudioManager._seBuffers.filter(buffer => !discarded.has(buffer));
        AudioManager._staticBuffers = AudioManager._staticBuffers.filter(buffer => !discarded.has(buffer));
        for (const buffer of discarded) {
            buffer.stop();
            buffer._cancelLoad();
        }
    }

    function captureSession() {
        const live = Object.keys(window).filter(name => name === '$eventData' || /^\$game[A-Z]/.test(name))
            .map(name => [name, window[name]]);
        const previousId = DataManager._lastAccessedId;
        return () => {
            for (const [name, value] of live) window[name] = value;
            DataManager._lastAccessedId = previousId;
        };
    }

    function captureMapSession() {
        const restoreGame = captureSession();
        const frameCount = Graphics.frameCount;
        const playtime = Playtime_Manager.accumulator;
        const dataMap = window.$dataMap;
        const tiled = DataManager._tempTiledData;
        const tiledLoaded = DataManager._tiledLoaded;
        const mapLoader = DataManager._mapLoader;
        const stack = SceneManager._stack.slice();
        const previousClass = SceneManager._previousClass;
        const controls = EXA.FC;
        const {followerControl, followerControlId, followerStop, followerCollision} = controls;
        const cutscenes = Object.assign({}, Permanent_Manager.cutsceneData());
        return () => {
            restoreGame();
            Graphics.frameCount = frameCount;
            Playtime_Manager.accumulator = playtime;
            window.$dataMap = dataMap;
            DataManager._tempTiledData = tiled;
            DataManager._tiledLoaded = tiledLoaded;
            DataManager._mapLoader = mapLoader;
            SceneManager._stack = stack;
            SceneManager._previousClass = previousClass;
            Object.assign(controls, {followerControl, followerControlId, followerStop, followerCollision});
            Permanent_Manager._cutsceneData = cutscenes;
        };
    }

    function discardFailedMap(manager, scene, previousImages) {
        // A partly initialized map cannot safely execute its normal terminate hook.
        if (window.OmoriAndroid) OmoriAndroid.cancelMapLoad(scene);
        manager._scene = null;
        manager._sceneStarted = false;
        if (window.OmoriAndroidMedia) OmoriAndroidMedia.discardScene(scene);
        discardMapBitmaps(previousImages);
        scene.detachReservation();
        ImageManager.clearRequest();
    }

    function abandonCheckpoint(manager, error) {
        const failed = checkpoint;
        checkpoint = undefined;
        console.warn('Could not resume the Hangman checkpoint', error);
        discardMapAudio(failed.previousAudio);
        if (failed.target && manager._scene === failed.target) {
            discardFailedMap(manager, failed.target, failed.previousImages);
        }
        failed.restore();
        AudioManager.stopAll();
        manager.goto(Scene_OmoriTitleScreen);
    }

    function restoreFileScene(manager, failed, error) {
        ordinaryLoad = undefined;
        console.warn('Could not finish loading the selected save', error);
        discardMapAudio(failed.previousAudio);
        failed.restore();
        if (manager._scene === failed.source) {
            // The file scene is still intact if its onAfterLoad hook threw.
            manager._nextScene = null;
            failed.source._loadSuccess = false;
            failed.source._canSelect = true;
            failed.source._promptWindow.close();
            failed.source._promptWindow.deactivate();
            failed.source.start();
            failed.source.startFadeIn(failed.source.fadeSpeed(), false);
        } else {
            discardFailedMap(manager, failed.target, failed.previousImages);
            manager.goto(Scene_OmoriFile);
            manager._nextScene.setup(failed.source._canSave, failed.source._canLoad);
        }
        SoundManager.playBuzzer();
    }

    function activeSaveMap(scene) {
        if (!scene || SceneManager._scene !== scene) return;
        if (checkpoint && checkpoint.target === scene) return checkpoint;
        if (ordinaryLoad && ordinaryLoad.target === scene) return ordinaryLoad;
    }

    function pendingEventFile(key) {
        const load = activeSaveMap(SceneManager._scene);
        return load && load.eventFiles && load.eventFiles.get(key);
    }

    function stageEventFile(key, text) {
        const load = activeSaveMap(SceneManager._scene);
        if (!load || !/^save\/(?:TITLEDATA|CUTSCENE\.json|___for_[^/]*___\.txt)$/.test(key)) return false;
        if (!load.eventFiles) load.eventFiles = new Map();
        load.eventFiles.set(key, text);
        return true;
    }

    function trackEventRead(interpreter, map) {
        const load = activeSaveMap(SceneManager._scene);
        if (!load) return;
        if (!map) {
            if (!load.eventReads) load.eventReads = new Map();
            load.eventReads.set(interpreter, interpreter.currentCommand());
        } else if (load.eventReads) load.eventReads.delete(interpreter);
    }

    function hasWaitingEvent(load) {
        if (!load.eventReads || !load.eventReads.size) return false;
        function waiting(interpreter) {
            while (interpreter) {
                if (interpreter._list && load.eventReads.has(interpreter) &&
                    load.eventReads.get(interpreter) === interpreter.currentCommand()) return true;
                interpreter = interpreter._childInterpreter;
            }
            return false;
        }
        // Changing a parallel event page replaces its interpreter, even on the same map.
        // A read requested by that old page must not hold the new scene open.
        const ownerWaiting = event => event && waiting(event._interpreter);
        return waiting($gameMap._interpreter) || $gameMap._events.some(ownerWaiting) ||
            $gameMap._commonEvents.some(ownerWaiting) || waiting($gameTroop._interpreter);
    }

    function failSaveMap(scene, error) {
        const load = activeSaveMap(scene);
        if (!load) return false;
        if (load === checkpoint) abandonCheckpoint(SceneManager, error);
        else restoreFileScene(SceneManager, load, error);
        return true;
    }

    function failSaveMapAudio(buffer) {
        const scene = SceneManager._scene;
        const load = activeSaveMap(scene);
        if (load && !load.previousAudio.has(buffer) && capturePendingAudio().has(buffer)) {
            failSaveMap(scene, new Error('Could not load ' + buffer._url));
        }
    }

    function installOrdinaryLoad() {
        const load = Scene_OmoriFile.prototype.loadGame;
        Scene_OmoriFile.prototype.loadGame = function () {
            const restoreSession = captureMapSession();
            const bgm = AudioManager.saveBgm();
            const bgs = AudioManager.saveBgs();
            const restore = () => {
                restoreSession();
                AudioManager.replayBgm(bgm);
                AudioManager.replayBgs(bgs);
            };

            const pending = {source: this, target: null, restore,
                previousImages: capturePendingBitmaps(), previousAudio: capturePendingAudio()};
            try {
                load.call(this);
                if (this._loadSuccess) {
                    pending.target = SceneManager._nextScene;
                    ordinaryLoad = pending;
                } else restoreSession();
            } catch (error) {
                restoreFileScene(SceneManager, pending, error);
            }
        };
    }

    function checkpointFingerprint() {
        try {
            return OmoriHost.saveFingerprint(StorageManager.localFilePath(44));
        } catch (error) {
            console.warn('Could not identify the Hangman checkpoint', error);
            return null;
        }
    }

    function tagSaveContents(id, contents) {
        if (id === 44) {
            // Two trips through the same event can otherwise produce identical saves.
            const nonce = window.crypto.getRandomValues(new Uint8Array(16));
            contents.omoriCheckpointNonce = Array.from(nonce, byte => byte.toString(16).padStart(2, '0')).join('');
        } else if (id > 0 && id <= DataManager.maxSavefiles()) {
            const fingerprint = checkpointFingerprint();
            if (fingerprint) contents.omoriSupersedesCheckpoint = fingerprint;
            // Use the current save order even if Android just corrected the wall clock.
            const latest = DataManager.loadGlobalInfo().reduce((timestamp, preview) =>
                preview ? Math.max(timestamp, preview.timestamp) : timestamp, 0);
            contents.omoriSaveTimestamp = Math.max(Date.now(), latest + 1);
        }
        return contents;
    }

    function savePreview(id, preview, contents) {
        if (contents.omoriSaveTimestamp) {
            preview.timestamp = contents.omoriSaveTimestamp;
            preview.omoriSaveFingerprint = OmoriHost.saveFingerprint(StorageManager.localFilePath(id)) || undefined;
        }
        return preview;
    }

    function hasNewerOrdinarySave(fingerprint) {
        if (!fingerprint) return false;
        // Only a manual save written while this exact checkpoint was present supersedes it.
        // Legacy saves without this reference have no trustworthy relative order.
        for (let id = 1; id <= DataManager.maxSavefiles(); id++) {
            if (!StorageManager.exists(id)) continue;
            try {
                const json = StorageManager.load(id);
                if (!json || !json.includes(fingerprint)) continue;
                const contents = JsonEx.parse(json);
                if (contents.omoriSupersedesCheckpoint !== fingerprint) continue;
                validateSave(contents);
                return true;
            } catch (error) {
                console.warn('Could not verify the save superseding the checkpoint: ' + id, error);
            }
        }
        return false;
    }

    function resumeHangmanCheckpoint(boot) {
        if (!StorageManager.exists(44)) return;
        const fingerprint = checkpointFingerprint();
        if (!fingerprint || hasNewerOrdinarySave(fingerprint)) return;
        const restore = captureMapSession();
        const frameCount = Graphics.frameCount;
        const previousImages = capturePendingBitmaps();
        const previousAudio = capturePendingAudio();
        if (!DataManager.loadGame(44)) {
            restore();
            return;
        }

        checkpoint = {restore, target: null, fingerprint, previousImages, previousAudio};
        try {
            boot.fadeOutAll();
            if ($gameSystem.versionId() !== $dataSystem.versionId) {
                if (!$gamePlayer.isTransferring()) $gamePlayer.reserveTransfer($gameMap.mapId(), $gamePlayer.x, $gamePlayer.y);
                $gamePlayer.requestMapReload();
            }
            Graphics.frameCount = $gameSystem._framesOnSave || frameCount;
            $gameSystem._playtime = savedPlaytime($gameSystem);
            SceneManager.goto(Scene_Map);
            checkpoint.target = SceneManager._nextScene;
            boot._loadSuccess = true;
        } catch (error) {
            abandonCheckpoint(SceneManager, error);
        }
    }

    function consumeHangmanCheckpoint(fingerprint) {
        // A backup restore or a new visit can replace the slot while this scene is loading.
        if (!StorageManager.exists(44)) return;
        const current = checkpointFingerprint();
        if (!current) throw new Error('Could not identify the pending Hangman checkpoint');
        if (current !== fingerprint) return;
        let removalError;
        try {
            StorageManager.remove(44);
        } catch (error) {
            removalError = error;
        }
        if (!StorageManager.exists(44)) return;

        // Retire the active path atomically even if unlink failed. Boot only
        // looks at the active slot, so cleanup of the retired file can fail safely.
        const activePath = StorageManager.localFilePath(44);
        const retiredPath = activePath + '.consumed';
        if (!OmoriHost.renameSave(activePath, retiredPath)) {
            throw removalError || new Error('Could not consume the Hangman checkpoint');
        }
        try {
            OmoriHost.removeSave(retiredPath);
        } catch (error) {
            console.warn('Could not remove the retired Hangman checkpoint', error);
        }
    }

    function install() {
        ConfigManager.load = function () {
            const config = readJson(-1);
            this.applyData(record(config) ? config : {});
        };
        ConfigManager.save = optionalWrite(ConfigManager.save);
        // The slot and index are committed before MV removes its temporary backup.
        StorageManager.cleanBackup = optionalWrite(StorageManager.cleanBackup);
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
        // Slot 44 is an internal, single-use Hangman checkpoint with no menu
        // preview. Its payload can still resume if the global index was lost.
        const isGameFile = DataManager.isThisGameFile;
        DataManager.isThisGameFile = function (id) {
            return id === 44 ? StorageManager.exists(id) : isGameFile.call(this, id);
        };
        installOrdinaryLoad();
        const onBitmapError = Bitmap.prototype._onError;
        Bitmap.prototype._onError = function () {
            onBitmapError.call(this);
            const scene = SceneManager._scene;
            const load = activeSaveMap(scene);
            // Required images hold Scene_Map.isReady() even after its map data has loaded.
            // MV calls _onError from its retry handler only after the attempts are exhausted.
            if (load && this._loader && !load.previousImages.has(this) && capturePendingBitmaps().has(this)) {
                failSaveMap(scene, new Error('Could not load ' + this.url));
            }
        };
        const catchException = SceneManager.catchException;
        SceneManager.catchException = function (error) {
            if (failSaveMap(this._scene, error)) return;
            if (ordinaryLoad && this._scene === ordinaryLoad.source && this._nextScene === ordinaryLoad.target) {
                restoreFileScene(this, ordinaryLoad, error);
                return;
            }
            return catchException.call(this, error);
        };
        const updateScene = SceneManager.updateScene;
        SceneManager.updateScene = function () {
            updateScene.call(this);
            const load = activeSaveMap(this._scene);
            if (load && this.isCurrentSceneStarted() && this.isFocus()) load.updated = true;
        };
        const changeScene = SceneManager.changeScene;
        SceneManager.changeScene = function () {
            const load = activeSaveMap(this._scene);
            const next = this._nextScene;
            try {
                return changeScene.call(this);
            } finally {
                // A saved event can transfer or enter battle before its first frame is presented.
                // MV changes _scene before create(), including when the destination throws.
                if (load && next && this._scene === next && next !== load.target) {
                    load.target = next;
                    load.updated = false;
                    if (load.eventReads) load.eventReads.clear();
                }
            }
        };
        const render = Graphics.render;
        Graphics.render = function (stage) {
            try {
                render.call(this, stage);
            } catch (error) {
                if (!failSaveMap(stage, error)) throw error;
                return;
            }
            const load = activeSaveMap(stage);
            if (!load || !load.updated || !this._rendered || (SceneManager._nextScene && SceneManager._nextScene !== stage) ||
                !SceneManager.isFocus() || (window.OmoriControls && OmoriControls.isEditing()) || hasWaitingEvent(load)) return;
            // OMORI marks the frame rendered even when Pixi skips a lost WebGL context.
            const gl = this._renderer && this._renderer.gl;
            if (gl && gl.isContextLost()) return;
            if (load === ordinaryLoad) ordinaryLoad = undefined;
            else {
                try {
                    consumeHangmanCheckpoint(load.fingerprint);
                } catch (error) {
                    // The map is playable. A later manual save supersedes the retained copy.
                    console.warn('Could not retire the resumed Hangman checkpoint', error);
                }
                // Clock time spent booting or loading the map is not resumed playtime.
                Playtime_Manager.clear();
                checkpoint = undefined;
            }
            // Story scripts may write souvenirs, title state and cutscene flags during the first update.
            if (load.eventFiles) {
                const fs = require('fs');
                for (const [key, text] of load.eventFiles) {
                    try { fs.writeFileSync(key, text); }
                    catch (error) { console.warn('Could not persist ' + key, error); }
                }
            }
        };

        // OMORI creates replacement game objects before decoding the selected slot.
        // On a failed load, returning to the map must resume the original session.
        const extract = DataManager.extractSaveContents;
        DataManager.extractSaveContents = function (contents) {
            validateSave(contents);
            return extract.call(this, contents);
        };
        const loadGame = DataManager.loadGame;
        DataManager.loadGame = function (id) {
            const restore = captureSession();
            const previousId = this._lastAccessedId;
            let loaded = false;
            try {
                loaded = loadGame.call(this, id);
                return loaded;
            } finally {
                if (!loaded) restore();
                else if (id === 44) this._lastAccessedId = previousId;
            }
        };

        const recovered = new Map();
        DataManager.loadGlobalInfo = function (slotBeingWritten) {
            const info = readJson(0);
            const maxSlots = this.maxSavefiles();
            // Older global indexes can contain slot 44. Keep menu scans inside
            // the ordinary slots; the Hangman resume checks its file directly.
            const slots = Array.isArray(info) ? info.slice(0, maxSlots + 1) : [];
            for (let id = 1; id <= maxSlots; id++) {
                if (id === slotBeingWritten) continue;
                if (!StorageManager.exists(id)) {
                    delete slots[id];
                    recovered.delete(id);
                    continue;
                }
                const path = StorageManager.localFilePath(id);
                const fingerprint = OmoriHost.saveFingerprint(path);
                const preview = slots[id];
                const valid = validPreview(preview);
                if (valid && fingerprint && preview.omoriSaveFingerprint === fingerprint) {
                    availablePreviewImages(preview);
                    continue;
                }
                const modified = Number(OmoriHost.saveModified(path));
                let entry = recovered.get(id);
                if (!entry || entry.fingerprint !== fingerprint || entry.modified !== modified) {
                    entry = {fingerprint, modified, timestamp: 0, preview: null};
                    try {
                        // Read a separate copy, without replacing the playing party or map.
                        const save = JsonEx.parse(StorageManager.load(id));
                        if (save && Number.isFinite(save.omoriSaveTimestamp) && save.omoriSaveTimestamp > 0) {
                            entry.timestamp = save.omoriSaveTimestamp;
                        }
                        entry.preview = recoverPreview(save, entry.timestamp || modified, fingerprint);
                    } catch (error) {
                        console.warn('Could not recover preview for save ' + id, error);
                    }
                    recovered.set(id, entry);
                }
                // An untagged legacy save can keep its original metadata. A tagged save
                // with an unmatched index survived an interrupted write and supplies its own order.
                if (valid && !preview.omoriSaveFingerprint && !entry.timestamp && preview.timestamp >= modified) {
                    availablePreviewImages(preview);
                } else if (entry.preview) slots[id] = entry.preview;
                else delete slots[id];
            }
            // The next successful save writes the repaired index. Merely opening Continue changes no files.
            return slots;
        };
    }

    window.OmoriPersistence = {
        install, installCutscenes, saveSlot, saveHangmanCheckpoint, resumeHangmanCheckpoint, failSaveMap, failSaveMapAudio,
        tagSaveContents, savePreview, trackEventRead, isLoadingSaveScene: scene => !!activeSaveMap(scene),
        pendingEventFile, stageEventFile
    };
})();
