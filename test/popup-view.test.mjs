import assert from 'node:assert/strict';
import test from 'node:test';
import {describeReading} from '../extension/popup-view.mjs';
import {pageMessage, readingFromResponse} from '../extension/reading.mjs';

const READER = 'ACS ACR122U PICC Interface 00 00';

test('a tag read is the bin text alone', () => {
    const view = describeReading(pageMessage(readingFromResponse(200, {
        state: 'tag',
        detail: READER,
        uid: '04a1b2',
        text: 'R-0653-B1',
    })));
    assert.equal(view.primary, 'R-0653-B1');
});

test('an empty reader shows None', () => {
    const removed = describeReading(pageMessage(readingFromResponse(200, {
        state: 'on',
        detail: READER,
        uid: '',
        text: '',
    })));
    assert.equal(removed.primary, 'None');
    const stopped = describeReading(pageMessage(readingFromResponse(0, null)));
    assert.equal(stopped.primary, 'None');
    const error = describeReading(pageMessage(readingFromResponse(200, {
        state: 'error',
        detail: 'SCardEstablishContext: Access denied',
        uid: '04a1b2',
        text: '',
    })));
    assert.equal(error.primary, 'None');
});
