/* Android adaptations for the bundled RPG Maker MV engine and OMORI plugins. */
(function () {
    'use strict';

    const host = window.OmoriHost;
    const language = host.gameLanguage();
    const reloadKey = 'omori.languageReload';
    let switching = false;
    let windowActive = true;
    let rendererReady = true;
    let nextNameRequest = Date.now();
    let nameInput = null;
    let foregroundSince = null;
    let foregroundTime = 0;

    function isEditingLayout() {
        return Boolean(window.OmoriControls && OmoriControls.isEditing());
    }

    function playtimeNow() {
        const now = performance.now();
        const media = window.OmoriAndroidMedia;
        const recovering = media && media.isRecovering && media.isRecovering();
        if (windowActive && rendererReady && !nameInput && !document.hidden &&
                !SceneManager._stopped && !isEditingLayout() && !recovering) {
            if (foregroundSince === null) foregroundSince = now;
            return foregroundTime + now - foregroundSince;
        }
        if (foregroundSince !== null) {
            foregroundTime += now - foregroundSince;
            foregroundSince = null;
        }
        return foregroundTime;
    }

    function syncGameActivity() {
        playtimeNow();
        if (window.OmoriAndroidMedia) OmoriAndroidMedia.setWindowActive(windowActive && rendererReady && !nameInput);
    }

    function editPlayerName(nameWindow) {
        if (nameInput) return false;
        const id = ++nextNameRequest;
        if (!host.requestNameInput(id, nameWindow.name(), nameWindow._maxCharacters)) return false;
        nameInput = {id, nameWindow, scene: SceneManager._scene};
        syncGameActivity();
        return true;
    }

    function finishPlayerName(id, value) {
        if (!nameInput || nameInput.id !== id) return;
        const {scene, nameWindow} = nameInput;
        nameInput = null;
        if (scene === SceneManager._scene && typeof value === 'string') nameWindow.clearName(value);
        OmoriGamepad.resetWindowInput();
        syncGameActivity();
    }

    function setWindowActive(active) {
        if (active !== windowActive && window.OmoriGamepad && OmoriGamepad.resetWindowInput) OmoriGamepad.resetWindowInput();
        windowActive = active;
        syncGameActivity();
    }

    function installRendererActivity() {
        const initGraphics = SceneManager.initGraphics;
        SceneManager.initGraphics = function () {
            initGraphics.call(this);
            const renderer = Graphics._renderer;
            if (!renderer || !renderer.gl) return;
            // The Android window can stay focused while the graphics driver restores its context.
            const setReady = ready => {
                rendererReady = ready;
                OmoriGamepad.suppressHeldKeys();
                if (window.Input) Input.clear();
                if (window.TouchInput) TouchInput.clear();
                if (window.KeyboardInput) KeyboardInput.clear();
                syncGameActivity();
            };
            renderer.view.addEventListener('webglcontextlost', () => setReady(false));
            renderer.view.addEventListener('webglcontextrestored', () => setReady(true));
        };
    }

    window.OmoriLocale = {
        current: () => language,
        switchTo(next) {
            if (next !== 'sc' && next !== 'en') return false;
            if (next === language || switching) return true;
            try {
                // The title options normally persist volume and bindings on leaving the menu.
                if (ConfigManager.save() === false) return false;
                if (!host.saveGameLanguage(next)) return false;
            } catch (error) {
                console.error('Cannot save language settings', error);
                return false;
            }
            switching = true;
            try { sessionStorage.setItem(reloadKey, next); } catch (error) {}
            window.location.reload();
            return true;
        }
    };

    function normalize(value) {
        const parts = [];
        for (const part of String(value).replace(/\\/g, '/').split('/')) {
            if (!part || part === '.') continue;
            if (part === '..') {
                if (!parts.length) throw new Error('Path escapes game directory: ' + value);
                parts.pop();
            } else {
                parts.push(part);
            }
        }
        return parts.join('/');
    }

    const path = {
        join(...parts) {
            const combined = parts.join('/');
            const relative = normalize(combined);
            return '/' + relative + (relative && combined.endsWith('/') ? '/' : '');
        },
        dirname(value) {
            const clean = '/' + normalize(value);
            return clean.slice(0, clean.lastIndexOf('/')) || '/';
        },
        basename(value, suffix) {
            const last = normalize(value).split('/').pop();
            return suffix && last.endsWith(suffix) ? last.slice(0, -suffix.length) : last;
        },
        extname(value) {
            const name = this.basename(value);
            const dot = name.lastIndexOf('.');
            return dot > 0 ? name.slice(dot) : '';
        }
    };

    function readText(file) {
        const key = normalize(file);
        const pending = window.OmoriPersistence && OmoriPersistence.pendingEventFile(key);
        const text = typeof pending === 'string' ? pending : host.readText(key);
        if (text == null) throw new Error('Cannot read game file: ' + file);
        return text;
    }

    async function readAsset(key, signal) {
        const options = signal ? {signal} : undefined;
        const response = await fetch('/' + key.split('/').map(encodeURIComponent).join('/'), options);
        if (!response.ok) throw new Error('Cannot load ' + key + ' (' + response.status + ')');
        return response.text();
    }

    // Copier, Morpher and Spawner can request the same map while plugins load.
    // Restored Game_Event instances dereference these templates during scene setup.
    const pendingTemplates = new Map();
    function loadEventTemplate(mapId) {
        const id = Math.max(1, Math.min(999, mapId));
        if (Yanfly.PreloadedMaps[id] || pendingTemplates.has(id)) return;
        const key = 'data/Map' + String(id).padStart(3, '0') + '.json';
        Yanfly.PreloadedMaps[id] = null;
        pendingTemplates.set(id, new Promise(resolve => {
            const retry = ResourceHandler.createLoader(key, read);
            async function read() {
                try {
                    const map = JSON.parse(await readAsset(key));
                    if (!Array.isArray(map.events)) throw new Error('Invalid event template: ' + key);
                    Yanfly.PreloadedMaps[id] = map;
                    pendingTemplates.delete(id);
                    resolve();
                } catch (error) {
                    console.error(error);
                    retry();
                }
            }
            read();
        }));
    }

    const callEventMaps = new Map();
    const emptyCallEventMap = {events: []};
    let callEventOwner = new WeakMap();
    const publishedMapIds = new WeakMap();
    let mapRequest;

    function retireCallEvent(mapId, entry) {
        callEventMaps.delete(mapId);
        if (entry.map) return;
        entry.retry.cancel();
        if (entry.controller) entry.controller.abort();
    }

    function cancelMapLoad(scene) {
        for (const [id, entry] of callEventMaps) {
            if (!entry.map && entry.scene === scene) retireCallEvent(id, entry);
        }
        if (!mapRequest || mapRequest.scene !== scene) return;
        const {retry, controller} = mapRequest;
        mapRequest = undefined;
        if (controller) controller.abort();
        retry.cancel();
        Graphics.endLoading();
    }

    function readCallEventMap(mapId) {
        // The currently published map already contains its own event pages.
        if (window.$dataMap && publishedMapIds.get($dataMap) === mapId) return $dataMap;
        let entry = callEventMaps.get(mapId);
        if (!entry) {
            const key = 'data/Map' + String(mapId).padStart(3, '0') + '.json';
            if (mapId <= 0 || !host.exists(key)) return emptyCallEventMap;
            entry = {map: null, failed: false, scene: SceneManager._scene};
            const retry = ResourceHandler.createLoader(key, read, () => {
                // The interpreter polls the read from its own update. Unwind that update
                // before restoring its old globals, just as for a synchronous event error.
                if (window.OmoriPersistence && OmoriPersistence.isLoadingSaveScene(SceneManager._scene)) {
                    retireCallEvent(mapId, entry);
                    throw entry.error;
                }
            });
            entry.retry = retry;
            callEventMaps.set(mapId, entry);
            read();

            async function read() {
                if (callEventMaps.get(mapId) !== entry) return;
                const controller = typeof AbortController === 'function' ? new AbortController() : null;
                entry.controller = controller;
                try {
                    const text = await readAsset(key, controller && controller.signal);
                    if (callEventMaps.get(mapId) !== entry) return;
                    const map = JSON.parse(text);
                    if (!map || !Array.isArray(map.events)) throw new Error('Invalid event map: ' + key);
                    entry.map = {events: map.events};
                    entry.scene = null;
                } catch (error) {
                    if (callEventMaps.get(mapId) !== entry) return;
                    console.error(error);
                    entry.error = error;
                    entry.failed = true;
                } finally {
                    entry.controller = null;
                }
            }
        }
        // Let the waiting command schedule a retry. A read that failed after
        // leaving the scene must not pause the destination with its error.
        if (!entry.map) entry.scene = SceneManager._scene;
        if (entry.failed) {
            entry.failed = false;
            entry.retry();
        }
        return entry.map;
    }

    function callEventMap(mapId, interpreter) {
        const map = readCallEventMap(mapId);
        if (interpreter && window.OmoriPersistence) OmoriPersistence.trackEventRead(interpreter, map);
        return map;
    }

    const fs = {
        existsSync(file) {
            const key = normalize(file);
            return (window.OmoriPersistence && typeof OmoriPersistence.pendingEventFile(key) === 'string') || host.exists(key);
        },
        readdirSync(directory) {
            const names = host.list(normalize(directory));
            if (names == null) throw new Error('Cannot list game directory: ' + directory);
            return JSON.parse(names);
        },
        statSync(file) {
            const key = normalize(file);
            if (!host.exists(key)) throw new Error('Missing game path: ' + key);
            return { isDirectory() { return host.list(key) != null; } };
        },
        readFileSync: readText,
        readFile(file, options, callback) {
            if (typeof options === 'function') callback = options;
            const key = normalize(file);
            // Database/map loads should not block the game loop on the Java bridge.
            const result = key.startsWith('save/')
                ? Promise.resolve().then(() => readText(key))
                : readAsset(key);
            // MV listens for window errors. A desktop callback that throws inside
            // a Promise would otherwise leave the scene waiting indefinitely.
            result.then(text => callback(null, text), error => callback(error))
                .catch(error => SceneManager.catchException(error));
        },
        mkdirSync(directory) {
            if (!host.makeSaveDir(normalize(directory))) throw new Error('Cannot create save directory: ' + directory);
        },
        writeFileSync(file, text) {
            const key = normalize(file);
            const data = String(text);
            if (window.OmoriPersistence && OmoriPersistence.stageEventFile(key, data)) return;
            if (!host.writeSave(key, data)) throw new Error('Cannot write save file: ' + file);
        },
        writeFile(file, text, callback) {
            Promise.resolve().then(() => fs.writeFileSync(file, text)).then(() => callback(null), callback);
        },
        unlinkSync(file) {
            if (!host.removeSave(normalize(file))) throw new Error('Cannot remove save file: ' + file);
        }
    };

    function installSaveHandling() {
        DataManager.saveGame = function (id) {
            const file = normalize(StorageManager.localFilePath(id));
            const backup = file + '.bak';
            const existing = fs.existsSync(file);
            const previousId = this._lastAccessedId;
            if (existing) {
                try {
                    if (!host.backupSave(file)) throw new Error('Cannot back up save file: ' + file);
                } catch (error) {
                    console.error(error);
                    return false;
                }
            }
            try {
                return this.saveGameWithoutRescue(id);
            } catch (error) {
                console.error(error);
                this._lastAccessedId = previousId;
                // Each native write is atomic. A metadata failure after writing
                // the slot needs a rollback that also works when storage is full.
                if (existing) {
                    if (!host.renameSave(backup, file)) console.error('Could not restore ' + backup);
                } else if (fs.existsSync(file) && !host.removeSave(file)) {
                    console.error('Could not roll back ' + file);
                }
                return false;
            }
        };
    }

    function installMapLoading() {
        const isDatabaseLoaded = DataManager.isDatabaseLoaded;
        DataManager.isDatabaseLoaded = function () {
            // Boot may restore slot 44 before Scene_Map even starts loading.
            return isDatabaseLoaded.call(this) && pendingTemplates.size === 0;
        };
        async function loadTiled(mapId, signal) {
            const key = 'maps/map' + mapId + '.json';
            // Event-only maps in the project use MV's original tile data.
            if (!host.exists(key)) return null;
            const tiled = JSON.parse(await readAsset(key, signal));
            await Promise.all(tiled.tilesets.map(async tileset => {
                if (tileset.source) {
                    const source = 'maps/' + tileset.source.split(/[\\/]/).pop();
                    Object.assign(tileset, JSON.parse(await readAsset(source, signal)));
                }
            }));
            return tiled;
        }
        DataManager.loadMapData = function (mapId) {
            if (mapRequest) cancelMapLoad(mapRequest.scene);
            const scene = SceneManager._scene;
            const owner = window.$gameMap || this;
            if (callEventOwner.get(owner) !== mapId) {
                // Continue can restore an entirely different set of interpreters on the same map.
                // A menu round trip keeps the original Game_Map and its cached event pages.
                for (const [id, entry] of callEventMaps) retireCallEvent(id, entry);
                callEventOwner = new WeakMap([[owner, mapId]]);
            }
            this.unloadTiledMapData();
            this._mapLoader = false;
            if (mapId <= 0) {
                this.makeEmptyMap();
                this._tiledLoaded = true;
                this._mapLoader = true;
                Graphics.endLoading();
                return;
            }
            window.$dataMap = null;
            Graphics.startLoading();
            const key = 'data/Map' + String(mapId).padStart(3, '0') + '.json';
            const manager = this;
            const request = {scene};
            let failure;
            const run = () => load().catch(error => SceneManager.catchException(error));
            request.retry = ResourceHandler.createLoader(key, run, () => {
                if (canContinue() && OmoriPersistence.failSaveMap(scene, failure)) cancelMapLoad(scene);
            });
            mapRequest = request;

            function canContinue() {
                if (mapRequest !== request) return false;
                if (SceneManager._scene === scene) return true;
                // Save recovery can leave this scene before the asynchronous asset read settles.
                cancelMapLoad(scene);
                return false;
            }

            async function load() {
                if (!canContinue()) return;
                // Older WebViews can still ignore stale responses without cancelling their transport.
                const controller = typeof AbortController === 'function' ? new AbortController() : null;
                const signal = controller && controller.signal;
                request.controller = controller;
                let data, tiled;
                try {
                    [data, tiled] = await Promise.all([readAsset(key, signal).then(JSON.parse), loadTiled(mapId, signal)]);
                    while (pendingTemplates.size) await Promise.all(pendingTemplates.values());
                } catch (error) {
                    // The next attempt must not stack new reads on top of the failed attempt's work.
                    if (controller) controller.abort();
                    if (canContinue()) {
                        failure = error;
                        console.error(error);
                        request.retry();
                    }
                    return;
                }
                if (!canContinue()) return;
                window.$dataMap = data;
                manager._tempTiledData = tiled;
                manager.onLoad(data);
                // A failed Continue can republish the previous map object from its session snapshot.
                publishedMapIds.set(data, mapId);
                manager._tiledLoaded = true;
                manager._mapLoader = true;
                mapRequest = undefined;
                Graphics.endLoading();
            }
            return run();
        };
    }

    const gameWindow = {
        on() {}, // Android's window and WebView lifecycle drive pausing.
        isDevToolsOpen() { return false; },
        showDevTools() {}
    };
    const modules = {
        path,
        fs,
        os: { platform: () => 'android' },
        'nw.gui': { Window: { get: () => gameWindow } },
        './js/libs/js-yaml-master': { safeLoad: JSON.parse }
    };

    // Install after PIXI and the other UMD bundles have selected their browser path.
    function install(plugins) {
        if (!host) throw new Error('Android game storage is unavailable.');
        window.require = name => {
            if (Object.prototype.hasOwnProperty.call(modules, name)) return modules[name];
            throw new Error('Unavailable Android module: ' + name);
        };
        window.process = { platform: 'android', mainModule: { filename: '/index.html' } };
        Utils.isNwjs = () => false;
        StorageManager.isLocalMode = () => true;
        OmoriLanguageGame.install(plugins, language);
        if (language === 'en') {
            // MV checks the composite face before drawing its first window. Load both
            // alphabets up front, including the Chinese label in the English menu.
            document.fonts.load('20px GameFont', 'OMORI 简体中文').catch(error => console.error(error));
        }
        // Android WebView can decode the original Ogg, WAV and MP3 streams directly.
        for (const plugin of plugins) {
            if (['Dev', 'AudioStreaming', 'OggOnly'].includes(plugin.name)) plugin.status = false;
        }
    }

    function start() {
        installSaveHandling();
        installMapLoading();
        OmoriLanguageGame.start();
        OmoriLanguageMenu.install();
        // A language change returns directly to the title after normal engine initialization.
        try {
            if (sessionStorage.getItem(reloadKey) === language) {
                if (window.Galv && Galv.ASPLASH) Galv.ASPLASH.splashed = true;
                sessionStorage.removeItem(reloadKey);
            }
        } catch (error) {}
        OmoriGamepad.install();
        AudioManager.audioFileExt = () => '.ogg';
        Game_Interpreter.prototype.videoFileExt = () => '.webm';
        SceneManager.terminate = () => host.finishGame();
        OmoriAndroidMedia.install();
        for (const method of ['stop', 'resume']) {
            const transition = SceneManager[method];
            SceneManager[method] = function () {
                const result = transition.apply(this, arguments);
                playtimeNow();
                return result;
            };
        }
        setWindowActive(windowActive);
        installRendererActivity();
        document.addEventListener('visibilitychange', playtimeNow);
        SceneManager.initSteamworks = function () { this._steamInitialized = false; };
        // Android sizes the Activity; Graphics already listens for WebView resize.
        Scene_Boot.prototype.initNWScreen = function () {};
        Yanfly.updateResolution = function () {};
        Yanfly.moveToCenter = function () {};
        Graphics._updateRealScale = function () {
            this._realScale = Math.min(window.innerWidth / this._width, window.innerHeight / this._height);
        };

        const updateMain = SceneManager.updateMain;
        let editingLayout = false;
        SceneManager.updateMain = function () {
            // Leaving a map captures the menu background from the current surface. Pixi
            // returns an empty canvas if GL is lost, even before the DOM notifies us.
            if (!rendererReady) return;
            if (this._nextScene || this._exiting) {
                const gl = Graphics._renderer && Graphics._renderer.gl;
                if (gl && gl.isContextLost()) return;
            }
            const editing = isEditingLayout();
            if (editing !== editingLayout) {
                editingLayout = editing;
                playtimeNow();
            }
            OmoriAndroidMedia.setEditing(editing);
            if (!editing && !nameInput) return updateMain.call(this);
            // Process releases without advancing the scene or accumulating catch-up time.
            this._currentTime = this._getTimeInMsWithoutMobileSafari();
            this.updateInputData();
            this.requestUpdate();
        };
        window.addEventListener('resize', () => {
            // MV clears the canvas when resizing it. Redraw the paused scene for the editor.
            if (isEditingLayout() || nameInput) requestAnimationFrame(() => SceneManager.renderScene());
        });
    }

    window.OmoriAndroid = {
        install, start, loadEventTemplate, callEventMap, cancelMapLoad, playtimeNow, setWindowActive,
        editPlayerName, finishPlayerName
    };
})();
