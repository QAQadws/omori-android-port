'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const {spawnSync} = require('node:child_process');
const {transform} = require('../port/transform.cjs');

const root = path.resolve(__dirname, '../..');
const desktop = path.join(root, 'OMORI.exe');

test('the bundled older Chromium parses the game and operates touch controls without CSS clamp', {
    skip: process.platform !== 'win32' || !fs.existsSync(desktop)
}, t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omori-old-chromium-'));
    t.after(() => fs.rmSync(dir, {recursive: true, force: true, maxRetries: 5, retryDelay: 200}));
    // Isolate the engine from the desktop game's package, assets, saves and profile.
    for (const entry of fs.readdirSync(root)) {
        if (/\.(dll|pak|dat|bin)$/i.test(entry) || entry === 'OMORI.exe' || entry === 'locales') {
            fs.cpSync(path.join(root, entry), path.join(dir, entry), {recursive: true});
        }
    }
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
        name: 'omori-webview-fixture', main: 'tests/fixture.html',
        window: {show: false, width: 732, height: 412}
    }));
    fs.mkdirSync(path.join(dir, 'tests'));
    const result = path.join(dir, 'result.json');
    const port = path.join(root, 'android/port');
    fs.cpSync(port, path.join(dir, 'port'), {recursive: true, filter: file => !file.endsWith('.cjs')});
    const read = file => fs.readFileSync(path.join(root, file), 'utf8');
    const engine = [...read('index.html').matchAll(/<script[^>]*src="([^"]+)"/g)].map(match => match[1]);
    const plugins = vm.runInNewContext(read('js/plugins.js') + '; $plugins');
    const active = plugins.filter(p => p.status && !['Dev', 'AudioStreaming', 'OggOnly'].includes(p.name));
    const sources = [...new Set(engine.concat(active.map(p => 'js/plugins/' + p.name + '.js'),
        fs.readdirSync(port).filter(f => f.endsWith('.js')).map(f => 'android/port/' + f)))];
    const bundle = path.join(dir, 'sources.json');
    fs.writeFileSync(bundle, JSON.stringify(sources.map(file => [file, transform(file, read(file))])));
    const probe = `
        window.addEventListener('load', function () {
            const fs = require('fs');
            const result = {errors: [], chromium: process.versions.chromium};
            try {
                for (const item of JSON.parse(fs.readFileSync(${JSON.stringify(bundle)}, 'utf8'))) {
                    try { new Function(item[1]); } catch (error) { result.errors.push(item[0] + ': ' + error.message); }
                }
                result.clamp = CSS.supports('width', 'clamp(1px, 2px, 3px)');
                function rect(selector) {
                    const r = document.querySelector(selector).getBoundingClientRect();
                    return [r.left, r.top, r.width, r.height];
                }
                result.pad = rect('.direction-pad');
                result.face = rect('.face-pad');
                result.button = rect('[data-button="0"]');
                result.safe = rect('.layout-safe-area');
                document.querySelector('[data-button="0"]').click();
                result.presses = presses;
                document.querySelector('.layout-toggle').click();
                result.editing = OmoriControls.isEditing();
                result.panel = rect('.layout-panel');
                document.querySelector('.layout-done').click();
                document.querySelector('.visibility-toggle').click();
                result.hidden = rect('.direction-pad')[2] === 0 && rect('.visibility-toggle')[2] > 0;
            } catch (e) { result.errors.push(e.stack); }
            fs.writeFileSync(${JSON.stringify(result)}, JSON.stringify(result));
            nw.App.quit();
        });`;
    fs.writeFileSync(path.join(dir, 'tests/fixture.html'),
        read('android/tests/touch-layout.html') + '<script>' + probe + '</script>');
    const run = spawnSync(path.join(dir, 'OMORI.exe'), ['--disable-gpu', '--no-first-run',
        '--user-data-dir=' + path.join(dir, 'profile')], {cwd: dir, windowsHide: true, timeout: 25000});
    if (run.error) throw run.error;
    assert.ok(fs.existsSync(result), 'Legacy browser did not complete the probe: ' + run.stderr);
    const report = JSON.parse(fs.readFileSync(result));
    t.diagnostic('Chromium ' + report.chromium);
    assert.deepEqual(report.errors, []);
    assert.equal(report.clamp, false);
    assert.ok(report.pad[2] >= 100 && report.face[2] >= 100 && report.face[0] > report.pad[0] + report.pad[2]);
    assert.ok(report.safe[2] >= 500 && report.safe[3] >= 250);
    assert.ok(report.button[2] >= 35 && report.button[3] >= 35);
    assert.deepEqual(report.presses, [0]);
    assert.equal(report.editing, true);
    assert.ok(report.panel[2] >= 200 && report.panel[3] >= 100);
    assert.equal(report.hidden, true);
});
