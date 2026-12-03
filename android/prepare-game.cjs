// Stage the playable assets for Android without changing the desktop MV project.
const fs = require('node:fs');
const path = require('node:path');
const yaml = require('../js/libs/js-yaml-master');
const { transform } = require('./port/transform.cjs');

const project = path.dirname(__dirname);
const generated = path.resolve(process.argv[2]);
const game = path.join(generated, 'assets', 'game');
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
    } else if (relative.startsWith('js/') && relative.endsWith('.js')) {
        writeText(target, transform(relative, fs.readFileSync(source, 'utf8')));
    } else if (relative === 'index.html') {
        const desktop = fs.readFileSync(source, 'utf8');
        const mobile = desktop
            .replace(/(<meta name="viewport" content=")[^"]+/, '$1width=device-width, initial-scale=1, viewport-fit=cover, user-scalable=no')
            .replace('</head>', '    <link rel="stylesheet" href="port/controls.css">\n</head>')
            .replace(/(\s*<script[^>]*src="js\/libs\/pixi.js")/, '\n    <script src="port/runtime.js"></script>$1')
            .replace(/(\s*<script[^>]*src="js\/main.js")/, '\n    <script src="port/gamepad.js"></script>\n    <script src="port/controls-layout.js"></script>\n    <script src="port/controls.js"></script>$1');
        for (const needed of ['port/runtime.js', 'port/gamepad.js', 'port/controls-layout.js', 'port/controls.js', 'viewport-fit=cover']) {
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
        stage(source, relative);
    });
}
stage(path.join(project, 'index.html'), 'index.html');
for (const name of ['runtime.js', 'gamepad.js', 'controls-layout.js', 'controls.js', 'controls.css']) {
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
console.log('Prepared ' + files.size + ' Android game assets.');
