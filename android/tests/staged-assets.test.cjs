'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const assets = path.join(__dirname, '../build/generated/omori/assets');
const index = path.join(assets, 'paths.json');
const skip = !fs.existsSync(index) && 'Run prepareOmoriGame to check the APK asset tree';

test('all packaged map transfers, external tilesets and bilingual atlas frames resolve', {skip}, () => {
    const paths = JSON.parse(fs.readFileSync(index));
    const canonical = new Map(paths.map(name => [name.toLowerCase(), name]));
    assert.equal(canonical.size, paths.length, 'ambiguous case-insensitive paths');
    const game = path.join(assets, 'game');
    function asset(name) {
        const actual = canonical.get(name.toLowerCase());
        assert.ok(actual, 'Missing packaged asset ' + name);
        return path.join(game, actual);
    }
    const cache = new Map();
    function json(name) {
        if (!cache.has(name)) cache.set(name, JSON.parse(fs.readFileSync(asset(name))));
        return cache.get(name);
    }
    function tiled(id) {
        const name = 'maps/map' + id + '.json';
        asset(name);
        return name;
    }
    function checkTransfers(commands) {
        for (const {code, parameters} of commands) {
            if (code === 201 && parameters[0] === 0) tiled(parameters[1]);
        }
    }
    tiled(json('data/System.json').startMapId);
    for (const info of json('data/MapInfos.json').filter(Boolean)) {
        const map = json('data/Map' + String(info.id).padStart(3, '0') + '.json');
        for (const event of map.events.filter(Boolean)) {
            for (const page of event.pages) checkTransfers(page.list);
        }
    }
    for (const event of json('data/CommonEvents.json').filter(Boolean)) checkTransfers(event.list);
    const troops = json('data/Troops.json');
    for (const troop of troops.filter(Boolean)) {
        for (const page of troop.pages) checkTransfers(page.list);
    }
    const finale = troops[891].pages[8].list;
    assert.match(finale[12].parameters[0], /^Wait for Condition !AudioManager\._bgmBuffer \|\| /);
    assert.match(finale[16].parameters[0], /^Wait for Condition !AudioManager\._bgsBuffer \|\| /);
    for (const [name, event, page] of [['Map005.json', 128, 0], ['Map088.json', 6, 5]]) {
        const list = json('data/' + name).events[event].pages[page].list;
        assert.deepEqual(list.slice(6, 10).map(command => command.code), [355, 655, 250, 223]);
        assert.deepEqual(list[8].parameters[0], {name: 'SE_something_disappears', volume: 100, pitch: 100, pan: 0});
    }
    for (const name of paths.filter(name => /^maps\/map\d+\.json$/i.test(name))) {
        const map = json(name);
        for (const item of map.tilesets) {
            const tileset = item.source ? json('maps/' + path.posix.basename(item.source)) : item;
            if (tileset.image) asset('img/tilesets/' + path.posix.basename(tileset.image));
        }
        for (const layer of map.layers) {
            if (layer.visible && layer.image) asset(path.posix.join('maps', layer.image));
        }
    }
    const dimensions = new Map();
    function atlasSize(file) {
        if (!dimensions.has(file)) {
            const buffer = Buffer.alloc(24);
            const fd = fs.openSync(file, 'r');
            try { fs.readSync(fd, buffer); } finally { fs.closeSync(fd); }
            assert.equal(buffer.toString('ascii', 1, 4), 'PNG');
            dimensions.set(file, {width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20)});
        }
        return dimensions.get(file);
    }
    for (const locale of ['', 'locale/en/']) {
        const metadata = 'data/Atlas.yaml';
        const atlas = json(canonical.has((locale + metadata).toLowerCase()) ? locale + metadata : metadata);
        for (const [name, {atlasName, sourceRect}] of Object.entries(atlas.source)) {
            const sheet = 'img/atlases/' + atlasName + '.png';
            const size = atlasSize(asset(canonical.has((locale + sheet).toLowerCase()) ? locale + sheet : sheet));
            // Both original releases contain this unused frame below the sheet.
            // The live boss command uses PartyCommands_FinalBattle instead.
            if (name === 'img/system/party_command_boss.png') continue;
            assert.ok(sourceRect.x >= 0 && sourceRect.y >= 0 && sourceRect.x + sourceRect.width <= size.width &&
                sourceRect.y + sourceRect.height <= size.height, 'Frame outside atlas: ' + name);
        }
    }
    asset('audio/bgm/xx_fish_song.ogg');
    asset('audio/se/[SE]munch.ogg');
});
