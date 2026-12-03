'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');

// Steam's Windows English 1.0.8 manifest 1684408267486790136. These let a
// copied installation verify its videos even without a local Steam library.
const releasePluginHash = 'fb4af090093a582eab3fea984c2aac8b33de65b3';
const releaseMovies = {
    'Bad End Credits Draft 4': '6d0bf93880b57bf40eabfe6b9043920838d78f5f',
    bookcase_animation_final: 'd8ba3f402564b09366eeae94ee35f5a4fa1aa947',
    end_battle_omori_is_gone: 'f85519da709d33f794f2d9924e2582c6d017dfc3',
    end_battle_player_is_gone: '44db9cae8adb7a78b1fac4311fd4a1c20f2a32b5',
    final_duet: '769aaa9a8f685e3d95ebc8cbf05499fc055eeb83',
    'Good End Credits Draft 5': '4e3738185db1c510fc506977a9bf05cca68bb1c4',
    'Neutral End Credits Draft 2': '9a6ddfa58b281ffc98e3c80347a37d60ff0bfad4',
    omori_origin: '4098d7d295b572e1e3896c0033a6031737ea73e0',
    omori_saves_player: '785d5735dea1518c313c04a61121c77ff7958f37',
    player_keeps_going: '25d989609d12e5c3bc48bc80a609d8bcb1cc8069',
    player_wakes_up_hospital: '2a85b21470db606b946353fd4f4ba720630cc85c',
    secret_ending: 'f1894366f9236ff2d4515dfd26c7ed51dc584f67',
    something_alone: '5ae190e11c55c75e3f57dc77b8751777e49a719c',
    trueform_final: 'a3337eda0e576cf479950ebaf4cca46d75d5fe00',
    whitespace_something: 'a83ba9ebedf99508ec6ebba47931e295dfbe00e6',
    ws_laptop: '3c5614e1ee79924f65b3323af61fdcd3190c9343'
};

// The depot manifest's first framed protobuf contains repeated file mappings.
// Only its length-delimited filenames and content digests are needed here.
function* byteFields(data) {
    let position = 0;
    function integer() {
        let result = 0, scale = 1;
        for (let i = 0; i < 10 && position < data.length; i++) {
            const b = data[position++];
            result += (b & 127) * scale;
            if (b < 128) return result;
            scale *= 128;
        }
        throw Error('Invalid Steam manifest integer');
    }
    while (position < data.length) {
        const key = integer(), wire = key % 8;
        if (wire === 0) { integer(); continue; }
        if (![1, 2, 5].includes(wire)) throw Error('Unsupported Steam manifest field');
        const size = wire === 2 ? integer() : wire === 1 ? 8 : 4;
        if (!Number.isSafeInteger(size) || size > data.length - position) throw Error('Truncated Steam manifest field');
        const value = data.subarray(position, position + size);
        position += size;
        if (wire === 2) yield [Math.floor(key / 8), value];
    }
}

function manifestHashes(file, usesFile) {
    const data = fs.readFileSync(file);
    if (data.length < 8 || data.readUInt32LE(0) !== 0x71f617d0) throw Error('Invalid Steam depot manifest: ' + file);
    const length = data.readUInt32LE(4);
    if (length > data.length - 8) throw Error('Truncated Steam depot manifest: ' + file);
    const hashes = new Map();
    for (const [key, entry] of byteFields(data.subarray(8, 8 + length))) {
        if (key !== 1) continue;
        let name, digest;
        for (const [field, value] of byteFields(entry)) {
            if (field === 1) name = value.toString().replace(/\\/g, '/');
            if (field === 5) digest = value;
        }
        if (!name?.startsWith('www/') || digest?.length !== 20) continue;
        const relative = name.slice(4);
        if (path.posix.normalize(relative) !== relative || /(^|\/)(\.|\.\.)(\/|$)|^\/|:/.test(relative)) continue;
        if (usesFile(relative)) hashes.set(relative, digest.toString('hex'));
    }
    return hashes;
}

function findManifest(source, pluginHash) {
    let library = source;
    while (path.basename(library).toLowerCase() !== 'steamapps') {
        const parent = path.dirname(library);
        if (parent === library) return;
        library = parent;
    }
    const relative = path.relative(library, source).split(path.sep).join('/');
    const acf = path.join(library, 'appmanifest_1150690.acf');
    const install = fs.existsSync(acf) ? fs.readFileSync(acf, 'utf8') : '';
    let id;
    if (/^common\/[^/]+\/www$/i.test(relative)) {
        id = /"1150694"\s*\{\s*"manifest"\s*"(\d+)"/.exec(install)?.[1];
    } else if (/^content\/app_1150690\/depot_1150694\/www$/i.test(relative) && pluginHash === releasePluginHash) {
        id = '1684408267486790136';
    }
    if (!id) return;
    const launcher = /"LauncherPath"\s*"([^"]+)"/.exec(install)?.[1].replace(/\\\\/g, '\\');
    const roots = [path.dirname(library)];
    if (launcher && path.isAbsolute(launcher)) roots.push(path.dirname(launcher));
    return roots.map(root => path.join(root, 'depotcache', '1150694_' + id + '.manifest')).find(fs.existsSync);
}

function verifyEnglishSource(source, usesFile) {
    const pluginHash = createHash('sha1').update(fs.readFileSync(path.join(source, 'js/plugins.js'))).digest('hex');
    const file = findManifest(source, pluginHash);
    let hashes = file ? manifestHashes(file, usesFile) : new Map();
    // Steam can cache a manifest whose filenames are still encrypted.
    if (!hashes.has('js/plugins.js') && pluginHash === releasePluginHash) {
        hashes = new Map(Object.entries(releaseMovies).map(([name, hash]) => ['movies/' + name + '.webm', hash]));
    }
    const block = Buffer.allocUnsafe(256 * 1024);
    for (const [relative, expected] of hashes) {
        const fd = fs.openSync(path.join(source, relative), 'r');
        const hash = createHash('sha1');
        try {
            let count;
            while ((count = fs.readSync(fd, block, 0, block.length, null))) hash.update(block.subarray(0, count));
        } finally { fs.closeSync(fd); }
        if (hash.digest('hex') !== expected) throw Error('English Steam asset checksum mismatch: ' + relative);
    }
    return hashes.size;
}

module.exports = {verifyEnglishSource};
