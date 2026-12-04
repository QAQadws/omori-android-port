/* Keep movie and audio clocks in step with the Android game window. */
(function () {
    'use strict';

    let windowActive = true;
    let installed = false;
    let editing = false;
    let videosPaused = false;
    let audioContext;
    let audioPaused;
    const requestedVideos = new WeakSet();
    const recoveringVideos = new Set();
    const loadsByName = new Map();
    const loadsBySource = new WeakMap();
    const spriteScenes = new WeakMap();
    const preloadsByScene = new WeakMap();
    let fullscreen;

    function isWindowActive() { return windowActive && !document.hidden; }
    function isRecovering() { return recoveringVideos.size > 0; }
    function isPaused() { return !isWindowActive() || editing || SceneManager._stopped || isRecovering(); }

    function syncAudio() {
        const context = WebAudio._context;
        const pause = isPaused();
        if (!context || context.state === 'closed') return;
        if (audioContext === context && audioPaused === pause) return;
        audioContext = context;
        audioPaused = pause;
        // Queue both transitions even if the preceding suspend/resume is still pending.
        const transition = pause ? context.suspend() : context.resume();
        transition.catch(error => console.warn('Could not change the game audio state', error));
    }

    function installAudioCache() {
        if (typeof AudioCache !== 'function') return;

        function samples(buffer) {
            const pcm = buffer._buffer;
            return pcm ? pcm.length * pcm.numberOfChannels : 0;
        }

        AudioCache.prototype.truncateCache = function () {
            const items = Object.values(this._items).sort((a, b) => b.touch - a.touch);
            const held = new Set(items.filter(item => this.mustBeHeld(item) || item.buffer.isPlaying() ||
                item.buffer === AudioManager._bgmBuffer || item.buffer === AudioManager._bgsBuffer ||
                item.buffer === AudioManager._meBuffer));
            // Count all decoded channels. Playing and reserved buffers may
            // exceed the target while needed, leaving no room for idle entries.
            let remaining = AudioCache.maxSize;
            for (const item of held) remaining -= samples(item.buffer);
            for (const item of items) {
                if (held.has(item)) continue;
                const size = samples(item.buffer);
                if (size <= remaining) remaining -= size;
                else delete this._items[item.key];
            }
        };

        const onLoad = WebAudio.prototype._onLoad;
        WebAudio.prototype._onLoad = function () {
            // Start any queued playback before deciding which decoded buffers are idle.
            onLoad.call(this);
            AudioManager._cache.truncateCache();
        };

        const loadStaticSe = AudioManager.loadStaticSe;
        AudioManager.loadStaticSe = function (se) {
            if (!se.name || this.isStaticSe(se)) return;
            const url = this._path + 'se/' + encodeURIComponent(se.name) + this.audioFileExt();
            const item = this._cache._items[this._generateCacheKey(url)];
            if (!item || item.reservationId !== this._systemReservationId || !(item.buffer instanceof WebAudio)) {
                return loadStaticSe.call(this, se);
            }

            // Static UI playback needs its own voice, but the system preload already owns the fetch and decode.
            const source = item.buffer;
            const voice = Object.create(WebAudio.prototype);
            voice.clear();
            voice._url = url;
            voice._reservedSeName = se.name;
            this._staticBuffers.push(voice);
            function useDecodedAudio() {
                voice._buffer = source._buffer;
                voice._totalTime = source._totalTime;
                voice._sampleRate = source._sampleRate;
                voice._loopStart = source._loopStart;
                voice._loopLength = source._loopLength;
                onLoad.call(voice);
            }
            if (source.isReady()) useDecodedAudio();
            else source.addLoadListener(useDecodedAudio);
        };

        function isPending(buffer) {
            return buffer instanceof WebAudio && !buffer.isReady();
        }

        function hasReservation(cache, item) {
            return item.reservationId || Object.values(cache._containers).some(keys => keys.includes(item.key));
        }

        AudioCache.prototype.isReady = function () {
            // A queued effect may span a transfer. Only an explicit reservation
            // makes that effect a prerequisite for the destination scene.
            return Object.values(this._items).every(item => item.buffer.isReady() ||
                (item.buffer._autoPlay && AudioManager._seBuffers.includes(item.buffer) && !hasReservation(this, item)));
        };

        AudioManager.areAllSECompleted = function () {
            return this._seBuffers.every(buffer => !buffer.isPlaying() && !(isPending(buffer) && buffer._autoPlay));
        };
        const waitForEffects = Game_Interpreter.prototype.updateWaitMode;
        Game_Interpreter.prototype.updateWaitMode = function () {
            // SRD Wait Options only recognizes effects with an active source node.
            if (this._waitMode === 'se') {
                if (!AudioManager.areAllSECompleted()) return true;
                this._waitMode = '';
            }
            return waitForEffects.call(this);
        };

        function cancelPending(cache, buffer) {
            if (!isPending(buffer)) return;
            const item = Object.values(cache._items).find(entry => entry.buffer === buffer);
            if (item && hasReservation(cache, item)) return;
            if (item) cache.releaseItem(item.key);
            buffer._cancelLoad();
        }

        const channels = [
            ['Bgm', '_bgmBuffer', '_currentBgm'],
            ['Bgs', '_bgsBuffer', '_currentBgs'],
            ['Me', '_meBuffer'],
            ['DangerBgs', '_dangerBgsBuffer', '_dangerBgs']
        ];
        for (const [channel, slot, current] of channels) {
            const stopMethod = 'stop' + channel;
            const stop = AudioManager[stopMethod];
            if (!stop) continue;
            AudioManager[stopMethod] = function () {
                const buffer = this[slot];
                stop.apply(this, arguments);
                cancelPending(this._cache, buffer);
                this._cache.truncateCache();
            };

            const fadeMethod = 'fadeOut' + channel;
            const fade = AudioManager[fadeMethod];
            AudioManager[fadeMethod] = function (duration) {
                const buffer = this[slot];
                const fadingLoop = current && this[current] && buffer && buffer._gainNode;
                fade.call(this, duration);
                // A pending buffer has no sound to fade. Retire it just like an explicit stop.
                if (isPending(buffer)) this[stopMethod]();
                else if (fadingLoop && buffer instanceof WebAudio) {
                    const source = buffer._sourceNode;
                    // Use the audio clock so the fade and stop pause together in the background.
                    source.onended = () => {
                        if (this[slot] === buffer && buffer._sourceNode === source) this[stopMethod]();
                    };
                    source.stop(WebAudio._context.currentTime + duration);
                }
            };
        }

        const stopSe = AudioManager.stopSe;
        AudioManager.stopSe = function () {
            const effects = this._seBuffers;
            stopSe.call(this);
            for (const buffer of effects) {
                if (!this._staticBuffers.includes(buffer)) cancelPending(this._cache, buffer);
            }
            this._cache.truncateCache();
        };
    }

    function play(source) {
        const load = loadsBySource.get(source);
        if (isPaused() || (load && load.blocked)) return;
        const result = source.play();
        if (result) result.then(() => {
            // A WebView may complete a play request after the game pauses or leaves the scene.
            if (!source.paused && (isPaused() || !requestedVideos.has(source) || (load && load.blocked))) source.pause();
        }, error => {
            if (error.name === 'AbortError') return;
            if (load && (source.error || error.name === 'NotSupportedError')) load.fail();
            else console.warn('Could not play the game video', error);
        });
    }

    function start(source) {
        requestedVideos.add(source);
        play(source);
    }

    function activeVideos() {
        const sources = new Set();
        if (Graphics._video && !Graphics._videoLoading && Graphics.isVideoPlaying()) sources.add(Graphics._video);
        const map = ysp.VideoPlayer.getVideoMap();
        for (const video of Object.values(map)) {
            if (!video || !video.texture) continue;
            const base = video.texture.baseTexture;
            if (base && base.source) sources.add(base.source);
        }
        return sources;
    }

    function syncVideos() {
        const pause = isPaused();
        if (videosPaused === pause) return;
        videosPaused = pause;
        for (const source of activeVideos()) {
            if (source.ended) continue;
            if (pause && !source.paused) source.pause();
            if (!pause && source.paused && requestedVideos.has(source)) play(source);
        }
    }

    function sync() {
        syncAudio();
        syncVideos();
    }

    function syncRecoveryBoundary() {
        if (window.OmoriAndroid) window.OmoriAndroid.playtimeNow();
        sync();
    }

    function finishRecovery(source) {
        if (!recoveringVideos.delete(source)) return false;
        if (!isRecovering()) syncRecoveryBoundary();
        return true;
    }

    function setWindowActive(active) {
        windowActive = active;
        if (installed) sync();
    }

    function setEditing(active) {
        if (editing === active) return;
        editing = active;
        sync();
    }

    function watchLoad(source, url, loadSource, onError, required = true) {
        let listening = true;
        let failedAttempt = false;
        let resumeAt = 0;
        let retry = ResourceHandler.createLoader(url, reload);
        const load = {blocked: false, fail, ready, require, dispose};
        loadsBySource.set(source, load);

        function reload() {
            if (!listening || !load.blocked) return;
            failedAttempt = false;
            loadSource();
        }

        function require() {
            if (required) return;
            required = true;
            if (failedAttempt) retry();
        }

        function fail() {
            if (!listening || failedAttempt) return;
            failedAttempt = true;
            if (!load.blocked) resumeAt = source.currentTime;
            load.blocked = true;
            if (!source.paused) source.pause();
            onError();
            if (requestedVideos.has(source)) {
                const recovering = isRecovering();
                recoveringVideos.add(source);
                if (!recovering) syncRecoveryBoundary();
            }
            if (required) retry();
        }

        function ready() {
            if (!load.blocked) return false;
            load.blocked = false;
            failedAttempt = false;
            const previousRetry = retry;
            retry = ResourceHandler.createLoader(url, reload);
            if (resumeAt > 0 && Number.isFinite(source.duration)) {
                source.currentTime = Math.min(resumeAt, Math.max(0, source.duration - 0.05));
            }
            // Removing the last queued error can resume playback immediately.
            previousRetry.cancel();
            return true;
        }

        function dispose() {
            listening = false;
            loadsBySource.delete(source);
            retry.cancel();
            finishRecovery(source);
        }
        return load;
    }

    function watchMovie(name, texture) {
        if (loadsByName.has(name)) return;
        const base = texture.baseTexture;
        const source = base.source;
        // Reuse the source and texture while a sprite may still be referencing them.
        const load = watchLoad(source, 'movies/' + name, () => source.load(), () => { base.hasLoaded = false; }, false);
        const clip = {name, texture, source, users: new Set(), load, dispose};
        loadsByName.set(name, clip);
        const scene = SceneManager._scene;
        let preloads;
        if (scene) {
            if (!preloadsByScene.has(scene)) preloadsByScene.set(scene, new Set());
            preloads = preloadsByScene.get(scene);
            preloads.add(clip);
        }

        function ready() {
            if (!load.ready()) return;
            if (!base.hasLoaded) base._onCanPlay();
            if (!finishRecovery(source) && source.paused && requestedVideos.has(source)) play(source);
        }

        function dispose() {
            load.dispose();
            source.removeEventListener('error', load.fail, true);
            source.removeEventListener('canplay', ready);
            source.removeEventListener('canplaythrough', ready);
            loadsByName.delete(name);
            if (preloads) preloads.delete(clip);
        }

        // Chromium can dispatch the error on the <source> child or on the video itself.
        source.addEventListener('error', load.fail, true);
        source.addEventListener('canplay', ready);
        source.addEventListener('canplaythrough', ready);
        if (source.error || source.networkState === source.NETWORK_NO_SOURCE) load.fail();
    }

    function waitForEventMovie(player) {
        const command = Game_Interpreter.prototype.command111;
        const preload = /^\s*ysp\.VideoPlayer\.loadVideo\((['"])([^'"]+)\1\)\s*;?\s*$/;
        Game_Interpreter.prototype.command111 = function () {
            if (this._params[0] === 12 && this._params[1].trim() === 'ysp.VideoPlayer.isReady()') {
                // The shipped event lists, including ones restored from a save,
                // use an unscoped check after loading the clip they need.
                for (let i = this._index - 1; i >= 0; i--) {
                    const entry = this._list[i];
                    if (entry.code !== 355 && entry.code !== 655) continue;
                    const match = preload.exec(entry.parameters[0]);
                    if (!match) continue;
                    const ready = player.isReady(match[2]);
                    this._branch[this._indent] = ready;
                    if (!ready) this.skipBranch();
                    return true;
                }
            }
            return command.call(this);
        };
    }

    function waitForSpriteMovieStart(player) {
        const waitMode = 'omoriSpriteMovieStart';
        const legacyWaitMode = 'omoriWhiteSpaceMovieStart';
        const create = /^\s*ysp\.VideoPlayer\.newVideo\((['"])([^'"]+)\1,\s*(\d+)\)\s*;?\s*$/;
        const playById = /^\s*ysp\.VideoPlayer\.playVideoById\((\d+)\)\s*;?\s*$/;
        const command355 = Game_Interpreter.prototype.command355;
        const updateWaitMode = Game_Interpreter.prototype.updateWaitMode;
        Game_Interpreter.prototype.command355 = function () {
            // Shipped events time their fades and sounds from two consecutive script lines.
            // The play request can precede the first decoded frame on the WebView.
            const match = create.exec(this.currentCommand().parameters[0]);
            const playback = match && this.nextEventCode() === 655 &&
                playById.exec(this._list[this._index + 1].parameters[0]);
            const result = command355.call(this);
            if (!playback || match[3] !== playback[1]) return result;
            const [, , name, id] = match;
            const clip = loadsByName.get(name);
            if (!clip || !clip.users.has(player.getVideoById(id))) return result;
            this._omoriMovie = {name, id, loop: clip.source.loop};
            this.setWaitMode(waitMode);
            return result;
        };
        Game_Interpreter.prototype.updateWaitMode = function () {
            if (this._waitMode !== waitMode && this._waitMode !== legacyWaitMode) return updateWaitMode.call(this);
            // Existing Android saves can still contain the dedicated White Space wait.
            const {name, id, loop} = this._omoriMovie || {name: 'whitespace_something.webm', id: 1, loop: false};
            const video = player.getVideoById(id);
            const clip = loadsByName.get(name);
            if (!clip || !clip.users.has(video)) {
                // Sprite and decoder state are not serialized with an interpreter.
                player.newVideo(name, id);
                if (loop) player.setLoopById(id);
                player.playVideoById(id);
                return true;
            }
            const {source} = clip;
            if (clip.load.blocked || !clip.texture.baseTexture.hasLoaded ||
                    (source.paused && !source.ended) || source.currentTime <= 0) return true;
            delete this._omoriMovie;
            this.setWaitMode('');
            return false;
        };
    }

    function installSpriteMovies() {
        const player = ysp.VideoPlayer;
        const loadVideo = player.loadVideo;
        const newVideo = player.newVideo;
        const releaseVideo = player.releaseVideo;
        const setLoopById = player.setLoopById;
        const clipsBySprite = new WeakMap();
        const playingSprites = new WeakSet();

        function requireClip(clip) {
            clip.requestedBy = SceneManager._scene;
            clip.load.require();
        }

        function isReady(clip) {
            return !clip.load.blocked && clip.texture.baseTexture.hasLoaded;
        }

        function removeSprite(video) {
            const clip = clipsBySprite.get(video);
            const texture = video.texture;
            const source = clip ? clip.source : texture && texture.baseTexture && texture.baseTexture.source;
            playingSprites.delete(video);
            spriteScenes.delete(video);
            if (video.parent) video.parent.removeChild(video);
            if (!video._destroyed) video.destroy();
            if (clip) clip.users.delete(video);
            if (clip && Array.from(clip.users).some(sprite => playingSprites.has(sprite))) return;
            if (source) {
                requestedVideos.delete(source);
                source.pause();
            }
            if (clip && clip.users.size === 0) player.releaseVideo(clip.name);
        }

        player.loadVideo = function (name) {
            const texture = loadVideo.call(this, name);
            watchMovie(name, texture);
            return texture;
        };
        player.isReady = function (name) {
            if (name !== undefined) {
                this.loadVideo(name);
                const clip = loadsByName.get(name);
                requireClip(clip);
                return isReady(clip);
            }
            return Array.from(loadsByName.values()).every(clip => !clip.requestedBy || isReady(clip));
        };
        waitForEventMovie(player);
        waitForSpriteMovieStart(player);
        player.setLoopById = function (id) {
            // Several ending scripts pass 0 even though they created sprite 1.
            if (this.getVideoById(id)) setLoopById.call(this, id);
        };
        player.newVideo = function (name, id = 'video') {
            const replaced = this.getVideoById(id);
            this.loadVideo(name);
            const video = newVideo.call(this, name, id);
            const clip = loadsByName.get(name);
            requireClip(clip);
            clip.users.add(video);
            clipsBySprite.set(video, clip);
            spriteScenes.set(video, SceneManager._scene);
            if (replaced) removeSprite(replaced);
            return video;
        };
        player.releaseVideo = function (name) {
            const clip = loadsByName.get(name);
            if (clip && clip.users.size > 0) return;
            releaseVideo.call(this, name);
            if (!clip) return;
            clip.dispose();
            const {source, texture} = clip;
            // Pixi's destroy clears src; remove <source> children as well to free the decoder.
            while (source.firstChild) source.removeChild(source.firstChild);
            if (texture.baseTexture) texture.destroy(true);
        };
        player.playVideo = function (video) {
            if (!video) return;
            const scene = SceneManager._scene;
            scene._spriteset.addVideo(video);
            spriteScenes.set(video, scene);
            playingSprites.add(video);
            const source = video.texture.baseTexture.source;
            if (source.ended) source.currentTime = 0;
            start(source);
        };
        player.playVideoById = function (id) { this.playVideo(this.getVideoById(id)); };
        player.stopVideoById = function (id) {
            const video = this.getVideoById(id);
            if (!video) return;
            delete this.getVideoMap()[id];
            removeSprite(video);
        };

        const changeScene = SceneManager.changeScene;
        SceneManager.changeScene = function () {
            const previous = this._scene;
            try {
                return changeScene.call(this);
            } finally {
                if (previous && previous !== this._scene) {
                    // Map and battle transitions may rely on a shared preload. The title ends that session.
                    const returnedToTitle = typeof Scene_OmoriTitleScreen !== 'undefined' &&
                        this._scene instanceof Scene_OmoriTitleScreen;
                    releaseSceneMovies(previous, returnedToTitle ? new Set(loadsByName.values()) : undefined);
                }
            }
        };
    }

    function releaseSceneMovies(scene, unusedPreloads) {
        const player = ysp.VideoPlayer;
        for (const [id, video] of Object.entries(player.getVideoMap())) {
            if (spriteScenes.get(video) === scene) player.stopVideoById(id);
        }
        for (const clip of loadsByName.values()) {
            if (clip.users.size === 0 && (clip.requestedBy === scene ||
                    (!clip.requestedBy && unusedPreloads && unusedPreloads.has(clip)))) player.releaseVideo(clip.name);
        }
        if (fullscreen && fullscreen.scene === scene) endFullscreen(Graphics);
    }

    function discardScene(scene) {
        // Save recovery detaches an unfinished scene before the usual transition can see it.
        releaseSceneMovies(scene, preloadsByScene.get(scene));
    }

    function endFullscreen(graphics) {
        if (!fullscreen) return;
        const {src, load} = fullscreen;
        fullscreen = null;
        const source = graphics._video;
        requestedVideos.delete(source);
        source.pause();
        source.onloadeddata = source.onerror = source.onended = null;
        source.removeAttribute('src');
        source.load();
        graphics._videoLoading = false;
        graphics._updateVisibility(false);
        load.dispose();
        // The final battle can preload the fullscreen movie through YSP as well.
        if (src.startsWith('movies/')) ysp.VideoPlayer.releaseVideo(src.slice('movies/'.length));
    }

    function installFullscreenMovies() {
        Graphics.playVideo = function (src) {
            endFullscreen(this);
            const loadSource = () => this._playVideo(src);
            const load = watchLoad(this._video, src, loadSource, () => { this._videoLoading = true; });
            fullscreen = {scene: SceneManager._scene, src, load};
            this._videoLoader = load.fail;
            loadSource();
        };
        Graphics._onVideoLoad = function () {
            if (fullscreen) fullscreen.load.ready();
            this._updateVisibility(true);
            this._videoLoading = false;
            if (!finishRecovery(this._video)) start(this._video);
        };
        Graphics._onVideoEnd = function () {
            // An event queued by the outgoing decoder must not advance a failed playback.
            if (this._videoLoading) return;
            if (fullscreen) endFullscreen(this);
            else this._updateVisibility(false);
        };
    }

    function install() {
        installAudioCache();
        // These desktop hooks run every engine tick. Media changes now follow transitions.
        SceneManager.updateWebAudio = syncAudio;
        SceneManager.updateVideos = syncVideos;
        SceneManager.isFocus = isWindowActive;
        const updateScene = SceneManager.updateScene;
        SceneManager.updateScene = function () {
            // Authored cutscenes use game-frame waits alongside their movie and sound.
            if (!isRecovering()) return updateScene.apply(this, arguments);
        };
        document.addEventListener('visibilitychange', sync);
        // Resource Retry stops the ticker, so the next frame cannot pause media for us.
        for (const method of ['stop', 'resume']) {
            const transition = SceneManager[method];
            SceneManager[method] = function () {
                const result = transition.apply(this, arguments);
                sync();
                return result;
            };
        }

        Graphics._onTouchEnd = function () {
            const source = this._video;
            // The desktop handler unconditionally wakes a paused movie on input.
            if (!isPaused() && source && source.paused && !source.ended &&
                    this._isVideoVisible() && requestedVideos.has(source)) {
                play(source);
            }
        };
        WebAudio._setupEventHandlers = function () {
            // The Android window handles visibility. Keep the gesture fallback
            // for older WebViews, but don't unlock audio through the layout panel.
            const unlock = () => {
                const context = this._context;
                if (!context || isPaused()) return;
                if (context.state === 'suspended') {
                    context.resume().then(() => {
                        if (!isPaused()) this._onTouchStart();
                    }, () => {});
                } else {
                    this._onTouchStart();
                }
            };
            for (const event of ['keydown', 'mousedown', 'touchstart', 'touchend']) {
                document.addEventListener(event, unlock);
            }
        };

        installSpriteMovies();
        installFullscreenMovies();
        installed = true;
        sync();
    }

    window.OmoriAndroidMedia = {install, setEditing, setWindowActive, discardScene, isRecovering};
})();
