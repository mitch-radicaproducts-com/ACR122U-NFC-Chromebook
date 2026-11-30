import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const READER = 'ACS ACR122U PICC Interface 00 00';

function findChrome() {
    // Branded Chrome ignores --load-extension. Chrome for Testing still loads it.
    const candidates = [
        process.env.CHROME_PATH,
        '/tmp/chrome-for-testing/chrome-linux64/chrome',
    ];
    return candidates.find((candidate) => candidate && fs.existsSync(candidate)) || '';
}

function listen(server, port = 0) {
    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => resolve(server.address().port));
    });
}

function close(server) {
    return new Promise((resolve) => server.close(() => resolve()));
}

async function waitFor(predicate, timeoutMs, label) {
    const started = Date.now();
    let lastError = '';
    while (Date.now() - started < timeoutMs) {
        try {
            if (await predicate()) return;
        } catch (error) {
            lastError = error instanceof Error ? error.message : String(error);
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`timed out waiting for ${label}${lastError ? `\n${lastError}` : ''}`);
}

test('Chrome delivers a tag, a removal, and a stopped bridge to the top window', {timeout: 90000}, async (t) => {
    const chromeBin = findChrome();
    if (!chromeBin) {
        t.skip('Set CHROME_PATH to Chrome for Testing. Branded Chrome ignores --load-extension.');
        return;
    }

    let current = {state: 'tag', detail: READER, uid: '04a1b2', text: 'R-0653-B1'};
    let seen = [];
    const status = http.createServer((request, response) => {
        if (request.url !== '/status') {
            response.writeHead(404);
            response.end();
            return;
        }
        response.writeHead(200, {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store',
            'Access-Control-Allow-Origin': '*',
        });
        response.end(JSON.stringify(current));
    });
    const page = http.createServer((request, response) => {
        if (request.method === 'POST' && request.url === '/result') {
            const chunks = [];
            request.on('data', (chunk) => chunks.push(chunk));
            request.on('end', () => {
                try {
                    seen = JSON.parse(Buffer.concat(chunks).toString() || '[]');
                } catch {
                    seen = [];
                }
                response.writeHead(204);
                response.end();
            });
            return;
        }
        const name = request.url === '/iframe.html' ? 'iframe.html' : 'top.html';
        response.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'});
        response.end(fs.readFileSync(path.join(root, 'test/fixtures', name)));
    });

    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'nfc-chrome-'));
    const extensionDir = path.join(work, 'extension');
    let chrome = null;
    let chromeLog = '';
    try {
        await listen(status, 17341);
        const pagePort = await listen(page);
        fs.cpSync(path.join(root, 'extension'), extensionDir, {recursive: true});
        const manifest = JSON.parse(fs.readFileSync(path.join(extensionDir, 'manifest.json'), 'utf8'));
        manifest.content_scripts[0].matches.push(`http://127.0.0.1:${pagePort}/*`);
        fs.writeFileSync(path.join(extensionDir, 'manifest.json'), JSON.stringify(manifest, null, 2));

        chrome = spawn(chromeBin, [
            '--headless=new',
            '--no-sandbox',
            '--disable-gpu',
            '--disable-dev-shm-usage',
            '--no-first-run',
            '--no-default-browser-check',
            '--disable-sync',
            '--disable-background-networking',
            '--disable-component-update',
            '--disable-features=DisableLoadExtensionCommandLineSwitch',
            '--enable-logging=stderr',
            `--user-data-dir=${path.join(work, 'profile')}`,
            `--load-extension=${extensionDir}`,
            `http://127.0.0.1:${pagePort}/top.html`,
        ], {detached: true, stdio: ['ignore', 'pipe', 'pipe']});
        chrome.stdout.on('data', (chunk) => {
            chromeLog += chunk;
        });
        chrome.stderr.on('data', (chunk) => {
            chromeLog += chunk;
        });

        await waitFor(
            () => seen.some((item) => item.state === 'tag' && item.uid === '04a1b2' && item.text === 'R-0653-B1' && item.detail === READER),
            30000,
            `tag message\n${chromeLog.slice(-4000)}`,
        );
        current = {state: 'on', detail: READER, uid: '', text: ''};
        const tagAt = seen.findIndex((item) => item.state === 'tag' && item.text === 'R-0653-B1');
        await waitFor(
            () => seen.some((item, index) => index > tagAt && item.state === 'on' && item.uid === '' && item.text === '' && item.detail === READER),
            8000,
            'card removal',
        );
        await close(status);
        const onAt = seen.findIndex((item, index) => index > tagAt && item.state === 'on' && item.uid === '');
        await waitFor(
            () => seen.some((item, index) => index > onAt && item.state === 'off' && item.uid === '' && item.text === '' && item.detail === 'The reader bridge is not running.'),
            8000,
            'stopped bridge',
        );
    } finally {
        if (chrome) {
            try {
                process.kill(-chrome.pid, 'SIGKILL');
            } catch {
                chrome.kill('SIGKILL');
            }
        }
        await close(page);
        if (status.listening) await close(status);
    }
});

function cdpCall(wsUrl, method, params = {}) {
    return new Promise((resolve, reject) => {
        const ws = new WebSocket(wsUrl);
        const timer = setTimeout(() => {
            ws.close();
            reject(new Error(`CDP timeout for ${method}`));
        }, 8000);
        ws.addEventListener('error', (error) => {
            clearTimeout(timer);
            reject(error);
        });
        ws.addEventListener('open', () => {
            ws.send(JSON.stringify({id: 1, method, params}));
        });
        ws.addEventListener('message', (event) => {
            const data = JSON.parse(event.data);
            if (data.id !== 1) return;
            clearTimeout(timer);
            ws.close();
            if (data.error) reject(new Error(`${method} ${JSON.stringify(data.error)}`));
            else resolve(data.result);
        });
    });
}

async function evaluate(wsUrl, expression) {
    const result = await cdpCall(wsUrl, 'Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
    });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result?.value;
}

test('the toolbar popup reports the server, the page, and the card read', {timeout: 90000}, async (t) => {
    const chromeBin = findChrome();
    if (!chromeBin) {
        t.skip('Set CHROME_PATH to Chrome for Testing. Branded Chrome ignores --load-extension.');
        return;
    }

    let current = {state: 'tag', detail: READER, uid: '04a1b2', text: 'R-0653-B1'};
    const status = http.createServer((request, response) => {
        if (request.url !== '/status') {
            response.writeHead(404);
            response.end();
            return;
        }
        response.writeHead(200, {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store',
            'Access-Control-Allow-Origin': '*',
        });
        response.end(JSON.stringify(current));
    });
    const page = http.createServer((_request, response) => {
        response.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'});
        response.end('<!DOCTYPE html><title>Inventory Day NFC test</title><p>Top frame</p>');
    });
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'nfc-popup-'));
    const extensionDir = path.join(work, 'extension');
    const debugPort = 9400 + Math.floor(Math.random() * 500);
    let chrome = null;
    try {
        await listen(status, 17341);
        const pagePort = await listen(page);
        fs.cpSync(path.join(root, 'extension'), extensionDir, {recursive: true});
        const manifest = JSON.parse(fs.readFileSync(path.join(extensionDir, 'manifest.json'), 'utf8'));
        manifest.content_scripts[0].matches.push(`http://127.0.0.1:${pagePort}/*`);
        fs.writeFileSync(path.join(extensionDir, 'manifest.json'), JSON.stringify(manifest, null, 2));

        chrome = spawn(chromeBin, [
            '--headless=new',
            '--no-sandbox',
            '--disable-gpu',
            '--disable-dev-shm-usage',
            '--no-first-run',
            '--no-default-browser-check',
            '--disable-sync',
            '--disable-background-networking',
            '--disable-component-update',
            '--disable-features=DisableLoadExtensionCommandLineSwitch',
            `--remote-debugging-port=${debugPort}`,
            '--remote-allow-origins=*',
            `--user-data-dir=${path.join(work, 'profile')}`,
            `--load-extension=${extensionDir}`,
            `http://127.0.0.1:${pagePort}/`,
        ], {detached: true, stdio: ['ignore', 'pipe', 'pipe']});

        let worker = null;
        await waitFor(async () => {
            const list = await fetch(`http://127.0.0.1:${debugPort}/json/list`).then((response) => response.json());
            for (const target of list) {
                if (target.type !== 'service_worker' || !target.url.endsWith('/background.js')) continue;
                const name = await evaluate(target.webSocketDebuggerUrl, 'chrome.runtime.getManifest().name');
                if (name === 'ACR122U NFC Reader') {
                    worker = target;
                    return true;
                }
            }
            return false;
        }, 20000, 'extension service worker');

        let pageTab = null;
        await waitFor(async () => {
            const tabIds = JSON.parse(await evaluate(worker.webSocketDebuggerUrl, `chrome.tabs.query({}).then((tabs) => JSON.stringify(tabs.map((tab) => tab.id)))`));
            for (const tabId of tabIds) {
                const ping = JSON.parse(await evaluate(worker.webSocketDebuggerUrl, `chrome.tabs.sendMessage(${tabId}, {type: 'inventory-day:nfc-ping'}).then((response) => JSON.stringify(response)).catch((error) => JSON.stringify({error: String(error)}))`));
                if (ping.injected === true) {
                    pageTab = {id: tabId};
                    return true;
                }
            }
            return false;
        }, 20000, 'content script ping');

        await evaluate(worker.webSocketDebuggerUrl, `chrome.tabs.create({url: 'popup.html?tab=${pageTab.id}'})`);
        let popup = null;
        await waitFor(async () => {
            const list = await fetch(`http://127.0.0.1:${debugPort}/json/list`).then((response) => response.json());
            popup = list.find((target) => target.type === 'page' && target.url.includes('popup.html'));
            return Boolean(popup);
        }, 10000, 'popup page');

        let panel = null;
        await waitFor(async () => {
            panel = await evaluate(popup.webSocketDebuggerUrl, `(() => {
                const box = document.body.getBoundingClientRect();
                return {
                    server: document.querySelector('#server')?.textContent || '',
                    page: document.querySelector('#page')?.textContent || '',
                    value: document.querySelector('#value')?.textContent || '',
                    version: document.querySelector('#version')?.textContent || '',
                    x: box.x,
                    y: box.y,
                    width: box.width,
                    height: box.height,
                };
            })()`);
            return panel?.server === 'Connected' && panel.page === 'Injected' && panel.value === 'R-0653-B1' && panel.version === '1.2.0';
        }, 8000, 'popup tag read');
        const colors = await evaluate(popup.webSocketDebuggerUrl, `({
            server: getComputedStyle(document.querySelector('#server')).color,
            page: getComputedStyle(document.querySelector('#page')).color,
        })`);
        assert.equal(colors.server, 'rgb(93, 206, 138)');
        assert.equal(colors.page, 'rgb(93, 206, 138)');

        await cdpCall(popup.webSocketDebuggerUrl, 'Page.enable');
        const shot = await cdpCall(popup.webSocketDebuggerUrl, 'Page.captureScreenshot', {
            format: 'png',
            clip: {x: panel.x, y: panel.y, width: panel.width, height: panel.height, scale: 2},
        });
        const artifactDir = '/opt/cursor/artifacts';
        fs.mkdirSync(artifactDir, {recursive: true});
        fs.writeFileSync(path.join(artifactDir, 'nfc-popup.png'), Buffer.from(shot.data, 'base64'));

        await close(status);
        await waitFor(async () => {
            panel = await evaluate(popup.webSocketDebuggerUrl, `({
                server: document.querySelector('#server')?.textContent || '',
                page: document.querySelector('#page')?.textContent || '',
                value: document.querySelector('#value')?.textContent || '',
            })`);
            return panel.server === 'Disconnected' && panel.page === 'Injected' && panel.value === 'None';
        }, 8000, 'popup after the bridge stops');
        const disconnected = await evaluate(popup.webSocketDebuggerUrl, `getComputedStyle(document.querySelector('#server')).color`);
        assert.equal(disconnected, 'rgb(255, 93, 93)');
    } finally {
        if (chrome) {
            try {
                process.kill(-chrome.pid, 'SIGKILL');
            } catch {
                chrome.kill('SIGKILL');
            }
        }
        await close(page);
        if (status.listening) await close(status);
    }
});
