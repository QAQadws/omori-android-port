'use strict';

function replaceRequired(source, original, replacement) {
    if (!source.includes(original)) throw new Error('Android port could not locate: ' + original);
    return source.replace(original, replacement);
}

exports.transform = function transform(relativePath, source) {
    if (relativePath === 'js/rpg_managers.js') {
        // A literal '%' in names such as $DW_OMORI_RUN%(8) must remain URL-encoded.
        return replaceRequired(source, 'Bitmap.load(decodeURIComponent(path))',
            "Bitmap.load(path.replace(/%2F/gi, '/'))");
    }
    if (relativePath === 'js/main.js') {
        source = replaceRequired(source, 'PluginManager.setup($plugins);',
            'OmoriAndroid.install($plugins);\nPluginManager.setup($plugins);');
        return replaceRequired(source, 'SceneManager.run(Scene_Boot);',
            'OmoriAndroid.start();\n    SceneManager.run(Scene_Boot);');
    }
    if (relativePath === 'js/plugins/GTP_OmoriFixes.js') {
        // The late-game letter normally appears beside the desktop executable.
        return replaceRequired(source, 'var deskDir = `${base}`;', 'var deskDir = StorageManager.localFileDirectoryPath();');
    }
    if (relativePath === 'js/plugins/Omori Main Menu - Scene Options.js') {
        // Accept B as a binding even for a tap shorter than one game frame.
        // A real keyboard Escape can still dismiss the prompt.
        return replaceRequired(source, "if (Input.isTriggered('cancel')) {",
            "if (!gamepadStates && Input.isTriggered('cancel')) {");
    }
    return source;
};
