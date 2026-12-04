'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {openChromium, browserTestOptions} = require('./helpers/chromium.cjs');
const {pathToFileURL} = require('node:url');
const {setTimeout: wait} = require('node:timers/promises');
const {transform} = require('../port/transform.cjs');

const fixture = pathToFileURL(path.join(__dirname, 'touch-layout.html')).href;

// A fresh Chromium profile gives this test genuine pointer capture, range inputs and localStorage.
async function openFixture(t, preload) {
    const {send, evaluate} = await openChromium(t, fixture);
    async function point(selector) {
        return evaluate('(()=>{const r=document.querySelector(' + JSON.stringify(selector) +
            ').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,width:r.width,height:r.height};})()');
    }
    async function touch(type, point) {
        const touchPoints = point ? [{id: 1, x: point.x, y: point.y}] : [];
        await send('Input.dispatchTouchEvent', {type, touchPoints});
    }
    async function tap(selector) {
        const center = await point(selector);
        assert.ok(center.width > 0, 'Control must be visible: ' + selector);
        await touch('touchStart', center);
        await touch('touchEnd');
    }
    async function resize(width, height) {
        await send('Emulation.setDeviceMetricsOverride', {width, height, deviceScaleFactor: 1, mobile: true});
        await evaluate('new Promise(requestAnimationFrame).then(()=>new Promise(requestAnimationFrame))');
    }
    async function drag(selector, dx, dy) {
        const start = await point(selector);
        await touch('touchStart', start);
        await touch('touchMove', {x: start.x + dx, y: start.y + dy});
        await touch('touchEnd');
    }
    async function sliderEnd(selector, end) {
        const slider = await point(selector);
        await touch('touchStart', {x: slider.x + end * (slider.width / 2 - 1), y: slider.y});
        await touch('touchEnd');
    }
    async function waitForControls() {
        for (let i = 0; i < 100; i++) {
            if (await evaluate('!window.beforeReload && !!document.querySelector(".layout-toggle")')) return;
            await wait(40);
        }
        throw Error('Touch controls did not load');
    }
    async function reload() {
        await evaluate('window.beforeReload = true');
        await send('Page.reload', {ignoreCache: true});
        await waitForControls();
    }
    await send('Emulation.setTouchEmulationEnabled', {enabled: true, maxTouchPoints: 2});
    if (preload) {
        await send('Page.enable');
        await send('Page.addScriptToEvaluateOnNewDocument', {source: preload});
        await reload();
    } else await waitForControls();
    return {evaluate, point, tap, resize, drag, sliderEnd, reload, send};
}

const dpad = '[data-layout-id="dpad"]';
const face = '[data-layout-id="facepad"]';
const faceButton = index => 'button[data-button="' + index + '"]';
const dpadSize = '.layout-size-dpad input';
const faceSize = '.layout-size-face input';
const opacity = '.layout-opacity input';
const readStorage = 'JSON.parse(localStorage.getItem("omori.touchLayout.v1"))';

function near(actual, expected, label) {
    assert.ok(Math.abs(actual - expected) < 1.1, label + ': expected ' + expected + ', got ' + actual);
}

test('resource errors keep Retry reachable in compact landscape, even with a long path', browserTestOptions, async t => {
    const {evaluate, resize, tap, drag} = await openFixture(t);
    const read = name => fs.readFileSync(path.join(__dirname, '../..', name), 'utf8');
    const core = transform('js/rpg_core.js', read('js/rpg_core.js'));
    const fixes = read('js/plugins/GTP_OmoriFixes.js');
    const methods = ['printLoadingError', 'eraseLoadingError', 'printError', '_createErrorPrinter', '_centerElement', '_makeErrorHtml'];
    const start = fixes.indexOf('static _updateErrorPrinter() {');
    const update = fixes.slice(start, fixes.indexOf('\n\t\t}', start) + 4)
        .replace('static _updateErrorPrinter()', 'Graphics._updateErrorPrinter = function()');
    await evaluate(`window.Graphics = {_width:640,_height:480,startLoading(){}, _applyCanvasFilter(){},_clearUpperCanvas(){}};
        window.retries = 0;
        window.OmoriLocale = {current: () => window.retryLanguage};
        window.ResourceHandler = {retry(){retries++; Graphics.eraseLoadingError();}};
        // The engine normally consumes touches whose start is inside the game canvas.
        document.addEventListener('touchstart', event => {
            if (event.target.closest('#ErrorPrinter')) event.preventDefault();
        }, {passive:false});
        ${methods.map(name => {
            const index = core.indexOf('Graphics.' + name + ' = function');
            return core.slice(index, core.indexOf('\n};', index) + 3);
        }).join('\n')}
        ${update};`);
    const pathName = 'movies/' + 'long-file-name-'.repeat(70) + '.webm';
    for (const [index, [width, height, name]] of [
        [640, 240, 'data/Map132.json'],
        [360, 150, 'data/Map132.json'],
        [320, 145, pathName]
    ].entries()) {
        await resize(width, height);
        const chinese = index !== 0;
        await evaluate(`window.retryLanguage = ${chinese ? '"sc"' : '"en"'};
            Graphics._realScale = Math.min(innerWidth/Graphics._width,innerHeight/Graphics._height);
            if (!Graphics._errorPrinter) Graphics._createErrorPrinter();
            Graphics._updateErrorPrinter();
            Graphics.printLoadingError(${JSON.stringify(name)});`);
        const geometry = await evaluate(`(() => {
            const button = document.querySelector('#ErrorPrinter button');
            const details = document.querySelector('.android-loading-error-details');
            const r = button.getBoundingClientRect();
            return {visible: r.top >= visualViewport.offsetTop && r.bottom <= visualViewport.height + visualViewport.offsetTop,
                hit: document.elementFromPoint(r.x+r.width/2,r.y+r.height/2) === button,
                height:r.height, scrollable:details.scrollHeight > details.clientHeight, message:details.innerText,
                title:details.querySelector('strong').textContent, retry:button.textContent};
        })()`);
        assert.equal(geometry.visible, true);
        assert.equal(geometry.hit, true);
        assert.ok(geometry.height >= 44);
        assert.ok(geometry.message.includes((chinese ? '无法加载：' : 'Failed to load: ') + name));
        assert.equal(geometry.title, chinese ? '加载失败' : 'Loading Error');
        assert.equal(geometry.retry, chinese ? '重试' : 'Retry');
        if (name === pathName) {
            assert.equal(geometry.scrollable, true);
            await drag('.android-loading-error-details', 0, -24);
            assert.ok(await evaluate('document.querySelector(".android-loading-error-details").scrollTop > 0'));
        }
        await tap('#ErrorPrinter button');
        assert.equal(await evaluate('retries'), index + 1);
        assert.equal(await evaluate('Graphics._errorPrinter.textContent'), '');
        if (index === 1) await tap('.visibility-toggle');
    }
    await evaluate(`Graphics.printLoadingError('a<b.ogg');
        Graphics.printError('Fatal', 'Game stopped');`);
    assert.equal(await evaluate('Graphics._errorPrinter.classList.contains("android-loading-error")'), false);
    assert.match(await evaluate('Graphics._errorPrinter.innerText'), /Fatal\nGame stopped/);
    assert.equal(await evaluate('!!Graphics._errorPrinter.querySelector("button")'), false);
});

test('short landscape viewports keep both pads, the header and layout actions reachable', browserTestOptions, async t => {
    const {evaluate, point, resize, sliderEnd, tap} = await openFixture(t);
    await resize(800, 400);
    await tap('.layout-toggle');
    await sliderEnd(faceSize, 1);
    await sliderEnd(dpadSize, 1);
    await tap('.layout-done');
    const layout = await evaluate(readStorage);
    const original = await Promise.all([point(face), point(dpad)]);
    assert.deepEqual(layout.sizes, {dpad: 150, facepad: 150});
    assert.deepEqual(layout.positions, {});

    for (const [width, height] of [[640, 240], [640, 210], [510, 160]]) {
        await resize(width, height);
        await evaluate('presses.length = 0');
        const gameplay = [0, 1, 2, 3, 4, 5, 8, 12, 13, 14, 15];
        for (const i of gameplay) {
            await tap(faceButton(i));
            assert.equal(await evaluate('OmoriControls.isEditing()'), false, `${width}x${height} button ${i}`);
        }
        assert.deepEqual(await evaluate('presses'), gameplay);
        await tap('.layout-toggle');
        const done = await point('.layout-done');
        assert.ok(done.y + done.height / 2 <= height, 'Done is fully visible');
        await tap('.layout-done');
        await tap('.visibility-toggle');
        assert.equal((await point(face)).width, 0);
        await tap('.visibility-toggle');
        assert.deepEqual(await evaluate(readStorage), layout);
    }

    await resize(800, 400);
    assert.deepEqual(await Promise.all([point(face), point(dpad)]), original);
});

test('compact touch layout keeps enlarged pads and all remapping keys independently reachable', browserTestOptions, async t => {
    const {evaluate, point, resize, sliderEnd, tap} = await openFixture(t);
    await resize(800, 400);
    await tap('.layout-toggle');
    await sliderEnd(faceSize, 1);
    await sliderEnd(dpadSize, 1);
    await tap('.layout-done');
    const saved = await evaluate(readStorage);
    const original = await Promise.all([point(face), point(dpad)]);
    assert.deepEqual(saved.sizes, {dpad: 150, facepad: 150});

    for (const [width, height, remapping] of [[320, 145, false], [400, 160, true], [360, 150, true], [320, 145, true]]) {
        await resize(width, height);
        await evaluate('OmoriControls.setRemapping(' + remapping + '); presses.length = 0');
        const indices = [3, 12, 0, 1, 2, 13, 14, 15, 4, 5, 8];
        if (remapping) indices.push(6, 7, 9, 10, 16, 17, 18);
        for (const index of indices) await tap(faceButton(index));
        assert.deepEqual(await evaluate('presses'), indices, 'touch indices at ' + width + '×' + height);

        const selectors = [face, dpad, '.control-tools', ...indices.slice(8).map(faceButton)];
        const bounds = await Promise.all(selectors.map(point));
        const [, , tools, lb, rb, view] = bounds;
        near(view.y, tools.y, 'compact top row');
        for (const shoulder of [lb, rb]) {
            near(shoulder.y - shoulder.height / 2, tools.y + tools.height / 2, 'compact shoulder row sits directly below');
        }
        for (const [i, control] of bounds.entries()) {
            assert.ok(control.x - control.width / 2 >= 0 && control.x + control.width / 2 <= width &&
                control.y - control.height / 2 >= 0 && control.y + control.height / 2 <= height, selectors[i] + ' fits');
            for (const other of bounds.slice(i + 1)) {
                assert.ok(Math.abs(control.x - other.x) >= (control.width + other.width) / 2 - .1 ||
                    Math.abs(control.y - other.y) >= (control.height + other.height) / 2 - .1, selectors[i] + ' does not overlap');
            }
        }

        const eye = await point('.visibility-toggle');
        await tap('.visibility-toggle');
        assert.equal((await point(face)).width, 0);
        assert.deepEqual(await point('.visibility-toggle'), eye, 'hide keeps reveal under the same finger');
        await tap('.visibility-toggle');
        assert.deepEqual(await evaluate(readStorage), saved);
    }
    await evaluate('OmoriControls.setRemapping(false)');
    await resize(800, 400);
    assert.deepEqual(await Promise.all([point(face), point(dpad)]), original);
});

test('custom shoulder positions stay independently tappable when a short viewport compresses them', browserTestOptions, async t => {
    const {evaluate, point, resize, tap, drag, reload} = await openFixture(t);
    const shoulder = faceButton(4), view = faceButton(8);
    await resize(800, 400);
    await tap('.layout-toggle');
    for (const [selector, y] of [[shoulder, 95], [view, 154]]) {
        const start = await point(selector);
        await drag(selector, 70 - start.x, y - start.y);
    }
    await tap('.layout-done');
    const saved = await evaluate(readStorage);
    const wide = await Promise.all([point(shoulder), point(view)]);
    near(wide[0].y, 95, 'saved shoulder position');
    near(wide[1].y, 154, 'saved View position');

    await resize(510, 160);
    await reload();
    await evaluate('presses.length = 0');
    await tap(shoulder);
    await tap(view);
    assert.deepEqual(await evaluate('presses'), [4, 8]);
    assert.deepEqual(await evaluate(readStorage), saved);

    await resize(800, 400);
    assert.deepEqual(await Promise.all([point(shoulder), point(view)]), wide);
});

test('fractional WebView edges do not snap dragged buttons back to their default positions', browserTestOptions, async t => {
    const {evaluate, point, resize, tap, drag, reload} = await openFixture(t, `
        document.addEventListener('DOMContentLoaded', () => {
            const style = document.createElement('style');
            style.textContent = \`
                #omori-controls .right-shoulder button[data-button="5"] { position: relative; top: -0.03125px; }
                #omori-controls.is-compact-layout .control-tools { right: calc(var(--compact-right) - 0.03125px); }
            \`;
            document.head.appendChild(style);
        });`);
    await resize(732, 360);
    await tap('.layout-toggle');
    const initial = await point(face);
    await drag(faceButton(0), -92, -20);
    const moved = await point(face);
    near(moved.x, initial.x - 92, 'ABXY moves despite the tiny overlap in the header');
    near(moved.y, initial.y - 20, 'the whole group moves with A');
    assert.deepEqual(await evaluate('presses'), []);
    await tap('.layout-done');
    await reload();
    assert.deepEqual(await point(face), moved);
});

test('the toolbar toggle exposes a saved shoulder covered by both toolbar positions', browserTestOptions, async t => {
    const {evaluate, point, resize, tap, drag, reload} = await openFixture(t);
    const shoulder = faceButton(4);
    const hitShoulder = async selector => {
        const {x, y} = await point(shoulder);
        return evaluate(`!!document.elementFromPoint(${x},${y}).closest(${JSON.stringify(selector)})`);
    };
    await resize(640, 300);
    await tap('.layout-toggle');
    const initial = await point(shoulder);
    await drag(shoulder, 320 - initial.x, 150 - initial.y);
    await tap('.layout-done');
    const centered = await evaluate(readStorage);
    assert.deepEqual(centered.positions['button-4'], {x: .5, y: .5});

    for (const height of [300, 240]) {
        await resize(640, height);
        await reload();
        const center = await point(shoulder);
        await tap('.layout-toggle');
        assert.equal(await hitShoulder('.layout-panel'), true);
        await tap('.layout-dock');
        assert.equal(await hitShoulder('.layout-panel'), true);

        await tap('.layout-toggle');
        assert.equal(await evaluate('OmoriControls.isEditing()'), true);
        assert.equal(await evaluate('document.querySelector(".layout-toggle").getAttribute("aria-expanded")'), 'false');
        assert.deepEqual(await point(shoulder), center);
        assert.equal(await hitShoulder(shoulder), true);
        await drag(shoulder, -125, 6);
        const moved = await point(shoulder);
        near(moved.x, center.x - 125, 'moved shoulder x');
        near(moved.y, center.y + 6, 'moved shoulder y');
        assert.deepEqual(await evaluate('presses'), []);
        assert.deepEqual(await evaluate(readStorage), centered);

        await tap('.layout-toggle');
        await tap('.layout-cancel');
        assert.deepEqual(await point(shoulder), center);
    }

    await tap('.layout-toggle');
    await tap('.layout-toggle');
    await drag(shoulder, -125, 6);
    const moved = await point(shoulder);
    await tap('.layout-toggle');
    await tap('.layout-done');
    await reload();
    assert.deepEqual(await point(shoulder), moved);
    await tap(shoulder);
    assert.deepEqual(await evaluate('presses'), [4]);
});

test('only fingers that started inside the game canvas count toward its two-finger cancel', browserTestOptions, async t => {
    const core = fs.readFileSync(path.resolve(__dirname, '../../js/rpg_core.js'), 'utf8');
    const stockTouch = core.slice(core.indexOf('function TouchInput()'), core.indexOf('function Sprite()'));
    const {evaluate, point, resize, send} = await openFixture(t, stockTouch + `
        window.Graphics = {pageToCanvasX:x=>x-133,pageToCanvasY:y=>y,
            isInsideCanvas:(x,y)=>x>=0 && x<534 && y>=0 && y<400};
        window.Utils = {isSupportPassiveEvent:()=>true};
        window.addEventListener('load',()=>TouchInput.initialize());`);
    await resize(800, 400);
    const up = await point(faceButton(12));
    const control = {id:1, x:up.x, y:up.y}, game = {id:2, x:405, y:190};
    const touch = (type, touchPoints) => send('Input.dispatchTouchEvent', {type, touchPoints});
    const events = () => evaluate('TouchInput.update(); [TouchInput.isTriggered(),TouchInput.isCancelled()]');
    await touch('touchStart', [control]);
    assert.deepEqual(await events(), [false, false]);
    await touch('touchStart', [control, game]);
    assert.deepEqual(await events(), [true, false]);
    await touch('touchEnd', []);
    const gutter = {id:1, x:40, y:160};
    await touch('touchStart', [gutter]);
    assert.deepEqual(await events(), [false, false]);
    // A finger parked on a black side bar can slide into the game while the
    // other thumb taps it. Only the second finger began a game gesture.
    gutter.x = 300;
    await touch('touchMove', [gutter]);
    await touch('touchStart', [gutter, game]);
    assert.deepEqual(await events(), [true, false]);
    await touch('touchEnd', []);
    await touch('touchStart', [game]);
    assert.deepEqual(await events(), [true, false]);
    await touch('touchStart', [game, {id:3, x:440, y:200}]);
    assert.deepEqual(await events(), [false, true]);
    await touch('touchEnd', []);
});

test('a pending resource retry does not queue taps on the game canvas', browserTestOptions, async t => {
    const core = fs.readFileSync(path.resolve(__dirname, '../../js/rpg_core.js'), 'utf8');
    const stockTouch = core.slice(core.indexOf('function TouchInput()'), core.indexOf('function Sprite()'));
    const {evaluate, resize, send} = await openFixture(t, stockTouch + `
        window.Graphics = {pageToCanvasX:x=>x,pageToCanvasY:y=>y,isInsideCanvas:()=>true};
        window.Utils = {isSupportPassiveEvent:()=>true};
        window.retryPending = true;
        window.ResourceHandler = {exists:()=>window.retryPending};
        window.addEventListener('load',()=>TouchInput.initialize());`);
    await resize(800, 400);
    const point = {id:1, x:405, y:190};
    async function tapCanvas() {
        await send('Input.dispatchTouchEvent', {type:'touchStart', touchPoints:[point]});
        await send('Input.dispatchTouchEvent', {type:'touchEnd', touchPoints:[]});
    }
    await tapCanvas();
    await evaluate('window.retryPending = false');
    assert.deepEqual(await evaluate('TouchInput.update(); [TouchInput.isTriggered(),TouchInput.isReleased()]'), [false, false]);
    await tapCanvas();
    assert.equal(await evaluate('TouchInput.update(); TouchInput.isTriggered()'), true);

    await send('Emulation.setTouchEmulationEnabled', {enabled:false});
    await evaluate('window.retryPending = true');
    const mouse = type => send('Input.dispatchMouseEvent', {type, x:point.x, y:point.y, button:'left', clickCount:1});
    await mouse('mousePressed');
    await evaluate('window.retryPending = false');
    await mouse('mouseReleased');
    assert.deepEqual(await evaluate('TouchInput.update(); [TouchInput.isTriggered(),TouchInput.isReleased()]'), [false, false]);
});

test('the face pad keeps a resting thumb out of the game until the overlay is hidden', browserTestOptions, async t => {
    const core = fs.readFileSync(path.resolve(__dirname, '../../js/rpg_core.js'), 'utf8');
    const stockTouch = core.slice(core.indexOf('function TouchInput()'), core.indexOf('function Sprite()'));
    const {evaluate, point, resize, tap, send} = await openFixture(t, stockTouch + `
        localStorage.setItem('omori.touchLayout.v1', JSON.stringify({positions:{facepad:{x:.65,y:.65}}}));
        window.Graphics = {pageToCanvasX:x=>x-80, pageToCanvasY:y=>y, isInsideCanvas:(x,y)=>x>=0 && x<480 && y>=0 && y<360};
        window.Utils = {isSupportPassiveEvent:()=>true};
        window.addEventListener('load',()=>TouchInput.initialize());`);
    await resize(640, 360);
    const {x, y} = await point(face);
    assert.ok(x > 80 && x < 560);
    const a = await point(faceButton(0));
    const finger = (px, py) => [{id:1, x:px, y:py}];
    const touch = (type, touchPoints) => send('Input.dispatchTouchEvent', {type, touchPoints});
    const state = () => evaluate('TouchInput.update(); [TouchInput.isTriggered(), TouchInput.isCancelled(), presses.slice()]');
    await touch('touchStart', finger(x, y));
    assert.deepEqual(await state(), [false, false, []]);
    await touch('touchMove', finger(a.x, a.y));
    assert.deepEqual(await state(), [false, false, [0]]);
    await touch('touchEnd', []);
    await tap('.visibility-toggle');
    await touch('touchStart', finger(x, y));
    assert.deepEqual(await state(), [true, false, [0]]);
    await touch('touchEnd', []);
});

function browserGamepad(plugins = '') {
    const root = path.resolve(__dirname, '../..');
    const core = fs.readFileSync(path.join(root, 'js/rpg_core.js'), 'utf8');
    const stockInput = core.slice(core.indexOf('function Input()'), core.indexOf('function TouchInput()'));
    const bridge = fs.readFileSync(path.join(root, 'android/port/gamepad.js'), 'utf8');
    return stockInput + `
        window.SceneManager = {};
        window.Graphics = {};
        window.ResourceHandler = {exists:()=>false};
        window.ConfigManager = {};
        window.LanguageManager = {};
        window.Bitmap = class {};
        window.Sprite_InputButton = class {};
        window.Window_OmoMenuOptionsControls = class {};
        Input.gamepadMapper[1] = 'escape';
    ` + plugins + bridge + `
        OmoriGamepad.install();
        Input.clear();
        Input._setupEventHandlers();
    `;
}

function browserKeyboard() {
    const source = fs.readFileSync(path.resolve(__dirname, '../../js/plugins/Omori Name Input.js'), 'utf8');
    return source.slice(source.indexOf('function KeyboardInput()'), source.indexOf('KeyboardInput.isCapsLockOn')) +
        'KeyboardInput.clear(); KeyboardInput._setupEventHandlers();';
}

test('held keyboard keys do not choose their own bindings or activate the restored game', browserTestOptions, async t => {
    const file = 'js/plugins/Omori Main Menu - Scene Options.js';
    const options = transform(file, fs.readFileSync(path.resolve(__dirname, '../..', file), 'utf8'));
    const start = options.indexOf('Window_OmoMenuOptionsControls.prototype.onCommandOk =');
    const end = options.indexOf('// Window_OmoMenuOptionsControls.prototype.updateCursor', start);
    assert.ok(start >= 0 && end > start);
    const {evaluate, send} = await openFixture(t);
    await evaluate(browserGamepad(browserKeyboard() + options.slice(start, end)) + `
        Array.prototype.contains = Array.prototype.includes;
        window.TouchInput = {isPressed:()=>false, isTriggered:()=>false};
        LanguageManager.getInputName = (type, code)=>String(code);
        Input.keyMapper = {16:'shift', 90:'ok'};
        window.menu = Object.assign(new Window_OmoMenuOptionsControls(), {
            _optionsList:[{keyboard:true,key:16,map:'shift'}, {}, {keyboard:true,key:90,map:'ok'}], index:()=>0,
            _keyPromptWindow:{open(){},close(){}}, refresh(){}, activate(){}, makeOptionsList(){},
            preventNumpadToDirectional:()=>false
        });
        window.frame = ()=>{Input.update(); KeyboardInput.update();};
    `);
    const key = (type, code, repeat = false) => send('Input.dispatchKeyEvent', {
        type, key: String.fromCharCode(code).toLowerCase(), code:'Key'+String.fromCharCode(code),
        windowsVirtualKeyCode:code, autoRepeat:repeat
    });
    await key('rawKeyDown', 90);
    await evaluate('frame(); menu.onCommandOk();');
    assert.equal(await evaluate('menu._waitingForInput'), true);
    await key('rawKeyDown', 90, true);
    await evaluate('frame(); menu.updateInputReplacement();');
    assert.equal(await evaluate('menu._waitingForInput'), true, 'held Z cannot choose itself');
    await key('rawKeyDown', 74);
    await evaluate('frame(); menu.updateInputReplacement();');
    assert.deepEqual(await evaluate('[menu._waitingForInput,Input.keyMapper[74],Input.keyMapper[90]]'), [false,'shift','ok']);
    await key('rawKeyDown', 74, true);
    assert.deepEqual(await evaluate("frame(); [Input.isPressed('shift'),KeyboardInput._latestEvent !== null]"), [false,false]);
    await key('keyUp', 74);
    await key('keyUp', 90);
    await key('rawKeyDown', 74);
    assert.equal(await evaluate("frame(); Input.isTriggered('shift')"), true);
});

test('a keyboard key held through window focus loss cannot retrigger until a new press', browserTestOptions, async t => {
    const {evaluate, send} = await openFixture(t);
    await evaluate(browserGamepad(browserKeyboard()) + "Input.keyMapper[90] = 'ok';");
    const key = (type, repeat = false) => send('Input.dispatchKeyEvent', {
        type, key:'z', code:'KeyZ', windowsVirtualKeyCode:90, autoRepeat:repeat
    });
    const frame = () => evaluate("Input.update(); KeyboardInput.update(); [Input.isPressed('ok'),!!KeyboardInput._latestEvent]");
    await key('rawKeyDown');
    assert.deepEqual(await frame(), [true, true]);
    await evaluate("window.dispatchEvent(new Event('blur')); window.dispatchEvent(new Event('focus'))");
    await key('rawKeyDown', true);
    assert.deepEqual(await frame(), [false, false]);
    await key('keyUp');
    await key('rawKeyDown');
    assert.deepEqual(await frame(), [true, true]);
});

test('an Android window pause clears held input even when WebView retains DOM focus', browserTestOptions, async t => {
    const {evaluate, point, send} = await openFixture(t);
    const runtime = fs.readFileSync(path.resolve(__dirname, '../port/runtime.js'), 'utf8');
    await evaluate(browserGamepad(browserKeyboard()) + `
        window.OmoriHost = {gameLanguage:()=> 'en'};
        Input.keyMapper[90] = 'ok';
    ` + runtime);
    const key = (type, repeat = false) => send('Input.dispatchKeyEvent', {
        type, key:'z', code:'KeyZ', windowsVirtualKeyCode:90, autoRepeat:repeat
    });
    const left = await point(faceButton(14));
    const right = await point(faceButton(15));
    const touch = (type, target) => send('Input.dispatchTouchEvent', {type,
        touchPoints: target ? [{id:1,x:target.x,y:target.y}] : []});
    const frame = () => evaluate("Input.update(); KeyboardInput.update(); [Input.isPressed('ok'), !!KeyboardInput._latestEvent, Input.dir4]");
    await key('rawKeyDown');
    await touch('touchStart', left);
    assert.deepEqual(await frame(), [true,true,4]);
    // MainActivity reports loss and recovery of window focus independently of WebView's DOM.
    await evaluate('OmoriGamepad.clearNativePads(); OmoriAndroid.setWindowActive(false); OmoriAndroid.setWindowActive(true)');
    await key('rawKeyDown', true);
    await touch('touchMove', right);
    assert.deepEqual(await frame(), [false,false,0]);
    await touch('touchEnd');
    await key('rawKeyDown'); // Android may have delivered the previous release to another window.
    await touch('touchStart', right);
    assert.deepEqual(await frame(), [true,true,6]);
    await key('keyUp');
    await touch('touchEnd');
});

test('a native window interruption ends the current layout gesture and keeps the editor open', browserTestOptions, async t => {
    const {evaluate, point, tap, resize, send} = await openFixture(t);
    await resize(800, 400);
    const runtime = fs.readFileSync(path.resolve(__dirname, '../port/runtime.js'), 'utf8');
    await evaluate(browserGamepad() + "window.OmoriHost={gameLanguage:()=> 'en'};" + runtime);
    const interrupt = () => evaluate('OmoriAndroid.setWindowActive(false); OmoriAndroid.setWindowActive(true)');
    const touch = (type, target) => send('Input.dispatchTouchEvent', {type,
        touchPoints:target ? [{id:1,x:target.x,y:target.y}] : []});
    await touch('touchStart', await point('.layout-toggle'));
    await interrupt();
    await touch('touchEnd');
    assert.equal(await evaluate('OmoriControls.isEditing()'), false, 'an old release cannot open settings');
    await tap('.layout-toggle');
    const slider = await point(opacity);
    await touch('touchStart', {x:slider.x - slider.width/4,y:slider.y});
    const draftOpacity = await evaluate('document.querySelector(".layout-opacity input").value');
    await interrupt();
    await evaluate('document.querySelector(".layout-opacity input").focus()');
    await send('Input.dispatchKeyEvent', {type:'rawKeyDown',key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39});
    await send('Input.dispatchKeyEvent', {type:'keyUp',key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39});
    const nextOpacity = await evaluate('document.querySelector(".layout-opacity input").value');
    assert.ok(Number(nextOpacity) > Number(draftOpacity), 'the keyboard can take over an interrupted slider');
    await touch('touchMove', {x:slider.x + slider.width/4,y:slider.y});
    await touch('touchEnd');
    assert.equal(await evaluate('document.querySelector(".layout-opacity input").value'), nextOpacity,
        'an interrupted slider retains its last chosen value');
    await send('Emulation.setTouchEmulationEnabled', {enabled:false});
    const mouse = (type, x, buttons) => send('Input.dispatchMouseEvent', {
        type,x,y:slider.y,button:type === 'mouseMoved' ? 'none' : 'left',buttons,clickCount:1
    });
    await mouse('mousePressed', slider.x, 1);
    await interrupt();
    const mouseOpacity = await evaluate('document.querySelector(".layout-opacity input").value');
    await send('Input.dispatchKeyEvent', {type:'rawKeyDown',key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39});
    await send('Input.dispatchKeyEvent', {type:'keyUp',key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39});
    const keyOpacity = await evaluate('document.querySelector(".layout-opacity input").value');
    assert.ok(Number(keyOpacity) > Number(mouseOpacity));
    await mouse('mouseMoved', slider.x + slider.width/4, 1);
    await mouse('mouseReleased', slider.x + slider.width/4, 0);
    assert.equal(await evaluate('document.querySelector(".layout-opacity input").value'), keyOpacity);
    await send('Emulation.setTouchEmulationEnabled', {enabled:true,maxTouchPoints:2});
    await tap('.layout-toggle');
    const start = await point(face);
    await touch('touchStart', start);
    await touch('touchMove', {x:start.x-20,y:start.y});
    const draft = await point(face);
    await interrupt();
    await touch('touchMove', {x:start.x-80,y:start.y});
    await touch('touchEnd');
    assert.equal(await evaluate('OmoriControls.isEditing()'), true);
    assert.deepEqual(await point(face), draft, 'previous edits stay and the old drag cannot move them');
    await tap('.layout-toggle');
    await tap('.layout-done');
    assert.equal(await evaluate('OmoriControls.isEditing()'), false);
});

test('a reloaded page consumes held Android inputs and keeps fresh edges from each controller', browserTestOptions, async t => {
    const {evaluate, reload} = await openFixture(t);
    const mask = 1 | (1 << 11), right = 1 << 15;
    const report = (id, buttons, x, previous) => evaluate(
        `OmoriGamepad.updateNativePad(${id}, 'Pad', ${buttons}, ${x}, 0, ${previous})`);
    const read = () => evaluate(`Input.update(); [Input.isPressed('ok'), Input.isPressed('cancel'),
        Input.isPressed('right'), document.querySelector('#omori-controls').classList.contains('is-collapsed')]`);
    await evaluate(browserGamepad());
    await report(11, mask, 1, 0);
    await report(12, 0, 1, 0);
    assert.deepEqual(await read(), [true, false, true, true]);

    // Locale switching destroys the document while Android retains its controller objects.
    await reload();
    await evaluate(browserGamepad());
    await report(11, mask, 1, mask | right); // onPageFinished resend, including held R3.
    await report(12, 2, 1, right); // A genuine B press arrives before this pad's resend.
    await report(12, 2, 1, 2 | right);
    assert.deepEqual(await read(), [false, true, false, true]);
    await report(11, 0, 0, mask | right);
    await report(12, 0, 0, 2 | right);
    await read();
    await report(11, mask, 1, 0);
    assert.deepEqual(await read(), [true, false, true, false]);
});

test('a fresh Android visibility shortcut works before the first resumed frame while a held snapshot stays silent', browserTestOptions, async t => {
    const {evaluate} = await openFixture(t);
    await evaluate(browserGamepad());
    const shortcut = 1 << 11;
    const report = (buttons, previous) => evaluate(`OmoriGamepad.updateNativePad(4,'Pad',${buttons},0,0,${previous})`);
    const resume = () => evaluate("window.dispatchEvent(new Event('blur')); window.dispatchEvent(new Event('focus'))");
    const hidden = () => evaluate("Input.update(); document.querySelector('#omori-controls').classList.contains('is-collapsed')");
    await hidden();
    await resume();
    await report(shortcut, shortcut);
    assert.equal(await hidden(), false, 'a pre-existing hold reported by Android cannot toggle visibility');
    await resume();
    await report(shortcut, 0);
    await report(0, shortcut);
    assert.equal(await hidden(), true, 'a real press and release after focus returned must toggle');
    assert.equal(await hidden(), true);
});

test('a fresh confirm survives a device handoff or reconnect between frames without retriggering an overlapping hold', browserTestOptions, async t => {
    const {evaluate, point, send} = await openFixture(t);
    await evaluate(browserGamepad());
    const a = await point(faceButton(0));
    const finger = down => send('Input.dispatchTouchEvent', {type:down ? 'touchStart' : 'touchEnd',
        touchPoints:down ? [{id:1,x:a.x,y:a.y}] : []});
    const pad = (id, pressed) => evaluate("OmoriGamepad.updateNativePad(" + id + ",'Controller'," + Number(pressed) + ",0,0)");
    const frame = () => evaluate("Input.update(); [Input.isPressed('ok'),Input.isTriggered('ok')]");
    await finger(true);
    assert.deepEqual(await frame(), [true,true]);
    await finger(false);
    await pad(4, true);
    assert.deepEqual(await frame(), [true,true], 'touch released before hardware confirmed');
    await evaluate('OmoriGamepad.removeNativePad(4)');
    await pad(5, true);
    assert.deepEqual(await frame(), [true,true], 'the replacement device made a new press');
    await finger(true);
    assert.deepEqual(await frame(), [true,false], 'the original controller still owns Confirm');
    await pad(5, false);
    await pad(5, true);
    assert.deepEqual(await frame(), [true,false], 'the held touch prevents another Confirm');
    await finger(false);
    await pad(5, false);
    await finger(true);
    assert.deepEqual(await frame(), [true,true], 'hardware released before touch confirmed');
    await finger(false);
    assert.deepEqual(await frame(), [false,false]);
    await evaluate("Input.keyMapper[90] = 'ok'");
    const key = (type, code = 90) => send('Input.dispatchKeyEvent', {
        type, key:String.fromCharCode(code).toLowerCase(), code:'Key'+String.fromCharCode(code), windowsVirtualKeyCode:code
    });
    await pad(5, true);
    assert.deepEqual(await frame(), [true,true]);
    await pad(5, false);
    await key('rawKeyDown');
    assert.deepEqual(await frame(), [true,true], 'hardware released before a keyboard Confirm');
    await finger(true);
    assert.deepEqual(await frame(), [true,false], 'the keyboard still owns Confirm');
    await key('keyUp');
    await finger(false);
    await key('rawKeyDown');
    assert.deepEqual(await frame(), [true,true]);
    await key('keyUp');
    await finger(true);
    assert.deepEqual(await frame(), [true,true], 'keyboard released before touch confirmed');
    await finger(false);
    await evaluate("Input.keyMapper[74] = 'ok'");
    await key('rawKeyDown');
    assert.deepEqual(await frame(), [true,true]);
    await key('rawKeyDown', 74);
    await key('keyUp');
    assert.deepEqual(await frame(), [true,false], 'a second keyboard binding still owns Confirm');
    await key('keyUp', 74);
    assert.deepEqual(await frame(), [false,false]);
});

test('keyboard activation of a focused touch button does not also invoke its gameplay key binding', browserTestOptions, async t => {
    const {evaluate, resize, send} = await openFixture(t);
    await resize(800, 400);
    await evaluate(browserGamepad() + `
        Input.keyMapper[13] = Input.keyMapper[32] = 'ok';
        document.querySelector('[data-button="1"]').focus();
    `);
    function key(type, key, code, windowsVirtualKeyCode) {
        const text = type === 'keyDown' ? (key === 'Enter' ? '\r' : key) : '';
        return send('Input.dispatchKeyEvent', {type, key, code, windowsVirtualKeyCode, text});
    }
    const read = () => evaluate("Input.update(); [Input.isPressed('ok'),Input.isPressed('cancel')]");
    await key('keyDown', 'Enter', 'Enter', 13);
    assert.deepEqual(await read(), [false, true]);
    await key('keyUp', 'Enter', 'Enter', 13);
    assert.deepEqual(await read(), [false, false]);
    await key('keyDown', ' ', 'Space', 32);
    assert.deepEqual(await read(), [false, false]);
    await key('keyUp', ' ', 'Space', 32);
    assert.deepEqual(await read(), [false, true]);
    await evaluate('document.activeElement.blur()');
    await key('keyDown', 'Enter', 'Enter', 13);
    assert.deepEqual(await read(), [true, false]);
    await key('keyUp', 'Enter', 'Enter', 13);
});

test('opening and closing the touch editor consumes held and queued controller and keyboard input', browserTestOptions, async t => {
    const {evaluate, resize, tap, send} = await openFixture(t);
    await resize(800, 400);
    await evaluate(browserGamepad() + `
        window.native = (mask, x) => OmoriGamepad.updateNativePad(23, 'Fixture pad', mask, x, 0);
        window.gameplayActions = () => {
            Input.update();
            return ['ok','right','cancel'].map(name=>Input.isPressed(name));
        };
    `);
    const sendKey = (type, key, windowsVirtualKeyCode, autoRepeat = false) =>
        send('Input.dispatchKeyEvent', {type, key, code: key, windowsVirtualKeyCode, autoRepeat});

    await evaluate('native(1, 1)');
    assert.deepEqual(await evaluate('gameplayActions()'), [true, true, false]);
    await tap('.layout-toggle');
    assert.equal(await evaluate('OmoriControls.isEditing()'), true);
    await evaluate('native(1, 1)');
    assert.deepEqual(await evaluate('gameplayActions()'), [false, false, false]);

    // A direction held inside the editor and a quick Confirm before touching Done.
    await evaluate('native(0, 0); native(1, 1); native(0, 1)');
    await tap('.layout-done');
    assert.equal(await evaluate('OmoriControls.isEditing()'), false);
    await evaluate('native(0, 1)');
    assert.deepEqual(await evaluate('gameplayActions()'), [false, false, false]);
    await evaluate('native(0, 0); native(1, 1)');
    assert.deepEqual(await evaluate('gameplayActions()'), [true, true, false]);
    await evaluate('native(0, 0)');

    await tap('.layout-toggle');
    await evaluate('native(1, 0); window.dispatchEvent(new Event("omori-back"))');
    assert.equal(await evaluate('OmoriControls.isEditing()'), false);
    assert.deepEqual(await evaluate('gameplayActions()'), [false, false, false]);
    await evaluate('native(0, 0)');

    await tap('.layout-toggle');
    await evaluate('native(1, 0)');
    await sendKey('rawKeyDown', 'Escape', 27);
    assert.equal(await evaluate('OmoriControls.isEditing()'), false);
    assert.deepEqual(await evaluate('gameplayActions()'), [false, false, false]);
    await sendKey('rawKeyDown', 'Escape', 27, true);
    assert.deepEqual(await evaluate('gameplayActions()'), [false, false, false], 'Escape repeat cannot cancel gameplay');
    await sendKey('keyUp', 'Escape', 27);
    await sendKey('rawKeyDown', 'Escape', 27);
    assert.deepEqual(await evaluate('gameplayActions()'), [false, false, true]);
    await sendKey('keyUp', 'Escape', 27);
    await evaluate('native(0, 0)');

    await sendKey('rawKeyDown', 'ArrowRight', 39);
    assert.deepEqual(await evaluate('gameplayActions()'), [false, true, false]);
    await tap('.layout-toggle');
    await tap('.layout-done');
    await sendKey('rawKeyDown', 'ArrowRight', 39, true);
    assert.deepEqual(await evaluate('gameplayActions()'), [false, false, false], 'held direction waits for release');
    await sendKey('keyUp', 'ArrowRight', 39);
    await sendKey('rawKeyDown', 'ArrowRight', 39);
    assert.deepEqual(await evaluate('gameplayActions()'), [false, true, false]);
    await sendKey('keyUp', 'ArrowRight', 39);

    await sendKey('rawKeyDown', 'Escape', 27);
    await tap('.layout-toggle');
    await sendKey('rawKeyDown', 'Escape', 27, true);
    assert.equal(await evaluate('OmoriControls.isEditing()'), true, 'held Escape cannot discard the editor');
    await sendKey('keyUp', 'Escape', 27);
    await sendKey('rawKeyDown', 'Escape', 27);
    assert.equal(await evaluate('OmoriControls.isEditing()'), false);
    await sendKey('keyUp', 'Escape', 27);
});

test('default utilities and shoulders occupy two adjacent top rows', browserTestOptions, async t => {
    const {evaluate, point, tap, resize} = await openFixture(t);
    const selectors = [faceButton(4), faceButton(5), faceButton(8), '.layout-toggle', '.visibility-toggle'];
    for (const [width, height] of [[584, 290], [640, 360], [732, 360], [1024, 600]]) {
        await resize(width, height);
        const buttons = await Promise.all(selectors.map(point));
        const [lb, rb, view, settings, eye] = buttons;
        const pads = await Promise.all([dpad, face].map(point));
        near(lb.x, width - rb.x, 'shoulder insets at ' + width);
        near(lb.y, rb.y, 'shoulder row at ' + width);
        assert.ok(view.x < width / 2 && settings.x > width / 2 && eye.x > width / 2);
        assert.ok(view.y < height / 4, 'first row stays at the top at ' + width);
        for (const utility of [view, settings, eye]) {
            near(utility.y, view.y, 'utility row at ' + width);
            near(lb.y - lb.height / 2, utility.y + utility.height / 2, 'shoulder row sits directly below at ' + width);
        }
        const targets = buttons.concat(pads);
        buttons.forEach((button, i) => {
            assert.ok(button.width >= 48 && button.height >= 48, selectors[i] + ' hit area');
            for (const other of targets.slice(i + 1)) {
                assert.ok(Math.abs(button.x - other.x) >= (button.width + other.width) / 2 - .1 ||
                    Math.abs(button.y - other.y) >= (button.height + other.height) / 2 - .1,
                selectors[i] + ' has a separate touch target at ' + width);
            }
        });
        if (width === 732) {
            const gutter = (width - height * 4 / 3) / 2;
            for (const button of [lb, view]) assert.ok(button.x + button.width / 2 <= gutter);
            for (const button of [rb, settings, eye]) assert.ok(button.x - button.width / 2 >= width - gutter);
        }
        await tap('.visibility-toggle');
        assert.equal(await evaluate(`Array.from(document.querySelectorAll('#omori-controls button'))
            .filter(button => button.getBoundingClientRect().width).length`), 1);
        assert.deepEqual(await point('.visibility-toggle'), eye, 'reveal stays under the same finger');
        await tap('.visibility-toggle');
        assert.deepEqual(await Promise.all(selectors.map(point)), buttons, 'revealing restores all controls');
    }
    for (const i of [4, 5, 8]) await tap(faceButton(i));
    assert.deepEqual(await evaluate('presses'), [4, 5, 8]);
    await resize(584, 290);
    await evaluate('OmoriControls.setRemapping(true)');
    const mappingButtons = [4, 5, 6, 7, 8, 9, 10, 16];
    assert.equal((await point(faceButton(11))).width, 0, 'R3 is reserved for visibility');
    for (const i of mappingButtons) await tap(faceButton(i));
    assert.deepEqual(await evaluate('presses'), [4, 5, 8, ...mappingButtons]);
});

test('moving View preserves the shoulder and tool positions after saving and reloading', browserTestOptions, async t => {
    const {evaluate, point, tap, resize, drag, reload} = await openFixture(t);
    await resize(732, 360);
    const view = faceButton(8);
    const fixed = [faceButton(4), faceButton(5), '.layout-toggle', '.visibility-toggle'];
    const before = await Promise.all(fixed.map(point));
    const start = await point(view);
    await tap('.layout-toggle');
    await drag(view, 72, 20);
    await tap('.layout-done');
    assert.deepEqual(Object.keys((await evaluate(readStorage)).positions), ['button-8']);
    await reload();
    const moved = await point(view);
    near(moved.x, start.x + 72, 'saved View x');
    near(moved.y, start.y + 20, 'saved View y');
    assert.deepEqual(await Promise.all(fixed.map(point)), before);
    await tap(view);
    assert.deepEqual(await evaluate('presses'), [8], 'View still reports its gamepad index');
});

test('a viewport resize keeps the layout draft and ends the drag measured in the old viewport', browserTestOptions, async t => {
    const {evaluate, point, tap, resize, send, reload} = await openFixture(t);
    await resize(800, 400);
    await tap('.layout-toggle');
    await tap('.layout-toggle');
    const touch = (type, position) => send('Input.dispatchTouchEvent', {
        type,touchPoints:position ? [{id:1,x:position.x,y:position.y}] : []
    });
    const start = await point(face);
    await touch('touchStart', start);
    await touch('touchMove', {x:430,y:220});
    await resize(640, 320);
    const resized = await point(face);
    // Android can resize a foreground WebView without cancelling its contacts.
    await touch('touchMove', {x:431,y:220});
    await touch('touchEnd');
    assert.deepEqual(await point(face), resized, 'a one-pixel move in the old gesture cannot reposition the pad');
    await touch('touchStart', resized);
    await touch('touchMove', {x:resized.x-30,y:resized.y});
    await touch('touchEnd');
    const moved = await point(face);
    near(moved.x, resized.x-30, 'fresh drag takes effect');
    await tap('.layout-toggle');
    await tap('.layout-done');
    await reload();
    assert.deepEqual(await point(face), moved, 'only the fresh drag was saved');
});

test('face buttons move as one diamond and both pad sizes persist independently', browserTestOptions, async t => {
    const {evaluate, point, tap, resize, drag, sliderEnd, reload} = await openFixture(t);
    await resize(800, 400);
    const points = () => Promise.all([0, 1, 2, 3].map(i => point(faceButton(i))));
    const initial = await points();
    const initialDpad = await point(dpad);
    const initialFace = await point(face);
    const initialLB = await point(faceButton(4));
    assert.equal(await evaluate('document.querySelectorAll(".face-pad button[data-layout-id]").length'), 0);
    await tap('.layout-toggle');
    await drag(faceButton(0), -125, -24);
    const moved = await points();
    moved.forEach((p, i) => {
        near(p.x, initial[i].x - 125, 'horizontal group drag on A');
        near(p.y, initial[i].y - 24, 'vertical group drag on A');
    });
    await drag(face, 15, -8);
    const fromCenter = await points();
    fromCenter.forEach((p, i) => {
        near(p.x, moved[i].x + 15, 'drag from the empty center');
        near(p.y, moved[i].y - 8, 'drag from the empty center');
    });
    await drag(dpad, 75, -15);
    const shoulder = await point(faceButton(4));
    await drag(faceButton(4), 225 - shoulder.x, 136 - shoulder.y);
    const movedShoulder = await point(faceButton(4));
    near(movedShoulder.x, 225, 'shoulder still moves independently');
    near(movedShoulder.y, 136, 'custom shoulder y');
    near((await point(dpad)).x, initialDpad.x + 75, 'direction pad drag');

    await sliderEnd(faceSize, -1);
    await sliderEnd(dpadSize, 1);
    near((await point(face)).width, .75 * initialFace.width, 'minimum face size');
    near((await point(dpad)).width, 1.5 * initialDpad.width, 'maximum direction pad size');
    await sliderEnd(faceSize, 1);
    near((await point(face)).width, 1.5 * initialFace.width, 'face pad size');
    near((await point(dpad)).width, 1.5 * initialDpad.width, 'direction pad unaffected');
    await sliderEnd(dpadSize, -1);
    near((await point(dpad)).width, .75 * initialDpad.width, 'direction pad size');
    const scaledGroup = await point(face);
    const scaled = await points();
    scaled.forEach((p, i) => {
        near(p.x - scaledGroup.x, 1.5 * (initial[i].x - initialFace.x), 'scaled diamond x offset');
        near(p.y - scaledGroup.y, 1.5 * (initial[i].y - initialFace.y), 'scaled diamond y offset');
        near(p.width, 1.5 * initial[i].width, 'scaled button hit area');
    });

    await sliderEnd(opacity, -1);
    assert.deepEqual(await evaluate('presses'), []);
    assert.equal(await evaluate(readStorage), null);
    await tap('.layout-done');
    const saved = await evaluate(readStorage);
    assert.deepEqual(saved.sizes, {dpad: 75, facepad: 150});
    assert.equal(saved.opacity, 0);
    assert.deepEqual(Object.keys(saved.positions).sort(), ['button-4', 'dpad', 'facepad']);
    for (const i of [0, 1, 2, 3, 12, 13, 14, 15]) await tap(faceButton(i));
    assert.deepEqual(await evaluate('presses'), [0, 1, 2, 3, 12, 13, 14, 15]);
    await tap('.layout-toggle');
    await tap('.layout-reset');
    await sliderEnd(opacity, 1);
    assert.equal(await evaluate('document.querySelector(".layout-opacity input").value'), '100');
    await tap('.layout-cancel');
    assert.deepEqual(await evaluate(readStorage), saved);
    near((await point(face)).width, scaledGroup.width, 'cancel restores size');

    await reload();
    near((await point(face)).x, scaledGroup.x, 'reloaded group position');
    near((await point(face)).width, scaledGroup.width, 'reloaded group size');
    await resize(584, 290);
    for (const group of [face, dpad]) {
        const p = await point(group);
        assert.ok(p.x - p.width / 2 >= 0 && p.x + p.width / 2 <= 584);
        assert.ok(p.y - p.width / 2 >= 0 && p.y + p.width / 2 <= 290);
    }
    await tap('.layout-toggle');
    await tap('.layout-reset');
    await tap('.layout-done');
    await resize(800, 400);
    assert.deepEqual(await evaluate(readStorage), {opacity: 65, positions: {}, sizes: {dpad: 100, facepad: 100}});
    near((await point(faceButton(0))).x, initial[0].x, 'default face position');
    near((await point(dpad)).width, initialDpad.width, 'default direction pad size');
    assert.deepEqual(await point(faceButton(4)), initialLB, 'restoring defaults moves the shoulder back to the second header row');
});

test('old single-button positions become one movable face group after a hidden startup', browserTestOptions, async t => {
    const {evaluate, point, resize, reload, tap} = await openFixture(t);
    await resize(800, 400);
    const priorFace = await point(face);
    // Simulate a pre-grouping layout: A and Y had different saved shifts, and X/B stayed at default.
    const old = await evaluate(`(() => {
        const safe = document.querySelector('.layout-safe-area').getBoundingClientRect();
        function shifted(index, dx, dy) {
            const r = document.querySelector('[data-button="' + index + '"]').getBoundingClientRect();
            return {x: (r.left + dx - safe.left) / (safe.width - r.width),
                y: (r.top + dy - safe.top) / (safe.height - r.height)};
        }
        const positions = {'button-0': shifted(0, -90, -25), 'button-3': shifted(3, -150, -55),
            'button-8': shifted(8, 12, 24)};
        const legacy = {opacity: 44, positions};
        localStorage.setItem('omori.touchLayout.v1', JSON.stringify(legacy));
        localStorage.setItem('omori.touchControlsHidden', 'true');
        return legacy;
    })()`);
    await reload();
    assert.equal((await point(face)).width, 0);
    await tap('.visibility-toggle');
    const group = await point(face);
    near(group.x, priorFace.x - 120, 'mean horizontal translation of saved face buttons');
    near(group.y, priorFace.y - 40, 'mean vertical translation of saved face buttons');
    assert.deepEqual(await evaluate(readStorage), old, 'loading alone does not overwrite user settings');
    await tap('.layout-toggle');
    await tap('.layout-done');
    const saved = await evaluate(readStorage);
    assert.equal(saved.opacity, 44);
    assert.deepEqual(saved.sizes, {dpad: 100, facepad: 100});
    assert.deepEqual(Object.keys(saved.positions).sort(), ['button-8', 'facepad']);
    assert.deepEqual(saved.positions['button-8'], old.positions['button-8']);
    await reload();
    near((await point(face)).x, group.x, 'reopening does not reapply migration');
});
