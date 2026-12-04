'use strict';

const {adaptGameLanguage} = require('./language-data.cjs');
const {adaptReleaseEnergySkills} = require('./language-battle.cjs');

function replaceRequired(source, original, replacement) {
    if (!source.includes(original)) throw new Error('Android port could not locate: ' + original);
    return source.replace(original, replacement);
}

// Pixi 4 reuses the renderer's CONTEXT_UID after a WebView surface is restored.
// Its plugins replace their shaders, but some retained scene objects still point
// at geometry, listeners and framebuffers created on the lost GPU context.
function adaptPixiContext(source) {
    source = replaceRequired(source, 'this.filterManager.destroy(true);',
        `this.filterManager.destroy(true);
        this.currentRenderer = this.emptyRenderer;
        this.state = new _WebGLState2.default(this.gl);`);
    source = replaceRequired(source, 'if (texture._glTextures[this.renderer.CONTEXT_UID]) {',
        `texture.off('update', this.updateTexture, this);
            texture.off('dispose', this.destroyTexture, this);
            if (texture._glRenderTargets) delete texture._glRenderTargets[this.renderer.CONTEXT_UID];
            if (texture._glTextures[this.renderer.CONTEXT_UID]) {`);
    source = replaceRequired(source, 'this.primitiveShader = new _PrimitiveShader2.default(this.gl);',
        'this.graphicsDataPool.length = 0;\n        this.primitiveShader = new _PrimitiveShader2.default(this.gl);');
    source = replaceRequired(source, 'if (!webGL || graphics.dirty !== webGL.dirty)',
        'if (!webGL || webGL.shader !== this.primitiveShader || graphics.dirty !== webGL.dirty)');
    source = replaceRequired(source, 'if (!webGL) {', 'if (!webGL || webGL.shader !== this.primitiveShader) {');
    source = replaceRequired(source, '{ lastIndex: 0, data: [], gl: gl, clearDirty: -1, dirty: -1 }',
        '{ lastIndex: 0, data: [], gl: gl, clearDirty: -1, dirty: -1, shader: this.primitiveShader }');
    return replaceRequired(source, 'if (!glData) {', 'if (!glData || glData.shader !== this.shader) {');
}

// The bundled Pixi 4 ticker supplies elapsed time in units of 1/60 s. Its
// maxFPS property is inert, so a panel refresh is not necessarily a game tick.
function adaptFrameTiming(source) {
    const start = source.indexOf('static update(deltaTime) {');
    const end = source.indexOf('static requestUpdate() {', start);
    if (start < 0 || end < 0) throw new Error('Android port could not locate the OMORI scene clock');
    return source.slice(0, start) + `static update(deltaTime) {
            if (this._stopped) return;
            const elapsed = this._elapsedTime + Math.min(deltaTime, 2);
            const steps = Math.floor(elapsed + 1e-8);
            this._elapsedTime = Math.max(0, elapsed - steps);
            if (!steps) return;
            Graphics.tickStart();
            try {
                for (let i = 0; i < steps; i++) {
                    this.updateManagers();
                    if (this._stopped) break;
                    this.updateMain();
                    if (this._stopped) break;
                    // The last step advances this counter in Graphics.render.
                    if (i + 1 < steps && this.isFocus() && this.isCurrentSceneStarted()) {
                        Graphics.frameCount = (Graphics.frameCount + 1) % 1024;
                    }
                }
            } catch (e) {
                this.catchException(e);
            }
            this.renderScene();
            Graphics.tickEnd();
        }

        ` + source.slice(end);
}

function adaptAudioLoading(source) {
    const start = source.indexOf('WebAudio.prototype._load = function(url) {');
    const end = source.indexOf('WebAudio.prototype._startPlaying =', start);
    if (start < 0 || end < 0) throw new Error('Android port could not locate the MV audio loader');
    let audio = source.slice(start, end);
    const newline = audio.includes('\r\n') ? '\r\n' : '\n';
    audio = replaceRequired(audio, '        var xhr = new XMLHttpRequest();',
        '        var xhr = this._audioRequest = new XMLHttpRequest();');
    // WebView reports HTTP failures through onload. Use the same engine retry as network errors.
    audio = replaceRequired(audio, 'if (xhr.status < 400) {',
        'if (this._audioRequest !== xhr) return;\n            if (xhr.status < 200 || xhr.status >= 300 || !xhr.response) return xhr.onerror();\n            try {');
    audio = replaceRequired(audio, 'this._onXhrLoad(xhr);',
        'this._onXhrLoad(xhr);\n            } catch (error) {\n                xhr.onerror();');
    audio = replaceRequired(audio, 'xhr.onerror = this._loader || function(){this._hasError = true;}.bind(this);',
        `xhr.onerror = function() {
            if (this._audioRequest !== xhr) return;
            this._audioRequest = null;
            if (this._loader) this._loader();
            else this._hasError = true;
        }.bind(this);`);
    // The decoder can also fail after a successful request. Reset loop data on each attempt.
    audio = replaceRequired(audio, 'this._readLoopComments(new Uint8Array(array));',
        'this._loopStart = this._loopLength = this._sampleRate = 0;\n    this._readLoopComments(new Uint8Array(array));');
    audio = replaceRequired(audio, '        this._buffer = buffer;',
        `        if (this._audioRequest !== xhr) return;
        if (!buffer) return xhr.onerror();
        this._audioRequest = null;
        this._hasError = false;
        this._buffer = buffer;`);
    audio = replaceRequired(audio, 'WebAudio._context.decodeAudioData(array, function(buffer) {',
        'var decoding = WebAudio._context.decodeAudioData(array, function(buffer) {');
    audio = replaceRequired(audio, ['        this._onLoad();', '    }.bind(this));'].join(newline),
        '        this._onLoad();\n    }.bind(this), xhr.onerror);\n    if (decoding) decoding.catch(xhr.onerror);');
    audio = replaceRequired(audio, ['/**', ' * @method _startPlaying'].join(newline), `WebAudio.prototype._cancelLoad = function() {
    var xhr = this._audioRequest;
    this._audioRequest = null;
    if (xhr) xhr.abort();
    if (this._loader) this._loader.cancel();
    this._loadListeners.length = 0;
};

/**
 * @method _startPlaying`);
    let prefix = replaceRequired(source.slice(0, start), [
        '        this._loader = ResourceHandler.createLoader(url, this._load.bind(this, url), function() {',
        '            this._hasError = true;'
    ].join(newline), `        this._loader = ResourceHandler.createLoader(url, this._load.bind(this, url), function() {
            this._hasError = true;
            if (window.OmoriPersistence) window.OmoriPersistence.failSaveMapAudio(this);`);
    prefix = replaceRequired(prefix, [
        '    } else if (WebAudio._context) {', '        this._autoPlay = true;'
    ].join(newline), `    } else if (WebAudio._context) {
        this._pendingPlayOffset = offset || 0;
        this._autoPlay = true;`);
    prefix = replaceRequired(prefix, 'WebAudio.prototype.seek = function() {', `WebAudio.prototype.seek = function() {
    // Before decoding, the audio clock cannot measure this track's playback position.
    if (!this.isReady()) return this._autoPlay ? this._pendingPlayOffset : 0;`);
    return prefix + audio + source.slice(end);
}

function adaptResourceRetry(source) {
    const start = source.indexOf('ResourceHandler.createLoader = function(');
    const end = source.indexOf('ResourceHandler.exists =', start);
    if (start < 0 || end < 0) throw new Error('Android port could not locate the MV resource retry handler');
    return source.slice(0, start) + `ResourceHandler.createLoader = function(url, retryMethod, resignMethod, retryInterval) {
    retryInterval = retryInterval || this._defaultRetryInterval;
    var reloaders = this._reloaders;
    var retryCount = 0;
    var timer;
    var queuedRetry;
    var cancelled = false;

    function retry() {
        if (cancelled) return;
        if (retryCount < retryInterval.length) {
            timer = setTimeout(function() {
                timer = undefined;
                if (!cancelled) retryMethod();
            }, retryInterval[retryCount++]);
        } else {
            if (resignMethod) resignMethod();
            if (cancelled || !url) return;
            if (reloaders.length === 0) {
                Graphics.printLoadingError(url);
                SceneManager.stop();
            }
            queuedRetry = function() {
                queuedRetry = undefined;
                retryCount = 0;
                retryMethod();
            };
            queuedRetry.url = url;
            reloaders.push(queuedRetry);
        }
    }

    retry.cancel = function() {
        cancelled = true;
        if (timer !== undefined) clearTimeout(timer);
        var index = reloaders.indexOf(queuedRetry);
        if (index < 0) return;
        reloaders.splice(index, 1);
        if (reloaders.length === 0) {
            Graphics.eraseLoadingError();
            SceneManager.resume();
        } else if (index === 0) {
            Graphics.printLoadingError(reloaders[0].url);
        }
    };
    return retry;
};

` + source.slice(end);
}

function useNativeErrorRecovery(source, signature, detail) {
    return replaceRequired(source, signature, signature + `
    if (window.OmoriHost && window.OmoriHost.reportFatalError) {
        this._errorShowed = true;
        window.OmoriHost.reportFatalError(String(${detail}));
        return;
    }`);
}

function adaptLoadingError(source) {
    const start = source.indexOf('Graphics.printLoadingError = function(url) {');
    const end = source.indexOf('\n};', start);
    if (start < 0 || end < 0) throw new Error('Android port could not locate the loading error dialog');
    source = source.slice(0, start) + `Graphics.printLoadingError = function(url) {
    if (!this._errorPrinter || this._errorShowed) return;
    const chinese = window.OmoriLocale && OmoriLocale.current() === 'sc';
    const printer = this._errorPrinter;
    printer.classList.add('android-loading-error');
    printer.textContent = '';

    const layout = document.createElement('span');
    layout.className = 'android-loading-error-layout';
    const panel = document.createElement('span');
    panel.className = 'android-loading-error-panel';
    const details = document.createElement('span');
    details.className = 'android-loading-error-details';
    details.setAttribute('role', 'alert');
    // Keep MV's canvas input listener from consuming the detail scroll or Retry tap.
    const stopGameInput = event => event.stopPropagation();
    details.addEventListener('mousedown', stopGameInput);
    details.addEventListener('touchstart', stopGameInput, {passive: true});
    const title = document.createElement('strong');
    title.textContent = chinese ? '加载失败' : 'Loading Error';
    const resource = document.createElement('span');
    resource.textContent = (chinese ? '无法加载：' : 'Failed to load: ') + url;
    details.appendChild(title);
    details.appendChild(resource);
    panel.appendChild(details);

    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = chinese ? '重试' : 'Retry';
    const retry = function(event) {
        event.preventDefault();
        event.stopPropagation();
        ResourceHandler.retry();
    };
    button.addEventListener('mousedown', stopGameInput);
    // Match the stock touch activation even when Chromium suppresses a click after scrolling.
    button.addEventListener('touchstart', retry, {passive: false});
    button.addEventListener('click', retry);
    panel.appendChild(button);
    layout.appendChild(panel);
    printer.appendChild(layout);
    this._loadingCount = -Infinity;
};` + source.slice(end + 3);
    source = replaceRequired(source, "        this._errorPrinter.innerHTML = '';",
        "        this._errorPrinter.classList.remove('android-loading-error');\n        this._errorPrinter.innerHTML = '';");
    source = replaceRequired(source, '        this._errorPrinter.innerHTML = this._makeErrorHtml(name, message);',
        "        this._errorPrinter.classList.remove('android-loading-error');\n        this._errorPrinter.innerHTML = this._makeErrorHtml(name, message);");
    return useNativeErrorRecovery(source, 'Graphics.printError = function(name, message) {', 'name + ": " + message');
}

exports.transform = function transform(relativePath, source) {
    if (relativePath === 'js/libs/pixi.js') return adaptPixiContext(source);
    if (relativePath === 'js/libs/pixi-tilemap.js') {
        // checkIndexBuffer grows a CPU array and skips upload when it already fits.
        return replaceRequired(source, 'this.checkIndexBuffer(2000);',
            `if (this.indices.length) {
                    this.indexBuffer = glCore.GLBuffer.createIndexBuffer(gl, this.indices, gl.STATIC_DRAW);
                } else {
                    this.checkIndexBuffer(2000);
                }`);
    }
    if (relativePath === 'data/Skills.json') return adaptReleaseEnergySkills(source);
    source = adaptGameLanguage(relativePath, source);
    if (relativePath === 'data/Map005.json' || relativePath === 'data/Map088.json') {
        const map = JSON.parse(source);
        const [event, page] = relativePath === 'data/Map005.json' ? [128, 0] : [6, 5];
        const list = map.events[event].pages[page].list;
        const [sound, create, play] = list.slice(6, 9);
        if (sound.code !== 250 || sound.parameters[0].name !== 'SE_something_disappears' ||
                create.code !== 355 || create.parameters[0] !== "ysp.VideoPlayer.newVideo('whitespace_something.webm', 1)" ||
                play.code !== 655 || play.parameters[0] !== 'ysp.VideoPlayer.playVideoById(1)') {
            throw new Error('Android port could not locate the White Space door cue in ' + relativePath);
        }
        // Run the original cue after the movie's first-frame wait, just before the tint.
        list.splice(6, 3, create, play, sound);
        return JSON.stringify(map);
    }
    if (relativePath === 'data/Map132.json') {
        const map = JSON.parse(source);
        const list = map.events[20].pages[2].list;
        const [song, waitForStart, waitForEnd] = list.slice(2, 5);
        if (song.code !== 249 || song.parameters[0].name !== 'xx_fish_song' ||
                waitForStart.code !== 356 ||
                waitForStart.parameters[0] !== 'Wait For Condition AudioManager._meBuffer.isPlaying()' ||
                waitForEnd.code !== 356 || waitForEnd.parameters[0] !== 'Wait for ME') {
            throw new Error('Android port could not locate the igloo fish song wait');
        }
        // The map event can be paused by a menu while the effect finishes and clears its buffer.
        // Wait for ME handles the pending load, playback, and completion without dereferencing it.
        list[3] = {code: 108, indent: waitForStart.indent, parameters: ['Wait for the fish song to finish.']};
        return JSON.stringify(map);
    }
    if (relativePath === 'data/Troops.json') {
        // Battle events can still be waiting when a faded audio source is retired.
        for (const slot of ['_bgmBuffer', '_bgsBuffer']) {
            const buffer = 'AudioManager.' + slot;
            const faded = buffer + '._gainNode.gain.value <= 0';
            source = source.replaceAll('Wait for Condition ' + faded,
                'Wait for Condition !' + buffer + ' || !' + buffer + '._gainNode || ' + faded);
        }
        const troops = JSON.parse(source);
        const intro = troops[891].pages[0].list;
        const [timer, fade, tint, end, ...playback] = intro.slice(64, 74);
        if (timer.code !== 355 || timer.parameters[0] !== 'setTimeout(() => {' || fade.code !== 655 ||
                fade.parameters[0] !== '$gameScreen.startFadeIn(1);' || tint.code !== 655 ||
                tint.parameters[0].trim() !== '$gameScreen.startTint([255,255,255,255], 1);' || end.code !== 655 ||
                end.parameters[0].trim() !== '},1000)' || playback[4].code !== 355 ||
                playback[4].parameters[0] !== "ysp.VideoPlayer.newVideo('player_keeps_going.webm', 1)" ||
                playback[5].code !== 655 || playback[5].parameters[0] !== 'ysp.VideoPlayer.playVideoById(1)') {
            throw new Error('Android port could not locate the final battle opening movie and fade');
        }
        // Keep the original one-second cue tied to playback when Android pauses the decoder.
        intro.splice(64, 10, ...playback, {code: 356, indent: timer.indent,
            parameters: ['Wait For Condition ysp.VideoPlayer.getVideoById(1).texture.baseTexture.source.currentTime >= 1']},
        {...fade, code: 355}, tint);
        return JSON.stringify(troops);
    }
    // Each plugin redefines the same loader and immediately requests its templates.
    if (['YEP_EventCopier', 'YEP_EventMorpher', 'YEP_EventSpawner'].some(
        plugin => relativePath === 'js/plugins/' + plugin + '.js')) {
        const start = source.indexOf('Yanfly.loadMapData = function(mapId) {');
        const end = source.indexOf('\n};', start);
        if (start < 0 || end < 0) throw new Error('Android port could not locate the event template loader in ' + relativePath);
        return source.slice(0, start) + 'Yanfly.loadMapData = OmoriAndroid.loadEventTemplate;' + source.slice(end + 3);
    }
    if (relativePath === 'js/plugins/YEP_CallEvent.js') {
        // Re-run the stock argument parser while waiting, including for saves
        // written while an older version had this command in flight.
        source = replaceRequired(source,
            '  if (this._callEvent_Running) return this.processCallEvent();', '');
        const start = source.indexOf('  $callEventMap = undefined;', source.indexOf('prototype.callEvent ='));
        const end = source.indexOf('\n};', source.indexOf('prototype.insertCallEventData =', start));
        if (start < 0 || end < 0) throw new Error('Android port could not locate the CallEvent wait and dispatch');
        return source.slice(0, start) + `  const map = OmoriAndroid.callEventMap(mapId, this);
  if (!map) {
    this.wait(1);
    this._index--;
    return;
  }
  const event = map.events[eventId];
  const page = event && event.pages[pageId - 1];
  if (page) this.setupChild(page.list, this.eventId());` + source.slice(end);
    }
    if (relativePath === 'js/plugins/GALV_CamControl.js') {
        // Some map events and old saves refer to a camera target absent on the active map.
        source = replaceRequired(source, 'var target = $gameMap.event(eId);',
            `var target = $gameMap.event(eId);
			if (!target) return Galv.CC.camControl(['PLAYER'].concat(args.slice(2, 3)));`);
        // Event scripts can also call the setter without going through CAM.
        return replaceRequired(source, 'this.camTarget = target;', 'this.camTarget = target || $gamePlayer;');
    }
    if (relativePath === 'js/plugins/YEP_CoreEngine.js') {
        // The desktop fatal error view depends on Steam or the F5 restart shortcut.
        return useNativeErrorRecovery(source, 'Graphics.printFullError = function(name, message, stack) {',
            'stack || (name + ": " + message)');
    }
    if (relativePath === 'js/plugins/YIN - Minigame - PizzaDelivery.js') {
        // Delivery retries can pick the same house, whose localized hints are shared.
        source = replaceRequired(source, 'var wordPool = houseHintsPt1[chosenHouse];',
            'var wordPool = houseHintsPt1[chosenHouse].slice();');
        // The atlas returns drawable placeholders before it has copied the lettering.
        // Poll while this window is active so an abandoned note cannot redraw later.
        source = replaceRequired(source, '    this.refresh(text);', `    const paper = ImageManager.loadPicture('PIZZA-Background');
    const letters = ImageManager.loadAtlas('MN_PizzaItems');
    this._drawPendingNote = () => {
        if (!paper.isReady() || !letters.isReady()) return;
        this._drawPendingNote = null;
        this.refresh(text);
    };
    this._drawPendingNote();`);
        return replaceRequired(source, '    if (Input.isTriggered("ok")) {', `    if (this._drawPendingNote) {
        this._drawPendingNote();
        return;
    }
    if (Input.isTriggered("ok")) {`);
    }
    if (relativePath === 'js/plugins/Omori Name Input.js') {
        source = replaceRequired(source, 'function(name = "", max = 7, wait = true) {',
            'function(name = "", max = LanguageManager.getMessageData("XX_BLUE.Omori_Name_Input").max_chars || 7, wait = true) {');
        source = replaceRequired(source, '  var letters = name.split("");',
            '  // Keep supplementary characters from the Android IME in one editor cell.\n  var letters = Array.from(name);');
        source = replaceRequired(source, '        case "{confirm}":', `        case "{systemKeyboard}":
        case "{systemKeyboardSc}":
          if (!OmoriAndroid.editPlayerName(this._nameWindow)) this.playBuzzerSound();
          break;
        case "{confirm}":`);
        const labels = 'VirtualKeyboard["{confirm}"] = "OK"';
        return replaceRequired(source, labels, `// The bundled game has no candidate dictionary for the phonetic keyboard.
// Keep gamepad entry for Latin text and use Android's IME for composed names.
VirtualKeyboard.SC = {
  default: VirtualKeyboard.EN.default.slice(),
  shift: VirtualKeyboard.EN.shift.slice()
};
for (const layout of ['default', 'shift']) {
  VirtualKeyboard.EN[layout][3] += ' {systemKeyboard}';
  VirtualKeyboard.SC[layout][3] += ' {systemKeyboardSc}';
}
VirtualKeyboard['{systemKeyboard}'] = 'IME';
VirtualKeyboard['{systemKeyboardSc}'] = '输入';
` + labels);
    }
    if (relativePath === 'js/plugins/YIN - Minigame - SpaceInvaders.js') {
        // One mask keeps the playfield clipped throughout the arcade run.
        const newline = source.includes('\r\n') ? '\r\n' : '\n';
        const createMask = `            this._pressKey = new Sprite();
            this._pressKey.bitmap = ImageManager.loadPicture("INVADER-Boundary");
            this.addChild(this._pressKey);`;
        const retainMask = `            if (!this._pressKey || this._pressKey.parent !== this) {
${createMask.replace(/^/gm, '    ')}
            }`;
        return replaceRequired(source, createMask.replace(/\n/g, newline), retainMask.replace(/\n/g, newline));
    }
    if (relativePath === 'js/libs/pixi-picture.js') {
        return replaceRequired(source, 'var frame = sprite.texture.frame;',
            'var frame = sprite._omoriSampleFrame || sprite.texture.frame;');
    }
    if (relativePath === 'js/plugins/Aetherflow_PreloadEverything.js') {
        // A reservation must reuse an existing buffer before starting an HTTP request.
        source = replaceRequired(source, 'let buffer = new WebAudio(path);',
            'const key = this._generateCacheKey(path);\n        const buffer = this._cache.get(key) || new WebAudio(path);');
        source = replaceRequired(source, 'this._cache.reserve(this._generateCacheKey(path), buffer,',
            'this._cache.reserve(key, buffer,');
        // Adjacent maps in Basil's Memories reserve the same photo atlases.
        // Preserve shared entries until a transfer leaves their last owner.
        source = replaceRequired(source, 'Scene_Map.prototype.releaseAssets = function() {',
            `Scene_Map.prototype.releaseAssets = function(mapId, nextMapId) {
    const next = Aetherflow.Preload.MapContainers.find(map => map.MapId === nextMapId);
    const retainedImages = (next && next.Images) || [];
    const retainedAudio = (next && next.Audio) || [];`);
        source = replaceRequired(source, 'return element.MapId === $gameMap.mapId();', 'return element.MapId === mapId;');
        source = replaceRequired(source, 'ImageManager.releaseItem(path, 0);',
            'if (!retainedImages.includes(image)) ImageManager.releaseItem(path, 0);');
        source = replaceRequired(source, 'AudioManager.releaseItem("audio/" + folder',
            'if (!retainedAudio.includes(sound)) AudioManager.releaseItem("audio/" + folder');
        source = replaceRequired(source, 'Scene_Map.prototype.preloadAssets = function() {',
            'Scene_Map.prototype.preloadAssets = function(mapId = $gameMap.mapId()) {');
        source = replaceRequired(source, 'return element.MapId === $gameMap.mapId();', 'return element.MapId === mapId;');
        // Returning from a menu creates another Scene_Map. Loading a save can replace
        // $gameMap before the next scene, so use the last scene's preload owner.
        source = replaceRequired(source, '    this.releaseAssets();', `    const nextMapId = this._transfer ? $gamePlayer.newMapId() : $gameMap.mapId();
    const previousMapId = Aetherflow.Preload.preloadedMapId;
    if (previousMapId !== undefined && previousMapId !== nextMapId) this.releaseAssets(previousMapId, nextMapId);`);
        const newline = source.includes('\r\n') ? '\r\n' : '\n';
        source = replaceRequired(source, [
            '    Aetherflow.Preload.Scene_Map_onMapLoaded.call(this);',
            '    this.preloadAssets();'
        ].join(newline), `    Aetherflow.Preload.preloadedMapId = nextMapId;
    // Reserve before the destination spriteset can evict its now-unreserved images.
    this.preloadAssets(nextMapId);
    Aetherflow.Preload.Scene_Map_onMapLoaded.call(this);`);
        // A queued effect still belongs to Stop SE, even before it has a source node.
        source = replaceRequired(source, 'return audio.isPlaying();',
            'return audio.isPlaying() || (!audio.isReady() && audio._autoPlay);');
        source = replaceRequired(source, '        buffer.play(false);',
            '        if (buffer.isReady() || !buffer._autoPlay) buffer.play(false);');
        return replaceRequired(source, '        this._seBuffers.push(buffer);',
            '        if (!this._seBuffers.includes(buffer)) this._seBuffers.push(buffer);');
    }
    if (relativePath === 'js/rpg_core.js') return adaptLoadingError(adaptResourceRetry(adaptAudioLoading(source)));
    if (relativePath === 'js/rpg_managers.js') {
        // Keep the checkpoint reference in the same atomic write as the save payload.
        source = replaceRequired(source, 'var json = JsonEx.stringify(this.makeSaveContents());',
            'var contents = OmoriPersistence.tagSaveContents(savefileId, this.makeSaveContents());\n' +
            '    var json = JsonEx.stringify(contents);');
        // The single-use checkpoint is loaded directly, without menu metadata.
        source = replaceRequired(source, '    StorageManager.save(savefileId, json);',
            '    StorageManager.save(savefileId, json);\n    if (savefileId === 44) return true;');
        // saveGameWithoutRescue replaces this slot's preview on its next line.
        source = replaceRequired(source, 'var globalInfo = this.loadGlobalInfo() || [];',
            'var globalInfo = this.loadGlobalInfo(savefileId) || [];');
        source = replaceRequired(source, 'globalInfo[savefileId] = this.makeSavefileInfo();',
            'globalInfo[savefileId] = OmoriPersistence.savePreview(savefileId, this.makeSavefileInfo(), contents);');
        // A literal '%' in names such as $DW_OMORI_RUN%(8) must remain URL-encoded.
        return replaceRequired(source, 'Bitmap.load(decodeURIComponent(path))',
            "Bitmap.load(path.replace(/%2F/gi, '/'))");
    }
    if (relativePath === 'js/main.js') {
        source = replaceRequired(source, 'PluginManager.setup($plugins);',
            'OmoriAndroid.install($plugins);\nPluginManager.setup($plugins);');
        return replaceRequired(source, 'SceneManager.run(Scene_Boot);',
            'OmoriPersistence.install();\n    OmoriAndroid.start();\n    SceneManager.run(Scene_Boot);');
    }
    if (relativePath === 'js/plugins/GTP_OmoriFixes.js') {
        source = adaptFrameTiming(source);
        source = replaceRequired(source, 'this._backgroundBitmap = this.snap();',
            `const previousBackground = this._backgroundBitmap;
			this._backgroundBitmap = this.snap();
			// Release the old upload without invalidating a bitmap still held by a sprite.
			if (previousBackground && previousBackground !== this._backgroundBitmap) {
				previousBackground.baseTexture.dispose();
			}`);
        source = replaceRequired(source, 'return Date.now();', 'return OmoriAndroid.playtimeNow();');
        source = replaceRequired(source, 'this._playtime = this._playtime + saveTime;',
            'this._playtime = Math.max(0, this._playtime || 0) + saveTime;');
        source = replaceRequired(source, 'return super.playtime();', 'return Math.floor(Playtime_Manager.saveTime() / 1000);');
        source = replaceRequired(source, 'snap - acc + this._playtime', 'snap - acc + Math.max(0, this._playtime)');
        source = replaceRequired(source, 'Permanent_Manager.load();',
            'OmoriPersistence.installCutscenes(Permanent_Manager);\n\tPermanent_Manager.load();');
        // The late-game letter normally appears beside the desktop executable.
        source = replaceRequired(source, 'var deskDir = `${base}`;', 'var deskDir = StorageManager.localFileDirectoryPath();');
        // Both name-entry layouts offer slash keys. Keep the letter in one file.
        return replaceRequired(source, '___for_${$gameActors.actor(8).name()}___.txt',
            '___for_${$gameActors.actor(8).name().replace(/[\\\\/\\x00-\\x1f]/g, "_")}___.txt');
    }
    if (relativePath === 'js/plugins/YIN_OmoriFixes.js') {
        const boot = '    yin_titlecrashload_initialize.call(this);';
        const begin = source.indexOf(boot);
        const end = source.indexOf('\n}', begin);
        if (begin < 0 || end < 0) throw new Error('Android port could not locate the Hangman checkpoint resume');
        source = source.slice(0, begin) + boot + '\n    OmoriPersistence.resumeHangmanCheckpoint(this);' + source.slice(end);
        const save = source.indexOf('Scene_OmoriFile.prototype.saveGame = function() {');
        if (save < 0) throw new Error('Android port could not locate the save scene');
        let menu = replaceRequired(source.slice(save), '    $gameSystem.onBeforeSave();', '');
        menu = replaceRequired(menu, 'DataManager.saveGame(saveFileid)', 'OmoriPersistence.saveSlot(saveFileid)');
        return source.slice(0, save) + replaceRequired(menu, 'SoundManager.playBuzzer();',
            'this._waitingWindow.clear();\n    SoundManager.playBuzzer();');
    }
    if (relativePath === 'js/plugins/Omori BlackLetterMenu.js') {
        const start = 'Scene_OmoBlackLetterMenu.prototype.startCrash = function() {';
        const write = 'DataManager.saveGame(44);';
        const begin = source.indexOf(start);
        const end = source.indexOf(write, begin);
        if (begin < 0 || end < 0) throw new Error('Android port could not locate the Hangman checkpoint');
        return source.slice(0, begin) + start + '\n  if (!OmoriPersistence.saveHangmanCheckpoint(this)) return;' +
            source.slice(end + write.length);
    }
    if (relativePath === 'js/plugins/Omori BASE.js') {
        // A pending tag atlas is itself in the image cache. Check the atlas
        // directly so its own pending request cannot short-circuit the wait.
        source = replaceRequired(source, 'if (ImageManager.isReady() && bitmap &&', 'if (bitmap &&');
        // Use the stock vendor icon table for browser, Android and touchscreen controllers.
        source = replaceRequired(source, 'let gamepads = navigator.getGamepads();',
            'let gamepads = OmoriGamepad.getGamepads();');
        const start = source.indexOf('ConfigManager.restoreDefaultConfig = function() {');
        const end = source.indexOf('\n}', start);
        const defaults = source.indexOf('  ConfigManager.characterStrafe', start);
        if (start < 0 || end < 0 || defaults < 0 || defaults >= end) {
            throw new Error('Android port could not locate the settings reset');
        }
        // The save bridge can replace the old settings atomically without deleting them first.
        const reset = replaceRequired(source.slice(defaults, end), 'ConfigManager.applyData(ConfigManager);',
            'this.applyData(this);\n  return this.save();');
        return source.slice(0, start) + 'ConfigManager.restoreDefaultConfig = function() {\n' + reset + source.slice(end);
    }
    if (relativePath === 'js/plugins/Omori Item Shop.js') {
        return replaceRequired(source, '  Scene_BaseEX.prototype.terminate.call(this);',
            `  Scene_BaseEX.prototype.terminate.call(this);
  // The shop owns its own map snapshot. Release its upload after the scene closes.
  const snapshot = this._backgroundSprite && this._backgroundSprite.bitmap;
  if (snapshot) snapshot.baseTexture.dispose();`);
    }
    if (relativePath === 'js/plugins/Omori Photo Album.js') {
        const assignments = /this\.(_pageSprite|_coverPageSprite)\.bitmap = (leftBitmap|rightBitmap|null|this\.makePageBitmap\([01]\));?/g;
        if (Array.from(source.matchAll(assignments)).length !== 10) {
            throw new Error('Android port could not locate the photo album page-turn bitmaps');
        }
        source = source.replace(assignments, (_, sprite, bitmap) => `this.setFlipBitmap(this.${sprite}, ${bitmap});`);
        const album = 'Sprite_OmoriPictureAlbum.prototype.constructor = Sprite_OmoriPictureAlbum;';
        source = replaceRequired(source, album, `${album}

Sprite_OmoriPictureAlbum.prototype.setFlipBitmap = function(sprite, bitmap) {
  const previous = sprite.bitmap;
  sprite.bitmap = bitmap;
  // Page turns own these temporary copies of the album art.
  if (previous && previous !== bitmap) previous.baseTexture.dispose();
};`);
        const scene = 'Scene_OmoriPhotoAlbum.prototype.constructor = Scene_OmoriPhotoAlbum;';
        return replaceRequired(source, scene, `${scene}

Scene_OmoriPhotoAlbum.prototype.terminate = function() {
  Scene_BaseEX.prototype.terminate.call(this);
  const album = this._albumSprite;
  if (album) {
    album.setFlipBitmap(album._pageSprite, null);
    album.setFlipBitmap(album._coverPageSprite, null);
  }
};`);
    }
    if (relativePath === 'js/plugins/Omori Main Menu - Scene Options.js') {
        // Android fits the original canvas to its safe viewport and handles immersive mode itself.
        const begin = source.indexOf('Window_OmoMenuOptionsGeneral.prototype.makeOptionsList =');
        const end = source.indexOf('function Window_OmoMenuOptionsAudio()', begin);
        if (begin < 0 || end < 0) throw new Error('Android port could not locate the General options');
        let general = source.slice(begin, end);
        general = replaceRequired(general, 'var options = Object.keys(text);',
            "var options = Object.keys(text).filter(name => name !== 'screenResolution' && name !== 'fullScreen');");
        general = replaceRequired(general, 'var option = {header:', 'var option = {name: name, header:');
        const update = general.indexOf('Window_OmoMenuOptionsGeneral.prototype.update =');
        const updateEnd = general.indexOf('\n};', update);
        if (update < 0 || updateEnd < 0) throw new Error('Android port could not locate the desktop fullscreen hook');
        general = general.slice(0, update) +
            'Window_OmoMenuOptionsGeneral.prototype.update = Window_Selectable.prototype.update;' + general.slice(updateEnd + 3);
        const newline = general.includes('\r\n') ? '\r\n' : '\n';
        const resolutionGuard = ['  if(this.index() === 0 && !Graphics._isFullScreen()) {',
            '    SoundManager.playBuzzer();', '    return;', '  }'].join(newline);
        general = replaceRequired(replaceRequired(general, resolutionGuard, ''), resolutionGuard, '');
        const desktop = general.indexOf('    case 0: // Screen Resolution');
        const gamepadTips = general.indexOf('    case 2:', desktop);
        if (desktop < 0 || gamepadTips < 0) throw new Error('Android port could not locate the desktop display settings');
        general = general.slice(0, desktop) + general.slice(gamepadTips);
        general = replaceRequired(general, 'switch (index) {', 'switch (data.name) {');
        general = replaceRequired(general, 'case 2:', "case 'gamepadTips':");
        general = replaceRequired(general, 'case 3: ConfigManager.textSkip', "case 'textSkip': ConfigManager.textSkip");
        general = replaceRequired(general, 'case 4: ConfigManager.battleLogSpeed', "case 'battleLogSpeed': ConfigManager.battleLogSpeed");
        general = replaceRequired(general, 'case 5: ConfigManager.alwaysDash', "case 'alwaysDash': ConfigManager.alwaysDash");
        source = source.slice(0, begin) + general + source.slice(end);
        // Accept B as a binding even for a tap shorter than one game frame.
        // A real keyboard Escape can still dismiss the prompt.
        return replaceRequired(source, "if (Input.isTriggered('cancel')) {",
            "if (!gamepadStates && Input.isTriggered('cancel')) {");
    }
    return source;
};
