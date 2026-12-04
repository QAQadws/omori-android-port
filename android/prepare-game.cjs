// Stage the playable assets for Android without changing the desktop MV project.
const fs = require('node:fs');
const path = require('node:path');
const yaml = require('../js/libs/js-yaml-master');
const { transform } = require('./port/transform.cjs');
const { stageEnglishText } = require('./port/language-data.cjs');
const { stageEnglishAssets } = require('./locale-assets.cjs');

const project = path.dirname(__dirname);
const generated = path.resolve(process.argv[2]);
const game = path.join(generated, 'assets', 'game');
const englishSource = process.env.OMORI_ENGLISH_ROOT
    ? path.resolve(process.env.OMORI_ENGLISH_ROOT) : path.join(__dirname, 'locales-src', 'en');
const portScripts = ['gamepad.js', 'controls-layout.js', 'controls.js', 'language-game.js', 'language-menu.js', 'large-pictures.js', 'persistence.js', 'media.js'];
const extensions = {
    audio: ['.ogg', '.m4a'], data: ['.json', '.yaml'], fonts: ['.ttf', '.otf', '.css'],
    icon: ['.png'], img: ['.png', '.jpg', '.json', '.yaml'], js: ['.js'],
    languages: ['.yaml'], maps: ['.json'], movies: ['.webm', '.mp4']
};
const files = new Set();

function walk(directory, visit) {
    for (const entry of fs.readdirSync(directory, {withFileTypes: true})) {
        const name = path.join(directory, entry.name);
        if (entry.isDirectory()) walk(name, visit);
        else if (entry.isFile()) visit(name);
    }
}

function writeText(target, text) {
    if (fs.existsSync(target) && fs.readFileSync(target, 'utf8') === text) return;
    fs.writeFileSync(target, text);
}

function copyAsset(source, target) {
    const stat = fs.statSync(source);
    const prior = fs.statSync(target, {throwIfNoEntry: false});
    if (prior && stat.size === prior.size && Math.abs(stat.mtimeMs - prior.mtimeMs) < 1) return;
    fs.copyFileSync(source, target);
    fs.utimesSync(target, stat.atimeMs / 1000, stat.mtimeMs / 1000);
}

function stage(source, relative) {
    const target = path.join(game, relative);
    files.add(relative);
    fs.mkdirSync(path.dirname(target), {recursive: true});
    if (relative.endsWith('.yaml')) {
        const data = yaml.safeLoad(fs.readFileSync(source, 'utf8'));
        writeText(target, JSON.stringify(data === undefined ? null : data));
    } else if (relative === 'data/Skills.json' || relative === 'data/Troops.json' ||
            ['data/Map005.json', 'data/Map088.json', 'data/Map132.json', 'data/Map328.json'].includes(relative) ||
            (relative.startsWith('js/') && relative.endsWith('.js'))) {
        writeText(target, transform(relative, fs.readFileSync(source, 'utf8')));
    } else if (relative === 'index.html') {
        const desktop = fs.readFileSync(source, 'utf8');
        const mobile = desktop
            .replace(/(<meta name="viewport" content=")[^"]+/, '$1width=device-width, initial-scale=1, viewport-fit=cover, user-scalable=no')
            .replace('</head>', '    <link rel="stylesheet" href="port/controls.css">\n</head>')
            .replace(/(\s*<script[^>]*src="js\/libs\/pixi.js")/, '\n    <script src="port/runtime.js"></script>$1')
            .replace(/(\s*<script[^>]*src="js\/main.js")/, portScripts.map(name => '\n    <script src="port/' + name + '"></script>').join('') + '$1');
        for (const needed of ['port/runtime.js', ...portScripts.map(name => 'port/' + name), 'viewport-fit=cover']) {
            if (!mobile.includes(needed)) throw new Error('Cannot adapt index.html: ' + needed);
        }
        writeText(target, mobile);
    } else {
        copyAsset(source, target);
    }
}

for (const [directory, types] of Object.entries(extensions)) {
    walk(path.join(project, directory), source => {
        if (!types.includes(path.extname(source).toLowerCase())) return;
        const relative = path.relative(project, source).split(path.sep).join('/');
        if (relative.startsWith('js/libs/js-yaml-master/') || relative === 'js/libs/greenworks.js') return;
        if (relative.startsWith('languages/en/')) return; // Merged with the active game's text schema below.
        stage(source, relative);
    });
}
// Map005 plays the singing bass as looping BGM. The Chinese release ships
// the very same recording in ME/SE; the English release also has the BGM.
// Animation 998 uses the earlier spelling of the packaged munch effect.
for (const [requested, source] of [
    ['audio/bgm/xx_fish_song.ogg', 'audio/me/xx_fish_song.ogg'],
    ['audio/se/[SE]munch.ogg', 'audio/se/SE_munch.ogg']
]) {
    if (!files.has(requested) && files.has(source)) stage(path.join(project, source), requested);
}
if (process.env.OMORI_ENGLISH_ROOT && !fs.existsSync(englishSource)) {
    throw new Error('Cannot find OMORI_ENGLISH_ROOT: ' + englishSource);
}
fs.mkdirSync(path.join(game, 'languages', 'en'), {recursive: true});
const englishText = path.join(englishSource, 'languages', 'en');
stageEnglishText(project, (basename, data) => {
    const relative = 'languages/en/' + basename;
    files.add(relative);
    writeText(path.join(game, relative), JSON.stringify(data));
}, fs.existsSync(englishText) ? englishText : undefined);
const variants = stageEnglishAssets({project, game, files, source: englishSource});
stage(path.join(project, 'index.html'), 'index.html');
for (const name of ['runtime.js', ...portScripts, 'controls.css']) {
    stage(path.join(__dirname, 'port', name), 'port/' + name);
}
// Drop removed or renamed assets from earlier builds so the lookup index matches the APK.
walk(game, name => {
    if (!files.has(path.relative(game, name).split(path.sep).join('/'))) fs.unlinkSync(name);
});
writeText(path.join(generated, 'assets', 'paths.json'), JSON.stringify([...files].sort()));
const drawable = path.join(generated, 'res', 'drawable-nodpi');
fs.mkdirSync(drawable, {recursive: true});
copyAsset(path.join(project, 'icon', 'icon.png'), path.join(drawable, 'omori_icon.png'));
console.log('Prepared ' + files.size + ' Android game assets (' + variants.length + ' English overrides).');
