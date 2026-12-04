'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {spawn} = require('node:child_process');
const {setTimeout: wait} = require('node:timers/promises');

const browserPath = [
    process.env.OMORI_TEST_BROWSER,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/chromium', '/usr/bin/google-chrome',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
].find(candidate => candidate && fs.existsSync(candidate));

const browserTestOptions = {
    skip: !browserPath || typeof WebSocket === 'undefined' ? 'Requires Chromium and Node.js 22 or newer' : false,
    timeout: 25000
};

async function openChromium(t, fixture, renderFlags = ['--disable-gpu']) {
    const tmp = fs.realpathSync(os.tmpdir());
    const profile = fs.mkdtempSync(path.join(tmp, 'omori-browser-test-'));
    const browser = spawn(browserPath, ['--headless=new', ...renderFlags, '--disable-extensions',
        '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0',
        '--user-data-dir=' + profile, fixture], {windowsHide: true, stdio: 'ignore'});
    const exit = new Promise(resolve => browser.once('exit', resolve));
    let socket;
    t.after(async () => {
        if (socket?.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({id: 0, method: 'Browser.close'}));
            await Promise.race([exit, wait(1500)]);
            socket.close();
        }
        if (browser.exitCode === null && browser.signalCode === null) {
            browser.kill();
            await exit;
        }
        if (path.dirname(fs.realpathSync(profile)) === tmp) {
            fs.rmSync(profile, {recursive: true, force: true, maxRetries: 4, retryDelay: 150});
        }
    });
    const address = path.join(profile, 'DevToolsActivePort');
    for (let i = 0; i < 150 && !fs.existsSync(address) && browser.exitCode === null; i++) await wait(60);
    const port = fs.readFileSync(address, 'utf8').split(/\r?\n/)[0];
    const tabs = await fetch('http://127.0.0.1:' + port + '/json/list').then(r => r.json());
    socket = new WebSocket(tabs.find(tab => tab.url === fixture).webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
        socket.onopen = resolve;
        socket.onerror = reject;
    });
    const pending = new Map();
    let id = 0;
    socket.onmessage = ({data}) => {
        const reply = JSON.parse(data);
        if (!pending.has(reply.id)) return;
        const {resolve, reject} = pending.get(reply.id);
        pending.delete(reply.id);
        if (reply.error) reject(Error(reply.error.message));
        else resolve(reply.result);
    };
    function send(method, params = {}) {
        return new Promise((resolve, reject) => {
            pending.set(++id, {resolve, reject});
            socket.send(JSON.stringify({id, method, params}));
        });
    }
    async function evaluate(expression) {
        const result = await send('Runtime.evaluate', {expression, returnByValue: true, awaitPromise: true});
        if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
        return result.result.value;
    }
    return {send, evaluate};
}

module.exports = {browserTestOptions, openChromium};
