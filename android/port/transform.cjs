'use strict';

const {adaptGameLanguage} = require('./language-data.cjs');

function replaceRequired(source, original, replacement) {
    if (!source.includes(original)) throw new Error('Android port could not locate: ' + original);
    return source.replace(original, replacement);
}

// The bundled Pixi 4 ticker supplies elapsed time in units of 1/60 s. Its
// maxFPS property is inert, so a panel refresh is not necessarily a game tick.
function adaptFrameTiming(source) {
    const start = source.indexOf('static update(deltaTime) {');
    const end = source.indexOf('static requestUpdate() {', start);
    if (start < 0 || end < 0) throw new Error('Android port could not locate the OMORI scene clock');
    return source.slice(0, start) + `static update(deltaTime) {
            const elapsed = this._elapsedTime + Math.min(deltaTime, 2);
            const steps = Math.floor(elapsed + 1e-8);
            this._elapsedTime = Math.max(0, elapsed - steps);
            if (!steps) return;
            Graphics.tickStart();
            try {
                for (let i = 0; i < steps; i++) {
                    this.updateManagers();
                    this.updateMain();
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

exports.transform = function transform(relativePath, source) {
    source = adaptGameLanguage(relativePath, source);
    if (relativePath === 'js/libs/pixi-picture.js') {
        return replaceRequired(source, 'var frame = sprite.texture.frame;',
            'var frame = sprite._omoriSampleFrame || sprite.texture.frame;');
    }
    if (relativePath === 'js/rpg_managers.js') {
        // saveGameWithoutRescue replaces this slot's preview on its next line.
        source = replaceRequired(source, 'var globalInfo = this.loadGlobalInfo() || [];',
            'var globalInfo = this.loadGlobalInfo(savefileId) || [];');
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
        source = replaceRequired(source, 'Permanent_Manager.load();',
            'OmoriPersistence.installCutscenes(Permanent_Manager);\n\tPermanent_Manager.load();');
        // The late-game letter normally appears beside the desktop executable.
        source = replaceRequired(source, 'var deskDir = `${base}`;', 'var deskDir = StorageManager.localFileDirectoryPath();');
        // Both name-entry layouts offer slash keys. Keep the letter in one file.
        return replaceRequired(source, '___for_${$gameActors.actor(8).name()}___.txt',
            '___for_${$gameActors.actor(8).name().replace(/[\\\\/\\x00-\\x1f]/g, "_")}___.txt');
    }
    if (relativePath === 'js/plugins/YIN_OmoriFixes.js') {
        // A slow or interrupted map load must not consume the one-shot resume slot.
        source = replaceRequired(source, 'StorageManager.remove(44);', '$gameTemp._consumeHangmanSave = true;');
        const save = source.indexOf('Scene_OmoriFile.prototype.saveGame = function() {');
        if (save < 0) throw new Error('Android port could not locate the save scene');
        return source.slice(0, save) + replaceRequired(source.slice(save), 'SoundManager.playBuzzer();',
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
        // Use the stock vendor icon table for browser, Android and touchscreen controllers.
        return replaceRequired(source, 'let gamepads = navigator.getGamepads();',
            'let gamepads = OmoriGamepad.getGamepads();');
    }
    if (relativePath === 'js/plugins/Omori Main Menu - Scene Options.js') {
        source = replaceRequired(source, 'let gamepad = navigator.getGamepads()[Input._lastGamepad];',
            'let gamepad = OmoriGamepad.getGamepads()[Input._lastGamepad];');
        // The desktop fullscreen workaround only applies to browser GamepadButton accessors.
        source = replaceRequired(source, 'Object.defineProperty(button, "pressed", descriptor);',
            'if (descriptor) Object.defineProperty(button, "pressed", descriptor);');
        // Accept B as a binding even for a tap shorter than one game frame.
        // A real keyboard Escape can still dismiss the prompt.
        return replaceRequired(source, "if (Input.isTriggered('cancel')) {",
            "if (!gamepadStates && Input.isTriggered('cancel')) {");
    }
    return source;
};
