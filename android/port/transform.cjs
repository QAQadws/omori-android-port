'use strict';

const {adaptGameLanguage} = require('./language-data.cjs');

function replaceRequired(source, original, replacement) {
    if (!source.includes(original)) throw new Error('Android port could not locate: ' + original);
    return source.replace(original, replacement);
}

exports.transform = function transform(relativePath, source) {
    source = adaptGameLanguage(relativePath, source);
    if (relativePath === 'js/rpg_managers.js') {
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
        source = replaceRequired(source, 'Permanent_Manager.load();',
            'OmoriPersistence.installCutscenes(Permanent_Manager);\n\tPermanent_Manager.load();');
        // The late-game letter normally appears beside the desktop executable.
        source = replaceRequired(source, 'var deskDir = `${base}`;', 'var deskDir = StorageManager.localFileDirectoryPath();');
        // Both name-entry layouts offer slash keys. Keep the letter in one file.
        return replaceRequired(source, '___for_${$gameActors.actor(8).name()}___.txt',
            '___for_${$gameActors.actor(8).name().replace(/[\\\\/\\x00-\\x1f]/g, "_")}___.txt');
    }
    if (relativePath === 'js/plugins/YIN_OmoriFixes.js') {
        const save = source.indexOf('Scene_OmoriFile.prototype.saveGame = function() {');
        if (save < 0) throw new Error('Android port could not locate the save scene');
        return source.slice(0, save) + replaceRequired(source.slice(save), 'SoundManager.playBuzzer();',
            'this._waitingWindow.clear();\n    SoundManager.playBuzzer();');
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
