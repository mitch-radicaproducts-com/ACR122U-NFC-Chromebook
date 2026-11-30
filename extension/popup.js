import {pageMessage, readBridge} from './reading.mjs';
import {describeReading} from './popup-view.mjs';

const PING = 'inventory-day:nfc-ping';

document.querySelector('#version').textContent = chrome.runtime.getManifest().version;

async function pageTabId() {
    const requested = new URLSearchParams(location.search).get('tab');
    if (requested) return Number(requested);
    const [tab] = await chrome.tabs.query({active: true, currentWindow: true});
    return tab?.id || 0;
}

async function injectedInPage() {
    const tabId = await pageTabId();
    if (!tabId) return false;
    try {
        const response = await chrome.tabs.sendMessage(tabId, {type: PING});
        return Boolean(response && response.injected);
    } catch {
        return false;
    }
}

function paint(connected, injected, reading) {
    const view = describeReading(reading);
    const server = document.querySelector('#server');
    const page = document.querySelector('#page');
    server.textContent = connected ? 'Connected' : 'Disconnected';
    server.className = connected ? 'ok' : 'bad';
    page.textContent = injected ? 'Injected' : 'Not Injected';
    page.className = injected ? 'ok' : 'bad';
    document.querySelector('#value').textContent = view.primary;
}

async function refresh() {
    const [reading, injected] = await Promise.all([readBridge(), injectedInPage()]);
    const message = pageMessage(reading);
    paint(message.state !== 'off', injected, message);
}

refresh();
setInterval(refresh, 400);
