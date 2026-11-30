import assert from 'node:assert/strict';
import test from 'node:test';
import {describeReading} from '../extension/popup-view.mjs';
import {pageMessage, readingFromResponse} from '../extension/reading.mjs';

const READER = 'ACS ACR122U PICC Interface 00 00';

test('a tag read shows the bin text, the uid, and the reader name', () => {
    const view = describeReading(pageMessage(readingFromResponse(200, {
        state: 'tag',
        detail: READER,
        uid: '04a1b2',
        text: 'R-0653-B1',
    })));
    assert.equal(view.primary, 'R-0653-B1');
    assert.equal(view.state, 'tag');
    assert.match(view.meta, /Card on the reader/);
    assert.match(view.meta, /04a1b2/);
    assert.match(view.meta, new RegExp(READER));
});

test('removing the card and stopping the bridge change the panel text', () => {
    const removed = describeReading(pageMessage(readingFromResponse(200, {
        state: 'on',
        detail: READER,
        uid: '',
        text: '',
    })));
    assert.equal(removed.primary, 'No card');
    assert.equal(removed.meta, READER);
    const stopped = describeReading(pageMessage(readingFromResponse(0, null)));
    assert.equal(stopped.primary, 'Bridge is not running');
    assert.equal(stopped.state, 'off');
});

test('a reader error shows the bridge detail', () => {
    const view = describeReading(pageMessage(readingFromResponse(200, {
        state: 'error',
        detail: 'SCardEstablishContext: Access denied',
        uid: '',
        text: '',
    })));
    assert.equal(view.primary, 'SCardEstablishContext: Access denied');
    assert.equal(view.state, 'error');
});
