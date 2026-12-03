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
    const loadsByName = new Map();
    const loadsBySource = new WeakMap();

    function isWindowActive() { return windowActive && !document.hidden; }
    function isPaused() { return !isWindowActive() || editing; }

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

    function play(source) {
        const load = loadsBySource.get(source);
        if (load && load.blocked) return;
        const result = source.play();
        if (result) result.catch(error => {
            if (error.name === 'AbortError') return;
            if (load && (source.error || error.name === 'NotSupportedError')) load.fail();
            else console.warn('Could not play the game video', error);
        });
    }

    function start(source) {
        requestedVideos.add(source);
        if (!isPaused()) play(source);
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

    function setWindowActive(active) {
        windowActive = active;
        if (installed) sync();
    }

    function setEditing(active) {
        if (editing === active) return;
        editing = active;
        sync();
    }

    function watchMovie(name, texture) {
        const base = texture.baseTexture;
        const source = base.source;
        if (loadsBySource.has(source)) return;
        const url = 'movies/' + name;
        let listening = true;
        let failedAttempt = false;
        let resumeAt = 0;
        const load = {blocked: false, fail, dispose};

        function reload() {
            if (!listening || !load.blocked) return;
            failedAttempt = false;
            // Reuse the element and texture because a scene sprite may already reference them.
            source.load();
        }

        let retry = ResourceHandler.createLoader(url, reload);

        function fail() {
            if (!listening || failedAttempt) return;
            failedAttempt = true;
            if (!load.blocked) resumeAt = source.currentTime;
            load.blocked = true;
            base.hasLoaded = false;
            retry();
        }

        function ready() {
            if (!load.blocked) return;
            load.blocked = false;
            failedAttempt = false;
            retry = ResourceHandler.createLoader(url, reload);
            if (!base.hasLoaded) base._onCanPlay();
            if (requestedVideos.has(source)) {
                if (resumeAt > 0 && resumeAt < source.duration) source.currentTime = resumeAt;
                if (!isPaused()) play(source);
            }
        }

        function dispose() {
            listening = false;
            source.removeEventListener('error', fail, true);
            source.removeEventListener('canplay', ready);
            source.removeEventListener('canplaythrough', ready);
            loadsBySource.delete(source);
            loadsByName.delete(name);
        }

        loadsByName.set(name, load);
        loadsBySource.set(source, load);
        // Chromium can dispatch the error on the <source> child or on the video itself.
        source.addEventListener('error', fail, true);
        source.addEventListener('canplay', ready);
        source.addEventListener('canplaythrough', ready);
        if (source.error || source.networkState === source.NETWORK_NO_SOURCE) fail();
    }

    function install() {
        // These desktop hooks run every engine tick. Media changes now follow transitions.
        SceneManager.updateWebAudio = syncAudio;
        SceneManager.updateVideos = syncVideos;
        SceneManager.isFocus = isWindowActive;
        document.addEventListener('visibilitychange', sync);

        Graphics._onVideoLoad = function () {
            this._updateVisibility(true);
            this._videoLoading = false;
            start(this._video);
        };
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

        const player = ysp.VideoPlayer;
        const loadVideo = player.loadVideo;
        player.loadVideo = function (name) {
            const texture = loadVideo.call(this, name);
            watchMovie(name, texture);
            return texture;
        };
        const newVideo = player.newVideo;
        player.newVideo = function (name, id) {
            this.loadVideo(name);
            return newVideo.call(this, name, id);
        };
        const releaseVideo = player.releaseVideo;
        player.releaseVideo = function (name) {
            const load = loadsByName.get(name);
            if (load) load.dispose();
            return releaseVideo.call(this, name);
        };
        player.playVideo = function (video) {
            SceneManager._scene._spriteset.addVideo(video);
            const source = video.texture.baseTexture.source;
            if (source.ended) source.currentTime = 0;
            start(source);
        };
        player.playVideoById = function (id) { this.playVideo(this.getVideoById(id)); };
        const stop = player.stopVideoById;
        player.stopVideoById = function (id) {
            const video = this.getVideoById(id);
            if (video) requestedVideos.delete(video.texture.baseTexture.source);
            return stop.call(this, id);
        };
        installed = true;
        sync();
    }

    window.OmoriAndroidMedia = {install, setEditing, setWindowActive};
})();
